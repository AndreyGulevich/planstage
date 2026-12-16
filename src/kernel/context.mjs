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
