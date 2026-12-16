import test from "node:test";
import {receiptPreview} from "../../dist/kernel/decision/basis.mjs";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createPlanStageCore,corePlanning,createExtensions,coreDecision} from "../../dist/index.js";

const create={action:"create",id:"timer",title:"Сессия",goal:"60 секунд",
  units:[{id:"A",kind:"stage",title:"Таймер",criterion:"60"},{id:"B",title:"Окно",criterion:"Предупреждение"}]};
function fixture(t,opts={}) {
  const root=mkdtempSync(join(tmpdir(),"planstage-core-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,api:createPlanStageCore({root,...opts})};
}
const ready=result=>{assert.equal(result.status,"READY",JSON.stringify(result));return result;};
async function execute(api,change) {
  const input={id:"timer",...change};
  const {digest,operationId}=ready(await api.preview(input));
  return ready(await api.apply({...input,digest,operationId}));
}

test("Без Git от исследования до протокола и повторного открытия",async t=>{
  const {root,api}=fixture(t);
  ready(await api.read({action:"explore"}));
  const view=ready(await api.preview(create));
  assert.deepEqual(readdirSync(root),[]);
  const request={...create,digest:view.digest,operationId:view.operationId};
  ready(await api.apply(request));
  assert.deepEqual(await api.apply(request),JSON.parse(JSON.stringify(await api.apply(request))));
  const get=()=>api.read({id:"timer",action:"status"});
  assert.equal(ready(await get()).next.id,"A");
  await execute(api,{action:"block",unit:"A",reason:"Жду"});
  assert.equal(ready(await get()).next.id,"B");
  assert.equal((await api.preview({action:"finish",unit:"A",id:"timer"})).status,"BLOCKED");
  await execute(api,{action:"finish",unit:"B"});
  await execute(api,{action:"resume",unit:"A",reason:"Готово"});
  await execute(api,{action:"finish",unit:"A"});
  await execute(api,{action:"layout",layout:"directory"});
  const receipt=(await execute(api,{action:"complete"})).receipt;
  assert.equal(receipt.generation,1);
  await execute(api,{action:"archive"});
  await execute(api,{action:"restore"});
  await execute(api,{action:"reopen",reason:"Доработка"});
  assert.equal(ready(await get()).plan.generation,2);
  assert.deepEqual(ready(await api.read({action:"receipt",id:"timer",generation:1})).receipt,receipt);
  const bin=fileURLToPath(new URL("../../bin/planstage.mjs",import.meta.url));
  const cli=JSON.parse(execFileSync(process.execPath,[bin,"core","status","--json"],{cwd:root,input:'{"id":"timer"}'}));
  assert.equal(ready(cli).revisions.intent,(await get()).revisions.intent);
});

test("Нельзя записать чужой просмотр или обойти обязательное одобрение и проверку",async t=>{
  const {root,api}=fixture(t);
  const view=ready(await api.preview(create));
  const bob=createPlanStageCore({root,actor:{id:"bob",source:"local"}});
  assert.equal((await bob.apply({...create,operationId:view.operationId,digest:view.digest})).status,"BLOCKED");
  await execute(api,create);
  const input={action:"finish",unit:"A",id:"timer"};
  const preview=ready(await api.preview(input));
  const file=join(root,"docs/plans/timer.md");
  writeFileSync(file,readFileSync(file,"utf8")+"\nРучная правка\n");
  assert.equal((await api.apply({...input,digest:preview.digest,operationId:preview.operationId})).status,"BLOCKED");
  assert.match(readFileSync(file,"utf8"),/Ручная правка/);
  const secured=createPlanStageCore({root,policy:{review:{plan:{required:true,sources:["gitlab"]}}}});
  assert.notEqual((await secured.preview({...input,facts:{reviews:[{approved:true}]}})).status,"READY");
});

test("single-owner действует на lightweight, в другом сеансе владелец подтверждается отдельно",async t=>{
  const policy={coordination:{mode:"single-owner",identity:"local"}};
  const {api,root}=fixture(t,{policy,actor:{id:"alice"}});
  await execute(api,create);
  const other=createPlanStageCore({root,policy,actor:{id:"bob"}});
  assert.notEqual((await other.preview({id:"timer",action:"finish",unit:"A"})).status,"READY");
  await execute(api,{action:"finish",unit:"A"});
});
test("Встроенный подбор CHECK требует фактического запуска на текущем входе",async t=>{
  const {api}=fixture(t,{runners:{C:{version:"1",noFilesReason:"Проверяется только модель плана",run:async()=>({passed:true,observed:"ok",selected:1,executed:1,skipped:0,failed:0})}}});
  await execute(api,{...create,checks:[{id:"C",type:"unit"}]});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  assert.notEqual((await api.preview({action:"complete",id:"timer"})).status,"READY");
  await execute(api,{action:"verify"});
  await execute(api,{action:"complete"});
});

test("Ограничение удостоверения и проверка редакции на повторном открытии",async t=>{
  const {api,root}=fixture(t);
  await execute(api,create);
  const readonly=createPlanStageCore({root,actor:{id:"local",actions:["review"]}});
  const denied=await readonly.preview({action:"finish",unit:"A",id:"timer"});
  assert.equal(denied.status,"BLOCKED");
  const owner=fixture(t,{policy:{coordination:{mode:"single-owner",identity:"local"}},actor:{id:"bot",kind:"agent"}});
  assert.equal((await owner.api.preview(create)).status,"BLOCKED");
});
test("Чужая цель доставки не открывает запись дельты. При конфликте отложенная приёмка блокируется",async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"manual"}}});
  await execute(api,{...create,checks:[{id:"CHECK",type:"unit",required:false}],requirements:[
    {id:"D",source:"off",area:"timer",rule:"R",operation:"MODIFIED",base:"a",proposed:"b",
      reason:"Смена",units:["A"],checks:["CHECK"],sync:"acceptance"}]});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  assert.notEqual((await api.preview({action:"accept",id:"timer"})).status,"READY");
});
test("Один локальный резерв между сеансами. После передачи даже старый просмотр владельца непригоден",async t=>{
  const policy={coordination:{mode:"self",registry:"local",identity:"local"}};
  const {api,root}=fixture(t,{policy,actor:{id:"alice"}});
  await execute(api,create);
  await execute(api,{action:"claim",unit:"A"});
  const bob=createPlanStageCore({root,policy,actor:{id:"bob"}});
  const input={id:"timer",action:"finish",unit:"A"};
  assert.notEqual((await bob.preview(input)).status,"READY");
  await execute(api,input);
  await execute(api,{action:"release",unit:"A"});
  const ownerPolicy={coordination:{mode:"single-owner",identity:"local"}};
  const owner=fixture(t,{policy:ownerPolicy,actor:{id:"alice"}});
  await execute(owner.api,create);
  const old=ready(await owner.api.preview(input));
  await execute(owner.api,{action:"transfer",owner:"bob",reason:"Смена"});
  assert.equal((await owner.api.apply({...input,operationId:old.operationId,digest:old.digest})).status,"BLOCKED");
  const successor=createPlanStageCore({root:owner.root,policy:ownerPolicy,actor:{id:"bob"}});
  await execute(successor,input);
});
test("Ручная проверка не заменяет обязательные условия, ручная поставка требует ссылку и ответственного",async t=>{
  const {api}=fixture(t,{policy:{delivery:{strategy:"manual",provider:"manual",target:"main",witnesses:["local"]},
    acceptance:{mode:"manual"}}});
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  assert.notEqual((await api.preview({action:"deliver",id:"timer"})).status,"READY");
  await execute(api,{action:"deliver",unit:"A",reference:"https://ci.example.test/package/a",reason:"Проверено"});
  await execute(api,{action:"deliver",reference:"https://ci.example.test/package/b",reason:"Проверено"});
  await execute(api,{action:"accept"});
  await execute(api,{action:"complete"});
});
test("Предварительный просмотр не даёт перезаписать ручную правку или неизвестный файл",async t=>{
  const {root,api}=fixture(t);
  await execute(api,create);
  const input={action:"finish",id:"timer",unit:"A"};
  const old=ready(await api.preview(input));
  const path=join(root,"docs/plans/timer.md");
  writeFileSync(path,readFileSync(path,"utf8").replace("Таймер","Проверить ещё раз"));
  assert.equal((await api.apply({...input,digest:old.digest,operationId:old.operationId})).status,"BLOCKED");
});

test("Неуспешная повторная проверка отменяет прежний успешный результат, отсутствие обработчика не оставляет операцию",async t=>{
  let passed=true;
  const {root,api}=fixture(t,{runners:{C:{version:"1",noFilesReason:"Проверяется только модель плана",fresh:true,run:async()=>({passed,observed:"actual",selected:1,executed:1,skipped:0,failed:0})}}});
  await execute(api,{...create,checks:[{id:"C",type:"unit"}]});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  const input={id:"timer",action:"verify"};
  assert.equal((await createPlanStageCore({root}).preview(input)).status,"UNKNOWN");
  await execute(api,input);
  passed=false;
  const {digest,operationId}=ready(await api.preview(input));
  const result=await api.apply({...input,digest,operationId});
  assert.equal(result.status,"BLOCKED");
  assert.equal((await api.recover({operationId})).status,"BLOCKED");
  assert.notEqual((await api.preview({action:"complete",id:"timer"})).status,"READY");
  passed=true;
  await execute(api,input);
  await execute(api,{action:"complete"});
});
test("Приёмка и синхронизация учитывают текущие три редакции правила",async t=>{
  const rule=n=>({id:"R",area:"timer",text:"Wait "+n,scenarios:[{id:"S",when:"open",then:"wait"}]});
  const observe=({plan})=>({planning:{implementations:{D:{
    revision:corePlanning.planningStatus({plan}).sync[0]?.revision,scenarios:[{id:"S",check:"C",verified:true,proof:"ci/5"}]}}}});
  const {api,root}=fixture(t,{observe,policy:{acceptance:{mode:"manual"}},sources:{native:{type:"native",path:"rules.yaml"}}});
  const path=join(root,"rules.yaml");
  const save=n=>writeFileSync(path,JSON.stringify({rules:[rule(n)]}));
  save(30);
  await execute(api,{...create,checks:[{id:"C",type:"manual",required:false}],requirements:[
    {id:"D",source:"native",area:"timer",rule:"R",operation:"MODIFIED",base:rule(30),proposed:rule(60),
      reason:"Смена",units:["A"],checks:["C"],sync:"acceptance"}]});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  const input={id:"timer",action:"sync",delta:"D"};
  assert.notEqual((await api.preview(input)).status,"READY");
  await execute(api,{action:"accept"});
  const view=ready(await api.preview(input));
  save(90);
  assert.notEqual((await api.apply({...input,digest:view.digest,operationId:view.operationId})).status,"READY");
  assert.match(readFileSync(path,"utf8"),/Wait 90/);
  save(30);
  await execute(api,input);
  assert.match(readFileSync(path,"utf8"),/Wait 60/);
  await execute(api,{action:"complete"});
});
test("Зависимость от результата поставки не снимается флажком",async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[create.units[0],{...create.units[1],dependsOn:[{id:"A",condition:"delivered"}]}]});
  await execute(api,{action:"finish",unit:"A"});
  assert.notEqual((await api.preview({action:"begin",unit:"B",id:"timer"})).status,"READY");
});
test("Перенос между раскладками сохраняет единственный заголовок каждого раздела",async t=>{
  const {api,root}=fixture(t);
  await execute(api,{...create,documents:{design:"Описание"}});
  for(const layout of ["directory","file","directory","file"]) await execute(api,{action:"layout",layout});
  const text=readFileSync(join(root,"docs/plans/timer.md"),"utf8");
  for(const title of ["Задачи","design"]) assert.equal(text.split("## "+title).length,2);
});

test("Обработчик после записи не повторяется в другом экземпляре ядра",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  let calls=0;
  const engine=()=>createExtensions({modules:[{id:"report",kind:"report",capabilities:["afterCreate"],
    version:"1",apiVersion:1,invoke:()=>{calls++;return {status:"READY"}}}],
    hooks:[{id:"one",module:"report",event:"afterCreate",mode:"required",executor:"auto"}]});
  const {api,root}=fixture(t,{extensions:engine()});
  const {digest,operationId}=ready(await api.preview(create));
  const input={...create,digest,operationId};
  const reply=ready(await api.apply(input));
  assert.equal(calls,1);
  const reopened=createPlanStageCore({root,extensions:engine()});
  assert.deepEqual(ready(await reopened.apply(input)),reply);
  assert.equal(calls,1);
});
test("Чужая старая конфигурация и отсутствие обязательного расширения запрещают создание",async t=>{
  const {mkdirSync}=await import("node:fs");
  const {root,api}=fixture(t);
  mkdirSync(join(root,".planstage"));
  writeFileSync(join(root,".planstage/config.yaml"),"version: 2\nschema: enterprise\n");
  assert.notEqual((await api.preview(create)).status,"READY");
  const target=fixture(t,{policy:{extensions:{required:["review-team"]}}});
  assert.equal((await target.api.preview(create)).status,"UNKNOWN");
});
test("Статус и контекст не дают права на неизвестное действие. Список обновляется после ручных правок",async t=>{
  const {api,root}=fixture(t);
  await execute(api,create);
  assert.equal((await api.read({action:"evaluate",operation:"nonsense",id:"timer"})).status,"BLOCKED");
  const path=join(root,"docs/plans/timer.md");
  assert.equal(ready(await api.read()).plans[0].done,0);
  writeFileSync(path,readFileSync(path,"utf8").replace("[ ]","[x]"));
  assert.equal(ready(await api.read()).plans[0].done,1);
});

test("Ревью агента не становится человеческим, два псевдонима не образуют кворум",async t=>{
  const policy={review:{plan:{required:true,actions:["implement"],sources:["user"],quorum:2}}};
  const {root,api}=fixture(t,{policy});
  await execute(api,create);
  const review={action:"review",id:"timer"};
  const agent=createPlanStageCore({root,policy,actor:{id:"bot",kind:"agent"}});
  assert.notEqual((await agent.preview(review)).status,"READY");
  for(const id of ["login","alias"]) {
    await execute(createPlanStageCore({root,policy,actor:{id,principal:"alice"}}),review);
  }
  const action={action:"begin",id:"timer",unit:"A"};
  assert.notEqual((await api.preview(action)).status,"READY");
  await execute(createPlanStageCore({root,policy,actor:{id:"bob"}}),review);
  ready(await api.preview(action));
});
test("Проверка графа затрагивает задачу и её родителей, неопределённый ответ источника сохраняется",async t=>{
  let offline=false;
  const {api}=fixture(t,{project:"demo",workspace:async()=>offline
    ?{status:"UNKNOWN",reasons:[{code:"OFFLINE",message:"Нет ответа"}]}
    :{projects:[{id:"demo"},{id:"service"}],
      subject:{project:"demo",plan:"timer",kind:"plan",id:"timer"},
      links:[{type:"depends-on",condition:"published",
        from:{kind:"stage",project:"demo",plan:"timer",id:"A"},
        to:{kind:"contract",project:"service",plan:"backend",id:"v1"}}]}});
  await execute(api,{...create,units:[...create.units,{id:"C",title:"Внутри",parent:"A"}]});
  const read=()=>api.read({action:"status",id:"timer"});
  assert.deepEqual(ready(await read()).eligible.map(q=>q.status),["UNKNOWN","READY","UNKNOWN"]);
  const begin=unit=>api.preview({id:"timer",action:"begin",unit});
  assert.equal((await begin("C")).status,"UNKNOWN");
  ready(await begin("B"));
  offline=true;
  assert.equal((await begin("B")).status,"UNKNOWN");
});
function contractFixture(t) {
  const from={kind:"task",project:"product",plan:"timeout",id:"task"};
  const to={kind:"contract",project:"backend",plan:"service",id:"api"};
  const common={...to,generation:1,published:true,verified:true,source:"ci"};
  const first={...common,revision:"v1",proof:"job1",observedAt:"2026-12-01T10:00:00Z"};
  const last={...common,revision:"v2",proof:"job2",observedAt:"2026-12-02T10:00:00Z"};
  const snapshot={projects:[{id:"product"},{id:"backend"}],evidence:[first],
    links:[{from,to,type:"depends-on",condition:"published",current:true}]};
  const {root,api}=fixture(t,{project:"product",workspace:()=>snapshot});
  execFileSync("git",["init","-q"],{cwd:root});
  return {api,snapshot,to,first,last};
}

test("Действующий контракт инвариантен к порядку",async t=>{
  const {api,snapshot,first,last}=contractFixture(t);
  const id="timeout",unit="task",begin={id,unit,action:"begin"};
  await execute(api,{id,action:"create",goal:"work",units:[{id:unit,title:"work"}]});
  const {operationId,digest}=ready(await api.preview(begin));
  for(const [marker,status,code] of [
    [{},"UNKNOWN","DEPENDENCY_AMBIGUOUS"],[{current:true},"BLOCKED","DEPENDENCY_REVOKED"]
  ]) {
    const revoked={...last,...marker,revoked:true};
    for(const order of [[first,revoked],[revoked,first]]) {
      snapshot.evidence=order;
      const view=await api.preview(begin);
      assert.equal(view.status,status);
      const evaluation=await api.read({id,unit,action:"evaluate",operation:"begin"});
      const applied=await api.apply({...begin,operationId,digest});
      const current=ready(await api.read({id,action:"status"}));
      assert.equal(current.plan.units[0].progress,"pending");
      for(const check of [view,current.eligible[0],evaluation,applied]) {
        assert.equal(check.status,status);
        assert.equal(check.reasons[0].code,code);
      }
    }
  }
});

