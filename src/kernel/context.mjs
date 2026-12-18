import {descendants,publicApproval} from "./decision/common.mjs";
import {sameSubject,subjectId} from "./decision/review.mjs";
import {failure} from "./hash.mjs";

const modes=["minimal","focused","stage","full","adaptive"];

export function assignmentText(plan,unit,revision,intent="discuss") {
  return [intent==="execute"?
    "Выполни этап после повторной проверки допуска через planstage core evaluate. Требуется подтверждение begin.":
    "Обсуди план без записи и запуска работ. Это поручение не даёт права на изменение файлов.",
    plan.id,unit?.id,plan.goal,unit?.title,unit?.criterion,revision].filter(Boolean).join("\n");
}

export function attemptsFor(ctx,checks) {
  const attempts=ctx.attempts??[];
  if(!checks) return attempts;
  const ids=new Set(checks.map(check=>check.id));
  return attempts.filter(row=>ids.has(row.id));
}

// Только сведения из проверенной модели и решения. Не передаём клиенту
// учётные данные, журнал чужих запросов и сырые ответы провайдеров.
export function agentContext(ctx,input,unit,admission) {
  const {plan,source,actor,planning,facts}=ctx;
  const mode=input.mode??"adaptive";
  if(!modes.includes(mode)) return failure("CONTEXT_MODE");
  const attempts=attemptsFor(ctx);
  const text=assignmentText(plan,unit,source.revisions.intent);
  if(!unit) {
    const summary={...admission,text,mode,goal:plan.goal,planning:planning.next,reference:source.main,
      revision:source.revisions,files:Object.keys(source.files)};
    if(mode==="full") return {...summary,plan,attempts,reviews:(facts.reviews??[]).map(publicApproval),omitted:[]};
    return {...summary,omitted:["plan",...(attempts.length?["attempts"]:[]),...(facts.reviews?.length?["reviews"]:[])]};
  }
  const lineage=[unit];
  while(lineage.at(-1).parent) lineage.push(plan.units.find(u=>u.id===lineage.at(-1).parent));
  const stage=lineage.find(u=>u.kind==="stage");
  const scope=mode==="adaptive"?(stage?"stage":"focused"):mode;
  const paths=lineage.find(u=>u.paths?.length)?.paths??[];
  const boundaries={paths,parents:lineage.slice(1).map(u=>({id:u.id,paths:u.paths??[]}))};
  const authority={actor:actor.id,principal:actor.principal,coordination:admission.coordination,
    operation:"begin",status:admission.status,confirmed:false};
  const stopWhen=["STALE_PREVIEW","IDENTITY_CHANGED","RECOVERY_REQUIRED","BLOCKED","UNKNOWN"];
  const result={...admission,text,mode,scope,goal:plan.goal,unit,authority,boundaries,stopWhen,
    revision:source.revisions,planning:planning.next,reference:source.main,files:Object.keys(source.files)};
  if(scope==="minimal") {
    const omitted=Object.entries({history:plan.history,documents:Object.keys(plan.documents),checks:plan.checks,
      requirements:plan.requirements,related:plan.units.filter(u=>u!==unit),reviews:facts.reviews,attempts,
      dependencies:unit.dependsOn}).filter(([,items])=>items?.length).map(([key])=>key);
    return {...result,omitted};
  }
  const related=scope==="full"?plan.units:scope==="stage"&&stage?descendants(plan,stage.id):[unit];
  const ids=new Set([...lineage,...related].map(u=>u.id));
  const requirements=plan.requirements.filter(row=>scope==="full"||row.units?.some(id=>ids.has(id)));
  const linked=new Set(requirements.flatMap(row=>row.checks??[]));
  const checks=plan.checks.filter(row=>scope==="full"||!row.unit||ids.has(row.unit)||linked.has(row.id));
  const deps=new Set([...lineage,...related].flatMap(item=>(item.dependsOn??[]).map(d=>d.id??d)));
  const dependencies=plan.units.filter(u=>deps.has(u.id));
  const history=(plan.history??[]).filter(row=>!row.unit||ids.has(row.unit));
  const reviews=(facts.reviews??[]).filter(row=>{
    if(scope==="full") return true;
    const subject=subjectId(row.subject);
    return (subject==="plan"||ids.has(subject))&&sameSubject(row,{subject},plan);
  })
    .map(publicApproval).map(({subject,id,decision,remarks})=>({subject,id,decision,remarks}));
  const included=attemptsFor(ctx,scope==="full"?undefined:checks);
  const details={...result,related,requirements,checks,history,reviews,dependencies,attempts:included};
  if(scope==="full") return {...details,plan,omitted:[]};
  const omitted=Object.keys(plan.documents).length?["documents"]:[];
  if(history.length<(plan.history?.length??0)) omitted.push("otherHistory");
  if(reviews.length<(facts.reviews?.length??0)) omitted.push("otherReviews");
  if(included.length<attempts.length) omitted.push("otherAttempts");
  if(related.length!==plan.units.length) omitted.push("otherUnits");
  if(checks.length!==plan.checks.length) omitted.push("unrelatedChecks");
  if(requirements.length!==plan.requirements.length) omitted.push("unrelatedRequirements");
  return {...details,omitted};
}

