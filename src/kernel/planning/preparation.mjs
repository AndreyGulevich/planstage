import {semanticPlan} from '../hash.mjs';
import {templateFor} from './authoring.mjs';
import {acceptanceScope,sameScope,descendants} from '../decision/common.mjs';
import {deliveryTargets} from '../decision/delivery.mjs';
import {cycles,decision,filled,hash,own,reason,same} from './common.mjs';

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

export const builtInNames=Object.freeze({
  schemas:Object.freeze(Object.keys(schemas)),workflows:Object.freeze(Object.keys(workflows))
});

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
  if(operation==='REMOVED' && (!filled(delta.transition) || !filled(delta.absenceCheck) ||
      !Array.isArray(delta.checks) || !delta.checks.includes(delta.absenceCheck)))
    fail('Укажите переход потребителей и связанную проверку удаления.');
  if(operation==='MOVED' && (!filled(delta.toArea) || delta.toArea===delta.area)) fail('Укажите новую область.');
  if(operation==='RENAMED' && (!filled(delta.toName) || delta.toName===delta.name)) fail('Укажите новое имя.');
  for(const key of ['units','checks']) {
    if(!Array.isArray(delta[key]) || !delta[key].length ||
      delta[key].some(id=>!filled(id) || (plan && !plan[key]?.some(item=>item.id===id&&!item.retired&&item.kind!=='group'))))
      fail('Проверьте ссылки ' + key + '.');
  }
  return errors;
}

const sortedSet=values=>Array.isArray(values)?[...new Set(values)].sort():values;

// Включаем вложенные работы выбранной единицы и её зависимостей.
// У предков учитываем собственные условия, без соседних ветвей.
export function relatedUnits(units,roots) {
  if(!roots.length) return [];
  const byId=new Map(units.map(u=>[u.id,u]));
  const children=new Map();
  for(const u of units) {
    if(!children.has(u.parent)) children.set(u.parent,[]);
    children.get(u.parent).push(u.id);
  }
  const expanded=new Set(roots),included=new Set();
  for(const root of expanded) {
    for(const child of children.get(root)??[]) expanded.add(child);
    for(let u=byId.get(root);u&&!included.has(u.id);u=byId.get(u.parent)) {
      included.add(u.id);
      for(const dep of u.dependsOn??[]) expanded.add(dep.id??dep);
    }
  }
  return units.filter(u=>included.has(u.id));
}

function planningInputs(plan,role,{inputs=[],delta}={}) {
  const roles=new Set(delta?[]:[role,...inputs]);
  const documents=Object.fromEntries([...roles].map(id=>[id,own(plan.documents,id)]));
  const needsRequirements=roles.has('requirements')||roles.has('design');
  const requirements=delta?[delta]:needsRequirements&&Array.isArray(plan.requirements)?plan.requirements:[];
  const checkIds=new Set(requirements.flatMap(d=>d?.checks??[]));
  const checks=(plan.checks??[]).filter(c=>roles.has('checks')||checkIds.has(c.id));
  const roots=[...requirements.flatMap(d=>d?.units??[]),...checks.map(c=>c.unit).filter(Boolean)];
  const units=roles.has('tasks')?plan.units:relatedUnits(plan.units??[],roots);
  return semanticPlan({documents,units,checks:checks.map(c=>({...c,files:sortedSet(c.files),
    resources:sortedSet(c.resources),scenarios:sortedSet(c.scenarios)})),
    requirements:requirements.map(d=>({...d,units:sortedSet(d?.units),checks:sortedSet(d?.checks)})),
    ...(needsRequirements&&{noDeltaReason:plan.noDeltaReason})});
}

export function deltaRevision(delta,plan,policy) {
  const mode=delta.sync??plan.sync??policy.requirements?.sync??'complete';
  return hash({project:plan.project,plan:plan.id,generation:plan.generation,mode,
    inputs:planningInputs(plan,'requirements',{delta})});
}

