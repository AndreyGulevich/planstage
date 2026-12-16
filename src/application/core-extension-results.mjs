import {capabilities} from "../kernel/extension-types.js";
import {invalidPermissions} from "../kernel/project.mjs";
import {validId} from "../kernel/document.mjs";
import {actions,actionFor} from "../kernel/lifecycle.mjs";
import {checkAccess} from "./core-access.mjs";
import {acceptanceScope,decisionPolicyDigest,evidenceInputs,hash,text,validApprovalFields,validTime} from "../kernel/decision/common.mjs";
import {publicationFields} from "../kernel/decision/clients.mjs";
import {digest,failure,intentOf} from "../kernel/hash.mjs";
import {transact} from "../kernel/store.mjs";

const ok={version:1,status:"READY",reasons:[]};
const invalid=()=>failure("EXTENSION_RESULT","UNKNOWN");
const list=(rows,test)=>Array.isArray(rows)&&rows.every(test);
const version=n=>Number.isSafeInteger(n)&&n>=0;
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const views=new Set(["overview","work","checks","acceptance","history","requirements","review","delivery"]);
const current=(r,s)=>text(r?.id)&&text(r.source)&&r.project===s.project&&r.plan===s.plan.id&&
  r.revision===s.revision&&r.generation===s.generation&&r.policyDigest===s.policyDigest;
function vote(r,s) {
  if(!current(r,s)||!["external","github","gitlab","agent"].includes(r.source)||
    typeof r.authorized!=="boolean"||!["approved","rejected"].includes(r.decision)||!validApprovalFields(r)) return false;
  const scope=r.scope??r.subject;
  if(r.scope&&typeof r.subject==="object"&&digest(r.scope)!==digest(r.subject)) return false;
  if(r.scope&&typeof r.subject==="string"&&r.subject!==(scope.kind==="plan"?"plan":scope.id)) return false;
  if(acceptanceScope(s.plan,scope)) return true;
  if(s.kind!=="review"||!validId(scope?.id)) return false;
  if(scope.kind==="document") return Object.hasOwn(s.plan.documents,scope.id);
  return scope.kind==="section"&&Object.values(s.plan.documents)
    .filter(doc=>Object.hasOwn(doc.sections??{},scope.id)).length===1;
}

function projectValue(kind,method,v,s) {
  if(!record(v)) return;
  if(method==="apply"||method==="lookup") {
    if(text(s.operationId)&&v.operationId===s.operationId&&version(s.expectedVersion)&&version(v.version)&&
        v.version===s.expectedVersion+1&&v.scope==="project")
      return {version:v.version,scope:v.scope,operationId:v.operationId};
    return;
  }
  if(method==="preview") {
    if(v.scope==="project"&&hash(v.preview)&&version(v.expectedVersion)&&
      (kind==="integration"||v.expectedVersion===s.expectedVersion))
      return {expectedVersion:v.expectedVersion,preview:v.preview,scope:v.scope};
    return;
  }
  const references=()=>list(v.references,ref=>s.files.includes(ref));
  const known=id=>validId(id)&&s.checkIds.includes(id);
  switch(kind) {
    case "schema":
      if(list(v.documents,validId)) return {documents:v.documents};
      break;
    case "workflow":
      if(list(v.nodes,n=>validId(n?.id)&&list(n.dependsOn??[],validId)&&
        list(n.sections??[],validId)&&validId(n.role??n.id)))
        return {nodes:v.nodes.map(({id,dependsOn=[],role=id,sections=[]})=>({id,dependsOn,role,sections}))};
      break;
    case "template":
      if(text(v.text)) return {text:v.text};
      break;
    case "requirements":
      if(list(v.matches,r=>validId(r?.id)&&validId(r.source)&&text(r.text)))
        return {matches:v.matches.map(({source,id,text})=>({source,id,text}))};
      break;
    case "identity":
      if(text(v.actor?.id)&&v.actor.project===s.project&&["local","external","github","gitlab"].includes(v.actor.source)&&
         (v.actor.source==="local"||v.actor.authorized===true&&v.actor.revoked===false&&
           validTime(v.actor.expiresAt)&&Date.parse(v.actor.expiresAt)>Date.now())) return {actor:v.actor};
      break;
    case "coordination":
      if(record(v.permissions)&&Object.keys(v.permissions).length&&
        Object.entries(v.permissions).every(([key,allowed])=>validId(key)&&typeof allowed==="boolean"))
        return {permissions:v.permissions};
      break;
    case "registry": {
      const r=v.registry;
      if(r?.complete===true&&version(r.version)&&list(r.entries,e=>e?.project===s.project&&validId(e.plan)&&
        version(e.generation)&&validId(e.unit)&&text(e.actor))) return {registry:r};
      break;
    }
    case "delivery":
      if(list(v.deliveries,r=>current(r,s)&&validTime(r.observedAt)&&Date.parse(r.observedAt)<=Date.now()&&
        text(r.target)&&r.units?.length&&list(r.units,id=>!!acceptanceScope(s.plan,id)))) return {deliveries:v.deliveries};
      break;
    case "evidence": {
      const r=v.evidence;
      if(["release","deployment","verification"].includes(v.condition)&&current(r,s)&&
        ["READY","BLOCKED"].includes(r.status)&&
        (r.status==="BLOCKED"||v.condition==="verification"||publicationFields(v.condition,r))&&
        validTime(r.observedAt)&&Date.parse(r.observedAt)<=Date.now()&&
        text(r.input)&&text(r.output)&&r.complete===true&&typeof r.revoked==="boolean"&&typeof r.authorized==="boolean")
        return {condition:v.condition,evidence:r};
      break;
    }
    case "analyzer":
      if(list(v.checks,known)&&list(v.unknown,text)&&typeof v.complete==="boolean"&&hash(v.inputDigest))
        return {checks:v.checks,unknown:v.unknown,complete:v.complete&&!v.unknown.length,inputDigest:v.inputDigest};
      break;
    case "checks":
      if(list(v.selected,known)) return {selected:v.selected};
      break;
    case "review":
      if(list(v.reviews,r=>vote(r,s))) return {reviews:v.reviews};
      break;
    case "acceptance":
      if(list(v.acceptances,r=>vote(r,s))) return {acceptances:v.acceptances};
      break;
    case "storage":
      if(version(v.version)) return {version:v.version};
      break;
    case "agent":
      if(text(v.instructions)&&references()) return {instructions:v.instructions,references:v.references};
      break;
    case "report":
      if(text(v.summary)&&references()) return {summary:v.summary,references:v.references};
      break;
    case "ui":
      if(views.has(v.view)&&list(v.actions,id=>views.has(id))) return {view:v.view,actions:v.actions};
  }
}

