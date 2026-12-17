import type {Migration,MigrationOptions} from "./legacy/index.mjs";
import type {createExtensions} from "./extensions.mjs";

type Fields = Record<string, unknown>;
type AsyncValue<T> = T | Promise<T>;
export type CoreStatus = "READY" | "BLOCKED" | "UNKNOWN";
export type CoreAction = "attach" | "prepare-graph" | "propose" | "create" | "activate" | "revise" | "layout" | "begin" | "finish" |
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
  graph?: StageGraphPatch;
  expected?: Stamp;
  schema?: string;
  preset?: string;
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
export type TaskFormat = "spec-driven" | "planstage" | "custom";
export interface Binding {
  taskFormat:TaskFormat;
  presetInputs?:{source:string; origin:{path:string}|{repo:string;sha:string};
    name:string; schema:string; presetHash:string; schemaHash:string|null}[];
  root: string;
  store: string;
  storeId?: string;
  id: string;
  changeDir: string;
  schema: string;
  preset?: string;
  source: string;
  fingerprint: string;
  artifacts: (Fields & {id:string; generates:string; requires?:string[]})[];
  apply?: Fields & {requires?:string[]; tracks?:string};
}

export interface CoreOptions {
  area?:string; proofs?:{decisions?:Record<string,string>; sources?:Fields[]};
  state?: StateClient; revisionFacts?: RevisionFacts;
  now?: ()=>Date;
  projectBinding?: {root:string; store:string; storeId?:string; project:string; projectHash:string;
    files?:Record<string,string>; trustedPolicy?:string; extensions?:string[]};
  openSpec?: {
    store?: {id:string; path:string; checkout?:"shared"|"dedicated"};
    userSchemas?: string;
    collections?: ({path:string; repo?:never} | {repo:string; sha:string; path:string})[];
    fetchCollection?: (pin:{repo:string; sha:string})=>AsyncValue<string>;
    expected?: Pick<Binding,"root"|"store"|"storeId"|"id"|"fingerprint">;
  };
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

export type CoreOperationResult<T> =
  | {status: "READY"; value: T}
  | {status: "BLOCKED" | "UNKNOWN"; reasons: CoreResult["reasons"]};

export interface Entry {path:string; sha256:string}
export interface TrackedTask {
  taskFormat:TaskFormat;
  sourcePath:string;
  line:number;
  description:string;
  done:boolean;
  sha256:string;
  group?:string;
  unitId?:string;
}

export type WorkType = "feature" | "bugfix" | "research" | "migration" | "refactoring";
type UnitKind = "task" | "stage" | "group";
type Dependency = "done" | "delivered";
type Requirement = "implementation" | "checks" | "verification" | "planning" | "review" | "delivery" | "release" | "deployment";
type HardLimit = {mode:"hard";limit:number};
type SizeRule = HardLimit | {mode:"warn";limit:number} | {mode:"off"|"custom";limit?:number};
type VoteRule = {sources?:string[]; source?:string; independent?:boolean; quorum?:number};
type ReviewRule = VoteRule & {required?:boolean; type?:string; subject?:{kind:string;id:string}; actions?:string[]};
type Reviews = {plan?:ReviewRule; rules?:ReviewRule[]; groups?:{minimum?:number;rules:ReviewRule[]}[]};
type CheckDefinition = {
  id:string; type:string; required?:boolean; unit?:string; files?:string[]; resources?:string[];
  scenarios?:(string|{delta:string;scenario:string})[]; fresh?:boolean; ttl?:number;
};
type DeliverySettings = {
  strategy:"none"|"plan"|"stage"|"group"|"incremental"|"manual";
  provider?:"git"|"gitlab"|"github"|"manual"|"external"; server?:string; target?:string;
  epic?:string; stageTarget?:string; epicMerge?:"mr"|"git"|"none"; integrationRequired?:boolean;
  targets?:{id:string;required?:boolean}[]; groups?:string[][]; parts?:string[];
  exactHead?:boolean; jobs?:string[]; workflow?:{requireSuccessfulCI?:boolean};
};
interface ExecutionSettings {
  execution:{dependency:Dependency;size?:Partial<Record<UnitKind,SizeRule>>};
  checks:{policy:"explicit"|"strict"|"adaptive";verifyImplementation?:boolean;exactBuild?:boolean};
  review?:Reviews & {mode?:"full"|"impact"|"manual";minimum?:{kind:string;id:string}[];required?:boolean};
  delivery:DeliverySettings;
  acceptance:{mode:"none"|"manual"|"automatic"|"independent"|"agent"|"external"|"combined";
    require?:Requirement[];scope?:CoreAcceptanceSubject|CoreAcceptanceSubject["kind"];approvals?:VoteRule[]};
  complete?:{enabled?:boolean;require?:Requirement[];verifyBeforeReceipt?:boolean};
}
type SettingsPatch = {[K in keyof ExecutionSettings]?:Partial<ExecutionSettings[K]>};
export interface Constraints {
  allowedTypes?:WorkType[];
  execution?:{size?:Partial<Record<UnitKind,HardLimit>>};
  checks?:{rules?:CheckDefinition[]};
  review?:Reviews;
  acceptance?:{require?:Requirement[]};
  complete?:{require?:Requirement[]};
}
export interface ProjectConfig {
  version:4; project:string; language?:"ru"|"en";
  defaults?:SettingsPatch & {type?:WorkType};
  constraints?:Constraints;
  declarations?:{checks?:string[];rules?:string[]};
  extensions?:{required?:string[]}; trustedPolicy?:string;
  coordination?:{registry:"local"|"shared";exclusivity?:"task"|"stage"|"files";leaseSeconds?:number;limit?:number};
}
export interface StageGraph {
  version:6; type:WorkType; settings:ExecutionSettings;
  units:{id:string; kind:UnitKind; criterion:string; title?:string; parent?:string;
    required?:boolean; paths?:string[]; assignee?:string; priority?:number; sourcePath?:string;
    dependsOn?:(string|{id:string;condition?:Dependency})[]}[];
  preparation?:{areas?:{area:string}[];questions?:Fields[];decisions?:Fields[]};
  checks?:CheckDefinition[]; requirements?:Fields[]; noDeltaReason?:string;
}
export type StageGraphPatch = Partial<Omit<StageGraph,"settings">> & {
  settings?:Omit<SettingsPatch,"delivery"> & {delivery?:Omit<Partial<DeliverySettings>,"epic"> & {epic?:string|null}};
};
export interface EffectiveSettings {
  graph:StageGraph; type:WorkType; settings:ExecutionSettings;
  sources:Record<string,"builtin"|"defaults"|"saved"|"author">;
  coordination?:ProjectConfig["coordination"];
  obligations:{
    limits:Partial<Record<UnitKind,number>>;
    review:{source:"project"|"client"|"plan";review:Reviews}[];
    checks:CheckDefinition[]; acceptance:Requirement[]; complete:Requirement[]; sources:Record<string,string[]>;
  };
}

export interface ChangeKey {project:string; store:string; id:string}
export interface Key extends ChangeKey {generation:number}
export interface RegistrationState extends ChangeKey {
  policyRevision:number; lastGeneration:number; activeGeneration:number|null;
}
export interface Stamp extends Key {policyRevision:number; revision:number; intent:string; stateVersion:number}
export interface SnapshotRef {ref:string; sha256:string}
export interface StateSnapshot {
  before:Record<string,string>; after:Record<string,string>; choice:Fields;
}
interface StateFiles {snapshot:SnapshotRef; before:Entry[]; after:Entry[]}
export interface RegisterRequest extends StateFiles {
  expected:RegistrationState; operationId:string; digest:string; intent:string;
}
export interface LeaseIdentity {actor:string;session:string;workspace:string}
export interface LeaseFence extends LeaseIdentity {leaseId:string;leaseGeneration:number}
export interface LeaseScope {unit:string;ancestors:string[];members:string[];paths:string[];tree:string}
export interface LeaseCommand {
  expected:Stamp;unit:string;session:string;action:"claim"|"renew"|"release";operationId:string;
  registryVersion:number;leaseGeneration:number;leaseId?:string;recoveryOf?:string;
}
export interface Lease extends LeaseFence {
  expected:Stamp;unit:string;scope:LeaseScope;action:LeaseCommand["action"];operationId:string;recoveryOf?:string;
  policyHash:string;protection:number;registryVersion:number;issuedAt:number;now:number;expiresAt:number;renewAt:number;
}
export interface RegistryView {
  coordination:ProjectConfig["coordination"]|null;protection:number;version:number;projectVersion:number;
  now:number;entries:Lease[];attempts:Fields[];pending:{operationId:string;fingerprint:string;request:ProtectionChange}|null;
}
export interface ProtectionChange {
  version:number;operationId:string;policyHash:string;coordination?:ProjectConfig["coordination"];
}
export interface RegistryOperations {
  read():Promise<CoreOperationResult<RegistryView>>;
  transition(command:LeaseCommand):Promise<CoreOperationResult<Lease>>;
  outcome(key:Key,id:string):Promise<CoreOperationResult<Lease>>;
  switchPolicy(request:ProtectionChange):Promise<CoreOperationResult<{
    version:number;policyHash:string;policyRevision:number;protection:number;
  }>>;
}
export interface RegistryClient extends RegistryOperations {
  maintain(command:LeaseCommand,activity:{working?:boolean;checking?:boolean}):Promise<CoreOperationResult<Lease>>;
}
export interface Request {
  lease?:LeaseFence;releaseLease?:boolean;projectVersion?:number;
  expected:Stamp; operationId:string; digest:string;
  effect?:StateFiles & {external:boolean; paths?:string[]; origin?:string};
  projectChange?:{version:number; data:Fields};
}
export interface CoreEvent extends Fields {
  type:string; subject:string; actor:string; operationId:string; expected:Stamp; digest:string;
  intent?:string; paths?:string[]; receipt?:{id:string; sha256:string};
}
export interface RevisionSource {
  readonly caseSensitive?:boolean;
  time?():number;
  observeTime?(now:number,floor:number):boolean;
  compareAndSwapTimed?(expected:string|null,prepare:(now:number)=>{checksum:string;state:Fields}|null):AsyncValue<boolean>;
  read():AsyncValue<{checksum:string; state:Fields}|null>;
  compareAndSwap(expected:string|null,next:{checksum:string; state:Fields}):AsyncValue<boolean>;
}
export interface StateProject {
  version:number; policyRevision:number; policyHash:string; data:Fields;
}
export interface StateProof {
  recoveryLease?:LeaseFence;
  operationId:string; digest:string; status:"READY"|"BLOCKED"; sha256:string;
  local?:{disposition:"unchanged"|"proposal"|"manual";files:Entry[];reasons:CoreResult["reasons"]};
}
export interface StateClientOptions {
  root:string; project:string; store:string;
  source?:RevisionSource; shared?:boolean; coordination?:ProjectConfig["coordination"]; policyHash:string;
}
export interface StateClient {
  readonly shared:boolean;
  registry(identity:LeaseIdentity):RegistryOperations;
  lookup(key:ChangeKey):Promise<CoreOperationResult<RegistrationState>>;
  register(request:RegisterRequest):Promise<CoreOperationResult<Stamp>>;
  registration(key:ChangeKey,operationId:string):Promise<CoreOperationResult<{request:RegisterRequest;stamp:Stamp}>>;
  read(key:Key):Promise<CoreOperationResult<Stamp>>;
  inspect(key:Key):Promise<CoreOperationResult<{stamp:Stamp;status:string;events:CoreEvent[];pending:Fields[]}>>;
  start(request:Request,events:readonly CoreEvent[]):Promise<CoreOperationResult<Stamp>>;
  commit(request:Request,events:readonly CoreEvent[],proof?:StateProof, verify?:()=>CoreOperationResult<boolean>):Promise<CoreOperationResult<Stamp>>;
  outcome(key:Key,operationId:string,domain?:"plan"|"lease"):Promise<CoreOperationResult<CoreResult>>;
  project():Promise<CoreOperationResult<StateProject>>;
  setPolicy(version:number,policyHash:string,data?:Fields):Promise<CoreOperationResult<StateProject>>;
  saveSnapshot(input:{before:Record<string,string|Uint8Array>;after:Record<string,string|Uint8Array>;choice:Fields}):Promise<CoreOperationResult<SnapshotRef>>;
  snapshot(ref:SnapshotRef):Promise<CoreOperationResult<StateSnapshot>>;
}

export interface ChangePreview {
  input:CoreChange; binding:Binding; registration:RegistrationState; expected:RegistrationState|Stamp;
  operationId:string; digest:string; intent:string; archive:string; effective:EffectiveSettings;
  tasks:TrackedTask[]; before:Entry[]; after:Entry[];
  diff:{path:string;before:string|null;after:string}[];
}

export interface Preparation {
  available:string[]; missing:string[]; basis:Record<string,string>;
  complete:boolean; destinations:Record<string,string>;
  experiments:{question:string; method:string; revision:string; cases:{unit:string;check?:string;scenario?:string}[]}[];
  nodes:{id:string;requires:string[];unlocks:string[];output:string;paths:string[];
    waiting:string[];done:boolean; template?:string; instruction?:string}[];
}
export interface SearchResult {
  items:{kind:string;path:string;change?:string;area?:string;title:string;revision:string;text?:string}[];
  partial:boolean; unavailable:string[];
}

export interface DeltaView {
  id:string; area:string; rule:string; name:string; toName?:string;
  operation:"ADDED"|"MODIFIED"|"RENAMED"|"REMOVED";
  base:string|null; current:string|null; proposed:string|null;
  scenarios:{name:string;sha256:string}[]; baseScenarios:{name:string;sha256:string}[];
  conflict:boolean; move?:string; overlaps:{change:string;name:string;scenarios:string[];sha256:string;sameRule:boolean}[];
  partial:boolean;
}
export interface DeltaProofs {
  accepted?:DeltaView[];
  moves?:{from:string;to:string}[];
  retirements?:(Entry & {consent:true;saved:string})[];
}

export interface WaitPlan extends StageGraph, Key {
  revision:number;
  workspacePlans?:WaitPlan[];
  contracts?:{id:string;units:string[]}[];
}
export interface WaitSubject {
  key:Key; kind:UnitKind|"plan"|"specification"|"contract"|"requirement"; id:string; revision:number;
}
export interface WorkspaceLink {
  type:"depends-on"|"related-to"|"basis";
  from:WaitSubject; to:WaitSubject;
  condition:Dependency|"accepted"|"closed"|"published"; source:string;
}
export interface DeliveryPart {
  id:string; units:string[]; results:string[]; targets:string[];
  provider:NonNullable<DeliverySettings["provider"]>|"mr"; position?:number; from?:string;
}
export interface WaitGraph {
  edges:(WorkspaceLink & {type:"depends-on";waitFor:WorkspaceLink["condition"];parts?:DeliveryPart[]})[];
  blocks:(Omit<WorkspaceLink,"type"> & {type:"blocks"})[];
}

export interface RevisionFacts extends Omit<DeltaProofs,"accepted"> {
  sizes?:Record<string,{actual?:number;allowed?:boolean}>;
  authors?:string[]; authorsComplete?:boolean;
  reviews?:RevisionVote[]; reviewsComplete?:boolean;
  selection?:{authorized:boolean;reason:string;subjects:{kind:string;id:string}[]};
  impactComplete?:boolean;
  links?:WorkspaceLink[]; workspacePlans?:WaitPlan[]; contracts?:WaitPlan["contracts"];
}
export interface RevisionVote {
  target:string; principal:string; id:string; source:string; type:string; at:string;
  decision:"approved"|"rejected"; subject?:{kind:string;id:string};
  independent?:boolean; authorized:boolean; expiresAt?:string;
  revoked?:boolean; superseded?:boolean; replaced?:boolean; stale?:boolean;
  reportVerified?:boolean; unavailable?:boolean; remarks?:{required:boolean;resolved:boolean}[];
}
export interface ReviewScope {
  mode:"full"|"impact"|"manual"; target:string; subjects:string[]; changed:string[];
  reasons:string[]; selection?:RevisionFacts["selection"];
  before:[string,string][]; after:[string,string][];
  groups:{source:"plan"|"project"|"client";minimum:number;rules:ReviewRule[]}[];
  admission:{status:"READY"|"UNKNOWN"|"BLOCKED";votes:RevisionVote[];reasons:CoreResult["reasons"]};
}
export interface RevisionPlan {
  id:string; graph:StageGraph; stamp:Stamp; intent:string; proof:Fields; policy:string;
  status?:"draft"|"active"; action?:"activate"|"revise"; firstApproval?:"create"|"activate";
  tasks:TrackedTask[]; effective:EffectiveSettings; facts?:RevisionFacts; actor?:CoreActor; now?:string;
  preparation?:Preparation; deltas?:DeltaView[]; waits?:WaitGraph; parts?:DeliveryPart[];
  links?:WorkspaceLink[]; mapping?:Record<string,string[]>; exclusions?:Record<string,string>; materials:Entry[];
}
export interface RevisionInput {
  action:"activate"|"revise"; id:string; expected:Stamp;
  graph?:StageGraphPatch; mapping?:Record<string,string[]>; exclusions?:Record<string,string>;
}
export interface ExpectedScenario {absence?:boolean;delta:string;scenario:string;checks:string[]}
export interface RevisionPreview extends Request {
  input:RevisionInput; intent:string; archive:string; effective:EffectiveSettings;
  tasks:TrackedTask[]; preparation:Preparation; deltas:DeltaView[]; scope:ReviewScope;
  before:Entry[]; after:Entry[]; diff:ChangePreview["diff"]; waits:WaitGraph; parts:DeliveryPart[];
  coverage:ExpectedScenario[]; warnings:{code:string;unit:string}[];
  exclusions:{from:string;reason:string;before:string[];criterion:string;fromRevision:number;toRevision:number}[];
  history:{from:string;to:string;fromRevision:number;toRevision:number;before:string[];after:string[];
    criterion:string;nextCriterion:string}[];
  invalidated:{units:string[];checks:string[];delivery:string[];reviews:string[]};
}