// Участник дельты обязателен для её записи даже при required:false в плане.
// Для события этапа проверяем также его флажок и обязательных потомков.
export function syncWorkReady(plan,delta,mode) {
  const required=new Set(delta.units);
  if(mode==='stage') required.add(delta.stage);
  const scope=mode==='stage'?descendants(plan,delta.stage):plan.units;
  for(const u of scope) {
    if(u.retired) continue;
    const participant=required.has(u.id);
    if(!participant && mode!=='stage') continue;
    const mustFinish=participant || u.kind!=='group' && u.required!==false;
    if(u.blocked || mustFinish && u.progress!=='done') return false;
    required.delete(u.id);
  }
  return !required.size;
}

// Условия assessment применяются и при завершении без отдельного голосования.
// Сама запись в complete выполняется до выдачи протокола и не является входом решения.
function unreachableSyncPath(mode,policy,id) {
  const {acceptance={},delivery={},complete={},requirements={}}=policy;
  const needsDelivery=policy.delivery && delivery.required!==false && delivery.strategy!=='none';
  const approval=acceptance.mode && acceptance.mode!=='none';
  const gates={
    complete:[...(approval?['acceptance']:acceptance.require??[]),...(complete.require??[]),
      ...(mode!=='complete'?['sync']:[])],
    acceptance:acceptance.require??[],
    delivery:delivery.require??[]
  };
  const visited=new Set();
  function visit(event,path) {
    // Условие acceptance.require остаётся обязательным и при выключенной
    // поставке. В этом случае deliveryDecision не сможет подтвердить его.
    if(event==='delivery' && !needsDelivery) return [...path,event];
    if(path.includes(event)) return [...path,event];
    if(visited.has(event)) return;
    visited.add(event);
    const deps=[...(own(gates,event)??[]),...(own(requirements.events,event)?.require??[])];
    if(needsDelivery && ['complete','acceptance'].includes(event)) deps.push('delivery');
    for(const dep of deps) {
      if(dep==='sync'||dep===id && !own(gates,dep)) return [...path,event,dep,mode];
      const conflict=visit(dep,[...path,event]);
      if(conflict) return conflict;
    }
  }
  return visit(mode,[]);
}

function syncOptions({requirements={},delivery={},acceptance={},complete={}}) {
  return {
    manual:requirements.manual===true,
    stage:true,
    delivery:delivery.required!==false && delivery.strategy!=='none' &&
      deliveryTargets(delivery).some(filled),
    acceptance:!!acceptance.mode && acceptance.mode!=='none' && acceptance.required!==false,
    complete:complete.enabled!==false && complete.verifyBeforeReceipt!==false
  };
}

// Без плана ещё неизвестны этап, область приёмки и выбранная цель поставки.
export function syncPolicyIssues(policy) {
  const {allowed,sync,verify}=policy.requirements??{};
  const modes=allowed??[sync??'complete'];
  const options=syncOptions(policy);
  const issues=[];
  if(Array.isArray(modes)) for(const mode of modes) {
    const path=unreachableSyncPath(mode,policy);
    if(verify!==false && own(options,mode) && !path) return [];
    issues.push(reason('SYNC_UNREACHABLE','Настройки проекта исключают это событие синхронизации.',
      {mode,...(path&&{path})}));
  }
  return issues.length?issues:[reason('SYNC_UNREACHABLE','В проекте нет доступных событий синхронизации.')];
}

