import {effectivePolicy,inheritedRestriction,verifyConstraints} from "./legacy/parity.mjs";
import {parse,parseDocument,stringify} from "yaml";
import {read,fingerprint} from "../storage/transactions.mjs";
import {digest,intentOf,failure} from "./hash.mjs";
import {privateKey,localArea,recover,completedAt} from "./store.mjs";
import {migrationStateAt} from "./legacy/journal.mjs";
import {migratedPlanning} from "./planning/preparation.mjs";
import {planningStatus,createRequirements} from "./planning/index.mjs";
import {checkCoverage,checkSnapshot,checkInputs,analyze,analysisCurrent,verificationScope} from "./checks.mjs";
import {rootIdentity} from "./planning/workspace.mjs";
import {policyIdentity,requestScope,acceptanceUnit,own} from "./decision/common.mjs";
import {decide} from "./decision/decide.mjs";
import {localHistory} from "./decision/review.mjs";
import {resolveCoordination} from "./decision/authority.mjs";
import {creates,newPlan} from "./lifecycle.mjs";
import {load} from "./document.mjs";

export const configPath=".planstage/core.yaml";
const fields=new Set(["project","version","schema","type","workflow","storage","workflows","schemas","types","coordination",
  "execution","checks","review","delivery","acceptance","requirements","complete","extensions","language","templates","allowedSchemas","allowedTypes","allowedWorkflows","trustedPolicy"]);
const ok={version:1,status:"READY",reasons:[]};
export function settings(root,options) {
  const raw=read(root,configPath);
  const parsed=raw===null?{version:3}:parse(raw,{maxAliasCount:0});
  if(parsed?.version!==3 || Object.keys(parsed).some(k=>!fields.has(k)) || (raw!==null&&!parsed.project))
    throw Error("CONFIG_INVALID");
  const {project,version,trustedPolicy,...local}=parsed;
  const area=localArea(root);
  const migration=migrationStateAt(root,area);
  const id=project??migration.project??options.project??"local-"+digest(root).slice(0,20);
  if(typeof id!=="string" || !id.trim() || (options.project && options.project!==id)
      || (migration.active && id!==migration.project)) throw Error("WRONG_PROJECT");
  const policy={...local,...options.policy};
  const sealPath=privateKey("authority",id);
  const sealValue=privateRecord(area,sealPath,null);
  const services=["observe","identify","workspace","analysis","extensions"].filter(key=>options[key]);
  const authority=services.length?digest({policy:options.policy,services,
    extensions:options.extensions?.authority()}):options.policy?digest(options.policy):null;
  if(sealValue.value!==null && sealValue.value!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  if(trustedPolicy && trustedPolicy!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  const initial=stringify({version:3,project:id,...(authority && {trustedPolicy:authority})});
  return {project:id,policy,local,area,raw,initial,migration,sealPath,sealRaw:sealValue.raw,authority};
}

// Разрешённые параметры задают начальные значения. Доверенная политика
// подменяет storage целиком, поэтому её нельзя дополнить локальной записью.
export function projectPreferences(config,options,access) {
  function field(key,value,local,choices) {
    const fixed=Object.hasOwn(options.policy??{},key);
    const source=fixed?"policy":local!==undefined?"local":"default";
    const {status,reasons}=fixed?failure("SETTING_MANAGED"):access;
    return {value,source,choices,status,reasons};
  }
  const {policy,local}=config;
  return {language:field("language",policy.language??"ru",local.language,["ru","en"]),
    layout:field("storage",policy.storage?.layout??"file",local.storage?.layout,["file","directory"])};
}

export function preparePreferences(root,config,options,change) {
  if(config.migration.status!=="READY") return config.migration;
  if(!config.migration.active && [".planstage/config.yaml",".planflow/config.yaml"].some(path=>read(root,path)!==null))
    return failure("MIGRATION_REQUIRED");
  const settings=projectPreferences(config,options,ok);
  if(!change || typeof change!=="object" || Array.isArray(change) || !Object.keys(change).length)
    return failure("INVALID_SETTINGS");
  for(const [key,value] of Object.entries(change)) {
    if(!Object.hasOwn(settings,key)) return failure("SETTING_NOT_ALLOWED");
    const field=settings[key];
    if(field.status!=="READY") return failure(field.reasons[0].code);
    if(!field.choices.includes(value)) return failure("INVALID_SETTING");
  }
  const source=config.raw??config.initial;
  const doc=parseDocument(source);
  const target=parse(source,{maxAliasCount:0});
  if(Object.hasOwn(change,"language")) {
    doc.set("language",change.language);
    target.language=change.language;
  }
  if(Object.hasOwn(change,"layout")) {
    doc.setIn(["storage","layout"],change.layout);
    target.storage={...target.storage,layout:change.layout};
  }
  const eol=source.includes("\r\n")?"\r\n":"\n";
  const next=(source.startsWith("\uFEFF")?"\uFEFF":"")+doc.toString({lineWidth:0}).replaceAll("\n",eol);
  if(digest(parse(next,{maxAliasCount:0}))!==digest(target)) return failure("CONFIG_INVALID");
  const expected={[configPath]:config.raw},files={[configPath]:next};
  if(config.authority && config.sealRaw===null) {
    expected[config.sealPath]=null;
    files[config.sealPath]=seal(config.authority);
  }
  const proposed=projectPreferences({local:target,policy:{...target,...options.policy}},options,ok);
  return {result:{previous:settings,settings:proposed,change},snapshot:{policy:config.policy,authority:config.authority},expected,files,
    access:{tool:"settings",action:"manageSettings"}};
}

function privateRecord(area,path,empty) {
  const raw=read(area,path);
  if(raw===null) return {raw,value:empty};
  const {checksum,value}=JSON.parse(raw);
  if(checksum!==digest(value)) throw Error("LOCAL_STATE_INVALID");
  return {raw,value};
}

export const seal=value=>JSON.stringify({value,checksum:digest(value)});
export const receiptPath=(plan,generation=plan.generation)=>".planstage/receipts/"+plan.id+"/"+generation+".json";
export function isLocalOwner(policy) {
  const c=resolveCoordination(policy);
  return c.mode==="single-owner" && c.identity==="local";
}

export async function identity(options,context) {
  const actor=options.identify?await options.identify(context):options.actor??{id:"local",source:"local"};
  if(actor?.authorized===false) throw Error("IDENTITY_INVALID");
  if(!actor || typeof actor.id!=="string" || !actor.id.trim()) throw Error("IDENTITY_REQUIRED");
  if(actor.revoked || actor.expiresAt!=null &&
     !(Date.parse(actor.expiresAt)>new Date().getTime())) throw Error("IDENTITY_INVALID");
  const {id,source="local",server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions}=actor;
  return {id,source,server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions};
}

const record=value=>value!==null && typeof value==="object" &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));

