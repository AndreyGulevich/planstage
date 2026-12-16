import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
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

test("Пример из навыка создаёт план, по ID операции восстанавливает тот же результат",t=>{
  const cwd=project(t),bin=fileURLToPath(new URL("../../bin/planstage.mjs",import.meta.url));
  const skill=readFileSync(new URL("../../skills/planstage/SKILL.md",import.meta.url),"utf8");
  const calls=[...skill.matchAll(/^echo '(.+)' \| planstage core (create --preview|create --apply|recover) --json$/gm)];
  const run=([,data,command],view={})=>JSON.parse(execFileSync(process.execPath,[bin,"core",...command.split(" "),"--json"],
    {cwd,input:data.replace("OPERATION_ID",view.operationId).replace("DIGEST",view.digest)}));
  const view=run(calls[0]);
  assert.deepEqual(readdirSync(cwd),[]);
  const result=run(calls[1],view);
  assert.equal(result.plan.version,5);
  assert.deepEqual(run(calls[2],view),result);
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

const desktopRequest={tool:"desktop",mode:"preview",thread:"bound",intent:"execute",id:"timer",unit:"ST-01"};
async function desktopProject(t,observe) {
  const root=project(t);
  const policy={coordination:{mode:"single-owner",identity:"local"}};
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
  const connect=()=>api.createPlanStageCore({root,actor:{id:"alice"},policy,desktop,observe});
  const core=connect();
  const change=async input=>{
    const {operationId,digest}=await core.preview(input);
    assert.equal((await core.apply({...input,operationId,digest})).status,"READY");
  };
  await change({action:"create",id:"timer",goal:"60s",units:[{id:"ST-01",kind:"stage",title:"Timer"}]});
  return {root,core,connect,state,desktop,change};
}

for(const [reason,alter] of [
  ["CODEX_VERSION",({state})=>state.incompatible=true],
  ["THREAD_NOT_IDLE",({state})=>state.type="notLoaded"],
  ["THREAD_BINDING",({state})=>state.cwd=tmpdir()],
  ["THREAD_INTENT",({state})=>state.intent="discuss"],
  ["NOT_OWNER",({change})=>change({action:"transfer",id:"timer",owner:"bob",reason:"Смена"})],
  ["DESKTOP_LOOKUP_REQUIRED",({desktop})=>delete desktop.lookup],
  ["DESKTOP_INTENT_REQUIRED",({desktop})=>desktop.confirmIntent=true]
]) test("Desktop сохраняет ручной контекст без отправки · "+reason,async t=>{
  const fixture=await desktopProject(t);
  const {core,state}=fixture;
  const {operationId,digest}=await core.tools(desktopRequest);
  assert.ok(digest);
  await alter(fixture);
  const status=()=>core.read({action:"status",id:"timer"});
  const before=await status();
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest});
  assert.equal(state.enqueueCalls,0);
  assert.notEqual(result.status,"READY");
  assert.ok(result.reasons.some(r=>r.code===reason),JSON.stringify(result.reasons));
  assert.ok(result.nextActions.includes("context"));
  const manual=await core.read({action:"context",id:"timer",unit:"ST-01"});
  assert.equal(manual.authority.confirmed,false);
  assert.deepEqual((await status()).revisions,before.revisions);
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
  const pending=await connect().recover({operationId});
  const lookup=()=>connect().recover({operationId,digest:pending.digest});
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
    const core=api.createPlanStageCore({root,desktop:adapter});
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
  assert.deepEqual((await core.read()).pending,[]);
  if(!granted) assert.equal((await core.read({action:"evaluate",operation:"begin",id:"timer",unit:"ST-01"})).status,"BLOCKED");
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
  const pending=await connect().recover({operationId});
  assert.equal(pending.phase,"external");
  const resolved=await connect().recover({operationId,digest:pending.digest});
  assert.equal(resolved.status,"UNKNOWN");
  assert.equal(resolved.reasons[0].code,"DESKTOP_OPEN_UNCONFIRMED");
  assert.equal(resolved.outcome,undefined);
  assert.deepEqual((await core.read()).pending,[]);
  assert.deepEqual(await connect().recover({operationId}),resolved);
  assert.equal((await connect().tools(apply)).status,"UNKNOWN");
  await change({action:"begin",unit:"ST-01",id:"timer"});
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
  assert.ok(JSON.stringify((await core.read()).pending).includes(operationId));
  const read=await core.read({action:"evaluate",operation:"begin",id:"timer",unit:"ST-01",params:{parent:operationId}});
  assert.equal(read.status,"UNKNOWN");
  assert.equal(read.reasons[0].code,"RECOVERY_REQUIRED");
});

for(const at of ["status","begin","authorize"]) test("C14. Правка во время просмотра Desktop · "+at,async t=>{
  let begins=0,writing;
  const {core,connect,state}=await desktopProject(t,async ({action,phase})=>{
    if(action==="begin") begins++;
    const edit=at==="status"?action==="status"&&!phase:at==="begin"?action==="begin"&&begins===2:
      phase==="preview"&&begins>0;
    if(edit&&!writing) writing=(async()=>{
      const other=connect();
      const input={id:"timer",action:"revise",reason:"Уточнение",change:{goal:"90s"}};
      const {operationId,digest}=await other.preview(input);
      return other.apply({...input,operationId,digest});
    })();
    if(edit) await writing;
    return {};
  });
  const result=await core.tools(desktopRequest);
  assert.equal((await writing).status,"READY");
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.equal(result.text,undefined);
  const current=await core.read({action:"status",id:"timer"});
  const preview=await core.tools(desktopRequest);
  assert.equal(preview.status,"READY");
  assert.match(preview.text,/90s/);
  assert.equal(preview.decision.revision,current.revisions.intent);
  assert.equal(state.enqueueCalls,0);
});

test("C14. Смена редакции во время последней проверки чата отменяет отправку",async t=>{
  const {core,state,desktop,root}=await desktopProject(t);
  const {digest,operationId}=await core.tools(desktopRequest);
  const read=desktop.read;
  let checks=0;
  const path=join(root,"docs/plans/timer.md");
  desktop.read=async thread=>{
    if(++checks===4) writeFileSync(path,readFileSync(path,"utf8")+"\nПравка\n");
    return read(thread);
  };
  const result=await core.tools({...desktopRequest,mode:"apply",digest,operationId});
  assert.equal(checks,4);
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"STALE_REVISION");
  assert.match(readFileSync(path,"utf8"),/Правка/);
  assert.deepEqual((await core.read()).pending,[]);
});

test("C14. После смены настроек нужен новый просмотр Desktop",async t=>{
  const {core,state,root}=await desktopProject(t);
  const {digest,operationId}=await core.tools(desktopRequest);
  const path=join(root,".planstage/core.yaml");
  writeFileSync(path,readFileSync(path,"utf8")+"\nlanguage: en\n");
  const result=await core.tools({...desktopRequest,mode:"apply",digest,operationId});
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"STALE_PREVIEW");
  assert.deepEqual((await core.read()).pending,[]);
  assert.equal((await core.tools(desktopRequest)).status,"READY");
});
