import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveConfig, createPlanStage, createSchema } from "../../dist/index.js";
import { emptyProject } from "../helpers/packed.mjs";

const allowed = ["direct-commit", "epic-commit", "epic-mr"];
const planDelivery = { allowed, epicMerge: ["none", "git", "mr"] };
const config = {version:2,schema:"standard", git:{target:"refs/heads/main"}, planDelivery,
  workflow:{delivery:"commit", requireFinalAcceptance:true}, provider:{type:"local"}};
const direct = {delivery:"commit",target:"main"};
const team = {delivery:"mr",target:"main",epic:"epic/team",epicMerge:"mr"};
const solo = {...direct,epic:"epic/solo",epicMerge:"git"};

test("Проект допускает только известные непустые списки без повторов",()=>{
  const {cwd}=emptyProject();
  assert.deepEqual(resolveConfig(cwd,config).planDelivery,planDelivery);
  for(const value of [{},{allowed},...[{allowed:[]},{epicMerge:[]},{allowed:["epic"]},
    {epicMerge:["mr","mr"]},{allowed:[...allowed,allowed[0]]},{unknown:1}].map(entry=>({...planDelivery,...entry}))]) {
    assert.throws(()=>resolveConfig(cwd,{...config,planDelivery:value}),/planDelivery/);
  }
});

test("Настройки этапов изолированы, цель и ограничения нельзя подменить",async()=>{
  const {resolveStrategy,policyFor}=await import("../../dist/config/strategy.js");
  const original=structuredClone(config);
  for(const strategy of [direct,team,solo]) {
    assert.deepEqual(resolveStrategy(config,{},strategy),strategy);
    const effective=policyFor(config,{},{strategy,schemaVersion:2});
    assert.equal(effective.git.target,"refs/heads/"+(strategy.epic??"main"));
    assert.equal(effective.provider.type,strategy===team?"gitlab":"local");
    assert.equal(effective.workflow.requireFinalAcceptance,true);
  }
  assert.deepEqual(config,original);
  assert.deepEqual(resolveStrategy(config,{},{}),direct);
  assert.deepEqual(resolveStrategy({...config,planDelivery:undefined},{},{}),direct);
  for(const input of [{target:"main"},{delivery:"mr"},{...direct,epicMerge:"none"},
    {...direct,target:"other"},{...team,extra:true}, ...["x..y","main","HEAD","refs/heads/x","origin/x",
      "-test","x.lock","x/.b","abc^","a".repeat(40),"b".repeat(64),"",null].map(epic=>({...team,epic}))])
    assert.throws(()=>resolveStrategy(config,{},input),/strategy/);
  for(const patch of [{planDelivery:{allowed:["epic-mr"],epicMerge:["mr"]}},{version:1},{schema:"enterprise"},{schemaVersion:1},
    {workflow:{requireSuccessfulCI:true}},{workflow:{requireStageMerge:true}}])
    assert.throws(()=>resolveStrategy({...config,...patch},{},direct));
  for(const trusted of [{workflow:{delivery:"mr"}},{provider:{type:"local"}},{planDelivery:{epicMerge:["git"]}}])
    assert.throws(()=>resolveStrategy(config,trusted,{...solo,epicMerge:"mr"}));
  assert.throws(()=>resolveStrategy(config,{provider:{type:"local"}},{...team,epicMerge:"none"}));
});

test("Наследование сохраняет запрет старого профиля и обязательный CI",()=>{
  const {cwd:root}=emptyProject();
  createSchema(root,"older","enterprise");
  createSchema(root,"child","older");
  assert.throws(()=>resolveConfig(root,{...config,schema:"child"}),/planDelivery/);
  const {path}=createSchema(root,"custom","strict");
  const open=()=>createPlanStage({root,config:{...config,schema:"custom"}});
  const render=strategy=>open().render({id:"PLAN-20261213-TEST",title:"Test",strategy});
  assert.ok(render(direct));
  writeFileSync(join(root,path),"version: 1\nextends: strict\nsections: {}\nworkflow: {requireSuccessfulCI: true}\n");
  assert.throws(()=>render(direct),/workflow/);
  assert.ok(render(team));
});

const enterprise = {
  schema:"enterprise", version:2, git:{base:"origin/main",target:"refs/heads/main"}, provider:{type:"gitlab"},
  workflow:{requirePlanApproval:true,requirePlanMerge:true,requireFinalAcceptance:true},
  planDelivery:{allowed:["direct-mr",...allowed],epicMerge:["git","mr"]}
};

test("Стратегия Enterprise разделяет MR плана, доказательства этапа и интеграцию",async()=>{
  const {cwd}=emptyProject();
  const {resolveStrategy,policyFor}=await import("../../dist/config/strategy.js");
  const settings=resolveConfig(cwd,enterprise);
  for(const strategy of [direct,team,solo,{delivery:"mr",target:"main"}]) {
    const policy=policyFor(settings,{provider:{type:"gitlab"}},{schemaVersion:2,strategy});
    assert.equal(policy.provider.type,"gitlab");
    assert.equal(policy.workflow.delivery,strategy.delivery);
    assert.equal(policy.git.target,"refs/heads/main");
    assert.equal(policy.deliveryPolicy.stageTarget,strategy.epic??"main");
    assert.equal(policy.deliveryPolicy.kind,(strategy.epic?"epic-":"direct-")+strategy.delivery);
    assert.equal(policy.deliveryPolicy.epicMerge,strategy.epicMerge);
  }
  for(const item of [{delivery:"commit"},{...team,epicMerge:undefined},{...team,epicMerge:"none"},
    {...direct,epic:undefined},{...team,target:"next"},{...direct,other:1}])
    assert.throws(()=>resolveStrategy(settings,{},item),/strategy/);
  assert.throws(()=>policyFor(settings,{},{schemaVersion:1}));
  assert.deepEqual(resolveConfig(cwd,{...config,planDelivery:enterprise.planDelivery}).planDelivery,enterprise.planDelivery);
  assert.throws(()=>resolveStrategy(config,{},{delivery:"mr",target:"main"}));
});

