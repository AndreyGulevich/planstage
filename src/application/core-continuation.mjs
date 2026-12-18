import {dirname} from "node:path";
import {mkdirSync} from "node:fs";
import {privateRecord,seal} from "../kernel/project.mjs";
import {localRevisionSource} from "../kernel/store.mjs";
import {replace} from "../storage/transactions.mjs";
import {inspectWorkspace,workspaceOrigin} from "./core-workspace.mjs";
import {verificationKeys} from "../kernel/recovery.mjs";
import {digest,failure} from "../kernel/hash.mjs";
import {coveragePlan} from "./core-extension-results.mjs";
import {coverage} from "../kernel/planning/coverage.mjs";
import {outcomeSnapshot} from "./core-access.mjs";

// Подробности остаются в служебном каталоге текущей рабочей копии.
// Точка показывает состояние перед уходом, но не доказывает сам release.
export function checkpoint(root,{project,store,id,generation}) {
  const directory=dirname(localRevisionSource(root).file);
  const origin=workspaceOrigin(root,"continuation");
  const path="continuation-"+digest({project,store,id,generation,origin})+".json";
  return {...privateRecord(directory,path,[]),directory,path,origin};
}
export function saveCheckpoint(root,input,lease,history,report,facts) {
  try {
    const {operationId,expected:stamp}=input;
    const {directory,path,raw,origin,value:prior}=checkpoint(root,stamp);
    const {members,unit}=lease.scope;
    const events=history.events.filter(e=>members.includes(e.unit));
    const attempts=events.filter(e=>e.type==="begin"&&history.progress[e.unit]==="in_progress").map(e=>e.attempt);
    const results=events.filter(e=>e.type==="finish").map(({unit,result,checks,checkProofs,operationId})=>
      ({unit,result,checks,checkProofs,operationId}));
    const remaining=members.filter(key=>(key!==unit||members.length===1)&&history.progress[key]!=="done");
    const observed=inspectWorkspace(root,lease.scope);
    const observedChecks=report?.expected.generation===stamp.generation?report.observations:[];
    const checks=[...facts?.observations??[],...observedChecks]
      .filter(row=>row.kind==="check"&&row.subject.id===stamp.id&&row.subject.generation===stamp.generation)
      .map(({check,input,integrity,result,operationId,report})=>({check,input,integrity,result,operationId,
        passed:report?.passed,artifact:report?.artifact}));
    const value=JSON.parse(JSON.stringify({stamp,operationId,leaseId:lease.leaseId,unit,attempts,results,remaining,checks,
      ...(observed.status==="READY"?{workspace:observed.value}:{workspaceError:observed.reasons[0].code})}));
    mkdirSync(directory,{recursive:true,mode:0o700});
    replace(directory,path,raw,seal([...prior.filter(row=>row.unit!==unit),value]),()=>{
      if(dirname(localRevisionSource(root).file)!==directory||workspaceOrigin(root,"continuation")!==origin) throw Error("WORKSPACE_CHANGED");
    });
    return {status:"READY"};
  } catch {return failure("CHECKPOINT_UNAVAILABLE","BLOCKED","Проверьте доступ к точке продолжения перед освобождением.");}
}

function continuation(root,plan,choice,attempts,baseline,access,checkAccess) {
  const local={source:"local",details:"history"};
  if(choice.canClaim) return {...local,status:"restricted",reason:"CLAIM_REQUIRED"};
  if(access?.status!=="READY") return {...local,status:access?.status==="BLOCKED"?"restricted":"unavailable"};
  try {
    const {value}=checkpoint(root,plan.stamp);
    const point=value.findLast(item=>item.unit===choice.scope.unit || item.remaining.includes(choice.id) ||
      item.attempts.some(row=>attempts.some(a=>a.id===row.id && a.expected.id===plan.stamp.id &&
        a.expected.generation===plan.stamp.generation)));
    if(!point) return {...local,status:"empty"};
    const {stamp,unit,operationId,remaining,workspace,workspaceError}=point;
    const checks=checkAccess && point.checks.map(({check,operationId,integrity,passed})=>({check,operationId,integrity,passed}));
    const changed=workspace && baseline && unit===choice.scope.unit && stamp.revision===plan.stamp.revision?
      Object.keys(baseline).filter(key=>workspace[key]!==baseline[key]):undefined;
    return {...local,status:"available",operationId,unit,stamp,remaining,...(checkAccess&&{checks}),changed,
      ...(changed===undefined&&{reason:workspaceError??"SCOPE_CHANGED"})};
  } catch {return {...local,status:"unavailable",reason:"CHECKPOINT_UNAVAILABLE"};}
}

