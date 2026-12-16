import {digest,intentOf,failure,semanticPlan} from "./hash.mjs";
import {validatePlan,validId,planPaths} from "./document.mjs";
import {outcome,requiredWork} from "./decision/common.mjs";
import {evidenceStatus} from "./decision/clients.mjs";
import {coverage} from "./decision/delivery.mjs";
import {checkWaits,hasExecutionWaits} from "./decision/waits.mjs";

export const actions=Object.freeze(["propose","create","activate","revise","layout","begin","finish","block","resume",
  "claim","release","assign","review","verify","deliver","link","accept","complete","archive","restore","cancel","reopen","retire",
  "revert","rollback","transfer","sync","supersede","follow-up"]);
const reasons=["block","resume","cancel","revise","reopen","retire","revert","rollback","transfer","supersede"];
const open=["active","draft"];
const stableFields=["title","goal","schema","type","workflow","requirements","checks","documents","noDeltaReason","sync"];
const changes=(input)=>Object.fromEntries(stableFields.filter(key=>Object.hasOwn(input,key)).map(k=>[k,input[k]]));
export const creates=action=>["create","propose","follow-up","rollback"].includes(action);
const ok=plan=>({plan,status:"READY",reasons:[]});

function makeUnits(input,previous=[]) {
  return (input.units??input.tasks??[]).map((row,i)=>{
    const u=typeof row==="string"?{title:row}:row;
    const id=u.id??"T-"+String(i+1).padStart(2,"0");
    if(id==="plan") throw Error("INVALID_UNIT");
    const prior=previous.find(p=>p.id===id);
    if(prior?.retired) return structuredClone(prior);
    const {progress,blocked,blockReason,blockedBy,assignment,result,retired,...fields}=u;
    return {kind:"task",criterion:u.title,...fields,id,progress:prior?.progress??"pending",
      ...(prior?.blocked && {blocked:true,blockReason:prior.blockReason,blockedBy:prior.blockedBy})};
  });
}
export function newPlan(input,project,policy) {
  const title=input.title??input.goal;
  return validatePlan({version:5,id:input.id,project,generation:1,status:"draft",layout:input.layout??policy.storage?.layout??"file",
    schema:policy.schema??"lightweight",type:policy.type??"feature",workflow:policy.workflow??"quick",
    title,goal:input.goal??title,requirements:[],checks:[],documents:{},...changes(input),
    ...(input.parts&&{parts:input.parts}),units:makeUnits(input),
    ...(input.action==="follow-up"&&{previous:input.previous}),
    ...(input.action==="rollback"&&{previous:input.previous,rollbackOf:input.rollbackOf})});
}

export function actionFor({action,unit}) {
  if(action==="begin"||action==="finish") return "implement";
  if(action==="resume"&&unit) return "resume";
  if(["claim","assign","release","accept","complete","verify","review","deliver","link","sync"].includes(action)) return action;
  return "write";
}

function transformUnits(before,plan,{kind,from,to,mapping}) {
  const valid=ids=>Array.isArray(ids)&&ids.length&&ids.every(validId)&&new Set(ids).size===ids.length;
  const previous=new Map(before.units.map(row=>[row.id,row]));
  const next=new Map(plan.units.map(row=>[row.id,row]));
  if(!valid(from)||!valid(to)||!mapping||Object.keys(mapping).length!==from.length||
     from.some(id=>!previous.has(id)||previous.get(id).retired||previous.get(id).blocked)||
     to.some(id=>!next.has(id))) return false;
  const mapped=new Set();
  for(const id of from) {
    if(!Object.hasOwn(mapping,id)||!valid(mapping[id])) return false;
    for(const target of mapping[id]) {
      if(!to.includes(target)) return false;
      mapped.add(target);
    }
  }
  if(mapped.size!==to.length) return false;
  if(kind==="convert") return from.length===1 && to.length===1 && from[0]===to[0] &&
    previous.get(from[0]).kind!==next.get(to[0]).kind;
  if(!(kind==="split"&&from.length===1&&to.length>1 || kind==="merge"&&from.length>1&&to.length===1) ||
    to.some(id=>previous.has(id))) return false;
  const remains=plan.units.filter(row=>!from.includes(row.id));
  if(remains.some(row=>from.includes(row.parent)||row.dependsOn?.some(d=>from.includes(d.id??d))) ||
     plan.checks.some(c=>from.includes(c.unit)) || plan.requirements.some(r=>r.units?.some(id=>from.includes(id)))) return false;
  const retired=before.units.filter(row=>from.includes(row.id)||row.retired&&!next.has(row.id));
  plan.units=[...remains,...retired.map(row=>({...row,retired:true,required:false}))];
  return true;
}

