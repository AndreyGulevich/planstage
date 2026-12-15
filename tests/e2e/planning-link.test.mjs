import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlanStage } from "../../dist/index.js";
import { links } from "../../dist/storage/codex-links.mjs";
import { readBinding } from "../../dist/storage/git-registry.js";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { ready, request } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";
import { temp } from "../helpers/packed.mjs";

const confirm=({requestId,digest})=>({requestId,digest,acceptDesktopPermissions:true});
const value=async promise=>ready(await promise).value;
const page=data=>({data,nextCursor:null});

async function setup(options) {
  const f=await planningFixture(options);
  const {root,api,desktop,brief}=f, {planning,codex}=api;
  const first=await value(planning.preview(brief)), {requestId}=first;
  await value(planning.send(confirm(first)));
  desktop.match();
  const data={constraints:brief.constraints,candidate:f.candidate};
  const {digest,id:plan,path,revision,text}=await value(planning.previewCandidate(requestId,data));
  const input={...data,digest};
  const row=()=>planningJournal(root).read().rows[0];
  const store=links(root,desktop.capabilities.profileHash,readBinding(root));
  const restart=()=>createPlanStage({root,...f.options});
  const create=()=>planning.create(requestId,input);
  const reconcile=()=>restart().planning.reconcileCreation(requestId);
  const interrupt=point=>{
    const child=spawnSync(process.execPath,[join(import.meta.dirname,"../helpers/planning-interrupt.mjs")],{
      input:JSON.stringify({root,requestId,input,desktop,point}),encoding:"utf8",timeout:30000,
    });
    assert.equal(child.status,77,child.stderr);
  };
  return {...f,planning,codex,plan,path,revision,text,requestId,row,store,restart,create,reconcile,interrupt,first};
}

test("создано без привязки, повтор завершает только связь",async()=>{
  const f=await setup();
  f.interrupt("afterLink");
  const {phase,groupId,linkId,attempt}=f.row();
  assert.equal(phase,"created");
  assert.ok(groupId && linkId);
  assert.equal(f.store.read().links[0].linkId,linkId);
  assert.equal((await value(f.planning.reconcile({requestId:f.requestId}))).linked,false);
  const linked={requestId:f.requestId,phase:"linked",plan:f.plan,linked:true};
  assert.deepEqual(await value(f.reconcile()),linked);
  assert.deepEqual(await value(f.reconcile()),linked);
  assert.equal((await value(f.create())).linked,true);
  assert.equal(f.row().groupId,groupId);
  assert.deepEqual(f.row().attempt,attempt);
  const groups=await value(f.restart().codex.history(f.plan));
  assert.equal(groups.length,1);
  assert.equal(groups[0].mode,"single");
  assert.equal(groups[0].links[0].requests.length,0);
  assert.equal(groups[0].links[0].planning,true);
  assert.equal(JSON.stringify(groups).includes(f.desktop.thread),false);
  assert.equal(ready(await f.m.operations()).operations.length,1);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});

test("сверка CLI различает отсутствие записи и открытое поручение",async()=>{
  const f=await setup();
  f.interrupt("beforeIntent");
  assert.equal((await value(f.planning.reconcile({requestId:f.requestId}))).phase,"writing");
  assert.deepEqual(await value(f.reconcile()),{requestId:f.requestId,phase:"matched",reason:"NOT_APPLIED"});
  assert.deepEqual(await value(f.reconcile()),{requestId:f.requestId,phase:"matched",reason:"NOT_APPLIED"});
  assert.equal(f.row().attempt,undefined);
  assert.equal(f.store.read().groups.length,0);
});

