import { digest, failure } from '../hash.mjs'
import { decide } from './decide.mjs'
import { text } from './common.mjs'

const conflict = () => failure('OPERATION_CONFLICT', 'BLOCKED', 'Этот ID уже занят другой операцией')
const unavailable = () => failure('REGISTRY_UNAVAILABLE', 'UNKNOWN', 'Не удалось получить подтверждённый ответ реестра')

function operation(input) {
  const { action, plan, unit, actor, assignee, operationId, expectedVersion, preview, scope } = input
  const principal = ({ id, workspace, source, server, principal, kind } = {}) => ({ id, workspace, source, server, principal, kind })
  const fingerprint = digest({ project: plan.project, plan: plan.id, generation: plan.generation, action, actor: principal(actor),
    unit, scope, assignee: principal(assignee), expectedVersion, preview })
  return { operationId, project: plan.project, fingerprint }
}

// Хранилище атомарно заменяет снимок при совпадении версии. Функция не открывает его сама.
export function registerAssignment(input) {
  const { plan, facts = {}, actor, action, assignee, expectedVersion, operationId } = input
  const registry = facts.registry
  if (!['claim', 'release', 'assign'].includes(action) || !text(operationId)) return failure('INVALID_OPERATION')
  if (!registry || registry.unavailable || !Array.isArray(registry.entries)) return unavailable()
  const key = operation(input)
  const prior = registry.operations?.find(op => op.project === key.project && op.operationId === operationId)
  if (prior) {
    if (key.fingerprint !== prior.fingerprint) return conflict()
    const access = decide({ ...input, action: 'readAssignment', unit: undefined })
    if (access.status !== 'READY') return access
    return { ...prior.result, replayed: true }
  }
  if (input.lookupOnly) return failure('OPERATION_NOT_FOUND')
  if (registry.version !== expectedVersion || !Number.isSafeInteger(expectedVersion)) return failure('REGISTRY_CONFLICT')
  const decision = decide(input)
  if (decision.status !== 'READY') return decision
  const { allocation, ...result } = decision
  const { previous, ...reservation } = allocation
  const entries = registry.entries.filter(entry => entry !== previous)
  const version = registry.version + 1
  if (action !== 'release') {
    const target = action === 'assign' ? assignee : actor
    if (!text(target?.id)) return failure('ASSIGNEE_REQUIRED')
    if (action === 'assign') {
      const access = decide({ ...input, actor: target, action: 'readAssignment', unit: undefined })
      if (access.status !== 'READY') return access
    }
    const { workspace, source, server, principal } = target
    entries.push({ ...reservation, project: plan.project, plan: plan.id, generation: plan.generation,
      revision: result.revision, policyDigest: result.policyDigest, actor: target.id, workspace, principal, source, server, version })
  }
  const receipt = { ...result, registryVersion: version, operationId }
  const operations = [...(registry.operations ?? []), { ...key, result: receipt }]
  return { ...receipt, registry: { ...registry, version, entries, operations } }
}

function snapshot({ version, entries, frozen, phase, complete, unavailable, caseSensitive }) {
  return { version, entries, frozen, phase, complete, unavailable, ...(typeof caseSensitive === 'boolean' && { caseSensitive }) }
}

// Весь контекст, включая удостоверенного инициатора и получателя, собирает сервис.
function applyRequest({ registry, request, context, scope }) {
  if (!text(scope) || scope !== request?.scope || request.version !== 1 || !['read', 'lookup', 'apply'].includes(request.method)) {
    return failure('REGISTRY_PROTOCOL')
  }
  const { plan, actor } = context
  if (!text(actor?.id)) return failure('IDENTITY_REQUIRED', 'UNKNOWN')
  if (request.method === 'read') {
    const access = decide({ ...context, action: 'readAssignment', unit: undefined })
    if (access.status !== 'READY') return access
    return { ...access, registry: snapshot(registry) }
  }
  const { project, plan: id, generation, operationId, unit, action, expectedVersion, preview, assignee } = request
  if (project !== plan.project || id !== plan.id || generation !== plan.generation || assignee !== context.assignee?.id) return conflict()
  return registerAssignment({ ...context, scope, operationId, unit, action, expectedVersion, preview,
    facts: { ...context.facts, registry }, lookupOnly: request.method === 'lookup' })
}

