import {digest,failure} from '../hash.mjs';
import {effectivePolicy} from '../legacy/parity.mjs';
import {load} from '../document.mjs';
import {context,extensionScope,identity,isLocalOwner,resultStatus,settings} from '../project.mjs';
import {pendingOwner,prepareOwner,consumedOwner} from '../decision/authority.mjs';
import {decide,deliveryDecision} from '../decision/index.mjs';
import {acceptanceScope,acceptanceUnit} from '../decision/common.mjs';
import {acceptanceOutcome} from '../decision/acceptance.mjs';
import {deltaRevision,syncWorkReady} from './preparation.mjs';
import {applyStep,confirmed} from './requirements.mjs';
import {decision,own,same} from './common.mjs';
import {authorizeSourceRead,inspect,openspec,stageRuleName} from './sources.mjs';
import {attachWorkspace,rootIdentity} from './workspace.mjs';

const unknown=()=>failure('OUTCOME_UNKNOWN','UNKNOWN');

async function syncGrant(ctx,delta,options,consent) {
  const {plan,policy,actor,operationId}=ctx;
  const event=ctx.planning.sync.find(row=>row.id===delta.id);
  const subject=acceptanceScope(plan,event.scope);
  const unit=acceptanceUnit(subject)??event.stage;
  const scope={plan,policy,actor,unit,operationId,action:'sync',project:plan.project,id:plan.id,
    delta:delta.id,subject,now:new Date().toISOString()};
  try {
    const observed=await options.observe?.(structuredClone(scope));
    if(options.observe && (!observed || observed.status&&observed.status!=='READY'))
      return failure('SYNC_GRANT_UNAVAILABLE',observed?.status==='BLOCKED'?'BLOCKED':'UNKNOWN');
    const facts=structuredClone(observed?.facts??observed??{});
    if(isLocalOwner(policy)) facts.owner=ctx.facts.owner;
    for(const key of ['read','readAssignment']) if(own(facts.permissions,key)!==undefined&&facts.permissions[key]!==true)
      return failure('PERMISSION_DENIED',facts.permissions[key]===false?'BLOCKED':'UNKNOWN');
    if(digest(await identity(options,scope))!==digest(actor)) return failure('IDENTITY_CHANGED');
    if(consent) {
      const current=consumedOwner(consent,facts.ownerConfirmation,facts.owner?.id);
      if(current.status!=='READY') return current;
    }
    return decide({...scope,facts,[pendingOwner]:ctx[pendingOwner]});
  } catch {return failure('SYNC_GRANT_UNAVAILABLE','UNKNOWN');}
}

// Только заново вычисленное событие. Ни флаг due, ни голос текущего
// исполнителя не заменяют подтверждение указанной области.
export function syncEligibility(ctx,delta,action) {
  const {plan,policy,planning,actor}=ctx;
  const row=planning.sync.find(item=>item.id===delta?.id);
  if(!row) return failure('DELTA_MISSING');
  if(!['active','draft'].includes(plan.status)) return failure('PLAN_INACTIVE');
  if(planning.status!=='READY') return planning;
  if(ctx.workspace && ctx.workspace.status!=='READY') return ctx.workspace;
  if(ctx.syncIssues.has(delta.id)) return ctx.syncIssues.get(delta.id);
  const {mode,revision,target,scope,stage}=row;
  const subject=mode==='acceptance'?acceptanceScope(plan,scope):stage??'plan';
  const unit=mode==='acceptance'?acceptanceUnit(subject):stage;
  const access=decide({...ctx,action:'sync',unit});
  if(access.status!=='READY') return access;
  if(mode==='manual'&&actor.kind==='agent') return failure('HUMAN_REQUIRED');
  if(mode==='complete' && action!=='complete') return failure('SYNC_REQUIRES_COMPLETE');
  const current=plan.requirements.find(d=>d.id===delta.id);
  if(!same(current,delta)||revision!==deltaRevision(current,plan,policy)) return failure('SYNC_EVENT_CHANGED');
  if(mode!=='manual'&&!syncWorkReady(plan,delta,mode)) return failure('SYNC_PENDING');
  if(mode==='stage'||mode==='complete'||delta.operation==='REMOVED') {
    if(row.implementation.status!=='READY') return row.implementation;
    if(row.implementation.revision!==revision) return failure('IMPLEMENTATION_UNKNOWN','UNKNOWN');
  }
  const view=ctx.syncViews.get(delta.id);
  if(!view.synchronized && (!view.capability.write || action==='complete' && view.capability.exportOnly))
    return {...failure('SOURCE_RECONCILE_REQUIRED'),patches:view.patches};
  let proof=digest({actor,revision});
  if(mode==='stage') {
    proof=digest(plan.units.find(u=>u.id===stage));
  } else if(mode==='delivery') {
    const delivery=deliveryDecision({...ctx,unit,target});
    if(delivery.status!=='READY') return delivery;
    if(!delivery.applicable||!delivery.chosen?.length) return failure('SYNC_PENDING');
    proof=delivery.fingerprint;
  } else if(mode==='acceptance') {
    const approval=acceptanceOutcome(ctx,subject);
    if(approval.status!=='READY') return approval;
    proof=approval.fingerprint;
  } else if(mode==='complete') {
    const allowed=decide({...ctx,action:'complete',unit:undefined});
    if(allowed.status!=='READY') return allowed;
    proof=allowed.fingerprint;
  }
  return {...access,event:{mode,subject,revision,generation:plan.generation,target,proof,confirmed:true}};
}

