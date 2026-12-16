import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { appendFileSync, copyFileSync, chmodSync, existsSync, writeFileSync, unlinkSync } from "node:fs";
import { join, delimiter, basename } from "node:path";
import { test } from "node:test";
import * as planstage from "../../dist/index.js";
import { ready } from "../helpers/managed.mjs";
import { temp } from "../helpers/packed.mjs";
import { coordination } from "../helpers/coordination.mjs";
import { sections } from "../helpers/sections.mjs";
import { mockDesktop, planningFixture } from "../helpers/planning.mjs";

const confirm=({requestId,digest})=>({requestId,digest,acceptDesktopPermissions:true});

async function session(t,{root,options},startUI=planstage.startUI) {
  const ui=await startUI(root,options);
  t.after(ui.close);
  const {origin,hash}=new URL(ui.url),key=hash.slice(1);
  let token;
  const call=async(action,input={},status=200,headers={})=>{
    const route=origin+"/api/"+action;
    const response=await fetch(route,{method:"POST",body:JSON.stringify(input),
      headers:{origin,"content-type":"application/json",authorization:"Bearer "+token,...headers}});
    assert.equal(response.status,status,action);
    const raw=await response.text();
    for (const secret of [key,token,root,options.desktop?.thread,options.desktop?.capabilities.profileHash].filter(Boolean))
      assert.ok(!raw.includes(secret),action);
    assert.doesNotMatch(raw,/threadId|profileHash|installationId|registrySource|policyDigest|operationId|clientUserMessageId/);
    return JSON.parse(raw);
  };
  const info=await call("session",{key});
  token=info.token;
  assert.ok(token);
  return {call,ui,origin,key,info};
}

test("чужой Origin и повтор ключа",async t=>{
  const f=await planningFixture();
  await assert.rejects(planstage.startUI(f.root,{authority:{}}),/authority/);
  const {call,origin,key,info}=await session(t,f);
  f.desktop.probe=async()=>{f.desktop.calls.push("probe");throw Error();};
  await call("session",{key},403);
  for (const headers of [{origin:"https://other.invalid"},{"content-type":"text/plain"},{authorization:"Bearer x"}])
    await call("planningPreview",f.brief,403,headers);
  const code=await new Promise((resolve,reject)=>request(origin+"/api/planningPreview",{method:"POST",
    headers:{origin,host:"other.invalid","content-type":"application/json",authorization:"Bearer "+info.token}},
    res=>{res.resume();resolve(res.statusCode);}).on("error",reject).end(JSON.stringify(f.brief)));
  assert.equal(code,403);
  await call("planningText",{...f.brief,description:"x".repeat(1048576)},413);
  for (const action of ["planningCreate","planningPreviewCandidate","planningReconcileCreation","planningCancel","planningCapabilities"])
    await call(action,{},404);
  const id={requestId:randomUUID()};
  for (const [action,input] of [["planningSend",id],["planningSend",{...confirm({...id,digest:"a".repeat(64)}),actor:"alice"}],
    ["planningReconcile",{...id,actor:"alice"}],["planningPreview",{...f.brief,command:"run"}],
    ["planningPreview",{...f.brief,description:{}}],["planningPreview",{}],
    ["planningReconcile",{requestId:"bad"}],["planningText",{...f.brief,requestId:id.requestId}]])
    await call(action,input,400);
  assert.equal(f.desktop.calls.length,0);
});

test("без интеграции доступен только локальный текст",async t=>{
  const {root,brief,desktop}=await planningFixture();
  const {call,info}=await session(t,{root,options:{}});
  assert.ok(!info.codex);
  for (const action of ["planningPreview","planningSend","planningReconcile"]) await call(action,brief,404);
  const result=await call("planningText",brief);
  assert.deepEqual(Object.keys(result),["text"]);
  assert.ok(result.text.includes(brief.description));
  assert.ok(!result.text.includes(desktop.planningCommand));
  const invalid=await call("planningText",{...brief,description:root+"/secret"},400);
  assert.ok(!JSON.stringify(invalid).includes("secret"));
  assert.equal(desktop.calls.length,0);
});