export function syncStatus(delta,plan,policy,facts) {
  const cfg=policy.requirements??{};
  const mode=delta.sync??plan.sync??cfg.sync??'complete';
  const delivery=policy.delivery??{}, acceptance=policy.acceptance??{};
  const revision=deltaRevision(delta,plan,policy);
  const stage=plan.units?.find(u=>u.id===delta.stage && u.kind==='stage');
  const targets=deliveryTargets(delivery);
  const target=delta.target??targets[0];
  const bound=stage && !stage.retired && delta.units.every(id=>descendants(plan,stage.id)
    .some(u=>!u.retired && u.kind!=='group' && id===u.id));
  const scope=delta.scope??'plan';
  const subject=acceptanceScope(plan,scope);
  const inScope=subject && (subject.kind==='plan' || (subject.kind==='requirement' ? subject.id===delta.id :
    delta.units.every(id=>descendants(plan,subject.id).some(u=>u.id===id))));
  const options=syncOptions(policy);
  options.stage=Boolean(bound);
  options.delivery&&=!!target && (!delta.stage||bound) && targets.includes(target);
  options.acceptance&&=inScope &&
    (!acceptance.scope || sameScope(acceptanceScope(plan,acceptance.scope),subject) || acceptance.scope===subject?.kind);
  const causes=[];
  const path=unreachableSyncPath(mode,policy,delta.id);
  if(!own(options,mode) || (cfg.allowed && !cfg.allowed.includes(mode)) ||
    cfg.verify===false || path) {
    causes.push(reason('SYNC_UNREACHABLE','Событие синхронизации недостижимо или зависит от собственного результата.',
      {id:delta.id,mode,...(path&&{path})}));
  } else if(own(facts.sources,delta.source)?.available===false) {
    causes.push(reason('SYNC_UNKNOWN','Источник правила недоступен.',{unknown:true,id:delta.id,mode}));
  }
  const event=own(facts.events,delta.id);
  const known=own(facts.synchronized,delta.id);
  const expected=mode==='acceptance'?scope:['stage','delivery'].includes(mode)?delta.stage??'plan':'plan';
  const state=known?.revision===revision && known.confirmed===true && !known.revoked ? 'synchronized'
    : event?.mode===mode && event.confirmed===true && event.revision===revision && !event.revoked &&
      (mode==='acceptance'?sameScope(acceptanceScope(plan,event.subject),subject):event.subject===expected) && event.generation===plan.generation && filled(event.proof) &&
      (mode!=='stage'||syncWorkReady(plan,delta,mode)) && (mode!=='delivery'||event.target===target) ? 'due' : 'pending';
  return {id:delta.id,mode,revision,state,reasons:causes,
    ...(['stage','delivery'].includes(mode)&&delta.stage?{stage:delta.stage}:{}),...(mode==='delivery'?{target}:{}),
    ...(mode==='acceptance'?{scope:delta.scope??'plan'}:{})};
}

