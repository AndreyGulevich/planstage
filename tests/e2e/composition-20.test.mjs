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
  assert.equal(pkg.version,"0.7.1");
  const missingExports=["createPlanStage","localRegistry","transfer","compose","reduce","emptySnapshot"].filter(k=>!pkg[k]);
  assert.deepEqual(missingExports,[]);
  assert.ok(!manifest.files.some(f=>/(^|\/)(tests|\.git|\.planstage)\/|snapshot\.json|agent-plan-create\.json/.test(f.path)));
  const {root,run,create}=setup();
  const old=run(create);
  const oldPath=join(root,old.path);
  const original=readFileSync(oldPath);
  const api=pkg.createPlanStage({root}),m=api.managed;
  await connect(m);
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
