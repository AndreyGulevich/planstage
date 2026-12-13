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
}

import { legacyProfile as legacy } from "./markdown/sections.mjs";
export const parsePlan = (source: string, config: FormatOptions = {}) => parse(source, config, legacy);
export type PlanStage = ReturnType<typeof createPlanStage>;

export function createPlanStage({ root, config, provider, trusted }: PlanStageOptions) {
  // Прежние адаптеры передают полный объект с функциями. Не смешиваем его с данными рабочей ветки.
  const adapter = config && ("provider" in config || "schemaVersion" in config || typeof (config.size as Data)?.classify === "function");
  const { config: settings, profile, configRevision } = adapter && !("planDelivery" in config) && !("version" in config) && !("schema" in config) && !trusted
    ? { config, profile: legacy, configRevision: undefined } : resolveProject(root, config, trusted);
  const language = (settings.project as Data)?.language as Language | undefined;
  const limits = structuredClone(trusted ?? {});
  const policy = (plan: Pick<Plan, "schemaVersion" | "strategy">) => policyFor(settings, limits, plan);
  const verifyStrategy = (strategy: PlanStrategy) => policy({schemaVersion:2, strategy});
  const resolve = (input: StrategyInput) => resolveStrategy(settings, limits, input);
  const render = (input: PlanInput, lang = language) => {
    if (input.strategy !== undefined) verifyStrategy(input.strategy);
    return renderPlan(profile, input, lang);
  };
  const format = { ...settings as FormatOptions, verifyStrategy };
  const parseText = (text: string) => parse(text, format, profile, (settings.size as Data)?.limit as number | undefined);
  const portable = profile.id !== "vinteo-v1";
  const overrides = portable ? structuredClone(config) : undefined;
  function baselineHeader(source: Source) {
    const prior = resolveProject(root, overrides, limits, profileFiles(root, source));
    if (prior.profile.id === "vinteo-v1") return;
    const verifyStrategy = (strategy: PlanStrategy) => resolveStrategy(prior.config, limits, strategy);
    const format = { ...prior.config as FormatOptions, verifyStrategy };
    return (text: string) => readHeader(text, format, prior.profile.id);
  }
  const api = open({ root, config: settings, configRevision, provider, portable: portable ?
    { render, parse: parseText, profile, policy, verifyStrategy, resolve, baselineHeader } : undefined });
  const change = (action: ChangeAction, request: ChangeRequest) =>
    inspectChange(provider as DeliveryProvider, action, request, { root, config: settings });
  return {
    migrate: (key: string, options: MigrationOptions) => migrate(root, settings, key, options, text => {
      const result = parseText(text);
      if (result.plan?.strategy) checkStrategyRules(root, profile, configRevision);
      return result;
    }),
    ...api, change, ci: (request: ChangeRequest) => change("ci", request),
    profile: structuredClone(profile), render, parse: parseText,
    model: (key: string) => parseText(api.locate(key).text ?? "")
  };
}
export { evaluateEligibility, type Eligibility } from "./core/eligibility.js";