export function invalidPermissions(row) {
  const facts=row.facts??row;
  return Object.hasOwn(facts,"permissions") && !record(facts.permissions);
}

export function observationFailure(row,code) {
  if(!row) return failure(code,"UNKNOWN");
  const blocked=row.status==="BLOCKED";
  if(invalidPermissions(row)) {
    const invalid=failure("PERMISSIONS_INVALID","UNKNOWN");
    if(!blocked) return invalid;
    const denied=failure(code);
    denied.reasons[0].status="BLOCKED";
    denied.reasons.push({...invalid.reasons[0],status:"UNKNOWN"});
    return denied;
  }
  if(row.status && row.status!=="READY") return failure(code,blocked?"BLOCKED":"UNKNOWN");
}

// Ключи принадлежат конкретной области чтения. Порядок ответа не значим.
export async function observations(options,project,actor,revision,scopes) {
  const actorDigest=digest(actor);
  const requests=scopes.map(scope=>{
    const {plan,phase,action,unit,subject,operationId}=scope;
    const key=digest({project,actorDigest,revision,plan:plan.id,generation:plan.generation,phase,action,unit,subject,operationId});
    return {...scope,key};
  });
  try {
    const reply=await options.observeMany(structuredClone({project,actor,revision,requests}));
    if(reply?.revision!==revision || !record(reply.results)) return [];
    return requests.map(({key})=>{
      if(!Object.hasOwn(reply.results,key)) return;
      const row=reply.results[key];
      if(!record(row) || row.key!==undefined && row.key!==key ||
        Object.hasOwn(row,"status") && !["READY","BLOCKED","UNKNOWN"].includes(row.status) ||
        row.revision!==undefined && row.revision!==revision ||
        row.facts!==undefined && !record(row.facts)) return;
      const {key:responseKey,revision:responseRevision,...observation}=row;
      // Расширение координации объединяет только подтверждённые карты прав.
      if(row.status!=="BLOCKED" && invalidPermissions(row)) observation.status="UNKNOWN";
      return structuredClone(observation);
    });
  } catch {return [];}
}

