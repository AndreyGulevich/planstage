import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { installed,scenario } from "../helpers/scenario.mjs";

const planDelivery={allowed:["direct-commit","epic-commit","epic-mr"],epicMerge:["none","git","mr"]};
const strategy={delivery:"commit",target:"main",epic:"true",epicMerge:"none"};

test("Версии разделены, повреждённые или запрещённые стратегии отклоняются при чтении",async()=>{
  const {root,api:plain,id,data}=await scenario();
  const {createPlanStage}=await installed();
  const open=extra=>createPlanStage({root,config:{planDelivery,...extra}});
  const api=open();
  const input={id,title:"Test",sections:data};
  const direct=api.render(input);
  assert.equal(direct,plain.render(input));
  assert.equal(api.parse(direct).plan.schemaVersion,2);
  assert.deepEqual(api.parse(direct).plan.strategy,{delivery:"commit",target:"main"});
  const old=direct.replace(/schemaVersion: 2[^]*?---/,"schemaVersion: 1\n---");
  assert.equal(api.parse(old).diagnostics[0].code,"MIGRATION_REQUIRED");
  const v2=api.render({...input,strategy});
  assert.deepEqual(api.parse(v2).plan.strategy,strategy);
  assert.equal(api.parse(v2).plan.schemaVersion,2);
  assert.equal(plain.parse(v2).plan,null);
  assert.throws(()=>open({schemaVersion:1}),/schemaVersion/);
  assert.equal(open({workflow:{requireSuccessfulCI:true}}).parse(v2).plan,null);
  for(const text of [direct.replace(/strategy:[^]*?---/,"---"),v2.replace("Version: 2","Version: 1"),
    v2.replace("Version: 2","Version: 3"),v2.replace("strategy:","strategy: null\nother:"),
    v2.replace("strategy:","strategy:\n  extra: true"),v2.replace("strategy:","strategy:\n  target: main"),
    v2.replace("target: main","target: other"),v2.replace(/  epicMerge:.+\n/,""),
    v2.replace("target: main","target: &t main").replace(/  epic:.+/,"  epic: *t")])
    assert.equal(api.parse(text).plan,null,text.slice(0,200));
});

test("Составной план сохраняет байты заголовка v2, BOM, CRLF и ручные правки",async()=>{
  const {root,id,data,file}=await scenario();
  const api=(await installed()).createPlanStage({root,config:{planDelivery}});
  const text="\uFEFF"+api.render({id,title:"Test",sections:data,strategy})
    .replace("strategy:","strategy: # вручную").replaceAll("\n","\r\n");
  writeFileSync(file,text);
  const migrate=to=>api.migrate(id,{to,revision:api.migrate(id,{to,dryRun:true}).revision});
  migrate("directory");
  migrate("single");
  assert.equal(readFileSync(file,"utf8"),text);
  api.write(id,{section:"goal",input:"Сохранить",revision:api.locate(id).revision});
  assert.ok(api.locate(id).text.startsWith(text.split("# Test")[0]));
  assert.deepEqual(api.model(id).plan.strategy,strategy);
});

