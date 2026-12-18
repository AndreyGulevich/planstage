import {randomUUID} from "node:crypto";
import {userInfo} from "node:os";
import {parse} from "yaml";
import {read} from "../storage/transactions.mjs";
import {installation} from "./installation.js";
import {configPath,readBoundProject,policyProof,singleObserver} from "../kernel/project.mjs";
import {createStateClient,coreEvent} from "../kernel/revisions.mjs";
import {digest,sha256,failure,operationFingerprint} from "../kernel/hash.mjs";
import {selectWork} from "../kernel/context.mjs";
import {scopeIds} from "../kernel/decision/common.mjs";
import {checkingLease} from "../kernel/decision/registry.mjs";
import {holdsLease} from "../kernel/decision/authority.mjs";
import {evaluateOutcome} from "../kernel/decision/acceptance.mjs";
import {previewClosure,previewCancelledArchive,applyCancellation,previewCancellation,withdrawClosure} from "../kernel/closure.mjs";
import {prepareChange,applyChange} from "./core-create.mjs";
import {prepareRevision,applyRevision} from "./core-revise.mjs";
import {prepareBegin,applyBegin,prepareFinish,applyFinish,prepareProgress,applyProgress} from "./core-actions.mjs";
import {accessFor,authorizeOutcome,clientOutcome} from "./core-access.mjs";
import {connectProviders,coverageExecution,coveragePlan,runCoverage} from "./core-extension-results.mjs";
import {invalidInput,operationCatalog} from "./core-catalog.mjs";
import {readCore,unsupported,ready,valueOf,withWork} from "./core-read.mjs";

// Клиент одного вызова не сохранит локальный сеанс между просмотром и
// применением. Указание клиента не является параметром запроса Core.
export const transientSession = Symbol("transientSession");
export const leaseReplay = Symbol("leaseReplay");
export const beforeRelease = Symbol("beforeRelease");
export const sessionGuard = Symbol("sessionGuard");
export const sessionActor = Symbol("sessionActor");

const same=(a,b)=>digest(a)===digest(b);
const requestKey=({expected,operationId,digest,confirmedExpected})=>({expected:confirmedExpected??expected,operationId,digest});
const workActions=new Map([["begin",[prepareBegin,applyBegin]],["finish",[prepareFinish,applyFinish]],
  ["progress",[prepareProgress,applyProgress]]]);

