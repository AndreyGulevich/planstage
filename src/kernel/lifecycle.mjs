import {digest,intentOf,failure,semanticPlan} from "./hash.mjs";
import {validatePlan,validId,planPaths} from "./document.mjs";
import {outcome,requiredWork,scopeIds} from "./decision/common.mjs";
import {evidenceStatus} from "./decision/clients.mjs";
import {coverage,deliveryParts} from "./decision/delivery.mjs";
import {successors,verificationKeys} from "./recovery.mjs";
import {measureSize} from "./settings.mjs";
import {checkWaits,hasExecutionWaits,buildWaits,compareSplitWaits} from "./decision/waits.mjs";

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
// Ожидаемые случаи из OpenSpec. Проверки фактических наблюдений пользуются
// теми же парами, но при согласовании никаких фактов выполнения ещё нет.
export function expectedScenarios(graph,deltas,checks) {
  const cases=[],bindings=new Map();
  for(const delta of deltas) {
    const row=graph.requirements?.find(r=>r.id===delta.id);
    if(!row?.units?.length || !row.checks?.length ||
      !row.units.every(id=>graph.units.some(u=>u.id===id && u.kind!=="group")) ||
      !row.checks.every(id=>graph.checks?.some(c=>c.id===id)))
      return failure("DELTA_COVERAGE","BLOCKED",delta.id);
    for(const id of row.checks) {
      if(!bindings.has(id)) bindings.set(id,[]);
      bindings.get(id).push(delta);
    }
    const absence=delta.operation==="REMOVED" && !delta.move;
    for(const {name} of absence?delta.baseScenarios:delta.scenarios)
      cases.push({delta:row.id,scenario:name,checks:[],...(absence && {absence:true})});
  }
  for(const check of checks) {
    const bound=bindings.get(check.id)??[];
    const applicable=cases.filter(pair=>{
      if(!bound.some(d=>d.id===pair.delta)) return false;
      const row=graph.requirements.find(d=>d.id===pair.delta);
      return !pair.absence || row.absenceCheck===check.id;
    });
    const covered=new Set();
    if(!check.scenarios?.length) {
      for(const row of applicable) if(graph.requirements.find(d=>d.id===row.delta).checks.length===1)
        covered.add(row);
    }
    for(const ref of check.scenarios??[]) {
      if(!bound.length && typeof ref==="string") continue;
      const matches=applicable.filter(row=>typeof ref==="string"?row.scenario===ref:
        row.delta===ref.delta && row.scenario===ref.scenario);
      if(matches.length!==1) return failure("SCENARIO_REFERENCE","BLOCKED",check.id+" "+JSON.stringify(ref));
      covered.add(matches[0]);
    }
    for(const pair of covered) {
      const row=graph.requirements.find(d=>d.id===pair.delta);
      if(check.unit && !row.units.some(id=>scopeIds(graph,id).has(check.unit)))
        return failure("CHECK_UNREACHABLE","BLOCKED",check.id);
      if(check.required) pair.checks.push(check.id);
    }
  }
  const missing=cases.filter(row=>!row.checks.length);
  if(missing.length) return failure("SCENARIO_COVERAGE","BLOCKED",JSON.stringify(missing));
  return {status:"READY",value:cases};
}