test("При смене действующей редакции нужен новый просмотр с единым основанием",async t=>{
  const {api,snapshot,first,last,to}=contractFixture(t);
  const id="timeout",unit="task",begin={id,unit,action:"begin"};
  await execute(api,{id,action:"create",goal:"work",units:[{id:unit,title:"work"}]});
  const old=ready(await api.preview(begin));
  const active={...last,current:true};
  snapshot.evidence=[first,active];
  assert.equal((await api.apply({...begin,operationId:old.operationId,digest:old.digest})).status,"BLOCKED");
  const current=ready(await api.read({id,action:"status"}));
  assert.equal(current.plan.units[0].progress,"pending");
  const evaluation=ready(await api.read({id,unit,action:"evaluate",operation:"begin"}));
  const view=ready(await api.preview(begin));
  snapshot.evidence=[active,first];
  const applied=ready(await api.apply({...begin,operationId:view.operationId,digest:view.digest}));
  assert.equal(applied.plan.units[0].progress,"in_progress");
  const basis=[{...to,condition:"published",generation:1,revision:"v2",source:"ci",proof:"job2"}];
  assert.deepEqual(current.workspace.basis,basis);
  for(const decision of [current.eligible[0].decisions.begin,evaluation,view.decision,applied.decision])
    assert.deepEqual(decision.workspaceBasis,basis);
});

test("Активация черновика сохраняет основание зависимости после проверки одобрений",async t=>{
  const {api,to}=contractFixture(t);
  const id="timeout",activate={id,action:"activate"};
  await execute(api,{id,action:"propose",goal:"work",units:[{id:"task",title:"work"}]});
  const evaluation=ready(await api.read({id,action:"evaluate",operation:"activate"}));
  const view=ready(await api.preview(activate));
  const applied=ready(await api.apply({...activate,operationId:view.operationId,digest:view.digest}));
  const basis=[{...to,condition:"published",generation:1,revision:"v1",source:"ci",proof:"job1"}];
  for(const decision of [evaluation,view.decision,applied.decision]) assert.deepEqual(decision.workspaceBasis,basis);
});

test("Закрытый проект не раскрывает основание даже при повторе операции",async t=>{
  const {api,snapshot}=contractFixture(t);
  const id="timeout",unit="task",begin={id,unit,action:"begin"};
  await execute(api,{id,action:"create",goal:"work",units:[{id:unit,title:"work"}]});
  const {operationId,digest}=ready(await api.preview(begin));
  const request={...begin,operationId,digest};
  const saved=ready(await api.apply(request));
  assert.equal(saved.decision.workspaceBasis?.[0]?.proof,"job1");
  assert.deepEqual(await api.apply(request),saved);
  snapshot.projects[1].access=false;
  for(const view of [await api.apply(request),await api.preview({id,unit,action:"finish"}),
    await api.read({id,unit,action:"evaluate",operation:"finish"})]) {
    assert.equal(view.status,"UNKNOWN");
    assert.doesNotMatch(JSON.stringify(view),/job1|backend/);
  }
});

test("Смена личности закрывает применение, сверку и возврат миграции по чужому ID",async t=>{
  const {fixture:legacy}=await import("./accept-fixture.mjs");
  const {root}=legacy(t);
  let id="alice";
  const api=createPlanStageCore({root,identify:()=>({id}),migration:{exclusive:true}});
  const {digest}=ready(await api.migration.preview());
  const request={operationId:"transfer-1",digest};
  id="bob";
  assert.notEqual((await api.migration.apply(request)).status,"READY");
  id="alice";
  ready(await api.migration.apply(request));
  id="bob";
  assert.notEqual((await api.tools({tool:"migrate",mode:"verify",operationId:request.operationId})).status,"READY");
  assert.notEqual((await api.migration.rollback({operationId:request.operationId})).status,"READY");
});
test("Отказ обязательного обработчика после записи требует подтверждённой сверки",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  let status="BLOCKED";
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",capabilities:["afterCreate"],
    version:"1",apiVersion:1,invoke:()=>({status})}],
    hooks:[{id:"one",module:"hook",event:"afterCreate",mode:"required",executor:"auto"}]});
  const {api}=fixture(t,{extensions,resolveOutcome:()=>({status,reasons:[]})});
  const {digest,operationId}=ready(await api.preview(create));
  const result=await api.apply({...create,digest,operationId});
  assert.ok(result.committed);
  const statusView=ready(await api.read({id:"timer",action:"status"}));
  assert.equal(statusView.next,null);
  assert.notEqual((await api.read({action:"next",id:"timer"})).status,"READY");
  const begin=()=>api.preview({id:"timer",action:"begin",unit:"A"});
  assert.notEqual((await begin()).status,"READY");
  const recovery=ready(await api.recover({operationId}));
  assert.notEqual((await api.recover({operationId,digest:recovery.digest})).status,"READY");
  assert.notEqual((await begin()).status,"READY");
  status="READY";
  ready(await api.recover({operationId,digest:recovery.digest}));
  ready(await begin());
});
test("Обязательную прикладную политику нельзя снять через YAML или другой клиент",async t=>{
  const {mkdirSync}=await import("node:fs");
  for(const existing of [true,false]) {
    const policy={review:{plan:{required:true,actions:["implement"],sources:["user"]}}};
    const {api,root}=fixture(t,{policy,project:"demo"});
    const path=join(root,".planstage/core.yaml");
    const reset=()=>writeFileSync(path,"version: 3\nproject: demo\n");
    if(existing) {mkdirSync(join(root,".planstage"));reset();}
    await execute(api,create);
    const untrusted=createPlanStageCore({root});
    const action={action:"finish",unit:"A",id:"timer"};
    assert.notEqual((await untrusted.preview(action)).status,"READY");
    reset();
    assert.notEqual((await untrusted.preview(action)).status,"READY");
    await execute(api,{action:"review"});
    await execute(api,action);
  }
});

test("Одинаковые проект и ID не переносят просмотр между корнями",async t=>{
  const {api}=fixture(t,{project:"demo"});
  const other=fixture(t,{project:"demo"});
  const input={...create,operationId:"create-1"};
  const a=ready(await api.preview(input));
  const b=ready(await other.api.preview(input));
  assert.notEqual(a.digest,b.digest);
  assert.notEqual((await other.api.apply({...input,digest:a.digest})).status,"READY");
});
test("Повтор и продолжение проверяют право чтения, отказ источника и истечение удостоверения",async t=>{
  let denied=false;
  const {createExtensions}=await import("../../dist/index.js");
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",capabilities:["beforeStage"],
    version:"1",apiVersion:1,invoke:()=>({status:"UNKNOWN"})}],
    hooks:[{id:"one",module:"hook",event:"beforeStage",mode:"required",executor:"auto"}]});
  const observe=()=>denied?{status:"BLOCKED",reasons:[{code:"ACCESS_REVOKED",message:"Отозвано"}]}:{};
  const {api}=fixture(t,{extensions,observe,resolveOutcome:()=>({status:"READY",reasons:[]})});
  const created=await execute(api,create);
  const input={action:"begin",id:"timer",unit:"A"};
  const {digest,operationId}=ready(await api.preview(input));
  assert.equal((await api.apply({...input,digest,operationId})).status,"UNKNOWN");
  const view=ready(await api.recover({operationId}));
  denied=true;
  assert.notEqual((await api.recover({operationId,digest:view.digest})).status,"READY");
  assert.notEqual((await api.recover({operationId:created.operationId})).status,"READY");
  assert.notEqual((await api.apply({...create,digest:created.digest,operationId:created.operationId})).status,"READY");
  denied=false;
  ready(await api.recover({operationId,digest:view.digest}));
  const clock=Date.now();
  const expiring=fixture(t,{actor:{id:"alice",expiresAt:new Date(clock+60000).toISOString()}});
  const saved=await execute(expiring.api,create);
  const original=globalThis.Date;
  try {
    globalThis.Date=class extends original {constructor(...args) {super(...(args.length?args:[clock+120000]));}};
    assert.notEqual((await expiring.api.recover({operationId:saved.operationId})).status,"READY");
  } finally {globalThis.Date=original;}
});

test("После внешнего ожидания проверяем текущие права. При восстановлении учитываем владельца",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  let denied=false;
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",capabilities:["beforeStage"],
    version:"1",apiVersion:1,invoke:()=>{denied=true;return {status:"READY"}}}],
    hooks:[{id:"one",module:"hook",event:"beforeStage",mode:"required",executor:"auto"}]});
  const observe=()=>denied?{status:"BLOCKED",reasons:[{code:"ACCESS_REVOKED",message:"Отозвано"}]}:{};
  const policy={coordination:{mode:"single-owner",identity:"local"}};
  const {api,root}=fixture(t,{policy,actor:{id:"alice"},extensions,observe});
  await execute(api,create);
  const input={action:"begin",id:"timer",unit:"A"};
  const {digest,operationId}=ready(await api.preview(input));
  assert.notEqual((await api.apply({...input,digest,operationId})).status,"READY");
  denied=false;
  const recovery=ready(await api.recover({operationId}));
  ready(await api.recover({operationId,digest:recovery.digest}));
  assert.equal(ready(await api.read({id:"timer",action:"status"})).plan.units[0].progress,"in_progress");
  assert.notEqual((await createPlanStageCore({root,actor:{id:"alice"},policy}).preview({...input,action:"finish"})).status,"READY");
});

test("Обновление времени наблюдения Git оставляет просмотр действующим. Новое содержимое меняет решение",async t=>{
  const {coreDecision}=await import("../../dist/index.js");
  let attempt=0,output="tree-1";
  const policy={delivery:{strategy:"plan",provider:"git",target:"main",maxAgeMs:3600000}};
  const {api}=fixture(t,{policy,observe:({plan})=>({deliveries:[{
    id:"delivery",project:plan.project,plan:plan.id,source:"git",units:["A","plan"],author:"alice",
    target:"main",input:"change",output,authorized:true,integrated:true,complete:true,preserved:true,revoked:false,
    revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),
    observedAt:new Date(Date.now()-1000-(++attempt)).toISOString()}]})});
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  const input={id:"timer",action:"complete"};
  const view=ready(await api.preview(input));
  output="tree-2";
  assert.notEqual((await api.apply({...input,operationId:view.operationId,digest:view.digest})).status,"READY");
  await execute(api,input);
});

test("Контекст этапа раскрывает связанные задачи. Краткий сохраняет границы и условия остановки",async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[...create.units,{id:"C",title:"Скрыть таймер",parent:"A",paths:["timer.ts"],priority:5},
    {id:"D",title:"Текст",parent:"A"}],checks:[{id:"D1",type:"unit",unit:"D"}],documents:{design:"Описание"}});
  const read=async mode=>ready(await api.read({action:"context",mode,unit:"C",id:"timer"}));
  assert.equal(ready(await api.read({action:"next",id:"timer"})).next.id,"C");
  const short=await read("minimal");
  assert.deepEqual(short.boundaries.paths,["timer.ts"]);
  assert.ok(short.stopWhen.includes("STALE_PREVIEW"));
  assert.equal(short.authority.actor,"local");
  assert.equal(short.plan,undefined);
  assert.deepEqual((await read("focused")).checks,[]);
  const stage=await read("stage");
  assert.deepEqual(stage.related.map(u=>u.id),["A","C","D"]);
  assert.equal(stage.checks[0].id,"D1");
  assert.equal((await read("adaptive")).scope,"stage");
  assert.equal((await read("full")).plan.documents.design,"Описание");
});
test("При назначении доверенный источник разрешает личность получателя, клиент передаёт только ID",async t=>{
  const policy={coordination:{mode:"coordinator",coordinators:["chief"],identity:"github",server:"github.test",registry:"local"}};
  const user=id=>({id,source:"github",project:"demo",server:"github.test",authorized:true});
  const opts={project:"demo",actor:user("chief"),policy};
  const {api,root}=fixture(t,opts);
  await execute(api,create);
  const input={id:"timer",action:"assign",unit:"A",assignee:user("bob")};
  assert.notEqual((await api.preview(input)).status,"READY");
  const trusted=createPlanStageCore({...opts,root,resolveAssignee:({id})=>user(id)});
  await execute(trusted,{...input,assignee:{id:"bob"}});
});

test("Отзыв read закрывает каталог, план, историю, протокол и повтор даже в новом сеансе",async t=>{
  let read=true;
  const observe=()=>({permissions:{read}});
  const {root,api}=fixture(t,{observe});
  const title="Закрытая сессия";
  const created=await execute(api,{...create,title});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  await execute(api,{action:"complete"});
  read=false;
  for(const client of [api,createPlanStageCore({root,observe})]) {
    for(const action of ["list","explore","catalog","status","history","context","receipt","recover"]) {
      const result=action==="recover"?await client.recover({operationId:created.operationId}):await client.read({action,id:"timer"});
      assert.ok(!JSON.stringify(result).includes(title),action);
      assert.equal(result.status,"BLOCKED",action);
    }
  }
  read=null;
  assert.equal((await api.read()).status,"UNKNOWN");
  read=true;
  assert.equal(ready(await api.read()).plans[0].title,title);
});

test("Каталог исключает закрытый план до поиска, отзыв назначения скрывает контекст",async t=>{
  let hide=false;
  const {api}=fixture(t,{observe:({plan})=>({permissions:{read:!hide||plan.id!=="timer",readAssignment:!hide}})});
  await execute(api,create);
  await execute(api,{...create,id:"other",title:"Открыто"});
  hide=true;
  assert.deepEqual(ready(await api.read()).plans.map(p=>p.id),["other"]);
  assert.equal((await api.read({id:"other",action:"context"})).status,"BLOCKED");
});

test("Подтверждение установки и отключения связано с исполнителем и правом инструмента",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  const extensions=createExtensions({modules:[{id:"report",kind:"report",capabilities:["inspect"],
    version:"1",apiVersion:1,invoke:()=>({status:"READY"})}]});
  let id="alice",allow=true;
  const {api,root}=fixture(t,{extensions,identify:()=>({id}),observe:()=>({permissions:{installClient:allow,manageExtension:allow}})});
  for(const request of [{tool:"clients",mode:"preview",clients:["codex"]},{tool:"extensions",mode:"disable",id:"report"}]) {
    const {digest,operationId}=ready(await api.tools(request));
    const input={...request,mode:request.tool==="clients"?"apply":"disable",digest,operationId};
    id="bob";
    assert.notEqual((await api.tools(input)).status,"READY");
    id="alice"; allow=false;
    assert.notEqual((await api.tools(input)).status,"READY");
    assert.equal(extensions.inspect("report").enabled,true);
    if(request.tool==="clients") assert.ok(!readdirSync(root).includes(".agents"));
    allow=true;
    ready(await api.tools(input));
  }
  assert.equal(extensions.inspect("report").enabled,false);
});

test("Обязательные события защищают черновик, прямое завершение и повтор начала",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  let denied="beforeCreate";
  const calls=[];
  const events=["beforeCreate","beforeStage","afterStage"];
  const extensions=createExtensions({modules:[{id:"gate",kind:"integration",version:"1",apiVersion:1,
    capabilities:events,invoke(event){calls.push(event);return {status:denied===event?"BLOCKED":"READY"};}}],
    hooks:events.map(event=>({id:event,module:"gate",mode:"required",executor:"auto",event}))});
  const {api}=fixture(t,{extensions});
  const deniedApply=async input=>{
    const {digest,operationId}=ready(await api.preview(input));
    assert.equal((await api.apply({...input,digest,operationId})).status,"BLOCKED");
  };
  await deniedApply({...create,action:"propose"});
  assert.equal(ready(await api.read()).plans.length,0);
  denied="beforeStage";
  await execute(api,{...create,action:"propose"});
  await execute(api,{action:"activate"});
  await deniedApply({action:"finish",unit:"A",id:"timer"});
  assert.equal(ready(await api.read({action:"status",id:"timer"})).plan.units[0].progress,"pending");
  denied=null;
  await execute(api,{action:"begin",unit:"A"});
  await execute(api,{action:"begin",unit:"A"});
  await execute(api,{action:"finish",unit:"A"});
  assert.deepEqual(calls,["beforeCreate","beforeCreate","beforeStage","beforeStage","afterStage"]);
});

test("Общий ключ миграции и плана, повтор переноса после новой работы",async t=>{
  const {fixture:legacy}=await import("./accept-fixture.mjs");
  const {root}=legacy(t);
  const api=createPlanStageCore({root,migration:{exclusive:true}});
  const {digest}=ready(await api.migration.preview());
  const request={operationId:"one-migration",digest};
  const first=ready(await api.migration.apply(request));
  const collision=await api.preview({...create,operationId:request.operationId});
  assert.equal(collision.reasons[0]?.code,"OPERATION_CONFLICT");
  await execute(api,create);
  assert.deepEqual(await api.migration.apply(request),first);
  assert.notEqual((await api.migration.rollback(request)).status,"READY");
});

test("Истечение просмотра запрещает первую запись, но сохраняет прочитанный исход",async t=>{
  const {api}=fixture(t);
  const created=await execute(api,create);
  const change={id:"timer",action:"begin",unit:"A"};
  const preview=ready(await api.preview(change));
  const DateClass=globalThis.Date;
  const future=Date.now()+3600_000;
  try {
    globalThis.Date=class extends DateClass {
      constructor(...args){super(...(args.length?args:[future]));}
      static now(){return future;}
    };
    assert.notEqual((await api.apply({...change,digest:preview.digest,operationId:preview.operationId})).status,"READY");
    assert.ok(Date.parse(preview.expiresAt)<future);
    assert.deepEqual(await api.apply({...create,digest:created.digest,operationId:created.operationId}),created);
  } finally {globalThis.Date=DateClass;}
});

