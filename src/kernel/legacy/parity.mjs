import {digest,failure} from "../hash.mjs";
import {savedPlans} from "../store.mjs";
import {readJournal} from "./journal.mjs";

const ok={version:1,status:"READY",reasons:[]};
async function observed(fn,scope) {
  try {
    const result=await fn(scope);
    return ["READY","UNKNOWN","BLOCKED"].includes(result?.status)?result.status:"UNKNOWN";
  } catch {return "UNKNOWN";}
}

// Сравнение не вызывает запись и не интерпретирует неизвестность как равенство.
export async function compareAdmissions({inventory,candidate,subjects,legacy,core}) {
  const differences=[],checks=[];
  for(const subject of subjects) {
    const scope={inventory,candidate,subject};
    const before=await observed(legacy,structuredClone(scope));
    const after=await observed(core,structuredClone(scope));
    const row={...subject,before,after};
    checks.push(row);
    if(before!==after || before==="UNKNOWN") differences.push(row);
  }
  const known=differences.some(d=>d.before!=="UNKNOWN" && d.after!=="UNKNOWN" || d.after==="READY");
  const unknown=!subjects.length || differences.some(d=>d.before==="UNKNOWN" || d.after==="UNKNOWN");
  const result=known?failure("ADMISSION_CHANGED"):unknown?failure("ADMISSION_UNPROVEN","UNKNOWN"):ok;
  if(known && unknown) result.reasons.push({code:"ADMISSION_UNPROVEN",message:"ADMISSION_UNPROVEN",status:"UNKNOWN"});
  return {...result,differences,checks};
}

export function originalConstraints(plans) {
  return Object.fromEntries(plans.map(({id,legacy,coordination,delivery,units})=>[id,{
    rule:digest({legacy,coordination,delivery}),
    blocked:units.filter(u=>u.blocked && !u.retired).map(u=>u.id)
  }]));
}

export function verifyConstraints(root,plan) {
  const prior=readJournal(root)?.constraints?.[plan.id];
  if(!prior) return failure("LEGACY_CONSTRAINTS_UNAVAILABLE","UNKNOWN");
  const {legacy,coordination,delivery}=plan;
  if(prior.rule!==digest({legacy,coordination,delivery}) || legacy.draftsOnly && plan.status!=="draft")
    return failure("LEGACY_CONSTRAINTS_CHANGED");
  const resumed=prior.blocked.filter(id=>!plan.units.some(u=>u.id===id && u.blocked));
  const revised=legacy.status==="verifying" && (!plan.executionRestricted || plan.phase!=="verifying");
  if(revised || resumed.length) {
    const saved=savedPlans(root,plan);
    if(revised && !saved.some(p=>p.history?.at(-1)?.action==="revise" && !p.executionRestricted && p.phase!=="verifying"))
      return failure("EXECUTION_RESTRICTED");
    for(const id of resumed) if(!saved.some(p=>p.history?.at(-1)?.action==="resume" && p.history.at(-1).unit===id))
      return failure("UNIT_BLOCKED");
  }
}

// Тот же расчёт нужен после внешнего ожидания и при восстановлении
// незавершённой операции по журналу.
export function effectivePolicy(policy,plan) {
  if(!plan.legacy) return policy;
  const overrides=Object.fromEntries(Object.entries(policy.delivery??{}).filter(([,value])=>value!==undefined));
  for(const key of ["strategy","provider","method","target","stageTarget","epic","epicMerge","integrationRequired","enterpriseGitlab"]) {
    if(Object.hasOwn(overrides,key) && overrides[key]!==plan.delivery?.[key])
      throw Error("LEGACY_DELIVERY_CHANGED");
  }
  if(plan.delivery.workflow?.requireSuccessfulCI && overrides.workflow!==undefined &&
    overrides.workflow?.requireSuccessfulCI!==true) throw Error("LEGACY_DELIVERY_CHANGED");
  for(const key of ["mode","identity","registry","exclusivity"]) {
    if(policy.coordination?.[key]!==undefined && plan.coordination?.[key]!==undefined &&
      policy.coordination[key]!==plan.coordination[key]) throw Error("LEGACY_COORDINATION_CHANGED");
  }
  return {...policy,delivery:{...plan.delivery,...overrides,required:true,distinctPerStage:true},
    coordination:{...policy.coordination,...plan.coordination}};
}

export function inheritedRestriction(plan,action,unit,actor) {
  if(!plan.legacy) return;
  if(plan.legacy.draftsOnly && !["status","layout","revise"].includes(action)) return failure("DRAFTS_ONLY");
  if(["begin","finish","assign","claim","implement"].includes(action) &&
    (plan.executionRestricted || plan.phase==="verifying")) return failure("EXECUTION_RESTRICTED");
  if(["begin","finish","implement"].includes(action) && plan.units.some(u=>u.id===unit && u.blocked))
    return failure("UNIT_BLOCKED");
  if(action==="status") return;
  if(plan.coordination.mode==="single-owner") {
    if(actor?.source!=="gitlab" || !actor.authorized) return failure("IDENTITY_REQUIRED","UNKNOWN");
    if(String(plan.coordination.owner)!==actor.id || actor.kind==="agent") return failure("NOT_OWNER");
  }
  if(action==="claim" && plan.coordination.mode==="planned" && plan.coordination.planned?.[unit]!==actor?.id)
    return failure("NOT_PLANNED_OWNER");
  if(plan.legacy.seriesHistoryOnly && ["accept","complete","deliver"].includes(action))
    return failure("SERIES_HISTORY_ONLY");
}

// Инварианты относятся и к результату перехода. Обычная запись не снимает
// ограничение проверки и не возобновляет заблокированный этап.
export function checkTransition(before,plan,input) {
  if(!before.legacy) return;
  if(before.legacy.draftsOnly && plan.status!=="draft") return failure("DRAFTS_ONLY");
  if(before.executionRestricted && !(input.action==="revise" && input.returnToWork && input.reason?.trim()) &&
    (!plan.executionRestricted || plan.phase!=="verifying")) return failure("EXECUTION_RESTRICTED");
  for(const item of before.units) if(item.blocked && !(input.action==="resume" && input.unit===item.id) &&
    !plan.units.find(u=>u.id===item.id)?.blocked) return failure("UNIT_BLOCKED");
}
