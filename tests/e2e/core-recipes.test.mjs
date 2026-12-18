import {planningStatus} from "../../dist/kernel/planning/preparation.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {realpathSync,cpSync,existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {installed,hash} from "../helpers/scenario.mjs";
import {parse} from "yaml";
import {bin,emptyProject} from "../helpers/packed.mjs";
import {call,ready,snapshot} from "../helpers/core-public.mjs";
import {codeBlocks} from "../helpers/doc-examples.mjs";

const id="add-catalog",unit="T-01";
async function fixture(name) {
  const {cwd,run}=emptyProject(),root=realpathSync(cwd);
  cpSync("examples/core/"+name,root,{recursive:true});
  const file=path=>join(root,path);
  const text=path=>readFileSync(file(path),"utf8");
  const input={action:"attach",...JSON.parse(text("attach.json"))};
  const pkg=await installed();
  const value=()=>existsSync(file("catalog.json"))?text("catalog.json"):"[]";
  const passes=()=>JSON.parse(value()).includes("Чай");
  const api=pkg.createPlanStageCore({root,actor:{id:"alice",session:"s",workspace:"one"},
    archiveFacts:{required:true},
    observe:()=>({finishFacts:{criteria:{[unit]:passes()}},outcomeFacts:{result:hash(value())}}),
    publication:{authorize:(_,route)=>route.mode==="local",assess:()=>({result:hash(value())})}});
  return {api,input,run,root,file,text};
}

for (const [name,path] of [["spec-driven","tasks.md"],["worklist","work/api.md"],["planstage","stages/T-01/tasks.md"]])
  test("P01 P03 P11 P44. Практикум "+name+" от обычного change до протокола",async()=>{
    const {api,input,run,root,text,file}=await fixture(name);
    const task="openspec/changes/"+id+"/"+path;
    const original=text(task),config=text("openspec/config.yaml");
    if(name!=="spec-driven") {
      const prefix="openspec/schemas/"+name+"/";
      const {artifacts,apply}=parse(text(prefix+"schema.yaml"));
      const tracked=artifacts.find(row=>row.id===(name==="worklist"?"worklist":"tasks"));
      assert.equal(tracked.generates,apply.tracks);
      if(name==="planstage") {
        assert.deepEqual(apply.requires,["proposal","specs","design","stages","tasks"]);
        assert.deepEqual(artifacts.map(row=>row.requires),[[],["proposal"],["proposal"],["specs","design"],["stages"]]);
      }
      for(const row of artifacts) assert.ok(text(prefix+"templates/"+row.template).trim());
    }
    const before=snapshot(root);
    const compare=async()=>{
      const result=ready(await api.read({action:"status",id}));
      const cli=run(["core","status"],0,JSON.stringify({id}));
      assert.deepEqual(cli,JSON.parse(JSON.stringify(result)));
      assert.equal(result.binding.schema,name);
      return result;
    };
    assert.deepEqual((await compare()).nextActions,["attach"]);
    const preview=ready(await api.preview(input));
    assert.deepEqual(snapshot(root),before);
    assert.ok(preview.diff.some(row=>row.path==="stages.yaml"));
    const {stamp}=ready(await api.apply({...input,operationId:preview.operationId,digest:preview.digest}));
    const status=await compare();
    assert.equal(status.plan.status,"draft");
    assert.equal(status.plan.version,6);
    assert.ok(Object.values(status.effective.sources).includes("saved"));
    assert.deepEqual(status.nextActions,["continue","activate"]);
    assert.equal(text(task),original.replace("Добавить","T-01 Добавить"));
    const {stamp:expected}=await call(api,{action:"activate",id,expected:stamp});
    const {choice}=ready(await api.read({action:"next",id}));
    assert.equal(choice.id,unit);
    const step={id,unit,expected};
    const begin=await call(api,{...step,action:"begin"});
    assert.equal(begin.canEdit,true);
    const finish={...step,action:"finish",expected:begin.stamp};
    assert.equal((await api.preview(finish)).status,"BLOCKED");
    writeFileSync(file("catalog.json"),'["Чай"]');
    const done=await call(api,finish);
    assert.equal(text(task),original.replace("Добавить","T-01 Добавить").replace("[ ]","[x]"));
    assert.equal(text("openspec/config.yaml"),config);
    if(name!=="spec-driven") assert.equal(existsSync(file("openspec/changes/"+id+"/tasks.md")),false);
    if(name!=="planstage") assert.equal(existsSync(file("openspec/schemas/planstage")),false);
    const closed=await call(api,{id,action:"complete",expected:done.stamp});
    assert.deepEqual(ready(await api.read({id,action:"receipt",generation:1})).receipt,closed.receipt);
    assert.equal(existsSync(file("openspec/changes/"+id)),false);
    assert.equal(text("openspec/config.yaml"),config);
  });

