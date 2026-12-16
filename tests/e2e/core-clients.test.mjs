import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {execFileSync,spawn} from "node:child_process";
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
async function desktopProject(t,observe,identify) {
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
  const connect=()=>api.createPlanStageCore({root,actor:{id:"alice"},policy,desktop,observe,identify});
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

test("C16. Попытки CHECK отделены от действующего результата и ограничены автором",async t=>{
  const root=project(t),id="timer",unit="A";
  let passed=false;
  const runners={C:{version:"1",noFilesReason:"Проверяется модель",fresh:true,run:async()=>({
    passed,observed:"actual",selected:1,executed:1,skipped:0,failed:passed?0:1})}};
  const connect=actor=>api.createPlanStageCore({root,actor:{id:actor},runners});
  const core=connect("alice");
  async function apply(action,params={}) {
    const input={id,action,...params};
    const {operationId,digest}=await core.preview(input);
    assert.ok(digest,action);
    return core.apply({...input,operationId,digest});
  }
  await apply("create",{goal:"60s",units:[{id:unit,kind:"stage",title:"Timer"}],checks:[{id:"C",type:"unit"}]});
  await apply("finish",{unit});
  const first=await apply("verify");
  passed=true;
  const second=await apply("verify");
  assert.deepEqual([first.status,second.status],["BLOCKED","READY"]);
  const input={action:"context",id,unit,mode:"full"};
  const {attempts}=await connect("alice").read(input);
  assert.deepEqual(attempts.map(x=>x.status),["BLOCKED","READY"]);
  assert.deepEqual(attempts.map(x=>x.operationId),[first.operationId,second.operationId]);
  assert.ok((await core.read({...input,mode:"minimal"})).omitted.includes("attempts"));
  assert.deepEqual((await connect("bob").read(input)).attempts,[]);
  assert.equal((await core.preview({action:"complete",id})).status,"READY");
});

test("C16. Замечания по плану и этапу доступны в кратком и полном контексте",async t=>{
  const reviews=["plan",{kind:"plan",id:"timer"},"ST-01",{kind:"stage",id:"ST-01"}]
    .map((subject,i)=>({id:"R"+i,subject,remarks:[{id:"M",text:"Уточнить "+i}]}));
  const {core}=await desktopProject(t,()=>({reviews}));
  const read=mode=>core.read({action:"context",id:"timer",unit:"ST-01",mode});
  const full=await read("full");
  assert.equal(full.reviews.length,4);
  for(const mode of ["focused","stage","adaptive"]) assert.deepEqual((await read(mode)).reviews,full.reviews);
  const minimal=await read("minimal");
  assert.ok(minimal.omitted.includes("reviews"));
  assert.ok(minimal.reference);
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
  assert.deepEqual((await core.read()).pending,[]);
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
  assert.deepEqual((await core.read()).pending,[]);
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
  candidate:{goal:"Предупредить через 60 секунд",units:[{id:"A",kind:"stage",title:"Сигнал"}]}};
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
  const {decision}=await fixture.core.preview({...planningRequest.candidate,action:"propose",id:"alarm"});
  Object.assign(vote,{revision:decision.revision,policyDigest:decision.policyDigest});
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
  assert.deepEqual(await plans(),["timer"]);
  const request=confirmPlanning(preview);
  for(const key of ["acceptDesktopPermissions","acceptDesign","acceptText"]) {
    const input={...request};
    delete input[key];
    assert.equal((await core.tools(input)).status,"BLOCKED",key);
    assert.deepEqual(await plans(),["timer"]);
  }
  const result=await core.tools(request);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  assert.equal(result.plan.status,"draft");
  assert.equal(result.text,readFileSync(join(root,"docs/plans/alarm.md"),"utf8"));
  assert.deepEqual(await connect().recover({operationId:result.operationId}),result);
  assert.deepEqual(await connect().tools(request),result);
  assert.deepEqual((await plans()).sort(),["alarm","timer"]);
  assert.equal(state.enqueueCalls,0);
});

for(const [reason,alter] of [
  ["Самопроверка",({vote})=>vote.id="alice"],
  ["Тот же участник",({vote})=>vote.principal="alice"],
  ["Отзыв",({vote})=>vote.revoked=true],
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
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["timer"]);
  assert.deepEqual((await core.read()).pending,[]);
  assert.equal(state.enqueueCalls,0);
});

test("C16. Восстановление не принимает исход после смены прав при поиске",async t=>{
  const {core,desktop,state,connect}=await currentDesktop(t);
  const {operationId,digest}=await core.tools(desktopRequest);
  desktop.enqueue=async()=>{state.enqueueCalls++;throw Error("Ответ потерян");};
  const request={...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true};
  assert.equal((await core.tools(request)).status,"UNKNOWN");
  desktop.lookup=async()=>{delete state.permissions;return {status:"READY",queueId:"one"};};
  const pending=await connect().recover({operationId});
  const lookup=()=>connect().recover({operationId,digest:pending.digest});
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
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["timer"]);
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
  assert.equal(state.enqueueCalls,0);
  assert.equal(result.reasons[0].code,"PERMISSION_DENIED");
  assert.deepEqual((await core.read()).pending,[]);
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
  const {pending,plans}=await core.read();
  assert.deepEqual(plans.map(p=>p.id),["timer"]);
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
    assert.deepEqual((await core.read()).plans.map(plan=>plan.id),["timer"]);
    assert.notEqual(stale.status,"READY");
    assert.deepEqual((await core.read()).pending,[]);
    const current=fault==="same"?second:await core.tools({...planningRequest,operationId:first.operationId});
    assert.notEqual(current.digest,first.digest);
    const applied=await connect().tools(confirmPlanning(current));
    assert.equal(applied.status,"READY");
    assert.deepEqual(await core.tools(confirmPlanning(current)),applied);
    assert.deepEqual(await connect().recover({operationId:first.operationId}),applied);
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
  assert.deepEqual((await core.read()).pending,[]);
  assert.deepEqual((await core.read()).plans.map(p=>p.id),["timer"]);
  assert.equal((await core.tools(confirmPlanning(current))).status,"READY");
});

