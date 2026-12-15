import { fromMarkdown } from "mdast-util-from-markdown";
import { snapshot } from "./migrate.js";
import type { resolveComposition, resolveDocument } from "./document.js";
import { snapshotDigest, type JsonValue } from "../core/delivery.js";
import { readHeader, type StageFiles } from "../core/diagnostics.js";
import { revision } from "../markdown/entities.mjs";
import { assemble } from "../markdown/directory.js";
import { render as renderDirectory } from "../markdown/render.js";
import { renderPlan } from "../schemas/document.js";
import { record, type Data } from "../schemas/registry.js";
import type { Change } from "../storage/journal.js";
import { configPath } from "../storage/profiles.mjs";
import { live } from "../storage/source.mjs";
import { fingerprint } from "../storage/transactions.mjs";

type Environment = {
  root: string;
  settings: Data;
  trusted: Data;
  api: {
    locate(key: string): { id?: string; text: string; path: string; revision: string };
    resolveDocument(text: string): ReturnType<typeof resolveDocument>;
    resolveComposition(input: Data): ReturnType<typeof resolveComposition>;
  };
};
type MigrationRequest = { plan: string; revision: string; composition: Data; stageFiles?: StageFiles };

function digest(value: unknown) {
  return snapshotDigest(JSON.parse(JSON.stringify(value)) as JsonValue);
}

function requested(base: Data, input: Data) {
  const selection = { ...base };
  for (const [field, value] of Object.entries(input)) {
    const current = selection[field];
    selection[field] = field !== "strategy" && record(value) && record(current) ? { ...current, ...value } : value;
  }
  if (record(input.actors) && (input.actors.assignment === "self" || input.actors.assignment === "coordinator") &&
      !Object.hasOwn(input.actors,"owners") && record(selection.actors)) delete selection.actors.owners;
  return selection;
}

function passport(body: string, type: string, enterprise: boolean) {
  const pattern = /^(- \*\*(Вид плана|Plan type):\*\*[ \t]*)[^\r\n]*/;
  let section = 0;
  let field: { start: number; end: number; en: boolean; prefix: string } | undefined;
  for (const node of fromMarkdown(body).children) {
    if (node.type === "heading" && node.depth === 2) section += 1;
    if (section > (enterprise ? 1 : 0) || node.type !== "list") continue;
    for (const item of node.children) {
      const start = item.position!.start.offset!;
      const end = item.position!.end.offset!;
      const match = pattern.exec(body.slice(start, end));
      if (!match) continue;
      if (field) throw Error("Проверьте поле вида плана");
      field = { start, end: start + match[0].length, en: match[2] === "Plan type", prefix: match[1]! };
    }
  }
  if (!field) throw Error("Проверьте поле вида плана");
  return { language: field.en ? "en" as const : "ru" as const,
    body: body.slice(0, field.start) + field.prefix + type + body.slice(field.end) };
}

