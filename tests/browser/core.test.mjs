import test from "node:test";
import assert from "node:assert/strict";
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {startUI} from "../../dist/cli/ui.mjs";
import {createPlanStageCore,createExtensions,coreDecision} from "../../dist/index.js";

// Запуск отдельно от npm test. Нужны Playwright и локальный Chrome.
const {chromium}=await import(process.env.PLANSTAGE_PLAYWRIGHT??"playwright");
async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-web-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const browser=await chromium.launch({channel:"chrome",headless:true});
  t.after(()=>browser.close());
  t.diagnostic("Chrome "+browser.version());
  return {browser,root,errors:[]};
}

async function start(t,core={}) {
  const {root,browser,errors}=await setup(t);
  const api=createPlanStageCore({root,...core});
  const app=await startUI(root,{core});
  t.after(()=>app.close());
  const page=await browser.newPage({viewport:{width:1360,height:910},locale:"ru-RU"});
  page.on("pageerror",e=>errors.push(String(e)));
  page.on("console",m=>{ if(m.type()==="error") errors.push(m.text()); });
  page.setDefaultTimeout(10000);
  const b=(name,scope=page)=>scope.getByRole("button",{name,exact:true}).first();
  const click=async(...args)=>b(...args).click();
  const fill=(name,value)=>page.getByLabel(name,{exact:true}).fill(value);
  const idle=()=>page.locator("body:not([aria-busy])").waitFor();
  const apply=async()=>{
    await click("Подтвердить");
    await idle();
    assert.equal(await page.locator("dialog").isVisible(),false);
  };
  const preview=async()=>{await click("Просмотреть изменения");await apply();};
  const check=async()=>await api.read({action:"status",id:"timer"});
  await page.goto(app.url);
  await idle();
  await b("+ Новый план").focus();
  await page.keyboard.press("Enter");
  await fill("ID плана (необязательно)","timer");
  await fill("Название","Настроить таймер сессии");
  await fill("Цель","Увеличить время ожидания до 60 секунд");
  await fill("Название шага","Настроить предупреждение об истечении времени");
  await page.getByLabel("Тип",{exact:true}).selectOption("stage");
  await click("+ Добавить шаг");
  await page.getByLabel("Название шага",{exact:true}).last().fill("<script>alert(1)</script>");
  await preview();
  assert.equal((await check()).next.id,"T-01");
  return {page,root,errors,idle,b,click,fill,preview,apply,check};
}

test("Два размера экрана, навигация, блокировка, приёмка и перезапуск",async t=>{
  const {page,errors,idle,b,click,fill,preview,apply,check}=await start(t);
  await click("Начать");
  await apply();
  assert.equal((await check()).plan.units[0].progress,"in_progress");
  await click("Приостановить");
  await fill("Причина","Ждём доступа");
  await preview();
  assert.equal((await check()).eligible[0].status,"BLOCKED");
  assert.equal(await b("Завершить",page.locator(".card").first()).isDisabled(),true);
  for(const [width,height] of [[1360,910],[375,754]]) {
    await page.setViewportSize({width,height});
    await idle();
    for(const mode of ["table","board","graph","tree","timeline","matrix","compare","markdown","list"]) {
      await page.getByLabel("Представление",{exact:true}).selectOption(mode);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,mode);
    }
    for(const name of ["Моя работа","Планы","Исполнение","Проверки","Приёмка","История","Требования","Ревью","Поставка","Каталог","Настройки","Диагностика","Обзор"]) {
      const nav=page.locator("nav");
      if(!await b(name,nav).isVisible()) await nav.locator("summary").click();
      await click(name,nav);
      assert.equal(await page.locator("h1").textContent(),name);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,name);
    }
  }
  await click("Возобновить");
  await fill("Причина","Доступ получен");
  await preview();
  await click("Завершить");
  await apply();
  await click("Завершить");
  await apply();
  assert.equal((await check()).plan.units[1].progress,"done");
  await click("EN"); await click("RU");
  await page.setViewportSize({width:1280,height:800});
  await page.locator("nav summary").click();
  if(!await b("Ревью").isVisible()) await page.locator("nav summary").click();
  await click("Ревью");await click("Одобрить");await preview();
  await click("Приёмка");await click("Приёмка",page.locator("section"));await preview();
  await click("Закрыть план");await preview();
  assert.equal((await check()).plan.status,"completed");
  await page.reload();await idle();
  assert.equal(await page.locator("h1").textContent(),"Обзор");
  assert.deepEqual(errors,[]);
});

test("Защита просмотра, требования, проверки и перемещение карточки",async t=>{
  const core={sources:{main:{type:"native",path:"rules.yaml"}},policy:{requirements:{manual:true,sync:"manual"}},
    runners:{C:{version:"1",noFilesReason:"Проверяется модель таймера",run:async()=>({passed:true,observed:"ok",selected:1,executed:1,skipped:0,failed:0})}}};
  const {page,root,errors,idle,click,fill,preview,apply,check}=await start(t,core);
  await click("Начать");
  await idle();
  appendFileSync(root+"/docs/plans/timer.md","\nРучная правка\n");
  await click("Подтвердить");await idle();
  assert.match(await page.locator("dialog").innerText(),/STALE_PREVIEW/);
  await click("Закрыть");
  await click("Обновить");await idle();
  await click("Проверки");await click("Добавить проверку");
  await fill("ID","C");await fill("Причина","Тест");await preview();
  await page.locator("nav summary").click();
  await click("Требования");
  await click("Новое правило");
  await fill("ID изменения","delta");await fill("Источник","main");
  await fill("Область","session");await fill("ID правила","timer");
  await fill("Требование","Увеличить время");await fill("Когда","Сеанс идёт");
  await fill("Ожидаемый результат","Таймер на экране");await fill("Причина","Тест");
  await preview();
  await click("Синхронизировать");await apply();
  assert.match(readFileSync(root+"/rules.yaml","utf8"),/Таймер на экране/);
  await click("Проверки");await click("Запустить проверки"); await apply();
  await click("Исполнение");
  await page.getByLabel("Представление",{exact:true}).selectOption("markdown");
  assert.match(await page.locator("section").innerText(),/Ручная правка/);
  await page.getByLabel("Представление",{exact:true}).selectOption("board");
  await page.locator("[draggable=true]").first().dragTo(page.locator(".lane").nth(1));await apply();
  assert.equal((await check()).plan.units[0].progress,"in_progress");
  assert.deepEqual(errors,[]);
});

test("Владелец и второй пользователь получают разные решения",async t=>{
  const {root,browser,errors}=await setup(t);
  const policy={coordination:{mode:"single-owner",identity:"local"}};
  const owner={id:"alice"};
  const api=createPlanStageCore({root,actor:owner,policy});
  const input={action:"create",goal:"60s",units:[{id:"ST-01",kind:"stage",title:"Timer"}]};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  const revise={action:"revise",id:(await api.read()).plans[0].id,reason:"Точность",
    change:{units:[{...input.units[0],title:"Timer 60s"}]}};
  const view=await api.preview(revise);
  assert.equal((await api.apply({...revise,operationId:view.operationId,digest:view.digest})).status,"READY");
  let enqueueCalls=0;
  const desktop={
    probe:async()=>({profileHash:"local",canOpen:false,canDiscuss:false,canImplement:true}),
    read:async id=>({id,cwd:root,status:{type:"idle"}}),
    confirmIntent:async(thread,intent)=>thread==="bound"&&intent==="implement",
    enqueue:async()=>{enqueueCalls++;return {queueId:"q"};},lookup:async()=>({status:"UNKNOWN"})
  };
  for(const id of ["alice","bob"]) {
    const app=await startUI(root,{core:{actor:{id},policy,desktop}});
    try{
      const page=await browser.newPage({viewport:{width:1080,height:840}});
      page.on("pageerror",e=>errors.push(String(e)));
      page.setDefaultTimeout(10000);
      await page.goto(app.url);
      const card=page.locator(".card").filter({hasText:"ST-01"}).first();
      assert.equal(await card.getByRole("button",{name:"Начать"}).isEnabled(),id==="alice");
      await page.getByRole("button",{name:"Моя работа"}).click();
      const scope=await page.locator("section").innerText();
      assert.match(scope,/alice/);
      assert.match(scope,/ST-01/);
      assert.match(scope,/Назначение не требуется/);
      assert.equal(await page.getByRole("button",{name:"Начать"}).isEnabled(),id==="alice");
      if(id==="bob") assert.match(scope,/NOT_OWNER/);
      await card.getByRole("button",{name:"Контекст"}).click();
      const dialog=page.locator("dialog");
      await dialog.waitFor();
      if(id==="alice") {
        await dialog.getByText("Desktop",{exact:true}).click();
        await dialog.getByLabel("ID чата").fill("bound");
        await dialog.getByRole("button",{name:"Проверить доступ"}).click();
        await dialog.getByRole("button",{name:"Подтвердить"}).waitFor();
        assert.match(await dialog.innerText(),/"claimRequired": false/);
        assert.match(await dialog.innerText(),/ST-01/);
      } else {
        assert.match(await dialog.innerText(),/NOT_OWNER/);
        assert.equal(await dialog.getByLabel("ID чата").count(),0);
      }
      await dialog.getByRole("button",{name:"Закрыть"}).click();
      assert.equal(enqueueCalls,0);
      await page.getByLabel("Представление",{exact:true}).selectOption("compare");
      await page.getByLabel("Назначение",{exact:true}).selectOption("mine");
      assert.equal(await page.locator("section table code").count(),id==="alice"?1:0);
      if(id==="bob") assert.match(await page.locator("section").innerText(),/Совпадений нет/);
      await page.close();
    } finally {app.close();}
  }
  assert.deepEqual(errors,[]);
});

