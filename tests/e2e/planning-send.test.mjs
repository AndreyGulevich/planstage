import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlanStage } from "../../dist/index.js";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { gitIdentity } from "../../dist/storage/git-files.mjs";
import { ready } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";

const confirm = ({requestId,digest}) => ({requestId,digest,acceptDesktopPermissions:true});
const restart = ({root,options}) => createPlanStage({root,...options}).planning;
const row = f => planningJournal(f.root).read().rows[0];
async function setup() {
  const f = await planningFixture(), planning = f.api.planning;
  const preview = ready(await planning.preview(f.brief)).value;
  return {...f,planning,preview,input:confirm(preview),requestId:preview.requestId};
}

test("повтор после перезапуска не отправляет сообщение",async()=>{
  const f = await setup(), {api,desktop,preview,input,requestId,planning} = f;
  assert.equal(preview.actorSource,"worktree");
  assert.equal(preview.permissions,"desktop-current");
  assert.equal(preview.branch,f.git("symbolic-ref","HEAD"));
  assert.equal(preview.head,f.git("rev-parse","HEAD"));
  assert.ok(preview.text.includes(requestId) && preview.text.includes(desktop.planningCommand));
  assert.deepEqual((await api.managed.operations()).operations,[]);
  const before = [];
  for (const action of ["create","open","enqueue"]) {
    const invoke = desktop[action].bind(desktop);
    desktop[action] = (...args) => {
      const current = row(f);
      before.push([current.phase,current.ownerPid,current.clientUserMessageId,args]);
      return invoke(...args);
    };
  }
  const expected = {requestId,phase:"queued"};
  assert.deepEqual(ready(await planning.send(input)).value,expected);
  assert.deepEqual(ready(await restart(f).send(input)).value,expected);
  assert.deepEqual(desktop.calls.filter(x=>x==="enqueue"),["enqueue"]);
  assert.deepEqual((await api.managed.operations()).operations,[]);
  const id = desktop.message.clientUserMessageId;
  assert.deepEqual(before,[
    ["creating",process.pid,id,["PlanStage","implement"]],
    ["opening",process.pid,id,[desktop.thread]],
    ["sending",process.pid,id,[desktop.thread,id,preview.text]],
  ]);
  assert.equal(row(f).previousTurnId,null);
  assert.equal(JSON.stringify(row(f)).includes(f.brief.description),false);
  assert.equal((await restart(f).send({...input,digest:"0".repeat(64)})).status,"BLOCKED");
});

test("нет согласия, лишние поля, другой digest или отмена до send",async()=>{
  const {planning,input,desktop,requestId} = await setup();
  for (const change of [{acceptDesktopPermissions:undefined},{actor:"bob"},{digest:"f".repeat(64)}])
    assert.equal((await planning.send({...input,...change})).status,"BLOCKED");
  assert.equal(ready(await planning.cancel(requestId)).value.phase,"cancelled");
  assert.equal((await planning.send(input)).status,"BLOCKED");
  assert.deepEqual(desktop.calls,[]);
});

test("просмотры ограничены по количеству и времени",async t=>{
  const {planning,input,brief,desktop} = await setup();
  let now = Date.now(), last;
  t.mock.method(Date,"now",()=>now);
  for (let i=1;i<129;i++) last = ready(await planning.preview(brief)).value;
  assert.equal((await planning.send(input)).status,"BLOCKED");
  now += 300000;
  assert.equal((await planning.send(confirm(last))).status,"BLOCKED");
  assert.deepEqual(desktop.calls,[]);
});

test("замена CLI с тем же ответом запрещает резерв",async()=>{
  const f = await setup();
  appendFileSync(f.executable,"\n");
  assert.equal((await f.planning.send(f.input)).status,"BLOCKED");
  assert.equal(row(f),undefined);
  assert.deepEqual(f.desktop.calls,[]);
});

