import {verifyClosure} from '../decision/acceptance.mjs';
import {resolveAcceptanceSubject,withAncestors} from '../decision/obligations.mjs';
import {realpathSync} from 'node:fs';
import {stat,safe} from '../../config/roots.mjs';
import {cycles,decision,filled,hash,own,reason,same} from './common.mjs';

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

function requiresClosure(edge,scopes) {
  return edge.condition==='closed'||scopes.some(s=>s?.requireClosure===true||s?.independentClosure===true||
    s?.acceptance?.independentClosure===true);
}

function relations(links,errors,plans,projects,policy,subject) {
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
  const graph=graphs.get('depends-on');
  const wait=(from,to)=>{
    if(!graph.has(from)) graph.set(from,new Set());
    graph.get(from).add(to);
  };
  // Закрытие ждёт обязательные единицы. Публикация контракта сама
  // по себе не создаёт зависимости от закрытия плана поставщика.
  for(const edge of edges) {
    if(!['depends-on','consumes'].includes(edge.type)) continue;
    const {from,to}=edge;
    const scopes=[policy,edge.policy,...projects.filter(p=>[from.project,to.project].includes(p.id)).map(p=>p.policy)];
    if(!requiresClosure(edge,scopes)) continue;
    const plan=plans.find(p=>p.project===to.project && p.id===to.plan);
    if(!plan) continue;
    const closure=key({project:to.project,plan:to.plan,id:to.plan,kind:'plan'});
    wait(key(from),closure);
    for(const unit of plan.units??[]) if(!unit.retired && unit.required!==false && unit.kind!=='group')
      wait(closure,key({project:to.project,plan:to.plan,id:unit.id,kind:unit.kind??'task'}));
  }
  for(const [type,graph] of graphs) for(const path of cycles(graph)) {
    if(subject&&!path.includes(key(subject))) continue;
    errors.push(reason('WORKSPACE_CYCLE','Обнаружен цикл связей.',{type,path:path.map(id=>JSON.parse(id))}));
  }
  return {edges,reverse};
}

function matchesLink(edge,record) {
  return (edge.revision==null || record.revision===edge.revision) &&
    (!edge.target || record.target===edge.target) && (!edge.contract || record.contract===edge.contract) &&
    (edge.inputs??[]).every(input=>record.inputs?.some(i=>key(i)===key(input)&&i.revision===input.revision));
}

function selectRevision(edge,records) {
  const fail=(code,unknown=false)=>({error:reason(code,'Не подтверждено условие зависимости.',{subject:edge.to,unknown})});
  const scoped=records.filter(e=>edge.current || edge.generation==null || e.generation===edge.generation);
  if(!scoped.length) return fail('DEPENDENCY_UNKNOWN',true);
  if(scoped.some(e=>!Number.isSafeInteger(e.generation)||e.generation<1)) return fail('DEPENDENCY_UNVERIFIED');

  // По умолчанию новое поколение черновика не отменяет прежний опубликованный результат.
  // Для актуальной версии все ограничения проверяем только после выбора редакции.
  const candidates=edge.current?scoped:scoped.filter(e=>matchesLink(edge,e));
  if(!candidates.length) return fail('DEPENDENCY_MISMATCH');
  const eligible=edge.current?candidates:candidates.filter(e=>e[edge.condition]===true && e.compatible!==false &&
    (!edge.closure||e.closed===true));
  const generation=(eligible.length?eligible:candidates).reduce((max,e)=>Math.max(max,e.generation),0);
  if(edge.generation!=null && generation!==edge.generation) return fail('DEPENDENCY_MISMATCH');
  const items=candidates.filter(e=>e.generation===generation);
  if(items.some(e=>!filled(e.revision) || e.current!==undefined && typeof e.current!=='boolean'))
    return fail('DEPENDENCY_UNVERIFIED');
  const marked=new Set(items.filter(e=>e.current===true).map(e=>e.revision));
  if(marked.size>1 || items.some(e=>e.current===false && marked.has(e.revision)))
    return fail('DEPENDENCY_CONFLICT');
  if(!marked.size && (new Set(items.map(e=>e.revision)).size!==1 || edge.current && items.some(e=>e.current===false)))
    return fail('DEPENDENCY_AMBIGUOUS',true);

  const revision=marked.size?[...marked][0]:items[0].revision;
  return {record:items.find(e=>e.revision===revision)};
}

