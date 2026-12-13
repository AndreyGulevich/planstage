import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { project } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";

test("Описание первого согласования перенесённого черновика не содержит пустой ссылки",async()=>{
  const {cwd:root,git,run,create}=project("enterprise");
  git("remote","add","origin","https://gitlab.example.test/group/repo");
  const {id,path,revision}=run(create);
  const old=readFileSync(join(root,path),"utf8");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Transition");
  const base=git("rev-parse","HEAD");
  git("update-ref","refs/remotes/origin/next",base);
  const {createPlanStage}=await installed();
  const entry={id,path,scope:"project",revision,sourceRevision:"f".repeat(64),firstApproval:true};
  const api=createPlanStage({root,hooks:{transition:q=>q.base===base?entry:undefined}});
  writeFileSync(join(root,path),fill(old,{draft:true}));
  const options={type:"plan",dryRun:true};
  const result=api.mr(id,options);
  assert.equal(result.errors,undefined);
  assert.match(result.description,/Операция — первое согласование/);
  assert.match(result.description,/MR плана — Ожидается после открытия/);
  assert.doesNotMatch(result.description,/undefined/);
  assert.ok(createPlanStage({root}).mr(id,options).errors.length);
  entry.firstApproval=false;
  assert.ok(api.mr(id,options).errors.length);
});

test("Ошибка заголовка v2 остаётся обязательной даже при такой же ошибке в базе",async()=>{
  const {cwd:root,git,run,create}=project("enterprise");
  const {path}=run(create);
  const old=readFileSync(join(root,path),"utf8");
  const replace=target=>writeFileSync(join(root,path),old.replace("target: next","target: "+target));
  replace("wrong-a");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Invalid target");
  replace("wrong-b");
  const {createPlanStage}=await installed();
  const report=createPlanStage({root}).checkAll({base:"HEAD"});
  assert.ok(report.errors.some(e=>e.code==="INVALID_STRATEGY"));
  assert.ok(!report.legacy.some(e=>e.code==="INVALID_STRATEGY"));
});