test("сверка отзывает просмотр во время повторной проверки",async()=>{
  const f = await setup(), {desktop,planning,input,requestId} = f;
  let result;
  desktop.probe = async()=>{
    result = await planning.reconcile({requestId});
    return desktop.capabilities;
  };
  assert.equal((await planning.send(input)).status,"BLOCKED");
  assert.equal(result.status,"BLOCKED");
  assert.deepEqual(desktop.calls,[]);
  assert.equal(row(f),undefined);
});

test("два окна с одним намерением и отмена во время enqueue",async()=>{
  const f = await setup(), other = restart(f);
  const input = confirm(ready(await other.preview(f.brief)).value);
  let duplicate, cancelled;
  const enqueue = f.desktop.enqueue.bind(f.desktop);
  f.desktop.enqueue = async(...args)=>{
    const ack = await enqueue(...args);
    duplicate = await other.send(input);
    cancelled = await other.cancel(f.requestId);
    return ack;
  };
  await f.planning.send(f.input);
  assert.equal(duplicate.status,"BLOCKED");
  assert.equal(ready(cancelled).value.phase,"cancelled");
  assert.equal(row(f).phase,"cancelled");
  assert.equal(ready(await restart(f).reconcile({requestId:f.requestId})).value.phase,"cancelled");
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});

test("CLI подтверждает активный ход до ответа enqueue, поздний ответ не понижает фазу",async()=>{
  const f = await setup(), {desktop,requestId} = f;
  let observed, turnId;
  const enqueue = desktop.enqueue.bind(desktop);
  desktop.enqueue = async(...args)=>{
    const ack = await enqueue(...args);
    turnId = desktop.match();
    observed = await restart(f).reconcile({requestId});
    return ack;
  };
  const sent = await f.planning.send(f.input);
  for (const result of [observed,sent]) assert.deepEqual(ready(result).value,{phase:"matched",requestId});
  assert.equal(row(f).turnId,turnId);
});

test("совпадение требует ровно одного сообщения в правильном ходе по всем страницам",async()=>{
  const f = await setup(), {desktop,planning,input,requestId} = f;
  const previous = randomUUID();
  desktop.history.push({id:previous,status:"completed",completedAt:1});
  ready(await planning.send(input));
  assert.equal(row(f).previousTurnId,previous);
  const denied = async()=>{
    assert.equal((await planning.reconcile({requestId})).status,"UNKNOWN");
    assert.equal(row(f).turnId,undefined);
  };
  await denied();
  const id = desktop.match(), [message] = desktop.messages;
  const answer = {turnId:id,item:{type:"agentMessage",phase:"final_answer",text:desktop.text}};
  desktop.messages = [answer];
  await denied();
  const pages = data => cursor => cursor ? {data,nextCursor:null} : {data:[],nextCursor:"more"};
  desktop.turns = (_,cursor)=>pages(desktop.history)(cursor);
  desktop.items = (_,_id,cursor)=>pages(desktop.messages)(cursor);
  desktop.messages = [message,message];
  await denied();
  desktop.messages = [{...message,turnId:randomUUID()}];
  await denied();
  desktop.messages = [message];
  desktop.queue = async()=>({data:[],nextCursor:"loop"});
  await denied();
  desktop.queue = (_,cursor)=>pages([])(cursor);
  assert.equal(ready(await planning.reconcile({requestId})).value.phase,"matched");
  assert.equal(row(f).turnId,id);
});

test("чужой cwd, неверный id или смена профиля останавливают отправку",async()=>{
  for (const change of ["cwd","id","profile"]) {
    const f = await setup(), {desktop} = f;
    if (change==="cwd") desktop.cwd = join(f.root,".git");
    else {
      const open = desktop.open.bind(desktop);
      desktop.open = async id=>{
        await open(id);
        if (change==="id") desktop.read = async()=>({id:randomUUID(),cwd:f.root});
        else desktop.capabilities.profileHash = "c".repeat(64);
      };
    }
    assert.equal((await f.planning.send(f.input)).status,"UNKNOWN");
    assert.deepEqual(desktop.calls,change==="cwd"?["create"]:["create","open"]);
  }
});

