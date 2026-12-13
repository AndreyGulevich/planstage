import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveConfig, createPlanStage, createSchema } from "../../dist/index.js";
import { emptyProject } from "../helpers/packed.mjs";

const allowed = ["direct-commit", "epic-commit", "epic-mr"];
const planDelivery = { allowed, epicMerge: ["none", "git", "mr"] };
const config = {schema:"standard", git:{target:"refs/heads/main"}, planDelivery,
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
  for(const input of [{},{target:"main"},{delivery:"mr"},{...direct,epicMerge:"none"},
    {...direct,target:"other"},{...team,extra:true}, ...["x..y","main","HEAD","refs/heads/x","origin/x",
      "-test","x.lock","x/.b","abc^","a".repeat(40),"b".repeat(64),"",null].map(epic=>({...team,epic}))])
    assert.throws(()=>resolveStrategy(config,{},input),/strategy/);
  for(const patch of [{planDelivery:undefined},{schema:"vinteo-v1"},{schemaVersion:1},
    {workflow:{requireSuccessfulCI:true}},{workflow:{requireStageMerge:true}},{workflow:{requirePlanApproval:true}}])
    assert.throws(()=>resolveStrategy({...config,...patch},{},direct));
  for(const trusted of [{workflow:{delivery:"mr"}},{provider:{type:"local"}},{planDelivery:{epicMerge:["git"]}}])
    assert.throws(()=>resolveStrategy(config,trusted,{...solo,epicMerge:"mr"}));
  assert.throws(()=>resolveStrategy(config,{provider:{type:"local"}},{...team,epicMerge:"none"}));
});

test("Наследование сохраняет запрет старого профиля и обязательный CI",()=>{
  const {cwd:root}=emptyProject();
  createSchema(root,"older","vinteo-v1");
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