test("Оценка сверяет конкретный переход, выбор и контекст используют права begin",async t=>{
  let revoke=false;
  const {api}=fixture(t,{observe:({action})=>({permissions:{implement:action!=="begin"||!revoke}})});
  await execute(api,{...create,units:[create.units[0],{...create.units[1],parent:"A"}]});
  for(const [operation,unit,params] of [["finish","A"],["activate"],["restore"],["reopen",undefined,{reason:"Тест"}],
      ["resume","A",{reason:"Тест"}],["retire","A",{reason:"Тест"}]]) {
    const verdict=await api.read({id:"timer",action:"evaluate",operation,unit,params});
    const preview=await api.preview({id:"timer",action:operation,unit,...params});
    assert.equal(verdict.status,preview.status,operation);
    assert.deepEqual(verdict.reasons,preview.reasons);
    assert.notEqual(verdict.status,"READY");
  }
  const status=ready(await api.read({id:"timer",action:"status"}));
  assert.equal(status.eligible[0].decisions.finish.reasons[0].code,"CHILDREN_PENDING");
  revoke=true;
  assert.equal((await api.read({action:"status",id:"timer"})).next,null);
  for(const action of ["next","context"]) assert.notEqual((await api.read({action,id:"timer",unit:"A"})).status,"READY");
  const {operations}=ready(await api.read({action:"catalog"}));
  for(const id of ["finish","doctor","recover","clients","workspace","compare"]) assert.ok(operations.find(o=>o.id===id),id);
});

test("Правка паспорта и порядка видна рецензенту",async t=>{
  const {api}=fixture(t);
  await execute(api,create);
  const current=async()=>ready(await api.read({action:"status",id:"timer"})).revisions.intent;
  const initial=await current();
  await execute(api,{action:"finish",unit:"A"});
  assert.equal(await current(),initial);
  await execute(api,{action:"layout",layout:"directory"});
  assert.equal(await current(),initial);
  for(const [field,value] of Object.entries({title:"Новый заголовок",schema:"standard",type:"bugfix",
    workflow:"guided",sync:"manual",noDeltaReason:"Правила прежние",units:[...create.units].reverse()})) {
    const previous=await current();
    await execute(api,{action:"revise",reason:"Уточнение",change:{[field]:value}});
    const {baseRevision,targetRevision,changed,added,removed}=ready(await api.read({action:"compare",id:"timer"}));
    assert.equal(baseRevision,previous);
    assert.notEqual(baseRevision,targetRevision);
    assert.ok(changed.length,field);
    assert.deepEqual(added,[]);
    assert.deepEqual(removed,[]);
    if(field==="units") assert.deepEqual(changed.map(r=>[r.id,r.beforeIndex,r.afterIndex]),[["A",0,1],["B",1,0]]);
    else assert.deepEqual(changed.map(r=>[r.id,r.after.value]),[[field,value]]);
  }
});

test("Вставка сохраняет порядок общих задач, сортировка путей не меняет замысел",async t=>{
  const {api}=fixture(t);
  const units=[{...create.units[0],paths:["b","a"]},create.units[1]];
  const first=await execute(api,{...create,units});
  const baseRevision=first.plan.history.at(-1).revision;
  units[0].paths.reverse();
  await execute(api,{action:"revise",reason:"Сортировка",change:{units}});
  const same=ready(await api.read({action:"compare",id:"timer",baseRevision}));
  assert.equal(same.targetRevision,baseRevision);
  assert.deepEqual(same.changed,[]);
  units.unshift({title:"Подготовка",id:"C"});
  await execute(api,{action:"revise",reason:"Подготовка",change:{units}});
  const result=ready(await api.read({action:"compare",id:"timer"}));
  assert.equal(result.baseRevision,baseRevision);
  assert.deepEqual(result.added.map(r=>r.id),["C"]);
  assert.deepEqual(result.changed,[]);
  assert.deepEqual(result.removed,[]);
});

test("Флаг retired не скрывает обязательную проверку и требование при смене заголовка",async t=>{
  const {api}=fixture(t);
  await execute(api,create);
  const checks=[{id:"C",type:"unit",required:true,retired:true}];
  await execute(api,{action:"revise",reason:"Уточнение",change:{title:"Сессия 2",checks}});
  const selection=ready(await api.read({action:"checks",id:"timer"}));
  assert.deepEqual(selection.selected.map(r=>[r.id,r.required]),[["C",true]]);
  const diff=ready(await api.read({action:"compare",id:"timer"}));
  assert.deepEqual(diff.changed.map(r=>r.id),["title"]);
  assert.deepEqual(diff.added.map(r=>[r.kind,r.id]),[["checks","C"]]);
  const requirements=[{id:"D",source:"off",area:"timer",rule:"R",operation:"MODIFIED",base:"a",proposed:"b",
    reason:"Смена",units:["A"],checks:["C"],retired:true}];
  await execute(api,{action:"revise",reason:"Связь",change:{checks:[{id:"C",type:"unit",required:true}],requirements}});
  const linked=ready(await api.read({action:"compare",id:"timer"}));
  assert.deepEqual(linked.added.map(r=>[r.kind,r.id]),[["requirements","D"]]);
  assert.deepEqual(linked.changed.map(r=>[r.kind,r.id]),[["checks","C"]]);
});

test("Разбиение и объединение соседней задачи не переставляют неизменную D",async t=>{
  const {api}=fixture(t);
  const units=(...ids)=>ids.map(id=>({id,title:id}));
  const first=await execute(api,{...create,units:units("T","D")});
  const baseRevision=first.plan.history.at(-1).revision;
  for(const transform of [
    {kind:"split",from:["T"],to:["A","B"],mapping:{T:["A","B"]}},
    {kind:"merge",from:["A","B"],to:["S"],mapping:{A:["S"],B:["S"]}}
  ]) {
    await execute(api,{action:"revise",reason:"Структура",change:{units:units(...transform.to,"D"),transform}});
    const diff=ready(await api.read({action:"compare",id:"timer",baseRevision}));
    assert.deepEqual(diff.changed,[]);
    assert.deepEqual(diff.added.map(r=>r.id),transform.to);
    assert.deepEqual(diff.removed.map(r=>r.id),["T"]);
  }
});

test("Повреждённая запись мешает выбрать только недоступный снимок",async t=>{
  const {api,root}=fixture(t);
  const first=await execute(api,create);
  const second=await execute(api,{action:"revise",reason:"Уточнение",change:{title:"Сессия 2"}});
  const last=await execute(api,{action:"revise",reason:"Уточнение",change:{title:"Сессия 3"}});
  const revision=result=>result.plan.history.at(-1).revision;
  const compare=params=>api.read({action:"compare",id:"timer",...params});
  const folder=join(root,".planstage/local-v5/operations");
  for(const name of readdirSync(folder)) {
    const file=join(folder,name);
    const entry=JSON.parse(readFileSync(file,"utf8"));
    if(entry.operationId!==second.operationId) continue;
    for(const broken of ["{",JSON.stringify({...entry,checksum:"0".repeat(64)})]) {
      writeFileSync(file,broken);
      for(const params of [{baseRevision:revision(second)},{baseKind:"previous"}]) {
        const result=await compare(params);
        assert.equal(result.status,"UNKNOWN");
        assert.equal(result.reasons[0].code,"REVISION_UNAVAILABLE");
      }
      assert.deepEqual(ready(await compare({baseRevision:revision(last)})).changed,[]);
      assert.deepEqual(ready(await compare({baseRevision:revision(first)})).changed.map(r=>r.id),["title"]);
    }
    return;
  }
  assert.fail("Нет записи второй редакции");
});

test("Сравнение отличает принятие от отклонённого ревью и пропуска в журнале",async t=>{
  const {api,root}=fixture(t);
  const compare=params=>api.read({action:"compare",id:"timer",...params});
  const unavailable=async params=>{
    const result=await compare(params);
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.reasons[0].code,"REVISION_UNAVAILABLE");
  };
  await execute(api,create);
  await unavailable({});
  await execute(api,{action:"review",decision:"approved"});
  await unavailable({baseKind:"accepted"});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  const {receipt}=await execute(api,{action:"complete"});
  await execute(api,{action:"reopen",reason:"Уточнение"});
  const review=await execute(api,{action:"review",decision:"rejected"});
  const reviewed=review.plan.history.at(-1).revision;
  await execute(api,{action:"revise",reason:"Правка",change:{title:"Сессия 2"}});
  for(const [baseKind,baseRevision,ids] of [["accepted",receipt.revision,["generation","title"]],["reviewed",reviewed,["title"]]]) {
    const result=ready(await compare({baseKind}));
    assert.equal(result.baseKind,baseKind);
    assert.equal(result.baseRevision,baseRevision);
    assert.deepEqual(result.changed.map(r=>r.id).sort(),ids);
  }
  const past=ready(await compare({baseKind:"previous",targetRevision:reviewed}));
  assert.equal(past.baseRevision,receipt.revision);
  assert.deepEqual(past.changed.map(r=>r.id),["generation"]);
  await unavailable({targetRevision:"unknown"});
  await unavailable({baseKind:"reviewed",baseRevision:""});
  await unavailable({baseKind:"previous",targetRevision:null});
  const path=join(root,".planstage/receipts/timer/1.json");
  const proof=readFileSync(path,"utf8");
  writeFileSync(path,proof.replace(receipt.revision,reviewed));
  await unavailable({baseKind:"accepted"});
  writeFileSync(path,proof);
  rmSync(join(root,".planstage/local-v5"),{recursive:true});
  for(const baseKind of ["previous","accepted","reviewed"]) await unavailable({baseKind});
  await unavailable({baseRevision:receipt.revision});
});

test("Сравнение с принятой редакцией видит снятую задачу после перезапуска",async t=>{
  const {api,root}=fixture(t);
  await execute(api,create);
  await execute(api,{action:"review",reason:"Принято"});
  const baseRevision=ready(await api.read({action:"status",id:"timer"})).revisions.intent;
  await execute(api,{action:"retire",unit:"B",reason:"Отказ от окна"});
  const other=createPlanStageCore({root});
  const result=ready(await other.read({action:"compare",id:"timer",baseRevision}));
  assert.deepEqual(result.removed.map(item=>item.id),["B"]);
  assert.notEqual(result.baseRevision,result.targetRevision);
  assert.notEqual((await other.read({action:"compare",id:"timer",baseRevision:"unknown"})).status,"READY");
});

test("Обновление независимого отчёта сохраняет чтение, отказ обязательной связи защищает действие",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  const engine=version=>createExtensions({modules:[{id:"report",kind:"report",version,apiVersion:1,
    capabilities:["summarize"],invoke:()=>({status:"READY"})}]});
  const {root,api}=fixture(t,{extensions:engine("1")});
  await execute(api,create);
  assert.equal(ready(await createPlanStageCore({root,extensions:engine("2")}).read()).plans.length,1);
});

test("18 видов расширений проверяют свой предмет в прикладном запросе и могут остановить операцию",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  const capabilities={schema:"validate",workflow:"readiness",template:"render",requirements:"compare",
    identity:"identify",coordination:"authorize",registry:"snapshot",delivery:"inspect",evidence:"verify",
    analyzer:"analyze",checks:"select",review:"assess",acceptance:"assess",storage:"snapshot",
    integration:"preview",agent:"context",report:"summarize",ui:"view"};
  for(const [kind,capability] of Object.entries(capabilities)) {
    let calls=0;
    const mod={id:"trusted",kind,apiVersion:1,version:"1",capabilities:[capability],
      invoke(method,input){calls++;return {status:method===capability && input.plan.id==="timer"?"BLOCKED":"UNKNOWN"};}};
    assert.throws(()=>createExtensions({modules:[{...mod,apiVersion:2}]}));
    const extensions=createExtensions({modules:[mod],bindings:[{id:"trusted",action:"create",capability}]});
    const {api}=fixture(t,{extensions});
    const result=await api.preview(create);
    assert.equal(result.status,"BLOCKED",kind);
    assert.equal(calls,1,kind);
    const before=extensions.disable("trusted");
    extensions.disable("trusted",before.digest);
    assert.equal((await api.preview(create)).status,"UNKNOWN");
    assert.equal((await api.read()).status,"READY");
  }
});

test("Desktop сверяет этап, рабочую копию, покой чата и отзыв до отправки", async t=>{
  let id="alice",state="idle",calls=0;
  const policy={coordination:{mode:"single-owner",identity:"local"}};
  const desktop={probe:()=>({canOpen:true,canDiscuss:true,canImplement:true,canPlan:false,profileHash:"profile"}),
    read:thread=>({id:thread,cwd:root,status:{type:state}}),confirmIntent:()=>true,
    enqueue:()=>{calls++;return {queueId:"one"};},lookup:()=>({status:"READY",queueId:"one"})};
  const identify=()=>({id});
  let hidden=false;
  const observe=({plan})=>({permissions:{read:!hidden||plan.id!=="timer"}});
  const {root,api}=fixture(t,{policy,identify,desktop,observe});
  await execute(api,create);
  const scope={tool:"desktop",mode:"preview",id:"timer",unit:"A",thread:"bound",intent:"execute"};
  const view=ready(await api.tools(scope));
  assert.equal(view.decision.coordination.claimRequired,false);
  assert.equal(view.capabilities.plan.available,false);
  const request={...scope,mode:"apply",operationId:view.operationId,digest:view.digest};
  id="bob";
  assert.notEqual((await api.tools(request)).status,"READY");
  id="alice";state="notLoaded";
  assert.notEqual((await api.tools(request)).status,"READY");
  assert.equal(calls,0);
  state="idle";
  ready(await api.tools(request));
  ready(await createPlanStageCore({root,policy,identify,desktop,observe}).tools(request));
  hidden=true;
  for(const reply of [await api.tools(request),await api.recover({operationId:view.operationId})]) {
    assert.equal(reply.status,"BLOCKED");
    assert.ok(!JSON.stringify(reply).includes("60 секунд"));
  }
  assert.equal(calls,1);
});

test("Один снимок Git для каталога и новая проверка при повторном чтении",async t=>{
  const {root,api}=fixture(t);
  execFileSync("git",["init","-q"],{cwd:root});
  const proc=(await import("node:child_process")).default;
  const {syncBuiltinESMExports}=await import("node:module");
  const original=proc.spawnSync;
  let calls=0;
  try {
    proc.spawnSync=(file,args,opts)=>{
      if(file==="git" && args[0]==="rev-parse") calls++;
      return original(file,args,opts);
    };
    syncBuiltinESMExports();
    ready(await api.read());
    assert.equal(calls,1);
    ready(await api.read());
    assert.equal(calls,2);
  } finally {proc.spawnSync=original;syncBuiltinESMExports();}
});

test("Запрет конкретного действия и закрытый ответ источника действуют на оценку и просмотр",async t=>{
  let mode="allow";
  const {api}=fixture(t,{observe:({action})=>action!=="begin"||mode==="allow"?{}:mode==="deny"?
    {permissions:{begin:false,implement:true}}:{status:"BLOCKED",privateNote:"скрытая причина"}});
  await execute(api,create);
  const input={id:"timer",action:"begin",unit:"A"};
  const {operationId,digest}=ready(await api.preview(input));
  for(mode of ["deny","blocked"]) {
    for(const result of [await api.preview(input),await api.read({...input,action:"evaluate",operation:"begin"}),
      await api.apply({...input,operationId,digest})]) {
      assert.equal(result.status,"BLOCKED");
      assert.ok(!JSON.stringify(result).includes("скрытая причина"));
    }
  }
  mode="allow";
  ready(await api.apply({...input,operationId,digest}));
});

test("Установщик принимает срок из просмотра вместе с подтверждением",async t=>{
  const {api}=fixture(t);
  const request={tool:"clients",mode:"preview",clients:["codex"]};
  const {operationId,digest,expiresAt}=ready(await api.tools(request));
  ready(await api.tools({...request,mode:"apply",operationId,digest,expiresAt}));
});

test("Ревью. Диагностика и каталог скрывают незавершённую операцию другого участника и закрытого плана",async t=>{
  let hidden=false,person="alice";
  const {createExtensions}=await import("../../dist/index.js");
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",capabilities:["beforeStage"],
    version:"1",apiVersion:1,invoke:()=>({status:"UNKNOWN"})}],
    hooks:[{id:"one",module:"hook",event:"beforeStage",mode:"required",executor:"auto"}]});
  const {api}=fixture(t,{extensions,identify:()=>({id:person}),observe:({plan})=>({permissions:{read:!hidden||plan.id!=="timer"}})});
  await execute(api,create);
  const input={id:"timer",action:"begin",unit:"A",operationId:"private-operation"};
  const {digest}=ready(await api.preview(input));
  assert.equal((await api.apply({...input,digest})).status,"UNKNOWN");
  for(const action of ["list","explore","doctor"]) {
    person="alice";hidden=false;
    assert.deepEqual((await api.read({action})).pending,[input.operationId]);
    hidden=true;
    assert.ok(!JSON.stringify(await api.read({action})).includes(input.operationId));
    person="bob";hidden=false;
    assert.ok(!JSON.stringify(await api.read({action})).includes(input.operationId));
  }
});

test("Общий реестр сверяет потерянный ответ по исходному запросу без повторного apply",async t=>{
  const policy={coordination:{mode:"self",registry:"shared",identity:"local"}};
  const actor={id:"alice"};
  let saved,calls=0,lookups=0;
  const registry={
    read:()=>({status:"READY",registry:{version:saved?1:0,entries:[],complete:true}}),
    apply:request=>{saved=structuredClone(request);calls++;throw Error("lost");},
    lookup:request=>{
      lookups++;
      assert.deepEqual(JSON.parse(JSON.stringify(request)),JSON.parse(JSON.stringify(saved)));
      return {status:"READY",operationId:request.operationId,registryVersion:1};
    }
  };
  const {root,api}=fixture(t,{policy,actor,registry});
  await execute(api,create);
  const input={action:"claim",id:"timer",unit:"A"};
  const {operationId,digest}=ready(await api.preview(input));
  assert.equal((await api.apply({...input,operationId,digest})).status,"UNKNOWN");
  const other=createPlanStageCore({root,actor,policy,registry});
  const view=ready(await other.recover({operationId}));
  assert.equal(lookups,0);
  ready(await other.recover({operationId,digest:view.digest}));
  ready(await other.apply({...input,operationId,digest}));
  assert.deepEqual([calls,lookups],[1,1]);
});

