import {randomBytes} from "node:crypto";
import {userInfo} from "node:os";
import {holdsLease} from "../kernel/decision/authority.mjs";
import {singleObserver} from "../kernel/project.mjs";
import {checkpoint,saveCheckpoint} from "./core-continuation.mjs";
import {bind,createPlanStageCore,sessionGuard,beforeRelease,leaseReplay} from "./core.mjs";
import {clientTools} from "./core-desktop.mjs";
import {accessFor} from "./core-access.mjs";
import {connectProviders} from "./core-extension-results.mjs";
import {digest,failure} from "../kernel/hash.mjs";

const paused=()=>({...failure("LEASE_UNCONFIRMED","UNKNOWN","Запись остановлена. Сверьте исход и перечитайте резерв."),
  canEdit:false,nextActions:["resumeLease"]});
const sameRevision=(expected,current)=>expected&&current&&
  digest({...expected,stateVersion:current.stateVersion})===digest(current);
const confirmation=(input,{operationId,digest,confirmation})=>({...input,operationId,digest,...confirmation&&{confirmation}});


/**
 * Один экземпляр на сеанс. Признаки работы поставляет доверенное приложение,
 * а не окно браузера. maintain можно вызывать из цикла агента без таймера.
 * @param {import("../kernel/types.js").CoreClientOptions} options
 * @returns {import("../kernel/types.js").CoreClient}
 */
