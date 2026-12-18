import test from "node:test";
import assert from "node:assert/strict";
import {join,dirname} from "node:path";
import {existsSync,mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";
import {render,load,revisions} from "../../dist/kernel/document.mjs";
import {transact,recover} from "../../dist/kernel/store.mjs";

const sample = {version:5,id:"session",title:"Время",project:"app",generation:1,status:"active",goal:"Таймер",
  layout:"file",schema:"lightweight",type:"feature",workflow:"quick",checks:[],requirements:[],
  documents:{design:"Сохранить сессию"},units:[{id:"T1",kind:"task",title:"Время",criterion:"60",progress:"pending"}]};
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-local-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,put(name,body) {const path=join(root,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,body)}};
}
test("Изменение флажка меняет прогресс. Раскладка и ручной текст сохраняются",t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  const single=render(sample);
  const before=revisions(sample);
  put(name,"\uFEFF"+single[name].replace("[ ]","[x]").replaceAll("\n","\r\n")+"\r\n<!-- ручной текст -->\r\n");
  const source=load(root,"session");
  assert.equal(source.plan.units[0].progress,"done");
  assert.equal(source.revisions.intent,before.intent);
  assert.notEqual(source.revisions.progress,before.progress);
  const {plan}=source;
  const dir=render({...plan,layout:"directory"},source);
  assert.match(dir["docs/plans/session/plan.md"],/^\uFEFF/);
  assert.ok(dir["docs/plans/session/plan.md"].endsWith("<!-- ручной текст -->\r\n"));
  assert.match(dir["docs/plans/session/tasks.md"],/\[x\]/);
  for(const [path,text] of Object.entries(dir)) put(path,text);
  assert.throws(()=>load(root,"session"));
  rmSync(join(root,name));
  assert.equal(load(root,"session").revisions.intent,before.intent);
});
test("Граница корня и граф",t=>{
  const {root}=fixture(t);
  symlinkSync(tmpdir(),join(root,"docs"));
  assert.throws(()=>load(root,"session"));
  assert.throws(()=>render({...sample, id:"../no"}));
  assert.throws(()=>render({...sample,units:[...sample.units,...sample.units]}));
  assert.throws(()=>render({...sample,units:[{...sample.units[0],dependsOn:["T1"]}]}));
});
test("Идентичный повтор сохраняет результат, изменённый вход и чужая правка запрещены",async t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  const req={project:"app",actor:{id:"alice"},operationId:"one",action:"create"};
  const prepare=()=>({files:{[name]:"a"},result:{id:"session"}});
  const preview=await transact(root,req,prepare,true);
  const accepted={...req,digest:preview.digest};
  const first=await transact(root,accepted,prepare);
  assert.equal(first.status,"READY");
  assert.deepEqual(await transact(root,accepted,()=>assert.fail()),first);
  for(const change of [{actor:{id:"bob"}},{action:"edit"}]) {
    const rejected=await transact(root,{...accepted,...change},prepare);
    assert.equal(rejected.reasons[0].code,"OPERATION_CONFLICT");
  }
  assert.equal((await recover(root,req)).status,"READY");
  const next={...req,operationId:"two"};
  const view=await transact(root,next,prepare,true);
  put(name,"ручная правка");
  assert.equal((await transact(root,{...next,digest:view.digest},prepare)).status,"BLOCKED");
  assert.equal(readFileSync(join(root,name),"utf8"),"ручная правка");
});

test("Сверка внешнего исхода требует прежних аргументов и не повторяет эффект",async t=>{
  const {root}=fixture(t);
  const req={project:"p",actor:{id:"local"},action:"sync",operationId:"sync",target:"one"};
  let calls=0;
  const prepare=()=>({files:{},effect:async()=>{calls++;return {status:"UNKNOWN"}}});
  const preview=await transact(root,req,prepare,true);
  const original={...req,digest:preview.digest};
  assert.equal((await transact(root,original,prepare)).status,"UNKNOWN");
  assert.equal((await recover(root,{...req,original:{...original,target:"other"}})).status,"BLOCKED");
  const pending=await recover(root,{...req,original});
  const done=await recover(root,{...req,original,digest:pending.digest},async id=>({status:"READY",id}));
  assert.equal(done.outcome.id,"sync");
  assert.deepEqual(await transact(root,original,prepare),done);
  assert.equal(calls,1);
});