// При переносе работы меняется состав обеих ветвей. Исходные флажки
// и назначения не входят в сравнение замысла.
function resetChangedWork(before,plan) {
  const prior=new Map(before.units.map(u=>[u.id,u]));
  const next=new Map(plan.units.map(u=>[u.id,u]));
  const parents=new Set();
  const revision=u=>digest(semanticPlan({units:[u]}));
  for(const row of plan.units) {
    const old=prior.get(row.id);
    if(old && revision(old)===revision(row)) continue;
    if(!row.retired) row.progress="pending";
    if(old?.parent) parents.add(old.parent);
    if(row.parent) parents.add(row.parent);
  }
  for(const id of parents) {
    const row=next.get(id);
    if(row && !row.retired && row.progress==="done") row.progress="pending";
    if(row?.parent) parents.add(row.parent);
  }
}

export function reversionDecision(ctx,reference) {
  if(typeof reference!=="string"||!reference.trim()) return failure("REVERT_REFERENCE");
  const {plan,facts}=ctx;
  if(plan.status!=="completed"||plan.history?.some(r=>r.action==="revert"&&r.generation===plan.generation))
    return failure("INVALID_TRANSITION");
  const matches=Array.isArray(facts.reversions)?facts.reversions.filter(r=>r?.reference===reference):[];
  if(matches.length!==1) return failure("REVERSION_REQUIRED",matches.length?"BLOCKED":"UNKNOWN");
  const [proof]=matches;
  const verdict=evidenceStatus(ctx,"reversion",proof);
  if(verdict.status!=="READY") return verdict;
  if(!proof.source||proof.generation!==plan.generation||proof.verified!==true) return failure("REVERSION_UNVERIFIED");
  return verdict;
}

