import { checkComposition, validId, type Composition } from "./composition.js";
import { validStrategy, type PlanStrategy } from "./strategy.js";
import { isAlias, isMap, isPair, isScalar, parseDocument, visit } from "yaml";

export interface FormatOptions {
  version?: number;
  family?: "enterprise";
  schema?: string;
  schemaVersion?: number;
}

export class ProfileError extends Error {
  constructor(public readonly field: string, public readonly file: string, reason = "Проверьте значение") {
    super(file + " · " + field + " — " + reason);
  }
}
const messages = {
  MIGRATION_REQUIRED: "Нужна миграция плана на версию 2 (migrate-delivery)",
  LIMIT_EXCEEDED: "Проверьте размер этапа и лимит",
  MISSING_SECTION: "Заполните обязательный раздел",
  INVALID_STRATEGY: "Проверьте стратегию поставки и ограничения проекта",
  DEFINITIONS_CHANGED: "Изменились определения схемы или типа плана",
  INVALID_COMPOSITION: "Проверьте состав плана и ограничения проекта",
  INVALID_METADATA: "Проверьте заголовок и паспорт плана",
  UNSUPPORTED_SCHEMA: "Неизвестная схема плана",
  UNSUPPORTED_SCHEMA_VERSION: "Версия схемы не поддерживается",
  UNKNOWN_DEPENDENCY: "Проверьте зависимости этапа",
  DEPENDENCY_CYCLE: "Циклическая зависимость этапов",
  DUPLICATE_ID: "Повтор идентификатора",
  INVALID_STATUS: "Неизвестное состояние",
  UNKNOWN_REFERENCE: "Проверьте ссылку в матрице прослеживаемости",
};

export type DiagnosticCode = keyof typeof messages;
export interface Diagnostic {
  code: DiagnosticCode;
  message: string;
  entityId?: string;
}

export class PlanFormatError extends Error {
  constructor(public readonly code: DiagnosticCode) {
    super(messages[code]);
  }
}

export function diagnostic(code: DiagnosticCode, entityId?: string): Diagnostic {
  return { code, message: messages[code], entityId };
}

function check(schema: unknown, version: unknown, expected: string) {
  if (schema !== undefined && schema !== expected) throw new PlanFormatError("UNSUPPORTED_SCHEMA");
  if (version !== undefined && version !== 2) throw new PlanFormatError("UNSUPPORTED_SCHEMA_VERSION");
}

// Версия конфигурации и версия заголовка проверяются раздельно.
type FormatPolicy = FormatOptions & { verifyStrategy?: (strategy: PlanStrategy) => void };
export type StageFiles = Record<string, string[]>;
export function validStageFiles(value: unknown): value is StageFiles {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([stage, paths]) => /^ST-\d+(?:\.\d+)?$/.test(stage) &&
    Array.isArray(paths) && paths.length === new Set(paths).size && paths.every(p =>
      typeof p === "string" && p.replace(/^\.\//, "").split("/").every(part =>
        part && !/^(?:\.\.?|\.git)$/i.test(part) && !/[\\:\x00-\x1f\x7f]|[. ]$/.test(part))));
}

type Selector = { schemaVersion: 2 | 3 | 4; schema: string; type: string };
type ComposedHeader = {
  schemaVersion: 3 | 4; type: string; definitionsSha256: string; stageFiles: StageFiles; composition: Composition;
};
type Header = { offset: number; strategy: PlanStrategy } & ({ schemaVersion: 2 } | ComposedHeader);

function frontMatter(text: string) {
  const open = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!open) throw new PlanFormatError("MIGRATION_REQUIRED");
  const rest = text.slice(open[0].length, open[0].length + 65543);
  const close = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!close || close.index > 65536) throw new PlanFormatError("INVALID_METADATA");
  const raw = rest.slice(0, close.index);
  if (new TextEncoder().encode(raw).length > 65536) throw new PlanFormatError("INVALID_METADATA");
  const doc = parseDocument(raw, { prettyErrors: false, logLevel: "error", stringKeys: true });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents) || doc.has("<<"))
    throw new PlanFormatError("INVALID_METADATA");
  visit(doc, (_, node, path) => {
    if (path.length > 20 || isAlias(node) || (isPair(node) && (!isScalar(node.key) || node.key.value === "<<")))
      throw new PlanFormatError("INVALID_METADATA");
  });
  const data = doc.toJS({maxAliasCount:0});
  const offset = open[0].length + close.index + close[0].length;
  return { data, offset, doc, start:open[0].length };
}

