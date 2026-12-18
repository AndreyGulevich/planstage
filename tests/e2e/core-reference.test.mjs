import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {existsSync,readFileSync,rmSync,renameSync} from "node:fs";
import {join} from "node:path";
import {parse} from "yaml";
import {example,reference} from "../helpers/core-reference.mjs";
import {call,catalog,ready} from "../helpers/core-public.mjs";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";
import {temp} from "../helpers/packed.mjs";

const {runOpenSpec}=await installedModule("application/core-openspec");
const {readPreparation,experimentCoverage}=await installedModule("kernel/planning/index");
const {digest}=await installedModule("kernel/hash");
const commands=Array.from(reference.matchAll(/`openspec ([^`]+)`/g),m=>m[1].split(" "));
assert.deepEqual(commands.map(args=>args.join(" ")),[
  "new change add-catalog","instructions apply --change add-catalog --json",
  "validate add-catalog --type change --strict --json","new change add-catalog --schema planstage",
  "validate catalog --type spec --strict --json","validate --archived --json"
]);
const [create,instructions,validate,custom,validateSpec,archived]=commands;
const id="add-catalog",path="openspec/changes/"+id+"/";
const read=(root,name)=>readFileSync(join(root,name),"utf8");
const rejection=(result,code)=>{
  assert.equal(result.status,"BLOCKED",JSON.stringify(result.reasons??[]));
  assert.ok(result.reasons.some(r=>r.code===code),JSON.stringify(result.reasons??[]));
};
function newChange(root,home,args) {
  rmSync(join(root,path),{recursive:true});
  const cli=join(temp,"node_modules/@fission-ai/openspec/bin/openspec.js");
  const reply=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:"utf8",timeout:30000,
    env:{HOME:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,OPENSPEC_TELEMETRY:"0",CI:"1"}});
  assert.equal(reply.status,0,reply.stderr);
  assert.match(reply.stdout+reply.stderr,/add-catalog/);
  return parse(read(root,path+".openspec.yaml"));
}
const reviews=()=>({authors:["alice"],authorsComplete:true,reviewsComplete:true,reviews:[]});
const voice=(target,principal)=>({target,principal,id:principal,source:"user",type:"architecture",
  decision:"approved",authorized:true,independent:true,at:new Date().toISOString()});

test("C01 shop допускает три работы, сохраняет обязательное ревью при автоматической приёмке",async t=>{
  const config=example(1);
  const {request,root,put,open,options}=await catalog(t,config);
  options.projectBinding.project="shop";
  const revisionFacts=reviews();
  const api=open({revisionFacts});
  const units=["A","B","C","D"].map(id=>({id,kind:"stage",criterion:"Готово",paths:["src/"+id]}));
  put(path+"tasks.md","## 1. Каталог\n"+units.map((u,i)=>"- [ ] 1."+(i+1)+" "+u.id+" Работа").join("\n"));
  request.graph.units=units;
  assert.equal(ready(await api.preview(request)).effective.settings.acceptance.mode,"manual");
  request.graph.settings={acceptance:{mode:"automatic"}};
  const attached=await call(api,request);
  assert.equal(attached.effective.settings.acceptance.mode,"automatic");
  const activate={id,action:"activate",expected:attached.stamp};
  const {scope,operationId,digest}=ready(await api.preview(activate));
  const confirm=()=>api.apply({...activate,operationId,digest});
  rejection(await confirm(),"QUORUM_MISSING");
  revisionFacts.reviews=[voice(scope.target,"bob")];
  const {stamp:expected}=ready(await confirm());
  for(const unit of ["A","B","C","D"]) {
    const client=open({revisionFacts,actor:{id:"alice",session:unit,workspace:unit}});
    const input={action:"claim",id,unit,expected};
    if(unit==="D") rejection(await client.preview(input),"SLOT_LIMIT");
    else await call(client,input);
  }
  const leases=ready(await api.read({id,action:"registry"})).registry.entries;
  assert.deepEqual(leases.flatMap(row=>row.scope.paths).sort(),["src/A","src/B","src/C"]);
  assert.equal(parse(read(root,".planstage/core.yaml")).coordination.leaseSeconds,1800);
});

test("C08 ослабление settings.review.plan требует обоих прежних независимых голосов",async t=>{
  const {request,open}=await catalog(t);
  const revisionFacts=reviews(),api=open({revisionFacts});
  Object.assign(request.graph,example(8));
  const attached=await call(api,request);
  const activation={id,action:"activate",expected:attached.stamp};
  const view=ready(await api.preview(activation));
  revisionFacts.reviews=["bob","carol"].map(name=>voice(view.scope.target,name));
  const active=ready(await api.apply({...activation,operationId:view.operationId,digest:view.digest}));
  const graph=example(8);
  graph.settings.review.plan.quorum=1;
  const revise={action:"revise",id,expected:active.stamp,graph};
  const {operationId,digest,scope}=ready(await api.preview(revise));
  const apply=()=>api.apply({...revise,operationId,digest});
  revisionFacts.reviews=["bob","alice"].map(name=>voice(scope.target,name));
  rejection(await apply(),"QUORUM_MISSING");
  revisionFacts.reviews[1]={...voice(scope.target,"carol"),source:"github"};
  rejection(await apply(),"QUORUM_MISSING");
  revisionFacts.reviews[1]=voice(scope.target,"carol");
  assert.equal(ready(await apply()).stamp.revision,active.stamp.revision+1);
});

async function apiDelivery(confirmed) {
  const missing=await confirmed.read({id,action:"delivery"});
  assert.equal(missing.status,"UNKNOWN");
  const [part]=missing.parts;
  const output="b".repeat(40);
  const delivery={kind:"delivery",id:"mr-api",target:"main",source:"gitlab",server:"git.example.invalid",
    part:part.id,basis:part.basis,units:part.units,results:part.results,author:"alice",authorVerified:true,
    position:part.position,input:"a".repeat(40),output,authorized:true,revoked:false,complete:true,
    observedAt:new Date().toISOString(),integrated:true,reachable:true,preserved:true};
  return {targetHeads:{main:output},evidence:[delivery]};
}

test("C10 C11 C14 этапы из tasks.md, резервы files и допуск после поставки API",async t=>{
  const {request,put,api,open,options,root}=await catalog(t,{coordination:example(1).coordination});
  put(path+"tasks.md",example(11));
  Object.assign(request.graph,example(10),example(14));
  const draft=await call(api,request);
  assert.equal(read(root,path+"tasks.md"),example(11));
  const {stamp}=await call(api,{id,action:"activate",expected:draft.stamp});
  const revised=await call(api,{id,action:"revise",expected:stamp,graph:{settings:{acceptance:{mode:"automatic"}}}});
  assert.equal(revised.stamp.revision,stamp.revision+1);
  const state=ready(await api.read({id,action:"status"}));
  assert.deepEqual(state.waits.edges.map(e=>[e.from.revision,e.to.revision]),[[revised.stamp.revision,revised.stamp.revision]]);
  const first={id,unit:"S-01",expected:revised.stamp};
  await call(api,{...first,action:"claim"});
  const started=await call(api,{...first,action:"begin"});
  put("src/api/items","Tea");
  const criteria={"S-01":true,"S-02":true};
  const confirmed=open({finishFacts:{criteria}});
  const done=await call(confirmed,{...first,action:"finish",expected:started.stamp});
  const claim={id,unit:"S-02",action:"claim",expected:done.stamp};
  assert.equal((await confirmed.preview(claim)).reasons[0].code,"DELIVERY_MISSING");
  const workFacts=await apiDelivery(confirmed);
  const second=open({finishFacts:{criteria},workFacts,actor:{...options.actor,session:"two"}});
  await call(second,claim);
  const status=ready(await second.read({id,action:"status"}));
  assert.deepEqual(status.plan.units.map(row=>row.paths),[["src/api"],["src/ui"]]);
  assert.equal(read(root,path+"tasks.md"),example(11).replace("[ ]","[x]"));
});

test("C04 исследование reset, оба наблюдения и отрицательный вывод",async t=>{
  const {request,root,put,api}=await catalog(t);
  request.graph=example(4);
  const [heading,first,second]=reference.match(/В `tasks.md` под `([^`]+)` запишите пункты `([^`]+)` и `([^`]+)`/).slice(1);
  put(path+"tasks.md",[heading,first,second].join("\n")+"\n");
  put(path+"proposal.md",read(root,path+"proposal.md")+"\n## reset\nВернулся ли товар после сброса?\n");
  const draft=await call(api,request);
  await call(api,{id,action:"activate",expected:draft.stamp});
  const plan=parse(read(root,path+"stages.yaml"));
  assert.deepEqual(plan.units.slice(1).map(u=>u.paths[0]),["experiments/catalog/input","experiments/catalog/results"]);
  const view=ready(await readPreparation({root},id,plan)).value;
  const rows=["on","reset"].map(scenario=>({scenario,check:"C-01",question:"Q-01",revision:view.experiments[0].revision,
    confirmed:true,observation:"Из [1,2] остался [1]",basis:"experiments/catalog/results/"+scenario,
    conclusion:scenario==="on"?"Фильтр применён":"Товар 2 не вернулся"}));
  assert.equal(experimentCoverage(view,rows.slice(0,1))[0].scenario,"reset");
  assert.deepEqual(experimentCoverage(view,rows),[]);
});

