import { resolveStrategy } from "./strategy.js";
import type { StrategyInput } from "../core/strategy.js";
import { record, type Data } from "../schemas/registry.js";
import { ownedShape, v4Shape, checkComposition, actorId, allowedShapes, check, fail, map, one, planShape, positive, requiredShape, text, validId, type Composition } from "../core/composition.js";
export type { ActorCategory, ActorMode, Composition, Requirement } from "../core/composition.js";

const localFields = ["projectId", "actors", "defaults", "presets", "allowed", "required", "maxParallel"];

export function compositionSettings(input: unknown): Data {
  const value = map(input, "composition");
  for (const key of Object.keys(value)) if (!localFields.includes(key)) fail(key);
  if ("projectId" in value && !text(value.projectId)) fail("projectId");
  if ("maxParallel" in value && !positive(value.maxParallel)) fail("maxParallel");
  if ("defaults" in value) check(map(value.defaults, "defaults"), planShape, "defaults.");
  for (const [key, preset] of Object.entries(map(value.presets ?? {}, "presets"))) {
    if (!validId(key)) fail("presets." + key);
    check(map(preset, "presets." + key), planShape, "presets." + key + ".");
  }
  if ("required" in value) check(map(value.required, "required"), requiredShape, "required.");
  for (const [key, list] of Object.entries(map(value.allowed ?? {}, "allowed"))) {
    const valid = Object.hasOwn(allowedShapes, key) ? allowedShapes[key as keyof typeof allowedShapes] : undefined;
    if (!valid || !Array.isArray(list) || !list.length || list.length !== new Set(list).size || !list.every(valid)) fail("allowed." + key);
  }
  for (const [key, category] of Object.entries(map(value.actors ?? {}, "actors")))
    if (!actorId(key) || !one("human", "agent")(category)) fail("actors." + key);
  return structuredClone(value);
}

function overlay(base: Data = {}, patch: Data = {}): Data {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch))
    result[key] = record(value) && record(result[key]) ? { ...result[key], ...value } : value;
  return result;
}

export function mergeCompositionSettings(base: unknown, patch: unknown): Data {
  const local = compositionSettings(base ?? {});
  const limits = compositionSettings(patch);
  const merged = overlay(local, limits);
  const allowed = (local.allowed ?? {}) as Data;
  const restrictions = (limits.allowed ?? {}) as Data;
  merged.allowed = { ...allowed };
  for (const [key, list] of Object.entries(restrictions)) {
    const prior = allowed[key];
    const common = Array.isArray(prior) ? prior.filter(value => (list as string[]).includes(value)) : list as string[];
    if (!common.length) fail("allowed." + key);
    (merged.allowed as Data)[key] = common;
  }
  merged.required = overlay(local.required as Data, limits.required as Data);
  if (local.maxParallel !== undefined || limits.maxParallel !== undefined)
    merged.maxParallel = Math.min(Number(local.maxParallel ?? Infinity), Number(limits.maxParallel ?? Infinity));
  if (local.projectId !== undefined && limits.projectId !== undefined && local.projectId !== limits.projectId) fail("projectId");
  const actors = local.actors as Data | undefined;
  for (const [id, category] of Object.entries(limits.actors as Data ?? {}))
    if (actors && Object.hasOwn(actors, id) && actors[id] !== category) fail("actors." + id);
  return merged;
}

function selection(settings: Data, input: Data, stored = false) {
  const { preset, schemaVersion, ...fields } = map(input, "input");
  const presets = (settings.presets ?? {}) as Data;
  if (preset !== undefined && (stored || !validId(preset) || !Object.hasOwn(presets, preset))) fail("preset");
  if (schemaVersion !== undefined && schemaVersion !== 4) fail("schemaVersion");
  const single = schemaVersion === 4 && Object.hasOwn(fields, "ownership");
  check(fields, single ? {...ownedShape, actors:{...ownedShape.actors, requireAssignment:one(true,false)}}
    : schemaVersion===4 ? v4Shape : planShape);
  return stored ? fields : overlay(overlay(settings.defaults as Data, preset === undefined ? {} : presets[preset as string] as Data), fields);
}

export function compositionSelector(project: Data, trusted: Data, input: Data) {
  const settings = mergeCompositionSettings(project.composition, trusted.composition ?? {});
  const fields = selection(settings, input);
  return { schema: String(fields.schema ?? project.schema), type: String(fields.type ?? "feature") };
}

export function compose(project: Data, trusted: Data, input: Data, stored = false): Composition {
  const settings = mergeCompositionSettings(project.composition, trusted.composition ?? {});
  const selected = selection(settings, input, stored);
  const single = Object.hasOwn(selected, "ownership");
  if (single) {
    if ((project.coordination as Data)?.mode !== "single-owner" || (project.workflow as Data)?.delivery)
      fail("ownership");
    selected.actors = {...selected.actors as Data, requireAssignment:false};
  }
  for (const [key, constraints] of Object.entries(settings.required as Data)) {
    // Подтверждённый владелец плана заменяет назначение каждого этапа.
    if (single && key === "actors") continue;
    const section = (selected[key] ?? {}) as Data;
    for (const [field, required] of Object.entries(constraints as Data))
      if (section[field] !== undefined && section[field] !== required) fail(key + "." + field);
    selected[key] = { ...section, ...constraints as Data };
  }
  const plan = overlay({
    schema: project.schema, type: "feature",
    execution: { mode: "sequential", maxParallel: 1 },
    actors: input.schemaVersion===4 ? { count:"multiple", assignment:"self", requireAssignment:true } : { mode: "mixed", requireAssignment: true },
    review: { plan: "optional", stage: "optional", independent: false },
    acceptance: { automated: "optional", manual: "optional" }
  }, selected) as unknown as Omit<Composition, "strategy">;
  const allowed = settings.allowed as Data;
  for (const [key, value] of Object.entries({ schemas: plan.schema, types: plan.type, execution: plan.execution.mode, actors: "mode" in plan.actors ? plan.actors.mode : "mixed" })) {
    const list = allowed[key];
    if (Array.isArray(list) && !list.includes(value)) fail("allowed." + key);
  }
  if (!validId(plan.schema)) fail("schema");
  if (!(project.workflow as Data)?.delivery && plan.type !== "feature") fail("type");
  const cap = Math.min(plan.execution.maxParallel, Number(settings.maxParallel ?? Infinity));
  plan.execution.maxParallel = plan.execution.mode === "sequential" ? 1 : cap;
  const strategy = resolveStrategy(project, trusted, (selected.strategy ?? {}) as StrategyInput);
  if(input.schemaVersion===4) checkComposition({...plan,strategy},true);
  return { ...plan, strategy };
}
