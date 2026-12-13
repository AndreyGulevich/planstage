import { assertNoDeliveryMigration } from "./storage/transactions.mjs";
export * from "./application/migrate-delivery.js";
export { listAgents, agentSkills, type AgentOptions } from "./agents/install.js";
export { initProject, updateProject } from "./application/update.js";
export type { InitOptions } from "./application/init.js";
export type { ContractRule, ContractProof } from "./core/contracts.js";
export type { Assignment, Warning as CoordinationWarning } from "./core/conflicts.js";
export type { CoordinationOptions, AssignedEdit } from "./application/coordination.js";
export type { PlanGraph } from "./application/graph.js";
export type { HistoryOptions } from "./application/history.js";
import { inspectChange, type DeliveryProvider, type ChangeAction, type ChangeRequest } from "./application/change-provider.js";
export { inspectChange, type Change, type ChangeAction, type ChangeRequest, type ChangeResult, type DeliveryProvider }
  from "./application/change-provider.js";
export { createGithubProvider } from "./providers/github.js";
import { migrate, type MigrationOptions } from "./application/migrate.js";
export type { MigrationOptions };
import { createPlanStage as open, checkStrategyRules } from "./storage/repository.mjs";
import { policyFor, resolveStrategy } from "./config/strategy.js";
import type { StrategyInput, PlanStrategy } from "./core/strategy.js";
import { parsePlan as parse, type Plan } from "./core/model.js";
import { readHeader, type FormatOptions } from "./core/diagnostics.js";
import type { Source } from "./storage/catalog.js";
import { roots } from "./config/roots.mjs";
import { profileFiles } from "./storage/profiles.mjs";
import { resolveConfig, resolveProject } from "./config/resolve.js";
import { loadSchema, type Language, type Data } from "./schemas/registry.js";
import { renderPlan, type PlanInput } from "./schemas/document.js";

export * from "./index.mjs";
export * from "./core/model.js";
export { snapshotDigest, type JsonValue } from "./core/delivery.js";
export type { CompleteOptions, CompletionReport, Receipt } from "./application/complete.js";
export type { EpicResult } from "./application/epic.js";
export type { AcceptanceReport } from "./application/acceptance.js";
export type { PlanInput, StrategyInput, PlanStrategy };
export type { EpicMerge } from "./core/strategy.js";
export type { CatalogEvidence, DeliveryRecord, DeliveryOptions, DeliveryReport } from "./core/delivery.js";
export { resolveConfig, renderPlan };
export { loadSchema, createSchema, listSchemas, ProfileError, type Profile, type Language } from "./schemas/registry.js";
export { PlanFormatError, type Diagnostic, type DiagnosticCode, type FormatOptions } from "./core/diagnostics.js";

/** Compatibility with adapters written for the private preview. */
export { createPlanStage as createPlanflow };
export type Planflow = PlanStage;
export type PlanflowOptions = PlanStageOptions;

export type ValidationOptions = { base?: string; verifyRemoval?: boolean } & (
  { mode: "stage"; stage: string } | { mode: "draft" | "review" | "final"; stage?: never }
);
export type CatalogPlan = Omit<ReturnType<typeof import("./storage/catalog.js").planRecord>,"text"|"title"> & {
  schema?: string;
  schemaVersion?: 2;
  strategy?: PlanStrategy;
  deliveryPolicy?: ReturnType<typeof import("./core/strategy.js").deliveryPolicy>;
  planDelivery?: import("./core/strategy.js").DeliveryLimits;
  diagnostics?: {message:string}[];
};
export interface CreateOptions extends StrategyInput {
  name: string; slug: string; issue: string; base?: string; scope?: string; dryRun?: boolean;
}
export type WriteOptions = { revision: string; dryRun?: boolean } & (
  { section: string; entity?: never; id?: never } | { entity: string; id?: string; section?: never }
) & ({ input: unknown; file?: never } | { file: string; input?: never });

