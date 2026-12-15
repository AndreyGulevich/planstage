import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { coordination } from "../helpers/coordination.mjs";
import { bin } from "../helpers/packed.mjs";
import { sections } from "../helpers/sections.mjs";
import { planningFixture } from "../helpers/planning.mjs";
import { ready } from "../helpers/managed.mjs";

test("stdin не задаёт actor и operationId", async () => {
  const {run,root} = await coordination();
  const id = randomUUID();
  const data = {constraints:{version:1},candidate:{name:"Таймер",slug:"timer",issue:"TEST-1",sections:sections(1)}};
  for (const action of ["preview","create"]) {
    const input = action==="create" ? {...data,digest:"a".repeat(64)} : data;
    for (const field of ["actor","operationId","actorSource","threadId","project","path"]) {
      const result = run(["planning",action,id],1,JSON.stringify({...input,[field]:"secret"}));
      assert.equal(result.status,"BLOCKED");
      assert.ok(!JSON.stringify(result).includes("secret"));
    }
  }
  for (const args of [["preview",id],["status","wrong","--json"],["cancel",id,id,"--json"],
    ["send",id,"--json"],["capabilities",id,"--json"],["capabilities","--json","--json"]]) {
    const out=spawnSync(process.execPath,[bin,"planning",...args],{cwd:root,encoding:"utf8",input:""});
    assert.equal(out.status,2);
    assert.doesNotMatch(out.stdout+out.stderr,/\n\s*at |file:\/\//);
  }
  const args=["planning","preview",id];
  for (const input of ["{secret","null","[]","{}{}",Buffer.from([34,255,34]),'"'+"й".repeat(524288)+'"']) {
    const result=run(args,1,input);
    assert.deepEqual(result,{status:"BLOCKED",reasons:["INVALID_INPUT"]});
  }
  // Нагрузка tests/bench/workflow.mjs — 50 этапов и приложение на 64 КиБ на документ.
  const large=JSON.stringify({...data,candidate:{...data.candidate,sections:{...sections(50),risks:"x".repeat(65536)}}});
  assert.ok(Buffer.byteLength(large)<1048576);
  assert.deepEqual(run(args,1,large).reasons,["REQUEST_NOT_FOUND"]);
  const exact=large+" ".repeat(1048576-Buffer.byteLength(large));
  assert.deepEqual(run(args,1,exact).reasons,["REQUEST_NOT_FOUND"]);
  assert.deepEqual(run(args,1,exact+" ").reasons,["INVALID_INPUT"]);
});

test("capabilities работает без Desktop, для внешней привязки нужен адаптер",async()=>{
  for (const external of [false,true]) {
    const {api,run}=await coordination({external});
    const result=run(["planning","capabilities"],external?2:0);
    if (external) assert.equal(result.status,"UNKNOWN");
    else {
      const expected=await api.planning.cliCapabilities();
      assert.equal(result.value.actor,expected.value.actor);
      assert.equal(result.value.policyDigest,expected.value.policyDigest);
    }
    for (const action of ["status","reconcile","cancel"]) {
      const id=randomUUID();
      const actual=run(["planning",action,id],1);
      assert.deepEqual(actual,await api.planning[action==="reconcile"?"reconcileCreation":action](id));
    }
  }
});

test("штатный CLI не отзывает поручение внешнего источника без адаптера",async()=>{
  for (const external of [false,true]) {
    const {api,run,brief}=await planningFixture({external});
    const {requestId,digest}=ready(await api.planning.preview(brief)).value;
    ready(await api.planning.send({requestId,digest,acceptDesktopPermissions:true}));
    if (external) {
      assert.equal(run(["planning","cancel",requestId],2).status,"UNKNOWN");
      assert.equal(ready(await api.planning.status(requestId)).value.phase,"queued");
    } else {
      assert.equal(ready(run(["planning","cancel",requestId])).value.phase,"cancelled");
      assert.equal(ready(await api.planning.status(requestId)).value.phase,"cancelled");
    }
  }
});

test("ошибка stdin при preview отзывает действующий digest без новой отправки",async()=>{
  const {api,run,brief,candidate,desktop}=await planningFixture();
  const {requestId,digest}=ready(await api.planning.preview(brief)).value;
  ready(await api.planning.send({requestId,digest,acceptDesktopPermissions:true}));
  const reject=input=>assert.deepEqual(run(["planning","preview",requestId],1,input),
    {status:"BLOCKED",reasons:["INVALID_INPUT"]});
  reject("[]");
  assert.equal(ready(await api.planning.status(requestId)).value.phase,"queued");
  desktop.match();
  const input={constraints:brief.constraints,candidate};
  for (const raw of ["null","[]","{secret",Buffer.from([34,255,34])," ".repeat(1048577)]) {
    const view=ready(await api.planning.previewCandidate(requestId,input)).value;
    assert.equal(view.canCreate,true);
    reject(raw);
    const result=await api.planning.create(requestId,{...input,digest:view.digest});
    assert.deepEqual(result,{status:"BLOCKED",reasons:["STALE_PREVIEW"]});
    assert.equal(api.list().length,0);
    assert.deepEqual(desktop.calls,["create","open","enqueue"]);
  }
});
