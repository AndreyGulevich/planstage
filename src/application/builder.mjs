import { creationOwner } from "./owner.mjs";
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { runOperation } from "./operations.mjs";
import { actorContext, actorEnvironment } from "./actor.mjs";
import { installation, refusal } from "./installation.js";
import { creationRestriction } from "./document.js";
import { deliveryKind, deliveryKinds, mergeKinds, strategyKeys } from "../core/strategy.js";
import { compose } from "../config/composition.js";
import { resolveProject } from "../config/resolve.js";
import { safe, stat } from "../config/roots.mjs";
import { normalizePaths } from "../core/admission.js";
import { captureChanges, lockedAsync } from "../storage/managed-files.js";
import { position } from "../storage/transactions.mjs";
import { readBinding } from "../storage/git-registry.js";
import { checkCreateHead, externalRefusal, environment, hash, mutate, success, blocked, unknown } from "./enroll.mjs";
import { listSchemas, validId, record, ProfileError } from "../schemas/registry.js";
import { resolveType } from "../schemas/types.js";
import { loadSchema } from "../schemas/registry.js";
import { profileFiles } from "../storage/profiles.mjs";
import { activeDraft } from "./enroll.mjs";
import { writeManaged } from "./managed-write.mjs";

const builtinTypes = ["feature", "bugfix", "migration", "refactoring", "research"];
const executionModes = ["sequential", "parallel"];

function ifAllowed(resolve) {
  try { return resolve(); }
  catch (error) {
    if (!(error instanceof ProfileError)) throw error;
  }
}

function planningProfile(base, schema, files, localTypes, target) {
  const { config, profile } = resolveProject(base.root, base.overrides, base.trusted, files, schema, 4);
  const settings = config.composition ?? {};
  const required = {
    ...(settings.required?.review && { review: settings.required.review }),
    ...(settings.required?.acceptance && { acceptance: settings.required.acceptance }),
  };
  const types = (settings.allowed?.types ?? [...builtinTypes, ...localTypes]).filter(type => {
    if (profile.family === "enterprise" && type !== "feature") return false;
    try {
      resolveType(profile, type, files);
      return true;
    } catch { return false; }
  });
  const modes = settings.allowed?.execution ?? executionModes;
  const selectors = { schemaVersion: 4, schema, ...required, type: types[0],
    execution: { mode: modes[0], maxParallel: 1 } };
  const resolve = fields => ifAllowed(() => compose(config, base.trusted, fields));
  const epic = target === "planstage-catalog" || target.startsWith("planstage-catalog/")
    ? "planstage-catalog-other" : "planstage-catalog";
  const configured = settings.defaults ?? {};
  let firstStrategy;
  const epicMergeByKind = {};
  const allowedDeliveries = [];
  for (const kind of deliveryKinds) {
    const [scope, delivery] = kind.split("-");
    const choices = scope === "epic" ? mergeKinds : [undefined];
    for (const epicMerge of choices) {
      const input = { delivery, target, ...(epicMerge && { epic, epicMerge }) };
      const strategy = resolve({ ...selectors, strategy: input })?.strategy;
      if (!strategy || deliveryKind(strategy) !== kind) continue;
      firstStrategy ??= strategy;
      if (!allowedDeliveries.includes(kind)) allowedDeliveries.push(kind);
      if (epicMerge) (epicMergeByKind[kind] ??= []).push(epicMerge);
    }
  }
  const defaults = {};
  const strategy = resolve(selectors)?.strategy;
  if (strategy) defaults.strategy = strategy;
  const defaultType = configured.type ?? "feature";
  if (types.includes(defaultType)) defaults.type = defaultType;
  const mode = configured.execution?.mode ?? "sequential";
  const resolved = resolve({
    ...selectors, strategy: strategy ?? firstStrategy ?? {},
    ...(modes.includes(mode) && { execution: {} }),
  });
  defaults.execution = modes.includes(mode) ? resolved?.execution ?? {} : {};
  defaults.review = resolved?.review ?? { plan: "optional", stage: "optional", independent: false, ...configured.review, ...required.review };
  defaults.acceptance = resolved?.acceptance ?? { automated: "optional", manual: "optional", ...configured.acceptance, ...required.acceptance };
  return {
    issueSection: profile.family === "enterprise" ? "passport" : "goal",
    types, executionModes: modes, maxParallel: settings.maxParallel,
    deliveryKinds: allowedDeliveries, epicMergeByKind, defaults, required,
  };
}

