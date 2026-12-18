import test,{describe} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {parse} from "yaml";
import * as api from "../../dist/index.js";

const clients=api.coreClients;
function project(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-clients-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const targets={
  codex:".agents/skills","codex-desktop":".agents/skills",claude:".claude/skills",
  cursor:".cursor/skills",copilot:".github/skills",gemini:".gemini/skills",
  opencode:".opencode/skills",universal:"skills"
};
test("Восемь явных назначений сохраняют навык без заявления об обнаружении",t=>{
  assert.ok(clients);
  const list=clients.list();
  assert.deepEqual(list.clients.map(c=>c.id).sort(),Object.keys(targets).sort());
  for(const [id,prefix] of Object.entries(targets)) {
    const root=project(t),input={clients:[id]},path=prefix+"/planstage/SKILL.md";
    const view=clients.preview(root,input);
    assert.equal(view.status,"READY",JSON.stringify(view));
    assert.deepEqual(view.files.map(f=>f.path),[path]);
    assert.deepEqual(readdirSync(root),[]);
    assert.equal(view.clients[0].discovery,"UNKNOWN");
    assert.equal(clients.apply(root,{...input,digest:view.digest}).status,"READY");
    const text=readFileSync(join(root,path),"utf8");
    assert.equal(text,readFileSync(new URL("../../skills/planstage/SKILL.md",import.meta.url),"utf8"));
    assert.equal(parse(text.split(/^---$/m)[1]).name,"planstage");
    assert.equal(clients.preview(root,input).files[0].action,"unchanged");
  }
});

test("Отпечаток связан с клиентом, каталогом и его привязкой",t=>{
  const root=project(t),other=project(t),input={clients:["codex"]};
  mkdirSync(join(root,".agents"));
  const {digest}=clients.preview(root,input);
  assert.match(digest,/^[0-9a-f]{64}$/);
  for(const invalid of [[],Array(1),["codex","codex"],["../outside"],["__proto__"],["codex","bad"]])
    assert.equal(clients.preview(root,{clients:invalid}).status,"BLOCKED");
  assert.equal(clients.apply(root,input).status,"BLOCKED");
  assert.equal(clients.apply(root,{...input,digest,path:"../other"}).status,"BLOCKED");
  assert.equal(clients.apply(root,{clients:["codex-desktop"],digest}).status,"BLOCKED");
  assert.equal(clients.apply(other,{...input,digest}).status,"BLOCKED");
  renameSync(join(root,".agents"),join(root,"old"));
  mkdirSync(join(root,".agents"));
  assert.equal(clients.apply(root,{...input,digest}).status,"BLOCKED");
  rmSync(join(root,".agents"),{recursive:true});
  symlinkSync(other,join(root,".agents"),"dir");
  assert.equal(clients.apply(root,{...input,digest}).status,"BLOCKED");
  assert.deepEqual(readdirSync(other),[]);
});

test("Общий путь Codex записывается один раз, ручная правка останавливает всю установку",t=>{
  const root=project(t),input={clients:["claude","codex","codex-desktop"]};
  const view=clients.preview(root,input);
  assert.equal(view.files.length,2);
  const dir=join(root,".agents/skills/planstage"),path=join(dir,"SKILL.md");
  mkdirSync(dir,{recursive:true});
  writeFileSync(path,"Мой текст");
  assert.equal(clients.apply(root,{...input,digest:view.digest}).status,"BLOCKED");
  assert.equal(clients.preview(root,input).status,"BLOCKED");
  assert.deepEqual(readdirSync(root),[".agents"]);
  assert.equal(readFileSync(path,"utf8"),"Мой текст");
  rmSync(path);
  symlinkSync(join(root,"other"),path);
  assert.equal(clients.preview(root,input).status,"BLOCKED");
});

import {catalog,ready,call} from "../helpers/core-public.mjs";
import {bin} from "../helpers/packed.mjs";

test("Клиент выполняет просмотр и подтверждение, исходный запрос воспроизводим",async t=>{
  const {request,options,root}=await catalog(t);
  const c=api.createCoreClient(options);
  const {operationId,digest}=ready(await c.preview(request));
  const command={...request,operationId,digest};
  const result=ready(await c.apply(command));
  assert.equal(result.stamp.generation,1);
  assert.deepEqual((await api.createCoreClient(options).apply(command)).stamp,result.stamp);
  assert.equal(readFileSync(join(root,"openspec/changes/add-catalog/stages.yaml"),"utf8").startsWith("version: 6"),true);
});

test("Экспорт показывает семь соответствий и сохраняет прежний изменённый навык",t=>{
  const root=project(t),dir=join(root,".agents/skills/planstage-implement");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"SKILL.md"),"Наша инструкция");
  const input={clients:["codex"]};
  const view=clients.preview(root,input);
  assert.equal(view.mappings.length,7);
  assert.equal(view.conflicts[0].path,".agents/skills/planstage-implement/SKILL.md");
  assert.equal(view.mappings.find(m=>m.from==="planning").separate,true);
  assert.equal(clients.apply(root,{...input,digest:view.digest}).status,"READY");
  assert.equal(readFileSync(join(dir,"SKILL.md"),"utf8"),"Наша инструкция");
});

const desktopRequest={tool:"desktop",mode:"preview",thread:"bound",intent:"execute",id:"add-catalog",unit:"T-01"};
async function desktopProject(t,observe,identify) {
  const {root,options,request,api:setup,id}=await catalog(t);
  const {stamp}=await call(setup,request);
  const active=await call(setup,{id,action:"activate",expected:stamp});
  const state={profileHash:"local",cwd:root,type:"idle",intent:"implement",enqueueCalls:0};
  const desktop={
    probe:async()=>state.incompatible?{profileHash:"",reasons:["CODEX_VERSION"]}:
      {profileHash:state.profileHash,canOpen:true,canDiscuss:true,canImplement:true,canPlan:false},
    read:async id=>({id,cwd:state.cwd,status:{type:state.type}}),
    open:async()=>{},
    confirmIntent:async(thread,intent)=>thread==="bound"&&state.intent===intent,
    lookup:async()=>({status:"UNKNOWN"}),
    enqueue:async()=>{state.enqueueCalls++;return {queueId:"one"};}
  };
  const {createCoreClient}=await installedModule("application/core-client");
  const connect=extra=>createCoreClient({...options,desktop,observe,identify,...extra});
  const core=connect();
  const change=input=>call(core,{expected:active.stamp,...input});
  return {root,core,connect,state,desktop,change,options};
}

describe("Desktop и сеанс",{concurrency:3},()=>{
for(const [reason,alter] of [
  ["CODEX_VERSION",({state})=>state.incompatible=true],
  ["THREAD_NOT_IDLE",({state})=>state.type="notLoaded"],
  ["THREAD_BINDING",({state})=>state.cwd=tmpdir()],
  ["THREAD_INTENT",({state})=>state.intent="discuss"],
  ["DESKTOP_LOOKUP_REQUIRED",({desktop})=>delete desktop.lookup],
  ["DESKTOP_INTENT_REQUIRED",({desktop})=>desktop.confirmIntent=true]
]) test("Desktop сохраняет ручной контекст без отправки · "+reason,async t=>{
  const fixture=await desktopProject(t);
  const {core,state}=fixture;
  const {operationId,digest}=await core.tools(desktopRequest);
  assert.ok(digest);
  await alter(fixture);
  const status=()=>core.read({action:"status",id:"add-catalog"});
  const before=await status();
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest});
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
  assert.ok(result.reasons.some(r=>r.code===reason),JSON.stringify(result.reasons));
  assert.ok(result.nextActions.includes("context"));
  const manual=await core.read({action:"context",id:"add-catalog",unit:"T-01"});
  assert.equal(manual.context.canEdit,false);
  assert.deepEqual((await status()).stamp,before.stamp);
  if(reason==="DESKTOP_LOOKUP_REQUIRED"||reason==="DESKTOP_INTENT_REQUIRED") {
    const {capabilities}=await core.tools({tool:"desktop",mode:"inspect"});
    assert.equal(capabilities.open.available,true);
    assert.equal(capabilities.discuss.available,false);
    assert.equal(capabilities.execute.available,false);
    assert.equal(capabilities.plan.available,false);
  }
});

test("Отзыв намерения между проверкой и очередью отменяет отправку",async t=>{
  const {core,state,desktop}=await desktopProject(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  let confirmations=0;
  desktop.confirmIntent=async()=>++confirmations<=2;
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest});
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"THREAD_INTENT");
});

