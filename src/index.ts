export { coreRecoveryKey } from "./application/core-catalog.mjs";
export { createCoreClient } from "./application/core-client.mjs";
export {resolveExtensionResult} from "./application/core-extension-results.mjs";
export type {ExtensionByKind,ExtensionInput,ExtensionValues,ExtensionProvider,ExtensionOptions,ExtensionEvent} from "./kernel/extension-types.js";
export type * from "./kernel/types.js";
export { createPlanStageCore } from "./application/core.mjs";
export * as coreClients from "./kernel/clients.mjs";
export * as coreDecision from "./kernel/decision/public.mjs";
export * as corePlanning from "./kernel/planning/public.mjs";
export * as coreChecks from "./kernel/checks.mjs";
export { policyProof } from "./kernel/project.mjs";
export { createExtensions } from "./kernel/extensions.mjs";
export type { VerificationReport } from "./application/verify-change.js";
export { resolveActor, type Actor } from "./application/actor.mjs";
export { migrationReport } from "./application/builder.mjs";
import { connectApi } from "./application/managed.mjs";
import type { ManagedApi, ManagedResult, ActorOptions, Selection } from "./application/managed-api.js";
export type * from "./application/managed-api.js";
export type { Registry, Snapshot, Operation, Outcome, StoredOutcome, Mutation, Decision, Query } from "./core/registry.js";
export { protocol, emptySnapshot, reduce, transition as applyOperation } from "./core/registry.js";
export { localRegistry } from "./storage/git-registry.js";
export { transfer, type TransferRequest } from "./application/transfer.js";
export { compose } from "./config/composition.js";
import { assertNoDeliveryMigration } from "./storage/transactions.mjs";
export * from "./application/migrate-delivery.js";
export { listAgents, agentSkills, type AgentOptions } from "./agents/install.js";
export { initProject, updateProject, type InitResult } from "./application/update.js";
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
import { PlanFormatError, readSelector, type FormatOptions, type StageFiles } from "./core/diagnostics.js";
import type { Source } from "./storage/catalog.js";
import { roots } from "./config/roots.mjs";
import { profileFiles } from "./storage/profiles.mjs";
import { resolveConfig, resolveProject } from "./config/resolve.js";
import { loadSchema, record, type Language, type Data } from "./schemas/registry.js";
import { renderPlan, type PlanInput } from "./schemas/document.js";
import { resolveComposition as composeDocument, resolveDocument, tryParseDocument } from "./application/document.js";
import { checkComposition, type Composition } from "./core/composition.js";

export * from "./index.mjs";
export * from "./core/model.js";
export { snapshotDigest, type JsonValue } from "./core/delivery.js";
export type { CompleteOptions, CompletionReport, Receipt } from "./application/complete.js";
export type { EpicResult } from "./application/epic.js";
export type { AcceptanceReport } from "./application/acceptance.js";
export type { PlanInput, StrategyInput, PlanStrategy, Composition, StageFiles };
export { readSelector };
export type { EpicMerge } from "./core/strategy.js";
export type { CheckRequest, CheckKind, CheckFact, CatalogEvidence, DeliveryRecord, DeliveryOptions, DeliveryReport } from "./core/delivery.js";
export { resolveConfig, renderPlan };
export { createSchema } from "./application/installation.js";
export { loadSchema, listSchemas, ProfileError, type Profile, type Language } from "./schemas/registry.js";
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
  schemaVersion?: 2 | 3 | 4;
  ownership?: Composition["ownership"];
  strategy?: PlanStrategy;
  deliveryPolicy?: ReturnType<typeof import("./core/strategy.js").deliveryPolicy>;
  planDelivery?: import("./core/strategy.js").DeliveryLimits;
  diagnostics?: {message:string}[];
};
type OperationOptions = {actor?:string;operationId?:string};
type LocalContext = Omit<ReturnType<typeof import("./application/context.mjs").relatedStage>,"id"|"revision"|"path"|"step"> &
  {id:string;revision:string;path:string;step:{
    id:string;title:string;deps:string[];added:number;deleted:number;total:number;mr:string;status:string;
    checks?:string[];fact?:number[];screens:string[];mockups:string[];available:boolean;blocked:string[];
  }};
type ManagedContext = ManagedResult & {revision?:string;step?:Plan["stages"][number];goal?:string;
  eligibilityDigest?:string;links?:Plan["links"];checks?:Plan["checks"];requirements?:Plan["requirements"]};
export interface CreateOptions extends StrategyInput, OperationOptions {
  name: string; slug: string; issue: string; base?: string; scope?: string; dryRun?: boolean;
  passport?: {owner?:string;participants?:string;reviewDate?:string};
  schemaVersion?: 4; composition?: Data; stageFiles?: StageFiles; sections?: Record<string, string>;
}
export type WriteOptions = ActorOptions & OperationOptions & { revision: string; dryRun?: boolean; stage?:string; assignmentVersion?:number } & (
  { section: string; entity?: never; id?: never } | { entity: string; id?: string; section?: never }
) & ({ input: unknown; file?: never } | { file: string; input?: never });

