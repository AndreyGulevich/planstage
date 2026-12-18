import assert from "node:assert/strict";
import test from "node:test";
import {installedModule} from "../helpers/openspec.mjs";

const {buildWaits,compareSplitWaits}=await installedModule("kernel/decision/waits");
const {deliveryParts}=await installedModule("kernel/decision/delivery");
const ready=r=>{assert.equal(r.status,"READY",JSON.stringify(r.reasons));return r.value};
const blocked=r=>{assert.equal(r.status,"BLOCKED");return r.reasons[0]};
const stage=(id,fields={})=>({id,kind:"stage",...fields});
const task=(id,fields={})=>({id,kind:"task",...fields});
const direct={strategy:"stage",provider:"git",target:"main"};
const epic={...direct,epic:"feature/catalog",stageTarget:"feature/catalog",epicMerge:"mr"};
const plan=(units,delivery=direct,id="A")=>({project:"shop",store:"local",id,generation:1,revision:2,units,
  settings:{execution:{dependency:"done"},delivery}});
const ref=(p,id,kind="task")=>({key:{project:p.project,store:p.store,id:p.id,generation:p.generation},revision:p.revision,id,kind});
const link=(from,to,condition="done")=>({type:"depends-on",from,to,condition,source:"registry"});

test("P14 общий путь цикла, обратные связи и независимая C",()=>{
  const a=plan([task("T-01"),task("T-02",{dependsOn:["T-01"]}),stage("C",{basis:["T-02"]})]);
  const b=plan([stage("S"),task("T-01")],direct,"B");
  a.workspacePlans=[b];
  const first=link(ref(a,"T-01"),ref(b,"T-01"));
  const last=link(first.to,ref(a,"T-02"));
  const cycle=blocked(buildWaits(a,[first,last]));
  assert.deepEqual(cycle.path,["A/T-02","A/T-01","B/T-01","A/T-02"]);
  assert.equal(cycle.events[0].key.project,"shop");
  const graph=ready(buildWaits(a,[first,{...last,type:"related-to"}]));
  assert.deepEqual(graph.blocks,[{...first,type:"blocks",from:first.to,to:first.from}]);
  assert.ok(!graph.edges.some(e=>e.from.id==="C"));
  assert.equal(buildWaits(a,[{...first,source:null}]).status,"UNKNOWN");
  assert.equal(buildWaits(a,[{...first,to:{...first.to,revision:1}}]).status,"UNKNOWN");
  delete a.workspacePlans;
  assert.equal(buildWaits(a,[first]).status,"UNKNOWN");
});

test("N16 N17 N18 R13 R18 условие связи и необязательная работа",()=>{
  const a=plan([task("B",{assignee:"me",dependsOn:[{id:"A",condition:"done"}]}),stage("C"),task("A",{required:false})]);
  a.settings.execution.dependency="delivered";
  const [edge]=ready(buildWaits(a,[])).edges;
  assert.equal(edge.condition,"done");
  assert.equal(edge.to.id,"A");
  assert.equal(a.units.at(-1).required,false);
  a.units.reverse();
  assert.deepEqual(ready(buildWaits(a,[])).edges,[edge]);
  a.units.at(-1).dependsOn=["A"];
  a.settings.delivery={strategy:"none"};
  blocked(buildWaits(a,[]));
  a.units.at(-1).dependsOn=[{id:"A",condition:"merged"}];
  blocked(buildWaits(a,[]));
});

test("N19 обязательное покрытие необязательной работы, пустая группа и общая поставка",()=>{
  const a=plan([task("A",{required:false}),stage("B",{dependsOn:[{id:"A",condition:"delivered"}]}),task("C",{required:false})]);
  const [part]=ready(buildWaits(a,[])).edges[0].parts;
  assert.equal(part.id,"plan");
  assert.deepEqual(part.results,["A"]);
  assert.deepEqual(ready(deliveryParts(a,"plan")).map(p=>p.id),["B"]);
  a.units[0].parent="B";
  blocked(buildWaits(a,[]));
  delete a.units[0].parent;
  a.units[0].kind="group";
  blocked(buildWaits(a,[]));
  a.units[0].kind="stage";
  a.units[0].required=true;
  for(const delivery of [{...direct,strategy:"plan"},{...direct,strategy:"group",groups:[["A","B"]]},
    {...direct,strategy:"incremental",parts:["one","two"]}]) {
    a.settings.delivery=delivery;
    blocked(buildWaits(a,[]));
  }
});

