import test from "node:test";
import assert from "node:assert/strict";
import {join,dirname} from "node:path";
import {existsSync,mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {createPlanStageCore,coreDecision} from "../../dist/index.js";
import {interrupted} from "./core-document-faults.mjs";
import {render,load,revisions} from "../../dist/kernel/document.mjs";
import {transact,recover} from "../../dist/kernel/store.mjs";

const sample = {version:5,id:"session",title:"Время",project:"app",generation:1,status:"active",goal:"Таймер",
  layout:"file",schema:"lightweight",type:"feature",workflow:"quick",checks:[],requirements:[],
  documents:{design:"Сохранить сессию"},units:[{id:"T1",kind:"task",title:"Время",criterion:"60",progress:"pending"}]};
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-local-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,put(name,body) {const path=join(root,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,body)}};
}
test("Изменение флажка меняет прогресс. Раскладка и ручной текст сохраняются",t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  const single=render(sample);
  const before=revisions(sample);
  put(name,"\uFEFF"+single[name].replace("[ ]","[x]").replaceAll("\n","\r\n")+"\r\n<!-- ручной текст -->\r\n");
  const source=load(root,"session");
  assert.equal(source.plan.units[0].progress,"done");
  assert.equal(source.revisions.intent,before.intent);
  assert.notEqual(source.revisions.progress,before.progress);
  const {plan}=source;
  const dir=render({...plan,layout:"directory"},source);
  assert.match(dir["docs/plans/session/plan.md"],/^\uFEFF/);
  assert.ok(dir["docs/plans/session/plan.md"].endsWith("<!-- ручной текст -->\r\n"));
  assert.match(dir["docs/plans/session/tasks.md"],/\[x\]/);
  for(const [path,text] of Object.entries(dir)) put(path,text);
  assert.throws(()=>load(root,"session"));
  rmSync(join(root,name));
  assert.equal(load(root,"session").revisions.intent,before.intent);
});
test("Граница корня и граф",t=>{
  const {root}=fixture(t);
  symlinkSync(tmpdir(),join(root,"docs"));
  assert.throws(()=>load(root,"session"));
  assert.throws(()=>render({...sample, id:"../no"}));
  assert.throws(()=>render({...sample,units:[...sample.units,...sample.units]}));
  assert.throws(()=>render({...sample,units:[{...sample.units[0],dependsOn:["T1"]}]}));
});
test("Идентичный повтор сохраняет результат, изменённый вход и чужая правка запрещены",async t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  const req={project:"app",actor:{id:"alice"},operationId:"one",action:"create"};
  const prepare=()=>({files:{[name]:"a"},result:{id:"session"}});
  const preview=await transact(root,req,prepare,true);
  const accepted={...req,digest:preview.digest};
  const first=await transact(root,accepted,prepare);
  assert.equal(first.status,"READY");
  assert.deepEqual(await transact(root,accepted,()=>assert.fail()),first);
  for(const change of [{actor:{id:"bob"}},{action:"edit"}]) {
    const rejected=await transact(root,{...accepted,...change},prepare);
    assert.equal(rejected.reasons[0].code,"OPERATION_CONFLICT");
  }
  assert.equal((await recover(root,req)).status,"READY");
  const next={...req,operationId:"two"};
  const view=await transact(root,next,prepare,true);
  put(name,"ручная правка");
  assert.equal((await transact(root,{...next,digest:view.digest},prepare)).status,"BLOCKED");
  assert.equal(readFileSync(join(root,name),"utf8"),"ручная правка");
});

