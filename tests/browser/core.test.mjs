import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {catalog,call,ready} from "../helpers/core-public.mjs";
import {waiting} from "../helpers/core-publication.mjs";

const {chromium}=await import(process.env.PLANSTAGE_PLAYWRIGHT??"playwright");
async function open(t,core) {
  const {startUI}=await installedModule("cli/ui");
  const app=await startUI(core.root,{core});
  t.after(()=>app.close());
  const browser=await chromium.launch({channel:"chrome",headless:true});
  t.after(()=>browser.close());
  t.diagnostic("Chrome "+browser.version());
  const page=await browser.newPage({viewport:{width:1360,height:910},locale:"ru-RU"});
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error") errors.push(m.text());});
  t.after(()=>assert.deepEqual(errors,[]));
  page.setDefaultTimeout(20000);
  const b=(name,scope=page)=>scope.getByRole("button",{name,exact:true}).first();
  const idle=()=>page.locator("body:not([aria-busy])").waitFor();
  const click=async(...args)=>{await b(...args).click();await idle();};
  const form=page.locator("dialog");
  const field=name=>page.getByLabel(name,{exact:true}).first();
  const fill=(name,value)=>field(name).fill(value);
  const apply=async()=>{await click("Подтвердить",form);assert.equal(await form.isVisible(),false);};
  const size=async(width,height)=>{
    await page.setViewportSize({width,height});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  };
  await page.goto(app.url);
  await idle();
  assert.equal(new URL(page.url()).hash,"");
  return {page,idle,b,click,field,fill,form,apply,size};
}

test("P44. Обычный просмотр, разница attach и независимые состояния, два экрана, навигация с клавиатуры",async t=>{
  const {root,options,api,request,path,original,id,unit,put}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const {page,click,b,idle,field,fill,form,apply,size}=await open(t,options);
  const text=()=>page.locator("main").innerText();
  assert.match(await text(),/Реализовать API/);
  assert.match(await text(),/spec-driven/);
  assert.match(await text(),/schema.yaml/);
  await b("Подключить").focus();
  await page.keyboard.press("Enter");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  await click("Просмотреть изменения",form);
  assert.match(await form.innerText(),/stages.yaml/);
  assert.match(await form.innerText(),/1.1 T-01 Реализовать API/);
  assert.match(await form.innerText(),/1.1 Реализовать API/);
  assert.equal(readFileSync(join(root,path+"tasks.md"),"utf8"),original);
  await size(375,754);
  await apply();
  assert.match(await text(),/Черновик/);
  await click("Активировать");
  await apply();
  const direct=ready(await api.read({id,action:"status"}));
  assert.deepEqual(await page.locator("[data-next]").evaluateAll(rows=>rows.map(r=>r.dataset.next)),direct.nextActions);
  assert.match(await text(),/saved/);
  assert.equal(await b("Начать").isDisabled(),true);
  await click("Зарезервировать");
  await apply();
  assert.match(await text(),/alice/);
  await click("Начать");
  await apply();
  assert.equal((await api.read({action:"status",id})).progress[unit],"in_progress");
  for(const [w,h] of [[1360,910],[375,754]]) {
    await size(w,h);
    for(const mode of ["table","board","graph","tree","timeline","matrix","compare","markdown","list"]) {
      await field("Представление").selectOption(mode);
      await idle();
      await size(w,h);
    }
    for(const name of ["Моя работа","Планы","Исполнение","Проверки","Приёмка","История","Требования","Ревью","Поставка","Каталог","Настройки","Диагностика","Обзор"]) {
      await click(name,page.locator("nav"));
      assert.equal(await page.locator("h1").textContent(),name);
      await size(w,h);
    }
  }
  await click("EN");await click("RU");
  put("src/a","Собственные правки после begin");
  await click("Обновить");
  assert.equal(await b("Завершить задачу").isDisabled(),false);
  assert.match(await page.locator(".axes").innerText(),/В работе/);
  assert.equal(await b("Зафиксировать отказ и проверить освобождение").count(),0);
  await click("Завершить задачу");
  await apply();
  assert.equal((await api.read({action:"status",id})).progress[unit],"done");
  await page.reload();await idle();
  assert.match(await text(),/Выполнено\s*1 \/ 1/);
  await field("Представление").selectOption("markdown");
  assert.match(await text(),/- \[x\] 1\.1 T-01/);
});

