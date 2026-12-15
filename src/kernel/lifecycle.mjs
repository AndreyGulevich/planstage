import {digest,intentOf,failure} from "./hash.mjs";
import {validatePlan} from "./document.mjs";

export const actions=Object.freeze(["propose","create","activate","revise","layout","begin","finish","block","resume",
  "claim","release","assign","review","verify","deliver","accept","complete","archive","restore","cancel","reopen","retire",
  "revert","transfer","sync","supersede","follow-up"]);
const reasons=["block","resume","cancel","revise","reopen","retire","revert","transfer","supersede"];
const open=["active","draft"];
const stableFields=["title","goal","schema","type","workflow","requirements","checks","documents","noDeltaReason","sync"];
const changes=(input)=>Object.fromEntries(stableFields.filter(key=>Object.hasOwn(input,key)).map(k=>[k,input[k]]));
export const creates=action=>["create","propose","follow-up"].includes(action);
const ok=plan=>({plan,status:"READY",reasons:[]});

function makeUnits(input,previous=[]) {
  return (input.units??input.tasks??[]).map((row,i)=>{
    const u=typeof row==="string"?{title:row}:row;
    const id=u.id??"T-"+String(i+1).padStart(2,"0");
    const prior=previous.find(p=>p.id===id);
    const {progress,blocked,blockReason,blockedBy,assignment,result,retired,...fields}=u;
    return {kind:"task",criterion:u.title,...fields,id,progress:prior?.progress??"pending",
      ...(prior?.blocked && {blocked:true,blockReason:prior.blockReason,blockedBy:prior.blockedBy}),
      ...(prior?.retired && {retired:true})};
  });
}
export function newPlan(input,project,policy) {
  const title=input.title??input.goal;
  return validatePlan({version:5,id:input.id,project,generation:1,status:"draft",layout:input.layout??policy.storage?.layout??"file",
    schema:policy.schema??"lightweight",type:policy.type??"feature",workflow:policy.workflow??"quick",
    title,goal:input.goal??title,requirements:[],checks:[],documents:{},...changes(input),
    ...(input.parts&&{parts:input.parts}),units:makeUnits(input),
    ...(input.action==="follow-up"&&{previous:input.previous})});
}

export function actionFor({action,unit}) {
  if(action==="begin"||action==="finish") return "implement";
  if(action==="resume"&&unit) return "resume";
  if(["claim","assign","release","accept","complete","verify","review","deliver"].includes(action)) return action;
  return "write";
}

export function advance(before,input,actor) {
  const {action,reason,unit,operationId}=input;
  const plan=structuredClone(before);
  const target=plan.units.find(u=>u.id===unit);
  if(!actions.includes(action)) return failure("INVALID_ACTION");
  if(reasons.includes(action) && !reason?.trim()) return failure("REASON_REQUIRED");
  if(unit!==undefined && !target) return failure("UNKNOWN_UNIT");
  if(unit!==undefined && !["begin","finish","claim","assign","release","review","block","resume","retire","deliver","verify","accept"].includes(action))
    return failure("UNEXPECTED_UNIT");
  const invalid=()=>failure("INVALID_TRANSITION");
  if(creates(action)) {
    if(action==="follow-up"&&!input.previous) return failure("PREVIOUS_PLAN_REQUIRED");
    plan.status=action==="create"?"active":"draft";
  } else if(action==="archive" && ["completed","cancelled"].includes(plan.status)) {
    plan.archivedStatus=plan.status;
    plan.status="archived";
  } else if(action==="restore" && plan.status==="archived" && ["completed","cancelled"].includes(plan.archivedStatus)) {
    plan.status=plan.archivedStatus;
    delete plan.archivedStatus;
  } else if(action==="reopen" && plan.status==="completed") {
    plan.status="draft";
    plan.generation++;
    for(const u of plan.units) if(!u.retired) u.progress="pending";
    delete plan.acceptanceRecord;
  } else if(action==="revert" && plan.status==="completed") {
    if(!input.reference) return failure("REVERT_REFERENCE");
  } else if(action==="resume" && !target && plan.status==="blocked") {
    plan.status="active";
    delete plan.blockReason;
  } else if(action==="layout") {
    if(!["file","directory"].includes(input.layout)) return invalid();
    plan.layout=input.layout;
    if(input.parts) plan.parts=input.parts;
  } else if(action==="release") {
    if(!target) return invalid();
  } else if(!open.includes(plan.status)) return invalid();
  else if(action==="activate" && plan.status==="draft") plan.status="active";
  else if(action==="revise") {
    const patch=input.change;
    if(!patch || Object.keys(patch).some(k=>![...stableFields,"units"].includes(k))) return failure("INVALID_REVISION");
    Object.assign(plan,changes(patch));
    if(patch.units) {
      plan.units=makeUnits(patch,before.units);
      if(before.units.some(u=>!plan.units.some(n=>n.id===u.id))) return failure("RETIRE_REQUIRED");
      for(const row of plan.units) {
        const old=before.units.find(u=>u.id===row.id);
        if(old && digest(old)!==digest(row)) row.progress="pending";
      }
    }
    if(input.returnToWork) {
      if(plan.phase!=="verifying") return invalid();
      delete plan.phase;
      delete plan.executionRestricted;
    }
  } else if(action==="cancel"||action==="supersede") {
    if(action==="supersede"&&(!input.replacement||input.replacement===plan.id)) return invalid();
    plan.status="cancelled";
  } else if(action==="retire" && target) {
    if(plan.units.some(u=>u.parent===unit || u.dependsOn?.some(d=>(d.id??d)===unit))) return failure("UNIT_IN_USE");
    target.retired=true;target.required=false;
  } else if(action==="review"||action==="transfer") {
    if(action==="transfer" && !input.owner) return failure("OWNER_REQUIRED");
  } else if(plan.status!=="active") return invalid();
  else if(action==="block") {
    if(target) {
      if(target.kind!=="stage" || target.blocked || target.progress==="done") return invalid();
      Object.assign(target,{blocked:true,blockReason:reason,blockedBy:actor.id});
    } else {plan.status="blocked";plan.blockReason=reason;}
  } else if(action==="resume" && target?.blocked) {
    delete target.blocked;delete target.blockReason;delete target.blockedBy;
  } else if(action==="begin"||action==="finish") {
    if(!target||target.retired||target.kind==="group"||target.progress==="done") return invalid();
    if(action==="finish" && plan.units.some(u=>u.parent===unit && !u.retired && u.required!==false && u.progress!=="done"))
      return failure("CHILDREN_PENDING");
    target.progress=action==="finish"?"done":"in_progress";
  } else if(action==="complete") plan.status="completed";
  else if(!["verify","deliver","accept","claim","assign","sync"].includes(action)) return invalid();
  validatePlan(plan);
  if(!["layout","claim","release","assign","verify","sync"].includes(action)) {
    const entry={action,operationId,unit,reason,actor:actor.id,generation:plan.generation,revision:intentOf(plan),
      reference:input.reference,replacement:input.replacement,decision:input.decision};
    plan.history=[...(before.history??[]),entry];
  }
  return ok(plan);
}