// Без привязки от приложения доступен только простой локальный проект.
// Требования к доверенной политике и внешним определениям не угадываем.
export async function bind(options,input,method) {
  const {root,project,source,shared,openSpec}=options;
  const raw=read(root,configPath);
  let local;
  try {local=raw===null?null:parse(raw,{maxAliasCount:0});}
  catch {return failure("CONFIG_INVALID","BLOCKED","Проверьте "+configPath);}
  if(["migration","legacyAdmission","confirmOwner","resolveAssignee","commitTransfer","registry"].some(key=>options[key]!==undefined))
    return unsupported();
  const ordinary=method==="read"&&["list","status","explore","doctor"].includes(input.action);
  if(raw!==null&&local?.version!==4) return unsupported();
  if(!local) {
    if(read(root,".planstage/config.yaml")!==null||read(root,".planflow/config.yaml")!==null) return unsupported();
    if(ordinary&&!options.projectBinding) return ready(options);
    if(["create","propose","attach"].includes(input.action)) {
      const prior=installation(root);
      if(prior.kind==="uncertain") return failure(prior.reason,"UNKNOWN");
    }
    return failure("PROJECT_MISSING","UNKNOWN","Инициализируйте проект PlanStage.");
  }
  if(options.policy!==undefined) {
    if(!options.policy || Object.getPrototypeOf(options.policy)!==Object.prototype ||
      Object.keys(options.policy).some(k=>!["constraints","declarations"].includes(k))) return failure("INVALID_POLICY");
    options.policy=structuredClone(options.policy);
  }
  const projectBinding=options.projectBinding??{root,store:root,project:local.project,projectHash:sha256(raw)};
  if(project!==undefined&&project!==projectBinding.project) return failure("PROJECT_BINDING");
  const config=valueOf(readBoundProject({...options,projectBinding},{root,store:openSpec?.store?.path??root,storeId:openSpec?.store?.id}));
  const policyHash=policyProof({...options,projectBinding},config);
  const changing=input.action==="policy";
  const accepted=changing&&options.acceptedPolicy;
  if(changing&&!accepted) return failure("POLICY_UNCONFIRMED","UNKNOWN","Укажите действующий отпечаток политики в доверенном клиенте.");
  if(config.extensions?.required?.some(id=>!options.extensions?.inspect(id)?.enabled))
    return failure("EXTENSION_REQUIRED","UNKNOWN");
  const state=options.state??createStateClient({root,project:config.project,store:projectBinding.storeId??"main",
    coordination:accepted?accepted.coordination:config.coordination,source,shared,policyHash:accepted?accepted.policyHash:policyHash});
  if((config.coordination?.registry==="shared"||shared)&&!state.shared) return failure("STATE_UNAVAILABLE","UNKNOWN");
  const policy=valueOf(await state.project());
  if(policy.policyHash!==(accepted?accepted.policyHash:policyHash)) return failure("POLICY_CHANGED");
  if(input.expected&&(input.expected.project!==config.project||input.expected.store!==(projectBinding.storeId??"main")))
    return failure("INVALID_BINDING");
  return ready({...options,state,config,projectBinding,policyHash});
}

// Асинхронный клиент повторно подтверждает доступ у каждой границы
// записи. Синхронные проверки файлов и оснований остаются под CAS.
function guarded(options,input,original) {
  const {state}=options;
  async function check() {
    const current=await accessFor(original,input,input.action==="recover"?"recover":"apply",input.expected);
    if(current.status!=="READY") return current;
    for(const k of ["actor","revisionFacts","finishFacts","outcomeFacts","workFacts","evidence","archiveFacts","proofs"])
      if(!same([options[k]],[current.value[k]])) return failure("OBSERVATION_STALE");
    const paused=options[sessionGuard]?.();
    if(paused) return paused;
    const config=readBoundProject(options);
    if(config.status!=="READY") return config;
    return ready(true);
  }
  if(!state) return options;
  function protect(target,keys) {
    const out=Object.create(target);
    for(const key of keys) Object.defineProperty(out,key,{value:async(...args)=>{
      const result=await check();
      if(result.status!=="READY") return result;
      // Последнее ожидание завершилось. До условного перехода в реестре
      // больше нет асинхронных обращений к поставщику прав.
      if(key==="transition"&&args[0].action==="release"&&options[beforeRelease]) {
        const [command,held,view]=args;
        const saved=options[beforeRelease](held,options.finishFacts,view);
        if(saved.status!=="READY") return saved;
        return target.transition(command);
      }
      return target[key](...args);
    }});
    return out;
  }
  const client=protect(state,["saveSnapshot","start","writeFinish","progressClosure","commit","register","withdraw","finishCleanup"]);
  Object.defineProperty(client,"registry",{value:who=>protect(state.registry(who),["transition","defer","switchPolicy"])});
  return {...options,state:client,recheck:check};
}

function reply(result,extra={}) {
  const data=result.status==="READY"&&Object.hasOwn(result,"value")?result.value:result;
  const response={version:1,status:"READY",reasons:[],nextActions:[],...extra,...data};
  if(response.stamp) response.generation=response.stamp.generation;
  if(response.recovery) {
    response.recovery=requestKey(response.recovery);
    response.nextActions=["recover"];
  }
  return response;
}