function planningTypes(files, root) {
  try {
    const folder = safe(root, dirname(dirname(files.type("feature"))));
    return (stat(folder)?.isDirectory() ? readdirSync(folder) : [])
      .filter(id => validId(id) && !builtinTypes.includes(id));
  } catch { return []; }
}

function planningCatalog(base, schemas, target) {
  const files = profileFiles(base.root);
  const typeNames = planningTypes(files, base.root);
  const profiles = {};
  for (const schema of schemas) {
    const profile = ifAllowed(() => planningProfile(base, schema, files, typeNames, target));
    if (profile) profiles[schema] = profile;
  }
  return { target, profiles };
}

const names = [
  ["team-feature", "Командная разработка", "feature", "standard", "pr", true],
  ["quick-fix", "Быстрое исправление", "bugfix", "lightweight", "commit", false],
  ["safe-migration", "Безопасная миграция", "migration", "strict", "mr", true],
  ["refactor", "Рефакторинг", "refactoring", "standard", "pr", false],
  ["research", "Исследование", "research", "lightweight", "commit", true],
  ["solo-feature", "Функция для одного", "feature", "standard", "commit", false],
];
const builtin = names.map(([key, label, type, schema, delivery, parallel]) => ({
  key,
  label,
  composition: {
    schema,
    type,
    strategy: { delivery },
    execution: { mode: parallel ? "parallel" : "sequential", maxParallel: parallel ? 2 : 1 },
    actors: { count: parallel ? "multiple" : "single", assignment: "self" },
    review: { stage: schema === "lightweight" ? "optional" : "required" },
    acceptance: { automated: "required", manual: schema === "strict" ? "required" : "optional" },
  },
}));
function presets(snap, settings) {
  const local = Object.entries(settings.composition?.presets ?? {}).map(([key, composition]) => ({
    key,
    label: key,
    composition,
  }));
  const items = new Map();
  for (const entry of [...builtin, ...local, ...Object.values(snap?.state.builderPresets ?? {})]) {
    const composition = structuredClone(entry.composition);
    for (const [key, required] of Object.entries(settings.composition?.required ?? {}))
      composition[key] = { ...composition[key], ...required };
    items.set(entry.key, { ...entry, composition });
  }
  return [...items.values()];
}
export function misplacedStrategy(input) {
  const misplaced = strategyKeys.find(key => Object.hasOwn(input, key));
  if (misplaced) return { ...blocked("INVALID_FIELD"), field: misplaced,
    message: "Укажите " + misplaced + " в composition.strategy." };
}

// Наличие клиента означает только возможность получить факты. Проверка
// конкретной редакции или SHA остаётся обязательной на соответствующем шаге.
export function checkWarnings(base, {parsed, profile}) {
  return missingChecks(base,parsed.plan.composition,profile.family === "enterprise");
}

function missingChecks({verifyChecks, provider, settings}, composition, enterprise) {
  if (verifyChecks) return [];
  const defaults = settings.composition?.defaults;
  const review = {...defaults?.review, ...composition.review};
  const acceptance = {...defaults?.acceptance, ...composition.acceptance};
  const delivery = composition.strategy?.delivery ?? defaults?.strategy?.delivery ?? settings.workflow?.delivery ?? "mr";
  const remote = typeof provider?.inspect === "function" &&
    ((delivery === "mr" && provider.type === "gitlab") ||
     (delivery === "pr" && provider.type === "github"));
  const approval = enterprise && provider?.type === "gitlab" &&
    typeof provider.capture === "function";
  return [
    ["reviewPlan", review.plan, approval && !review.independent],
    ["reviewStage", review.stage, remote && !review.independent],
    ["automated", acceptance.automated, remote],
    ["manual", acceptance.manual, false],
  ].filter(([, requirement, available]) => requirement === "required" && !available)
    .map(([kind]) => ({kind, reason:"CHECK_EVIDENCE_REQUIRED"}));
}