// Для сравнения редакций при передаче игнорируем только значение скаляра,
// сохраняя исходные байты прочих полей, комментариев и тела плана.
export function withoutOwnerId(text: string): string {
  const { doc, start } = frontMatter(text);
  const owner = doc.getIn(["ownership", "owner"], true);
  if (!isScalar(owner) || !owner.range) throw new PlanFormatError("INVALID_METADATA");
  return text.slice(0, start + owner.range[0]) + text.slice(start + owner.range[1]);
}

function selector(data: Record<string, unknown>): Selector {
  const { schemaVersion, schema } = data;
  if (!Object.hasOwn(data, "schemaVersion") || schemaVersion === 1) throw new PlanFormatError("MIGRATION_REQUIRED");
  if (schemaVersion !== 2 && schemaVersion !== 3 && schemaVersion !== 4) throw new PlanFormatError("UNSUPPORTED_SCHEMA_VERSION");
  if (!validId(schema))
    throw new PlanFormatError("UNSUPPORTED_SCHEMA");
  if (schemaVersion !== 2) return { schemaVersion, schema, type: composed(data).type };
  if (["type", "execution", "actors", "ownership", "review", "acceptance", "definitionsSha256", "stageFiles", "preset"]
       .some(key => Object.hasOwn(data, key))) throw new PlanFormatError("INVALID_METADATA");
  return { schemaVersion, schema, type: "feature" };
}

function composed(data: Record<string, unknown>): Omit<ComposedHeader, "schemaVersion"> {
  const { kind, schemaVersion, definitionsSha256, stageFiles, ...composition } = data;
  if (kind !== "exec-plan" || typeof definitionsSha256 !== "string" || !/^[a-f0-9]{64}$/.test(definitionsSha256) ||
      !validStageFiles(stageFiles)) throw new PlanFormatError("INVALID_METADATA");
  try { checkComposition(composition, schemaVersion === 4); }
  catch (error) {
    if (error instanceof ProfileError) throw new PlanFormatError("INVALID_METADATA");
    throw error;
  }
  const expanded = composition as unknown as Composition;
  if (!validStrategy(expanded.strategy)) throw new PlanFormatError("INVALID_STRATEGY");
  return { type: expanded.type, definitionsSha256, stageFiles, composition: expanded };
}

export function readSelector(text: string): Selector {
  return selector(frontMatter(text).data);
}

export function readHeader(text: string, config: FormatPolicy = {}, expected = config.schema ?? "enterprise"): Header {
  return header(text, config, expected, false);
}

export function assertTemplate(text: string, expected = "enterprise", portable = false): number {
  return header(text, portable ? {} : {family:"enterprise"}, expected, true).offset;
}

function header(text: string, config: FormatPolicy, expected: string, template: false): Header;
function header(text: string, config: FormatPolicy, expected: string, template: true): {offset:number};
function header(text: string, config: FormatPolicy, expected: string, template: boolean): Header | {offset:number} {
  const enterprise = expected === "enterprise" || config.family === "enterprise";
  check(config.schema, config.schemaVersion, expected);
  if (config.version === 1) throw new PlanFormatError("MIGRATION_REQUIRED");
  check(config.schema, config.version, expected);
  const { data, offset } = frontMatter(text);
  const { schema, schemaVersion } = selector(data);
  if (schema !== expected) throw new PlanFormatError("UNSUPPORTED_SCHEMA");
  if (enterprise && schemaVersion === 2) {
    const { kind, scope } = data;
    if (Object.keys(data).some(k => !["kind","scope","schema","schemaVersion","strategy"].includes(k)) ||
        !(kind === "guide" && scope === "execution-plans" || kind === "exec-plan" && (scope === undefined || scope === "repository")))
      throw new PlanFormatError("INVALID_METADATA");
  }
  if (template) {
    if (schemaVersion !== 2) throw new PlanFormatError("UNSUPPORTED_SCHEMA_VERSION");
    if (Object.hasOwn(data, "strategy")) throw new PlanFormatError("INVALID_STRATEGY");
    return {offset};
  }
  const strategy: unknown = data.strategy;
  if (!validStrategy(strategy, enterprise)) throw new PlanFormatError("INVALID_STRATEGY");
  try { config.verifyStrategy?.(strategy); }
  catch (error) {
    if (error instanceof ProfileError) throw new PlanFormatError("INVALID_STRATEGY");
    throw error;
  }
  if (schemaVersion !== 2) {
    if (!enterprise && Object.hasOwn(data,"ownership")) throw new PlanFormatError("INVALID_METADATA");
    if (enterprise && data.type !== "feature") throw new PlanFormatError("INVALID_METADATA");
    return { offset, schemaVersion, strategy, ...composed(data) };
  }
  return { offset, schemaVersion, strategy };
}

export function assertFormat(text: string, config: FormatPolicy = {}, expected = config.schema ?? "enterprise"): number {
  return readHeader(text, config, expected).offset;
}