test("После перезапуска ищем точный ID на всех страницах без повторной отправки",async t=>{
  const {desktop:provider}=await import("../../dist/providers/codex-desktop.mjs");
  const {root,core,desktop,connect,state}=await desktopProject(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  const request={...desktopRequest,mode:"apply",operationId,digest};
  desktop.enqueue=async()=>{state.enqueueCalls++;throw Error("Ответ потерян");};
  assert.equal((await core.tools(request)).status,"UNKNOWN");
  const page=(data=[],nextCursor=null)=>({data,nextCursor});
  let queue=[],history=[],calls=0;
  desktop.lookup=provider(root,{}).lookup;
  desktop.queue=async(thread,cursor)=>{
    calls++;
    return cursor==="next"?page(queue):page([{id:"unrelated",clientUserMessageId:"other"}],"next");
  };
  desktop.turns=async(thread,cursor)=>cursor==="older"?page([{id:"past",status:"completed"}]):page([],"older");
  desktop.items=async(thread,turnId,cursor)=>cursor==="more"?page(history):page([],"more");
  const pending=await connect().recoverDesktop({operationId});
  const lookup=()=>connect().recoverDesktop({operationId,digest:pending.digest});
  state.profileHash="other";
  assert.equal((await lookup()).status,"UNKNOWN");
  state.profileHash="local";
  state.cwd=tmpdir();
  assert.equal((await lookup()).status,"UNKNOWN");
  assert.equal(calls,0);
  state.cwd=root;
  assert.equal((await lookup()).status,"UNKNOWN");
  const found={id:"queue",clientUserMessageId:operationId};
  queue=[found,{...found,id:"duplicate"}];
  assert.equal((await lookup()).status,"UNKNOWN");
  queue=[found];
  history=[{turnId:"past",item:{type:"userMessage",clientId:operationId}}];
  assert.equal((await lookup()).status,"UNKNOWN");
  assert.equal((await connect().tools(request)).status,"UNKNOWN");
  assert.equal(calls,6);
  queue=[];
  const result=await lookup();
  assert.equal(result.status,"READY");
  assert.equal(result.outcome.turnId,"past");
  assert.equal(result.outcome.queueId,undefined);
  assert.deepEqual(await connect().tools(request),result);
  assert.equal(state.enqueueCalls,1);
  assert.deepEqual(await desktop.lookup("bound",operationId),{status:"READY",turnId:"past"});
  history=[];
  queue=[found];
  assert.deepEqual(await desktop.lookup("bound",operationId),{status:"READY",queueId:"queue"});
});

test("Адаптер Desktop различает неподдержанную пару и отсутствие подтверждения режима",async t=>{
  const {server}=await import("../helpers/codex-server.mjs");
  const {desktop}=await import("../../dist/providers/codex-desktop.mjs");
  const root=project(t),temp=project(t);
  for(const fault of ["version",""]) {
    const fake=server(temp,root,fault);
    const adapter=desktop(root,fake.installation);
    t.after(()=>adapter.close());
    const core=api.createCoreClient({root,desktop:adapter});
    const {capabilities}=await core.tools({tool:"desktop",mode:"inspect"});
    assert.equal(capabilities.open.available,!fault);
    assert.equal(capabilities.plan.available,false);
    for(const action of ["discuss","execute"]) {
      assert.equal(capabilities[action].available,false);
      assert.equal(capabilities[action].reasons[0].code,fault?"CODEX_VERSION":"DESKTOP_INTENT_REQUIRED");
      assert.deepEqual(capabilities[action].nextActions,["context"]);
    }
    assert.deepEqual(fake.opened,[]);
  }
});

test("Ошибка открытия закрывается сверкой без подтверждения доставки и повторного открытия",async t=>{
  const {core,state,desktop,connect,change}=await desktopProject(t);
  let opens=0,lookups=0;
  desktop.open=async()=>{opens++;throw Error("Нет ответа");};
  desktop.lookup=async()=>{lookups++;return {status:"READY",queueId:"foreign"};};
  const request={...desktopRequest,intent:"open"};
  const {operationId,digest}=await core.tools(request);
  const apply={...request,mode:"apply",operationId,digest};
  assert.equal((await core.tools(apply)).status,"UNKNOWN");
  const pending=await connect().recoverDesktop({operationId});
  assert.equal(pending.phase,"external");
  const resolved=await connect().recoverDesktop({operationId,digest:pending.digest});
  assert.equal(resolved.status,"UNKNOWN");
  assert.equal(resolved.reasons[0].code,"DESKTOP_OPEN_UNCONFIRMED");
  assert.equal(resolved.outcome,undefined);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.deepEqual(await connect().recoverDesktop({operationId}),resolved);
  assert.equal((await connect().tools(apply)).status,"UNKNOWN");
  await change({action:"begin",unit:"T-01",id:"add-catalog"});
  assert.deepEqual([opens,lookups,state.enqueueCalls],[1,0,0]);
});

test("Новый просмотр после потери ответа направляет к доступному списку исходных операций",async t=>{
  const {core,desktop}=await desktopProject(t);
  desktop.enqueue=async()=>{throw Error("Нет ответа");};
  const {operationId,digest}=await core.tools(desktopRequest);
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest});
  assert.equal(result.operationId,operationId);
  assert.deepEqual(result.nextActions,["recover"]);
  const next=await core.tools(desktopRequest);
  assert.equal(next.reasons[0].code,"RECOVERY_REQUIRED");
  assert.equal(next.operationId,undefined);
  assert.deepEqual(next.nextActions,["list"]);
  assert.ok(JSON.stringify((await core.tools({tool:"desktop",mode:"pending"})).pending).includes(operationId));
  const read=await core.read({action:"context",id:"add-catalog",unit:"T-01",params:{parent:operationId}});
  assert.equal(read.reasons[0].code,"INVALID_REQUEST");
});

for(const at of ["status","begin","desktop"]) test("C14. Правка во время просмотра Desktop · "+at,async t=>{
  let active=false,changed=false;
  const {core,root,state}=await desktopProject(t,({action})=>{
    if(active && action===at && !changed) {
      changed=true;
      const path=join(root,"openspec/changes/add-catalog/tasks.md");
      writeFileSync(path,readFileSync(path,"utf8").replace("API","UI"));
    }
    return {};
  });
  active=true;
  const result=await core.tools(desktopRequest);
  assert.equal(changed,true);
  assert.notEqual(result.status,"READY");
  assert.equal(result.text,undefined);
  assert.equal(state.enqueueCalls,0);
});

test("C14. Смена редакции во время последней проверки чата отменяет отправку",async t=>{
  const {core,state,desktop,root}=await desktopProject(t);
  const {digest,operationId}=await core.tools(desktopRequest);
  const read=desktop.read;
  let checks=0;
  const path=join(root,"openspec/changes/add-catalog/tasks.md");
  desktop.read=async thread=>{
    if(++checks===4) writeFileSync(path,readFileSync(path,"utf8")+"\nПравка\n");
    return read(thread);
  };
  const result=await core.tools({...desktopRequest,mode:"apply",digest,operationId});
  assert.ok(checks>=4);
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
  assert.match(readFileSync(path,"utf8"),/Правка/);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
});

test("C14. После смены настроек нужен новый просмотр Desktop",async t=>{
  const {core,state,root}=await desktopProject(t);
  const {digest,operationId}=await core.tools(desktopRequest);
  const path=join(root,".planstage/core.yaml");
  writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(path)),language:"en"}));
  const result=await core.tools({...desktopRequest,mode:"apply",digest,operationId});
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"PROJECT_CHANGED");
  assert.notEqual((await core.tools(desktopRequest)).status,"READY");
});

async function currentDesktop(t,observe) {
  const fixture=await desktopProject(t,observe);
  const {desktop,state}=fixture,probe=desktop.probe;
  state.permissions="desktop-current";
  state.queue=[];
  state.turn={id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1};
  desktop.probe=async()=>({...await probe(),permissions:state.permissions,canPlan:state.canPlan??false});
  desktop.queue=async()=>({data:state.queue,nextCursor:null});
  desktop.turns=async()=>({data:[state.turn],nextCursor:null});
  return fixture;
}

for(const intent of ["execute","discuss"]) test("C16. Текущие права требуют согласия · "+intent,async t=>{
  const {core,state,connect}=await currentDesktop(t);
  if(intent==="discuss") state.intent="discuss";
  const request={...desktopRequest,intent};
  const {operationId,digest,permissions}=await core.tools(request);
  assert.ok(digest);
  const apply={...request,mode:"apply",operationId,digest};
  const refused=await core.tools(apply);
  assert.equal(state.enqueueCalls,0);
  assert.equal(permissions,"desktop-current");
  assert.equal(refused.reasons[0].code,"CODEX_PERMISSIONS_REQUIRED");
  const confirmed={...apply,acceptDesktopPermissions:true};
  const result=await core.tools(confirmed);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  assert.deepEqual(await connect().tools(confirmed),result);
  assert.equal((await connect().tools(apply)).status,"BLOCKED");
  assert.equal(state.enqueueCalls,1);
});

for(const [reason,alter,expected] of [
  ["Смена прав",s=>delete s.permissions,"BLOCKED"],
  ["Нет сведений",s=>s.type="notLoaded","UNKNOWN"],
  ["Очередь",s=>s.queue.push({id:"one",clientUserMessageId:"two"}),"BLOCKED"],
  ["Нет очереди",s=>s.queue=undefined,"UNKNOWN"],
  ["Последний ход",s=>Object.assign(s.turn,{status:"inProgress",completedAt:null}),"BLOCKED"],
  ["Новый ход",s=>s.turn.id="cccccccc-cccc-cccc-cccc-cccccccccccc","BLOCKED"]
]) test("C16. Перед отправкой в связанный чат · "+reason,async t=>{
  const {core,state}=await currentDesktop(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  assert.ok(digest);
  alter(state);
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.status,expected);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
});

