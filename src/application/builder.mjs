import { creationRestriction } from "./document.js";
import { strategyKeys } from "../core/strategy.js";
import { normalizePaths } from "../core/admission.js";
import { captureChanges, lockedAsync } from "../storage/managed-files.js";
import { position } from "../storage/transactions.mjs";
import { readBinding } from "../storage/git-registry.js";
import { environment, hash, permission, mutate, success, blocked, unknown } from "./enroll.mjs";
import { listSchemas, validId, record } from "../schemas/registry.js";
import { resolveType } from "../schemas/types.js";
import { loadSchema } from "../schemas/registry.js";
import { profileFiles } from "../storage/profiles.mjs";
import { writeManaged } from "./managed-write.mjs";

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
async function prepare(base, env, snap, input, lock, preview) {
  if (!input.name?.trim() || !input.issue?.trim() || !input.slug?.trim())
    return { ...blocked("INVALID_INPUT"), message: "Укажите название, задачу и короткое имя." };
  const misplaced = strategyKeys.find(key => Object.hasOwn(input, key));
  if (misplaced) return { ...blocked("INVALID_FIELD"), field: misplaced,
    message: "Укажите " + misplaced + " в composition.strategy." };
  for (const [prefix, value] of [["", input], ["composition.", input.composition]]) {
    if (value?.schemaVersion !== undefined && value.schemaVersion !== 4)
      return { ...blocked("V4_REQUIRED"), field: prefix + "schemaVersion" };
  }
  const options = buildInput(input, snap, base.settings);
  const change = await captureChanges(lock, () => base.api.create(options));
  const { id, path, revision: localRevision } = change.result;
  const text = change.files.find((f) => f.path === path).after;
  const resolved = base.api.resolveDocument(text);
  const { plan, diagnostics } = resolved.parsed;
  if (!plan || diagnostics.length) return { ...blocked("INVALID_DOCUMENT"), diagnostics };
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
  const digest = hash([
    options,
    input.actor,
    base.settings,
    base.trusted,
    snap?.digest,
    position(base.root),
    change.files,
    change.dirs,
  ]);
  const restriction = creationRestriction(resolved);
  const decision = restriction ? blocked(restriction) : !env
    ? blocked("ENROLL_REQUIRED")
    : snap.protocol !== 2
      ? blocked("UPGRADE_REQUIRED")
      : await permission(env, { actor: input.actor, plan: id }, "coordinator", "create", localRevision);
  base.check();
  if (
    preview &&
    env &&
    (snap.state.phase !== "active" || (await env.registry.read(env.project)).digest !== snap.digest)
  )
    return unknown("STALE_SNAPSHOT");
  if (preview)
    return success({
      id,
      path,
      text,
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
    result: { id, path, slug: options.slug },
  };
}
async function save(base, input, preview) {
  const env = environment(base);
  const { key, composition: c } = input;
  if (!validId(key) || !record(c)) return blocked("INVALID_PRESET");
  return mutate(
    env,
    "savePreset",
    preview ? { ...input, operationId: "preview-" + hash(input), dryRun: true } : input,
    async (snap) => {
      if (snap.protocol !== 2) return blocked("UPGRADE_REQUIRED");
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
      const digest = hash([snap.digest, base.settings, base.trusted, input.actor, preset]);
      const allowed = await permission(env, { actor: input.actor }, "coordinator", "savePreset", digest);
      if (allowed.status !== "READY") return allowed;
      if (!preview && digest !== input.digest) return blocked("STALE_PREVIEW");
      (snap.state.builderPresets ??= {})[key] = preset;
      return success({ digest, preset });
    },
  );
}
export function builder(base) {
  const { root, settings, storage } = base;
  const connection = () => (readBinding(root) ? environment(base) : null);
  const safe = (fn) => async (input) => {
    try {
      return await fn(structuredClone(input));
    } catch (e) {
      if (e.field === "planDelivery")
        return {
          ...blocked("INVALID_FIELD"),
          field: e.field,
          message: "Проверьте разрешённые способы поставки. Для enterprise требуется коммит или MR.",
        };
      if (e.message === "UNKNOWN_PRESET") return blocked(e.message);
      if (
        /^Проверьте параметры плана|^Уже существует |^Проверьте --scope|^Проверьте SHA базы/.test(e.message)
      )
        return { ...blocked("INVALID_INPUT"), message: e.message };
      return e.field
        ? { ...blocked("INVALID_FIELD"), field: e.field, message: e.message }
        : unknown("BUILDER_UNAVAILABLE");
    }
  };
  return {
    async catalog() {
      const env = connection(),
        snap = env && (await env.registry.read(env.project));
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
      return structuredClone({
        presets: presets(snap, settings).filter((p) =>
          schemas.includes(p.composition.schema ?? settings.schema),
        ),
        enterpriseSchemas,
        deliveryKinds: settings.planDelivery?.allowed ?? ["direct-" + (settings.workflow?.delivery ?? "mr")],
        schemas,
        types: settings.composition?.allowed?.types ?? [
          "feature",
          "bugfix",
          "migration",
          "refactoring",
          "research",
        ],
        scopes: [...storage.owners.keys()],
        base: storage.base,
        scope: storage.scope,
        defaults: settings.composition?.defaults ?? {},
        target: settings.git.target.replace(/^refs\/heads\//, ""),
        delivery: settings.workflow?.delivery ?? "mr",
        schema: settings.schema,
        protocol: snap?.protocol ?? 0,
        required: settings.composition?.required ?? {},
        maxParallel: settings.composition?.maxParallel,
        actors: Object.keys(settings.composition?.actors ?? {}),
      });
    },
    sections({ schema, type }) {
      if (!validId(schema) || !validId(type)) throw Error("INVALID_FIELD");
      return resolveType(loadSchema(root, schema), type, profileFiles(root)).profile.sections;
    },
    preview: safe(async (input) => {
      const env = connection();
      return lockedAsync(root, async (lock) =>
        prepare(base, env, env && (await env.registry.read(env.project)), input, lock, true),
      );
    }),
    create: safe((input) => {
      if (!input.digest || input.dryRun) return blocked("PREVIEW_REQUIRED");
      const env = environment(base);
      return writeManaged(env, "builderCreate", input, (snap, lock) =>
        prepare(base, env, snap, input, lock, false),
      );
    }),
    previewPreset: safe((input) => save(base, input, true)),
    savePreset: safe((input) => save(base, input, false)),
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
  const binding = readBinding(root);
  if (settings.version === 2 && !binding)
    issues.push({
      path,
      code: "ENROLL",
      action: "Для управляемых планов сначала выполните enroll --dry-run.",
    });
  if (binding && (!binding.active || binding.external)) {
    issues.push({
      path,
      code: "UNKNOWN",
      action: "Проверьте подключение и внешний источник через доверенный клиент.",
    });
    return { issues, status: "UNKNOWN" };
  }
  if (binding?.active && !binding.external) {
    const { localRegistry } = await import("../storage/git-registry.js");
    const snap = await localRegistry(root, binding.project).read(binding.project);
    if (snap.state.phase !== "active" || Object.keys(snap.state.open).length)
      issues.push({ path, code: "RECOVERY", action: "Завершите незакрытые операции реестра до переноса." });
    if (snap.protocol === 1)
      issues.push({
        path,
        code: "PROTOCOL",
        action: "Проверьте upgrade-registry --dry-run перед созданием v4.",
      });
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
            doc.schemaVersion === 2
              ? "Для перехода на v4 сначала просмотрите перенос v2 → v3 через migrate-composition."
              : "План может остаться в v3. Для переноса проверьте migrate-composition --schema-version 4 --dry-run.",
        });
      }
    } catch {
      issues.push({ path, code: "CATALOG", action: "Выполните doctor и проверьте документы и настройки." });
    }
  }
  return { issues, status: issues.some((i) => !["V2", "V3"].includes(i.code)) ? "BLOCKED" : "READY" };
}
