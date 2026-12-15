import {transact,recover} from '../store.mjs';
import {decision,failure,filled,hash,own,same} from './common.mjs';
import {evaluateWorkspace,rootIdentity} from './workspace.mjs';

const unknown=()=>failure('WORKSPACE_UNKNOWN','Не удалось подтвердить состояние проекта.',{unknown:true});
const denied=()=>failure('WORKSPACE_DENIED','Обновление не разрешено.');

// Клиент хранит исходы по ID шага и выполняет только условное прямое
// продвижение. Утерянный ответ проверяем до любого повторного действия.
export function createWorkspaceUpdates({root,project,bindings,clients,authorize}) {
  const identity=rootIdentity(root);
  async function run(value,preview) {
    const {actor,operationId,projects,steps,digest}=structuredClone(value);
    if(!actor||!filled(operationId)||!Array.isArray(projects)||!Array.isArray(steps)||!steps.length) return denied();
    if(identity!==rootIdentity(root)) return denied();
    const participants=projects.map(({id,source,copy,scope})=>({id,source,copy,scope,local:true}));
    const base=()=>evaluateWorkspace({projects:participants,bindings});
    const bound=base();
    if(bound.status!=='READY') return bound;
    const revisions=bound.revisions;
    const request={project,operationId,actor,action:'workspace-update',projects:participants,steps,identity,revisions,digest};
    const observe=async step=>{
      const row=participants.find(p=>p.id===step.project);
      const binding=bindings.find(b=>b.project===step.project&&(!row?.copy||row.copy===b.copy));
      const client=own(clients,step.project);
      if(!row||!filled(row.source)||!binding||!client?.observe||!client?.lookup||!client?.update) return null;
      const state=base();
      if(state.status!=='READY'||!same(state.revisions,revisions)) return null;
      const context={project:row.id,root:binding.root,source:row.source,scope:row.scope,actor,target:step.target};
      const observation=await client.observe(context);
      if(!observation||observation.source!==row.source||!same(base().revisions,revisions)) return null;
      return {client,context,observation};
    };
    const plan=async()=>{
      const rows=structuredClone(participants);
      for(const step of steps) {
        const observed=await observe(step);
        if(!observed) return unknown();
        rows.find(p=>p.id===step.project).observation=observed.observation;
      }
      return evaluateWorkspace({projects:rows,mode:'managed',operationId,steps,bindings,expected:revisions});
    };
    const completed=[];
    const effect=async resume=>{
      for(const step of steps) {
        try {
          const info=await observe(step);
          if(!info) return unknown();
          const {client,context,observation}=info;
          const child=hash([operationId,step.project,step.target,step.id]);
          const params={...context,expected:step.expected,revision:step.revision,operationId:child,fingerprint:hash(request)};
          let outcome=resume?await client.lookup(params):{status:'absent'};
          if(outcome?.status==='absent') {
            if(await authorize?.(structuredClone(request))!==true) return unknown();
            const check=await observe(step);
            if(!check||!same(check.observation,observation)) return unknown();
            const allowed=evaluateWorkspace({projects:participants.map(p=>p.id===step.project?{...p,observation}:p),
              bindings,mode:'managed',operationId,steps:[step],expected:revisions});
            if(allowed.status!=='READY') return unknown();
            outcome=await client.update(params);
          }
          if(outcome?.status!=='applied'||outcome.operationId!==child||outcome.revision!==step.revision) return unknown();
          const after=await observe(step);
          if(after?.observation.revision!==step.revision||after?.observation.target!==step.target) return unknown();
          completed.push(child);
        } catch { return unknown(); }
      }
      return decision([],{completed});
    };
    if(!preview && await authorize?.(structuredClone(request))!==true) return denied();
    let result=await transact(root,request,async()=>{
      const view=await plan();
      if(view.status!=='READY') return view;
      return {result:{steps:view.steps,revisions},effect:()=>effect(false)};
    },preview);
    if(!preview && result.reasons?.[0]?.code==='RECOVERY_REQUIRED') {
      const recovery={project,actor,operationId,original:request};
      const pending=await recover(root,recovery);
      if(pending.phase==='external' && pending.digest)
        result=await recover(root,{...recovery,digest:pending.digest},()=>effect(true));
    }
    return result.status==='UNKNOWN'?{...result,completed}:result;
  }
  return {preview:input=>run(input,true).catch(unknown),apply:input=>run(input,false).catch(unknown)};
}
