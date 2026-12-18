import {digest,failure,operationFingerprint} from "./hash.mjs";
import {waitKey} from "./decision/links.mjs";
import {pathsIntersect} from "./decision/reservation.mjs";

const ok=value=>({status:"READY",value});
const modes=["continue","transfer","isolate"];

// Несколько рёбер одного пересмотра применяются одновременно. Неизменные
// ID переходят в следующую редакцию без явной записи о соответствии.
export function successors(attempt,plan) {
  let ids=attempt.remaining?.units??[attempt.unit];
  let revision=attempt.remaining?.expected.revision??attempt.expected.revision;
  for(const event of plan.revisions??[]) {
    if(event.expected.revision<revision) continue;
    if(revision!==event.expected.revision || !Array.isArray(event.history)) break;
    ids=[...new Set(ids.flatMap(id=>{
      // Исключение из графа не является подтверждением отсутствия
      // правок. Повторно введённое имя не наследует исключённую часть.
      if(event.exclusions?.some(row=>row.from===id)) return [null];
      const links=event.history.filter(row=>row.from===id && row.fromRevision===revision && row.toRevision===revision+1);
      return links.length?links.map(row=>row.to):[id];
    }))];
    revision++;
  }
  return revision===plan.stamp.revision?ids:null;
}

export function overlappingPaths(left,right,caseSensitive=false) {
  return !left.paths?.length || left.pathsComplete!==true || !right.pathsComplete || !right.paths?.length ||
    pathsIntersect(right.paths,left.paths,caseSensitive);
}

export function relevantAttempts(plan,scope) {
  const found=[];
  for(const attempt of plan.attempts) {
    const {expected}=attempt;
    const local=waitKey(expected)===waitKey(plan.stamp);
    const targets=local?successors(attempt,plan):[];
    const sameTree=local && (!targets || targets.some(id=>scope.members.includes(id)||scope.ancestors.includes(id)) ||
      attempt.scope?.members.includes(scope.unit) || attempt.scope?.ancestors.includes(scope.unit));
    if(sameTree || overlappingPaths(attempt,scope,plan.caseSensitive && attempt.caseSensitive))
      found.push({attempt,targets});
  }
  return found;
}

// Проверку можно запустить до первого begin, когда попытки ещё нет.
// При пересмотре используем те же связи между единицами, что и при передаче.
export function verificationKeys(plan,scope) {
  return (plan.verifications??[]).filter(row=>overlappingPaths(row,scope) ||
    waitKey(row.expected)===waitKey(plan.stamp) && row.units.some(unit=>{
      const targets=successors({expected:row.expected,unit},plan);
      return !targets || targets.some(id=>id===null || scope.members.includes(id));
    })).map(({expected,operationId,digest})=>({expected,operationId,digest}));
}

export function recoveryBasis(plan,scope,rows=relevantAttempts(plan,scope)) {
  const {revision,intent,policyRevision}=plan.stamp;
  const pending=verificationKeys(plan,scope);
  return digest({revision,intent,policyRevision,scope,rows,...(pending.length && {pending})});
}

/**
 * Наблюдения собирает клиент после отбора незавершённых попыток по всему проекту.
 * @param {import("./types.js").Stamp} expected
 * @param {string} unit
 * @param {import("./types.js").Attempt[]} attempts
 * @returns {import("./types.js").CoreOperationResult<import("./types.js").ResumeView>}
 */