test("при смене источника выбора результат и отмена недоступны",async()=>{
  const f = await setup(), {planning,requestId,api,desktop} = f;
  ready(await planning.send(f.input));
  await api.workspace.selectActor(f.preview.actor);
  for (const read of [()=>planning.status(requestId),()=>planning.cancel(requestId),
    ()=>planning.reconcile({requestId}),()=>planning.send(f.input)])
    assert.notEqual((await read()).status,"READY");
  assert.equal(row(f).phase,"queued");
  assert.deepEqual(desktop.calls,["create","open","enqueue"]);
});

test("ошибка фиксации ответа не разрешает повтор",async()=>{
  const f = await setup(), {desktop} = f;
  const lock = join(gitIdentity(f.root).dir,"planstage-planning","lock");
  const create = desktop.create.bind(desktop);
  desktop.create = async(...args)=>{
    const result = await create(...args);
    mkdirSync(lock);
    return result;
  };
  assert.equal((await f.planning.send(f.input)).status,"UNKNOWN");
  rmdirSync(lock);
  assert.equal((await restart(f).send(f.input)).status,"UNKNOWN");
  assert.deepEqual(desktop.calls,["create"]);
});

for (const action of ["create","open","enqueue"]) test("прерывание после "+action,async()=>{
  const f = await planningFixture(), {root,desktop,brief} = f;
  const child = spawnSync(process.execPath,["--input-type=module","-e",`
    import {createPlanStage} from "./dist/index.js";
    import {randomUUID} from "node:crypto";
    const {root,command,capabilities,brief,action} = JSON.parse(process.argv[1]);
    const desktop = {
      checkCommand:command,planningCommand:command,probe:async()=>capabilities,
      read:async id=>({id,cwd:root,status:{type:"idle"}}),turns:async()=>({data:[],nextCursor:null}),
      async create(){ return this.read(randomUUID()); },
      async open(){},
      async enqueue(){ return {queueId:randomUUID()}; },
    };
    const effect = desktop[action].bind(desktop);
    desktop[action] = async(...args)=>{ await effect(...args); process.exit(77); };
    const {planning} = createPlanStage({root,desktop});
    const {requestId,digest} = (await planning.preview(brief)).value;
    await planning.send({requestId,digest,acceptDesktopPermissions:true});
  `,JSON.stringify({root,command:desktop.planningCommand,capabilities:desktop.capabilities,brief,action})],
  {encoding:"utf8",timeout:30000});
  assert.equal(child.status,77,child.stdout+child.stderr);
  const {requestId,digest} = row(f), planning = restart(f);
  assert.equal((await planning.send(confirm({requestId,digest}))).status,"UNKNOWN");
  assert.equal((await planning.reconcile({requestId})).status,"UNKNOWN");
  const offline = createPlanStage({root}).planning;
  assert.equal(ready(await offline.status(requestId)).value.requestId,requestId);
  assert.equal(ready(await offline.cancel(requestId)).value.phase,"cancelled");
  assert.equal(ready(await planning.reconcile({requestId})).value.phase,"cancelled");
  assert.deepEqual(desktop.calls,[]);
});

test("путь материала заменён симлинком во время открытия",async()=>{
  const {root,brief,desktop,api:{planning}} = await planningFixture();
  const file = join(root,"material.txt");
  writeFileSync(file,"Только ссылка");
  brief.materials = [{kind:"path",value:"material.txt"}];
  const input = confirm(ready(await planning.preview(brief)).value);
  const open = desktop.open.bind(desktop);
  desktop.open = async id=>{
    await open(id);
    unlinkSync(file);
    symlinkSync(".git/config",file);
  };
  assert.equal((await planning.send(input)).status,"UNKNOWN");
  assert.deepEqual(desktop.calls,["create","open"]);
});

