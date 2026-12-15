import test from "node:test";
import assert from "node:assert/strict";
import {appendFileSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {startUI} from "../../dist/cli/ui.mjs";
import {createPlanStageCore} from "../../dist/index.js";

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
    runners:{C:{version:"1",run:async()=>({passed:true,observed:"ok",selected:1,executed:1})}}};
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
  for(const id of ["alice","bob"]) {
    const app=await startUI(root,{core:{actor:{id},policy}});
    try{
      const page=await browser.newPage({viewport:{width:1080,height:840}});
      page.on("pageerror",e=>errors.push(String(e)));
      page.setDefaultTimeout(10000);
      await page.goto(app.url);
      await page.getByRole("button",{name:"Моя работа"}).click();
      const scope=await page.locator("section").innerText();
      assert.match(scope,/alice/);
      assert.match(scope,/ST-01/);
      assert.match(scope,/Назначение не требуется/);
      assert.equal(await page.getByRole("button",{name:"Начать"}).isEnabled(),id==="alice");
      if(id==="bob") assert.match(scope,/NOT_OWNER/);
      await page.close();
    } finally {app.close();}
  }
  assert.deepEqual(errors,[]);
});