export function registryRequest(input) {
  const { registry, ...decision } = applyRequest(input)
  const response = { ...decision, scope: input.scope }
  if (registry) response.registry = snapshot(registry)
  return registry && input.request.method === 'apply' ? { registry, response } : { response }
}

export function createSharedRegistryClient({ address, auth, transport, scope }) {
  if (!text(address) || !text(scope) || typeof transport !== 'function') throw TypeError('REGISTRY_CLIENT')
  async function send(method, input = {}) {
    const { project, plan, generation, operationId, unit, action, expectedVersion, preview, assignee } = input
    const request = { version: 1, method, scope, project, plan, generation, operationId, unit, action, expectedVersion, preview, assignee }
    try {
      const result = await transport({ address, auth, request })
      if (result?.version !== 1 || result.scope !== scope || !['READY', 'BLOCKED', 'UNKNOWN'].includes(result.status) || !Array.isArray(result.reasons)) return unavailable()
      const { registry, ...decision } = result
      if (result.status !== 'READY') return decision
      if (method === 'read' && (!Number.isSafeInteger(registry?.version) || !Array.isArray(registry?.entries))) return unavailable()
      if (method !== 'read' && (result.operationId !== operationId || result.registryVersion !== expectedVersion + 1 ||
        result.subject?.project !== project || result.subject.plan !== plan || result.subject.generation !== generation ||
        result.action !== action || result.unit !== unit)) return unavailable()
      return registry ? { ...decision, registry: snapshot(registry) } : decision
    } catch { return unavailable() }
  }
  return Object.freeze({ read: () => send('read'), apply: input => send('apply', input), lookup: input => send('lookup', input) })
}

// Реестр Core. Эти функции изменяют только рабочую копию снимка из
// revisions. Публикация вместе с журналами принадлежит источнику проекта.
import {leaseConflict} from "./reservation.mjs";
import {validateProjectConfig} from "../settings.mjs";
import {operationKey,pendingConflict,workKey} from "../operations.mjs";

const same=(a,b)=>digest(a)===digest(b);
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const binding=({actor,session,workspace})=>({actor,session,workspace});
const belongs=(entry,stamp)=>entry.expected.id===stamp.id&&entry.expected.generation===stamp.generation;
const empty=()=>({version:0,protection:1,sequence:0,observed:0,entries:[],attempts:[],changes:{}});
export function leasePolicy(input,check) {
  if(input===undefined) return null;
  try {validateProjectConfig({version:4,project:"project",coordination:input});}
  catch {check(false,"INVALID_COORDINATION");}
  return {leaseSeconds:1800,exclusivity:"task",...input};
}

export function initialRegistry(coordination,check) {
  return {...empty(),coordination:leasePolicy(coordination,check)};
}

export function checkRegistry(state,coordination,check) {
  const r=state.registry;
  check(r && Array.isArray(r.entries)&&Array.isArray(r.attempts)&&natural(r.sequence)&&natural(r.version)&&
    natural(r.observed)&&natural(r.protection)&&r.protection>0&&r.changes,"REGISTRY_INCOMPLETE","UNKNOWN");
  check(same(r.coordination,leasePolicy(coordination,check)),"POLICY_CHANGED");
  // Общая контрольная сумма транспорта ещё не подтверждает, что клиент
  // передал полный набор резервов и ссылок из последней фиксации.
  check(state.version===0 || state.registryDigest===digest(r),"REGISTRY_INCOMPLETE","UNKNOWN");
  check(r.entries.every(e=>natural(e.expiresAt)&&e.protection===r.protection&&
    e.leaseGeneration<=r.sequence&&e.scope?.members?.length),"REGISTRY_INCOMPLETE","UNKNOWN");
}