test("Сверка внешнего исхода требует прежних аргументов и не повторяет эффект",async t=>{
  const {root}=fixture(t);
  const req={project:"p",actor:{id:"local"},action:"sync",operationId:"sync",target:"one"};
  let calls=0;
  const prepare=()=>({files:{},effect:async()=>{calls++;return {status:"UNKNOWN"}}});
  const preview=await transact(root,req,prepare,true);
  const original={...req,digest:preview.digest};
  assert.equal((await transact(root,original,prepare)).status,"UNKNOWN");
  assert.equal((await recover(root,{...req,original:{...original,target:"other"}})).status,"BLOCKED");
  const pending=await recover(root,{...req,original});
  const done=await recover(root,{...req,original,digest:pending.digest},async id=>({status:"READY",id}));
  assert.equal(done.outcome.id,"sync");
  assert.deepEqual(await transact(root,original,prepare),done);
  assert.equal(calls,1);
});

test("C05. Условное подтверждение после ожидания не перезаписывает правку и не повторяется",async t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  put(name,"before");
  const req={project:"p",actor:{id:"local"},action:"finish",operationId:"finish"};
  let calls=0,effects=0;
  const prepare=()=>({files:{[name]:"after"},expected:{[name]:"before"},
    owner:{
      check:()=>({status:"READY"}),
      confirm:async()=>{calls++;put(name,"manual");return {status:"READY"}}
    },
    effect:async()=>{effects++;return {status:"READY"}}});
  const preview=await transact(root,req,prepare,true);
  assert.equal(calls,0);
  const accepted={...req,digest:preview.digest};
  assert.notEqual((await transact(root,accepted,prepare)).status,"READY");
  assert.equal(readFileSync(join(root,name),"utf8"),"manual");
  assert.equal(calls,1);
  assert.equal(effects,0);
});

const ok=value=>{assert.equal(value.status,"READY",JSON.stringify(value));return value;};
async function plans(t,options={}) {
  const {root,put}=fixture(t);
  const api=createPlanStageCore({root,...options});
  const confirm=async input=>{
    const {operationId,digest}=ok(await api.preview(input));
    return {...input,operationId,digest};
  };
  const run=async input=>ok(await api.apply(await confirm(input)));
  await run({action:"create",id:"A",goal:"[Документ](../guide.md)",layout:"directory",units:["Работа"],
    documents:{design:"[Цель](#цель)"},parts:{"doc.design":"extra/design.md"}});
  await run({action:"finish",id:"A",unit:"T-01"});
  const previous=await run({action:"complete",id:"A"});
  await run({action:"create",id:"B",goal:"Не делать",units:["Другое"]});
  await run({action:"cancel",id:"B",reason:"Уже сделано"});
  const get=path=>readFileSync(join(root,path),"utf8");
  const part="docs/plans/A/extra/design.md";
  put(part,get(part)+"\nРучной текст [задачи](../tasks.md)\n");
  const files=["A/plan.md","A/tasks.md","A/extra/design.md","B.md"];
  function check(archived) {
    for(const path of files) {
      assert.equal(existsSync(join(root,"docs/plans",path)),!archived,path);
      assert.equal(existsSync(join(root,"docs/plans/.archive",path)),archived,path);
    }
    const base="docs/plans/"+(archived?".archive/":"");
    assert.ok(get(base+"A/extra/design.md").includes("Ручной текст [задачи](../tasks.md)"));
    assert.ok(get(base+"A/plan.md").includes(archived?"../../../guide.md":"../../guide.md"));
    assert.equal(load(root,"A").revisions.intent,previous.receipt.revision);
  }
  return {api,root,put,confirm,run,get,check,previous};
}
const group={action:"archive",ids:["A","B"]};

test("C18. Все части плана переносятся и возвращаются с прежним статусом и ссылками",async t=>{
  const {api,run,check,previous}=await plans(t);
  ok(await api.read({action:"list"}));
  check(false);
  await run(group);
  check(true);
  assert.deepEqual(ok(await api.read({action:"list"})).plans.map(row=>row.status),["archived","archived"]);
  const restored=await run({action:"restore",ids:["A","B"]});
  assert.equal(restored.plan.status,previous.plan.status);
  check(false);
  assert.deepEqual(ok(await api.read({action:"list"})).plans.map(row=>row.status),["completed","cancelled"]);
  assert.deepEqual(ok(await api.read({action:"receipt",id:"A"})).receipt,previous.receipt);
  assert.notEqual((await api.preview({action:"begin",id:"B",unit:"T-01"})).status,"READY");
});