function decisionClient(root,policy,id,invoke,options={}) {
  const capabilities=["afterApproval","afterAcceptance"];
  const extensions=createExtensions({modules:[{id:"report",kind:"report",version:"1",apiVersion:1,capabilities,invoke}],
    hooks:capabilities.map(event=>({id:event,module:"report",event,mode:"required",executor:"auto"}))});
  return createPlanStageCore({root,actor:{id},policy,extensions,...options});
}

test("Голос и решение",async t=>{
  const {root}=fixture(t);
  const policy={review:{rules:[{type:"code",subject:"plan",source:"user",quorum:2}]},
    acceptance:{mode:"combined",approvals:[{source:"user",quorum:2}]}};
  const calls={afterApproval:0,afterAcceptance:0};
  const client=id=>decisionClient(root,policy,id,event=>{calls[event]++;return {status:"READY"};});
  const alice=client("alice");
  await execute(alice,{...create,units:[create.units[0]]});
  await execute(alice,{action:"finish",unit:"A"});
  for(const [event,input] of [["afterApproval",{action:"review",id:"timer",type:"code"}],
    ["afterAcceptance",{action:"accept",id:"timer"}]]) {
    assert.ok((await execute(alice,input)).approval);
    const counts=[calls[event]];
    const bob=client("bob");
    const {operationId,digest}=ready(await bob.preview(input));
    assert.equal(calls[event],counts[0]);
    const request={...input,operationId,digest};
    ready(await bob.apply(request));
    counts.push(calls[event]);
    ready(await client("bob").apply(request));
    counts.push(calls[event]);
    assert.deepEqual(counts,[0,1,1]);
    await execute(bob,input);
    assert.equal(calls[event],1);
    await execute(bob,{...input,decision:"rejected"});
    assert.equal(calls[event],1);
    assert.notEqual((await bob.preview({id:"timer",action:"complete"})).status,"READY");
    await execute(bob,input);
    assert.equal(calls[event],2);
  }
  ready(await alice.preview({action:"complete",id:"timer"}));
});

test("Локальная приёмка не подменяет внешнее решение и отчёт агента",async t=>{
  for(const mode of ["none","agent","external"]) {
    const {root}=fixture(t);
    const calls=[];
    let proof;
    const api=decisionClient(root,{acceptance:{mode}},"alice",(event,ctx)=>{
      calls.push(ctx.operationId);return {status:"READY"};
    },{observe:({plan,policy})=>proof?{acceptances:[{id:"server",subject:"plan",source:mode,
      revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),
      authorized:true,decision:"approved",...proof}]}:{}});
    await execute(api,{...create,units:[create.units[0]]});
    await execute(api,{action:"finish",unit:"A"});
    const input={id:"timer",action:"accept"};
    const missing=await api.preview(input);
    if(missing.status==="READY") await api.apply({...input,digest:missing.digest,operationId:missing.operationId});
    assert.equal(calls.length,0,mode);
    if(mode==="none") continue;
    assert.equal(missing.status,"UNKNOWN");
    proof={revoked:true,reportVerified:true};
    assert.equal((await api.preview(input)).status,"BLOCKED");
    proof={revoked:false,reportVerified:true};
    assert.equal((await execute(api,input)).approval,undefined);
    await execute(api,input);
    assert.equal(calls.length,1);
    proof.revoked=true;
    assert.equal((await api.preview(input)).status,"BLOCKED");
    assert.equal(calls.length,1);
  }
});

test("Обязательный обработчик после кворума сверяется по дочернему ID без повторного запуска",async t=>{
  const {root}=fixture(t);
  const policy={acceptance:{mode:"combined",approvals:[{source:"user",quorum:2}]}};
  const calls=[],queries=[];
  let proof;
  const client=id=>decisionClient(root,policy,id,(event,ctx)=>{
    calls.push(ctx.operationId);
    throw Error("Ответ потерян");
  },{resolveOutcome:(operationId,phase)=>{queries.push([operationId,phase]);return proof;}});
  const alice=client("alice");
  await execute(alice,{...create,units:[create.units[0]]});
  await execute(alice,{action:"finish",unit:"A"});
  const input={id:"timer",action:"accept"};
  await execute(alice,input);
  const bob=client("bob");
  const {operationId,digest,after}=ready(await bob.preview(input));
  const request={...input,operationId,digest};
  const interrupted=await bob.apply(request);
  assert.equal(interrupted.committed,true);
  assert.equal(interrupted.status,"UNKNOWN");
  assert.deepEqual(calls,[after[0].operationId]);
  const restarted=client("bob");
  const repeated=await restarted.apply(request);
  assert.equal(repeated.status,"UNKNOWN");
  assert.equal(repeated.committed,true);
  const close=()=>restarted.preview({id:"timer",action:"complete"});
  assert.equal((await close()).status,"UNKNOWN");
  const recovery=ready(await restarted.recover({operationId}));
  const recover=()=>restarted.recover({operationId,digest:recovery.digest});
  assert.equal((await recover()).status,"UNKNOWN");
  proof={operationId,status:"READY",reasons:[]};
  assert.equal((await recover()).status,"UNKNOWN");
  assert.equal((await close()).status,"UNKNOWN");
  proof.operationId=calls[0];
  ready(await recover());
  assert.deepEqual(queries,Array(3).fill([calls[0],"after"]));
  ready(await restarted.apply(request));
  ready(await close());
  assert.equal(calls.length,1);
});

test("Обязательные группы и необязательное ревью различают предмет и незакрытое замечание",async t=>{
  const {root}=fixture(t);
  const calls=[];
  const rules=["code","compliance","acceptance"].map(type=>({type,source:"user",subject:"plan"}));
  const api=decisionClient(root,{review:{groups:[{minimum:2,rules}]}},"alice",(event,ctx)=>{
    calls.push([ctx.subject.kind,ctx.subject.id]);return {status:"READY"};
  });
  await execute(api,create);
  await execute(api,{action:"review",type:"code"});
  const review={action:"review",subject:{kind:"stage",id:"A"}};
  await execute(api,{...review,remarks:[{id:"R",required:true}]});
  assert.deepEqual(calls,[]);
  await execute(api,{...review,remarks:[{id:"R",resolved:true,response:"Исправлено"}]});
  await execute(api,{action:"review",type:"compliance"});
  await execute(api,{action:"review",type:"acceptance"});
  assert.deepEqual(calls,[["stage","A"],["plan","timer"]]);
});

test("Поступивший внешний голос завершает смешанный кворум при следующем accept",async t=>{
  const {root}=fixture(t);
  const policy={acceptance:{mode:"combined",approvals:[{source:"user"},{source:"external"}]}};
  let calls=0,received=false;
  const api=decisionClient(root,policy,"alice",()=>{calls++;return {status:"READY"};},{
    observe:({plan})=>({acceptances:received?[{id:"remote",subject:"plan",source:"external",authorized:true,
      revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),
      decision:"approved"}]:[]})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  await execute(api,{action:"accept"});
  assert.equal(calls,0);
  received=true;
  ready(await api.read({action:"status",id:"timer"}));
  assert.equal(calls,0);
  await execute(api,{action:"accept"});
  await execute(api,{action:"accept"});
  assert.equal(calls,1);
});

test("Автоматическое решение и внешняя группа обходятся без локального голоса",async t=>{
  for(const mode of ["automatic","combined"]) {
    const {root}=fixture(t);
    const policy={acceptance:mode==="automatic"?{mode}:{mode,approvals:[{source:"external"}]}};
    let calls=0;
    const api=decisionClient(root,policy,"alice",()=>{calls++;return {status:"READY"};},{
      observe:({plan})=>({acceptances:[{id:"remote",subject:"plan",source:"external",authorized:true,
        revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),
        decision:"approved"}]})});
    await execute(api,{...create,units:[create.units[0]]});
    const input={id:"timer",action:"accept"};
    assert.equal((await api.preview(input)).status,"BLOCKED");
    await execute(api,{action:"finish",unit:"A"});
    assert.equal((await api.preview({...input,decision:"approved"})).status,"BLOCKED");
    for(let i=0;i<2;i++) assert.equal((await execute(api,input)).approval,undefined);
    assert.equal(calls,1);
  }
});

function observedVote({plan,policy},id,fields={}) {
  return {id,subject:"plan",source:"external",authorized:true,decision:"approved",
    generation:plan.generation,revision:coreDecision.decisionRevision(plan),
    policyDigest:coreDecision.decisionPolicyDigest(policy),...fields};
}

const voteTime="2026-12-16T10:00:00Z";
const futureVote="2026-12-16T10:00:00.001Z";

for(const key of ["reviews","acceptances"]) test("D04. Время голоса до подсчёта кворума · "+key,async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[create.units[0]]});
  const {plan}=await execute(api,{action:"finish",unit:"A"});
  const policy=key==="reviews"?{review:{plan:{required:true,sources:["external"]}}}:{acceptance:{mode:"external"}};
  const evaluate=(fields,now)=>coreDecision.decide({plan,policy,action:"complete",now,
    facts:{[key]:[observedVote({plan,policy},"bob",fields)]}});
  ready(evaluate({}));
  ready(evaluate({at:voteTime},voteTime));
  ready(evaluate({at:"2026-12-16T13:00:00.000001+03:00"},"2026-12-16T10:00:00.000001Z"));
  ready(evaluate({at:"2026-12-16T12:59:59+03:00"},voteTime));
  ready(evaluate({at:"2024-02-29T23:59:59-05:00"},voteTime));
  for(const [at,now] of [[futureVote,voteTime],["invalid",voteTime],[null,voteTime],[voteTime,"bad"],[voteTime],
    ["2026-02-29T12:00:00Z",voteTime],["0",voteTime],["2026-12-15",voteTime],
    ["2026-12-15T10:00:00",voteTime],[voteTime,"2026-12-17T10:00:00"],
    ["2026-12-16T10:00:00.000000001Z",voteTime]]) {
    const result=evaluate({at},now);
    assert.equal(result.status,"UNKNOWN",JSON.stringify({at,now,reasons:result.reasons}));
    assert.deepEqual(result.used.approvals,[]);
  }
  assert.equal(evaluate({at:futureVote,revoked:true},voteTime).status,"BLOCKED");
  for(const now of [undefined,"bad"]) {
    const result=evaluate({at:voteTime,expiresAt:futureVote},now);
    assert.equal(result.status,"UNKNOWN");
    assert.deepEqual(result.used.approvals,[]);
  }
});

test("D04. Из двух голосов приёмки один неподтверждённый не образует кворум",async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[create.units[0]]});
  const {plan}=await execute(api,{action:"finish",unit:"A"});
  const policy={acceptance:{mode:"combined",approvals:[{source:"external",quorum:2}]}};
  const vote=(id,fields)=>observedVote({plan,policy},id,{at:voteTime,...fields});
  const evaluate=fields=>coreDecision.decide({plan,policy,action:"complete",now:voteTime,
    facts:{acceptances:[vote("alice"),vote("bob",fields)]}});
  assert.equal(ready(evaluate({})).used.approvals.length,2);
  for(const [fields,status] of [[{at:futureVote},"UNKNOWN"],[{authorized:undefined},"UNKNOWN"],[{decision:"rejected"},"BLOCKED"]]) {
    const result=evaluate(fields);
    assert.equal(result.status,status);
    assert.deepEqual(result.used.approvals,[]);
  }
});

test("D04. Упорядоченные будущие голоса не разрешают закрытие и не подтверждают протокол",async t=>{
  const policy={review:{rules:[{source:"user",subject:"plan",type:"code",after:"bob"}]}};
  let times=["2099-01-02T00:00:00Z","2099-01-03T00:00:00Z"];
  const {api,root}=fixture(t,{policy,observe:ctx=>({reviews:["bob","alice"].map((id,i)=>
    observedVote(ctx,id,{source:"user",type:"code",at:times[i]}))})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const input={action:"complete",id:"timer"};
  assert.equal((await api.preview(input)).status,"UNKNOWN");
  assert.throws(()=>readFileSync(join(root,".planstage/receipts/timer/1.json")),{code:"ENOENT"});
  times=["2025-01-02T00:00:00.000001Z","2025-01-02T00:00:00.000002Z"];
  const {plan,receipt}=await execute(api,input);
  const verify=now=>coreDecision.verifyClosure({plan,policy,now,...reseal(receipt)});
  ready(verify(times[1]));
  assert.equal(verify(times[0]).status,"BLOCKED");
  assert.deepEqual(ready(await api.read({action:"receipt",id:"timer"})).receipt,receipt);
});

test("D04. Клиент GitLab сохраняет различие между отсутствующей и неверной датой ревью изменения",async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[create.units[0]]});
  const {plan}=await execute(api,{action:"finish",unit:"A"});
  const subject={kind:"change",id:"m1"}, server="demo.invalid";
  const policy={delivery:{strategy:"plan",provider:"gitlab",target:"main",server},
    review:{rules:[{type:"code",subject,source:"gitlab"}]}};
  const row=observedVote({plan,policy},"bob",{project:plan.project,plan:plan.id,source:"gitlab",
    server,revoked:false,input:"src",output:"dest",target:"main"});
  const clients=coreDecision.registerDecisionClients({gitlab:{project:plan.project,server,
    deliveries:()=>[{...row,id:"m1",units:["A","plan"],author:"alice",authorVerified:true,complete:true,
      integrated:true,preserved:true,observedAt:voteTime}],
    reviews:()=>({complete:true,records:[{...row,subject,type:"code"}]})}});
  const evaluate=async()=>{
    const {facts}=ready(await clients.observe({plan,policy,now:voteTime}));
    return coreDecision.decide({plan,policy,action:"complete",now:voteTime,facts});
  };
  ready(await evaluate());
  row.at=voteTime;
  ready(await evaluate());
  for(const at of [futureVote,"invalid",null,{}]) {
    row.at=at;
    assert.equal((await evaluate()).status,"UNKNOWN",JSON.stringify(at));
  }
});