export function singleObserver(options) {
  if(!options.observeMany || options.observe) return options;
  return {...options,observe:async scope=>{
    const project=scope.project??scope.plan.project;
    const [result]=await observations(options,project,scope.actor,digest(scope.plan),[scope]);
    return result;
  }};
}

// Редакцию замысла и политику проверяем отдельно. Ключ CHECK здесь
// относится к составу входов, независимо от режима последнего запуска.
export function resultInputs(checks,view) {
  const {root,plan,inputs}=checks;
  const {revision,policy,...values}=inputs;
  const files=[];
  for(const unit of plan.units) {
    if(unit.retired) continue;
    const paths=new Set(unit.paths??[]);
    for(const path of paths) for(const dep of own(checks.analysis?.dependencies,path)??[]) paths.add(dep);
    for(const path of [...paths].sort()) {
      // Для заявленной области работ отсутствие файла — наблюдаемый факт.
      // Для CHECK требуется файл или подтверждённое Git удаление (checkInputs).
      let key;
      try {key=fingerprint(root,path)??digest({absent:read(root,path)===null});}
      catch {key=null;}
      files.push({unit:unit.id,path,key});
    }
  }
  const input={...checks,inputs:values,mode:"final",focus:undefined};
  const selected=(view.selected??[]).filter(row=>row.required).map(row=>({
    id:row.id,unit:row.unit,key:checkInputs(input,row).digest??null
  }));
  return {complete:view.status==="READY",files,checks:selected};
}

function resultInputsCurrent(ctx) {
  return analysisCurrent(ctx.checks.root,ctx.checks.analysis) &&
    digest(ctx.facts.resultInputs)===digest(resultInputs(ctx.checks,ctx.checkView.view));
}

// Основание приёмки включает обязательные CHECK. В сводке видны также
// необязательные проверки и ключи, зависящие от режима и области запуска.
export function readInputsCurrent(ctx) {
  return resultInputsCurrent(ctx) && ctx.checkView.digest===checkSnapshot(ctx.checks).digest;
}

export function resultStatus(ctx) {
  if(!resultInputsCurrent(ctx)) return failure("RESULT_CHANGED");
  // После ожидания и чтения файлов повторно применяем правила к тому же
  // снимку. Только решение знает область и действующие условия приёмки.
  if(ctx.action==="accept"||ctx.action==="complete")
    return decide({...ctx,now:new Date().toISOString()});
  return ok;
}

export const resultCurrent=ctx=>resultStatus(ctx).status==="READY";