test("У родителя недоступно завершение, видна причина и назначение",async t=>{
  const {root,browser}=await setup(t);
  const api=createPlanStageCore({root});
  const input={action:"create",id:"tree",goal:"Улучшить поиск",
    units:[{id:"P",kind:"stage",title:"Родитель"},{id:"C",title:"Индекс",parent:"P"}]};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  const app=await startUI(root,{core:{}});
  t.after(()=>app.close());
  const page=await browser.newPage({locale:"ru-RU"});
  page.setDefaultTimeout(10000);
  await page.goto(app.url);
  await page.locator("body:not([aria-busy])").waitFor();
  for(const [width,height] of [[1360,910],[375,754]]) {
    await page.setViewportSize({width,height});
    await page.reload();
    const card=page.locator(".card").filter({hasText:"Родитель"}).first();
    assert.equal(await card.getByRole("button",{name:"Завершить",exact:true}).isDisabled(),true);
    assert.match(await card.innerText(),/CHILDREN_PENDING/);
    assert.match(await card.innerText(),/СВОБОДНО/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  await page.close();
});

test("Ревью показывает те же строки, что API и CLI, различает равенство, фильтр и отсутствие истории",async t=>{
  const {root,browser}=await setup(t);
  const api=createPlanStageCore({root});
  const id="session",revisions=[];
  for(const params of [{action:"create",goal:"60",title:"Сессия",tasks:["Таймер"]},
    {action:"revise",change:{title:"Сессия 2"},reason:"Название"},
    {action:"revise",change:{workflow:"guided"},reason:"Процесс"}]) {
    const {digest,operationId}=await api.preview({id,...params});
    const result=await api.apply({id,...params,operationId,digest});
    assert.equal(result.status,"READY",JSON.stringify(result));
    revisions.push(result.plan.history.at(-1).revision);
  }
  const input={id,baseRevision:revisions[0],targetRevision:revisions[1]};
  const ids=result=>result.changed.map(r=>r.kind+" · "+r.id);
  const expected=ids(await api.read({action:"compare",...input}));
  assert.deepEqual(expected,["plan · title"]);
  const bin=fileURLToPath(new URL("../../bin/planstage.mjs",import.meta.url));
  assert.deepEqual(ids(JSON.parse(execFileSync(process.execPath,[bin,"core","compare","--json"],
    {cwd:root,input:JSON.stringify(input)}))),expected);
  const app=await startUI(root,{core:{}});
  t.after(()=>app.close());
  const page=await browser.newPage({locale:"ru-RU"});
  page.setDefaultTimeout(10000);
  await page.goto(app.url);
  await page.locator("body:not([aria-busy])").waitFor();
  for(const [width,height] of [[1360,910],[375,754]]) {
    await page.setViewportSize({width,height});
    await page.reload();
    await page.getByLabel("Представление",{exact:true}).selectOption("compare");
    const content=page.locator("section");
    assert.match(await content.innerText(),/plan · workflow/);
    await page.getByLabel("Найти шаг",{exact:true}).fill("Таймер");
    assert.match(await content.innerText(),/Совпадений нет/);
    await page.locator("nav summary").click();
    await page.getByRole("button",{name:"Ревью",exact:true}).click();
    const choose=async(name,value)=>{
      await page.getByLabel(name,{exact:true}).selectOption(value);
      await page.locator("body:not([aria-busy])").waitFor();
    };
    await choose("Базовая редакция",revisions[0]);
    await choose("Целевая редакция",revisions[1]);
    assert.deepEqual(await content.locator("table code").allTextContents(),expected);
    for(const name of ["Одобрить","Отклонить"])
      assert.equal(await content.getByRole("button",{name,exact:true}).isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await choose("Базовая редакция",revisions[1]);
    assert.match(await content.innerText(),/Различий нет/);
    await choose("Базовая редакция","accepted");
    assert.match(await content.innerText(),/REVISION_UNAVAILABLE/);
    assert.doesNotMatch(await content.innerText(),/Различий нет/);
  }
  rmSync(join(root,".planstage/local-v5"),{recursive:true});
  await page.reload();
  await page.getByLabel("Представление",{exact:true}).selectOption("compare");
  assert.match(await page.locator("section").innerText(),/Нет предыдущего снимка/);
  assert.doesNotMatch(await page.locator("section").innerText(),/Различий нет/);
});

test("Ревью не подтверждает параллельную правку, которой не было на экране",async t=>{
  const {root,page,click,idle,check}=await start(t);
  await page.locator("nav summary").click();
  await click("Ревью");
  await click("Одобрить");
  const api=createPlanStageCore({root});
  const {plan}=await check();
  const edit={action:"revise",id:plan.id,reason:"Ещё шаг",change:{units:[...plan.units,{id:"C",title:"Звук"}]}};
  const {digest,operationId}=await api.preview(edit);
  assert.equal((await api.apply({...edit,digest,operationId})).status,"READY");
  await click("Просмотреть изменения");
  await idle();
  const dialog=page.locator("dialog");
  assert.equal(await dialog.getByRole("button",{name:"Подтвердить"}).isVisible(),false);
  assert.match(await dialog.innerText(),/Редакция изменилась/);
  assert.equal((await check()).reviews.length,0);
  await click("Обновить",dialog);
  await idle();
  assert.match(await page.locator("section").innerText(),/units · C/);
  await click("Одобрить");
  await click("Просмотреть изменения");
  await click("Подтвердить");
  await idle();
  assert.equal((await check()).reviews.length,1);
});

test("Новый сеанс показывает снятую задачу, замечание и отзыв чтения",async t=>{
  const {root,browser}=await setup(t);
  let allowed=true;
  const observe=()=>({permissions:{read:allowed}});
  const api=createPlanStageCore({root,observe});
  const id="session";
  for(const params of [{action:"create",goal:"Сохранить сессию",units:[{id:"A",title:"Сессия"},{id:"B",title:"Окно"}]},
    {action:"review",decision:"approved",remarks:[{id:"r1",text:"Обсудить цвет",required:false}]},
    {action:"retire",unit:"B",reason:"Убрали окно"}]) {
    const {digest,operationId}=await api.preview({id,...params});
    const result=await api.apply({id,...params,operationId,digest});
    assert.equal(result.status,"READY",JSON.stringify(result));
  }
  for(const [width,height] of [[1360,910],[375,754]]) {
    allowed=true;
    const app=await startUI(root,{core:{observe}});
    const page=await browser.newPage({viewport:{width,height}});
    try {
      page.setDefaultTimeout(10000);
      await page.goto(app.url);
      await page.getByLabel("Представление",{exact:true}).selectOption("compare");
      const content=page.locator("section");
      assert.match(await content.innerText(),/units · B/);
      const nav=page.locator("nav");
      await nav.locator("summary").click();
      await nav.getByRole("button",{name:"Ревью",exact:true}).click();
      assert.match(await content.innerText(),/Обсудить цвет/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      allowed=false;
      await page.getByRole("button",{name:"Обновить",exact:true}).click();
      await page.locator("body:not([aria-busy])").waitFor();
      assert.match(await content.innerText(),/PERMISSION_DENIED/);
      assert.doesNotMatch(await content.innerText(),/Обсудить цвет|Сохранить сессию/);
    } finally {await page.close();app.close();}
  }
});

test("Ревью документа и тип проверки видны до подтверждения",async t=>{
  const {page,click,fill,preview,idle,check}=await start(t);
  await page.locator("nav summary").click();
  await click("Каталог");
  await click("Документы");
  await fill("documents · JSON",JSON.stringify({design:"Таймер без прерываний"}));
  await fill("Причина","Описание таймера");
  await preview();
  await click("Ревью");
  await click("Одобрить");
  await page.getByLabel("Тип ревью",{exact:true}).selectOption("architecture");
  await page.getByLabel("Предмет ревью",{exact:true}).selectOption({label:"document · design"});
  await page.locator("dialog summary").filter({hasText:"Замечания и ответы"}).click();
  await fill("Замечание","Уточнить время");
  await click("Просмотреть изменения");
  await idle();
  assert.match(await page.locator("dialog").innerText(),/architecture/);
  await click("Подтвердить");
  await idle();
  const review=(await check()).reviews.at(-1);
  assert.equal(review.scope.kind,"document");
  assert.equal(review.scope.id,"design");
  assert.equal(review.type,"architecture");
  assert.equal(review.remarks[0].text,"Уточнить время");
});

test("B04. Приёмка показывает предмет и замену решения",async t=>{
  const {page,errors,click,apply,preview,check}=await start(t,{policy:{acceptance:{mode:"manual"}}});
  await click("Завершить");await apply();
  await click("Приёмка");
  for(const decision of ["approved","rejected"]) {
    await click("Приёмка",page.locator("section"));
    await page.getByLabel("Предмет приёмки",{exact:true}).selectOption({label:"stage · T-01"});
    await page.getByLabel("Решение",{exact:true}).selectOption(decision);
    await preview();
  }
  const {acceptances}=await check();
  assert.deepEqual(acceptances.map(r=>[r.scope.kind,r.scope.id,r.decision,r.superseded]),
    [["stage","T-01","approved",true],["stage","T-01","rejected",false]]);
  assert.match(await page.locator("section").first().innerText(),/stage · T-01/);
  assert.deepEqual(errors,[]);
});

test("B05. Объяснение выбора по этапу и запуск одной проверки",async t=>{
  const calls=[];
  const runner={version:"1",noFilesReason:"Модель",run:({id})=>{calls.push(id);return {passed:true,observed:"OK"};}};
  const {page,errors,click,apply,idle}=await start(t,{runners:{CA:runner,CB:runner},
    policy:{checks:{rules:[{id:"CA",type:"lint",required:true,unit:"T-01"},{id:"CB",type:"lint",required:true,unit:"T-02"}]}}});
  const scope=async()=>{
    await page.getByLabel("Область проверок").selectOption("stage");
    await page.getByLabel("Фокус проверок").selectOption("T-01");
  };
  await click("Проверки");
  await scope();
  await click("Объяснить выбор");
  await idle();
  const dialog=page.locator("dialog");
  assert.match(await dialog.innerText(),/Выбраны[\s\S]*CA[\s\S]*Исключены[\s\S]*CB[\s\S]*вне области/);
  await apply();
  assert.deepEqual(calls,[]);
  await scope();
  await click("Запустить проверки");
  await apply();
  assert.deepEqual(calls,["CA"]);
  assert.deepEqual(errors,[]);
});

test("Исследование без плана, подтверждённая карта Markdown и следующий документ",async t=>{
  const {root,browser,errors}=await setup(t);
  const core={sources:{catalog:{type:"native",path:"rules.yaml"}},
    policy:{workflow:"spec-driven",templates:{proposal:"Предложение для {{goal}}"}}};
  const api=createPlanStageCore({root,...core});
  const app=await startUI(root,{core});
  t.after(()=>app.close());
  const source="Ручная заметка\n- [x] Сверить\n- [ ] Сверить\n";
  appendFileSync(join(root,"ideas.md"),source);
  appendFileSync(join(root,"rules.yaml"),JSON.stringify({rules:[{id:"timer",area:"api",text:"Ждать минуту",
    scenarios:[{id:"open",when:"Open",then:"OK"}]}]}));
  const page=await browser.newPage({locale:"ru-RU"});
  page.setDefaultTimeout(5000);
  page.on("pageerror",error=>errors.push(String(error)));
  const idle=()=>page.locator("body:not([aria-busy])").waitFor();
  const click=async name=>{await page.getByRole("button",{name,exact:true}).first().click();await idle();};
  const field=name=>page.getByLabel(name,{exact:true});
  await page.goto(app.url);
  await idle();
  await click("Планы");
  await click("Исследовать");
  await field("Правила и решения").fill("Ждать");
  await click("Найти");
  await page.getByText("Ждать минуту",{exact:true}).first().waitFor();
  await click("Закрыть");
  await click("Импорт Markdown");
  await field("Путь к Markdown").fill("ideas.md");
  await click("Предложить ID");
  await page.getByText("AMBIGUOUS_IMPORT",{exact:true}).first().waitFor();
  await field("ID строки 2").fill("first");
  await field("ID строки 3").fill("second");
  await field("Цель").fill("Таймер");
  await click("Просмотреть изменения");
  assert.equal((await api.read()).plans.length,0);
  await click("Подтвердить");
  const {id,status}= (await api.read()).plans[0];
  assert.equal(status,"draft");
  assert.deepEqual((await api.read({action:"status",id})).plan.units.map(u=>[u.id,u.progress]),[["first","pending"],["second","pending"]]);
  assert.equal(readFileSync(join(root,"ideas.md"),"utf8"),source);
  await click("Продолжить планирование");
  await click("Открыть proposal");
  const document=field("Текст документа");
  assert.equal(await document.inputValue(),"Предложение для Таймер");
  await document.fill("Добавить таймер");
  await field("Причина").fill("Начало");
  await click("Просмотреть изменения");
  await click("Подтвердить");
  const plan=(await api.read({action:"status",id})).plan;
  assert.equal(plan.documents.proposal,"Добавить таймер");
  assert.match(plan.documents.imported.text,/Ручная заметка/);
  const revision={action:"revise",id,change:{documents:{...plan.documents,decisions:"Ждать на сервере"}},reason:"Выбор"};
  const {operationId,digest}=await api.preview(revision);
  assert.equal((await api.apply({...revision,operationId,digest})).status,"READY");
  await click("Планы");
  await click("Исследовать");
  await field("Правила и решения").fill("Ждать");
  await click("Найти");
  await page.getByText("Ждать на сервере",{exact:true}).first().waitFor();
  assert.deepEqual(errors,[]);
});

test("Каталог показывает форму каждого маршрута или причину и доступную альтернативу",async t=>{
  const {page,errors,idle,root,click}=await start(t);
  const api=createPlanStageCore({root});
  const catalog=await api.read({action:"catalog"});
  await page.locator("nav summary").click();
  await click("Каталог");
  await page.getByText("Доступность и параметры",{exact:true}).click();
  const body=page.locator("section details").first();
  const dialog=page.locator("dialog");
  for(const op of catalog.operations) {
    if(!op.available) {
      const row=body.locator(".card").filter({has:page.getByText(op.id,{exact:true})});
      assert.ok(await row.getByText(op.reasons[0].code,{exact:true}).isVisible());
      assert.ok(await row.getByRole("button",{name:op.alternatives[0],exact:true}).isEnabled());
      continue;
    }
    await click(op.id,body);
    assert.ok(await dialog.getByLabel("Параметры · JSON",{exact:true}).isVisible(),op.id);
    assert.ok(await dialog.locator("form button").isEnabled(),op.id);
    await click("Закрыть",dialog);
  }
  await click("evaluate",body);
  await dialog.getByLabel("Параметры · JSON").fill(JSON.stringify({id:"timer",operation:"begin",unit:"T-01"}));
  await click("Запросить просмотр",dialog);
  await idle();
  assert.match(await dialog.innerText(),/READY/);
  await click("Закрыть",dialog);
  await click("block",body);
  await dialog.getByLabel("Параметры · JSON").fill(JSON.stringify({id:"timer",reason:"Зависимость"}));
  await click("Просмотреть изменения",dialog);
  await idle();
  assert.equal((await api.read({action:"status",id:"timer"})).plan.status,"active");
  await click("Подтвердить",dialog);
  await idle();
  assert.equal((await api.read({action:"status",id:"timer"})).plan.status,"blocked");
  assert.deepEqual(errors,[]);
});

test("B06. Редактор планирования не заменяет параллельную правку чужого документа",async t=>{
  const {root,click,idle,fill,page,check,errors}=await start(t);
  const api=createPlanStageCore({root});
  async function revise(decisions) {
    const input={id:"timer",action:"revise",reason:"Уточнение",change:{workflow:"spec-driven",documents:{decisions}}};
    const {digest,operationId}=await api.preview(input);
    assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  }
  await revise("Первая редакция");
  await click("Продолжить планирование");
  await click("Открыть proposal");
  await fill("Текст документа","Предложение");
  await fill("Причина","Требования");
  await revise("Вторая редакция");
  await click("Просмотреть изменения");
  await idle();
  assert.match(await page.locator("dialog").innerText(),/STALE_REVISION/);
  assert.equal(await page.getByRole("button",{name:"Подтвердить",exact:true}).count(),0);
  assert.equal((await check()).plan.documents.decisions,"Вторая редакция");
  assert.deepEqual(errors,[]);
});

for(const vote of ["review","accept"]) test("B06. Каталог показывает локальный голос и предмет "+vote,async t=>{
  const {page,errors,idle,click,apply,check}=await start(t,{policy:{acceptance:{mode:"manual"}}});
  for(let i=0;i<2;i++) {await click("Завершить");await apply();}
  await page.locator("nav summary").click();
  await click("Каталог");
  await page.getByText("Доступность и параметры",{exact:true}).click();
  const dialog=page.locator("dialog");
  await click(vote,page.locator("section details").first());
  await click("Просмотреть изменения",dialog);
  await idle();
  assert.match(await dialog.innerText(),/Голос.*Одобрить.*plan · timer/s);
  const records=vote==="review"?"reviews":"acceptances";
  assert.equal((await check())[records].length,0);
  await apply();
  assert.equal((await check())[records][0].decision,"approved");
  assert.deepEqual(errors,[]);
});

async function resize(page,width,height) {
  await page.setViewportSize({width,height});
  await page.locator("nav > button").first().waitFor({state:width===375?"detached":"visible"});
}

async function matrix(t) {
  const {root,browser,errors}=await setup(t);
  const policy={coordination:{mode:"planned",registry:"local",planned:{A:"alice",B:"bob",C:"alice"}}};
  const workspace=({plan})=>({projects:[{id:plan.project},{id:"hidden-project",access:false,title:"Private project"}],
    links:[{type:"depends-on",condition:"verified",from:{project:plan.project,plan:plan.id,kind:"task",id:"B"},
      to:{project:"hidden-project",plan:"secret-plan",kind:"task",id:"secret-id",title:"Secret title"}}]});
  const core={actor:{id:"alice"},policy,workspace};
  const api=createPlanStageCore({root,...core});
  const units=[{id:"A",title:"Alpha"},{id:"B",title:"Bravo"},{id:"C",title:"Charlie",dependsOn:[{id:"A",condition:"verified"}]}];
  for(const params of [{action:"create",goal:"Matrix",units},
    {action:"revise",reason:"Update",change:{units:units.map(u=>({...u,title:u.title+" 2"}))}}]) {
    const input={id:"matrix",...params};
    const {digest,operationId}=await api.preview(input);
    const result=await api.apply({...input,digest,operationId});
    assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  }
  const status=await api.read({action:"status",id:"matrix"});
  assert.doesNotMatch(JSON.stringify(status),/hidden-project|secret-plan|secret-id|Secret title|Private project/);
  const app=await startUI(root,{core});
  t.after(()=>app.close());
  const page=await browser.newPage({locale:"ru-RU"});
  page.setDefaultTimeout(5000);
  page.on("pageerror",error=>errors.push(String(error)));
  const idle=()=>page.locator("body:not([aria-busy])").waitFor();
  await page.goto(app.url);
  await idle();
  const b=(name,scope=page)=>scope.getByRole("button",{name,exact:true}).first();
  const nav=page.locator("nav");
  const open=async name=>{
    if(!await b(name,nav).isVisible()) await nav.locator("summary").press("Enter");
    await b(name,nav).press("Enter");
    assert.equal(await page.locator("h1").textContent(),name);
  };
  return {page,b,open,idle,errors,content:page.locator("section")};
}

test("B06. Один фильтр во всех видах, в том числе при смене языка",async t=>{
  const {page,b,open,errors,content}=await matrix(t);
  for(const [width,height] of [[1360,910],[375,754]]) {
    await resize(page,width,height);
    await open("Моя работа");
    await page.getByLabel("Назначение",{exact:true}).selectOption("mine");
    await page.getByLabel("Представление",{exact:true}).selectOption("compare");
    for(const en of [true,false]) {
      await b(en?"EN":"RU").press("Enter");
      const mode=page.getByLabel(en?"View":"Представление",{exact:true});
      const assignment=page.getByLabel(en?"Assignment":"Назначение",{exact:true});
      assert.deepEqual(await content.locator("table code").allTextContents(),["units · A","units · C"]);
      for(const [choice,expected] of [["mine",["Alpha","Charlie"]],["other",["Bravo"]]]) {
        await assignment.selectOption(choice);
        for(const view of ["compare","list","table","board","tree","timeline","matrix","markdown","graph"]) {
          await mode.selectOption(view);
          const text=await content.innerText();
          assert.deepEqual(["Alpha","Bravo","Charlie"].filter(word=>text.includes(word)),expected,view+" "+choice);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,view);
        }
      }
      await assignment.selectOption("mine");
      await mode.selectOption("compare");
    }
  }
  assert.deepEqual(errors,[]);
});

test("B06. Выбор зависимости с клавиатуры и граница выборки",async t=>{
  const {page,b,open,errors,content}=await matrix(t);
  for(const [width,height] of [[1360,910],[375,754]]) {
    await resize(page,width,height);
    for(const en of [false,true]) {
      if(en) await b("EN").press("Enter");
      await open(en?"Execution":"Исполнение");
      await page.getByLabel(en?"View":"Представление",{exact:true}).selectOption("graph");
      const name=en?"Go to predecessor A":"Перейти к предшественнику A";
      assert.equal(await b(name,content).isVisible(),true);
      await b(name,content).press("Enter");
      assert.match(await page.locator(":focus").innerText(),/Alpha/);
      assert.match(await content.innerText(),/CLAIM_REQUIRED/);
      const textView=content.getByText(en?"Dependencies as text":"Связи текстом",{exact:true});
      await textView.press("Enter");
      assert.match(await content.locator("ul").innerText(),/C .* A .*\(verified\) .*DEPENDENCY_CONDITION/);
      assert.match(await content.innerText(),/DEPENDENCY_UNKNOWN/);
      assert.doesNotMatch(await content.innerText(),/hidden-project|secret-plan|Secret title/);
      const search=page.getByLabel(en?"Find a step":"Найти шаг",{exact:true});
      await search.fill("Charlie");
      const text=await content.innerText();
      assert.match(text,en?/Requires verification of A \(verified\)/:/Требуется проверка A \(verified\)/);
      assert.match(text,/DEPENDENCY_CONDITION/);
      assert.match(text,en?/Outside filter/:/Вне выборки/);
      assert.doesNotMatch(text,/Alpha/);
      assert.equal(await b(name,content).count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      if(en) await b("RU").press("Enter");
    }
  }
  assert.deepEqual(errors,[]);
});

test("B06. Клавиатурные действия и причины отказа в 13 разделах",async t=>{
  const {root,page,b,idle,errors,check}=await start(t);
  const scope=page.locator("section"),dialog=page.locator("dialog"),nav=page.locator("nav");
  for(const [width,height] of [[1360,910],[375,754]]) for(const en of [false,true]) {
    const lang=(ru,english)=>en?english:ru;
    await resize(page,width,height);
    if(await b(en?"EN":"RU").isVisible()) await b(en?"EN":"RU").press("Enter");
    const open=async (ru,english)=>{
      const name=lang(ru,english);
      if(!await b(name,nav).isVisible()) await nav.locator("summary").press("Enter");
      await b(name,nav).press("Enter");
      assert.equal(await scope.locator("h1").textContent(),name);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,name);
    };
    const press=async (ru,english,where=scope)=>{await b(lang(ru,english),where).press("Enter");await idle();};
    const close=async pattern=>{
      assert.match(await dialog.innerText(),pattern);
      await page.keyboard.press("Escape");
    };
    await open("Обзор","Overview");
    await press("Начать","Start");
    await close(/"action": "begin"/);
    await open("Моя работа","My work");
    await page.getByLabel(lang("Назначение","Assignment"),{exact:true}).selectOption("free");
    assert.match(await scope.innerText(),/T-01/);
    await open("Планы","Plans");
    await page.getByLabel(lang("Поиск по названию, ID или цели","Search by name, ID or goal")).fill("absent");
    assert.match(await scope.innerText(),/Совпадений нет|No matches/);
    await open("Исполнение","Execution");
    await press("Завершить","Finish");
    await close(/"action": "finish"/);
    await open("Проверки","Checks");
    await press("Объяснить выбор","Explain selection");
    await close(/Без запуска|No execution/i);
    await open("Приёмка","Acceptance");
    assert.ok(await b(lang("Закрыть план","Complete plan"),scope).isDisabled());
    assert.match(await scope.innerText(),/IMPLEMENTATION_PENDING/);
    await open("История","History");
    await press("Протокол","Receipt");
    await close(/RECEIPT_MISSING/);
    await open("Требования","Requirements");
    assert.match(await scope.innerText(),/Сначала добавьте шаг и проверку|Add a step and a check/);
    await open("Ревью","Review");
    await press("Одобрить","Approve");
    await press("Просмотреть изменения","Preview changes",dialog);
    await close(/"decision": "approved"/);
    await open("Поставка","Delivery");
    await press("Кандидаты","Candidates");
    await close(/DELIVERY_POLICY/);
    await open("Каталог","Catalog");
    await press("Схема, процесс и шаблоны","Schema, workflow and templates");
    await dialog.getByLabel(lang("Процесс","Workflow"),{exact:true}).selectOption("guided");
    await dialog.getByLabel(lang("Причина","Reason")).fill("Test");
    await press("Просмотреть изменения","Preview changes",dialog);
    await close(/"workflow": "guided"/);
    await open("Диагностика","Diagnostics");
    await press("Проверить проект","Check project");
    await close(/"inventory"/);
    await open("Настройки","Settings");
    const language=lang("Язык проекта","Project language"),layout=lang("Раскладка новых планов","New plan layout");
    await scope.getByLabel(language,{exact:true}).selectOption(en?"ru":"en");
    await scope.getByLabel(layout,{exact:true}).selectOption(en?"file":"directory");
    await press("Просмотреть изменения","Preview changes");
    assert.match(await dialog.innerText(),/\.planstage\/core.yaml/);
    await press("Подтвердить","Confirm",dialog);
    assert.match(await dialog.innerText(),/Настройки сохранены|Settings saved/);
    await page.keyboard.press("Escape");
    await page.reload();
    await idle();
    assert.equal(await page.locator("html").getAttribute("lang"),en?"ru":"en");
    assert.equal((await check()).plan.layout,"file");
    const fresh=createPlanStageCore({root});
    assert.equal((await fresh.preview({action:"create",goal:"Next",tasks:["Task"]})).plan.layout,en?"file":"directory");
    if(!en) {
      const server=await startUI(root,{core:{}});
      const client=await page.context().browser().newPage({viewport:{width,height}});
      try {
        await client.goto(server.url);
        await client.locator("body:not([aria-busy])").waitFor();
        assert.equal(await client.locator("h1").textContent(),"Overview");
        await client.locator("nav summary").press("Enter");
        await client.getByRole("button",{name:"Settings",exact:true}).press("Enter");
        assert.equal(await client.getByLabel("New plan layout",{exact:true}).inputValue(),"directory");
      } finally {await client.close();server.close();}
    }
  }
  assert.deepEqual(errors,[]);
});

test("B06. При отзыве права настройки остаются прежними и интерфейс поясняет запрет",async t=>{
  let allowed=true;
  const {root,page,b,idle,errors}=await start(t,{observe:()=>({permissions:{read:true,manageSettings:allowed}})});
  const file=join(root,".planstage/core.yaml"),before=readFileSync(file);
  await page.locator("nav summary").press("Enter");
  await b("Настройки").press("Enter");
  const language=page.getByLabel("Язык проекта",{exact:true});
  await language.selectOption("en");
  await b("Просмотреть изменения").press("Enter");
  await idle();
  appendFileSync(file,"# Примечание\n");
  await b("Подтвердить").press("Enter");
  await idle();
  assert.match(await page.locator("dialog").innerText(),/STALE_PREVIEW/);
  const updated=Buffer.concat([before,Buffer.from("# Примечание\n")]);
  assert.deepEqual(readFileSync(file),updated);
  await page.keyboard.press("Escape");
  await language.selectOption("en");
  await b("Просмотреть изменения").press("Enter");
  await idle();
  allowed=false;
  await b("Подтвердить").press("Enter");
  await idle();
  assert.match(await page.locator("dialog").innerText(),/PERMISSION_DENIED/);
  assert.deepEqual(readFileSync(file),updated);
  await page.keyboard.press("Escape");
  assert.ok(await language.isDisabled());
  assert.match(await page.locator("section").innerText(),/PERMISSION_DENIED/);
  assert.deepEqual(errors,[]);
});

test("B07. Представление открывает зарегистрированный раздел, отчёт остаётся текстом",async t=>{
  const {createExtensions}=await import("../../dist/index.js");
  const providers=[{id:"summary",kind:"report",capability:"summarize"},{id:"panel",kind:"ui",capability:"view"}];
  const modules=providers.map(({id,kind,capability})=>({id,kind,version:"1",apiVersion:1,capabilities:[capability],
    invoke(method,{scopeDigest,files}) {
      return {status:"READY",scopeDigest,value:kind==="report"?
        {summary:"<script>report()</script>",references:files}:{view:"history",actions:["checks"],html:"<iframe>"}};
    }}));
  const {page,b,errors}=await start(t,{extensions:createExtensions({modules,providers})});
  const section=page.locator("section");
  assert.match(await section.innerText(),/<script>report\(\)<\/script>/);
  assert.equal(await section.locator("iframe,script").count(),0);
  assert.ok(await b("Проверки",section).isVisible());
  await b("История",section).press("Enter");
  assert.equal(await page.locator("h1").textContent(),"История");
  assert.deepEqual(errors,[]);
});

test("Desktop показывает причину до ввода и оставляет ручной контекст",async t=>{
  let enqueueCalls=0;
  const desktop={probe:async()=>({profileHash:"",reasons:["CODEX_VERSION"]}),
    enqueue:async()=>{enqueueCalls++;}};
  const {page,click,idle,errors}=await start(t,{desktop});
  await click("Контекст");
  await idle();
  const dialog=page.locator("dialog");
  assert.match(await dialog.innerText(),/CODEX_VERSION/);
  assert.equal(await dialog.getByLabel("ID чата").count(),0);
  await click("Показать",dialog);
  await idle();
  assert.match(await dialog.innerText(),/"confirmed": false/);
  assert.equal(enqueueCalls,0);
  assert.deepEqual(errors,[]);
});

test("Каталог расширений передаёт цель и отделяет просмотр от записи",async t=>{
  const writes=[];
  const extensions=createExtensions({modules:[{id:"export",kind:"integration",version:"1",apiVersion:1,
    capabilities:["preview","apply","lookup"],invoke(method,input){
      if(method==="apply") writes.push(input.target);
      const value=method==="preview"?{expectedVersion:0,preview:"a".repeat(64),scope:"project"}:
        {operationId:input.operationId,version:1,scope:"project"};
      return {status:"READY",scopeDigest:input.scopeDigest,value};
    }}],providers:[{id:"export",kind:"integration",capability:"preview"}]});
  const {page,errors,click,idle,fill}=await start(t,{extensions});
  await page.locator("nav summary").click();
  await click("Каталог");
  await page.getByText("Доступность и параметры",{exact:true}).click();
  await click("extensions",page.locator("section details").first());
  const dialog=page.locator("dialog");
  assert.match(await dialog.innerText(),/target/);
  await dialog.getByLabel("Режим",{exact:true}).selectOption("preview");
  await fill("Параметры · JSON",JSON.stringify({id:"export",target:"timer"}));
  await click("Запросить просмотр",dialog);
  await idle();
  assert.deepEqual(writes,[]);
  await click("Подтвердить",dialog);
  await idle();
  assert.deepEqual(writes,["timer"]);
  assert.deepEqual(errors,[]);
});

test("Сверка внешнего ревью не подаёт локальный голос",async t=>{
  const policy={review:{rules:[{source:"external",type:"code",required:false,subject:"plan"}]}};
  const {page,errors,click,preview,check}=await start(t,{policy,observe:({plan})=>({reviews:[
    {id:"bob",subject:"plan",source:"external",type:"code",authorized:true,decision:"approved",
      generation:plan.generation,revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy)}]})});
  await page.locator("nav summary").click();
  await click("Ревью");
  assert.equal(await page.getByRole("button",{name:"Сверить внешнее ревью"}).count(),1);
  await click("Сверить внешнее ревью");
  await click("Просмотреть изменения");
  const dialog=page.locator("dialog");
  await dialog.getByText("Нужно локальное решение",{exact:true}).waitFor();
  assert.equal(await dialog.getByRole("button",{name:"Подтвердить"}).count(),0);
  await click("Закрыть",dialog);
  await click("Сверить внешнее ревью");
  await page.getByLabel("Тип ревью",{exact:true}).selectOption("code");
  await preview();
  assert.deepEqual((await check()).reviews.map(r=>r.source),["external"]);
  assert.deepEqual(errors,[]);
});

async function editTitle(t,afterPreview) {
  const {root,click,idle,fill,page,check,errors,b,apply}=await start(t);
  const api=createPlanStageCore({root});
  const dialog=page.locator("dialog");
  const fields=dialog.getByLabel("Поля плана · JSON");
  const reason="Меняю только название",title="Таймер сессии";
  const before=await check();
  await page.getByText("Действия с планом",{exact:true}).click();
  await click("Изменить план");
  const draft=JSON.stringify({...JSON.parse(await fields.inputValue()),title});
  await fields.fill(draft);
  await fill("Причина",reason);
  if(afterPreview) {
    await click("Просмотреть изменения");
    await idle();
    assert.ok(await b("Подтвердить").isVisible());
  }
  const input={action:"revise",id:"timer",reason:"Продление",change:{goal:"90"}};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  const concurrent=await check();
  const response=page.waitForResponse(r=>r.url().endsWith("/api/core")&&
    r.request().postDataJSON().method===(afterPreview?"apply":"preview"));
  await click(afterPreview?"Подтвердить":"Просмотреть изменения");
  const result=await (await response).json();
  await idle();
  assert.equal(result.reasons[0]?.code,"STALE_REVISION");
  assert.equal((await response).request().postDataJSON().input.expectedRevision,before.revisions.files);
  assert.equal(await b("Подтвердить").count(),0);
  assert.equal(await fields.inputValue(),draft);
  assert.equal(await dialog.getByLabel("Причина").inputValue(),reason);
  assert.match(await dialog.innerText(),/60 секунд[\s\S]*90/);
  assert.equal((await check()).revisions.files,concurrent.revisions.files);
  const retry=b("Сравнить заново");
  if(afterPreview) await retry.click();
  else await retry.press("Enter");
  await idle();
  assert.ok(await b("Подтвердить").isVisible());
  assert.equal((await check()).revisions.files,concurrent.revisions.files);
  await apply();
  const saved=(await check()).plan;
  assert.equal(saved.goal,"90");
  assert.equal(saved.title,title);
  assert.deepEqual(errors,[]);
}

test("C06. Параллельная правка цели до просмотра",t=>editTitle(t,false));
test("C06. Параллельная правка цели после просмотра",t=>editTitle(t,true));

test("C06. Проверка, настройки и каталог начинают сравнение с редакции открытой формы",async t=>{
  const {root,click,idle,fill,page,check,errors,apply}=await start(t);
  const api=createPlanStageCore({root});
  async function conflict(change) {
    const input={id:"timer",action:"revise",reason:"Параллельная правка",change};
    const {digest,operationId}=await api.preview(input);
    assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
    const concurrent=await check();
    await click("Просмотреть изменения");await idle();
    assert.match(await page.locator("dialog").innerText(),/STALE_REVISION/);
    await click("Сравнить заново");await idle();
    assert.equal((await check()).revisions.files,concurrent.revisions.files);
    await apply();
    return (await check()).plan;
  }
  await click("Проверки");
  await click("Добавить проверку");
  await fill("ID","A");
  await fill("Причина","Тест");
  const checks=await conflict({checks:[{id:"B",type:"unit"}]});
  assert.deepEqual(checks.checks.map(c=>c.id),["B","A"]);
  await page.locator("nav summary").click();
  await click("Каталог");
  await click("Схема, процесс и шаблоны");
  await page.locator("dialog").getByLabel("Процесс").selectOption("guided");
  await fill("Причина","Настройки");
  const settings=await conflict({goal:"90"});
  assert.equal(settings.workflow,"guided");
  assert.equal(settings.goal,"90");
  await page.getByText("Доступность и параметры",{exact:true}).click();
  await click("revise");
  await fill("Параметры · JSON",JSON.stringify({id:"timer",change:{title:"Сеанс",goal:"90"},reason:"Название"}));
  const saved=await conflict({goal:"120"});
  assert.equal(saved.title,"Сеанс");
  assert.equal(saved.goal,"120");
  assert.deepEqual(errors,[]);
});

test("C06. Повторный конфликт сохраняет ручную правку и соседний документ",async t=>{
  const {root,click,idle,fill,page,check,errors,apply}=await start(t);
  const api=createPlanStageCore({root});
  await page.locator("nav summary").click();
  await click("Каталог");
  await click("Документы");
  const draft=JSON.stringify({decisions:"Решение"});
  await fill("documents · JSON",draft);
  await fill("Причина","Описание");
  appendFileSync(root+"/docs/plans/timer.md","\nРучная правка\n");
  await click("Просмотреть изменения");await idle();
  assert.match(await page.locator("dialog").innerText(),/Ручная правка/);
  const input={id:"timer",action:"revise",reason:"Уточнение",change:{documents:{proposal:"Предложение"}}};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  const concurrent=await check();
  await click("Сравнить заново");await idle();
  assert.equal(await page.getByLabel("documents · JSON").inputValue(),draft);
  assert.match(await page.locator("dialog").innerText(),/Предложение/);
  assert.equal((await check()).revisions.files,concurrent.revisions.files);
  await click("Сравнить заново");await idle();
  await apply();
  const saved=(await check()).plan;
  assert.equal(saved.documents.decisions,"Решение");
  assert.equal(saved.documents.proposal,"Предложение");
  assert.match(readFileSync(root+"/docs/plans/timer.md","utf8"),/Ручная правка/);
  assert.deepEqual(errors,[]);
});

test("C06. Повторное сравнение не откатывает соседний шаг",async t=>{
  const {root,click,idle,fill,page,check,apply,errors}=await start(t);
  const api=createPlanStageCore({root});
  const {units}=(await check()).plan;
  await page.getByText("Действия с планом",{exact:true}).click();
  await click("Изменить план");
  await fill("Поля плана · JSON",JSON.stringify({units:[{...units[0],title:"Мой шаг"},units[1]]}));
  await fill("Причина","Точность");
  const input={id:"timer",action:"revise",reason:"Уточнение",change:{units:[units[0],{...units[1],title:"Сосед"}]}};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  await click("Просмотреть изменения");await idle();
  await click("Сравнить заново");await idle();
  await apply();
  assert.deepEqual((await check()).plan.units.map(u=>u.title),["Мой шаг","Сосед"]);
  assert.deepEqual(errors,[]);
});

for(const code of ["INVALID_HEADER","PLAN_MISSING","DUPLICATE_PLAN","OUTCOME_UNKNOWN","LOST_RESPONSE"])
test("C06. Отказ после просмотра сохраняет форму при "+code,async t=>{
  const {root,click,idle,fill,page,check,apply,errors,b}=await start(t);
  const dialog=page.locator("dialog");
  const fields=dialog.getByLabel("Поля плана · JSON");
  await page.getByText("Действия с планом",{exact:true}).click();
  await click("Изменить план");
  const title="Длинный сеанс",reason="Только имя";
  const draft=JSON.stringify({...JSON.parse(await fields.inputValue()),title});
  await fields.fill(draft);
  await fill("Причина",reason);
  await click("Просмотреть изменения");await idle();
  const file=join(root,"docs/plans/timer.md"),duplicate=join(root,"docs/plans/timer/plan.md");
  const original=readFileSync(file,"utf8");
  const other="Посторонние данные";
  const broken=original.replace(/^title:.*$/m,"title: [")+other;
  const calls=[];
  page.on("request",r=>{if(r.url().endsWith("/api/core")) calls.push(r.postDataJSON().method);});
  if(code==="INVALID_HEADER") writeFileSync(file,broken);
  if(code==="PLAN_MISSING") renameSync(file,file+".bak");
  if(code==="DUPLICATE_PLAN") {
    mkdirSync(join(root,"docs/plans/timer"));
    writeFileSync(duplicate,other);
  }
  if(code==="LOST_RESPONSE") await page.route("**/api/core",route=>route.fulfill({body:"{"}));
  if(code==="OUTCOME_UNKNOWN") await page.route("**/api/core",route=>route.fulfill({
    json:{status:"UNKNOWN",reasons:[{code}],plan:{title:other}}
  }));
  await click("Подтвердить");await idle();
  assert.match(await dialog.innerText(),new RegExp(code==="LOST_RESPONSE"?"OUTCOME_UNKNOWN":code));
  assert.equal(await b("Подтвердить").count(),0);
  assert.ok(await b("К диагностике").isVisible());
  assert.deepEqual(calls,["apply"]);
  if(code==="PLAN_MISSING") {
    assert.equal(existsSync(file),false);
    assert.equal(readFileSync(file+".bak","utf8"),original);
    renameSync(file+".bak",file);
  } else assert.equal(readFileSync(file,"utf8"),code==="INVALID_HEADER"?broken:original);
  if(code==="INVALID_HEADER") writeFileSync(file,original);
  if(code==="DUPLICATE_PLAN") {
    assert.equal(readFileSync(duplicate,"utf8"),other);
    rmSync(duplicate);
  }
  assert.equal(await fields.count(),1);
  assert.equal(await fields.inputValue(),draft);
  assert.equal(await dialog.getByLabel("Причина").inputValue(),reason);
  assert.ok(!(await dialog.textContent()).includes(other));
  if(["OUTCOME_UNKNOWN","LOST_RESPONSE"].includes(code)) {
    assert.ok(await b("Просмотреть изменения").isDisabled());
  } else {
    await click("Просмотреть изменения");await idle();
    assert.deepEqual(calls,["apply","preview"]);
    assert.equal(readFileSync(file,"utf8"),original);
    await apply();
    assert.equal((await check()).plan.title,title);
  }
  assert.deepEqual(errors,[]);
});

test("C14. Начать недоступно для local и доступно для alice при разрешённом завершении",async t=>{
  const {root,browser,errors}=await setup(t);
  const policy={coordination:{permissions:{begin:["alice"]}}};
  const api=createPlanStageCore({root,policy});
  const input={action:"create",id:"timer",goal:"60s",units:[{id:"ST-01",kind:"stage",title:"Timer"}]};
  const {digest,operationId}=await api.preview(input);
  assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  for(const id of ["local","alice"]) {
    const app=await startUI(root,{core:{actor:{id},policy}});
    t.after(()=>app.close());
    const page=await browser.newPage();
    page.on("pageerror",e=>errors.push(String(e)));
    await page.goto(app.url);
    const card=page.locator(".card").filter({hasText:"ST-01"}).first();
    assert.equal(await card.getByRole("button",{name:"Начать"}).isDisabled(),id==="local");
    assert.equal(await card.getByRole("button",{name:"Завершить"}).isDisabled(),false);
    await page.close();
  }
  assert.deepEqual(errors,[]);
});

test("C15. Диагностика в Chrome доступна при частичной загрузке и отказе списка",async t=>{
  const {root,browser,errors}=await setup(t);
  execFileSync("git",["init","--quiet"],{cwd:root});
  let denied=false;
  const core={observe:({action,id})=>({permissions:{read:id!=="secret"&&!(denied&&action==="list")}})};
  const api=createPlanStageCore({root});
  const app=await startUI(root,{core});
  t.after(()=>app.close());
  const page=await browser.newPage();
  page.on("pageerror",error=>errors.push(String(error)));
  page.setDefaultTimeout(4000);
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const idle=()=>page.locator("body:not([aria-busy])").waitFor();
  await page.goto(app.url);
  await idle();
  assert.match(await page.locator("main").innerText(),/Пока нет планов/);
  for(const id of ["timer","broken","secret"]) {
    const input={action:"create",id,title:id,goal:"Таймер",units:[{id:"ST-01",kind:"stage",title:"Шаг"}]};
    const {digest,operationId}=await api.preview(input);
    assert.equal((await api.apply({...input,digest,operationId})).status,"READY");
  }
  const file=join(root,"docs/plans/broken.md");
  writeFileSync(file,readFileSync(file,"utf8").replace("<!-- unit:ST-01 -->",""));
  await click("Обновить");
  await idle();
  const main=await page.locator("main").innerText();
  assert.match(main,/Доступна только часть каталога/);
  assert.match(main,/timer/);
  assert.doesNotMatch(await page.locator("body").textContent(),/secret/);
  await page.locator("nav summary").click();
  await click("Диагностика");
  for(denied of [false,true]) {
    if(denied) {
      await click("Обзор");
      await click("Обновить");
      await idle();
      assert.match(await page.locator("main").innerText(),/PERMISSION_DENIED/);
      await click("Диагностика");
    }
    await click("Проверить проект");
    await idle();
    const report=await page.locator("dialog").innerText();
    assert.match(report,/INVALID_CHECKLIST/);
    assert.doesNotMatch(report,/secret/);
    await page.keyboard.press("Escape");
  }
  denied=false;
  await click("Обзор");
  mkdirSync(join(root,"docs/plans/timer"));
  writeFileSync(join(root,"docs/plans/timer/plan.md"),readFileSync(join(root,"docs/plans/timer.md")));
  await click("Обновить");
  await idle();
  assert.match(await page.locator("main").innerText(),/Доступна только часть каталога/);
  assert.doesNotMatch(await page.locator("main").innerText(),/Пока нет планов|timer|secret/);
  assert.equal(await page.getByRole("button",{name:"Начать",exact:true}).count(),0);
  await click("К диагностике");
  await idle();
  await click("Проверить проект");
  await idle();
  assert.match(await page.locator("dialog").innerText(),/DUPLICATE_PLAN/);
  assert.doesNotMatch(await page.locator("dialog").innerText(),/secret/);
  assert.equal(readFileSync(file,"utf8").includes("<!-- unit:ST-01 -->"),false);
  assert.deepEqual(errors,[]);
});

test("C16. Подтверждение Desktop требует отдельного согласия на текущие права",async t=>{
  let sends=0;
  const desktop={probe:async()=>({profileHash:"local",permissions:"desktop-current",canImplement:true}),
    read:async id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:async()=>true,lookup:async()=>({status:"UNKNOWN"}),
    queue:async()=>({data:[],nextCursor:null}),
    turns:async()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null}),
    enqueue:async()=>{sends++;return {queueId:"one"}}};
  const {root,page,click,idle,b,errors}=await start(t,{desktop});
  await click("Контекст");
  await idle();
  const dialog=page.locator("dialog");
  await dialog.getByText("Desktop",{exact:true}).click();
  await dialog.getByLabel("ID чата").fill("bound");
  await click("Проверить доступ",dialog);
  await idle();
  assert.ok(await b("Подтвердить",dialog).isDisabled());
  assert.match(await dialog.innerText(),/desktop-current/);
  assert.equal(sends,0);
  await dialog.getByRole("checkbox",{name:/текущие права/}).check();
  await click("Подтвердить",dialog);
  await idle();
  assert.equal(sends,1);
  assert.deepEqual(errors,[]);
});