test("C16. Смена профиля во время последней проверки чата отменяет отправку",async t=>{
  const {desktop,state,core}=await currentDesktop(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  let count=0;
  const read=desktop.read;
  desktop.read=async thread=>{
    if(++count===4) state.profileHash="changed";
    return read(thread);
  };
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
});

test("C16. Открытие занятого связанного чата запрещено",async t=>{
  const {desktop,state,core}=await currentDesktop(t);
  let opened=0;
  desktop.open=async()=>{opened++};
  const request={...desktopRequest,intent:"open"};
  const {operationId,digest}=await core.tools(request);
  assert.ok(digest);
  state.queue.push({id:"one",clientUserMessageId:"two"});
  const result=await core.tools({...request,mode:"apply",operationId,digest});
  assert.equal(opened,0);
  assert.equal(result.status,"BLOCKED");
});

const planningRequest={tool:"desktop",mode:"preview",thread:"bound",intent:"plan",id:"alarm",
  candidate:{goal:"Предупредить через 60 секунд"}};
async function planningDesktop(t,onPlan) {
  const vote={id:"bob",subject:"plan",source:"user",authorized:true,type:"architecture",
    decision:"approved",independent:true,generation:1};
  const fixture=await currentDesktop(t,async({plan})=>{
    if(plan.id!=="alarm") return {};
    await onPlan?.(fixture.state);
    return {authors:["alice"],reviews:[vote]};
  });
  fixture.state.canPlan=true;
  fixture.state.intent="implement";
  const bind=await fixture.core.tools(bindRequest);
  assert.equal((await fixture.core.tools(confirmBinding(bind))).status,"READY");
  const candidate=await fixture.core.tools(planningRequest);
  assert.equal(candidate.reasons[0].code,"APPROVAL_STALE");
  Object.assign(vote,{revision:candidate.designDigest,policyDigest:candidate.policyDigest});
  return {...fixture,vote};
}
const confirmPlanning=({operationId,digest,designDigest,textDigest})=>({...planningRequest,operationId,digest,mode:"apply",
  acceptDesktopPermissions:true,acceptDesign:designDigest,acceptText:textDigest});

test("C16. Связанный план создаётся один раз с подтверждением дизайна и точного текста",async t=>{
  const {core,root,connect,state}=await planningDesktop(t);
  const plans=async()=>(await core.read()).plans.map(p=>p.id);
  const capabilities=await core.tools({tool:"desktop",mode:"inspect"});
  assert.equal(capabilities.capabilities.plan.available,true);
  const preview=await core.tools(planningRequest);
  assert.equal(preview.status,"READY",JSON.stringify(preview.reasons));
  assert.equal(preview.permissions,"desktop-current");
  assert.match(preview.text,/Предупредить через 60 секунд/);
  assert.equal(preview.independentReview.id,"bob");
  assert.deepEqual(await plans(),["add-catalog"]);
  const request=confirmPlanning(preview);
  for(const key of ["acceptDesktopPermissions","acceptDesign","acceptText"]) {
    const input={...request};
    delete input[key];
    assert.equal((await core.tools(input)).status,"BLOCKED",key);
    assert.deepEqual(await plans(),["add-catalog"]);
  }
  const result=await core.tools(request);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  assert.equal((await core.read({action:"status",id:"alarm"})).plan.status,"draft");
  assert.equal(JSON.parse(result.text).diff[0].after,readFileSync(join(root,"openspec/changes/alarm/.openspec.yaml"),"utf8"));
  assert.deepEqual(await connect().recoverDesktop({operationId:result.operationId}),result);
  assert.deepEqual(await connect().tools(request),result);
  assert.deepEqual((await plans()).sort(),["add-catalog","alarm"]);
  assert.equal(state.enqueueCalls,0);
});

for(const [reason,alter] of [
  ["Самопроверка",({vote})=>vote.id="alice"],
  ["Тот же участник",({vote})=>vote.principal="alice"],
  ["Отзыв",({vote})=>vote.revoked=true],
  ["Обязательное замечание",({vote})=>vote.remarks=[{id:"R",required:true,resolved:false}]],
  ["Неподтверждённое ревью агента",({vote})=>vote.source="agent"],
  ["Истечение решения",({vote})=>vote.expiresAt="2000-01-01T00:00:00Z"],
  ["Смена прав",({state})=>delete state.permissions],
  ["Очередь",({state})=>state.queue.push({id:"one",clientUserMessageId:"two"})],
  ["Изменение кандидата",(_,input)=>input.candidate={...input.candidate,goal:"90s"}],
  ["Замена текста",(_,input)=>input.acceptText="0".repeat(64)]
]) test("C16. Связанный план отклонён до записи · "+reason,async t=>{
  const fixture=await planningDesktop(t);
  const {core,state}=fixture;
  const preview=await core.tools(planningRequest);
  assert.equal(preview.status,"READY",JSON.stringify(preview.reasons));
  const request=confirmPlanning(preview);
  alter(fixture,request);
  assert.notEqual((await core.tools(request)).status,"READY");
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["add-catalog"]);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.equal(state.enqueueCalls,0);
});

test("C16. Восстановление не принимает исход после смены прав при поиске",async t=>{
  const {core,desktop,state,connect}=await currentDesktop(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  desktop.enqueue=async()=>{state.enqueueCalls++;throw Error("Ответ потерян");};
  const request={...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true};
  assert.equal((await core.tools(request)).status,"UNKNOWN");
  desktop.lookup=async()=>{delete state.permissions;return {status:"READY",queueId:"one"};};
  const pending=await connect().recoverDesktop({operationId});
  const lookup=()=>connect().recoverDesktop({operationId,digest:pending.digest});
  assert.equal((await lookup()).status,"UNKNOWN");
  state.permissions="desktop-current";
  desktop.lookup=async()=>({status:"READY",queueId:"one"});
  assert.equal((await lookup()).outcome.queueId,"one");
  assert.equal(state.enqueueCalls,1);
});

test("C16. Занятость при последнем подтверждении намерения отменяет создание",async t=>{
  const {core,desktop,state}=await planningDesktop(t);
  const preview=await core.tools(planningRequest);
  const input=confirmPlanning(preview);
  let count=0;
  desktop.confirmIntent=async()=>{
    if(++count===2) state.queue.push({id:"one",clientUserMessageId:"two"});
    return true;
  };
  const result=await core.tools(input);
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["add-catalog"]);
  assert.equal(result.status,"BLOCKED");
});

test("C16. Отзыв доступа во время последнего чтения ходов исключает отправку",async t=>{
  let allow=true;
  const {core,state,desktop}=await currentDesktop(t,()=>({permissions:{desktop:allow}}));
  const {digest,operationId}=await core.tools(desktopRequest);
  assert.ok(digest);
  const turns=desktop.turns;
  let reads=0;
  desktop.turns=async(...args)=>{
    if(++reads===4) allow=false;
    return turns(...args);
  };
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.equal(allow,false);
  allow=true;
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"PERMISSION_DENIED");
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
});

for(const fault of ["queue","permissions"]) test("C16. Изменение при проверке кандидата · "+fault,async t=>{
  let count,changed=false;
  const {core,state}=await planningDesktop(t,state=>{
    if(++count===2) {
      changed=true;
      if(fault==="permissions") delete state.permissions;
      else state.queue.push({id:"one",clientUserMessageId:"two"});
    }
  });
  const preview=await core.tools(planningRequest);
  assert.equal(preview.status,"READY");
  count=0;
  const result=await core.tools(confirmPlanning(preview));
  assert.equal(changed,true);
  const {plans}=await core.read();
  const {pending}=await core.tools({tool:"desktop",mode:"pending"});
  assert.deepEqual(plans.map(p=>p.id),["add-catalog"]);
  assert.deepEqual(pending,[]);
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
});

for(const fault of ["same","changed","revoked","invalid"])
  test("C16. Новый просмотр отозвал прежнее подтверждение · "+fault,async t=>{
    const {core,root,connect,vote}=await planningDesktop(t);
    const files=()=>readdirSync(root,{recursive:true}).sort().map(path=>
      [path,path.includes(".") && /\.(md|yaml|json)$/.test(path)?readFileSync(join(root,path),"base64"):null]);
    const before=files();
    const first=await core.tools(planningRequest);
    assert.equal(first.status,"READY");
    const again={...planningRequest,operationId:first.operationId};
    if(fault==="changed") again.candidate={...again.candidate,goal:"Изменено"};
    if(fault==="revoked") vote.revoked=true;
    if(fault==="invalid") delete again.candidate;
    const second=await connect().tools(again);
    assert.equal(second.status==="READY",fault==="same");
    delete vote.revoked;
    assert.deepEqual(files(),before);
    const stale=await core.tools(confirmPlanning(first));
    assert.deepEqual((await core.read()).plans.map(plan=>plan.id),["add-catalog"]);
    assert.notEqual(stale.status,"READY");
    assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
    const current=fault==="same"?second:await core.tools({...planningRequest,operationId:first.operationId});
    assert.notEqual(current.digest,first.digest);
    const applied=await connect().tools(confirmPlanning(current));
    assert.equal(applied.status,"READY");
    assert.deepEqual(await core.tools(confirmPlanning(current)),applied);
    assert.deepEqual(await connect().recoverDesktop({operationId:first.operationId}),applied);
  });

test("C16. Поздний просмотр не восстанавливает отозванное подтверждение",async t=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let hold=false;
  const {core,connect}=await planningDesktop(t,async()=>{
    if(!hold) return;
    hold=false;
    started.resolve();
    await resume.promise;
  });
  const request={...planningRequest,operationId:"one"};
  hold=true;
  const late=core.tools(request);
  await started.promise;
  const current=await connect().tools(request);
  resume.resolve();
  const expired=await late;
  assert.notEqual(expired.status,"READY");
  assert.equal(expired.digest,undefined);
  assert.equal((await core.tools(confirmPlanning(current))).status,"READY");
});

