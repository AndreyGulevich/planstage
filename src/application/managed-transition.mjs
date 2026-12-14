import {delivered} from "../core/lifecycle.js";
import {acceptanceSnapshot} from "./acceptance.js";
import {permission, success, blocked, unknown, pending} from "./enroll.mjs";
import {deliverySnapshot} from "./evidence.js";

export async function checkTransition(env,input,model,action,revision) {
  const {review,acceptance}=model.composition;
  const checks=[];
  if (action==="complete") {
    for (const kind of ["automated","manual"])
      if (acceptance[kind]==="required") checks.push(["acceptor",kind,false]);
  } else {
    const plan=action==="publish";
    if (review[plan?"plan":"stage"]==="required")
      checks.push(["reviewer",plan?"reviewPlan":"reviewStage",review.independent]);
  }
  let decision=success({});
  for (const [role,name,independent] of checks) {
    const out=await permission(env,input,role,name,revision,{actor:undefined,independent});
    if (out.status==="BLOCKED") return out;
    if (out.status!=="READY") decision=out;
  }
  return decision;
}

// Проверяем будущие байты той же функцией, которая проверяет опубликованный результат.
export async function verifiedResult(env,input,doc,model,stages,existing) {
  const snapshot=existing??await deliverySnapshot(env.storage,env.settings,env.provider,doc,input.evidence,()=>doc.text);
  for (const stage of stages) {
    const step=snapshot.report.steps.find(s=>s.id===stage.id);
    if (!step || step.status!=="READY")
      return {status:step?.status??"UNKNOWN",reasons:["UNVERIFIED_DELIVERY"]};
    const sha=step.evidence[0]?.input;
    const review=await checkTransition(env,{...input,stage:stage.id},model,"register",sha??doc.revision);
    if (review.status!=="READY") return review;
    if (step.evidence.some(e=>e.input!==sha)) return blocked("RESULT_CHANGED");
  }
  snapshot.guard();
  return {...success({}),guard:snapshot.guard};
}

export async function reviewBasis(env,input,doc,plan,snapshot) {
  const review=await checkTransition(env,input,plan,"publish",doc.revision);
  if (review.status!=="READY" || plan.composition.review.stage!=="required") return review;
  const results=plan.stages.filter(s=>!["Group","Retired"].includes(s.status) && delivered(s.status,plan.strategy.delivery));
  return results.length?verifiedResult(env,input,doc,plan,results,snapshot):review;
}

export async function managedAcceptance(env,doc,plan,evidence) {
  const snapshot=await acceptanceSnapshot(env.storage,env.settings,env.provider,doc,evidence);
  const report=snapshot.acceptance;
  if (report.status!=="READY") return report;
  const snap=await env.registry.read(env.project);
  const {state}=snap, basis=state.bases[doc.id];
  if (state.phase!=="active" || !basis || basis.suspended || basis.revision!==doc.revision)
    return {...report,...unknown("BASIS_REQUIRED")};
  if (pending(state,doc.id) || state.assignments.some(a=>a.plan===doc.id))
    return {...report,...blocked("ACTIVE_ASSIGNMENTS")};
  const input={plan:doc.id,evidence};
  const review=await reviewBasis(env,input,doc,plan,snapshot);
  if (review.status!=="READY") return {...report,...review};
  const approval=await checkTransition(env,input,plan,"complete",doc.revision);
  if ((await env.registry.read(env.project)).digest!==snap.digest) return {...report,...unknown("STALE_SNAPSHOT")};
  env.guard();
  snapshot.guard();
  return {...report,...approval};
}