async function lease(options,input,apply) {
  const {expected,unit,action,operationId}=input;
  const identity={actor:options.actor.id,session:options.actor.session,workspace:options.actor.workspace};
  const registry=options.state.registry(identity);
  if(apply) {
    const prior=await options.state.outcome(expected,operationId,"lease");
    if(prior.status==="READY") {
      const row=prior.value.lease;
      if(prior.value.digest!==input.digest||!holdsLease(row,identity)||row.action!==action||
        row.unit!==unit||!same(row.expected,expected)) return failure("OPERATION_CONFLICT");
      return prior.value;
    }
    if(prior.reasons[0].code!=="OPERATION_NOT_FOUND") return prior;
    if(options[leaseReplay]) {
      options[leaseReplay].absent=true;
      // Повторное освобождение требует нового обзора занятости и новой
      // точки продолжения. Без прежнего результата снимаем только паузу.
      if(action==="release") return failure("OPERATION_NOT_FOUND");
    }
  }
  async function transition(view,held) {
    const command={action,unit,expected,operationId,session:identity.session,registryVersion:view.version,
      leaseGeneration:held?.leaseGeneration??0,...(held&&{leaseId:held.leaseId})};
    const hash=digest({command,owner:identity});
    if(!apply) return ready({operationId,digest:hash,expected,unit,lease:held,command});
    if(input.digest!==hash) return failure("STALE_PREVIEW");
    const extra=action==="release"&&options[beforeRelease]?[held,view]:[];
    return ready({stamp:expected,lease:valueOf(await registry.transition(command,...extra))});
  }
  if(action==="claim") return withWork(options,input,"claim",work=>{
    const choice=valueOf(selectWork(work.plan,options.actor,work.view.entries));
    if(!choice.canClaim) return failure("CLAIM_UNAVAILABLE");
    return transition(work.view);
  });
  const stamp=valueOf(await options.state.read(expected));
  if(!same(stamp,expected)) return failure("STALE_REVISION");
  const view=valueOf(await registry.read());
  const held=view.entries.find(e=>e.expected.id===expected.id&&e.expected.generation===expected.generation&&
    e.scope.members.includes(unit)&&holdsLease(e,identity));
  if(!held) return failure("LEASE_REQUIRED");
  if(action==="release") {
    const active=[...options.finishFacts?.working??[],...options.finishFacts?.checking??[]];
    if(active.some(id=>held.scope.members.includes(id)) || checkingLease(view,held))
      return failure("WORK_IN_PROGRESS");
  }
  return transition(view,held);
}

async function workChange(options,input,apply) {
  const {action,confirmation,digest:hash,operationId,expected,unit,...rest}=input;
  const [prepare,commit]=workActions.get(action);
  const params={...rest,expected,unit,operationId};
  if(!apply) {
    const view=valueOf(await prepare(options,params));
    return ready({...view,confirmation:view});
  }
  // Сначала проверяем исторический исход под теми же полномочиями.
  // Совпадение ID запроса само по себе не подтверждает команду.
  const prior=await options.state.operation(requestKey(input));
  if(prior.status==="READY") {
    const {phase,request,events,result,stamp}=prior.value;
    const event=events[0];
    const {digest:proof,...body}=confirmation??{};
    if(request.work?.action!==action || request.work.actor!==digest(options.actor) ||
      event.type!==(action==="progress"?"verify":action) || event.unit!==unit ||
      confirmation && (proof!==hash || digest(body)!==hash)) return failure("OPERATION_CONFLICT");
    valueOf(await options.state.read(expected));
    if(phase!=="done" || result.cleanupPending)
      return {...failure("RECOVERY_REQUIRED","UNKNOWN"),recovery:request};
    if(result.status!=="READY") return result;
    if(action==="begin") return ready({stamp,replayed:true,attempt:{...event.attempt,expected,operationId,actor:event.actor},canEdit:false});
    const {doneUnits,measurements,warnings,pending}=event;
    return ready({stamp,replayed:true,doneUnits,releaseLease:request.releaseLease,...releasedLease(request),
      ...(action==="finish" && {unit,measurements,warnings,pending})});
  }
  if(prior.reasons[0].code!=="OPERATION_NOT_FOUND") return prior;
  const view=confirmation??valueOf(await prepare(options,params));
  if(view.operationId!==operationId||view.digest!==hash||view.unit!==unit||!same(view.expected,expected))
    return failure("STALE_PREVIEW");
  return commit(options,view);
}