test("тот же ID в соседней и заново созданной копии не получает привязку",async()=>{
  const f=await setup();
  await value(f.create());
  const copy=join(temp,"linked-copy");
  for (let i=0;i<2;i++) {
    f.git("worktree","add","--quiet","-b","copy-"+i,copy);
    for (const dir of [".planstage","docs"]) cpSync(join(f.root,dir),join(copy,dir),{recursive:true});
    const api=createPlanStage({root:copy,desktop:f.desktop});
    await api.workspace.selectActor(f.row().actor);
    for (const result of [await api.planning.status(f.requestId),await api.planning.reconcileCreation(f.requestId)]) {
      assert.notEqual(result.status,"READY");
      assert.equal(JSON.stringify(result).includes(f.plan),false);
    }
    assert.deepEqual(await value(api.codex.history(f.plan)),[]);
    f.git("worktree","remove","--force",copy);
  }
});

test("повтор намерения до истечения возвращает доступный результат",async()=>{
  const f=await setup(), other=f.restart().planning;
  const second=await value(other.preview(f.brief));
  assert.equal((await value(f.create())).linked,true);
  for (const preview of [f.first,second,await value(other.preview(f.brief))]) {
    const result=await value(other.send(confirm(preview)));
    assert.deepEqual(result,{requestId:f.requestId,phase:"linked",linked:true,plan:f.plan});
  }
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
  f.desktop.capabilities.profileHash="e".repeat(64);
  const third=await value(other.preview(f.brief));
  for (const result of [await other.send(confirm(third)),await other.status(f.requestId),
    await f.reconcile(),await f.create()]) {
    assert.equal(JSON.stringify(result).includes(f.plan),false);
    assert.equal(JSON.stringify(result).includes(f.path),false);
  }
  assert.deepEqual(await value(f.codex.history(f.plan)),[]);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});

test("смена источника в ожидании historyAccess",async()=>{
  const f=await setup({external:true});
  const read=f.registry.read.bind(f.registry);
  let switched=false;
  f.registry.read=async project=>{
    const snap=await read(project);
    if (f.row().phase==="created" && !switched) {
      switched=true;
      await f.api.workspace.selectActor(f.row().actor);
    }
    return snap;
  };
  const out=await f.create();
  assert.ok(switched);
  assert.equal(JSON.stringify(out).includes(f.plan),false);
  assert.equal(f.store.read().groups.length,0);
  assert.equal(f.row().phase,"created");
  assert.notEqual((await f.reconcile()).status,"READY");
});

for (const action of ["create","status"]) test("смена профиля при последней сверке "+action,async()=>{
  const f=await setup({external:true}), d=f.desktop;
  if (action==="status") assert.equal((await value(f.create())).linked,true);
  const read=f.registry.read.bind(f.registry), thread=d.read.bind(d), probe=d.probe.bind(d);
  let observed=action==="status", checked=false, switched=false;
  // После probe при создании идут снимок scope.guard, два чтения
  // historyAccess и завершающий guard. В status остаётся только guard.
  let remaining=action==="create"?4:1;
  d.read=async id=>{
    if (f.row().phase==="created") observed=true;
    return thread(id);
  };
  d.probe=async()=>{
    const result=await probe();
    if (observed) checked=true;
    return result;
  };
  f.registry.read=async project=>{
    const snap=await read(project);
    if (checked && --remaining===0) {
      d.capabilities.profileHash="e".repeat(64);
      switched=true;
    }
    return snap;
  };
  const result=await (action==="create"?f.create():f.planning.status(f.requestId));
  assert.ok(switched);
  assert.notEqual(result.status,"READY",JSON.stringify(result));
  assert.equal(JSON.stringify(result).includes(f.plan),false);
  assert.equal(JSON.stringify(result).includes(f.path),false);
  if (action==="create") {
    assert.equal(f.store.read().groups.length,0);
    assert.equal(f.row().phase,"created");
    assert.equal(f.row().groupId,undefined);
  }
});

test("изменённый документ и недоступный чат откладывают привязку",async()=>{
  const f=await setup();
  f.interrupt("afterCleanup");
  const file=join(f.root,f.path);
  writeFileSync(file,f.text.replace("Связь — TEST-1","Связь — TEST-2"));
  assert.equal((await value(f.reconcile())).linked,false);
  assert.equal(f.store.read().groups.length,0);
  writeFileSync(file,f.text);
  f.desktop.cwd=temp;
  assert.equal((await value(f.create())).linked,false);
  assert.equal(f.store.read().groups.length,0);
  f.desktop.cwd=f.root;
  assert.equal((await value(f.reconcile())).linked,true);
  assert.equal(ready(await f.m.operations()).operations.length,1);
});