test("C06. После просмотра чужая правка сохраняется, собственный граф остаётся для сверки",async t=>{
  const {root,options,put,request,path,original}=await catalog(t);
  const {click,fill,field,form}=await open(t,options);
  await click("Подключить");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  await click("Просмотреть изменения",form);
  put(path+"tasks.md",original+"\nНовая редакция\n");
  await click("Подтвердить",form);
  assert.equal(await form.isVisible(),true);
  assert.equal(await field("Граф (JSON)").inputValue(),JSON.stringify(request.graph));
  assert.match(await form.innerText(),/STALE_CHANGE/);
  assert.equal(existsSync(join(root,path+"stages.yaml")),false);
  assert.match(readFileSync(join(root,path+"tasks.md"),"utf8"),/Новая редакция/);
});

test("R20 R24. Второй сеанс не может начать до сверки оставленных изменений",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,lease,put}=await activeFinish(t,{exclusivity:"task"});
  const one=client("a"),two=client("b"),id=stamp.id,unit="T-01";
  const {createPlanStageCore}=await installedModule("application/core");
  const held=await lease(one,stamp,unit);
  const {stamp:expected}=await call(createPlanStageCore(one),{id,action:"begin",unit,expected:stamp});
  two.inspectAttempt=()=>({status:"UNKNOWN",reasons:[{code:"OFFLINE"}]});
  control.now=held.expiresAt;
  await lease(two,expected,unit);
  const {b,page,click,form}=await open(t,two);
  await click(unit);
  assert.equal(await b("Начать").isDisabled(),true);
  assert.match(await page.locator("main").innerText(),/Сверка|сверк/);
  const api=createPlanStageCore(two);
  assert.deepEqual((await api.read({id,action:"status"})).stamp,expected);
  await click("Зафиксировать отказ и проверить освобождение");
  await click("Подтвердить",form);
  assert.match(await form.innerText(),/T-02/);
  await click("Закрыть",form);
  assert.equal(ready(await api.read({id,action:"registry"})).registry.entries.length,0);
  assert.equal(ready(await api.read({id,action:"next"})).choice.id,"T-02");
  assert.equal(await b("Вернуться к очереди").count(),0);
  assert.match(await page.locator("section .panel").first().innerText(),/T-02/);
  assert.equal(await b("Начать").isDisabled(),true);
});

test("P32. Ожидание публикации без повторной отправки",async t=>{
  const {options,operationId,sent}=await waiting(t);
  const {page,click,form}=await open(t,options);
  assert.match(await page.locator("main").innerText(),/Ожидание публикации/);
  assert.match(await page.locator("main").innerText(),new RegExp(operationId));
  await click("Сверить исход");
  await click("Подтвердить",form);
  assert.match(await form.innerText(),/PUBLICATION_PENDING/);
  assert.equal(sent(),1);
});

test("N25. Отзыв голоса после активации виден в обзоре и ревью",async t=>{
  const {open:connect,options,id,request}=await catalog(t);
  let vote;
  const review={policy:{constraints:{review:{rules:[{type:"architecture",source:"user",independent:true,actions:["activate"]}]}}},
    observe:()=>({revisionFacts:{authors:["alice"],authorsComplete:true,reviewsComplete:true,reviews:vote?[vote]:[]}})};
  const api=connect(review);
  const {stamp}=await call(api,request);
  const activate={action:"activate",id,expected:stamp};
  const {scope}=ready(await api.preview(activate));
  vote={target:scope.target,principal:"bob",id:"bob",type:"architecture",source:"user",authorized:true,
    independent:true,decision:"approved",revoked:false,at:new Date().toISOString()};
  await call(api,activate);
  const {page,click}=await open(t,{...options,...review});
  const axes=page.locator(".axes");
  assert.match(await axes.innerText(),/Ревью\s*Разрешено/i);
  vote={...vote,revoked:true};
  await click("Обновить");
  assert.match(await axes.innerText(),/Ревью\s*Заблокировано/i);
  await click("Ревью",page.locator("nav"));
  assert.match(await page.locator("section").innerText(),/Заблокировано\s*QUORUM_MISSING/);
});

