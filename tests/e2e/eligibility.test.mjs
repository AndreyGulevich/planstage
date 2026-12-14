import { test } from "node:test";
import assert from "node:assert/strict";
import { installed, scenario } from "../helpers/scenario.mjs";

test("Ромб сохраняет один путь к неподтверждённому предку", async () => {
  const { evaluateEligibility } = await installed();
  assert.equal(typeof evaluateEligibility,"function");
  const vertex = (id, dependencies = [], status = "Committed") => ({id, dependencies, status});
  const stages = [vertex("D",["B","C"],"Pending"),vertex("C",["A"]),vertex("A"),vertex("B",["A"])];
  const plan = {id:"P",status:"active",strategy:{delivery:"commit",target:"main"},stages};
  const report = {id:"P",revision:"r",steps:stages.map(({id})=>({id,status:id==="A"?"UNKNOWN":"READY"}))};
  const result = () => evaluateEligibility(plan,"r",report);
  const d = result().get("D");
  assert.equal(d.status,"UNKNOWN");
  assert.deepEqual(d.reasons.map(r=>r.path),[["D","B","A"]]);
  assert.deepEqual(new Set(d.dependencies),new Set(["A","B","C"]));
  report.steps[2].status="READY";
  assert.equal(result().get("D").status,"READY");
  plan.strategy.delivery="manual";
  assert.equal(result().get("D").status,"BLOCKED");
  plan.strategy.delivery="commit";
  stages[0].status="In progress";
  assert.equal(result().get("D").action,"continue");
  report.revision="old";
  assert.equal(result().get("D").status,"UNKNOWN");
  report.revision="r";
  for (const status of ["blocked","verifying","completed","cancelled"]) {
    plan.status=status;
    assert.equal(result().get("D").status,"BLOCKED");
  }
  for(const graph of [[vertex("A",["Z"])],[vertex("A",["A"])],[vertex("A"),vertex("A")],
      [vertex("A",["B"]),vertex("B",[],"Group")],[vertex("A",["B"]),vertex("B",[],"Retired")]]) {
    plan.stages=graph;
    assert.throws(result);
  }
});

test("Не требуется собственная поставка, подтверждения предшественника достаточно",async()=>{
  const {api,id,record}=await scenario(3);
  assert.equal((await api.eligibility(id,"ST-02")).status,"BLOCKED");
  const proof={records:[record]};
  assert.equal((await api.eligibility(id,"ST-02",proof)).status,"READY");
  assert.equal((await api.eligibility(id,"ST-03",proof)).status,"BLOCKED");
  const graph=await api.graph(id,proof);
  assert.equal(graph.nodes[1].eligibility.status,"READY");
  assert.equal(graph.nodes[1].delivery,"BLOCKED");
  assert.equal((await api.next(id)).next,null);
});
