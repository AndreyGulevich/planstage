import type {Migration,MigrationOptions} from "./legacy/index.mjs";
import type {createExtensions} from "./extensions.mjs";

type Fields = Record<string, unknown>;
type AsyncValue<T> = T | Promise<T>;
export type CoreStatus = "READY" | "BLOCKED" | "UNKNOWN";
export type CoreAction = "propose" | "create" | "activate" | "revise" | "layout" | "begin" | "finish" |
  "block" | "resume" | "claim" | "release" | "assign" | "review" | "verify" | "deliver" | "accept" |
  "complete" | "archive" | "restore" | "cancel" | "reopen" | "retire" | "revert" | "rollback" | "transfer" | "sync" |
  "supersede" | "follow-up" | "link";

export interface CoreActor extends Fields {
  id: string;
  source?: "local" | "github" | "gitlab" | "external";
  kind?: "agent" | "user" | "human";
  actions?: string[];
  principal?: string;
  server?: string;
  project?: string;
  workspace?: string;
  authorized?: boolean;
  independent?: boolean;
  expiresAt?: string;
  revoked?: boolean;
}
export interface CoreObservationRequest {
  project: string; plan: string; generation: number; revision: string; policyDigest: string;
  now?: string; unit?: string;
}
export interface CoreDeliveryProof extends Fields {
  id: string; project: string; plan: string; generation?: number; server?: string; source: string;
  target: string; units: string[]; revision: string; policyDigest: string;
  input: string; output: string; author: string; observedAt: string;
  authorized: boolean; revoked: boolean; complete: boolean;
  jobsComplete?: boolean;
  jobs?: (Fields & {name: string; revision: string; passed?: boolean; cancelled?: boolean; revoked?: boolean; superseded?: boolean})[];
}
export interface CoreDeliveryPage {
  records: (CoreDeliveryProof & { generation: number })[]; complete: boolean; head?: string;
}
export interface CoreReviewPage {
  records: (Fields & {id: string; project: string; server: string; source: string; plan: string; generation: number;
    subject: string | {kind: string; id: string}; revision: string; policyDigest: string; authorized: boolean;
    revoked: boolean; decision: string; target?: string; input?: string; output?: string})[];
  complete: boolean; authors?: string[]; authorsComplete?: boolean;
}
export interface CoreDecisionClient {
  project: string; server: string;
  identity?(request: CoreObservationRequest): AsyncValue<CoreActor | undefined>;
  deliveries?(request: CoreObservationRequest & {target: string}): AsyncValue<CoreDeliveryProof[] | CoreDeliveryPage | undefined>;
  reviews?(request: CoreObservationRequest): AsyncValue<CoreReviewPage | undefined>;
}
export interface CoreObservation extends Fields {
  status: CoreStatus; reasons: {code: string; status: CoreStatus; message: string}[];
  actor?: CoreActor; facts: Fields;
}
export interface CoreUnit extends Fields {
  id: string;
  title: string;
  kind: "group" | "stage" | "task";
  criterion: string;
  parent?: string;
  dependsOn?: (string | {id: string; condition: string})[];
  paths?: string[];
  blocked?: boolean;
  progress: "pending" | "in_progress" | "partial" | "done";
}
export interface CorePlan extends Fields {
  version: 5;
  id: string;
  project: string;
  generation: number;
  title: string;
  goal: string;
  layout: "file" | "directory";
  status: "draft" | "active" | "blocked" | "completed" | "cancelled" | "archived";
  schema: string;
  workflow: string;
  type: string;
  units: CoreUnit[];
  checks: Fields[];
  requirements: Fields[];
  rollbackOf?: {id:string; generation:number; revision:string};
  documents: Record<string, string | (Fields & {text: string})>;
}
export interface CoreRead {
  action?: "list" | "status" | "catalog" | "context" | "next" | "explore" | "history" | "evaluate" |
    "checks" | "continue" | "receipt" | "candidates" | "compare" | "doctor" | "inspectImport";
  path?: string;
  mapping?: Record<string,string>;
  baseKind?: "previous" | "accepted" | "reviewed" | "explicit";
  baseRevision?: string;
  targetRevision?: string;
  params?: Omit<CoreChange,"action">;
  id?: string;
  generation?: number;
  unit?: string;
  operation?: CoreAction;
  mode?: "minimal" | "focused" | "stage" | "full" | "adaptive";
  query?: string;
}
export interface CoreAcceptanceSubject {
  kind: "plan" | CoreUnit["kind"] | "requirement";
  id: string;
}
export type CoreCheckSelectionMode = "focused" | "affected" | "stage" | "full" | "final";
export interface CoreChange extends Fields {
  action: CoreAction;
  ids?: string[];
  when?: "manual" | "after-close" | "age" | "release";
  ageDays?: number;
  operationId?: string;
  id?: string;
  title?: string;
  goal?: string;
  unit?: string;
  reason?: string;
  reference?: string;
  layout?: CorePlan["layout"];
  expectedRevision?: string;
  importSource?: {path:string;mapping:Record<string,string>;digest:string};
  previous?: string;
  replacement?: string;
  owner?: string;
  assignee?: string | {id:string};
  tasks?: (string | (Partial<CoreUnit> & {title: string}))[];
  units?: (Partial<CoreUnit> & {title: string})[];
  documents?: CorePlan["documents"];
  checks?: Fields[];
  requirements?: Fields[];
  change?: Fields & {transform?:{kind:"convert"|"split"|"merge";from:string[];to:string[];mapping:Record<string,string[]>}};
  mode?: "plan" | CoreCheckSelectionMode;
  selectionMode?: CoreCheckSelectionMode;
  focus?: string;
  delta?: string;
  source?: string;
  target?: string;
  externalId?: string;
  expiresAt?: string;
  subject?: CoreAcceptanceSubject | {kind:"document"|"section"|"change";id:string};
  type?: string;
  remarks?: Fields[];
  supersedes?: string;
  decision?: "approved" | "rejected";
  actor?: never;
  facts?: never;
  policy?: never;
  project?: never;
  provider?: never;
}
export interface CoreWorkspaceEvidence extends Fields {
  project: string;
  plan: string;
  kind: "plan" | "task" | "stage" | "requirement" | "contract";
  id: string;
  generation: number;
  revision: string;
  source: string;
  proof: string;
  verified: boolean;
  current?: boolean;
}
export type CoreWorkspaceBasis = Pick<CoreWorkspaceEvidence,
  "project" | "plan" | "kind" | "id" | "generation" | "revision" | "source" | "proof"> &
  {condition: string; receipt?: string};
