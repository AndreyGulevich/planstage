import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync,cpSync} from "node:fs";
import {join} from "node:path";
import {parse} from "yaml";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const {prepareChange,applyChange}=await installedModule("application/core-create");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const {createStateClient}=await installedModule("kernel/revisions");
const {localRevisionSource}=await installedModule("kernel/store");
const {policyProof}=await installedModule("kernel/project");
const {sha256}=await installedModule("kernel/hash");
const {reviewRevision,revisionAdmission}=await installedModule("kernel/decision/review");
const {expectedScenarios,revisionHistory}=await installedModule("kernel/lifecycle");
const {resolveSettings}=await installedModule("kernel/settings");
const {digest}=await installedModule("kernel/hash");
const ready=r=>{ assert.equal(r.status,"READY",JSON.stringify(r.reasons)); return r.value; };
const fail=(r,code,status="BLOCKED")=>{
  assert.equal(r.status,status,JSON.stringify(r.reasons??[]));
  assert.ok(r.reasons.some(v=>v.code===code),JSON.stringify(r.reasons));
};
const stage={id:"S",kind:"stage",criterion:"Catalog shown"};
const architecture=quorum=>({type:"architecture",source:"user",independent:true,quorum,actions:["activate"]});
const code={type:"code",independent:true,source:"user",actions:["accept","complete"]};
const review=quorum=>({rules:[architecture(quorum),code]});
const votes=(target,...people)=>people.map(principal=>({target,principal,id:principal,source:"user",
  type:"architecture",decision:"approved",authorized:true,independent:true,at:"2025-01-01T00:00:00Z"}));
