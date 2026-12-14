import {normalizePaths} from "../core/admission.js";
import {delivered} from "../core/lifecycle.js";
import {rows} from "../markdown/parser.mjs";
import {hash,mutate,pending,success,blocked,unknown,permission} from "./enroll.mjs";
import {checkTransition,verifiedResult} from "./managed-transition.mjs";

export function document(env,id) {
  const doc=env.api.locate(id);
  const {plan,diagnostics}=env.api.parse(doc.text);
  if (!plan || plan.id!==id || plan.schemaVersion===2 || diagnostics.length || plan.status!==doc.status)
    throw Error("INVALID_DOCUMENT");
  return {doc,plan};
}
export function rules(env,plan) {
  const {defaults,presets,...constraints}=env.settings.composition??{};
  return hash({composition:plan.composition,definitions:plan.definitionsSha256,
    policy:{...env.settings,composition:constraints}});
}
export const stageDigest=(plan,stage)=>hash(plan.source.slice(stage.start,stage.end));
export function describeBasis(env,plan,revision,draft=false) {
  const {execution,actors}=plan.composition;
  const seen=new Set(), stages=[];
  for(const s of plan.stages) {
    if (execution.mode==="sequential" && s.dependencies.some(d=>!seen.has(d)))
      throw Error("ORDER_CONFLICT");
    seen.add(s.id);
    const files=normalizePaths(plan.stageFiles[s.id]??[]);
    const cells=rows(plan.source.slice(s.start,s.end))[0];
    const structure=hash([cells.slice(0,6),cells.slice(8),files]);
    stages.push({id:s.id,status:s.status,files,structure,digest:stageDigest(plan,s),
      result:hash(cells[6]),dependencies:s.dependencies});
  }
  if ((!draft && !stages.length) || Object.keys(plan.stageFiles).some(id=>!seen.has(id))) throw Error("STAGES");
  return {revision,rules:rules(env,plan),status:plan.status,...execution,actors:plan.schemaVersion===4?actors:actors.mode,stages};
}

export function publishBasis(env,input) {
  return mutate(env,"publish",input,async snap=>{
    const {state}=snap, id=input.plan;
    if (!state.tracked.includes(id) || pending(state,id)) return blocked("UNAVAILABLE");
    const {doc,plan}=document(env,id);
    if(plan.schemaVersion===4 && snap.protocol!==2) return blocked("UPGRADE_REQUIRED");
    if (input.revision!==doc.revision) return blocked("STALE_REVISION");
    const allowed=await permission(env,input,"coordinator","publish",doc.revision);
    if (allowed.status!=="READY") return allowed;
    const basis=describeBasis(env,plan,doc.revision), old=state.bases[id];
    if (old && (old.status!==plan.status || old.rules!==basis.rules)) return blocked("PROCESS_CHANGED");
    const active=state.assignments.filter(a=>a.plan===id);
    if (active.length>basis.maxParallel || active.some(a=>
      basis.stages.find(s=>s.id===a.stage)?.structure!==old?.stages.find(s=>s.id===a.stage)?.structure))
      return blocked("ACTIVE_ASSIGNMENTS");
    const approval=await checkTransition(env,input,plan,"publish",doc.revision);
    if (approval.status!=="READY") return approval;
    const deliveredStages=[];
    const history=Object.values({...state.imported,...snap.operations});
    for (const s of basis.stages) {
      const prior=old?.stages.find(p=>p.id===s.id);
      if (["Retired","Group"].includes(s.status)) {
        if (active.some(a=>a.stage===s.id)) return blocked("ACTIVE_ASSIGNMENTS");
        continue;
      }
      if (delivered(s.status,plan.strategy.delivery)) {
        if (s.digest!==prior?.digest && !state.migratedRows?.[id]?.includes(s.digest) &&
            !history.some(o=>o.applied && o.plan===id && o.stage===s.id && o.stageDigest===s.digest))
          return blocked("UNREGISTERED_RESULT");
        deliveredStages.push(s);
      } else if ((prior && (prior.status!==s.status || prior.result!==s.result)) ||
                 (!prior && s.status!=="Pending")) {
        if (!history.some(o=>o.applied && o.plan===id && o.stage===s.id && o.rowDigest===s.digest))
          return blocked("UNREGISTERED_STATUS");
      }
    }
    if (old?.stages.some(s=>!["Group","Retired"].includes(s.status) && delivered(s.status,plan.strategy.delivery)
        && !basis.stages.some(t=>t.id===s.id && t.digest===s.digest))) return blocked("DELIVERY_HISTORY");
    if (deliveredStages.length) {
      const out=await verifiedResult(env,input,doc,plan,deliveredStages);
      if (out.status!=="READY") return out;
    }
    if (document(env,id).doc.revision!==doc.revision) return unknown("STALE_REVISION");
    basis.version=Math.max(old?.version??0,snap.version)+1;
    state.bases[id]=basis;
    return success({basis:basis.version,localRevision:doc.revision});
  });
}