export function registryView(state,now,check) {
  const {coordination,protection,version,entries,attempts,pending,observed}=state.registry;
  check(natural(now),"CLOCK_UNKNOWN","UNKNOWN");
  check(now>=observed,"CLOCK_ROLLBACK","UNKNOWN");
  return {coordination,protection,version,now,entries:entries.filter(e=>now<e.expiresAt),attempts,
    verifications:state.registry.verifications??[],
    pending:pending??null,projectVersion:state.version,deferred:state.registry.deferred??{}};
}

// Запрет автоматического повтора не зависит от срока и номера выдачи.
// Если место можно освободить, публикуем обе записи одной заменой.
export function deferWork(state,now,command,identity,context) {
  const {check,current}=context;
  const {expected,unit,projectVersion,basis,status,code,release,lease}=command;
  const r=state.registry;
  check(projectVersion===state.version && same(current(state,expected),expected),"STALE_PROJECT");
  check(text(unit) && text(code) && ["BLOCKED","UNKNOWN"].includes(status) &&
    /^[a-f0-9]{64}$/.test(basis),"INVALID_ATTEMPT");
  if(r.coordination) {
    const {entries}=registryView(state,now,check);
    const held=currentLease(entries,expected,unit,lease,check);
    check(!held.recoveryOf && same(binding(held),binding(identity)),"LEASE_REQUIRED");
    if(release) {
      check(release.action==="release" && same(release.expected,expected) && release.unit===unit &&
        held.leaseId===release.leaseId && held.leaseGeneration===release.leaseGeneration,"INVALID_RELEASE");
      leaseTransition(state,now,release,identity,context);
    }
  } else check(!lease && !release,"REGISTRY_DISABLED");
  r.deferred??={};
  const failed=command.failed??[];
  check(Array.isArray(failed) && failed.every(hash=>/^[a-f0-9]{64}$/.test(hash)),"INVALID_ATTEMPT");
  r.deferred[workKey(expected,unit)]={basis,status,code,failed};
  return true;
}

function currentLease(entries,expected,unit,identity,check) {
  const lease=entries.find(e=>e.leaseId===identity?.leaseId);
  check(lease && lease.leaseGeneration===identity.leaseGeneration && belongs(lease,expected) &&
    lease.scope.members.includes(unit) && same(binding(lease),binding(identity)),"LEASE_REQUIRED");
  return lease;
}

function publish(r,entries,now) {
  r.observed=now;
  r.entries=entries;
  r.version++;
}

export function checkingLease({attempts,verifications},lease) {
  return verifications?.some(row=>row.leases.includes(lease.leaseId)) || attempts.some(a=>a.lease?.leaseId===lease.leaseId && a.lease.leaseGeneration===lease.leaseGeneration &&
    a.operations?.length);
}