test("B02. Перестановка внешних голосов не меняет основание кворума",async t=>{
  const {root}=fixture(t);
  let ids=[],calls=0;
  const api=decisionClient(root,{acceptance:{mode:"external"}},"alice",()=>{calls++;return {status:"READY"};},
    {observe:ctx=>({acceptances:ids.map(id=>observedVote(ctx,id))})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  for(ids of [["a","b"],["b","a"],["a","b"]]) await execute(api,{action:"accept"});
  assert.equal(calls,1);
});

test("B02. Сверка первого обработчика продолжает только не начатые шаги с проверкой прав",async t=>{
  const {root}=fixture(t);
  const calls=[],queries=[];
  let allow=true,revoke=true;
  const client=()=>createPlanStageCore({root,policy:{acceptance:{mode:"manual"}},
    observe:()=>({permissions:{accept:allow}}),
    resolveOutcome(operationId){
      queries.push(operationId);
      if(revoke) allow=false;
      return operationId===calls[0]?{status:"READY",operationId}:undefined;
    },
    extensions:createExtensions({modules:[{id:"report",kind:"report",version:"1",apiVersion:1,
      capabilities:["afterAcceptance"],invoke(event,ctx){
        calls.push(ctx.operationId);
        if(calls.length===1) throw Error("Ответ потерян");
        return {status:"READY"};
      }}],hooks:["first","second"].map((id,i)=>({id,module:"report",mode:"required",executor:"auto",
        event:"afterAcceptance",dependencies:i?["first"]:[]}))})});
  const api=client();
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const input={id:"timer",action:"accept"};
  const {operationId,digest,after}=ready(await api.preview(input));
  const request={...input,operationId,digest};
  assert.equal((await api.apply(request)).status,"UNKNOWN");
  assert.deepEqual(calls,[after[0].operationId]);
  const recover=async()=>{
    const restarted=client();
    const view=ready(await restarted.recover({operationId}));
    return restarted.recover({operationId,digest:view.digest});
  };
  assert.notEqual((await recover()).status,"READY");
  assert.deepEqual(calls,[after[0].operationId]);
  assert.deepEqual(queries,calls);
  allow=true;
  revoke=false;
  ready(await recover());
  ready(await client().apply(request));
  assert.deepEqual(calls,after.map(row=>row.operationId));
  assert.deepEqual(queries,[calls[0]]);
  ready(await client().preview({id:"timer",action:"complete"}));
});

test("B02. Альтернатива B не выдаёт одобрение A с обязательным замечанием",async t=>{
  const {root}=fixture(t);
  const policy={review:{groups:[{minimum:1,rules:[{source:"user",subject:"A",type:"code"},
    {source:"external",subject:"B",type:"code"}]}]}};
  const calls=[];
  const api=decisionClient(root,policy,"alice",(event,ctx)=>{calls.push(ctx.subject.id);return {status:"READY"};},
    {observe:ctx=>({reviews:[observedVote(ctx,"bob",{subject:"B",type:"code"})]})});
  await execute(api,create);
  const input={action:"review",unit:"A",type:"code"};
  await execute(api,{...input,remarks:[{id:"R",required:true}]});
  assert.deepEqual(calls,[]);
  await execute(api,{...input,remarks:[{id:"R",resolved:true,response:"Исправлено"}]});
  assert.deepEqual(calls,["A"]);
});

test("B02. Необязательное внешнее ревью сохраняет ограничение источника",async t=>{
  const {root}=fixture(t);
  const policy={review:{rules:[{source:"external",type:"code",required:false}]}};
  let calls=0,received=false;
  const api=decisionClient(root,policy,"alice",()=>{calls++;return {status:"READY"};},
    {observe:ctx=>received?{reviews:[observedVote(ctx,"bob",{type:"code"})]}:{}});
  await execute(api,create);
  const input={action:"review",id:"timer",type:"code"};
  assert.notEqual((await api.preview({...input,decision:"approved"})).status,"READY");
  assert.equal((await api.preview(input)).status,"UNKNOWN");
  received=true;
  assert.equal((await execute(api,input)).approval,undefined);
  assert.equal(calls,1);
});

test("B02. Предшествующее ревью из другого поколения не подтверждает порядок",async t=>{
  const {root}=fixture(t);
  let calls=0,generation=99;
  const policy={review:{rules:[{source:"user",subject:"plan",type:"code",after:"bob"}]}};
  const api=decisionClient(root,policy,"alice",()=>{calls++;return {status:"READY"};},
    {observe:ctx=>({reviews:[observedVote(ctx,"bob",{at:"2025-01-01T00:00:00Z",source:"user",generation})]})});
  await execute(api,create);
  const review={action:"review",type:"code"};
  await execute(api,review);
  assert.equal(calls,0);
  generation=1;
  await execute(api,{...review,decision:"rejected"});
  await execute(api,review);
  assert.equal(calls,1);
});

test("B02. Сбой после отметки начала и до вызова исключает повтор без подтверждения",async t=>{
  const {root}=fixture(t);
  let calls=0;
  const queries=[];
  const client=journal=>createPlanStageCore({root,policy:{acceptance:{mode:"manual"}},
    resolveOutcome(operationId){queries.push(operationId);},
    extensions:createExtensions({journal,modules:[{id:"report",kind:"report",version:"1",apiVersion:1,
      capabilities:["afterAcceptance"],invoke(){calls++;return {status:"READY"};}}],
      hooks:[{id:"run",module:"report",mode:"required",executor:"auto",event:"afterAcceptance"}]})});
  const api=client({get:async()=>undefined,reserve:async()=>false});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const input={id:"timer",action:"accept"};
  const {operationId,digest,after}=ready(await api.preview(input));
  const result=await api.apply({...input,operationId,digest});
  assert.equal(result.committed,true);
  assert.equal(result.status,"UNKNOWN");
  const restarted=client();
  const view=ready(await restarted.recover({operationId}));
  assert.equal((await restarted.recover({operationId,digest:view.digest})).status,"UNKNOWN");
  assert.deepEqual(queries,[after[0].operationId]);
  assert.equal(calls,0);
});

test("B02. При восстановлении отказ необязательного шага сохраняется и не открывает его зависимости",async t=>{
  const {root}=fixture(t);
  const calls=[],queries=[];
  const hooks=[{id:"a",mode:"auto"},{id:"b",mode:"required",executor:"auto"},
    {id:"c",mode:"required",executor:"auto"},{id:"d",mode:"auto",dependencies:["a"]}];
  const client=()=>createPlanStageCore({root,policy:{acceptance:{mode:"manual"}},
    resolveOutcome(operationId){
      queries.push(operationId);
      return operationId===calls[1]?{status:"READY",operationId}:undefined;
    },
    extensions:createExtensions({modules:[{id:"report",kind:"report",version:"1",apiVersion:1,
      capabilities:["afterAcceptance"],invoke(event,ctx){
        calls.push(ctx.operationId);
        return {status:["BLOCKED","UNKNOWN","READY"][calls.length-1]};
      }}],hooks:hooks.map(row=>({...row,module:"report",event:"afterAcceptance"}))})});
  const api=client();
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const input={id:"timer",action:"accept"};
  const {operationId,digest,after}=ready(await api.preview(input));
  const request={...input,operationId,digest};
  assert.equal((await api.apply(request)).status,"UNKNOWN");
  assert.deepEqual(calls,after.slice(0,2).map(row=>row.operationId));
  const restarted=client();
  const view=ready(await restarted.recover({operationId}));
  const result=ready(await restarted.recover({operationId,digest:view.digest}));
  assert.deepEqual(result.after.effects.map(row=>row.status),["BLOCKED","READY","READY","pending"]);
  ready(await client().apply(request));
  assert.deepEqual(queries,[after[1].operationId]);
  assert.deepEqual(calls,after.slice(0,3).map(row=>row.operationId));
});

test("B02. Внешнее code и обязательное локальное compliance одного предмета не подменяют друг друга",async t=>{
  const {root}=fixture(t);
  const policy={review:{rules:[{type:"code",source:"external",required:false,subject:"plan"},
    {type:"compliance",source:"user",subject:"plan"}]}};
  let calls=0,received=false;
  const api=decisionClient(root,policy,"alice",()=>{calls++;return {status:"READY"};},
    {observe:ctx=>received?{reviews:[observedVote(ctx,"bob",{type:"code"})]}:{}});
  await execute(api,create);
  const input={action:"review",id:"timer",type:"code"};
  assert.equal((await api.preview({...input,decision:"approved"})).status,"BLOCKED");
  assert.equal((await api.preview(input)).status,"UNKNOWN");
  received=true;
  assert.equal((await execute(api,input)).approval,undefined);
  assert.equal(calls,1);
  assert.equal((await execute(api,{...input,type:"compliance"})).approval.source,"user");
  assert.equal(calls,2);
  await execute(api,input);
  assert.equal(calls,2);
});

const stages={...create,units:create.units.map(u=>({...u,kind:"stage"})),
  checks:["A","B"].map(unit=>({id:"C"+unit,unit,type:"lint"}))};
const explanation={id:"timer",action:"verify",mode:"plan"};

test("B05. План проверки A объясняет исключение CB, отклоняет неизвестную область",async t=>{
  const {api}=fixture(t,{policy:{checks:{rules:[{id:"extra",type:"lint"}]}},analysis:{paths:[]}});
  await execute(api,stages);
  const view=ready(await api.preview({...explanation,focus:"A"}));
  assert.deepEqual(view.selection.map(c=>c.id),["CA"]);
  assert.equal(view.selectionMode,"focused");
  assert.deepEqual(view.excluded.map(c=>[c.id,c.reason]),[["CB","outside_focus"],["extra","optional"]]);
  for(const selectionMode of ["focused","stage"]) {
    const scoped=await execute(api,{...explanation,selectionMode,focus:"B"});
    assert.equal(scoped.selectionMode,selectionMode);
    assert.deepEqual(scoped.selection.map(c=>c.id),["CB"]);
  }
  for(const selectionMode of [undefined,"final","affected","full"]) {
    const view=await execute(api,{...explanation,selectionMode});
    assert.equal(view.selectionMode,selectionMode??"final");
    assert.deepEqual(view.selection.map(c=>c.id),selectionMode==="full"?["CA","CB","extra"]:["CA","CB"]);
  }
  for(const request of [{focus:"missing"},{selectionMode:"stage"},{selectionMode:"focused",focus:"missing"},
    {selectionMode:"full",focus:"missing"}]) {
    const invalid=await api.preview({...explanation,...request});
    assert.equal(invalid.status,"BLOCKED");
    assert.equal(invalid.reasons[0].code,"CHECK_FOCUS");
  }
  for(const selectionMode of ["plan","wrong"]) {
    assert.equal((await api.preview({...explanation,selectionMode})).reasons[0].code,"CHECK_POLICY");
  }
  const catalog=ready(await api.read({action:"catalog"}));
  assert.ok(catalog.operations.find(op=>op.id==="verify").inputs.includes("selectionMode"));
});

test("B05. План проверки A не вызывает beforeVerification и не заменяет доказательство final",async t=>{
  let runnerCalls=0,hookCalls=0;
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",version:"1",apiVersion:1,
    capabilities:["beforeVerification"],invoke:()=>{hookCalls++;return {status:"READY"};}}],
    hooks:[{id:"event",module:"hook",event:"beforeVerification",mode:"auto"}]});
  const runner={version:"1",noFilesReason:"Модель этапа",run:()=>{runnerCalls++;return {passed:true,observed:"OK"};}};
  const {api}=fixture(t,{extensions,runners:{CA:runner,CB:runner}});
  await execute(api,stages);
  const input={...explanation,focus:"A"};
  const {digest,operationId}=ready(await api.preview(input));
  assert.deepEqual([runnerCalls,hookCalls],[0,0]);
  const applied=ready(await api.apply({...input,digest,operationId}));
  assert.deepEqual([runnerCalls,hookCalls],[0,0]);
  assert.equal(applied.before,undefined);
  assert.deepEqual(applied.selection.map(c=>c.id),["CA"]);
  assert.equal((await api.preview({...input,focus:"missing"})).reasons[0].code,"CHECK_FOCUS");
  assert.notEqual((await api.apply({...input,focus:"missing",operationId,digest})).status,"READY");
  assert.deepEqual([runnerCalls,hookCalls],[0,0]);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  const run=await execute(api,{action:"verify",mode:"focused",focus:"A"});
  assert.deepEqual(run.outcome.results.map(c=>c.id),["CA"]);
  assert.deepEqual([runnerCalls,hookCalls],[1,1]);
  const complete={action:"complete",id:"timer"};
  assert.equal((await api.preview(complete)).status,"UNKNOWN");
  const final=await execute(api,{action:"verify",mode:"final"});
  assert.deepEqual(final.outcome.results.map(c=>c.id),["CA","CB"]);
  ready(await api.preview(complete));
  await execute(api,input);
  ready(await api.preview(complete));
  assert.deepEqual([runnerCalls,hookCalls],[3,2]);
});

test("B05. Неполный анализ не доказывает отсутствие влияния и не скрывает обязательства",async t=>{
  const rules=[{id:"extra",type:"lint"}];
  const {api}=fixture(t,{policy:{checks:{rules}},analysis:{analyzers:["coverage"],paths:["timer.ts"]}});
  await execute(api,stages);
  const view=await api.preview({...explanation,selectionMode:"affected"});
  assert.equal(view.status,"UNKNOWN");
  assert.equal(view.reasons[0].code,"COVERAGE_UNKNOWN");
  assert.deepEqual(view.selection.map(c=>c.id),["CA","CB"]);
  assert.deepEqual(view.excluded.map(c=>[c.id,c.reason]),[["extra","coverage_unknown"]]);
  assert.equal(view.digest,undefined);
  const final=ready(await api.read({id:"timer",action:"checks"}));
  assert.deepEqual(final.selected.filter(c=>c.required).map(c=>c.id),["CA","CB"]);
  assert.equal((await api.read({id:"timer",action:"status"})).axes.verified.state,false);
});

test("Разные права в одном ответе",async t=>{
  const observe=({action,unit})=>action!=="begin"?{}:unit==="C"?undefined:{permissions:{begin:unit==="A"}};
  const {root,api}=fixture(t,{observe});
  await execute(api,{...create,units:[...create.units,{id:"C",title:"Третий"}]});
  const groups=[];
  const grouped=createPlanStageCore({root,observe,observeMany:async ({revision,requests,actor,project})=>{
    groups.push({revision,requests,actor,project});
    const results={};
    for(const request of requests.toReversed()) {
      const row=observe(request);
      if(row) results[request.key]=row;
    }
    return {revision,results};
  }});
  const input={id:"timer",action:"status"};
  const reference=ready(await api.read(input));
  const result=ready(await grouped.read(input));
  const statuses=result.eligible.map(row=>row.status);
  assert.deepEqual(statuses,["READY","BLOCKED","UNKNOWN"]);
  assert.equal(groups.length,1);
  const [{revision,requests,actor,project}]=groups;
  assert.equal(revision,result.revisions.files);
  assert.equal(actor.id,result.actor);
  assert.equal(project,result.plan.project);
  assert.equal(requests.length,7);
  assert.equal(new Set(requests.map(row=>row.key)).size,7);
  const stripExpiry=value=>JSON.parse(JSON.stringify(value,(key,v)=>key==="expiresAt"?undefined:v));
  assert.deepEqual(stripExpiry(result.eligible),stripExpiry(reference.eligible));
  assert.deepEqual(stripExpiry(result.completion),stripExpiry(reference.completion));
  assert.equal(result.eligible[1].decisions.finish.status,"READY");
  for(const action of ["next","context"]) {
    groups.length=0;
    assert.deepEqual(stripExpiry(await grouped.read({...input,action})),stripExpiry(await api.read({...input,action})));
    assert.equal(groups.length,1);
  }
});

test("Групповой опрос отклоняет чужой ключ, неверную редакцию и отзыв при применении",async t=>{
  let fault;
  const observeMany=async ({revision,requests})=>{
    const results={};
    for(const {key,action} of requests) {
      if(action==="begin"&&fault==="throw") throw Error("offline");
      if(action==="begin"&&fault==="stale") revision="other";
      const bad={deny:{status:"BLOCKED"},key:{key:"other"},status:{status:null},facts:{facts:null}};
      results[action==="begin"&&fault==="id"?"other":key]=action==="begin"?bad[fault]??{}:{};
    }
    return {revision,results};
  };
  const {api,root}=fixture(t,{observeMany});
  await execute(api,create);
  const input={id:"timer",action:"next"};
  for(fault of ["id","stale","throw","key","facts","status"]) assert.equal((await api.read(input)).status,"UNKNOWN",fault);
  fault=undefined;
  assert.equal(ready(await api.read(input)).next.id,"A");
  const change={id:"timer",unit:"A",action:"begin"};
  const {operationId,digest}=ready(await api.preview(change));
  fault="deny";
  assert.equal((await api.apply({...change,operationId,digest})).status,"BLOCKED");
  assert.equal((await api.read(input)).status,"BLOCKED");
  assert.notEqual((await createPlanStageCore({root}).read(input)).status,"READY");
});

test("Общее чтение разделяет исполнителей и замечает изменение файла во время опроса",async t=>{
  const groups=[];
  let edit=false;
  const {root,api}=fixture(t,{
    identify:({action})=>({id:action==="finish"?"other":"reader"}),
    observe:()=>({}),
    observeMany:async ({revision,actor,requests})=>{
      groups.push([actor.id,requests.map(row=>[row.actor.id,row.action])]);
      if(edit) {
        const path=join(root,"docs/plans/timer.md");
        writeFileSync(path,readFileSync(path,"utf8")+"\nПравка\n");
        edit=false;
      }
      return {revision,results:Object.fromEntries(requests.map(({key})=>[key,{permissions:{finish:actor.id!=="other"}}]))};
    }
  });
  await execute(api,create);
  const input={id:"timer",action:"status"};
  const result=ready(await api.read(input));
  assert.deepEqual(groups,[["reader",[["reader","begin"],["reader","begin"],["reader","complete"]]],
    ["other",[["other","finish"],["other","finish"]]]]);
  assert.deepEqual(result.eligible.map(row=>row.decisions.finish.status),["BLOCKED","BLOCKED"]);
  edit=true;
  assert.notEqual((await api.read(input)).status,"READY");
});

test("Локальный выбор сохраняет приоритет, порядок и отказ по запрошенной единице",async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[create.units[0],{...create.units[1],priority:2},
    {id:"C",title:"Третий",priority:2},{id:"D",title:"Четвёртый",priority:5,dependsOn:["A"]}]});
  const read=(action,unit)=>api.read({id:"timer",action,unit});
  assert.deepEqual(ready(await read("status")).eligible.map(row=>row.id),["D","B","C","A"]);
  assert.equal(ready(await read("next")).next.id,"B");
  assert.equal(ready(await read("context")).unit.id,"B");
  assert.equal(ready(await read("context","A")).unit.id,"A");
  assert.equal((await read("context","D")).status,"BLOCKED");
});

test("B08. Смена редакции во время допуска к чтению не открывает новую редакцию",async t=>{
  const {root,api}=fixture(t,{observeMany:async ({revision,requests})=>{
    const results={};
    for(const {key,phase,plan} of requests) {
      if(phase==="read"&&plan.title==="Public") {
        const path=join(root,"docs/plans/timer.md");
        writeFileSync(path,readFileSync(path,"utf8").replace("Public","Private"));
      }
      results[key]={permissions:{read:phase!=="read"||plan.title!=="Private"}};
    }
    return {revision,results};
  }});
  await execute(api,{...create,title:"Public"});
  const input={id:"timer",action:"status"};
  const first=await api.read(input);
  assert.equal(first.status,"UNKNOWN");
  assert.equal(first.plan,undefined);
  assert.equal(first.next,undefined);
  assert.equal((await api.read(input)).status,"BLOCKED");
});

test("B08. Повреждённая карта прав не разрешает просмотр и применение",async t=>{
  let permissions={begin:true};
  const {api}=fixture(t,{observeMany:async ({revision,requests})=>({revision,
    results:Object.fromEntries(requests.map(({key,action})=>[key,action==="begin"?{facts:{permissions}}:{}]))})});
  await execute(api,create);
  const input={id:"timer",unit:"A",action:"begin"};
  const {digest,operationId}=ready(await api.preview(input));
  for(permissions of [false,null,[],"allow"]) {
    assert.equal((await api.preview(input)).status,"UNKNOWN");
    assert.equal((await api.apply({...input,digest,operationId})).status,"UNKNOWN");
    const result=ready(await api.read({id:"timer",action:"status"}));
    assert.equal(result.eligible[0].status,"UNKNOWN");
    assert.equal(result.plan.units[0].progress,"pending");
  }
});

test("B08. Ошибка идентификации finish сохраняет допуск begin",async t=>{
  const identify=({action})=>action==="finish"?undefined:{id:"reader"};
  const observe=()=>({});
  const {root,api}=fixture(t,{identify,observe});
  await execute(api,create);
  const grouped=createPlanStageCore({root,identify,observe,observeMany:async ({revision,requests})=>({revision,
    results:Object.fromEntries(requests.map(({key})=>[key,{}]))})});
  const input={id:"timer",action:"status"};
  const expected=ready(await api.read(input));
  const result=ready(await grouped.read(input));
  assert.equal(result.next.id,"A");
  assert.equal(result.eligible[0].decisions.begin.status,"READY");
  assert.equal(result.eligible[0].decisions.finish.status,"UNKNOWN");
  assert.deepEqual(result.eligible.map(row=>row.decisions.finish),expected.eligible.map(row=>row.decisions.finish));
});