test("C06. Отзыв чтения между подключением и загрузкой скрывает ответ записи",async t=>{
  const {api,options,id,request}=await catalog(t);
  let hidden=false;
  const {page,click,fill,form,apply}=await open(t,{...options,observe:({id:target})=>({permissions:{read:!(hidden&&target===id)}})});
  await click("Подключить");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  await click("Просмотреть изменения",form);
  await page.route("**/api/core",async route=>{
    const response=await route.fetch();
    if(route.request().postDataJSON().method==="apply") hidden=true;
    await route.fulfill({response});
  });
  await apply();
  assert.equal(hidden,true);
  assert.equal(ready(await api.read({action:"status",id})).plan.status,"draft");
  assert.doesNotMatch(await page.locator("main").textContent(),/Реализовать API|Internal change/);
});

test("C06. Правка до просмотра запрещает подтверждение. Отзыв чтения скрывает прежние данные и оставляет диагностику",async t=>{
  let hidden=false;
  const {options,request,put,path,original}=await catalog(t);
  const {page,click,b,fill,form,apply}=await open(t,{...options,observe:()=>({permissions:{read:!hidden}})});
  await click("Подключить");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  put(path+"tasks.md",original.replace("Реализовать","Проверить"));
  await click("Просмотреть изменения",form);
  assert.match(await form.innerText(),/STALE_REVISION/);
  assert.equal(await b("Подтвердить").count(),0);
  await click("Закрыть",form);
  put(path+"tasks.md",original);
  await click("Подключить");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  await click("Просмотреть изменения",form);
  await apply();
  assert.match(await page.locator("#notice").textContent(),/Реализовать API/);
  hidden=true;
  await click("Обновить");
  assert.doesNotMatch(await page.locator("main").textContent(),/Реализовать API/);
  await click("Диагностика",page.locator("nav"));
  assert.match(await page.locator("main").innerText(),/PERMISSION_DENIED/);
});

test("C16. Без Desktop можно скопировать ограниченный контекст. Содержимое Markdown безопасно",async t=>{
  const {options,request,api,id,put,path,original}=await catalog(t);
  put(path+"tasks.md",original.replace("API","API <script>throw 1</script>"));
  const {stamp}=await call(api,request);
  await call(api,{id,action:"activate",expected:stamp});
  const {page,click,form,b,field,fill}=await open(t,options);
  assert.equal(await page.locator("main script").count(),0);
  assert.match(await page.locator("main").innerText(),/<script>/);
  await fill("Фильтр","нет совпадений");
  for(const mode of ["table","board","tree","graph","matrix","markdown","list"]) {
    await field("Представление").selectOption(mode);
    assert.equal(await b("T-01").count(),0);
  }
  await click("EN");
  assert.equal(await field("Filter").inputValue(),"нет совпадений");
  await click("RU");
  await fill("Фильтр","T-01");
  assert.ok(await b("T-01").isVisible());
  await click("Desktop");
  assert.match(await form.innerText(),/DESKTOP_NOT_CONNECTED/);
  assert.equal(await b("Поручить задачу",form).isDisabled(),true);
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  await click("Скопировать контекст",form);
  assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/Только обсуждение.*\nadd-catalog\nT-01/);
});

test("C16. Desktop не расширяет поручение. Согласие на текущие права и проверка очереди",async t=>{
  const {options,request,root,api,id,unit}=await catalog(t);
  const {stamp}=await call(api,request);
  await call(api,{id,action:"activate",expected:stamp});
  const queue=[];
  let calls=0;
  const desktop={
    probe:()=>({canOpen:true,canDiscuss:true,canImplement:true,permissions:"desktop-current",profileHash:"local"}),
    read:id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:()=>true,lookup:()=>({status:"UNKNOWN"}),
    queue:()=>({data:queue,nextCursor:null}),
    turns:()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null}),
    enqueue:()=>{calls++;return {queueId:"one"};}
  };
  const {click,b,field,fill,form}=await open(t,{...options,desktop});
  await click("Desktop");
  await fill("ID чата","bound");
  await click("Поручить задачу",form);
  assert.match(await form.innerText(),/только указанный пункт/);
  assert.match(await form.innerText(),new RegExp(unit));
  assert.equal(await b("Подтвердить",form).isDisabled(),true);
  await field("Разрешаю текущие права Desktop").check();
  queue.push({id:"one",clientUserMessageId:"other"});
  await click("Подтвердить",form);
  assert.match(await form.innerText(),/CODEX_BUSY/);
  assert.equal(calls,0);
  assert.deepEqual(Object.keys(ready(await api.read({id,action:"status"})).progress),[]);
});