test("Enterprise пересекает разрешения и сохраняет цель из файла даже через overrides",()=>{
  const {cwd}=emptyProject();
  const {path}=createSchema(cwd,"older","enterprise");
  createSchema(cwd,"child","older");
  const project={...enterprise,schema:"child",planDelivery:{allowed:["direct-mr","epic-mr"],epicMerge:["mr"]}};
  writeFileSync(join(cwd,".planstage/config.yaml"),JSON.stringify(project));
  const directOnly={allowed:["direct-mr"],epicMerge:[]};
  assert.deepEqual(resolveConfig(cwd,{planDelivery:enterprise.planDelivery}).planDelivery,project.planDelivery);
  assert.deepEqual(resolveConfig(cwd,{}, {planDelivery:{allowed:["direct-mr"]}}).planDelivery,directOnly);
  for(const patch of [{schema:"strict"},{version:1},{workflow:{delivery:"mr"}},{schemaVersion:1},
    {git:{base:"origin/other",target:"refs/heads/other"}},{planDelivery:{allowed:["direct-commit"]}},
    {planDelivery:{epicMerge:["git"]}}]) assert.throws(()=>resolveConfig(cwd,patch));
  writeFileSync(join(cwd,path),"version: 1\nextends: enterprise\nsections: {}\nworkflow: {requireSuccessfulCI: true}\n");
  writeFileSync(join(cwd,".planstage/config.yaml"),JSON.stringify({...enterprise,schema:"child"}));
  assert.throws(()=>resolveConfig(cwd),/workflow|planDelivery/);
});

test("Конфигурация семейства обязательна и не допускает противоречивых правил",()=>{
  const {cwd}=emptyProject();
  assert.throws(()=>resolveConfig(cwd));
  const strict={...enterprise,planDelivery:{allowed:["direct-mr"],epicMerge:[]}};
  assert.deepEqual(resolveConfig(cwd,strict).planDelivery,strict.planDelivery);
  for(const patch of [{version:1},{provider:{type:"local"}},{workflow:{}},{git:{base:"next",target:"refs/heads/main"}},
    ...["requireStageMerge","requireSuccessfulCI"].map(key=>({workflow:{...enterprise.workflow,[key]:true}})),
    ...[{allowed:[]},{epicMerge:[]},{epicMerge:["none"]},{allowed:["direct-mr"]},{epicMerge:["mr","mr"]},
      {extra:true}].map(fields=>({planDelivery:{...enterprise.planDelivery,...fields}}))])
    assert.throws(()=>resolveConfig(cwd,{...enterprise,...patch}),JSON.stringify(patch));
});

test("Унаследованная политика сужает разрешения до проверки обязательных правил",()=>{
  const {cwd}=emptyProject();
  const {path}=createSchema(cwd,"parent","enterprise");
  const child=createSchema(cwd,"child","parent");
  const settings={...enterprise,schema:"child"};
  const policy=(parent,allowed,epicMerge)=>"version: 1\nextends: "+parent+"\nsections: {}\nplanDelivery: "+
    JSON.stringify({allowed,epicMerge})+"\n";
  writeFileSync(join(cwd,path),policy("enterprise",["direct-mr","epic-mr"],["mr"])+"workflow: {requireSuccessfulCI: true}\n");
  writeFileSync(join(cwd,child.path),policy("parent",["direct-mr","direct-commit"],[]));
  assert.deepEqual(resolveConfig(cwd,settings).planDelivery,{allowed:["direct-mr"],epicMerge:[]});
  for(const [allowed,merges] of [[["direct-commit"],[]],[["epic-mr"],["git"]],[["direct-mr"],["mr"]],[["epic-mr"],["none"]]]){
    writeFileSync(join(cwd,child.path),policy("parent",allowed,merges));
    assert.throws(()=>resolveConfig(cwd,settings),/planDelivery/);
  }
});

test("Доверенные ограничения только сужают неявный набор способов проекта",()=>{
  const {cwd:root}=emptyProject();
  const {planDelivery,...base}=config;
  const open=allowed=>createPlanStage({root,config:base,trusted:{planDelivery:{allowed}}});
  assert.throws(()=>open(["direct-manual"]),/planDelivery/);
  assert.throws(()=>createPlanStage({root,config:base,trusted:{planDelivery:{allowed:["direct-manual"],epicMerge:[]}}}),/planDelivery/);
  const api=open(["direct-commit","direct-manual"]);
  assert.deepEqual(api.planDelivery,{allowed:["direct-commit"],epicMerge:[]});
  assert.throws(()=>api.render({id:"PLAN-20261213-TEST",title:"Test",strategy:{...direct,delivery:"manual"}}));
});

test("Настройки и init отклоняют цель, недопустимую в заголовке плана",async()=>{
  const {cwd:root}=emptyProject();
  const {initProject}=await import("../../dist/index.js");
  for (const branch of ["origin/team","refs/heads/team","HEAD","a".repeat(40)]) {
    await assert.rejects(()=>initProject(root,{branch,dryRun:true}),/ветки/);
    assert.throws(()=>resolveConfig(root,{...config,git:{target:"refs/heads/"+branch}}),/git.target/);
  }
});