test("C16. Без Desktop можно скопировать точное поручение без права записи",async t=>{
  const {root,page,click,idle,errors,check}=await start(t);
  const before=await check();
  const context=await createPlanStageCore({root}).read({action:"context",id:"timer",unit:"T-01"});
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copied=text}}));
  await click("Контекст");
  await idle();
  const dialog=page.locator("dialog");
  await click("Показать",dialog);
  await idle();
  assert.equal(await dialog.getByRole("button",{name:"Скопировать поручение"}).count(),1);
  assert.match(context.text,/без записи/i);
  assert.match(context.text,/T-01/);
  assert.ok(context.text.includes(before.revisions.intent));
  await click("Скопировать поручение",dialog);
  await idle();
  assert.equal(await page.evaluate(()=>window.copied),context.text);
  assert.deepEqual((await check()).revisions,before.revisions);
  assert.deepEqual(errors,[]);
});

test("C16. Связанный черновик в Chrome требует согласия на дизайн, текст и права",async t=>{
  const {intentOf}=await import("../../dist/kernel/hash.mjs");
  const {decisionPolicyDigest}=await import("../../dist/kernel/decision/common.mjs");
  const observe=({plan,policy})=>plan.id==="alarm"?{authors:["local"],reviews:[{
    subject:"plan",id:"bob",source:"user",type:"architecture",independent:true,authorized:true,
    decision:"approved",revision:intentOf(plan),generation:1,policyDigest:decisionPolicyDigest(policy)}]}:{};
  const desktop={probe:async()=>({profileHash:"local",permissions:"desktop-current",
      canPlan:true,canOpen:true,canImplement:true,canDiscuss:true}),
    read:async id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:async()=>true,
    queue:async()=>({data:[],nextCursor:null}),
    turns:async()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null})};
  const {root,page,click,idle,b,errors,fill}=await start(t,{desktop,observe});
  await click("Контекст");
  await idle();
  const dialog=page.locator("dialog");
  assert.equal(await dialog.getByLabel("Действие Desktop").count(),1);
  await dialog.getByText("Desktop",{exact:true}).click();
  await dialog.getByLabel("Действие Desktop").selectOption("plan");
  await dialog.getByLabel("ID чата").fill("bound");
  await click("Проверить доступ",dialog);
  await fill("ID плана","alarm");
  await fill("Название","Сигнал");
  await fill("Цель","Напомнить через 60 секунд");
  await fill("Название шага","Включить сигнал");
  await click("Просмотреть изменения",dialog);
  await idle();
  assert.ok((await dialog.innerText()).includes("PLANNING_BINDING_REQUIRED"));
  assert.equal(await dialog.getByRole("button",{name:"Привязать чат"}).count(),1);
  await click("Привязать чат",dialog);
  await idle();
  assert.match(await dialog.innerText(),/отменит прежние просмотры/);
  assert.ok(await b("Подтвердить",dialog).isDisabled());
  await dialog.getByRole("checkbox",{name:/текущие права/}).check();
  await click("Подтвердить",dialog);
  await idle();
  await click("Вернуться к кандидату",dialog);
  await idle();
  assert.equal(await dialog.getByRole("checkbox").count(),3);
  assert.match(await dialog.innerText(),/bob/);
  const api=createPlanStageCore({root,observe});
  for(const name of [/текущие права/,/дизайн/,/точный текст/]) {
    assert.equal((await api.read()).plans.length,1);
    assert.ok(await b("Подтвердить",dialog).isDisabled());
    await dialog.getByRole("checkbox",{name}).check();
  }
  await click("Подтвердить",dialog);
  await idle();
  assert.equal((await api.read({action:"status",id:"alarm"})).plan?.status,"draft");
  assert.deepEqual(errors,[]);
});