test("B04 C19. Проверка, ревью, предмет приёмки, комплект и протокол закрытия",async t=>{
  const {api,options,id,unit,request}=await catalog(t);
  const result="a".repeat(64);
  const {stamp}=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:stamp});
  await call(api,{id,action:"finish",unit,expected:active.stamp});
  const {page,click,form,apply}=await open(t,{...options,outcomeFacts:{result},
    publication:{authorize:()=>true,assess:()=>({result})}});
  await click("Ревью",page.locator("nav"));
  assert.match(await page.locator("main").innerText(),/subjects/);
  await click("Проверки",page.locator("nav"));
  assert.match(await page.locator("main").innerText(),/excluded/);
  await click("Приёмка",page.locator("nav"));
  await click("Приёмка",page.locator("section"));
  await click("Просмотреть изменения",form);
  assert.match(await form.innerText(),/subject/);
  await apply();
  assert.equal(ready(await api.read({action:"history",id})).events.at(-1).type,"accept");
  await click("Закрыть план");
  assert.match(await form.innerText(),/openspec\/changes\/archive\//);
  await apply();
  const receipt=ready(await api.read({id,action:"receipt"})).receipt;
  await click("Обзор",page.locator("nav"));
  assert.match(await page.locator("main").innerText(),new RegExp(receipt.sha256));
  await page.getByLabel("Представление",{exact:true}).selectOption("markdown");
  const text=await page.locator("main").innerText();
  assert.match(text,/Выполнено\s*1 \/ 1/);
  assert.match(text,/1\.1 T-01 Реализовать API/);
  assert.doesNotMatch(text,/- \[ \] 1\.1 T-01/);
});

test("C16. Связанный черновик требует независимой проверки и отдельных согласий на текст, замысел и права",async t=>{
  const {root,options,pkg}=await catalog(t);
  const desktop={
    probe:()=>({canOpen:true,canPlan:true,canDiscuss:true,canImplement:true,permissions:"desktop-current",profileHash:"local"}),
    read:id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:()=>true,
    queue:()=>({data:[],nextCursor:null}),
    turns:()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null})
  };
  const vote={id:"bob",subject:"plan",source:"user",authorized:true,type:"architecture",
    decision:"approved",independent:true,generation:1};
  const core={...options,desktop,observe:()=>({authors:["alice"],reviews:[vote]})};
  const {page,click,b,field,fill,form,apply}=await open(t,core);
  const chat=async()=>{
    await click("Каталог",page.locator("nav"));
    await click("Desktop",page.locator("section"));
    await fill("ID чата","bound");
  };
  await chat();
  await click("Связать чат");
  await field("Разрешаю текущие права Desktop").check();
  await apply();
  const api=pkg.createCoreClient(core);
  const id="second",candidate={goal:"Проверить синхронизацию"};
  const inspection=await api.tools({tool:"desktop",mode:"preview",thread:"bound",intent:"plan",candidate,id});
  assert.equal(inspection.status,"BLOCKED");
  Object.assign(vote,{revision:inspection.designDigest,policyDigest:inspection.policyDigest});
  await chat();
  await click("Создать из чата",form);
  await fill("ID изменения",id);
  await fill("Кандидат (JSON)",JSON.stringify(candidate));
  await click("Просмотреть изменения",form);
  assert.match(await form.innerText(),/Проверить синхронизацию/);
  for(const name of ["Подтверждаю замысел","Разрешаю текущие права Desktop","Подтверждаю точный текст"]) {
    assert.equal(await b("Подтвердить",form).isDisabled(),true);
    await field(name).check();
  }
  await apply();
  assert.equal(ready(await api.read({id,action:"status"})).plan.status,"draft");
});

