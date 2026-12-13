import { test } from "node:test";
import assert from "node:assert/strict";
import { installed, scenario } from "../helpers/scenario.mjs";

for(const schema of ["lightweight","standard","strict"]) test(schema+" не ослабляет дополнительные правила",async()=>{
  const {root,api,id,data,save}=await scenario(2,schema);
  data.stages=data.stages.replace("Committed","Pending");
  save();
  const {createPlanStage}=await installed();
  assert.equal((await api.eligibility(id,"ST-01")).status,"READY");
  const locked=createPlanStage({root,config:{workflow:{requirePlanApproval:true}}});
  assert.equal((await locked.eligibility(id,"ST-01")).status,"UNKNOWN");
  assert.equal((await locked.graph(id)).nodes[0].eligibility.status,"UNKNOWN");
});

test("Способ поставки предшественника должен соответствовать профилю",async()=>{
  const {id,api,data,prove,save}=await scenario();
  data.stages=data.stages.replace("Committed","Accepted");
  save();
  const proof={records:[prove()]};
  assert.equal((await api.eligibility(id,"ST-02",proof)).status,"BLOCKED");
});

test("Граф API и CLI согласуют параллельные ветки, историю и общий CHECK",async()=>{
  const {id,file,run,api,data,save,prove}=await scenario(4);
  const {readFileSync,writeFileSync}=await import("node:fs");
  data.stages="| ST-00 | Раздел | Нет | 0 | 0 | 0 | - | Group |\n"+
    data.stages.replace("Этап 03 | ST-02","Этап 03 | ST-01").replace("ST-03 | 1 | 0 | 1 | - | Pending","Нет | 1 | 0 | 1 | - | Retired");
  data.traceability=data.traceability.split("\n").slice(0,3).join("\n").replace("CHECK-03","CHECK-02");
  data.checks=data.checks.split("\n").slice(0,2).join("\n");
  save();
  const text=readFileSync(file,"utf8").replace("P2","P2\n- **Следующий пересмотр:** 2001-01-01");
  writeFileSync(file,text);
  prove();
  const graph=await api.graph(id,"proof.json");
  assert.deepEqual(run(["graph",id,"--file","proof.json"]),JSON.parse(JSON.stringify(graph)));
  assert.equal(graph.review.overdue,true);
  assert.equal(graph.history.retired[0].id,"ST-04");
  assert.equal(graph.edges.filter(e=>e.critical).length,2);
  assert.deepEqual(graph.unverifiedChecks,["CHECK-02"]);
  assert.deepEqual(graph.checks[1].stages,["ST-02","ST-03"]);
  assert.equal(graph.progress.total,3);
  assert.equal(api.locate(id).revision,graph.revision);
  for(const {id,card} of graph.nodes) assert.ok(text.slice(card.start,card.end).includes(id));
  assert.doesNotMatch(JSON.stringify(graph),/private\.log|PRIVATE_LOG/);
});

test("Для коммита Enterprise остаётся необходимым GitLab для MR плана",async()=>{
  const {startPolicy}=await import("../../dist/config/resolve.js");
  const config={version:2,provider:{type:"gitlab"},workflow:{delivery:"commit",requirePlanApproval:true,requirePlanMerge:true}};
  assert.equal(startPolicy(config,false),undefined);
  assert.equal(startPolicy({...config,provider:{type:"local"}},false),"UNSUPPORTED_DELIVERY");
  assert.equal(startPolicy({...config,workflow:{...config.workflow,requireSuccessfulCI:true}},false),"UNSUPPORTED_RULE");
  assert.equal(startPolicy({...config,version:1},true),"UNSUPPORTED_DELIVERY");
});