export interface PlanStageOptions {
  root: string;
  config?: FormatOptions & Data;
  trusted?: Data;
  provider?: unknown;
  hooks?: {
    closure?: (input: {id:string; scope:string; sourceRevision:string; resultRevision:string}) => string | undefined;
    unstarted?: (input: {id:string; path:string; strategy:PlanStrategy; planning:string}) => boolean;
    classify?: (path: string) => string | null;
    transition?: (input: {id:string; scope:string; path:string; base:string}) =>
      {id:string; scope:string; path:string; revision:string; sourceRevision:string; firstApproval:boolean; history?: Record<string,{iid:number;sha:string;stageSha:string;dependencies:string[]}>} | undefined;
  };
}

import { legacyProfile as legacy } from "./markdown/sections.mjs";
export const parsePlan = (source: string, config: FormatOptions = {}) => parse(source, config, legacy);
export type PlanStage = ReturnType<typeof createPlanStage>;

export function createPlanStage({ root, config, provider, trusted, hooks = {} }: PlanStageOptions) {
  assertNoDeliveryMigration(root);
  const { config: settings, profile, configRevision, portable } = resolveProject(root, config, trusted);
  if (Object.entries(hooks).some(([name, fn]) => !["classify","transition","unstarted","closure"].includes(name) || typeof fn !== "function"))
    throw Error("Проверьте hooks");
  const check = () => checkStrategyRules(root,profile,configRevision);
  const language = (settings.project as Data)?.language as Language | undefined;
  const limits = structuredClone(trusted ?? {});
  const policy = (plan: Pick<Plan, "schemaVersion" | "strategy">) => { check(); return policyFor(settings, limits, plan); };
  const verifyStrategy = (strategy: PlanStrategy) => policy({schemaVersion:2, strategy});
  const resolve = (input: StrategyInput) => resolveStrategy(settings, limits, input);
  const render = (input: PlanInput, lang = language) => {
    const strategy = input.strategy === undefined ? resolve({}) : input.strategy;
    verifyStrategy(strategy);
    return renderPlan(profile, {...input,strategy}, lang);
  };
  const format = { ...settings as FormatOptions, family:profile.family, verifyStrategy };
  const parseText = (text: string) => parse(text, format, profile, (settings.size as Data)?.limit as number | undefined);
  const overrides = structuredClone(config);
  function baselineHeader(source: Source) {
    const files = profileFiles(root, source);
    const prior = portable && files.read(files.config) === undefined
      ? {config:settings, profile, portable}
      : resolveProject(root, overrides, limits, files);

    const verifyStrategy = (strategy: PlanStrategy) => resolveStrategy(prior.config, limits, strategy);
    const format = { ...prior.config as FormatOptions, family:prior.profile.family, verifyStrategy };
    if (portable !== prior.portable) throw Error("Смена формата требует verify-delivery-boundary");
    return Object.assign((text: string) => readHeader(text, format, prior.profile.id),
      { owners: roots(root,prior.config).owners, config:prior.config });
  }
  const api = open({ root, config: settings, configRevision, provider, hooks: {...hooks}, portable,
    document: { render, parse: parseText, profile, policy, verifyStrategy, resolve, baselineHeader } });
  const change = (action: ChangeAction, request: ChangeRequest) => {
    if (!portable) check();
    const effective = { ...settings, size: {...settings.size as Data, classify:hooks.classify} };
    return inspectChange(provider as DeliveryProvider, action, request, { root, config: effective, enterprise: !portable });
  };
  return {
    migrate: (key: string, options: MigrationOptions) => migrate(root, settings, key, options, text => {
      const result = parseText(text);
      if (result.plan) checkStrategyRules(root, profile, configRevision);
      return result;
    }),
    ...api, change, ci: (request: ChangeRequest) => change("ci", request),
    planDelivery: structuredClone(settings.planDelivery) as {allowed:string[]; epicMerge:string[]} | undefined,
    profile: structuredClone(profile), render, parse: parseText,
    model: (key: string) => parseText(api.locate(key).text ?? "")
  };
}
export { evaluateEligibility, type Eligibility } from "./core/eligibility.js";
