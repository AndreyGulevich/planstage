import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {catalog,call,ready} from "../helpers/core-public.mjs";

const key=({expected,operationId,digest})=>({expected,operationId,digest});
const confirm=async(api,req)=>{
  const {operationId,digest,confirmation}=ready(await api.preview(req));
  return {...req,operationId,digest,...confirmation&&{confirmation}};
};
const start=async(api,request)=>(await call(api,{id:request.id,action:"activate",expected:(await call(api,request)).stamp})).stamp;
const conflict=r=>assert.equal(r.reasons[0]?.code,"OPERATION_CONFLICT",JSON.stringify(r.reasons));

for(const fresh of [false,true]) test("П29. verify занимает ключ до вызова, сохраняет результат и причины · fresh "+fresh,async t=>{
  const {id,unit,request,put,open}=await catalog(t);
  request.graph.checks=[{id:"C",unit,type:"contract",fresh}];
  put("version","1");
  let calls=0;
  let entered,proceed;
  const blocked=new Promise(r=>proceed=r),running=new Promise(r=>entered=r);
  t.after(()=>proceed());
  const runners={C:{files:["version"],version:"1",run:async()=>{
    calls++;
    entered();
    if(calls===1) await blocked;
    return {passed:true,complete:true,observed:"Есть ответы",artifact:"run.log",limitations:"web",
      performer:"alice",selected:1,executed:1,failed:0,skipped:0};
  }}};
  const api=open({runners});
  const expected=await start(api,request);
  const req={action:"verify",id,expected};
  const input=await confirm(api,req);
  if(fresh) {
    const first=api.apply(input);
    await running;
    const pending=await open({runners}).apply(input);
    proceed();
    const result=ready(await first);
    assert.equal(calls,1);
    assert.equal(pending.status,"UNKNOWN");
    assert.equal(pending.reasons[0].code,"OUTCOME_UNKNOWN");
    assert.deepEqual(ready(await api.apply(input)).observations,result.observations);
  } else {
    proceed();
    const result=ready(await api.apply(input));
    const again=ready(await open({runners}).apply(input));
    assert.equal(calls,1);
    assert.deepEqual(result.observations,again.observations);
  }
  const recovered=ready(await api.recover(key(input)));
  assert.equal(recovered.observations[0].operationId,input.operationId);
  conflict(await api.apply({...input,digest:"f".repeat(64)}));
  conflict(await api.apply({...input,mode:"full"}));
  assert.deepEqual(ready(await api.read({action:"status",id})).stamp,expected);
  await call(api,req);
  assert.equal(calls,2);
  runners.C.run=()=>{calls++;throw Error("uncertain")};
  const failed=await confirm(api,{...req,mode:"focused",focus:unit});
  const attempt=await api.apply(failed);
  assert.notEqual(attempt.status,"READY");
  assert.deepEqual((await api.recover(key(failed))).reasons,attempt.reasons);
  assert.deepEqual((await api.apply(failed)).reasons,attempt.reasons);
  assert.equal(calls,3);
});

test("Р02 Р29. Соседний finish после потери ответа сверяется только по исходному ключу",async t=>{
  const {id,unit,request,options,open,root,path,put}=await catalog(t);
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n- [ ] 1.2 T-02 UI\n");
  request.graph.units.push({...request.graph.units[0],id:"T-02",paths:["src/b"]});
  options.finishFacts.criteria["T-02"]=true;
  const file=join(root,path+"tasks.md");
  // Не удалось опросить клиента после замены файла перед последней записью.
  const api=open({observe:({action,phase})=>{
    if(action==="finish"&&phase==="apply"&&readFileSync(file,"utf8").match(/\[x\]/gi)?.length===2)
      throw Error("offline");
    return {};
  }});
  const expected=await start(api,request);
  const req={id,expected,action:"finish",unit};
  const left=await confirm(api,req),right=await confirm(api,{...req,unit:"T-02"});
  const one=ready(await api.apply(left));
  const pending=await api.apply(right);
  assert.equal(pending.status,"UNKNOWN");
  assert.equal(readFileSync(file,"utf8").match(/\[x\]/gi).length,2);
  const retry=open();
  const recovered=ready(await retry.recover(key(right)));
  assert.deepEqual(pending.recovery,key(right));
  assert.equal(recovered.stamp.stateVersion,one.stamp.stateVersion+1);
  assert.deepEqual(ready(await retry.apply(right)).stamp,recovered.stamp);
  assert.deepEqual(ready(await retry.recover(key(right))).stamp,recovered.stamp);
  conflict(await retry.recover({...key(right),expected:one.stamp}));
  assert.equal(ready(await retry.read({action:"history",id})).events.filter(e=>e.type==="finish").length,2);
});