test("C03 явный выбор planstage, инструкция, два файла и проверка архива при потере схемы",async t=>{
  const {root,put,api,request}=await catalog(t);
  const home=temporaryProject(t).root;
  const config=read(root,"openspec/config.yaml");
  const artifact=(id,generates,requires=[])=>({id,description:id,generates,template:"list.md",requires});
  const schema={name:"planstage",description:"Plan",version:1,artifacts:[
    artifact("proposal","proposal.md"),artifact("specs","specs/**/spec.md",["proposal"]),
    artifact("design","design.md",["proposal"]),artifact("stages","stages.yaml",["design","specs"]),
    artifact("tasks","stages/*/tasks.md",["stages"])],...example(3)};
  const file="openspec/schemas/planstage/schema.yaml";
  put(file,JSON.stringify(schema));
  put("openspec/schemas/planstage/templates/list.md","## Work\n");
  assert.equal(newChange(root,home,custom).schema,"planstage");
  assert.equal(read(root,"openspec/config.yaml"),config);
  put(path+"proposal.md","## Why\nCatalog API\n");
  put(path+"design.md","## Design\nCatalog API\n");
  put(path+"specs/catalog/spec.md","## ADDED Requirements\n");
  request.graph=example(10);
  for(const key of ["S-01","S-02"]) put(path+"stages/"+key+"/tasks.md","- [ ] "+key+" Реализовать\n");
  await call(api,request);
  const apply=ready(await runOpenSpec(root,instructions,id,home)).value;
  assert.equal(apply.instruction,schema.apply.instruction.trim());
  assert.deepEqual(apply.tasks.map(task=>task.sourcePath).sort(),["S-01","S-02"].map(stage=>join(root,path,"stages",stage,"tasks.md")));
  const dir="openspec/changes/archive/2026-12-17-"+id+"/";
  put("openspec/changes/archive/.keep","");
  renameSync(join(root,path),join(root,dir));
  const check=()=>runOpenSpec(root,archived,undefined,home);
  rejection(await check(),"ARCHIVE_INVALID");
  const lists=["S-01","S-02"].map(key=>dir+"stages/"+key+"/tasks.md");
  for(const open of [...lists,null]) {
    for(const list of lists) {
      const body=read(root,list);
      put(list,list===open?body.replace("[x]","[ ]"):body.replace("[ ]","[x]"));
    }
    if(open) rejection(await check(),"ARCHIVE_INVALID");
    else assert.equal(ready(await check()).value.items[0].valid,true);
  }
  for(const list of lists) put(list,read(root,list).replace("[x]","[ ]"));
  rmSync(join(root,file));
  assert.equal(ready(await check()).value.items[0].valid,true);
  put(dir+"tasks.md","- [ ] Still incomplete\n");
  rejection(await check(),"ARCHIVE_INVALID");
});

