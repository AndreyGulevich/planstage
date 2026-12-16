import fs from "node:fs";
import assert from "node:assert/strict";
import {syncBuiltinESMExports} from "node:module";
import {join,resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import {installLegacy} from "../helpers/legacy-setup.mjs";
import {sections} from "../helpers/sections.mjs";
import {render} from "../../dist/kernel/document.mjs";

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
// Независимые этапы B08. Считаем вызовы адаптера, включая проверку права чтения.
async function observations(n) {
  const root=fs.mkdtempSync(join(tmpdir(),"ps-read-"));
  try {
    execFileSync("git",["init","-q"],{cwd:root});
    let calls=0,groups=0,rows=0;
    const observe=()=>{calls++;return {};};
    const observeMany=async ({revision,requests})=>{
      groups++;
      rows+=requests.length;
      return {revision,results:Object.fromEntries(requests.map(({key})=>[key,{}]))};
    };
    const sequential=createPlanStageCore({root,observe});
    const grouped=createPlanStageCore({root,observe,observeMany});
    const id="timer";
    const input={id,action:"create",goal:"60",units:Array.from({length:n},(_,i)=>({id:"A"+i,title:"T"+i,kind:"stage"}))};
    const {digest,operationId}=await sequential.preview(input);
    assert.equal((await sequential.apply({...input,digest,operationId})).status,"READY");
    for(const api of [sequential,grouped]) for(const action of ["status","next","context"]) {
      calls=groups=rows=bytes=0;
      const start=performance.now();
      const result=await api.read({id,action});
      const ms=+(performance.now()-start).toFixed(2);
      assert.equal(result.status,"READY");
      assert.equal((result.next??result.unit).id,"A0");
      if(api===grouped) {
        assert.equal(groups,1);
        assert.equal(calls,2);
        assert.equal(rows,action==="status"?2*n+1:n);
      }
      console.log(JSON.stringify({version,node:process.version,n,action,calls,groups,rows,ms,bytes}));
    }
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}

if(process.argv[3]==="--observations") {
  for(const n of [1,2,10,50]) await observations(n);
} else for(const [count,stages] of [[0,2],[1000,50]]) {
  const root=fs.mkdtempSync(join(tmpdir(),"ps-bench-"));
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  try {
    run("git","init","-qb","main");
    run("git","-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","init","--allow-empty");
    const id="PLAN-20261215-TIMER";
    const path=(...p)=>join(root,"docs/plans",...p);
    const number=n=>String(n).padStart(2,"0");
    let list,next,context;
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
      const api=createPlanStageCore({root,project:"bench"});
      const units=Array.from({length:stages},(_,i)=>({id:"ST-"+number(i+1),kind:"stage",title:"Этап "+number(i+1),
        criterion:"Время",dependsOn:i?["ST-"+number(i)]:[],progress:"pending"}));
      const {stages:table,goal,checks:rows,...documents}=sections(stages,null);
      const checks=units.map((unit,i)=>({id:"CHECK-"+number(i+1),unit:unit.id,type:"manual",title:"Время"}));
      const plan={version:5,id,project:"bench",generation:1,status:"active",layout:"file",units,goal,
        title:"Таймер",schema:"strict",workflow:"quick",type:"feature",documents,checks,requirements:[]};
      fs.mkdirSync(path(),{recursive:true});
      const doc=Object.values(render(plan))[0];
      fs.writeFileSync(path(id+".md"),doc);
      for(let i=0;i<count;i++) fs.writeFileSync(path(id+i+".md"),doc.replace(id,id+i).replace("status: active","status: archived"));
      list=async()=>assert.equal((await api.read()).plans.length,count+1);
      next=async()=>assert.equal((await api.read({action:"next",id})).next.id,"ST-01");
      context=async()=>assert.equal((await api.read({action:"context",unit:"ST-01",id})).status,"READY");
    }
    await measure("startup",count,()=>run(process.execPath,cli,"--version"));
    await measure("catalog",count,list);
    await measure("next",count,next);
    await measure("context",count,context);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}