async function publication(options,input,apply) {
  const {expected,operationId,action}=input;
  const request=requestKey(input);
  const [preview,advance]=action==="complete"?[previewClosure,advanceClosure]:[previewCancelledArchive,advanceCancelledArchive];
  if(apply) {
    const prior=await advance(request,undefined,options);
    if(prior.reasons?.[0]?.code!=="OPERATION_NOT_FOUND") return prior;
  }
  const view=valueOf(await preview(options,expected,operationId));
  if(!apply) return ready({...view,...view.request});
  if(input.digest!==view.request.digest) return failure("STALE_PREVIEW");
  return advance(request,view.bundle,options);
}

async function withdraw(options,input,apply) {
  const {expected,operationId,originalDigest}=input;
  const request={expected,operationId,digest:originalDigest};
  const row=valueOf(await options.state.operation(request));
  if(!row.events[0].closure) return failure("OPERATION_CONFLICT");
  const {choice}=valueOf(await options.state.snapshot(row.request.effect.snapshot));
  const view={expected,operationId,originalAction:row.events[0].type,route:choice.route,reference:row.closure?.reference};
  const hash=digest({request,view,actor:options.actor});
  if(!apply) return ready({...view,digest:hash});
  if(input.digest!==hash) return failure("STALE_PREVIEW");
  return withdrawClosure(request,options);
}

async function accept(options,input,apply) {
  const {operationId,expected,subject}=input;
  const fingerprint=(decision,publication)=>digest({operationId,expected,subject,decision,actor:options.actor,publication});
  if(apply) {
    const prior=await options.state.operation(requestKey(input));
    if(prior.status==="READY") {
      const {phase,events,request,stamp}=prior.value;
      const event=events[0],decision=request.acceptance;
      if(phase!=="done" || event.type!=="accept" || !decision ||
        fingerprint(decision,event.publication)!==input.digest) return failure("OPERATION_CONFLICT");
      const access=await authorizeOutcome(options,{stamp:expected,subject},"accept");
      return access.status==="READY"?ready({stamp,decision}):access;
    }
    if(prior.reasons[0].code!=="OPERATION_NOT_FOUND") return prior;
  }
  return withWork(options,input,"accept",async work=>{
    const plan=()=>coveragePlan({...work.outcome(),subject},options);
    const result=await clientOutcome(options,plan(),options.evidence??[],"accept");
    if(result.status!=="READY") return result;
    // Повтор отдаёт ровно ту же переносимую форму решения из журнала.
    const decision=JSON.parse(JSON.stringify(result));
    const hash=fingerprint(decision,work.publication);
    if(!apply) return ready({operationId,digest:hash,expected,decision});
    if(input.digest!==hash) return failure("STALE_PREVIEW");
    const request={...requestKey(input),projectVersion:work.view.projectVersion,acceptance:decision};
    const event=coreEvent(request,"accept",options.actor.id,{basis:decision.basis,automatic:decision.automatic,
      ...(work.publication && {publication:work.publication})});
    if(work.refresh) await work.refresh();
    const verify=()=>{
      try {
        work.check();
        const current=evaluateOutcome(plan(),options.evidence??[],"accept");
        if(current.status!=="READY") return current;
        return fingerprint(current,work.publication)===hash?ready(true):failure("STALE_PREVIEW");
      } catch(error) {return error.result??failure("ACCEPT_UNAVAILABLE","UNKNOWN");}
    };
    return ready({stamp:valueOf(await options.state.commit(request,[event],undefined,verify)),decision});
  });
}