test("C18. Коллизия одной части, изменение дельты и занятый путь восстановления оставляют всю группу на месте",async t=>{
  const {root,api,put,get,confirm,check,run}=await plans(t);
  const input=await confirm(group);
  const original=load(root,"A").files;
  const path="docs/plans/.archive/A/extra/design.md";
  put(path,"Чужой текст");
  const blocked=await api.apply(input);
  assert.notEqual(blocked.status,"READY");
  assert.equal(blocked.archive[0].status,"BLOCKED");
  assert.equal(get(path),"Чужой текст");
  assert.deepEqual(load(root,"A").files,original);
  const file="docs/plans/B.md",before=get(file);
  assert.ok(before.includes("cancelled"));
  const change=before.replace("requirements: []","requirements: [{id: D, area: demo, rule: R, source: native}]");
  assert.notEqual(change,before);
  rmSync(join(root,path));
  put(file,change);
  assert.notEqual((await api.apply(input)).status,"READY");
  check(false);
  assert.equal(get(file),change);
  assert.deepEqual(load(root,"A").files,original);
  put(file,before);
  await run(group);
  const restore=await confirm({action:"restore",ids:group.ids});
  put(file,"Чужой файл");
  assert.notEqual((await api.apply(restore)).status,"READY");
  assert.equal(get(file),"Чужой файл");
  assert.ok(get("docs/plans/.archive/B.md").includes("cancelled"));
  assert.ok(get("docs/plans/.archive/A/plan.md").includes("archived"));
});

for(const mode of ["finish","rollback"]) test("C18. Обрыв переноса группы и журнал "+mode,async t=>{
  let allowed=true;
  const {root,api,check,confirm}=await plans(t,{observe:({plan})=>({permissions:{archive:allowed||plan.id!=="B"}})});
  const input=await confirm(group);
  await interrupted(root,3,()=>api.apply(input));
  const request={mode,operationId:input.operationId};
  allowed=false;
  assert.notEqual((await api.recover(request)).status,"READY");
  allowed=true;
  const {digest}=ok(await api.recover(request));
  ok(await api.recover({...request,digest}));
  check(mode==="finish");
  ok(await api.apply(input));
  check(mode==="finish");
});

test("C18. Срок и подтверждённый выпуск проверяются только при явном вызове",async t=>{
  let released=false;
  const {api,check,confirm}=await plans(t,{observe:({plan})=>({release:{status:"READY",id:"release",
    project:plan.project,plan:plan.id,generation:1,source:"git",input:"build",output:"release",version:"1",
    complete:true,authorized:true,revoked:!released,revision:coreDecision.decisionRevision(plan),
    observedAt:"2026-03-10T12:00:00Z",policyDigest:coreDecision.decisionPolicyDigest({})}})});
  const request={action:"archive",id:"A"};
  assert.notEqual((await api.preview({...request,when:"age",ageDays:1})).status,"READY");
  ok(await api.preview({...request,when:"age",ageDays:0}));
  ok(await api.preview({...request,when:"after-close"}));
  assert.notEqual((await api.preview({...request,when:"release"})).status,"READY");
  released=true;
  const input=await confirm({...request,when:"release"});
  released=false;
  assert.notEqual((await api.apply(input)).status,"READY");
  check(false);
});

test("C18. Открытая зависимость от результата блокирует перенос всей группы",async t=>{
  const from={kind:"plan",id:"Consumer",project:"app",plan:"Consumer"};
  const to={kind:"plan",id:"A",project:"app",plan:"A"};
  let status="active";
  const {api,check}=await plans(t,{project:"app",workspace:()=>({projects:[{id:"app"}],
    plans:[{project:"app",id:"Consumer",status}],links:[{from,to,type:"depends-on",condition:"done"}]})});
  const result=await api.preview(group);
  assert.notEqual(result.status,"READY");
  assert.equal(result.archive[0].reasons[0].code,"ARCHIVE_DEPENDENCY");
  status="completed";
  ok(await api.preview(group));
  check(false);
});

