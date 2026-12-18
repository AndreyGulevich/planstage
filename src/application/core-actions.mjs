export {operationCatalog} from "./core-catalog.mjs";
import {digest,failure} from "../kernel/hash.mjs";
import {randomUUID} from "node:crypto";
import {safe} from "../config/roots.mjs";
import {accessFor,outcomeSnapshot} from "./core-access.mjs";
import {continuationContext} from "./core-continuation.mjs";
import {coveragePlan} from "./core-extension-results.mjs";
import {workCoverage} from "../kernel/planning/coverage.mjs";
import {sha256} from "../kernel/hash.mjs";
import {latestVerification} from "../kernel/events.mjs";
import {coreEvent} from "../kernel/revisions.mjs";
import {readBoundProject,policyProof} from "../kernel/project.mjs";
import {resolveSettings,writtenFinishSettings} from "../kernel/settings.mjs";
import {bindTasks} from "../kernel/document.mjs";
import {workIdentity,finishIdentity,holdsLease} from "../kernel/decision/authority.mjs";
import {activeScope,beginAdmissions,finishReviews} from "../kernel/decision/review.mjs";
import {selectWork,nextReserved,resumeContext} from "../kernel/context.mjs";
import {inspectAttempts,releasedLease,localDisposition,relevantAttempts,recoveryBasis,verificationKeys} from "../kernel/recovery.mjs";
import {withVerifiedBinding,trackVerified} from "./core-root.mjs";
import {bindingInputs,bindingProof,reviewedChoice,changeFiles,changeIntent,requireChange,verifyCurrent} from "./core-change-files.mjs";
import {workspaceOrigin,inspectWorkspace,resultFingerprint,finishOrigin} from "./core-workspace.mjs";

