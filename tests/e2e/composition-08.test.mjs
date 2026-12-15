import assert from "node:assert/strict";
import {test} from "node:test";
import {setup,connect,request} from "../helpers/managed.mjs";
import {MemoryRegistry} from "../helpers/registry.mjs";
import {emptyProject} from "../helpers/packed.mjs";
import {createPlanStage,initProject} from "../../dist/index.js";
import {classifyPlan} from "../../dist/application/enroll.mjs";
test("Подключение проекта и границы v2",async()=>{
  const registry=new MemoryRegistry();
  const {root,api,m,run,create}=setup({registry});
  const old=run(create);
  await connect(m);
  const s=await registry.read("repo");
  assert.equal(classifyPlan(s,old.id,old.path),"legacy");
  assert.equal(classifyPlan(s,old.id,old.path+"x"),"unknown");
  assert.equal(classifyPlan(s,"other",old.path),"unknown");
  const missing=createPlanStage({root});
  assert.equal((await missing.managed.assignments({plan:old.id})).status,"UNKNOWN");
  assert.notEqual((await api.create(request({slug:"new"}))).status,"READY");
  registry.snapshots.clear();
  assert.equal((await initProject(root,{registry,projectId:"repo",dryRun:true})).registry.status,"UNKNOWN");
});

import {sections} from "../helpers/sections.mjs";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
for (const kind of ["eligibility","directory"]) test("Исключение v2 сохраняет "+kind,async()=>{
  const {root,api,m,run,create}=setup();
  const {id,path,strategy}=run(create);
  writeFileSync(join(root,path),api.render({id,strategy,title:"Время",sections:sections(2)}));
  await connect(m);
  if (kind==="eligibility") {
    const decision=await api.eligibility(id,"ST-02");
    assert.equal(decision.stage,"ST-02");
    assert.equal(decision.status,"BLOCKED");
    assert.equal(run(["why",id,"ST-02"],1).stage,"ST-02");
  } else {
    const args=["migrate",id,"--actor","alice","--to","directory"];
    const {revision}=run([...args,"--dry-run"]);
    const done=run([...args,"--operation-id","split","--revision",revision]);
    assert.equal(done.to,"directory");
    const undo=["migrate",id,"--actor","alice","--restore",done.backup];
    const preview=run([...undo,"--dry-run"]);
    assert.equal(run([...undo,"--operation-id","restore","--revision",preview.revision]).to,"single");
  }
});

test("Перенос v2 не переписывает ссылки внутри другого назначенного плана",async()=>{
  const {root,api,m,run,create}=setup();
  const old=run(create);
  writeFileSync(join(root,old.path),api.render({id:old.id,strategy:old.strategy,title:"Время",sections:sections(2)}));
  await connect(m);
  const {draft,ready}=await import("../helpers/managed.mjs");
  const d=await draft(m,{sections:{...sections(2),goal:"[Связанный план]("+old.path.split("/").at(-1)+")"}});
  ready(await m.publishBasis(request(d)));
  ready(await m.claim(request({...d,stage:"ST-01"})));
  const move=request({actor:"bob",revision:api.locate(old.id).revision,reason:"Проверка",to:"verifying"});
  assert.equal((await api.transition(old.id,"verify",move)).status,"BLOCKED");
  assert.equal(api.locate(d.plan).revision,d.revision);
  assert.equal(api.locate(old.id).path,old.path);
});

test("Обрыв до первого apply позволяет завершить только исходное подключение",async()=>{
  const registry=new MemoryRegistry();
  const {cwd:root}=emptyProject();
  const input={registry,projectId:"repo"};
  const preview=await initProject(root,{...input,dryRun:true});
  const op={...input,revision:preview.revision};
  const apply=registry.apply.bind(registry);
  registry.apply=async()=>{throw Error("offline")};
  assert.equal((await initProject(root,op)).registry.status,"UNKNOWN");
  registry.apply=apply;
  assert.notEqual((await initProject(root,{...op,projectId:"other"})).registry.status,"READY");
  assert.equal((await initProject(root,op)).registry.status,"READY");
  registry.snapshots.clear();
  assert.equal((await initProject(root,op)).registry.status,"UNKNOWN");
});

test("Команды из руководства сохраняют раздел зарегистрированного v2",async()=>{
  const {root,api,m,run,create}=setup();
  const {id,revision}=run(create);
  await connect(m);
  writeFileSync(join(root,"goal.md"),"Новая цель");
  const values={ID:id,REV:revision,OP:"edit-v2"};
  const commands=readFileSync("docs/coordination.md","utf8").split("\n")
    .filter(line=>line.startsWith("planstage write ID goal "))
    .map(line=>line.split(" ").slice(1,-1).map(word=>values[word]??word));
  assert.equal(commands.length,2);
  assert.equal(run(commands[0]).status,"READY");
  assert.equal(api.locate(id).revision,revision);
  const applied=run(commands[1]);
  assert.equal(applied.status,"READY");
  assert.notEqual(applied.localRevision,revision);
  assert.equal(api.locate(id).revision,applied.localRevision);
  assert.equal(api.locate(id).schemaVersion,2);
});