test("C18. Общее правило двух планов и правка источника при ожидании второго плана",async t=>{
  let changed=false;
  const {root,put}=fixture(t);
  const api=createPlanStageCore({root,sources:{native:{type:"native",path:"rules.yaml"}},
    observe:({plan,action})=>{
      if(changed&&plan.id==="C"&&action==="archive") put("rules.yaml","# Новая редакция\nrules: []\n");
      return {};
    }});
  put("rules.yaml","rules: []\n");
  for(const id of ["A","B","C"]) {
    const rule="SHARED";
    const requirements=id==="C"?[]:[{id:"D",source:"native",area:"demo",rule,reason:"Изменение",operation:"ADDED",base:null,
      proposed:{id:rule,area:"demo",text:"Wait",scenarios:[{id:"S",when:"open",then:"wait"}]},
      units:["T-01"],checks:["C"]}];
    for(const input of [{action:"create",id,goal:id,units:["Работа"],checks:[{id:"C",type:"unit"}],requirements},
        {action:"cancel",id,reason:"Не нужно"}]) {
      const {digest,operationId}=ok(await api.preview(input));
      ok(await api.apply({...input,digest,operationId}));
    }
  }
  const conflict=await api.preview(group);
  assert.equal(conflict.status,"BLOCKED");
  for(const item of conflict.archive) assert.deepEqual(item.shared,[{source:"native",area:"demo",rule:"SHARED"}]);
  const input={action:"archive",ids:["A","C"]};
  const {digest,operationId}=ok(await api.preview(input));
  changed=true;
  const before=Object.fromEntries(["A","B","C"].map(id=>[id,load(root,id).files]));
  assert.notEqual((await api.apply({...input,digest,operationId})).status,"READY");
  for(const [id,files] of Object.entries(before)) assert.deepEqual(load(root,id).files,files);
});

test("C18. В архиве ссылка на другой план группы ведёт к перемещённой части",async t=>{
  const {put,get,run}=await plans(t);
  const path="docs/plans/B.md";
  put(path,get(path)+"\n[Описание](A/extra/design.md#цель)\n");
  await run(group);
  assert.ok(get("docs/plans/.archive/B.md").includes("[Описание](A/extra/design.md#цель)"));
  await run({action:"restore",ids:group.ids});
  assert.ok(get(path).includes("[Описание](A/extra/design.md#цель)"));
});

test("C18. Изменённый вручную прежний статус не превращает отменённый план в завершённый",async t=>{
  const {api,put,get,run}=await plans(t);
  await run(group);
  const path="docs/plans/.archive/B.md";
  put(path,get(path).replace("archivedStatus: cancelled","archivedStatus: completed"));
  assert.notEqual((await api.preview({action:"restore",id:"B"})).status,"READY");
});

function consumerWorkspace(plan) {
  const consumer={id:"private",access:true};
  const from={project:"private",plan:"Consumer",id:"Consumer",kind:"plan"};
  const to={project:"app",plan,id:plan,kind:"plan"};
  const workspace=()=>({projects:[{id:"app"},consumer],plans:[{project:"private",id:"Consumer",status:"completed"}],
    links:[{type:"depends-on",condition:"done",from,to}]});
  return {consumer,workspace};
}
test("C18 R1.1. Закрытый для чтения потребитель запрещает перенос только своего поставщика",async t=>{
  const {consumer,workspace}=consumerWorkspace("A");
  const {api,confirm,check,run}=await plans(t,{project:"app",workspace});
  const input=await confirm(group);
  consumer.access=false;
  for(const result of [await api.preview(group),await api.apply(input)]) {
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.archive[0].status,"UNKNOWN");
    assert.equal(result.archive[1].status,"READY");
    assert.doesNotMatch(JSON.stringify(result),/Consumer|private/);
  }
  check(false);
  await run({action:"archive",id:"B"});
  await run({action:"restore",id:"B"});
  check(false);
});

