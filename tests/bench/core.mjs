import fs from "node:fs";
import assert from "node:assert/strict";
import {syncBuiltinESMExports} from "node:module";
import {join,resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import {installLegacy} from "../helpers/legacy-setup.mjs";
import {sections} from "../helpers/sections.mjs";

const pkg=resolve(process.argv[2]??".");
const repeats=Number(process.argv[3]??20);
const cli=join(pkg,"bin/planstage.mjs");
let bytes=0,full=false;
const {readFileSync,readSync}=fs;
fs.readFileSync=(...args)=>{
  full=true;
  try {
    const data=readFileSync(...args);
    bytes+=Buffer.byteLength(data);
    return data;
  } finally {full=false;}
};
fs.readSync=(...args)=>{
  const size=readSync(...args);
  if(!full) bytes+=size;
  return size;
};
syncBuiltinESMExports();
const {version,createPlanStageCore,createPlanStage}=await import(pathToFileURL(join(pkg,"dist/index.js")));
const legacy=version==="0.15.0";
async function measure(name,count,task) {
  const ms=[];
  for(let i=0;i<=repeats;i++) {
    bytes=0;
    const start=performance.now();
    await task();
    ms.push(performance.now()-start);
  }
  const cold=ms.shift();
  ms.sort((a,b)=>a-b);
  const q=p=>Number(ms[Math.ceil(p*repeats)-1].toFixed(2));
  console.log(JSON.stringify({version,node:process.version,count,name,repeats,cold:+cold.toFixed(2),
    median:q(.5),p95:q(.95),bytes:name==="startup"?null:bytes,external:0}));
}
const isolated=root=>({PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"",
  XDG_CONFIG_HOME:join(root,".config"),XDG_CACHE_HOME:join(root,".cache")});
const ready=reply=>{assert.equal(reply.status,"READY",JSON.stringify(reply.reasons));return reply;};
async function active(root,n,independent=false) {
  const id="add-timer",dir=join(root,"openspec/changes",id);
  const api=createPlanStageCore({root,archiveFacts:{required:true}});
  const units=Array.from({length:n},(_,i)=>({id:"ST-"+String(i+1).padStart(2,"0"),kind:"stage",
    criterion:"Таймер работает",paths:["timer/"+i],dependsOn:i&&!independent?["ST-"+String(i).padStart(2,"0")]:[]}));
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(join(root,".planstage"));
  fs.writeFileSync(join(root,".planstage/core.yaml"),"version: 4\nproject: bench\n");
  fs.writeFileSync(join(root,"openspec/config.yaml"),"schema: spec-driven\n");
  fs.writeFileSync(join(dir,".openspec.yaml"),"schema: spec-driven\nskip_specs: true\n");
  fs.writeFileSync(join(dir,"proposal.md"),"## Why\nLong sessions expire.\n## What Changes\nRaise timeout.\n");
  fs.writeFileSync(join(dir,"design.md"),"## Context\nSession duration.\n");
  fs.writeFileSync(join(dir,"tasks.md"),"## 1. Таймер\n"+units.map((u,i)=>"- [ ] 1."+(i+1)+" "+u.id+" Этап "+i+"\n").join(""));
  async function apply(input) {
    const {digest,operationId}=ready(await api.preview(input));
    return ready(await api.apply({...input,digest,operationId}));
  }
  const graph={units,noDeltaReason:"Внутреннее изменение"};
  const {stamp}=await apply({id,action:"attach",graph});
  await apply({id,action:"activate",expected:stamp});
  return {api,id,first:units[0].id};
}

// В v6 групповой клиент подтверждает каждую границу доступа отдельно.
async function observations(n) {
  const root=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),"ps-read-"));
  try {
    execFileSync("git",["init","-q"],{cwd:root,env:isolated(root)});
    const {id,first}=await active(root,n,true);
    let calls=0,groups=0,rows=0;
    const trace=[];
    const observe=request=>{calls++;trace.push(request);return {};};
    const observeMany=async ({revision,requests})=>{
      groups++;
      assert.equal(requests.length,1);
      assert.equal(requests[0].revision,revision);
      trace.push(...requests);
      rows+=requests.length;
      return {revision,results:Object.fromEntries(requests.map(({key})=>[key,{key,revision}]))};
    };
    for(const options of [{observe},{observeMany}]) {
      const api=createPlanStageCore({root,...options});
      for(const action of ["status","next","context"]) {
        calls=groups=rows=bytes=trace.length=0;
        const start=performance.now();
        const result=ready(await api.read({id,action}));
        const ms=+(performance.now()-start).toFixed(2);
        if(action==="status") assert.equal(result.plan.units.length,n);
        else assert.equal(result.choice.id,first);
        // До чтения плана проверяется доступ без снимка, затем по его редакции.
        const {stamp}=result;
        assert.equal(stamp.id,id);
        const sequence=[["read",action,undefined,undefined],["read",action,undefined,stamp]];
        if(action!=="status") sequence.push(["preview","begin",first,stamp]);
        if(action==="context") sequence.push(["read","history",undefined,stamp],["read","checks",undefined,stamp]);
        const expected=sequence.length;
        assert.deepEqual([calls,groups,rows],options.observe?[expected,0,0]:[0,expected,expected]);
        assert.deepEqual(trace.map(q=>[q.phase,q.action,q.unit,q.stamp]),sequence);
        assert.notEqual(trace[0].revision,trace[1].revision);
        for(const [index,q] of trace.entries()) {
          assert.equal(q.project,"bench");
          assert.equal(q.id,id);
          assert.match(q.revision,/^[a-f0-9]{64}$/);
          if(index) assert.equal(q.revision,trace[1].revision);
          if(options.observeMany) assert.match(q.key,/^[a-f0-9]{64}$/);
        }
        if(options.observeMany) assert.equal(new Set(trace.map(q=>q.key)).size,expected);
        console.log(JSON.stringify({version,node:process.version,n,action,calls,groups,rows,ms,bytes}));
      }
    }
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}

