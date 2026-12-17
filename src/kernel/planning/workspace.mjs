import {fresh,validTime} from '../decision/common.mjs';
import {verifyClosure} from '../decision/acceptance.mjs';
import {resolveAcceptanceSubject,withAncestors} from '../decision/obligations.mjs';
import {realpathSync} from 'node:fs';
import {stat,safe} from '../../config/roots.mjs';
import {cycles,decision,filled,hash,own,reason,same} from './common.mjs';
import {bindWaitLink,waitKey} from '../decision/links.mjs';

const restrictedInputs=Symbol('restrictedInputs');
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

function resolveLink(edge,projects,evidence,policy,now,consumers=[]) {
  const subject=edge.to;
  const issue=(code,unknown=false)=>reason(code,'Не подтверждено условие зависимости.',{subject,unknown});
  const reject=(code,unknown=false)=>({errors:[issue(code,unknown)]});
  const owner=projects.get(subject.project),consumer=projects.get(edge.from.project);
  if(!owner || !consumer || owner.available===false || owner.access===false) return reject('DEPENDENCY_UNKNOWN',true);
  const scopes=[policy,owner.policy,consumer.policy,edge.policy,...consumers];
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
    e.authorized===false||e.replaced||e.expiresAt!=null&&!fresh(e,now)||
    e.observedAt!=null&&(!validTime(e.observedAt)||Date.parse(e.observedAt)>Date.parse(now))||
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
  if(facts.some(e=>e.available===false||e.unavailable===true||e.stale===true||e.trustAvailable===false))
    errors.push(issue('DEPENDENCY_UNKNOWN',true));
  if(errors.length) return {errors,facts};
  const {project,plan,kind,id}=subject;
  return {facts,basis:{project,plan,kind,id,condition,generation:result.generation,revision:result.revision,
    source:result.source,proof:result.proof,...(closure?{receipt:result.closure.checksum}:{})}};
}

const reference=({project,plan,kind,id})=>({project,plan,kind,id});
const version=({target,contract,generation,revision,...ref})=>({...reference(ref),target,contract,generation,revision});

function participantResult(entry,scopes,{registered,evidence,policy,now}) {
  const subject=reference(entry);
  const {inputs:_,...constraints}=entry;
  const edge={...constraints,type:'depends-on',from:subject,to:subject};
  const policies=[policy,registered.get(entry.project)?.policy,entry.policy,...scopes];
  const result=resolveLink(edge,registered,evidence,policy,now,scopes);
  const {facts,errors=[]}=result;
  if(policies.some(s=>s?.allowedTargets&&!s.allowedTargets.includes(entry.target)))
    errors.push(reason('DEPENDENCY_MISMATCH','Цель не разрешена политикой.',{subject}));
  if(!facts) return {errors};

  // Даже при недоступности источника проверяем известные запреты выбранной
  // редакции. Скрытый набор входов нельзя сравнивать как полный.
  const first=facts[0];
  const pins=row=>Array.isArray(row.inputs)&&row.inputs.every(valid)?row.inputs.map(version):null;
  const visible=facts.filter(row=>!row[restrictedInputs]);
  const checked=visible.length?pins(visible[0]):[];
  if(!checked || visible.some(row=>!same(pins(row),checked))||
    facts.some(row=>row.accepted!==first.accepted))
    errors.push(reason('DEPENDENCY_UNVERIFIED','Проверьте входы и срок подтверждения.',{subject}));
  if(facts.some(row=>typeof row.compatible!=='boolean'))
    errors.push(reason('DEPENDENCY_UNKNOWN','Не подтверждена совместимость.',{subject,unknown:true}));
  if(errors.length) return {errors};
  const observedAt=facts.map(r=>r.observedAt).filter(validTime).sort((a,b)=>Date.parse(b)-Date.parse(a)||a.localeCompare(b))[0];
  return {basis:{...result.basis,target:first.target,contract:first.contract,inputs:checked,
    observedAt:observedAt??null,accepted:first.accepted===true}};
}

