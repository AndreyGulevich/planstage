import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyProject } from "../helpers/packed.mjs";
import { MemoryRegistry,operation } from "../helpers/registry.mjs";
import { transfer } from "../../dist/application/transfer.js";
import { gitIdentity,readBinding,writeBinding } from "../../dist/storage/git-registry.js";
import { classifyPlan } from "../../dist/application/enroll.mjs";

const path = "docs/active/demo.md";
async function fixture(patch = {}) {
  const sources = ["one","two"].map(id=>new MemoryRegistry(id));
  const target = new MemoryRegistry("target"), clones=[];
  for (const [i,registry] of sources.entries()) {
    const source=registry.source,root=emptyProject().cwd;
    clones.push({source,root});
    writeBinding(root,{project:"p",format:3,external:true,active:true,source},null);
    const op=operation("enroll-"+source);
    op.payload.state={project:"p",phase:"active",clones:[gitIdentity(root).clone],
      legacy:{common:{path,scope:"p"},...(!i && {old:{path,scope:"p"}})},migrated:i?["old"]:[],
      assignments:[],open:{},history:[{source}],tracked:[],bases:{plan:{rules:"A",version:2}},
      counters:{stage:i?4:2},...(i && patch)};
    assert.equal((await registry.apply(op)).status,"READY");
  }
  return {project:"p",sources,target,clones,operationId:"switch",participants:["one","two"]};
}

test("Смена источника состояния — миграция побеждает исключение, версии и история сохранены", async () => {
  const input=await fixture();
  const result=await transfer(input);
  assert.equal(result.status,"READY",JSON.stringify(result));
  const after=await input.target.read("p");
  assert.equal(after.state.phase,"active");
  assert.deepEqual(after.state.history,[{source:"one"},{source:"two"}]);
  assert.equal(after.state.counters.stage,4);
  assert.deepEqual(after.state.bases.plan,{rules:"A",version:2});
  assert.equal(classifyPlan(after,"old",path),"managed");
  assert.equal(classifyPlan(after,"common",path),"legacy");
  for (const [i,old] of input.sources.entries()) {
    assert.equal(readBinding(input.clones[i].root).source,"target");
    const frozen=await old.read("p");
    assert.equal(frozen.state.phase,"freeze");
    assert.deepEqual(after.state.transfer.manifest[old.source],{version:frozen.version,digest:frozen.digest});
    assert.deepEqual(after.state.imported["enroll-"+old.source],await old.lookup("p","enroll-"+old.source));
    assert.equal((await old.apply(operation("late",frozen.version))).status,"BLOCKED");
  }
  assert.deepEqual(await transfer(input),result);
  assert.equal((await input.target.read("p")).version,after.version);
});

test("Неполный список, конфликт основ или повреждение истории не открывают новый источник",async () => {
  for (const failure of ["source","clone","history","basis","assignment","open"]) {
    const input=await fixture({basis:{bases:{plan:{rules:"B"}}},assignment:{assignments:[{actor:"live"}]},
      open:{open:{job:{plan:"x",stage:"ST-01"}}}}[failure]);
    if (failure==="source") input.sources.pop();
    if (failure==="clone") input.clones.pop();
    if (failure==="history") input.sources[1].snapshots.get("p").state.history=[];
    assert.notEqual((await transfer(input)).status,"READY",failure);
    assert.notEqual((await input.target.read("p")).state.phase,"active",failure);
    const current=await input.sources[0].read("p");
    if (failure==="basis") {
      for (const source of input.sources) assert.equal((await source.read("p")).state.phase,"active");
      assert.equal((await input.target.read("p")).version,0);
      continue;
    }
    if (["source","clone","history"].includes(failure)) {
      assert.equal(current.state.phase,"active",failure);
      assert.equal(current.version,1);
      continue;
    }
    assert.notEqual(current.state.phase,"active",failure);
    assert.equal((await input.sources[0].apply(operation("late",current.version))).status,"BLOCKED");
  }
});