function registryAction(state) {
  switch (state.kind) {
    case "connected": return "Реестр подключён. Для новых планов используется v4.";
    case "legacy": return "Используйте прежнюю версию PlanStage с исходным реестром.";
    case "uncertain": return "Проверьте манифест, привязку и доступность исходного реестра.";
    case "local-v2": return "Продолжайте локальную работу с v2. Автоматический перенос в v4 недоступен.";
    default: return "В Git без планов выполните init. Для клона с планами подключите общий источник через API. Для черновиков v3/v4 без результатов возможен отдельный старт после init --independent --dry-run.";
  }
}

export function buildInput(input, snap, settings) {
  const { name, slug, issue, scope, base, sections, stageFiles } = input;
  const { preset, ...fields } = input.composition ?? {};
  const selected = presets(snap, settings).find((p) => p.key === preset);
  if (preset !== undefined && !selected) throw Error("UNKNOWN_PRESET");
  const composition = structuredClone(selected?.composition ?? {});
  for (const [key, value] of Object.entries(fields)) {
    if (!validId(key) && !["schemaVersion"].includes(key)) throw Error("INVALID_FIELD");
    composition[key] = record(value) ? { ...composition[key], ...value } : value;
  }
  return {
    name,
    slug,
    issue,
    scope,
    base,
    sections,
    stageFiles,
    ...(input.passport && {passport:structuredClone(input.passport)}),
    composition: { ...composition, schemaVersion: 4 },
  };
}
async function prepare(base, env, snap, input, lock, preview, selected) {
  const missingHead = checkCreateHead(base.root);
  if (missingHead) return missingHead;
  if (!input.name?.trim() || !input.issue?.trim() || !input.slug?.trim())
    return { ...blocked("INVALID_INPUT"), message: "Укажите название, задачу и короткое имя." };
  const invalid = misplacedStrategy(input);
  if (invalid) return invalid;
  for (const [prefix, value] of [["", input], ["composition.", input.composition]]) {
    if (value?.schemaVersion !== undefined && value.schemaVersion !== 4)
      return { ...blocked("V4_REQUIRED"), field: prefix + "schemaVersion" };
  }
  const owner = await creationOwner(base,input);
  if (owner.status) return owner;
  const options = buildInput(input, snap, base.settings);
  Object.assign(options.composition,owner);
  const change = await captureChanges(lock, () => base.api.create(options));
  const { id, path, revision: localRevision } = change.result;
  const text = change.files.find((f) => f.path === path).after;
  const resolved = base.api.resolveDocument(text);
  const { plan, diagnostics } = resolved.parsed;
  if (!plan || diagnostics.length) return { ...blocked("INVALID_DOCUMENT"), diagnostics };
  if (env?.binding.draftsOnly && !activeDraft(plan)) return blocked("INVALID_DRAFT");
  for (const s of plan.stages) {
    if (["Retired", "Group"].includes(s.status)) continue;
    try {
      const files = normalizePaths(plan.stageFiles[s.id] ?? []);
      if (!files.length && plan.composition.execution.mode === "parallel")
        return { ...blocked("STAGE_FILES"), field: s.id };
    } catch {
      return { ...blocked("INVALID_PATH"), field: s.id };
    }
  }
  if (snap && (snap.state.tracked.includes(id) || snap.state.legacy[id] || snap.state.migrated.includes(id)))
    return blocked("DUPLICATE_ID");
  const warnings = checkWarnings(base,resolved);
  const digest = hash([
    options,
    warnings,
    selected.actorDigest,
    base.settings,
    base.trusted,
    snap?.digest,
    position(base.root),
    change.files,
    change.dirs,
  ]);
  const restriction = creationRestriction(resolved);
  const decision = restriction ? blocked(restriction) : env ? success({}) : blocked("INIT_REQUIRED");
  base.check();
  if (
    preview &&
    env &&
    (snap.state.phase !== "active" || (await env.registry.read(env.project)).digest !== snap.digest)
  )
    return unknown("STALE_SNAPSHOT");
  selected.guardActor();
  if (preview)
    return success({
      id,
      path,
      localRevision,
      text,
      warnings,
      digest,
      files: change.files,
      canCreate: decision.status === "READY",
      restrictions: decision.reasons,
      ...(restriction === "PLAN_APPROVAL_UNKNOWN" && {
        message: "Для обязательной проверки согласования или слияния плана выберите схему семейства enterprise.",
      }),
      composition: plan.composition,
    });
  if (decision.status !== "READY") return decision;
  if (input.digest !== digest) return blocked("STALE_PREVIEW");
  return {
    change,
    plan: id,
    localRevision,
    exclusive: true,
    effect: { track: true },
    result: { id, path, slug: options.slug, warnings, ...owner },
    ...owner,
  };
}
async function save(base, input, preview, selected) {
  const env = actorEnvironment(environment(base), selected);
  const { key, composition: c } = input;
  if (!validId(key) || !record(c)) return blocked("INVALID_PRESET");
  return mutate(
    env,
    "savePreset",
    preview ? { ...input, dryRun: true } : input,
    async (snap) => {
      if (
        presets(snap, base.settings).some((p) => p.key === key) ||
        Object.hasOwn(base.settings.composition?.presets ?? {}, key)
      )
        return blocked("DUPLICATE_PRESET");
      const selector = structuredClone(c);
      if (selector.actors?.assignment === "planned") selector.actors.owners = {};
      const { schema, type, execution, actors, review, strategy, acceptance } = base.api.resolveComposition({
        ...selector,
        schemaVersion: 4,
      }).composition;
      const preset = {
        key,
        label: key,
        composition: {
          schema,
          type,
          execution,
          actors: { count: actors.count, assignment: actors.assignment },
          review,
          strategy: { delivery: strategy.delivery },
          acceptance,
        },
      };
      const digest = hash([snap.digest, base.settings, base.trusted, selected.actorDigest, preset]);
      selected.guardActor();
      if (!preview && digest !== input.digest) return blocked("STALE_PREVIEW");
      (snap.state.builderPresets ??= {})[key] = preset;
      return success({ digest, preset });
    },
  );
}
async function createDraft(base,input,selected,guards) {
  if (!input.digest || input.dryRun) return blocked("PREVIEW_REQUIRED");
  const env = {...actorEnvironment(environment(base),selected),generateOperationId:input.operationId===undefined};
  return runOperation(env,"builderCreate",input,command =>
    writeManaged(env,"builderCreate",command,(snap,lock) =>
      prepare(base,env,snap,command,lock,false,selected),guards));
}