// Сценарий задаёт требуемые результаты и точный состав входов каждого.
// Версии входов берём из подтверждений поставщиков в этом же снимке.
function scenarioDecision(scenario,snapshot) {
  const {registered,projects}=snapshot;
  const {id,participants,unavailable}=scenario;
  const errors=[],selected=new Map(),graph=new Map(),basis=[];
  const invalid=()=>errors.push(reason('WORKSPACE_SCENARIO','Проверьте состав сквозного сценария.'));
  const unknown=()=>errors.push(reason('DEPENDENCY_UNKNOWN','Недоступно обязательное условие.',{unknown:true}));
  if(unavailable) unknown();
  if(!filled(id)||!participants.length&&!unavailable) invalid();
  const consumers=new Map();
  for(const item of participants) {
    if(!Array.isArray(item?.inputs)) continue;
    for(const input of item.inputs.filter(valid)) {
      if(!consumers.has(key(input))) consumers.set(key(input),[]);
      consumers.get(key(input)).push(registered.get(item.project)?.policy);
    }
  }
  for(const entry of participants) {
    if(!valid(entry)||!filled(entry.target)||!filled(entry.contract)||!Array.isArray(entry.inputs)||
      !entry.inputs.every(valid)||graph.has(key(entry))) {invalid();continue;}
    const inputs=new Set(entry.inputs.map(key));
    if(inputs.size!==entry.inputs.length) invalid();
    graph.set(key(entry),inputs);
    const project=projects.find(p=>p.id===entry.project);
    if(!project || project.status==='UNKNOWN') {unknown();continue;}
    if(project.status!=='READY') {errors.push(reason('WORKSPACE_BINDING','Не подтверждена привязка проекта.'));continue;}
    const scopes=[scenario.policy,...(consumers.get(key(entry))??[])];
    const {basis:row,errors:issues}=participantResult(entry,scopes,snapshot);
    if(issues) {errors.push(...issues);continue;}
    selected.set(key(entry),row);
    basis.push(row);
  }
  for(const entry of participants) {
    const row=valid(entry)&&selected.get(key(entry));
    if(!row||!Array.isArray(entry.inputs)||!entry.inputs.every(valid)) continue;
    const actual=new Map(row.inputs.map(input=>[key(input),input]));
    const mismatch=input=>{
      const id=key(input),pin=actual.get(id);
      return !pin||!graph.has(id)||['target','contract','generation','revision'].some(field=>input[field]!=null&&pin[field]!==input[field])||
        selected.has(id)&&!same(pin,version(selected.get(id)));
    };
    if(row.inputs.length!==entry.inputs.length||entry.inputs.some(mismatch))
      errors.push(reason('DEPENDENCY_MISMATCH','Проверены другие версии входов.',{subject:reference(row)}));
  }
  if(cycles(graph).length) errors.push(reason('WORKSPACE_CYCLE','Обнаружен цикл входов сценария.'));
  return decision(errors,{id,basis,accepted:!errors.length&&basis.every(row=>row.accepted)});
}

function workspaceOverview(snapshot,errors) {
  const {plans,edges,scenarios}=snapshot;
  const warnings=[],conflicts=[];
  for(const {from,to,type} of edges) {
    if(type==='duplicates') warnings.push(reason('WORKSPACE_DUPLICATE','Возможное дублирование.',{from,to}));
    if(type==='conflicts-with') conflicts.push({from,to});
  }
  const ids=new Set();
  const results=scenarios.map(scenario=>{
    if(ids.has(scenario.id)) errors.push(reason('WORKSPACE_SCENARIO','Повторяется ID сценария.'));
    ids.add(scenario.id);
    const result=scenarioDecision(scenario,snapshot);
    errors.push(...result.reasons);
    return result;
  });
  const acceptance={status:results.length||errors.length?decision(errors).status:'UNKNOWN',
    accepted:!errors.length&&results.length>0&&results.every(row=>row.accepted)};
  return {warnings,conflicts,acceptance,scenarios:results,
    plans:plans.map(({project,id,generation,status})=>({project,id,generation,status:status??'unknown'}))};
}

function freshness(observation,now) {
  const source=filled(observation?.source)?observation.source:null;
  const observedAt=validTime(observation?.observedAt)&&Date.parse(observation.observedAt)<=Date.parse(now)?observation.observedAt:null;
  return {source,observedAt,known:!!source&&!!observedAt};
}