test("C16. Новый просмотр во время последней сверки отменяет ожидающую запись",async t=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let count;
  const {core,connect}=await planningDesktop(t,async()=>{
    if(++count===2) {
      started.resolve();
      await resume.promise;
    }
  });
  const first=await core.tools(planningRequest);
  count=0;
  const write=core.tools(confirmPlanning(first));
  await started.promise;
  const current=await connect().tools({...planningRequest,operationId:first.operationId});
  resume.resolve();
  assert.notEqual((await write).status,"READY");
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["add-catalog"]);
  assert.equal((await core.tools(confirmPlanning(current))).status,"READY");
});

const bindRequest={tool:"desktop",intent:"bind-planning",mode:"preview",thread:"bound"};
const confirmBinding=({digest,operationId})=>({...bindRequest,mode:"apply",digest,operationId,acceptDesktopPermissions:true});

function anotherProcess(t,root,vote) {
  const script=`
    import {createCoreClient} from ${JSON.stringify(join(bin,"../../dist/index.js"))};
    const [root,vote]=JSON.parse(process.argv[1]);
    const desktop={
      probe:async()=>({profileHash:"local",permissions:"desktop-current",canOpen:true,canPlan:true,canImplement:true,canDiscuss:true}),
      read:async id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:async()=>true,
      queue:async()=>({data:[],nextCursor:null}),
      turns:async()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null})};
    const core=createCoreClient({root,actor:{id:"alice",session:"a",workspace:"one"},
      desktop,observe:({plan})=>plan.id==="alarm"?{authors:["alice"],reviews:[vote]}:{}});
    process.on("message",async input=>process.send(await (input.tool?core.tools(input):core.recoverDesktop(input))));
  `;
  const child=spawn(process.execPath,["--input-type=module","-e",script,JSON.stringify([root,vote])],
    {stdio:["ignore","ignore","inherit","ipc"]});
  t.after(()=>child.kill());
  return async input=>{
    child.send(input);
    const [reply]=await once(child,"message",{signal:AbortSignal.timeout(10000)});
    return reply;
  };
}

test("C16. Два процесса не могут одновременно подтвердить один связанный план",async t=>{
  const {core,root,vote}=await planningDesktop(t);
  const remote=anotherProcess(t,root,vote);
  const first=await core.tools(planningRequest);
  assert.equal(first.status,"READY");
  const request={...planningRequest,operationId:first.operationId};
  const competing=await remote(request);
  assert.notEqual(competing.status,"READY");
  assert.equal(competing.reasons[0].code,"PLANNING_BINDING_REQUIRED");
  const bind=await remote(bindRequest);
  assert.equal(bind.status,"READY");
  assert.equal((await remote(confirmBinding(bind))).status,"READY");
  const latest=await remote(request);
  assert.equal(latest.status,"READY");
  const old=await core.tools(confirmPlanning(first));
  assert.notEqual(old.status,"READY");
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.deepEqual((await core.read()).plans.map(plan=>plan.id),["add-catalog"]);
  const applied=await remote(confirmPlanning(latest));
  assert.equal(applied.status,"READY",JSON.stringify(applied.reasons));
  assert.deepEqual(await core.tools(confirmPlanning(latest)),applied);
  assert.deepEqual(await core.recoverDesktop({operationId:first.operationId}),applied);
  assert.equal((await core.read()).plans.length,2);
});

test("C16. Условная перепривязка не перезаписывает другого владельца",async t=>{
  const {core,root,vote}=await planningDesktop(t);
  const remote=anotherProcess(t,root,vote);
  const first=await core.tools(bindRequest);
  const second=await remote(bindRequest);
  assert.equal(first.status,"READY");
  assert.equal(second.status,"READY");
  const applied=await remote(confirmBinding(second));
  assert.equal(applied.status,"READY");
  assert.notEqual((await core.tools(confirmBinding(first))).status,"READY");
  assert.notEqual((await core.tools(planningRequest)).status,"READY");
  assert.equal((await remote(planningRequest)).status,"READY");
  assert.deepEqual(await core.recoverDesktop({operationId:second.operationId}),applied);
});

test("C16. Для привязки чата нужны право записи, полномочия Desktop и подтверждение",async t=>{
  const permissions={desktop:true,write:true};
  const {core,state}=await currentDesktop(t,()=>({permissions}));
  state.canPlan=true;
  const first=await core.tools(bindRequest);
  assert.equal(first.status,"READY");
  const request=confirmBinding(first);
  assert.notEqual((await core.tools({...request,acceptDesktopPermissions:false})).status,"READY");
  for(const key of ["desktop","write"]) {
    permissions[key]=false;
    assert.notEqual((await core.tools(request)).status,"READY");
    permissions[key]=true;
    assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  }
  assert.equal((await core.tools(request)).status,"READY");
  assert.equal(state.enqueueCalls,0);
});

test("C16. Перепривязка из второго процесса не прерывает начатую запись",async t=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let hold=false;
  const {core,root,vote}=await planningDesktop(t,async()=>{
    if(!hold) return;
    hold=false;
    started.resolve();
    await resume.promise;
  });
  const remote=anotherProcess(t,root,vote);
  const first=await core.tools(planningRequest);
  const transfer=await remote(bindRequest);
  assert.equal(transfer.status,"READY");
  hold=true;
  const request=confirmPlanning(first);
  const applying=core.tools(request);
  await started.promise;
  try {
    assert.notEqual((await remote(confirmBinding(transfer))).status,"READY");
  } finally {resume.resolve();}
  const applied=await applying;
  assert.equal(applied.status,"READY");
  assert.deepEqual(await remote(request),applied);
  assert.deepEqual(await remote({operationId:first.operationId}),applied);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.equal((await core.read()).plans.length,2);
});

for(const fault of ["profile","queue","turn","none"])
  test("ARCH-10. Чат после авторизации "+fault,t=>desktopAuthorization(t,4,fault));
for(const fault of ["profile","queue","unknown","none"])
  test("ARCH-10s. Чат после последней авторизации "+fault,t=>desktopAuthorization(t,5,fault));

async function desktopAuthorization(t,at,fault) {
  let reads=0;
  const {core,state,desktop,root}=await currentDesktop(t,({phase})=>{
    if(phase==="apply" && reads===at) {
      if(fault==="unknown") state.queue=undefined;
      if(fault==="profile") state.profileHash="changed";
      if(fault==="queue") state.queue=[{id:"one",clientUserMessageId:"two"}];
      if(fault==="turn") state.turn.id="cccccccc-cccc-cccc-cccc-cccccccccccc";
    }
    return {};
  });
  const queue=desktop.queue;
  desktop.queue=async(...args)=>{reads++;return queue(...args);};
  const {operationId,digest}=await core.tools(desktopRequest);
  assert.ok(digest);
  const bytes=()=>readFileSync(join(root,"openspec/changes/add-catalog/tasks.md"));
  const before=bytes();
  reads=0;
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.deepEqual(bytes(),before);
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  assert.equal(state.enqueueCalls,Number(fault==="none"));
  if(fault==="none") assert.equal(result.status,"READY");
  else assert.equal(result.reasons[0].code,{queue:"CODEX_BUSY",profile:"DESKTOP_PROFILE_CHANGED",turn:"STALE_PREVIEW",
    unknown:"CODEX_OBSERVATION"}[fault]);
}

for(const mode of ["begin","status","desktop","alice"]) test("ARCH-11. Личность допуска "+mode,async t=>{
  const identify=({action})=>({id:mode===action?"bob":"alice",session:"same",workspace:"one"});
  const {core,state}=await desktopProject(t,()=>({}),identify);
  const view=await core.tools(desktopRequest);
  if(mode==="alice") {
    ready(view);
    assert.match(view.text,/T-01/);
    const {operationId,digest}=view;
    ready(await core.tools({...desktopRequest,mode:"apply",operationId,digest}));
  } else assert.equal(view.reasons[0]?.code,"IDENTITY_CHANGED");
  assert.equal(state.enqueueCalls,Number(mode==="alice"));
});

for(const current of [true,false]) for(const missing of ["queue","turns","both","none"]) {
  test("ARCH-12. Доступность открытия чата "+[current,missing],async t=>{
    const {core,desktop,state}=await currentDesktop(t);
    if(!current) delete state.permissions;
    for(const method of ["queue","turns"]) if(missing==="both"||missing===method) delete desktop[method];
    let opened=0;
    desktop.open=async()=>{opened++;};
    const {capabilities:{open}}=await core.tools({tool:"desktop",mode:"inspect"});
    const result=await core.tools({...desktopRequest,intent:"open"});
    const available=missing==="none"||(!current&&missing==="both");
    assert.equal(open.available,available);
    assert.equal(result.status,available?"READY":"UNKNOWN");
    if(!available) {
      assert.equal(open.reasons[0].code,"DESKTOP_HISTORY_REQUIRED");
      assert.deepEqual(result.reasons,open.reasons);
    }
    assert.equal(opened,0);
    assert.equal(state.enqueueCalls,0);
  });
}

for(const permission of ["desktop","begin","unchanged"]) test("ARCH-10r. Полномочия при последнем чтении ходов "+permission,async t=>{
  let allow=true,reads=0;
  const {core,state,desktop,root}=await currentDesktop(t,()=>({permissions:{[permission]:allow}}));
  const {digest,operationId}=await core.tools(desktopRequest);
  assert.ok(digest);
  const bytes=()=>readFileSync(join(root,"openspec/changes/add-catalog/tasks.md"));
  const before=bytes();
  const turns=desktop.turns;
  desktop.turns=async(...args)=>{
    if(++reads===5&&permission!=="unchanged") allow=false;
    return turns(...args);
  };
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.equal(reads,5);
  assert.deepEqual(bytes(),before);
  assert.equal(state.enqueueCalls,Number(permission==="unchanged"));
  allow=true;
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  if(permission==="unchanged") assert.equal(result.status,"READY");
  else assert.equal(result.reasons[0].code,"PERMISSION_DENIED");
});