const bindRequest={tool:"desktop",intent:"bind-planning",mode:"preview",thread:"bound"};
const confirmBinding=({digest,operationId})=>({...bindRequest,mode:"apply",digest,operationId,acceptDesktopPermissions:true});

function anotherProcess(t,root,vote) {
  const script=`
    import {createPlanStageCore} from "./dist/index.js";
    const [root,vote]=JSON.parse(process.argv[1]);
    const desktop={
      probe:async()=>({profileHash:"local",permissions:"desktop-current",canOpen:true,canPlan:true,canImplement:true,canDiscuss:true}),
      read:async id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:async()=>true,
      queue:async()=>({data:[],nextCursor:null}),
      turns:async()=>({data:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",status:"completed",completedAt:1}],nextCursor:null})};
    const core=createPlanStageCore({root,actor:{id:"alice"},policy:{coordination:{mode:"single-owner",identity:"local"}},
      desktop,observe:({plan})=>plan.id==="alarm"?{authors:["alice"],reviews:[vote]}:{}});
    process.on("message",async input=>process.send(await (input.tool?core.tools(input):core.recover(input))));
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
  assert.deepEqual((await core.read()).pending,[]);
  assert.deepEqual((await core.read()).plans.map(plan=>plan.id),["timer"]);
  const applied=await remote(confirmPlanning(latest));
  assert.equal(applied.status,"READY",JSON.stringify(applied.reasons));
  assert.deepEqual(await core.tools(confirmPlanning(latest)),applied);
  assert.deepEqual(await core.recover({operationId:first.operationId}),applied);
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
  assert.deepEqual(await core.recover({operationId:second.operationId}),applied);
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
    assert.deepEqual((await core.read()).pending,[]);
    permissions[key]=true;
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
  assert.deepEqual((await core.read()).pending,[]);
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
      if(fault==="queue") state.queue.push({id:"one",clientUserMessageId:"two"});
      if(fault==="turn") state.turn.id="cccccccc-cccc-cccc-cccc-cccccccccccc";
    }
    return {};
  });
  const queue=desktop.queue;
  desktop.queue=async(...args)=>{reads++;return queue(...args);};
  const {operationId,digest}=await core.tools(desktopRequest);
  assert.ok(digest);
  const bytes=()=>readFileSync(join(root,"docs/plans/timer.md"));
  const before=bytes();
  reads=0;
  const result=await core.tools({...desktopRequest,mode:"apply",operationId,digest,acceptDesktopPermissions:true});
  assert.deepEqual(bytes(),before);
  assert.deepEqual((await core.read()).pending,[]);
  assert.equal(state.enqueueCalls,Number(fault==="none"));
  if(fault==="none") assert.equal(result.status,"READY");
  else assert.equal(result.reasons[0].code,{queue:"CODEX_BUSY",profile:"DESKTOP_PROFILE_CHANGED",turn:"STALE_PREVIEW",
    unknown:"CODEX_OBSERVATION"}[fault]);
}

for(const mode of ["status","context","next","execute","sender","alice","bob"]) test("ARCH-11. Личность допуска "+mode,async t=>{
  let active=false;
  const identify=({action})=>({id:!active||mode==="alice"?"alice":mode==="bob"?"bob":
    mode==="sender"?(action==="read"?"bob":"alice"):(action==="begin"?"alice":"bob")});
  const {core,state}=await desktopProject(t,()=>({}),identify);
  active=true;
  const {id,unit}=desktopRequest;
  if(["status","context","next"].includes(mode)) {
    const result=await core.read({action:mode,id,unit});
    if(mode==="status") {
      assert.equal(result.actor,"bob");
      assert.equal(result.next,null);
      assert.equal(result.eligible[0].decisions.begin.reasons[0].code,"IDENTITY_CHANGED");
    } else {
      assert.notEqual(result.status,"READY");
      if(mode==="context") assert.equal(result.authority.status,"BLOCKED");
    }
  } else {
    const view=await core.tools(desktopRequest);
    if(mode==="alice") {
      assert.equal(view.status,"READY");
      const {operationId,digest}=view;
      assert.equal((await core.tools({...desktopRequest,mode:"apply",operationId,digest})).status,"READY");
    } else assert.equal(view.reasons[0]?.code,mode==="bob"?"NOT_OWNER":"IDENTITY_CHANGED");
  }
  assert.equal(state.enqueueCalls,Number(mode==="alice"));
  assert.deepEqual((await core.read()).pending,[]);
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
  const bytes=()=>readFileSync(join(root,"docs/plans/timer.md"));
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
  assert.deepEqual((await core.read()).pending,[]);
  if(permission==="unchanged") assert.equal(result.status,"READY");
  else assert.equal(result.reasons[0].code,"PERMISSION_DENIED");
});
