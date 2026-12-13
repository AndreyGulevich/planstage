import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { installed,scenario } from "../helpers/scenario.mjs";

const planDelivery={allowed:["direct-commit","epic-commit","epic-mr"],epicMerge:["none","git","mr"]};
const strategy={delivery:"commit",target:"main",epic:"true",epicMerge:"none"};

test("Версии разделены, повреждённые или запрещённые стратегии отклоняются при чтении",async()=>{
  const {root,api:legacy,id,data}=await scenario();
  const {createPlanStage}=await installed();
  const open=extra=>createPlanStage({root,config:{planDelivery,...extra}});
  const api=open();
  const input={id,title:"Test",sections:data};
  const v1=api.render(input);
  assert.equal(v1,legacy.render(input));
  assert.equal(api.parse(v1).plan.schemaVersion,1);
  const v2=api.render({...input,strategy});
  assert.deepEqual(api.parse(v2).plan.strategy,strategy);
  assert.equal(api.parse(v2).plan.schemaVersion,2);
  assert.equal(legacy.parse(v2).plan,null);
  assert.equal(open({schemaVersion:1}).parse(v2).plan,null);
  assert.equal(open({workflow:{requireSuccessfulCI:true}}).parse(v2).plan,null);
  for(const text of [v1.replace("schemaVersion: 1","schemaVersion: 2"),v2.replace("Version: 2","Version: 1"),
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