test("другая группа или чат не вытесняются",async()=>{
  for (const mode of ["group","owner","thread"]) {
    const f=await setup();
    f.interrupt("afterCleanup");
    const {scope}=f.store;
    const groupId=randomUUID();
    f.store.change(0,j=>{
      j.groups.push({scope,groupId,mode:"single",generation:1,version:1,
        plan:mode==="thread"?"another":f.plan,actor:mode==="owner"?"alice":f.row().actor});
      j.links.push({groupId,linkId:randomUUID(),threadId:mode==="thread"?f.desktop.thread:randomUUID(),
        threadIntent:"desktop-current",role:"main",state:"current",updatedAt:new Date().toISOString()});
    });
    const before=f.store.read();
    assert.equal((await value(f.reconcile())).linked,false);
    assert.deepEqual(f.store.read(),before);
  }
});

async function linked() {
  const f=await setup(), {desktop,codex,plan,revision}=f;
  assert.equal((await value(f.create())).linked,true);
  const target={plan,stage:"ST-01",intent:"implement",mode:"single"};
  assert.notEqual((await codex.preview(target)).status,"READY");
  ready(await f.m.publishBasis(request({plan,revision,actor:f.row().actor})));
  const preview=()=>value(codex.preview(target));
  const send=async()=>codex.send(confirm(await preview()));
  desktop.opens=[];
  desktop.enqueues=[];
  desktop.open=async id=>desktop.opens.push(id);
  const enqueue=desktop.enqueue.bind(desktop);
  desktop.enqueue=async(id,...args)=>{
    desktop.enqueues.push(id);
    return enqueue(id,...args);
  };
  desktop.history[0].status="completed";
  desktop.history[0].completedAt=Date.now();
  desktop.history.unshift({id:randomUUID(),status:"completed",completedAt:Date.now()});
  const assignments=async()=>ready(await f.m.assignments({})).assignments;
  return {...f,preview,send,target,assignments};
}

async function continued(f,id) {
  const preview=await f.preview();
  assert.equal((await f.codex.send({requestId:preview.requestId,digest:preview.digest})).status,"BLOCKED");
  const result=await value(f.codex.send(confirm(preview)));
  assert.equal(result.phase,"queued");
  assert.deepEqual(f.desktop.enqueues,[id]);
  assert.equal(f.desktop.opens.at(-1),id);
  assert.equal((await f.assignments()).length,1);
  assert.notEqual((await f.codex.check(result.requestId)).status,"READY");
  f.desktop.match();
  const check=await value(f.codex.check(result.requestId));
  assert.equal(check.plan,f.plan);
  assert.equal(check.stage,"ST-01");
}

test("активное обсуждение не назначает этап",async()=>{
  const f=await linked(), d=f.desktop;
  const original={read:d.read,turns:d.turns,queue:d.queue};
  for (const [status,changes] of [
    ["BLOCKED",{read:async id=>({id,cwd:f.root,status:{type:"active"}})}],
    ["BLOCKED",{queue:async(_,cursor)=>cursor?page([d.message]):{data:[],nextCursor:"next"}}],
    ["BLOCKED",{turns:async()=>page([{id:randomUUID(),status:"inProgress",completedAt:null}])}],
    ["UNKNOWN",{read:async()=>{throw Error();}}],
    ["UNKNOWN",{read:async id=>({id,cwd:f.root,status:{type:"notLoaded"}})}],
    ["UNKNOWN",{queue:async()=>({data:[],nextCursor:"next"})}],
    ["UNKNOWN",{turns:async()=>page([])}],
    ["UNKNOWN",{turns:async()=>page([d.history[0],{...d.history[0],status:"inProgress"}])}],
    ["UNKNOWN",{turns:async()=>page([d.history[0],{id:randomUUID(),status:"inProgress",completedAt:null}])}],
    ["UNKNOWN",{turns:async()=>page([{id:randomUUID(),status:"completed",completedAt:null}])}],
  ]) {
    const preview=await f.preview();
    Object.assign(d,changes);
    const out=await f.codex.send(confirm(preview));
    assert.equal(out.status,status,JSON.stringify(out));
    assert.equal((await f.assignments()).length,0);
    assert.equal(d.opens.length,0);
    assert.equal(d.enqueues.length,0);
    Object.assign(d,original);
  }
  await continued(f,d.thread);
});

