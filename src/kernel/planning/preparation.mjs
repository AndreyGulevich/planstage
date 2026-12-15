import {descendants} from '../decision/common.mjs';
import {cycles,decision,filled,hash,own,reason} from './common.mjs';

const schemas={
  lightweight:{},
  standard:{extends:'lightweight',documents:['scope','architecture','risks','requirements']},
  strict:{extends:'standard',documents:['traceability','evidence','limits']},
  enterprise:{documents:'passport summary risks impacts scenarios screens requirements quality analysis architecture files errors safety testing details traceability release questions decisions acceptance results'.split(' '), checks:true}
};
const types={
  feature:{}, bugfix:{documents:['reproduction']}, migration:{documents:['rollback']},
  refactoring:{documents:['invariants']}, research:{documents:['questions']}
};
const node=(id,...dependsOn)=>({id,dependsOn});
const workflows={
  quick:[node('tasks')],
  guided:[node('research'),node('questions','research'),node('tasks','questions')],
  'spec-driven':[node('proposal'),node('requirements','proposal'),node('design','proposal'),node('tasks','requirements','design')],
  superpowers:[node('research'),node('options','research'),{...node('design','options'),approval:true},
    node('implementation','design'), node('tasks','implementation')]
};

export function validateDelta(delta, plan) {
  const errors=[];
  const fail=message=>errors.push(reason('REQUIREMENT_INVALID',message,{id:delta?.id}));
  if (!delta || ![delta.id,delta.source,delta.area,delta.rule,delta.reason].every(filled)) {
    fail('Укажите ключ, источник, область, правило и причину.');
    return errors;
  }
  const {operation,base,proposed}=delta;
  if(!['ADDED','MODIFIED','MOVED','RENAMED','REMOVED'].includes(operation)
    || (operation==='ADDED' ? base!==null : base==null)
    || (operation==='REMOVED' ? proposed!==null : proposed==null)) fail('Некорректная операция или её снимки.');
  if(operation==='REMOVED' && (!filled(delta.transition) || !filled(delta.absenceCheck))) fail('Укажите переход потребителей и проверку удаления.');
  if(operation==='MOVED' && (!filled(delta.toArea) || delta.toArea===delta.area)) fail('Укажите новую область.');
  if(operation==='RENAMED' && (!filled(delta.toName) || delta.toName===delta.name)) fail('Укажите новое имя.');
  for(const key of ['units','checks']) {
    if(!Array.isArray(delta[key]) || !delta[key].length ||
      delta[key].some(id=>!filled(id) || (plan && !plan[key]?.some(item=>item.id===id)))) fail('Проверьте ссылки ' + key + '.');
  }
  return errors;
}

export function syncStatus(delta,plan,policy,facts) {
  const cfg=policy.requirements??{};
  const mode=delta.sync??plan.sync??cfg.sync??'complete';
  const delivery=policy.delivery??{}, acceptance=policy.acceptance??{};
  const revision=hash({project:plan.project,plan:plan.id,generation:plan.generation,delta,mode});
  const stage=plan.units?.find(u=>u.id===delta.stage && u.kind==='stage');
  const target=delta.target??delivery.target;
  const bound=stage && !stage.retired && descendants(plan,stage.id)
    .some(u=>!u.retired && u.kind!=='group' && delta.units?.includes(u.id));
  const options={
    manual:cfg.manual===true,
    stage:Boolean(bound),
    delivery:!!target && delivery.required!==false && delivery.strategy!=='none' &&
      (delivery.target===target || delivery.targets?.some(t=>t.id===target && t.required===true)),
    acceptance:acceptance.mode!=='none' && acceptance.required!==false &&
      (!acceptance.scope || acceptance.scope===(delta.scope??'plan')),
    complete:policy.complete?.enabled!==false && policy.complete?.verifyBeforeReceipt!==false
  };
  const causes=[];
  function reachesSync(event,path=new Set()) {
    if(path.has(event)||event==='sync'||event===delta.id) return true;
    const defaults=event==='acceptance'?acceptance:event==='delivery'?delivery:{};
    const deps=[...(defaults.require??[]),...(own(cfg.events,event)?.require??[])];
    return deps.some(dep=>reachesSync(dep,new Set([...path,event])));
  }
  if(!own(options,mode) || (cfg.allowed && !cfg.allowed.includes(mode)) ||
    cfg.verify===false || reachesSync(mode)) {
    causes.push(reason('SYNC_UNREACHABLE','Событие синхронизации недостижимо или зависит от собственного результата.',{id:delta.id,mode}));
  } else if(own(facts.sources,delta.source)?.available===false) {
    causes.push(reason('SYNC_UNKNOWN','Источник правила недоступен.',{unknown:true,id:delta.id,mode}));
  }
  const event=own(facts.events,delta.id);
  const known=own(facts.synchronized,delta.id);
  const state=known?.revision===revision && known.confirmed===true && !known.revoked ? 'synchronized'
    : event?.mode===mode && event.confirmed===true && event.revision===revision && !event.revoked ? 'due' : 'pending';
  return {id:delta.id,mode,revision,state,reasons:causes,
    ...(mode==='stage'?{stage:delta.stage}:{}),...(mode==='delivery'?{target}:{}),
    ...(mode==='acceptance'?{scope:delta.scope??'plan'}:{})};
}

