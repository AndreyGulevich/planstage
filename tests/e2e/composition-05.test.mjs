import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, MemoryRegistry, operation } from "../helpers/registry.mjs";
import { checkedRegistry } from "../../dist/storage/registry.js";

test("Версионный контракт реестра — только один победитель и точный повтор", async () => {
  await contract(new MemoryRegistry());
});

test("Потерянный ответ проверяется по ID, другая область не изменилась", async () => {
  const store = new MemoryRegistry();
  const apply = store.apply.bind(store);
  store.apply = async op => { await apply(op); throw Error("secret transport failure"); };
  const registry = checkedRegistry(store);
  const op = operation("lost");
  const failure = await registry.apply(op);
  assert.equal(failure.status,"UNKNOWN");
  assert.doesNotMatch(JSON.stringify(failure),/secret/);
  const original = await registry.lookup("p",op.id);
  assert.equal(original.version,1);
  assert.equal((await registry.read("other")).version,0);
  store.apply = apply;
  assert.deepEqual(await registry.apply(op), original);
  assert.equal((await registry.read("p")).version,1);
});

test("Несовместимый источник, повреждённый снимок и чужой ответ не дают допуска", async () => {
  for (const change of [{protocol:2},{source:"other"}]) {
    const store = Object.assign(new MemoryRegistry(), change);
    const registry = checkedRegistry(store,"test");
    await assert.rejects(registry.read("p"));
    assert.equal((await registry.apply(operation("a"))).status,"UNKNOWN");
    assert.equal((await store.read("p")).version,0);
  }
  const store = new MemoryRegistry();
  const registry = checkedRegistry(store);
  const original = await store.read("p");
  for (const change of [{protocol:2},{project:"q"},{version:-1},{state:null},{operations:{a:{}}}]) {
    store.snapshots.set("p",{...original,...change});
    await assert.rejects(registry.read("p"));
  }
  store.snapshots.clear();
  const foreign = await store.apply(operation("a"));
  store.lookup = async () => foreign;
  store.apply = async () => foreign;
  await assert.rejects(registry.lookup("p","b"));
  assert.equal((await registry.apply(operation("b"))).status,"UNKNOWN");
});

test("Открытая запись защищает назначение, основу и журнал на уровне перехода", async () => {
  const registry = new MemoryRegistry();
  const close = operation("write",1);
  const open = {...operation("open:write"),kind:"open"};
  const pending = {kind:close.kind,inputDigest:close.inputDigest,plan:"id",stage:"ST-01",
    journalDigest:"0".repeat(64),worktree:"x"};
  const state = open.payload.state = {
    assignments:[{plan:"id",stage:"ST-01",owner:"a"},{plan:"id",stage:"ST-02",owner:"b"}],
    bases:{id:"before"},open:{write:pending},
  };
  assert.equal((await registry.apply(open)).status,"READY");
  for (const change of [{assignments:[]},{bases:{id:"after"}},{open:{}},{open:{write:{...pending,stage:"ST-02"}}},
    {open:{...state.open,second:pending}}]) {
    const op = operation("force",1);
    op.payload.state = {...state,...change};
    assert.equal((await registry.apply(op)).status,"BLOCKED");
  }
  close.payload.state = {...state,open:{}};
  assert.equal((await registry.apply(close)).status,"BLOCKED");
  const other = operation("other",1);
  other.payload.state = {...state,assignments:state.assignments.slice(0,1)};
  assert.equal((await registry.apply(other)).status,"READY");
  close.expectedVersion = 2;
  close.payload.state.assignments = other.payload.state.assignments;
  close.payload.result = {journalDigest:pending.journalDigest,worktree:pending.worktree,applied:false,
    status:"BLOCKED",reasons:["NOT_APPLIED"]};
  assert.equal((await registry.apply(close)).version,3);
  assert.deepEqual((await registry.lookup("p",close.id)).reasons,["NOT_APPLIED"]);
  assert.deepEqual((await registry.read("p")).state.open,{});
});