export { startUI } from "./cli/ui.mjs";
export type * from "./application/codex-types.js";
export type { Brief, Candidate, CandidateInput, CandidateView, CreatedPlan, Constraints, Material, Planning, PlanningCliCapabilities, FormPreview, PlanningView } from "./application/planning-types.js";
export interface PlanStageOptions {
  desktop?: import("./application/codex-types.js").Desktop;
  root: string;
  config?: FormatOptions & Data;
  trusted?: Data;
  provider?: unknown;
  registry?: import("./core/registry.js").Registry;
  hooks?: {
    verifyChecks?: import("./application/check-evidence.js").VerifyChecks;
    verifySeries?: import("./application/commit-series.js").SeriesVerifier;
    closure?: (input: {id:string; scope:string; sourceRevision:string; resultRevision:string}) => string | undefined;
    deliveryTransition?: (input: Readonly<{
      id:string; path:string; base:string; head:string; merged:string; previous:string;
      sourceRevision:string; revision:string; epic:string; target:string;
    }>) => boolean;
    unstarted?: (input: {id:string; path:string; strategy:PlanStrategy; planning:string}) => boolean;
    classify?: (path: string) => string | null;
    transition?: (input: {id:string; scope:string; path:string; base:string}) =>
      {id:string; scope:string; path:string; revision:string; sourceRevision:string; firstApproval:boolean; history?: Record<string,{iid:number;sha:string;stageSha:string;dependencies:string[]}>} | undefined;
  };
}

import { legacyProfile as legacy } from "./markdown/sections.mjs";
export const parsePlan = (source: string, config: FormatOptions = {}) => parse(source, config, legacy);
export type PlanStage = ReturnType<typeof createPlanStage>;

export function createPlanStage(options: PlanStageOptions) {
  for (const key of ["authority","mode"]) if (key in options) throw Error("Параметр "+key+" удалён");
  let storage!: {root:string; checkRules:()=>void};
  const api=createRawPlanStage(options,value=>{storage=value as typeof storage;});
  const settings=resolveProject(storage.root,options.config,options.trusted).config;
  type Raw=typeof api;
  return connectApi({root:storage.root,storage,api,settings,provider:options.provider,verifyChecks:options.hooks?.verifyChecks,
    desktop:options.desktop,adapter:options.registry,trusted:structuredClone(options.trusted??{}),
    overrides:structuredClone(options.config),check:storage.checkRules}) as unknown as Omit<Raw,"create"|"write"|"migrate"|"complete"|"transition"|"next"|"verifiedNext"|"eligibility"|"context"|"verifiedContext"> & {
      create(input:CreateOptions):ReturnType<Raw["create"]> | Promise<ManagedResult>;
      write(key:string,input:WriteOptions):ReturnType<Raw["write"]> | Promise<ManagedResult>;
      migrate(key:string,input:MigrationOptions & OperationOptions):
        (Omit<ReturnType<Raw["migrate"]>,"revision"|"backup"> & {revision:string;backup:string}) | Promise<ManagedResult>;
      transition(key:string,action:Exclude<import("./core/lifecycle.js").Action,"complete">,
        input:import("./core/lifecycle.js").Options & OperationOptions & ActorOptions):
        (Omit<ReturnType<Raw["transition"]>,"revision"> & {revision:string}) | Promise<ManagedResult>;
      complete(key:string,input:import("./application/complete.js").CompleteOptions & OperationOptions):
        Promise<Awaited<ReturnType<Raw["complete"]>> | ManagedResult>;
      workspace: ReturnType<typeof import("./application/workspace.mjs").workspace>;
      codex: import("./application/codex-types.js").Codex;
      planning: import("./application/planning-types.js").Planning;
      managed: ManagedApi;
      builder: import("./application/managed-api.js").Builder;
      next(key:string,options?:ActorOptions):Promise<Selection>;
      verifiedNext(key?:string,evidence?:Parameters<Raw["verifiedNext"]>[1],options?:ActorOptions):Promise<Awaited<ReturnType<Raw["verifiedNext"]>> & Pick<Selection,"actor"|"message"|"owner">>;
      eligibility(key:string,stage:string,evidence?:Parameters<Raw["eligibility"]>[2],options?:ActorOptions):ReturnType<Raw["eligibility"]>;
      /** Read the local stage card without authorizing implementation. */
      relatedStage(key:string,stage:string,options?:Parameters<Raw["context"]>[2]):LocalContext;
      context(key:string,stage:string,options?:Parameters<Raw["context"]>[2] & ActorOptions & {eligibilityDigest?:string}):
        LocalContext | Promise<LocalContext | ManagedContext>;
      verifiedContext(key:string,stage:string,options:Parameters<Raw["verifiedContext"]>[2] & ActorOptions):Promise<Awaited<ReturnType<Raw["verifiedContext"]>> | ManagedContext>;
    };
}