export function inspectAttempts(expected,unit,attempts) {
  const previous=[],reasons=[];
  let mode="continue";
  for(const row of attempts) {
    const {expected:origin,id,observation,targets}=row;
    if(!origin || origin.project!==expected.project || origin.store!==expected.store || targets===null ||
       !row.baseline || !row.session || !row.workspace) {
      reasons.push({target:id,status:"UNKNOWN",code:"ATTEMPT_HISTORY",message:"Восстановите историю и исходную область "+id});
      continue;
    }
    if(row.localError) {
      reasons.push({...row.localError,target:id});
      continue;
    }
    const proof=observation?.value;
    if(observation?.status==="BLOCKED") {
      reasons.push({target:id,status:"BLOCKED",code:"ATTEMPT_CONFLICT",message:"Устраните конфликт и повторите сверку "+id});
    } else if(observation?.status!=="READY" || !modes.includes(proof?.mode) || !/^[a-f0-9]{64}$/.test(proof?.proof) ||
        row.operations?.length) {
      reasons.push({target:id,status:"UNKNOWN",code:"ATTEMPT_UNAVAILABLE",
        message:"Восстановите доступ к исходной копии и подтвердите исход операций "+id});
    } else {
      if(modes.indexOf(proof.mode)>modes.indexOf(mode)) mode=proof.mode;
      const own=waitKey(origin)===waitKey(expected) && targets?.includes(unit);
      const transferred=own && proof.mode!=="isolate" && proof.complete===true;
      const full=transferred && targets.length===1;
      const remaining=transferred && !full?{expected,units:targets.filter(id=>id!==unit)}:undefined;
      previous.push({id,expected:origin,unit:row.unit,mode:proof.mode,proof:proof.proof,full,
        ...(remaining&&{remaining})});
    }
  }
  if(reasons.length) return {status:reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":"UNKNOWN",mode:"manual",reasons};
  return ok({mode,previous,resolvedAttempts:previous.filter(row=>row.full).map(row=>row.id)});
}

import {workIdentity} from "./decision/authority.mjs";
import {policyProof,readBoundProject} from "./project.mjs";

// Удостоверение всегда принадлежит тому, кто выполняет сверку. События
// исходной операции не служат удостоверением или подтверждением прав.
export function recoveryAccess(options,expected,policyHash,unit,identity) {
  const {root,projectBinding,actor,identitySource,identityServer,workFacts}=options;
  const who=workIdentity(actor,{stamp:expected,identitySource,server:identityServer,
    now:(options.now?.()??new Date()).toISOString()},"recover");
  if(who.status!=="READY") return who;
  if(identity && digest(identity)!==digest(who.value)) return failure("IDENTITY_CHANGED");
  if(!projectBinding) return failure("PROJECT_UNCONFIRMED","UNKNOWN");
  if(expected.project!==projectBinding.project || expected.store!==(projectBinding.storeId??"main"))
    return failure("INVALID_BINDING");
  const config=readBoundProject(options);
  if(config.status!=="READY") return config;
  if(policyHash!==policyProof(options,config.value) ||
    config.value.coordination?.registry==="shared" && !options.state.shared) return failure("POLICY_CHANGED");
  if(unit && workFacts?.allowed && workFacts.allowed[unit]!==true)
    return failure("ACTION_DENIED",workFacts.allowed[unit]===false?"BLOCKED":"UNKNOWN");
  return who;
}

// Сравнение по каждому пути нужно и для архива. Отсутствие файла
// эквивалентно удалению, только если это предусмотрено снимком.
export function localDisposition(snapshot,present) {
  let old=false,updated=false;
  const {before,after}=snapshot;
  for(const path of new Set([...Object.keys(before),...Object.keys(after),...Object.keys(present)])) {
    const bytes=present[path]?.toString("base64");
    if(bytes!==before[path] && bytes!==after[path]) return failure("CHANGE_CHANGED");
    if(before[path]!==after[path]) {
      if(bytes===before[path]) old=true;
      else updated=true;
    }
  }
  if(!old && !updated) return failure("OUTCOME_UNKNOWN","UNKNOWN");
  return ok(old?updated?"partial":"before":"after");
}

// Разрешено только чтение у поставщика. Отрицательный ответ без
// доказательства отсутствия эффекта и невозможности поздней записи
// не позволяет освободить область. Голоса и закрытие здесь не исполняются.
export async function externalProof(row,options,identity) {
  const {operationId,digest:fingerprint,expected}=row.request;
  if(row.phase!=="external" || row.events[0].type!=="deliver" || row.request.lease)
    return failure("RECOVERY_REQUIRED","UNKNOWN");
  const result=await options.resolveOutcome?.(operationId,"deliver");
  if(!result || result.final!==true || !["READY","BLOCKED"].includes(result.status) ||
    result.status==="BLOCKED" && result.absent!==true || result.status==="READY" && result.absent===true ||
    !/^[a-f0-9]{64}$/.test(result.sha256)) return failure("OUTCOME_UNKNOWN","UNKNOWN");
  if(result.operationId!==operationId || result.digest!==fingerprint ||
    !result.expected || digest(result.expected)!==digest(expected)) return failure("OPERATION_CONFLICT");
  return ok({operationId,digest:fingerprint,status:result.status,sha256:result.sha256,reconciledBy:identity});
}

// Сверка проверки не запускает обработчик от имени прежнего участника.
// До разрешения запуска достаточно самого условного намерения. После
// него доверенный источник подтверждает окончательный исход всей операции.
export async function verificationProof(row,options,identity) {
  const {operationId,digest:hash,expected,verification}=row.request;
  const fingerprint=operationFingerprint("plan",row.request,row.events);
  const proof={operationId,digest:hash,reconciledBy:identity};
  if(row.phase==="checking" && verification.prepared)
    return ok({...proof,status:"BLOCKED",sha256:fingerprint,verification:{fingerprint,absent:true}});
  const outcome=await options.resolveOutcome?.(operationId,"verify");
  if(!outcome || outcome.final!==true || !["READY","BLOCKED"].includes(outcome.status) ||
    outcome.absent!==(outcome.status==="BLOCKED") || !/^[a-f0-9]{64}$/.test(outcome.sha256))
    return failure("OUTCOME_UNKNOWN","UNKNOWN");
  if(outcome.operationId!==operationId || outcome.digest!==hash || !outcome.expected ||
    digest(outcome.expected)!==digest(expected)) return failure("OPERATION_CONFLICT");
  return ok({...proof,status:outcome.status,sha256:outcome.sha256,verification:{fingerprint,absent:outcome.absent}});
}

export function releasedLease({releaseLease,lease}) {
  if(!releaseLease || !lease) return {};
  const {leaseId,leaseGeneration}=lease;
  return {releasedLease:{leaseId,leaseGeneration}};
}

export function recoveryResult(result) {
  const {operationId,digest,stamp,status,receipt}=result;
  if(result.reasons[0]?.code==="CLOSURE_WITHDRAWN")
    return {version:1,operationId,digest,stamp,status,reasons:[{code:"CLOSURE_WITHDRAWN",message:result.reasons[0].message}]};
  return {version:1,operationId,digest,stamp,status,reasons:status==="READY"?[]:failure("EFFECT_REJECTED").reasons,
    ...(receipt && {receipt:{id:receipt.id,sha256:receipt.sha256}})};
}

// stop устанавливает у поставщика долговременный запрет по ключу,
// включая ещё не принятые запросы. После него проверяются история и
// фактическая цель. Отклонённый MR или пустой diff этого не доказывают.
export async function withdrawalProof(options,request,choice,progress,identity) {
  const unknown=()=>failure("PUBLICATION_UNKNOWN","UNKNOWN");
  const {route,bundle}=choice;
  const response=await options.publication?.stop?.(...structuredClone([request,bundle,route,progress?.reference]));
  if(response?.status!=="READY") return response?.reasons?response:unknown();
  const {origin,target,base,head,reference,reason,sha256,stopped,absent,history,published}=response.value??{};
  if(!origin || typeof reason!=="string" || !reason.trim() || typeof sha256!=="string" ||
      !/^[0-9a-f]{64}$/.test(sha256)) return unknown();
  if(route.mode==="git" && (!target || !base || progress?.reference && !reference)) return unknown();
  if(digest(request)!==digest(origin) || target!==route.target || base!==route.base ||
      progress?.reference && progress.reference!==reference) return failure("PUBLICATION_MISMATCH");
  if(route.mode==="git" && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return unknown();
  if(published===true && absent!==true) return ok({published:true});
  if(published || absent!==true || history!==true ||
      !["processes","jobs","queues","requests"].every(key=>stopped?.[key]===true)) return unknown();
  return ok({reason,sha256,absent,history,target,base,head,reference,reconciledBy:identity,
    stopped:{processes:true,jobs:true,queues:true,requests:true}});
}