test("Повтор после потери ответа в каждой фазе не дублирует историю",async () => {
  for (const phase of ["drain","freeze","import","activate"]) {
    const input=await fixture();
    const registry=["import","activate"].includes(phase)?input.target:input.sources[0];
    const apply=registry.apply.bind(registry);
    registry.apply=async op=>{
      const result=await apply(op);
      if (op.kind==="transfer:"+phase) throw Error("offline");
      return result;
    };
    assert.equal((await transfer(input)).status,"UNKNOWN",phase);
    registry.apply=apply;
    assert.equal((await transfer(input)).status,"READY",phase);
    assert.equal((await input.target.read("p")).state.history.length,2);
  }
});

import {localV2,seedRegistry} from "../helpers/coordination.mjs";
import {snapshotDigest} from "../../dist/core/delivery.js";
import { request,ready } from "../helpers/managed.mjs";
import { createPlanStage,localRegistry } from "../../dist/index.js";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readFileSync } from "node:fs";

test("Объединение локальных реестров сохраняет миграцию в независимом клоне",async()=>{
  const {root,git,run,create}=await localV2();
  const old=run(create);
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy plan");
  const peer=root+"-independent";
  execFileSync("git",["clone","-q","--no-local",root,peer]);
  const original=readFileSync(join(peer,old.path));
  const {managed:m}=createPlanStage({root});
  const legacy={[old.id]:{path:old.path,scope:createPlanStage({root}).locate(old.id).scope}};
  for (const dir of [root,peer]) await seedRegistry(dir,undefined,{legacy});
  const input=request({plan:old.id,revision:old.revision,composition:{type:"feature"}});
  const preview=ready(await m.previewComposition(input));
  ready(await m.applyComposition({...input,digest:preview.digest}));
  const roots=[root,peer], sources=roots.map(r=>localRegistry(r,"repo"));
  const target=new MemoryRegistry("shared");
  const clones=roots.map((root,i)=>({root,source:sources[i].source}));
  ready(await transfer({project:"repo",operationId:"combine",participants:sources.map(r=>r.source),sources,target,clones}));
  assert.equal((await target.read("repo")).state.legacy[old.id],undefined);
  const api=createPlanStage({root:peer,registry:target});
  const write=request({section:"goal",input:"downgrade",revision:old.revision});
  assert.equal((await api.write(old.id,write)).status,"UNKNOWN");
  assert.deepEqual(readFileSync(join(peer,old.path)),original);
  assert.equal(createPlanStage({root,registry:target}).locate(old.id).schemaVersion,3);
});

test("Старый источник или цель запрещает даже частичный drain",async()=>{
  for (const protocol of [1,2]) for (const side of ["source","target"]) {
    const input=await fixture();
    const old=side==="source"?input.sources[1]:input.target;
    const {digest,...data}=await old.read("p");
    data.protocol=protocol;
    if (data.version) data.state.mode="verified";
    old.snapshots.set("p",{...data,digest:snapshotDigest(data)});
    const participants=[...input.sources,input.target];
    const before=await Promise.all(participants.map(r=>r.read("p")));
    assert.deepEqual((await transfer(input)).reasons,["LEGACY_REGISTRY"]);
    assert.deepEqual(await Promise.all(participants.map(r=>r.read("p"))),before);
  }
});

test("Отсутствие поддержки снимка 3 не останавливает участников и допускает повтор",async()=>{
  for (const side of ["source","target"]) {
    const input=await fixture();
    const old=side==="source"?input.sources[1]:input.target;
    old.supportsV3Snapshot=false;
    assert.equal((await transfer(input)).status,"UNKNOWN");
    assert.equal((await input.sources[0].read("p")).version,1);
    old.supportsV3Snapshot=true;
    ready(await transfer(input));
    const snapshot=await input.target.read("p");
    assert.equal(snapshot.protocol,3);
    assert.ok(!Object.hasOwn(snapshot.state,"mode"));
  }
});

