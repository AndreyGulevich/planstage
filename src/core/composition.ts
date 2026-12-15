import { ProfileError } from "./diagnostics.js";
import { mergeKinds, type PlanStrategy } from "./strategy.js";
import type { Data } from "../schemas/registry.js";

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(value) && !(value in Object.prototype);
}
const record = (value: unknown): value is Data => !!value && typeof value === "object" && !Array.isArray(value);

export type ActorCategory = "human" | "agent";
export type ActorMode = ActorCategory | "multi-agent" | "mixed";
export type Requirement = "required" | "optional";
export interface Composition {
  schema: string;
  type: string;
  execution: { mode: "sequential" | "parallel"; maxParallel: number };
  ownership?: { mode: "single"; owner: number };
  actors: { mode: ActorMode; requireAssignment: true } | {
    count: "single" | "multiple"; assignment: "self" | "coordinator" | "planned";
    owners?: Record<string,string>; requireAssignment: boolean;
  };
  review: { plan: Requirement; stage: Requirement; independent: boolean };
  strategy: PlanStrategy;
  acceptance: { automated: Requirement; manual: Requirement };
}

export const one = (...values: unknown[]) => (value: unknown) => values.includes(value);
export const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const execution = one("sequential", "parallel");
const actorMode = one("human", "agent", "multi-agent", "mixed");
const requirement = one("required", "optional");
const bool = one(true, false);
export const text = (value: unknown) => typeof value === "string" && value.trim() !== "" && !/[\0\r\n]/.test(value);
export const actorId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/.test(value) && !(value in Object.prototype);
const strategyShape = {delivery: one("commit", "mr", "pr", "manual"), target: text, epic: text, epicMerge: one(...mergeKinds)};
export const planShape = {
  schema: validId, type: validId,
  execution: { mode: execution, maxParallel: positive },
  actors: { mode: actorMode, requireAssignment: one(true) },
  review: { plan: requirement, stage: requirement, independent: bool },
  strategy: strategyShape,
  acceptance: { automated: requirement, manual: requirement }
};
export const allowedShapes = { schemas: validId, types: validId, execution, actors: actorMode };
export const requiredShape = {
  actors: { requireAssignment: one(true) },
  review: { plan: one("required"), stage: one("required"), independent: one(true) },
  acceptance: { automated: one("required"), manual: one("required") }
};
export function fail(field: string): never {
  throw new ProfileError(field, "composition");
}

export function map(value: unknown, field: string): Data {
  if (!record(value)) fail(field);
  return value;
}

export function check(value: Data, shape: Data, prefix = "", all = false) {
  for (const [key, field] of Object.entries(value)) {
    const path = prefix + key;
    const rule = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (record(rule)) check(map(field, path), rule, path + ".", all && key !== "strategy");
    else if (typeof rule !== "function" || !rule(field)) fail(path);
  }
  if (all) for (const key of Object.keys(shape)) if (!Object.hasOwn(value, key)) fail(prefix + key);
}

export const v4Shape = {...planShape, actors: {
  count: one("single","multiple"), assignment: one("self","coordinator","planned"),
  requireAssignment: one(true),
  owners: (v:unknown)=>record(v) && Object.entries(v).every(([id,a])=>/^ST-\d+(?:\.\d+)?$/.test(id) && actorId(a))
}};
export const ownedShape = {
  ...v4Shape,
  ownership: { mode: one("single"), owner: positive },
  actors: { count: v4Shape.actors.count, assignment: one("self"), requireAssignment: one(false) },
};
export function checkComposition(value: Data, v4=false): void {
  if (v4 && Object.hasOwn(value, "ownership")) {
    check(value, ownedShape, "", true);
    if ((value.strategy as Data).delivery !== "mr") fail("strategy.delivery");
  } else if (v4) {
    const actors=map(value.actors,"actors");
    const {owners,...basic}=v4Shape.actors;
    check(value,{...v4Shape,actors:actors.assignment==="planned"?v4Shape.actors:basic},"",true);
    if (actors.count==="single" && new Set(Object.values(actors.owners ?? {})).size>1) fail("actors.owners");
  } else check(value, planShape, "", true);
  if (!Object.hasOwn(value.strategy as Data, "delivery") || !Object.hasOwn(value.strategy as Data, "target")) fail("strategy");
  const { mode, maxParallel } = value.execution as Composition["execution"];
  if (mode === "sequential" && maxParallel !== 1) fail("execution.maxParallel");
}
