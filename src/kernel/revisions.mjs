import {revisionAfter} from "./lifecycle.mjs";
import {caseSensitiveRoot} from "./project.mjs";
import {waitKey} from "./decision/links.mjs";
import {leaseScope} from "./decision/reservation.mjs";
import {overlappingPaths} from "./recovery.mjs";
import {executableUnits} from "./document.mjs";
import {cleanupLease,deferWork,checkRegistry,initialRegistry,registryView,leaseTransition,guardPlan,recordAttempts,policyTransition} from "./decision/registry.mjs";
import {pathParts,safe} from "../config/roots.mjs";
import {journalOperation,localRevisionSource} from "./store.mjs";
import {operationKey,pendingConflict} from "./operations.mjs";
import {digest,operationFingerprint,sha256} from "./hash.mjs";
import {coreEvent,latestVerification,publicationKey} from "./events.mjs";
export {coreEvent};

const ready=value=>({status:"READY",value});
const failure=(code,status="BLOCKED")=>({status,reasons:[{code,message:code}]});
class StateError extends Error {
  constructor(code,status) {super(code);this.result=failure(code,status);}
}
function check(condition,code="INVALID_REQUEST",status) {
  if(!condition) throw new StateError(code,status);
}
const hash=v=>typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
const object=v=>v!==null && typeof v==="object" && [Object.prototype,null].includes(Object.getPrototypeOf(v));
const text=v=>typeof v==="string" && v.trim().length>0;
const opId=v=>typeof v==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/.test(v);
const same=(a,b)=>digest(a)===digest(b);
const change=({project,store,id})=>({project,store,id});
const projectView=({version,policyRevision,policyHash,data})=>({version,policyRevision,policyHash,data});
const closed=plan=>["completed","cancelled","superseded"].includes(plan.status);

function validPath(path) {
  try {
    pathParts(path);
    return !/[\x00-\x1f\x7f]/.test(path);
  } catch {return false;}
}
function encode(files) {
  check(object(files));
  return Object.fromEntries(Object.entries(files).map(([path,value])=>{
    check(validPath(path) && (typeof value==="string" || value instanceof Uint8Array),"INVALID_SNAPSHOT");
    return [path,Buffer.from(value).toString("base64")];
  }));
}
function entries(encoded) {
  return Object.keys(encoded).sort().map(path=>({path,sha256:sha256(Buffer.from(encoded[path],"base64"))}));
}
export function snapshotEntries({before,after}) {
  return {before:entries(encode(before)),after:entries(encode(after))};
}

function snapshot(state,link) {
  check(hash(link?.sha256) && link.ref==="sha256:"+link.sha256,"SNAPSHOT_LINK");
  const saved=state.snapshots[link.sha256];
  check(saved,"SNAPSHOT_MISSING","UNKNOWN");
  check(digest(saved)===link.sha256,"SNAPSHOT_CORRUPT");
  return saved;
}
function verifyFiles(state,{snapshot:link,before,after}) {
  const saved=snapshot(state,link);
  for(const [manifest,files] of [[before,saved.before],[after,saved.after]]) {
    check(Array.isArray(manifest) && manifest.every(e=>validPath(e?.path) && hash(e.sha256)) &&
      same([...manifest].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),entries(files)),"SNAPSHOT_MISMATCH");
  }
}

// Номер можно выделять только при непрерывной цепочке регистраций.
// Следы в любом журнале исключают повторный старт с поколения 1.
function checkedPlan(state,key) {
  const valid=condition=>check(condition,"REGISTRATION_LOST","UNKNOWN");
  const plan=Object.hasOwn(state.changes,key.id)?state.changes[key.id]:undefined;
  const last=plan?.stamp.generation??0;
  if(plan) valid(Number.isSafeInteger(last) && last>0 && same(change(plan.stamp),change(key)));
  const registered=new Set();
  for(const [domain,journal] of [["registration",state.registrations],["plan",state.plan],["lease",state.lease]]) {
    for(const [id,{stamp,request}] of Object.entries(journal)) {
      if(stamp.id!==key.id && request.expected.id!==key.id) continue;
      const generation=stamp.generation;
      valid(same(change(stamp),change(key)) && same(change(request.expected),change(key)) &&
        Number.isSafeInteger(generation) && generation>0 && generation<=last &&
        id===operationKey(stamp,request.operationId,domain));
      if(domain==="registration") {
        valid(!registered.has(generation) && request.expected.lastGeneration===generation-1 &&
          state.plan[operationKey(stamp,request.operationId,"plan")]?.stamp.generation===generation);
        registered.add(generation);
      }
    }
  }
  valid(registered.size===last);
  return plan;
}

function lookup(state,key) {
  const plan=checkedPlan(state,key);
  const lastGeneration=plan?.stamp.generation??0;
  return {...change(key),policyRevision:state.policyRevision,lastGeneration,
    activeGeneration:plan && !closed(plan)?lastGeneration:null};
}

function current(state,key) {
  const plan=checkedPlan(state,key);
  check(plan,"PLAN_MISSING","UNKNOWN");
  check(key.generation===plan.stamp.generation,"STALE_GENERATION");
  return {...plan.stamp,policyRevision:state.policyRevision};
}

