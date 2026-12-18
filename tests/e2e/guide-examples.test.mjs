import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {Script} from "node:vm";
import {parse} from "yaml";
import {temp} from "../helpers/packed.mjs";
import {codeBlocks} from "../helpers/doc-examples.mjs";
import {catalog,ready,call} from "../helpers/core-public.mjs";

const blocks=(page,language)=>codeBlocks(join(temp,"node_modules/planstage",page+".md"),language);
const attach=()=>({...JSON.parse(blocks("README.ru","json")[0]),action:"attach"});

test("Правка из руководства сохраняет документы и не перезаписывает параллельное изменение",async t=>{
  const [example]=blocks("guide/continuation","js");
  const script=new Script(example.replace("export function ","function ")+"\nJSON.stringify(reviseSearch(JSON.parse(snapshot)))");
  const request=snapshot=>JSON.parse(script.runInNewContext({snapshot:JSON.stringify(snapshot)},
    {timeout:1000,contextCodeGeneration:{strings:false,wasm:false}}));
  const {api,id,path,put,run}=await catalog(t);
  const input=attach();
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 Добавить товар\n- [ ] 1.2 Проверить поиск\n");
  const {stamp}=await call(api,input);
  const status=async()=>ready(await api.read({id,action:"status"}));
  const stale=request(await status());
  await call(api,{id,action:"revise",expected:stamp,graph:{settings:{review:{mode:"impact"}}}});
  const current=await status();
  assert.equal((await api.preview(stale)).reasons[0].code,"STALE_REVISION");
  assert.deepEqual((await status()).stamp,current.stamp);
  const revised=await call(api,request(current));
  const saved=await status();
  assert.equal(saved.plan.settings.review.mode,"impact");
  assert.deepEqual(saved.plan.units[1],current.plan.units[1]);
  assert.match(saved.plan.units[0].criterion,/Чай/);
  assert.throws(()=>request(saved),/Чай/);
  await call(api,{id,action:"activate",expected:revised.stamp});
  const [context]=blocks("guide/agents","json");
  const args=JSON.parse(context);
  const preview=ready(await api.read({action:"context",...args}));
  assert.equal(preview.choice.id,"T-01");
  assert.deepEqual(run(["core","context"],0,context).choice,preview.choice);
  assert.ok(preview.context);
});

test("Практикум с ручной приёмкой требует голоса и сохраняет протокол поколения",async t=>{
  const config=parse(blocks("guide/configuration","yaml")[0]);
  const {id,path,put,open,api}=await catalog(t,config);
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 Добавить товар\n- [ ] 1.2 Проверить поиск\n");
  const {stamp}=await call(api,attach());
  let {stamp:expected}=await call(api,{action:"activate",id,expected:stamp});
  function denied(reply,status,code) {
    assert.equal(reply.status,status,JSON.stringify(reply.reasons));
    assert.ok(reply.reasons.some(reason=>reason.code===code),JSON.stringify(reply.reasons));
  }
  denied(await api.preview({action:"begin",id,unit:"T-02",expected}),"BLOCKED","DEPENDENCY_PENDING");
  const result="a".repeat(64);
  const options={finishFacts:{criteria:{"T-01":true,"T-02":true}},outcomeFacts:{result,acceptancesComplete:true},
    publication:{authorize:(_,route)=>route.mode==="local",assess:()=>({result,acceptancesComplete:true})}};
  const client=open({...options,evidence:[]});
  for(const unit of ["T-01","T-02"]) {
    const begin=await call(client,{action:"begin",id,unit,expected});
    expected=(await call(client,{action:"finish",id,unit,expected:begin.stamp})).stamp;
  }
  const input={action:"accept",id,expected};
  const pending=await client.preview(input);
  denied(pending,"BLOCKED","QUORUM_MISSING");
  denied(await client.preview({action:"complete",id,expected}),"BLOCKED","QUORUM_MISSING");
  const [record]=blocks("guide/verification","json");
  const vote={...JSON.parse(record),target:pending.target,observedAt:new Date().toISOString()};
  const incomplete=open({...options,outcomeFacts:{result},evidence:[vote]});
  denied(await incomplete.preview(input),"UNKNOWN","APPROVAL_INCOMPLETE");
  denied(await incomplete.preview({action:"complete",id,expected}),"UNKNOWN","APPROVAL_INCOMPLETE");
  const authorized=open({...options,evidence:[vote]});
  const accepted=await call(authorized,input);
  const {receipt}=await call(authorized,{action:"complete",id,expected:accepted.stamp});
  assert.match(receipt.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(ready(await api.read({action:"receipt",id,generation:1})).receipt,receipt);
});


test("Ручная приёмка в руководстве различает отдельный голос и полноту источника",()=>{
  const text=readFileSync(join(temp,"node_modules/planstage/guide/verification.md"),"utf8");
  for(const field of ["outcomeFacts.result","outcomeFacts.acceptancesComplete","APPROVAL_INCOMPLETE","QUORUM_MISSING"])
    assert.ok(text.includes(field),field);
});