test("C18. Восстановление продукта и группы в Chrome",async t=>{
  const {root,page,click,fill,idle,preview,apply,errors,check}=await start(t);
  const api=createPlanStageCore({root});
  async function change(input) {
    const {operationId,digest}=await api.preview(input);
    assert.equal((await api.apply({...input,operationId,digest})).status,"READY");
  }
  for(const unit of ["T-01","T-02"]) await change({action:"finish",id:"timer",unit});
  await change({action:"complete",id:"timer"});
  await change({action:"create",id:"other",goal:"Ещё",tasks:["Задача"]});
  await change({action:"cancel",id:"other",reason:"Уже сделано"});
  await click("Обновить");await idle();
  async function actions() {
    await page.getByText("Действия с планом",{exact:true}).click();
  }
  for(const name of ["В архив","Восстановить"]) {
    await actions();
    await click(name);
    await fill("ID планов через запятую","timer,other");
    await click("Просмотреть изменения");await idle();
    const dialog=await page.locator("dialog").innerText();
    for(const id of ["timer","other"]) assert.ok(dialog.includes("docs/plans/.archive/"+id+".md"));
    await apply();
    assert.equal((await check()).plan.status,name==="В архив"?"archived":"completed");
  }
  await actions();
  await click("Восстановить продукт");
  await fill("ID плана (необязательно)","undo");
  await fill("Название","Восстановить таймер");
  await fill("Цель","Вернуть исходное значение");
  await fill("Название шага","Уменьшить время ожидания");
  await fill("ID проверки","CHECK");
  await fill("Причина","Ожидание слишком долгое");
  await preview();
  const result=await api.read({action:"status",id:"undo"});
  assert.equal(result.plan.previous,"timer");
  assert.equal(result.plan.checks[0].id,"CHECK");
  assert.equal(result.plan.status,"draft");
  assert.deepEqual(errors,[]);
});

