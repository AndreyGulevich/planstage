import {mkdirSync,rmSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {installedModule,temporaryProject} from "./openspec.mjs";
import {ready,stage,task} from "./core-finish.mjs";

const {prepareChange,applyChange}=await installedModule("application/core-create");
const {createStateClient}=await installedModule("kernel/revisions");
const {policyProof}=await installedModule("kernel/project");
const {sha256}=await installedModule("kernel/hash");
const write=(path,data)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,data);
};
const timer="openspec/specs/api/spec.md",obsolete="openspec/specs/old/spec.md";
const title="# Timer Specification\n\n## Purpose\nKeep this user text about the session and its inactivity timer.\n\n## Requirements\n\n";
const block="### Requirement: Query\nThe system SHALL wait 30 seconds.\n\n#### Scenario: reset\n- **WHEN** time expires\n- **THEN** reset\n";

async function external(t,heading,retire=true) {
  const {root,git}=temporaryProject(t);
  const {root:store,put,id}=temporaryProject(t);
  const config={version:4,project:"shop"};
  write(join(root,".planstage/core.yaml"),JSON.stringify(config));
  write(join(root,"openspec/config.yaml"),"store: team\n");
  write(join(store,".openspec-store/store.yaml"),"version: 1\nid: team\n");
  write(join(store,timer),title+block);
  write(join(store,obsolete),title+block);
  put(".openspec.yaml","schema: spec-driven\n"+(retire?"retire_capabilities: true\n":""));
  put("proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n"+
    "\n## Capabilities\n\n### Modified Capabilities\n- `api`: Update API\n- `old`: Retire API\n");
  put("design.md","## Context\nCatalog API design\n");
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 T Implement API\n");
  put("saved.md",title+block);
  put("specs/api/spec.md","## MODIFIED Requirements\n\n"+block.replace("30","60"));
  put("specs/old/spec.md","## REMOVED Requirements\n\n### Requirement: Query\n**Reason**: obsolete\n**Migration**: See api\n");
  git("add","openspec");
  const o={root,actor:{id:"alice",session:"a",workspace:"copy"},openSpec:{store:{id:"team",path:store}},
    projectBinding:{root,store,storeId:"team",project:"shop",projectHash:sha256(JSON.stringify(config))},
    revisionFacts:{retirements:[{path:obsolete,sha256:sha256(title+block),consent:true,saved:"openspec/changes/catalog/saved.md"}]},
    finishFacts:{criteria:{T:true}},archiveFacts:{required:true}};
  o.state=createStateClient({project:"shop",store:"team",root,policyHash:policyProof(o,config)});
  const graph={units:[stage,task("T")],preparation:{areas:[{area:"api"},{area:"old"}]},
    requirements:[{id:"D1",area:"api",name:"Query",rule:"query",operation:"MODIFIED",units:["S"],checks:["C"]},
      {id:"D2",area:"old",name:"Query",rule:"old",operation:"REMOVED",units:["S"],checks:["C"],absenceCheck:"C"}],
    checks:[{id:"C",type:"contract",required:true,unit:"S"}]};
  if(heading) {
    rmSync(join(store,timer));
    graph.requirements[0].operation="ADDED";
    put("specs/api/spec.md",heading+"\nKeep this user text about the session and its inactivity timer.\n\n## ADDED Requirements\n\n"+block);
    put("proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nNew API.\n"+
      "\n## Capabilities\n\n### New Capabilities\n- `api`: Create API\n\n### Modified Capabilities\n- `old`: Retire API\n");
    o.revisionFacts.moves=[{from:"D2",to:"D1"}];
    delete graph.requirements[1].absenceCheck;
    graph.requirements[1].rule="query";
  }
  const input={id,action:"attach",graph};
  const p=ready(await prepareChange(o,input));
  const draft=ready(await applyChange(o,{...input,operationId:p.operationId,digest:p.digest}));
  const request={id,action:"activate",expected:draft.stamp};
  return {o,root,store,request};
}
export {timer,obsolete,title,block,external};