function resolveLink(edge,projects,evidence,policy,now) {
  const subject=edge.to;
  const issue=(code,unknown=false)=>reason(code,'Не подтверждено условие зависимости.',{subject,unknown});
  const reject=(code,unknown=false)=>({errors:[issue(code,unknown)]});
  const owner=projects.get(subject.project),consumer=projects.get(edge.from.project);
  if(!owner || !consumer || owner.available===false || owner.access===false) return reject('DEPENDENCY_UNKNOWN',true);
  const scopes=[policy,owner.policy,consumer.policy,edge.policy];
  const independent=scopes.some(s=>s?.independentClosure===true||s?.acceptance?.independentClosure===true);
  const condition=edge.condition??(edge.type==='consumes'?'published':null);
  if(!['closed','published','accepted','implemented','delivered','verified'].includes(condition)) return reject('WORKSPACE_CONDITION');
  const closure=requiresClosure(edge,scopes);
  const records=evidence.filter(e=>key(e)===key(subject));
  const {record:result,error}=selectRevision({...edge,condition,closure},records);
  if(error) return {errors:[error]};

  // Независимые причины сохраняем в постоянном порядке. Недоступность одного
  // свидетельства не снимает явного запрета на той же редакции.
  const facts=records.filter(e=>e.generation===result.generation && e.revision===result.revision);
  const errors=[];
  if(facts.some(e=>e.revoked||e.rolledBack||e.compatible===false||e.integrity===false))
    errors.push(issue('DEPENDENCY_REVOKED'));
  if(facts.some(e=>!matchesLink(edge,e))) errors.push(issue('DEPENDENCY_MISMATCH'));
  if(facts.some(e=>!filled(e.source)||!filled(e.proof)||e.verified!==true||e[condition]!==true ||
    scopes.some(s=>s?.allowedSources && !s.allowedSources.includes(e.source))))
    errors.push(issue('DEPENDENCY_UNVERIFIED'));
  const closureConflict=closure && facts.some(e=>e.closed!==result.closed || !same(e.closure,result.closure));
  if(closureConflict || facts.some(e=>e.source!==result.source || e.proof!==result.proof))
    errors.push(issue('DEPENDENCY_CONFLICT'));
  if(closure && !closureConflict) {
    const data=result.closure;
    if(!result.closed||!data?.plan||data.plan.project!==subject.project||data.plan.id!==subject.plan||
      data.plan.generation!==result.generation||
      subject.kind==='plan'&&data.receipt&&data.receipt.revision!==result.revision) errors.push(issue('CLOSURE_REQUIRED'));
    else {
      const verified=verifyClosure({plan:data.plan,receipt:data.receipt,checksum:data.checksum,proof:data.proof,
        policy:owner.policy??{},now,requireIndependent:independent});
      if(verified.status!=='READY') errors.push(issue('CLOSURE_REQUIRED',verified.status==='UNKNOWN'));
    }
  }
  if(facts.some(e=>e.available===false||e.stale===true||e.trustAvailable===false))
    errors.push(issue('DEPENDENCY_UNKNOWN',true));
  if(errors.length) return {errors};
  const {project,plan,kind,id}=subject;
  return {basis:{project,plan,kind,id,condition,generation:result.generation,revision:result.revision,
    source:result.source,proof:result.proof,...(closure?{receipt:result.closure.checksum}:{})}};
}

// Удаляем закрытые записи до построения графа и диагностик. Для
// обязательной связи оставляем только факт недоступности.
export function visibleWorkspace(snapshot,access={}) {
  const {projects=[],links=[],subject}=snapshot;
  const hidden=new Set(projects.filter(p=>p.access===false||p.access?.read===false||own(access,p.id)===false).map(p=>p.id));
  const visible=ref=>!hidden.has(ref?.project);
  let unavailable=!!subject&&!visible(subject);
  const filtered=links.filter(link=>{
    const allowed=visible(link.from)&&visible(link.to)&&(link.inputs??[]).every(visible);
    if(!allowed && ['depends-on','blocks','consumes','conflicts-with'].includes(link.type)) {
      const consumer=link.type==='blocks'?link.to:link.from;
      if(!subject || subject&&consumer&&key(consumer)===key(subject) ||
          link.type==='conflicts-with'&&link.to&&key(link.to)===key(subject)) unavailable=true;
    }
    return allowed;
  });
  return {projects:projects.filter(p=>!hidden.has(p.id)),links:filtered,
    plans:(snapshot.plans??[]).filter(visible),bindings:(snapshot.bindings??[]).filter(visible),
    evidence:(snapshot.evidence??[]).filter(visible),steps:(snapshot.steps??[]).filter(visible),
    total:projects.length,unavailable:unavailable||(snapshot.steps??[]).some(s=>!visible(s))};
}

/**
 * @param {{status?: string, reasons?: Array<{code:string,message:string}>, projects?: Array<{id:string} & Record<string,unknown>>,
 *   bindings?: Array<{project:string,root:string} & Record<string,unknown>>,
 *   plans?: Array<Record<string,unknown>>,access?:Record<string,boolean>,
 *   links?: Array<Record<string,unknown>>,evidence?: Array<Record<string,unknown>>,
 *   subject?: Record<string,unknown>,policy?: Record<string,unknown>,now?: string,
 *   expected?: Record<string,string>, mode?: 'observe'|'manual'|'managed',
 *   operationId?: string,steps?: Array<Record<string,unknown>>}} input
 */