for(const mode of ["missing","collision","pending"]) test("C16. Восстановление propose · "+mode,async t=>{
  const {options,connect}=await planningDesktop(t);
  const {bind}=await installedModule("application/core");
  const {state}=ready(await bind(options,{action:"desktop"},"preview")).value;
  let offline=true;
  const core=connect({state:{...state,
    register:async request=>{
      if(!offline||mode==="pending") return state.register(request);
      return {status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
    },
    commit:async(...args)=>offline?{status:"UNKNOWN",reasons:[{code:"OFFLINE"}]}:state.commit(...args)}});
  const request=confirmPlanning(ready(await core.tools(planningRequest)));
  const {operationId}=request;
  assert.equal((await core.tools(request)).status,"UNKNOWN");
  offline=false;
  if(mode==="collision") await call(core,{action:"propose",id:"alarm",operationId,goal:"Не связанный с чатом замысел"});
  const {digest}=ready(await core.recoverDesktop({operationId}));
  const result=await core.recoverDesktop({operationId,digest});
  if(mode==="collision") assert.equal(result.reasons[0]?.code,"OPERATION_CONFLICT");
  else {
    ready(result);
    assert.equal(ready(await core.read({action:"status",id:"alarm"})).plan.status,"draft");
  }
  assert.deepEqual(ready(await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
});

test("R11 R12 R20 R33. Выбор, рабочий сеанс и потеря подтверждения до истечения резерва",async t=>{
  const {activeFinish,task,stage}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,state}=await activeFinish(t,{exclusivity:"task",units:[
    stage,task("B",{assignee:"bob"}),task("C"),task("A",{assignee:"alice"})]});
  const id=stamp.id;
  const options=client("first");
  const registry=state.registry;
  let lost=false,down=false,transitions=0,renew=true;
  options.observe=()=>({permissions:{renew}});
  options.state={...state,registry(identity){
    const original=registry(identity);
    return {...original,transition:async input=>{
      const reply=await original.transition(input);
      transitions++;
      if(lost) return {status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
      return reply;
    },read:()=>down?{status:"UNKNOWN",reasons:[{code:"OFFLINE"}]}:original.read()};
  }};
  const {createCoreClient}=await installedModule("application/core-client");
  const one=createCoreClient(options),two=createCoreClient(client("second"));
  const bob=createCoreClient({...client("bob"),actor:{...client("bob").actor,id:"bob"}});
  const next=async c=>ready(await c.read({id,action:"next"})).choice.id;
  assert.equal(await next(one),"A");
  const step={id,unit:"A",expected:stamp};
  await call(bob,{...step,action:"claim"});
  assert.equal(await next(one),"C");
  await call(two,{...step,unit:"C",action:"claim"});
  assert.equal(await next(one),"B");
  await call(bob,{...step,action:"release"});
  const {lease}=await call(one,{...step,action:"claim"});
  const begin=await call(one,{...step,action:"begin"});
  const active={...step,expected:begin.stamp};
  control.now=lease.renewAt;
  ready(await one.maintain(active,{}));
  assert.equal(transitions,1);
  lost=true;
  const outcome=await one.maintain(active,{checking:true});
  assert.equal(outcome.status,"UNKNOWN");
  assert.equal(outcome.canEdit,false);
  assert.equal(transitions,2);
  assert.ok(control.now<lease.expiresAt);
  down=true;
  assert.notEqual((await one.resumeLease()).status,"READY");
  down=false;
  renew=false;
  assert.notEqual((await one.resumeLease()).status,"READY");
  renew=true;
  assert.equal((await one.preview({...active,action:"finish"})).reasons[0].code,"LEASE_UNCONFIRMED");
  lost=false;
  const recovered=ready(await one.resumeLease());
  assert.equal(recovered.lease.expiresAt,lease.expiresAt+control.now-lease.issuedAt);
  mkdirSync(join(options.root,"src"));
  writeFileSync(join(options.root,"src/A"),"незавершённая работа");
  const released=await call(one,{...active,action:"release"});
  assert.equal(released.continuation.attempts[0].id,begin.attempt.id);
  assert.equal(released.queue.choice.id,"A");
  const checkpoint=ready(await createCoreClient(options).read({id,action:"history"})).continuation;
  assert.deepEqual(checkpoint,released.continuation);
  assert.notEqual(checkpoint.workspace.untracked,begin.attempt.baseline.untracked);
  assert.deepEqual(checkpoint.remaining,["A"]);
  const current=await one.read({id,action:"status"});
  assert.equal(current.plan.units.find(u=>u.id==="A").assignee,"alice");
  assert.equal(current.progress.A,"in_progress");
});

});

for(const code of ["PERMISSION_DENIED","THREAD_NOT_IDLE","STALE_PREVIEW"]) test("Перед отправкой повторно проверяются права, чат и срок · "+code,async t=>{
  let granted=true,count=0;
  const observe=()=>({permissions:{read:true,begin:granted,implement:granted}});
  const {core,state,desktop}=await desktopProject(t,observe);
  const {operationId,digest,expiresAt}=await core.tools(desktopRequest);
  assert.ok(digest);
  desktop.confirmIntent=async()=>{
    if(++count===3) {
      if(code==="PERMISSION_DENIED") granted=false;
      if(code==="THREAD_NOT_IDLE") state.type="active";
      if(code==="STALE_PREVIEW") t.mock.method(Date,"now",()=>Date.parse(expiresAt)+1);
    }
    return true;
  };
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest});
  assert.equal(count,3);
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
  assert.ok(result.reasons.some(r=>r.code===code),JSON.stringify(result.reasons));
  assert.deepEqual((await core.tools({tool:"desktop",mode:"pending"})).pending,[]);
  if(!granted) assert.equal((await core.read({action:"context",id:"add-catalog",unit:"T-01"})).status,"BLOCKED");
});

test("R12. Одинаковый ID в двух планах, истечение, фактическое авторство и неизменные предпочтения",async t=>{
  const {activeFinish,stage,task}=await import("../helpers/core-finish.mjs");
  const unit="T-01";
  const {stamp,root,client,control,original}=await activeFinish(t,{exclusivity:"task",units:[stage,task(unit,{assignee:"alice"})]});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("a");
  const alice=createCoreClient(options);
  const bob=createCoreClient({...options,actor:{...options.actor,id:"bob",session:"b"},
    inspectAttempt:()=>({status:"READY",value:{mode:"transfer",proof:"a".repeat(64),complete:true}})});
  const id="another";
  const dir=join(root,"openspec/changes",id);
  mkdirSync(dir);
  for(const name of ["proposal.md","design.md",".openspec.yaml"])
    writeFileSync(join(dir,name),readFileSync(join(root,"openspec/changes",stamp.id,name)));
  writeFileSync(join(dir,"tasks.md"),original);
  const draft=await call(alice,{id,action:"attach",graph:{units:[stage,task(unit,{assignee:"bob"})],noDeltaReason:"Internal change"}});
  const second=await call(alice,{id,action:"activate",expected:draft.stamp});
  async function check() {
    for(const [key,assignee] of [[id,"bob"],[stamp.id,"alice"]]) {
      const current=ready(await bob.read({action:"status",id:key}));
      assert.equal(current.plan.units.find(row=>row.id===unit).assignee,assignee);
    }
  }
  const step={id:stamp.id,unit,expected:stamp};
  const firstLease=await call(alice,{...step,action:"claim"});
  const file=join(dir,"stages.yaml");
  const saved=readFileSync(file,"utf8");
  writeFileSync(file,JSON.stringify({...parse(saved),coordination:null}));
  const rejected=await bob.preview({id,action:"revise",expected:second.stamp});
  assert.equal(rejected.status,"BLOCKED");
  assert.match(rejected.reasons[0].message,/coordination/);
  const registry=ready(await bob.read({action:"registry",id:stamp.id})).registry;
  assert.deepEqual(registry.entries,[firstLease.lease]);
  writeFileSync(file,saved);
  await check();
  const renewed=await call(alice,{...step,action:"renew"});
  const first=await call(alice,{...step,action:"begin"});
  await check();
  control.now=renewed.lease.expiresAt;
  await check();
  const next={...step,expected:first.stamp};
  await call(bob,{...next,action:"claim"});
  const start=await call(bob,{...next,action:"begin"});
  await call(bob,{...next,action:"finish",expected:start.stamp});
  await check();
  const events=ready(await bob.read({id:stamp.id,action:"history"})).events;
  assert.deepEqual(events.filter(e=>e.type==="begin"||e.type==="finish").map(e=>e.actor),["alice","bob","bob"]);
});

async function monitoredLease(t,activity,extra={}) {
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,registry}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("worker");
  const api=createCoreClient({...options,activity,...extra});
  t.after(()=>api.close());
  t.mock.timers.enable({apis:["setTimeout"]});
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  const {lease}=await call(api,{...step,action:"claim"});
  const tick=async delta=>{
    control.now+=delta;
    t.mock.timers.tick(delta);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const entry=async()=>ready(await registry(options).read()).value.entries.find(row=>row.unit===step.unit);
  return {api,step,lease,tick,entry};
}