test("текст с отключённым canPlan не обращается к Desktop и внешнему источнику",async t=>{
  const f=await planningFixture({external:true,trusted:{schema:"strict"}});
  const {call}=await session(t,f);
  f.desktop.capabilities.canPlan=false;
  f.desktop.probe=async()=>{f.desktop.calls.push("probe");return f.desktop.capabilities;};
  let reads=0;
  const read=f.registry.read.bind(f.registry);
  f.registry.read=(...args)=>{reads++;return read(...args);};
  const {text}=await call("planningText",f.brief);
  assert.ok(text.includes(f.brief.description));
  assert.ok(!text.includes(f.desktop.planningCommand));
  assert.equal(f.desktop.calls.length,0);
  assert.equal(reads,0);
  const result=await call("planningPreview",f.brief);
  assert.deepEqual(result,await f.api.planning.preview(f.brief));
  assert.equal(result.status,"BLOCKED");
});

test("неопределённая доставка сохраняет номер для сверки",async t=>{
  const f=await planningFixture(),{call}=await session(t,f);
  const preview=ready(await call("planningPreview",f.brief)).value;
  const {requestId}=preview;
  const send=f.desktop.enqueue.bind(f.desktop);
  f.desktop.enqueue=async(...args)=>{await send(...args);throw Error("lost");};
  const result=await call("planningSend",confirm(preview));
  assert.equal(result.status,"UNKNOWN");
  assert.ok(result.reasons.length);
  assert.equal((await call("planningReconcile",{requestId})).status,"UNKNOWN");
  f.desktop.match();
  const matched=ready(await call("planningReconcile",{requestId})).value;
  assert.deepEqual(matched,{phase:"matched",requestId});
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});

test("сверка и отправка учитывают смену ID и источник того же ID",async t=>{
  for (const same of [true,false]) {
    const f=await planningFixture(),{call}=await session(t,f);
    const preview=ready(await call("planningPreview",f.brief)).value;
    const sent=ready(await call("planningPreview",{...f.brief,description:"Отдельно"})).value;
    ready(await call("planningSend",confirm(sent)));
    f.desktop.match();
    await call("selectActor",{actor:same?preview.actor:"bob"});
    for (const result of [await call("planningSend",confirm(preview)),await call("planningReconcile",{requestId:sent.requestId})])
      assert.deepEqual(result,{status:"BLOCKED",reasons:["PLANNING_OWNER_CHANGED"]});
    assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
  }
});

test("общая очередь с Codex, обновление настроек и закрытие сессии",async t=>{
  const f=await planningFixture(),{call,ui}=await session(t,f);
  let busy=0,peak=0,closed=0;
  f.desktop.close=()=>closed++;
  f.desktop.probe=async()=>{
    peak=Math.max(peak,++busy);
    await new Promise(resolve=>setTimeout(resolve,30));
    busy--;
    return f.desktop.capabilities;
  };
  const [preview,codex]=await Promise.all([call("planningPreview",f.brief),call("codexCapabilities")]);
  ready(codex);
  assert.equal(peak,1);
  appendFileSync(join(f.root,".planstage/config.yaml"),"\n# обновление\n");
  assert.equal((await call("planningSend",confirm(ready(preview).value))).status,"BLOCKED");
  const api=planstage.createPlanStage({root:f.root,...f.options});
  f.respond(await api.planning.cliCapabilities());
  ready(await call("planningPreview",f.brief));
  assert.equal(closed,0);
  ui.close();
  assert.equal(closed,1);
  assert.deepEqual(f.desktop.calls,[]);
});

test("обёртка только с codex check и расхождения возможностей запрещают отправку",async t=>{
  const f=await planningFixture(),{call}=await session(t,f);
  const {desktop,cli,respond,brief}=f;
  const command=desktop.planningCommand;
  delete desktop.planningCommand;
  assert.equal((await call("planningPreview",brief)).status,"BLOCKED");
  desktop.planningCommand=command;
  for (const [field,other] of [["registrySource","other"],["actor","alice"],["actorSource","selected"],
    ["installationId","0".repeat(64)],["policyDigest","0".repeat(64)]]) {
    respond(cli);
    const preview=ready(await call("planningPreview",brief)).value;
    respond({...cli,value:{...cli.value,[field]:other}});
    assert.deepEqual(await call("planningSend",confirm(preview)),{status:"BLOCKED",reasons:["PLANNING_CLI_MISMATCH"]});
  }
  assert.equal(desktop.calls.length,0);
});

