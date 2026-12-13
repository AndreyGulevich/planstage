import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, appendFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { scenario, installed } from "../helpers/scenario.mjs";

test("Две копии отличают подсказки, точные пересечения и пробелы карты",async()=>{
  const {root,api,id,data,save}=await scenario(3);
  data.stages=data.stages.replace("Committed","Pending");
  data.traceability=data.traceability.replace("FR-02","FR-01");
  save();
  const options={agent:"alice",stage:"ST-01",files:["lib/game.ts"]};
  const {assignment}=api.coordinate(id,options);
  const copy=root+"-other";
  cpSync(root,copy,{recursive:true});
  const other=(await installed()).createPlanStage({root:copy});
  const compare=stage=>other.coordinate(id,{...options,agent:"bob",stage,peers:[assignment]});
  assert.ok(compare("ST-01").warnings.some(w=>w.kind==="stage"));
  const {warnings}=compare("ST-02");
  for (const kind of ["dependency","requirement"]) assert.ok(warnings.some(w=>w.kind===kind&&w.confidence==="exact"));
  assert.ok(warnings.some(w=>w.kind==="file"&&w.confidence==="hint"));
  const peer={...assignment,files:[],revision:"0".repeat(64)};
  const result=other.coordinate(id,{...options,peers:[peer]});
  assert.ok(result.warnings.some(w=>w.kind==="revision"));
  assert.deepEqual(result.incompleteFiles,["alice"]);
});

test("Назначение устаревает при изменении HEAD, ветки, цели, конфигурации или Markdown",async()=>{
  const {root,git,api,id,file}=await scenario();
  git("switch","-qc","work");
  const config=join(root,".planstage/config.yaml");
  const change={section:"goal",input:"Заменить"};
  const head=git("rev-parse","HEAD");
  for (const mutate of [
    ()=>git("branch","-m","other"),
    ()=>git("branch","-f","main",head+"~"),
    ()=>git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Next","--allow-empty"),
    ()=>appendFileSync(file,"\nРучной текст"),
    ()=>appendFileSync(config,"\n# другой снимок")
  ]) {
    const {assignment}=api.coordinate(id,{agent:"alice",stage:"ST-02"});
    api.writeAssigned(id,assignment,{...change,dryRun:true});
    mutate();
    const before=readFileSync(file);
    assert.throws(()=>api.writeAssigned(id,assignment,change));
    assert.deepEqual(readFileSync(file),before);
  }
});

test("Ключ правила не зависит от SHA, различает якоря, перенос и удаление",async()=>{
  const {root,api,id,file,data,save,git,sha}=await scenario();
  assert.equal(api.overlaps(id).coverage.status,"unknown");
  const link=(ref,path="rules.md",anchor="pause")=>"https://github.com/team/app/blob/"+ref+"/"+path+"#"+anchor;
  const source=(...args)=>"| FR-01 | [Пауза]("+link(...args)+") |";
  data.requirements=source(sha);
  save();
  git("add","docs");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Rule");
  const next=git("rev-parse","HEAD");
  const another=file.replace("timer.md","other.md");
  assert.notEqual(another,file);
  const peer=(...args)=>writeFileSync(another,readFileSync(file,"utf8").replace(id,id+"-OTHER").replace(link(sha),link(...args)));
  peer(next);
  const match=api.overlaps(id).overlaps[0];
  assert.equal(match.current.key,match.other.key);
  assert.deepEqual([match.current.revision,match.other.revision],[sha,next]);
  assert.deepEqual(match.current.bindings,[{stage:"ST-01",check:"CHECK-01",evidence:[]}]);
  peer(next,"rules.md","stop");
  assert.equal(api.overlaps(id).overlaps.length,0);
  assert.equal(api.overlaps(id).fileHints.length,1);
  data.requirements=source(next,"new.md");
  save();
  const change=api.contracts(id,{from:"HEAD"}).changes[0];
  assert.deepEqual([change.kind,change.before.sources[0].path,change.after.sources[0].path],["changed","rules.md","new.md"]);
  assert.equal(api.overlaps(id).fileHints.length,0);
  data.requirements="| FR-02 | Другая задача |";
  save();
  assert.ok(api.contracts(id,{from:"HEAD"}).changes.some(c=>c.kind==="removed"&&c.requirement==="FR-01"));
});

test("Разные ветки, общее правило и просроченный пересмотр",async()=>{
  const {api,id,data,save,git,file,sha}=await scenario();
  data.stages=data.stages.replace("Committed","Pending").replace("Этап 02 | ST-01","Этап 02 | Нет");
  const rule=" [пауза](https://github.com/team/app/blob/"+sha+"/clock.md#pause)";
  data.requirements=data.requirements.replace("Таймер 01","Таймер 01"+rule);
  save();
  git("switch","-qc","alice");
  const {assignment}=api.coordinate(id,{agent:"alice",stage:"ST-01",files:["one.ts"]});
  git("switch","-qc","bob");
  const compare=file=>api.coordinate(id,{agent:"bob",stage:"ST-02",files:[file],peers:[assignment]});
  assert.deepEqual(compare("two.ts").warnings,[]);
  data.requirements=data.requirements.replace("Таймер 02","Таймер 02"+rule);
  save();
  writeFileSync(file,readFileSync(file,"utf8").replace("P2","P2\n- **Следующий пересмотр:** 2001-01-01"));
  const {warnings}=compare("one.ts");
  assert.ok(warnings.some(w=>w.kind==="file"&&w.confidence==="hint"));
  assert.ok(warnings.some(w=>w.kind==="rule"&&w.confidence==="exact"&&w.value.endsWith("clock.md#pause")));
  assert.ok(warnings.some(w=>w.kind==="overdue"&&w.value==="2001-01-01"));
  assert.equal(assignment.branch,"refs/heads/alice");
});