// Только ссылки и причины. Наличие локальной точки не подтверждает
// применимость чужого отчёта, а полные ответы остаются у их поставщика.
function verification(work,choice,access,checks) {
  const {plan}=work;
  const {actor,session}=plan.identity;
  const info={actor,session,revision:plan.stamp.revision,details:"checks"};
  if(choice.canClaim) return {...info,source:"restricted",reason:"CLAIM_REQUIRED"};
  if(access?.status!=="READY") return {...info,source:access?.status==="BLOCKED"?"restricted":"unavailable"};
  const options=access.value;
  const data=options.finishFacts?.observations??options.evidence;
  const snapshot=coveragePlan(outcomeSnapshot(work,options),options);
  const assessment=coverage(snapshot,Array.isArray(data)?data:[]);
  const report=assessment.value??assessment.report;
  if(!report) return {...info,source:"unavailable",reasons:assessment.reasons};
  const selected=new Set(checks.map(row=>row.id));
  const applies=row=>selected.has(row.check);
  const source=!Object.keys(snapshot.facts.checkInputs).some(id=>selected.has(id))?"not-applicable":
    data===undefined?"not-requested":!Array.isArray(data)?"unavailable":
      data.some(row=>row?.kind==="check" && applies(row))?"available":"empty";
  const required=report.required.filter(id=>selected.has(id));
  const summarize=rows=>rows.filter(applies).map(({check,attempt,code,scenario,environment,platform})=>
    ({check,attempt,code,scenario,environment,platform}));
  const gaps=summarize(report.gaps);
  const repeat=[...new Set([...gaps,...report.refuted.filter(applies)].map(row=>row.check))];
  return {...info,source,required,gaps,repeat,confirmed:summarize(report.confirmed),
    refuted:summarize(report.refuted),warnings:summarize(report.warnings),reasons:assessment.reasons??[],
    final:required.length>0,fresh:required.filter(id=>snapshot.facts.checkInputs[id]?.fresh)};
}

export async function continuationContext(options,work,choice,begin,access) {
  const {plan,events}=work;
  const {id,scope}=choice;
  const unit=plan.units.find(row=>row.id===id);
  let stage=unit;
  while(stage && stage.kind!=="stage") stage=plan.units.find(row=>row.id===stage.parent);
  const details=["status","compare","history","checks"].map(action=>({id:plan.stamp.id,action}));
  const visible=access?.history?.status==="READY";
  const checkAccess=access?.checks?.status==="READY";
  const initial=visible && events.find(event=>event.snapshot);
  const first=initial && await options.state.snapshot(initial.snapshot);
  const intent=first?.value?.choice?.input;
  const context=begin?.preview.context??{unit,scope,expected:plan.stamp,action:"claim",canEdit:false};
  const point=continuation(options.root,plan,choice,context.attempts??[],begin?.preview.baseline,access?.history,checkAccess);
  const verify=verification(work,choice,access?.checks,context.checks??[]);
  // Полные ключи выдаём только в сводке после проверки прав. Они не
  // входят в подтверждение begin и не передаются обработчикам попыток.
  const recoveries=[];
  if(visible && checkAccess && begin) {
    for(const key of verificationKeys(plan,scope))
      if(await access.canRecover(key.expected)) recoveries.push(key);
  }
  const attempts=visible?context.attempts?.map(a=>{
    if(!checkAccess) return {...a,checks:undefined,operations:undefined};
    const keys=recoveries.filter(key=>a.expected.id===key.expected.id && a.expected.generation===key.expected.generation &&
      a.operations?.includes(key.operationId));
    return keys?.length?{...a,recoveries:keys}:a;
  }):undefined;
  return {...context,attempts,...(recoveries?.length && {recoveries}),stage,goal:intent?.goal??intent?.title,checks:checkAccess?context.checks:undefined,
    ...(!visible && context.resume && {resume:{status:context.resume.status,details:"history"}}),
    goalSource:{action:"status",revision:plan.stamp.revision,materials:plan.prepared?.nodes?.find(n=>n.id==="proposal")?.paths},
    workspace:plan.identity.workspace,continuation:point,verify,details,
    omitted:choice.canClaim?["attempts","checks","history"]:details.map(row=>row.action)};
}