for(const [mode,monitored] of [["live",false],["expired",true],["reclaimed",false],["same-session",true],["unavailable",true]])
test("B2 begin сверяет право правок после фиксации · "+mode,async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,state,control,lease,registry}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("worker");
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  let expiresAt,committed;
  const delayed={...state,async commit(...args){
    const reply=await state.commit(...args);
    if(reply.status==="READY"&&args[0].work?.action==="begin") {
      committed=reply.value;
      if(["expired","reclaimed","same-session"].includes(mode)) control.now=expiresAt;
      if(mode==="same-session") await lease(options,committed);
      if(mode==="reclaimed") await lease(client("other"),committed);
    }
    return reply;
  },registry(identity){
    const current=state.registry(identity);
    if(!committed||mode!=="unavailable") return current;
    return {...current,read:async()=>({status:"UNKNOWN",reasons:[{code:"REGISTRY_UNAVAILABLE"}]})};
  }};
  const api=createCoreClient({...options,state:delayed,activity:monitored?()=>({working:true}):undefined});
  t.after(()=>api.close());
  const held=await call(api,{...step,action:"claim"});
  expiresAt=held.lease.expiresAt;
  control.now=expiresAt-1;
  const result=await call(api,{...step,action:"begin"});
  assert.deepEqual(result.stamp,committed);
  assert.equal(result.attempt.lease.leaseId,held.lease.leaseId);
  const {entries}=ready(await registry(options).read()).value;
  if(mode==="reclaimed"||mode==="same-session") {
    assert.equal(entries[0].session,mode==="reclaimed"?"other":"worker");
    assert.notEqual(entries[0].leaseGeneration,held.lease.leaseGeneration);
  }
  if(mode==="expired") assert.deepEqual(entries,[]);
  assert.equal(result.canEdit,mode==="live");
});

test("F3 begin на 19-й минуте сохраняет опрос на 20-й",async t=>{
  const sign=t.mock.fn(()=>({working:false}));
  const {api,step,lease,tick,entry}=await monitoredLease(t,sign);
  await tick(600000);
  assert.equal((await entry()).expiresAt,lease.expiresAt);
  sign.mock.mockImplementation(()=>({checking:true}));
  await tick(540000);
  await call(api,{...step,action:"begin"});
  await tick(60000);
  assert.equal(sign.mock.callCount(),2);
  assert.equal((await entry()).expiresAt,lease.expiresAt+1200000);
});

test("F3 параллельная задача и смена поколения во время опроса",async t=>{
  let answer=Promise.withResolvers();
  const sign=t.mock.fn(()=>answer.promise);
  const {api,step,lease,tick,entry}=await monitoredLease(t,input=>input.unit==="T-01"?sign():{});
  await tick(600000);
  assert.equal(sign.mock.callCount(),1);
  const neighbor={...step,unit:"T-02"};
  await call(api,{...neighbor,action:"claim"});
  const {stamp}=await call(api,{...neighbor,action:"begin"});
  const version=ready(await api.read({id:step.id,action:"registry"})).registry.version;
  answer.resolve({checking:true});
  await tick(0);
  assert.equal((await entry()).registryVersion,version+1);
  assert.equal((await entry()).expiresAt,lease.expiresAt+600000);
  assert.deepEqual((await entry()).expected,stamp);
  assert.equal(sign.mock.callCount(),1);

  answer=Promise.withResolvers();
  await tick(600000);
  assert.equal(sign.mock.callCount(),2);
  const current={...step,expected:stamp};
  await call(api,{...current,action:"release"});
  const next=await call(api,{...current,action:"claim"});
  assert.notEqual(next.lease.leaseGeneration,lease.leaseGeneration);
  answer.resolve({checking:true});
  await tick(599999);
  assert.deepEqual(await entry(),next.lease);
  assert.equal(sign.mock.callCount(),2);
  await tick(1);
  assert.equal(sign.mock.callCount(),3);
  assert.equal((await entry()).expiresAt,next.lease.expiresAt+600000);
});

for(const concurrent of ["begin","revise"])
test("F3 "+concurrent+" между чтением реестра и preview renew",async t=>{
  const started=Promise.withResolvers(),answer=Promise.withResolvers();
  const pauses=[],versions=[];
  const sign=t.mock.fn(()=>({working:true}));
  const {api,step,lease,tick,entry}=await monitoredLease(t,input=>input.unit==="T-01"?sign():{},{
    onPause:result=>pauses.push(result),
    observe:async({action,phase,stamp,unit})=>{
      if(action==="renew"&&phase==="preview"&&unit==="T-01") {
        versions.push(stamp.stateVersion);
        if(versions.length===1) {
          started.resolve();
          await answer.promise;
        }
      }
      return {};
    }
  });
  const neighbor={...step,unit:"T-02"};
  if(concurrent==="begin") await call(api,{...neighbor,action:"claim"});
  await tick(600000);
  await started.promise;
  if(concurrent==="revise") {
    const {stamp}=await call(api,{id:step.id,expected:step.expected,action:"revise",
      graph:{noDeltaReason:"Changed assumptions"}});
    assert.notEqual(stamp.revision,step.expected.revision);
    answer.resolve();
    await tick(0);
    await tick(600000);
    assert.deepEqual(pauses.map(row=>row.reasons[0].code),["STALE_REVISION"]);
    assert.deepEqual(versions,[step.expected.stateVersion]);
    assert.equal(sign.mock.callCount(),1);
    assert.equal((await entry()).expiresAt,lease.expiresAt);
    return;
  }
  const {stamp}=await call(api,{...neighbor,action:"begin"});
  const version=ready(await api.read({id:step.id,action:"registry"})).registry.version;
  answer.resolve();
  await tick(0);
  assert.deepEqual(pauses,[]);
  assert.deepEqual(versions,[step.expected.stateVersion,stamp.stateVersion]);
  assert.equal((await entry()).registryVersion,version+1);
  assert.deepEqual((await entry()).expected,stamp);
  assert.equal((await entry()).expiresAt,lease.expiresAt+600000);
  assert.equal(sign.mock.callCount(),1);
  await tick(600000);
  assert.equal(sign.mock.callCount(),2);
  assert.equal((await entry()).expiresAt,lease.expiresAt+1200000);
});

test("F3 ручной renew задаёт новый срок опроса, закрытие отменяет ожидающий ответ",async t=>{
  const answer=Promise.withResolvers();
  const sign=t.mock.fn(()=>answer.promise);
  const {api,step,tick,entry}=await monitoredLease(t,sign);
  await tick(540000);
  const {lease}=await call(api,{...step,action:"renew"});
  await tick(599999);
  assert.equal(sign.mock.callCount(),0);
  await tick(1);
  assert.equal(sign.mock.callCount(),1);
  api.close();
  answer.resolve({working:true});
  await tick(0);
  assert.deepEqual(await entry(),lease);
});

test("F3 ручной renew во время опроса исключает параллельный запрос активности",async t=>{
  const answer=Promise.withResolvers();
  const sign=t.mock.fn(()=>answer.promise);
  const {api,step,tick,entry}=await monitoredLease(t,sign);
  await tick(600000);
  assert.equal(sign.mock.callCount(),1);
  const {lease}=await call(api,{...step,action:"renew"});
  await tick(600000);
  assert.equal(sign.mock.callCount(),1);
  assert.deepEqual(await entry(),lease);
  answer.resolve({working:true});
  await tick(0);
  assert.equal(sign.mock.callCount(),2);
  assert.equal((await entry()).expiresAt,lease.expiresAt+600000);
});

test("F3 запоздалый UNKNOWN при просмотре renew сохраняет ключ потерянного release",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,state,stamp}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const started=Promise.withResolvers(),answer=Promise.withResolvers();
  const lost={status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
  let reads;
  const api=createCoreClient({...client("worker"),state:{...state,registry:identity=>{
    const real=state.registry(identity);
    return {...real,read:()=>{
      // Первое чтение в maintain получает состояние, второе проверяет renew.
      if(reads!==undefined&&++reads===2) {
        started.resolve();
        return answer.promise;
      }
      return real.read();
    },transition:async(...args)=>{
      const result=await real.transition(...args);
      return args[0].action==="release"?lost:result;
    }};
  }}});
  t.after(()=>api.close());
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  await call(api,{...step,action:"claim"});
  const neighbor={...step,unit:"T-02"};
  await call(api,{...neighbor,action:"claim"});
  const release={...neighbor,action:"release"};
  const {digest,operationId}=ready(await api.preview(release));
  reads=0;
  const pending=api.maintain(step,{working:true});
  await started.promise;
  assert.equal((await api.apply({...release,digest,operationId})).status,"UNKNOWN");
  answer.resolve(lost);
  assert.equal((await pending).status,"UNKNOWN");
  const resumed=ready(await api.resumeLease());
  assert.equal(resumed.lease.operationId,operationId);
  assert.equal(resumed.lease.action,"release");
});