export function leaseTransition(state,now,command,identity,context) {
  const {check,current,scope}=context;
  const {action,expected,operationId,unit,session,registryVersion,leaseGeneration}=command;
  const r=state.registry;
  const c=r.coordination;
  check(c,"REGISTRY_DISABLED");
  check(text(identity?.actor)&&text(identity.workspace)&&text(identity.session),"IDENTITY_REQUIRED","UNKNOWN");
  check(session===identity.session && ["claim","renew","release"].includes(action) && text(unit),"INVALID_LEASE");
  const owner=binding(identity);
  const fingerprint=digest({command,owner});
  const id=operationKey(expected,operationId,"lease");
  const prior=state.lease[id];
  if(prior) {
    check(prior.fingerprint===fingerprint && prior.result?.lease,"OPERATION_CONFLICT");
    return prior.result.lease;
  }
  // При смене защиты допустима только сверка уже начатого эффекта.
  // Новая выдача привязана к исходной операции и не даёт начать работу.
  const {recoveryOf}=command;
  if(recoveryOf!==undefined) {
    check(action==="claim" && text(recoveryOf),"INVALID_RECOVERY");
    const row=state.plan[operationKey(expected,recoveryOf,"plan")];
    check(["pending","external"].includes(row?.phase) && row.request.lease &&
      same(row.stamp,expected) && row.events[0].unit===unit,"INVALID_RECOVERY");
  } else check(!r.pending||action==="release","REGISTRY_FROZEN");
  const stamp=current(state,expected);
  check(same(stamp,expected),"STALE_REVISION");
  const plan=state.changes[expected.id];
  check(plan.status==="active","INVALID_PLAN_STATUS");
  check(registryVersion===r.version,"REGISTRY_CONFLICT");
  const {entries}=registryView(state,now,check);
  let lease;
  if(action==="claim") {
    check(!Object.values(state.plan).some(row=>row.phase!=="done" && row.stamp.id===expected.id && row.stamp.generation===expected.generation &&
      row.events?.[0]?.type==="complete"),"RECOVERY_REQUIRED","UNKNOWN");
    check(leaseGeneration===0 && command.leaseId===undefined,"INVALID_LEASE");
    const area=scope(state,plan,unit);
    const caseSensitive=c.exclusivity==="files"&&context.caseSensitive();
    leaseConflict(entries,expected,area,c,caseSensitive,check);
    check(Number.isSafeInteger(r.sequence+1),"GENERATION_EXHAUSTED");
    lease={...owner,unit,...(recoveryOf&&{recoveryOf}),scope:area,protection:r.protection,caseSensitive,issuedAt:now,
      leaseId:digest([id,++r.sequence]),leaseGeneration:r.sequence};
  } else {
    const held=currentLease(entries,expected,unit,{...owner,leaseGeneration,leaseId:command.leaseId},check);
    if(action==="release") check(!checkingLease(r,held),"WORK_IN_PROGRESS");
    if(action==="renew") check(!held.cleanupOf && same(held.scope,scope(state,plan,held.unit)),"SCOPE_CHANGED");
    entries.splice(entries.indexOf(held),1);
    lease={...held};
  }
  Object.assign(lease,{now,expected,policyHash:state.policyHash,registryVersion:r.version+1,action,operationId});
  if(action!=="release") {
    lease.expiresAt=now+c.leaseSeconds*1000;
    check(natural(lease.expiresAt),"INVALID_DURATION");
    lease.renewAt=now+Math.floor(c.leaseSeconds*1000/3);
    entries.push(lease);
  } else lease.expiresAt=now;
  publish(r,entries,now);
  const result={version:1,status:"READY",operationId,digest:fingerprint,stamp,lease,reasons:[]};
  state.lease[id]={phase:"done",stamp,request:command,fingerprint,result};
  return lease;
}