// Способ получения доказательств должен существовать до начала работы.
// Проверка самих свидетельств на фактической вершине выполняется отдельно.
function deliveryCapabilities(rule,parts,capabilities) {
  const headRequired=rule.exactHead || rule.workflow?.requireSuccessfulCI || rule.jobs?.length;
  // Без дополнительных требований Git можно проверить на месте. Если клиент
  // передал сведения, учитываем и запрет, и недоступность обязательной цели.
  if(!headRequired && (rule.provider==="manual" || capabilities===undefined)) return;
  if(headRequired && (!rule.target || parts.some(part=>!part.targets.length)))
    return failure("DELIVERY_CAPABILITY","BLOCKED","Укажите цель поставки для проверки вершины или заданий CI.");
  const reasons=[];
  const need=(target,kind,value)=>{
    if(value===true) return;
    const prefix=value===false?"Невозможно подтвердить":"Нет сведений, можно ли подтвердить";
    reasons.push({code:"DELIVERY_CAPABILITY",target,status:value===false?"BLOCKED":"UNKNOWN",
      message:prefix+" "+kind+" на новой вершине "+target+", в том числе после публикации архива."});
  };
  for(const target of new Set(parts.flatMap(part=>part.targets))) {
    const route=capabilities?.[target];
    need(target,"сохранность результата",route?.preservation);
    if(rule.workflow?.requireSuccessfulCI) need(target,"все задания CI",route?.allJobs);
    for(const job of rule.jobs??[]) need(target,"задание CI «"+job+"»",route?.jobs?.[job]);
  }
  if(reasons.length) return {status:reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":"UNKNOWN",reasons};
}

// Предпросмотр графа исполнения и фиксация события используют один номер.
export function revisionAfter(stamp,action,intent) {
  const changed=action==="revise" || action==="activate" && intent!==undefined && intent!==stamp.intent;
  return changed?stamp.revision+1:stamp.revision;
}

export function revisionReadiness(candidate) {
  const {graph,stamp,effective,facts,links,deltas}=candidate;
  const plan={...graph,...stamp,workspacePlans:facts.workspacePlans,contracts:facts.contracts};
  if(!graph.units.some(u=>u.kind==="stage") || !candidate.tasks.length) return failure("STAGE_REQUIRED");
  if(requiredWork(graph).emptyGroups.length) return failure("GROUP_EMPTY");
  const warnings=[];
  for(const u of graph.units) {
    if(u.kind==="task" && graph.units.some(child=>child.parent===u.id)) return failure("TASK_PARENT");
    const size=facts.sizes?.[u.id];
    const result=measureSize(effective,u.kind,size?.actual,size?.allowed);
    if(result.status!=="READY") return result;
    for(const code of result.value.warnings) warnings.push({code,unit:u.id});
  }
  const routes=buildWaits(plan,links,revisionAfter(stamp,candidate.action,candidate.intent));
  if(routes.status!=="READY") return routes;
  const incoming=routes.value.edges.filter(edge=>edge.condition==="delivered" &&
    ["project","store","generation","id"].every(key=>edge.to.key[key]===stamp[key])).map(edge=>edge.to.id);
  const parts=deliveryParts(plan,"plan",incoming);
  if(parts.status!=="READY") return parts;
  if(!candidate.editing) {
    const unavailable=deliveryCapabilities(graph.settings.delivery,parts.value,facts.deliveryCapabilities);
    if(unavailable) return unavailable;
  }
  const expected=expectedScenarios(graph,deltas,effective.obligations.checks);
  if(expected.status!=="READY") return expected;
  return {status:"READY",value:{waits:routes.value,parts:parts.value,warnings,coverage:expected.value}};
}

function resultRules(plan,id) {
  const {review={}}=plan.graph.settings;
  return [...review.rules??[],...(review.groups??[]).flatMap(g=>g.rules)].filter(r=>
    r.required!==false && (!r.subject || r.subject.kind==="plan" || r.subject.id===id) &&
    (r.type==="code" || r.actions?.some(a=>["accept","complete"].includes(a))));
}

// Исключение не создаёт преемника и не является фиктивным завершением.
// Проверяем и прежних потребителей, даже если новое предложение уже
// удалило все их ссылки на этот пункт.
export function excludedDependency(plan,id,excluded) {
  const {graph,stamp}=plan;
  return graph.units.some(u=>!Object.hasOwn(excluded,u.id) &&
      (u.parent===id || u.dependsOn?.some(d=>(d.id??d)===id))) ||
    graph.requirements?.some(d=>d.units?.includes(id)) ||
    graph.preparation?.questions?.some(q=>q.units?.includes(id)) ||
    plan.effective.obligations.checks.some(c=>c.required && c.unit===id) ||
    plan.links?.some(link=>link.type==="depends-on" && link.to.id===id &&
      ["id","generation","project","store"].every(k=>stamp[k]===link.to.key[k]));
}

export function revisionHistory(current,candidate,scope) {
  const {mapping,graph}=candidate;
  const old=new Set(current.tasks.map(t=>t.unitId)),next=new Set(candidate.tasks.map(t=>t.unitId));
  const sources=new Map(),history=[],exclusions=[];
  const excluded=candidate.exclusions??{};
  for(const [id,reason] of Object.entries(excluded)) {
    const unit=current.graph.units.find(u=>u.id===id);
    if(current.status!=="active" || !old.has(id) || unit?.required!==false || graph.units.some(u=>u.id===id) ||
      Object.hasOwn(mapping,id) || typeof reason!=="string" || !reason.trim())
      return failure("EXCLUSION_INVALID","BLOCKED",id);
    if(excludedDependency(current,id,excluded) || excludedDependency(candidate,id,excluded))
      return failure("EXCLUSION_DEPENDENCY","BLOCKED",id);
    exclusions.push({from:id,reason,before:unit.paths??[],criterion:unit.criterion,
      fromRevision:current.stamp.revision,toRevision:current.stamp.revision+1});
  }
  if(current.status==="active") {
    for(const id of old) if(!next.has(id) && !Object.hasOwn(mapping,id) && !Object.hasOwn(excluded,id))
      return failure("REVISION_MAP","BLOCKED",id);
    for(const [id,targets] of Object.entries(mapping)) {
      if(!old.has(id) || !Array.isArray(targets) || !targets.length || new Set(targets).size!==targets.length ||
        next.has(id) && !targets.includes(id)) return failure("REVISION_MAP","BLOCKED",id);
      const from=current.graph.units.find(u=>u.id===id);
      const parts=targets.map(target=>graph.units.find(u=>u.id===target));
      if(targets.some(t=>!next.has(t)) || from.required!==false && parts.every(p=>p.required===false) ||
        from.paths?.some(path=>!parts.some(part=>part.paths?.includes(path))))
        return failure("REVISION_COVERAGE","BLOCKED",id);
      for(const part of parts) {
        if(!sources.has(part.id)) sources.set(part.id,[]);
        sources.get(part.id).push(id);
        const rules=resultRules(candidate,part.id);
        for(const rule of resultRules(current,id)) {
          if(!rule.independent) continue;
          const sources=rule.sources??[rule.source];
          if(!rules.some(r=>r.independent && r.type===rule.type && (r.quorum??1)>=(rule.quorum??1) &&
            (r.sources??[r.source]).every(source=>sources.includes(source)) &&
            (!r.actions || (rule.actions??["accept","complete"]).every(a=>r.actions.includes(a)))))
            return failure("SPLIT_REVIEW","BLOCKED",part.id);
        }
        history.push({from:id,to:part.id,fromRevision:current.stamp.revision,toRevision:current.stamp.revision+1,
          before:from.paths??[],after:part.paths??[],criterion:from.criterion,nextCriterion:part.criterion});
      }
      for(const row of current.graph.requirements??[]) if(row.units.includes(id) &&
        !targets.every(target=>graph.requirements?.some(r=>r.id===row.id && r.units.includes(target))))
        return failure("REVISION_COVERAGE","BLOCKED",row.id);
      for(const c of current.effective.obligations.checks) if(c.unit===id && c.required &&
        !targets.every(target=>candidate.effective.obligations.checks.some(r=>r.required && r.type===c.type &&
          (!r.unit || scopeIds(graph,target).has(r.unit))))) return failure("REVISION_COVERAGE","BLOCKED",c.id);
    }
    if(history.length) {
      const merge=[...sources.values()].some(list=>list.length>1);
      const checked=merge?compareSplitWaits(graph,current.graph,Object.fromEntries(sources)):
        compareSplitWaits(current.graph,graph,mapping);
      if(checked.status!=="READY") return checked;
    }
  }
  const touched=new Set(scope.subjects);
  const units=new Set(history.flatMap(row=>[row.from,row.to])),checks=new Set(),delivery=new Set();
  for(const plan of [current,candidate]) {
    for(const u of plan.graph.units) if(touched.has(u.kind+":"+u.id)) units.add(u.id);
    for(const c of plan.effective.obligations.checks) if(!c.unit || units.has(c.unit) || touched.has("check:"+c.id)) checks.add(c.id);
    for(const part of plan.parts??[]) if(part.results.some(id=>units.has(id))) delivery.add(part.id);
  }
  return {status:"READY",value:{history,exclusions,invalidated:{units:[...units],checks:[...checks],delivery:[...delivery],
    reviews:scope.subjects}}};
}

import {holdsLease} from "./decision/authority.mjs";
import {waitKey} from "./decision/links.mjs";
import {beganWork} from "./events.mjs";
import {unitResult,compositeProgress} from "./decision/axes.mjs";
import {finishSizes,workAdmission} from "./decision/execution.mjs";

export function idleScope(plan,lease,facts,except) {
  const contains=id=>lease.scope.members.includes(id);
  return !plan.verifications?.some(row=>row.leases.includes(lease.leaseId)) &&
    !plan.attempts.some(row=>row.id!==except && row.lease?.leaseId===lease.leaseId) &&
    !facts?.checking?.some(contains) && !facts?.working?.some(id=>contains(id) && id!==plan.unit);
}

// Решение для проверенного активного снимка. Никаких записей или запуска
// проверок. Применяется повторно под защитой источника состояния.
export function finishDecision(plan,events,entries,facts,sizes,idle) {
  const {unit,identity,stamp}=plan;
  const task=plan.tasks.find(t=>t.unitId===unit);
  if(!task) return failure("TASK_BINDING");
  const lease=entries.find(e=>waitKey(e.expected)===waitKey(stamp) &&
    e.scope.members.includes(unit) && holdsLease(e,identity));
  if(plan.coordination && !lease) return failure("LEASE_REQUIRED");
  const fence=lease&&{...identity,leaseId:lease.leaseId,leaseGeneration:lease.leaseGeneration};
  const attempts=plan.attempts.filter(a=>waitKey(a.expected)===waitKey(stamp) &&
    (successors(a,plan)?.includes(unit)??true));
  const paths=plan.units.find(row=>row.id===unit)?.paths;
  const scope={members:[unit],paths,pathsComplete:Boolean(paths?.length)};
  if(attempts.some(a=>a.operations?.length) || verificationKeys(plan,scope).length) return failure("WORK_IN_PROGRESS");
  const current=attempts.findLast(a=>a.unit===unit && beganWork(events,stamp,unit,identity,fence,a.id));
  if(lease && !current) return failure("BEGIN_REQUIRED");
  if(!lease && attempts.length && !current) return failure("ATTEMPT_REVIEW","UNKNOWN");
  return assessFinish(plan,facts,sizes,idle,current,lease);
}

// Допуск и доказательства нужны и при сверке. Автор начала в этом
// случае уже зафиксирован в журнале, права преемника проверены отдельно.
export function assessFinish(plan,facts,sizes,idle,current,lease) {
  const {unit}=plan;
  const item=plan.units.find(row=>row.id===unit);
  const lineage=[];
  for(let row=item;row;row=plan.units.find(u=>u.id===row.parent)) lineage.push(row);
  const fence=lease && {actor:lease.actor,session:lease.session,workspace:lease.workspace,
    leaseId:lease.leaseId,leaseGeneration:lease.leaseGeneration};
  const size=finishSizes(plan.effective,lineage,sizes);
  if(size.status!=="READY") return size;
  const allowed=workAdmission({...plan,facts:{...plan.facts,sizes}},item);
  if(allowed.status!=="READY") return allowed;
  const criteria=unitResult(plan,unit,facts);
  if(criteria.status!=="READY") return criteria;
  if(facts?.checking?.includes(unit)) return failure("CHECK_RUNNING","UNKNOWN");
  const progress={...plan.progress,[unit]:"done"};
  // До этой точки зависимости проверяются по исходному локальному
  // списку. Совмещение флажков влияет только на итоговый пересчёт.
  const result=compositeProgress({...plan,stale:plan.facts.unsynced},facts,progress);
  const shared=lease && lease.scope.members.length>1;
  const complete=lease && (lease.scope.unit===unit || result.doneUnits.includes(lease.scope.unit) ||
    progress[lease.scope.unit]==="done" && !result.pending.some(r=>r.id===lease.scope.unit));
  const releaseLease=Boolean(lease && complete && idleScope(plan,lease,facts,current?.id) &&
    (!shared || idle(lease)));
  return {status:"READY",value:{...result,...size.value,checks:criteria.value,releaseLease,
    lease:fence,begin:current?.id,resolvedAttempts:current?[current.id]:[]}};
}

// Отмена оставляет change в OpenSpec. Ссылка хранит поколение преемника,
// чтобы повторное использование его имени не изменило смысл решения.
export function cancellationDecision({expected,action,reason,replacement},target,view) {
  if(!["cancel","supersede"].includes(action) || typeof reason!=="string" || !reason.trim() ||
    (action==="supersede")!==(replacement!==undefined)) return failure("INVALID_CANCELLATION");
  if(view.pending) return failure("REGISTRY_FROZEN");
  if(view.entries.some(row=>row.expected.id===expected.id && row.expected.generation===expected.generation))
    return failure("ACTIVE_RESERVATION");
  const decision={reason};
  if(action==="supersede") {
    const {project,store,id,generation}=target?.stamp??{};
    if(project!==expected.project || store!==expected.store || id===expected.id || id!==replacement ||
        !["active","draft"].includes(target.status) || target.pending.length) return failure("INVALID_REPLACEMENT");
    decision.replacement={project,store,id,generation};
  }
  return {status:"READY",value:decision};
}