test("N20 N22 P40 четыре маршрута этапов, цели и итоговая интеграция",()=>{
  for(const provider of ["git","gitlab"]) for(const route of [direct,epic,{...epic,epicMerge:"none"}]) {
    const a=plan([stage("S1"),stage("S2",{dependsOn:[{id:"S1",condition:"delivered"}]})],
      {...route,provider,targets:[{id:"stable",required:true},{id:"preview"}]});
    const [part]=ready(buildWaits(a,[])).edges[0].parts;
    assert.deepEqual(part.targets,[route.stageTarget??"main","stable"]);
    assert.equal(part.provider,provider);
    assert.deepEqual(part.results,["S1"]);
    const all=ready(deliveryParts(a,"plan"));
    assert.equal(all.length,route.epicMerge==="mr"?3:2);
    if(all.length===3) assert.deepEqual(all[2].targets,["main"]);
  }
  for(const id of ["main","refs/heads/main","refs/heads/feature/catalog"])
    blocked(deliveryParts(plan([stage("S")],{...epic,targets:[{id,required:true}]}),"S"));
});

test("N26 поставка до закрытия, публикация чужого изменения и цикл собственной приёмки",()=>{
  const a=plan([stage("S")]);
  const b=plan([stage("S")],epic,"B");
  a.workspacePlans=[b];
  const delivery=link(ref(a,"S","stage"),ref(b,"S","stage"),"delivered");
  assert.equal(ready(buildWaits(a,[delivery])).edges[0].parts.length,1);
  b.requirements=[{id:"D-01",area:"API",units:["S"]}];
  const published=link(delivery.from,ref(b,"API","specification"),"published");
  assert.equal(ready(buildWaits(a,[published])).edges[0].waitFor,"closed");
  const cycle=blocked(buildWaits(a,[published,link(delivery.to,delivery.from)]));
  assert.ok(cycle.events.some(e=>e.kind==="specification" && e.id==="API" && e.event==="published"));
  assert.ok(cycle.events.some(e=>e.kind==="plan" && e.id==="B" && e.event==="closed"));
  assert.match(cycle.message,/B\/API \(published\)/);
  blocked(buildWaits(a,[link(delivery.from,ref(a,"A","plan"),"accepted")]));
});

test("P13 свёртка разбиения выявляет потерю Desktop при тех же волнах",()=>{
  const a=plan([stage("Web"),stage("Desktop"),stage("Join",{dependsOn:["Web","Desktop"]})]);
  const b=plan([stage("W1"),stage("W2"),stage("Desktop"),stage("Join",{dependsOn:["W1","W2"]})]);
  const compare=()=>compareSplitWaits(a,b,{Web:["W1","W2"]});
  assert.match(blocked(compare()).message,/Desktop/);
  b.units.at(-1).dependsOn.push("Desktop");
  ready(compare());
  b.units.at(-1).dependsOn.pop();
  b.units.at(-1).dependsOn.push({id:"Desktop",condition:"delivered"});
  blocked(compare());
});

test("N19 составная необязательная работа и ближайший обязательный этап",()=>{
  const a=plan([stage("S"),stage("A",{parent:"S",required:false}),stage("B",{parent:"A"}),
    task("X",{parent:"B"}),task("Y",{parent:"A"}),task("Z",{parent:"A",required:false})]);
  assert.deepEqual(ready(deliveryParts(a,"A")).map(p=>p.results),[["Y"],["X"]]);
  assert.deepEqual(ready(deliveryParts(a,"Z")).map(p=>p.results),[["Y","Z"]]);
  a.units[4].dependsOn=[{id:"X",condition:"delivered"}];
  ready(buildWaits(a));
  a.units[4].dependsOn=[{id:"Z",condition:"delivered"}];
  blocked(buildWaits(a));
});

