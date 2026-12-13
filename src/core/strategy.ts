export type EpicMerge = "none" | "git" | "mr";
export interface StrategyInput {
  delivery?: "commit" | "mr";
  target?: string;
  epic?: string;
  epicMerge?: EpicMerge;
}
export type PlanStrategy =
  | { delivery: "commit"; target: string; epic?: never; epicMerge?: never }
  | { delivery: "commit" | "mr"; target: string; epic: string; epicMerge: EpicMerge };

export const deliveryKinds = ["direct-commit", "epic-commit", "epic-mr"];
export const mergeKinds: EpicMerge[] = ["none", "git", "mr"];
export const strategyKeys = ["delivery", "target", "epic", "epicMerge"];

// Только короткие имена веток, без выражений Git и пространств имён ссылок.
function branch(name: unknown): name is string {
  return typeof name === "string" && /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(name) &&
    !/^(?:refs\/|origin\/|HEAD$|[a-f0-9]{40}$|[a-f0-9]{64}$)/i.test(name) &&
    !name.split("/").some(part => !part || /^\.|\.\.|\.lock$|\.$/i.test(part));
}

export function validStrategy(value: unknown): value is PlanStrategy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const { delivery, target, epic, epicMerge } = value as StrategyInput;
  if (!keys.every(k => strategyKeys.includes(k)) || !branch(target)) return false;
  if (keys.length === 2) return delivery === "commit" && !("epic" in value || "epicMerge" in value);
  return keys.length === 4 && (delivery === "commit" || delivery === "mr") &&
    branch(epic) && epic !== target && !epic.startsWith(target + "/") && !target.startsWith(epic + "/") &&
    !!epicMerge && mergeKinds.includes(epicMerge);
}
