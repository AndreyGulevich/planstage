import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryRegistry } from "../helpers/registry.mjs";
import { setup, ready } from "../helpers/managed.mjs";
import { seedRegistry } from "../helpers/coordination.mjs";
import { readBinding } from "../../dist/storage/git-registry.js";
import { createRegistryReturn } from "../../dist/kernel/legacy/index.mjs";

test("Просмотр реестров показывает все привязки и границу возврата без остановки",async()=>{
  const project = "repo", sources = [new MemoryRegistry("a"),new MemoryRegistry("b")];
  const target = new MemoryRegistry("to"), restored = new MemoryRegistry("restored"), clones = [];
  for (const registry of sources) {
    const {root} = setup();
    await seedRegistry(root,registry,{history:[registry.source]});
    clones.push({root,source:registry.source});
  }
  const config = {project,sources,target,restored,clones,participants:["a","b"],
    operationId:"go",returnId:"back",exclusive:false,compatible:async()=>false};
  const before = await Promise.all([...sources,target,restored].map(r=>r.read(project)));
  const result = ready(await createRegistryReturn(config).preview());
  assert.equal(result.irreversible,"freeze");
  assert.deepEqual(result.clones.map(c=>[c.source,c.target,c.restored]),[
    ["a","to","restored"],["b","to","restored"]]);
  assert.deepEqual(await Promise.all([...sources,target,restored].map(r=>r.read(project))),before);
  for (const {root,source} of clones) assert.equal(readBinding(root).source,source);
});