export function completionSync(ctx) {
  for(const row of ctx.planning.sync) {
    if(ctx.syncIssues.has(row.id)) return ctx.syncIssues.get(row.id);
    if(row.implementation.status!=='READY') return row.implementation;
    if(row.state==='synchronized') continue;
    if(row.mode!=='complete') return {...failure('SYNC_PENDING'),sync:ctx.planning.sync};
    const verdict=syncEligibility(ctx,ctx.plan.requirements.find(d=>d.id===row.id),'complete');
    if(verdict.status!=='READY') return verdict;
  }
  return decision();
}

// Строим последующие правки того же документа поверх результата предыдущей.
// Просмотр остаётся чистым, у каждого шага известны точные байты до и после.
export async function prepareSync(ctx,input,options,root) {
  const {plan,actor,policy}=ctx;
  const overlay=new Map(),steps=[],mapping={files:{},expected:{}};
  const selected=input.action==='complete'?plan.requirements:plan.requirements.filter(d=>d.id===input.delta);
  for(const delta of selected) {
    const view=ctx.syncViews.get(delta.id);
    const source=own(options.sources,delta.source);
    let record,specification;
    if(view.synchronized&&view.capability.exportOnly&&['RENAMED','MOVED'].includes(delta.operation)) {
      const state=openspec(root,source,delta);
      if(state.version!==view.sourceRevision) return failure('STALE_PREVIEW');
      record=state.record;
      specification=state.specification;
      if(record) stageRuleName(mapping,record,source);
    }
    if(input.action==='complete'&&view.synchronized&&!record) continue;
    const allowed=syncEligibility(ctx,delta,input.action);
    if(allowed.status!=='READY') return allowed;
    const grant=await syncGrant(ctx,delta,options);
    if(grant.status!=='READY') return grant;
    let {patches,sourceRevision}=view;
    if(overlay.has(source.path)) {
      const updated=await inspect(root,source,null,delta,{overlay});
      if(!same(updated.current,delta.base)) return failure('RULE_CONFLICT');
      patches=updated.patches;
      sourceRevision=updated.version;
    }
    for(const patch of patches) overlay.set(patch.path,patch.after);
    steps.push({id:delta.id,operationId:digest([input.operationId,plan.project,plan.id,delta.source,delta.id]),
      source:digest(source),readScope:readScope(source),sourceRevision,patches,event:allowed.event,synchronized:view.synchronized,
      ...(view.sourcePreview&&{preview:view.sourcePreview}),...(record&&{specification})});
  }
  const access={action:input.action,delta:input.delta,plan,policyDigest:digest(policy),workspace:ctx.workspace?.fingerprint,
    ...(ctx.config.declarationFiles&&{declarations:digest(ctx.config.declarationFiles)}),
    config:ctx.config.raw,files:ctx.source.revisions.files,checks:ctx.checkView.digest,syncSteps:steps,root:rootIdentity(root),
    ...(ctx[pendingOwner]&&{ownerDigest:ctx[pendingOwner]})};
  const entry={project:plan.project,operationId:input.operationId,access};
  return {status:'READY',access,steps,mapping,...(steps.length&&syncExecution(root,options,actor,entry,false))};
}