test("C05. Условное подтверждение после ожидания не перезаписывает правку и не повторяется",async t=>{
  const {root,put}=fixture(t);
  const name="docs/plans/session.md";
  put(name,"before");
  const req={project:"p",actor:{id:"local"},action:"finish",operationId:"finish"};
  let calls=0,effects=0;
  const prepare=()=>({files:{[name]:"after"},expected:{[name]:"before"},
    owner:{
      check:()=>({status:"READY"}),
      confirm:async()=>{calls++;put(name,"manual");return {status:"READY"}}
    },
    effect:async()=>{effects++;return {status:"READY"}}});
  const preview=await transact(root,req,prepare,true);
  assert.equal(calls,0);
  const accepted={...req,digest:preview.digest};
  assert.notEqual((await transact(root,accepted,prepare)).status,"READY");
  assert.equal(readFileSync(join(root,name),"utf8"),"manual");
  assert.equal(calls,1);
  assert.equal(effects,0);
});

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
async function cancellation(t) {
  const project=await catalog(t);
  const {open,put,request,id,path}=project;
  const reason="Не требуется";
  const config={archiveFacts:{required:false},publication:{authorize:()=>true}};
  const api=open(config);
  put(path+"extra/notes.md","## Цель\r\nСм. [диаграмму](../plot.png)\r\n");
  put(path+"plot.png",Buffer.from([1,2,3]));
  put("openspec/specs/clock/spec.md","# Clock\n");
  const {stamp}=await call(api,request);
  const {stamp:expected}=await call(api,{action:"cancel",id,expected:stamp,reason});
  const input={id,action:"archive",expected};
  const {operationId,digest,bundle}=ready(await api.preview(input));
  return {...project,api,config,reason,bundle,command:{...input,digest,operationId},key:{expected,digest,operationId}};
}

test("C18 P33. Архив отмены переносит весь каталог, сохраняет статус, адреса и байты, оставляет specs на месте",async t=>{
  const {id,root,api,path,bundle,command,reason,open,config,key}=await cancellation(t);
  assert.equal(bundle.skipSpecs,true);
  assert.equal(bundle.cancellation.reason,reason);
  assert.deepEqual(bundle.specs,[]);
  const before=snapshot(join(root,path));
  const specs=snapshot(join(root,"openspec/specs"));
  const archived=join(root,bundle.archive);
  for(const [name,bytes] of before) if(bytes!==null) {
    const sha256=hash(Buffer.from(bytes,"base64"));
    assert.ok(bundle.before.some(e=>e.path===path+name&&e.sha256===sha256));
    assert.ok(bundle.after.some(e=>e.path===bundle.archive+"/"+name&&e.sha256===sha256));
  }
  ready(await api.apply(command));
  assert.equal(existsSync(join(root,path)),false);
  assert.deepEqual(snapshot(archived),before);
  assert.deepEqual(snapshot(join(root,"openspec/specs")),specs);
  const prior=ready(await api.read({id,action:"history"}));
  assert.equal(prior.planStatus,"cancelled");
  assert.deepEqual(prior.events.map(e=>e.type),["prepare","cancel","archive"]);
  const denied=open({...config,observe:()=>({permissions:{read:false}})});
  for(const result of [await denied.apply(command),await denied.recover(key),await denied.read({id,action:"history"})])
    assert.equal(result.status,"BLOCKED");
  ready(await open(config).apply(command));
  ready(await open(config).recover(key));
  assert.deepEqual(ready(await api.read({id,action:"history"})),prior);
  assert.deepEqual(snapshot(archived),before);
  assert.equal((await api.preview({action:"complete",id,expected:prior.stamp})).status,"BLOCKED");
});

test("C18 P35. Коллизия, ручная правка, отзыв разрешения и смена спецификации запрещают перенос целиком",async t=>{
  const {root,put,id,path,api,open,config,bundle,command}=await cancellation(t);
  for(const [file,text] of [
    [bundle.archive+"/tasks.md","Чужой архив"],
    [path+"extra/notes.md","Ручная правка"],
    ["openspec/specs/clock/spec.md","# Новая редакция\n"]
  ]) {
    const location=join(root,file);
    const original=existsSync(location)?readFileSync(location):null;
    put(file,text);
    const before=snapshot(join(root,"openspec"));
    const result=await api.apply(command);
    assert.equal(result.status,"BLOCKED",file+" "+JSON.stringify(result.reasons));
    assert.deepEqual(snapshot(join(root,"openspec")),before);
    const history=ready(await api.read({id,action:"history"}));
    assert.equal(history.planStatus,"cancelled");
    assert.deepEqual(history.pending,[]);
    if(original===null) rmSync(join(root,bundle.archive),{recursive:true});
    else put(file,original);
  }
  const denied=open({...config,publication:{authorize:()=>false}});
  const before=snapshot(join(root,"openspec"));
  assert.equal((await denied.apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(join(root,"openspec")),before);
  ready(await api.apply(command));
});

test("C18 R36. Отказ групповых команд, возврата и отката не меняет документы, полномочия и индекс",async t=>{
  const {root,id,api,put,command,git}=await cancellation(t);
  put("docs/plans/.archive/"+id+"/plan.md","---\nversion: 5\nstatus: completed\n---\n");
  put("docs/plans/.archive/provider.md","[Дизайн]("+id+"/plan.md#цель)\n");
  git("add","docs","openspec");
  const before=snapshot(root);
  for(const action of ["archive","return","restore","rollback","revert"]) {
    const old={...command,action,ids:[id,"provider"],mode:"managed"};
    for(const result of [await api.preview(old),await api.apply(old)])
      assert.equal(result.reasons[0].code,"INVALID_REQUEST");
  }
  assert.deepEqual(snapshot(root),before);
});