test("B08. Служебные ключи ответа не меняют отпечаток решения",async t=>{
  let nested=false;
  const {api}=fixture(t,{observeMany:async ({revision,requests})=>({revision,
    results:Object.fromEntries(requests.map(({key})=>[key,nested?{key,revision,facts:{}}:{key,revision}]))})});
  await execute(api,create);
  const fingerprint=async()=>ready(await api.read({id:"timer",action:"status"})).next.decisions.begin.fingerprint;
  const first=await fingerprint();
  assert.ok(first);
  assert.equal(await fingerprint(),first);
  assert.equal(ready(await api.preview({action:"begin",id:"timer",unit:"A"})).decision.fingerprint,first);
  nested=true;
  assert.equal(await fingerprint(),first);
});

test("B08. Явный запрет и повреждённые права сохраняют обе причины",async t=>{
  let row={},phase;
  const observe=request=>phase?request.phase==="read"?row:{}:request.action==="begin"?row:{};
  const {root,api}=fixture(t,{observe});
  await execute(api,create);
  const grouped=createPlanStageCore({root,observeMany:async ({revision,requests})=>({revision,
    results:Object.fromEntries(requests.map(request=>[request.key,{...observe(request),key:request.key,revision}]))})});
  const input={id:"timer",action:"status"};
  const change={id:"timer",unit:"A",action:"begin"};
  const {digest,operationId}=ready(await grouped.preview(change));
  function blocked(result,code) {
    assert.equal(result.status,"BLOCKED");
    assert.deepEqual(result.reasons.map(reason=>[reason.status,reason.code]),
      [["BLOCKED",code],["UNKNOWN","PERMISSIONS_INVALID"]]);
  }
  for(row of [{status:"BLOCKED",facts:{permissions:null}},{status:"BLOCKED",permissions:false}]) {
    phase=false;
    const result=ready(await grouped.read(input));
    blocked(result.eligible[0].decisions.begin,"OBSERVATION_UNAVAILABLE");
    const reference=ready(await api.read(input));
    assert.deepEqual(result.eligible[0].decisions.begin,reference.eligible[0].decisions.begin);
    blocked(await grouped.preview(change),"OBSERVATION_UNAVAILABLE");
    blocked(await grouped.apply({...change,digest,operationId}),"OBSERVATION_UNAVAILABLE");
    assert.deepEqual(await grouped.preview(change),await api.preview(change));
    phase=true;
    blocked(await grouped.read(input),"ACCESS_UNAVAILABLE");
  }
});

for(const batch of [false,true]) test("Координация сохраняет ошибку исходной карты прав · "+(batch?"observeMany":"observe"),async t=>{
  let row={facts:{}};
  const observe=batch?{observeMany:({revision,requests})=>({revision,results:Object.fromEntries(requests.map(r=>[r.key,row]))})}:
    {observe:()=>row};
  const extensions=createExtensions({modules:[{id:"access",kind:"coordination",apiVersion:1,version:"1",
    capabilities:["authorize"],invoke(method,input){return {status:"READY",scopeDigest:input.scopeDigest,value:{permissions:{read:true}}};}}],
    providers:[{id:"access",kind:"coordination",capability:"authorize"}]});
  const {api}=fixture(t,{extensions,...observe});
  await execute(api,create);
  for(const permissions of [false,null,[],"read"]) for(const status of ["READY","BLOCKED"]) {
    row={status,facts:{permissions}};
    const result=await api.preview({action:"begin",id:"timer",unit:"A"});
    assert.equal(result.status,status==="READY"?"UNKNOWN":"BLOCKED",JSON.stringify(row));
    assert.ok(result.reasons.some(r=>r.code==="PERMISSIONS_INVALID"));
  }
});

for(const mode of ["external","combined"]) test("Перед фиксацией и продолжением обработчиков проверяется основание кворума · "+mode,async t=>{
  let voter="bob",revoked=false;
  const calls=[];
  const hooks=["beforeAcceptance","afterAcceptance","afterAcceptance"].map((event,i)=>
    ({id:"step"+i,module:"report",event,mode:"required",executor:"auto"}));
  const extensions=createExtensions({hooks,modules:[{id:"report",kind:"report",apiVersion:1,version:"1",
    capabilities:["beforeAcceptance","afterAcceptance"],invoke(event,ctx){
      calls.push(ctx.operationId);
      revoked=true;
      return {status:"READY"};
    }}]});
  const {api}=fixture(t,{extensions,policy:{acceptance:{mode,...(mode==="combined"&&{approvals:[{source:"user"},{source:"external"}]})}},
    observe:ctx=>({acceptances:[observedVote(ctx,voter,{revoked})]})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const input={id:"timer",action:"accept"};
  const {operationId,digest,before,after}=ready(await api.preview(input));
  const denied=await api.apply({...input,operationId,digest});
  assert.equal(denied.status,"BLOCKED");
  assert.deepEqual(calls,[before[0].operationId]);
  const recover=async()=>{
    assert.notEqual((await api.recover({operationId})).status,"READY");
    revoked=false;
    voter="carol";
    assert.notEqual((await api.recover({operationId})).status,"READY");
    voter="bob";
    const view=ready(await api.recover({operationId}));
    return api.recover({operationId,digest:view.digest});
  };
  assert.equal((await recover()).committed,true);
  assert.deepEqual(calls,[before[0].operationId]);
  const view=ready(await api.recover({operationId}));
  assert.notEqual((await api.recover({operationId,digest:view.digest})).status,"READY");
  assert.deepEqual(calls,[before[0].operationId,after[0].operationId]);
  await recover();
  assert.deepEqual(calls,[before[0].operationId,...after.map(row=>row.operationId)]);
  revoked=false;
  const final=ready(await api.recover({operationId}));
  ready(await api.recover({operationId,digest:final.digest}));
  assert.equal(calls.length,3);
});

function reseal(receipt) {
  const {checksum,...data}=receipt.basis;
  receipt.basis.checksum=coreDecision.decisionPolicyDigest(data);
  receipt.preview=receiptPreview(receipt);
  return {receipt,checksum:coreDecision.decisionPolicyDigest(receipt)};
}

async function localClosure(t,options={}) {
  const {root,api}=fixture(t,options);
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  if(options.policy?.acceptance?.mode==="manual") await execute(api,{action:"accept"});
  const {plan,receipt}=await execute(api,{action:"complete"});
  function verify(change=()=>{},extra={}) {
    const copy=structuredClone(receipt);
    change(copy);
    if(copy.basis) {
      const {checksum,...data}=copy.basis;
      copy.basis.checksum=coreDecision.decisionPolicyDigest(data);
    }
    return coreDecision.verifyClosure({plan,policy:options.policy,receipt:copy,
      checksum:coreDecision.decisionPolicyDigest(copy),...extra});
  }
  ready(verify());
  return {api,root,plan,receipt,verify};
}

test("C10. Протокол с пересчитанной суммой сохраняет стратегию политики",async t=>{
  const {verify}=await localClosure(t);
  assert.equal(verify(r=>r.strategy="stage").status,"BLOCKED");
});

test("C10. Суммы не подтверждают другую область или состав основания",async t=>{
  const {root,api,verify}=await localClosure(t);
  const path=join(root,".planstage/receipts/timer/1.json");
  const bytes=readFileSync(path,"utf8");
  for(const change of [
    r=>r.basis.scope.id="other",r=>r.basis.scope.kind="task",r=>delete r.basis,
    r=>r.basis.conditions.pop(),r=>r.basis.conditions.push({condition:"implementation"}),
    r=>r.basis.deliveries.push({id:"unselected"}),r=>r.basis.approvals.push({id:"other"}),
    r=>r.exceptions.push({id:"other"}),r=>r.basis.workspace.push({project:"other"}),
    r=>r.files[0].after="f".repeat(64),r=>r.preview="0".repeat(64)
  ]) assert.equal(verify(change).status,"BLOCKED",String(change));
  await execute(api,{action:"reopen",reason:"Доработка"});
  ready(await api.read({action:"compare",id:"timer",baseKind:"accepted"}));
  ready(await api.read({action:"receipt",id:"timer",generation:1}));
  assert.equal(readFileSync(path,"utf8"),bytes);
});

test("C10. В основании остаются выбранные объекты обеих целей",async t=>{
  const policy={delivery:{strategy:"plan",provider:"git",target:"main",targets:[{id:"stable",required:true}]}};
  const {verify}=await localClosure(t,{policy,observe:({plan})=>({
    deliveries:["main","stable"].map(target=>({id:"same",units:["A","plan"],source:"git",target,
      project:plan.project,plan:plan.id,revision:coreDecision.decisionRevision(plan),input:"src",output:target,
      policyDigest:coreDecision.decisionPolicyDigest(policy),author:"alice",integrated:true,authorized:true,
      complete:true,revoked:false,observedAt:"2026-03-10T12:00:00Z",preserved:true}))
  })});
  for(const change of [r=>r.basis.deliveries.pop(),r=>r.basis.deliveries[0].target="stable",
    r=>r.basis.deliveries[1].units.pop(),r=>r.basis.deliveries[1].id="other",
    r=>r.basis.deliveries[0].policyDigest="f".repeat(64)])
    assert.equal(verify(change).status,"BLOCKED",String(change));
});

test("C10. Независимое подтверждение воспроизводит просмотр и обе редакции каждого файла",async t=>{
  const {receipt,verify}=await localClosure(t);
  const {project,plan,generation,revision,policyDigest,strategy,preview,decision,from,to,files}=receipt;
  const proof={id:"outside",checksum:coreDecision.decisionPolicyDigest(receipt),authorized:true,
    independent:true,revoked:false,reproduced:true,project,plan,generation,revision,policyDigest,
    strategy,preview,decision,from,to,files};
  const check=patch=>verify(undefined,{proof:patch,requireIndependent:true});
  ready(check(proof));
  assert.equal(check(undefined).status,"UNKNOWN");
  assert.equal(check(null).status,"BLOCKED");
  for(const patch of [{revoked:true},{superseded:true},{files:[]},{preview:"a".repeat(64)},{decision:"rejected"},
    {from:"other"},{to:"other"},{project:"other"},{generation:2},{strategy:"plan"},{policyDigest:"b".repeat(64)},
    ...["before","after","path"].map(key=>({files:[{...files[0],[key]:"f".repeat(64)},...files.slice(1)]}))])
    assert.equal(check({...proof,...patch}).status,"BLOCKED",JSON.stringify(patch));
  assert.equal(check({...proof,files:undefined}).status,"UNKNOWN");
});

test("C10. Без ответственного закрытие не пишет протокол, с ответственным сохраняет предмет и продолжение",async t=>{
  const policy={acceptance:{require:["release"],exceptions:{release:["defer"]}}};
  let responsible;
  const {root,api}=fixture(t,{policy,observe:({plan})=>({release:{status:"BLOCKED"},exceptions:[{
    id:"approver",kind:"defer",condition:"release",reason:"Нет окна",responsible,followUp:"NEXT",
    scope:{kind:"plan",id:plan.id},decision:"approved",authorized:true,expiresAt:"2099-01-01T00:00:00Z",
    revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy)
  }]})});
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  assert.equal((await api.preview({action:"complete",id:"timer"})).status,"BLOCKED");
  assert.throws(()=>readFileSync(join(root,".planstage/receipts/timer/1.json")),{code:"ENOENT"});
  responsible="alice";
  const {plan}=await execute(api,{action:"complete"});
  const data=ready(await api.read({action:"receipt",id:"timer"}));
  const [saved]=data.receipt.basis.exceptions;
  assert.equal(saved.responsible,"alice");
  assert.equal(saved.followUp,"NEXT");
  assert.deepEqual(saved.scope,{kind:"plan",id:"timer"});
  ready(coreDecision.verifyClosure({...data,plan,policy,now:"2098-01-01T00:00:00Z"}));
  assert.equal(coreDecision.verifyClosure({...data,plan,policy,now:saved.expiresAt}).status,"BLOCKED");
  assert.equal(coreDecision.verifyClosure({...data,plan,policy}).status,"UNKNOWN");
  assert.deepEqual(ready(await api.read({action:"receipt",id:"timer"})),data);
  const copy=structuredClone(data.receipt);
  copy.basis.exceptions=[];
  copy.exceptions=[];
  delete copy.basis.conditions.find(c=>c.condition==="release").exception;
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(copy)}).status,"BLOCKED");
});

test("C10. Чтение сохраняет историческую форму и распознаёт удалённое основание локальной операции",async t=>{
  const {root,api,receipt}=await localClosure(t);
  const path=join(root,".planstage/receipts/timer/1.json");
  const read=async r=>{
    const bytes=JSON.stringify({receipt:r,checksum:coreDecision.decisionPolicyDigest(r)});
    writeFileSync(path,bytes);
    const result=await api.read({action:"receipt",id:"timer",generation:1});
    assert.equal(readFileSync(path,"utf8"),bytes);
    return result;
  };
  const {project,plan,generation,revision,policyDigest,preview,decision,from,to,files}=receipt;
  const old={version:1,project,plan,generation,revision,policyDigest,preview,decision,from,to,files,strategy:"plan"};
  assert.equal(ready(await read(old)).historical,true);
  const {basis,...incomplete}=receipt;
  assert.equal((await read(incomplete)).status,"BLOCKED");
});

for(const variant of ["пропуск","редакция"]) test("C10. Ручная приёмка с пересчитанным просмотром, "+variant,async t=>{
  const policy={acceptance:{mode:"manual"}};
  const {plan,receipt}=await localClosure(t,{policy});
  if(variant==="пропуск") {
    receipt.basis.approvals=[];
    receipt.approvals=[];
  } else receipt.basis.approvals[0].revision="f".repeat(64);
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

test("C10. Версия выпуска и среда развёртывания обязательны и при пересчёте просмотра",async t=>{
  const policy={acceptance:{require:["release","deployment"]}};
  const {plan,receipt}=await localClosure(t,{policy,observe:({plan})=>{
    const row={project:plan.project,plan:plan.id,generation:plan.generation,revision:coreDecision.decisionRevision(plan),
      policyDigest:coreDecision.decisionPolicyDigest(policy),source:"ci",version:"2.0",input:"old",output:"new",
      authorized:true,complete:true,revoked:false,observedAt:"2026-03-10T12:00:00Z",status:"READY"};
    return {release:{...row,id:"R"},deployment:{...row,id:"D",environment:"prod"}};
  }});
  for(const [condition,patch] of [["release",{version:undefined}],["deployment",{environment:undefined}],
    ["deployment",{version:"other"}],["release",{authorized:false}],["release",{generation:undefined}]]) {
    const copy=structuredClone(receipt);
    Object.assign(copy.basis.conditions.find(c=>c.condition===condition),patch);
    assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(copy)}).status,"BLOCKED",JSON.stringify(patch));
  }
});