// Сверяем ответ с исходным запросом, а не с копией, полученной от модуля.
/** @template {keyof import("../kernel/extension-types.js").ExtensionValues} K
 * @param {K} kind
 * @param {(typeof capabilities)[K][number]} capability
 * @param {unknown} response
 * @param {Record<string,unknown>} scope
 * @returns {import("../kernel/extension-types.js").ResolvedExtension<K>} */
export function resolveExtensionResult(kind,capability,response,scope) {
  try {
    const {scopeDigest:provided,...request}=scope;
    if(!Object.hasOwn(capabilities,kind)||!capabilities[kind].includes(capability)||
      !text(scope.project)||scope.kind!==kind||scope.capability!==capability||!text(scope.version)||
      !validId(scope.provider)||response?.scopeDigest!==digest(request)||provided!==undefined&&provided!==response.scopeDigest) return invalid();
    if(response.status==="BLOCKED") return failure("EXTENSION_DECISION");
    if(response.status!=="READY"||response.revoked||response.stale||response.expiresAt!=null&&
      !(Date.parse(response.expiresAt)>Date.now())) return invalid();
    const value=projectValue(kind,capability,response.value,scope);
    return value?{...ok,value:structuredClone(value)}:invalid();
  } catch {return invalid();}
}

async function obtain(extensions,kind,request,method) {
  const provider=extensions.provider(kind);
  if(!provider||!extensions.inspect(provider.id).enabled) return failure("EXTENSION_UNAVAILABLE","UNKNOWN");
  const capability=method??provider.capability;
  const scope={...request,invocation:"provider",provider:provider.id,kind,capability,version:provider.version};
  const result=await extensions.invoke(provider.id,capability,{...scope,scopeDigest:digest(scope)});
  return resolveExtensionResult(kind,capability,result,scope);
}

function subject({plan,policy,actor,action,unit,operationId,subject,mode,focus,selectionMode}) {
  return {project:plan.project,plan,generation:plan.generation,revision:intentOf(plan),
    policyDigest:decisionPolicyDigest(policy),actor:actor.id,action,unit,operationId,subject,mode,focus,selectionMode};
}

const planKinds=["schema","workflow","template","analyzer","checks","delivery","evidence","review","acceptance"];
export function providerInputs(data) {
  return data?.delivery?{...data,delivery:evidenceInputs(data.delivery)}:data;
}
async function planResults(extensions,ctx,checkIds) {
  const data={},issues=[];
  for(const kind of planKinds) {
    if(!extensions.provider(kind)||kind==="template"&&!["propose","revise"].includes(ctx.action)) continue;
    const result=await obtain(extensions,kind,{...subject(ctx),checkIds});
    if(result.status!=="READY") issues.push(result);
    else data[kind]=result.value;
  }
  if(issues.length) {
    const mutation=actions.includes(ctx.action)?{action:actionFor(ctx),operation:ctx.action}:{};
    const access=checkAccess({...ctx,...mutation,assignment:true});
    if(access.status!=="READY") issues.push(access);
    return {version:1,status:issues.some(r=>r.status==="BLOCKED")?"BLOCKED":"UNKNOWN",
      reasons:issues.flatMap(({status,reasons})=>reasons.map(reason=>({...reason,status})))};
  }
  return {...ok,data};
}

