import test from "node:test";
import assert from "node:assert/strict";
import {join,dirname} from "node:path";
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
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
