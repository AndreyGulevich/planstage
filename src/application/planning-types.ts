import type { Confirm, Result } from "./codex-types.js";
import type { PlanningPhase } from "../storage/planning-journal.mjs";
import type { Data } from "../schemas/registry.js";
import type { Builder, CheckWarning } from "./managed-api.js";
import type { Composition, Requirement } from "../core/composition.js";
import type { EpicMerge, PlanStrategy, StrategyInput } from "../core/strategy.js";

export type Catalog = Awaited<ReturnType<Builder["catalog"]>>;
export type Candidate = Omit<Parameters<Builder["preview"]>[0], "actor">;
type Execution = Composition["execution"];
type Review = Composition["review"];
type Acceptance = Composition["acceptance"];
type Project = "project";
type Auto = "auto";
type Selection = string | { mode: Auto | Project };
export type PlanningDeliveryKind = `direct-${NonNullable<StrategyInput["delivery"]>}` | "epic-commit" | "epic-mr";

export interface PlanningProfile {
  issueSection: "passport" | "goal";
  types: string[];
  executionModes: Execution["mode"][];
  maxParallel?: number;
  deliveryKinds: PlanningDeliveryKind[];
  epicMergeByKind: Partial<Record<PlanningDeliveryKind, EpicMerge[]>>;
  defaults: {
    type?: string;
    strategy?: PlanStrategy;
    execution: Partial<Execution>;
    review: Partial<Review>;
    acceptance: Partial<Acceptance>;
  };
  required: { review?: Partial<Review>; acceptance?: Partial<Acceptance> };
}

export interface PlanningOptions {
  target: string;
  profiles: Record<string, PlanningProfile>;
}

export interface Constraints {
  version: 1;
  name?: string;
  issue?: string;
  schema?: Selection;
  type?: Selection;
  strategy?: Project | (Omit<StrategyInput, "delivery" | "epicMerge"> & {
    kind?: PlanningDeliveryKind;
    delivery?: StrategyInput["delivery"] | Project | Auto;
    epicMerge?: EpicMerge | Project | Auto;
  });
  execution?: Project | { mode?: Execution["mode"] | Project | Auto; maxParallel?: number | Project };
  review?: {
    plan?: Requirement | Project;
    stage?: Requirement | Project;
    independent?: Requirement | boolean | Project;
  };
  acceptance?: { automated?: Requirement | Project; manual?: Requirement | Project };
}

export interface NormalizedConstraints {
  version: 1;
  name?: string;
  issue?: string;
  schema?: string;
  type?: string;
  strategy?: StrategyInput & { kind?: PlanningDeliveryKind };
  execution?: Partial<Execution>;
  review?: Partial<Review>;
  acceptance?: Partial<Acceptance>;
}

export interface Material {
  kind: "text" | "file" | "path" | "issue" | "chat" | "plan";
  value: string;
}

export interface Brief {
  language: "ru" | "en";
  constraints: Constraints;
  description: string;
  materials: Material[];
}

export interface NormalizedBrief extends Omit<Brief, "constraints"> {
  constraints: NormalizedConstraints;
  options: PlanningOptions;
}

export type { PlanningWriteAttempt } from "../storage/planning-journal.mjs";

export interface PlanningCliCapabilities {
  protocol: 1;
  actions: string[];
  installationId: string;
  worktree: string;
  project: string;
  registrySource: string;
  registryFormat: 3;
  actor: string;
  actorSource: "selected" | "worktree";
  policyDigest: string;
}

export interface PlanningScope {
  actor: string;
  actorSource: PlanningCliCapabilities["actorSource"];
  actorDigest: string;
  branch: string;
  head: string;
  ownerScopeDigest: string;
  desktopDigest: string;
  scopeDigest: string;
  contextDigest: string;
  profileHash: string;
  permissions: "desktop-current";
  planningCommand: string;
  catalog: Catalog;
  guardActor(): void;
  guardRegistration(): void;
  guard(): Promise<void>;
  guardWriting(attempt: import("../storage/planning-journal.mjs").PlanningWriteAttempt,
    phase: "beforeRegister" | "beforeCommit"): Promise<void>;
}

export interface PlanningWriteGuards {
  readonly attempt: import("../storage/planning-journal.mjs").PlanningWriteAttempt;
  guardWriting: PlanningScope["guardWriting"];
  beforeApply(attempt: import("../storage/planning-journal.mjs").PlanningWriteAttempt): void;
  guardClosing(attempt: import("../storage/planning-journal.mjs").PlanningWriteAttempt): void;
}

export interface FormPreview extends Confirm {
  text: string;
  branch: string;
  head: string;
  actor: string;
  actorSource: PlanningCliCapabilities["actorSource"];
  permissions: "desktop-current";
}

export interface PlanningView {
  requestId: string;
  phase: PlanningPhase;
  plan?: string;
  linked?: boolean;
  catalogMatch?: true;
  reason?: string;
}

export interface CandidateInput {
  constraints: Constraints;
  candidate: Candidate;
}

export interface CreatedPlan {
  id: string;
  path: string;
  revision: string;
  linked: boolean;
  reason?: string;
}

export type CandidateView = {state: "writing"; requestId: string} | ({
  state: "candidate";
  id: string;
  path: string;
  revision: string;
  text: string;
  files: Data[];
  composition: Composition;
  warnings: CheckWarning[];
  restrictions: string[];
  contextChanged: boolean;
} & ({canCreate: true; digest: string} | {canCreate: false; digest?: never}));

export interface Planning {
  cliCapabilities(): Promise<Result<PlanningCliCapabilities>>;
  create(requestId: string, input: CandidateInput & {digest: string}): Promise<Result<CreatedPlan>>;
  previewCandidate(requestId: string, input: CandidateInput): Promise<Result<CandidateView>>;
  preview(brief: Brief): Promise<Result<FormPreview>>;
  send(input: Confirm & { acceptDesktopPermissions: true }): Promise<Result<PlanningView>>;
  reconcile(input: { requestId: string }): Promise<Result<PlanningView>>;
  reconcileCreation(requestId: string): Promise<Result<PlanningView>>;
  cancel(requestId: string): Promise<Result<PlanningView>>;
  status(requestId: string): Promise<Result<PlanningView>>;
}
