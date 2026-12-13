import { branch, deliveryKinds, mergeKinds, hasLimits, integrations, vinteoKinds } from "../core/strategy.js";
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

const vinteoShape = {
  ...shape, version: one(2),
  planDelivery: {
    allowed: choices(vinteoKinds),
    epicMerge: (v: unknown) => Array.isArray(v) && (!v.length || choices(integrations)(v))
  }
};

function validateVinteo(selected: Data, file: string, restricted = false) {
  const { workflow, provider, git, planDelivery } = selected;
  if (selected.schemaVersion !== undefined) throw new ProfileError("schemaVersion", file);
  if (!record(provider) || provider.type !== "gitlab") throw new ProfileError("provider", file);
  if (!record(workflow) || "delivery" in workflow ||
      !workflow.requirePlanApproval || !workflow.requirePlanMerge || !workflow.requireFinalAcceptance)
    throw new ProfileError("workflow", file);
  const target = record(git) && typeof git.target === "string" && git.target.replace(/^refs\/heads\//, "");
  if (!record(git) || !branch(target) || git.target !== "refs/heads/" + target || git.base !== "origin/" + target)
    throw new ProfileError("git", file);
  if (!record(planDelivery) || !Array.isArray(planDelivery.allowed) || !Array.isArray(planDelivery.epicMerge))
    throw new ProfileError("planDelivery", file);
  if (restricted && !planDelivery.allowed.some(key => key.startsWith("epic-"))) planDelivery.epicMerge = [];
  if (!hasLimits(planDelivery)) throw new ProfileError("planDelivery", file);
  const {allowed, epicMerge} = planDelivery;
  if (
      ((workflow.requireStageMerge || workflow.requireSuccessfulCI) && allowed.some(key => key.endsWith("-commit"))) ||
      (workflow.requireSuccessfulCI && epicMerge.includes("git")))
    throw new ProfileError("planDelivery", file);
}

function merge(file: string, base: Data, patch: Data, fields = shape, prefix = "", lock = false): Data {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const field = prefix + key;
    const rule = Object.hasOwn(fields, key) ? fields[key] : validId(key) && key !== "*" ? fields["*"] : undefined;
    const prior = base[key];
    if (record(rule) && record(value)) result[key] = merge(file, record(prior) ? prior : {}, value, rule, field + ".", lock);
    else if (prefix === "planDelivery." && Array.isArray(prior) && typeof rule === "function" && rule(value)) {
      const common = prior.filter(v => (value as unknown[]).includes(v));
      if (!common.length && (key !== "epicMerge" || fields === shape.planDelivery)) throw new ProfileError(field, file);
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
  const schema = String(trusted.schema ?? overrides.schema ?? local.schema ?? "vinteo-v1");
  const { profile, portable } = resolveSchema(root, schema, files);
  const fields = portable ? shape : vinteoShape;
  if (!portable && (raw === undefined ? overrides.version : local.version) !== 2)
    throw new ProfileError("planDelivery.version", file, "Нужна миграция vinteo-v1 на версию 2");
  if (raw !== undefined && portable && local.version !== 1) throw new ProfileError("version", file);
  if (raw !== undefined && schema !== (local.schema ?? "vinteo-v1") &&
      (!portable || !resolveSchema(root, String(local.schema ?? "vinteo-v1"), files).portable))
    throw new ProfileError("schema", file);
  if (!portable && !hasLimits((raw === undefined ? overrides : local).planDelivery))
    throw new ProfileError("planDelivery", file);
  const defaults = { ...(profile.planDelivery && {planDelivery:profile.planDelivery}), version: portable ? 1 : 2, schema, project: { language: "ru" }, workflow: profile.workflow };
  const disk = merge(file, defaults, local, fields);
  if (!portable && raw !== undefined) validateVinteo(disk, file, !!profile.planDelivery);
  const project = merge(file, disk, overrides, fields, "", !portable && raw !== undefined);
  if (!portable) validateVinteo(project, file, raw !== undefined || !!profile.planDelivery);
  const config = merge(file, project, trusted, fields, "", true);
  if (!portable) validateVinteo(config, file, true);
  if (record(config.planDelivery) && (!config.planDelivery.allowed || !config.planDelivery.epicMerge))
    throw new ProfileError("planDelivery", file);
  if (record(config.size) && Number(config.size.warning) > Number(config.size.limit ?? 400)) throw new ProfileError("size.warning", file);
  const scopes = record(config.scopes) ? config.scopes : { project: {} };
  if (!Object.hasOwn(scopes, String(config.defaultScope ?? Object.keys(scopes)[0]))) throw new ProfileError("defaultScope", file);
  return { config, profile, portable, configRevision: raw === undefined ? null : revision(raw) };
}

// Дополнительные правила начала работы нельзя подтвердить одной записью о поставке этапа.
export function startPolicy(config: {version?: number; workflow?: Data; provider?: Data}, portable: boolean) {
  const { workflow = {}, provider } = config;
  const mode = workflow.delivery ?? "mr";
  const type = provider?.type ?? "gitlab";
  const supported = config.version === 2 ? !portable && type === "gitlab" && (mode === "mr" || mode === "commit") :
    (type === "github" && mode === "pr") || (type === "gitlab" && mode === "mr") ||
    (type === "local" && mode === "commit") || (type === "manual" && mode === "manual");
  if (!supported) return "UNSUPPORTED_DELIVERY";
  if (portable && (workflow.requirePlanApproval || workflow.requirePlanMerge)) return "PLAN_APPROVAL_UNKNOWN";
  if ((workflow.requireStageMerge || workflow.requireSuccessfulCI) && !["pr","mr"].includes(String(mode)))
    return "UNSUPPORTED_RULE";
  return undefined;
}
