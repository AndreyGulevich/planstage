import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { recover } from "../../dist/application/managed-write.mjs";
import { edit, fixture } from "../helpers/managed-write.mjs";
import { coordination } from "../helpers/coordination.mjs";
import { draft, ready } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const input = {name:"PRIVATE_BODY",slug:"clock",issue:"TEST-1",base:"main",sections:sections(2)};

test("CLI назначает UUID, просмотр и поиск не пишут, recover требует ID", async () => {
  const {run,create,root,m,registry} = await coordination();
  const files = () => readdirSync(join(root,".git"),{recursive:true}).sort();
  const before = files();
  ready(run([...create,"--dry-run"]));
  assert.deepEqual(ready(run(["operations"])).operations,[]);
  assert.deepEqual(files(),before);
  const out = ready(run(create));
  assert.match(out.operationId,uuid);
  const saved = await registry.read("repo");
  assert.deepEqual(ready(run(["operations"])).operations,[{operationId:out.operationId,actor:out.actor,
    kind:"createComposed",inputDigest:out.inputDigest,state:"finished",plan:out.id}]);
  assert.deepEqual((await m.recover({plan:out.id})).reasons,["OPERATION_ID"]);
  run(["recover",out.id],2);
  assert.deepEqual(await registry.read("repo"),saved);
});

test("Два одинаковых вызова независимы, при конфликте версий ID сохраняется", async () => {
  const {m,registry} = await coordination({external:true});
  const doc = await draft(m);
  const apply = registry.apply.bind(registry), ids = [];
  registry.apply = op => {
    ids.push(op.id);
    if (ids.length===1) return apply({...op,expectedVersion:0});
    return apply(op);
  };
  const a = ready(await m.publishBasis(doc)), b = ready(await m.publishBasis(doc));
  assert.match(a.operationId,uuid);
  assert.notEqual(a.operationId,b.operationId);
  assert.deepEqual(ids,[a.operationId,a.operationId,b.operationId]);
  for (const id of ["open:abc","",null])
    assert.deepEqual((await m.publishBasis({...doc,operationId:id})).reasons,["OPERATION_ID"]);
  const list = ready(await m.operations()).operations;
  assert.equal(list.length,3);
  assert.ok(list.every(o=>o.state==="finished" && o.plan===doc.plan));
});