async function verify(options,input,apply) {
  const {operationId,expected,mode="final",focus}=input;
  const caller=digest({actor:options.actor,mode,focus});
  let retry,current=expected;
  if(apply) {
    const prior=await options.state.operation(requestKey(input));
    if(prior.status==="READY") {
      const {phase,events,request}=prior.value;
      if(events[0].type!=="verify" || request.verification?.caller!==caller) return failure("OPERATION_CONFLICT");
      current=valueOf(await options.state.read(expected));
      if(phase!=="done") return {...failure("OUTCOME_UNKNOWN","UNKNOWN"),recovery:request};
      const {pendingChecks}=request.verification.result;
      if(!pendingChecks?.length) return request.verification.result;
      const registered=options.extensions?.provider("checks")?.runners;
      if(!pendingChecks.every(id=>Object.hasOwn(registered??{},id))) return {...request.verification.result,recovery:request};
      if(!same({...current,stateVersion:expected.stateVersion},expected)) return failure("STALE_REVISION");
      retry=prior.value;
    } else if(prior.reasons[0].code!=="OPERATION_NOT_FOUND") return prior;
  }
  return withWork(options,{...input,expected:current},"verify",async work=>{
    const params={...options,operationId,mode,focus,after:options.finishFacts?.observations??options.evidence??[]};
    const plan=work.outcome();
    const snapshot=coveragePlan(plan,params);
    const hash=digest({operationId,expected,mode,focus,actor:options.actor,
      inputs:snapshot.facts.checkInputs,build:snapshot.facts.build,publication:work.publication});
    if(!apply) {
      const {selection,selected,decision}=await runCoverage(plan,{...params,mode:"plan",selectionMode:mode});
      if(!selection) return decision;
      return ready({operationId,expected,digest:hash,selection,selected,decision});
    }
    if(hash!==input.digest) return failure("STALE_PREVIEW");
    const {executable,decision:initial,selected}=coverageExecution(snapshot,params);
    if(!executable) return {observations:[],coverage:initial.report,status:initial.status,reasons:initial.reasons??[]};
    const confirmedInputs=digest(snapshot.facts.checkInputs);
    valueOf(await options.recheck());
    if(work.refresh) await work.refresh();
    else work.check();
    const record=mode==="final" && Object.values(snapshot.facts.checkInputs).some(check=>check.fresh);
    const units=Object.fromEntries(selected.map(row=>[row.id,[...scopeIds(snapshot.effective.graph,row.unit)]]));
    const request={...requestKey(input),projectVersion:work.view.projectVersion,
      verification:{caller,actor:digest(options.actor),fresh:record,units,...(retry&&{reconcile:operationFingerprint("plan",retry.request,retry.events)})}};
    const event=checks=>coreEvent(request,"verify",options.actor.id,{publication:work.publication,
      ...(checks&&{freshChecks:checks})});
    const currentInputs=()=>digest(coveragePlan(work.outcome(),params).facts.checkInputs);
    const guard=(expectedInputs=confirmedInputs)=>{
      try {
        work.check();
        return currentInputs()===expectedInputs?
          ready(true):failure("STALE_PREVIEW");
      } catch(error) {return error.result??failure("CHECK_UNAVAILABLE","UNKNOWN");}
    };
    valueOf(guard());
    if(!retry) {
      const prepared={...request,verification:{...request.verification,prepared:true}};
      const saved=await options.state.start(prepared,[event()],guard);
      if(saved.status!=="READY") return saved.status==="UNKNOWN"?{...saved,recovery:request}:saved;
    }
    try {
      if(work.refresh) await work.refresh();
      valueOf(await options.state.start(request,[event()],guard));
      const previous=retry?.request.verification.result;
      const {decision,observations,pendingChecks=previous?.pendingChecks}=await runCoverage(
        {...work.outcome(),freshRun:undefined},params,confirmedInputs,previous);
      if(work.refresh) await work.refresh();
      const after=currentInputs();
      const result={observations,coverage:decision.value??decision.report,status:decision.status,reasons:decision.reasons??[]};
      // Если вход изменился при выполнении, сохраняем отрицательную
      // оценку и исходные наблюдения. Свежим такой запуск не считается.
      if(after!==confirmedInputs) {
        result.inputsChanged=true;
        if(result.status==="READY") result.status="UNKNOWN";
        if(!result.reasons.some(r=>r.code==="INPUT_CHANGED"))
          result.reasons.push(...failure("INPUT_CHANGED","UNKNOWN").reasons);
      }
      if(pendingChecks?.length) {
        result.pendingChecks=pendingChecks;
        if(result.status==="READY") Object.assign(result,failure("OUTCOME_UNKNOWN","UNKNOWN"));
      }
      request.verification.result=JSON.parse(JSON.stringify(result));
      const checks=record?observations.filter(r=>!result.inputsChanged && r.fresh).map(r=>r.integrity):undefined;
      valueOf(await options.state.commit(request,[event(checks)],undefined,()=>guard(after)));
      return {...request.verification.result,...(result.pendingChecks && {recovery:request})};
    } catch(error) {
      return {...(error.result??failure("OUTCOME_UNKNOWN","UNKNOWN")),recovery:request};
    }
  });
}

