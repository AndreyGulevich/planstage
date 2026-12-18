import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {cpSync,mkdirSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {installedModule,temporaryProject} from "./openspec.mjs";

const {createStateClient}=await installedModule("kernel/revisions");
const {localRevisionSource}=await installedModule("kernel/store");
const {sha256}=await installedModule("kernel/hash");
const {policyProof}=await installedModule("kernel/project");
const {prepareChange,applyChange}=await installedModule("application/core-create");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const {prepareBegin,applyBegin}=await installedModule("application/core-actions");

export const ready=r=>{assert.equal(r.status,"READY",JSON.stringify(r.reasons));return r.value;};
export const task=(id,extra)=>({id,kind:"task",parent:"S",paths:["src/"+id],criterion:"Works",...extra});
export const stage={id:"S",kind:"stage",criterion:"Shop works"};
export const start=async(o,expected,unit="T-01")=>ready(await applyBegin(o,ready(await prepareBegin(o,{expected,unit})))).stamp;

export async function activeFinish(t,{exclusivity,limit,archiveRequired=true,units=[stage,task("T-01"),task("T-02")],
    checks=[],marked=[],settings,deliveryCapabilities,constraints,research,plain=false,rows=units.filter(u=>u.kind==="task"),schema}={}) {
  const {root,git,put,id,changeDir}=temporaryProject(t,schema);
  if(plain) renameSync(join(root,".git"),join(temporaryProject(t).root,"preserved-git"));
  const control={now:1_000_000};
  const base=localRevisionSource(temporaryProject(t).root);
  const source=plain?undefined:{...base,time:()=>control.now,
    compareAndSwapTimed:(expected,prepare)=>base.compareAndSwapTimed(expected,()=>prepare(control.now))};
  const coordination=exclusivity&&{registry:plain?"local":"shared",exclusivity,...(limit&&{limit})};
  const project="shop",config={version:4,project,coordination,constraints};
  const file=join(root,".planstage/core.yaml");
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,JSON.stringify(config));
  const projectBinding={root,store:root,project,projectHash:sha256(JSON.stringify(config))};
  const state=createStateClient({root,project,store:"main",source,coordination,policyHash:policyProof({projectBinding},config)});
  const criteria=Object.fromEntries(units.map(u=>[u.id,true]));
  function client(session,copy=root) {
    return {root:copy,state,archiveFacts:{required:archiveRequired},projectBinding:{...projectBinding,root:copy,store:copy},
      actor:{id:"alice",session,workspace:session},stageIdle:()=>true,
      revisionFacts:{deliveryCapabilities,sizes:Object.fromEntries(units.map(u=>[u.id,{actual:1,allowed:true}]))},
      finishFacts:{criteria:{...criteria},checks:{},sizes:{}}};
  }
  function clone(session) {
    const {root:copy}=temporaryProject(t);
    for(const dir of [".planstage","openspec"]) cpSync(join(root,dir),join(copy,dir),{recursive:true});
    return client(session,copy);
  }
  const registry=o=>state.registry({actor:o.actor.id,session:o.actor.session,workspace:o.actor.workspace});
  async function lease(o,expected,unit="T-01",held) {
    const r=registry(o);
    return ready(await r.transition({expected,unit,session:o.actor.session,operationId:randomUUID(),
      action:held?"release":"claim",registryVersion:ready(await r.read()).version,
      leaseGeneration:held?.leaseGeneration??0,...(held&&{leaseId:held.leaseId})}));
  }
  const original="<!-- Текст автора -->  \r\n## 1. Каталог\r\n"+
    rows.map(({id},index)=>"  - ["+(marked.includes(id)?"x":" ")+"] 1."+(index+1)+" "+id+" Реализовать API  \r\n    и тесты").join("\r\n");
  if(schema) {
    put(".openspec.yaml","schema: "+schema.name+"\nskip_specs: true\n");
    for(const row of rows) put(row.sourcePath,"- [ ] сделать "+row.id+"\r\n");
  } else {
    put("tasks.md",original);
    put(".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
    put("proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n");
    put("design.md","## Context\nCatalog API design\n");
  }
  const o=client("a");
  const input={id,action:"attach",graph:{units,checks,...(settings&&{settings}),
    ...(research&&{type:"research",preparation:research}),noDeltaReason:"Internal change"}};
  const p=ready(await prepareChange(o,input));
  const draft=ready(await applyChange(o,{...input,operationId:p.operationId,digest:p.digest}));
  const preview=ready(await prepareRevision(o,{id,action:"activate",expected:draft.stamp}));
  const stamp=ready(await applyRevision(o,{...preview.input,operationId:preview.operationId,digest:preview.digest})).stamp;
  const read=(o,path="tasks.md")=>readFileSync(join(o.root,"openspec/changes",id,path));
  return {root,changeDir,git,control,put,client,clone,registry,lease,state,stamp,read,original,source};
}