function readScope({type,path,provider,version}) {
  return digest({type,path,provider,...(provider&&{version})});
}

export async function authorizeSyncHistory(root,options,actor,entry) {
  const {operationId,project,access:{plan,syncSteps}}=entry;
  for(const step of syncSteps) {
    const delta=plan.requirements.find(d=>d.id===step.id);
    const source=own(options.sources,delta?.source);
    if(!source || (step.readScope?readScope(source)!==step.readScope:digest(source)!==step.source))
      return failure('SOURCE_UNAVAILABLE','UNKNOWN');
    if(source.provider) {
      const trust=extensionScope(settings(root,options),options.extensions,null,{providers:['requirements']});
      if(trust.status!=='READY') return trust;
    }
    try {
      await authorizeSourceRead(root,source,own(options.requirementClients,delta.source),delta,{project,actor,operationId});
    } catch(error) {
      return error.message==='SOURCE_ACCESS'?failure('SOURCE_ACCESS'):failure('SOURCE_UNAVAILABLE','UNKNOWN');
    }
  }
  return decision();
}

// После последней проверки прав и наблюдения рабочей области до записи
// сверяем спецификации. Байты самой карты защищены общей транзакцией.
export function ruleNamesCurrent(root,options,{plan,syncSteps}) {
  for(const step of syncSteps) if(step.specification) {
    const delta=plan.requirements.find(d=>d.id===step.id);
    const source=own(options.sources,delta.source);
    if(!source||digest(source)!==step.source) return false;
    try {
      if(openspec(root,source,delta).specification!==step.specification) return false;
    } catch {return false;}
  }
  return true;
}