export async function context(root,options,input,actor,config,recoveryPlan,readSource) {
  const {project,migration}=config;
  let {policy}=config;
  if(migration.status!=="READY") return migration;
  if(!migration.active && input.action!=="status" && (read(root,".planstage/config.yaml")!==null ||
      read(root,".planflow/config.yaml")!==null)) return failure("MIGRATION_REQUIRED");
  const source=recoveryPlan?null:readSource??load(root,input.id);
  if(!recoveryPlan && creates(input.action)===Boolean(source)) return failure(source?"PLAN_EXISTS":"PLAN_MISSING");
  const plan=recoveryPlan??source?.plan??newPlan(input,project,policy);
  if(plan.project!==project) return failure("WRONG_PROJECT");
  if(plan.trustedPolicy && plan.trustedPolicy!==config.authority) return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN");
  if(creates(input.action) && config.authority) plan.trustedPolicy=config.authority;
  if(Boolean(plan.legacy)!==Boolean(migration.active && migration.ids.includes(plan.id))) return failure("MIGRATION_REQUIRED");
  if(plan.legacy) {
    const changed=verifyConstraints(root,plan);
    if(changed) return changed;
  }
  policy=effectivePolicy(policy,plan);
  const {policyDigest,matchesPolicy}=policyIdentity(policy);
  const now=new Date().toISOString();
  const scope={plan,policy,actor,now,unit:input.unit,action:input.action,operationId:input.operationId};
  if(input.action==="accept") {
    scope.subject=requestScope(plan,input);
    scope.unit=acceptanceUnit(scope.subject);
  }
  let observed;
  try {observed=await options.observe?.(structuredClone(scope));}
  catch {return failure("OBSERVATION_UNAVAILABLE","UNKNOWN");}
  const unavailable=options.observe && observationFailure(observed,"OBSERVATION_UNAVAILABLE");
  if(unavailable) return unavailable;
  const facts=structuredClone(observed?.facts??observed??{});
  const checkPolicy=policy.checks??{};
  const checkIds=[...plan.checks,...(checkPolicy.rules??[])].map(row=>row.id);
  const supplied=await options.planResults?.({...scope,facts,subject:scope.subject??input.subject,
    mode:input.mode,focus:input.focus,selectionMode:input.selectionMode},checkIds);
  if(supplied&&supplied.status!=="READY") return supplied;
  const data=supplied?.data??{};
  for(const [kind,key] of [["review","reviews"],["acceptance","acceptances"],["delivery","deliveries"]]) {
    if(!data[kind]) continue;
    const prior=key==="acceptances"?facts.acceptances??facts.approvals:facts[key];
    if(prior!==undefined&&!Array.isArray(prior)) return failure("EXTENSION_CONFLICT","UNKNOWN");
    facts[key]=[...(prior??[]),...data[kind][key]];
  }
  if(data.evidence) {
    const {condition,evidence}=data.evidence;
    if(Object.hasOwn(facts,condition)) return failure("EXTENSION_CONFLICT","UNKNOWN");
    facts[condition]=evidence;
  }
  let admission;
  if(plan.legacy) {
    const action=input.action==="evaluate"?input.operation:input.action;
    const authority=inheritedRestriction(plan,action,input.unit,actor) ??
      await options.legacyAdmission?.(structuredClone({...scope,action}));
    admission=authority??failure("LEGACY_ADMISSION_REQUIRED","UNKNOWN");
    if(input.action!=="status" && admission.status!=="READY") return admission;
  }
  const statePath=privateKey(project,"plan",plan.id);
  const {value:state,raw:stateRaw}=privateRecord(config.area,statePath,{});
  const registryPath=privateKey(project,"registry");
  const {value:registry,raw:registryRaw}=privateRecord(config.area,registryPath,{version:0,entries:[]});
  if(policy.coordination?.registry==="local") facts.registry=registry;
  if(["shared","external"].includes(policy.coordination?.registry) && options.registry) {
    const snapshot=await options.registry.read(structuredClone(scope));
    if(snapshot.status!=="READY") return snapshot;
    facts.registry=snapshot.registry;
  }
  if(isLocalOwner(policy) && state.owner) facts.owner=state.owner;
  if(state.deliveries) facts.deliveries=[...(facts.deliveries??[]),...state.deliveries
    .filter(r=>r.revision===intentOf(plan) && matchesPolicy(r.policyDigest))
    .map(r=>({...r,observedAt:completedAt(root,project,r.id)}))];
  if(isLocalOwner(policy) && state.owner?.binding && state.owner.binding!==rootIdentity(root))
    facts.owner={...state.owner,bindingChanged:true};
  const at=id=>completedAt(root,project,id);
  if(state.reviews) facts.reviews=[...(facts.reviews??[]),...localHistory(state.reviews,state.reviewTransitions,at)];
  if(state.approvals) facts.acceptances=[...(facts.acceptances??facts.approvals??[]),...localHistory(state.approvals,[],at)];
  if(state.links) {
    const selected=state.links.filter(r=>r.revision===intentOf(plan) && r.generation===plan.generation &&
      matchesPolicy(r.policyDigest));
    facts.links={...Object.fromEntries(selected.map(r=>[r.key,r.externalId])),...facts.links};
  }
  let analysis=options.analysis?await analyze({...options.analysis,root}):facts.analysis;
  if(data.analyzer) {
    const extra=data.analyzer;
    if(analysis) analysis={...analysis,complete:analysis.complete===true&&extra.complete,
      checks:[...new Set([...(analysis.checks??[]),...extra.checks])],unknown:[...(analysis.unknown??[]),...extra.unknown],
      inputDigest:digest([analysis.inputDigest,extra])};
    else analysis=extra;
    facts.analysis=analysis;
  }
  const include=rows=>data.checks?rows.map(row=>data.checks.selected.includes(row.id)?{...row,required:true}:row):rows;
  const selection=input.action==="verify"?verificationScope(input):{mode:"final"};
  const checks={root,plan,checks:include(plan.checks),rules:include(checkPolicy.rules??[]),policy:checkPolicy.policy??"explicit",
    ...selection,analysis,runners:options.runners,exactBuild:checkPolicy.exactBuild,
    inputs:{...facts.checkInputs,revision:intentOf(plan),policy:policyDigest,
      ...(checkPolicy.exactBuild&&{build:facts.build})}};
  const checkView=checkSnapshot(checks);
  facts.checkSelection=checkView.view;
  facts.resultInputs=resultInputs(checks,checkView.view);
  if(state.verification) {
    const proof=await recover(root,{project,operationId:state.verification,actor});
    if(proof.outcome?.results) {
      checks.prior=proof.outcome.results;
      const coverage=checkCoverage(checks,proof.outcome.results);
      const {mode,focus}=proof.outcome;
      if(["focused","stage"].includes(mode) && focus && (!facts.checks||facts.checks.status==="READY")) {
        const scoped={...checks,mode,focus};
        facts.partialChecks={unit:focus,coverage:checkCoverage(scoped,proof.outcome.results)};
      }
      if(!facts.checks||facts.checks.status==="READY") facts.checks={...facts.checks,...coverage};
      facts.checkEvidence=proof.outcome.results.map(({id,key,at,integrity})=>({id,key,at,integrity,operationId:state.verification}));
    }
  }
  if(checkView.keys.some(k=>k.required) && (!facts.checks || facts.checks.status==="READY" &&
    !checkView.keys.every(k=>!k.required||k.key&&facts.checks.passed?.includes(k.id)&&
      facts.checkEvidence?.some(e=>e.id===k.id&&e.key===k.key)))) facts.checks=failure("CHECK_REQUIRED","UNKNOWN");
  // Время решения не должно предшествовать полученному при опросе наблюдению.
  const entry={...scope,now:new Date().toISOString(),facts};
  const planningFacts={...facts.planning,checks:facts.checks,synchronized:{},extensionDocuments:data.schema?.documents,extensionNodes:data.workflow?.nodes};
  const requirements=createRequirements({root,project,sources:options.sources??{},clients:options.requirementClients});
  const syncIssues=new Map(),syncViews=new Map();
  for(const delta of plan.requirements) {
    const sync=options.sources?.[delta.source]
      ?await requirements.preview({plan,policy,facts:planningFacts,actor,delta})
      :failure("SOURCE_UNAVAILABLE","UNKNOWN");
    if(sync.status!=="READY") syncIssues.set(delta.id,sync);
    else syncViews.set(delta.id,sync);
    if(sync.synchronized && sync.status==="READY" && (delta.operation!=="REMOVED"||sync.implementation.status==="READY"))
      planningFacts.synchronized[delta.id]={revision:sync.revision,confirmed:true};
  }
  const planning=plan.legacy?migratedPlanning(plan,policy,planningFacts):planningStatus({plan,policy,facts:planningFacts});
  for(const row of planning.sync) {
    const view=syncViews.get(row.id);
    row.implementation=view?.implementation??syncIssues.get(row.id);
    if(row.mode==="stage"&&view) row.preparation={patches:view.patches,sourceRevision:view.sourceRevision};
  }
  return {...ok,...entry,providerData:supplied?.data,config,source,statePath,state,stateRaw,registryPath,registryRaw,checks,checkView,planning,
    planningFacts,requirements,syncIssues,syncViews,admission};
}