// Проверка производится также при start. Намерение внешнего эффекта
// не продлевает срок и не заменяет повторную проверку при commit.
export function guardPlan(state,request,event,now,context,starting,prior,recoveryLease) {
  const {check,scope}=context;
  const {expected,lease,releaseLease}=request;
  const {type,unit}=event;
  const r=state.registry;
  if(r.pending && !prior) check(r.coordination && type==="finish","REGISTRY_FROZEN");
  if(request.projectVersion!==undefined && !prior) check(request.projectVersion===state.version,"STALE_PROJECT");
  const execution=type==="begin"||type==="finish";
  if(["complete","accept"].includes(type)) check(!context.cancelledDependencies(state,state.changes[expected.id]).length,
    "DEPENDENCY_CANCELLED");
  if((type==="activate"||type==="revise") && event.snapshot)
    check(same(r.coordination,leasePolicy(context.settings(state,event.snapshot),check)),"POLICY_CHANGED");
  if(!r.coordination) {
    check(!lease&&!releaseLease,"REGISTRY_DISABLED");
    return;
  }
  if(!execution&&!lease&&!["revise","accept","complete","archive","cancel","supersede"].includes(type)) return;
  const {entries}=registryView(state,now,check);
  const held=entries.filter(e=>belongs(e,expected));
  if(execution||lease) {
    const entry=currentLease(held,expected,unit,recoveryLease??lease,check);
    check(!entry.cleanupOf,"CLEANUP_PENDING");
    if(recoveryLease) {
      check(prior && !starting && entry.recoveryOf===request.operationId,"INVALID_RECOVERY");
    } else {
      check(!entry.recoveryOf && entry.actor===event.actor,"LEASE_REQUIRED");
      if(event.attempt) check(event.attempt.session===entry.session&&event.attempt.unit===unit,"INVALID_ATTEMPT");
    }
    check(same(entry.scope,scope(state,state.changes[expected.id],entry.unit)),"SCOPE_CHANGED");
    if(type==="finish") {
      const attempt=r.attempts.find(a=>belongs(a,expected) && a.unit===unit &&
        a.expected.revision===expected.revision && a.expected.intent===expected.intent &&
        a.actor===event.actor && a.session===lease.session && same(a.lease??null,lease) &&
        event.resolvedAttempts?.includes(a.id));
      check(attempt,"BEGIN_REQUIRED");
    }
    // Исходный запрос не снимает выдачу для сверки. Её освобождает
    // только фиксация с отдельным доказательством преемника.
    if(releaseLease && !recoveryLease) check(!checkingLease(r,entry),"WORK_IN_PROGRESS");
    if(releaseLease && !starting && !recoveryLease) {
      check(type==="finish" || type==="verify" && event.doneUnits?.includes(entry.scope.unit),"INVALID_RELEASE");
      check(!r.attempts.some(row=>row.lease?.leaseId===entry.leaseId &&
        (type!=="finish" || row.unit!==unit || !event.resolvedAttempts?.includes(row.id))),"ACTIVE_ATTEMPT");
      if(request.separateRelease) {
        check(type==="finish" && r.coordination.registry==="shared","INVALID_RELEASE");
        entry.cleanupOf=request.operationId;
        publish(r,entries,now);
      } else publish(r,entries.filter(e=>e!==entry),now);
    }
  }
  if(type==="revise") {
    for(const entry of held)
      check(same(entry.scope,scope(state,null,entry.unit,event)),"SCOPE_CHANGED");
  }
  if(["complete","archive","cancel","supersede","accept"].includes(type)) check(!held.length,"ACTIVE_RESERVATION");
  r.observed=now;
}

// Для перехода с работы без защиты переносится и точка продолжения.
// Не закрываем попытки по совпадению имени задачи или сеанса.
export function recordAttempts(state,event,check,lease) {
  if(!["begin","finish","record"].includes(event.type)) return;
  const {expected,operationId,actor,unit,attempt,resolvedAttempts=[]}=event;
  const attempts=state.registry.attempts;
  check(Array.isArray(resolvedAttempts),"INVALID_ATTEMPT");
  for(const id of resolvedAttempts) {
    const index=attempts.findIndex(row=>row.id===id&&belongs(row,expected));
    check(index!==-1,"STALE_ATTEMPT");
    check(!attempts[index].operations?.length,"WORK_IN_PROGRESS");
    attempts.splice(index,1);
  }
  if(event.type==="begin") {
    if(state.registry.deferred) delete state.registry.deferred[workKey(expected,unit)];
    const id=attempt?.id??operationId;
    check(text(id)&&!attempts.some(row=>row.id===id&&belongs(row,expected)),"INVALID_ATTEMPT");
    for(const part of attempt?.previous??[]) if(part.remaining) {
      const prior=attempts.find(row=>part.id===row.id && same(part.expected,row.expected));
      check(prior && belongs(prior,expected) && same(part.remaining.expected,expected) &&
        part.remaining.units?.length && !part.remaining.units.includes(unit),"STALE_ATTEMPT");
      prior.remaining={...part.remaining,unit,operationId,proof:part.proof};
    }
    attempts.push({...attempt,id,actor,expected,operationId,unit:unit??attempt?.unit,...(lease&&{lease})});
  }
}

