import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createPlanStageCore} from "../../dist/index.js";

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
  const {api}=fixture(t,{runners:{C:{version:"1",run:async()=>({passed:true,observed:"ok",selected:1,executed:1})}}});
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
  const {root,api}=fixture(t,{runners:{C:{version:"1",fresh:true,run:async()=>({passed,observed:"actual",selected:1,executed:1})}}});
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
  const {api,root}=fixture(t,{policy:{acceptance:{mode:"manual"}},sources:{native:{type:"native",path:"rules.yaml"}}});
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
  const policy={review:{plan:{required:true,sources:["user"],quorum:2}}};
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
    const policy={review:{plan:{required:true,sources:["user"]}}};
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