import {readdir,readFile} from "node:fs/promises";
import {safe,stat} from "../config/roots.mjs";
import {verifiedStore} from "../application/core-root.mjs";
import {sha256} from "./hash.mjs";
import {headings} from "./planning/specifications.mjs";

/** @returns {Promise<import("./types.js").SearchResult>} */
export async function exploreChanges(options,query="",allowed) {
  const items=[],unavailable=[];
  let store;
  try {
    ({store}=await verifiedStore(options));
    const config=["yaml","yml"].map(ext=>safe(store,"openspec/config."+ext)).find(f=>stat(f));
    if(config) {
      const {parse}=await import("yaml");
      if(parse(await readFile(config,"utf8"))?.store!==undefined) throw Error();
    }
  } catch { return {items,partial:true,unavailable:["openspec"]}; }
  const needle=query.toLowerCase();
  async function visit(path,kind,base) {
    try {
      const file=safe(store,path);
      const info=stat(file);
      if(!info && path===base) return;
      if(info?.isDirectory()) {
        for(const name of (await readdir(file)).sort()) {
          if(path==="openspec/changes" && name==="archive") continue;
          if(path===base && kind!=="rule" && allowed) {
            // OpenSpec добавляет дату при архивировании, кроме ID, уже
            // начинающихся с даты. При неоднозначности нужны оба допуска.
            const id=kind==="history"?name.replace(/^\d{4}-\d{2}-\d{2}-/,""):name;
            if(!id || !await allowed(id) || id!==name && !await allowed(name)) continue;
          }
          await visit(path+"/"+name,kind,base);
        }
        return;
      }
      if(!info?.isFile()) throw Error();
      const parts=path.slice(base.length+1).split("/");
      const change=kind==="rule"?undefined:parts.shift();
      if(kind==="rule" && parts.at(-1)!=="spec.md" || !path.endsWith(".md")) return;
      const area=kind==="rule"?parts.slice(0,-1).join("/"):
        parts[0]==="specs"?parts.slice(1,-1).join("/"):undefined;
      if(options.area!==undefined && area!==options.area) return;
      const bytes=await readFile(file);
      const text=new TextDecoder("utf8",{fatal:true}).decode(bytes);
      const revision=sha256(bytes);
      const sections=headings(text);
      if(!sections.length) sections.push({title:parts.at(-1),from:0});
      for(const [i,h] of sections.entries()) {
        const part=text.slice(h.from,sections[i+1]?.from);
        if(!part.toLowerCase().includes(needle) && !path.toLowerCase().includes(needle)) continue;
        items.push({kind,path,change,area,title:h.title,revision,...(options.area?{text:text.slice(h.from,h.end)}:{})});
      }
    } catch { unavailable.push(path); }
  }
  for(const [kind,path] of [["rule","openspec/specs"],["change","openspec/changes"],["history","openspec/changes/archive"]])
    await visit(path,kind,path);
  return {items,partial:!!unavailable.length,unavailable};
}

