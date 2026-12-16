import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { installed } from "../helpers/scenario.mjs";
import { legacyProject } from "../helpers/packed.mjs";

const allowed=["direct-commit","epic-commit","epic-mr"];
const input={name:"Test",slug:"test",issue:"DEMO-1",delivery:"commit",epic:"epic/solo"};

test("Вложенные имена цели и эпика отклоняются до записи", async () => {
  const {cwd:root}=legacyProject();
  const {createPlanStage}=await installed();
  for (const [target,epic] of [["main","main/test"], ["team/main","team"]]) {
    const api=createPlanStage({root,config:{git:{target:"refs/heads/"+target},planDelivery:{allowed,epicMerge:["git"]}}});
    assert.throws(()=>api.create({...input,epic}), /strategy/);
    assert.deepEqual(api.list(),[]);
    assert.ok(api.create({...input,epic:target+"-test",dryRun:true}).strategy);
  }
});

test("Создание выбирает допустимое условие слияния и проверяет редакцию настроек",async()=>{
  const {cwd:root,git}=legacyProject();
  const {createPlanStage}=await installed();
  const open=epicMerge=>createPlanStage({root,config:{planDelivery:{allowed,epicMerge}}});
  const api=open(["none","git","mr"]);
  const preview=api.create({...input,dryRun:true});
  assert.equal(preview.strategy.epicMerge,"none");
  assert.equal(open(["git"]).create({...input,dryRun:true}).strategy.epicMerge,"git");
  assert.throws(()=>open(["git","mr"]).create(input));
  for(const patch of [{delivery:undefined},{delivery:"mr",epic:undefined},{issue:""},{target:"test"}])
    assert.throws(()=>api.create({...input,...patch}));
  assert.deepEqual(api.list(),[]);
  const path=join(root,".planstage/config.yaml");
  appendFileSync(path,"\n# change\n");
  assert.throws(()=>api.create(input),/конфигурац/);
  const before=readFileSync(path);
  const actual=open(["none","git","mr"]).create(input);
  assert.deepEqual(actual,preview);
  assert.deepEqual(readFileSync(path),before);
  assert.equal(git("branch","--format=%(refname:short)"),"main");
});

test("Enterprise требует явную стратегию, сохраняет ограничения и проверяет настройки при повторе",async()=>{
  const {cwd:root,run,create}=legacyProject("enterprise");
  const {createPlanStage}=await installed();
  const api=createPlanStage({root});
  const direct={name:"Test",slug:"test",issue:"DEMO-1",delivery:"mr",target:"next"};
  assert.throws(()=>createPlanStage({root,config:{size:{classify:()=>null}}}));
  assert.deepEqual(api.planDelivery,{allowed:["direct-mr"],epicMerge:[]});
  for(const patch of [{delivery:undefined},{target:undefined},{base:"main"},{delivery:"commit"},{epic:"feat",epicMerge:"mr"}])
    assert.throws(()=>api.create({...direct,...patch}));
  run(create.slice(0,-4),2);
  assert.deepEqual(api.list(),[]);
  const path=join(root,".planstage/config.yaml");
  const before=readFileSync(path,"utf8");
  const preview=api.create({...direct,dryRun:true});
  assert.deepEqual(api.create(direct),preview);
  const reopened=createPlanStage({root});
  for(const record of [api.list()[0],reopened.status("test"),run(["list"]).plans[0]]) {
    assert.equal(record.schemaVersion,2);
    assert.deepEqual(record.strategy,{delivery:"mr",target:"next"});
    assert.equal(record.deliveryPolicy.kind,"direct-mr");
    assert.equal(record.deliveryPolicy.stageTarget,"next");
  }
  assert.equal(readFileSync(path,"utf8"),before);
  writeFileSync(path,before+"\n# drift");
  assert.throws(()=>api.status("test"),/конфигурац/);
});