function register(state,req) {
  const {expected,operationId,snapshot,intent}=req;
  const id=operationKey(expected,operationId,"registration");
  const fingerprint=operationFingerprint("registration",req);
  const actual=lookup(state,expected);
  const prior=state.registrations[id];
  if(prior) {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    verifyFiles(state,req);
    return prior.stamp;
  }
  check(!state.registry.pending,"REGISTRY_FROZEN");
  check(same(expected,actual) && actual.activeGeneration===null,"STALE_REGISTRATION");
  check(!state.changes[expected.id]?.archivePending,"CANCELLATION_ARCHIVE_REQUIRED");
  check(hash(intent),"INVALID_INTENT");
  verifyFiles(state,req);
  check(!pendingConflict(state,expected),"RECOVERY_REQUIRED","UNKNOWN");
  const stamp={...change(expected),generation:actual.lastGeneration+1,
    revision:1,intent,stateVersion:1,policyRevision:actual.policyRevision};
  state.changes[expected.id]={stamp,status:"preparing",events:[],snapshot};
  state.registrations[id]={fingerprint,request:req,stamp};
  state.plan[operationKey(stamp,operationId,"plan")]={phase:"preparing",stamp,request:req};
  return stamp;
}

const allowed={
  prepare:["preparing"],activate:["draft"],revise:["draft","active"],
  begin:["active"],finish:["active"],lease:["active"],complete:["active"],
  cancel:["draft","active"],supersede:["draft","active"],archive:["cancelled","superseded"],
  review:["draft","active"],verify:["draft","active"],deliver:["active"],accept:["active"],
  record:["draft","active"]
};

function validateEvents(request,events) {
  check(Array.isArray(events) && events.length>0,"INVALID_EVENTS");
  events.forEach((event,index)=>{
    check(object(event) && typeof event.type==="string","INVALID_EVENT");
    const {digest:fingerprint,...contents}=event;
    check(same(event.expected,request.expected) && event.operationId===request.operationId &&
      event.subject===request.expected.id && text(event.actor) && fingerprint===digest(contents) &&
      Object.hasOwn(allowed,event.type) && (!index || event.type==="record"),"INVALID_EVENT");
  });
  const primary=events[0];
  if(primary.type==="revise" || primary.type==="activate" && primary.intent!==undefined) check(hash(primary.intent),"INVALID_INTENT");
  if(primary.type==="complete" && !(primary.closure && request.effect)) check(text(primary.receipt?.id) && hash(primary.receipt.sha256),"INVALID_RECEIPT");
  return primary;
}

function applyEvents(plan,stamp,events) {
  const {type,intent,receipt}=events[0];
  if(type!=="lease") {
    stamp.stateVersion++;
    const revision=revisionAfter(stamp,type,intent);
    if(revision!==stamp.revision) {
      stamp.revision=revision;
      stamp.intent=intent;
    }
    const statuses={prepare:"draft",activate:"active",complete:"completed",cancel:"cancelled",supersede:"superseded"};
    plan.status=statuses[type]??plan.status;
    if(type==="complete") plan.receipt=receipt;
    if((type==="cancel" || type==="supersede") && events[0].managed) plan.archivePending=true;
    if(type==="archive") delete plan.archivePending;
    plan.stamp=stamp;
    plan.events.push(...events);
  }
  return stamp;
}

// Согласованная ссылка переживает отмену её поставщика и даже
// повторное использование имени. Учитываем историю именно поколения.
function cancelledDependencies(state,plan) {
  const active=plan.events.findLast(e=>e.type==="activate" || e.type==="revise");
  if(!active?.snapshot) return [];
  const {waits}=snapshot(state,active.snapshot).choice;
  const targets=(waits?.edges??[]).filter(e=>waitKey(e.from.key)===waitKey(plan.stamp) &&
    e.to.key.project===state.project && e.to.key.store===state.store && e.to.key.id!==plan.stamp.id);
  if(!targets.length) return [];
  const cancelled=new Set(Object.values(state.plan).filter(row=>row.phase==="done" && row.result?.status==="READY" &&
    ["cancel","supersede"].includes(row.events?.[0]?.type)).map(row=>waitKey(row.stamp)));
  return targets.filter(e=>cancelled.has(waitKey(e.to.key))).map(e=>waitKey(e.to.key));
}

// Проверка занимает ключ перед первым обращением к обработчику.
// Служебная запись не меняет прогресс и не занимает место новой проверки
// с собственным ключом. Положительные доказательства появятся лишь в конце.
function updateVerificationAttempts(state,{expected,operationId,digest,verification},start) {
  const {result,units}=verification;
  // verify допустим и до begin. Связь с исходными выдачами сохраняем
  // отдельно от попыток, не создавая фиктивного начала работы.
  const registry=state.registry;
  const active=registry.verifications??=[];
  const selected=start?Object.keys(units):result.pendingChecks??[];
  const members=[...new Set(selected.flatMap(id=>units[id]))];
  const index=active.findIndex(v=>v.operationId===operationId && same(v.expected,expected));
  const [previous]=index===-1?[]:active.splice(index,1);
  if(members.length) {
    // Здесь действует та же редакция, что при запуске. Для последующих
    // передач сохраняем её пути, даже если граф успеют пересмотреть.
    const source=state.changes[expected.id].events.findLast(e=>e.type==="activate" || e.type==="revise");
    const graph=snapshot(state,source.snapshot).choice.effective.graph;
    const {executable}=executableUnits(graph).value;
    const rows=graph.units.filter(row=>members.includes(row.id));
    const paths=[...new Set(rows.flatMap(row=>row.paths??[]))];
    const pathsComplete=paths.length>0 && rows.every(row=>!executable.has(row.id) || row.paths?.length);
    const area={paths,pathsComplete};
    const leases=registry.entries.filter(lease=>(start || previous?.leases.includes(lease.leaseId)) &&
      (waitKey(lease.expected)===waitKey(expected) && lease.scope.members.some(unit=>members.includes(unit)) ||
       overlappingPaths(area,lease.scope))).map(lease=>lease.leaseId);
    active.push({expected,operationId,digest,units:members,leases,...area});
  }
  for(const a of state.registry.attempts) {
    if(waitKey(a.expected)!==waitKey(expected) || a.expected.revision!==expected.revision) continue;
    const applies=id=>units[id]?.includes(a.unit);
    if(start) {
      if(!Object.keys(units).some(applies) || a.operations?.includes(operationId)) continue;
      a.operations=[...a.operations??[],operationId];
    } else if(a.operations?.includes(operationId)) {
      if(!result.pendingChecks?.some(applies)) {
        a.operations=a.operations.filter(id=>id!==operationId);
      }
      const checks=result.observations.filter(r=>applies(r.check) && !r.report.unavailable).map(r=>r.integrity);
      a.checks=[...new Set([...a.checks??[],...checks])];
    }
  }
}