function graph(plan,policy,errors,extra=[]) {
  const workflow=plan.workflow??policy.workflow??'quick';
  const list=own(workflows,workflow)??own(policy.workflows,workflow)?.nodes;
  const byId=new Map(),edges=new Map();
  function fail(message,detail={}) { errors.push(reason('PLANNING_GRAPH',message,detail)); }
  if(!Array.isArray(list)||!list.length) { fail('Неизвестный или пустой процесс.',{workflow}); return []; }
  for(const entry of [...list,...extra]) {
    const id=entry?.id;
    const deps=entry?.dependsOn??[];
    if(!filled(id)||byId.has(id)||!Array.isArray(deps)||!Array.isArray(entry.sections??[])||
      !(entry.sections??[]).every(filled) || !Array.isArray(entry.inputs??[]) ||
      !(entry.inputs??[]).every(filled) || !filled(entry.role??id) || entry.criterion!=null&&!filled(entry.criterion) ||
      entry.template!=null&&!filled(own(policy.templates,entry.template))) {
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

function required(plan,policy,errors,pending) {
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
      if(item.checks && !plan.checks?.length)
        pending.push(reason('CHECK_REQUIRED','Нужны структурированные проверки.',{id:'checks'}));
      id=item.extends;
    }
  }
  return documents;
}

function requirementRows(plan,policy,facts,errors,pending) {
  const sync=[],seen=new Set(),ids=new Set();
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
  return sync;
}

// В прежнем документе нет обязательных узлов нового процесса планирования.
// Дельты, добавленные после перехода, проходят общую проверку.
export function migratedPlanning(plan,policy,facts) {
  const errors=[],pending=[];
  const sync=requirementRows(plan,policy,facts,errors,pending);
  return decision([...errors,...pending],{structure:decision(errors),next:[],sync});
}

export function planningStatus({plan,policy={},facts={}}) {
  const errors=[],pending=[];
  for(const [field,allowed,defaultValue] of [['schema',policy.allowedSchemas,'lightweight'],
    ['workflow',policy.allowedWorkflows,'quick'],['type',policy.allowedTypes,'feature']]) {
    const value=plan[field]??policy[field]??defaultValue;
    if(allowed!==undefined && (!Array.isArray(allowed)||!allowed.includes(value)))
      errors.push(reason('PLAN_POLICY','Проект не разрешает такой выбор.',{field,value}));
  }
  const workflow=graph(plan,policy,errors,facts.extensionNodes);
  const docs=required(plan,policy,errors,pending);
  for(const id of facts.extensionDocuments??[]) if(!docs.has(id)) docs.set(id,[]);
  const sync=requirementRows(plan,policy,facts,errors,pending);
  if(policy.requirements?.required && !plan.requirements?.length && !filled(plan.noDeltaReason)) pending.push(reason('REQUIREMENT_REQUIRED','Укажите изменение или обоснуйте его отсутствие.'));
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
    const template=templateFor(n,plan,policy);
    const inputs=planningInputs(plan,role,{inputs:n.inputs??[]});
    const revision=hash({node:{...n,inputs:sortedSet(n.inputs),dependsOn:sortedSet(n.dependsOn)},
      inputs,template,goal:plan.goal,project:plan.project,plan:plan.id,generation:plan.generation,
      workflow:plan.workflow,schema:plan.schema,type:plan.type,
      parents:Object.fromEntries(parents.map(p=>[p.id,[p.revision,p.skipped,p.reason]]))});
    const skip=own(facts.skips,n.id),approval=own(facts.approvals,n.id);
    const skipped=!!n.skipIf && own(facts.conditions,n.skipIf)===true && filled(skip?.reason) && !skip.revoked && skip.revision===revision;
    const sections=[...new Set([...(n.sections??[]),...(docs.get(role)??[])])];
    const valid=complete(role,sections)&&(n.inputs??[]).every(id=>complete(id,docs.get(id)));
    const criterion=own(facts.criteria,n.criterion);
    const passed=!n.criterion||criterion?.revision===revision&&criterion.passed===true&&!criterion.revoked&&filled(criterion.proof);
    const approved=!n.approval || (approval?.revision===revision && approval.approved===true && !approval.revoked);
    const done=ready && (skipped || (valid && approved && passed));
    if(ready && !done) {
      next.push(n.id);
      pending.push(valid&&!passed?reason('PLANNING_CRITERION','Нужно подтверждение результата.',{id:n.id,revision,criterion:n.criterion}):
        valid?reason('PLANNING_APPROVAL','Нужно согласование.',{id:n.id,revision}):
        reason('PLANNING_DOCUMENT','Требуется заполнить документ.',{id:n.id,role}));
    }
    const result={...n,role,template,sections,revision,ready,done,skipped,valid,approved,passed, ...(skipped?{reason:skip.reason}:{})};
    resolved.set(n.id,result);
    return result;
  }
  if(!errors.some(e=>e.code==='PLANNING_GRAPH')) nodes.push(...workflow.map(resolve));
  if(!workflow.some(n=>(n.role??n.id)==='tasks') && !readyTasks) docs.set('tasks',[]);
  for(const [id,sections] of docs) if(!complete(id,sections)) {
    pending.push(reason('PLANNING_DOCUMENT','Не заполнены обязательные разделы.',{id,sections}));
    if(!workflow.some(n=>(n.role??n.id)===id)) next.push(id);
  }
  const nextNodes=next.map(id=>nodes.find(n=>n.id===id)??{id,role:id,ready:true,done:false,sections:docs.get(id),
    template:templateFor({id},plan,policy)});
  return decision([...errors,...pending],{structure:decision(errors),next,nextNodes,nodes,sync});
}

import {failure as refused} from "../hash.mjs";
import {draftPreparation,taskDestinations} from "./authoring.mjs";
import {anchoredText,materialContent} from "./sources.mjs";
import {validId,bindTasks} from "../document.mjs";
import {trackingArtifact} from "./tracking.mjs";
import {matchesGlob} from "node:path";