test("Enterprise v2 требует явный заголовок, включая потомков и SDK",async()=>{
  const {loadSchema,renderPlan,parsePlan}=await import("../../dist/index.js");
  const {assertTemplate,readHeader}=await import("../../dist/core/diagnostics.js");
  const {renderTemplate}=await import("../../dist/schemas/document.js");
  const profile=loadSchema("","enterprise");
  const input={id:"PLAN-20261213-TEST",title:"Test"};
  assert.throws(()=>renderPlan(profile,input));
  const strategy={delivery:"mr",target:"next"};
  const text=renderPlan(profile,{...input,strategy,sections:{stages:"| ST-01 | Task | Нет | 1 | 0 | 1 | - | Pending |"}});
  const template=renderTemplate(profile,"ru");
  assertTemplate(template,profile.id);
  assert.throws(()=>assertTemplate(text,profile.id));
  const sdk=text.replace("kind: exec-plan","kind: guide\nscope: execution-plans");
  for(const valid of [text,sdk,"\uFEFF"+text.replace("strategy:","strategy: # вручную").replaceAll("\n","\r\n")]){
    assert.deepEqual(readHeader(valid).strategy,strategy);
    const {plan}=parsePlan(valid);
    assert.deepEqual(plan.strategy,strategy);
    assert.ok(valid.slice(plan.stages[0].start).startsWith("| ST-01"));
  }
  for(const invalid of [template,text.slice(readHeader(text).offset),text.replace("enterprise","strict"),
    text.replace("schemaVersion: 2","schemaVersion: 1"),text.replace("kind: exec-plan","kind: guide"),
    text.replace("strategy:","other: 1\nstrategy:"),text.replace("strategy:","strategy:\n  epic: work"),
    text.replace("strategy:","strategy:\n  target: next"),text.replace("target: next","target: &t next\n  epic: *t"),
    text.replace("strategy:","strategy:\n  epic: work\n  epicMerge: none")]){
    assert.throws(()=>readHeader(invalid));
    assert.equal(parsePlan(invalid).plan,null);
  }
});

test("Потомок Enterprise связывает профиль, выбранную цель и байты всего наследования",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {createSchema,createPlanStage}=await installed();
  const {join}=await import("node:path");
  const {cwd:root}=legacyProject("enterprise");
  const {path}=createSchema(root,"older","enterprise");
  createSchema(root,"custom","older");
  const config=join(root,".planstage/config.yaml");
  writeFileSync(config,readFileSync(config,"utf8").replace("schema: enterprise","schema: custom"));
  const api=createPlanStage({root});
  const strategy={delivery:"mr",target:"next"};
  const input={id:"PLAN-20261213-TEST",title:"Test",strategy};
  for(const lang of ["ru","en"]){
    const text=api.render(input,lang);
    assert.equal(api.parse(text).plan.schema,"custom");
    assert.equal(api.parse(text.replace("schema: custom","schema: enterprise")).plan,null);
    assert.equal(api.parse(text.replace("target: next","target: other")).plan,null);
  }
  writeFileSync(join(root,path),readFileSync(join(root,path),"utf8")+"\n# comment\n");
  assert.throws(()=>api.render(input),/конфигурац/);
});

test("Два преобразования Enterprise сохраняют ручной текст, заголовок, BOM и CRLF",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {createPlanStage}=await installed();
  const {join}=await import("node:path");
  const {cwd:root}=legacyProject("enterprise");
  const api=createPlanStage({root});
  const {id,path}=api.create({name:"Test",slug:"test",issue:"DEMO-1",delivery:"mr",target:"next"});
  const file=join(root,path);
  const text="\uFEFF"+readFileSync(file,"utf8").replace("strategy:","strategy: # ручной выбор").replaceAll("\n","\r\n")+"Ручной текст\r\n";
  writeFileSync(file,text);
  for(const to of ["directory","single","directory","single"]){
    const {revision}=api.migrate(id,{to,dryRun:true});
    api.migrate(id,{to,revision});
    assert.equal(api.locate(id).text,text);
  }
  assert.equal(readFileSync(file,"utf8"),text);
});

test("В английском плане выбор раздела возвращает строки матрицы Enterprise",async()=>{
  const {renderPlan,loadSchema,selection}=await installed();
  const id="PLAN-20261213-TEST";
  const sections={stages:"| ST-01 | Task | Нет | 1 | 0 | 1 | - | Pending |",
    traceability:"| IM-01 | US-01 | FR-01 | UI-01 | ST-01 | CHECK-01 |"};
  const text=renderPlan(loadSchema("","enterprise"),{id,title:"Test",sections,strategy:{delivery:"mr",target:"next"}},"en");
  const selected=selection(text,"stages",{links:true});
  assert.equal(selected.id,id);
  assert.deepEqual(selected.links,[["IM-01","US-01","FR-01","UI-01","ST-01","CHECK-01"]]);
});