// Установить прекращение эффекта можно и после смены редакции.
// Такая сверка не выдаёт отчёт и не подтверждает свежесть проверки.
function settleVerification(state,id,request,event,proof) {
  const row=journalOperation(state,request,check);
  const {operationId,digest,verification}=request;
  check((row.phase==="checking" || row.phase==="done" && verification.result?.pendingChecks?.length) &&
    proof.verification.fingerprint===row.fingerprint && same(row.request,request) && same(row.events,[event]),
    "STALE_OPERATION");
  check(proof.operationId===operationId && proof.digest===digest && hash(proof.sha256) &&
    proof.reconciledBy && typeof proof.verification.absent==="boolean" &&
    proof.status===(proof.verification.absent?"BLOCKED":"READY"),"INVALID_PROOF");
  const {status,reasons}=failure(proof.verification.absent?"CHECK_NOT_STARTED":"CHECK_REVIEW_REQUIRED");
  const outcome={status,reasons,observations:verification.result?.observations??[]};
  const settled={...request,verification:{...verification,result:outcome}};
  const {stamp}=row;
  const result={version:1,operationId,digest,stamp,status,reasons};
  const fingerprint=operationFingerprint("plan",settled,[event]);
  state.plan[id]={phase:"done",request:settled,events:[event],stamp,result,proof,fingerprint};
  updateVerificationAttempts(state,settled,false);
  return stamp;
}

function verificationTransition(state,id,request,event,start,now,context) {
  const prior=state.plan[id];
  const {expected,operationId,verification}=request;
  const {result,...confirmation}=verification;
  check(event.type==="verify" && hash(verification.caller) && hash(verification.actor) &&
    !request.lease && !request.effect && !request.projectChange && !request.releaseLease &&
    !event.unit && !event.doneUnits && !event.checkProofs,"INVALID_VERIFICATION");
  if(prior) {
    check(prior.request.verification && prior.request.digest===request.digest &&
      same(prior.request.expected,expected) && prior.request.verification.caller===verification.caller,"OPERATION_CONFLICT");
    if(start && prior.phase==="checking" && prior.request.verification.prepared) {
      // Последняя граница перед первым вызовом. Отмена намерения
      // и разрешение запуска конкурируют за одну запись.
      check(!verification.prepared && !verification.reconcile &&
        prior.fingerprint===operationFingerprint("plan",
          {...request,verification:{...verification,prepared:true}},[event]),"OPERATION_CONFLICT");
    } else if(start) {
      // Только утраченный ответ зарегистрированного исполнителя можно
      // сверить с его журналом. Два клиента не начинают сверку одновременно.
      const saved=prior.request.verification;
      check(prior.phase==="done" && saved.result?.pendingChecks?.length && verification.reconcile===prior.fingerprint &&
        same(saved.units,verification.units) && saved.fresh===verification.fresh && saved.actor===verification.actor,
        "OUTCOME_UNKNOWN","UNKNOWN");
    } else {
      check(prior.phase==="checking" && !verification.prepared,"OUTCOME_UNKNOWN","UNKNOWN");
      const reserved={...request,verification:confirmation};
      const origin=coreEvent(request,"verify",event.actor,{publication:event.publication});
      check(prior.fingerprint===operationFingerprint("plan",reserved,[origin]),"OPERATION_CONFLICT");
    }
  } else check(start && verification.prepared && !verification.reconcile,"VERIFICATION_REQUIRED");
  const latest=current(state,expected);
  const plan=state.changes[expected.id];
  // Начало проверки требует точной версии. Прогресс независимого соседа
  // не мешает зафиксировать исход уже начатой проверки прежней версии.
  const stamp=start && !verification.reconcile?latest:{...latest,stateVersion:expected.stateVersion};
  check(plan.status==="active" && same(stamp,expected),"STALE_REVISION");
  guardPlan(state,request,event,now,context,start,prior);
  if(event.publication) {
    const {operationId,digest:hash,sha256}=event.publication;
    const owner=journalOperation(state,{expected,operationId,digest:hash},check);
    check(owner.phase!=="done" && owner.events[0].closure && owner.events[0].type==="complete" &&
      owner.closure?.stage==="published" && digest(owner.closure.publication)===sha256,"STALE_OPERATION");
  } else check(!pendingConflict(state,expected),"RECOVERY_REQUIRED","UNKNOWN");
  const events=[event],fingerprint=operationFingerprint("plan",request,events);
  const row=state.plan[id]={phase:start?"checking":"done",stamp,request,events,fingerprint};
  if(start) {
    check(!result && !event.freshChecks,"INVALID_VERIFICATION");
    // Успех прежней проверки перестаёт быть свежим с момента занятия
    // ключа. Обрыв после вызова не должен вернуть ему силу.
    if(verification.fresh && !prior) plan.events.push(coreEvent(request,"verify",event.actor,
      {publication:event.publication,checking:true,freshChecks:[]}));
  } else {
    check(["READY","UNKNOWN","BLOCKED"].includes(result?.status) && Array.isArray(result.observations) &&
      Array.isArray(result.reasons),"INVALID_VERIFICATION");
    if(verification.fresh) {
      check(same(event.freshChecks,result.observations.filter(r=>!result.inputsChanged && r.fresh).map(r=>r.integrity)) &&
        event.freshChecks.every(hash),"INVALID_VERIFICATION");
      // Запоздалый результат доступен по своему ключу. Для свежести
      // решает порядок начала, даже если ответ пришёл последним.
      if(latestVerification(plan.events,expected,event.publication)?.operationId===operationId)
        plan.events.push(event);
    } else check(!event.freshChecks,"INVALID_VERIFICATION");
    row.result={version:1,operationId,digest:request.digest,stamp,status:result.status,reasons:result.reasons};
  }
  if(!start || !prior) updateVerificationAttempts(state,request,start);
  return stamp;
}