test("P13 каждая независимая часть наследует входы и нужна потребителю",()=>{
  const a=plan([stage("Base"),stage("Web",{dependsOn:["Base"]}),stage("Join",{dependsOn:["Web"]})]);
  const b=plan([stage("Base"),stage("W1",{dependsOn:["Base"]}),stage("W2"),stage("Join",{dependsOn:["W1"]})]);
  const compare=()=>compareSplitWaits(a,b,{Web:["W1","W2"]});
  blocked(compare());
  b.units[2].dependsOn=["Base"];
  blocked(compare());
  b.units.at(-1).dependsOn.push("W2");
  ready(compare());
  b.units[2].dependsOn=["W1"];
  b.units.at(-1).dependsOn=["W2"];
  ready(compare());
});

test("N19 в групповой поставке можно явно привязать отдельную необязательную часть plan",()=>{
  const a=plan([task("A",{required:false}),stage("B",{dependsOn:[{id:"A",condition:"delivered"}]})],
    {...direct,strategy:"group",groups:[["B"],["plan"]]});
  assert.deepEqual(ready(buildWaits(a)).edges[0].parts[0].results,["A"]);
  a.settings.delivery.groups=[["B"]];
  blocked(buildWaits(a));
});

test("N19 P14 внешний потребитель необязательной работы plan в группе",()=>{
  const a=plan([stage("S")]);
  const b=plan([stage("B"),task("A",{required:false})],
    {...direct,strategy:"group",groups:[["B"],["plan"]]},"B");
  a.workspacePlans=[b];
  const delivery=link(ref(a,"S","stage"),ref(b,"A"),"delivered");
  const second=link(delivery.from,ref(b,"B","stage"),"delivered");
  const graph=ready(buildWaits(a,[delivery,second]));
  assert.deepEqual(graph.edges.map(e=>e.parts.map(p=>p.results)),[[["A"]],[["B"]]]);
  b.settings.delivery.groups=[["B"]];
  blocked(buildWaits(a,[delivery]));
});

test("P14 опубликованный контракт и частичная приёмка требования до закрытия",()=>{
  const a=plan([stage("Client")]);
  const b=plan([stage("API"),stage("Other")],direct,"B");
  a.workspacePlans=[b];
  b.contracts=[{id:"Public",units:["API"]}];
  b.requirements=[{id:"D-01",area:"catalog",units:["API"]}];
  const client=ref(a,"Client","stage");
  const contract=link(client,ref(b,"Public","contract"),"published");
  const accepted=link(client,ref(b,"D-01","requirement"),"accepted");
  const other=link(ref(b,"Other","stage"),client);
  const graph=ready(buildWaits(a,[contract,accepted,other]));
  assert.deepEqual(graph.edges.map(e=>e.waitFor),["published","accepted","done"]);
  for(const edge of [contract,accepted]) {
    const cycle=blocked(buildWaits(a,[edge,link(ref(b,"API","stage"),client)]));
    assert.ok(cycle.events.some(e=>e.id===edge.to.id && e.event===edge.condition));
    blocked(buildWaits(a,[{...edge,to:{...edge.to,id:"missing"}}]));
  }
  b.contracts[0].units=["missing"];
  blocked(buildWaits(a,[contract]));
  delete b.contracts;
  assert.equal(buildWaits(a,[contract]).status,"UNKNOWN");
});

test("Редакция исполнения обновляет оба представления связей только на стороне текущего плана",()=>{
  const a=plan([stage("A"),stage("Client",{dependsOn:["A"]})]);
  const b=plan([stage("API"),stage("Other",{dependsOn:["API"]})],direct,"B");
  a.workspacePlans=[b];
  const dependency=link(ref(a,"Client","stage"),ref(b,"API","stage"));
  const incoming=link(ref(b,"Other","stage"),ref(a,"A","stage"));
  const graph=ready(buildWaits(a,[dependency,incoming],3));
  assert.deepEqual(graph.edges.map(({from,to})=>[from.id,from.revision,to.id,to.revision]),[
    ["Client",3,"A",3],["Other",2,"API",2],["Client",3,"API",2],["Other",2,"A",3]]);
  assert.equal(dependency.from.revision,2);
  assert.equal(incoming.to.revision,2);
  assert.deepEqual(graph.blocks.map(({from,to})=>[from,to]),graph.edges.slice(2).map(({from,to})=>[to,from]));
  const stale={...dependency,from:{...dependency.from,revision:3}};
  assert.equal(buildWaits(a,[stale],3).status,"UNKNOWN");
  assert.equal(buildWaits(a,[{...dependency,to:{...dependency.to,revision:1}}],3).status,"UNKNOWN");
});
