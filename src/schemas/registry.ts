import { hasLimits, type DeliveryLimits } from "../core/strategy.js";
import { isAlias, isPair, isScalar, parseDocument, visit } from "yaml";
import { profileRevision, settingsDir, bundled, localIds, profileFiles, saveSchema, schemaPath } from "../storage/profiles.mjs";

import { ProfileError } from "../core/diagnostics.js";
export { ProfileError };
export type Data = Record<string, unknown>;
export type Language = "ru" | "en";
export interface Section { id: string; required: boolean; ru: string; en: string }
export interface Profile { planDelivery?: DeliveryLimits; family?: "enterprise"; revisions?: Record<string, string>; id: string; sections: Section[]; workflow: Data }
export const record = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
import { validId } from "../core/composition.js";
export { validId };
export function yaml(text: string | null, file: string): Data {
  try {
    if (!text || text.length > 65536) throw Error();
    const doc = parseDocument(text, { prettyErrors: false, logLevel: "error", stringKeys: true });
    if (doc.errors.length || doc.warnings.length) throw Error();
    visit(doc, (_, node, path) => {
      if (path.length > 20 || isAlias(node) || (isPair(node) && (!isScalar(node.key) || node.key.value === "<<"))) throw Error();
    });
    const data: unknown = doc.toJS({ maxAliasCount: 0 });
    if (record(data)) return data;
  } catch { /* Не печатаем содержимое локального файла. */ }
  throw new ProfileError("yaml", file, "Нужна корректная карта YAML до 64 КиБ без ссылок и глубокого вложения");
}

const builtins = ["enterprise", "strict", "standard", "lightweight"];
export function loadSchema(root: string, id: string): Profile {
  return resolveSchema(root, id).profile;
}
export function resolveSchema(root: string, id: string, files = profileFiles(root)) {
  const seen = new Set<string>();
  const sections = new Map<string, Section>();
  const workflow: Data = {};
  let limits: DeliveryLimits | undefined;
  const revisions: Record<string,string> = {};
  function inherit(name: unknown, from: string, field: string) {
    if (!validId(name) || seen.has(name) || seen.size >= 24) throw new ProfileError(field, from, "Недопустимое имя, цикл или глубина схемы");
    seen.add(name);
    const builtin = builtins.includes(name);
    const file = builtin ? "schemas/" + name + "/schema.yaml" : files.schema(name);
    const raw = builtin ? bundled(name) : files.read(file);
    if (raw === undefined) throw new ProfileError(field, from, "Схема не найдена");
    const data = yaml(raw, file);
    revisions[file] = profileRevision(raw);
    for (const key of Object.keys(data)) if (!["version", "extends", "sections", "workflow", "planDelivery"].includes(key)) throw new ProfileError(key, file);
    if (data.version !== 1) throw new ProfileError("version", file);
    if (!builtin || "extends" in data) inherit(data.extends, file, "extends");
    if ("planDelivery" in data) {
      const current = data.planDelivery;
      if (!seen.has("enterprise") || !hasLimits(current)) throw new ProfileError("planDelivery", file);
      if (limits) {
        const allowed = limits.allowed.filter(key => current.allowed.includes(key));
        const epicMerge = allowed.some(key => key.startsWith("epic-"))
          ? limits.epicMerge.filter(key => current.epicMerge.includes(key)) : [];
        limits = {allowed, epicMerge};
        if (!hasLimits(limits)) throw new ProfileError("planDelivery", file);
      } else limits = current;
    }
    if (!record(data.sections)) throw new ProfileError("sections", file);
    if (!builtin && seen.has("enterprise") && Object.keys(data.sections).length)
      throw new ProfileError("sections", file, "Структура 24 разделов enterprise фиксирована");
    inheritSections(sections, data.sections, file);
    if ("workflow" in data) {
      if (!record(data.workflow)) throw new ProfileError("workflow", file);
      for (const [key, value] of Object.entries(data.workflow))
        if (!rules.includes(key) || value !== true) throw new ProfileError("workflow." + key, file);
      Object.assign(workflow, data.workflow);
    }
  }
  inherit(id, files.config, "schema");
  const portable = !seen.has("enterprise");
  const profile: Profile = { id, sections: [...sections.values()], workflow, revisions };
  if (limits) profile.planDelivery = limits;
  if (!portable) profile.family = "enterprise";
  return { profile, portable };
}
export function inheritSections(sections: Map<string,Section>, patch: Data, file: string) {
  for (const [key, value] of Object.entries(patch)) {
    const prefix = "sections." + key;
    if (!validId(key) || !record(value)) throw new ProfileError(prefix, file);
    const old = sections.get(key);
    for (const field of Object.keys(value)) if (!["ru", "en", "required"].includes(field)) throw new ProfileError(prefix + "." + field, file);
    const { ru, en, required } = { ...old, ...value };
    for (const [lang, title] of Object.entries({ ru, en }))
      if (typeof title !== "string" || !title.trim() || /[\r\n{}<>]/.test(title)) throw new ProfileError(prefix + "." + lang, file);
    if (typeof required !== "boolean" || (old?.required && !required)) throw new ProfileError(prefix + ".required", file);
    sections.set(key, { id: key, ru: ru as string, en: en as string, required });
  }
}
export const rules = ["requirePlanApproval", "requirePlanMerge", "requireStageMerge", "requireSuccessfulCI", "requireFinalAcceptance"];
export function listSchemas(root: string): string[] {
  const ids = [...builtins, ...localIds(root)];
  for (const id of ids) if (!validId(id) || ids.indexOf(id) !== ids.lastIndexOf(id)) throw new ProfileError("schema", settingsDir(root) + "/schemas");
  return ids.sort();
}
export function createSchema(root: string, id: string, parent = "standard", dryRun = false) {
  if (!validId(id) || builtins.includes(id) || parent === id) throw new ProfileError("schema", settingsDir(root) + "/schemas");
  loadSchema(root, parent);
  return saveSchema(root, schemaPath(root, id), "version: 1\nextends: " + JSON.stringify(parent) + "\nsections: {}\n", dryRun);
}