function syncExecution(root,options,actor,entry,resume) {
  const {operationId,project,access}=entry;
  const {action,plan,syncSteps}=access;
  let consent=access.ownerConsent;
  const scope={action,project,id:plan.id,operationId,delta:access.delta,syncSteps};
  const guard=()=>{
    if(rootIdentity(root)!==access.root) throw Error('ROOT_CHANGED');
  };
  async function checkStep(step,delta) {
    const config=settings(root,options);
    if(config.raw!==access.config||access.declarations&&digest(config.declarationFiles)!==access.declarations||
        digest(effectivePolicy(config.policy,plan))!==access.policyDigest) return failure('STALE_POLICY');
    const fresh=await context(root,options,scope,actor,config);
    if(fresh.status!=='READY') return fresh;
    await attachWorkspace(fresh,options,scope);
    // Наблюдатель мог сменить и ранее установленного человека.
    if(digest(await identity(options,scope))!==digest(actor)) return failure('IDENTITY_CHANGED');
    if(access.ownerDigest) {
      const owner=prepareOwner(fresh,action);
      if(fresh[pendingOwner]!==access.ownerDigest) return failure('OWNER_CHANGED');
      const valid=consumedOwner(consent,owner.proof,owner.id);
      if(valid.status!=='READY') return valid;
    }
    fresh.now=new Date().toISOString();
    if(fresh.workspace && fresh.workspace.status!=='READY') return fresh.workspace;
    if(fresh.source.revisions.files!==access.files) return failure('STALE_REVISION');
    if(digest(fresh.plan)!==digest(plan)||fresh.checkView.digest!==access.checks ||
      fresh.workspace?.fingerprint!==access.workspace) return failure('STALE_PREVIEW');
    if(fresh.facts.permissions?.read===false||fresh.facts.permissions?.readAssignment===false)
      return failure('PERMISSION_DENIED');
    if(action==='complete') {
      const ready=completionSync(fresh);
      if(ready.status!=='READY') return ready;
    }
    const current=syncEligibility(fresh,delta,action);
    if(current.status!=='READY') return current;
    if(digest(step.event)!==digest(current.event)) return failure('SYNC_EVENT_CHANGED');
    return fresh;
  }
  async function prepareStep(step) {
    guard();
    const delta=plan.requirements.find(d=>d.id===step.id);
    const client=own(options.requirementClients,delta.source);
    if(digest(own(options.sources,delta.source))!==step.source) return failure('SOURCE_CHANGED');
    const request={project,actor,operationId:step.operationId,delta,step};
    const external=own(options.sources,delta.source).type==='external';
    const prior=resume&&external&&!step.synchronized?
      await client.lookup({project,actor,operationId:step.operationId,fingerprint:digest(request)}):null;
    if(resume&&external&&!step.synchronized&&prior?.status!=='absent'&&!confirmed(prior,step.operationId,digest(request))) return unknown();
    const initial=await checkStep(step,delta);
    if(initial.status!=='READY') return initial;
    const grant=await syncGrant(initial,delta,options,consent);
    if(grant.status!=='READY') return grant;
    // Проверка права ждёт наблюдателя. За это время могли измениться
    // работа, свидетельство реализации, публикация или исходное правило.
    const fresh=await checkStep(step,delta);
    if(fresh.status!=='READY') return fresh;
    const view=fresh.syncViews.get(step.id);
    if(view.capability.exportOnly) {
      const source=own(options.sources,delta.source);
      if(digest(source)!==step.source) return failure('SOURCE_CHANGED');
      const current=openspec(root,source,delta);
      if(current.version!==step.sourceRevision||!same(current.patches,step.patches)) return failure('STALE_PREVIEW');
    }
    if(view.synchronized) return prior?.status==='absent'?unknown():decision();
    if(prior?.status==='applied'||step.synchronized||initial.syncViews.get(step.id).synchronized) return unknown();
    if(view.sourcePreview!==step.preview||!same(view.sourceRevision,step.sourceRevision)||!same(view.patches,step.patches)) return failure('STALE_PREVIEW');
    return {status:'READY',write:()=>{
      guard();
      const result=resultStatus(fresh);
      if(result.status!=='READY') return result;
      if(load(root,plan.id)?.revisions.files!==access.files) return failure('STALE_REVISION');
      const config=settings(root,options);
      if(config.raw!==access.config||access.declarations&&digest(config.declarationFiles)!==access.declarations||
          config.sealRaw!==fresh.config.sealRaw) return failure('STALE_POLICY');
      if(digest(own(options.sources,delta.source))!==step.source) return failure('SOURCE_CHANGED');
      const now=new Date().toISOString();
      const workspace=fresh.refreshWorkspace?.(now)??fresh.workspace;
      const event=syncEligibility({...fresh,now,workspace},delta,action);
      if(event.status!=='READY') return event;
      if(workspace?.fingerprint!==access.workspace||digest(step.event)!==digest(event.event)) return failure('SYNC_EVENT_CHANGED');
      const input={plan,delta,actor,operationId:step.operationId,policy:fresh.policy,facts:fresh.planningFacts};
      return applyStep({root,client,guard,reconcile:fresh.requirements.reconcile},input,view,request);
    }};
  }

  // До первой записи отказ, включая UNKNOWN, не оставляет операции для
  // сверки. Следующие шаги читают результат предыдущих, восстановление
  // заново проверяет каждый шаг и ищет исход внешнего вызова.
  let first;
  async function validateEffect({ownerConsent}) {
    consent=ownerConsent;
    first=await prepareStep(syncSteps[0]);
    return first.status==='READY'?decision():first;
  }
  async function effect() {
    const completed=[];
    try {
      for(const step of syncSteps) {
        const prepared=step===syncSteps[0]&&first?first:await prepareStep(step);
        if(prepared.status!=='READY') return prepared;
        if(prepared.write) {
          const outcome=await prepared.write();
          if(outcome.status!=='READY'||outcome.exported) return outcome;
        }
        completed.push(step.operationId);
      }
      return decision([],{synchronized:true,completed});
    } catch {return unknown();}
  }
  return {validateEffect,effect};
}

export function recoverSync(root,options,actor,entry) {
  return syncExecution(root,options,actor,entry,true).effect();
}