// Предметы имеют отдельные пространства ID. Совпадение строки с ID
// другого вида или с именем файла не подтверждает связь.
export function validDecisionLinks(plan,preparation,nodes,id) {
  function valid(ref) {
    if(!validId(ref?.id)) return false;
    switch(ref.kind) {
      case "plan": return ref.id===id || ref.id==="plan";
      case "stage": case "task": case "group":
        return plan.units?.some(u=>!u.retired && u.kind===ref.kind && u.id===ref.id);
      case "check": return plan.checks?.some(c=>c.id===ref.id);
      case "requirement": case "delta": return plan.requirements?.some(d=>d.id===ref.id);
      case "decision": return preparation.decisions?.some(d=>d.id===ref.id);
      case "question": return preparation.questions?.some(q=>q.id===ref.id);
      case "document": return nodes.has(ref.id);
      default: return false;
    }
  }
  return (preparation?.decisions??[]).every(row=>row.affects===undefined ||
    Array.isArray(row.affects) && row.affects.every(valid));
}

function decisionsFor(binding,plan,nodes,preparation,bound) {
  const {contents,proofs={}}=binding.materials;
  const {questions=[],decisions=[]}=preparation;
  const byId=rows=>new Map(rows.map(row=>[row.id,row]));
  const answers=byId(decisions),links=byId(questions);
  if(![...questions,...decisions].every(q=>validId(q.id)) || answers.size!==decisions.length ||
     links.size!==questions.length) return refused("PREPARATION_ID");
  const replaced=new Set(decisions.map(a=>a.replaces).filter(Boolean));
  if([...replaced].some(id=>!answers.has(id)) || cycles(new Map(decisions.map(a=>[a.id,a.replaces?[a.replaces]:[]]))).length)
    return refused("DECISION_REPLACEMENT");
  const missing=[],experiments=[],basis=Object.create(null),texts=new Map(),dependencies=new Map();
  const ids=list=>Array.isArray(list)&&list.every(validId)&&new Set(list).size===list.length;
  for(const q of questions) {
    const text=anchoredText(contents,q.section);
    if(!text || !filled(q.method) || !filled(q.criterion)) return refused("QUESTION_SECTION","BLOCKED",String(q.section));
    texts.set(q.id,text);
    if(q.before!==undefined) {
      if(!ids(q.before) || !q.before.length || q.units!==undefined || q.checks!==undefined ||
        q.before.some(id=>!nodes.has(id))) return refused("QUESTION_STEP");
      const dependent=new Set(q.before);
      for(const id of dependent) for(const next of nodes.get(id).unlocks) dependent.add(next);
      dependencies.set(q.id,dependent);
      if([...dependent].some(id=>matchesGlob(q.section.split("#")[0],nodes.get(id).output)))
        return refused("QUESTION_CYCLE");
      continue;
    }
    const units=q.units,checks=q.checks??[];
    if(!ids(units)||!ids(checks)) return refused("QUESTION_EXPERIMENT");
    if(!units.length && !contents.has("stages.yaml")) continue;
    const work=units.map(id=>plan.units.find(u=>u.id===id&&!u.retired));
    const controls=checks.map(id=>plan.checks?.find(c=>c.id===id));
    if(!units.length || work.some(u=>!u || u.kind==="group") ||
      controls.some(c=>!c || !units.includes(c.unit)) ||
      !checks.length && (units.length!==1 || plan.checks?.some(c=>c.required!==false && units.includes(c.unit))))
      return refused("QUESTION_EXPERIMENT");
    if(controls.some(c=>c.scenarios!==undefined && (!ids(c.scenarios)||!c.scenarios.length))) return refused("QUESTION_CASES");
    const cases=controls.flatMap(c=>(c.scenarios??[undefined]).map(scenario=>({scenario,check:c.id,unit:c.unit})));
    if(!checks.length) cases.push({unit:units[0]});
    if(!cases.length) return refused("QUESTION_CASES");
    // В описании OpenSpec уже нет отметки. SHA-256 всего файла включил бы
    // в редакцию опыта ещё и прогресс, а также несвязанные пункты.
    const tasks=bound.status==="READY"?bound.value.filter(t=>units.includes(t.unitId))
      .map(({unitId,sourcePath,description})=>({unitId,sourcePath,description})):null;
    experiments.push({question:q.id,method:q.method,revision:hash({q,text,work,controls,tasks}),cases});
  }
  if(plan.type==="research" && !experiments.length && !questions.some(q=>q.units?.length===0))
    return refused("RESEARCH_QUESTION");
  if(!validDecisionLinks(plan,preparation,nodes,binding.id)) return refused("DECISION_LINK");
  const answered=new Set(),active=new Set();
  for(const a of decisions) {
    if(!ids(a.answers??[]) || a.answers?.some(id=>!links.has(id)) || ![a.choice,a.reason].every(filled) ||
      !Array.isArray(a.basis)||!a.basis.length) return refused("DECISION_LINK");
    if(replaced.has(a.id)) continue;
    const evidence=[];
    for(const ref of a.basis) {
      if(ref.section) {
        const text=anchoredText(contents,ref.section);
        if(!text) return refused("DECISION_SECTION");
        evidence.push(text);
      } else {
        if(![ref.project,ref.plan,ref.kind,ref.id].every(validId) ||
           ![ref.revision,ref.generation].every(n=>Number.isSafeInteger(n)&&n>0)) return refused("DECISION_BASIS");
        const proof=proofs.sources?.find(item=>same(item.ref,ref)&&item.confirmed===true && /^[a-f0-9]{64}$/.test(item.sha256));
        if(!proof) return refused("BASIS_UNAVAILABLE","UNKNOWN");
        evidence.push(proof.sha256);
      }
    }
    const inputs=(a.answers??[]).map(id=>[links.get(id),texts.get(id)]);
    // Связь с будущей дельтой проверяется отдельно при составлении графа.
    const {affects,...answer}=a;
    basis[a.id]=hash({answer,inputs,evidence});
    for(const id of a.answers??[]) {
      const q=links.get(id);
      if(active.has(id)) return refused("DECISION_CONFLICT");
      active.add(id);
      if(!q.before) continue;
      const previous=own(proofs.decisions,a.id);
      if([...dependencies.get(id)].some(step=>a.basis.some(ref=>ref.section && matchesGlob(ref.section.split("#")[0],nodes.get(step).output))))
        return refused("DECISION_CYCLE");
      // При уже существующем результате требуется сверка с принятым основанием.
      if(previous!==undefined && previous!==basis[a.id] || !previous && q.before.some(step=>nodes.get(step).paths.length)) continue;
      if(!contents.has("stages.yaml") && ![a.choice,a.reason].every(value=>texts.get(id).includes(value))) continue;
      if(contents.has("stages.yaml") && q.before.includes("specs") &&
        !affects?.some(ref=>ref.kind==="delta" && plan.requirements?.some(d=>d.id===ref.id))) continue;
      answered.add(id);
    }
  }
  for(const q of questions) if(q.before && !answered.has(q.id)) {
    missing.push(q.id);
    for(const id of q.before) nodes.get(id).waiting.push(q.id);
  }
  return {status:"READY",value:{missing,basis,experiments}};
}

