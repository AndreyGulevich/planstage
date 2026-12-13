import { deliveryKinds, mergeKinds } from "../core/strategy.js";
import { revision } from "../markdown/entities.mjs";
import { profileFiles } from "../storage/profiles.mjs";
import { resolveSchema, ProfileError, record, rules, validId, yaml, type Data } from "../schemas/registry.js";


const str = (v: unknown) => typeof v === "string" && !!v.trim() && !/[\0\r\n]/.test(v);
const path = (v: unknown) => str(v) && !(v as string).split("/").some(part => !part || /^(?:\.\.?|\.git)$|[\\:]|[. ]$/i.test(part));
const array = (test: (v: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.every(test);
const one = (...values: unknown[]) => (v: unknown) => values.includes(v);
const limit = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= 400;
const choices = (valid: string[]) => (value: unknown) => Array.isArray(value) && value.length > 0 &&
  value.length === new Set(value).size && value.every(v => valid.includes(v));
const shape: Data = {
  planDelivery: { allowed: choices(deliveryKinds), epicMerge: choices(mergeKinds) },
  version: one(1), schema: validId, schemaVersion: one(1), agents: array(validId), defaultScope: validId,
  project: { type: one("generic", "game", "node"), name: str, owner: str, language: one("ru", "en") },
  storage: { plans: path, assets: path, template: path, integrations: path, related: array(path) },
  scopes: { "*": { root: (v: unknown) => v === "." || path(v), plans: path, assets: path, template: path, area: str, owner: str, format: one("feature", "sdk") } },
  git: { base: str, target: str, branches: { plan: str, stage: (v: unknown) => str(v) && String(v).includes("{stage}") && !/[|\s`]/.test(String(v)) } },
  workflow: { delivery: one("commit", "mr", "pr", "manual"), ...Object.fromEntries(rules.map(key => [key, one(true)])) },
  provider: { type: one("local", "gitlab", "github", "manual") },
  size: { limit, warning: limit, analyzer: one("typescript", "git") },
  contracts: { requireRevision: one(true), requireTraceability: one(true) }
};

function merge(file: string, base: Data, patch: Data, fields = shape, prefix = "", lock = false): Data {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const field = prefix + key;
    const rule = Object.hasOwn(fields, key) ? fields[key] : validId(key) && key !== "*" ? fields["*"] : undefined;
    const prior = base[key];
    if (record(rule) && record(value)) result[key] = merge(file, record(prior) ? prior : {}, value, rule, field + ".", lock);
    else if (prefix === "planDelivery." && Array.isArray(prior) && typeof rule === "function" && rule(value)) {
      const common = prior.filter(v => (value as unknown[]).includes(v));
      if (!common.length) throw new ProfileError(field, file);
      result[key] = common;
    } else if (typeof rule !== "function" || !rule(value) || (lock && prior !== undefined && JSON.stringify(prior) !== JSON.stringify(value)))
      throw new ProfileError(field, file);
    else result[key] = prefix === "planDelivery." ? structuredClone(value) : value;
  }
  return result;
}

export const resolveConfig = (root: string, overrides?: Data, trusted?: Data) => resolveProject(root, overrides, trusted).config;

export function resolveProject(root: string, overrides: Data = {}, trusted: Data = {}, files = profileFiles(root)) {
  const file = files.config;
  const raw = files.read(file);
  const local = raw === undefined ? {} : yaml(raw, file);
  if (raw !== undefined && local.version !== 1) throw new ProfileError("version", file);
  const project = merge(file, merge(file, {}, local), overrides);
  const selected = merge(file, project, trusted, shape, "", true);
  if (record(selected.planDelivery) && (!selected.planDelivery.allowed || !selected.planDelivery.epicMerge))
    throw new ProfileError("planDelivery", file);
  const schema = String(selected.schema ?? "vinteo-v1");
  const { profile, portable } = resolveSchema(root, schema, files);
  if (!portable && selected.planDelivery !== undefined) throw new ProfileError("planDelivery", file);
  const config = merge(file, { version: 1, schema, project: { language: "ru" }, workflow: profile.workflow }, selected);
  if (record(config.size) && Number(config.size.warning) > Number(config.size.limit ?? 400)) throw new ProfileError("size.warning", file);
  const scopes = record(config.scopes) ? config.scopes : { project: {} };
  if (!Object.hasOwn(scopes, String(config.defaultScope ?? Object.keys(scopes)[0]))) throw new ProfileError("defaultScope", file);
  return { config, profile, configRevision: raw === undefined ? null : revision(raw) };
}

// Дополнительные правила начала работы нельзя подтвердить одной записью о поставке этапа.
export function startPolicy(config: {workflow?: Data; provider?: Data}, portable: boolean) {
  const { workflow = {}, provider } = config;
  const mode = workflow.delivery ?? "mr";
  const type = provider?.type ?? "gitlab";
  const supported = (type === "github" && mode === "pr") || (type === "gitlab" && mode === "mr") ||
    (type === "local" && mode === "commit") || (type === "manual" && mode === "manual");
  if (!supported) return "UNSUPPORTED_DELIVERY";
  if (portable && (workflow.requirePlanApproval || workflow.requirePlanMerge)) return "PLAN_APPROVAL_UNKNOWN";
  if ((workflow.requireStageMerge || workflow.requireSuccessfulCI) && !["pr","mr"].includes(String(mode)))
    return "UNSUPPORTED_RULE";
  return undefined;
}