test("A1 C05 C06 C07 C17 от add-catalog и решения A-02 до публикации Product list",async t=>{
  const {root,put,request,open}=await catalog(t);
  const home=temporaryProject(t).root;
  assert.equal(newChange(root,home,create).schema,"spec-driven");
  const {preparation}=example(5);
  const [decision]=preparation.decisions;
  const proposal="# Change: Catalog\n\n## Why\nCustomers need a product list.\n\n## What Changes\nAdd the list.\n"+
    "\n## Capabilities\n\n### New Capabilities\n- `catalog`: Create API\n"+
    "\n## reset\nЧто происходит после сброса фильтра?\n"+decision.choice+". "+decision.reason+".\n";
  put(path+"proposal.md",proposal);
  const proofs={sources:[{ref:decision.basis[0],confirmed:true,sha256:digest("Product missing after reset")}]};
  const prepare=proofs=>readPreparation({root,proofs},id,{preparation});
  assert.equal((await prepare()).status,"UNKNOWN");
  const accepted=ready(await prepare(proofs)).value;
  assert.ok(accepted.available.includes("specs"));
  proofs.decisions=accepted.basis;
  put(path+"design.md","## Context\nCatalog API design\n");
  const rule="### Requirement: Product list\nThe API SHALL return all products after reset.\n\n"+
    "#### Scenario: reset\n- **WHEN** the filter is cleared\n- **THEN** all products are visible\n";
  const delta="## Purpose\nThe catalog lets customers find products and return to the full list after filtering.\n\n"+
    "## ADDED Requirements\n\n"+rule;
  put(path+"specs/catalog/spec.md",delta);
  put(path+"tasks.md",example(6));
  const run=(args,subject=id)=>runOpenSpec(root,args,subject,home);
  const other="openspec/specs/add-catalog/spec.md";
  put(other,"# Invalid specification\n");
  const valid=ready(await run(validate)).value.items[0];
  assert.deepEqual([valid.id,valid.type,valid.valid],[id,"change",true]);
  rejection(await run(["validate",id,"--type","spec","--strict","--json"]),"OPENSPEC_INVALID");
  rmSync(join(root,"openspec/specs/add-catalog"),{recursive:true});
  const reply=ready(await run(instructions)).value;
  assert.equal(reply.taskTrackingConfigured,true);
  assert.deepEqual(reply.unavailableTrackingFiles??[],[]);
  assert.equal(reply.progress.total,3);
  assert.equal(reply.progress.total,reply.tasks.length);
  const graph=request.graph={...example(7),...example(17),preparation};
  const api=open({proofs});
  put(path+"tasks.md",example(6)+"- [ ]\n");
  rejection(await api.preview(request),"TASK_PROGRESS");
  put(path+"tasks.md",example(6));
  const draft=await call(api,request);
  assert.equal(read(root,path+"tasks.md"),example(6));
  const materials=ready(await api.read({id,action:"status"})).materials;
  assert.deepEqual(materials.map(r=>[r.unitId,r.group]),[["T-01","1"],["T-02","2"],["T-03","2"]]);
  const activate={id,action:"activate",expected:draft.stamp};
  const failed=await api.preview(activate);
  rejection(failed,"PREPARATION_INCOMPLETE");
  assert.match(failed.reasons[0].message,/Q-02/);
  decision.affects=[{kind:"delta",id:"D-01"}];
  const active=await call(api,{...activate,graph});
  assert.equal(active.stamp.revision,draft.stamp.revision+1);
  const state=ready(await api.read({id,action:"status"}));
  assert.deepEqual(state.waits.edges.map(e=>[e.from.revision,e.to.revision]),Array(2).fill([active.stamp.revision,active.stamp.revision]));
  const criteria=Object.fromEntries(graph.units.map(unit=>[unit.id,true]));
  put("src/api/items.ts",`
    const items=[{name:"Tea",stock:true},{name:"Coffee",stock:false}];
    const list=filter=>items.filter(item=>!filter || item.stock).map(item=>item.name);
    console.log(JSON.stringify([list(false),list(true),list(false)]));
  `);
  const facts={result:digest("Catalog")};
  const host={environment:"local",platform:"host"};
  const runners={"C-01":{version:"1",targets:[host],run:()=>{
    const observed=execFileSync(process.execPath,["src/api/items.ts"],{cwd:root,env:{HOME:home},encoding:"utf8"});
    assert.deepEqual(JSON.parse(observed),[["Tea","Coffee"],["Tea"],["Tea","Coffee"]]);
    return {complete:true,passed:true,selected:1,executed:1,skipped:0,failed:0,observed,
      artifact:"src/api/items.ts",performer:"alice",limitations:"Local catalog",procedure:"Filter and reset",
      cases:[{...host,delta:"D-01",scenario:"reset",observed,passed:true,basis:"src/api/items.ts",method:"Filter and reset"}]};
  }}};
  const {observations}=await call(open({proofs,runners,outcomeFacts:facts}),{action:"verify",id,expected:active.stamp});
  const confirmed=observations=>open({proofs,runners,finishFacts:{criteria,observations},evidence:observations,
    outcomeFacts:facts,publication:{authorize:(_,route)=>route.mode==="local",assess:()=>facts}});
  const client=confirmed(observations);
  let expected=active.stamp;
  for(const unit of ["T-01","T-02","T-03"]) {
    expected=(await call(client,{action:"finish",id,unit,expected})).stamp;
  }
  const spec="openspec/specs/catalog/spec.md";
  assert.equal(existsSync(join(root,spec)),false);
  // У родителя T-01 нет paths. Перенос в архив меняет вход C-01.
  const complete={action:"complete",id,expected};
  const {operationId,digest:hash,bundle}=ready(await client.preview(complete));
  const pending=await client.apply({...complete,operationId,digest:hash});
  assert.equal(pending.status,"UNKNOWN");
  assert.equal(pending.reasons[0].code,"INPUT_CHANGED");
  assert.equal(pending.receipt,undefined);
  const fresh=await call(client,{action:"verify",id,expected});
  assert.notEqual(fresh.observations[0].input,observations[0].input);
  const closed=ready(await confirmed(fresh.observations).recover({operationId,digest:hash,expected}));
  assert.ok(closed.receipt);
  assert.equal(read(root,"openspec/changes/archive/"+bundle.archivedAs+"/tasks.md"),example(6).replaceAll("[ ]","[x]"));
  assert.ok(read(root,spec).includes(rule.trim()));
  const item=ready(await run(validateSpec,"catalog")).value.items[0];
  assert.deepEqual([item.type,item.id,item.valid],["spec","catalog",true]);
});