// YAML предлагает новые требования. До согласования действует прежняя
// привязка. Номер из первого просмотра нужен и после остановки выдач.
async function policyChange(options,input,apply) {
  const {state,actor,config,policyHash,acceptedPolicy}=options;
  const {expectedVersion:version,operationId}=input;
  const current=valueOf(await state.project());
  if(!current.version||policyHash===current.policyHash) return failure("POLICY_UNCHANGED");
  const registry=state.registry({actor:actor.id,session:actor.session,workspace:actor.workspace});
  const command={version,operationId,policyHash,...(config.coordination&&{coordination:config.coordination})};
  const {pending,attempts,coordination}=valueOf(await registry.read());
  // Для отменённых и исключённых задач больше нет begin. Удалять их
  // остаток можно только при явном доказательстве отсутствия эффектов.
  const allowed=new Set();
  const confirm=row=>{
    if(!allowed.has(digest(row))) return;
    try {
      const result=options.confirmAttemptAbsent(structuredClone(row));
      const {absent,operationsConfirmed,proof}=result?.value??{};
      if(result?.status==="READY" && absent===true && operationsConfirmed===true &&
        typeof proof==="string" && /^[a-f0-9]{64}$/.test(proof)) return proof;
    } catch {}
  };
  if(options.confirmAttemptAbsent && coordination && (!config.coordination || config.coordination.exclusivity==="files")) {
    for(const row of attempts) {
      const {expected,id,unit}=row;
      const access=await accessFor(options,{id:expected.id,action:"history",unit},"read",expected);
      if(access.status!=="READY" || !same(actor,access.value.actor) ||
        access.value.workFacts?.allowed && access.value.workFacts.allowed[unit]!==true) continue;
      const attempt=digest(row);
      allowed.add(attempt);
      const proof=confirm(row);
      if(proof) (command.absent??=[]).push({id,expected,attempt,proof});
    }
  }
  if(pending?.request.absent) command.absent=pending.request.absent;
  const hash=digest({command,actor,acceptedPolicy,policyRevision:current.policyRevision,binding:options.projectBinding});
  if(!apply) {
    if(pending?!same(pending.request,command):current.version!==version) return failure("STALE_PROJECT");
    return ready({operationId,digest:hash,config,acceptedPolicy,command});
  }
  if(input.digest!==hash) return failure("STALE_PREVIEW");
  return registry.switchPolicy(command,confirm);
}