// Удаляем закрытые записи до построения графа и диагностик. Для
// обязательной связи оставляем только факт недоступности.
export function visibleWorkspace(snapshot,access={}) {
  const {projects=[],links=[],subject}=snapshot;
  const hidden=new Set(projects.filter(p=>p.access===false||p.access?.read===false||own(access,p.id)===false).map(p=>p.id));
  const visible=ref=>!hidden.has(ref?.project)&&own(access,ref?.project)!==false;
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
  // Не передаём закрытые ссылки из состава CHECK и проверенных входов
  // даже в сообщения о некорректном формате или циклах.
  const restricted=row=>Array.isArray(row?.inputs)&&!row.inputs.every(visible);
  const scenarios=subject?[]:(snapshot.scenarios??[]).map(row=>{
    const all=Array.isArray(row?.participants)?row.participants:[];
    const participants=all.filter(visible).map(p=>restricted(p)?{...p,inputs:p.inputs.filter(visible)}:p);
    return {id:row?.id,policy:row?.policy,participants,unavailable:participants.length!==all.length||all.some(restricted)};
  });
  return {projects:projects.filter(p=>!hidden.has(p.id)),links:filtered,scenarios,
    plans:(snapshot.plans??[]).filter(visible),bindings:(snapshot.bindings??[]).filter(visible),
    evidence:(snapshot.evidence??[]).filter(visible).map(row=>restricted(row)?
      {...row,available:false,inputs:row.inputs.filter(visible),[restrictedInputs]:true}:row),
    steps:(snapshot.steps??[]).filter(visible),
    total:projects.length,unavailable:unavailable||(snapshot.steps??[]).some(s=>!visible(s))};
}

/**
 * @param {{status?: string, reasons?: Array<{code:string,message:string}>, projects?: Array<{id:string} & Record<string,unknown>>,
 *   bindings?: Array<{project:string,root:string} & Record<string,unknown>>,
 *   plans?: Array<Record<string,unknown>>,access?:Record<string,boolean>,
 *   scenarios?: Array<Record<string,unknown>>,
 *   links?: Array<Record<string,unknown>>,evidence?: Array<Record<string,unknown>>,
 *   subject?: Record<string,unknown>,policy?: Record<string,unknown>,now?: string,
 *   expected?: Record<string,string>, mode?: 'observe'|'manual'|'managed',
 *   operationId?: string,steps?: Array<Record<string,unknown>>}} input
 */
export function evaluateWorkspace(input) {
  const {status,subject,policy={},now=new Date().toISOString(),expected,mode='observe',operationId}=input;
  if(status && status!=='READY') return decision([reason('WORKSPACE_UNKNOWN','Нет подтверждения текущего состояния.',{unknown:status!=='BLOCKED'})]);
  const {projects,bindings,links,evidence,steps,plans,total,unavailable,scenarios}=visibleWorkspace(input,input.access);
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
    overview.push({id,status,update:mode==='manual'?'manual':project.observation?.state??'unknown',
      ...(!subject&&{freshness:freshness(project.observation,now)})});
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
  const summary=subject||mode==='managed'?{}:workspaceOverview({projects:overview,registered,edges,
    plans:[...plans,...declared],scenarios,evidence,policy,now},errors);
  const inputs=Object.fromEntries(revisions);
  const selected=Object.fromEntries([...revisions].filter(([id])=>affected.has(id)));
  const fingerprint=hash({subject,policy,projects:projects.filter(p=>affected.has(p.id)),links:relevant,
    basis,revisions:selected,steps:managed,errors,...(scenarios.length&&{scenarios:summary.scenarios})});
  return decision(errors,{basis,revisions:inputs,projects:overview,reverse,total,steps:managed,fingerprint,...summary});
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
    units=plan.units.filter(u=>!u.retired&&u.required!==false).map(u=>u.id);
    for(const d of plan.requirements) {
      const writing=action==='complete'&&request.syncIds?.has(d.id);
      if(d.required!==false||writing) subjects.push(ref({kind:'requirement',id:d.id}));
      if(writing) units.push(...resolveAcceptanceSubject(plan,{subject:{kind:'requirement',id:d.id}}).units);
    }
  }
  const selected=withAncestors(plan,units);
  for(const item of plan.units) if(!item.retired&&selected.has(item.id)) subjects.push(ref(item));
  return subjects;
}