function transition(state,request,events,start,proof,now,context) {
  const {expected,operationId,effect,projectChange}=request;
  const event=validateEvents(request,events);
  const domain=event.type==="lease"?"lease":"plan";
  const journal=state[domain];
  const id=operationKey(expected,operationId,domain);
  const prior=journal[id];
  if(request.verification) {
    if(!start && events.length===1 && proof?.verification)
      return settleVerification(state,id,request,event,proof);
    check(events.length===1 && !proof,"INVALID_VERIFICATION");
    return verificationTransition(state,id,request,event,start,now,context);
  }
  const fingerprint=operationFingerprint(domain,request,events);
  if(prior?.phase==="done") {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    check(!start,"EFFECT_ALREADY_STARTED");
    check(prior.result.status==="READY","EFFECT_REJECTED");
    return prior.stamp;
  }
  const stamp=current(state,expected);
  check(same(stamp,expected),"STALE_REVISION");
  const verification=event.type==="verify" && event.freshChecks;
  if(verification) check(Array.isArray(verification) && verification.every(hash) && !event.doneUnits &&
    !event.unit && !event.checkProofs && !request.releaseLease,"INVALID_VERIFICATION");
  const postPublication=(event.type==="accept" || verification) && event.publication;
  if(postPublication || verification) check(!prior && !start && !effect && !projectChange && !request.lease &&
    events.length===1 && request.projectVersion===state.version,"STALE_OPERATION");
  const plan=state.changes[expected.id];
  check(allowed[event.type].includes(plan.status),"INVALID_PLAN_STATUS");
  if(event.type==="archive") check(plan.archivePending && event.closure && effect,"INVALID_PLAN_STATUS");
  if(event.type==="supersede" && event.managed) {
    const target=event.replacement;
    check(target && target.id!==expected.id && target.project===expected.project && target.store===expected.store &&
      same(current(state,target),request.replacement) && ["draft","active"].includes(state.changes[target.id].status),
      "INVALID_REPLACEMENT");
  }
  if(projectChange) check(projectChange.version===state.version && object(projectChange.data),"STALE_PROJECT");
  if(proof?.recoveryLease) check(prior && request.lease && effect && proof.status==="READY","INVALID_RECOVERY");
  if(!prior || proof?.status!=="BLOCKED") guardPlan(state,request,event,now,context,start,prior,proof?.recoveryLease);
  const paths=effect?.paths??event.paths;
  check(paths===undefined || Array.isArray(paths) && paths.every(validPath),"INVALID_SCOPE");
  if(!prior || prior.phase==="preparing") check(!proof,"UNEXPECTED_PROOF");
  if(prior?.phase==="preparing") {
    check(event.type==="prepare" && !start && !effect && request.digest===prior.request.digest,"OPERATION_CONFLICT");
    verifyFiles(state,prior.request);
  } else if(prior) {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    check(!start,"OUTCOME_UNKNOWN","UNKNOWN");
    verifyFiles(state,effect);
    check(proof && proof.status!=="UNKNOWN","OUTCOME_UNKNOWN","UNKNOWN");
    check(proof.operationId===operationId && proof.digest===request.digest &&
      hash(proof.sha256) && ["READY","BLOCKED"].includes(proof.status),"INVALID_PROOF");
  } else {
    check(event.type!=="prepare","OPERATION_CONFLICT");
    if(postPublication) {
      // Повторная проверка и приёмка привязаны к единственной открытой
      // публикации. Они не меняют версию исходной операции.
      const {operationId,digest:hash,sha256}=event.publication;
      const owner=journalOperation(state,{expected,operationId,digest:hash},check);
      check(!paths && owner.phase!=="done" && owner.events[0].type==="complete" && owner.events[0].closure &&
        owner.closure?.stage==="published" && digest(owner.closure.publication)===sha256,"STALE_OPERATION");
    } else check(!pendingConflict(state,expected,paths),"RECOVERY_REQUIRED","UNKNOWN");
    check(start===Boolean(effect),"EFFECT_INTENT_REQUIRED");
    if(start) {
      check(typeof effect.external==="boolean" && !projectChange,"INVALID_EFFECT");
      verifyFiles(state,effect);
      if(event.type==="complete" && event.closure) {
        const {choice}=snapshot(state,effect.snapshot);
        check(same(choice.plan.freshRun??null,latestVerification(plan.events,expected)),"STALE_VERIFICATION");
      }
      if(paths?.length) for(const {path} of [...effect.before,...effect.after])
        check(paths.some(p=>path===p||path.startsWith(p+"/")),"INVALID_SCOPE");
      journal[id]={phase:effect.external?"external":"pending",stamp,request,events,fingerprint,paths};
      return stamp;
    }
  }
  if(event.closure) check(proof?.status==="READY","WITHDRAWAL_REQUIRED");
  const status=proof?.status==="BLOCKED"?"BLOCKED":"READY";
  if(status==="READY") {
    if(projectChange) state.data=projectChange.data;
    recordAttempts(state,event,check,request.lease);
    if(event.type==="archive") {
      const {bundle}=snapshot(state,effect.snapshot).choice;
      check(prior?.closure?.stage==="published" && bundle.cancellation && bundle.skipSpecs &&
        proof.sha256===digest(prior.closure.publication) && event.archive===bundle.archive,"INVALID_PUBLICATION");
      applyEvents(plan,stamp,events);
    } else if(event.type==="complete" && event.closure) {
      const protocol=proof?.protocol;
      check(prior?.closure?.stage==="published" && protocol && proof.sha256===digest(protocol) &&
        same(protocol.publication,prior.closure.publication) && protocol.operationId===operationId &&
        protocol.digest===request.digest && same(protocol.expected,expected),"INVALID_RECEIPT");
      check(same(protocol.freshRun??null,latestVerification(plan.events,expected,publicationKey(request,protocol.publication))),
        "STALE_VERIFICATION");
      const receipt={id:"sha256:"+proof.sha256,sha256:proof.sha256};
      const {digest:ignored,...details}=event;
      applyEvents(plan,stamp,[coreEvent(request,event.type,event.actor,{...details,receipt})]);
    } else if(event.type==="finish" && proof?.reconciledReviews) {
      check(proof.reconciledBy && Array.isArray(proof.reconciledReviews),"INVALID_RECOVERY");
      const {digest:ignored,...details}=event;
      applyEvents(plan,stamp,[coreEvent(request,event.type,event.actor,
        {...details,reconciledBy:proof.reconciledBy,reconciledReviews:proof.reconciledReviews})]);
    } else if(postPublication || verification) plan.events.push(event);
    else applyEvents(plan,stamp,events);
  }
  const result={version:1,status,operationId,digest:request.digest,stamp,
    reasons:status==="READY"?[]:failure("EFFECT_REJECTED").reasons,
    ...(event.type==="complete" && status==="READY" && {receipt:plan.receipt})};
  if(status==="READY" && proof?.recoveryLease && proof.reconciledBy) {
    if(state.registry.coordination.registry==="local") cleanupLease(state,{request,proof,result},now,check);
    else result.cleanupPending=true;
  } else if(status==="READY" && request.releaseLease && request.separateRelease && !proof?.recoveryLease)
    result.cleanupPending=true;
  journal[id]={phase:"done",stamp,request,events,fingerprint,result,...(proof && {proof}),
    ...(prior?.closure && {closure:prior.closure})};
  return status==="READY"?stamp:failure("EFFECT_REJECTED");
}