const ok=value=>({status:"READY",value});
const same=(a,b)=>digest(a)===digest(b);
const unwrap=result=>{
  if(result.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
};
async function workResult(run) {
  try {return await run();}
  catch(error) {return error.result??failure("WORK_UNAVAILABLE","UNKNOWN");}
}
function workClock(options) {
  return (options.now?.()??new Date()).toISOString();
}

export function progressFrom(events) {
  const progress=Object.create(null);
  for(const event of events) {
    if(event.type==="revise") for(const id of event.invalidated?.units??[]) delete progress[id];
    if(event.type==="begin") progress[event.unit]="in_progress";
    if(event.type==="finish") progress[event.unit]="done";
    if(event.type==="finish" || event.type==="verify")
      for(const id of event.doneUnits??[]) progress[id]="done";
  }
  return progress;
}

// В журнале сохраняем исполнителя и SHA-256 исходных наблюдений, без
// журналов обработчика и переданных ему данных. У каждой единицы свой
// последний подтверждённый набор, включая поздний контроль этапа.
function recordedChecks(events,progress,pending) {
  const prior=new Map();
  for(const event of events) if(event.type==="finish" || event.type==="verify") {
    const units=event.type==="finish"?[event.unit,...event.doneUnits??[]]:event.doneUnits??[];
    for(const id of units) if(progress[id]==="done")
      prior.set(id,(event.checkProofs??[]).filter(row=>row.unit===id));
  }
  return [...prior.values()].flat().concat(pending?.checkProofs??[]);
}

function acceptedChecks(plan,units) {
  const proofs=new Map();
  for(const {unit,check,actor,integrity} of plan.finishFacts.coverage?.confirmed??[]) {
    if(units.includes(unit)) proofs.set(integrity,{unit,check,actor,integrity});
  }
  return [...proofs.values()];
}

// Положительный итог вычисляется заново на каждом чтении и под защитой
// записи. Явный отказ клиента также сохраняет силу.
function currentFinishFacts(options,plan) {
  const {finishFacts={},outcomeFacts={}}=options;
  const {criteria={},observations=[]}=finishFacts;
  if(!plan.effective.obligations.checks.length && !plan.prepared?.experiments?.length) return finishFacts;
  const snapshot=coveragePlan({...plan,facts:outcomeFacts},options);
  const assessment=workCoverage(snapshot,observations,plan.recordedChecks);
  const report=assessment.status==="READY"?assessment.value:assessment.report;
  const confirmed={...criteria};
  for(const row of report?.refuted??[]) if(row.violates) confirmed[row.violates]=false;
  return {...finishFacts,criteria:confirmed,coverage:report};
}

function checkActive(options,plan,choice) {
  plan.now=workClock(options);
  const identity=unwrap(workIdentity(options.actor,plan,plan.workAction));
  if(!same(identity,plan.identity)) unwrap(failure("IDENTITY_CHANGED"));
  const {groups,target,admission}=activeScope(choice,plan.effective,plan.stamp,options.revisionFacts,plan.now);
  if(admission.status!=="READY") unwrap(admission);
  plan.intentScope={groups,target};
  plan.intentTarget=target;
  plan.beginReviews=beginAdmissions(plan,choice,options.revisionFacts);
  const unsynced=plan.unsynced();
  const blocked=new Set([...plan.stale,...unsynced]);
  function propagate(id) {
    blocked.add(id);
    const item=plan.units.find(row=>row.id===id);
    if(item?.required===false) return;
    for(let parent=item?.parent;parent;parent=plan.units.find(row=>row.id===parent)?.parent)
      blocked.add(parent);
  }
  for(const id of [...blocked]) propagate(id);
  plan.finishFacts=currentFinishFacts(options,plan);
  // При потере свидетельства неизвестна и готовность всех составных
  // предков. Независимая работа остаётся доступной.
  const {doneUnits,pending}=compositeProgress({...plan,stale:[...blocked]},plan.finishFacts);
  for(const {id} of pending) propagate(id);
  plan.facts={...options.workFacts,sizes:options.workFacts?.sizes??options.revisionFacts?.sizes,
    stale:[...blocked],unsynced};
  const executable=new Set(plan.tasks.map(row=>row.unitId));
  for(const row of plan.units) if(!executable.has(row.id)) {
    if(doneUnits.includes(row.id)) plan.progress[row.id]="done";
    else delete plan.progress[row.id];
  }
}

async function blockedWork(options,stamp,draft) {
  const nextActions=[];
  for(const action of draft?["continue","activate"]:["status"]) {
    const access=await accessFor(options,{id:stamp.id,action},action==="activate"?"preview":"read",stamp);
    if(access.status==="READY" && same(access.value.actor,options.actor)) nextActions.push(action);
  }
  const result=draft
    ? failure("ACTIVATION_REQUIRED","BLOCKED","План пока черновик. Для начала работы его нужно активировать.")
    : failure("STALE_REVISION","BLOCKED",nextActions.length?"Редакция плана изменилась. Обновите данные через status.":"Редакция плана изменилась.");
  return {...result,nextActions};
}

// Вызывается внутри withVerifiedBinding. Возвращает также проверенные
// байты списка и данные журнала, нужные для последующего finish.
export async function activeSnapshot(options,input,context,recovery,purpose="begin",closure,resuming=false) {
  // Назначение определяет вызывающая операция, не поле команды.
  const archive=purpose==="archive",cancel=["cancel","supersede"].includes(purpose);
  requireChange(archive || cancel || ["begin","accept","complete","verify","claim","delivery"].includes(purpose),"INVALID_ACTION");
  const workAction=recovery?"recover":purpose;
  const {binding,change,schemaHash}=context;
  const {state,projectBinding}=options,{expected}=input;
  if(!state || !projectBinding) unwrap(failure("PROJECT_UNCONFIRMED","UNKNOWN"));
  requireChange(expected?.project===projectBinding.project && expected.id===binding.id &&
    expected.store===(binding.storeId??"main"),"INVALID_BINDING");
  const project=unwrap(readBoundProject(options,binding));
  const policy=policyProof(options,project);
  const control=unwrap(await state.project());
  requireChange(control.policyHash===policy && (project.coordination?.registry!=="shared" || state.shared),"POLICY_CHANGED");
  const {status,stamp,events,pending,cancelled}=unwrap(await state.inspect(expected));
  const statuses=archive?["cancelled","superseded"]:cancel?["draft","active"]:["active"];
  if(!same(stamp,expected)) unwrap(await blockedWork(options,stamp,false));
  if(!archive && !cancel && status==="draft" && !pending.length)
    unwrap(await blockedWork(options,stamp,true));
  requireChange(statuses.includes(status),"STALE_REVISION");
  if(archive) requireChange(!events.some(event=>event.type==="archive"),"ALREADY_ARCHIVED");
  if(closure) requireChange((purpose==="complete" || archive) && pending.length===1 && same(pending[0],closure) &&
    closure.events[0].type===purpose && closure.events[0].closure &&
    (resuming?purpose==="complete" && closure.closure?.stage==="writing":!closure.closure),"STALE_OPERATION");
  else if(recovery) requireChange(pending.length===1 && same(pending[0],recovery.row),"STALE_OPERATION");
  else if(pending.length) unwrap(failure("RECOVERY_REQUIRED","UNKNOWN"));
  const active=events.findLast(event=>event.type==="activate"||event.type==="revise" || (archive||cancel) && event.type==="prepare");
  if(!active?.snapshot) unwrap(failure("REVISION_SNAPSHOT","UNKNOWN"));
  const choice=reviewedChoice(unwrap(await state.snapshot(active.snapshot)));
  const {graph}=choice.effective;
  // Только полностью записанный finish допускает старую ссылку. Даже для
  // одной недостающей отметки нужен граф, пригодный для новой записи.
  const effective=unwrap(recovery?.disposition==="after"
    ? writtenFinishSettings(project,graph,options.policy?.constraints)
    : resolveSettings(project,graph,{},options.policy?.constraints,stamp.id));
  const proof=bindingProof(binding,schemaHash);
  requireChange(same(proof,choice.proof),"OPENSPEC_CHANGED");
  const files=changeFiles(change);
  const emptyDraft=(archive || cancel) && active.type==="prepare" && !active.graphHash;
  if(!emptyDraft) requireChange(files["stages.yaml"] && sha256(files["stages.yaml"])===active.graphHash,"GRAPH_CHANGED");
  const tracked=unwrap(await trackVerified(context,{graphSha256:active.graphHash,draft:emptyDraft}));
  let tasks=emptyDraft?tracked.tasks:unwrap(bindTasks(tracked.tasks,graph));
  requireChange(changeIntent(proof,graph,files,tasks)===stamp.intent,"CHANGE_CHANGED");
  // Отметки, уже нанесённые прерванной операцией, не были частью
  // исходного допуска. Сопоставляем их с проверенными строками списка.
  if(recovery) {
    const {saved}=recovery;
    const checked=new Set(saved.choice.checked);
    tasks=tasks.map(row=>({...row,done:checked.has(row.unitId),
      sha256:sha256(Buffer.from(saved.before[row.sourcePath],"base64"))}));
  }
  const progress=progressFrom(events);
  const results=Object.fromEntries(events.filter(e=>e.type==="finish" && progress[e.unit]==="done")
    .map(e=>[e.unit,e.result]));
  const stale=tasks.filter(t=>t.done!==(progress[t.unitId]==="done")).map(t=>t.unitId);
  const bytes=recovery?.saved.before??Object.fromEntries(Object.entries(files).map(([path,data])=>[path,data.toString("base64")]));
  const snapshot={before:bytes,after:bytes,choice:{input:{action:"begin"},proof,controls:bindingInputs(binding),policy}};
  if(recovery) verifyCurrent(options,binding,recovery.saved,"partial");
  else verifyCurrent(options,binding,snapshot,"before");
  const plan={...graph,cancelled,materials:choice.materials,workAction,recovery:Boolean(recovery),unit:input.unit,stamp,status,effective,tasks,progress,results,stale,waits:choice.waits,
    recordedChecks:recordedChecks(events,progress,recovery?.row.events[0]),freshRun:latestVerification(events,stamp),
    contracts:options.revisionFacts?.contracts,prepared:choice.preparation,deltas:choice.deltas,
    revisions:events.filter(e=>e.type==="revise"),verifyPath:path=>safe(binding.root,path),
    identitySource:options.identitySource,server:options.identityServer,now:workClock(options)};
  return {plan,control,snapshot,choice,events,binding};
}

export async function activeWork(options,input,context,recovery,purpose="begin",closure) {
  const resuming=closure?.closure?.stage==="writing";
  const {plan,control,snapshot,choice,events,binding}=await activeSnapshot(options,input,context,recovery,purpose,closure,resuming);
  const {stamp,effective,tasks,progress}=plan;
  const identity=unwrap(workIdentity(options.actor,plan,plan.workAction));
  const registry=options.state.registry(identity);
  const view=unwrap(await registry.read());
  requireChange(view.projectVersion===control.version && same(view.coordination,effective.coordination??null),"STALE_PROJECT");
  const {attempts,coordination,deferred}=view;
  const leases=view.entries.filter(row=>row.expected.id===stamp.id && row.expected.generation===stamp.generation);
  Object.assign(plan,{identity,attempts,coordination,deferred,verifications:view.verifications,pending:view.pending,leases,intentTarget:choice.scope.target});
  plan.originWorkspace=recovery?.row.events[0].identity.workspace??identity.workspace;
  plan.origin=finishOrigin(binding,plan.originWorkspace);
  const otherResults=tasks.filter(t=>progress[t.unitId]==="done").map(t=>
    events.findLast(e=>e.type==="finish" && e.unit===t.unitId)).filter(e=>e && !sameCopy(plan,e));
  plan.unsynced=()=>{
    requireChange(finishOrigin(binding,plan.originWorkspace)===plan.origin,"WORKSPACE_CHANGED");
    return otherResults.filter(e=>!e.result || e.result!==unitFingerprint(binding,plan,e.unit)).map(e=>e.unit);
  };
  checkActive(options,plan,choice);
  return {plan,view,registry,snapshot,choice,events,binding};
}

function withActive(options,input,consume) {
  return withVerifiedBinding(options,{id:input.expected?.id},context=>workResult(async()=>{
    const work=await activeWork(options,input,context);
    return consume(work);
  }));
}

function queuedWork(options,{plan,view},refused) {
  return nextReserved(plan,options.actor,view.entries,plan.finishFacts,lease=>idleStage(options,lease,view),refused);
}

// После опроса действия заново читаем реестр и допуск с его фактами.
// Проверяем именно выбранную единицу. Соседу потребуется свой опрос.
export function checkedWork(options,{expected,action},candidate,refused,access) {
  const unit=candidate.action==="release"?undefined:candidate.id;
  return withActive(options,{expected,unit},async work=>{
    const begin=action==="context" && unit && !candidate.canClaim
      ? observeWork(options,work,randomUUID()):undefined;
    const choice=begin?.selected??unwrap(queuedWork(options,work,refused));
    if(choice.id!==candidate.id || choice.action!==candidate.action) return failure("STALE_PREVIEW");
    if(unit) choice.excluded=candidate.excluded;
    if(action!=="context" || !unit) return ok({choice});
    const context=await continuationContext(options,work,choice,begin,access);
    return ok({choice,context});
  });
}

export function nextWork(options,input,review=ok) {
  return withActive(options,structuredClone(input),async work=>{
    const refused=new Map();
    for(;;) {
      const selected=queuedWork(options,work,refused);
      if(selected.status!=="READY") {
        // Для единственной задачи сохраняем точную причину preview.
        if(refused.size===1 && selected.reasons.every(row=>refused.has(row.unit)))
          return refused.values().next().value;
        return selected;
      }
      const choice=selected.value;
      const result=await review(choice,refused);
      if(result.status==="READY" || input.unit || choice.action==="release" ||
        result.reasons.some(row=>row.code==="IDENTITY_CHANGED")) return result;
      // Отказы действуют лишь в этой автоматической выборке. Порядок,
      // причины исключения и освобождение этапа по-прежнему решает ядро.
      refused.set(choice.id,result);
    }
  });
}

function observeAttempt(options,root,request,{attempt,targets}) {
  const row={...attempt,targets};
  const {origin,...inputs}=request;
  if(attempt.origin===origin) {
    const source=inspectWorkspace(root,attempt);
    if(source.status!=="READY")
      return {...row,localError:{status:source.status,...source.reasons[0]}};
    row.current=source.value;
    row.changed=Object.keys(row.current).filter(key=>row.current[key]!==attempt.baseline?.[key]);
  }
  if(options.inspectAttempt) {
    // Клиент подтверждает проверку наблюдаемой разницы. Даже при повторе
    // того же доказательства изменённое состояние сделает просмотр устаревшим.
    let observation;
    try {
      observation=options.inspectAttempt(structuredClone(attempt),
        structuredClone({...inputs,targets,current:row.current,changed:row.changed}));
    } catch {observation=failure("ATTEMPT_UNAVAILABLE","UNKNOWN");}
    if(observation?.status==="READY") {
      const {mode,proof,complete,operationsConfirmed}=observation.value??{};
      row.observation=ok({mode,proof,complete,operationsConfirmed});
    } else row.observation=failure("ATTEMPT_UNAVAILABLE",observation?.status==="BLOCKED"?"BLOCKED":"UNKNOWN");
  } else if(row.current) {
    if(row.changed.length) row.localError={status:"UNKNOWN",code:"ATTEMPT_REVIEW",
      message:"Сверьте изменения с исходным состоянием и подтвердите сохранение правок"};
    else row.observation=ok({mode:"continue",proof:digest(row.current),complete:true});
  }
  return row;
}

function observeWork(options,work,operationId) {
  const {plan,view,binding,choice,snapshot}=work;
  const {stamp:expected,unit,identity}=plan;
  requireChange(unit,"UNIT_REQUIRED");
  verifyCurrent(options,binding,snapshot,"before");
  checkActive(options,plan,choice);
  const selected=unwrap(selectWork(plan,options.actor,view.entries));
  requireChange(!selected.canClaim,"CLAIM_REQUIRED");
  const {scope,lease,basis}=selected;
  const fence=lease&&{...identity,leaseId:lease.leaseId,leaseGeneration:lease.leaseGeneration};
  const origin=workspaceOrigin(binding.root,identity.workspace);
  const target=inspectWorkspace(binding.root,scope);
  const baseline=target.value;
  const request={origin,expected,unit,scope,baseline,identity};
  const attempts=relevantAttempts(plan,scope).map(row=>target.status==="READY"?
    observeAttempt(options,binding.root,request,row):{...row.attempt,targets:row.targets});
  const recoveries=verificationKeys(plan,scope);
  const review=target.status==="READY"?inspectAttempts(expected,unit,attempts):{...target,mode:"manual"};
  const resume=recoveries.length && review.status==="READY"?
    {...failure("ATTEMPT_UNAVAILABLE","UNKNOWN","Сверьте незавершённые проверки"),mode:"manual"}:review;
  const context=resumeContext(plan,selected,options.actor,attempts,resume);
  const {pathsComplete}=scope;
  const attempt={id:operationId,unit,session:identity.session,workspace:identity.workspace,origin,scope,
    paths:scope.paths,pathsComplete,baseline,checks:[],operations:[],previous:resume.value?.previous??[],
    ...(fence&&{lease:fence})};
  const inputs={expected,unit,operationId,context,basis,baseline,origin,lease:fence,
    projectVersion:view.projectVersion,actor:digest(options.actor),controls:snapshot.choice.controls};
  const preview={...inputs,digest:digest(inputs)};
  return {preview,attempt,selected,fence,resume};
}

export function prepareBegin(options,input) {
  return withActive(options,structuredClone(input),work=>ok(observeWork(options,work,input.operationId??randomUUID()).preview));
}

async function stopBegin(options,work,observation,result) {
  const {registry,view,plan}=work;
  const {selected,fence}=observation;
  const {stamp:expected,unit}=plan;
  const {status,reasons}=result;
  const lease=selected.lease;
  const started=lease && (view.attempts.some(row=>row.lease?.leaseId===lease.leaseId) ||
    view.verifications?.some(row=>row.leases.includes(lease.leaseId)));
  // Общий этап освобождает клиент только после проверки всех соседей
  // и выполняющихся проверок. Не подтверждённое бездействие удерживает его.
  const idle=lease && !started && (lease.scope.members.length===1 ||
    options.stageIdle?.(structuredClone(lease),structuredClone(view))===true);
  const release=idle?{expected,unit,session:lease.session,operationId:randomUUID(),action:"release",
    registryVersion:view.version,leaseId:lease.leaseId,leaseGeneration:lease.leaseGeneration}:undefined;
  const failed=relevantAttempts(plan,selected.scope)
    .filter(row=>reasons.some(reason=>reason.target===row.attempt.id))
    .map(row=>recoveryBasis(plan,selected.scope,[row]));
  const saved=await registry.defer({expected,unit,projectVersion:view.projectVersion,lease:fence,
    basis:selected.basis,status,code:reasons[0].code,failed,release});
  if(saved.status!=="READY") return {...saved,cleanup:{release,reasons}};
  return {...result,...releasedLease({releaseLease:release,lease}),cleanup:{released:Boolean(release),operationId:release?.operationId}};
}

export function applyBegin(options,input) {
  const {digest:fingerprint,...confirmed}=structuredClone(input);
  const {expected,unit,operationId}=confirmed;
  if(!operationId || digest(confirmed)!==fingerprint) return Promise.resolve(failure("CONFIRM_CHANGE"));
  return withActive(options,{expected,unit},async work=>{
    const {plan,view}=work;
    const observation=observeWork(options,work,operationId);
    const {attempt,preview,fence,resume}=observation;
    if(preview.digest!==fingerprint) {
      // Не освобождаем новую выдачу по старому просмотру. Если же потеряны
      // сведения прежней попытки под тем же резервом, не удерживаем слот.
      if(fence && same(fence,confirmed.lease??null) && resume.status!=="READY")
        return stopBegin(options,work,observation,resume);
      return failure("STALE_PREVIEW");
    }
    if(resume.status!=="READY") return stopBegin(options,work,observation,resume);
    const request={expected,operationId,digest:fingerprint,projectVersion:view.projectVersion,
      work:{action:"begin",actor:preview.actor},...(fence&&{lease:fence})};
    const event=coreEvent(request,"begin",plan.identity.actor,{unit,attempt,resolvedAttempts:resume.value.resolvedAttempts,
      ...(attempt.pathsComplete&&{paths:attempt.paths})});
    let lost;
    const verify=()=>{
      try {
        const current=observeWork(options,work,operationId);
        if(current.resume.status!=="READY") {
          lost=current.resume;
          return lost;
        }
        return current.preview.digest===fingerprint?ok(true):failure("STALE_PREVIEW");
      } catch(error) {return error.result??failure("WORK_UNAVAILABLE","UNKNOWN");}
    };
    const committed=await options.state.commit(request,[event],undefined,verify);
    if(lost && committed.status===lost.status && same(committed.reasons,lost.reasons))
      return stopBegin(options,work,observation,lost);
    const stamp=unwrap(committed);
    return ok({stamp,attempt:{...attempt,expected,operationId,actor:plan.identity.actor},canEdit:true});
  });
}

import {setTimeout as delay} from "node:timers/promises";
import {lockedChange} from "../storage/transactions.mjs";
import {snapshotEntries} from "../kernel/revisions.mjs";
import {confirmedFinish} from "../kernel/events.mjs";
import {assessFinish,finishDecision,idleScope} from "../kernel/lifecycle.mjs";
import {compositeProgress} from "../kernel/decision/axes.mjs";
import {measureWork} from "../git/size.mjs";
import {descendants} from "../kernel/decision/common.mjs";
import {markTask} from "../kernel/planning/tracking.mjs";
import {fileIdentities,writeMarks} from "./core-change-files.mjs";

function idleStage(options,lease,view) {
  return options.stageIdle?.(structuredClone(lease),structuredClone(view))===true;
}

function progressFiles(binding,plan) {
  return binding.root===binding.store?plan.tasks.map(t=>"openspec/changes/"+binding.id+"/"+t.sourcePath):[];
}

function unitFingerprint(binding,plan,unit) {
  const item=plan.units.find(row=>row.id===unit);
  return resultFingerprint(binding.root,item.paths,progressFiles(binding,plan));
}

function finishMeasurements(options,{plan,events,binding}) {
  const result=Object.create(null);
  const files=progressFiles(binding,plan);
  const byBase=new Map();
  for(let row=plan.units.find(u=>u.id===plan.unit);row;row=plan.units.find(u=>u.id===row.parent)) {
    const {id,kind}=row;
    const rule=plan.settings.execution.size?.[kind];
    const sample=options.finishFacts?.sizes?.[id];
    const allowed=rule?.mode==="custom"?sample?.allowed:undefined;
    result[id]={allowed};
    if(plan.effective.obligations.limits[kind]===undefined && !["warn","hard"].includes(rule?.mode)) continue;
    const scope=new Set(descendants(plan,id).map(u=>u.id));
    const previous=events.filter(e=>e.type==="finish" && scope.has(e.unit) && e.expected.revision===plan.stamp.revision)
      .map(e=>({...e.measurements?.find(m=>m.unit===id),local:sameCopy(plan,e)}));
    const base=previous.find(m=>m.from)?.from??sample?.base;
    if(base && sample?.base) requireChange(base===sample.base,"SIZE_BASE_CHANGED");
    if(!base) continue;
    if(!byBase.has(base)) byBase.set(base,measureWork(binding.root,base,files));
    // Одинаковая база не доказывает, что в локальном дереве есть
    // предыдущие правки другой копии. До сверки нет точного размера.
    const measured=byBase.get(base);
    const included=new Set(measured.files);
    if(previous.some(m=>!m.local &&
      (m.from!==base || !m.files || m.files.some(file=>!included.has(file))))) continue;
    Object.assign(result[id],measured);
  }
  return result;
}

const taskMark=({sourcePath,line,description,unitId,taskFormat})=>digest({sourcePath,line,description,unitId,taskFormat});

// Допустимо восстановить только чужую отметку, подтверждённую тем же
// замыслом. Ручной флажок, включая снятый в исходной копии, требует сверки.
function finishFiles(work) {
  const {plan,events,snapshot}=work;
  if(!plan.origin) unwrap(failure("WORKSPACE_UNCONFIRMED","UNKNOWN"));
  const writes=new Set(),marks=[plan.unit];
  const before=Object.fromEntries(Object.entries(snapshot.before).map(([k,v])=>[k,Buffer.from(v,"base64")]));
  const after={...before};
  for(const id of plan.stale) {
    const task=plan.tasks.find(t=>t.unitId===id);
    const event=events.findLast(e=>e.type==="finish" && e.unit===id);
    requireChange(!task.done && id!==plan.unit && !sameCopy(plan,event) &&
      confirmedFinish(events,event,plan.stamp) && event.mark===taskMark(task),"PROGRESS_CHANGED");
    marks.push(id);
  }
  for(const id of marks) {
    const task=plan.tasks.find(t=>t.unitId===id);
    requireChange(task && !task.done,"TASK_BINDING");
    const path=task.sourcePath;
    requireChange(task.sha256===sha256(before[path]),"TASK_CHANGED");
    after[path]=unwrap(markTask(after[path],{...task,sha256:sha256(after[path])}));
    writes.add(path);
  }
  const checked=plan.tasks.filter(row=>row.done).map(row=>row.unitId);
  const choice={...snapshot.choice,input:{action:"finish",unit:plan.unit},writes:[...writes],checked};
  const encoded=Object.fromEntries(Object.entries(after).map(([k,v])=>[k,v.toString("base64")]));
  return {saved:{before:snapshot.before,after:encoded,choice},manifest:snapshotEntries({before,after}),marks};
}

function reviewedFinish(options,work,result,author=finishIdentity(work.plan.identity,options.actor)) {
  const {unit}=work.plan;
  // Берём известных авторов уже подтверждённых результатов из журнала,
  // в том числе если при восстановлении работает другой участник.
  const snapshot=outcomeSnapshot(work,options,undefined,author);
  const {facts}=snapshot;
  facts.result??=result;
  snapshot.results={...snapshot.results,[unit]:result};
  const reviews=unwrap(finishReviews(snapshot,options.evidence??[],unit));
  // В одной группе альтернативы могут относиться и к замыслу, и к
  // результату. Сохраняем основание независимо от победившего голоса.
  const reviewBasis=reviews.length?digest({unit,result:facts.result,build:facts.build,
    obligations:snapshot.effective.obligations}):undefined;
  return {reviews,reviewBasis};
}

function observeFinish(options,work,operationId) {
  const {plan,events,view,choice,snapshot}=work;
  checkActive(options,plan,choice);
  const {unit,stamp:expected}=plan;
  if(options.actor.actions && !options.actor.actions.includes("finish")) unwrap(failure("ACTION_DENIED"));
  const sizes=finishMeasurements(options,work);
  const decision=unwrap(finishDecision(plan,events,view.entries,plan.finishFacts,sizes,
    lease=>idleStage(options,lease,view)));
  const mark=taskMark(plan.tasks.find(row=>row.unitId===unit));
  const result=unitFingerprint(work.binding,plan,unit);
  const body={expected,operationId,unit,actor:digest(options.actor),controls:snapshot.choice.controls,
    origin:plan.origin,mark,result,...reviewedFinish(options,work,result),...decision,
    checkProofs:acceptedChecks(plan,[unit,...decision.doneUnits])};
  return {...body,digest:digest(body)};
}

function sameCopy(plan,event) {
  return Boolean(plan.origin && event?.origin===plan.origin && event.identity?.workspace===plan.originWorkspace);
}

export function prepareFinish(options,input) {
  return withActive(options,structuredClone(input),work=>{
    finishFiles(work);
    return ok(observeFinish(options,work,input.operationId??randomUUID()));
  });
}

async function confirmMarks(options,work,files) {
  const {plan,binding}=work;
  const graphSha256=sha256(Buffer.from(files.saved.after["stages.yaml"],"base64"));
  const current=unwrap(await withVerifiedBinding(options,{id:binding.id},context=>trackVerified(context,{graphSha256})));
  const tasks=unwrap(bindTasks(current.tasks,plan));
  const expected=plan.tasks.map(task=>({...task,done:task.done||files.marks.includes(task.unitId),
    sha256:sha256(Buffer.from(files.saved.after[task.sourcePath],"base64"))}));
  requireChange(same(tasks,expected),"TASK_CHANGED");
}

async function persistFinish(options,work,preview,files,lock,confirmed) {
  const {digest:confirmation,expected:confirmedExpected}=confirmed;
  const {state}=options,{binding,view,plan}=work;
  const {operationId,expected,unit,origin,mark,lease,begin,resolvedAttempts,releaseLease,
    doneUnits,measurements,checks}=preview;
  const identities=fileIdentities(binding,files.saved.choice.writes);
  const replacements=Object.create(null);
  const hash=digest(files.saved);
  const snapshot={ref:"sha256:"+hash,sha256:hash};
  const request={operationId,expected,confirmedExpected,digest:confirmation,projectVersion:view.projectVersion,lease,releaseLease,
    work:{action:"finish",actor:preview.actor},
    ...(releaseLease && view.coordination.registry==="shared" && {separateRelease:true}),
    effect:{external:false,origin,snapshot,identities,...files.manifest}};
  const event=coreEvent(request,"finish",plan.identity.actor,{unit,identity:finishIdentity(plan.identity,options.actor),origin,mark,begin,lease,
    pending:preview.pending,warnings:preview.warnings,resolvedAttempts,doneUnits,measurements,checks,reviews:preview.reviews,reviewBasis:preview.reviewBasis,checkProofs:preview.checkProofs,result:preview.result});
  const verify=phase=>{
    try {
      lock.check();
      verifyCurrent(options,binding,files.saved,phase);
      const project=unwrap(readBoundProject(options,binding));
      requireChange(policyProof(options,project)===files.saved.choice.policy,"POLICY_CHANGED");
      const actual=fileIdentities(binding,files.saved.choice.writes,phase==="after");
      requireChange(same(actual,phase==="after"?replacements:identities),"CHANGE_CHANGED");
      const current=observeFinish(options,work,operationId);
      return current.digest===preview.digest?ok(true):failure("STALE_PREVIEW");
    } catch(error) {return error.result??failure("WORK_UNAVAILABLE","UNKNOWN");}
  };
  const started=await workResult(()=>state.start(request,[event],()=>verify("before"),files.saved));
  if(started.status!=="READY") return started.status==="UNKNOWN"?{...started,recovery:request}:started;
  // После регистрации любое прерывание оставляет проверяемое намерение.
  // Не повторять эффект при потере ответа или неоднозначности записи.
  const result=await workResult(async()=>{
    unwrap(await writeMarks(options,binding,files.saved,lock,request,undefined,()=>verify("before"),replacements));
    await confirmMarks(options,work,files);
    const proof={operationId,digest:confirmation,sha256:hash,status:"READY"};
    const stamp=unwrap(await state.commit(request,[event],proof,()=>verify("after")));
    if(request.separateRelease) {
      const cleanup=await workResult(()=>state.finishCleanup({operationId,expected:confirmedExpected,digest:confirmation}));
      if(cleanup.status!=="READY") return failure("CLEANUP_PENDING","UNKNOWN");
    }
    return ok({stamp,unit,doneUnits,releaseLease,...releasedLease(request),measurements,warnings:preview.warnings,pending:preview.pending});
  });
  return result.status==="READY"?result:{...result,recovery:request};
}

// Только подтверждённые соседние finish допускают обновление просмотра.
// Иные события, включая новый begin, требуют явного пересмотра.
function checkNeighbourEvents(current,confirmed) {
  const {expected,unit}=confirmed;
  const {stamp,events}=current;
  requireChange(same({...expected,stateVersion:stamp.stateVersion},stamp) &&
    stamp.stateVersion>=expected.stateVersion,"STALE_REVISION");
  const neighbours=[];
  for(let n=expected.stateVersion;n<stamp.stateVersion;n++) {
    const event=events.find(e=>e.expected.stateVersion===n);
    requireChange(confirmedFinish(events,event,stamp) && event.unit!==unit,"STALE_REVISION");
    neighbours.push(event.unit);
  }
  return neighbours;
}

async function applyCurrentFinish(options,confirmed,lock) {
  const {expected,unit,operationId}=confirmed;
  const current=unwrap(await options.state.inspect(expected));
  const neighbours=checkNeighbourEvents(current,confirmed);
  if(current.pending.length) return failure("RECOVERY_REQUIRED","UNKNOWN");
  return withActive(options,{expected:current.stamp,unit},async work=>{
    const files=finishFiles(work);
    const preview=observeFinish(options,work,operationId);
    // Только что завершившийся сосед может сделать предка готовым.
    // Сравниваем все исходные доказательства. Новые для такого предка
    // остаются в текущем просмотре, который повторно сверяется при записи.
    const parents=new Map(work.plan.units.map(row=>[row.id,row.parent]));
    const added=new Set();
    for(const id of neighbours) for(let parent=parents.get(id);parent;parent=parents.get(parent))
      if(preview.doneUnits.includes(parent) && !confirmed.doneUnits.includes(parent)) added.add(parent);
    const updated={...preview,expected,doneUnits:confirmed.doneUnits,pending:confirmed.pending,
      checkProofs:preview.checkProofs.filter(row=>!added.has(row.unit)),
      releaseLease:confirmed.releaseLease,digest:confirmed.digest};
    requireChange(same(expected,current.stamp)?preview.digest===confirmed.digest:same(updated,confirmed),"STALE_PREVIEW");
    return persistFinish(options,work,preview,files,lock,confirmed);
  });
}

export function applyFinish(options,input) {
  const confirmed=structuredClone(input);
  return workResult(async()=>{
    const {digest:fingerprint,...body}=confirmed;
    requireChange(body.operationId && body.unit && digest(body)===fingerprint,"CONFIRM_CHANGE");
    // Время ожидания не зависит от системных часов или времени реестра.
    const deadline=performance.now()+30_000;
    let result;
    for(let i=0;i===0 || performance.now()<deadline;i++) {
      try {
        result=await lockedChange(options.root,lock=>workResult(()=>applyCurrentFinish(options,confirmed,lock)));
      } catch(error) {
        if(error.code!=="WORKTREE_BUSY") throw error;
        result=failure("WORKTREE_BUSY","UNKNOWN");
      }
      if(result.status==="READY" || result.recovery ||
        !["STALE_PROJECT","STALE_REVISION","RECOVERY_REQUIRED","WORKTREE_BUSY"].includes(result.reasons[0]?.code)) break;
      // Ограниченное ожидание только для конкурирующего завершения.
      const current=unwrap(await options.state.inspect(body.expected));
      checkNeighbourEvents(current,confirmed);
      if(current.pending.some(row=>row.events?.[0]?.type!=="finish" || row.events[0].unit===body.unit)) break;
      // Живой сосед может удерживать копию дольше пяти пауз. Не продлеваем
      // ожидание при незаконченной записи в уже свободной копии.
      if(i>=5 && result.reasons[0]?.code!=="WORKTREE_BUSY") break;
      const remaining=deadline-performance.now();
      if(remaining<=0) break;
      await delay(Math.min(50*2**Math.min(i,4),remaining));
    }
    return result;
  });
}

// Контроль этапа может завершиться позже последней задачи. Эта запись
// пересчитывает прогресс, не создавая begin или пункт для предка.
function progressReview(options,work,operationId) {
  const {plan,view,binding,snapshot,choice}=work;
  const {stamp:expected,unit,identity}=plan;
  verifyCurrent(options,binding,snapshot,"before");
  checkActive(options,plan,choice);
  requireChange(!options.actor.actions || options.actor.actions.includes("verify"),"ACTION_DENIED");
  requireChange(!plan.stale.length && !plan.facts.unsynced.length,"PROGRESS_CHANGED");
  const {doneUnits,pending}=compositeProgress(plan,plan.finishFacts);
  requireChange(doneUnits.includes(unit),"STAGE_PENDING");
  const held=view.entries.find(row=>row.expected.id===expected.id && row.expected.generation===expected.generation &&
    row.scope.unit===unit && holdsLease(row,identity));
  const releaseLease=Boolean(held && idleScope(plan,held,plan.finishFacts) && idleStage(options,held,view));
  const lease=held && {...identity,leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
  const body={operationId,expected,unit,actor:digest(options.actor),doneUnits,pending,lease,releaseLease,
    checkProofs:acceptedChecks(plan,doneUnits),
    projectVersion:view.projectVersion};
  return {...body,digest:digest(body)};
}

export function prepareProgress(options,input) {
  return withActive(options,structuredClone(input),work=>ok(progressReview(options,work,input.operationId??randomUUID())));
}

export function applyProgress(options,input) {
  const {digest:fingerprint,...confirmed}=structuredClone(input);
  const {expected,unit,operationId,lease,releaseLease,doneUnits,projectVersion}=confirmed;
  if(!operationId || digest(confirmed)!==fingerprint) return Promise.resolve(failure("CONFIRM_CHANGE"));
  return withActive(options,{expected,unit},async work=>{
    const verify=()=>{
      try {
        return progressReview(options,work,operationId).digest===fingerprint?ok(true):failure("STALE_PREVIEW");
      } catch(error) {return error.result??failure("WORK_UNAVAILABLE","UNKNOWN");}
    };
    unwrap(verify());
    const request={operationId,expected,digest:fingerprint,lease,releaseLease,projectVersion,
      work:{action:"progress",actor:confirmed.actor}};
    const event=coreEvent(request,"verify",work.plan.identity.actor,{unit,doneUnits,checkProofs:confirmed.checkProofs});
    const stamp=unwrap(await options.state.commit(request,[event],undefined,verify));
    return ok({stamp,doneUnits,releaseLease,...releasedLease(request)});
  });
}

async function recoveryFence(work,row) {
  const {registry,view,plan}=work;
  const {lease,expected,operationId:recoveryOf}=row.request;
  if(!lease || view.entries.some(e=>e.leaseId===lease.leaseId && e.leaseGeneration===lease.leaseGeneration)) return;
  const {identity,unit}=plan;
  const prior=view.entries.find(e=>e.recoveryOf===recoveryOf && e.expected.id===expected.id &&
    e.expected.generation===expected.generation && e.unit===unit && e.actor===identity.actor &&
    e.session===identity.session && e.workspace===identity.workspace);
  const held=prior??unwrap(await registry.transition({expected,unit,recoveryOf,session:identity.session,
    action:"claim",operationId:randomUUID(),registryVersion:view.version,leaseGeneration:0}));
  return {...identity,leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
}

// Сверка не начинает новую попытку. Для уже нанесённых отметок заново
// рассчитываем допуск и ожидаемые байты из зарегистрированного основания.
export async function recoverFinish(options,row,identity,authorize) {
  const {state}=options,{request,events}=row;
  const {expected,operationId,digest:fingerprint,effect,lease}=request;
  const event=events[0],{unit}=event;
  return lockedChange(options.root,lock=>withVerifiedBinding(options,{id:expected.id},context=>workResult(async()=>{
    const {binding}=context;
    const saved=unwrap(await state.snapshot(effect.snapshot));
    const {choice}=saved;
    requireChange(choice.input.action==="finish" && choice.input.unit===unit &&
      event.origin===effect.origin && event.identity?.workspace && same(event.lease??null,lease??null),"INVALID_RECOVERY");
    const replacements={...row.replacements};
    function current(phase) {
      lock.check();
      unwrap(authorize());
      if(!effect.origin || finishOrigin(binding,event.identity.workspace)!==effect.origin)
        unwrap(failure("ORIGINAL_WORKSPACE_REQUIRED","UNKNOWN"));
      const actual=verifyCurrent(options,binding,saved,phase);
      for(const path of choice.writes) {
        const changed=actual[path].toString("base64")===saved.after[path];
        const expected=changed?replacements[path]:effect.identities?.[path];
        if(fileIdentities(binding,[path],changed)[path]!==expected) unwrap(failure("OUTCOME_UNKNOWN","UNKNOWN"));
      }
      return actual;
    }
    const disposition=unwrap(localDisposition(saved,current("partial")));
    const proof={operationId,digest:fingerprint,status:"READY",sha256:effect.snapshot.sha256,reconciledBy:identity};
    if(disposition==="before") {
      if(row.localPhase==="written") return failure("OUTCOME_UNKNOWN","UNKNOWN");
      return state.commit(request,events,{...proof,status:"BLOCKED"},()=>{
        try {current("before");return ok(true);}
        catch(error) {return error.result??failure("OUTCOME_UNKNOWN","UNKNOWN");}
      });
    }
    if(!["writing","written"].includes(row.localPhase)) return failure("OUTCOME_UNKNOWN","UNKNOWN");
    const work=await activeWork(options,{expected,unit},context,{row,saved,disposition});
    const {plan,view}=work;
    const files=finishFiles(work);
    requireChange(same(files.saved,saved) && confirmedFinish(work.events,event,expected) &&
      taskMark(plan.tasks.find(row=>row.unitId===unit))===event.mark,"INVALID_RECOVERY");
    const original=view.entries.find(e=>e.leaseId===lease?.leaseId);
    const attempt=plan.attempts.find(a=>a.id===event.begin && a.expected.id===expected.id &&
      a.expected.generation===expected.generation);
    const verify=phase=>{
      try {
        current(phase);
        checkActive(options,plan,work.choice);
        requireChange(event.result===unitFingerprint(binding,plan,unit),"RESULT_CHANGED");
        // Исходный голос мог быть отозван или дополнен. Перед подтверждением
        // закрепляем отдельно действующий кворум за тот же результат.
        const {reviews,reviewBasis}=reviewedFinish(options,work,event.result,event.identity);
        requireChange(event.reviewBasis===reviewBasis,"RESULT_CHANGED");
        if(proof.reconciledReviews) requireChange(same(reviews,proof.reconciledReviews),"APPROVAL_CHANGED");
        else if(reviews.length) proof.reconciledReviews=reviews;
        const decision=unwrap(assessFinish(plan,plan.finishFacts,finishMeasurements(options,work),
          lease=>idleStage(options,lease,view),attempt,original));
        for(const field of ["doneUnits","checks","measurements","resolvedAttempts"])
          requireChange(same(decision[field],event[field]),"STALE_PREVIEW");
        requireChange(same(acceptedChecks(plan,[unit,...decision.doneUnits]),event.checkProofs??[]),"STALE_PREVIEW");
        if(original && request.releaseLease) requireChange(decision.releaseLease,"ACTIVE_ATTEMPT");
        return ok(true);
      } catch(error) {return error.result??failure("OUTCOME_UNKNOWN","UNKNOWN");}
    };
    unwrap(verify(disposition));
    const fence=await recoveryFence(work,row);
    if(fence) proof.recoveryLease=fence;
    if(disposition==="partial") {
      if(row.localPhase==="written") return failure("OUTCOME_UNKNOWN","UNKNOWN");
      unwrap(await writeMarks(options,binding,saved,lock,request,fence,()=>verify("partial"),replacements));
    }
    await confirmMarks(options,work,files);
    return state.commit(request,events,proof,()=>verify("after"));
  })));
}
