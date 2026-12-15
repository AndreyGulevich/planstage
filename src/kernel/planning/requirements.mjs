import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {safe} from '../../config/roots.mjs';
import {read,replace} from '../../storage/transactions.mjs';
import {recover,transact} from '../store.mjs';
import {decision,filled,hash,own,same,failure} from './common.mjs';
import {validateDelta,planningStatus} from './preparation.mjs';
import {rootIdentity} from './workspace.mjs';
import {check,inspect,searchRules,scenarios} from './sources.mjs';

function unavailable(e) {
  const code=/^[A-Z_]+$/.test(e?.message)?e.message:'SOURCE_UNAVAILABLE';
  return failure(code,'Не удалось подготовить изменение требования.',{...e?.detail,
    unknown:['SOURCE_UNAVAILABLE','OUTCOME_UNKNOWN','BUSY','SOURCE_MISSING'].includes(code)});
}

function capabilities(source,client) {
  if(!source) return null;
  const external=source.type==='external';
  return {type:source.type,version:source.version??1,
    operations:source.type==='markdown'?['MODIFIED']:['ADDED','MODIFIED','MOVED','RENAMED','REMOVED'],
    write:source.write!==false && (!external || (source.write===true && !!client?.apply && !!client?.lookup)),
    exportOnly:source.type==='openspec',scenarios:source.type!=='markdown'};
}

function implementation(delta,type,observation,revision) {
  if(!observation || observation.revision!==revision || type==='markdown')
    return failure('IMPLEMENTATION_UNKNOWN','Нет применимых наблюдений.',{unknown:true});
  if(observation.revoked) return failure('IMPLEMENTATION_REVOKED','Подтверждение отозвано.');
  const required=delta.operation==='REMOVED'?[delta.absenceCheck]:type==='openspec'?
    scenarios(delta.proposed):delta.proposed.scenarios.map(s=>s.id);
  const observed=observation.scenarios??[];
  if(required.some(id=>observed.some(s=>s.id===id && s.verified===false)))
    return failure('IMPLEMENTATION_FAILED','Проверка сценария не прошла.');
  const missing=required.filter(id=>!observed.some(s=>s.id===id && s.verified===true && filled(s.proof)));
  if(missing.length) return failure('IMPLEMENTATION_UNKNOWN','Есть непроверенные сценарии.',{unknown:true,missing});
  return decision([],{scenarios:observed});
}

/**
 * @param {{root:string,project?:string,sources?:Record<string,object>,
 *   clients?:Record<string,object>,authorize?:(input:any)=>boolean|Promise<boolean>}} options
 */
