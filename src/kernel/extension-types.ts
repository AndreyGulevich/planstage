import type {CoreActor,CorePlan,CoreResult,CoreOptions} from "./types.js";
export const capabilities = {
  schema:["validate"], workflow:["readiness"], template:["render"], requirements:["compare","search","read","preview","apply","lookup"],
  identity:["identify"], coordination:["authorize"], registry:["snapshot","read","apply","lookup"], delivery:["inspect","candidates"],
  evidence:["verify"], analyzer:["analyze"], checks:["select","run","parse"], review:["assess"], acceptance:["assess"],
  storage:["snapshot","preview","apply","lookup"], integration:["preview","apply","lookup"], agent:["context"], report:["summarize"], ui:["view"]
} as const;
export type ExtensionEvent = "beforeCreate" | "afterCreate" | "beforeReview" | "afterApproval" |
  "beforeStage" | "afterStage" | "beforeVerification" | "afterDelivery" | "beforeAcceptance" |
  "afterAcceptance" | "beforeComplete" | "afterComplete" | "afterArchive";
type Kind = keyof typeof capabilities;
type Capability<K extends Kind> = (typeof capabilities)[K][number] | "inspect" | ExtensionEvent;
type WritePreview = {expectedVersion:number; preview:string; scope:"project"};
type WriteResult = {version:number;operationId:string;scope:"project"};
type RecordScope = Input & {project:string;plan:string;generation:number;revision:string;policyDigest:string;
  id:string;source:string};
type Approval = RecordScope & {subject:string|{kind:string;id:string};decision:"approved"|"rejected";authorized:boolean;
  principal?:string;remarks?:{id:string;required?:boolean;resolved?:boolean;text?:string;response?:string;author?:string}[]};
type SourceVersion = string|number;
type Rule = {id:string;area:string;text:string;scenarios:{id:string;when:string;then:string}[]};
type Delta = Input & {id:string;rule:string;source:string;area:string;base:Rule|null;proposed:Rule|null};
type SourceOperation = {operationId:string;fingerprint:string};
type SourceInput = {capability:"search";query:string;actor:string;source?:string} |
  ({source:string;actor:CoreActor} & (
    {capability:"read";area:string;rule:string} |
    {capability:"compare"|"preview";delta:Delta;current:Rule|null;expectedVersion:SourceVersion} |
    ({capability:"apply";delta:Delta;expectedVersion:SourceVersion;preview:string} & SourceOperation) |
    ({capability:"lookup"} & SourceOperation)));
type CheckOperation = {id:string;key:string;operationId:string};
type CheckInput = {capability:"select";checkIds:string[];plan:CorePlan;generation:number;revision:string;policyDigest:string} |
  (CheckOperation & {actor:string;mode:string;focus?:string;unit?:string;scenarios:string[]} &
    ({capability:"run"}|{capability:"parse";output:string}));