for(const variant of ["ID","автор"]) test("C10. Две отдельные поставки одной цели, "+variant,async t=>{
  const policy={delivery:{strategy:"stage",provider:"git",target:"main"}};
  const {plan,receipt}=await localClosure(t,{policy,observe:({plan})=>({
    deliveries:["A","plan"].map(id=>({id,units:[id],source:"git",target:"main",
      project:plan.project,plan:plan.id,revision:coreDecision.decisionRevision(plan),input:"src",output:id,
      policyDigest:coreDecision.decisionPolicyDigest(policy),author:"alice",integrated:true,authorized:true,
      complete:true,revoked:false,observedAt:"2026-03-10T12:00:00Z",preserved:true}))
  })});
  const [first,second]=receipt.basis.deliveries;
  if(variant==="ID") first.id=second.id;
  else delete second.author;
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

test("C10. Обязательная по анализу зависимостей проверка сохраняется в условиях закрытия",async t=>{
  const analysis={analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  const policy={checks:{policy:"adaptive",rules:[{id:"C",type:"unit"}]}};
  const runners={C:{version:"1",run:()=>({passed:true,selected:1,executed:1,skipped:0,failed:0,observed:"60"})}};
  const {root,api}=fixture(t,{analysis,policy,runners});
  writeFileSync(join(root,"lib.ts"),"export const value=1");
  writeFileSync(join(root,"consumer.ts"),"export {value} from './lib'");
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  await execute(api,{action:"verify"});
  const {plan,receipt}=await execute(api,{action:"complete"});
  ready(coreDecision.verifyClosure({plan,policy,receipt,checksum:coreDecision.decisionPolicyDigest(receipt)}));
  const checks=receipt.basis.conditions.find(c=>c.condition==="checks");
  assert.deepEqual(checks.checks.map(r=>r.id),["C"]);
  receipt.basis.conditions=receipt.basis.conditions.filter(c=>c!==checks);
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

for(const key of ["id","input","output"]) test("C10. Голос относится к выбранному изменению, "+key,async t=>{
  const subject={kind:"change",id:"m1"};
  const policy={delivery:{strategy:"plan",provider:"gitlab",target:"main",server:"demo.invalid"},
    review:{rules:[{type:"code",subject,source:"gitlab"}]}};
  const {plan,receipt}=await localClosure(t,{policy,observe:({plan})=>{
    const row={project:plan.project,plan:plan.id,generation:plan.generation,revision:coreDecision.decisionRevision(plan),
      policyDigest:coreDecision.decisionPolicyDigest(policy),source:"gitlab",server:"demo.invalid",target:"main",
      authorized:true,revoked:false,input:"src",output:"dest"};
    return {reviews:[{...row,id:"carol",decision:"approved",subject,type:"code"}],
      deliveries:[{...row,id:"m1",units:["A","plan"],author:"alice",authorVerified:true,complete:true,
        integrated:true,preserved:true,observedAt:"2026-03-10T12:00:00Z"}]};
  }});
  receipt.basis.deliveries[0][key]="other";
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

async function reviewedClosure(t,subjectRevisions) {
  const policy={review:{rules:[{type:"code",subject:"plan",source:"user"}]},acceptance:{mode:"manual"}};
  const {api}=fixture(t,{policy,observe:()=>({result:"v1",subjectRevisions})});
  await execute(api,create);
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  await execute(api,{action:"review",type:"code"});
  await execute(api,{action:"accept"});
  const {plan,receipt}=await execute(api,{action:"complete"});
  ready(coreDecision.verifyClosure({plan,policy,receipt,checksum:coreDecision.decisionPolicyDigest(receipt)}));
  return {plan,receipt,policy};
}

test("D04. Пересчитанные суммы не подтверждают голос с будущей или неверной датой",async t=>{
  const {plan,policy,receipt}=await reviewedClosure(t);
  const verify=(r,now)=>coreDecision.verifyClosure({plan,policy,...reseal(r),now});
  const previous=structuredClone(receipt);
  for(const row of previous.basis.approvals) delete row.at;
  ready(verify(previous));
  for(const role of ["acceptance","review"]) {
    const copy=structuredClone(previous);
    const vote=copy.basis.approvals.find(r=>r.role===role);
    vote.at=voteTime;
    ready(verify(copy,voteTime));
    for(const at of [futureVote,"invalid",null,"2026-02-29T12:00:00Z"]) {
      vote.at=at;
      assert.equal(verify(copy,voteTime).status,"BLOCKED",role+" "+at);
    }
  }
});

test("C10. Одобрение кода и приёмка относятся к одному результату плана",async t=>{
  const {plan,policy,receipt}=await reviewedClosure(t);
  for(const role of ["acceptance","review"]) {
    const copy=structuredClone(receipt);
    copy.basis.approvals.find(r=>r.role===role).result="other";
    assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(copy)}).status,"BLOCKED",role);
  }
});

for(const mode of ["impact","manual"]) test("C10. Частичное ревью сохраняет собственный результат, "+mode,async t=>{
  const policy={review:{mode,rules:[{subject:"A",type:"code",source:"user"}]}};
  const {root,api}=fixture(t,{policy,observe:()=>({reviewSelection:{authorized:true,reason:"Изменена B",subjects:["B"]}})});
  const units=create.units.map(u=>({...u,paths:[u.id+".js"]}));
  for(const u of units) writeFileSync(join(root,u.paths[0]),"v1");
  await execute(api,{...create,units});
  for(const unit of ["A","B"]) await execute(api,{action:"finish",unit});
  await execute(api,{action:"review",unit:"A",type:"code"});
  writeFileSync(join(root,"B.js"),"v2");
  const {plan,receipt}=await execute(api,{action:"complete"});
  const [vote]=receipt.basis.approvals;
  assert.notEqual(vote.result,receipt.basis.result);
  ready(coreDecision.verifyClosure({plan,policy,receipt,checksum:coreDecision.decisionPolicyDigest(receipt)}));
  vote.scope={id:vote.scope.id,kind:vote.scope.kind};
  ready(coreDecision.verifyClosure({plan,policy,receipt,checksum:coreDecision.decisionPolicyDigest(receipt)}));
  vote[mode==="impact"?"result":"scopeResult"]="other";
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

test("C10. Редакция наблюдаемого предмета ревью не подменяет редакцию приёмки",async t=>{
  const {plan,policy,receipt}=await reviewedClosure(t,{plan:"v2"});
  const review=receipt.basis.approvals.find(r=>r.role==="review");
  assert.equal(review.revision,"v2");
  assert.equal(receipt.basis.approvals.find(r=>r.role==="acceptance").revision,receipt.revision);
  review.revision=receipt.revision;
  assert.equal(coreDecision.verifyClosure({plan,policy,...reseal(receipt)}).status,"BLOCKED");
});

for(const action of ["status","context","next"]) test("C14. Правка во время observe · "+action,async t=>{
  let writing;
  const observe=async scope=>{
    if(!writing&&scope.action==="status"&&!scope.phase)
      await (writing=execute(other,{action:"revise",change:{goal:"90 секунд"},reason:"Уточнение"}));
    return {};
  };
  const {root,api}=fixture(t,{observe});
  const other=createPlanStageCore({root,observe:()=>({})});
  await execute(api,create);
  const input={id:"timer",action,unit:"A"};
  const result=await api.read(input);
  ready(await writing);
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.equal(result.plan??result.goal??result.next,undefined);
  const view=ready(await api.read({id:"timer",action:"status"}));
  assert.equal(view.plan.goal,"90 секунд");
  assert.equal(view.next.decisions.begin.revision,view.revisions.intent);
  const fresh=ready(await api.read(input));
  if(action==="context") assert.equal(fresh.revision.intent,view.revisions.intent);
  else assert.equal(fresh.next.decisions.begin.revision,view.revisions.intent);
});

for(const mode of ["local","observe","observeMany"]) test("C14. Смена настроек при чтении · "+mode,async t=>{
  let active=false,changed=false;
  const edit=()=>{
    if(active&&!changed) {
      const file=join(root,".planstage/core.yaml");
      writeFileSync(file,readFileSync(file,"utf8")+"\ncoordination:\n  permissions:\n    begin: [alice]\n");
      changed=true;
    }
  };
  const options=mode==="local"?{workspace:()=>{edit();return {plans:[],bindings:[],edges:[]};}}:
    mode==="observe"?{observe:({action})=>{if(action==="begin") edit();return {};}}:
      {observeMany:({revision,requests})=>{
        if(requests.some(r=>r.action==="begin")) edit();
        return {revision,results:Object.fromEntries(requests.map(({key})=>[key,{}]))};
      }};
  const {root,api}=fixture(t,options);
  await execute(api,create);
  active=true;
  const input={id:"timer",action:"status"};
  const result=await api.read(input);
  assert.equal(changed,true);
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.equal(result.plan,undefined);
  assert.equal(ready(await api.read(input)).eligible[0].decisions.begin.reasons[0].code,"PERMISSION_DENIED");
});

test("C14. Отдельный evaluate не выдаёт допуск после изменения настроек в observe",async t=>{
  let changed=false;
  const {root,api}=fixture(t,{observe:({action})=>{
    if(action==="begin"&&!changed) {
      const file=join(root,".planstage/core.yaml");
      writeFileSync(file,readFileSync(file,"utf8")+"\ncoordination:\n  permissions:\n    begin: [alice]\n");
      changed=true;
    }
    return {};
  }});
  await execute(api,create);
  const input={id:"timer",action:"evaluate",operation:"begin",unit:"A"};
  const result=await api.read(input);
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.equal((await api.read(input)).status,"BLOCKED");
});

for(const kind of ["required","optional","result","analysis"]) test("C14. Изменение входа во время оценки complete · "+kind,async t=>{
  let runs=0,edit=false;
  const runners={C:{version:"1",run:()=>{
    runs++;
    return {passed:true,selected:1,executed:1,skipped:0,failed:0,observed:"ok"};
  }}};
  const analysis=kind==="analysis"?{analyzers:["typescript"],paths:["a.ts"],files:["a.ts"]}:undefined;
  const {root,api}=fixture(t,{analysis,runners,observe:({action})=>{
    if(edit&&action==="complete") {
      writeFileSync(file,"export const n=2");
      edit=false;
    }
    return {};
  }});
  const file=join(root,"a.ts");
  writeFileSync(file,"export const n=1");
  const unit={...create.units[0],paths:["required","result"].includes(kind)?["a.ts"]:[]};
  const checks=["required","optional"].includes(kind)?[{id:"C",type:"unit",required:kind==="required",files:["a.ts"]}]:[];
  await execute(api,{...create,units:[unit],checks});
  await execute(api,{action:"finish",unit:"A"});
  if(checks.length) await execute(api,{action:"verify"});
  const status=()=>api.read({id:"timer",action:"status"});
  const before=ready(await status());
  if(kind==="required") assert.equal(before.axes.checks.state,"passed");
  ready(before.completion);
  const oldRuns=runs;
  edit=true;
  const result=await status();
  assert.equal(readFileSync(file,"utf8"),"export const n=2");
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.equal(result.axes,undefined);
  const fresh=ready(await status());
  assert.deepEqual(fresh.revisions,before.revisions);
  if(kind==="required") {
    assert.equal(fresh.axes.checks.state,"incomplete");
    assert.ok(fresh.completion.reasons.some(r=>r.code==="CHECK_NOT_CURRENT"));
  }
  assert.equal(runs,oldRuns);
  assert.deepEqual(ready(await api.read()).pending,[]);
});

test("C15. Частичная опись не раскрывает закрытый план и не позволяет записать повреждённую цель",async t=>{
  const {root,api}=fixture(t);
  execFileSync("git",["init","--quiet"],{cwd:root});
  await execute(api,create);
  await execute(api,{...create,id:"secret",title:"Скрытый текст"});
  await execute(api,{...create,id:"broken",units:[{id:"ST-01",kind:"stage",title:"Шаг"}]});
  const input={action:"begin",id:"broken",unit:"ST-01"};
  const {digest,operationId}=ready(await api.preview(input));
  const observer=createPlanStageCore({root,observe:({id})=>({permissions:{read:id!=="secret"}})});
  assert.equal(ready(await observer.read({action:"list"})).plans.length,2);
  const path=join(root,"docs/plans/broken.md");
  const original=readFileSync(path,"utf8");
  const damaged=original.replace("<!-- unit:ST-01 -->","");
  writeFileSync(path,damaged);
  for(const action of ["list","explore","doctor"]) {
    const result=await observer.read({action});
    assert.equal(result.partial,true);
    assert.ok(result.issues.some(i=>i.code==="INVALID_CHECKLIST"));
    if(action==="doctor") assert.equal(result.status,"BLOCKED");
    else ready(result);
    assert.deepEqual((result.plans??result.inventory.documents).map(p=>p.id),["timer"]);
    assert.doesNotMatch(JSON.stringify(result),/secret|Скрытый текст/);
  }
  for(const result of [await api.preview(input),await api.apply({...input,digest,operationId})])
    assert.equal(result.reasons[0].code,"INVALID_CHECKLIST");
  await execute(api,{action:"begin",unit:"A"});
  assert.equal(readFileSync(path,"utf8"),damaged);
  writeFileSync(path,original);
  assert.equal(ready(await observer.read({action:"list"})).partial,false);
  assert.deepEqual(ready(await observer.read({action:"doctor"})).inventory.documents.map(p=>p.id),["broken","timer"]);
  const privatePath=join(root,"docs/plans/secret.md");
  writeFileSync(privatePath,readFileSync(privatePath,"utf8").replace("<!-- unit:A -->",""));
  for(const action of ["list","explore","doctor"])
    assert.doesNotMatch(JSON.stringify(await observer.read({action})),/secret|Скрытый текст/);
});

for(const action of ["list","explore","doctor"])
test("C15. Повреждение во время проверки прав исключает устаревшую строку из "+action,async t=>{
  const {root,api}=fixture(t);
  execFileSync("git",["init","--quiet"],{cwd:root});
  await execute(api,create);
  await execute(api,{...create,id:"visible",title:"Второй"});
  const file=join(root,"docs/plans/timer.md");
  const damaged=readFileSync(file,"utf8").replace("<!-- unit:A -->","");
  const observer=createPlanStageCore({root,observe:({id})=>{
    if(id==="visible") writeFileSync(file,damaged);
    return {};
  }});
  const result=await observer.read({action});
  assert.equal(result.partial,true);
  assert.deepEqual((result.plans??result.inventory.documents).map(p=>p.id),["visible"]);
  if(action==="doctor") assert.notEqual(result.status,"READY");
  assert.equal(readFileSync(file,"utf8"),damaged);
});

for(const action of ["list","explore","doctor"])
test("C15. Отзыв доступа к проекту во время описи закрывает весь ответ "+action,async t=>{
  const {root,api}=fixture(t);
  execFileSync("git",["init","--quiet"],{cwd:root});
  for(const id of ["secret","visible"]) await execute(api,{...create,id});
  const path=join(root,".planstage/core.yaml");
  const original=readFileSync(path,"utf8");
  const observer=createPlanStageCore({root,observe:({id})=>{
    if(id==="visible") writeFileSync(path,original+"\ncoordination:\n  permissions:\n    read: []\n");
    return {};
  }});
  const result=await observer.read({action});
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.doesNotMatch(JSON.stringify(result),/secret|visible|Сессия|inventory|pending|migration/);
  assert.equal((await observer.read({action})).status,"BLOCKED");
  writeFileSync(path,original);
  ready(await api.read({action}));
});

test("C15. Изменение при поиске правил исключает план и связанные тексты без observe",async t=>{
  const {root,api}=fixture(t);
  execFileSync("git",["init","--quiet"],{cwd:root});
  for(const id of ["secret","visible"]) await execute(api,{...create,id,
    documents:{decisions:id+" решение",options:id+" вариант",questions:id+" вопрос"}});
  const path=join(root,"docs/plans/secret.md");
  const original=readFileSync(path,"utf8");
  let calls=0;
  const client=createPlanStageCore({root,sources:{local:{type:"external"}},requirementClients:{local:{
    search:async()=>{
      if(++calls===1) writeFileSync(path,original.replace("<!-- unit:A -->",""));
      return [];
    }
  }}});
  const result=ready(await client.read({action:"explore"}));
  assert.equal(calls,1);
  assert.equal(result.partial,true);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
  assert.deepEqual(result.plans.map(p=>p.id),["visible"]);
  for(const key of ["decisions","alternatives","questions"])
    assert.deepEqual(result[key].map(item=>item.plan),["visible"]);
  writeFileSync(path,original);
  const restored=ready(await client.read({action:"explore",query:"решение"}));
  assert.equal(restored.partial,false);
  assert.deepEqual(restored.plans,[]);
  assert.deepEqual(restored.decisions.map(item=>item.plan),["secret","visible"]);
});

test("C17. Переход старой привязки проверяет транзитивный модуль и прежние права",async t=>{
  const {root}=fixture(t);
  const {digest}=await import("../../dist/kernel/hash.mjs");
  const {localArea,privateKey}=await import("../../dist/kernel/store.mjs");
  const {seal}=await import("../../dist/kernel/project.mjs");
  const policy={extensions:{required:["guard"]},coordination:{permissions:{manageExtension:["local"]}}};
  const calls=[];
  function engine(settings=1,disabled=[],permissions=["read"]) {
    const mod={kind:"report",version:"1",apiVersion:1,capabilities:["summarize"],
      invoke(){calls.push(settings);return {status:"READY"};}};
    return createExtensions({disabled,permissions:{leaf:permissions},
      modules:[{...mod,id:"guard"},{...mod,id:"leaf",settings:{format:settings},permissions},
        {...mod,id:"helper",dependencies:["leaf"]},{...mod,id:"summary",dependencies:["helper"]}],
      required:["guard"],bindings:[{id:"summary",action:"finish",capability:"summarize"}]});
  }
  const open=(extensions,options={})=>createPlanStageCore({root,project:"demo",policy,extensions,...options});
  const old=engine(),next=engine(2),app=open(old),other=open(next);
  await execute(app,create);
  const action={action:"finish",unit:"A",id:"timer"},begin={...action,action:"begin"};
  const previous=digest({policy,services:["extensions"],extensions:old.authority()});
  const path=join(localArea(root),privateKey("authority","demo"));
  writeFileSync(path,seal(previous));
  const pending=ready(await app.preview(action)),independent=ready(await app.preview(begin));
  assert.equal((await other.preview(begin)).status,"UNKNOWN");
  assert.equal(readFileSync(path,"utf8"),seal(previous));
  const trust={tool:"extensions",mode:"preview",candidate:next};
  const view=ready(await app.tools(trust));
  assert.deepEqual(view.affected,["finish"]);
  assert.equal(readFileSync(path,"utf8"),seal(previous));
  const apply={...trust,mode:"apply",operationId:view.operationId,digest:view.digest};
  assert.notEqual((await app.tools({...apply,candidate:engine(3)})).status,"READY");
  assert.notEqual((await open(old,{actor:{id:"other"}}).tools(trust)).status,"READY");
  assert.notEqual((await app.tools({...trust,candidate:engine(2,["guard"])})).status,"READY");
  assert.notEqual((await app.tools({...trust,candidate:next.authority()})).status,"READY");
  assert.equal(readFileSync(path,"utf8"),seal(previous));
  ready(await app.tools(apply));
  const sealed=readFileSync(path,"utf8");
  assert.equal((await app.preview(action)).status,"UNKNOWN");
  assert.equal((await open(engine(2,[],["write"])).preview(action)).status,"UNKNOWN");
  assert.equal((await open(engine(2,["guard"])).preview(begin)).status,"UNKNOWN");
  assert.equal((await open(next,{policy:{}}).preview(begin)).status,"UNKNOWN");
  assert.equal((await createPlanStageCore({root}).preview(begin)).status,"UNKNOWN");
  assert.deepEqual(calls,[1]);
  assert.equal((await other.apply({...action,operationId:pending.operationId,digest:pending.digest})).reasons[0].code,"STALE_PREVIEW");
  ready(await other.apply({...begin,operationId:independent.operationId,digest:independent.digest}));
  assert.equal(readFileSync(path,"utf8"),sealed);
});

test("C17. Замена проверки review отзывает зависимый голос, повтор операции остаётся историческим",async t=>{
  const {root}=fixture(t);
  const policy={review:{plan:{required:true,actions:["implement"],sources:["user"]}}};
  const open=version=>createPlanStageCore({root,policy,extensions:createExtensions({
    modules:[{id:"gate",kind:"report",version,apiVersion:1,capabilities:["summarize"],invoke:()=>({status:"READY"})}],
    bindings:[{id:"gate",action:"review",capability:"summarize"}]})});
  const first=open("1"),second=open("2");
  await execute(first,create);
  const review={id:"timer",action:"review"},begin={id:"timer",action:"begin",unit:"A"};
  const approved=await execute(first,review);
  const repeat={...review,digest:approved.digest,operationId:approved.operationId};
  ready(await second.preview(begin));
  const trust={tool:"extensions",mode:"preview",candidate:second.extensions};
  const {digest,operationId}=ready(await first.tools(trust));
  ready(await first.tools({...trust,mode:"apply",digest,operationId}));
  assert.deepEqual(ready(await second.apply(repeat)),approved);
  for(const app of [first,second]) assert.notEqual((await app.preview(begin)).status,"READY");
  await execute(second,review);
  ready(await second.preview(begin));
});

test("C17. Отключение привязанного модуля во время проверки не разрешает запись",async t=>{
  let disable=false;
  const extensions=createExtensions({
    modules:[{id:"gate",kind:"report",version:"1",apiVersion:1,capabilities:["summarize"],async invoke(){
      if(disable) extensions.disable("gate",extensions.disable("gate").digest);
      return {status:"READY"};
    }}],bindings:[{id:"gate",action:"finish",capability:"summarize"}]});
  const {api,root}=fixture(t,{extensions});
  await execute(api,create);
  const file=join(root,"docs/plans/timer.md"),before=readFileSync(file,"utf8");
  const input={id:"timer",action:"finish",unit:"A"};
  const {digest,operationId}=ready(await api.preview(input));
  disable=true;
  assert.notEqual((await api.apply({...input,digest,operationId})).status,"READY");
  assert.equal(readFileSync(file,"utf8"),before);
});

test("C17. Обязательный только по политике guard виден при смене его зависимости",async t=>{
  const {root}=fixture(t);
  const policy={extensions:{required:["guard","other"]}};
  const mod={kind:"report",version:"1",apiVersion:1,capabilities:["summarize"],invoke:()=>({status:"READY"})};
  const open=version=>createPlanStageCore({root,policy,extensions:createExtensions({modules:[
    {...mod,id:"guard",dependencies:["leaf"]},{...mod,id:"leaf",version},{...mod,id:"other"}]})});
  const first=open("1"),second=open("2");
  await execute(first,create);
  const begin={id:"timer",action:"begin",unit:"A"};
  const pending=ready(await first.preview(begin));
  const trust={tool:"extensions",mode:"preview",candidate:second.extensions};
  const view=ready(await first.tools(trust));
  assert.deepEqual(view.modules.map(row=>row.id),["leaf"]);
  assert.deepEqual(view.affected,["guard"]);
  assert.equal((await second.preview(begin)).status,"UNKNOWN");
  ready(await first.tools({...trust,mode:"apply",operationId:view.operationId,digest:view.digest}));
  assert.equal((await first.preview(begin)).status,"UNKNOWN");
  assert.equal((await second.apply({...begin,operationId:pending.operationId,digest:pending.digest})).reasons[0].code,"STALE_PREVIEW");
  ready(await execute(second,begin));
});

test("C18. Подтверждение отмены связано с принятым результатом и сверяется перед записью",async t=>{
  let revoked=false;
  const {root,api}=fixture(t,{observe:({plan})=>({reversions:[{reference:"undo/1",source:"git",
    project:plan.project,plan:plan.id,generation:1,revision:coreDecision.decisionRevision(plan),
    verified:true,authorized:true,revoked,status:"READY",complete:true,id:"undo",input:"old",output:"new",
    policyDigest:coreDecision.decisionPolicyDigest({}),observedAt:"2026-03-10T12:00:00Z"}]})});
  await execute(api,{...create,units:["Шаг"]});
  await execute(api,{action:"finish",unit:"T-01"});
  const previous=await execute(api,{action:"complete"});
  const file=join(root,"docs/plans/timer.md"),before=readFileSync(file);
  const input={action:"revert",id:"timer",reason:"Ошибка",reference:"undo/1"};
  const revert=await api.preview({...input,reference:"bogus",confirmed:true});
  assert.notEqual(revert.status,"READY");
  const {operationId,digest}=ready(await api.preview(input));
  revoked=true;
  assert.notEqual((await api.apply({...input,operationId,digest})).status,"READY");
  assert.deepEqual(readFileSync(file),before);
  revoked=false;
  const current=await execute(api,input);
  assert.deepEqual(current.plan.history.slice(0,-1),previous.plan.history);
  assert.equal(current.plan.history.at(-1).reference,"undo/1");
  assert.deepEqual(ready(await api.read({action:"receipt",id:"timer"})).receipt,previous.receipt);
  assert.equal(ready(await api.read({action:"status",id:"timer"})).axes.delivery.state,"reverted");
  assert.notEqual((await api.preview(input)).status,"READY");
});

test("C18. Откат продукта создаёт один связанный черновик с собственными проверками",async t=>{
  let allowed=true;
  const {root,api}=fixture(t,{observe:({plan})=>({permissions:{rollback:allowed||plan.id!=="timer"}})});
  await execute(api,{...create,units:["Шаг"]});
  await execute(api,{action:"finish",unit:"T-01"});
  const previous=await execute(api,{action:"complete"});
  const file=join(root,"docs/plans/timer.md"),before=readFileSync(file);
  const input={action:"rollback",previous:"timer",id:"undo",reason:"Ошибка",goal:"Восстановить таймер",
    units:["Вернуть прежнюю задержку"],checks:[{id:"CHECK",type:"unit"}]};
  const {operationId,digest}=ready(await api.preview(input));
  const apply=()=>api.apply({...input,operationId,digest});
  allowed=false;
  assert.notEqual((await apply()).status,"READY");
  assert.deepEqual(readdirSync(join(root,"docs/plans")),["timer.md"]);
  allowed=true;
  assert.notEqual((await api.preview({...input,checks:[]})).status,"READY");
  const result=ready(await apply());
  assert.equal(result.plan.previous,"timer");
  assert.equal(result.plan.rollbackOf.revision,previous.receipt.revision);
  assert.equal(result.plan.status,"draft");
  assert.deepEqual(ready(await apply()),result);
  assert.deepEqual(ready(await apply()),result);
  const recoveryPlans=ready(await api.read({action:"list"})).plans.filter(p=>p.id!=="timer");
  assert.equal(recoveryPlans.length,1);
  assert.deepEqual(readFileSync(file),before);
  await execute(api,{action:"activate",id:"undo"});
  await execute(api,{action:"finish",id:"undo",unit:"T-01"});
  assert.notEqual((await api.preview({action:"complete",id:"undo"})).status,"READY");
});

for(const vote of [false,true]) test("C19. Готовность голосовать и действующая приёмка до закрытия · "+vote,async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"manual"}}});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const status=async()=>ready(await api.read({id:"timer",action:"status"})).axes;
  if(vote) await execute(api,{action:"accept"});
  const axes=await status();
  assert.equal(axes.accepted.state,vote);
  assert.equal(axes.acceptance.known,true);
  assert.equal(axes.acceptance.state,vote?"accepted":"ready");
  assert.equal(axes.acceptance.readiness,"READY");
  assert.equal(axes.plan.state,"active");
});

test("C19. Подтверждённые частичные результаты не удваиваются при пересечении областей",async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"manual"}}});
  await execute(api,{...create,units:[...create.units,{id:"T",title:"Лист",parent:"A"}]});
  await execute(api,{action:"finish",unit:"T"});
  await execute(api,{action:"finish",unit:"B"});
  for(const unit of ["T","A"]) await execute(api,{action:"accept",unit});
  const {axes}=ready(await api.read({action:"status",id:"timer"}));
  assert.equal(axes.execution.done,2);
  assert.equal(axes.confirmed?.done,1);
  assert.equal(axes.confirmed.total,2);
  assert.equal(axes.accepted.state,false);
});

