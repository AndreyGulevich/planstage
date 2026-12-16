import {resolveBranch} from "../git/snapshot.mjs";
import {checkOwner} from "./owner.mjs";
import {agreement} from "../validation/snapshot.mjs";
import {delivered} from "../core/lifecycle.js";
import {acceptanceSnapshot,bindChecks} from "./acceptance.js";
import {blocked, hash, unknown, pending} from "./enroll.mjs";
import {deliverySnapshot,stageChange} from "./evidence.js";
import {checkEvidence} from "./check-evidence.js";
import {reference} from "./readiness.mjs";
import {activePath,approvalHistory} from "./enterprise-proof.mjs";
import {inspectPlan} from "../validation/plan.mjs";
import {contractProject} from "../validation/contracts.mjs";
import {Blocked} from "../providers/gitlab.mjs";

function planChange(env,doc,final) {
  if (!doc || !env.provider?.capture) return;
  const storage=env.storage.forDocument?.(doc.text)??env.storage;
  if (storage.portable) return;
  const project=contractProject(env.root);
  const info=inspectPlan({plan:doc.text,mode:"draft",checkContracts:true},storage);
  let ref;
  try { ref=reference(info.planning,"plan",storage.branch.replaceAll("{slug}",doc.slug),project); }
  catch (error) { if (error instanceof Blocked) throw error; return; }
  const {strategy}=info;
  const tip=branch=>resolveBranch(env.root,"refs/remotes/origin/"+branch);
  return {project,type:"gitlab",
    ...(info.ownership && {agreement:hash(agreement(info.sections,true)),targetSha:tip(strategy.epic??strategy.target),
      planTargetSha:tip(strategy.target)}),capture:{target:strategy.epic??strategy.target,strategy,refs:[ref],
    planPath:activePath(doc.path),removals:[],final}};
}

function requirements(env,input,model,action,revision,resultSha,snapshot,doc) {
  const {review,acceptance}=model.composition;
  const checks=[];
  function add(kind,stage,sha,remote) {
    const request={project:env.project,plan:input.plan,kind,revision,...(stage && {stage}),...(sha && {resultSha:sha})};
    checks.push({request,...(model.composition.ownership && {single:true}),independent:kind.startsWith("review") && review.independent,...(remote && {remote})});
  }
  if (action==="publish" && (model.composition.ownership || review.plan==="required")) add("reviewPlan",undefined,undefined,planChange(env,doc,!!snapshot));
  if (action==="register" && review.stage==="required")
    add("reviewStage",input.stage,resultSha,snapshot && stageChange(snapshot,snapshot.report.steps.find(s=>s.id===input.stage)));
  if (action==="complete") {
    if (acceptance.automated==="required") {
      if (snapshot && model.strategy.delivery!=="manual") {
        for (const step of snapshot.report.steps)
          add("automated",step.id,step.evidence[0].input,stageChange(snapshot,step));
      } else add("automated");
    }
    if (acceptance.manual==="required") add("manual");
  }
  return checks;
}

export async function checkTransition(env,...args) {
  try { return await checkEvidence(env,requirements(env,...args)); }
  catch (error) { return error instanceof Blocked ? blocked("CHECK_MISMATCH") : unknown("CHECK_UNAVAILABLE"); }
}

// Проверяем будущие байты той же функцией, которая проверяет опубликованный результат.
export async function verifiedResult(env,input,doc,model,stages,existing,checks=[]) {
  const snapshot=existing??await deliverySnapshot(env.storage,env.settings,env.provider,doc,input.evidence,()=>doc.text);
  for (const stage of stages) {
    const step=snapshot.report.steps.find(s=>s.id===stage.id);
    if (!step || step.status!=="READY")
      return {status:step?.status??"UNKNOWN",reasons:["UNVERIFIED_DELIVERY"]};
    const sha=step.evidence[0]?.input;
    if (!sha || step.evidence.some(e=>e.input!==sha)) return blocked("RESULT_CHANGED");
    checks.push(...requirements(env,{...input,stage:stage.id},model,"register",doc.revision,
      model.strategy.delivery==="manual"?undefined:sha,snapshot));
  }
  const result=await checkEvidence(env,checks);
  snapshot.guard();
  return {...result,guard:snapshot.guard};
}

export async function reviewBasis(env,input,doc,plan,snapshot,publish=false) {
  let checks;
  try { checks=requirements(env,input,plan,"publish",doc.revision,undefined,snapshot,doc); }
  catch (error) { return error instanceof Blocked ? blocked("CHECK_MISMATCH") : unknown("CHECK_UNAVAILABLE"); }
  // У перехода состояния нет выбранного этапа. Сверяем обе цели так же,
  // как при допуске к этапу, включая передачу уже после исходного MR.
  if (plan.composition.ownership && !publish && !(plan.strategy.epic && env.storage.hooks?.deliveryTransition)) {
    const remote=checks[0]?.remote;
    if (!remote?.capture) return unknown("PLAN_APPROVAL_REQUIRED");
    try {
      const storage=env.storage.forDocument?.(doc.text)??env.storage;
      const info=inspectPlan({plan:doc.text,mode:"draft",checkContracts:true},storage);
      const dir=storage.owners.get(doc.scope).assets+"/"+doc.slug+"/";
      const capture=await env.provider.capture(structuredClone(remote.capture));
      approvalHistory(storage,doc,info,capture,dir);
    } catch (error) {
      return error instanceof Blocked ? blocked("CHECK_MISMATCH") : unknown("CHECK_UNAVAILABLE");
    }
  }
  if (snapshot) checks.push(...requirements(env,input,plan,"complete",doc.revision,undefined,snapshot));
  const results=plan.stages.filter(s=>!["Group","Retired"].includes(s.status) && delivered(s.status,plan.strategy.delivery));
  if (results.length && (plan.composition.review.stage==="required" || publish))
    return verifiedResult(env,input,doc,plan,results,snapshot,checks);
  return checkEvidence(env,checks);
}

export async function managedAcceptance(env,doc,plan,evidence) {
  const ownership=plan.composition.ownership;
  if (ownership) {
    const owner=await checkOwner(env,ownership);
    if (owner.status!=="READY") return owner;
  }
  const snapshot=await acceptanceSnapshot(env.storage,env.settings,env.provider,doc,evidence);
  const report=snapshot.acceptance;
  if (report.status!=="READY") return report;
  const snap=await env.registry.read(env.project);
  const {state}=snap, basis=state.bases[doc.id];
  if (state.phase!=="active" || (ownership ? !!basis || !!state.legacy[doc.id] :
      !basis || basis.suspended || basis.revision!==doc.revision))
    return {...report,...unknown("BASIS_REQUIRED")};
  if (pending(state,doc.id) || state.assignments.some(a=>a.plan===doc.id))
    return {...report,...blocked("ACTIVE_ASSIGNMENTS")};
  const checks=await reviewBasis(env,{plan:doc.id,evidence},doc,plan,snapshot);
  if (checks.status!=="READY") return {...report,...checks};
  if (ownership) {
    const owner=await checkOwner(env,ownership);
    if (owner.status!=="READY") return {...report,...owner};
  }
  bindChecks(snapshot,checks.digest);
  if ((await env.registry.read(env.project)).digest!==snap.digest) return {...report,...unknown("STALE_SNAPSHOT")};
  env.guard();
  snapshot.guard();
  if (env.api.locate(doc.id).revision!==doc.revision) return {...report,...unknown("INPUT_CHANGED")};
  return report;
}