type CheckRunner = Omit<NonNullable<CoreOptions["runners"]>[string],"version"|"run">;
export type ExtensionValues = {
  schema:{documents:string[]};
  workflow:{nodes:{id:string;dependsOn?:string[];role?:string;sections?:string[]}[]};
  template:{text:string};
  requirements:{matches:{source:string;id:string;text:string}[]} |
    {version:SourceVersion;current:Rule|null;references?:string[]} |
    {expectedVersion:SourceVersion;synchronized:boolean} | {expectedVersion:SourceVersion;preview:string} |
    ({status:"applied"|"absent"} & SourceOperation);
  identity:{actor:CoreActor};
  coordination:{permissions:Record<string,boolean>};
  registry:{registry:{version:number;entries:Input[];complete:true}}|WriteResult;
  delivery:{deliveries:(RecordScope & {target:string;units:string[]})[]};
  evidence:{condition:"release"|"deployment"|"verification";evidence:RecordScope & {status:"READY"|"BLOCKED"}};
  analyzer:{checks:string[];inputDigest:string;complete:boolean;unknown:string[]};
  checks:{selected:string[]} | (CheckOperation & ({output:string}|{report:Input & {passed:boolean;observed:string}}));
  review:{reviews:Approval[]};
  acceptance:{acceptances:Approval[]};
  storage:{version:number}|WritePreview|WriteResult;
  integration:WritePreview|WriteResult;
  agent:{instructions:string;references:string[]};
  report:{summary:string;references:string[]};
  ui:{view:View;actions:View[]};
};
type View="overview"|"work"|"checks"|"acceptance"|"history"|"requirements"|"review"|"delivery";
type EventInput = Input & {invocation:"event";project:string;operationId:string;generation:number};
type BindingInput = Input & {invocation:"binding";project:string;action:string;actor:CoreActor;plan:CorePlan;revision:string};
type ProjectInput = {invocation:"provider";project:string;operationId?:string;scopeDigest:string;action?:string;provider:string;version:string};
export type ExtensionInput<K extends Kind> = ProjectInput & Input & (
  K extends "requirements" ? SourceInput :
  K extends "checks" ? CheckInput :
  K extends "storage"|"integration" ? {target:string;expectedVersion?:number} :
  K extends "identity" ? {id?:string} :
  K extends "registry" ? {plan:CorePlan|string;expectedVersion?:number} :
  K extends "coordination" ? {plan:Partial<CorePlan>;actor:string} :
  K extends "agent"|"report"|"ui" ? {plan:Pick<CorePlan,"id"|"goal"|"title"|"status"|"generation">;files:string[];revision:string} :
  {plan:CorePlan;generation:number;revision:string;policyDigest:string});
type ExtensionResult<K extends Kind> = {status:"READY"|"UNKNOWN"|"BLOCKED";scopeDigest?:string;
  operationId?:string;value?:ExtensionValues[K];reasons?:unknown[]};
export const providerMethods = {
  schema:"validate",workflow:"readiness",template:"render",requirements:"search",identity:"identify",
  coordination:"authorize",registry:"read",delivery:"inspect",evidence:"verify",analyzer:"analyze",
  checks:"select",review:"assess",acceptance:"assess",storage:"snapshot",integration:"preview",
  agent:"context",report:"summarize",ui:"view"
} as const satisfies {[K in Kind]:(typeof capabilities)[K][number]};
export type ExtensionProvider = {[K in Kind]:{id:string;kind:K;capability:(typeof providerMethods)[K]} &
  (K extends "requirements" ? {source?:string;write?:boolean} :
   K extends "checks" ? {runners?:Record<string,CheckRunner>} : {})}[Kind];
export type ResolvedExtension<K extends Kind> = CoreResult & {value?:ExtensionValues[K]};
type Input = Record<string,unknown>;
export type ExtensionByKind = {
  [K in Kind]: {
    kind:K; id:string; version:string; apiVersion:1|"1"|"^1";
    capabilities:readonly Capability<K>[]; dependencies?:readonly string[];
    settings?:Input; permissions?:readonly string[];
    invoke(method:Capability<K>,input:ExtensionInput<K>|BindingInput|EventInput):ExtensionResult<K>|Promise<ExtensionResult<K>>;
  }
};
export interface ExtensionOptions {
  modules?:readonly ExtensionByKind[Kind][];
  hooks?:readonly {id:string; event:ExtensionEvent; module:string; mode:"auto"|"manual"|"suggest"|"required";
    executor?:"manual"|"auto"; dependencies?:readonly string[]}[];
  providers?:readonly ExtensionProvider[];
  bindings?:readonly {id:string;action:string;capability:Exclude<Capability<Kind>,"apply"|"lookup"|"run"|"parse">}[];
  required?:readonly string[];
  disabled?:readonly string[];
  permissions?:Record<string,readonly string[]>;
  journal?:Map<string,Input>|{
    get(key:string):Promise<Input|undefined>; reserve(key:string,value:Input):Promise<boolean>;
    set(key:string,value:Input):Promise<void>;
  };
}
