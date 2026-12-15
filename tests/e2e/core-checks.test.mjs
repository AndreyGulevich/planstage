import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkTypes,planChecks,runChecks,analyze,verifyImplementation} from "../../dist/kernel/checks.mjs";
import {createExtensions,events,kinds} from "../../dist/kernel/extensions.mjs";

test("16 видов CHECK. Просмотр и отказ не запускают команды, пустая выборка не даёт зачёт",async()=>{
  let runs=0;
  assert.equal(checkTypes.length,16);
  for(const type of checkTypes) {
    const input={checks:[{id:"A",type,command:"forbidden"}],inputs:{revision:"v1"},mode:"full"};
    assert.equal(planChecks(input).selected.length,1);
    assert.equal((await runChecks(input)).status,"UNKNOWN");
    const runners={A:{version:"1",run(){runs++;return {passed:true,observed:"ok",selected:1,executed:1}}}};
    assert.equal((await runChecks({...input,mode:"plan",runners})).status,"READY");
    const before=runs;
    assert.equal((await runChecks({...input,runners})).status,"READY",type);
    assert.equal(runs,before+1);
    runners.A.run=()=>({passed:true,observed:"",selected:0,executed:0});
    assert.notEqual((await runChecks({...input,runners})).status,"READY");
  }
});
test("Повтор CHECK учитывает байты и окружение. Неполный анализ не даёт строгого допуска",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"code.ts"),"x");
  let runs=0;
  const input={root,checks:[{id:"A",type:"lint",files:["code.ts"]}],inputs:{runtime:"test"},
    runners:{A:{version:"1",run(){runs++;return {passed:true,observed:"green"}}}}};
  const first=await runChecks(input);
  const retry=await runChecks({...input,prior:first.results});
  assert.equal(runs,1);
  assert.equal(retry.results[0].reused,true);
  writeFileSync(join(root,"code.ts"),"y");
  await runChecks({...input,prior:first.results});
  await runChecks({...input,prior:first.results,inputs:{runtime:"different"}});
  assert.equal(runs,3);
  assert.equal(planChecks({...input,policy:"strict",analysis:{complete:false}}).status,"UNKNOWN");
  assert.equal(verifyImplementation([]).status,"UNKNOWN");
});
test("Анализатор следует обратным зависимостям и старому имени при переносе",async()=>{
  const result=await analyze({paths:["src/x.ts"],renames:[["old/name","src/x.ts"]],dependencies:{"app.ts":["src/x.ts"]},
    rules:[{glob:"old/*",checks:["OLD"]},{glob:"app.ts",checks:["APP"]}],analyzers:["paths","dependencies"]});
  assert.deepEqual(result.checks.sort(),["APP","OLD"]);
});
test("Расширения. Доверенная регистрация всех видов, отсутствие побочных эффектов и повтор событий",async()=>{
  let runs=0;
  assert.equal(kinds.length,18);
  assert.equal(events.length,13);
  const modules=kinds.map((kind,i)=>({kind,id:"plugin"+i,version:"1.0",apiVersion:1,capabilities:["inspect"],permissions:[],
    invoke:async()=>({status:"READY",value:kind})}));
  const extensions=createExtensions({modules});
  assert.equal(extensions.list().length,18);
  for(const mod of modules) assert.equal((await extensions.invoke(mod.id,"inspect",{})).value,mod.kind);
  assert.throws(()=>createExtensions({modules:[modules[0],modules[0]]}));
  assert.throws(()=>createExtensions({modules:[{...modules[0],permissions:["exec"]}]}));
  const module={...modules[0],capabilities:events,invoke:async()=>{runs++;return {status:"READY"}}};
  const engine=createExtensions({modules:[module],hooks:events.map(event=>({id:event,event,module:module.id,mode:"auto"}))});
  for(const event of events) {
    const context={project:"p",operationId:"one",actor:{id:"a"}};
    assert.equal((await engine.dispatch(event,context,true)).status,"READY");
    assert.equal((await engine.dispatch(event,context)).status,"READY");
    assert.equal((await engine.dispatch(event,context)).status,"READY");
  }
  assert.equal(runs,13);
});
