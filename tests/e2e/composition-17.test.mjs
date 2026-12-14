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
    writeBinding(root,{project:"p",mode:"verified",external:true,active:true,source},null);
    const op=operation("enroll-"+source);
    op.payload.state={project:"p",mode:"verified",phase:"active",clones:[gitIdentity(root).clone],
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

import { setup,connect,request,ready } from "../helpers/managed.mjs";
import { createPlanStage,localRegistry } from "../../dist/index.js";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readFileSync } from "node:fs";

test("Объединение локальных реестров сохраняет миграцию в независимом клоне",async()=>{
  const {root,git,run,create,m}=setup();
  const old=run(create);
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy plan");
  const peer=root+"-independent";
  execFileSync("git",["clone","-q","--no-local",root,peer]);
  const original=readFileSync(join(peer,old.path));
  await connect(m);
  await connect(createPlanStage({root:peer}).managed);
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

test("Смешанные протоколы отклоняются до остановки источников",async()=>{
 const input=await fixture(), old=input.sources[1];
 old.supportsV4=true;
 const op=operation("upgrade",1);
 op.kind="upgrade";
 op.payload.state=(await old.read("p")).state;
 assert.equal((await old.apply(op)).status,"READY");
 assert.notEqual((await transfer(input)).status,"READY");
 assert.equal((await input.sources[0].read("p")).state.phase,"active");
});

test("Объединение реестров второго протокола сохраняет формат",async()=>{
 const input=await fixture();
 input.target.supportsV4=true;
 for(const source of input.sources){
  source.supportsV4=true;
  const op=operation("upgrade-"+source.source,1);
  op.kind="upgrade";
  op.payload.state=(await source.read("p")).state;
  assert.equal((await source.apply(op)).status,"READY");
 }
 const result=await transfer(input);
 assert.equal(result.status,"READY",JSON.stringify(result));
 assert.equal((await input.target.read("p")).protocol,2);
});

test("После недоступности или смены протокола во время переноса можно выровнять версии и повторить",async()=>{
  for (const race of [false,true]) {
    const input=await fixture(), [a,b]=input.sources;
    a.supportsV4=b.supportsV4=input.target.supportsV4=true;
    async function upgrade(registry) {
      const snap=await registry.read("p");
      const op=operation("upgrade-"+registry.source,snap.version);
      op.kind="upgrade";
      op.payload.state=snap.state;
      ready(await registry.apply(op));
    }
    if (race) {
      const apply=b.apply.bind(b);
      b.apply=async op=>{
        if (op.kind==="transfer:drain") {
          b.apply=apply;
          await upgrade(b);
        }
        return apply(op);
      };
      assert.equal((await transfer(input)).status,"UNKNOWN");
    } else {
      await upgrade(b);
      assert.equal((await transfer({...input,sources:[a]})).status,"UNKNOWN");
    }
    assert.equal((await a.read("p")).state.phase,"drain");
    assert.deepEqual((await transfer(input)).reasons,["UNSUPPORTED_PROTOCOL"]);
    assert.equal((await a.read("p")).state.phase,"active");
    await upgrade(a);
    ready(await transfer(input));
    assert.equal((await input.target.read("p")).protocol,2);
  }
});
test("Обратный переход не теряет прежнюю историю и не принимает чужую отмену",async()=>{
  const input=await fixture(),[a,b]=input.sources;
  a.supportsV4=b.supportsV4=input.target.supportsV4=true;
  const previous={id:"old",target:"one",participants:["other"],manifest:{other:{version:10}}};
  const seed=operation("previous",1);
  seed.payload.state={...(await a.read("p")).state,transfer:previous};
  ready(await a.apply(seed));
  const initial=await a.read("p");
  const upgrade=operation("up",1);
  upgrade.kind="upgrade";
  upgrade.payload.state=(await b.read("p")).state;
  ready(await b.apply(upgrade));
  assert.equal((await transfer({...input,sources:[a]})).status,"UNKNOWN");
  const hold=await a.read("p");
  const tamper=operation("tamper",hold.version);
  tamper.kind="transfer:abort";
  tamper.payload.state={...initial.state,history:[]};
  assert.equal((await a.apply(tamper)).status,"BLOCKED");
  await transfer({...input,operationId:"other"});
  assert.deepEqual(await a.read("p"),hold);
  await transfer(input);
  assert.deepEqual((await a.read("p")).state,initial.state);
});

test("Конфликт наборов v4 отменяет остановку обоих источников до заморозки", async () => {
  const input = await fixture();
  input.target.supportsV4 = true;
  const before = [];
  for (const [i, source] of input.sources.entries()) {
    source.supportsV4 = true;
    const upgrade = operation("upgrade-" + source.source, 1);
    upgrade.kind = "upgrade";
    upgrade.payload.state = (await source.read("p")).state;
    ready(await source.apply(upgrade));
    const save = operation("preset-" + source.source, 2);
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