import {workKey} from "./operations.mjs";
import {executableUnits} from "./document.mjs";
import {workIdentity,holdsLease} from "./decision/authority.mjs";
import {workAdmission} from "./decision/execution.mjs";
import {leaseConflict,leaseScope} from "./decision/reservation.mjs";
import {waitKey} from "./decision/links.mjs";
import {recoveryBasis,relevantAttempts} from "./recovery.mjs";

/**
 * @param {import("./types.js").WorkPlan} plan
 * @param {import("./types.js").CoreActor} actor
 * @param {import("./types.js").Lease[]} leases
 * @param {Map<string,import("./types.js").CoreOperationResult<never>>} [refused]
 * @returns {import("./types.js").CoreOperationResult<import("./types.js").WorkChoice>}
 */
export function selectWork(plan,actor,leases,refused) {
  const identity=workIdentity(actor,plan);
  if(identity.status!=="READY") return identity;
  if(plan.status!=="active") return failure("INVALID_PLAN_STATUS");
  if(plan.pending) return failure("REGISTRY_FROZEN");
  if(!Array.isArray(leases) || !Array.isArray(plan.attempts)) return failure("REGISTRY_INCOMPLETE","UNKNOWN");
  const layout=executableUnits(plan);
  if(layout.status!=="READY") return layout;
  const {stamp,coordination:c}=plan,choices=[],excluded=[];
  const check=(condition,code,status="BLOCKED")=>{
    if(!condition) throw Object.assign(Error(code),{result:failure(code,status)});
  };
  for(const item of plan.units) {
    const {id,assignee,priority=0}=item;
    if(!layout.value.executable.has(id) || plan.unit!==undefined && id!==plan.unit) continue;
    try {
      const admission=refused?.get(id)??workAdmission(plan,item);
      if(admission.status!=="READY") throw {result:admission};
      const scope=leaseScope(plan,id,c?.exclusivity??"task",check,path=>plan.verifyPath?.(path));
      const held=leases.find(row=>waitKey(row.expected)===waitKey(stamp) &&
        row.scope.members.includes(id) && holdsLease(row,identity.value));
      if(c && !held) leaseConflict(leases.filter(e=>e.expected.project===stamp.project &&
        e.expected.store===stamp.store),stamp,scope,c,plan.caseSensitive,check);
      const matches=relevantAttempts(plan,scope);
      const basis=recoveryBasis(plan,scope,matches);
      const deferred=plan.deferred?.[workKey(stamp,id)];
      // Завершение соседа меняет весь набор попыток, но само по себе
      // не устраняет причину отказа другой, всё ещё открытой попытке.
      if(!plan.unit && deferred && (deferred.basis===basis ||
        matches.some(row=>deferred.failed?.includes(recoveryBasis(plan,scope,[row])))))
        throw {result:failure(deferred.code,deferred.status)};
      const prior=matches.filter(row=>row.targets?.includes(id));
      const own=held || !c && prior.some(({attempt:a})=>a.session===actor.session &&
        a.workspace===actor.workspace && a.actor===actor.id);
      const group=own?0:assignee===actor.id?1:!assignee?2:3;
      const interrupted=Boolean(prior.length || plan.progress?.[id]==="in_progress");
      const canClaim=Boolean(c && !held);
      const action=canClaim?"claim":matches.length?"inspect":"begin";
      const reasons=[{code:["CURRENT_WORK","ASSIGNEE","UNASSIGNED","OTHER_ASSIGNEE"][group],message:id}];
      if(canClaim) reasons.push({code:"CLAIM_REQUIRED",message:"Сначала получите резерв"});
      if(matches.length) reasons.push({code:"INSPECTION_REQUIRED",message:"Сверьте незавершённые попытки"});
      choices.push({id,group,priority,interrupted,canClaim,canBegin:action==="begin",action,scope,basis,
        ...(held&&{lease:held}),reasons,warnings:admission.value});
    } catch(error) {
      const result=error.result??failure("ADMISSION_UNKNOWN","UNKNOWN");
      excluded.push(...result.reasons.map(row=>({...row,unit:id,status:result.status})));
    }
  }
  choices.sort((a,b)=>a.group-b.group || b.priority-a.priority || Number(b.interrupted)-Number(a.interrupted));
  if(!choices.length) {
    if(!excluded.length) return failure("NO_WORK");
    const retry=leases.map(e=>e.expiresAt).sort((a,b)=>a-b)[0];
    return {status:excluded.some(r=>r.status==="UNKNOWN")?"UNKNOWN":"BLOCKED",reasons:excluded,retry};
  }
  return {status:"READY",value:{...choices[0],excluded}};
}

