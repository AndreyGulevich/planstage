import {readdirSync} from "node:fs";
import {safe,stat} from "../config/roots.mjs";
import {configPath,readBoundProject} from "../kernel/project.mjs";
import {digest,failure} from "../kernel/hash.mjs";
import {publishedWork} from "../kernel/closure.mjs";
import {verifyCurrent,bindingProof,reviewedChoice} from "./core-change-files.mjs";
import {coverage} from "../kernel/planning/coverage.mjs";
import {resolveSettings} from "../kernel/settings.mjs";
import {exploreChanges} from "../kernel/context.mjs";
import {activeScope} from "../kernel/decision/review.mjs";
import {deliveryParts,bindParts,verifyParts} from "../kernel/decision/delivery.mjs";
import {accessFor,outcomeSnapshot} from "./core-access.mjs";
import {coveragePlan,runCoverage} from "./core-extension-results.mjs";
import {nextWork,checkedWork,progressFrom,activeWork} from "./core-actions.mjs";
import {readPreparation} from "./core-preparation.mjs";
import {inspectTaskSelection,withSelectionSnapshot,readTracking,withVerifiedBinding,verifiedStore} from "./core-root.mjs";

export const unsupported=()=>failure("UNSUPPORTED_FORMAT","BLOCKED","Прежний формат PlanStage не поддерживается. Подключите изменение OpenSpec.");
export const ready=value=>({status:"READY",value});
export function valueOf(result) {
  if(result.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
}
const key=(options,id)=>({project:options.projectBinding.project,store:options.projectBinding.storeId??"main",id});
function directories(root,path) {
  const dir=safe(root,path);
  if(!stat(dir)) return [];
  return readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name));
}

// Несовместимые документы не разбираем и не обходим по ссылкам.
function previous(root) {
  const skipped=[];
  function visit(base) {
    for(const entry of directories(root,base)) {
      const path=base+"/"+entry.name;
      if(entry.isDirectory()) visit(path);
      else if(entry.name.endsWith(".md")) {
        const id=entry.name==="plan.md"?base.split("/").at(-1):entry.name.slice(0,-3);
        skipped.push({id,path,code:"UNSUPPORTED_FORMAT"});
      }
    }
  }
  for(const path of ["docs/plans","docs/exec-plans"]) visit(path);
  return skipped;
}
async function inspect(options,id) {
  if(!options.state) return;
  const ref=key(options,id);
  const {lastGeneration,activeGeneration}=valueOf(await options.state.lookup(ref));
  if(!lastGeneration) return;
  const record=valueOf(await options.state.inspect({...ref,generation:activeGeneration??lastGeneration}));
  const archived=activeGeneration===null && record.events.some(e=>e.type==="archive"||e.type==="complete");
  return {...record,archived};
}
function pendingOperations(pending) {
  return pending.map(({phase,request,events,closure})=>{
    const {operationId,digest,confirmedExpected:expected=request.expected}=request;
    const event=events?.[0];
    const action=event?.type==="revise" && event.action==="prepare-graph" ? event.action : event?.type;
    return {phase,action,operationId,digest,expected,stage:closure?.stage,reference:closure?.reference};
  });
}
function pendingActions(pending) {
  if(pending.length===1) {
    const [{phase,action,stage}]=pending;
    if(phase==="preparing" || phase==="pending" && ["prepare-graph","activate","revise"].includes(action))
      return {nextActions:["apply"],retryHint:"Повторите apply с исходным подтверждённым запросом, сохранив operationId и digest."};
    if(action==="complete" && stage==="published") return {nextActions:["verify","accept","recover"]};
  }
  return {nextActions:["recover"]};
}
// Внутренние запросы чтения относятся к тому же участнику, что и
// исходный запрос. Нельзя объединять части обзора, видимые разным людям.
async function readAccess(options,input,stamp,phase="read") {
  const result=await accessFor(options,input,phase,stamp);
  if(result.status==="READY" && digest(result.value.actor)!==digest(options.actor))
    return failure("IDENTITY_CHANGED","UNKNOWN");
  return result;
}