test("Смена версии при drain не теряет параллельную запись и допускает повтор",async()=>{
  const input=await fixture(),[a,b]=input.sources;
  const apply=b.apply.bind(b);
  b.apply=async op=>{
    if (op.kind==="transfer:drain") {
      b.apply=apply;
      const edit=operation("edit",1);
      edit.payload.state={...(await b.read("p")).state,history:[{source:"new"}]};
      ready(await apply(edit));
    }
    return apply(op);
  };
  assert.equal((await transfer(input)).status,"UNKNOWN");
  assert.equal((await a.read("p")).state.phase,"drain");
  ready(await transfer(input));
  assert.deepEqual((await input.target.read("p")).state.history,[{source:"one"},{source:"new"}]);
});

test("Обратный переход не теряет прежнюю историю и не принимает чужую отмену",async()=>{
  const input=await fixture(),[a,b]=input.sources;
  const previous={id:"old",target:"one",participants:["other"],manifest:{other:{version:10}}};
  const seed=operation("previous",1);
  seed.payload.state={...(await a.read("p")).state,transfer:previous};
  ready(await a.apply(seed));
  const initial=await a.read("p");
  const apply=b.apply.bind(b);
  b.apply=async()=>{throw Error("offline")};
  assert.equal((await transfer(input)).status,"UNKNOWN");
  b.apply=apply;
  const hold=await a.read("p");
  const tamper=operation("tamper",hold.version);
  tamper.kind="transfer:abort";
  tamper.payload.state={...initial.state,history:[]};
  assert.equal((await a.apply(tamper)).status,"BLOCKED");
  await transfer({...input,operationId:"other"});
  assert.deepEqual(await a.read("p"),hold);
  const abort=operation("abort",hold.version);
  abort.kind="transfer:abort";
  abort.payload.state=initial.state;
  ready(await a.apply(abort));
  assert.deepEqual((await a.read("p")).state,initial.state);
});

test("Конфликт наборов v4 отменяет остановку обоих источников до заморозки", async () => {
  const input = await fixture();
  const before = [];
  for (const [i, source] of input.sources.entries()) {
    const save = operation("preset-" + source.source, 1);
    save.kind = "savePreset";
    save.payload.state = (await source.read("p")).state;
    save.payload.state.builderPresets = {
      team: { key: "team", label: "team", composition: { schema: i ? "standard" : "strict" } },
    };
    ready(await source.apply(save));
    before.push((await source.read("p")).state);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual((await transfer(input)).reasons, ["CONFLICTING_HISTORY"]);
    for (const [i, source] of input.sources.entries())
      assert.deepEqual((await source.read("p")).state, before[i]);
    assert.equal((await input.target.read("p")).version, 0);
  }
});

test("Повреждённая структура с пересчитанной суммой не разрешает даже первый drain",async()=>{
  const input=await fixture(), [a,b]=input.sources;
  const {digest,...data}=await b.read("p");
  delete data.state.open;
  b.snapshots.set("p",{...data,digest:snapshotDigest(data)});
  assert.equal((await transfer(input)).status,"UNKNOWN");
  assert.equal((await a.read("p")).version,1);
});

test("Конфликт одного ID операций не замораживает источники даже при повторе",async()=>{
  const input=await fixture(), before=[];
  for (const source of input.sources) {
    const op=operation("shared-id",1);
    op.inputDigest=snapshotDigest({source:source.source});
    op.payload.state=(await source.read("p")).state;
    ready(await source.apply(op));
    before.push((await source.read("p")).state);
  }
  for (let attempt=0;attempt<2;attempt++) {
    assert.deepEqual((await transfer(input)).reasons,["CONFLICTING_HISTORY"]);
    for (const [i,source] of input.sources.entries())
      assert.deepEqual((await source.read("p")).state,before[i]);
    assert.equal((await input.target.read("p")).version,0);
  }
});