// Единственная точка записи проекта. После проигранной гонки решение
// вычисляется заново на новом снимке, включая проверку версии и статуса.
// Обрыв связи не повторяет запись, исход запрашивается отдельно по ID.
/**
 * @param {import("./types.js").StateClientOptions} options
 * @returns {import("./types.js").StateClient}
 */
export function createStateClient({root,project,store,source,shared=false,coordination,policyHash}) {
  const required=shared || coordination?.registry==="shared" || source!==undefined;
  let backend=source;
  const context={
    check,current,shared:source!=null,
    cancelledDependencies,
    caseSensitive:()=>caseSensitiveRoot(root)===true && (coordination?.registry==="local"||source?.caseSensitive===true),
    settings:(state,link)=>snapshot(state,link).choice.effective?.coordination,
    completePaths:paths=>Array.isArray(paths)&&paths.length&&paths.every(path=>{
      try {return validPath(path)&&Boolean(safe(root,path));} catch {return false;}
    }),
    scope(state,plan,unit,event) {
      const current=event??plan.events.findLast(e=>e.type==="activate"||e.type==="revise");
      check(current?.snapshot,"REVISION_SNAPSHOT","UNKNOWN");
      const graph=snapshot(state,current.snapshot).choice.effective?.graph;
      return leaseScope(graph,unit,state.registry.coordination.exclusivity,check,path=>safe(root,path));
    }
  };
  async function access(key,write,run,verify,timed=false) {
    try {
      check(policyHash!==undefined,"POLICY_UNCONFIRMED","UNKNOWN");
      check(text(project) && text(store) && hash(policyHash),"INVALID_BINDING");
      if(key!==null) check(key?.project===project && key.store===store && typeof key.id==="string" &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key.id),"INVALID_BINDING");
      if(!required) backend??=localRevisionSource(root);
      check(backend,"STATE_UNAVAILABLE","UNKNOWN");
      for(let attempt=0;attempt<4;attempt++) {
        const raw=await backend.read();
        if(raw!==null) check(object(raw?.state) && raw.checksum===digest(raw.state),"JOURNAL_CORRUPT","UNKNOWN");
        const state=raw===null?{format:1,project,store,version:0,policyRevision:1,policyHash,
          registry:initialRegistry(coordination,check),data:{},snapshots:{},changes:{},registrations:{},plan:{},lease:{}}:structuredClone(raw.state);
        check(state.format===1 && project===state.project && store===state.store,"INVALID_BINDING");
        check(state.policyHash===policyHash,"POLICY_CHANGED");
        checkRegistry(state,coordination,check);
        let value,prepared=false;
        // Общее наблюдение сохраняется отдельно от проекта. Даже отказ
        // или исключение при проверке входов не должны откатить границу.
        function observe(now,floor) {
          check(Number.isSafeInteger(now)&&now>=0,"CLOCK_UNKNOWN","UNKNOWN");
          check(now>=floor,"CLOCK_ROLLBACK","UNKNOWN");
          const observed=backend.observeTime(now,floor);
          check(observed!==false,"CLOCK_ROLLBACK","UNKNOWN");
          check(observed===true,"CLOCK_UNKNOWN","UNKNOWN");
          return now;
        }
        function prepare(now) {
          check(!prepared,"STATE_UNAVAILABLE","UNKNOWN");
          prepared=true;
          if(timed) {
            observe(now,state.registry.observed);
            if(verify) {
              let guard;
              try {guard=verify();}
              finally {now=observe(backend.time(),now);}
              if(guard?.status!=="READY") {
                value=guard?.reasons?guard:failure("INPUT_UNAVAILABLE","UNKNOWN");
                return null;
              }
            }
          }
          value=run(state,raw===null,now);
          if(!write || raw!==null && raw.checksum===digest(state)) return null;
          state.version++;
          state.registryDigest=digest(state.registry);
          const next=JSON.parse(JSON.stringify(state));
          return {checksum:digest(next),state:next};
        }
        const expected=raw?.checksum??null;
        let saved;
        if(timed) {
          check(typeof backend.time==="function"&&typeof backend.observeTime==="function"&&typeof backend.compareAndSwapTimed==="function",
            "CONDITIONAL_TIME_REQUIRED","UNKNOWN");
          if(!write) {
            prepare(await backend.time());
            return ready(value);
          }
          saved=await backend.compareAndSwapTimed(expected,prepare);
        } else {
          const next=prepare();
          if(!next) return ready(value);
          const guard=verify?.();
          if(verify && guard?.status!=="READY") return guard?.reasons?guard:failure("INPUT_UNAVAILABLE","UNKNOWN");
          saved=await backend.compareAndSwap(expected,next);
        }
        if(saved===true && prepared) return ["BLOCKED","UNKNOWN"].includes(value?.status)?value:ready(value);
        check(saved===false,"STATE_UNAVAILABLE","UNKNOWN");
      }
      return failure("STATE_BUSY","UNKNOWN");
    } catch(error) {
      return error instanceof StateError?error.result:failure("STATE_UNAVAILABLE","UNKNOWN");
    }
  }
  function operation(input,run,events,proof,verify) {
    let req,records,evidence;
    try {[req,records,evidence]=structuredClone([input,events,proof]);}
    catch {return Promise.resolve(failure("INVALID_REQUEST"));}
    const timed=Boolean(records?.[0]?.closure || records?.[0]?.publication || (verify && records?.[0]?.type==="finish") || coordination && (req?.lease ||
      ["begin","finish","revise","accept","complete","cancel","supersede"].includes(records?.[0]?.type)));
    return access(req?.expected,true,(state,fresh,now)=>{
      check(opId(req?.operationId) && hash(req.digest));
      return run(state,req,records,evidence,now,context);
    },verify,timed);
  }
  function lookupOperation(state,input) {
    check(opId(input.operationId) && hash(input.digest));
    checkedPlan(state,input.expected);
    const row=journalOperation(state,input,check);
    validateEvents(row.request,row.events);
    if(["external","pending"].includes(row.phase)) verifyFiles(state,row.request.effect);
    if(row.closure?.prepared) snapshot(state,row.closure.prepared);
    if(row.events[0].closure && row.phase==="done" && row.result.status==="BLOCKED") {
      verifyFiles(state,row.request.effect);
      check(row.result.reasons?.[0]?.code==="CLOSURE_WITHDRAWN" && row.proof?.absent===true &&
        text(row.proof.reason) && row.proof.reason===row.result.reasons[0].message &&
        row.closure?.stage!=="published","JOURNAL_CORRUPT","UNKNOWN");
    }
    if(row.events[0].closure && row.events[0].type==="archive" && row.result?.status==="READY")
      check(row.closure?.stage==="published" && row.proof?.sha256===digest(row.closure.publication),
        "JOURNAL_CORRUPT","UNKNOWN");
    if(row.events[0].closure && row.events[0].type==="complete" && row.result?.status==="READY")
      check(row.proof?.protocol && digest(row.proof.protocol)===row.result.receipt?.sha256,"JOURNAL_CORRUPT","UNKNOWN");
    return row;
  }
  return {
    shared:source!=null,
    // Ищем в истории поколения, поскольку то же имя могло быть занято
    // новым изменением. Локальный каталог для этого не требуется.
    closureReceipt(key,{includeStamp=false}={}) {
      const expected=structuredClone(key);
      return access(expected,false,state=>{
        const plan=checkedPlan(state,expected);
        const entries=Object.values(state.plan).filter(row=>row.stamp.id===expected.id &&
          row.stamp.generation===expected.generation && row.phase==="done" &&
          row.result?.status==="READY" && row.events?.[0]?.type==="complete");
        const current=plan?.stamp.generation===expected.generation;
        check(entries.length<=1 && (!current || (plan.status==="completed")===Boolean(entries.length)),
          "JOURNAL_CORRUPT","UNKNOWN");
        if(!entries.length) return null;
        const row=lookupOperation(state,entries[0].request);
        const receipt=row.result.receipt;
        check(text(receipt?.id) && hash(receipt.sha256) && (!current || same(plan.receipt,receipt)),
          "JOURNAL_CORRUPT","UNKNOWN");
        return {id:receipt.id,sha256:receipt.sha256,...(includeStamp && {stamp:row.stamp})};
      });
    },
    operation(input) {
      const key=structuredClone(input);
      return access(key?.expected,false,state=>lookupOperation(state,key));
    },
    // Обработчик исполняется однократно под условной блокировкой
    // источника. Проверка перед каждой заменой не даёт дописать файлы
    // по истёкшему праву даже посреди многофайловой операции.
    async writeFinish(input,recoveryLease,verify,prepareFiles,write) {
      const key=structuredClone(input),fence=structuredClone(recoveryLease);
      const step=prepare=>access(key?.expected,true,(state,fresh,now)=>{
        const row=lookupOperation(state,{...key,expected:key.confirmedExpected??key.expected});
        const {request,events}=row;
        check(row.phase==="pending" && row.localPhase!=="written" && events[0].type==="finish" &&
          same(request,key) && same(current(state,key.expected),key.expected),"INVALID_RECOVERY");
        const guard=()=>{
          const time=backend.time();
          check(Number.isSafeInteger(time) && time>=now && backend.observeTime(time,now)===true,"CLOCK_UNKNOWN","UNKNOWN");
          now=time;
          guardPlan(state,{...request,releaseLease:false},events[0],now,context,false,row,fence);
        };
        guard();
        if(prepare) {
          // Отличаем потерю ответа start до первого обращения к файлам
          // от прерывания внутри подтверждённой локальной записи.
          const replacements=prepareFiles(guard);
          const paths=snapshot(state,request.effect.snapshot).choice.writes;
          check(object(replacements) && paths.every(path=>hash(replacements[path])),"INVALID_RECOVERY");
          row.replacements=structuredClone(replacements);
          row.localPhase="writing";
          return true;
        }
        check(row.localPhase==="writing","OUTCOME_UNKNOWN","UNKNOWN");
        check(write(guard)===true,"OUTCOME_UNKNOWN","UNKNOWN");
        guard();
        row.localPhase="written";
        return true;
      },verify,true);
      const prepared=await step(true);
      return prepared.status==="READY"?step(false):prepared;
    },
    // Подтверждение остановки условно относительно стадии: если за
    // время сверки появились MR или публикация, повторить наблюдение.
    withdraw(input,previous,evidence,verify) {
      const [key,prior,proof]=structuredClone([input,previous,evidence]);
      return access(key?.expected,true,state=>{
        const row=lookupOperation(state,key);
        const {request,events}=row;
        const {expected,operationId,digest:fingerprint}=key;
        check(row.phase!=="done" && events[0].closure && ["complete","archive"].includes(events[0].type) &&
          same(current(state,expected),expected) && same(row.closure??null,prior??null) &&
          row.closure?.stage!=="published","STALE_OPERATION");
        check(text(proof.reason) && hash(proof.sha256) && proof.absent===true && proof.history===true &&
          ["processes","jobs","queues","requests"].every(key=>proof.stopped?.[key]===true) &&
          proof.reconciledBy && (!prior?.reference || prior.reference===proof.reference),"INVALID_PROOF");
        const event=coreEvent(request,"withdraw",proof.reconciledBy.actor,{
          reason:proof.reason,identity:proof.reconciledBy,snapshot:request.effect.snapshot,evidence:proof.sha256});
        const stamp=applyEvents(state.changes[expected.id],{...expected},[event]);
        const result={version:1,operationId,digest:fingerprint,stamp,status:"BLOCKED",
          reasons:[{code:"CLOSURE_WITHDRAWN",message:proof.reason}]};
        Object.assign(row,{phase:"done",stamp,result,proof});
        return {result};
      },verify,true);
    },
    // Каждый переход сверяет ту же защищённую операцию. Подготовленные
    // байты сохраняем до первого обращения к поставщику или записи файла.
    progressClosure(input,previous,next,verify,write) {
      const [key,prior,update]=structuredClone([input,previous,next]);
      return access(key?.expected,true,(state,fresh,now)=>{
        const row=lookupOperation(state,key);
        const {request,events}=row;
        check(row.phase!=="done" && ["complete","archive"].includes(events[0].type) && events[0].closure &&
          same(current(state,key.expected),key.expected) && same(row.closure??null,prior??null),"STALE_OPERATION");
        guardPlan(state,request,events[0],now,context,false,row);
        const {stage,prepared,reference,publication}=update;
        if(!prior) {
          check(stage===(request.effect.external?"waiting":"writing") && prepared,"INVALID_PUBLICATION");
          const original=snapshot(state,request.effect.snapshot);
          check(same(original.before,prepared.before) &&
            same(original.choice.bundle.after,entries(prepared.after)),"SNAPSHOT_MISMATCH");
          const sha=digest(prepared);
          state.snapshots[sha]=prepared;
          row.closure={stage,prepared:{ref:"sha256:"+sha,sha256:sha}};
        } else if(stage==="waiting") {
          check(prior.stage==="waiting" && text(reference) && (!prior.reference||prior.reference===reference),"STALE_OPERATION");
          row.closure.reference=reference;
        } else {
          check(stage==="published" && publication && (!prior.reference || prior.reference===publication.reference) &&
            (prior.stage!=="published" || prior.publication.merge===publication.merge),"STALE_OPERATION");
          if(write) {
            check(prior.stage==="writing" && !request.effect.external,"INVALID_PUBLICATION");
            publication.identities=write();
            check(object(publication.identities),"INVALID_PUBLICATION");
          } else check(prior.stage!=="writing","OUTCOME_UNKNOWN","UNKNOWN");
          row.closure={...prior,stage,publication,reference:publication.reference};
        }
        return row.closure;
      },verify,true);
    },
    finishCleanup(input,identity,verify) {
      const key=structuredClone(input),actor=structuredClone(identity);
      return access(key?.expected,true,(state,fresh,now)=>{
        const row=lookupOperation(state,key);
        check(row.phase==="done","OUTCOME_UNKNOWN","UNKNOWN");
        if(row.result.cleanupPending) cleanupLease(state,row,now,check);
        if(actor && !same(actor,row.proof?.reconciledBy??null)) {
          row.reconciledBy??=[];
          if(!row.reconciledBy.some(previous=>same(previous,actor))) row.reconciledBy.push(actor);
        }
        return {result:row.result};
      },verify,Boolean(coordination));
    },
    registry(identity) {
      const owner=structuredClone(identity);
      return {
        read:()=>access(null,false,(state,fresh,now)=>registryView(state,now,check),undefined,true),
        defer(input) {
          const cmd=structuredClone(input);
          return access(cmd?.expected,true,(state,fresh,now)=>{
            if(cmd.release) check(opId(cmd.release.operationId));
            return deferWork(state,now,cmd,owner,context);
          },undefined,true);
        },
        transition(input) {
          const cmd=structuredClone(input);
          return access(cmd?.expected,true,(state,fresh,now)=>{
            check(opId(cmd?.operationId));
            return leaseTransition(state,now,cmd,owner,context);
          },undefined,true);
        },
        outcome:(key,id)=>access(key,false,state=>{
          check(opId(id));
          const lease=state.lease[operationKey(key,id,"lease")]?.result?.lease;
          check(lease,"OPERATION_NOT_FOUND","UNKNOWN");
          return lease;
        }),
        async switchPolicy(input,confirm) {
          const request=structuredClone(input);
          const step=freeze=>access(null,true,(state,fresh,now)=>{
            check(opId(request?.operationId)&&hash(request.policyHash),"INVALID_POLICY");
            return policyTransition(state,now,request,context,freeze,confirm);
          },undefined,true);
          const result=await step(true);
          return result.status==="READY"&&result.value.draining?step(false):result;
        }
      };
    },
    project:()=>access(null,false,projectView),
    setPolicy:(version,nextHash,data)=>access(null,true,(state,fresh)=>{
      check(!state.registry.pending,"REGISTRY_FROZEN");
      check(version===state.version,"STALE_PROJECT");
      check(hash(nextHash) && (data===undefined || object(data)),"INVALID_POLICY");
      check(!pendingConflict(state,{}),"RECOVERY_REQUIRED","UNKNOWN");
      if(!fresh && nextHash===state.policyHash && (data===undefined || same(data,state.data))) return projectView(state);
      if(data!==undefined) state.data=data;
      if(nextHash!==state.policyHash) {
        state.policyHash=nextHash;
        state.policyRevision++;
      }
      return {...projectView(state),version:state.version+1};
    }),
    saveSnapshot:({before,after,choice})=>access(null,true,state=>{
      check(object(choice),"INVALID_SNAPSHOT");
      const saved={before:encode(before),after:encode(after),choice};
      const checksum=digest(saved);
      state.snapshots[checksum]=saved;
      return {ref:"sha256:"+checksum,sha256:checksum};
    }),
    snapshot:link=>access(null,false,state=>snapshot(state,link)),
    list:()=>access(null,false,state=>Object.keys(state.changes).sort()),
    lookup:key=>access(key,false,state=>lookup(state,key)),
    register:req=>operation(req,register),
    registration:(key,id)=>access(key,false,state=>{
      const row=state.registrations[operationKey(key,id,"registration")];
      check(row,"REGISTRATION_MISSING","UNKNOWN");
      verifyFiles(state,row.request);
      return {request:row.request,stamp:row.stamp};
    }),
    read:key=>access(key,false,state=>current(state,key)),
    inspect:key=>access(key,false,state=>{
      const stamp=current(state,key);
      const pending=[...Object.values(state.plan),...Object.values(state.lease)]
        .filter(row=>row.stamp.id===key.id && !["done","checking"].includes(row.phase));
      const plan=state.changes[key.id];
      const cancelled=cancelledDependencies(state,plan);
      return {...plan,stamp,pending,projectVersion:state.version,...(cancelled.length && {cancelled})};
    }),
    // Для finish снимок и намерение занимают одну версию. Проигранная
    // гонка с политикой не оставляет ни записи, ни бесхозного снимка.
    start(req,events,verify,saved) {
      const copy=structuredClone(saved);
      return operation(req,(state,request,records,proof,now,ctx)=>{
        if(copy) {
          const ref=request.effect?.snapshot;
          check((records?.[0]?.type==="finish" || ["complete","archive"].includes(records?.[0]?.type) && records[0].closure) && ref?.sha256===digest(copy),"INVALID_SNAPSHOT");
          state.snapshots[ref.sha256]=copy;
        }
        return transition(state,request,records,true,proof,now,ctx);
      },events,undefined,verify);
    },
    commit:(req,events,proof,verify)=>operation(req,(state,request,records,evidence,now,ctx)=>transition(state,request,records,false,evidence,now,ctx),events,proof,verify),
    outcome:(key,id,domain="plan")=>access(key,false,state=>{
      check(["plan","lease"].includes(domain) && opId(id));
      const row=state[domain][operationKey(key,id,domain)];
      check(row?.phase==="done",row?"OUTCOME_UNKNOWN":"OPERATION_NOT_FOUND","UNKNOWN");
      return row.result;
    })
  };
}
