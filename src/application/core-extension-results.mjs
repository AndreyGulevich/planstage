import {analysisCurrent,scheduleChecks,verificationScope} from "../kernel/checks.mjs";
import {coverageObligations} from "../kernel/decision/obligations.mjs";
import {coverage} from "../kernel/planning/coverage.mjs";
import {resultFingerprint} from "./core-workspace.mjs";
import {fingerprint} from "../storage/transactions.mjs";

import {capabilities} from "../kernel/extension-types.js";
import {planKinds,registered} from "../kernel/extensions.mjs";
import {configPath,extensionScope,observationFailure,seal} from "../kernel/project.mjs";
import {validId} from "../kernel/document.mjs";
import {actions,actionFor} from "../kernel/lifecycle.mjs";
import {checkAccess} from "./core-access.mjs";
import {acceptanceScope,decisionPolicyDigest,evidenceInputs,hash,own,scopeIds,text,validApprovalFields,validTime} from "../kernel/decision/common.mjs";
import {observeCheck,publicationFields} from "../kernel/decision/clients.mjs";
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

function sourceValue(method,v,s) {
  if(!validId(s.source)||!text(s.actor?.id)) return;
  const revision=n=>version(n)||text(n);
  if(method==="read") {
    const rule=v.current;
    if(!text(s.rule)||!text(s.area)||!revision(v.version)||!list(v.references??[],text)) return;
    if(rule!==null&&(!record(rule)||rule.id!==s.rule||
       !(rule.area===s.area||s.operation==="MOVED"&&rule.area===s.toArea)||
       !text(rule.text)||!rule.scenarios?.length||!list(rule.scenarios,r=>text(r?.id)&&text(r.when)&&text(r.then)))) return;
    return {version:v.version,current:rule,references:v.references??[]};
  }
  if(method!=="lookup"&&(!revision(s.expectedVersion)||s.delta?.source!==s.source)) return;
  if(method==="compare"||method==="preview") {
    if(v.expectedVersion!==s.expectedVersion) return;
    if(method==="compare") {
      if(v.synchronized===(digest(s.current)===digest(s.delta.proposed)))
        return {expectedVersion:v.expectedVersion,synchronized:v.synchronized};
    } else if(hash(v.preview)) return {expectedVersion:v.expectedVersion,preview:v.preview};
    return;
  }
  if((method==="lookup"||method==="apply"&&hash(s.preview))&&text(s.operationId)&&hash(s.fingerprint)&&
     (v.status==="applied"||method==="lookup"&&v.status==="absent")&&
     v.operationId===s.operationId&&v.fingerprint===s.fingerprint)
    return {status:v.status,operationId:v.operationId,fingerprint:v.fingerprint};
}

function projectValue(kind,method,v,s) {
  if(!record(v)) return;
  if(kind==="requirements"&&method!=="search") return sourceValue(method,v,s);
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
      if(list(v.matches,r=>validId(r?.id)&&validId(r.source)&&(!s.source||s.source===r.source)&&text(r.text)))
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
      if(method==="select"&&list(v.selected,known)) return {selected:v.selected};
      if(!validId(s.id)||!hash(s.key)||!text(s.actor)||!text(s.operationId)||
          s.operationId!==v.operationId||s.key!==v.key||s.id!==v.id) return;
      if(method==="run"&&typeof v.output==="string") return {output:v.output,id:v.id,key:v.key,operationId:v.operationId};
      if(method==="parse"&&typeof s.output==="string"&&record(v.report)&&typeof v.report.passed==="boolean"&&
          text(v.report.observed)) return {report:v.report,id:v.id,key:v.key,operationId:v.operationId};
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
  const scope={...request,authority:extensions.authorityFor(null,{providers:[kind]}).digest,invocation:"provider",provider:provider.id,kind,capability,version:provider.version};
  const result=await extensions.invoke(provider.id,capability,{...scope,scopeDigest:digest(scope)});
  if(!extensions.inspect(provider.id).enabled) return failure("EXTENSION_UNAVAILABLE","UNKNOWN");
  return resolveExtensionResult(kind,capability,result,scope);
}

function subject({plan,policy,actor,action,unit,operationId,subject,mode,focus,selectionMode}) {
  return {project:plan.project,plan,generation:plan.generation,revision:intentOf(plan),
    policyDigest:decisionPolicyDigest(policy),actor:actor.id,action,unit,operationId,subject,mode,focus,selectionMode};
}