export function policyTransition(state,now,request,context,freeze,confirm) {
  const {check,shared}=context;
  const {version,policyHash,operationId,coordination}=request;
  const next=leasePolicy(coordination,check);
  const r=state.registry;
  const old=r.coordination;
  const fingerprint=digest(request);
  const id=digest(operationId);
  const result=r.changes[id];
  if(result) {
    check(result.fingerprint===fingerprint,"OPERATION_CONFLICT");
    return result.value;
  }
  check(next?.registry!=="shared"||shared,"STATE_UNAVAILABLE","UNKNOWN");
  check(policyHash!==state.policyHash,"POLICY_UNCHANGED");
  const replacement=old?.registry!==next?.registry||old?.exclusivity!==next?.exclusivity;
  const {entries}=registryView(state,now,check);
  if(r.pending) check(r.pending.fingerprint===fingerprint,"REGISTRY_FROZEN");
  else {
    check(version===state.version,"STALE_PROJECT");
    if(replacement) {
      check(freeze,"STALE_PROJECT");
      // После обрыва восстанавливаем точную команду, включая наличие
      // явно заданных значений по умолчанию, участвующих в отпечатке.
      r.pending={operationId,fingerprint,request};
      publish(r,entries,now);
      return {draining:true};
    }
  }
  if(replacement) check(entries.length===0,"ACTIVE_RESERVATION");
  check(!pendingConflict(state,{}),"RECOVERY_REQUIRED","UNKNOWN");
  if(replacement) {
    const proofs=request.absent??[];
    const remaining=r.attempts.filter(row=>row.operations?.length || !proofs.some(p=>p.id===row.id && same(p.expected,row.expected) &&
      p.attempt===digest(row) && /^[a-f0-9]{64}$/.test(p.proof) && confirm?.(row)===p.proof));
    const reason=remaining.length+proofs.length!==r.attempts.length || !next && remaining.length?"ATTEMPTS_UNRESOLVED":
      next?.exclusivity==="files" && remaining.some(row=>row.pathsComplete===false||!context.completePaths(row.paths))?"PATHS_UNKNOWN":null;
    if(reason) {
      delete r.pending;
      publish(r,entries,now);
      return failure(reason,"UNKNOWN");
    }
    // Один источник для обоих журналов. Перенос ссылок и запрет старого
    // поколения видны одновременно с новой редакцией политики.
    r.attempts=remaining;
    r.protection++;
    r.handoff={protection:r.protection,attempts:r.attempts.map(row=>({id:row.id,expected:row.expected,digest:digest(row)}))};
    delete r.pending;
  }
  state.policyHash=policyHash;
  state.policyRevision++;
  r.coordination=next;
  publish(r,entries,now);
  const value={policyHash,policyRevision:state.policyRevision,protection:r.protection,version:state.version+1};
  r.changes[id]={fingerprint,value,...(request.absent&&{absent:request.absent})};
  return value;
}

// Выдача для сверки принадлежит преемнику. В обычной записи старый
// запрос не снимает её. Завершивший сверку указывает её отдельно.
export function cleanupLease(state,row,now,check) {
  const {request,proof}=row;
  const fence=proof?.recoveryLease??request.lease;
  const {entries}=registryView(state,now,check);
  const held=entries.find(e=>e.leaseId===fence.leaseId);
  if(held) {
    check(held.leaseGeneration===fence.leaseGeneration && belongs(held,request.expected) &&
      same(binding(held),binding(fence)) && (proof?.recoveryLease?held.recoveryOf:held.cleanupOf)===request.operationId,
      "LEASE_REQUIRED");
    publish(state.registry,entries.filter(e=>e!==held),now);
  }
  delete row.result.cleanupPending;
}
