import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {realpathSync,cpSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {emptyProject} from "../helpers/packed.mjs";
import {call,ready} from "../helpers/core-public.mjs";
import {connectDesign} from "../../examples/core/superpowers/design.mjs";

async function draft() {
  const root=realpathSync(emptyProject().cwd);
  cpSync("examples/core/spec-driven",root,{recursive:true});
  const input=JSON.parse(readFileSync(join(root,"attach.json"),"utf8"));
  const {id}=input;
  let record;
  const api=connectDesign(root,()=>record);
  const {stamp}=await call(api,{...input,action:"attach"});
  const activate={id,action:"activate",expected:stamp};
  const preview=ready(await api.preview(activate));
  assert.notEqual(preview.scope.admission.status,"READY");
  const approve=target=>({target,principal:"bob",id:"bob",type:"architecture",source:"user",authorized:true,
    independent:true,decision:"approved",revoked:false,at:new Date().toISOString()});
  return {api,id,activate,approve,preview,set:value=>record=value,root};
}

test("Superpowers · согласование архитектуры относится только к предложенной редакции",async()=>{
  const {api,id,activate,preview,set,approve,root}=await draft();
  set(approve(preview.scope.target));
  const {stamp:expected}=await call(api,activate);
  const revise={action:"revise",id,expected};
  writeFileSync(join(root,"openspec/changes",id,"design.md"),"## Решение\nОтделить поиск от фильтрации.\n");
  const changed=ready(await api.preview(revise));
  assert.notEqual(changed.scope.target,preview.scope.target);
  const apply=()=>api.apply({...revise,operationId:changed.operationId,digest:changed.digest});
  assert.notEqual((await apply()).status,"READY");
  set(approve(changed.scope.target));
  const current=await call(api,revise);
  assert.ok(current.stamp.revision>expected.revision);
  assert.equal(ready(await api.read({action:"status",id})).plan.status,"active");
  assert.equal(ready(await api.read({action:"next",id})).choice.id,"T-01");
});

test("Superpowers · отзыв после просмотра, неполное или чужое решение исключают запись",async()=>{
  const {api,id,activate,preview,set,approve,root}=await draft();
  const valid=approve(preview.scope.target);
  set(valid);
  const {digest,operationId,scope}=ready(await api.preview(activate));
  ready(scope.admission);
  for(const patch of [{type:"code"},{target:"other"},{authorized:false},{principal:"alice"},
    {independent:false},{id:""},{decision:"rejected"},{revoked:true}]) {
    set({...valid,...patch});
    const result=await api.apply({...activate,digest,operationId});
    assert.notEqual(result.status,"READY",JSON.stringify(patch));
  }
  const offline=connectDesign(root,()=>{throw Error("offline");});
  assert.equal((await offline.preview(activate)).status,"UNKNOWN");
  assert.equal(ready(await api.read({action:"status",id})).plan.status,"draft");
});

test("Superpowers · отзыв голоса после активации меняет допуск и сохраняет историю",async()=>{
  const {api,id,activate,preview,set,approve}=await draft();
  const valid=approve(preview.scope.target);
  set(valid);
  await call(api,activate);
  const scope=async()=>ready(await api.read({action:"status",id})).scope;
  const initial=await scope();
  ready(initial.admission);
  set({...valid,revoked:true});
  const next=await api.read({action:"next",id});
  assert.equal(next.status,"BLOCKED");
  const current=await scope();
  assert.equal(current.target,initial.target);
  assert.equal(current.admission.status,next.status);
  assert.deepEqual(current.admission.reasons,next.reasons);
  assert.deepEqual(current.admission.votes,[]);
  const {events}=ready(await api.read({action:"history",id}));
  assert.deepEqual(events.find(e=>e.type==="activate").scope,initial);
  set({...valid,unavailable:true});
  assert.equal((await scope()).admission.status,"UNKNOWN");
  set(valid);
  assert.deepEqual(await scope(),initial);
});

test("Superpowers · практикум разделяет согласие с решением и запись активации",()=>{
  const demo=input=>JSON.parse(execFileSync(process.execPath,["examples/core/superpowers/demo.mjs"],{
    input,encoding:"utf8",stdio:["pipe","pipe","pipe"]}));
  assert.deepEqual(demo("записать\n"),{plan:"draft",approved:false});
  assert.deepEqual(demo("записать\nсогласовать\nнет\n"),{plan:"draft",approved:true});
  assert.deepEqual(demo("записать\nсогласовать\nзаписать\n"),{plan:"active",approved:true});
});