export async function attachWorkspace(ctx,options,request=ctx) {
  if(!options.workspace) return;
  const {plan,actor}=ctx;
  let observed;
  try {observed=structuredClone(await options.workspace(structuredClone({plan,actor})));}
  catch {observed=decision([reason('WORKSPACE_UNKNOWN','Нет подтверждения текущего состояния.',{unknown:true})]);}
  if(!observed || observed.status && observed.status!=="READY") {
    ctx.workspace=evaluateWorkspace({status:observed?.status??'UNKNOWN'});
    ctx.workspaceFor=()=>ctx.workspace;
    return;
  }
  let now=new Date().toISOString();
  const plans=[plan,...(observed.plans??[])];
  // При восстановлении уже записанный шаг остаётся частью исходной операции.
  const syncIds=new Set((request.syncSteps??plan.requirements.filter(d=>{
    const view=ctx.syncViews?.get(d.id);
    return !view?.synchronized||view.capability?.exportOnly&&['MOVED','RENAMED'].includes(d.operation);
  })).map(row=>row.id));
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
    const verdicts=workspaceSubjects(plan,{...input,syncIds}).map(evaluate);
    const unique=rows=>[...new Map(rows.map(row=>[hash(row),row])).values()];
    const basis=unique(verdicts.flatMap(v=>v.basis));
    const reasons=unique(verdicts.flatMap(v=>v.reasons));
    const result={...verdicts[0],...decision(reasons),basis,fingerprint:hash(verdicts.map(v=>v.fingerprint))};
    combined.set(id,result);
    return result;
  };
  ctx.workspace=ctx.workspaceFor(request);
  ctx.refreshWorkspace=(time,input=request)=>{
    if(now!==time) {
      now=time;
      individual.clear();
      combined.clear();
    }
    return ctx.workspaceFor(input);
  };
  if(request.action==='archive') {
    // Обычный допуск смотрит на поставщиков. Для архива важны также
    // незакрытые потребители возвращаемого результата.
    const {projects,links,plans}=visibleWorkspace(observed,observed.access);
    const known=[...plans,...projects.flatMap(p=>(p.plans??[]).map(row=>({...row,project:p.id})))];
    const incoming=[],visible=new Set(links);
    for(const link of observed.links??[]) {
      if(!['depends-on','consumes','blocks'].includes(link.type)) continue;
      const [from,to]=link.type==='blocks'?[link.to,link.from]:[link.from,link.to];
      if(to?.project!==plan.project||to.plan!==plan.id||from.project===plan.project&&from.plan===plan.id) continue;
      if(!visible.has(link)||!projects.some(p=>p.id===from.project&&p.available!==false)) {
        ctx.workspace.incomingUnavailable=true;
        continue;
      }
      const rows=known.filter(row=>row.project===from.project&&row.id===from.plan);
      const status=rows.length===1?rows[0].status:undefined;
      incoming.push({project:from.project,plan:from.plan,status});
    }
    ctx.workspace.incoming=incoming;
  }
}

// Клиент передаёт актуальные снимки связанной части пространства. Обратное
// представление существует только для чтения и не дублирует ожидание.
export function workspaceWaits(plan,links) {
  const plans=new Map(),edges=[],blocks=[];
  for(const snapshot of [plan,...(plan.workspacePlans??[])]) {
    const id=waitKey(snapshot);
    if(plans.has(id)) return {status:'BLOCKED',reasons:[{code:'WORKSPACE_DUPLICATE',message:'Два снимка '+snapshot.id}]};
    plans.set(id,snapshot);
  }
  for(const link of links) {
    if(['related-to','basis'].includes(link?.type)) continue;
    if(link?.type!=='depends-on')
      return {status:'BLOCKED',reasons:[{code:'WORKSPACE_LINK',message:'Неизвестный тип или обратная запись'}]};
    const result=bindWaitLink(link,plans);
    if(result.status!=='READY') return result;
    edges.push(link);
    blocks.push(result.value);
  }
  return {status:'READY',value:{plans,edges,blocks}};
}
