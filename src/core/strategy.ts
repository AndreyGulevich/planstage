export type EpicMerge = "none" | "git" | "mr";
export interface StrategyInput {
  delivery?: "commit" | "mr" | "pr" | "manual";
  target?: string;
  epic?: string;
  epicMerge?: EpicMerge;
}
export type PlanStrategy =
  | { delivery: "commit" | "mr" | "pr" | "manual"; target: string; epic?: never; epicMerge?: never }
  | { delivery: "commit" | "mr"; target: string; epic: string; epicMerge: EpicMerge };

export const enterpriseKinds = ["direct-commit", "direct-mr", "epic-commit", "epic-mr"];
export const deliveryKinds = [...enterpriseKinds, "direct-pr", "direct-manual"];
export const mergeKinds: EpicMerge[] = ["none", "git", "mr"];
export const strategyKeys = ["delivery", "target", "epic", "epicMerge"];

// Только короткие имена веток, без выражений Git и пространств имён ссылок.
export function branch(name: unknown): name is string {
  return typeof name === "string" && /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(name) &&
    !/^(?:refs\/|origin\/|HEAD$|[a-f0-9]{40}$|[a-f0-9]{64}$)/i.test(name) &&
    !name.split("/").some(part => !part || /^\.|\.\.|\.lock$|\.$/i.test(part));
}

export function validStrategy(value: unknown, enterprise = false): value is PlanStrategy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const { delivery, target, epic, epicMerge } = value as StrategyInput;
  if (!keys.every(k => strategyKeys.includes(k)) || !branch(target)) return false;
  if (keys.length === 2) return (delivery === "commit" || delivery === "mr" || (!enterprise && (delivery === "pr" || delivery === "manual"))) && !("epic" in value || "epicMerge" in value);
  return keys.length === 4 && (delivery === "commit" || delivery === "mr") &&
    branch(epic) && epic !== target && !epic.startsWith(target + "/") && !target.startsWith(epic + "/") &&
    !!epicMerge && mergeKinds.includes(epicMerge) && (!enterprise || epicMerge !== "none");
}

export function deliveryKind(strategy: StrategyInput) {
  return (strategy.epic === undefined ? "direct-" : "epic-") + strategy.delivery;
}

export function deliveryPolicy(strategy: PlanStrategy) {
  return {
    kind: deliveryKind(strategy), target: strategy.target, stageTarget: strategy.epic ?? strategy.target,
    ...(strategy.epic && { epicMerge: strategy.epicMerge }),
  };
}

export interface DeliveryLimits { allowed: string[]; epicMerge: string[] }
export const integrations = ["git", "mr"];

export function hasLimits(value: unknown): value is DeliveryLimits {
  if (!value || typeof value !== "object" || Object.keys(value).some(k => k !== "allowed" && k !== "epicMerge")) return false;
  const {allowed, epicMerge} = value as DeliveryLimits;
  const valid = (list: string[], choices: string[]) => Array.isArray(list) && list.length === new Set(list).size &&
    list.every(key => choices.includes(key));
  return valid(allowed, enterpriseKinds) && allowed.length > 0 && valid(epicMerge, integrations) &&
    allowed.some(key => key.startsWith("epic-")) === (epicMerge.length > 0);
}
