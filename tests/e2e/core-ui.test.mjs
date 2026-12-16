import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {startUI} from "../../dist/cli/ui.mjs";
import {createPlanStageCore} from "../../dist/index.js";

for(const observedAt of [null,"2026-03-10T12:00:00Z"]) test(
  "Изолированный UI ядра, проверка сеанса, допуск этапа и запрет подмены исполнителя · "+
  (observedAt?"с подтверждением CHECK":"без свидетельства"),async t=>{
  const root=mkdtempSync(join(tmpdir(),"core-ui-"));
  const core=observedAt?{policy:{acceptance:{require:["checks"]}},
    observe:()=>({checks:{status:"READY",observedAt}})}:{};
  const app=await startUI(root,{core});
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true});});
  const {origin,hash,pathname}=new URL(app.url);
  assert.equal(pathname,"/core.html");
  const page=await fetch(app.url);
  assert.match(page.headers.get("content-security-policy"),/script-src 'self'/);
  assert.match(await page.text(),/core.js/);
  const post=(route,data,token,from=origin)=>fetch(origin+"/api/"+route,{method:"POST",
    headers:{origin:from,"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data)});
  assert.equal((await post("core",{})).status,403);
  const {token}=await (await post("session",{key:hash.slice(1)})).json();
  assert.ok(token);
  assert.equal((await post("core",{},token,"http://invalid.example")).status,403);
  assert.equal((await post("create",{},token)).status,404);
  assert.equal((await post("core",{method:"constructor",input:{}},token)).status,400);
  const invoke=async(method,input)=>(await post("core",{method,input},token)).json();
  const targets=await invoke("tools",{tool:"clients",mode:"list"});
  assert.equal(targets.clients.length,8);
  assert.equal((await invoke("tools",{tool:"extensions",mode:"validate"})).status,"READY");
  assert.notEqual((await invoke("tools",{tool:"migrate",mode:"apply",exclusive:true})).status,"READY");
  assert.notEqual((await invoke("tools",{tool:"clients",mode:"constructor"})).status,"READY");
  const id="timer";
  const request={id,action:"create",goal:"Таймер",units:[{id:"A",title:"Первый",kind:"stage"}]};
  assert.equal((await invoke("preview",{...request,actor:{id:"other"}})).status,"BLOCKED");
  for(const input of [request,{id,action:"block",unit:"A",reason:"Зависимость"}]) {
    const {digest,operationId}=await invoke("preview",input);
    assert.equal((await invoke("apply",{...input,digest,operationId})).status,"READY");
  }
  const input={id,action:"status"};
  const result=await invoke("read",input);
  assert.equal(result.next,null);
  assert.equal(result.eligible[0].status,"BLOCKED");
  assert.equal(result.axes.checks.observedAt,observedAt);
  assert.equal(result.axes.verified.observedAt,observedAt);
  assert.equal(result.axes.verified.state,observedAt!==null);
  for(const [name,axis] of Object.entries(result.axes)) {
    if(name!=="checks"&&name!=="verified") assert.equal(axis.observedAt,null,name);
  }
  const direct=await createPlanStageCore({root,...core}).read(input);
  assert.deepEqual(result,JSON.parse(JSON.stringify(direct)));
});
