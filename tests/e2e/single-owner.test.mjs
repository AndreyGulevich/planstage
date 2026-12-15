import test from "node:test";
import assert from "node:assert/strict";
import {appendFileSync,readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {legacyProject} from "../helpers/packed.mjs";
import {createPlanStage,initProject} from "../../dist/index.js";

const project="https://git.example.test/team/owner";
const input={slug:"focus",name:"Фокус",issue:"TEST-1",composition:{strategy:{delivery:"mr",target:"next"}}};
async function connect(root) {
  const options={importDrafts:true};
  const scan=await initProject(root,{...options,dryRun:true});
  assert.equal(scan.registry.status,"READY",JSON.stringify(scan.registry));
  const result=await initProject(root,{...options,revision:scan.revision});
  assert.equal(result.registry.status,"READY");
}
async function fixture() {
  const {cwd:root,git}=legacyProject("enterprise","gitlab");
  git("remote","add","origin",project+".git");
  appendFileSync(join(root,".planstage/config.yaml"),"\ncoordination: {mode: single-owner}\n");
  await connect(root);
  const api=(id,other={})=>createPlanStage({root,provider:{type:"gitlab",project,currentUser:async()=>({id}),...other}});
  return {api,root,git};
}

test("single-owner creation and edits require the GitLab user, never a caller's actor or owner",async()=>{
  const {api,root,git}=await fixture();
  for (const id of [0,null,"42",undefined,-1]) {
    const bad=await api(id).create({...input,actor:"42"});
    assert.equal(bad.status,"UNKNOWN",JSON.stringify(bad));
  }
  assert.equal((await api(42,{project:project+"2"}).create(input)).status,"BLOCKED");
  const spoof=await api(1).create({...input,composition:{...input.composition,ownership:{mode:"single",owner:42}}});
  assert.equal(spoof.status,"BLOCKED");
  const fields=api(42).builder.sections({schema:"enterprise",type:"feature"});
  const draft={...input,sections:{...Object.fromEntries(fields.map(s=>[s.id,"Текст"])),
    stages:"| ST-01 | Этап | Нет | 1 | 0 | 1 | - | Pending |",checks:"| CHECK-01 | ST-01 Проверка | Pending |"}};
  const preview=await api(42).builder.preview(draft);
  assert.equal(preview.status,"READY",JSON.stringify(preview.diagnostics??preview.reasons));
  assert.deepEqual(preview.composition.ownership,{mode:"single",owner:42});
  assert.equal((await api(1).builder.create({...draft,digest:preview.digest})).status,"BLOCKED");
  const created=await api(42).create(input);
  assert.equal(created.status,"READY",JSON.stringify(created));
  assert.deepEqual(api(1).status(created.id).ownership,{mode:"single",owner:42});
  const path=join(root,created.path);
  const before=readFileSync(path,"utf8");
  const edit={revision:created.localRevision,section:"2",input:"Сводка",actor:created.actor};
  assert.equal((await api(1).write(created.id,edit)).status,"BLOCKED");
  assert.equal((await api(null).write(created.id,edit)).status,"UNKNOWN");
  assert.equal(readFileSync(path,"utf8"),before);
  const edited=await api(42).write(created.id,edit);
  assert.equal(edited.status,"READY",JSON.stringify(edited));
  assert.match(readFileSync(path,"utf8"),/Сводка/);
  assert.equal((await api(1).managed.available({plan:created.id})).status,"BLOCKED");
  for (const op of ["claim","handoff","assign","release","publishBasis"])
    assert.equal((await api(42).managed[op]({plan:created.id,stage:"ST-01"})).status,"BLOCKED");
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Plan");
  const clone=root+"-other";
  execFileSync("git",["clone","-q",root,clone]);
  execFileSync("git",["remote","set-url","origin",project+".git"],{cwd:clone});
  await connect(clone);
  assert.deepEqual(createPlanStage({root:clone}).status(created.id).ownership,{mode:"single",owner:42});
});

test("single-owner account change during create leaves no plan",async()=>{
  const {api,root}=await fixture();
  const preview=await api(42).create({...input,dryRun:true});
  let id=42;
  const changed=await api(42,{currentUser:async()=>({id:id++})}).create(input);
  assert.notEqual(changed.status,"READY");
  assert.equal(existsSync(join(root,preview.path)),false);
});
