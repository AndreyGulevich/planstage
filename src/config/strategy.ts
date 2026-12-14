import { ProfileError, type Data } from "../schemas/registry.js";
import type { Plan } from "../core/model.js";
import { deliveryKind, deliveryPolicy, strategyKeys, validStrategy, type PlanStrategy, type StrategyInput } from "../core/strategy.js";
import { startPolicy } from "./resolve.js";

function reject(field: string): never {
  throw new ProfileError("strategy." + field, "planDelivery");
}

function stageSettings(settings: Data, strategy: PlanStrategy): Data {
  if (!(settings.workflow as Data)?.delivery) return {
    ...settings,
    workflow: { ...settings.workflow as Data, delivery: strategy.delivery },
    deliveryPolicy: deliveryPolicy(strategy),
  };
  const branch = strategy.epic ?? strategy.target;
  const target = "refs/heads/" + branch;
  const remote = strategy.delivery === "mr" || strategy.delivery === "pr";
  const type = {mr:"gitlab", pr:"github", commit:"local", manual:"manual"}[strategy.delivery];
  if (!strategy.epic && strategy.delivery === (settings.workflow as Data).delivery)
    return {...settings, deliveryPolicy:deliveryPolicy(strategy)};
  return {
    ...settings,
    git: { ...settings.git as Data, target, base: remote ? "origin/" + branch : target },
    workflow: { ...settings.workflow as Data, delivery: strategy.delivery },
    provider: { ...settings.provider as Data, type },
    deliveryPolicy: deliveryPolicy(strategy),
  };
}

export function resolveStrategy(settings: Data, trusted: Data, input: StrategyInput): PlanStrategy {
  const mode = (settings.workflow as Data)?.delivery;
  const enterprise = !mode;
  if ((!enterprise && settings.schema === "enterprise") || settings.version !== 2 || settings.schemaVersion === 1) reject("schema");
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !strategyKeys.includes(k))) reject("fields");
  if (enterprise && !validStrategy(input, true)) reject("fields");
  if (!enterprise && !Object.keys(input).length) input = {delivery:mode as StrategyInput["delivery"]};
  const {delivery, epic} = input;
  const rules = settings.planDelivery as Data;
  const limits = trusted.planDelivery as Data | undefined;
  const kind = deliveryKind(input);
  const permits = (list: unknown, key: string) => Array.isArray(list) && list.includes(key);
  const allowed = rules?.allowed ?? ["direct-" + mode];
  if (!permits(allowed, kind) || (limits?.allowed !== undefined && !permits(limits.allowed, kind)))
    reject("delivery");
  const ref = (settings.git as Data)?.target;
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) reject("target");
  const target = ref.slice("refs/heads/".length);
  if (input.target !== undefined && input.target !== target) reject("target");
  const result: StrategyInput = {delivery,target};
  if (epic !== undefined) {
    const choices = (rules.epicMerge as string[]).filter(key => limits?.epicMerge === undefined || permits(limits.epicMerge,key));
    const mode = input.epicMerge === undefined
      ? choices.includes("none") ? "none" : choices.length === 1 ? choices[0] : undefined
      : input.epicMerge;
    if (!mode || !choices.includes(mode)) reject("epicMerge");
    Object.assign(result, {epic, epicMerge:mode});
  } else if (input.epicMerge !== undefined) reject("epicMerge");
  if (!validStrategy(result, enterprise)) reject("delivery");
  if (enterprise) {
    const workflow = {...settings.workflow as Data, ...trusted.workflow as Data};
    if ((trusted.workflow as Data)?.delivery && (trusted.workflow as Data).delivery !== delivery) reject("delivery");
    if ((trusted.provider as Data)?.type !== undefined && (trusted.provider as Data).type !== "gitlab") reject("provider");
    if (delivery === "commit" && (workflow.requireStageMerge || workflow.requireSuccessfulCI)) reject("delivery");
    if (workflow.requireSuccessfulCI && result.epicMerge === "git") reject("epicMerge");
    return result;
  }
  const effective = stageSettings(settings,result);
  const required = (trusted.workflow as Data)?.delivery;
  const provider = (trusted.provider as Data)?.type;
  if (required !== undefined && required !== delivery) reject("delivery");
  if (provider !== undefined && (provider !== (effective.provider as Data).type ||
      (result.epicMerge === "mr" && provider !== "gitlab"))) reject("provider");
  const problem = startPolicy(effective, true);
  if (problem && problem !== "PLAN_APPROVAL_UNKNOWN") reject("workflow");
  return result;
}

export function policyFor(settings: Data, trusted: Data, plan: Pick<Plan, "schemaVersion" | "strategy">): Data {
  if (![2, 3, 4].includes(plan.schemaVersion) || !validStrategy(plan.strategy, !(settings.workflow as Data)?.delivery)) reject("schema");
  return stageSettings(settings, resolveStrategy(settings, trusted, plan.strategy));
}
