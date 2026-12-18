import type {createExtensions} from "./extensions.mjs";

type Fields = Record<string, unknown>;
type AsyncValue<T> = T | Promise<T>;
export type CoreStatus = "READY" | "BLOCKED" | "UNKNOWN";
export type CoreAction = CoreChange["action"];
export interface CoreActor extends Fields {
  session?:string;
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
export type CoreSession = CoreActor & {session:string;workspace:string};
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
export type CoreUnit = StageGraph["units"][number];
export interface CorePlan extends StageGraph, Key {
  stamp: Stamp;
  title?:string;
  goal?:string;
  status: "preparing" | "draft" | "active" | "completed" | "cancelled" | "superseded";
}
export type CoreRead =
  | {action?:"list"|"explore";query?:string}
  | {action:"catalog"|"doctor"}
  | {action:"settings";proposedOpenSpec?:string}
  | {action:"status"|"continue"|"history"|"checks"|"compare"|"delivery"|"registry";id:string}
  | {action:"receipt";id:string;generation?:number}
  | {action:"next"|"context";id:string;unit?:string}
  | {action:"evaluate";request:CoreChange};
export interface CoreAcceptanceSubject {
  kind: "plan" | CoreUnit["kind"] | "requirement";
  id: string;
}
export type CoreCheckSelectionMode = "focused" | "affected" | "stage" | "full" | "final";
export type VerificationScope = {mode?:"plan"|CoreCheckSelectionMode;focus?:string;unit?:string;selectionMode?:CoreCheckSelectionMode};
type Creating = {action:"create"|"propose";id:string;graph?:StageGraphPatch;schema?:string;preset?:string;title?:string;goal?:string};
type Existing = {id:string;expected:Stamp};
export type CoreChange = {operationId?:string} & (
  | {action:"policy";expectedVersion:number}
  | Creating
  | {action:"attach";id:string;graph?:StageGraphPatch}
  | (Pick<RevisionInput,"id"|"expected"|"graph">&{action:"activate"})
  | (RevisionInput&{action:"revise"})
  | Existing & (
    | {action:"prepare-graph";graph:StageGraphPatch}
    | {action:"claim"|"renew"|"release"|"begin"|"finish"|"progress";unit:string}
    | {action:"verify";mode?:CoreCheckSelectionMode;focus?:string}
    | {action:"accept";subject?:CoreAcceptanceSubject}
    | {action:"complete"|"archive"}
    | {action:"withdraw";operationId:string;originalDigest:string}
    | {action:"cancel";reason:string}
    | {action:"supersede";reason:string;replacement:string}
  )
);
// Обе строки передаются в JSON без изменения. Отпечаток события не является ключом запроса.
declare const digestKind: unique symbol;
export type CoreEventDigest = string & {readonly [digestKind]?: "event"};
export type CoreRequestDigest = string & {readonly [digestKind]?: "request"};
export type CoreRecovery = Pick<Request,"expected"|"operationId"> & {digest:CoreRequestDigest};
export type CorePendingOperation =
  | (Pick<RegisterRequest,"expected"|"operationId"|"digest"> & {
      phase:"preparing"; action?:never; stage?:never; reference?:never;
    })
  | (CoreRecovery & {
      phase:"pending"|"external"; action:string; stage?:ClosureProgress["stage"]; reference?:string;
    });
export type CorePublicationKey = Pick<CoreRecovery,"operationId"|"digest"> & {sha256:string};
export type CoreApplication = {operationId:string;digest:CoreRequestDigest} & (
  | Exclude<CoreChange,{action:"claim"|"renew"|"release"|"begin"|"finish"|"progress"}>
  | Existing & {action:"begin"|"finish"|"progress";unit:string;confirmation?:Fields}
  | Existing & {action:"claim"|"release"|"renew";unit:string}
);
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
export interface OpenSpecTaskSelection {
  schema:string; preset?:string; fingerprint:string; tracks:string; tasks:TrackedTask[];
}
export interface SchemaSelection {
  schema:string; preset?:string; version:string; schemaVersion?:number;
  schemaHash:string; source:string|Fields; tracks:string; taskFormat:TaskFormat; tasks:TrackedTask[];
}
export interface CoreResult<Pending=Fields> extends Fields {
  schemaChange?:{before:SchemaSelection;after:SchemaSelection};
  affected?:{id:string;before:OpenSpecTaskSelection;after:OpenSpecTaskSelection}[];
  version:1;
  status:CoreStatus;
  reasons:{code:string;message:string;target?:string;subject?:{kind:string;id:string};status?:CoreStatus}[];
  nextActions?:string[];
  operations?:CoreOperation[];
  operationId?:string;
  digest?:string;
  confirmation?:Fields;
  recovery?:CoreRecovery;
  retryHint?:string;
  stamp?:Stamp;
  expected?:Stamp|RegistrationState;
  id?:string;
  managed?:boolean;
  generation?:number;
  policy?:Pick<StateProject,"version"|"policyHash"|"policyRevision">;
  policyRevision?:number;
  rules?:CoreOperationResult<EffectiveSettings>;
  registry?:Pick<RegistryView,"now"|"coordination"|"version"|"protection"|"entries">&{frozen:boolean};
  history?:{id:string;status:string;present:boolean;archived:boolean;stamp:Stamp}[]|RevisionPreview["history"];
  pending?:Pending[];
  changes?:{id:string;managed:false}[];
  setup?:{version:1;status:"UNKNOWN";reasons:CoreResult["reasons"]};
  parts?:DeliveryPart[];
  context?:Fields & {
    recoveries?:CoreRecovery[];
    attempts?:(Omit<Attempt,"checks"|"operations"> & Partial<Pick<Attempt,"checks"|"operations">>)[];
    unit?:CoreUnit; stage?:CoreUnit; goal?:string; goalSource?:{action:"status";revision:number;materials?:string[]};
    task?:TrackedTask; expected?:Stamp; workspace?:string; canEdit?:false;
    details?:{id:string;action:string}[];
    continuation?:{source:"local";details:"history";status:"restricted"|"unavailable"|"empty"|"available";
      reason?:string;operationId?:string;unit?:string;stamp?:Stamp;remaining?:string[];
      checks?:{check:string;operationId:string;integrity:string;passed?:boolean}[];changed?:(keyof WorkSnapshot)[]};
    verify?:{actor:string;session:string;details:"checks";revision?:number;
      source:"restricted"|"unavailable"|"not-applicable"|"not-requested"|"available"|"empty";
      reason?:string;required?:string[];repeat?:string[];fresh?:string[];final?:boolean;
      gaps?:Fields[];confirmed?:Fields[];refuted?:Fields[];warnings?:Fields[];reasons?:CoreResult["reasons"]};
  };
  plan?:CorePlan;
  plans?:{id:string;status:string;stamp:Stamp}[];
  skipped?:{path:string;code:string}[];
  events?:CoreEvent[];
  progress?:Record<string,string>;
  binding?:Binding;
  effective?:EffectiveSettings;
  tasks?:TrackedTask[];
  diff?:ChangePreview["diff"];
  preparation?:Preparation;
  deltas?:DeltaView[];
  scope?:ReviewScope;
  choice?:WorkChoice;
  lease?:Lease;
  releasedLease?:Pick<Lease,"leaseId"|"leaseGeneration">;
  replayed?:boolean;
  inputsChanged?:boolean;
  pendingChecks?:string[];
  canEdit?:boolean;
  attempt?:Attempt;
  continuation?:ClientContinuation;
  continuations?:ClientContinuation[];
  queue?:CoreReply;
  release?:CoreReply;
  receipt?:{id:string;sha256:string};
  route?:PublicationRoute;
  bundle?:ArchiveBundle;
  cleanupPending?:boolean;
  observations?:Observation[];
  coverage?:Coverage;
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
  schemaVersion?:number;
  schemaHash?:string;
  preset?: string;
  source: string;
  fingerprint: string;
  artifacts: (Fields & {id:string; generates:string; requires?:string[]})[];
  apply?: Fields & {requires?:string[]; tracks?:string};
}

export interface ArchiveBundle {
  cancellation?:{reason:string;replacement?:Key;specs:string};
  id:string; expected:Stamp; archive:string; archivedAs:string;
  before:Entry[]; after:Entry[]; added:string[]; deleted:string[]; modified:string[];
  archives:string[]; controls:string; inputs:string; tasks:TrackedTask[];
  skipSpecs:boolean; deltas:DeltaView[]; specs:{area:string;status:"validated"|"removed"}[];
  required:boolean; skips:Record<string,string>;
  archived:{id:string;valid:boolean;issues:{message:string;path:string}[]}[];
}

export type PublicationRoute = {mode:"local"} | {mode:"git";target:string;base:string};
export interface Publication {
  unchangedSpecs?:string;
  origin:Request; reference:string; target?:string; base?:string; head?:string; merge?:string;
  integrated:boolean; complete:boolean; activeAbsent:boolean; reviewed?:boolean; diffVerified:boolean;
  effects:{path:string;before:string|null;after:string|null}[]; identities?:Record<string,string>;
}
export interface WithdrawalEvidence {
  origin:Request;target?:string;base?:string;head?:string;reference?:string;reason:string;sha256:string;
  stopped:{processes:boolean;jobs:boolean;queues:boolean;requests:boolean};
  absent:boolean;history:boolean;published?:boolean;
}
export interface PublicationClient {
  stop?(request:Request,bundle:ArchiveBundle,route:PublicationRoute,reference?:string):
    Promise<CoreOperationResult<WithdrawalEvidence>>;
  authorize(request:Request,route:PublicationRoute,actor:CoreActor):AsyncValue<boolean|undefined>;
  assess(request:Omit<Request,"digest">&{digest?:string},bundle:ArchiveBundle,publication?:Publication,
    files?:Record<string,Uint8Array>):{result:string;build?:string;
    reassessment?:{target:string;verified:boolean;sha256:string}}|undefined;
  publish?(request:Request,bundle:ArchiveBundle,route:PublicationRoute,files:Record<string,Uint8Array>):
    Promise<CoreOperationResult<{reference:string}>>;
  observe?(request:Request,bundle:ArchiveBundle):Promise<CoreOperationResult<Publication>>;
}
export interface ClosureProgress {
  stage:"writing"|"waiting"|"published"; prepared:SnapshotRef; reference?:string; publication?:Publication;
}

export interface CoreOptions {
  publication?:PublicationClient; evidence?:Observation[];
  archiveFacts?: {required:boolean; skips?:Record<string,string>; obligations?:string[]};
  area?:string; proofs?:{decisions?:Record<string,string>; sources?:Fields[]};
  state?: StateClient; revisionFacts?: RevisionFacts; outcomeFacts?:Partial<OutcomePlan["facts"]>;
  authorize?:(request:{actor?:CoreActor;stamp:Stamp;action:"accept"|"complete"|"archive"|"cancel"|"supersede";subject:CoreAcceptanceSubject})=>AsyncValue<boolean|undefined>;
  identitySource?:CoreActor["source"]; identityServer?:string; workFacts?:WorkFacts; finishFacts?:FinishFacts;
  confirmAttemptAbsent?:(attempt:Attempt)=>CoreOperationResult<{absent:true;operationsConfirmed:true;proof:string}>;
  inspectAttempt?:(attempt:Attempt,request:{expected:Stamp;unit:string;scope:LeaseScope;baseline:WorkSnapshot;
    targets:(string|null)[]|null;identity:LeaseIdentity;current?:WorkSnapshot;changed?:(keyof WorkSnapshot)[]})=>CoreOperationResult<AttemptObservation>;
  stageIdle?:(lease:Lease,view:RegistryView)=>boolean;
  now?: ()=>Date;
  projectBinding?: {root:string; store:string; storeId?:string; branch?:string; project:string; projectHash:string;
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
  policy?: {
    constraints?:Constraints;
    declarations?:{checks?:CheckDefinition[];rules?:{id:string;checks:string[]}[]};
  };
  acceptedPolicy?:{policyHash:string;coordination?:ProjectConfig["coordination"]};
  source?: RevisionSource;
  shared?:boolean;
  inputs?:Fields;
  actor?: CoreSession;
  identify?: (scope: Fields) => AsyncValue<CoreSession>;
  observe?: (scope: Fields & {plan: CoreObservationRow["plan"]; actor: CoreActor}) => AsyncValue<Fields>;
  observeMany?: (scope: {project:string; actor:CoreActor; revision:string; requests:CoreObservationRow[]}) =>
    AsyncValue<{revision:string; results:Record<string,Fields>}>;
  extensions?: ReturnType<typeof createExtensions>;
  runners?: Record<string, {version: string; files?: string[]; environment?: unknown; ttl?: number;
    source?:"test"|"manual"|"external"|"agent"|"ci"; targets?:CheckTarget[];
    resources?: string[]; fresh?: boolean; noFilesReason?:string; revoked?:boolean; run: (input: Fields) => AsyncValue<Fields>}>;
  analysis?: Fields;
  sources?: Record<string, Fields>;
  requirementClients?: Record<string, object>;
  workspace?: (input: {plan?: CorePlan; project?:string; actor: CoreActor}) =>
    AsyncValue<Fields & {evidence?: CoreWorkspaceEvidence[]}>;
  workspaceClients?: Record<string,{observe(input:Fields):AsyncValue<Fields>;lookup(input:Fields):AsyncValue<Fields>;update(input:Fields):AsyncValue<Fields>}>;
  desktop?: Partial<import("../application/codex-types.js").Desktop>;
  resolveOutcome?: (operationId: string, phase?: string) => AsyncValue<Fields>;
}
export type CoreDesktopCapabilities = Record<"open"|"discuss"|"execute"|"plan",{
  available:boolean;
  reasons:CoreResult["reasons"];
  nextActions:string[];
}>;
export type CoreReply<Pending=Fields>=CoreResult<Pending> & {nextActions:string[]};
export interface PlanStageCore {
  read(input:{action:"status"|"history";id:string}):Promise<CoreReply<CorePendingOperation>>;
  read(input?:CoreRead):Promise<CoreReply>;
  preview(input:CoreChange):Promise<CoreReply>;
  apply(input:CoreApplication):Promise<CoreReply>;
  recover(input:CoreRecovery):Promise<CoreReply>;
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
type ReviewAction = "activate"|"revise"|"begin"|"finish"|"accept"|"complete";
type ReviewRule = VoteRule & {required?:boolean; type?:string; subject?:{kind:string;id:string}; actions?:ReviewAction[]};
type Reviews = {plan?:ReviewRule; rules?:ReviewRule[]; groups?:{minimum?:number;rules:ReviewRule[]}[]};
export type CheckDefinition = {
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
export interface LeaseScope {unit:string;ancestors:string[];members:string[];paths:string[];pathsComplete:boolean;tree:string}
export interface LeaseCommand {
  expected:Stamp;unit:string;session:string;action:"claim"|"renew"|"release";operationId:string;
  registryVersion:number;leaseGeneration:number;leaseId?:string;recoveryOf?:string;
}
export interface Lease extends LeaseFence {
  expected:Stamp;unit:string;scope:LeaseScope;action:LeaseCommand["action"];operationId:string;recoveryOf?:string;cleanupOf?:string;
  policyHash:string;protection:number;registryVersion:number;issuedAt:number;now:number;expiresAt:number;renewAt:number;
}
export interface RegistryView {
  verifications?:(CoreRecovery & {units:string[];leases:string[];paths:string[];pathsComplete:boolean})[];
  coordination:ProjectConfig["coordination"]|null;protection:number;version:number;projectVersion:number;
  deferred:Record<string,Pick<DeferWork,"basis"|"status"|"code"|"failed">>;
  now:number;entries:Lease[];attempts:Attempt[];pending:{operationId:string;fingerprint:string;request:ProtectionChange}|null;
}
export interface ProtectionChange {
  version:number;operationId:string;policyHash:string;coordination?:ProjectConfig["coordination"];
  absent?:{id:string;expected:Stamp;attempt:string;proof:string}[];
}
export interface RegistryOperations {
  read():Promise<CoreOperationResult<RegistryView>>;
  defer(command:DeferWork):Promise<CoreOperationResult<boolean>>;
  transition(command:LeaseCommand):Promise<CoreOperationResult<Lease>>;
  outcome(key:Key,id:string):Promise<CoreOperationResult<Lease>>;
  switchPolicy(request:ProtectionChange,confirm?:(attempt:Attempt)=>string|undefined):Promise<CoreOperationResult<{
    version:number;policyHash:string;policyRevision:number;protection:number;
  }>>;
}
export interface RegistryClient extends RegistryOperations {
  maintain(command:LeaseCommand,activity:{working?:boolean;checking?:boolean}):Promise<CoreOperationResult<Lease>>;
}
export interface Request {
  acceptance?:CoreResult;
  confirmedExpected?:Stamp;
  work?:{action:"begin"|"finish"|"progress";actor:string};
  verification?:{
    caller:string; actor:string; fresh:boolean; units:Record<string,string[]>;
    prepared?:boolean; reconcile?:string;
    result?:Pick<CoreResult,"pendingChecks"|"inputsChanged"|"observations"|"coverage"|"status"|"reasons">;
  };
  lease?:LeaseFence;releaseLease?:boolean;separateRelease?:boolean;projectVersion?:number;replacement?:Stamp;
  expected:Stamp; operationId:string; digest:string;
  effect?:StateFiles & {external:boolean; paths?:string[]; origin?:string; identities?:Record<string,string>};
  projectChange?:{version:number; data:Fields};
}
export interface CoreEvent extends Fields {
  publication?:CorePublicationKey;
  freshChecks?:string[];
  checking?:boolean;
  reviewBasis?:string; reviews?:Fields[]; reconciledReviews?:Fields[]; reconciledBy?:LeaseIdentity;
  checkProofs?:FinishCheckProof[];
  type:string; subject:string; actor:string; operationId:string; expected:Stamp; digest:CoreEventDigest;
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
  protocol?:Fields;
  verification?:{fingerprint:string;absent:boolean};
  recoveryLease?:LeaseFence; reconciledBy?:LeaseIdentity; reconciledReviews?:Fields[];
  operationId:string; digest:string; status:"READY"|"BLOCKED"; sha256:string;
  local?:{disposition:"unchanged"|"proposal"|"manual";files:Entry[];reasons:CoreResult["reasons"]};
}
export interface StateClientOptions {
  root:string; project:string; store:string;
  source?:RevisionSource; shared?:boolean; coordination?:ProjectConfig["coordination"]; policyHash:string;
}
export interface JournalOperation {
  closure?:ClosureProgress;
  request:Request; events:CoreEvent[]; stamp:Stamp; localPhase?:"writing"|"written"; replacements?:Record<string,string>;
  phase:"pending"|"external"|"checking"|"done"; proof?:StateProof; result?:CoreResult;
}
export interface StateClient {
  readonly shared:boolean;
  closureReceipt(key:Key,options?:{includeStamp:boolean}):Promise<CoreOperationResult<{id:string;sha256:string;stamp?:Stamp}|null>>;
  operation(input:Request):Promise<CoreOperationResult<JournalOperation>>;
  withdraw(input:Request,previous:ClosureProgress|undefined,evidence:Omit<WithdrawalEvidence,"origin">&{reconciledBy:LeaseIdentity},
    verify:()=>CoreOperationResult<boolean>):Promise<CoreOperationResult<{result:CoreResult}>>;
  progressClosure(input:Request,previous:ClosureProgress|undefined,update:
    {stage:"waiting"|"writing";prepared:StateSnapshot}|{stage:"waiting";reference:string}|{stage:"published";publication:Publication},
    verify:()=>CoreOperationResult<boolean>,write?:()=>Record<string,string>):Promise<CoreOperationResult<ClosureProgress>>;
  writeFinish(request:Request,fence:LeaseFence|undefined,verify:()=>CoreOperationResult<boolean>,
    prepareFiles:(guard:()=>void)=>Record<string,string>,write:(guard:()=>void)=>boolean):Promise<CoreOperationResult<boolean>>;
  finishCleanup(input:Request,identity?:LeaseIdentity,verify?:()=>CoreOperationResult<LeaseIdentity>):
    Promise<CoreOperationResult<{result:CoreResult}>>;
  registry(identity:LeaseIdentity):RegistryOperations;
  list():Promise<CoreOperationResult<string[]>>;
  lookup(key:ChangeKey):Promise<CoreOperationResult<RegistrationState>>;
  register(request:RegisterRequest):Promise<CoreOperationResult<Stamp>>;
  registration(key:ChangeKey,operationId:string):Promise<CoreOperationResult<{request:RegisterRequest;stamp:Stamp}>>;
  read(key:Key):Promise<CoreOperationResult<Stamp>>;
  inspect(key:Key):Promise<CoreOperationResult<{projectVersion:number;stamp:Stamp;status:string;
    events:CoreEvent[];pending:Fields[];cancelled?:string[]}>>;
  start(request:Request,events:readonly CoreEvent[],verify?:()=>CoreOperationResult<boolean>,saved?:StateSnapshot):Promise<CoreOperationResult<Stamp>>;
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
    missingPaths?:string[]; waiting:string[];done:boolean; template?:string; instruction?:string}[];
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
  /** Возможность заново подтвердить результат и CI после продвижения каждой цели, включая архив. */
  deliveryCapabilities?: Record<string,{preservation?:boolean;allJobs?:boolean;jobs?:Record<string,boolean>}>;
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
export interface SpecEffect {
  area:string; status:"validated"|"removed"; path:string; before:string|null; after:string|null;
}
export interface RevisionPlan {
  specEffects?:SpecEffect[];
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
  schemaChange?:CoreResult["schemaChange"];
  specEffects:SpecEffect[];
  input:RevisionInput; intent:string; archive:string; archiveRequired?:boolean; effective:EffectiveSettings;
  tasks:TrackedTask[]; preparation:Preparation; deltas:DeltaView[]; scope:ReviewScope;
  before:Entry[]; after:Entry[]; diff:ChangePreview["diff"]; waits:WaitGraph; parts:DeliveryPart[];
  coverage:ExpectedScenario[]; warnings:{code:string;unit:string}[];
  exclusions:{from:string;reason:string;before:string[];criterion:string;fromRevision:number;toRevision:number}[];
  history:{from:string;to:string;fromRevision:number;toRevision:number;before:string[];after:string[];
    criterion:string;nextCriterion:string}[];
  invalidated:{units:string[];checks:string[];delivery:string[];reviews:string[]};
}

export interface WorkSnapshot {
  head:string|null; branch:string|null; index:string; working:string; untracked:string; deleted:string;
}
export interface WorkChoice {
  id:string; canClaim:boolean; canBegin:boolean; action:"claim"|"begin"|"inspect"|"release";
  scope:LeaseScope; basis:string; lease?:Lease; interrupted:boolean;
  reasons:CoreResult["reasons"]; excluded:CoreResult["reasons"]; warnings:{code:string;unit:string}[];
}
export interface AttemptObservation {
  mode:"continue"|"transfer"|"isolate"; proof:string; complete?:boolean; operationsConfirmed?:boolean;
}
export interface Attempt {
  id:string; unit:string; expected:Stamp; actor:string; operationId:string;
  session:string; workspace:string; origin:string; scope:LeaseScope; lease?:LeaseFence;
  paths:string[]; pathsComplete:boolean; caseSensitive?:boolean; baseline:WorkSnapshot;
  checks:string[]; operations:string[]; recoveries?:CoreRecovery[]; previous:ResumeView["previous"];
  remaining?:{expected:Stamp;units:(string|null)[];unit:string;operationId:string;proof:string};
  targets?:(string|null)[]|null; observation?:CoreOperationResult<AttemptObservation>;
  current?:WorkSnapshot; changed?:(keyof WorkSnapshot)[];
  localError?:{status:"BLOCKED"|"UNKNOWN";code:string;message:string};
}
export interface ResumeView {
  mode:AttemptObservation["mode"];
  previous:{id:string; expected:Stamp; unit:string; mode:AttemptObservation["mode"]; proof:string; full:boolean; remaining?:{expected:Stamp;units:(string|null)[]}}[];
  resolvedAttempts:string[];
}
export interface WorkFacts {
  suppliers?:WorkPlan[];
  targetHeads?:Record<string,string>; evidence?:Observation[];
  allowed?:Record<string,boolean>; blocked?:string[]; sizes?:RevisionFacts["sizes"];
  satisfies?:(edge:WaitGraph["edges"][number],stamp:Stamp)=>boolean|undefined;
}
export interface WorkPlan extends StageGraph {
  results?:Record<string,string>; stale?:string[];
  stamp:Stamp; status:string; unit?:string; attempts:Attempt[]; progress:Record<string,string>;
  coordination?:ProjectConfig["coordination"]|null; deferred?:RegistryView["deferred"]; verifications?:RegistryView["verifications"];
  beginReviews?:Record<string,{status:CoreStatus;reasons:CoreResult["reasons"]}>;
  revisions?:CoreEvent[]; facts?:WorkFacts; effective?:EffectiveSettings; waits?:WaitGraph;
  now?:string; identitySource?:CoreActor["source"]; server?:string; caseSensitive?:boolean;
}
export interface DeferWork {
  expected:Stamp; unit:string; projectVersion:number; basis:string; failed?:string[];
  status:"BLOCKED"|"UNKNOWN"; code:string; lease?:LeaseFence; release?:LeaseCommand;
}

export interface FinishFacts {
  observations?:Observation[];
  criteria:Record<string,boolean>; checks?:Record<string,boolean>;
  sizes?:Record<string,{base?:string;allowed?:boolean}>;
  working?:string[]; checking?:string[]; runnableChecks?:string[];
}
export interface FinishCheckProof {unit:string;check:string;actor:string;integrity:string}
export interface FinishPreview {
  checkProofs:FinishCheckProof[];
  expected:Stamp; operationId:string; digest:string; unit:string;
  lease?:LeaseFence; begin?:string; mark:string; origin:string; actor:string; result:string;
  warnings:{code:string;unit:string}[]; measurements:{unit:string;actual?:number;allowed?:boolean;from?:string;files?:string[]}[];
  doneUnits:string[]; releaseLease:boolean;
}

export interface CheckTarget {environment:string; platform:string}
export interface CheckObservation {
  kind:"check"; attempt:string; operationId:string; previous:string[]; observedAt:string; input:string;
  subject:Omit<Stamp,"stateVersion">; source:string; version:string; actor:CoreActor; result:string;
  check:string; mode:CoreCheckSelectionMode; focus?:string; ttl?:number; fresh:boolean; report:Fields; integrity:string;
}
export interface CoveragePlan {
  stamp:Stamp; effective:EffectiveSettings; deltas?:DeltaView[]; prepared?:Preparation; preparation?:Preparation;
  tasks?:TrackedTask[]; now?:string;
  facts?:Fields & {analysis?:Fields; build?:string; operationId?:string; result?:string;
    targets?:Record<string,CheckTarget[]>; checkInputs?:Record<string,Fields>; revoked?:string[];
    logs?:Record<string,string>; verification?:{findings:Fields[]}};
}
export interface CoveragePair {
  check:string; delta?:string; scenario?:string; question?:string; revision?:string; behavior?:string;
  environment?:string; platform?:string; build?:string;
}
export interface Coverage {
  covered:number; total:number; required:string[]; checks:Record<string,boolean>;
  expected:CoveragePair[]; gaps:(CoveragePair & {code:string})[];
  confirmed:(CoveragePair & {attempt:string; observed:string; artifact?:string; limitations?:string})[];
  warnings:Fields[]; refuted:Fields[]; notApplicable:Fields[]; verification?:Fields;
}
export type CoverageResult = CoreOperationResult<Coverage> & {report?:Coverage};
export type CoverageOptions = Pick<CoreOptions,"root"|"projectBinding"|"runners"|"actor"|"now"|"analysis"> & {
  operationId?:string; mode?:CoreCheckSelectionMode|"plan"; focus?:string; selectionMode?:CoreCheckSelectionMode;
  inputs?:Fields; after?:Observation[];
};

export interface BoundDeliveryPart extends DeliveryPart {
  basis?:string; rule:DeliverySettings; now:string; heads?:Record<string,string>;
}
interface ResultObservation {
  id:string; source:string; observedAt:string; authorized:boolean; revoked:boolean; complete:boolean;
  unavailable?:boolean; expiresAt?:string; stale?:boolean; replaced?:boolean; superseded?:boolean;
}
export interface DeliveryObservation extends ResultObservation {
  kind:"delivery"; basis:string; part:string; target?:string; from?:string; position?:number;
  units:string[]; results:string[]; input?:string; output?:string; author:string; server?:string;
  present?:boolean; integrated?:boolean; reachable?:boolean; preserved?:boolean; preservedAt?:string;
  authorVerified?:boolean; method?:string; contentVerified?:boolean; reverted?:boolean;
  jobsComplete?:boolean; jobs?:CoreDeliveryProof["jobs"]; reason?:string; reference?:string; human?:boolean;
}
export type DeliveryProof = Pick<DeliveryObservation,"id"|"source"|"server"|"author"|"input"|"output"|"observedAt"|
  "basis"|"part"|"units"|"results"|"position"|"from"|"target"> & {head?:string;observation:string};
export interface OutcomeVote extends ResultObservation {
  kind:"review"|"acceptance"; target:string; type:string; subject:{kind:string;id:string};
  decision:"approved"|"rejected"; principal:string; reportVerified?:boolean; independent?:boolean;
  remarks?:{id:string; required:boolean; resolved:boolean}[];
}
export interface ConditionObservation extends ResultObservation {
  kind:"verification"|"planning"|"release"|"deployment"; target:string; passed:boolean;
  version?:string; environment?:string; reportVerified?:boolean; checksum?:string; reverted?:boolean;
}
export type Observation = CheckObservation | DeliveryObservation | OutcomeVote | ConditionObservation;
export interface OutcomePlan extends CoveragePlan {
  status:string; subject?:CoreAcceptanceSubject; intentFacts?:RevisionFacts; intentTarget?:string; results:Record<string,string>;
  progress:Record<string,string>; stale?:string[]; leases?:Lease[]; pending?:RegistryView["pending"];
  waits?:WaitGraph; contracts?:WaitPlan["contracts"];
  facts:NonNullable<CoveragePlan["facts"]> & WorkFacts & {
    criteria:FinishFacts["criteria"]; result:string; stale?:string[]; pendingOperations?:string[];
    authors?:string[]; authorsComplete?:boolean; reviewsComplete?:boolean; acceptancesComplete?:boolean;
  };
  receipt?:{basis:{target:string; controls:ConditionObservation[]}};
}

export type CoreClientTool =
  | {tool:"desktop"; mode:"inspect"|"pending"}
  | {tool:"desktop"; mode:"preview"|"apply"; thread:string; intent:"open"|"discuss"|"execute"|"plan"|"bind-planning";
      id?:string;unit?:string;candidate?:Fields;operationId?:string;digest?:string;expiresAt?:string;
      acceptDesktopPermissions?:boolean;acceptDesign?:string;acceptText?:string}
  | {tool:"clients"; mode:"list"|"preview"|"apply"; clients?:string[];digest?:string}
  | {tool:"extensions"; mode:"validate"};
export interface ClientContinuation {
  stamp:Stamp;
  unit:string;
  operationId:string;
  leaseId:string;
  attempts:Omit<Attempt,"actor"|"expected"|"operationId">[];
  remaining:string[];
  results:{unit:string;result:string;operationId:string;checks?:string[];checkProofs?:FinishCheckProof[]}[];
  checks:(Pick<CheckObservation,"check"|"input"|"integrity"|"result"|"operationId">&{passed?:boolean;artifact?:string})[];
  workspace?:WorkSnapshot;
  workspaceError?:string;
}
export interface CoreClientOptions extends CoreOptions {
  activity?:(step:{id:string;unit:string;expected:Stamp})=>AsyncValue<{working?:boolean;checking?:boolean}>;
  onPause?:(result:CoreReply)=>void;
  onVerification?:(report:{expected:Stamp;operationId:string;observations:Observation[]})=>AsyncValue<void>;
}
export interface CoreClient extends PlanStageCore {
  tools(input:CoreClientTool):Promise<CoreReply & {capabilities?:CoreDesktopCapabilities}>;
  recoverDesktop(input:{operationId:string;digest?:string}):Promise<CoreReply>;
  maintain(step:{id:string;unit:string;expected:Stamp},activity:{working?:boolean;checking?:boolean}):Promise<CoreReply>;
  resumeLease():Promise<CoreReply>;
  close():void;
}