export function createCoreClient(options) {
  const local={id:userInfo().username,source:"local",session:randomBytes(32).toString("hex"),workspace:digest(options.root)};
  let uncertain,closed=false,inFlight=false,registryIdle;
  const base={...options,[sessionGuard]:()=>closed||uncertain?paused():undefined};
  const transient=!base.actor&&!base.identify&&!base.extensions?.provider("identity");
  if(transient) base.actor=local;
  const api=createPlanStageCore(base);
  const desktop=clientTools(base,transient);
  const reports=new Map();
  async function read(input) {
    const view=await api.read(input);
    if(view.status!=="READY"||input?.action!=="history"||!view.stamp) return view;
    try {
      const {value}=checkpoint(options.root,view.stamp);
      return value.length?{...view,continuation:value.at(-1),continuations:value}:view;
    } catch {return failure("CHECKPOINT_UNAVAILABLE","UNKNOWN");}
  }
  const monitors=new Map();
  function stop(key) {
    clearTimeout(monitors.get(key)?.timer);
    monitors.delete(key);
  }
  // Основанием для остановки служит подтверждённое освобождение именно
  // этой выдачи. Неожиданное исчезновение выдачи проверит её таймер.
  function observeRelease(result) {
    const fence=result.releasedLease;
    if(fence && monitors.get(fence.leaseId)?.lease.leaseGeneration===fence.leaseGeneration) stop(fence.leaseId);
    return result;
  }
  function watch(lease,now=lease?.now,resuming=false,retry=false) {
    if(!options.activity||!lease||closed||uncertain) return;
    const key=lease.leaseId;
    const current=monitors.get(key);
    // Новая отметка состояния не меняет ни срок опроса, ни уже запрошенный
    // ответ. Подтверждённое продление имеет собственный operationId.
    const sameLease=current&&current.lease.leaseGeneration===lease.leaseGeneration;
    if(sameLease&&!resuming&&current.lease.operationId===lease.operationId) {
      current.lease=lease;
      return;
    }
    stop(key);
    const interval=retry?100:lease.renewAt>now?lease.renewAt-now:resuming?1:
      Math.min(lease.expiresAt-now,lease.renewAt-lease.now);
    // Ручное продление меняет срок, но не отменяет вызванную activity.
    // Дожидаемся её завершения, не используя устаревшие признаки работы.
    const monitor={lease,pollAt:now+Math.max(1,interval),pending:sameLease?current.pending:undefined};
    const active=()=>monitors.get(key)===monitor&&!closed&&!uncertain;
    const step=()=>{
      const {unit,expected}=monitor.lease;
      return {id:expected.id,unit,expected};
    };
    monitor.timer=setTimeout(async()=>{
      if(!active()) return;
      if(monitor.pending) await monitor.pending;
      if(!active()) return;
      let signs;
      const done=Promise.withResolvers();
      monitor.pending=done.promise;
      try {signs=await options.activity(structuredClone(step()));}
      catch {signs={};}
      finally {monitor.pending=undefined;done.resolve();}
      if(!active()) return;

      while(inFlight) await registryIdle;
      if(!active()) return;
      const result=await maintain(step(),signs,monitor);
      if(monitors.get(key)!==monitor) return;
      if(uncertain) {
        options.onPause?.(result);
        return;
      }
      stop(key);
      if(result.status!=="READY"&&!closed&&!uncertain&&
        (inFlight||["REGISTRY_CONFLICT","STALE_PREVIEW","LEASE_UNCONFIRMED"].includes(result.reasons[0]?.code))) {
        watch(monitor.lease,monitor.pollAt,false,true);
      } else if(result.status!=="READY") options.onPause?.(result);
      else if(result.lease.leaseId===key) watch(result.lease,result.registryNow);
    },Math.min(monitor.pollAt-now,2147483647));
    monitor.timer.unref();
    monitors.set(key,monitor);
  }
  async function queueAfter(input,result) {
    // Читаем общую очередь, но никогда не запускаем предложенного соседа.
    const queue=await api.read({id:input.id,action:"next"});
    return {...result,queue,canEdit:false};
  }
  async function apply(input,automatic=false) {
    if(closed||uncertain||inFlight) return paused();
    const {id,action,expected}=input;
    const registry=["claim","release","renew"].includes(action);
    let history;
    if(action==="release") {
      // begin уже сохранил базу и область попытки в общем журнале.
      // Перед освобождением перечитываем все точки продолжения, в том
      // числе для соседних задач общего этапа.
      history=await api.read({id,action:"history"});
      if(history.status!=="READY") return history;
      if(automatic) {
        const queue=await api.read({id,action:"next"});
        if(queue.status!=="READY"||queue.choice?.action!=="release"||
          queue.choice.lease?.leaseId!==automatic.leaseId||queue.choice.lease.leaseGeneration!==automatic.leaseGeneration)
          return {...failure("STALE_PREVIEW"),queue,canEdit:false};
      }
    }
    if(uncertain||inFlight||closed) return paused();
    let unlock;
    if(registry) {
      inFlight=true;
      registryIdle=new Promise(resolve=>{unlock=resolve;});
    }
    let result;
    try {
      const executor=action==="release"?createPlanStageCore({...base,[beforeRelease]:(held,facts,view)=>{
        if(digest(history.stamp)!==digest(expected)||automatic&&
          (held.leaseId!==automatic.leaseId||facts?.runnableChecks?.some(id=>held.scope.members.includes(id))))
          return failure("STALE_PREVIEW");
        if(automatic&&options.stageIdle?.(structuredClone(held),structuredClone(view))!==true)
          return failure("WORK_IN_PROGRESS");
        return saveCheckpoint(options.root,input,held,history,reports.get(id),facts);
      }}):api;
      result=observeRelease(await executor.apply(input));
      if(registry && result.status==="UNKNOWN") {
        uncertain={input:structuredClone(input)};
        return {...paused(),reasons:result.reasons,operationId:input.operationId};
      }
    } finally {
      if(registry) {inFlight=false;unlock();}
    }
    if(result.replayed) return result;
    if(action==="verify"&&result.observations) reports.set(id,{expected,observations:result.observations});
    if(action==="verify"&&result.observations&&options.onVerification&&!uncertain&&!closed) {
      // Сохранение и повторное предъявление наблюдений принадлежат
      // доверенному приложению. Из формы клиента отчёты не принимаем.
      try {
        await options.onVerification(structuredClone({expected,operationId:input.operationId,observations:result.observations}));
      } catch {
        return {...result,...failure("EVIDENCE_UNAVAILABLE","UNKNOWN","Не удалось сохранить отчёт проверки.")};
      }
    }
    if(result.status==="READY"&&action==="release") return released(input,result);
    if(result.status==="READY"&&registry) watch(result.lease);
    const beginLease=action==="begin"&&result.attempt?.lease;
    if(result.status==="READY"&&(beginLease||monitors.size&&["begin","finish","progress"].includes(action))) {
      const current=await api.read({action:"registry",id});
      // Фиксация begin состоялась, но право правки требует подтверждения
      // именно этой выдачи даже у клиента без фонового продления.
      if(current.status!=="READY") return {...(beginLease?result:current),canEdit:false};
      for(const row of current.registry.entries) {
        const monitor=monitors.get(row.leaseId);
        if(!monitor) continue;
        if(monitor.lease.leaseGeneration!==row.leaseGeneration) stop(row.leaseId);
        else watch({...row,expected:current.stamp},current.registry.now);
      }
      if(beginLease) {
        const {now,entries,frozen}=current.registry;
        const live=!closed&&!uncertain&&!inFlight&&!frozen&&sameRevision(result.stamp,current.stamp)&&
          entries.some(row=>row.leaseId===beginLease.leaseId&&row.leaseGeneration===beginLease.leaseGeneration&&
            holdsLease(row,beginLease)&&now<row.expiresAt&&sameRevision(row.expected,current.stamp)&&
            digest(row.scope)===digest(result.attempt.scope));
        if(!live) return {...result,canEdit:false};
      }
    }
    if(result.status==="READY"&&action==="finish") {
      const queue=await api.read({id,action:"next"});
      const lease=queue.choice?.lease;
      const original=input.confirmation?.lease;
      if(original&&lease&&(lease.leaseId!==original.leaseId||lease.leaseGeneration!==original.leaseGeneration))
        return result;
      if(queue.status==="READY"&&queue.choice?.action==="release"&&lease?.scope.members.includes(input.unit)&&
        digest(queue.stamp)===digest(result.stamp)) {
        const release={action:"release",id,unit:lease.unit,expected:result.stamp};
        const preview=await api.preview(release);
        if(preview.status!=="READY"||preview.lease.leaseId!==lease.leaseId||
          preview.lease.leaseGeneration!==lease.leaseGeneration)
          return {...result,queue,canEdit:false,release:preview.status==="READY"?failure("STALE_PREVIEW"):preview};
        const cleanup=await apply(confirmation(release,preview),lease);
        return {...result,release:cleanup,canEdit:false,queue:cleanup.queue??queue,
          continuation:cleanup.continuation,nextActions:cleanup.nextActions};
      }
    }
    if(action==="begin"&&result.cleanup?.release&&result.status==="UNKNOWN") {
      // Отказ сверки мог потерять ответ на условное освобождение.
      // Сначала проверяем исход освобождения по ключу этой выдачи.
      const cmd=result.cleanup.release;
      uncertain={input:{id,unit:cmd.unit,expected,action:"release",operationId:cmd.operationId},cleanup:cmd};
      return {...result,canEdit:false,nextActions:["resumeLease"]};
    }
    if(action==="claim"&&result.status!=="READY" || action==="begin"&&result.cleanup)
      return queueAfter(input,result);
    if(uncertain) return paused();
    return result;
  }

  function released(input,result) {
    const {lease}=result;
    stop(lease.leaseId);
    let continuation;
    try {
      const {value}=checkpoint(options.root,input.expected);
      continuation=value.find(row=>row.operationId===input.operationId);
    } catch {return {...result,...failure("CHECKPOINT_UNAVAILABLE","UNKNOWN"),canEdit:false};}
    return queueAfter(input,{...result,continuation});
  }

  // Приостановившийся таймер остаётся в monitors. Перед возобновлением
  // сверяем все выдачи, в том числе в других планах этого сеанса.
  async function restart(pending,view) {
    const views=new Map([[pending.input.id,view]]);
    for(const {lease} of monitors.values()) {
      const {id}=lease.expected;
      if(!views.has(id)) views.set(id,await api.read({action:"registry",id}));
    }
    if(closed||pending!==uncertain||[...views.values()].some(row=>row.status!=="READY")) return false;
    uncertain=undefined;
    for(const [key,{lease}] of [...monitors]) {
      const current=views.get(lease.expected.id);
      const live=current.registry.entries.find(row=>row.leaseId===key&&row.leaseGeneration===lease.leaseGeneration);
      if(live&&sameRevision(lease.expected,current.stamp))
        watch({...live,expected:current.stamp},current.registry.now,true);
      else stop(key);
    }
    return true;
  }
  async function resumeLease() {
    if(!uncertain||closed||inFlight) return paused();
    inFlight=true;
    let unlock;
    registryIdle=new Promise(resolve=>{unlock=resolve;});
    try {
      const pending=uncertain;
      const {input,cleanup}=pending;
      const replay={absent:!input.digest&&!cleanup};
      // Сеанс остаётся закрыт для всех прочих записей. Изолированный
      // экземпляр может проверить и воспроизвести только сохранённую
      // команду, после штатной проверки прав и ключа в журнале Core.
      const one=createPlanStageCore({...base,[leaseReplay]:replay,
        [sessionGuard]:()=>closed||uncertain!==pending?paused():undefined});
      let result=cleanup?await releaseOutcome(base,cleanup):input.digest?await one.apply(input):await api.preview(input);
      if(cleanup&&result.reasons?.[0]?.code==="OPERATION_NOT_FOUND") {
        replay.absent=true;
        result=failure("OPERATION_NOT_FOUND");
      }
      // Занятость и лимит, как и другие отказы нового выбора, имеют
      // значение только после подтверждения отсутствия исходной записи.
      // Неопределённость при самом повторе также сохраняет паузу.
      if(result.status!=="READY"&&!(replay.absent&&result.status==="BLOCKED")) return paused();
      const view=await api.read({action:"registry",id:input.id});
      if(view.status!=="READY") return paused();
      const lease=result.lease;
      const live=lease&&view.registry.entries.find(e=>e.leaseId===lease.leaseId&&e.leaseGeneration===lease.leaseGeneration);
      if(input.action==="release"&&live) return paused();
      if(!await restart(pending,view)) return paused();
      if(result.status!=="READY") {
        const denied={...result,canEdit:false,nextActions:["next"]};
        return input.action==="claim"?queueAfter(input,denied):denied;
      }
      if(cleanup) return queueAfter(input,result);
      if(input.action==="release") return released(input,result);
      if(!live) return {...failure("LEASE_REQUIRED"),canEdit:false,nextActions:["next"]};
      if(!sameRevision(input.expected,view.stamp))
        return {...failure("STALE_REVISION"),canEdit:false,nextActions:["context"]};
      watch({...live,expected:view.stamp},view.registry.now,true);
      return {...result,lease:live,canEdit:false,nextActions:["context"]};
    } finally {inFlight=false;unlock();}
  }
  async function maintain({id,unit,expected},activity,monitor=undefined) {
    const interrupted=()=>uncertain||closed||inFlight||monitor&&monitors.get(monitor.lease.leaseId)!==monitor;
    const matches=lease=>lease.leaseId===monitor.lease.leaseId&&lease.leaseGeneration===monitor.lease.leaseGeneration;
    let stale;
    while(!interrupted()) {
      const view=await api.read({id,action:"registry"});
      if(interrupted()) return paused();
      // Соседний begin может опередить как preview, так и сам renew.
      // Повторяем лишь при строгом росте версии состояния той же выдачи.
      const current=view.status==="READY"&&sameRevision(expected,view.stamp);
      if(stale&&view.status==="READY"&&(!current||view.stamp.stateVersion<=expected.stateVersion||
        !view.registry.entries.some(matches))) return stale;
      if(current) expected=view.stamp;
      const input={id,unit,expected,action:"renew"};
      const preview=view.status==="READY"?await api.preview(input):view;
      if(interrupted()) return paused();
      let result;
      if(preview.status!=="READY") {
        if(preview.status==="UNKNOWN") uncertain={input};
        result={...preview,canEdit:false};
      } else {
        const {lease}=preview;
        if(monitor&&!matches(lease))
          return {...failure("LEASE_REQUIRED"),canEdit:false,nextActions:["next"]};
        if(view.registry.now<lease.renewAt || activity?.working!==true&&activity?.checking!==true)
          return {...preview,lease:{...lease,expected:view.stamp},registryNow:view.registry.now};
        result=await apply(confirmation(input,preview));
      }
      if(!monitor||!current||result.status!=="BLOCKED"||result.reasons[0]?.code!=="STALE_REVISION") return result;
      stale=result;
    }
    return paused();
  }
  return Object.freeze({
    read,
    preview:async input=>uncertain||closed||inFlight?paused():api.preview(input),
    apply:input=>apply(input),maintain,resumeLease,
    recover:async input=>uncertain||closed||inFlight?paused():observeRelease(await api.recover(input)),
    tools:async input=>uncertain||closed||inFlight?paused():desktop.tools(input),
    recoverDesktop:async input=>uncertain||closed||inFlight?paused():desktop.recover(input),
    close(){closed=true;for(const key of monitors.keys()) stop(key);options.desktop?.close?.();}
  });
}


// После обрыва defer не вызываем release заново. Исход принадлежит
// журналу реестра, а не журналу изменений плана.
async function releaseOutcome(options,command) {
  try {
    const {expected,unit,operationId,leaseId,leaseGeneration}=command;
    const input={id:expected.id,action:"release",expected,unit,operationId};
    const connected=options.extensions?connectProviders(singleObserver(options)):options;
    const bound=await bind(connected,input,"recover");
    if(bound.status!=="READY") return bound;
    const access=await accessFor(bound.value,input,"recover",expected);
    if(access.status!=="READY") return access;
    const {actor,state}=access.value;
    const owner={actor:actor.id,session:actor.session,workspace:actor.workspace};
    const reply=await state.registry(owner).outcome(expected,operationId);
    if(reply.status!=="READY") return reply;
    const lease=reply.value;
    if(lease.action!=="release"||lease.leaseId!==leaseId||lease.leaseGeneration!==leaseGeneration||
      Object.keys(owner).some(key=>lease[key]!==owner[key])) return paused();
    return {version:1,status:"READY",reasons:[],nextActions:[],lease};
  } catch {return paused();}
}