export async function projections(extensions,ctx,action,result) {
  if(result.status!=="READY") return result;
  for(const kind of action==="status"?["ui","report"]:action==="context"?["agent"]:[]) {
    if(!extensions.provider(kind)) continue;
    const {id,goal,title,status,generation}=ctx.plan;
    const input={...subject(ctx),action,plan:{id,goal,title,status,generation},unit:result.unit?.id,
      files:Object.keys(ctx.source.files),revisions:ctx.source.revisions};
    const projection=await obtain(extensions,kind,input);
    if(projection.status!=="READY") return projection;
    result[kind]=projection.value;
  }
  return result;
}

export async function searchRules(extensions,{query,project,actor}) {
  if(!extensions.provider("requirements")) return {...ok,value:{matches:[]}};
  return obtain(extensions,"requirements",{project,actor:actor.id,query,action:"explore"});
}

export function connectProviders(options) {
  const {extensions,observe}=options;
  if(!extensions) return options;
  const connected={...options};
  if(extensions.provider("identity")) {
    if(options.identify||options.actor) throw Error("IDENTITY_CONFLICT");
    connected.identify=async({project,id,action,operationId})=>{
      const result=await obtain(extensions,"identity",{project,id,action,operationId});
      if(result.status==="BLOCKED") throw Error("IDENTITY_INVALID");
      return result.value?.actor;
    };
  }
  if(extensions.provider("coordination")) connected.observe=async scope=>{
    const response=await observe?.(structuredClone(scope));
    if(observe&&(!response||response.status&&response.status!=="READY")) return response;
    if(response&&invalidPermissions(response)) return {...response,status:"UNKNOWN"};
    const facts=structuredClone(response?.facts??response??{});
    const result=await obtain(extensions,"coordination",subject(scope));
    if(result.status!=="READY") return result;
    const permissions={...facts.permissions};
    for(const [key,allowed] of Object.entries(result.value.permissions))
      if(!Object.hasOwn(permissions,key)||!allowed) permissions[key]=allowed;
    return {facts:{...facts,permissions}};
  };
  if(extensions.provider("registry")) {
    if(options.registry) throw Error("REGISTRY_CONFLICT");
    const write=async(method,request)=>{
      const result=await obtain(extensions,"registry",request,method);
      if(result.status!=="READY") return result;
      return {...ok,operationId:request.operationId,registryVersion:result.value.version};
    };
    connected.registry={
      async read(ctx) {
        const result=await obtain(extensions,"registry",subject(ctx),"read");
        return result.status==="READY"?{...ok,registry:result.value.registry}:result;
      },
      apply:request=>write("apply",request),lookup:request=>write("lookup",request)
    };
  }
  if(planKinds.some(kind=>extensions.provider(kind)))
    connected.planResults=(ctx,ids)=>planResults(extensions,ctx,ids);
  return connected;
}

export async function writeOutcome(extensions,request,method) {
  const provider=extensions.provider(request.kind);
  if(provider?.id!==request.id||provider.version!==request.moduleVersion) return invalid();
  const result=await obtain(extensions,request.kind,request,method);
  if(result.status!=="READY") return result;
  return {...ok,operationId:request.operationId,versionAfter:result.value.version,scope:"project"};
}

export function writeExtension(root,extensions,scope,input,authorize) {
  const {project,actor,policy}=scope;
  const {id,target,operationId,digest:confirmation,expiresAt,...other}=input;
  const preview=scope.phase==="preview";
  if(!validId(id)||!validId(target)||Object.keys(other).length) return failure("INVALID_REQUEST");
  if(!preview&&(!confirmation||!operationId)) return failure("PREVIEW_REQUIRED");
  const kind=extensions.inspect(id).kind;
  if(!["storage","integration"].includes(kind)||extensions.provider(kind)?.id!==id) return invalid();
  const action="manageExtension";
  const request={project,actor,operationId,action,tool:"extensions",id,target,digest:confirmation,expiresAt};
  return transact(root,request,async()=>{
    const base={project,actor:actor.id,operationId,id,target,kind,policyDigest:decisionPolicyDigest(policy),
      moduleVersion:extensions.inspect(id).version};
    if(kind==="storage") {
      const snapshot=await obtain(extensions,kind,base,"snapshot");
      if(snapshot.status!=="READY") return snapshot;
      base.expectedVersion=snapshot.value.version;
    }
    const view=await obtain(extensions,kind,base,"preview");
    if(view.status!=="READY") return view;
    const write={...base,...view.value};
    return {result:write,snapshot:{write,policy},access:{tool:"extensions",action,write},
      recheck:authorize,effect:()=>writeOutcome(extensions,write,"apply")};
  },preview,authorize);
}
