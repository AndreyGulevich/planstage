import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { scenario } from "../helpers/scenario.mjs";

test("Один статус и указатель, возврат из verifying, открытый критерий и отмена",async()=>{
  const {root,api,id,file,path,data,save}=await scenario();
  const original=readFileSync(file);
  assert.equal(api.model(id).plan.links.length,2);
  assert.deepEqual(readFileSync(file),original);
  const move=action=>api.transition(id,action,{reason:"Тест",revision:api.locate(id).revision,...(action==="verify"&&{to:"verifying"})});
  move("verify");
  assert.notEqual((await api.acceptance(id,{})).status,"READY");
  move("resume");
  assert.equal(api.locate(id).path,path);
  data.checks=data.checks.replace("Passed","Pending");
  save();
  assert.ok((await api.acceptance(id,{})).openChecks.includes("CHECK-01"));
  move("cancel");
  assert.equal(api.locate(id).status,"cancelled");
  assert.throws(()=>move("resume"));
  const fileName=path.split("/").at(-1);
  const indexes=["active","verifying","cancelled"].map(state=>readFileSync(join(root,"docs/plans",state,"README.md"),"utf8"));
  assert.deepEqual(indexes.map(i=>i.split("]("+fileName+")").length-1),[0,0,1]);
});

test("Компактная карточка без ST остаётся без вымышленных этапов",async()=>{
  const {api,file,id}=await scenario(1,"lightweight");
  const text=api.render({id,title:"Раунд",sections:{goal:"Пауза",scope:"Меню",checks:"- [ ] CHECK-01 Таймер"}});
  writeFileSync(file,text);
  const result=api.model(id);
  assert.deepEqual(result.plan.stages,[]);
  assert.ok(result.diagnostics.some(d=>d.entityId==="stages"));
  assert.equal((await api.verifiedNext(id)).status,"UNKNOWN");
  assert.equal(readFileSync(file,"utf8"),text);
});

test("Синтетический пилот от первой поставки до проверки с открытым критерием и закрытия",async()=>{
  const {root,api,id,file,path,record,git}=await scenario();
  const next=await api.verifiedNext(id,"proof.json");
  assert.equal(next.next,"ST-02");
  const context=await api.verifiedContext(id,next.next,{...next,evidence:"proof.json"});
  assert.equal(context.status,"READY");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Second","--allow-empty");
  const sha=git("rev-parse","HEAD");
  writeFileSync(file,readFileSync(file,"utf8").replace("- | Pending",sha+" | Committed"));
  const moved=api.transition(id,"verify",{to:"verifying",reason:"Прогон",revision:api.locate(id).revision});
  const proof=revision=>({records:[{...record,revision},
    {...record,revision,input:sha,stage:"ST-02",check:"CHECK-02"}]});
  const options=revision=>({revision,reason:"Принято",evidence:proof(revision),dryRun:true});
  const blocked=await api.complete(id,options(moved.revision));
  assert.equal(blocked.status,"BLOCKED");
  assert.deepEqual(blocked.acceptance.openChecks,["CHECK-02"]);
  const checks=api.model(id).plan.sections.checks.replace("Pending","Passed");
  const {revision}=api.write(id,{revision:moved.revision,section:"checks",input:checks});
  const preview=await api.complete(id,options(revision));
  assert.equal(preview.status,"READY");
  await api.complete(id,{...options(revision),dryRun:false,previewDigest:preview.previewDigest});
  assert.equal(api.receipt(id).receipt.sourceRevision,revision);
  assert.deepEqual(api.doctor().errors,[]);
  assert.equal(api.list({status:"completed"}).length,1);
  assert.equal(api.locate(id).path,path.replace("/active/","/completed/"));
});

test("Локальная game-feature наследует standard и сохраняет оба языка",async()=>{
  const {root,run,id,data}=await scenario(2,"standard");
  const {installed}=await import("../helpers/scenario.mjs");
  const schema="game-feature";
  run(["schema","create",schema,"--extends","standard"]);
  assert.ok(run(["schema","list"]).schemas.includes(schema));
  const file=".planstage/schemas/game-feature/schema.yaml";
  const set=text=>writeFileSync(join(root,file),"version: 1\n"+text);
  set(`extends: standard
sections:
  mechanics: {required: true, ru: Механика, en: Mechanics}
  story: {required: true, ru: Сюжет, en: Story}
`);
  const profile=run(["schema","validate",schema]);
  for (const language of ["en","ru"]) {
    const config=run(["config","--schema",schema,"--language",language]);
    assert.equal(config.project.language,language);
    const api=(await installed()).createPlanStage({root,config});
    assert.deepEqual(api.profile,profile);
    const render=extra=>api.render({id,title:"Test",sections:{...data,...extra}});
    assert.ok(api.parse(render({})).diagnostics.some(d=>d.entityId==="story"));
    const text=render({mechanics:"Ход",story:"Письмо"});
    for(const section of profile.sections) assert.ok(text.includes(section[language]+" {#"+section.id+"}"));
    const {plan,diagnostics}=api.parse(text);
    assert.deepEqual(diagnostics,[]);
    assert.equal(plan.sections.story,"Письмо");
    assert.equal(plan.sections.mechanics,"Ход");
  }
  for(const [text,field] of [
    ["extends: game-feature\nsections: {}","extends"],
    ["extends: standard\nsections: {goal: {extra: true}}","sections.goal.extra"],
    ["extends: standard\nsections: {goal: {required: false}}","sections.goal.required"],
    ["extends: standard\nsections: {}\nworkflow: {requireSuccessfulCI: false}","workflow.requireSuccessfulCI"]
  ]) {
    set(text);
    const error=run(["schema","validate",schema],2).errors[0];
    assert.deepEqual([error.file,error.field],[file,field]);
  }
});