function change(options,input,apply) {
  const {action}=input;
  if(action==="policy") return policyChange(options,input,apply);
  if(["create","propose","attach","prepare-graph"].includes(action)) return (apply?applyChange:prepareChange)(options,input);
  if(["activate","revise"].includes(action)) return (apply?applyRevision:prepareRevision)(options,input);
  if(workActions.has(action)) return workChange(options,input,apply);
  if(["claim","renew","release"].includes(action)) return lease(options,input,apply);
  if(["complete","archive"].includes(action)) return publication(options,input,apply);
  if(action==="withdraw") return withdraw(options,input,apply);
  if(action==="accept") return accept(options,input,apply);
  if(action==="verify") return verify(options,input,apply);
  if(action==="cancel"||action==="supersede")
    return apply?applyCancellation(input,options):previewCancellation(options,input,input.operationId);
  return failure("INVALID_REQUEST");
}

/**
 * @param {import("../kernel/types.js").CoreOptions} options
 * @returns {import("../kernel/types.js").PlanStageCore}
 */
export function createPlanStageCore(options) {
  const local={id:userInfo().username,source:"local",session:randomUUID(),workspace:digest(options.root)};
  const base={...options};
  async function invoke(method,raw) {
    try {
      const input=structuredClone(raw);
      if(method==="read"&&input&&input.action===undefined) input.action="list";
      const error=invalidInput(method,input);
      if(error) return reply(error);
      if(method==="recover") input.action="recover";
      if(method==="preview") input.operationId??=randomUUID();
      if(input.action==="catalog") return reply(ready({operations:operationCatalog()}));
      if(input.action==="evaluate") return invoke("preview",input.request);
      const connected=base.extensions?connectProviders(singleObserver(base)):base;
      const project=valueOf(await bind({...connected,actor:connected.actor??local},input,method));
      // evaluate входит сюда как preview. При отсутствии сеанса сначала
      // возвращаем диагностику формата и привязки, не вызывая операцию.
      if(base[transientSession] && !connected.actor && !connected.identify &&
        (method==="preview"||method==="apply") && !["attach","create","propose","prepare-graph"].includes(input.action))
        return reply(failure("SESSION_REQUIRED","UNKNOWN",base[transientSession]));
      const client=valueOf(await accessFor(project,input,method,input.expected));
      if(base[sessionActor]&&!same(client.actor,base[sessionActor])) return reply(failure("IDENTITY_CHANGED","UNKNOWN"));
      if(method==="read") return reply(await readCore(client,input));
      const apply=method!=="preview";
      const context=apply?guarded(client,input,project):client;
      if(method==="recover") return reply(await reconcile(requestKey(input),context));
      const result=await change(context,input,apply);
      return reply(result,{action:input.action,id:input.id,operationId:input.operationId,...(apply&&{digest:input.digest})});
    } catch(error) {
      return reply(error.result??failure("CORE_UNAVAILABLE","UNKNOWN","Не удалось подтвердить состояние проекта."));
    }
  }
  return Object.freeze({read:(input={})=>invoke("read",input),preview:input=>invoke("preview",input),
    apply:input=>invoke("apply",input),recover:input=>invoke("recover",input)});
}
import {externalProof,recoveryAccess,recoveryResult,releasedLease,verificationProof} from "../kernel/recovery.mjs";
import {recoverFinish} from "./core-actions.mjs";
import {advanceClosure,advanceCancelledArchive} from "../kernel/closure.mjs";

/**
 * @param {import("../kernel/types.js").Request} input
 * @param {import("../kernel/types.js").CoreOptions} options
 * @returns {Promise<import("../kernel/types.js").CoreOperationResult<import("../kernel/types.js").CoreResult>>}
 */
