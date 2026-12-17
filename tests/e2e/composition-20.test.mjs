import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {sections} from "../helpers/sections.mjs";
import {manifest} from "../helpers/packed.mjs";
import {installed} from "../helpers/scenario.mjs";
import {setup,connect,draft,request,ready} from "../helpers/managed.mjs";

test("Установленный кандидат и инструкции",async()=>{
  const pkg=await installed();
  assert.equal(pkg.version,"0.16.0-alpha.5");
  const missingExports=["createPlanStage","localRegistry","transfer","compose","reduce","emptySnapshot"].filter(k=>!pkg[k]);
  assert.deepEqual(missingExports,[]);
  assert.ok(!manifest.files.some(f=>/(^|\/)(tests|\.git|\.planstage)\/|snapshot\.json|agent-plan-create\.json/.test(f.path)));
  const {root,run,create}=setup();
  const old=run(create);
  const oldPath=join(root,old.path);
  const original=readFileSync(oldPath);
  const api=pkg.createPlanStage({root}),m=api.managed;
  await connect(m,{root});
  const d=await draft(m);
  const {limits,evidence,traceability,...standard}=sections(2);
  const other=await draft(m,{slug:"bug",sections:{...standard,reproduction:"Input",cause:"Origin",regression:"Repeat"},composition:{schema:"standard",type:"bugfix"}});
  assert.equal(api.model(other.plan).plan.type,"bugfix");
  ready(await m.publishBasis(request(d)));
  const input={...d,stage:"ST-01"};
  const first=ready(await m.claim(request(input)));
  let current=ready(await m.handoff(request({...input,to:"bob",assignmentVersion:first.assignmentVersion})));
  for (const [from,to] of [["Pending","In progress"],["In progress","Review"]]) {
    const stages=api.model(d.plan).plan.sections.stages;
    current=ready(await m.write(request({...input,actor:"bob",revision:current.localRevision,
      assignmentVersion:current.assignmentVersion,section:"stages",input:stages.replace(from,to)})));
  }
  ready(await m.release(request({...input,actor:"bob",assignmentVersion:current.assignmentVersion})));
  const migration=request({plan:old.id,revision:api.locate(old.id).revision,composition:{type:"feature"}});
  const preview=ready(await m.previewComposition(migration));
  ready(await m.applyComposition({...migration,digest:preview.digest}));
  assert.equal(api.locate(old.id).schemaVersion,3);
  writeFileSync(oldPath,original);
  assert.notEqual((await m.write(request({...migration,operationId:"downgrade",section:"goal",input:"x"}))).status,"READY");
  assert.deepEqual(readFileSync(oldPath),original);
});

test("MCP возвращает этап и продолжает чтение после ошибки next",()=>{
  const examples=join(import.meta.dirname,"../../examples");
  const requests=readFileSync(join(examples,"README.md"),"utf8").split("\n")
    .filter(line=>line.startsWith('{"jsonrpc"')).map(line=>JSON.parse(line));
  const next=requests.at(-1);
  const missing=structuredClone(next);
  missing.id=4;
  missing.params.arguments.id="PLAN-20261213-MISSING";
  requests.push(missing,{...next,id:5});
  const result=spawnSync(process.execPath,[join(examples,"mcp/read.mjs")],{
    cwd:join(examples,"demo"),encoding:"utf8",timeout:10000,
    input:requests.map(req=>JSON.stringify(req)).join("\n")+"\n",
  });
  const replies=result.stdout.trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(replies[2].result.structuredContent.next,"ST-01");
  assert.equal(result.status,0,result.stderr);
  assert.equal(replies[3].result.isError,true);
  assert.equal(replies[4].id,5);
  assert.equal(JSON.parse(replies[4].result.content[0].text).next,"ST-01");
});

test("Команды установленного навыка выбирают и назначают этап v4",async()=>{
  const {root,run,m}=setup();
  run(["agent","install","--agents","codex"]);
  const skill=readFileSync(join(root,".agents/skills/planstage-implement/SKILL.md"),"utf8");
  await connect(m);
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const args={ID:d.plan};
  function execute(command) {
    const line=skill.split("\n").find(s=>s.startsWith("planstage "+command+" ") && !s.includes("--actor") && !s.includes("--operation-id"));
    assert.ok(line,command);
    return ready(run(line.split(" ").slice(1).filter(s=>s!=="--json").map(s=>args[s]??s)));
  }
  const choice=execute("next");
  assert.equal(choice.next,"ST-01");
  Object.assign(args,{ST:choice.next,REV:choice.revision,DIGEST:choice.eligibilityDigest});
  assert.equal(execute("context").stage,choice.next);
  assert.equal(execute("claim").assignmentVersion,1);
  assert.match(choice.actor,/^wt-[0-9a-f]{24}$/);
  assert.equal(run(["assignments",d.plan]).assignments[0].actor,choice.actor);
});