test("Р29. Повтор begin, finish и progress читает исход только для того же сеанса",async t=>{
  const {id,unit,request,path,put,open,options}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  request.graph.units=[{id:"S",kind:"stage",criterion:"Parent"},{...request.graph.units[0],kind:"task",parent:"S"}];
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n");
  const api=open(),foreign=open({actor:{...options.actor,session:"other"}});
  let expected=await start(api,request);
  await call(api,{id,unit,expected,action:"claim"});
  let began;
  for(const action of ["begin","finish","progress"]) {
    if(action==="progress") options.finishFacts.criteria.S=true;
    const input=await confirm(api,{action,id,expected,unit:action==="progress"?"S":unit});
    if(action==="begin") began=input;
    const result=ready(await api.apply(input));
    const again=ready(await api.apply(input));
    assert.deepEqual(again.stamp,result.stamp);
    conflict(await foreign.apply(input));
    conflict(await api.apply({...input,digest:"c".repeat(64)}));
    conflict(await api.apply({...input,unit:"other"}));
    assert.notEqual((await api.apply({...input,expected:{...expected,generation:2}})).status,"READY");
    expected=result.stamp;
  }
  assert.equal(ready(await api.apply(began)).canEdit,false);
  assert.deepEqual(ready(await api.read({action:"status",id})).stamp,expected);
});

test("П29. Пока новая итоговая проверка выполняется, прежнее fresh не подтверждает результат",async t=>{
  const {id,unit,request,open}=await catalog(t);
  request.graph.checks=[{id:"C",unit,type:"contract",required:true,fresh:true}];
  const running=Promise.withResolvers(),wait=Promise.withResolvers();
  t.after(()=>wait.resolve());
  let pause=false;
  const runners={C:{version:"1",run:async()=>{
    if(pause) {running.resolve();await wait.promise;}
    return {passed:true,complete:true,observed:"OK",performer:"alice",artifact:"check.log",
      limitations:"web",selected:1,executed:1,failed:0,skipped:0};
  }}};
  const api=open({runners});
  const expected=await start(api,request);
  const verify={action:"verify",id,expected};
  const {observations}=await call(api,verify);
  const decision=async()=>ready(await open({runners,evidence:observations}).read({id,action:"checks"})).decision;
  assert.equal((await decision()).status,"READY");
  pause=true;
  const next=call(api,verify);
  await running.promise;
  const old=await decision();
  wait.resolve();
  await next;
  assert.equal(old.status,"UNKNOWN");
  assert.ok(old.reasons.some(row=>row.code==="FRESH_REQUIRED"),JSON.stringify(old));
});

test("П29. Изменение входа во время verify сохраняет неопределённый итог без повторного вызова",async t=>{
  const {id,unit,request,open,put}=await catalog(t);
  request.graph.checks=[{id:"C",unit,type:"contract",required:true}];
  let calls=0;
  put("version","1");
  const runners={C:{version:"1",files:["version"],run:()=>{
    calls++;
    put("version","2");
    return {passed:true,complete:true,observed:"OK",performer:"alice",artifact:"check.log",
      limitations:"web",selected:1,executed:1,failed:0,skipped:0};
  }}};
  const api=open({runners});
  const expected=await start(api,request);
  const input=await confirm(api,{action:"verify",id,expected});
  const result=await api.apply(input);
  assert.equal(result.status,"UNKNOWN");
  assert.ok(result.reasons.some(row=>row.code==="INPUT_CHANGED"));
  assert.deepEqual((await api.apply(input)).reasons,result.reasons);
  assert.deepEqual((await api.recover(key(input))).reasons,result.reasons);
  assert.equal(calls,1);
});