test("P44. Отметка OpenSpec не подменяет подтверждённый результат",async t=>{
  const {options,put,path,original}=await catalog(t);
  put(path+"tasks.md",original.replace("[ ]","[x]"));
  const {page,field}=await open(t,options);
  const text=()=>page.locator("main").innerText();
  assert.match(await text(),/Отмечено в OpenSpec\s*1 \/ 1/);
  assert.match(await text(),/Выполнено\s*0 \/ 1/);
  await field("Представление").selectOption("markdown");
  assert.match(await text(),/- \[x\] 1\.1 Реализовать API/);
});

for(const action of ["attach","revise"]) test("C06. После отзыва права остаётся исходный запрос "+action,async t=>{
  const {api,options,id,request,root,pkg}=await catalog(t);
  const {createStateClient}=await installedModule("kernel/revisions");
  const config={version:4,project:"store"};
  const state=createStateClient({root,project:"store",store:"main",policyHash:pkg.policyProof(options,config)});
  if(action==="revise") await call(api,request);
  let deny=false,intercept=true;
  const {page,click,fill,form,idle,apply}=await open(t,{...options,state:{...state,inspect:async key=>{
    const row=await state.inspect(key);
    if(intercept&&row.value?.pending.length) deny=true;
    return row;
  }},observe:()=>({permissions:{[action]:!deny}})});
  await click(action==="attach"?"Подключить":"Изменить план");
  const graph=action==="attach"?request.graph:{settings:{review:{mode:"impact"}}};
  await fill("Граф (JSON)",JSON.stringify(graph));
  await click("Просмотреть изменения",form);
  await click("Подтвердить",form);
  assert.match(await form.innerText(),/PERMISSION_DENIED/);
  const [key]=ready(await api.read({id,action:"status"})).pending;
  intercept=deny=false;
  await page.reload();await idle();
  await click("Повторить запрос");
  assert.match(await form.innerText(),new RegExp(key.operationId));
  assert.match(await form.innerText(),new RegExp(key.digest));
  assert.match(await form.innerText(),new RegExp('"action": "'+action+'"'));
  await apply();
  assert.equal(ready(await api.read({id,action:"status"})).pending.length,0);
});

test("B06. Сравнение и граф учитывают фильтр, клавиатура переводит фокус к предшественнику",async t=>{
  const {activeFinish,stage}=await import("../helpers/core-finish.mjs");
  const units=[{...stage,id:"A",criterion:"Alpha"},{...stage,id:"B",criterion:"Bravo"},
    {...stage,id:"C",criterion:"Charlie",dependsOn:[{id:"A",condition:"done"},{id:"B",condition:"delivered"}]}];
  const {client}=await activeFinish(t,{units,rows:units,settings:{delivery:{strategy:"stage",provider:"git",target:"main"}}});
  const {page,field,fill,b,click,size}=await open(t,client("worker"));
  const content=page.locator("[data-units]");
  for(const [w,h] of [[1360,910],[375,754]]) {
    await size(w,h);
    await field("Представление").selectOption("graph");
    const go=b("Перейти к предшественнику A");
    assert.equal(await go.count(),1);
    await go.press("Enter");
    assert.match(await page.locator(":focus").innerText(),/Alpha/);
    assert.equal(await page.locator("h1").innerText(),"Обзор");
    await fill("Фильтр","Charlie");
    assert.equal(await go.count(),0);
    const text=await content.innerText();
    assert.match(text,/Вне выборки/);
    assert.match(text,/A \(done\)/);
    assert.match(text,/B \(delivered\)/);
    assert.match(text,/DEPENDENCY_(PENDING|CONDITION)/);
    assert.doesNotMatch(text,/Alpha|Bravo/);
    await field("Представление").selectOption("compare");
    for(const lang of ["EN","RU"]) {
      await click(lang);
      assert.match(await content.innerText(),/Charlie/);
      assert.doesNotMatch(await content.textContent(),/Alpha|Bravo/);
      await size(w,h);
    }
    await fill("Фильтр","");
  }
});