for(const id of group.ids) test("C18 R1.2. Повтор после отзыва видимости зависимостей "+id,async t=>{
  const {consumer,workspace}=consumerWorkspace(id);
  const {api,confirm,check}=await plans(t,{project:"app",workspace});
  const input=await confirm(group);
  const saved=ok(await api.apply(input));
  assert.equal(saved.archive.find(item=>item.id===id).dependencies[0].plan,"Consumer");
  consumer.access=false;
  for(const result of [await api.apply(input),await api.recover({operationId:input.operationId})]) {
    assert.equal(result.status,"UNKNOWN");
    assert.doesNotMatch(JSON.stringify(result),/Consumer|private/);
  }
  check(true);
  consumer.access=true;
  assert.deepEqual(ok(await api.apply(input)),saved);
  check(true);
});

const undo={action:"rollback",previous:"A",id:"undo",reason:"Вернуть",goal:"Прежнее значение",units:["Изменить"],
  checks:[{id:"CHECK",type:"unit"}]};
for(const input of [undo,{action:"revert",id:"A",reason:"Ошибка",reference:"undo/1"}])
  test("C18 R1.3. "+input.action+" сверяет принятый результат с редакцией и протоколом",async t=>{
    const {api,get,put,confirm,root}=await plans(t,{observe:({plan})=>({reversions:[
      {reference:"undo/1",source:"git",project:plan.project,plan:plan.id,generation:plan.generation,
        revision:coreDecision.decisionRevision(plan),verified:true,authorized:true,revoked:false,status:"READY",
        complete:true,id:"undo",input:"old",output:"new",observedAt:"2026-03-10T12:00:00Z",
        policyDigest:coreDecision.decisionPolicyDigest({})}]})});
    const receipt=".planstage/receipts/A/1.json",path="docs/plans/A/plan.md";
    const original=get(path),proof=get(receipt),request=await confirm(input);
    put(path,original.replace("Документ","Новая цель"));
    const changed=get(path);
    assert.notEqual(changed,original);
    assert.notEqual((await api.preview(input)).status,"READY");
    assert.equal(get(path),changed);
    put(path,original);
    put(receipt,proof+"\n");
    assert.notEqual((await api.apply(request)).status,"READY");
    assert.equal(get(path),original);
    assert.equal(get(receipt),proof+"\n");
    assert.equal(existsSync(join(root,"docs/plans/undo.md")),false);
    put(receipt,proof);
    ok(await api.apply(request));
    assert.equal(get(receipt),proof);
  });

test("C18 R1.3. Завершение из архива нельзя подменить статусом отменённого плана",async t=>{
  const {api,run,put,get,root,previous}=await plans(t);
  await run(group);
  const path="docs/plans/.archive/B.md";
  put(path,get(path).replace("archivedStatus: cancelled","archivedStatus: completed"));
  assert.notEqual((await api.preview({...undo,previous:"B"})).status,"READY");
  assert.equal(existsSync(join(root,"docs/plans/undo.md")),false);
  assert.equal((await run(undo)).plan.rollbackOf.revision,previous.receipt.revision);
});

test("C18 R1.3. Восстановление создания отката повторно сверяет протокол",async t=>{
  const {api,confirm,put,get,root}=await plans(t);
  const request=await confirm({...undo,layout:"directory"});
  await interrupted(root,1,()=>api.apply(request));
  const path=".planstage/receipts/A/1.json",proof=get(path);
  const operation={operationId:request.operationId};
  const {digest}=ok(await api.recover(operation));
  put(path,"{}");
  assert.notEqual((await api.recover({...operation,digest})).status,"READY");
  assert.equal(get(path),"{}");
  assert.equal(existsSync(join(root,"docs/plans/undo/tasks.md")),false);
  put(path,proof);
  ok(await api.recover({...operation,digest}));
  assert.equal(load(root,"undo").plan.previous,"A");
});