export function advance(before,input,actor,policy) {
  const {action,reason,unit,operationId}=input;
  const plan=structuredClone(before);
  const target=plan.units.find(u=>u.id===unit);
  if(!actions.includes(action)) return failure("INVALID_ACTION");
  if(reasons.includes(action) && !reason?.trim()) return failure("REASON_REQUIRED");
  if(unit!==undefined && !target) return failure("UNKNOWN_UNIT");
  if(unit!==undefined && !["begin","finish","claim","assign","release","review","block","resume","retire","deliver","link","verify","accept"].includes(action))
    return failure("UNEXPECTED_UNIT");
  const invalid=()=>failure("INVALID_TRANSITION");
  if(creates(action)) {
    if(action==="rollback" && !plan.rollbackOf) return failure("ROLLBACK_SCOPE");
    if(action==="follow-up"&&!input.previous) return failure("PREVIOUS_PLAN_REQUIRED");
    plan.status=action==="create"?"active":"draft";
  } else if(action==="archive" && ["completed","cancelled"].includes(plan.status)) {
    plan.archivedStatus=plan.status;
    plan.status="archived";
  } else if(action==="restore" && plan.status==="archived" && ["completed","cancelled"].includes(plan.archivedStatus)) {
    const closed=plan.history?.findLast(row=>row.generation===plan.generation&&
      ["complete","cancel","supersede"].includes(row.action));
    if(closed && (closed.action==="complete")!==(plan.archivedStatus==="completed")) return failure("ARCHIVE_STATUS");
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
    if(!patch || Object.keys(patch).some(k=>![...stableFields,"units","transform"].includes(k))) return failure("INVALID_REVISION");
    Object.assign(plan,changes(patch));
    if(patch.transform&&!patch.units) return failure("INVALID_TRANSFORM");
    if(patch.units) {
      plan.units=makeUnits(patch,before.units);
      if(patch.transform&&!transformUnits(before,plan,patch.transform)) return failure("INVALID_TRANSFORM");
      if(before.units.some(u=>!plan.units.some(n=>n.id===u.id))) return failure("RETIRE_REQUIRED");
      for(const row of plan.units) {
        const old=before.units.find(u=>u.id===row.id);
        if(old && old.kind!==row.kind && !(patch.transform?.kind==="convert" && patch.transform.from.includes(row.id)))
          return failure("TRANSFORM_REQUIRED");
      }
      resetChangedWork(before,plan);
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
    if(plan.units.some(u=>!u.retired && (u.parent===unit || u.dependsOn?.some(d=>(d.id??d)===unit)))) return failure("UNIT_IN_USE");
    target.retired=true;target.required=false;
    resetChangedWork(before,plan);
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
    if(action==="finish" && target.kind==="stage") {
      const {required,emptyGroups}=requiredWork(plan,unit);
      if(emptyGroups.length || required.some(u=>u.id!==unit && u.progress!=="done")) return failure("CHILDREN_PENDING");
    }
    target.progress=action==="finish"?"done":"in_progress";
  } else if(action==="complete") plan.status="completed";
  else if(!["verify","deliver","link","accept","claim","assign","sync"].includes(action)) return invalid();
  validatePlan(plan);
  if(["create","activate","revise"].includes(action)) {
    const retired=new Set(plan.units.filter(u=>u.retired).map(u=>u.id));
    if(plan.units.some(u=>!u.retired && (retired.has(u.parent) || u.dependsOn?.some(d=>retired.has(d.id??d)))))
      return failure("UNIT_RETIRED");
  }
  if(plan.rollbackOf && (!plan.units.some(u=>!u.retired&&u.required!==false&&u.kind!=="group") ||
      !plan.checks.some(c=>c.required!==false))) return failure("ROLLBACK_SCOPE");
  const rule=policy.delivery;
  const delivery=rule && rule.required!==false && rule.strategy!=="none";
  if(["create","activate","revise","retire"].includes(action) && (delivery || hasExecutionWaits(plan,policy))) {
    const ctx={action,actor,plan,policy};
    const out=outcome(ctx);
    if(delivery) coverage(ctx,rule,out);
    else checkWaits(ctx,out);
    if(out.reasons.length) return out.finish();
  }
  if(!["layout","claim","release","assign","verify","sync"].includes(action)) {
    const entry={action,operationId,unit,reason,actor:actor.id,generation:plan.generation,revision:intentOf(plan),
      reference:input.reference,replacement:input.replacement,decision:input.decision,
      ...(action==="revise"&&input.change.transform&&{transform:input.change.transform}),
      ...(action==="link"&&{source:input.source,externalId:input.externalId,target:input.target}),
      ...(["review","accept"].includes(action)&&{type:input.type,subject:input.subject,supersedes:input.supersedes})};
    plan.history=[...(before.history??[]),entry];
  }
  return ok(plan);
}

// Условия вычисляются только при явной операции. Время закрытия берём
// из подтверждённой операции, а не из даты изменения Markdown.
export function archiveSelection(plans,{action,when="manual",ageDays},now) {
  const used=new Map();
  const archiveOf=plan=>plan?.history?.findLast(event=>event.action==="archive");
  const returning=new Set(plans.map(({id,ctx})=>digest([archiveOf(ctx?.plan)?.operationId,id])));
  const result=plans.map(({ctx,prepared,closedAt,id,conflicts=[]})=>{
    if(prepared.status) return {id,status:prepared.status,reasons:prepared.reasons};
    const {plan,source,workspace,facts}=ctx;
    const reasons=[];
    const block=code=>reasons.push({code,status:"BLOCKED",message:code});
    const add=decision=>{
      if(decision&&decision.status!=="READY")
        reasons.push(...decision.reasons.map(reason=>({status:decision.status,...reason})));
    };
    const incoming=workspace?.incoming??[];
    const rules=[],dependencies=[...(workspace?.basis??[]),...incoming];
    if(action==="archive") {
      add(workspace);
      if(workspace?.incomingUnavailable||facts.openDependencies!==undefined&&!Array.isArray(facts.openDependencies))
        add(failure("ARCHIVE_DEPENDENCY","UNKNOWN"));
      if(facts.openDependencies?.length || incoming.some(d=>["draft","active","blocked"].includes(d.status)))
        block("ARCHIVE_DEPENDENCY");
      if(incoming.some(d=>!["completed","cancelled","archived","draft","active","blocked"].includes(d.status)))
        add(failure("ARCHIVE_DEPENDENCY","UNKNOWN"));
      if(when==="age") {
        if(!Number.isSafeInteger(ageDays)||ageDays<0) block("ARCHIVE_AGE");
        else if(!Number.isFinite(Date.parse(closedAt))) add(failure("ARCHIVE_TIME","UNKNOWN"));
        else if(Date.parse(now)-Date.parse(closedAt)<ageDays*86400000) block("ARCHIVE_EARLY");
      } else if(when==="after-close"&&!closedAt) {
        add(failure("ARCHIVE_TIME","UNKNOWN"));
      } else if(when==="release") {
        add(evidenceStatus({...ctx,now},"release",facts.release));
      } else if(!["manual","after-close"].includes(when)) block("ARCHIVE_CONDITION");
      for(const delta of plan.requirements) if(!delta.retired) {
        add(ctx.syncIssues.get(delta.id));
        for(const area of new Set([delta.area,delta.toArea??delta.area])) {
          const key={source:delta.source,area,rule:delta.rule};
          const hash=digest(key);
          const entries=used.get(hash)??new Set();
          entries.add(id);
          used.set(hash,entries);
          rules.push(key);
        }
      }
    }
    if(action==="restore"&&archiveOf(plan)?.restoreWith?.some(key=>!returning.has(key)))
      block("RESTORE_LINKED_PLANS");
    if(conflicts.length) block("ARCHIVE_CONFLICT");
    const from=source.main;
    const [file,directory]=planPaths(id,action==="archive");
    const to=plan.layout==="directory"?directory:file;
    const paths=Object.keys(source.files).map(path=>({from:path,to:to.slice(0,to.lastIndexOf("/")+1)+
      path.slice(from.lastIndexOf("/")+1)}));
    return {id,from,to,paths,when,closedAt,conflicts,rules,dependencies,reasons};
  });
  for(const row of result) {
    if(row.status) continue;
    row.shared=row.rules.filter(key=>used.get(digest(key)).size>1);
    if(row.shared.length) row.reasons.push({code:"ARCHIVE_SHARED_RULE",status:"BLOCKED",message:"ARCHIVE_SHARED_RULE"});
    row.status=row.reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":row.reasons.length?"UNKNOWN":"READY";
  }
  return result;
}