test("P29. Проверка примера различает отказ, актуальный отчёт и смену входа",async()=>{
  const {root,input,file}=await fixture("spec-driven");
  const {catalogChecks}=await import("../../examples/core/checks.mjs");
  const pkg=await installed();
  const open=(observations=[])=>pkg.createPlanStageCore({
    root,actor:{id:"alice",session:"s",workspace:"one"},archiveFacts:{required:true},
    ...catalogChecks(root),evidence:observations,finishFacts:{criteria:{[unit]:true},observations}
  });
  const api=open();
  input.graph.checks=JSON.parse(codeBlocks("examples/core/README.md","json")[0]);
  assert.deepEqual(input.graph.checks,[{id:"C-01",unit,type:"contract",required:true}]);
  const draft=await call(api,input);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  const begin=await call(api,{action:"begin",id,unit,expected});
  assert.equal(begin.canEdit,true);
  const verify={action:"verify",id,expected:begin.stamp,mode:"final"};
  const finish={action:"finish",id,unit,expected:begin.stamp};
  const save=text=>writeFileSync(file("catalog.json"),text);
  save('["Кофе"]');
  assert.notEqual((await api.preview(finish)).status,"READY");
  const {operationId,digest}=ready(await api.preview(verify));
  const failed=await api.apply({...verify,operationId,digest});
  assert.equal(failed.status,"BLOCKED");
  assert.equal(failed.observations.length,1);
  assert.notEqual((await open(failed.observations).preview(finish)).status,"READY");
  save('["Чай"]');
  const {observations}=await call(api,verify);
  assert.equal(observations.length,1);
  const confirmed=open(observations);
  ready(await confirmed.preview(finish));
  save('["Чай","Кофе"]');
  assert.notEqual((await confirmed.preview(finish)).status,"READY");
  const repeated=await call(api,verify);
  await call(open(repeated.observations),finish);
});

test("P03. Разные маски исключают подключение при совпадающем наборе файлов",async()=>{
  const {api,input,root,file,text}=await fixture("worklist");
  const path="openspec/schemas/worklist/schema.yaml";
  writeFileSync(file(path),text(path).replace("tracks: work/*.md","tracks: work/api.md"));
  const before=snapshot(root);
  assert.notEqual((await api.preview(input)).status,"READY");
  assert.deepEqual(snapshot(root),before);
});

test("Команды практикума и установленного навыка читают и подключают обычный change",async()=>{
  for(const path of ["examples/core/README.md",join(bin,"../../skills/planstage/SKILL.md")]) {
    const {run,api,input}=await fixture("spec-driven");
    const steps=codeBlocks(path,"sh").flatMap(block=>block.split("\n"))
      .filter(line=>line.startsWith("planstage core "));
    assert.deepEqual(steps,["planstage core list --json","planstage core status --json < selection.json",
      "planstage core attach --preview --json < attach.json"]);
    const read=line=>{
      const [cmd,name]=line.split(" < ");
      assert.ok(!name||["selection.json","attach.json"].includes(name));
      return run(cmd.split(" ").slice(1,-1),0,name?readFileSync("examples/core/spec-driven/"+name,"utf8"):"");
    };
    assert.deepEqual(read(steps[0]).changes,[{id,managed:false}]);
    assert.deepEqual(read(steps[1]).nextActions,["attach"]);
    const view=ready(read(steps[2]));
    assert.deepEqual(view.diff,ready(await api.preview(input)).diff);
    const {action,...body}=input;
    const result=run(["core",action,"--apply"],0,JSON.stringify({...body,digest:view.digest,operationId:view.operationId}));
    assert.deepEqual(result.stamp,read(steps[1]).stamp);
  }
});

// Исторический чистый расчёт. Никаких записей, импорта или запуска старых планов в Core.
test("Снимок v5 · сохранена проверка 80 сочетаний схем, типов и процессов",()=>{
  const seed=JSON.parse(readFileSync("tests/fixtures/core-v5-preparation.json","utf8"));
  const sources=seed.documents;
  const standard = ["scope", "architecture", "risks", "requirements"];
  const schemas = {
    lightweight: [], standard, strict: [...standard, "traceability", "evidence", "limits"],
    enterprise: "passport summary risks impacts scenarios screens requirements quality analysis architecture files errors safety testing details traceability release questions decisions acceptance results".split(" ")
  };
  const types = { feature: [], bugfix: ["reproduction"], migration: ["rollback"],
    refactoring: ["invariants"], research: ["questions"] };
  const workflows = { quick: [], guided: ["research", "questions"], "spec-driven": ["proposal", "requirements", "design"],
    superpowers: ["research", "options", "design", "implementation"] };

  for (const [schema, base] of Object.entries(schemas))
    for (const [type, extra] of Object.entries(types))
      for (const [workflow, steps] of Object.entries(workflows)) {
        const documents = Object.fromEntries([...base, ...extra, ...steps].map(id => [id, sources[id]]));
        const plan = { ...seed, project: "matrix", generation: 1, version: 5, schema, type, workflow, documents,
          checks: schema === "enterprise" ? seed.checks : [] };
        const status = planningStatus({ plan });
        if (workflow !== "superpowers") ready(status);
        else {
          assert.equal(status.status,"BLOCKED");
          assert.ok(status.reasons.some(r=>r.code==="PLANNING_APPROVAL"));
          const revision = status.nodes.find(n => n.id === "design").revision;
          ready(planningStatus({ plan, facts: { approvals: { design: { revision, approved: true } } } }));
        }
      }
});
