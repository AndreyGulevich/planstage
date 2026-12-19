import {actorId} from "../core/composition.js";
import {actorHint} from "./actor.mjs";
import {admit} from "../core/admission.js";
import {decisionsFor} from "./graph.js";
import {describeBasis,document,rules} from "./basis.mjs";
import {hash,success,blocked,unknown,mutate,pending} from "./enroll.mjs";
import {position} from "../storage/transactions.mjs";
import {resolveBranch} from "../git/snapshot.mjs";
import {recheck} from "./check-evidence.js";
import {checkTransition,reviewBasis} from "./managed-transition.mjs";
import {checkOwner,ownershipOf} from "./owner.mjs";
import {readiness} from "./readiness.mjs";

export const assignment=(state,{plan,stage})=>state.assignments.find(a=>a.plan===plan && a.stage===stage);
export const stale=(state,a)=>state.bases[a.plan]?.version!==a.basis;
export function owns(current,input) {
  return current && current.actor===input.actor && current.assignmentVersion===input.assignmentVersion;
}
/**
 * @param env
 * @param input
 * @param snapshot
 * @param {{replace?:boolean,guards?:(()=>void)[],proofs?:Map<string,unknown>,target?:string,coordinated?:boolean,checks?:unknown[],write?:boolean}} [options]
 */
