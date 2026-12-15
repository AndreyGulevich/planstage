import {parse,stringify} from "yaml";
import {read} from "../storage/transactions.mjs";
import {digest,intentOf,failure} from "./hash.mjs";
import {privateKey,storedText,recover,completedAt} from "./store.mjs";
import {migrationState} from "./legacy/index.mjs";
import {planningStatus,createRequirements} from "./planning/index.mjs";
import {checkCoverage,checkSnapshot,analyze} from "./checks.mjs";
import {decide} from "./decision/index.mjs";
import {creates,newPlan} from "./lifecycle.mjs";
import {load} from "./document.mjs";

export const configPath=".planstage/core.yaml";
const fields=new Set(["project","version","schema","type","workflow","storage","workflows","schemas","types","coordination",
  "execution","checks","review","delivery","acceptance","requirements","complete","extensions","language","trustedPolicy"]);
const ok={version:1,status:"READY",reasons:[]};
export function settings(root,options) {
  const raw=read(root,configPath);
  const parsed=raw===null?{version:3}:parse(raw,{maxAliasCount:0});
  if(parsed?.version!==3 || Object.keys(parsed).some(k=>!fields.has(k)) || (raw!==null&&!parsed.project))
    throw Error("CONFIG_INVALID");
  const {project,version,trustedPolicy,...local}=parsed;
  const migration=migrationState(root);
  const id=project??migration.project??options.project??"local-"+digest(root).slice(0,20);
  if(typeof id!=="string" || !id.trim() || (options.project && options.project!==id)
      || (migration.active && id!==migration.project)) throw Error("WRONG_PROJECT");
  const policy={...local,...options.policy};
  const sealPath=privateKey("authority",id);
  const sealValue=privateRecord(root,sealPath,null);
  const services=["observe","identify","workspace","analysis","extensions"].filter(key=>options[key]);
  const authority=services.length?digest({policy:options.policy,services,
    extensions:options.extensions?.list().map(({enabled,...item})=>item)}):options.policy?digest(options.policy):null;
  if(sealValue.value!==null && sealValue.value!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  if(trustedPolicy && trustedPolicy!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  const initial=stringify({version:3,project:id,...(authority && {trustedPolicy:authority})});
  return {project:id,policy,raw,initial,migration,sealPath,sealRaw:sealValue.raw,authority};
}

function privateRecord(root,path,empty) {
  const raw=storedText(root,path);
  if(raw===null) return {raw,value:empty};
  const {checksum,value}=JSON.parse(raw);
  if(checksum!==digest(value)) throw Error("LOCAL_STATE_INVALID");
  return {raw,value};
}

export const seal=value=>JSON.stringify({value,checksum:digest(value)});
export const receiptPath=(plan,generation=plan.generation)=>".planstage/receipts/"+plan.id+"/"+generation+".json";
export const isLocalOwner=policy=>policy.coordination?.mode==="single-owner" &&
    (policy.coordination.identity??"local")==="local";

export async function identity(options,context) {
  const actor=options.identify?await options.identify(context):options.actor??{id:"local",source:"local"};
  if(!actor || typeof actor.id!=="string" || !actor.id.trim()) throw Error("IDENTITY_REQUIRED");
  if(actor.revoked || actor.authorized===false || actor.expiresAt!=null &&
     !(Date.parse(actor.expiresAt)>new Date().getTime())) throw Error("IDENTITY_INVALID");
  const {id,source="local",server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions}=actor;
  return {id,source,server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions};
}

export async function context(root,options,input,actor,config,recoveryPlan) {
  const {project,policy,migration}=config;
  if(migration.status!=="READY") return migration;
  if(!migration.active && input.action!=="status" && (read(root,".planstage/config.yaml")!==null ||
      read(root,".planflow/config.yaml")!==null)) return failure("MIGRATION_REQUIRED");
  const source=recoveryPlan?null:load(root,input.id);
  if(!recoveryPlan && creates(input.action)===Boolean(source)) return failure(source?"PLAN_EXISTS":"PLAN_MISSING");
  const plan=recoveryPlan??source?.plan??newPlan(input,project,policy);
  if(plan.project!==project) return failure("WRONG_PROJECT");
  if(plan.trustedPolicy && plan.trustedPolicy!==config.authority) return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN");
  if(creates(input.action) && config.authority) plan.trustedPolicy=config.authority;
  if(Boolean(plan.legacy)!==Boolean(migration.active && migration.ids.includes(plan.id))) return failure("MIGRATION_REQUIRED");
  const now=new Date().toISOString();
  const scope={plan,policy,actor,now,unit:input.unit,action:input.action,operationId:input.operationId};
  const observed=await options.observe?.(structuredClone(scope));
  if(observed?.status && observed.status!=="READY") return observed;
  const facts=structuredClone(observed?.facts??observed??{});
  let admission;
  if(plan.legacy) {
    const authority=await options.legacyAdmission?.(structuredClone(scope));
    admission=authority??failure("LEGACY_ADMISSION_REQUIRED","UNKNOWN");
    if(input.action!=="status" && admission.status!=="READY") return admission;
  }
  const statePath=privateKey(project,"plan",plan.id);
  const {value:state,raw:stateRaw}=privateRecord(root,statePath,{});
  const registryPath=privateKey(project,"registry");
  const {value:registry,raw:registryRaw}=privateRecord(root,registryPath,{version:0,entries:[]});
  if(policy.coordination?.registry==="local") facts.registry=registry;
  if(["shared","external"].includes(policy.coordination?.registry) && options.registry) {
    const snapshot=await options.registry.read();
    if(snapshot.status!=="READY") return snapshot;
    facts.registry=snapshot.registry;
  }
  if(isLocalOwner(policy) && state.owner) facts.owner=state.owner;
  if(state.deliveries) facts.deliveries=[...(facts.deliveries??[]),...state.deliveries
    .filter(r=>r.revision===intentOf(plan) && r.policyDigest===digest(policy))
    .map(r=>({...r,observedAt:completedAt(root,project,r.id)}))];
  if(state.reviews) facts.reviews=[...(facts.reviews??[]),...state.reviews];
  if(state.approvals) facts.acceptances=[...(facts.acceptances??facts.approvals??[]),...state.approvals];
  const checkPolicy=policy.checks??{};
  const analysis=options.analysis?await analyze({...options.analysis,root}):facts.analysis;
  const checks={root,checks:plan.checks,rules:checkPolicy.rules??[],policy:checkPolicy.policy??"explicit",
    mode:"final",analysis,runners:options.runners,inputs:{revision:intentOf(plan),policy:digest(policy),...facts.checkInputs}};
  const checkView=checkSnapshot(checks);
  if(state.verification && !facts.checks) {
    const proof=await recover(root,{project,operationId:state.verification,actor});
    if(proof.outcome?.results) {
      checks.prior=proof.outcome.results;
      facts.checks=checkCoverage(checks,proof.outcome.results);
    }
  }
  if(checkView.keys.some(k=>k.required) && !facts.checks) facts.checks=failure("CHECK_REQUIRED","UNKNOWN");
  const entry={...scope,facts};
  const planningFacts={...facts.planning,synchronized:{...facts.planning?.synchronized}};
  const requirements=createRequirements({root,project,sources:options.sources??{},clients:options.requirementClients,
    authorize:async()=>decide({...entry,action:"write",unit:undefined}).status==="READY"});
  const syncIssues=new Map();
  for(const delta of plan.requirements) {
    const sync=options.sources?.[delta.source]
      ?await requirements.preview({plan,policy,facts:planningFacts,actor,delta})
      :failure("SOURCE_UNAVAILABLE","UNKNOWN");
    if(sync.status!=="READY") syncIssues.set(delta.id,sync);
    if(sync.synchronized && sync.status==="READY") planningFacts.synchronized[delta.id]={revision:sync.revision,confirmed:true};
    else delete planningFacts.synchronized[delta.id];
  }
  const planning=plan.legacy?{...ok,next:[],sync:[],structure:ok}:planningStatus({plan,policy,facts:planningFacts});
  return {...ok,...entry,config,source,statePath,state,stateRaw,registryPath,registryRaw,checks,checkView,planning,
    planningFacts,requirements,syncIssues,admission};
}