test("C19. Обзор и список считают один обязательный лист независимо от приёмки",async t=>{
  const {browser,root}=await setup(t);
  const policy={acceptance:{mode:"manual"}};
  const api=createPlanStageCore({root,policy});
  const id="timer";
  async function change(input) {
    const {operationId,digest}=await api.preview({id,...input});
    const result=await api.apply({id,...input,operationId,digest});
    assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  }
  await change({action:"create",goal:"Таймер",units:[
    {id:"G",kind:"group",title:"Группа"},{id:"ST-01",parent:"G",kind:"stage",title:"Этап"},
    {id:"A",parent:"ST-01",title:"Работа"},{id:"B",title:"Дополнение",required:false},{id:"C",title:"Снять"}]});
  await change({action:"retire",unit:"C",reason:"Другой план"});
  await change({action:"finish",unit:"A"});
  const app=await startUI(root,{core:{policy}});
  t.after(()=>app.close());
  const page=await browser.newPage({locale:"ru-RU"});
  await page.goto(app.url);
  const bar=page.getByRole("progressbar",{name:"Выполнено"});
  assert.deepEqual(await bar.evaluate(p=>[p.value,p.max]),[1,1]);
  assert.match(await page.locator(".hero").innerText(),/Подтверждено\s+0 \/ 1/);
  await change({action:"accept"});
  await change({action:"complete"});
  await page.reload();
  await bar.waitFor();
  assert.match(await page.locator(".hero").innerText(),/Подтверждено\s+1 \/ 1/);
  await page.getByRole("button",{name:"Планы",exact:true}).click();
  assert.match(await page.locator("section").innerText(),/1 \/ 1/);
});