test("C02 C06 C07 после finish API справка доступна сразу, интерфейс ждёт MR",async t=>{
  const {request,put,open,root}=await catalog(t);
  put(path+"tasks.md",example(6));
  Object.assign(request.graph,example(2),example(7));
  const runners={"C-01":{version:"1",run:()=>({
    complete:true,passed:true,observed:read(root,"src/api/items.ts"),selected:1,executed:1,failed:0,skipped:0
  })}};
  const api=open({runners});
  const draft=await call(api,request);
  const {stamp}=await call(api,{id,action:"activate",expected:draft.stamp});
  const started=await call(api,{id,action:"begin",unit:"T-01",expected:stamp});
  put("src/api/items.ts","export const items = ['Tea'];");
  const {observations}=await call(api,{id,action:"verify",expected:started.stamp});
  const finishFacts={observations,criteria:{"T-01":true,"S-01":true}};
  const confirmed=open({runners,finishFacts});
  const done=await call(confirmed,{id,action:"finish",unit:"T-01",expected:started.stamp});
  const state=ready(await confirmed.read({id,action:"status"}));
  assert.equal(state.progress["T-01"],"done");
  assert.equal(state.progress["S-01"],"done");
  assert.equal(read(root,path+"tasks.md"),example(6).replace("[ ]","[x]"));
  const begin={id,action:"begin",expected:done.stamp,unit:"T-02"};
  assert.equal((await confirmed.preview(begin)).reasons[0].code,"DELIVERY_MISSING");
  assert.equal(ready(await confirmed.read({id,action:"next"})).choice.id,"T-03");
  ready(await confirmed.preview({...begin,unit:"T-03"}));
  const workFacts=await apiDelivery(confirmed);
  const admitted=open({runners,finishFacts,workFacts});
  assert.equal((await call(admitted,begin)).canEdit,true);
});
