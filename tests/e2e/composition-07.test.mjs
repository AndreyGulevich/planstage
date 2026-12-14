import { test } from "node:test";
import assert from "node:assert/strict";
import { authorize } from "../../dist/application/authority.js";

test("Полномочия и свидетельства", async () => {
  const request = {project:"repo",plan:"P",stage:"ST-01",actor:"alice",mode:"verified",
    action:"write",role:"executor",revision:"a".repeat(64)};
  const verify = (fields={}) => ({verify: async r => ({...r,decision:"READY",...fields})});
  const status = async (input, provider) => (await authorize(input,provider)).status;
  assert.equal(await status(request), "UNKNOWN");
  assert.equal(await status(request,verify()), "READY");
  for (const fields of [{mode:"declared"},{actor:"bob"},{role:"coordinator"},{revision:"b".repeat(64)},{action:"claim"}])
    assert.notEqual(await status(request, verify(fields)), "READY");
  const review = {...request,actor:undefined,role:"reviewer",action:"reviewStage",independent:true};
  assert.equal(await status({...review,mode:"declared"}), "UNKNOWN");
  assert.equal(await status(review,verify({actor:"bob"})), "UNKNOWN");
  assert.equal(await status(review,verify({actor:"bob",authors:["alice","bob"]})), "BLOCKED");
  assert.equal(await status(review,verify({actor:"bob",authors:["alice"]})), "READY");
  assert.equal(await status({...review,role:"acceptor",mode:"declared"}), "UNKNOWN");
});
