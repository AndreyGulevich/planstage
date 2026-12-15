import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEvidence, recheck } from "../../dist/application/check-evidence.js";

test("Независимость подтверждается одним источником, отпечаток не зависит от порядка", async () => {
  const request = {project:"repo",plan:"P",stage:"ST-01",kind:"reviewStage",revision:"a".repeat(64),resultSha:"b".repeat(40)};
  const spec = [{request,independent:true}];
  const proof = {source:"ci",result:"passed",version:"1",reviewer:"bob",authors:["alice","joe"]};
  const env = {project:"repo"};
  const verify = async (...patches) => {
    env.verifyChecks = async r => patches.map(p=>({...r,...proof,...p}));
    return checkEvidence(env,spec);
  };
  assert.equal((await checkEvidence(env,spec)).status,"UNKNOWN");
  assert.equal((await verify({authors:undefined},{source:"gitlab",reviewer:undefined})).status,"UNKNOWN");
  assert.equal((await verify({authors:["bob"]})).status,"BLOCKED");
  assert.equal((await verify({},{authors:["joe"]})).status,"BLOCKED");
  const ready=await verify({},{reviewer:"john"});
  assert.equal(ready.status,"READY");
  assert.equal((await verify({reviewer:"john"},{authors:["joe","alice"]})).digest,ready.digest);
  await verify({version:"2"});
  assert.equal((await recheck(env,ready)).status,"BLOCKED");
  assert.equal((await verify({},{source:"github",result:"revoked"})).status,"BLOCKED");
});