function createRawPlanStage({ root, config, provider, trusted, hooks = {} }: PlanStageOptions, onStorage?: (storage: unknown) => void) {
  assertNoDeliveryMigration(root);
  const { config: settings, profile, configRevision, portable } = resolveProject(root, config, trusted);
  if (Object.entries(hooks).some(([name, fn]) => !["classify","transition","deliveryTransition","unstarted","closure","verifySeries","verifyChecks"].includes(name) || typeof fn !== "function"))
    throw Error("Проверьте hooks");
  const check = () => checkStrategyRules(root,profile,configRevision);
  const language = (settings.project as Data)?.language as Language | undefined;
  const limits = structuredClone(trusted ?? {});
  const overrides = structuredClone(config);
  const resolveText = (text: string) => resolveDocument(root, text, limits, undefined, overrides);
  const resolveComposition = (input: Data | Composition) => {
    const fields: Data = { ...input };
    // У готовой композиции версия хранится в заголовке документа.
    // Частичные параметры по-прежнему требуют явного выбора v4.
    if (!Object.hasOwn(fields,"schemaVersion") && record(fields.actors) && "count" in fields.actors) {
      checkComposition(fields,true);
      fields.schemaVersion = 4;
    }
    return composeDocument(root, fields, limits, overrides);
  };
  const policy = (plan: Pick<Plan, "schemaVersion" | "strategy"> | Plan) => {
    if (plan.schemaVersion !== 2 && "source" in plan) {
      const current = resolveText(plan.source);
      if (!current.policy)
        throw new PlanFormatError(current.parsed.diagnostics.some(d => d.code === "DEFINITIONS_CHANGED")
          ? "DEFINITIONS_CHANGED" : "INVALID_COMPOSITION");
      return current.policy;
    }
    check();
    return policyFor(settings, limits, plan);
  };
  const verifyStrategy = (strategy: PlanStrategy) => policy({schemaVersion:2, strategy});
  const resolve = (input: StrategyInput) => resolveStrategy(settings, limits, input);
  const render = (input: PlanInput | (Omit<PlanInput, "strategy"> & { composition: Data | Composition; stageFiles?: StageFiles }), lang = language) => {
    if ("composition" in input) {
      const { profile, definitionsSha256, composition } = resolveComposition(input.composition);
      const language = profile.family === "enterprise" && "count" in composition.actors ? "ru" : lang;
      return renderPlan(profile, {...input, composition, definitionsSha256}, language);
    }
    const strategy = input.strategy === undefined ? resolve({}) : input.strategy;
    verifyStrategy(strategy);
    return renderPlan(profile, {...input,strategy}, lang);
  };
  const parseText = (text: string) => tryParseDocument(() => resolveText(text));
  function baselineHeader(source: Source) {
    const files = profileFiles(root, source);
    // В ранних переносимых проектах настройки могли оставаться вне Git.
    // Для чтения v2 сохраняем прежний поиск каталогов, а определения берём из исторического источника.
    const prior = portable && files.read(files.config) === undefined
      ? undefined
      : resolveProject(root, overrides, limits, files);
    if (prior && portable !== prior.portable) throw Error("Смена формата требует verify-delivery-boundary");
    const header = (text: string) => {
      const selector = readSelector(text);
      if (!prior && selector.schemaVersion !== 2 && !overrides) throw new PlanFormatError("INVALID_COMPOSITION");
      const historicalOverrides = !prior && selector.schemaVersion === 2 ? settings : overrides;
      const document = resolveDocument(root, text, limits, source, historicalOverrides);
      const invalid = document.parsed.diagnostics.find(d =>
        ["DEFINITIONS_CHANGED","INVALID_COMPOSITION","INVALID_METADATA"].includes(d.code));
      if (invalid && document.header.schemaVersion !== 2) throw new PlanFormatError(invalid.code);
      return { ...document.header, schema:document.profile.id, family:document.profile.family };
    };
    const historicalConfig = prior?.config ?? settings;
    return Object.assign(header, { owners: roots(root,historicalConfig, () => undefined).owners, config:historicalConfig });
  }
  const api = open({ root, config: settings, configRevision, provider, hooks: {...hooks}, portable, onStorage,
    document: { render, parse: parseText, profile, policy, verifyStrategy, resolve, baselineHeader, resolveDocument: resolveText, resolveComposition } });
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
    profile: structuredClone(profile), render, parse: parseText, resolveDocument: resolveText, resolveComposition,
    model: (key: string) => parseText(api.locate(key).text ?? "")
  };
}
export { evaluateEligibility, type Eligibility } from "./core/eligibility.js";

export type { CommitSeries, SeriesChallenge, SeriesVerifier, SeriesApproval } from "./application/commit-series.js";
export * as gitlabDelivery from "./providers/gitlab-delivery.js";
