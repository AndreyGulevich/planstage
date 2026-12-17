import {randomUUID} from 'node:crypto';
import {transact,recover} from '../store.mjs';
import {decision,failure,filled,hash,own,same} from './common.mjs';
import {evaluateWorkspace,rootIdentity,visibleWorkspace} from './workspace.mjs';

const unknown=()=>failure('WORKSPACE_UNKNOWN','Не удалось подтвердить состояние проекта.',{unknown:true});
const denied=()=>failure('WORKSPACE_DENIED','Обновление не разрешено.');

// Клиент хранит исходы по ID шага и выполняет только условное прямое
// продвижение. Утерянный ответ проверяем до любого повторного действия.
export function createWorkspaceUpdates({root,project,bindings,clients,authorize,policyDigest=undefined}) {
  const identity=rootIdentity(root);
  async function run(value,preview,resumeOnly=false) {
    const {actor,operationId,projects,steps,digest}=structuredClone(value);
    if(!actor||!filled(operationId)||!Array.isArray(projects)||!Array.isArray(steps)||!steps.length) return denied();
    if(identity!==rootIdentity(root)) return denied();
    if(projects.some(p=>p.access===false||p.access?.read===false||p.available===false||p.access?.update===false)) return denied();
    const participants=projects.map(({id,source,copy,scope})=>({id,source,copy,scope,local:true}));
    const base=()=>evaluateWorkspace({projects:participants,bindings});
    const bound=base();
    if(bound.status!=='READY') return bound;
    const revisions=bound.revisions;
    const request={project,operationId,actor,action:'workspace-update',projects:participants,steps,identity,revisions,digest,policyDigest};
    const observe=async step=>{
      const row=participants.find(p=>p.id===step.project);
      const binding=bindings.find(b=>b.project===step.project&&(!row?.copy||row.copy===b.copy));
      const client=own(clients,step.project);
      if(!row||!filled(row.source)||!binding||!client?.observe||!client?.lookup||!client?.update) return null;
      const state=base();
      if(state.status!=='READY'||!same(state.revisions,revisions)) return null;
      const context={project:row.id,root:binding.root,source:row.source,scope:row.scope,actor,target:step.target};
      const observation=await client.observe(context);
      if(!observation||observation.status&&observation.status!=='READY'||observation.source!==row.source||!same(base().revisions,revisions)) return null;
      return {client,context,observation};
    };
    const plan=async()=>{
      const rows=structuredClone(participants);
      for(const step of steps) {
        const observed=await observe(step);
        if(authorize&&await authorize(structuredClone(request))!==true) return denied();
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
            if(await authorize?.(structuredClone(request))!==true) return unknown();
            const current=base();
            if(identity!==rootIdentity(root)||current.status!=='READY'||!same(current.revisions,revisions)) return unknown();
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
    if((!preview||authorize) && await authorize?.(structuredClone(request))!==true) return denied();
    const check=async()=>await authorize?.(structuredClone(request))===true?decision():denied();
    if(resumeOnly) {
      const current=await recover(root,{project,operationId,actor,original:request},undefined,check);
      if(!current.phase) return current;
    }
    let result=await transact(root,request,async()=>{
      const view=await plan();
      if(view.status!=='READY') return view;
      return {result:{steps:view.steps,revisions},access:{tool:'workspace',action:'updateWorkspace'},effect:()=>effect(false)};
    },preview,check);
    if(!preview && result.reasons?.[0]?.code==='RECOVERY_REQUIRED') {
      const recovery={project,actor,operationId,original:request};
      const pending=await recover(root,recovery,undefined,check);
      if(['external','pending'].includes(pending.phase) && pending.digest)
        result=await recover(root,{...recovery,digest:pending.digest},()=>effect(true),check);
    }
    return result.status==='UNKNOWN'?{...result,completed}:result;
  }
  return {preview:input=>run(input,true).catch(unknown),apply:input=>run(input,false).catch(unknown),
    recover:input=>run(input,false,true).catch(unknown)};
}

// Конфигурацию, источники, копии и клиентов выбирает интегратор.
// Публичный запрос перечисляет только желаемые шаги и подтверждение.
export async function workspaceTool({root,project,options,actor,mode,input,authorize,validate}) {
  if(!['inspect','preview','apply','recover'].includes(mode)) return denied();
  const permitted=async()=>{
    const result=await authorize();
    return (result===true||result?.status==='READY')&&validate();
  };
  if(!await permitted()) return denied();
  const snapshot=async()=>{
    try {
      const data=await options.workspace?.(structuredClone({project,actor}));
      if(!data||data.status&&data.status!=='READY'||!Array.isArray(data.projects)) return null;
      const {now,...state}=data;
      return structuredClone(state);
    } catch {return null;}
  };
  const current=await snapshot();
  if(!current) return unknown();
  const {projects,bindings}=visibleWorkspace(current,current.access);
  const clients=options.workspaceClients??{};
  const update=current.mode??'observe';
  if(mode==='inspect') {
    const rows=structuredClone(projects);
    if(!await permitted()) return denied();
    // Строка пути не фиксирует копию. Сохраняем привязки всех видимых
    // участников до первого обращения к клиенту, включая следующие цели.
    const revisions=()=>evaluateWorkspace({projects,bindings,expected:current.expected}).revisions;
    const initial=revisions();
    if(update!=='manual') for(const row of rows) {
      const client=own(clients,row.id);
      if(!client?.observe||!own(initial,row.id)) continue;
      const binding=bindings.find(b=>b.project===row.id&&(!row.copy||row.copy===b.copy));
      if(!binding) continue;
      try {
        const observed=await client.observe({project:row.id,source:row.source,root:binding.root,scope:row.scope,actor,target:row.target});
        if(observed?.source!==row.source||observed?.target!==row.target||
           observed?.status&&observed.status!=='READY'||!filled(observed.revision)||!filled(observed.next)) throw Error('WORKSPACE_UNKNOWN');
        row.observation={source:observed.source,observedAt:observed.observedAt,
          state:observed.revision===observed.next?'current':observed.fastForward===true?'behind':'diverged'};
      } catch {row.observation={state:'unknown'};}
      // Следующий клиент и выдача данных требуют прежних прав и редакций.
      if(!await permitted()) return denied();
      const latest=await snapshot();
      if(!await permitted()) return denied();
      if(!same(latest,current)||!same(initial,revisions())) return unknown();
    }
    const observedProjects=current.projects.map(p=>rows.find(r=>r.id===p.id)??p);
    return evaluateWorkspace({...current,subject:undefined,now:new Date().toISOString(),projects:observedProjects,
      mode:update==='manual'?'manual':'observe',steps:[]});
  }
  if(update!=='managed'||!Array.isArray(input.steps)||!input.steps.length||
      mode!=='preview'&&(!filled(input.operationId)||!filled(input.digest))) return denied();
  const targets=new Set(input.steps.map(s=>s.project));
  const select=data=>{
    const rows=visibleWorkspace(data,data.access).projects.filter(p=>targets.has(p.id));
    if(data.mode!=='managed'||rows.length!==targets.size||input.steps.some(step=>{
      const row=rows.find(p=>p.id===step.project);
      const scopes=[data.policy,row?.policy];
      return !row || row.access?.update===false || row.available===false ||
        row.target&&row.target!==step.target || scopes.some(s=>s?.managed===false||
        s?.allowedTargets&&!s.allowedTargets.includes(step.target)||s?.allowedSources&&!s.allowedSources.includes(row.source));
    })) return null;
    return rows;
  };
  const participants=select(current);
  if(!participants) return denied();
  const fingerprint=(data,rows)=>hash({policy:data.policy,projects:rows.map(({observation,...row})=>row),
    bindings:data.bindings?.filter(b=>targets.has(b.project))});
  const expected=fingerprint(current,participants);
  const recheck=async()=>{
    const data=await snapshot();
    const rows=data&&select(data);
    return !!rows && fingerprint(data,rows)===expected && await permitted();
  };
  const updates=createWorkspaceUpdates({root,project,bindings,clients,authorize:recheck,policyDigest:expected});
  return updates[mode]({actor,operationId:input.operationId??randomUUID(),projects:participants,steps:input.steps,digest:input.digest});
}

export {prepareRevision,applyRevision} from "../../application/core-revise.mjs";
