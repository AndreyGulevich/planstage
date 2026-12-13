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
type Header = { offset: number; schemaVersion: 2; strategy: PlanStrategy };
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
  const open = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!open) throw new PlanFormatError("MIGRATION_REQUIRED");
  const rest = text.slice(open[0].length);
  const close = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!close || close.index > 65536) throw new PlanFormatError("INVALID_METADATA");
  const doc = parseDocument(rest.slice(0, close.index), { prettyErrors: false, logLevel: "error" });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents) || doc.has("<<"))
    throw new PlanFormatError("INVALID_METADATA");
  // YAML возвращает undefined и для явно пустого значения. Только отсутствие ключа означает старый формат.
  const field = (name: string) => (doc.has(name) ? (doc.get(name) ?? null) : undefined);
  if (!doc.has("schemaVersion") || field("schemaVersion") === 1) throw new PlanFormatError("MIGRATION_REQUIRED");
  if (!doc.has("schema")) throw new PlanFormatError("UNSUPPORTED_SCHEMA");
  const offset = open[0].length + close.index + close[0].length;
  check(field("schema"), field("schemaVersion"), expected);
  visit(doc, (_, node, path) => {
    if (path.length > 20 || isAlias(node) || (isPair(node) && (!isScalar(node.key) || node.key.value === "<<")))
      throw new PlanFormatError("INVALID_METADATA");
  });
  const data = doc.toJS({maxAliasCount:0});
  if (enterprise) {
    const { kind, scope } = data;
    if (Object.keys(data).some(k => !["kind","scope","schema","schemaVersion","strategy"].includes(k)) ||
        !(kind === "guide" && scope === "execution-plans" || kind === "exec-plan" && (scope === undefined || scope === "repository")))
      throw new PlanFormatError("INVALID_METADATA");
  }
  if (template) {
    if (doc.has("strategy")) throw new PlanFormatError("INVALID_STRATEGY");
    return {offset};
  }
  const strategy: unknown = data.strategy;
  if (!validStrategy(strategy, enterprise)) throw new PlanFormatError("INVALID_STRATEGY");
  try { config.verifyStrategy?.(strategy); }
  catch (error) {
    if (error instanceof ProfileError) throw new PlanFormatError("INVALID_STRATEGY");
    throw error;
  }
  return { offset, schemaVersion: 2, strategy };
}

export function assertFormat(text: string, config: FormatPolicy = {}, expected = config.schema ?? "enterprise"): number {
  return readHeader(text, config, expected).offset;
}