for(const lost of [false,true]) test("C19. Время выбранной поставки и недоступность источника · "+lost,async t=>{
  const sourceTime="2026-03-10T12:00:00Z";
  const policy={delivery:{strategy:"plan",provider:"git",target:"main"}};
  let unavailable=false,revoked=false;
  const {api}=fixture(t,{policy,observe:({plan})=>({deliveries:[{
    id:"delivery",project:plan.project,plan:plan.id,source:"git",units:["A"],author:"alice",
    target:"main",input:"change",output:"tree",authorized:true,integrated:true,complete:true,preserved:true,revoked,unavailable,
    revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),observedAt:sourceTime},
    {id:"unrelated",source:"git",target:"elsewhere",observedAt:"2026-04-10T12:00:00Z"}]})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const status=async()=>ready(await api.read({action:"status",id:"timer"}));
  ready((await status()).completion);
  unavailable=lost;
  const {axes,completion}=await status();
  assert.equal(axes.delivery.state,"delivered");
  assert.equal(axes.delivery.observedAt,sourceTime);
  assert.equal(axes.delivery.known,!lost);
  assert.equal(axes.delivered.known,!lost);
  assert.equal(completion.status,lost?"UNKNOWN":"READY");
  if(lost) {
    assert.equal((await api.preview({action:"complete",id:"timer"})).status,"UNKNOWN");
    unavailable=false;
  }
  const {receipt}=await execute(api,{action:"complete"});
  revoked=true;
  for(const action of ["status","context"]) {
    const {axes:after}=await api.read({id:"timer",action,mode:"full"});
    assert.equal(after.plan.state,"completed");
    assert.equal(after.accepted.state,false);
    assert.equal(after.confirmed.done,0);
    assert.equal(after.acceptance.current,"BLOCKED");
    assert.equal(after.delivered.state,false);
  }
  assert.deepEqual(ready(await api.read({action:"receipt",id:"timer"})).receipt,receipt);
});

test("C19. Известный отказ CHECK виден при неполном анализе",async t=>{
  const {api}=fixture(t,{policy:{checks:{policy:"adaptive"}},observe:()=>({
    analysis:{complete:false,checks:["C"]},checks:{status:"BLOCKED",reasons:[{code:"CHECK_FAILED",target:"C",message:"Ошибка"}]}
  })});
  await execute(api,{...create,checks:[{id:"C",type:"unit"}]});
  const {axes,checks}=ready(await api.read({action:"status",id:"timer"}));
  assert.equal(checks.status,"UNKNOWN");
  assert.equal(axes.checks.state,"failed");
  assert.equal(axes.verified.state,false);
});

test("C19. Отзыв внешнего голоса после закрытия оставляет только историческое решение",async t=>{
  let revoked=false;
  const {api}=fixture(t,{policy:{acceptance:{mode:"external"}},
    observe:ctx=>({acceptances:[observedVote(ctx,"server",{revoked})]})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  await execute(api,{action:"complete"});
  revoked=true;
  const {axes}=ready(await api.read({action:"status",id:"timer"}));
  assert.equal(axes.plan.state,"completed");
  assert.equal(axes.accepted.state,false);
  assert.equal(axes.acceptance.current,"BLOCKED");
  assert.notEqual(axes.acceptance.state,"accepted");
});

test("C19. Повторное чтение не обновляет время локальных свидетельств",async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"manual"}}});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  await execute(api,{action:"accept"});
  const status=async()=>ready(await api.read({action:"status",id:"timer"}));
  const {axes,acceptances}=await status();
  assert.equal(axes.accepted.observedAt,acceptances[0].at);
  assert.deepEqual((await status()).axes,axes);
});

test("C19. Время проверки берётся из результата, автоматического решения из операции",async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"automatic"}},runners:{C:{
    version:"1",noFilesReason:"Таймер",run:()=>({passed:true,observed:"ok",selected:1,executed:1,failed:0,skipped:0})
  }}});
  await execute(api,{...create,units:[create.units[0]],checks:[{id:"C",type:"unit"}]});
  await execute(api,{action:"finish",unit:"A"});
  const {outcome}=await execute(api,{action:"verify"});
  await execute(api,{action:"accept"});
  const {axes}=ready(await api.read({action:"status",id:"timer"}));
  assert.equal(axes.verified.observedAt,new Date(outcome.results[0].at).toISOString());
  assert.equal(axes.accepted.state,true);
  assert.ok(Date.parse(axes.accepted.observedAt)>=outcome.results[0].at);
});

test("C19. Готовность голосовать учитывает ограничения конкретного действия",async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:"manual"}},observe:({action})=>
    ({permissions:{accept:action!=="accept"}})});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  const {axes}=ready(await api.read({action:"status",id:"timer"}));
  assert.equal(axes.acceptance.readiness,"BLOCKED");
  assert.equal(axes.acceptance.state,"pending");
});

const c19Time="2026-03-10T12:00:00Z";
async function observedAxes(t,policy,observe) {
  const {api}=fixture(t,{policy,observe});
  await execute(api,{...create,units:[create.units[0]]});
  await execute(api,{action:"finish",unit:"A"});
  return async status=>{
    const {axes,completion}=ready(await api.read({id:"timer",action:"status"}));
    assert.equal(completion.status,status);
    const context=await api.read({id:"timer",action:"context",mode:"full"});
    assert.deepEqual(context.axes,axes);
    assert.equal((await api.preview({action:"complete",id:"timer"})).status,status);
    return axes;
  };
}

for(const flag of ["unavailable","revoked"]) test("C19. R1.1 Действительность результата проверки · "+flag,async t=>{
  const checks={status:"READY",observedAt:c19Time};
  const axes=await observedAxes(t,{acceptance:{require:["checks"]}},()=>({checks}));
  assert.equal((await axes("READY")).verified.state,true);
  checks[flag]=true;
  const after=await axes(flag==="unavailable"?"UNKNOWN":"BLOCKED");
  assert.equal(after.verified.state,false);
  assert.equal(after.checks.known,flag!=="unavailable");
  assert.equal(after.checks.observedAt,c19Time);
  assert.equal(after.checks.state,flag==="unavailable"?"passed":"failed");
});

for(const state of ["unavailable","rejected"]) test("C19. R1.2 Прошлое одобрение и отказ ревью · "+state,async t=>{
  const policy={review:{plan:{required:true,sources:["external"],actions:["complete"]}}};
  const vote={at:c19Time};
  const axes=await observedAxes(t,policy,ctx=>({reviews:[observedVote(ctx,"bob",vote),
    observedVote(ctx,"other",{subject:"A",at:"2026-04-10T12:00:00Z"})]}));
  const before=await axes("READY");
  assert.equal(before.review.state,"approved");
  assert.equal(before.review.observedAt,c19Time);
  if(state==="unavailable") vote.unavailable=true;
  else vote.decision="rejected";
  const after=await axes(state==="unavailable"?"UNKNOWN":"BLOCKED");
  assert.equal(after.review.state,state==="unavailable"?"approved":"rejected");
  assert.equal(after.review.known,state!=="unavailable");
  assert.equal(after.reviewed.state,false);
  assert.equal(after.review.observedAt,c19Time);
  assert.notEqual(after.acceptance.state,"rejected");
});

for(const type of ["acceptance","architecture"]) test("C19. R1.3 Время выбранного кворума · "+type,async t=>{
  const policy={acceptance:{mode:"combined",approvals:[{source:"external",type:"acceptance"}]},
    review:{plan:{required:true,sources:["external"],actions:["complete"]}}};
  const later="2026-04-10T12:00:00Z";
  const vote={type:"acceptance",at:c19Time};
  const axes=await observedAxes(t,policy,ctx=>({
    reviews:[observedVote(ctx,"auditor",{at:later})],
    acceptances:[observedVote(ctx,"carol",{type,at:later}),observedVote(ctx,"bob",vote)]
  }));
  const result=await axes("READY");
  assert.equal(result.review.observedAt,later);
  assert.equal(result.accepted.observedAt,c19Time);
  assert.equal(result.confirmed.observedAt,c19Time);
  vote.decision="rejected";
  const after=await axes("BLOCKED");
  assert.equal(after.acceptance.state,"rejected");
  assert.equal(after.acceptance.observedAt,c19Time);
  assert.equal(after.accepted.state,false);
});

test("C19. R1.3 Прошлое решение приёмки не даёт нового допуска",async t=>{
  const vote={at:c19Time};
  const axes=await observedAxes(t,{acceptance:{mode:"external"}},ctx=>({acceptances:[observedVote(ctx,"eva",vote)]}));
  assert.equal((await axes("READY")).accepted.state,true);
  vote.unavailable=true;
  const after=await axes("UNKNOWN");
  assert.equal(after.acceptance.observedAt,c19Time);
  assert.equal(after.acceptance.state,"accepted");
  assert.equal(after.acceptance.known,false);
  assert.equal(after.accepted.state,false);
  assert.equal(after.confirmed.done,0);
});

for(const unavailable of [true,false]) test("C19. R1.4 Старая поставка без действующего допуска · "+unavailable,async t=>{
  const policy={delivery:{strategy:"plan",provider:"git",target:"main",maxAgeMs:10}};
  const delivery={id:"delivery",source:"git",units:["A"],author:"alice",target:"main",input:"change",output:"tree",
    authorized:true,integrated:true,complete:true,preserved:true,revoked:false,unavailable,observedAt:c19Time};
  const axes=await observedAxes(t,policy,({plan})=>({deliveries:[{...delivery,project:plan.project,plan:plan.id,
    revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy)}]}));
  const stale=await axes("UNKNOWN");
  assert.equal(stale.delivery.state,"delivered");
  assert.equal(stale.delivery.observedAt,c19Time);
  assert.equal(stale.delivery.known,false);
  assert.equal(stale.delivered.state,false);
  delivery.revoked=true;
  const revoked=await axes("BLOCKED");
  assert.notEqual(revoked.delivery.state,"delivered");
  assert.equal(revoked.delivered.state,false);
});

test("ARCH-3b. Неполные элементы workspace не подтверждают протокол с новыми суммами",async t=>{
  const {plan,receipt}=await localClosure(t);
  const statuses=[null,{project:"other"}].map(row=>{
    const copy=structuredClone(receipt);
    copy.basis.workspace=[row];
    return coreDecision.verifyClosure({plan,...reseal(copy)}).status;
  });
  assert.deepEqual(statuses,["BLOCKED","BLOCKED"]);
});