/**
 * @param {ReturnType<typeof actorContext>} selected
 * @param {import("./planning-types.js").PlanningWriteGuards} guards
 * @returns {Promise<import("./managed-api.js").ManagedResult>}
 */
export async function createPlanningDraft(base,input,selected,guards) {
  return createDraft(base,input,selected,guards);
}

export function builder(base) {
  const { root, settings, storage } = base;
  const connection = () => (readBinding(root) ? environment(base) : null);
  const safe = (fn) => async (input) => {
    let actor;
    const result = decision => ({...decision,...(actor && {actor})});
    try {
      const state = installation(root,base.adapter);
      const denied = refusal(state) ?? (state.binding?.external && await externalRefusal(environment(base)));
      if (denied) return denied;
      const selected = actorContext(base,input.actor);
      actor = selected.actor;
      return result(await fn({...structuredClone(input),actor},selected));
    } catch (e) {
      if (e.message === "ACTOR_REQUIRED") return blocked(e.message);
      if (["ACTOR_SELECTION_INVALID","ACTOR_CHANGED"].includes(e.message))
        return result(unknown(e.message));
      if (e.field === "planDelivery")
        return result({
          ...blocked("INVALID_FIELD"),
          field: e.field,
          message: "Проверьте разрешённые способы поставки. Для enterprise требуется коммит или MR.",
        });
      if (e.message === "UNKNOWN_PRESET") return result(blocked(e.message));
      if (
        /^Проверьте параметры плана|^Уже существует |^Проверьте --scope|^Проверьте SHA базы/.test(e.message)
      )
        return result({ ...blocked("INVALID_INPUT"), message: e.message });
      return result(e.field
        ? { ...blocked("INVALID_FIELD"), field: e.field, message: e.message }
        : unknown("BUILDER_UNAVAILABLE"));
    }
  };
  return {
    async catalog() {
      let state = installation(root,base.adapter), snap;
      if (state.kind === "connected") {
        try {
          const env = environment(base);
          snap = await env.registry.read(env.project);
        } catch (error) {
          state = {kind:error.message === "LEGACY_REGISTRY" ? "legacy" : "uncertain"};
        }
      }
      const enterpriseSchemas = [];
      const schemas = listSchemas(root).filter((id) => {
        if (base.trusted.schema && base.trusted.schema !== id) return false;
        try {
          const allowed = settings.composition?.allowed;
          if (allowed?.schemas && !allowed.schemas.includes(id)) return false;
          if (loadSchema(root, id).family === "enterprise") {
            if (allowed?.types && !allowed.types.includes("feature")) return false;
            enterpriseSchemas.push(id);
          }
          return true;
        } catch {
          return false;
        }
      });
      const target = settings.git.target.replace(/^refs\/heads\//, "");
      return structuredClone({
        presets: presets(snap, settings)
          .filter(p => schemas.includes(p.composition.schema ?? settings.schema))
          .map(p => ({...p, warnings:missingChecks(base,p.composition,
            enterpriseSchemas.includes(p.composition.schema ?? settings.schema))})),
        enterpriseSchemas,
        deliveryKinds: settings.planDelivery?.allowed ?? ["direct-" + (settings.workflow?.delivery ?? "mr")],
        schemas,
        types: settings.composition?.allowed?.types ?? builtinTypes,
        scopes: [...storage.owners.keys()],
        base: storage.base,
        scope: storage.scope,
        defaults: settings.composition?.defaults ?? {},
        target,
        planning: planningCatalog(base, schemas, target),
        delivery: settings.workflow?.delivery ?? "mr",
        schema: settings.schema,
        protocol: snap?.protocol ?? 0,
        registry: {state:state.kind, action:registryAction(state)},
        required: settings.composition?.required ?? {},
        maxParallel: settings.composition?.maxParallel,
        actors: Object.keys(settings.composition?.actors ?? {}),
      });
    },
    sections({ schema, type }) {
      if (!validId(schema) || !validId(type)) throw Error("INVALID_FIELD");
      return resolveType(loadSchema(root, schema), type, profileFiles(root)).profile.sections;
    },
    preview: safe(async (input, selected) => {
      const env = connection();
      return lockedAsync(root, async (lock) =>
        prepare(base, env, env && (await env.registry.read(env.project)), input, lock, true, selected),
      );
    }),
    create: safe((input, selected) => createDraft(base,input,selected)),
    previewPreset: safe((input, selected) => save(base, input, true, selected)),
    savePreset: safe((input, selected) => runOperation(actorEnvironment(environment(base),selected),
      "savePreset", input, command => save(base, command, false, selected))),
  };
}

export async function migrationReport(root) {
  const { migrateDelivery } = await import("./migrate-delivery.js");
  const { configPath } = await import("../storage/profiles.mjs");
  const { read } = await import("../storage/transactions.mjs");
  const { yaml } = await import("../schemas/registry.js");
  const path = configPath(root);
  const raw = read(root, path);
  const settings = raw ? yaml(raw, path) : {};
  const issues = [];
  if (settings.schema === "vinteo-v1")
    issues.push({
      path,
      code: "OLD_SCHEMA",
      action: "В отдельной копии проверьте замену имени схемы на enterprise перед описью.",
    });
  if (!issues.length && settings.version !== 2) {
    try {
      const inventory = migrateDelivery(root, { inventory: true });
      for (const problem of inventory.blockers) {
        const [file, ...detail] = problem.split(" — ");
        issues.push({ path: file, code: "CATALOG", action: detail.join(" — ") || problem });
      }
      if (!inventory.blockers.length)
        issues.push({
          path,
          code: "V1",
          action: "Согласуйте карту поставок и выполните migrate-delivery --dry-run с картой.",
        });
    } catch (error) {
      issues.push({ path, code: "INVENTORY", action: error.message });
    }
  }
  const manifest = path.replace(/config\.yaml$/, "manifest.json");
  const { adapters } = await import("../agents/adapters.js");
  for (const file of [manifest, ...adapters.map((a) => a.directory + "/.planstage.json")]) {
    try {
      const body = read(root, file);
      if (body !== null && JSON.parse(body).version === "0.6.1")
        issues.push({
          path: file,
          code: "MANIFEST",
          action: "Пересоздайте управляемые файлы в отдельной копии и сверьте хеши.",
        });
    } catch {
      issues.push({
        path: file,
        code: "MANIFEST_INVALID",
        action: "Проверьте доступность и формат манифеста.",
      });
    }
  }
  const state = settings.version === 2 ? installation(root) : undefined;
  const binding = state?.binding;
  if (state?.kind === "legacy")
    issues.push({ path, code: state.reason, action: registryAction(state) });
  if (state?.kind === "uncertain") {
    issues.push({ path, code: state.reason, action: registryAction(state) });
    return { issues, status: "UNKNOWN" };
  }
  if (state?.kind === "needs-init")
    issues.push({ path, code: state.reason, action: registryAction(state) });
  if (state?.kind === "connected" && binding) {
    const { localRegistry } = await import("../storage/git-registry.js");
    const snap = await localRegistry(root, binding.project).read(binding.project);
    if (snap.state.phase !== "active" || Object.keys(snap.state.open).length)
      issues.push({ path, code: "RECOVERY", action: "Завершите незакрытые операции реестра до переноса." });
  }
  if (settings.version === 2) {
    const { createPlanStage } = await import("../index.js");
    try {
      const api = createPlanStage({ root });
      for (const plan of ["active", "blocked", "verifying", "completed", "cancelled"].flatMap((status) =>
        api.list({ status }),
      )) {
        if (!plan.id) {
          issues.push({ path: plan.path, code: "MISSING_ID", action: "Восстановите ID в паспорте плана и повторите опись." });
          continue;
        }
        const doc = api.locate(plan.id);
        if (doc.schemaVersion === 4) continue;
        issues.push({
          path: doc.path,
          code: "V" + doc.schemaVersion,
          action:
            state.kind !== "connected" ? registryAction(state) :
              doc.schemaVersion === 2 ? "Для перехода на v4 сначала просмотрите перенос v2 → v3 через migrate-composition." :
              "План может остаться в v3. Для переноса проверьте migrate-composition --schema-version 4 --dry-run.",
        });
      }
    } catch {
      issues.push({ path, code: "CATALOG", action: "Выполните doctor и проверьте документы и настройки." });
    }
  }
  return { issues, status: issues.some((i) => !["V2", "V3"].includes(i.code)) ? "BLOCKED" : "READY" };
}