export interface CoreOperation {
  id:string;
  kind:"read" | "change" | "tool" | "recovery";
  available:boolean;
  inputs:string[];
  parameters:{name:string;required:boolean;when?:string;values?:string[]}[];
  modes:string[];
  alternatives:string[];
  capabilities:string[];
  reasons:CoreResult["reasons"];
  nextActions:string[];
}
export interface CoreOwnerChallenge {
  readonly operationId: string;
  readonly preview: string;
}
export interface CoreOwnerConfirmation extends CoreOwnerChallenge {
  id: string;
  authorized: boolean;
  used: boolean;
  revoked: boolean;
  expiresAt: string;
}
export interface CoreResult extends Fields {
  archive?: {id:string; status:CoreStatus; reasons:CoreResult["reasons"]; from?:string; to?:string;
    paths?:{from:string;to:string}[]; conflicts?:string[]; dependencies?:Fields[]; rules?:Fields[]; shared?:Fields[]}[];
  ownerChallenge?: CoreOwnerChallenge;
  version: 1;
  status: CoreStatus;
  reasons: {code: string; message: string; target?: string}[];
  operationId?: string;
  digest?: string;
  expiresAt?: string;
  axes?: Record<string,{state:string|boolean;known:boolean;applicable:boolean;source:string;observedAt:string|null;
    done?:number;total?:number;current?:CoreStatus;readiness?:CoreStatus}>;
  nextNodes?: Fields[];
  operations?: CoreOperation[];
  dependencies?: Record<string,{id:string;condition:string;status:CoreStatus;reasons:CoreResult["reasons"]}[]>;
  settings?: Record<"language"|"layout",{value:string;source:"default"|"local"|"policy";choices:string[];
    status:CoreStatus;reasons:CoreResult["reasons"]}>;
  importSource?: {path:string;source:string|null};
  related?: {id:string;status:string;path:string}[];
  proposals?: {index:number;line:number;id:string;title:string;progress:"pending"|"done"}[];
  rules?: Fields[];
  decisions?: Fields[];
  alternatives?: unknown[];
  questions?: unknown[];
  acceptances?: (Fields & {scope?:CoreAcceptanceSubject;generation?:number;superseded?:boolean;revoked?:boolean})[];
  partialDecisions?: {scope:CoreAcceptanceSubject;status:CoreStatus;reasons:CoreResult["reasons"];used:Fields}[];
  selectionMode?: CoreCheckSelectionMode;
  selection?: (Fields & {id:string;type:string;unit?:string;required:boolean;reason:string})[];
  excluded?: {id:string;unit?:string;required:boolean;reason:"outside_focus"|"unaffected"|"optional"|"coverage_unknown"}[];
  syncSteps?: Fields[];
  impact?: Fields;
  id?: string;
  plan?: CorePlan;
  workspaceBasis?: CoreWorkspaceBasis[];
  decision?: CoreResult;
  revisions?: {intent: string; progress: string; files: string};
  changes?: {path: string; before: string | null; after: string | null}[];
  eligible?: {id: string; title: string; status: CoreStatus; reasons: CoreResult["reasons"]; decisions?:Partial<Record<CoreAction,CoreResult>>; assignment?:"mine"|"other"|"free"}[];
  receipt?: Fields;
}
export interface CoreObservationRow extends Fields {
  key: string;
  action: string;
  plan: CorePlan | {project:string; units:never[]; checks:never[]; requirements:never[]};
  actor: CoreActor;
  unit?: string;
  phase?: string;
  operationId?: string;
  now: string;
}
export interface CoreOptions {
  root: string;
  project?: string;
  policy?: Fields;
  actor?: CoreActor;
  identify?: (scope: Fields) => AsyncValue<CoreActor>;
  observe?: (scope: Fields & {plan: CorePlan; actor: CoreActor}) => AsyncValue<Fields>;
  observeMany?: (scope: {project:string; actor:CoreActor; revision:string; requests:CoreObservationRow[]}) =>
    AsyncValue<{revision:string; results:Record<string,Fields>}>;
  extensions?: ReturnType<typeof createExtensions>;
  runners?: Record<string, {version: string; files?: string[]; environment?: unknown; ttl?: number;
    resources?: string[]; fresh?: boolean; noFilesReason?:string; revoked?:boolean; run: (input: Fields) => AsyncValue<Fields>}>;
  analysis?: Fields;
  sources?: Record<string, Fields>;
  requirementClients?: Record<string, object>;
  registry?: {read: () => AsyncValue<Fields>; apply: (request: Fields) => AsyncValue<Fields>;
    lookup?: (request: Fields) => AsyncValue<Fields>};
  workspace?: (input: {plan?: CorePlan; project?:string; actor: CoreActor}) =>
    AsyncValue<Fields & {evidence?: CoreWorkspaceEvidence[]}>;
  workspaceClients?: Record<string,{observe(input:Fields):AsyncValue<Fields>;lookup(input:Fields):AsyncValue<Fields>;update(input:Fields):AsyncValue<Fields>}>;
  desktop?: Partial<import("../application/codex-types.js").Desktop>;
  /** Условно расходует действующее согласие. READY содержит его поля и used: true.
   * При потере ответа resolveOutcome(operationId, "owner") возвращает тот же исход. */
  confirmOwner?: (challenge: CoreOwnerChallenge) => Promise<CoreResult & Partial<CoreOwnerConfirmation>>;
  resolveOutcome?: (operationId: string, phase?: string) => AsyncValue<Fields>;
  resolveAssignee?: (request: {id: string; project: string; unit: string; operationId: string}) => AsyncValue<CoreActor>;
  commitTransfer?: (request: Fields) => AsyncValue<Fields>;
  migration?: Omit<MigrationOptions, "root" | "project" | "actor">;
  legacyAdmission?: (scope: Fields) => AsyncValue<Fields>;
}
export interface CoreComparisonRow {
  kind: "plan" | "goal" | "documents" | "units" | "checks" | "requirements";
  id: string;
  before?: Fields;
  after?: Fields;
  beforeIndex?: number;
  afterIndex?: number;
}
export type CoreComparison = Pick<CoreResult,"version" | "reasons"> & {
  baseKind?: CoreRead["baseKind"] | "explicit";
  baseOperationId?: string;
} & ({
  status: "READY";
  baseRevision: string;
  targetRevision: string;
  revisions: string[];
  added: CoreComparisonRow[];
  removed: CoreComparisonRow[];
  changed: CoreComparisonRow[];
} | {
  status: "UNKNOWN" | "BLOCKED";
  baseRevision?: string;
  targetRevision?: string;
  revisions?: string[];
});
export type CoreDesktopCapabilities = Record<"open"|"discuss"|"execute"|"plan",{
  available:boolean;
  reasons:CoreResult["reasons"];
  nextActions:string[];
}>;
export interface PlanStageCore {
  read(input: CoreRead & {action:"compare"; id:string}): Promise<CoreComparison>;
  read(input?: CoreRead): Promise<CoreResult>;
  preview(input: CoreChange): Promise<CoreResult>;
  apply(input: CoreChange & {operationId: string; digest: string}): Promise<CoreResult>;
  recover(input: {operationId: string; digest?: string; mode?: "finish" | "rollback"}): Promise<CoreResult>;
  tools(input: Fields & {tool:"desktop"; mode:"inspect"|"preview"|"apply"}): Promise<CoreResult & {
    capabilities?:CoreDesktopCapabilities; nextActions?:string[]; text?:string; permissions?:"desktop-current";
    designDigest?:string; textDigest?:string; independentReview?:Fields;
    outcome?:{queueId?:string;turnId?:string};
  }>;
  tools(input: {tool:"settings";mode:"inspect"|"preview"|"apply";change?:{language?:"ru"|"en";layout?:CorePlan["layout"]};
    operationId?:string;digest?:string;expiresAt?:string}): Promise<CoreResult>;
  tools(input: Fields & {tool: "clients" | "extensions" | "migrate" | "workspace" | "desktop"; mode: string}): Promise<CoreResult>;
  migration: Migration;
  extensions?: CoreOptions["extensions"];
}