async function list(options,input) {
  const {root,state}=options;
  const query=input.query??"";
  const allowed=async(id,stamp)=>(await readAccess(options,{id,action:input.action},stamp)).status==="READY";
  const skipped=[];
  for(const row of previous(root)) if(row.id.includes(query)&&await allowed(row.id)) skipped.push(row);
  const plans=[],changes=[],history=[];
  const names=new Set();
  let hasOpenSpec=false;
  if(state||stat(safe(root,"openspec"))) {
    const {store,storeId}=await verifiedStore(options);
    if(options.projectBinding&&options.projectBinding.store!==store) return failure("PROJECT_BINDING");
    const hasConfig=["config.yaml","config.yml"].some(name=>stat(safe(store,"openspec/"+name))?.isFile());
    hasOpenSpec=hasConfig || !storeId && ["changes","specs"].some(name=>stat(safe(store,"openspec/"+name))?.isDirectory());
    for(const dir of directories(store,"openspec/changes")) {
      if(dir.name!=="archive"&&dir.isDirectory()) names.add(dir.name);
    }
  }
  if(state) for(const id of valueOf(await state.list())) {
    if(!id.includes(query)) continue;
    const {stamp,status,pending,archived}=await inspect(options,id);
    const present=!archived && names.delete(id);
    if(!await allowed(id,stamp)) continue;
    const row={id,stamp,status,present,archived,pending:pendingOperations(pending),needsRecovery:!!pending.length||(!present&&!archived)};
    (["active","draft"].includes(status)?plans:history).push(row);
  }
  for(const id of names) if(id.includes(query)&&await allowed(id)) changes.push({id,managed:false});
  const catalog={plans,changes,history,skipped};
  if(!options.config||!hasOpenSpec) {
    const prepare=options.openSpec?.store?
      "В привязанном хранилище настройте OpenSpec в файле openspec/config.yaml. Сохраните указатель проекта.":
      "Настройте OpenSpec. Создайте каталог openspec/changes и файл openspec/config.yaml со строкой «schema: spec-driven».";
    const setup=options.config?failure("OPENSPEC_ROOT_MISSING","UNKNOWN",prepare):
      failure("PROJECT_MISSING","UNKNOWN","Нет файла "+configPath+". "+(hasOpenSpec?"":prepare+" ")+"Выполните planstage init --json.");
    return ready({...catalog,setup,nextActions:plans.length||changes.length?["status"]:[]});
  }
  return ready({...catalog,nextActions:plans.length?["status"]:changes.length?["attach"]:["create"]});
}

export async function withWork(options,input,purpose,run) {
  const evidence=purpose==="verify" || purpose==="accept";
  if(evidence) {
    const published=await publishedWork(options,input.expected,purpose);
    if(published) return run(published);
  }
  return withVerifiedBinding(options,{id:input.id},async context=>{
    try {
      const work=await activeWork(options,input,context,undefined,purpose);
      work.outcome=()=>outcomeSnapshot(work,options);
      work.check=()=>verifyCurrent(options,work.binding,work.snapshot,"before");
      return await run(work);
    } catch(error) {return error.result??failure("WORK_UNAVAILABLE","UNKNOWN");}
  });
}

