import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { installed } from "../helpers/scenario.mjs";
import { project } from "../helpers/packed.mjs";

const allowed=["direct-commit","epic-commit","epic-mr"];
const input={name:"Test",slug:"test",issue:"DEMO-1",delivery:"commit",epic:"epic/solo"};

test("Вложенные имена цели и эпика отклоняются до записи", async () => {
  const {cwd:root}=project();
  const {createPlanStage}=await installed();
  for (const [target,epic] of [["main","main/test"], ["team/main","team"]]) {
    const api=createPlanStage({root,config:{git:{target:"refs/heads/"+target},planDelivery:{allowed,epicMerge:["git"]}}});
    assert.throws(()=>api.create({...input,epic}), /strategy/);
    assert.deepEqual(api.list(),[]);
    assert.ok(api.create({...input,epic:target+"-test",dryRun:true}).strategy);
  }
});

test("Создание выбирает допустимое условие слияния и проверяет редакцию настроек",async()=>{
  const {cwd:root,git}=project();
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

test("Старый профиль отклоняет новые параметры CLI и API",async()=>{
  const {cwd:root,run,create}=project("vinteo-v1");
  const api=(await installed()).createPlanStage({root});
  assert.throws(()=>api.create({...input,base:"main"}));
  run([...create,"--delivery","commit"],2);
  assert.deepEqual(api.list(),[]);
});

test("Повтор создания привязан к исходному эпику и байтам индекса",async()=>{
  const {cwd:root}=project();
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