test("Потерянный ответ конструктора можно найти и повторить после смены исполнителя", async () => {
  const {m,api,registry,root} = await coordination({external:true});
  const preview = ready(await api.builder.preview(input));
  assert.deepEqual(ready(await m.operations()).operations,[]);
  const command = {...input,digest:preview.digest};
  const apply = registry.apply.bind(registry);
  registry.apply = async op => {
    const out = await apply(op);
    if (op.kind==="builderCreate") throw Error("lost");
    return out;
  };
  const lost = await api.builder.create(command);
  assert.equal(lost.status,"UNKNOWN");
  assert.match(lost.operationId,uuid);
  await api.workspace.selectActor("bob");
  const saved = await registry.read("repo");
  const [found] = ready(await m.operations()).operations;
  assert.equal(found.state,"finished");
  assert.equal(found.operationId,lost.operationId);
  assert.equal(found.actor,preview.actor);
  assert.equal(found.plan,preview.id);
  const retry = {...command,actor:found.actor,operationId:found.operationId};
  assert.deepEqual(ready(await api.builder.create(retry)),saved.operations[found.operationId]);
  assert.deepEqual((await api.builder.create({...retry,name:"Changed"})).reasons,["OPERATION_CONFLICT"]);
  assert.deepEqual(await registry.read("repo"),saved);
  const dir = join(root,".git/planstage");
  const file = join(dir,readdirSync(dir).find(n=>n.startsWith("operation-")),"operation.json");
  const raw = readFileSync(file,"utf8");
  assert.doesNotMatch(raw+JSON.stringify(found),/PRIVATE_BODY|TEST-1|\.md|\//);
  writeFileSync(file,raw.replace(found.actor,"eve"));
  assert.equal((await m.operations()).status,"UNKNOWN");
});

test("Намерение, резерв и недоступный источник различаются, открытие не выдаёт служебный ID", async () => {
  const {m,registry} = await coordination({external:true});
  const pending = await m.claim({plan:"P",stage:"ST-01",operationId:"explicit"});
  assert.equal(pending.operationId,"explicit");
  assert.deepEqual((await m.claim({plan:"P",stage:"ST-02",operationId:"explicit"})).reasons,["OPERATION_CONFLICT"]);
  const apply = registry.apply.bind(registry);
  registry.apply = async op => { await apply(op); throw Error("lost"); };
  const lost = await m.createComposed(input);
  assert.equal(lost.status,"UNKNOWN");
  assert.match(lost.operationId,uuid);
  const list = ready(await m.operations()).operations;
  assert.equal(list.find(o=>o.operationId==="explicit").state,"pending");
  const open = list.find(o=>o.operationId===lost.operationId);
  assert.equal(open.state,"open");
  assert.ok(open.plan);
  registry.read = async () => { throw Error("offline"); };
  const report = await m.operations();
  assert.equal(report.status,"UNKNOWN");
  assert.equal(report.operations.length,2);
  assert.ok(report.operations.every(o=>o.state==="unknown"));
});

test("Неопределённый ответ не запускает повтор автоматически", async () => {
  const {m,registry} = await coordination({external:true});
  const doc = await draft(m);
  let count = 0;
  registry.apply = op => {
    count++;
    return {operationId:op.id,scope:"test:repo",version:op.expectedVersion,status:"UNKNOWN",reasons:["VERSION_CONFLICT"]};
  };
  const lost = await m.publishBasis(doc);
  assert.equal(lost.status,"UNKNOWN");
  assert.match(lost.operationId,uuid);
  assert.equal(count,1);
  const pending = ready(await m.operations()).operations.find(o=>o.operationId===lost.operationId);
  assert.equal(pending.state,"pending");
  registry.lookup = () => { throw Error("offline"); };
  const uncertain = await m.operations();
  assert.equal(uncertain.status,"UNKNOWN");
  assert.ok(uncertain.operations.every(o=>o.state==="unknown"));
  assert.equal(count,1);
});

test("WRITE_UNCERTAIN сохраняет ID и отпечаток содержимого без пути", async () => {
  const {root,m,registry} = await coordination({external:true});
  const doc = await draft(m);
  const file = join(root,"private.token");
  writeFileSync(file,"PRIVATE_BODY");
  const apply = registry.apply.bind(registry), read = registry.read.bind(registry);
  registry.apply = async op => {
    const out = await apply(op);
    if (op.kind==="open") registry.read = () => { throw Error("offline"); };
    return out;
  };
  const out = await m.write({...doc,file,section:"goal"});
  assert.deepEqual(out.reasons,["WRITE_UNCERTAIN"]);
  assert.match(out.operationId,uuid);
  registry.read = read;
  const list = ready(await m.operations()).operations;
  assert.doesNotMatch(JSON.stringify(list),/PRIVATE_BODY|private.token|\//);
  const open = list.find(o=>o.operationId===out.operationId);
  assert.equal(open.state,"open");
  assert.equal(open.inputDigest,(await read("repo")).state.open[out.operationId].inputDigest);
  const result = ready(await m.recover({plan:doc.plan,operationId:out.operationId}));
  assert.equal(result.applied,true);
  const retry = {...doc,input:"PRIVATE_BODY",section:"goal",operationId:out.operationId};
  assert.deepEqual(ready(await m.write(retry)),result);
  assert.deepEqual((await m.write({...retry,input:"changed"})).reasons,["OPERATION_CONFLICT"]);
  assert.equal(ready(await m.operations()).operations.length,list.length);
});

test("Обрыв или повреждение одного намерения не скрывает ID других операций", async () => {
  const {root,m,registry} = await coordination();
  const doc = await draft(m);
  const [created] = ready(await m.operations()).operations;
  const dir = join(root,".git/planstage");
  const first = readdirSync(dir);
  ready(await m.publishBasis(doc));
  const saved = await registry.read("repo");
  const slot = readdirSync(dir).find(name=>name.startsWith("operation-") && !first.includes(name));
  const file = join(dir,slot,"operation.json");
  const value = JSON.parse(readFileSync(file,"utf8"));
  const partial = async () => {
    const report = await m.operations();
    assert.equal(report.status,"UNKNOWN");
    assert.deepEqual(report.operations,[created]);
    assert.deepEqual(await registry.read("repo"),saved);
  };
  writeFileSync(file,JSON.stringify({...value,checksum:"wrong"}));
  await partial();
  unlinkSync(file);
  await partial();
  unlinkSync(join(root,".git","planstage-"+slot+".registered"));
  await partial();
});

test("новое ручное создание не требует чтения повреждённого журнала planning", async () => {
  const {root,api}=await coordination();
  writeFileSync(join(root,".git/planstage-planning.registered"),"damaged",{mode:0o600});
  const preview=ready(await api.builder.preview(input));
  const result=ready(await api.builder.create({...input,digest:preview.digest}));
  assert.equal(result.id,preview.id);
  assert.equal(api.locate(result.id).text,preview.text);
});

for (const trace of ["none","directory","marker"]) {
  test("восстановление UUID без привязки проверяет следы planning · "+trace,async()=>{
    const {root,registry,write,env,journal,read}=await fixture("local");
    const command={...edit,operationId:randomUUID()};
    const apply=registry.apply.bind(registry);
    registry.apply=async op=>{
      const result=await apply(op);
      if (op.kind==="write") throw Error("lost");
      return result;
    };
    assert.equal((await write(command)).status,"UNKNOWN");
    const saved=await read(), before=readFileSync(journal,"utf8");
    const dir=join(root,".git","planstage-planning");
    if (trace==="directory") mkdirSync(dir,{mode:0o700});
    if (trace==="marker") writeFileSync(dir+".registered","x".repeat(64),{mode:0o600});
    const result=await recover(env,{operationId:command.operationId});
    if (trace==="none") {
      assert.deepEqual(result,saved.operations[command.operationId]);
      assert.deepEqual(await write(command),result);
      assert.equal(existsSync(journal),false);
      assert.equal(existsSync(dir),false);
      assert.equal(existsSync(dir+".registered"),false);
    } else {
      assert.equal(result.status,"UNKNOWN");
      assert.equal((await write(command)).status,"UNKNOWN");
      assert.equal(readFileSync(journal,"utf8"),before);
    }
    assert.deepEqual(await read(),saved);
  });
}
