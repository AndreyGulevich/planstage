import {createHash} from "node:crypto";
import {mkdirSync,readFileSync,readdirSync,renameSync,statSync,writeFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {bin} from "./packed.mjs";
import {temporaryProject} from "./openspec.mjs";

export const ready=r=>{assert.equal(r.status,"READY",JSON.stringify(r.reasons));return r};
export const snapshot=root=>readdirSync(root,{recursive:true}).sort().map(path=>
  [path,statSync(join(root,path)).isFile()?readFileSync(join(root,path),"base64"):null]);
export const call=async(api,request)=>{
  const {operationId,digest,confirmation}=ready(await api.preview(request));
  return ready(await api.apply({...request,operationId,digest,...(confirmation&&{confirmation})}));
};

export async function catalog(t,config={}) {
  const project=temporaryProject(t);
  const {root,changeDir}=project;
  const id="add-catalog",unit="T-01",path="openspec/changes/"+id+"/";
  renameSync(changeDir,join(root,path));
  const pkg=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  const put=(name,data)=>{
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),data);
  };
  const raw=JSON.stringify({version:4,project:"store",...config});
  put(".planstage/core.yaml",raw);
  put(path+".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put(path+"proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n");
  put(path+"design.md","## Context\nCatalog API design\n");
  const original="<!-- Автор -->  \r\n## 1. Каталог\r\n- [ ] 1.1 Реализовать API  \r\n  Подробнее [здесь](design.md)\r\n";
  put(path+"tasks.md",original);
  const graph={units:[{id:unit,kind:"stage",paths:["src/a"],criterion:"Works"}],noDeltaReason:"Internal change"};
  const request={id,action:"attach",graph};
  const options={root,actor:{id:"alice",session:"a",workspace:"one"},
    projectBinding:{root,store:root,project:"store",projectHash:createHash("sha256").update(raw).digest("hex")},
    finishFacts:{criteria:{[unit]:true}},archiveFacts:{required:true}};
  const open=(extra={})=>pkg.createPlanStageCore({...options,...extra});
  return {...project,id,unit,path,pkg,put,request,options,open,api:open(),original};
}
