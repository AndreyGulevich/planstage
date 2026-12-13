import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { project } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";

for(const guide of ["docs/plan-delivery.md","docs/plan-delivery.ru.md"]) test("Примеры create из "+guide,async()=>{
  const text=readFileSync(guide,"utf8");
  for (const [,url] of text.matchAll(/\]\(([^)#]+)\)/g))
    if(!/^https?:/.test(url)) assert.ok(existsSync(resolve(dirname(guide),url)),url);
  const {cwd,run}=project();
  const path=join(cwd,".planstage/config.yaml");
  const config=readFileSync(path,"utf8")+text.match(/```yaml\n(planDelivery:[\s\S]*?)```/)[1];
  writeFileSync(path,config);
  const api=(await installed()).createPlanStage({root:cwd});
  const commands=text.match(/^planstage create .*$/gm);
  const expected=[
    {delivery:"commit",target:"main"},
    {delivery:"mr",target:"main",epic:"epic/team",epicMerge:"mr"},
    {delivery:"commit",target:"main",epic:"epic/solo",epicMerge:"git"}
  ];
  assert.equal(commands.length,3);
  assert.match(run(["create","--help"]).help,/--epic-merge/);
  for (const [i,line] of commands.entries()) {
    const args=line.slice(10).split(" ");
    assert.deepEqual(run([...args,"--dry-run"]).strategy,expected[i]);
    const plan=run(args);
    assert.deepEqual(plan.strategy,expected[i]);
    assert.deepEqual(api.model(plan.id).plan.strategy,expected[i]);
    assert.equal(api.model(plan.id).plan.schemaVersion,2);
  }
  assert.equal(readFileSync(path,"utf8"),config);
  assert.equal(api.list().length,3);
});

test("Доверенная проверка замечает новый, удалённый или переопределённый план",async()=>{
  const {checkStrategies}=await import("../../examples/delivery/check-strategy.mjs");
  const {cwd,run,create}=project("lightweight");
  const config=join(cwd,".planstage/config.yaml");
  writeFileSync(config,readFileSync(config,"utf8")+"planDelivery:\n  allowed: [epic-commit]\n  epicMerge: [git, none]\n");
  const {id,path,strategy}=run([...create,"--delivery","commit","--epic","epic/solo","--epic-merge","git"]);
  const approved={[id]:{schemaVersion:2,strategy}};
  assert.throws(()=>checkStrategies(cwd,{}));
  checkStrategies(cwd,approved);
  assert.throws(()=>checkStrategies(cwd,{...approved,"PLAN-20261213-MISSING":approved[id]}));
  const file=join(cwd,path);
  writeFileSync(file,readFileSync(file,"utf8").replace("epicMerge: git","epicMerge: none"));
  assert.throws(()=>checkStrategies(cwd,approved));
});

test("Команды руководства сочетают MR в main с тремя стратегиями v2", async () => {
  const guide = readFileSync("docs/reviewed-plan.ru.md","utf8");
  const {cwd,git,run} = project("standard","gitlab");
  git("update-ref","refs/remotes/origin/main","main");
  const file = join(cwd,".planstage/config.yaml");
  const options = readFileSync("docs/plan-delivery.ru.md","utf8");
  const config = readFileSync(file,"utf8") + options.match(/```yaml\n(planDelivery:[\s\S]*?)```/)[1];
  writeFileSync(file,config);
  const api = (await installed()).createPlanStage({root:cwd});
  const create = guide.match(/^planstage (create .*?) --json$/m)[1].split(" ");
  const {id,path} = run(create);
  assert.ok(existsSync(join(cwd,dirname(path),"README.md")));
  assert.ok(guide.includes('git add -- "$PLAN_PATH" '+dirname(path)+'/README.md'));
  const {plan} = api.model(id);
  assert.equal(plan.schemaVersion,1);
  assert.equal(plan.strategy,undefined);
  for (const command of options.match(/^planstage create .*$/gm))
    assert.ok(run(command.slice(10).split(" ")).strategy);
  assert.equal(api.list().length,4);
  assert.equal(readFileSync(file,"utf8"),config);
  assert.throws(()=>api.create({name:"Bad",slug:"bad",issue:"DEMO",delivery:"mr",target:"main"}));
});