export function createRequirements({root,sources={},clients={},authorize,project}) {
  const identity=rootIdentity(root);
  function guard() { check(rootIdentity(root)===identity,'ROOT_CHANGED'); }
  const clientFor=d=>own(clients,d.source);
  const sourceFor=d=>own(sources,d.source);

  async function snapshot(input) {
    guard();
    const {delta,plan,policy={},facts={},actor,operationId}=input;
    const invalid=validateDelta(delta,plan);
    if(invalid.length) return decision(invalid);
    let sync;
    if(plan) {
      check(plan.requirements?.some(d=>same(d,delta)) && (!project||plan.project===project),'DELTA_BINDING');
      const planning=planningStatus({plan,policy,facts});
      if(planning.structure.status!=='READY') return planning.structure;
      sync=planning.sync.find(item=>item.id===delta.id);
      if(sync.reasons.length) return decision(sync.reasons);
    }
    const source=sourceFor(delta),client=clientFor(delta);
    const capability=capabilities(source,client);
    const state=await inspect(root,source,client,delta,{actor,operationId});
    guard();
    const {current,version,patches,coverage,references}=state;
    const {base,proposed}=delta;
    const synchronized=same(current,proposed)&&!state.moving;
    const result={base,current,proposed,capability,sourceRevision:version,patches:synchronized?[]:patches,
      references:references??[],synchronized,coverage,revision:sync?.revision??hash(delta)};
    result.implementation=implementation(delta,capability.type,own(facts.implementations,delta.id),result.revision);
    if(!synchronized && !same(current,base)) return {...failure('RULE_CONFLICT','Правило изменилось после подготовки.'),...result};
    return decision([],result);
  }

  async function reconcile(input) {
    try {
      const result=await snapshot(input);
      if(result.status!=='READY'||result.synchronized) return result;
      return {...result,...failure('SYNC_PENDING','Действующее правило ещё не совпадает с предложенным.')};
    } catch(e) { return unavailable(e); }
  }

  async function perform(input,view,request) {
    const {delta,actor,operationId}=input;
    const client=clientFor(delta);
    try {
      guard();
      if(view.capability.type==='external') {
        const response=await client.apply({project:request.project,actor,operationId,delta,
          expectedVersion:view.sourceRevision,fingerprint:hash(request)});
        if(['conflict','denied','BLOCKED'].includes(response?.status)) return failure('SOURCE_CONFLICT','Источник отклонил изменение.');
      } else {
        const checkFiles=()=>{
          guard();
          for(const {path,before,after} of view.patches) {
            const current=read(root,path);
            check(current===before||current===after,'MANUAL_CONFLICT');
          }
        };
        checkFiles();
        for(const {path,before,after} of view.patches) {
          if(before===after) continue;
          mkdirSync(dirname(safe(root,path)),{recursive:true});
          replace(root,path,before,after,checkFiles);
        }
        checkFiles();
        check(view.patches.every(p=>read(root,p.path)===p.after),'OUTCOME_UNKNOWN');
        if(view.capability.exportOnly) return decision([],{synchronized:false,exported:true});
      }
      const result=await reconcile(input);
      if(!result.synchronized) return failure('OUTCOME_UNKNOWN','Нужна повторная сверка.',{unknown:true});
      return decision([],{synchronized:true,sourceRevision:result.sourceRevision});
    } catch {
      return failure('OUTCOME_UNKNOWN','Ответ не получен. Нужна повторная сверка.',{unknown:true});
    }
  }

  async function execute(raw,preview) {
    const input=structuredClone(raw);
    const {delta,actor,operationId,plan,digest}=input;
    try {
      guard();
      const source=sourceFor(delta),client=clientFor(delta);
      const request={project:project??plan?.project??identity,actor,operationId,action:'requirements',
        identity,source,delta,plan:plan?{id:plan.id,generation:plan.generation}:null,digest};
      if(preview && (!actor||!operationId)) return await snapshot(input);
      check(actor && filled(operationId),'OPERATION_ID');
      if(!preview) check(await authorize?.(structuredClone(input))===true,'WRITE_DENIED');
      guard();
      const inspected=preview?await snapshot(input):undefined;
      if(inspected && (inspected.status!=='READY'||inspected.synchronized)) return inspected;
      const prepare=async()=>{
        const view=inspected??await snapshot(input);
        if(view.status!=='READY') return view;
        const {status,reasons,version,...result}=view;
        if(!preview && !view.synchronized) {
          check(view.capability.write,'SOURCE_READ_ONLY');
          if(plan) {
            const state=planningStatus(input);
            check(state.status==='READY' && state.sync.find(s=>s.id===delta.id)?.state==='due','SYNC_PENDING');
          }
        }
        return {result,snapshot:{identity,policy:input.policy,plan},
          effect:view.synchronized?undefined:()=>perform(input,view,request)};
      };
      let result=await transact(root,request,prepare,preview);
      // transact проверил совпадение исходного запроса. Для незавершённого
      // эффекта разрешена только проверка, без повторного вызова apply.
      if(!preview && result.reasons?.[0]?.code==='RECOVERY_REQUIRED') {
        const recovery={project:request.project,actor,operationId,original:request};
        const pending=await recover(root,recovery);
        if(!pending.digest || pending.phase!=='external') return result;
        result=await recover(root,{...recovery,digest:pending.digest},async()=>{
          if(source?.type==='external') {
            const outcome=await client?.lookup?.({project:request.project,actor,operationId,fingerprint:hash(request)});
            if(outcome?.status!=='applied') return failure('OUTCOME_UNKNOWN','Нет подтверждения записи.',{unknown:true});
          }
          const view=await snapshot(input);
          if(view.synchronized) return decision([],{synchronized:true,sourceRevision:view.sourceRevision});
          if(view.capability?.exportOnly && view.patches.length && view.patches.every(p=>p.before===p.after))
            return decision([],{synchronized:false,exported:true});
          return failure('OUTCOME_UNKNOWN','Нужна сверка результата.',{unknown:true});
        });
      }
      return result.outcome?{...result,synchronized:result.outcome.synchronized}:result;
    } catch(e) { return unavailable(e); }
  }

  /** @param {{source:string,area:string,rule:string,actor?:unknown}} key */
  async function readRule({source,area,rule,actor}) {
    try {
      guard();
      const d={source,area,rule};
      const {current,version,references,coverage}=await inspect(root,sourceFor(d),clientFor(d),d,{actor});
      guard();
      return decision([],{current,sourceRevision:version,references:references??[],coverage});
    } catch(e) { return unavailable(e); }
  }

  async function search(input) {
    try {
      guard();
      const matches=await searchRules(root,sourceFor(input),clientFor(input),input);
      guard();
      return decision([],{matches});
    } catch(e) { return unavailable(e); }
  }

  return {search,preview:input=>execute(input,true),apply:input=>execute(input,false),reconcile,
    read:readRule,resolve:readRule,capabilities:id=>capabilities(own(sources,id),own(clients,id))};
}
