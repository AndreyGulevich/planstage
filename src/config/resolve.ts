import { mergeCompositionSettings } from "./composition.js";
import { branch, deliveryKinds, mergeKinds, hasLimits, integrations, enterpriseKinds } from "../core/strategy.js";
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
  planDelivery: { allowed: choices(deliveryKinds), epicMerge: (v: unknown) => Array.isArray(v) && (!v.length || choices(mergeKinds)(v)) },
  version: one(2), schema: validId, schemaVersion: one(2), agents: array(validId), defaultScope: validId,
  project: { type: one("generic", "game", "node"), name: str, owner: str, language: one("ru", "en") },
  storage: { plans: path, assets: path, template: path, integrations: path, related: array(path) },
  scopes: { "*": { root: (v: unknown) => v === "." || path(v), plans: path, assets: path, template: path, area: str, owner: str, format: one("feature", "sdk") } },
  git: { base: str, target: str, branches: { plan: str, stage: (v: unknown) => str(v) && String(v).includes("{stage}") && !/[|\s`]/.test(String(v)) } },
  workflow: { delivery: one("commit", "mr", "pr", "manual"), ...Object.fromEntries(rules.map(key => [key, one(true)])) },
  provider: { type: one("local", "gitlab", "github", "manual") },
  size: { limit, warning: limit, analyzer: one("typescript", "git") },
  contracts: { requireRevision: one(true), requireTraceability: one(true) }
};

const enterpriseShape = {
  ...shape,
  coordination: {mode: one("single-owner")},
  planDelivery: {
    allowed: choices(enterpriseKinds),
    epicMerge: (v: unknown) => Array.isArray(v) && (!v.length || choices(integrations)(v))
  }
};

function validateEnterprise(selected: Data, file: string, restricted = false) {
  const { workflow, provider, git, planDelivery } = selected;
  if (selected.coordination !== undefined && (!record(selected.coordination) || selected.coordination.mode !== "single-owner"))
    throw new ProfileError("coordination.mode", file);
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
    if (!prefix && key === "composition") result[key] = mergeCompositionSettings(prior, value);
    else if (record(rule) && record(value)) result[key] = merge(file, record(prior) ? prior : {}, value, rule, field + ".", lock);
    else if (prefix === "planDelivery." && Array.isArray(prior) && typeof rule === "function" && rule(value)) {
      const common = prior.filter(v => (value as unknown[]).includes(v));
      if (!common.length && key !== "epicMerge") throw new ProfileError(field, file);
      result[key] = common;
    } else if (typeof rule !== "function" || !rule(value) || (lock && prior !== undefined && JSON.stringify(prior) !== JSON.stringify(value)))
      throw new ProfileError(field, file);
    else result[key] = prefix === "planDelivery." ? structuredClone(value) : value;
  }
  return result;
}

export const resolveConfig = (root: string, overrides?: Data, trusted?: Data) => resolveProject(root, overrides, trusted).config;

export function resolveProject(root: string, overrides: Data = {}, trusted: Data = {}, files = profileFiles(root), documentSchema?: string, version?: number): { config: Data; profile: ReturnType<typeof resolveSchema>['profile']; portable: boolean; configRevision: ReturnType<typeof revision> | null } {
  const file = files.config;
  const raw = files.read(file);
  const local = raw === undefined ? {} : yaml(raw, file);
  const projectSchema = String(trusted.schema ?? overrides.schema ?? local.schema ?? "enterprise");
  const schema = documentSchema ?? projectSchema;
  if (documentSchema !== undefined && trusted.schema !== undefined && trusted.schema !== schema)
    throw new ProfileError("schema", file);
  const ownSchema = (settings: Data) => documentSchema === undefined ? settings :
    Object.fromEntries(Object.entries(settings).filter(([key]) => key !== "schema"));
  const { profile, portable } = resolveSchema(root, schema, files);
  if (schema !== projectSchema && portable !== resolveSchema(root, projectSchema, files).portable) {
    if (version !== 4) throw new ProfileError("schema", file, "Для смены семейства нужен формат v4");
    // Сначала проверяем проект вместе с доверенной политикой. Меняется только профиль документа.
    const base = resolveProject(root, overrides, trusted, files);
    const config: Data = { ...base.config, schema };
    const workflow: Data = { ...config.workflow as Data, ...profile.workflow };
    const limits = config.planDelivery as {allowed:string[]; epicMerge:string[]} | undefined;
    if (portable) {
      workflow.delivery = limits!.allowed.some(k => k.endsWith("-mr")) ? "mr" : "commit";
      if (workflow.delivery === "commit") config.provider = {type:"local"};
    } else {
      const delivery = workflow.delivery;
      delete workflow.delivery;
      Object.assign(workflow, {requirePlanApproval:true, requirePlanMerge:true, requireFinalAcceptance:true});
      const git = config.git as Data;
      config.git = {...git, base:"origin/" + String(git.target).slice(11)};
      config.provider = {type:"gitlab"};
      delete config.schemaVersion;
      const epicMerge = (limits?.epicMerge ?? []).filter(k => integrations.includes(k) &&
        (!profile.planDelivery || profile.planDelivery.epicMerge.includes(k)) &&
        !(workflow.requireSuccessfulCI && k === "git"));
      const allowed = (limits?.allowed ?? ["direct-" + delivery]).filter(k =>
        enterpriseKinds.includes(k) && (!profile.planDelivery || profile.planDelivery.allowed.includes(k)) &&
        (!k.startsWith("epic-") || epicMerge.length) &&
        !(k.endsWith("-commit") && (workflow.requireStageMerge || workflow.requireSuccessfulCI)));
      config.planDelivery = {allowed, epicMerge:allowed.some(k => k.startsWith("epic-")) ? epicMerge : []};
    }
    config.workflow = workflow;
    if (!portable) validateEnterprise(config, file);
    return { ...base, config, profile, portable };
  }
  const fields = portable ? shape : enterpriseShape;
  if ((raw === undefined ? overrides.version ?? (portable ? 2 : undefined) : local.version) !== 2)
    throw new ProfileError("planDelivery.version", file, "Нужна миграция на версию 2 (migrate-delivery)");
  if (raw !== undefined && projectSchema !== (local.schema ?? "enterprise") &&
      (!portable || !resolveSchema(root, String(local.schema ?? "enterprise"), files).portable))
    throw new ProfileError("schema", file);
  if (!portable && !hasLimits((raw === undefined ? overrides : local).planDelivery))
    throw new ProfileError("planDelivery", file);
  const defaults = { ...(profile.planDelivery && {planDelivery:profile.planDelivery}), version: 2, schema, project: { language: "ru" },
    ...(portable && {git:{target:"refs/heads/main"},provider:{type:"local"}}),
    workflow: portable ? {delivery:"commit", ...profile.workflow} : profile.workflow };
  const disk = merge(file, defaults, ownSchema(local), fields);
  if (!portable && raw !== undefined) validateEnterprise(disk, file, !!profile.planDelivery);
  const project = merge(file, disk, ownSchema(overrides), fields, "", !portable && raw !== undefined);
  if (!portable) validateEnterprise(project, file, raw !== undefined || !!profile.planDelivery);
  if (portable && trusted.planDelivery && !project.planDelivery)
    project.planDelivery = {allowed:["direct-" + (project.workflow as Data).delivery], epicMerge:[]};
  const config = merge(file, project, ownSchema(trusted), fields, "", true);
  if (portable) {
    const target = (config.git as Data).target;
    if (typeof target !== "string" || !target.startsWith("refs/heads/") || !branch(target.slice(11)))
      throw new ProfileError("git.target", file);
  }
  if (!portable) validateEnterprise(config, file, true);
  if (record(config.planDelivery) && (!Array.isArray(config.planDelivery.allowed) || !Array.isArray(config.planDelivery.epicMerge) ||
      (config.planDelivery.allowed.some(key => key.startsWith("epic-")) && !config.planDelivery.epicMerge.length)))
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
  const supported = !portable ? type === "gitlab" && (mode === "mr" || mode === "commit") :
    (type === "github" && mode === "pr") || (type === "gitlab" && mode === "mr") ||
    (type === "local" && mode === "commit") || (type === "manual" && mode === "manual");
  if (!supported) return "UNSUPPORTED_DELIVERY";
  if (portable && (workflow.requirePlanApproval || workflow.requirePlanMerge)) return "PLAN_APPROVAL_UNKNOWN";
  if ((workflow.requireStageMerge || workflow.requireSuccessfulCI) && !["pr","mr"].includes(String(mode)))
    return "UNSUPPORTED_RULE";
  return undefined;
}