export function providerInputs(data) {
  return data?.delivery?{...data,delivery:evidenceInputs(data.delivery)}:data;
}
async function planResults(extensions,ctx,checkIds) {
  const data={},issues=[];
  for(const kind of planKinds(ctx.action)) {
    if(!extensions.provider(kind)) continue;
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
  const sourceProvider=extensions.provider("requirements");
  if(sourceProvider?.source) {
    const {source,write}=sourceProvider;
    if(Object.hasOwn(options.sources??{},source)||Object.hasOwn(options.requirementClients??{},source))
      throw Error("SOURCE_CONFLICT");
    const version=extensions.authorityFor(null,{providers:["requirements"]}).digest;
    connected.sources={...options.sources,[source]:{type:"external",provider:sourceProvider.id,write:write===true,version}};
    const call=async(method,request)=>{
      const result=await obtain(extensions,"requirements",{...request,source},method);
      return result.status==="READY"?result.value:result;
    };
    connected.requirementClients={...options.requirementClients,[source]:{
      async search({project,actor,query}) {
        const response=await call("search",{project,actor:actor.id,query,action:"explore"});
        if(!response.matches) throw Error("SOURCE_UNAVAILABLE");
        return response.matches;
      },
      read:request=>call("read",request),
      compare:request=>call("compare",request),
      ...(write&&{preview:request=>call("preview",request),
        apply:request=>call("apply",request),lookup:request=>call("lookup",request)})
    }};
  }
  const checks=extensions.provider("checks");
  if(checks?.runners) {
    connected.runners={...options.runners};
    for(const [id,runner] of Object.entries(checks.runners)) {
      if(Object.hasOwn(connected.runners,id)) throw Error("RUNNER_CONFLICT");
      connected.runners[id]={...runner,version:checks.version,async run(request) {
        if(request.id!==id||!hash(request.key)||!text(request.operationId)||!text(request.project)||!text(request.actor))
          throw Error("CHECK_UNAVAILABLE");
        const scope={...request,operationId:digest([request.project,request.operationId,"verify",id])};
        const run=await obtain(extensions,"checks",scope,"run");
        const parsed=run.status==="READY"?
          await obtain(extensions,"checks",{...scope,output:run.value.output},"parse"):run;
        // Отказ в доступе к журналу не устанавливает исход запуска.
        if(parsed.status!=="READY") throw Error("CHECK_UNAVAILABLE");
        return parsed.value.report;
      }};
    }
  }
  if(extensions.provider("identity")) {
    if(options.identify||options.actor) throw Error("IDENTITY_CONFLICT");
    connected.identify=async({project,id,action,operationId})=>{
      const result=await obtain(extensions,"identity",{project,id,action,operationId});
      if(result.status==="BLOCKED") throw Error("IDENTITY_INVALID");
      return result.value?.actor;
    };
  }
  if(extensions.provider("coordination")) connected.observe=async scope=>{
    const response=observe?await observe(structuredClone(scope)):{};
    if(observationFailure(response,"ACCESS_UNAVAILABLE",scope)) return response;
    const original=structuredClone(response);
    const facts=original.facts??original;
    const result=await obtain(extensions,"coordination",subject(scope));
    if(result.status!=="READY") return result;
    const permissions={...facts.permissions};
    for(const [key,allowed] of Object.entries(result.value.permissions))
      if(!Object.hasOwn(permissions,key)||!allowed) permissions[key]=allowed;
    return {...original,facts:{...facts,permissions}};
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
  if(planKinds("propose").some(kind=>extensions.provider(kind)))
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

// Передать экземпляр с исполняемыми функциями может только интегратор.
// Личность и полномочия подтверждает прежняя регистрация, включая при переходе v5.
export function changeRegistration(root,extensions,config,scope,input,authorize,current) {
  const {candidate,operationId,digest:confirmation,expiresAt,...other}=input;
  const {actor,project,action,policy}=scope;
  const preview=scope.phase==="preview";
  if(!registered(candidate)||!registered(extensions)||!config.registration||Object.keys(other).length)
    return failure("INVALID_REQUEST");
  if(!preview&&(!confirmation||!operationId)) return failure("PREVIEW_REQUIRED");
  const required=policy.extensions?.required??[];
  const {modules,...routes}=candidate.authority(required);
  const request={project,actor,operationId,digest:confirmation,expiresAt,action,tool:"extensions",candidate:digest({modules,routes})};
  return transact(root,request,async()=>{
    const {modules:before,...previous}=extensions.authority(required);
    if(!config.sealRaw || digest(previous)!==digest(routes) || digest(config.registration.modules)!==digest(before))
      return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN");
    const verify=()=>{
      if(!current()) return failure("STALE_PREVIEW");
      if(required.some(id=>!candidate.inspect(id).enabled)) return failure("EXTENSION_REQUIRED","UNKNOWN");
      return candidate.validate();
    };
    const valid=verify();
    if(valid.status!=="READY") return valid;
    const ids=[...new Set([...modules,...before].map(mod=>mod.id))].sort();
    const changes=ids.map(id=>({id,from:before.find(m=>m.id===id)??null,to:modules.find(m=>m.id===id)??null}))
      .filter(({from,to})=>digest(from)!==digest(to));
    const changed=changes.map(row=>row.id);
    const affected=[...new Set([...extensions.affected(changed,required),...candidate.affected(changed,required)])].sort();
    const {sealPath,sealRaw,registration}=config;
    const next={...registration,modules,initial:registration.initial??before};
    return {result:{affected,modules:changes,previous:digest(registration),next:digest(next)},
      snapshot:{policy},expected:{[sealPath]:sealRaw,[configPath]:config.raw},
      files:{[sealPath]:seal(next)},access:{tool:"extensions",action,registration:true},
      recheck:async()=>{
        const access=await authorize();
        return access.status==="READY"?verify():access;
      }};
  },preview,authorize);
}

export function writeExtension(root,extensions,scope,input,authorize,config) {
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
    const trust=extensionScope(config,extensions,null,{providers:[kind]});
    if(trust.status!=="READY") return trust;
    const base={project,actor:actor.id,operationId,id,target,kind,policyDigest:decisionPolicyDigest(policy),
      authority:trust.graph.digest,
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

// Закрытый снимок описывает только входы проверки. Служебные отметки
// списка не меняют результат кода, но явно указанный файл проверяем целиком.
function checkInput(plan,options,check,scope) {
  const {root,actor}=options,{effective,stamp,facts}=plan;
  const {graph}=effective;
  const runner=own(options.runners,check.id);
  const local={environment:"local",platform:process.platform+"/"+process.arch};
  const targets=own(facts.targets,check.id)??runner?.targets??[local];
  const base={check:check.id,type:check.type,targets,...scope};
  if(!text(actor?.id)||actor.revoked||actor.authorized===false||actor.project!=null&&actor.project!==stamp.project||
    actor.expiresAt!=null&&!(Date.parse(actor.expiresAt)>Date.parse(plan.now))||!text(runner?.version)||runner.revoked||
    runner.ttl!==undefined&&!version(runner.ttl)||!list(targets,t=>text(t?.environment)&&text(t.platform))||!targets.length)
    return base;
  try {
    const {stateVersion,...subject}=stamp;
    if(!hash(subject.intent)||!text(subject.id)||!text(subject.project)||!text(subject.store)||
      ![subject.generation,subject.policyRevision,subject.revision].every(version)) return base;
    const analysis=facts.analysis;
    const ids=scopeIds(graph,check.unit);
    const units=graph.units.filter(u=>ids.has(u.id));
    const progress=options.projectBinding?.store && options.projectBinding.store!==root?[]:
      (plan.tasks??[]).map(t=>"openspec/changes/"+stamp.id+"/"+t.sourcePath);
    const paths=units.flatMap(u=>u.paths??[]);
    const work=resultFingerprint(root,units.some(u=>!u.paths?.length)?[]:paths,progress);
    const files=new Set([...(check.files??[]),...(runner.files??[]),...(analysis?.paths??[])]);
    for(const path of paths) for(const dep of own(analysis?.dependencies,path)??[]) files.add(dep);
    for(const path of files) for(const dep of own(analysis?.dependencies,path)??[]) files.add(dep);
    const sources=[];
    for(const path of [...files].sort()) {
      const current=fingerprint(root,path);
      if(!current && !analysis?.git?.deleted?.includes(path)) return base;
      sources.push([path,current]);
    }
    const result=digest({work,sources,result:facts.result});
    const source=runner.source??(["agent","manual","external"].includes(check.type)?check.type:"test");
    if(!["test","manual","external","agent","ci"].includes(source)) return base;
    const identity={id:actor.id,principal:actor.principal,source:actor.source,server:actor.server,kind:actor.kind,
      session:actor.session,workspace:actor.workspace};
    const ttl=Math.min(check.ttl??Infinity,runner.ttl??Infinity);
    const key=digest({subject,result,check,targets,source,version:runner.version,environment:runner.environment,
      platform:[process.platform,process.arch,process.version],analysis:analysis?.inputDigest,inputs:options.inputs,
      experiments:(plan.prepared??plan.preparation)?.experiments,settings:graph.settings.checks,
      build:graph.settings.checks.exactBuild?facts.build:undefined});
    return {...base,subject,key,source,version:runner.version,result,actor:identity,
      ttl:Number.isFinite(ttl)?ttl:undefined,fresh:Boolean(check.fresh||runner.fresh)};
  } catch {return base;}
}

/** @param {import("../kernel/types.js").CoveragePlan} plan
 * @param {import("../kernel/types.js").CoverageOptions} options
 * @returns {import("../kernel/types.js").CoveragePlan} */
export function coveragePlan(plan,options) {
  const scope=verificationScope({mode:options.mode??"final",focus:options.focus,selectionMode:options.selectionMode});
  const analysis=options.analysis??plan.facts?.analysis;
  const facts={...plan.facts,operationId:options.operationId,analysis:analysis&&!analysisCurrent(options.root,analysis)?
    {...analysis,complete:false}:analysis};
  const snapshot={...plan,facts,now:(options.now?.()??new Date()).toISOString()};
  const selection=coverageObligations(snapshot);
  facts.checkInputs=Object.fromEntries((selection.selected??[]).map(check=>
    [check.id,checkInput(snapshot,options,check,scope)]));
  return snapshot;
}

// До определения области обработчики ещё не могут быть запущены.
// Ошибка анализа в этот момент не занимает ключ исполнения.
export function coverageExecution(snapshot,options) {
  const selection=coverageObligations(snapshot);
  const {mode,focus,explain}=verificationScope({mode:options.mode??"final",focus:options.focus,selectionMode:options.selectionMode});
  const {facts}=snapshot,graph=snapshot.effective.graph;
  const bounded=mode==="focused"||mode==="stage";
  if(bounded?!graph.units.some(u=>u.id===focus&&(mode!=="stage"||u.kind==="stage")):focus!==undefined)
    return {decision:failure("CHECK_FOCUS")};
  const selected=(selection.selected??[]).filter(c=>(!bounded||!c.unit||scopeIds(graph,focus).has(c.unit))&&
    (mode!=="affected"||c.required||facts.analysis?.checks?.includes(c.id)));
  const initial=coverage(snapshot,[]);
  const executable=!explain && selection.status==="READY" && text(options.operationId) &&
    (initial.status==="READY" || Boolean(initial.report));
  return {mode,focus,executable,selection,selected,decision:initial};
}

/** @param {import("../kernel/types.js").CoveragePlan} plan
 * @param {import("../kernel/types.js").CoverageOptions} options
 * @param {string} [confirmedInputs]
 * @param {import("../kernel/types.js").CoreResult} [reconcile]
 * @returns {Promise<{observations:import("../kernel/types.js").Observation[],
 *   decision:import("../kernel/types.js").CoverageResult,pendingChecks?:string[],selection?:object,selected?:object[]}>} */
export async function runCoverage(plan,options,confirmedInputs,reconcile) {
  const snapshot=coveragePlan(plan,options),{facts}=snapshot;
  // Повторная авторизация могла изменить входы после подтверждения.
  // Дальше каждый обработчик сверяется с этим же снимком перед запуском.
  if(confirmedInputs!==undefined && digest(facts.checkInputs)!==confirmedInputs)
    return {observations:[],decision:failure("STALE_PREVIEW")};
  const {executable,selection,selected,decision,mode,focus}=coverageExecution(snapshot,options);
  if(!executable) return {observations:[],selection,selected,decision};
  // Тайм-аут самого обработчика отличаем от отказа до вызова. При
  // сверке прежнее ожидание снимает лишь полученный ответ.
  const pending=new Set(reconcile?.pendingChecks);
  const observations=await scheduleChecks(selected,options.runners,async check=>{
    // Сверку выполняет только явно подключённый исполнитель с журналом.
    // Соседние и локальные проверки сохраняют исходные наблюдения.
    if(reconcile && !reconcile.pendingChecks.includes(check.id))
      return reconcile.observations.find(row=>row.kind==="check" && row.check===check.id);
    const input=own(facts.checkInputs,check.id);
    const runner=own(options.runners,check.id);
    if(!input?.key) return;
    const record=value=>observeCheck(input,options.operationId,options.after??[],(options.now?.()??new Date()).toISOString(),value);
    try {
      if(input.key!==checkInput(snapshot,options,check,{mode,focus}).key||typeof runner?.run!=="function") return record(null);
      const request={id:check.id,key:input.key,project:plan.stamp.project,subject:input.subject,actor:input.actor.id,
        operationId:options.operationId,unit:check.unit,scenarios:check.scenarios??[],mode,focus,targets:input.targets,
        inputs:{...options.inputs,build:facts.build}};
      const command=structuredClone(request);
      pending.add(check.id);
      const report=await runner.run(command);
      if(typeof report?.passed==="boolean") pending.delete(check.id);
      return record(report);
    } catch {return record(null);}
  });
  const current=coveragePlan(plan,options);
  const rows=observations.filter(Boolean);
  return {observations:rows,pendingChecks:[...pending],selection,decision:coverage(current,[...options.after??[],...rows])};
}