export function resumeContext(plan,choice,actor,attempts,resume) {
  const {id}=choice;
  const members=new Set([id,...choice.scope.ancestors??[]]);
  const requirements=plan.requirements?.filter(row=>!row.units?.length||row.units.some(unit=>members.has(unit)))??[];
  const required=new Set(requirements.flatMap(row=>row.checks??[]));
  const checks=plan.effective.obligations.checks.filter(row=>!row.unit||members.has(row.unit)||required.has(row.id));
  return {expected:plan.stamp,unit:plan.units.find(row=>row.id===id),scope:choice.scope,
    task:plan.tasks.find(task=>task.unitId===id),attempts,resume,
    decisions:plan.preparation?.decisions??[],basis:plan.prepared?.basis,
    requirements,deltas:plan.deltas,checks,
    verify:{actor:actor.id,session:actor.session,source:"not-requested",details:"checks",
      fresh:checks.filter(row=>row.fresh).map(row=>row.id)},
    action:resume.status==="READY"?"begin":"manual",canEdit:false};
}

import {idleScope} from "./lifecycle.mjs";

// Проверяем доступность работы именно в занятой области. Отказ клиента
// или отложенная сверка тоже не должны удерживать место. Чтение не пишет.
export function nextReserved(plan,actor,leases,facts,idle,refused) {
  const result=selectWork(plan,actor,leases,refused);
  if(plan.unit || plan.coordination?.exclusivity!=="stage" || plan.pending) return result;
  const excluded=result.value?.excluded??result.reasons;
  for(const lease of leases) {
    if(waitKey(lease.expected)!==waitKey(plan.stamp) || !holdsLease(lease,plan.identity)) continue;
    const {scope}=lease,contains=id=>scope.members.includes(id);
    if(!idleScope(plan,lease,facts) || facts?.runnableChecks?.some(contains)) continue;
    if(plan.tasks.some(task=>contains(task.unitId) && !excluded.some(r=>r.unit===task.unitId))) continue;
    const waits=excluded.some(r=>contains(r.unit) &&
      ["DEPENDENCY_PENDING","DEPENDENCY_CONDITION"].includes(r.code) && !contains(r.message));
    if(!idle(lease)) continue;
    const code=waits?"WAIT_EXTERNAL":plan.progress[scope.unit]==="done"?"STAGE_READY":"STAGE_IDLE";
    return {status:"READY",value:{action:"release",id:scope.unit,canClaim:false,canBegin:false,lease,scope,
      interrupted:false,basis:recoveryBasis(plan,scope),warnings:[],excluded,
      reasons:[{code,message:scope.unit}]}};
  }
  return result;
}