function addSections(body: string, selected: ReturnType<typeof resolveComposition>, language: "ru" | "en", newline: string) {
  const headings = fromMarkdown(body).children.filter(node => node.type === "heading" && node.depth === 2);
  const known = new Set<string>();
  let journal: number | undefined;
  for (const heading of headings) {
    const { start, end } = heading.position!;
    const title = body.slice(start.offset!, end.offset!);
    const anchor = /\{#([^}]+)\}\s*$/.exec(title)?.[1];
    const index = Number(/^##\s+(\d+)\./.exec(title)?.[1]) - 1;
    if (anchor) known.add(anchor);
    else if (selected.profile.family === "enterprise" && selected.profile.sections[index])
      known.add(selected.profile.sections[index]!.id);
    else if (/^## PlanStage · (?:История|History)\s*$/.test(title)) journal ??= start.offset!;
  }
  const additions = selected.profile.sections.flatMap((section, index) => known.has(section.id) ? [] :
    ["## " + (index + 1) + ". " + section[language] + " {#" + section.id + "}", ""]);
  if (!additions.length) return body;
  const at = journal ?? body.length;
  return body.slice(0, at) + newline + newline + additions.join(newline + newline) + body.slice(at);
}

export function prepareComposition(env: Environment, input: MigrationRequest, registry: { version: number }) {
  const { root, api } = env;
  if (!input || !record(input.composition)) throw Error("Проверьте composition");
  const doc = api.locate(input.plan);
  const { files: originals, text, directory } = snapshot(live(root), doc.path);
  if (!doc.id || revision(text) !== input.revision || text !== doc.text) throw Error("Изменилась редакция плана");
  const old = api.resolveDocument(text);
  const plan = old.parsed.plan;
  if (!plan || plan.id !== doc.id || old.parsed.diagnostics.some(problem => problem.code === "DUPLICATE_ID"))
    throw Error("Проверьте паспорт и идентификаторы плана");

  const migrated = plan.schemaVersion === 2;
  const base = plan.schemaVersion !== 2 ? { ...plan.composition } : { schema:plan.schema, strategy:plan.strategy };
  const upgrade=plan.schemaVersion===3 && input.composition.schemaVersion===4;
  if(upgrade && "actors" in base && "mode" in base.actors) {
    base.actors={count:["agent","human"].includes(base.actors.mode)?"single":"multiple",assignment:"self",requireAssignment:true};
  }
  const patch = structuredClone(input.composition);
  let selection: Data;
  if (Object.hasOwn(patch, "preset") && !upgrade && plan.schemaVersion !== 4) {
    selection = patch;
  } else {
    const presets = (env.settings.composition as Data | undefined)?.presets;
    const preset = typeof patch.preset === "string" && record(presets) && Object.hasOwn(presets, patch.preset)
      ? presets[patch.preset] : undefined;
    selection = requested(record(preset) ? requested(base, preset) : base, patch);
  }
  if(plan.schemaVersion===4) selection.schemaVersion=4;
  const next = api.resolveComposition(selection);
  if ((migrated ? undefined : plan.composition.ownership?.owner) !== next.composition.ownership?.owner)
    throw Error("OWNERSHIP_CHANGE_REQUIRES_MR");
  if (digest(plan.strategy) !== digest(next.composition.strategy) &&
      plan.stages.some(stage => ["Committed", "Merged", "Accepted"].includes(stage.status)))
    throw Error("Сохраните стратегию с подтверждениями поставки");
  const stageFiles = structuredClone(input.stageFiles ?? (plan.schemaVersion !== 2 ? plan.stageFiles : {}));
  const { body, language } = passport(text.slice(old.header.offset), next.composition.type, old.profile.family === "enterprise");
  const newline = text.slice(0, old.header.offset).includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const template = renderPlan(next.profile, {
    id: plan.id, title: plan.title, composition: next.composition, definitionsSha256: next.definitionsSha256, stageFiles
  }, language);
  const header = readHeader(template, { family: next.profile.family }, next.profile.id);
  const proposed = bom + template.slice(0, header.offset).replaceAll("\n", newline) + addSections(body, next, language, newline);
  const result = api.resolveDocument(proposed);
  const mismatch = result.parsed.diagnostics.find(d => d.code !== "MISSING_SECTION");
  if (!result.parsed.plan || mismatch) throw Error(mismatch?.message ?? "Проверьте состав плана");

  const replacement = directory ? renderDirectory(doc.path, proposed) : new Map([[doc.path, proposed]]);
  if (directory && assemble(doc.path, replacement) !== proposed) throw Error("Невозможно сохранить байты каталога");
  const paths = [...new Set([...originals.keys(), ...replacement.keys()])].sort();
  const files: Change[] = paths.map(path => ({ path, before: originals.get(path) ?? null, after: replacement.get(path) ?? null }));
  const dirs = [...new Set([...replacement.keys()].filter(path => !originals.has(path)).map(path => path.slice(0, path.lastIndexOf("/"))))];
  const ruleDigest = (previous: ReturnType<typeof resolveDocument>, current: typeof next) =>
    digest([fingerprint(root, configPath(root)), previous.config, previous.profile, previous.definitionsSha256 ?? null,
      current.definitionsSha256, current.policy, current.composition]);
  const rules = ruleDigest(old, next);
  const guard = () => {
    if (rules !== ruleDigest(api.resolveDocument(text), api.resolveComposition(selection)))
      throw Error("Изменились определения или правила, повторите просмотр");
  };
  return {
    digest: digest({ plan: plan.id, path: doc.path, rules, registry: registry.version, files,
      settings: env.settings, trusted: env.trusted }),
    change: { files, dirs, guard },
    text: proposed, localRevision: revision(proposed) as string, plan: plan.id, migrated
  };
}