// Наблюдения передаёт доверенный клиент, отдельно от авторского графа.
export function experimentCoverage(view,observations) {
  return view.experiments.flatMap(({question,method,revision,cases})=>cases.filter(c=>!observations.some(row=>
    row.confirmed===true && row.question===question && row.revision===revision && row.check===c.check &&
    row.scenario===c.scenario && (c.check || row.unit===c.unit && row.method===method) &&
    [row.observation,row.basis,row.conclusion].every(filled))).map(c=>({...c,question,revision})));
}

// Чистое вычисление на проверенном снимке readPreparation.
export function prepareMaterials(binding,plan) {
  if(!binding.materials) return refused("MATERIALS_UNAVAILABLE","UNKNOWN");
  const {contents,status,instructions,tracking,metadata}=binding.materials;
  const tracked=trackingArtifact(binding);
  if(tracked.status!=="READY") return tracked;
  const tasks=tracked.value.id;
  const destinations=taskDestinations(binding,{units:plan.units??[]});
  if(destinations.status!=="READY") return destinations;
  const nodes=new Map();
  for(const {id,requires,outputPath:output} of status.artifacts) {
    const info=instructions.get(id);
    nodes.set(id,{id,requires,output,paths:info.paths,template:info.template,instruction:info.instruction,
      waiting:[],unlocks:[],done:false});
  }
  const graphs=[...nodes.values()].filter(n=>n.output==="stages.yaml");
  if(graphs.length>1 || !graphs.length && nodes.has("stages.yaml")) return refused("MATERIAL_GRAPH");
  const [graph]=graphs;
  if(!graph) nodes.set("stages.yaml",{id:"stages.yaml",requires:[tasks],output:"stages.yaml",
    paths:contents.has("stages.yaml")?["stages.yaml"]:[],waiting:[],unlocks:[],done:false});
  for(const node of nodes.values()) for(const dep of node.requires) nodes.get(dep).unlocks.push(node.id);
  if(cycles(new Map([...nodes].map(([id,node])=>[id,node.requires]))).length) return refused("MATERIAL_CYCLE");
  const bound=tracking.status==="READY" && tracking.value.tasks.length && plan.units?.length
    ?bindTasks(tracking.value.tasks,plan):{status:"BLOCKED"};
  let preparation,decisions;
  try {
    const draft=draftPreparation(contents);
    preparation=contents.has("stages.yaml")?{questions:[],decisions:[],areas:[],...plan.preparation}:{...draft,...plan.preparation};
    for(const key of ["questions","decisions","areas"]) {
      for(const row of draft[key]) {
        const match=preparation[key].some(r=>Object.keys(row).every(k=>{
          if(key==="questions" && k==="units" && Array.isArray(row.units) && !row.units.length)
            return Array.isArray(r.units);
          return same(r[k],row[k]);
        }));
        if(!match) return refused("DRAFT_LINKS");
      }
    }
    decisions=decisionsFor(binding,plan,nodes,preparation,bound);
  } catch {return refused("PREPARATION_INVALID");}
  if(decisions.status!=="READY") return decisions;
  if(metadata.skip_specs===true) {
    const path=[...contents.keys()].find(p=>p.startsWith("specs/"));
    if(path || !filled(plan.noDeltaReason)) return refused("SKIP_SPECS","BLOCKED",path??"noDeltaReason");
  }
  const visited=new Set();
  function evaluate(node) {
    if(visited.has(node.id)) return node.done;
    visited.add(node.id);
    for(const id of node.requires) if(!evaluate(nodes.get(id))) node.waiting.push(id);
    const state=status.artifacts.find(a=>a.id===node.id)?.status;
    const skip=state==="skipped" && metadata.skip_specs===true && node.id==="specs";
    let present=node.paths.length>0 && node.paths.every(path=>materialContent(contents.get(path),node.template));
    if(node.output.startsWith("specs/") && !skip) {
      const expected=preparation.areas.map(({area})=>"specs/"+area+"/spec.md");
      const missing=expected.filter(path=>!node.paths.includes(path));
      if(missing.length) {
        node.missingPaths=missing;
        present=false;
      }
    }
    if(node.id===tasks) {
      present=present && tracking.status==="READY" && tracking.value.tasks.length>0;
      if(present && contents.has("stages.yaml")) present=bound.status==="READY";
    }
    if(node.output==="stages.yaml") present=present && !!plan.units?.some(u=>u.kind==="stage");
    node.done=!node.waiting.length && (skip || present && (!state || state==="done"));
    return node.done;
  }
  const rows=[...nodes.values()];
  for(const row of rows) evaluate(row);
  const available=rows.filter(n=>!n.done&&!n.waiting.length).map(n=>n.id);
  return {status:"READY",value:{...decisions.value,nodes:rows,available,destinations:destinations.value,
    complete:rows.every(n=>n.done)&&!decisions.value.missing.length}};
}