export async function inspect(env,input,snapshot,{replace=false,guards,proofs,target,coordinated=false,checks,write=false}={}) {
  const {plan:id,actor}=input;
  const {state,scope,version}=snapshot;
  const published=state.bases[id];
  if (state.phase!=="active" || !published && env.settings.coordination?.mode!=="single-owner")
    return unknown("NO_ACTIVE_BASIS");
  const initial=env.settings.coordination?.mode==="single-owner" && env.api.locate(id);
  const ownership=initial && ownershipOf(env,initial);
  const own=assignment(state,input);
  if (ownership) {
    if (published || state.legacy[id] || state.assignments.some(a=>a.plan===id)) return blocked("COORDINATION_CONFLICT");
    if (input.assignmentVersion!==undefined) return blocked("ASSIGNMENT_NOT_APPLICABLE");
    const user=await checkOwner(env,ownership);
    if (user.status!=="READY") return {...user,owner:ownership.owner};
  } else {
    if (write && (!owns(own,input) || stale(state,own) || own.localRevision!==input.revision)) return blocked("NOT_OWNER");
    if (!published || published.suspended) return unknown("NO_ACTIVE_BASIS");
  }
  const {plan,doc}=document(env,id);
  if (initial && initial.revision!==doc.revision) return unknown("INPUT_CHANGED");
  const basis=ownership?describeBasis(env,plan,doc.revision):published;
  const expected=replace && own && !stale(state,own)?own.localRevision:basis.revision;
  if (doc.revision!==expected || rules(env,plan)!==basis.rules) return unknown("STALE_BASIS");
  if (input.revision!==undefined && input.revision!==doc.revision) return blocked("STALE_REVISION");
  const candidates=target?basis.stages.filter(s=>s.id===target):basis.stages;
  const approval=ownership ? await reviewBasis(env,input,doc,plan,undefined,true)
    : await checkTransition(env,{...input,stage:undefined},plan,"publish",doc.revision,undefined,undefined,doc);
  if (approval.status!=="READY") return approval;
  const category=env.settings.composition?.actors?.[actor];
  const {verified,guard,plan:checked}=await decisionsFor(env.storage,env.settings,env.provider,doc,input.evidence);
  const execution=ownership && plan.strategy.epic && env.provider?.mergeCompletesStage===true
    ? {...basis,stages:checked.stages} : basis;
  // Закрытый этап не попадает в обычную проверку готовности. При снятии
  // блокировки проверяем его согласование и поставки до разрешения записи.
  const resume=target && plan.stages.find(s=>s.id===target)?.status==="Blocked";
  if (ownership && resume && write) {
    const selected=env.storage.forDocument(doc.text);
    const result=await readiness(selected,doc,{stage:target,evidence:input.evidence},env.provider,true);
    if (result.readiness!=="READY") return {status:result.readiness,reasons:result.reasons};
  }
  const again=await recheck(env,approval);
  if (again.status!=="READY") return again;
  if (ownership) {
    const user=await checkOwner(env,ownership);
    if (user.status!=="READY") return {...user,owner:ownership.owner};
    approval.guard?.();
  }
  checks?.push(...approval.requirements);
  const stages=candidates.map(s=>{
    const choice=verified.get(s.id);
    proofs?.set(s.id,choice);
    let status=admit({plan:id,stage:s.id,basis:execution,actor,category,coordinated,files:s.files,replace:replace&&s.id===input.stage},snapshot);
    if (pending(state,id,s.id)) status=blocked("WRITE_IN_PROGRESS");
    else if (!choice) status=unknown("STAGE_UNKNOWN");
    else if (choice.status!=="READY" &&
      !(resume && (!ownership || write) && target===s.id &&
        choice.reasons.length===1 && choice.reasons[0].code==="STAGE_CLOSED")) status={status:choice.status,reasons:choice.reasons.map(r=>r.code)};
    const owner=assignment(state,{plan:id,stage:s.id});
    return {...choice,...status,actor,stage:s.id,owner:ownership?.owner??owner?.actor,stale:!!owner && stale(state,owner),
      ...(status.reasons.includes("ACTOR_UNKNOWN") && {message:actorHint}),
      eligibilityDigest:hash({checks:approval.digest,digest:choice?.eligibilityDigest,
        ...(ownership?{ownership}:{version,basis:basis.version,actor,category,scope,actorDigest:env.actorDigest})})};
  });
  const selected=stages.find(s=>s.status==="READY");
  const status=selected?"READY":stages.some(s=>s.status==="UNKNOWN")?"UNKNOWN":"BLOCKED";
  const remaining=Math.max(0,basis.maxParallel-state.assignments.filter(a=>a.plan===id).length);
  guard();
  guards?.push(guard);
  env.guard();
  if (document(env,id).doc.revision!==doc.revision) return unknown("INPUT_CHANGED");
  const reasons=selected?[]:[...new Set(stages.flatMap(s=>s.reasons))];
  return {id,status,scope,...(ownership?{owner:ownership.owner,ownership}:{version}),remaining,stages,next:selected?.stage??null,revision:doc.revision,actor,
    eligibilityDigest:selected?.eligibilityDigest,reasons,...(reasons.includes("ACTOR_UNKNOWN") && {message:actorHint})};
}

// Для записи и поручения владельца заменяем только его собственный резерв.
export async function ownedStage(env,input,snapshot,guards,proofs,checks) {
  const eligibility=await inspect(env,{...input,action:"write"},snapshot,
    {write:true,replace:true,target:input.stage,coordinated:true,guards,proofs,checks});
  return eligibility.stages?.find(s=>s.stage===input.stage) ??
    (eligibility.stages ? blocked("STAGE_UNKNOWN") : eligibility);
}

export async function query(env,input,kind,guards) {
  const snap=await env.registry.read(env.project);
  const {state,scope,version}=snap;
  const result=kind==="assignments"?success({assignments:state.assignments
    .filter(a=>!input.plan || a.plan===input.plan).map(a=>({...a,stale:stale(state,a)}))}):
    await inspect(env,{...input,action:"claim"},snap,{guards});
  if ((await env.registry.read(env.project)).digest!==snap.digest) return unknown("STALE_SNAPSHOT");
  env.guard();
  return {scope,...(!result.ownership && {version}),next:null,...result};
}