test("C18 R1.4. Возврат байтов после обрыва сверяет права и пути при новой зависимости",async t=>{
  let allowed=true,open=false;
  const {root,api,confirm,put,get,check,run}=await plans(t,{observe:({plan})=>({
    permissions:{archive:allowed||plan.id!=="B"},openDependencies:open&&plan.id==="A"?["Consumer"]:[]})});
  const input=await confirm(group);
  const original=load(root,"A").files;
  await interrupted(root,1,()=>api.apply(input));
  const path="docs/plans/.archive/A/extra/design.md",copied=get(path);
  const request={operationId:input.operationId,mode:"rollback"};
  open=true;
  assert.notEqual((await api.recover({...request,mode:"finish"})).status,"READY");
  const {digest}=ok(await api.recover(request));
  allowed=false;
  assert.notEqual((await api.recover({...request,digest})).status,"READY");
  assert.equal(get(path),copied);
  allowed=true;
  put(path,"Чужая правка");
  assert.notEqual((await api.recover({...request,digest})).status,"READY");
  assert.equal(get(path),"Чужая правка");
  put(path,copied);
  assert.equal(ok(await api.recover({...request,digest})).rolledBack,true);
  check(false);
  assert.deepEqual(load(root,"A").files,original);
  await run({action:"archive",id:"B"});
});

test("C18 R1.4. Смена редакции правила не препятствует возврату исходных файлов",async t=>{
  const {api,root,put,run,confirm}=await plans(t,{sources:{native:{type:"native",path:"rules.yaml"}}});
  put("rules.yaml","rules: []\n");
  const requirements=[{id:"D",area:"demo",rule:"R",source:"native",reason:"Изменение",operation:"ADDED",base:null,
    proposed:{id:"R",area:"demo",text:"Wait",scenarios:[{id:"S",when:"open",then:"wait"}]},
    checks:["CHECK"],units:["T-01"]}];
  await run({action:"create",id:"C",goal:"Тест",units:["Работа"],checks:[{id:"CHECK",type:"unit"}],requirements});
  await run({action:"cancel",id:"C",reason:"Не нужно"});
  const input=await confirm({action:"archive",ids:["B","C"]});
  await interrupted(root,1,()=>api.apply(input));
  put("rules.yaml","# Новое правило\nrules: []\n");
  const request={operationId:input.operationId,mode:"rollback"};
  assert.notEqual((await api.recover({...request,mode:"finish"})).status,"READY");
  const {digest}=ok(await api.recover(request));
  ok(await api.recover({...request,digest}));
  assert.equal(load(root,"B").plan.status,"cancelled");
  assert.equal(load(root,"C").plan.status,"cancelled");
  assert.equal(readFileSync(join(root,"rules.yaml"),"utf8"),"# Новое правило\nrules: []\n");
});

test("C18 R1.5. Восстановление требует обе стороны ссылки, независимый план можно вернуть отдельно",async t=>{
  const {root,put,get,api,run,check}=await plans(t);
  const path="docs/plans/B.md";
  put(path,get(path)+"\n[Описание](A/extra/design.md#цель)\n");
  await run({action:"create",id:"C",goal:"Третий",units:["Работа"]});
  await run({action:"cancel",id:"C",reason:"Уже сделано"});
  await run({action:"archive",ids:["A","B","C"]});
  const files=group.ids.map(id=>load(root,id).files);
  for(const id of group.ids) {
    const view=await api.preview({action:"restore",id});
    assert.equal(view.status,"BLOCKED");
    assert.equal(view.reasons[0].code,"RESTORE_LINKED_PLANS");
    assert.deepEqual(group.ids.map(id=>load(root,id).files),files);
  }
  await run({action:"restore",id:"C"});
  assert.equal(load(root,"C").plan.status,"cancelled");
  assert.deepEqual(group.ids.map(id=>load(root,id).files),files);
  await run({action:"restore",ids:["B","A"]});
  check(false);
  assert.ok(get(path).includes("[Описание](A/extra/design.md#цель)"));
});
