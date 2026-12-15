import {test} from "node:test";
import assert from "node:assert/strict";
import {coordination,localV2,seedRegistry} from "../helpers/coordination.mjs";
import {draft,request,ready} from "../helpers/managed.mjs";
test("Общие проверки во всех входах API",async()=>{
  const {m,api}=await coordination();
  const d=await draft(m,{composition:{actors:{assignment:"planned",owners:{"ST-01":"alice","ST-02":"alice"}}}});
  ready(await m.publishBasis(request(d)));
  const automatic=await api.next(d.plan);
  assert.equal(automatic.status,"BLOCKED");
  assert.deepEqual(automatic.reasons,["PLANNED_OWNER"]);
  assert.equal((await api.next(d.plan,{actor:"joe"})).status,"BLOCKED");
  const next=ready(await api.next(d.plan,{actor:"alice"}));
  assert.equal(next.next,"ST-01");
  const proof={revision:d.revision,eligibilityDigest:next.eligibilityDigest};
  ready(await api.verifiedContext(d.plan,next.next,{...proof,actor:"alice"}));
  assert.deepEqual((await api.verifiedContext(d.plan,next.next,{...proof,actor:"bob"})).reasons,["PLANNED_OWNER"]);
  assert.equal((await api.eligibility(d.plan,next.next,undefined,{actor:"alice"})).eligibilityDigest,proof.eligibilityDigest);
  const claim=ready(await m.claim(request({...d,stage:next.next})));
  assert.equal((await api.next(d.plan,{actor:"bob"})).next,null);
  assert.notEqual((await api.verifiedContext(d.plan,next.next,{...proof,actor:"alice"})).status,"READY");
  assert.notEqual((await api.write(d.plan,{revision:d.revision,section:"goal",input:"x"})).status,"READY");
  assert.notEqual((await api.complete(d.plan,{revision:d.revision})).status,"READY");
  const stage=api.model(d.plan).plan.sections.stages;
  const input=request({...d,stage:next.next,assignmentVersion:claim.assignmentVersion,section:"stages",input:stage.replace("Pending","In progress")});
  const first=ready(await m.write(input));
  assert.deepEqual(await m.write(input),first);
  assert.notEqual((await m.write(request({...d,stage:next.next,assignmentVersion:claim.assignmentVersion,section:"stages",input:stage}))).status,"READY");
  const second=ready(await m.write(request({...d,revision:first.localRevision,stage:next.next,assignmentVersion:first.assignmentVersion,
    section:"stages",input:stage.replace("Pending","Review")})));
  assert.equal(second.assignmentVersion,claim.assignmentVersion+2);
});

test("Владелец снимает блокировку своего этапа без нового назначения",async()=>{
  const {m,api}=await coordination();
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const plan=d.plan,stage="ST-01";
  let owner=ready(await m.claim(request({plan,stage})));
  for (const [from,to] of [["Pending","Blocked"],["Blocked","In progress"]]) {
    const input=api.model(plan).plan.sections.stages.replace(from,to);
    owner=ready(await m.write(request({plan,stage,assignmentVersion:owner.assignmentVersion,
      section:"stages",input,revision:owner.localRevision})));
  }
});

import {MemoryRegistry} from "../helpers/registry.mjs";
test("Общий verifiedNext не возвращает выбор по разным версиям",async()=>{
  const registry=new MemoryRegistry();
  const {m,api}=await coordination({registry});
  const first=await draft(m), second=await draft(m,{slug:"zulu",stageFiles:{"ST-01":["x"],"ST-02":["y"]}});
  for (const d of [first,second]) ready(await m.publishBasis(request(d)));
  let reads=0;
  const read=registry.read.bind(registry);
  registry.read=async project=>{
    if (++reads===3) ready(await m.claim(request({...first,stage:"ST-01",actor:"bob"})));
    return read(project);
  };
  const result=await api.verifiedNext(undefined,undefined,{actor:"alice"});
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.next,null);
  assert.ok(reads>=3);
});

import {createPlanStage,localRegistry} from "../../dist/index.js";
for (const adapter of ["local","external"]) test("Ошибки реестра закрывают все изменения — "+adapter,async()=>{
  const {root}=await localV2();
  const registry=adapter==="local"?localRegistry(root,"repo"):new MemoryRegistry();
  const api=createPlanStage({root,registry}),m=api.managed;
  await seedRegistry(root,registry);
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const read=registry.read.bind(registry),protocol=registry.protocol;
  for (const fault of ["protocol","offline","digest"]) {
    if (fault==="protocol") registry.protocol=protocol+1;
    if (fault==="offline") registry.read=async()=>{throw Error("offline")};
    if (fault==="digest") registry.read=async p=>({...await read(p),digest:"0".repeat(64)});
    const args=request({...d,stage:"ST-01"});
    for (const result of [await api.next(d.plan,args),await m.claim(args),
      await api.write(d.plan,{...args,section:"goal",input:"x"}),await m.publishBasis(args)])
      assert.equal(result.status,"UNKNOWN",JSON.stringify(result));
    assert.equal(api.locate(d.plan).revision,d.revision);
    registry.protocol=protocol;
    registry.read=read;
  }
  assert.deepEqual(ready(await m.assignments({})).assignments,[]);
});