test("B05. Выбор этапа в verify запускает один обработчик только после подтверждения",async t=>{
  const {activeFinish,stage}=await import("../helpers/core-finish.mjs");
  const units=[{...stage,id:"S1",paths:["src/a"]},{...stage,id:"S2",paths:["src/b"]}];
  const checks=units.map(({id:unit})=>({id:"check-"+unit,unit,type:"contract"}));
  const {client,root}=await activeFinish(t,{units,rows:units,checks});
  writeFileSync(join(root,"version"),"1");
  const calls=[];
  const runners=Object.fromEntries(checks.map(({id})=>[id,{version:"1",files:["version"],run:()=>{
    calls.push(id);
    return {passed:true,complete:true,observed:"Проверено "+id,artifact:"run.log",limitations:"web",
      performer:"alice",selected:1,executed:1,failed:0,skipped:0};
  }}]));
  const {page,click,field,fill,form}=await open(t,{...client("worker"),runners});
  await click("Проверки",page.locator("nav"));
  await click("Запустить проверки");
  await field("Режим").selectOption("stage");
  await fill("Область","S1");
  await click("Просмотреть изменения",form);
  assert.deepEqual(calls,[]);
  assert.match(await form.innerText(),/check-S1/);
  await click("Подтвердить",form);
  assert.deepEqual(calls,["check-S1"]);
  assert.match(await form.innerText(),/Проверено check-S1/);
  assert.match(await form.innerText(),/check-S2/);
});

for(const change of ["перестановка","удаление"]) test("P44. Нарушение привязки OpenSpec · "+change,async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,put,read}=await activeFinish(t,{exclusivity:"task"});
  const worker=client("worker");
  const {page,click,b}=await open(t,worker);
  assert.equal(await b("T-01").count(),1);
  const source=read(worker).toString("utf8");
  const [header,title,first,tail,second,rest]=source.split("\r\n");
  const reordered=[header,title,second.replace("[ ]","[x]"),rest,...change==="перестановка"?[first,tail]:[]];
  put("tasks.md",reordered.join("\r\n")+"\r\n");
  await click("Обновить");
  assert.equal(await b("T-01").count(),0);
  assert.equal(await b("Зарезервировать").count(),0);
  assert.equal(await b("Изменить план").isEnabled(),true);
  const current=await page.locator("[data-current-tasks]").innerText();
  assert.match(current,/Требуется пересмотр/);
  assert.match(current,/\[x\] 1\.2 T-02/);
  assert.doesNotMatch(current,/\[x\] 1\.1 T-01/);
  assert.equal(current.includes("1.1 T-01"),change==="перестановка");
});

test("C06. Переход на доступный план B при отзыве чтения A сохраняет повтор A",async t=>{
  const {api,options,id,request,root,pkg}=await catalog(t);
  const {createStateClient}=await installedModule("kernel/revisions");
  const state=createStateClient({root,project:"store",store:"main",policyHash:pkg.policyProof(options,{version:4,project:"store"})});
  const other="available";
  await call(api,{action:"create",id:other});
  let deny=false,intercept=true;
  const {page,click,fill,field,form,idle,apply}=await open(t,{...options,state:{...state,inspect:async key=>{
    const row=await state.inspect(key);
    if(intercept&&key.id===id&&row.value?.pending.length) deny=true;
    return row;
  }},observe:({id:target})=>({permissions:{read:!(deny&&target===id)}})});
  const select=async name=>{await field("Изменение").selectOption(name);await idle();};
  await select(id);
  await click("Подключить");
  await fill("Граф (JSON)",JSON.stringify(request.graph));
  await click("Просмотреть изменения",form);
  await click("Подтвердить",form);
  assert.match(await form.innerText(),/PERMISSION_DENIED/);
  await click("Закрыть",form);
  assert.equal(await field("Изменение").inputValue(),other);
  const [key]=ready(await api.read({id,action:"status"})).pending;
  intercept=deny=false;
  await page.reload();await idle();
  await select(id);
  await click("Повторить запрос");
  assert.match(await form.innerText(),new RegExp(key.operationId));
  assert.match(await form.innerText(),new RegExp(key.digest));
  await apply();
  assert.equal(ready(await api.read({id,action:"status"})).pending.length,0);
  assert.match(await page.locator("#notice").textContent(),/Реализовать API/);
  deny=true;
  await select(other);
  assert.equal(await field("Изменение").inputValue(),other);
  assert.doesNotMatch(await page.locator("main").textContent(),/Реализовать API|Internal change/);
});