test("одна рабочая копия в UI и CLI",async t=>{
  const previous=process.env.PATH;
  t.after(()=>{process.env.PATH=previous;});
  process.env.PATH=[temp,join(temp,"node_modules/.bin"),previous].join(delimiter);
  for (const external of [true,false]) {
    const path=join(temp,"client-"+randomUUID()+".mjs");
    copyFileSync(join(import.meta.dirname,"../helpers/planning-client.mjs"),path);
    chmodSync(path,0o700);
    const client=await import(pathToFileURL(path));
    const settings=client.options(external);
    const {root,run}=await coordination({external,...settings});
    const desktop=mockDesktop(root);
    const command=external?basename(path):"planstage";
    desktop.checkCommand=desktop.planningCommand=command;
    const options={...settings,desktop};
    const {call:post}=await session(t,{root,options},client.startUI);
    // Между запросами spawnSync надолго останавливает цикл событий сервера.
    // Завершаем соединение с ответом, чтобы не использовать просроченный сокет.
    const call=(action,input)=>post(action,input,200,{connection:"close"});
    const api=client.createPlanStage({root,...options});
    const cli=(args,input,code=0)=>{
      const {capabilities,history,messages,thread}=desktop;
      writeFileSync(path+".json",JSON.stringify({external,command,capabilities,history,messages,thread}));
      if (existsSync(path+".closed")) unlinkSync(path+".closed");
      const result=spawnSync(process.execPath,[path,"planning",...args,"--json"],{
        cwd:root,env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""},
        encoding:"utf8",input:input===undefined?"":JSON.stringify(input),timeout:120000,maxBuffer:4*1048576,
      });
      assert.equal(result.status,code,args+" "+(result.stdout+result.stderr).slice(0,300));
      assert.equal(existsSync(path+".closed"),args[0]!=="capabilities");
      return JSON.parse(result.stdout);
    };
    const capabilities=await api.planning.cliCapabilities();
    ready(capabilities);
    assert.deepEqual(cli(["capabilities"]),capabilities);
    if (!external) assert.deepEqual(run(["planning","capabilities"]),capabilities);
    else assert.equal(run(["planning","capabilities"],2).status,"UNKNOWN");
    const catalog=await call("catalog");
    assert.equal(catalog.protocol,3);
    if (external) assert.deepEqual(catalog.schemas,["strict"]);
    const constraints={version:1,issue:"TEST-1"};
    const brief={language:"ru",constraints,description:"Обновить таймер",materials:[]};
    const preview=ready(await call("planningPreview",brief)).value;
    const {requestId}=preview;
    ready(await call("planningSend",confirm(preview)));
    assert.deepEqual(cli(["status",requestId]),await api.planning.status(requestId));
    if (!external) assert.deepEqual(run(["planning","status",requestId]),await api.planning.status(requestId));
    desktop.match();
    const candidate={name:"Таймер",slug:"timer",issue:"TEST-1",base:"main",sections:sections(1),composition:{schema:"strict"}};
    const input={candidate,constraints};
    if (!external) {
      const stale=ready(cli(["preview",requestId],input)).value;
      const invalid=cli(["preview",requestId],{...input,actor:"alice"},1);
      assert.deepEqual(invalid,{status:"BLOCKED",reasons:["INVALID_CANDIDATE"]});
      assert.deepEqual(cli(["create",requestId],{...input,digest:stale.digest},1).reasons,["STALE_PREVIEW"]);
      assert.equal(api.list().length,0);
    }
    const view=ready(cli(["preview",requestId],input)).value;
    assert.equal(view.canCreate,true);
    const approved={...input,digest:view.digest};
    assert.deepEqual(cli(["create",requestId],{...approved,operationId:"override"},1).reasons,["INVALID_REQUEST"]);
    const created=ready(cli(["create",requestId],approved)).value;
    assert.equal(created.id,view.id);
    assert.equal(created.linked,true);
    assert.deepEqual(api.list().map(item=>item.id),[created.id]);
    const status=await api.planning.status(requestId);
    assert.deepEqual(ready(status).value,{phase:"linked",plan:created.id,linked:true,requestId});
    assert.deepEqual(await call("planningReconcile",{requestId}),status);
    assert.deepEqual(cli(["reconcile",requestId]),status);
    assert.deepEqual(desktop.calls,["create","open","enqueue"]);
  }
});
