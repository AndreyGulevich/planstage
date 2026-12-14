import { test } from "node:test";
import assert from "node:assert/strict";
import { admit, normalizePaths } from "../../dist/core/admission.js";

test("Единый допуск к этапам", () => {
  const basis = {revision:"x",mode:"sequential",maxParallel:1,actors:"mixed",
    stages:[{id:"g",status:"Group"},{id:"r",status:"Retired"},{id:"a",status:"Blocked"},{id:"b",status:"Pending"}]};
  const input = {plan:"p",stage:"b",actor:"alice",category:"agent",basis,files:["src/a.ts"]};
  const run = (changes={},assignments=[]) => admit({...input,...changes},{state:{assignments}}).status;
  assert.equal(run(),"BLOCKED");
  basis.stages[2].status="Committed";
  assert.equal(run(),"READY");
  basis.mode="parallel";
  assert.equal(run({files:[]}),"UNKNOWN");
  const peer = {actor:"bob",plan:"p",stage:"a",files:["src/b.ts"]};
  assert.equal(run({},[peer]),"BLOCKED");
  basis.maxParallel=2;
  assert.equal(run({},[peer]),"READY");
  assert.equal(run({},[{...peer,plan:"other",files:["./src/a.ts"]}]),"BLOCKED");
  for (const actors of ["human","agent"]) {
    basis.actors=actors;
    assert.equal(run({category:actors},[peer]),"BLOCKED");
  }
  basis.actors="multi-agent";
  assert.equal(run({category:"human"}),"BLOCKED");
  basis.actors="mixed";
  assert.equal(run({category:"human"}),"READY");
  for (const p of ["../x","/x","C:/x","a//b","a/../b",".git/index"]) assert.throws(()=>normalizePaths([p]));
});