if(process.argv[3]==="--observations") {
  for(const n of [1,2,10,50]) await observations(n);
} else for(const [count,stages] of [[0,2],[1000,50]]) {
  const root=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),"ps-bench-"));
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:root,env:isolated(root),encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  try {
    run("git","init","-qb","main");
    run("git","-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","init","--allow-empty");
    const id="PLAN-20261215-TIMER";
    const path=(...p)=>join(root,"docs/plans",...p);
    let list,status,explore,next,context;
    if(legacy) {
      installLegacy(root,{schema:"strict"});
      const api=createPlanStage({root});
      const doc=api.render({id,title:"Таймер",sections:sections(stages,null)});
      fs.writeFileSync(path("active","bench.md"),doc);
      for(let i=0;i<count;i++) fs.writeFileSync(path("completed",i+".md"),doc.replace(id,id+i).replace("active","completed"));
      list=()=>assert.equal(api.list().length+api.list({status:"completed"}).length,count+1);
      next=async()=>assert.equal((await api.verifiedNext(id)).next,"ST-01");
      const snapshot=await api.verifiedNext(id);
      context=async()=>assert.equal((await api.verifiedContext(id,"ST-01",snapshot)).status,"READY");
    } else {
      const {api,id,first}=await active(root,stages);
      // Обычные архивы OpenSpec доступны в поиске, list перечисляет
      // зарегистрированные планы и ещё не подключённые изменения.
      for(let i=0;i<count;i++) {
        const dir=join(root,"openspec/changes/archive/2026-12-15-timer-"+i);
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(join(dir,"tasks.md"),"## 1. Таймер\n- [x] 1.1 Готово\n");
      }
      list=async()=>{
        const result=ready(await api.read());
        assert.deepEqual(result.plans.map(row=>row.id),[id]);
      };
      status=async()=>{
        const result=ready(await api.read({action:"status",id}));
        assert.equal(result.stamp.id,id);
        assert.equal(result.plan.units.length,stages);
        assert.equal(result.plan.units[0].id,first);
      };
      explore=async()=>{
        const archive=ready(await api.read({action:"explore",query:"Таймер"}));
        assert.equal(archive.partial,false);
        assert.equal(archive.items.filter(row=>row.kind==="history").length,count);
      };
      next=async()=>assert.equal(ready(await api.read({action:"next",id})).choice.id,first);
      context=async()=>assert.equal(ready(await api.read({action:"context",unit:first,id})).choice.id,first);
    }
    await measure("startup",count,()=>run(process.execPath,cli,"--version"));
    await measure("list",count,list);
    if(!legacy) {
      await measure("status",count,status);
      await measure("explore",count,explore);
    }
    await measure("next",count,next);
    await measure("context",count,context);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}