async function savedStatus(options,record,action) {
  const {stamp,status,events,pending}=record;
  const {id,project,store,generation}=stamp;
  const metadata={id,managed:true,stamp,progress:progressFrom(events),pending:pendingOperations(pending)};
  if(action==="history") return ready({...metadata,events,planStatus:status});
  const snapshots=events.filter(e=>e.snapshot);
  const event=snapshots.at(-1);
  if(!event) return ready({...metadata,planStatus:status,...pendingActions(metadata.pending)});
  const snapshot=valueOf(await options.state.snapshot(event.snapshot));
  const choice=status==="active"?reviewedChoice(snapshot):snapshot.choice;
  const {graph}=choice.effective;
  const current=resolveSettings(options.config,graph,{},options.policy?.constraints,id);
  // Заголовок и цель определены при регистрации. Последующие команды
  // подготовки и изменения графа их не передают.
  const first=snapshots[0];
  const initial=first===event?choice:valueOf(await options.state.snapshot(first.snapshot)).choice;
  const plan={...graph,id,project,store,generation,stamp,status,title:initial.input.title,goal:initial.input.goal};
  // Снимок хранит решение на момент записи. В обзоре активного плана
  // сверяем те же требования с текущими голосами, как при выборе работы.
  const scope=status!=="active"?choice.scope:current.status!=="READY"?{...choice.scope,admission:current}:
    activeScope(choice,current.value,stamp,options.revisionFacts,(options.now?.()??new Date()).toISOString());
  const result={...metadata,plan,effective:current.value,rules:current,scope,preparation:choice.preparation,
    deltas:choice.deltas,waits:choice.waits,parts:choice.parts,proof:choice.proof,materials:choice.tasks};
  if(action==="compare") {
    const prior=snapshots.at(-2);
    const before=prior&&valueOf(await options.state.snapshot(prior.snapshot));
    return ready({...result,previous:before?.choice.effective.graph,history:choice.history,invalidated:choice.invalidated});
  }
  if(pending.length) return ready({...result,...pendingActions(metadata.pending)});
  if(status==="completed"||events.some(e=>e.type==="archive"))
    return ready({...result,receipt:record.receipt,nextActions:["history"]});
  if(status==="cancelled"||status==="superseded") return ready({...result,nextActions:["archive"]});
  const tracked=await readTracking(options,{id},{draft:status==="draft",graphSha256:event.graphHash});
  if(tracked.status!=="READY") return {...tracked,...result,nextActions:["history","revise"]};
  const {tasks,binding}=tracked.value;
  const currentProof=bindingProof(binding);
  if(choice.proof && digest(currentProof)!==digest(choice.proof))
    return {...failure("OPENSPEC_CHANGED","BLOCKED","Проверьте смену схемы в revise или восстановите прежний источник."),
      ...result,binding,tasks,nextActions:["history","revise"],
      schemaChange:{before:{...choice.proof,tasks:choice.tasks},after:{...currentProof,tasks}}};
  return ready({...result,binding,tasks,nextActions:status==="draft"?["continue","activate"]:["next","checks","delivery"]});
}

export async function readCore(options,input) {
  const result=await projectView(options,input);
  // Между чтением прав проекта и выдачей результатов каталог проверяет
  // отдельные записи. Даже при полном доступе к ним проект могли закрыть.
  if(["list","doctor","explore"].includes(input.action))
    valueOf(await readAccess(options,input));
  if(options.config) valueOf(readBoundProject(options));
  return result;
}