test("R23 R33. Таймер ждёт треть срока, без активности не продлевает, после закрытия не остаётся",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,registry}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("worker");
  const sign=t.mock.fn(()=>({working:false}));
  const api=createCoreClient({...options,activity:sign});
  const input={id:stamp.id,unit:"T-01",action:"claim",expected:stamp};
  const {digest,operationId}=ready(await api.preview(input));
  t.mock.timers.enable({apis:["setTimeout"]});
  const {lease}=ready(await api.apply({...input,operationId,digest}));
  await call(api,{...input,action:"begin"});
  const interval=lease.renewAt-lease.issuedAt;
  const tick=async delta=>{
    control.now+=delta;
    t.mock.timers.tick(delta);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const entry=async()=>ready(await registry(options).read()).value.entries[0];
  await tick(interval-1);
  assert.equal(sign.mock.callCount(),0);
  await tick(1);
  assert.equal(sign.mock.callCount(),1);
  assert.equal((await entry()).expiresAt,lease.expiresAt);
  sign.mock.mockImplementation(()=>({checking:true}));
  await tick(interval);
  assert.equal(sign.mock.callCount(),2);
  assert.equal((await entry()).expiresAt,lease.expiresAt+2*interval);
  api.close();
  await tick(interval);
  assert.equal(sign.mock.callCount(),2);
});

test("C16. До записи проверяется право Desktop на конкретную редакцию",async t=>{
  let allow=true;
  const {core,state}=await desktopProject(t,({action,stamp})=>({permissions:{desktop:allow||action!=="desktop"||!stamp}}));
  const {digest,operationId}=ready(await core.tools(desktopRequest));
  allow=false;
  const result=await core.tools({...desktopRequest,mode:"apply",digest,operationId});
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"PERMISSION_DENIED");
});

test("C16. Для отправки нужен воспроизводимый сеанс",async t=>{
  const {connect,state}=await desktopProject(t);
  const local=connect({actor:undefined});
  const result=await local.tools(desktopRequest);
  assert.equal(result.reasons[0]?.code,"SESSION_REQUIRED");
  assert.equal((await local.tools({tool:"desktop",mode:"inspect"})).status,"READY");
  assert.equal(state.enqueueCalls,0);
});

test("R16. Клиент освобождает ожидающий этап после finish и сохраняет точку перед уходом",async t=>{
  const {activeFinish,stage,task,start}=await import("../helpers/core-finish.mjs");
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["X"]}),{...stage,id:"X"}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,rows:units.slice(1),exclusivity:"stage",limit:1});
  const options=client("worker");
  const first=await lease(options,stamp);
  const expected=await start(options,stamp);
  const {createCoreClient}=await installedModule("application/core-client");
  const api=createCoreClient(options);
  const result=await call(api,{action:"finish",unit:"T-01",id:stamp.id,expected});
  assert.equal(ready(await registry(options).read()).value.entries.length,0);
  assert.equal(result.queue.choice.id,"X");
  assert.deepEqual(result.continuation.remaining,["T-02"]);
  assert.ok(result.continuation.results.some(row=>row.unit==="T-01"&&row.result));
  assert.deepEqual(ready(await api.read({id:stamp.id,action:"history"})).continuation,result.continuation);
  const external={id:stamp.id,unit:"X",expected:result.stamp};
  await call(api,{...external,action:"claim"});
  await call(api,{...external,action:"release"});
  const history=ready(await api.read({id:stamp.id,action:"history"}));
  assert.deepEqual(history.continuations.map(row=>row.unit),["S","X"]);
  assert.deepEqual(history.continuations[0],result.continuation);
  await call(api,{...external,action:"claim"});
  const started=await call(api,{...external,action:"begin"});
  const done=await call(api,{...external,action:"finish",expected:started.stamp});
  const choice=ready(await api.read({id:stamp.id,action:"next"})).choice;
  assert.equal(choice.id,"T-02");
  assert.equal(choice.action,"claim");
  const resume={id:stamp.id,unit:choice.id,expected:done.stamp};
  const held=await call(api,{...resume,action:"claim"});
  assert.ok(held.lease.leaseGeneration>first.leaseGeneration);
  assert.equal(held.lease.scope.unit,"S");
  const next=await call(api,{...resume,action:"begin"});
  assert.equal(next.attempt.unit,"T-02");
  assert.equal(next.attempt.lease.leaseId,held.lease.leaseId);
});

test("R24. Известный отказ defer не ожидает несуществующего исхода",async t=>{
  const {activeFinish,start}=await import("../helpers/core-finish.mjs");
  const {client,stamp,lease,control,state}=await activeFinish(t,{exclusivity:"task"});
  const one=client("a"),two=client("b"),id=stamp.id,unit="T-01";
  const held=await lease(one,stamp);
  const expected=await start(one,stamp);
  control.now=held.expiresAt;
  await lease(two,expected);
  two.inspectAttempt=()=>({status:"UNKNOWN",reasons:[{code:"OFFLINE"}]});
  two.state={...state,registry:identity=>({...state.registry(identity),
    defer:async()=>({status:"BLOCKED",reasons:[{code:"STALE_PROJECT"}]})})};
  const {createCoreClient}=await installedModule("application/core-client");
  const api=createCoreClient(two);
  const input={id,unit,action:"begin",expected};
  const {operationId,digest,confirmation}=ready(await api.preview(input));
  const denied=await api.apply({...input,operationId,digest,confirmation});
  assert.equal(denied.reasons[0].code,"STALE_PROJECT");
  assert.ok(denied.queue);
  ready(await api.preview({id,unit,action:"release",expected}));
});

test("R33 C16. Связь потеряна после начала Desktop, до внешней записи",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,state:store,lease}=await activeFinish(t,{exclusivity:"task"});
  const options=client("worker");
  const held=await lease(options,stamp);
  const {desktop,state,connect}=await desktopProject(t);
  state.cwd=options.root;
  state.intent="discuss";
  const core=connect({...options,state:{...store,registry:identity=>{
    const registry=store.registry(identity);
    return {...registry,transition:async input=>{
      ready(await registry.transition(input));
      return {status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
    }};
  }}});
  const input={...desktopRequest,id:stamp.id,intent:"discuss"};
  const {digest,operationId}=ready(await core.tools(input));
  let lost;
  desktop.confirmIntent=async()=>{
    control.now=held.renewAt;
    lost??=await core.maintain({id:stamp.id,unit:"T-01",expected:stamp},{checking:true});
    return true;
  };
  const result=await core.tools({...input,mode:"apply",digest,operationId});
  assert.equal(lost.status,"UNKNOWN");
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
});

test("R33. Операция соседнего резерва не выключает таймер продления",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,control,state,registry}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("worker");
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  const api=createCoreClient({...options,activity:()=>({working:true}),state:{...state,registry:identity=>{
    const real=state.registry(identity);
    return {...real,transition:async input=>{
      if(input.unit==="T-02") {
        started.resolve();
        await resume.promise;
      }
      return real.transition(input);
    }};
  }}});
  t.after(()=>api.close());
  const input={id:stamp.id,unit:"T-01",action:"claim",expected:stamp};
  t.mock.timers.enable({apis:["setTimeout"]});
  const {lease}=await call(api,input);
  const neighbor=call(api,{...input,unit:"T-02"});
  await started.promise;
  control.now=lease.renewAt;
  t.mock.timers.tick(lease.renewAt-lease.issuedAt);
  await new Promise(resolve=>setImmediate(resolve));
  resume.resolve();
  await neighbor;
  await new Promise(resolve=>setImmediate(resolve));
  const held=ready(await registry(options).read()).value.entries.find(row=>row.leaseId===lease.leaseId);
  assert.ok(held.expiresAt>lease.expiresAt);
});

for(const fault of ["read","renew"]) test("R33. До отправки или до подтверждения выдачи · "+fault,async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,state,registry,stamp,control}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("worker");
  let down=false;
  const lost={status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
  const api=createCoreClient({...options,state:{...state,registry:identity=>{
    const real=state.registry(identity);
    return {...real,read:()=>down&&fault==="read"?lost:real.read(),
      transition:input=>down?lost:real.transition(input)};
  }}});
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  const {lease}=await call(api,{...step,action:"claim"});
  control.now=lease.renewAt;
  down=true;
  const failed=await api.maintain(step,{checking:true});
  assert.equal(failed.status,"UNKNOWN");
  assert.equal((await api.resumeLease()).canEdit,false);
  down=false;
  if(fault==="read") control.now=lease.expiresAt;
  const outcome=await api.resumeLease();
  assert.equal(outcome.canEdit,false);
  if(fault==="read") {
    assert.equal(outcome.reasons[0].code,"LEASE_REQUIRED");
    assert.notEqual((await call(api,{...step,action:"claim"})).lease.leaseId,lease.leaseId);
  } else {
    assert.equal(ready(outcome).lease.operationId,failed.operationId);
    assert.ok(ready(await registry(options).read()).value.entries[0].expiresAt>lease.expiresAt);
  }
});

