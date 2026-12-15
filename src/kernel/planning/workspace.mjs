import {verifyClosure} from '../decision/acceptance.mjs';
import {realpathSync} from 'node:fs';
import {stat,safe} from '../../config/roots.mjs';
import {cycles,decision,filled,hash,own,reason} from './common.mjs';

const key=ref=>JSON.stringify([ref.project,ref.plan,ref.kind,ref.id]);
const valid=ref=>ref && [ref.project,ref.plan,ref.id].every(filled) &&
  ['plan','task','stage','requirement','contract'].includes(ref.kind);
const inverse={
  'depends-on':'blocks',blocks:'depends-on',parent:'child',child:'parent',supersedes:'superseded-by',
  implements:'implemented-by',provides:'provided-by',consumes:'consumed-by',
  'related-to':'related-to',duplicates:'duplicates','conflicts-with':'conflicts-with'
};

export function rootIdentity(root) {
  const local=stat(root);
  if(!local?.isDirectory()) throw Error('ROOT_CHANGED');
  return hash([realpathSync(root),local.dev,local.ino]);
}

function bindingRevision(project,bindings) {
  const candidates=bindings.filter(b=>b.project===project.id && (!project.copy||project.copy===b.copy));
  if(!candidates.length) return null;
  if(candidates.length!==1 || project.root!==undefined) throw Error('AMBIGUOUS_ROOT');
  const binding=candidates[0];
  const identity=rootIdentity(binding.root);
  if((binding.identity && identity!==binding.identity) || (project.source && project.source!==binding.source)) throw Error('ROOT_CHANGED');
  if(project.scope && !binding.scopes?.includes(project.scope)) throw Error('INVALID_SCOPE');
  const scope=project.scope ? rootIdentity(safe(binding.root,project.scope)) : undefined;
  return hash({identity,scope,copy:binding.copy,source:binding.source,revision:binding.revision});
}

function relations(links,errors) {
  const graphs=new Map(),edges=[],parents=new Map(),reverse=[];
  for(const link of links) {
    const {type,from,to}=link;
    if(!own(inverse,type)||!valid(from)||!valid(to)||
      (['consumes','provides'].includes(type) && to.kind!=='contract') ||
      (type==='implements' && !['requirement','contract'].includes(to.kind))) {
      errors.push(reason('WORKSPACE_LINK','Недопустимый вид связи или предмет.'));
      continue;
    }
    reverse.push({...link,type:inverse[type],from:to,to:from});
    const edge=['blocks','child'].includes(type)?{...link,from:to,to:from,type:inverse[type]}:link;
    edges.push(edge);
    const family=edge.type==='consumes'?'depends-on':edge.type;
    if(!['depends-on','parent','supersedes'].includes(family)) continue;
    const a=key(edge.from),b=key(edge.to);
    if(family==='parent') {
      if(parents.has(a)&&parents.get(a)!==b) errors.push(reason('WORKSPACE_PARENT','Указаны разные родители.',{subject:edge.from}));
      parents.set(a,b);
    }
    if(!graphs.has(family)) graphs.set(family,new Map());
    const graph=graphs.get(family);
    if(!graph.has(a)) graph.set(a,new Set());
    graph.get(a).add(b);
  }
  for(const [type,graph] of graphs) for(const path of cycles(graph)) {
    errors.push(reason('WORKSPACE_CYCLE','Обнаружен цикл связей.',{type,path:path.map(id=>JSON.parse(id))}));
  }
  return {edges,reverse};
}

function resolveLink(edge,projects,evidence,policy,now) {
  const subject=edge.to;
  const reject=(code,unknown=false)=>({error:reason(code,'Не подтверждено условие зависимости.',{subject,unknown})});
  const owner=projects.get(subject.project),consumer=projects.get(edge.from.project);
  if(!owner || !consumer || owner.available===false || owner.access===false) return reject('DEPENDENCY_UNKNOWN',true);
  const scopes=[policy,owner.policy,consumer.policy,edge.policy];
  const independent=scopes.some(s=>s?.independentClosure===true||s?.acceptance?.independentClosure===true);
  const condition=edge.condition??(edge.type==='consumes'?'published':null);
  if(!['closed','published','accepted','implemented','delivered','verified'].includes(condition)) return reject('WORKSPACE_CONDITION');
  const closure=condition==='closed'||independent||scopes.some(s=>s?.requireClosure===true);
  const records=evidence.filter(e=>key(e)===key(subject));
  const latest=Math.max(...records.map(e=>e.generation));
  const items=records.filter(e=>edge.generation==null || e.generation===edge.generation);
  if(!items.length) return reject('DEPENDENCY_UNKNOWN',true);
  const candidates=items.filter(e=>(!edge.current||e.generation===latest) &&
    (!edge.revision||e.revision===edge.revision) && (!edge.target||e.target===edge.target)
    && (!edge.contract||e.contract===edge.contract) &&
    (edge.inputs??[]).every(input=>e.inputs?.some(i=>key(i)===key(input)&&i.revision===input.revision)))
    .sort((a,b)=>b.generation-a.generation);
  if(!candidates.length) return reject('DEPENDENCY_MISMATCH');
  const result=candidates.find(e=>e[condition]===true && e.compatible!==false && (!closure||e.closed===true))??candidates[0];
  if(items.some(e=>e.generation===result.generation && e.revision===result.revision &&
      (e.revoked||e.rolledBack||e.compatible===false||e.integrity===false))) return reject('DEPENDENCY_REVOKED');
  if(result.available===false || result.stale===true || result.trustAvailable===false) return reject('DEPENDENCY_UNKNOWN',true);
  if(!filled(result.revision)||!filled(result.proof)||!filled(result.source)||!Number.isSafeInteger(result.generation)
    || result.generation<1 || !result.verified || result[condition]!==true ||
    scopes.some(s=>s?.allowedSources && !s.allowedSources.includes(result.source))) return reject('DEPENDENCY_UNVERIFIED');
  if(closure) {
    const data=result.closure;
    if(!result.closed||!data?.plan||data.plan.project!==subject.project||data.plan.id!==subject.plan||
      data.plan.generation!==result.generation) return reject('CLOSURE_REQUIRED');
    const verified=verifyClosure({plan:data.plan,receipt:data.receipt,checksum:data.checksum,proof:data.proof,
      policy:owner.policy??{},now,requireIndependent:independent});
    if(verified.status!=='READY') return reject('CLOSURE_REQUIRED',verified.status==='UNKNOWN');
  }
  return {basis:{...subject,condition,generation:result.generation,revision:result.revision,
    source:result.source,proof:result.proof,...(closure?{receipt:result.closure.checksum}:{})}};
}