export async function reconcile(input,options) {
  try {
    const {state}=options;
    const {expected,operationId,digest:fingerprint}=structuredClone(input);
    if(!expected || !operationId || !fingerprint) return failure("INVALID_REQUEST");
    if(!state) return failure("STATE_UNAVAILABLE","UNKNOWN");
    const key={expected,operationId,digest:fingerprint};
    const control=await state.project();
    if(control.status!=="READY") return control;
    const access=(unit,identity)=>recoveryAccess(options,expected,control.value.policyHash,unit,identity);
    const who=access();
    if(who.status!=="READY") return who;
    const found=await state.operation(key);
    if(found.status!=="READY") {
      const code=found.reasons?.[0]?.code;
      if(code==="OPERATION_CONFLICT" || code==="OPERATION_NOT_FOUND") {
        const message=code==="OPERATION_CONFLICT"?
          "Сверьте expected с журналом и digest с исходным запросом. Отпечаток события для recover не подходит.":
          "Сверьте operationId исходного запроса и поколение плана в expected. Исход не подтверждён.";
        return {...found,reasons:[{...found.reasons[0],message},...found.reasons.slice(1)]};
      }
      return found;
    }
    let row=found.value;
    const {unit,type}=row.events[0];
    const verify=()=>access(unit,who.value);
    const allowed=verify();
    if(allowed.status!=="READY") return allowed;
    if(type==="verify" && row.request.verification) {
      const verification=row.request.verification;
      if(row.phase!=="done" || verification.result?.pendingChecks?.length && options.resolveOutcome) {
        const checkScope=()=>{
          for(const id of new Set(Object.values(verification.units).flat())) {
            const scoped=access(id,who.value);
            if(scoped.status!=="READY") return scoped;
          }
          return verify();
        };
        const permitted=checkScope();
        if(permitted.status!=="READY") return permitted;
        const proof=await verificationProof(row,options,who.value);
        if(proof.status!=="READY") return proof;
        const saved=await state.commit(row.request,row.events,proof.value,checkScope);
        if(saved.status!=="READY") return saved;
        const updated=await state.operation(key);
        if(updated.status!=="READY") return updated;
        row=updated.value;
        const checked=checkScope();
        if(checked.status!=="READY") return checked;
      }
      const {actor,result}=row.request.verification;
      const {status,reasons}=result;
      // Полный отчёт возвращаем только исходному сеансу.
      return ready({...(actor===digest(options.actor)&&result),status,reasons,stamp:row.stamp,operationId,digest:fingerprint});
    }
    if(row.phase!=="done" || ["complete","archive"].includes(type) && row.events[0].closure) {
      let result;
      if(["complete","archive"].includes(type) && row.events[0].closure) {
        result=await (type==="archive"?advanceCancelledArchive:advanceClosure)(key,undefined,options);
      } else if(row.phase==="pending" && type==="finish") {
        result=await recoverFinish(options,row,who.value,verify);
      } else {
        const proof=await externalProof(row,options,who.value);
        if(proof.status!=="READY") return proof;
        result=await state.commit(row.request,row.events,proof.value,verify);
      }
      if(result.status!=="READY" && !["EFFECT_REJECTED","CLOSURE_WITHDRAWN"].includes(result.reasons[0]?.code)) return result;
    }
    const done=await state.operation(key);
    if(done.status!=="READY") return done;
    if(done.value.phase!=="done") return failure("OUTCOME_UNKNOWN","UNKNOWN");
    let reply;
    try {reply=await state.finishCleanup(key,who.value,verify);}
    catch {reply=failure("STATE_UNAVAILABLE","UNKNOWN");}
    if(reply.status!=="READY")
      return done.value.result.cleanupPending?failure("CLEANUP_PENDING","UNKNOWN"):reply;
    const confirmed=verify();
    if(confirmed.status!=="READY") return confirmed;
    const result=recoveryResult(reply.value.result);
    return ready({...result,...(result.status==="READY"&&releasedLease(row.request))});
  } catch {return failure("OUTCOME_UNKNOWN","UNKNOWN");}
}