export function evaluateWorkspace(input) {
  const {status,subject,policy={},now,expected,mode='observe',operationId}=input;
  if(status && status!=='READY') return decision([reason('WORKSPACE_UNKNOWN','Нет подтверждения текущего состояния.',{unknown:status!=='BLOCKED'})]);
  const {projects,bindings,links,evidence,steps,plans,total,unavailable}=visibleWorkspace(input,input.access);
  const errors=[],basis=[],registered=new Map(),revisions=new Map(),overview=[];
  if(unavailable) errors.push(reason('DEPENDENCY_UNKNOWN','Недоступно обязательное условие.',{unknown:true}));
  const declared=projects.flatMap(p=>(p.plans??[]).map(plan=>({...plan,project:p.id})));
  const {edges,reverse}=relations(links,errors,[...plans,...declared],projects,policy,subject);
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
    if(result.errors) errors.push(...result.errors);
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
      } else if(observed.clean!==true||observed.fastForward!==true||observed.target!==step.target||
        observed.revision!==step.expected||observed.next!==step.revision||observed.source!==row.source) {
        errors.push(reason('WORKSPACE_UPDATE','Условие прямого продвижения не выполнено.',{id:step.id}));
      }
      targets.add(step.project);
      managed.push({...step,operationId:child});
    }
  }
  const inputs=Object.fromEntries(revisions);
  const selected=Object.fromEntries([...revisions].filter(([id])=>affected.has(id)));
  const fingerprint=hash({subject,policy,projects:projects.filter(p=>affected.has(p.id)),links:relevant,
    basis,revisions:selected,steps:managed,errors});
  return decision(errors,{basis,revisions:inputs,projects:overview,reverse,total,steps:managed,fingerprint});
}

export function workspaceSubjects(plan,request={}) {
  const ref=({kind,id})=>({project:plan.project,plan:plan.id,kind,id});
  const subjects=[ref({kind:'plan',id:plan.id})];
  const {action,unit,subject,delta}=request;
  let units;
  if(action==='sync'&&!plan.requirements.some(d=>d.id===delta)) return subjects;
  if(action==='sync'||action==='accept'||!action) {
    const scope=resolveAcceptanceSubject(plan,action==='sync'
      ?{subject:{kind:'requirement',id:delta}}:{unit,subject});
    if(scope.kind==='requirement') subjects.push(ref(scope));
    if(scope.kind!=='plan') units=scope.units;
  } else if(unit!=null && action!=='complete') units=[unit];
  if(!units) {
    for(const d of plan.requirements) if(d.required!==false) subjects.push(ref({kind:'requirement',id:d.id}));
    units=plan.units.filter(u=>!u.retired&&u.required!==false).map(u=>u.id);
  }
  const selected=withAncestors(plan,units);
  for(const item of plan.units) if(!item.retired&&selected.has(item.id)) subjects.push(ref(item));
  return subjects;
}

export async function attachWorkspace(ctx,options,request=ctx) {
  if(!options.workspace) return;
  const {plan,actor,now}=ctx;
  let observed;
  try {observed=structuredClone(await options.workspace(structuredClone({plan,actor})));}
  catch {observed=decision([reason('WORKSPACE_UNKNOWN','Нет подтверждения текущего состояния.',{unknown:true})]);}
  if(!observed || observed.status && observed.status!=="READY") {
    ctx.workspace=evaluateWorkspace({status:observed?.status??'UNKNOWN'});
    ctx.workspaceFor=()=>ctx.workspace;
    return;
  }
  const plans=[plan,...(observed.plans??[])];
  const individual=new Map(),combined=new Map();
  const evaluate=subject=>{
    const id=key(subject);
    if(!individual.has(id)) individual.set(id,evaluateWorkspace({...observed,plans,subject,now}));
    return individual.get(id);
  };
  ctx.workspaceFor=input=>{
    const {action,unit,subject,delta}=input;
    const id=JSON.stringify([action,unit,subject?.kind,subject?.id,delta]);
    if(combined.has(id)) return combined.get(id);
    const verdicts=workspaceSubjects(plan,input).map(evaluate);
    const unique=rows=>[...new Map(rows.map(row=>[hash(row),row])).values()];
    const basis=unique(verdicts.flatMap(v=>v.basis));
    const reasons=unique(verdicts.flatMap(v=>v.reasons));
    const result={...verdicts[0],...decision(reasons),basis,fingerprint:hash(verdicts.map(v=>v.fingerprint))};
    combined.set(id,result);
    return result;
  };
  ctx.workspace=ctx.workspaceFor(request);
}