/**
 * @param {{status?: string, reasons?: Array<{code:string,message:string}>, projects?: Array<{id:string} & Record<string,unknown>>,
 *   bindings?: Array<{project:string,root:string} & Record<string,unknown>>,
 *   links?: Array<Record<string,unknown>>,evidence?: Array<Record<string,unknown>>,
 *   subject?: Record<string,unknown>,policy?: Record<string,unknown>,now?: string,
 *   expected?: Record<string,string>, mode?: 'observe'|'manual'|'managed',
 *   operationId?: string,steps?: Array<Record<string,unknown>>}} input
 */
export function evaluateWorkspace({status,reasons,projects=[],bindings=[],links=[],evidence=[],subject,policy={},now,expected,mode='observe',operationId,steps=[]}) {
  if(status && status!=='READY') return decision((reasons?.length?reasons:[reason('WORKSPACE_UNKNOWN','Нет подтверждения текущего состояния.')])
    .map(r=>({...r,unknown:status!=='BLOCKED'})));
  const errors=[],basis=[],registered=new Map(),revisions=new Map(),overview=[];
  const {edges,reverse}=relations(links,errors);
  const affected=new Set(subject?[subject.project]:projects.map(p=>p.id));
  const relevant=edges.filter(edge=>!subject || key(subject)===key(edge.from) ||
    (edge.type==='conflicts-with' && key(subject)===key(edge.to)));
  for(const edge of relevant) if(['depends-on','consumes'].includes(edge.type)) affected.add(edge.to.project);
  for(const project of projects) {
    const id=project.id;
    if(!filled(id)||registered.has(id)||project.root!==undefined) errors.push(reason('WORKSPACE_PROJECT','Проверьте ID и локальную привязку.',{id}));
    registered.set(id,project);
    const active=affected.has(id);
    const sources=bindings.filter(b=>b.project===id);
    let status=project.available===false || project.access===false ? 'UNKNOWN':'READY';
    if(status==='READY' && (sources.length||project.copy||project.local||own(expected,id))) {
      try {
        const revision=bindingRevision(project,bindings);
        if(!revision) status='UNKNOWN';
        else if(expected && own(expected,id)!==revision) status='BLOCKED';
        else revisions.set(id,revision);
      } catch { status='BLOCKED'; }
    }
    if(active && status!=='READY') errors.push(reason('WORKSPACE_BINDING','Не подтверждена привязка проекта.',{id,unknown:status==='UNKNOWN'}));
    overview.push({id,status,update:mode==='manual'?'manual':project.observation?.state??'unknown'});
  }
  for(const edge of relevant) {
    if(edge.type==='conflicts-with') errors.push(reason('WORKSPACE_CONFLICT','Противоречие между предметами.',{from:edge.from,to:edge.to}));
    if(!['depends-on','consumes'].includes(edge.type)) continue;
    const result=resolveLink(edge,registered,evidence,policy,now);
    if(result.error) errors.push(result.error);
    else basis.push(result.basis);
  }
  const managed=[];
  if(mode==='managed') {
    const targets=new Set();
    if(!filled(operationId)||!steps.length) errors.push(reason('WORKSPACE_OPERATION','Укажите операцию и её цели.'));
    for(const step of steps) {
      const row=registered.get(step.project),observed=row?.observation;
      const child=hash([operationId,step.project,step.target,step.id]);
      if(![step.id,step.project,step.target,step.expected,step.revision].every(filled)||
        !row||!revisions.has(step.project)||targets.has(step.project)) {
        errors.push(reason('WORKSPACE_STEP','Нет однозначной привязки шага.',{id:step.id}));
      } else if(!observed) {
        errors.push(reason('WORKSPACE_UNKNOWN','Нет снимка для обновления.',{id:step.id,unknown:true}));
      } else if(!observed.clean||!observed.fastForward||observed.target!==step.target||
        observed.revision!==step.expected||observed.next!==step.revision||observed.source!==row.source) {
        errors.push(reason('WORKSPACE_UPDATE','Условие прямого продвижения не выполнено.',{id:step.id}));
      }
      targets.add(step.project);
      managed.push({...step,operationId:child});
    }
  }
  const inputs=Object.fromEntries(revisions);
  const fingerprint=hash({subject,policy,projects:projects.filter(p=>affected.has(p.id)),links:relevant,
    basis,revisions:inputs,steps:managed,errors});
  return decision(errors,{basis,revisions:inputs,projects:overview,reverse,total:projects.length,steps:managed,fingerprint});
}