test("Enterprise чередует четыре стратегии без сети",async()=>{
  const {cwd:root}=legacyProject("enterprise");
  const path=join(root,".planstage/config.yaml");
  const {parse,stringify}=await import("yaml");
  const config=parse(readFileSync(path,"utf8"));
  delete config.workflow.requireSuccessfulCI;
  delete config.workflow.requireStageMerge;
  config.planDelivery={allowed:[...allowed,"direct-mr"],epicMerge:["mr","git"]};
  writeFileSync(path,stringify(config));
  const api=(await installed()).createPlanStage({root});
  for(const slug of config.planDelivery.allowed) {
    const [mode,delivery]=slug.split("-");
    const options={...input,slug,delivery,target:"next",epic:undefined};
    if(mode==="epic") Object.assign(options,{epic:"feature/"+slug,epicMerge:"mr"});
    api.create(options);
    assert.equal(api.status(slug).deliveryPolicy.kind,slug);
  }
  assert.equal(api.list().length,4);
});

test("Повтор создания привязан к исходному эпику и байтам индекса",async()=>{
  const {cwd:root}=legacyProject();
  const {spawnSync}=await import("node:child_process");
  const {renameSync}=await import("node:fs");
  const config={planDelivery:{allowed,epicMerge:["git"]}};
  const api=(await installed()).createPlanStage({root,config});
  const preview=api.create({...input,dryRun:true});
  const index=join(root,"docs/plans/active/README.md");
  const before=readFileSync(index);
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    const link=fs.linkSync;
    fs.linkSync=(a,b)=>{link(a,b);if(b.endsWith("-test.md"))process.exit(71)};
    syncBuiltinESMExports();
    const {createPlanStage}=await import("planstage");
    const [config,input]=JSON.parse(process.argv[1]);
    createPlanStage({root:".",config}).create(input);
  `,JSON.stringify([config,input])],{cwd:root,encoding:"utf8"});
  assert.equal(child.status,71,child.stderr);
  const lock=join(root,".git/agent-plan.lock");
  assert.equal(readFileSync(lock,"utf8"),String(child.pid));
  renameSync(lock,lock+".saved");
  assert.throws(()=>api.create({...input,epic:"epic/other"}),/журнал/);
  assert.deepEqual(readFileSync(index),before);
  assert.deepEqual(api.create(input),preview);
});

test("Переносимая схема сохраняет прямую стратегию из CLI и запрещает работу с v1",async()=>{
  const {cwd:root,run,create}=legacyProject("standard");
  const config=join(root,".planstage/config.yaml");
  appendFileSync(config,"planDelivery: {allowed: [direct-commit, direct-mr, direct-pr, direct-manual], epicMerge: []}\n");
  const {createPlanStage}=await installed();
  const api=createPlanStage({root});
  for (const delivery of ["commit","mr","pr","manual"]) {
    const command=create.map(item=>item==="timer"?delivery:item);
    if (delivery!=="commit") command.push("--delivery",delivery);
    const {id,path,strategy}=run(command);
    assert.deepEqual(strategy,{delivery,target:"main"});
    assert.deepEqual(api.model(id).plan.strategy,strategy);
    const record=api.list().find(row=>row.id===id);
    assert.equal(record.schemaVersion,2);
    assert.equal(record.deliveryPolicy.kind,"direct-"+delivery);
    assert.deepEqual(record.strategy,strategy);
    if (delivery!=="manual") continue;
    const file=join(root,path);
    const old=readFileSync(file,"utf8").replace(/schemaVersion: 2[^]*?---/,"schemaVersion: 1\n---");
    writeFileSync(file,old);
    assert.ok(api.doctor().errors.some(e=>e.code==="MIGRATION_REQUIRED" && e.path===path));
    assert.throws(()=>api.locate(id),/migrate-delivery/);
    const refused=await api.write(id,{section:"goal",input:"Правка",revision:"0".repeat(64)});
    assert.equal(refused.status,"UNKNOWN");
    assert.deepEqual(refused.reasons,["REGISTRY_UNAVAILABLE"]);
    assert.equal(readFileSync(file,"utf8"),old);
  }
  writeFileSync(config,readFileSync(config,"utf8").replace(/^version: 2/,"version: 1"));
  assert.throws(()=>createPlanStage({root}),/migrate-delivery/);
});