function graph(plan,policy,errors) {
  const workflow=plan.workflow??policy.workflow??'quick';
  const list=own(workflows,workflow)??own(policy.workflows,workflow)?.nodes;
  const byId=new Map(),edges=new Map();
  function fail(message,detail={}) { errors.push(reason('PLANNING_GRAPH',message,detail)); }
  if(!Array.isArray(list)||!list.length) { fail('Неизвестный или пустой процесс.',{workflow}); return []; }
  for(const entry of list) {
    const id=entry?.id;
    const deps=entry?.dependsOn??[];
    if(!filled(id)||byId.has(id)||!Array.isArray(deps)||!Array.isArray(entry.sections??[])) {
      fail('Неверный или повторный узел.',{id}); continue;
    }
    byId.set(id,{...entry,dependsOn:deps});
    edges.set(id,deps);
  }
  for(const [id,deps] of edges) for(const dep of deps)
    if(!byId.has(dep)) fail('Неизвестный предшественник.',{id,dep});
  for(const path of cycles(edges)) fail('Цикл подготовки.',{path});
  return [...byId.values()];
}

function required(plan,policy,errors) {
  const documents=new Map();
  for(const [name,base,extra] of [
    [plan.schema??policy.schema??'lightweight',schemas,policy.schemas],
    [plan.type??policy.type??'feature',types,policy.types]
  ]) {
    const visited=new Set();
    let id=name;
    while(id!=null) {
      const item=own(base,id)??own(extra,id);
      if(!filled(id)||!item||visited.has(id)||!Array.isArray(item.documents??[])) {
        errors.push(reason('PLAN_SCHEMA','Неизвестное определение или цикл наследования.',{id})); break;
      }
      visited.add(id);
      for(const doc of item.documents??[]) {
        const key=typeof doc==='string'?doc:doc?.id;
        if(!filled(key)||!Array.isArray(doc.sections??[])||!(doc.sections??[]).every(filled)) {
          errors.push(reason('PLAN_SCHEMA','Неверное объявление документа.',{id})); continue;
        }
        documents.set(key,[...new Set([...(documents.get(key)??[]),...(doc.sections??[])])]);
      }
      if(item.checks && !plan.checks?.length) documents.set('checks',[]);
      id=item.extends;
    }
  }
  return documents;
}