test("чат занят после назначения",async()=>{
  for (const point of ["claim","open"]) {
    const f=await linked(), d=f.desktop;
    const object=point==="claim"?f.m:d, action=object[point].bind(object), read=d.read.bind(d);
    object[point]=async(...args)=>{
      const result=await action(...args);
      d.read=async id=>({...await read(id),status:{type:"active"}});
      return result;
    };
    const out=await f.send();
    assert.equal(out.status,"BLOCKED");
    assert.ok(out.reasons.includes("ASSIGNED_NOT_SENT"));
    assert.equal((await f.assignments()).length,1);
    assert.equal(d.opens.length,Number(point==="open"));
    assert.equal(d.enqueues.length,0);
    d.read=read;
    object[point]=action;
    assert.equal((await f.preview()).claim,false);
    await continued(f,d.thread);
  }
});

test("split создаёт отдельный чат этапа",async()=>{
  const f=await linked(), id=randomUUID();
  f.desktop.create=()=>f.desktop.read(id);
  f.target.mode="split";
  await continued(f,id);
});

test("после суток повтор проверяет каталог и доступ к прежнему плану",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const f=await setup(), api=f.restart().planning;
  await value(f.create());
  f.desktop.thread=randomUUID();
  t.mock.timers.setTime(f.row().sentAt+86400000);
  const resend=async brief=>api.send(confirm(await value(api.preview(brief))));
  const match=await resend(f.brief);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
  assert.deepEqual(ready(match).value,{
    requestId:f.requestId,phase:"linked",plan:f.plan,linked:true,catalogMatch:true,
  });
  assert.equal(planningJournal(f.root).read().rows.length,1);
  const profile=f.desktop.capabilities.profileHash;
  f.desktop.capabilities.profileHash="e".repeat(64);
  const denied=await resend(f.brief);
  assert.notEqual(denied.status,"READY");
  for (const field of [f.plan,f.requestId,f.path]) assert.equal(JSON.stringify(denied).includes(field),false);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
  f.desktop.capabilities.profileHash=profile;
  const next=await value(resend({...f.brief,description:"Другая задача"}));
  assert.equal(next.phase,"queued");
  assert.deepEqual(f.desktop.calls,["create","open","enqueue","create","open","enqueue"]);
});

test("после суток неоднозначный каталог оставляет UNKNOWN без отправки",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const f=await setup();
  await value(f.create());
  f.desktop.thread=randomUUID();
  t.mock.timers.setTime(f.row().sentAt+86400000);
  cpSync(join(f.root,f.path),join(f.root,f.path.replace(/\.md$/,"-copy.md")));
  const preview=await value(f.planning.preview(f.brief));
  const result=await f.planning.send(confirm(preview));
  assert.equal(result.status,"UNKNOWN");
  assert.equal(JSON.stringify(result).includes(f.plan),false);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});

test("после суток отсутствие прежнего ID в проверенном каталоге снимает резерв",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const f=await setup();
  await value(f.create());
  f.desktop.thread=randomUUID();
  t.mock.timers.setTime(f.row().sentAt+86400000);
  unlinkSync(join(f.root,f.path));
  const preview=await value(f.planning.preview(f.brief));
  const result=await value(f.planning.send(confirm(preview)));
  assert.deepEqual(result,{requestId:preview.requestId,phase:"queued"});
  assert.deepEqual(f.desktop.calls,["create","open","enqueue","create","open","enqueue"]);
});