const proposal="# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n";
const request=(expected,action="revise",fields={})=>({id:expected.id,expected,action,...fields});
const preview=async(o,input)=>ready(await prepareRevision(o,input));
const confirm=(o,p)=>applyRevision(o,{...p.input,digest:p.digest,operationId:p.operationId});
function configure(root,source,constraints) {
  const config={version:4,project:"shop",constraints};
  const text=JSON.stringify(config);
  mkdirSync(join(root,".planstage"),{recursive:true});
  writeFileSync(join(root,".planstage/core.yaml"),text);
  const options={root,archiveFacts:{required:true},actor:{id:"alice",principal:"alice"},projectBinding:{root,store:root,project:"shop",projectHash:sha256(text)},
    revisionFacts:{authors:["alice"],authorsComplete:true,reviews:[],reviewsComplete:true}};
  options.state=createStateClient({root,source,project:"shop",store:"main",policyHash:policyProof(options,config)});
  return options;
}
async function draft(t,graph={},source) {
  const f=temporaryProject(t);
  const {root,put,id}=f;
  put(".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put("proposal.md",proposal);
  put("design.md","## Context\nCatalog API design\n");
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n");
  const o=configure(root,source);
  const input={id,action:"attach",graph:{units:[stage],noDeltaReason:"Internal change",...graph}};
  const {operationId,digest}=ready(await prepareChange(o,input));
  const {stamp}=ready(await applyChange(o,{...input,operationId,digest}));
  const read=()=>parse(readFileSync(join(f.changeDir,"stages.yaml"),"utf8"));
  return {...f,o,stamp,read};
}
async function activate(o,stamp,...people) {
  const p=await preview(o,request(stamp,"activate"));
  o.revisionFacts.reviews=votes(p.scope.target,...people);
  return ready(await confirm(o,p)).stamp;
}

test("N29 N30 ручная замена не отменяет два голоса activate, ревью кода отдельно",async t=>{
  const {o,stamp,read,put}=await draft(t,{settings:{review:review(2)}});
  const before=await activate(o,stamp,"bob","carol");
  const next=read();
  next.settings.review=review(1);
  put("stages.yaml",JSON.stringify(next));
  const p=await preview(o,request(before));
  assert.equal(p.scope.groups.length,1);
  assert.equal(p.scope.groups[0].rules[0].quorum,2);
  o.revisionFacts.reviews=votes(p.scope.target,"bob");
  fail(await confirm(o,p),"QUORUM_MISSING");
  const saved=ready(await o.state.read(before));
  assert.equal(saved.revision,before.revision);
  assert.equal(saved.intent,before.intent);
  o.revisionFacts.reviews=votes(p.scope.target,"bob","carol");
  const result=ready(await confirm(o,p));
  assert.equal(result.stamp.revision,before.revision+1);
  assert.deepEqual(ready(await confirm(o,p)).stamp,result.stamp);
  put("proposal.md",proposal+"\nFaster.\n");
  const after=await preview(o,request(result.stamp));
  assert.equal(after.scope.groups[0].rules[0].quorum,1);
  fail(await confirm(o,after),"QUORUM_MISSING");
});

test("B3. Поздний спорный голос не позволяет снизить кворум по прежнему просмотру",async t=>{
  const {o,stamp}=await draft(t,{settings:{review:review(2)}});
  const before=await activate(o,stamp,"bob","carol");
  const p=await preview(o,request(before,"revise",{graph:{settings:{review:review(1)}}}));
  const [bob,carol,dana]=votes(p.scope.target,"bob","carol","dana");
  const refusal={...carol,decision:"rejected",at:"2025-01-02T00:00:00Z"};
  const conflict={...refusal,unavailable:true};
  o.revisionFacts.reviews=[bob,carol,refusal];
  fail(await confirm(o,p),"APPROVAL_REJECTED");
  for(const reviews of [[bob,carol,conflict],[conflict,carol,bob]]) {
    o.revisionFacts.reviews=reviews;
    fail(await confirm(o,p),"APPROVAL_INCOMPLETE","UNKNOWN");
    assert.equal(ready(await o.state.read(before)).revision,before.revision);
  }
  o.revisionFacts.reviews=[bob,carol,conflict,dana];
  assert.equal(ready(await confirm(o,p)).stamp.revision,before.revision+1);
});

test("N11 две копии предлагают разные правки, N32 изменение предложения до записи",async t=>{
  const source=localRevisionSource(temporaryProject(t).root);
  const {root,o,stamp,put}=await draft(t,{settings:{review:review(1)}},source);
  const before=await activate(o,stamp,"bob");
  const copy=temporaryProject(t);
  cpSync(join(root,"openspec"),join(copy.root,"openspec"),{recursive:true});
  const other=configure(copy.root,source);
  const a=await preview(o,request(before,"revise",{graph:{settings:{review:review(2)}}}));
  copy.put("proposal.md",proposal+"\nTest.\n");
  const b=await preview(other,request(before));
  other.revisionFacts.reviews=votes(b.scope.target,"bob");
  copy.put("proposal.md",proposal+"\nMore.\n");
  fail(await confirm(other,b),"STALE_PROPOSAL");
  copy.put("proposal.md",proposal+"\nTest.\n");
  o.revisionFacts.reviews=votes(a.scope.target,"bob");
  const updated=ready(await confirm(o,a));
  assert.equal(updated.stamp.revision,before.revision+1);
  fail(await confirm(other,b),"STALE_REVISION");
  assert.deepEqual(ready(await other.state.read(before)),updated.stamp);
  put("proposal.md",proposal+"\nTest.\n");
  assert.equal((await preview(o,request(updated.stamp))).scope.groups[0].rules[0].quorum,2);
  const {previewClosure}=await installedModule("kernel/closure");
  fail(await previewClosure(other,b.expected),"STALE_REVISION");
  cpSync(join(root,"openspec"),join(copy.root,"openspec"),{recursive:true});
  const fresh=await preview(other,request(updated.stamp));
  assert.notEqual(fresh.scope.target,b.scope.target);
  other.revisionFacts.reviews=votes(fresh.scope.target,"bob");
  fail(await confirm(other,fresh),"QUORUM_MISSING");
  other.revisionFacts.reviews=votes(fresh.scope.target,"bob","carol");
  const read=source.read,prior=read();
  source.read=()=>{throw Error("offline");};
  const offline=await confirm(other,fresh);
  source.read=read;
  assert.equal(offline.status,"UNKNOWN");
  assert.deepEqual(read(),prior);
  const final=ready(await confirm(other,fresh));
  assert.equal(final.stamp.revision,before.revision+2);
});

test("N09 просмотр показывает сброс групп combined до записи manual",async t=>{
  const acceptance={mode:"combined",approvals:[{sources:["user"]}]};
  const {o,stamp,read}=await draft(t,{settings:{acceptance}});
  const p=await preview(o,request(stamp,"revise",{graph:{settings:{acceptance:{mode:"manual"}}}}));
  const [file]=p.diff;
  assert.equal(file.path,"stages.yaml");
  assert.deepEqual(parse(file.before).settings.acceptance,acceptance);
  assert.deepEqual(parse(file.after).settings.acceptance,{mode:"manual"});
  assert.deepEqual(read().settings.acceptance,acceptance);
  const current=ready(await confirm(o,p)).stamp;
  const patch=await preview(o,request(current,"revise",{graph:{settings:{acceptance:{require:[]}}}}));
  assert.deepEqual(parse(patch.diff[0].after).settings.acceptance,{mode:"manual",require:[]});
});

test("N14 ручная поставка без цели не даёт подтвердить вершину или CI",async t=>{
  const {o,stamp}=await draft(t);
  const check=delivery=>prepareRevision(o,request(stamp,"activate",{graph:{settings:{delivery}}}));
  const manual={strategy:"manual",provider:"manual"};
  ready(await check(manual));
  o.revisionFacts.deliveryCapabilities={stable:{preservation:true,jobs:{tests:true},allJobs:true}};
  const targets=[{id:"stable",required:true}];
  ready(await check({...manual,targets}));
  for(const rule of [{exactHead:true},{jobs:["tests"]},{workflow:{requireSuccessfulCI:true}}])
    fail(await check({...manual,targets,...rule}),"DELIVERY_CAPABILITY");
  for(const rule of [{exactHead:true},{jobs:["tests"]},{workflow:{requireSuccessfulCI:true}}])
    fail(await check({...manual,...rule}),"DELIVERY_CAPABILITY");
});

test("N14 проверка сохранности Git при exactHead false",async t=>{
  const {o,stamp}=await draft(t);
  const delivery={strategy:"stage",provider:"git",target:"main",exactHead:false};
  const check=patch=>prepareRevision(o,request(stamp,"activate",{graph:{settings:{delivery:{...delivery,...patch}}}}));
  ready(await check({}));
  const ci={jobs:["tests"]};
  const routes=o.revisionFacts.deliveryCapabilities={main:{jobs:{tests:true},preservation:false}};
  fail(await check(ci),"DELIVERY_CAPABILITY");
  fail(await check({}),"DELIVERY_CAPABILITY");
  routes.main={jobs:{tests:true}};
  fail(await check(ci),"DELIVERY_CAPABILITY","UNKNOWN");
  fail(await check({}),"DELIVERY_CAPABILITY","UNKNOWN");
  routes.main.preservation=true;
  ready(await check(ci));
  ready(await check({}));
  const manual={strategy:"manual",provider:"manual",target:"main"};
  routes.main.preservation=false;
  ready(await prepareRevision(o,request(stamp,"activate",{graph:{settings:{delivery:manual}}})));
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
});

test("N14 до активации проверяется возможность подтвердить сохранность и CI на новых вершинах",async t=>{
  const delivery={strategy:"stage",target:"main",provider:"git",exactHead:true,jobs:["tests"],
    workflow:{requireSuccessfulCI:true},targets:[{id:"stable",required:true},{id:"preview"}]};
  const {o,stamp}=await draft(t,{settings:{delivery}});
  const input=request(stamp,"activate");
  const check=()=>prepareRevision(o,input);
  fail(await check(),"DELIVERY_CAPABILITY","UNKNOWN");
  const yes={preservation:true,jobs:{tests:true},allJobs:true};
  const routes=o.revisionFacts.deliveryCapabilities={main:yes,stable:{preservation:false}};
  fail(await check(),"DELIVERY_CAPABILITY");
  routes.stable=yes;
  routes.main={...yes,jobs:{tests:false}};
  const noJob=await check();
  fail(noJob,"DELIVERY_CAPABILITY");
  assert.match(noJob.reasons[0].message,/задание CI «tests».*main/);
  routes.main={...yes,allJobs:false};
  fail(await check(),"DELIVERY_CAPABILITY");
  routes.main=yes;
  const p=ready(await check());
  routes.main={preservation:true};
  fail(await confirm(o,p),"DELIVERY_CAPABILITY","UNKNOWN");
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
  routes.main=yes;
  ready(await confirm(o,p));
});

test("N28 P34 правка черновика и переход от самостоятельного этапа к составному",async t=>{
  const {o,stamp,put,read}=await draft(t,{settings:{review:review(2)}});
  const edit=await preview(o,request(stamp,"revise",{graph:{settings:{review:{rules:[]}}}}));
  const updated=ready(await confirm(o,edit)).stamp;
  assert.equal(read().settings.review.rules.length,0);
  put("tasks.md","## 1. Catalog\n- [x] 1.1 S API\n");
  const active=await activate(o,updated);
  assert.notEqual(active.intent,updated.intent);
  const graph=read();
  graph.units.push({id:"T",kind:"task",criterion:"API",parent:"S"});
  put("stages.yaml",JSON.stringify(graph));
  fail(await prepareRevision(o,request(active)),"TASK_BINDING");
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 T API\n");
  fail(await prepareRevision(o,request(active)),"REVISION_MAP");
  const p=await preview(o,request(active,"revise",{mapping:{S:["T"]}}));
  assert.deepEqual(p.tasks.map(row=>[row.unitId,row.done]),[["T",false]]);
  const next=ready(await confirm(o,p)).stamp;
  const event=ready(await o.state.inspect(next)).events.at(-1);
  assert.deepEqual(event.mapping,{S:["T"]});
  assert.ok(event.invalidated.units.includes("T"));
});

test("N08 R14 смена constraints без правок плана, предел размера, два обязательных голоса",async t=>{
  const {o,stamp,root}=await draft(t);
  const p=await preview(o,request(stamp,"activate"));
  const constraints={execution:{size:{stage:{limit:4,mode:"hard"}}},review:{plan:{required:true,...architecture(2)}}};
  const next=configure(root,undefined,constraints);
  const version=ready(await o.state.project()).version;
  ready(await o.state.setPolicy(version,policyProof(next,{version:4,project:"shop",constraints})));
  assert.equal((await confirm(o,p)).status,"BLOCKED");
  const current=ready(await next.state.read(stamp));
  const input=request(current,"activate");
  fail(await prepareRevision(next,input),"SIZE_UNKNOWN","UNKNOWN");
  next.revisionFacts.sizes={S:{actual:5}};
  fail(await prepareRevision(next,input),"SIZE_LIMIT");
  next.revisionFacts.sizes.S.actual=4;
  const refreshed=await preview(next,input);
  next.revisionFacts.reviews=votes(refreshed.scope.target,"bob","alice");
  fail(await confirm(next,refreshed),"QUORUM_MISSING");
  next.revisionFacts.reviews=votes(refreshed.scope.target,"bob","carol");
  ready(await confirm(next,refreshed));
});

function model(graph) {
  const effective=ready(resolveSettings({version:4,project:"shop"},undefined,graph));
  const intent=digest(effective.graph);
  const stamp={project:"shop",store:"main",id:"catalog",generation:1,policyRevision:1,revision:1,stateVersion:1,intent};
  return {id:"catalog",graph:effective.graph,effective,stamp,status:"active",intent,policy:"policy",
    action:"revise",mapping:{},tasks:graph.units.map(u=>({unitId:u.id})),materials:[],facts:{}};
}
test("P16 N28 full, impact и manual учитывают снятые связи и обязательный минимум",()=>{
  const units=["A","B","C","D"].map(id=>({...stage,id}));
  const rule=id=>({...architecture(1),subject:{kind:"stage",id}});
  const requirements=[{id:"D1",area:"api",name:"Query",rule:"query",operation:"ADDED",units:["B"],checks:[]}];
  const decision={id:"answer",basis:[{section:"proposal.md#choice"}],choice:"yes",reason:"ok",affects:[{kind:"delta",id:"D1"}]};
  for(const mode of ["full","impact","manual"]) {
    const settings={review:{mode,minimum:[rule("C").subject],rules:units.map(u=>rule(u.id))}};
    const before=model({units,settings,requirements,preparation:{decisions:[decision]}});
    const after=model({units,settings,requirements,preparation:{decisions:[{...decision,affects:[{kind:"stage",id:"C"}]}]}});
    if(mode==="manual") {
      fail(reviewRevision(before,after,before.stamp),"SELECTION_REQUIRED","UNKNOWN");
      after.facts.selection={authorized:true,subjects:[rule("A").subject],reason:"Choice"};
    }
    const result=ready(reviewRevision(before,after,before.stamp));
    assert.ok(result.before.some(([from,to])=>from==="decision:answer" && to==="requirement:D1"));
    assert.deepEqual(result.groups.map(g=>g.rules[0].subject.id),
      mode==="impact"?["B","C"]:mode==="manual"?["A","B","C"]:["A","B","C","D"]);
  }
});
test("N25 N29 группы, principal, неполное авторство, отозванный и просроченный голос",()=>{
  const target="target",now="2026-01-02T00:00:00Z";
  const scope={target,groups:[{source:"plan",minimum:2,rules:[architecture(2),{source:"user",type:"implementation"}]}]};
  const facts={authors:["alice"],authorsComplete:true,reviewsComplete:true};
  const vote=name=>votes(target,name)[0];
  const run=(a,b)=>revisionAdmission(scope,{...facts,reviews:[a,b,{...vote("bob"),type:"implementation"}]},now,"catalog");
  for(const bad of [{principal:"bob"},{principal:"alice"},{independent:false},{revoked:true},{expiresAt:now},{type:"code"},{target:"before"}])
    assert.equal(run(vote("bob"),{...vote("carol"),...bad}).status,"BLOCKED");
  assert.equal(run(vote("bob"),vote("carol")).status,"READY");
  facts.authorsComplete=false;
  assert.equal(run(vote("bob"),vote("carol")).status,"UNKNOWN");
});
test("P27 неоднозначный сценарий, отсутствие из base и обязательный охват",()=>{
  const deltas=["A","B"].map(id=>({id,scenarios:[{name:"reset"}]}));
  const graph={units:[stage],requirements:deltas.map(d=>({id:d.id,checks:["C"],units:["S"]})),checks:[{id:"C"}]};
  const run=(scenarios,required=true)=>expectedScenarios(graph,deltas,[{id:"C",scenarios,required}]);
  fail(run(["reset"]),"SCENARIO_REFERENCE");
  const refs=deltas.map(d=>({delta:d.id,scenario:"reset"}));
  fail(run(refs,false),"SCENARIO_COVERAGE");
  assert.equal(ready(run(refs)).length,2);
  Object.assign(deltas[1],{operation:"REMOVED",baseScenarios:deltas[1].scenarios,scenarios:[]});
  graph.requirements[1].absenceCheck="C";
  assert.equal(ready(run(refs)).length,2);
});
test("N31 просмотр разбиения указывает потерю ревью C, голос за правку не подтверждает код",async t=>{
  const {evaluateOutcome}=await installedModule("kernel/decision/decide");
  const {outcomeTarget}=await installedModule("kernel/decision/basis");
  const {o,stamp,put,read}=await draft(t);
  const subject=id=>({kind:"task",id});
  const graph=(ids,covered)=>({units:[stage,...ids.map(id=>({...subject(id),parent:"S",criterion:id}))],
    settings:{review:{rules:[architecture(1),...covered.map(id=>({...code,subject:subject(id)}))]}}});
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 A Catalog\n");
  const edit=await preview(o,request(stamp,"revise",{graph:graph(["A"],["A"])}));
  const active=await activate(o,ready(await confirm(o,edit)).stamp,"bob");
  const ids=["B","C"];
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 B API\n- [ ] 1.2 C UI\n");
  const split=covered=>request(active,"revise",{mapping:{A:ids},graph:graph(ids,covered)});
  const lost=await prepareRevision(o,split(["B"]));
  fail(lost,"SPLIT_REVIEW");
  assert.equal(lost.reasons[0].message,"C");
  assert.deepEqual(read().units.map(u=>u.id),["S","A"]);
  assert.deepEqual(ready(await o.state.read(active)),active);
  const view=await preview(o,split(ids));
  assert.deepEqual(view.history.map(row=>[row.from,row.to]),[["A","B"],["A","C"]]);
  assert.deepEqual(parse(view.diff[0].after).units.map(u=>u.id),["S","B","C"]);
  o.revisionFacts.reviews=votes(view.scope.target,"bob");
  const updated=ready(await confirm(o,view));
  const plan={stamp:updated.stamp,effective:view.effective,waits:view.waits,status:"active",now:"2026-12-17T10:00:00Z",
    progress:{S:"done",B:"done",C:"done"},results:{B:digest("API"),C:digest("UI")},
    facts:{result:digest("catalog"),criteria:{S:true,B:true,C:true},reviewsComplete:true,authorsComplete:true,authors:["alice"]}};
  const reviews=ids.map(id=>({...o.revisionFacts.reviews[0],kind:"review",type:"code",id:"review-"+id,
    revoked:false,subject:subject(id),observedAt:plan.now,complete:true}));
  fail(evaluateOutcome(plan,reviews,"complete"),"QUORUM_MISSING");
  for(const row of reviews) row.target=outcomeTarget(plan,row.subject);
  const accepted=evaluateOutcome(plan,reviews,"complete");
  assert.equal(accepted.status,"READY",JSON.stringify(accepted.reasons));
});

test("N31 разбиение сохраняет независимость, проверки, историю и части поставки при объединении",()=>{
  const task=id=>({id,kind:"task",criterion:"test",paths:["src"]});
  const result=id=>({...code,subject:{kind:"task",id}});
  const settings=ids=>({review:{rules:ids.map(result)}});
  const one=model({units:[stage,task("A")],settings:settings(["A"])});
  const two=model({units:[stage,task("B"),task("C")],settings:settings(["B"])});
  two.mapping={A:["B","C"]};
  const scope={subjects:["task:A","task:B","task:C"]};
  fail(revisionHistory(one,two,scope),"SPLIT_REVIEW");
  two.graph.settings=settings(["B","C"]);
  two.graph.settings.execution={dependency:"done"};
  one.parts=[{id:"plan",results:["A"]}];
  const split=ready(revisionHistory(one,two,scope));
  assert.deepEqual(split.history.map(row=>row.to),["B","C"]);
  assert.deepEqual(split.invalidated.delivery,["plan"]);
  one.mapping={B:["A"],C:["A"]};
  assert.deepEqual(ready(revisionHistory(two,one,scope)).history.map(row=>row.from),["B","C"]);
  two.graph.units[2].paths=[];
  two.graph.units[1].paths=[];
  fail(revisionHistory(one,two,scope),"REVISION_COVERAGE");
});

test("P02 P06 P14 P20 активация проверяет материалы, зависимость, дельту и основание перед CAS",async t=>{
  const {o,root,stamp,put,read}=await draft(t);
  const input=request(stamp,"activate");
  put("design.md","");
  fail(await prepareRevision(o,input),"PREPARATION_INCOMPLETE");
  put("design.md","## Context\nCatalog API design\n");
  put("specs/notes.md","manual");
  fail(await prepareRevision(o,input),"SKIP_SPECS");
  put(".openspec.yaml","schema: spec-driven\n");
  put("proposal.md",proposal+"\n## Capabilities\n\n### Modified Capabilities\n- `api`: Update API\n");
  const block="### Requirement: Query\nThe system SHALL wait 30 seconds.\n\n#### Scenario: reset\n- **WHEN** time expires\n- **THEN** reset\n";
  const spec="# Timer Specification\n\n## Purpose\nKeep this user text about the session and its inactivity timer.\n\n## Requirements\n\n"+block;
  mkdirSync(join(root,"openspec/specs/api"),{recursive:true});
  const live=join(root,"openspec/specs/api/spec.md");
  writeFileSync(live,spec);
  put("specs/api/spec.md","## MODIFIED Requirements\n\n"+block.replace("30","60"));
  const graph=read();
  delete graph.noDeltaReason;
  graph.preparation={areas:[{area:"api"}]};
  graph.requirements=[{id:"D1",area:"api",name:"Query",rule:"query",operation:"MODIFIED",units:["S"],checks:["C"]}];
  graph.checks=[{id:"C",type:"contract",required:false}];
  put("stages.yaml",JSON.stringify(graph));
  fail(await prepareRevision(o,input),"SCENARIO_COVERAGE");
  graph.checks[0].required=true;
  put("stages.yaml",JSON.stringify(graph));
  const ref={key:{project:"shop",store:"main",id:stamp.id,generation:1},kind:"stage",id:"S",revision:stamp.revision};
  o.revisionFacts.links=[{from:ref,to:ref,type:"depends-on",condition:"done",source:"registry"}];
  fail(await prepareRevision(o,input),"WAIT_CYCLE");
  o.revisionFacts.links=[{from:{...ref,kind:"plan",id:stamp.id},to:{...ref,kind:"specification",id:"api"},
    type:"depends-on",condition:"published",source:"registry"}];
  const cycle=await prepareRevision(o,input);
  fail(cycle,"WAIT_CYCLE");
  const path=cycle.reasons[0].events;
  assert.ok(path.every(row=>row.key.id===stamp.id && row.key.project==="shop" && row.revision===stamp.revision));
  assert.deepEqual(path.map(({id,event})=>[id,event]),[[stamp.id,"start"],["api","published"],
    [stamp.id,"closed"],[stamp.id,"accepted"],[stamp.id,"done"],[stamp.id,"start"]]);
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
  delete o.revisionFacts.links;
  const p=await preview(o,input);
  assert.deepEqual(p.coverage,[{delta:"D1",scenario:"reset",checks:["C"]}]);
  const {commit}=o.state;
  o.state.commit=(...args)=>{writeFileSync(live,spec.replace("30","45"));return commit(...args);};
  fail(await confirm(o,p),"SPEC_CHANGED");
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
  o.state.commit=commit;
  writeFileSync(live,spec);
  const active=ready(await confirm(o,p)).stamp;
  const event=ready(await o.state.inspect(active)).events.at(-1);
  assert.deepEqual(ready(await o.state.snapshot(event.snapshot)).choice.deltas,p.deltas.map(row=>JSON.parse(JSON.stringify(row))));
});

test("N08 N32 изменения проекта и отзыв голоса во время записи блокируют активацию",async t=>{
  const {o,stamp,root,put}=await draft(t,{settings:{review:review(1)}});
  const p=await preview(o,request(stamp,"activate"));
  o.revisionFacts.reviews=votes(p.scope.target,"bob");
  const {commit}=o.state;
  const applyAt=work=>{
    o.state.commit=(...args)=>{work();return commit(...args);};
    return confirm(o,p);
  };
  fail(await applyAt(()=>{o.revisionFacts.reviews[0].revoked=true;}),"QUORUM_MISSING");
  o.revisionFacts.reviews=votes(p.scope.target,"bob");
  fail(await applyAt(()=>put("proposal.md",proposal+"updated\n")),"CHANGE_CHANGED");
  put("proposal.md",proposal);
  fail(await applyAt(()=>configure(root,undefined,{allowedTypes:["research"]})),"PROJECT_CHANGED");
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
});

test("P16 влияние без affects требует все голоса даже при impact",async t=>{
  const decision={id:"answer",choice:"A",reason:"first",basis:[{section:"proposal.md#Why"}]};
  const rule={...architecture(2),subject:{kind:"stage",id:"S"}};
  const {o,stamp}=await draft(t,{settings:{review:{rules:[rule],mode:"impact"}},preparation:{decisions:[decision]}});
  const first=await preview(o,request(stamp,"activate"));
  o.revisionFacts.reviews=votes(first.scope.target,"bob","carol").map(v=>({...v,subject:rule.subject}));
  const active=ready(await confirm(o,first)).stamp;
  const graph={preparation:{decisions:[{...decision,choice:"B"}]}};
  const second=await preview(o,request(active,"revise",{graph}));
  o.revisionFacts.reviews=[];
  fail(await confirm(o,second),"QUORUM_MISSING");
  assert.ok(second.scope.reasons.includes("IMPACT_UNKNOWN"));
  assert.deepEqual(ready(await o.state.read(active)),active);
});

test("P16 замыкание неизвестного влияния и отказ при неверном виде или адресе affects",()=>{
  const units=[stage,{...stage,id:"S2"}];
  const rule={...architecture(2),subject:{kind:"stage",id:"S2"}};
  const settings={review:{rules:[rule],mode:"impact"}};
  const decision={id:"answer",choice:"A",reason:"first",basis:[{section:"proposal.md#Why"}]};
  const make=affects=>model({units,settings,preparation:{decisions:[{...decision,affects}]}});
  const before=make([{kind:"stage",id:"S"}]);
  for(const ref of [{kind:"task",id:"S"},{kind:"stage",id:"Ghost"},{kind:"unknown",id:"S"}])
    fail(reviewRevision(before,make([ref]),before.stamp),"DECISION_LINK");
  const scope=ready(reviewRevision(before,make([]),before.stamp));
  assert.equal(scope.groups.length,1);
  assert.ok(scope.reasons.includes("IMPACT_UNKNOWN"));
});

test("N32 отзыв после start завершает запрос до или после записи графа и сохраняет ручные изменения",async t=>{
  for(const written of [false,true]) {
    const {o,stamp,put,read,changeDir}=await draft(t,{settings:{review:review(1)}});
    const active=await activate(o,stamp,"bob");
    const graph={units:[{...stage,criterion:"Updated"}]};
    const p=await preview(o,request(active,"revise",{graph}));
    o.revisionFacts.reviews=votes(p.scope.target,"bob");
    const {start,commit}=o.state;
    const revoke=()=>{o.revisionFacts.reviews[0].revoked=true;};
    if(written) o.state.commit=(...args)=>{
      if(args[2]?.status==="READY") {
        revoke();
        put("proposal.md",proposal+"Manual edit.\n");
      }
      return commit(...args);
    };
    else o.state.start=async(...args)=>{const r=await start(...args);revoke();return r;};
    assert.equal((await confirm(o,p)).status,"BLOCKED");
    const plan=ready(await o.state.inspect(active));
    assert.deepEqual(plan.pending,[]);
    assert.deepEqual(plan.stamp,active);
    assert.equal(ready(await o.state.outcome(active,p.operationId)).status,"BLOCKED");
    assert.equal(read().units[0].criterion,written?"Updated":stage.criterion);
    if(written) assert.equal(readFileSync(join(changeDir,"proposal.md"),"utf8"),proposal+"Manual edit.\n");
    Object.assign(o.state,{start,commit});
    const fresh=await preview(o,request(active,"revise",{graph}));
    o.revisionFacts.reviews=votes(fresh.scope.target,"carol");
    assert.equal((await confirm(o,p)).status,"BLOCKED");
    assert.equal(ready(await confirm(o,fresh)).stamp.revision,active.revision+1);
  }
});

test("П §317 исключение необязательного пункта требует основание и сохраняет историю",async t=>{
  const {o,stamp,put}=await draft(t);
  const optional={id:"optional",kind:"task",required:false,criterion:"Document",paths:["docs"]};
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n- [ ] 1.2 optional Docs\n");
  const first=await preview(o,request(stamp,"activate",{graph:{units:[stage,optional]}}));
  const active=ready(await confirm(o,first)).stamp;
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n");
  const input=request(active,"revise",{graph:{units:[stage]},exclusions:{optional:"   "}});
  fail(await prepareRevision(o,input),"EXCLUSION_INVALID");
  input.exclusions.optional="Separate documentation plan";
  const revision=await preview(o,input);
  const next=ready(await confirm(o,revision)).stamp;
  const row=ready(await o.state.inspect(next)).events.at(-1);
  assert.deepEqual(row.exclusions,[{from:"optional",before:["docs"],criterion:"Document",
    reason:input.exclusions.optional,fromRevision:active.revision,toRevision:next.revision}]);
  const before=model({units:[{...stage,dependsOn:["optional"]},optional]});
  const after={...model({units:[stage]}),exclusions:input.exclusions};
  fail(revisionHistory(before,after,{subjects:[]}),"EXCLUSION_DEPENDENCY");
  before.graph.units[1].required=true;
  fail(revisionHistory(before,after,{subjects:[]}),"EXCLUSION_INVALID");
});

async function deltaDraft(t,preparation,settings={}) {
  const f=temporaryProject(t);
  const {root,put,id}=f;
  put(".openspec.yaml","schema: spec-driven\n");
  const content=proposal+"\n## Capabilities\n\n### Modified Capabilities\n- `api`: Update API\n";
  put("proposal.md",content);
  put("design.md","## Context\nCatalog API design\n");
  const list="## 1. Catalog\n- [ ] 1.1 S Implement API\n";
  const rule="### Requirement: Query\nThe system SHALL wait 30 seconds.\n\n#### Scenario: reset\n- **WHEN** time expires\n- **THEN** reset\n";
  const spec="# Timer Specification\n\n## Purpose\nKeep this user text about the session and its inactivity timer.\n\n## Requirements\n\n"+rule;
  mkdirSync(join(root,"openspec/specs/api"),{recursive:true});
  writeFileSync(join(root,"openspec/specs/api/spec.md"),spec);
  const delta="## MODIFIED Requirements\n\n"+rule.replace("30","60");
  const graph={units:[stage],preparation,settings,checks:[{id:"C",type:"contract",required:true}],
    requirements:[{id:"D1",area:"api",name:"Query",rule:"query",operation:"MODIFIED",units:["S"],checks:["C"]}]};
  const o=configure(root);
  async function attach() {
    put("specs/api/spec.md",delta);
    put("tasks.md",list);
    const input={id,action:"attach",graph};
    const {operationId,digest}=ready(await prepareChange(o,input));
    return ready(await applyChange(o,{...input,operationId,digest})).stamp;
  }
  return {...f,graph,content,o,attach};
}

test("P15 активация и продолжение перечисляют пропуски без перезаписи области и задач",async t=>{
  const {continueMaterials}=await installedModule("kernel/planning/index");
  const areas=["api","web","desktop"].map(area=>({area}));
  const {o,attach,id,changeDir,put,content}=await deltaDraft(t,{areas});
  put("proposal.md",content+"- `web`: Update Web\n- `desktop`: Update Desktop\n");
  const stamp=await attach();
  const existing=()=>["specs/api/spec.md","tasks.md"].map(path=>readFileSync(join(changeDir,path)));
  const before=existing();
  const blocked=await prepareRevision(o,request(stamp,"activate"));
  fail(blocked,"PREPARATION_INCOMPLETE");
  const missing=["specs/web/spec.md","specs/desktop/spec.md"];
  assert.deepEqual(JSON.parse(blocked.reasons[0].message).missingPaths,missing);
  const calls=[];
  const continued=ready(await continueMaterials(o,id,node=>{
    calls.push([node.id,node.missingPaths,node.paths]);
    return false;
  }));
  assert.deepEqual(calls,[["specs",missing,["specs/api/spec.md"]]]);
  assert.equal(continued.complete,false);
  assert.deepEqual(existing(),before);
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
});

test("P07 P16 поздний ответ, неверная дельта и пересмотр основания со снятием связи",async t=>{
  const {readPreparation}=await installedModule("kernel/planning/index");
  const question={id:"Q",before:["specs"],section:"proposal.md#What Changes",method:"Read",criterion:"Timeout set"};
  const decision={id:"D",choice:"Raise",reason:"timeout",answers:["Q"],basis:[{section:"proposal.md#Why"}]};
  const preparation={areas:[{area:"api"}],questions:[question],decisions:[decision]};
  const subject={kind:"stage",id:"S"};
  const settings={review:{mode:"impact",rules:[{...architecture(1),subject}]}};
  const {o,attach,put,id,content}=await deltaDraft(t,preparation,settings);
  const early=ready(await readPreparation(o,id,{preparation}));
  assert.ok(early.available.includes("specs"));
  decision.affects=[{kind:"delta",id:"D1"},subject];
  const stamp=await attach();
  const activate=request(stamp,"activate");
  const late=await prepareRevision(o,activate);
  fail(late,"PREPARATION_INCOMPLETE");
  assert.deepEqual(JSON.parse(late.reasons[0].message).missing,["Q"]);
  o.proofs={decisions:early.basis};
  const wrong={...decision,affects:[{kind:"delta",id:"missing"}]};
  fail(await prepareRevision(o,{...activate,graph:{preparation:{...preparation,decisions:[wrong]}}}),"DECISION_LINK");
  const first=await preview(o,activate);
  const approve=p=>{o.revisionFacts.reviews=votes(p.scope.target,"bob").map(v=>({...v,subject}));};
  approve(first);
  const active=ready(await confirm(o,first)).stamp;
  put("proposal.md",content.replace("Long sessions","Short sessions"));
  const changed={...decision,affects:[{kind:"delta",id:"D1"}]};
  const revise=request(active,"revise",{graph:{preparation:{...preparation,decisions:[changed]}}});
  fail(await prepareRevision(o,revise),"PREPARATION_INCOMPLETE");
  const updated=ready(await readPreparation(o,id,first.effective.graph));
  assert.notEqual(updated.basis.D,early.basis.D);
  assert.deepEqual(updated.missing,["Q"]);
  o.proofs.decisions=updated.basis;
  const second=await preview(o,revise);
  assert.notEqual(second.scope.target,first.scope.target);
  assert.ok(second.scope.before.some(([from,to])=>from==="decision:D" && to==="stage:S"));
  assert.ok(!second.scope.after.some(([from,to])=>from==="decision:D" && to==="stage:S"));
  fail(await confirm(o,second),"QUORUM_MISSING");
  assert.deepEqual(ready(await o.state.read(active)),active);
  approve(second);
  assert.equal(ready(await confirm(o,second)).stamp.revision,active.revision+1);
});

test("P08 активация исследования без questions и точного переименования без areas запрещена",async t=>{
  const study=await draft(t,{type:"research"});
  const activate=request(study.stamp,"activate");
  fail(await prepareRevision(study.o,activate),"RESEARCH_QUESTION");
  const questions=[{id:"Q",section:"proposal.md#Why",method:"Read",criterion:"Timeout recorded",units:["S"]}];
  ready(await prepareRevision(study.o,{...activate,graph:{preparation:{questions}}}));
  const {o,attach,put,graph}=await deltaDraft(t,{areas:[]});
  Object.assign(graph.requirements[0],{operation:"RENAMED",toName:"Timer"});
  const stamp=await attach();
  put("specs/api/spec.md","## RENAMED Requirements\n\n- FROM: `### Requirement: Query`\n- TO: `### Requirement: Timer`\n");
  const rename=request(stamp,"activate");
  fail(await prepareRevision(o,rename),"SPEC_AREAS");
  const prepared=ready(await prepareRevision(o,{...rename,graph:{preparation:{areas:[{area:"api"}]}}}));
  assert.equal(prepared.deltas[0].toName,"Timer");
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
});

test("N14 ручная поставка с проверкой вершины или CI требует возможности подтвердить сохранность",async t=>{
  const {o,stamp}=await draft(t);
  const routes=o.revisionFacts.deliveryCapabilities={main:{jobs:{tests:true},allJobs:true}};
  for(const rule of [{jobs:["tests"]},{workflow:{requireSuccessfulCI:true}},{exactHead:true}]) {
    const delivery={strategy:"manual",provider:"manual",target:"main",exactHead:false,...rule};
    const check=()=>prepareRevision(o,request(stamp,"activate",{graph:{settings:{delivery}}}));
    routes.main.preservation=false;
    fail(await check(),"DELIVERY_CAPABILITY");
    delete routes.main.preservation;
    fail(await check(),"DELIVERY_CAPABILITY","UNKNOWN");
    routes.main.preservation=true;
    ready(await check());
  }
  assert.deepEqual(ready(await o.state.read(stamp)),stamp);
});

const acceptanceSettings=scope=>({acceptance:{mode:"manual",scope}});
const target={kind:"task",id:"T-01"};

test("F2 revise сохраняет прежний снимок при удалении цели или чужом плане",async t=>{
  const {o,stamp,put,changeDir}=await draft(t);
  const task={...target,required:false,criterion:"Document",paths:["docs"]};
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n- [ ] 1.2 T-01 Docs\n");
  const first=await preview(o,request(stamp,"activate",{graph:{units:[stage,task],settings:acceptanceSettings(target)}}));
  const active=ready(await confirm(o,first)).stamp;
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n");
  const bytes=()=>["tasks.md","stages.yaml"].map(file=>readFileSync(join(changeDir,file)));
  const before=bytes();
  for(const graph of [{units:[stage]},{units:[stage],settings:acceptanceSettings({kind:"plan",id:"other"})}]){
    const input=request(active,"revise",{graph,exclusions:{"T-01":"Separate documentation plan"}});
    const result=await prepareRevision(o,input);
    fail(result,"INVALID_SETTINGS");
    assert.equal(result.reasons[0].message,"settings.acceptance.scope");
    assert.deepEqual(bytes(),before);
    assert.deepEqual(ready(await o.state.read(active)),active);
  }
});

test("F2 исправление старой ссылки через revise",async t=>{
  const {o,stamp,put,read}=await draft(t);
  const saved=read();
  saved.settings= {...saved.settings,...acceptanceSettings({...target,id:"missing"})};
  saved.units.push({...target,criterion:"Document"});
  put("stages.yaml",JSON.stringify(saved));
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n- [ ] 1.2 T-01 Docs\n");
  fail(await prepareRevision(o,request(stamp)),"INVALID_SETTINGS");
  const p=await preview(o,request(stamp,"revise",{graph:{settings:acceptanceSettings(target)}}));
  ready(await confirm(o,p));
  assert.deepEqual(read().settings.acceptance.scope,target);
});