async function projectView(options,input) {
  const {id,action,unit}=input;
  if(action==="settings" && input.proposedOpenSpec!==undefined) {
    const {store}=await verifiedStore(options);
    if(options.projectBinding.store!==store) return failure("PROJECT_BINDING");
    return withSelectionSnapshot(store,async(root,snapshot)=>{
      const affected=[];
      for(const dir of directories(root,"changes")) {
        if(!dir.isDirectory()||dir.name==="archive") continue;
        const id=dir.name;
        const record=await inspect(options,id);
        const stamp=record?.archived?undefined:record?.stamp;
        valueOf(await readAccess(options,{action:"status",id},stamp));
        const graph=stamp && record.events.findLast(e=>e.snapshot)?.graphHash;
        const before=valueOf(await inspectTaskSelection(options,id,graph,snapshot));
        const after=valueOf(await inspectTaskSelection(options,id,graph,snapshot,input.proposedOpenSpec));
        const latest=await inspect(options,id);
        if(digest(record?.stamp??null)!==digest(latest?.stamp??null))
          return failure("STALE_REVISION","BLOCKED","План изменился при сравнении схем. Повторите просмотр.");
        valueOf(await readAccess(options,{action:"status",id},stamp));
        if(digest(before)!==digest(after)) affected.push({id,before,after});
      }
      valueOf(await readAccess(options,input));
      return ready({affected});
    });
  }
  if(action==="settings") {
    const {version,policyRevision,policyHash}=valueOf(await options.state.project());
    return ready({config:options.config,policy:{version,policyRevision,policyHash}});
  }
  if(action==="list"||action==="doctor") return list(options,input);
  if(action==="explore") {
    const allowed=async id=>(await readAccess(options,{action,id})).status==="READY";
    return ready(await exploreChanges(options,input.query,allowed));
  }
  const record=await inspect(options,id);
  const present=()=>stat(safe(options.projectBinding?.store??options.root,"openspec/changes/"+id));
  if(!record || record.archived && !["history","receipt"].includes(action) && present()?.isDirectory()) {
    if(!record && previous(options.root).some(row=>row.id===id)&&!present())
      return unsupported();
    if(action!=="status") return failure("CHANGE_NOT_REGISTERED");
    const tracking=await readTracking(options,{id},{draft:true});
    if(tracking.status!=="READY") return tracking;
    const {binding,tasks}=tracking.value;
    return ready({id,managed:false,binding,tasks,nextActions:["attach"]});
  }
  const expected=record.stamp;
  if(action==="receipt") {
    const generation=input.generation??expected.generation;
    const historical=generation!==expected.generation;
    const target={...key(options,id),generation};
    const saved=valueOf(await options.state.closureReceipt(target,{includeStamp:true}));
    // Подтверждаем доступ по версии из записи о закрытии. Для занятого
    // заново имени использовать версию текущего плана нельзя.
    const stamp=saved?.stamp??(historical?undefined:expected);
    if(!stamp || Object.keys(target).some(k=>stamp[k]!==target[k])) return failure("RECEIPT_MISSING","UNKNOWN");
    valueOf(await readAccess(options,input,stamp));
    if(!saved) return failure("RECEIPT_MISSING","UNKNOWN");
    return ready({receipt:{id:saved.id,sha256:saved.sha256},generation});
  }
  const actual=valueOf(await readAccess(options,input,expected));
  if(action==="registry") {
    const {id:actor,session,workspace}=actual.actor;
    const {coordination,version,protection,now,entries,pending}=valueOf(
      await actual.state.registry({actor,session,workspace}).read());
    const held=entries.filter(row=>row.expected.id===id&&row.expected.generation===expected.generation);
    return ready({stamp:expected,registry:{coordination,version,protection,now,entries:held,frozen:!!pending}});
  }
  if(["status","history","compare"].includes(action)) return savedStatus(actual,record,action);
  if(action==="continue") return ready({preparation:valueOf(await readPreparation(actual,id)),stamp:expected});
  if(action==="next"||action==="context")
    return nextWork(actual,{expected,unit},async (choice,refused)=>{
      const next=choice.action==="inspect"?"begin":choice.action;
      const allowed=await readAccess(actual,{id,action:next,unit:choice.id},expected,"preview");
      if(allowed.status!=="READY") return allowed;
      let access;
      if(action==="context" && !choice.canClaim && choice.action!=="release") {
        const history=await readAccess(actual,{id,action:"history"},expected);
        const checks=await readAccess(actual,{id,action:"checks"},expected);
        access={history,checks,async canRecover(source) {
          if(digest(source)===digest(expected)) return true;
          for(const action of ["history","checks"])
            if((await readAccess(actual,{id:source.id,action},source)).status!=="READY") return false;
          return true;
        }};
      }
      const view=await checkedWork(allowed.value,{expected,action},choice,refused,access);
      if(view.status!=="READY") return view;
      return ready({...view.value,stamp:expected,nextActions:[next]});
    });
  return withWork(actual,{id,expected},action==="delivery"?"delivery":"verify",async work=>{
    const plan=work.outcome();
    if(action==="delivery") {
      const parts=bindParts(plan,valueOf(deliveryParts(plan.effective.graph)));
      const proof=verifyParts(parts,actual.evidence??[]);
      return proof.status==="READY"?ready({parts,proof:proof.value}):{...proof,parts};
    }
    const checks=await runCoverage(plan,{...actual,mode:"plan"});
    const snapshot=coveragePlan(plan,actual);
    const decision=coverage(snapshot,actual.finishFacts?.observations??actual.evidence??[]);
    return ready({stamp:expected,selection:checks.selection,selected:checks.selected,
      inputs:digest(snapshot.facts.checkInputs),decision,coverage:decision.value??decision.report});
  });
}