export function planningStatus({plan,policy={},facts={}}) {
  const errors=[],pending=[],sync=[],seen=new Set(),ids=new Set();
  for(const [field,allowed,defaultValue] of [['schema',policy.allowedSchemas,'lightweight'],
    ['workflow',policy.allowedWorkflows,'quick'],['type',policy.allowedTypes,'feature']]) {
    const value=plan[field]??policy[field]??defaultValue;
    if(allowed!==undefined && (!Array.isArray(allowed)||!allowed.includes(value)))
      errors.push(reason('PLAN_POLICY','Проект не разрешает такой выбор.',{field,value}));
  }
  const workflow=graph(plan,policy,errors);
  const docs=required(plan,policy,errors);
  const deltas=Array.isArray(plan.requirements)?plan.requirements:[];
  if(plan.requirements!=null && !Array.isArray(plan.requirements)) errors.push(reason('REQUIREMENT_INVALID','Ожидается список дельт.'));
  for(const delta of deltas) {
    const invalid=validateDelta(delta,plan);
    if(invalid.length) { errors.push(...invalid); continue; }
    const key=hash([delta.source,delta.area,delta.rule]);
    if(ids.has(delta.id)||seen.has(key)) errors.push(reason('REQUIREMENT_CONFLICT','Повтор дельты или ключа правила.',{id:delta.id}));
    ids.add(delta.id); seen.add(key);
    const item=syncStatus(delta,plan,policy,facts);
    sync.push(item);
    for(const issue of item.reasons) (issue.unknown?pending:errors).push(issue);
  }
  if(policy.requirements?.required && !deltas.length && !filled(plan.noDeltaReason)) pending.push(reason('REQUIREMENT_REQUIRED','Укажите изменение или обоснуйте его отсутствие.'));
  const readyTasks=plan.units?.some(u=>u.kind!=='group') && plan.units.every(u=>filled(u.title) && (u.kind==='group'||filled(u.criterion)));
  function complete(id,sections=[]) {
    const doc=own(plan.documents,id);
    if(id==='tasks' && !readyTasks) return false;
    return (id==='tasks'||filled(doc)||filled(doc?.text)||sections.length>0)
      && sections.every(key=>filled(own(doc?.sections,key)));
  }
  const next=[],nodes=[],resolved=new Map();
  if(!filled(plan.goal)) pending.push(reason('PLANNING_DOCUMENT','Укажите цель.',{id:'goal'}));
  function resolve(n) {
    if(resolved.has(n.id)) return resolved.get(n.id);
    const parents=n.dependsOn.map(id=>resolve(workflow.find(w=>w.id===id)));
    const ready=parents.every(p=>p.done);
    const role=n.role??n.id;
    const revision=hash({node:n,goal:plan.goal,project:plan.project,plan:plan.id,generation:plan.generation,
      workflow:plan.workflow,schema:plan.schema,type:plan.type,document:own(plan.documents,role),
      parents:parents.map(p=>p.revision),requirements:role==='requirements'?plan.requirements:undefined,
      tasks:role==='tasks'?plan.units?.map(({progress,blocked,...task})=>task):undefined});
    const skip=own(facts.skips,n.id),approval=own(facts.approvals,n.id);
    const skipped=!!n.skipIf && own(facts.conditions,n.skipIf)===true && filled(skip?.reason) && skip.revision===revision;
    const valid=complete(role,n.sections);
    const approved=!n.approval || (approval?.revision===revision && approval.approved===true && !approval.revoked);
    const done=ready && (skipped || (valid && approved));
    if(ready && !done) {
      next.push(n.id);
      pending.push(valid?reason('PLANNING_APPROVAL','Нужно согласование.',{id:n.id,revision}):
        reason('PLANNING_DOCUMENT','Требуется заполнить документ.',{id:n.id,role}));
    }
    const result={...n,role,revision,ready,done,skipped, ...(skipped?{reason:skip.reason}:{})};
    resolved.set(n.id,result);
    return result;
  }
  if(!errors.some(e=>e.code==='PLANNING_GRAPH')) nodes.push(...workflow.map(resolve));
  if(!workflow.some(n=>(n.role??n.id)==='tasks') && !readyTasks) docs.set('tasks',[]);
  for(const [id,sections] of docs) if(!complete(id,sections)) {
    pending.push(reason('PLANNING_DOCUMENT','Не заполнены обязательные разделы.',{id,sections}));
    if(!workflow.some(n=>(n.role??n.id)===id)) next.push(id);
  }
  return decision([...errors,...pending],{structure:decision(errors),next,nodes,sync});
}