test("C19. Поставка показывает время прошлого наблюдения с пометкой о недоступности",async t=>{
  const observedAt="2026-03-10T12:00:00Z";
  const policy={delivery:{strategy:"plan",provider:"git",target:"main"}};
  const {page,click}=await start(t,{policy,observe:({plan})=>({deliveries:[{
    id:"git",source:"git",project:plan.project,plan:plan.id,units:[...plan.units.map(u=>u.id),"plan"],author:"alice",
    target:"main",input:"change",output:"tree",authorized:true,integrated:true,complete:true,preserved:true,
    revoked:false,unavailable:true,revision:coreDecision.decisionRevision(plan),
    policyDigest:coreDecision.decisionPolicyDigest(policy),observedAt}]})});
  await page.locator("nav summary").click();
  await click("Поставка");
  assert.match(await page.locator("section").innerText(),/Актуальность неизвестна.*Поставлено.*2026-03-10T12:00:00Z/);
});

test("C20. Диагностика показывает состав, решение и свежесть без закрытых сведений",async t=>{
  const ref={project:"sdk",kind:"contract",plan:"P",id:"api"};
  const workspace=()=>({mode:"manual",projects:[{id:"sdk",observation:{source:"cache",observedAt:"2026-12-12T04:05:06Z"}},
    {id:"hidden-project",access:false}],scenarios:[{id:"CHECK",participants:[{...ref,target:"main",contract:"v1",inputs:[],condition:"published"}]}]});
  const {page,errors,click,idle,b}=await start(t,{workspace});
  const nav=page.locator("nav");
  if(!await b("Диагностика",nav).isVisible()) await nav.locator("summary").click();
  await click("Диагностика",nav);
  await page.getByText("Рабочее пространство",{exact:true}).click();
  await click("Сверить проекты");
  await idle();
  const text=await page.locator("dialog").innerText();
  assert.match(text,/Проекты.*1.*2/s);
  assert.match(text,/sdk.*cache.*2026-12-12T04:05:06Z/s);
  assert.match(text,/CHECK.*UNKNOWN/s);
  assert.match(text,/Общая приёмка.*UNKNOWN/s);
  assert.doesNotMatch(text,/hidden-project/);
  assert.deepEqual(errors,[]);
});