test("смена исполнителя во время создания останавливает вызов",async()=>{
  const f = await setup(), {desktop,api,planning,input} = f;
  const create = desktop.create.bind(desktop);
  desktop.create = async(...args)=>{
    const thread = await create(...args);
    await api.workspace.selectActor("another");
    return thread;
  };
  assert.equal((await planning.send(input)).status,"UNKNOWN");
  assert.deepEqual(desktop.calls,["create"]);
  assert.equal(row(f).phase,"creating");
});

test("потерянный ответ очереди сверяют по истории без повтора",async()=>{
  const f = await setup(), {desktop,planning,input,requestId} = f;
  const enqueue = desktop.enqueue.bind(desktop);
  desktop.enqueue = async(...args)=>{
    await enqueue(...args);
    throw Error(desktop.text);
  };
  const failed = await planning.send(input);
  assert.equal(failed.status,"UNKNOWN");
  assert.equal(JSON.stringify(failed).includes(f.brief.description),false);
  assert.equal((await restart(f).reconcile({requestId})).status,"UNKNOWN");
  const turn = desktop.match();
  assert.equal(ready(await restart(f).reconcile({requestId})).value.phase,"matched");
  assert.equal(row(f).turnId,turn);
  assert.deepEqual(desktop.calls,["create","open","enqueue"]);
});

for (const action of ["cancel","reconcile"]) test(action+" из другого экземпляра отзывает незавершённую отправку",async()=>{
  const f = await setup(), {desktop,planning,input,requestId} = f;
  const other = createPlanStage({root:f.root}).planning;
  let result, pending;
  desktop.probe = async()=>{
    pending = planningJournal(f.root).read();
    result = await (action==="cancel" ? other.cancel(requestId) : other.reconcile({requestId}));
    return desktop.capabilities;
  };
  assert.equal((await planning.send(input)).status,"BLOCKED");
  if (action==="cancel") assert.equal(ready(result).value.phase,"cancelled");
  else assert.deepEqual(result,{status:"BLOCKED",reasons:["NOT_SENT"]});
  assert.deepEqual(pending.rows,[]);
  assert.equal(JSON.stringify(pending).includes(f.brief.description),false);
  desktop.probe = async()=>desktop.capabilities;
  assert.equal((await planning.send(input)).status,"BLOCKED");
  assert.deepEqual(desktop.calls,[]);
  assert.equal(row(f),undefined);
});

test("сверка неизвестного номера не пишет в журнал, другой источник не отзывает отправку",async()=>{
  const f = await setup(), {desktop,planning,input,requestId,api} = f;
  const other = restart(f), journal = planningJournal(f.root);
  const initial = journal.read();
  assert.equal((await other.reconcile({requestId:randomUUID()})).status,"BLOCKED");
  assert.deepEqual(journal.read(),initial);
  let before, after, denied;
  desktop.probe = async()=>{
    before = journal.read();
    await api.workspace.selectActor(f.preview.actor);
    denied = await other.reconcile({requestId});
    after = journal.read();
    return desktop.capabilities;
  };
  assert.notEqual((await planning.send(input)).status,"READY");
  assert.deepEqual(denied,{status:"BLOCKED",reasons:["PLANNING_OWNER_CHANGED"]});
  assert.deepEqual(before,after);
  assert.deepEqual(desktop.calls,[]);
});

test("после суток неопределённый исход enqueue не разрешает вторую отправку",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const f=await setup();
  const enqueue=f.desktop.enqueue.bind(f.desktop);
  f.desktop.enqueue=async(...args)=>{await enqueue(...args);throw Error("lost");};
  assert.equal((await f.planning.send(f.input)).status,"UNKNOWN");
  const original=row(f);
  t.mock.timers.setTime(original.sentAt+86400000);
  const api=restart(f);
  const preview=ready(await api.preview(f.brief)).value;
  assert.notEqual((await api.send(confirm(preview))).status,"READY");
  assert.deepEqual(row(f),original);
  assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
});