export function assign(env,kind,input) {
  if (env.settings.coordination?.mode==="single-owner" && ownershipOf(env,env.api.locate(input.plan)))
    return blocked("ASSIGNMENT_NOT_APPLICABLE");
  if (["assign","handoff"].includes(kind) && !actorId(input.to))
    return {...blocked("ACTOR_REQUIRED"),field:"to"};
  return mutate(env,kind,input,async snap=>{
    const {state}=snap, {actor,stage,plan}=input;
    if (kind==="claim" && input.expectedRegistryVersion!==undefined && input.expectedRegistryVersion!==snap.version)
      return blocked("VERSION_CONFLICT");
    const current=assignment(state,input), key=plan+"/"+stage;
    if (pending(state,plan,stage)) return blocked("WRITE_IN_PROGRESS");
    const policy=state.bases[plan]?.actors;
    const coordinated=policy?.assignment==="coordinator" && kind!=="release";
    // Обновление сохраняет владельца и резерв. Для передачи нужен handoff.
    if (kind==="assign" && (!coordinated || current &&
        (!stale(state,current) || current.actor!==input.to))) return blocked("INVALID_ASSIGNMENT");
    if(kind==="handoff" && policy?.assignment==="planned") return blocked("PLANNED_OWNER");
    if (coordinated && kind==="claim") return blocked("COORDINATOR_REQUIRED");
    if (current || !["claim","assign"].includes(kind)) {
      if (!current || input.assignmentVersion!==current.assignmentVersion) return blocked("VERSION");
      if(!coordinated) {
        const forced=current.actor!==actor;
        if (forced && (kind!=="release" || typeof input.reason!=="string" || !input.reason.trim()))
          return blocked("NOT_OWNER");
      }
    } else if (input.assignmentVersion!==undefined) return blocked("VERSION");
    if (kind==="release") {
      state.assignments.splice(state.assignments.indexOf(current),1);
      state.history.push({kind,plan,stage,actor,owner:current.actor,version:current.assignmentVersion,
        reasonDigest:input.reason?hash(input.reason):null});
      return success({assignmentVersion:current.assignmentVersion});
    }
    const nextActor=kind==="handoff" || kind==="assign"?input.to:actor;
    if (kind==="handoff" && (stale(state,current)||nextActor===current.actor)) return blocked("INVALID_HANDOFF");
    const result=await inspect(env,{...input,actor:nextActor,action:kind==="handoff"?"receive":"claim"},snap,{replace:!!current,target:stage,coordinated});
    if (!result.stages) return result;
    const choice=result.stages.find(s=>s.stage===stage);
    if (choice?.status!=="READY") return choice?{status:choice.status,reasons:choice.reasons,...(choice.message && {message:choice.message})}:blocked("INVALID_STAGE");
    if (kind==="claim" && input.eligibilityDigest!==undefined && input.eligibilityDigest!==choice.eligibilityDigest)
      return blocked("STALE_PREVIEW");
    const {doc,plan:model}=document(env,plan);
    if (kind==="claim" && (doc.revision!==result.revision ||
        input.expectedRegistryVersion!==undefined && doc.revision!==input.revision))
      return blocked("STALE_REVISION");
    if (current && kind==="handoff" && current.localRevision!==doc.revision) return blocked("SYNC_REQUIRED");
    const target="refs/heads/"+(model.strategy.epic??model.strategy.target);
    const assignmentVersion=(state.counters[key]??0)+1;
    const entry={plan,stage,actor:nextActor,category:env.settings.composition?.actors?.[nextActor]??null,
      files:state.bases[plan].stages.find(s=>s.id===stage).files,basis:state.bases[plan].version,
      localRevision:doc.revision,assignmentVersion,...position(env.root),
      target:{ref:target,sha:resolveBranch(env.root,target)}};
    state.counters[key]=assignmentVersion;
    if (current) state.assignments.splice(state.assignments.indexOf(current),1);
    state.assignments.push(entry);
    state.history.push({kind,plan,stage,actor,to:nextActor,version:assignmentVersion,revision:doc.revision});
    return success({assignmentVersion,localRevision:doc.revision});
  });
}