test("R33. Соседние таймеры переживают паузу и begin из другого сеанса",async t=>{
  const {activeFinish,task,stage,start}=await import("../helpers/core-finish.mjs");
  const {client,state,stamp,control,registry,lease}=await activeFinish(t,{exclusivity:"task",
    units:[stage,task("A"),task("B"),task("C")]});
  const {createCoreClient}=await installedModule("application/core-client");
  const options=client("one");
  let lost=false;
  const api=createCoreClient({...options,activity:()=>({working:true}),state:{...state,registry:identity=>{
    const real=state.registry(identity);
    return {...real,transition:async input=>{
      const result=await real.transition(input);
      return lost?{status:"UNKNOWN",reasons:[{code:"OFFLINE"}]}:result;
    }};
  }}});
  t.after(()=>api.close());
  t.mock.timers.enable({apis:["setTimeout"]});
  const step={id:stamp.id,unit:"A",expected:stamp};
  const a=await call(api,{...step,action:"claim"});
  const b=await call(api,{...step,unit:"B",action:"claim"});
  control.now=a.lease.renewAt;
  lost=true;
  assert.equal((await api.maintain(step,{working:true})).status,"UNKNOWN");
  const tick=async delta=>{
    t.mock.timers.tick(delta);
    await new Promise(resolve=>setImmediate(resolve));
  };
  await tick(control.now-a.lease.issuedAt);
  lost=false;
  ready(await api.resumeLease());
  await tick(1);
  const entry=async id=>ready(await registry(options).read()).value.entries.find(row=>row.unit===id);
  assert.ok((await entry("B")).expiresAt>b.lease.expiresAt);
  const two=client("two");
  await lease(two,stamp,"C");
  const current=await start(two,stamp,"C");
  const renewed=await entry("A");
  control.now=renewed.renewAt;
  await tick(control.now-renewed.now);
  await tick(101);
  assert.deepEqual((await entry("A")).expected,current);
  assert.deepEqual((await entry("B")).expected,current);
});

test("R16. Занятость этапа при последней авторизации удерживает резерв",async t=>{
  const {activeFinish,stage,task,start}=await import("../helpers/core-finish.mjs");
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["X"]}),{...stage,id:"X"}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,rows:units.slice(1),exclusivity:"stage",limit:1});
  const options=client("worker");
  const first=await lease(options,stamp);
  const expected=await start(options,stamp);
  const {createCoreClient}=await installedModule("application/core-client");
  let idle=true;
  const api=createCoreClient({...options,stageIdle:()=>idle,observe:({action,phase})=>{
    if(action==="release"&&phase==="apply") idle=false;
    return {};
  }});
  const result=await call(api,{action:"finish",unit:"T-01",id:stamp.id,expected});
  assert.equal(idle,false);
  assert.equal(ready(await registry(options).read()).value.entries[0]?.leaseId,first.leaseId);
  assert.notEqual(result.release.status,"READY");
  assert.equal(ready(await api.read({id:stamp.id,action:"history"})).continuation,undefined);
});

test("R12. Точки одного задания не переходят в соседнее рабочее дерево Git",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {client,stamp,git,root}=await activeFinish(t,{exclusivity:"task"});
  const {createCoreClient}=await installedModule("application/core-client");
  const {cpSync}=await import("node:fs");
  const second=join(root,"other");
  git("worktree","add","--quiet","--detach",second);
  for(const name of ["openspec",".planstage"]) cpSync(join(root,name),join(second,name),{recursive:true});
  const a=createCoreClient(client("a")),b=createCoreClient(client("b",second));
  const history=async api=>ready(await api.read({id:stamp.id,action:"history"})).continuation;
  const leave=async api=>{
    const step={id:stamp.id,unit:"T-01",expected:stamp};
    await call(api,{...step,action:"claim"});
    return (await call(api,{...step,action:"release"})).continuation;
  };
  const first=await leave(a);
  assert.equal(await history(b),undefined);
  const other=await leave(b);
  assert.deepEqual(await history(b),other);
  assert.deepEqual(await history(a),first);
});

for(const code of ["UNIT_BUSY","PATH_BUSY","SLOT_LIMIT"])
test("R11 R33. Выбор после неподтверждённого claim и конфликта "+code,async t=>{
  const {activeFinish,stage,task}=await import("../helpers/core-finish.mjs");
  const {createCoreClient}=await installedModule("application/core-client");
  const {client,stamp,state,lease,registry}=await activeFinish(t,{
    exclusivity:code==="PATH_BUSY"?"files":"task",limit:code==="SLOT_LIMIT"?1:undefined,
    units:[stage,task("T-01"),task("T-02"),task("T-03",{paths:["src/T-01"]})]});
  const first=client("a"),other=client("b");
  let fault="before-write";
  const offline={status:"UNKNOWN",reasons:[{code:"OFFLINE"}]};
  const api=createCoreClient({...first,state:{...state,
    outcome:(...args)=>fault==="no-answer"?offline:state.outcome(...args),
    registry:identity=>{
      const real=state.registry(identity);
      return {...real,transition:input=>fault==="before-write"?offline:real.transition(input)};
    }}});
  const input={id:stamp.id,expected:stamp,action:"claim",unit:"T-01"};
  const second={...input,unit:"T-02"};
  const {operationId,digest}=ready(await api.preview(input));
  assert.equal((await api.apply({...input,operationId,digest})).status,"UNKNOWN");
  const unit=code==="UNIT_BUSY"?"T-01":"T-03";
  const neighbor=await lease(other,stamp,unit);
  // Одной занятости недостаточно для вывода об исходе запроса A.
  fault="no-answer";
  assert.equal((await api.resumeLease()).reasons[0].code,"LEASE_UNCONFIRMED");
  assert.equal((await api.preview(second)).reasons[0].code,"LEASE_UNCONFIRMED");
  fault=null;
  const result=await api.resumeLease();
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.reasons[0].code,code);
  assert.equal(result.canEdit,false);
  assert.deepEqual(ready(await registry(other).read()).value.entries.map(row=>row.leaseId),[neighbor.leaseId]);
  if(code==="SLOT_LIMIT") {
    assert.equal((await api.preview(second)).reasons[0].code,"SLOT_LIMIT");
    await lease(other,stamp,unit,neighbor);
  } else assert.equal(result.queue.choice.id,"T-02");
  assert.equal((await call(api,second)).lease.unit,"T-02");
});

test("R16 доступная T-03 сохраняет место S при ожидании X и лимите 1",async t=>{
  const {activeFinish,stage,task,start}=await import("../helpers/core-finish.mjs");
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["X"]}),task("T-03"),{...stage,id:"X"}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,rows:units.slice(1),exclusivity:"stage",limit:1});
  const options=client("worker");
  const first=await lease(options,stamp);
  const expected=await start(options,stamp);
  const {createCoreClient}=await installedModule("application/core-client");
  const api=createCoreClient(options);
  const result=await call(api,{action:"finish",unit:"T-01",id:stamp.id,expected});
  assert.equal(result.release,undefined);
  assert.deepEqual(ready(await registry(options).read()).value.entries,[first]);
  const next=ready(await api.read({id:stamp.id,action:"next"})).choice;
  assert.equal(next.id,"T-03");
  assert.equal(next.lease.leaseId,first.leaseId);
  const attempt=await call(api,{action:"begin",id:stamp.id,unit:next.id,expected:result.stamp});
  assert.equal(attempt.attempt.lease.leaseId,first.leaseId);
  assert.equal(attempt.canEdit,true);
});

test("R21 проигравший одновременный claim повторно выбирает свободную задачу",async t=>{
  const {activeFinish}=await import("../helpers/core-finish.mjs");
  const {createCoreClient}=await installedModule("application/core-client");
  const {client,stamp,registry}=await activeFinish(t,{exclusivity:"task"});
  const clients=["one","two"].map(session=>createCoreClient(client(session)));
  const input={id:stamp.id,unit:"T-01",expected:stamp,action:"claim"};
  const requests=await Promise.all(clients.map(async api=>{
    const {operationId,digest}=ready(await api.preview(input));
    return {...input,operationId,digest};
  }));
  const view=async()=>ready(await registry(client("one")).read()).value.entries;
  assert.deepEqual(await view(),[]);
  const responses=await Promise.all(clients.map((api,i)=>api.apply(requests[i])));
  assert.equal(responses.filter(row=>row.status==="READY").length,1);
  const loser=responses.findIndex(row=>row.status!=="READY");
  const lease=responses[1-loser].lease;
  assert.equal(responses[loser].status,"BLOCKED");
  assert.equal(responses[loser].canEdit,false);
  assert.equal(ready(responses[loser].queue).choice.id,"T-02");
  const refreshed=ready(await clients[loser].read({action:"next",id:stamp.id})).choice;
  assert.equal(refreshed.id,"T-02");
  assert.deepEqual(await view(),[lease]);
  const next=await call(clients[loser],{...input,unit:refreshed.id});
  assert.deepEqual(await view(),[lease,next.lease]);
});

for(const activity of ["checking","runnableChecks"])
test("R16 автоматический клиент после finish сохраняет резерв этапа при лимите 1 и "+activity,async t=>{
  const {activeFinish,stage,task,start}=await import("../helpers/core-finish.mjs");
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["X"]}),{...stage,id:"X"}];
  const checks=[{id:"C",unit:"S",type:"contract",required:true}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,checks,rows:units.slice(1),exclusivity:"stage",limit:1});
  const options=client("worker");
  const first=await lease(options,stamp);
  const expected=await start(options,stamp);
  const {createCoreClient}=await installedModule("application/core-client");
  options.finishFacts[activity]=["S"];
  const api=createCoreClient(options);
  t.after(()=>api.close());
  const id=stamp.id;
  const result=await call(api,{action:"finish",unit:"T-01",id,expected});
  assert.equal(result.release,undefined);
  assert.deepEqual(ready(await registry(options).read()).value.entries,[first]);
  assert.equal(ready(await api.read({id,action:"history"})).continuation,undefined);
  const blocked=await api.preview({action:"claim",id,unit:"X",expected:result.stamp});
  assert.equal(blocked.reasons[0].code,"SLOT_LIMIT");
  options.finishFacts[activity]=[];
  const choice=ready(await api.read({id,action:"next"})).choice;
  assert.equal(choice.action,"release");
  assert.equal(choice.lease.leaseId,first.leaseId);
});
