import {catalog,call,ready as apiReady} from "../helpers/core-public.mjs";
import {example} from "../helpers/core-reference.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";
import {activeFinish,ready} from "../helpers/core-finish.mjs";

const {resolveSettings}=await installedModule("kernel/settings");
const {digest}=await installedModule("kernel/hash");
const {buildWaits}=await installedModule("kernel/decision/waits");
const {workAdmission}=await installedModule("kernel/decision/execution");
const {deliveryParts,bindParts,verifyParts}=await installedModule("kernel/decision/delivery");
const {localGitEvidence}=await installedModule("kernel/decision/git");
const {evaluateOutcome}=await installedModule("kernel/decision/decide");
const {outcomeTarget}=await installedModule("kernel/decision/basis");
const {clientOutcome}=await installedModule("application/core-access");
const {coveragePlan,runCoverage}=await installedModule("application/core-extension-results");
const {prepareFinish,applyFinish,prepareBegin}=await installedModule("application/core-actions");
const now="2026-12-17T10:00:00Z", feature="feature/catalog";
const direct={strategy:"stage",provider:"git",target:"main"};
const epic={...direct,epic:feature,stageTarget:feature,epicMerge:"mr"};
const stable={...epic,targets:[{id:"stable",required:true},{id:"preview"}]};
const stage=id=>({kind:"stage",id,criterion:"Works",paths:["src/"+id]});
const stages=[stage("S-01"),stage("S-02")];
const chain=[stages[0],{...stages[1],dependsOn:["S-01"]}];
const sha=s=>digest(s).slice(0,40);
const planSubject={kind:"plan",id:"catalog"};
const result=id=>digest("result "+id);
const common={authorized:true,revoked:false,complete:true,observedAt:now};
function fixture({settings={},units=stages,checks=[],constraints}={}) {
  const effective=ready(resolveSettings({version:4,project:"shop",...(constraints&&{constraints})},
    undefined,{units,checks,settings}));
  const stamp={project:"shop",store:"local",id:"catalog",generation:1,policyRevision:1,
    revision:1,stateVersion:4,intent:digest(effective.graph)};
  const waits=ready(buildWaits({...effective.graph,...stamp}));
  const facts={targetHeads:Object.fromEntries([feature,"main","stable"].map(id=>[id,sha(id)])),
    authors:["alice","bob"],authorsComplete:true,reviewsComplete:true,acceptancesComplete:true,
    result:digest("catalog"),criteria:Object.fromEntries(units.map(u=>[u.id,true]))};
  return {...effective.graph,effective,stamp,now,waits,facts,status:"active",
    progress:Object.fromEntries(units.map(u=>[u.id,"done"])),
    results:Object.fromEntries(units.map(u=>[u.id,result(u.id)]))};
}
function rows(plan,unit="plan") {
  return bindParts(plan,ready(deliveryParts(plan,unit))).flatMap(part=>part.targets.map(target=>{
    const source=part.provider==="mr"?"gitlab":part.provider;
    const input=sha(part.id+target);
    return {...common,kind:"delivery",id:source==="git"?input:"mr-"+input,part:part.id,target,
      basis:part.basis,units:part.units,results:part.results,position:part.position,from:part.from,
      source,server:"git.example.invalid",author:"alice",authorVerified:true,input,
      output:plan.facts.targetHeads[target],preserved:true,integrated:true,reachable:true};
  }));
}
const deliveryPlan=delivery=>fixture({units:chain,settings:{delivery,execution:{dependency:"delivered"}}});
function admission(plan,evidence) {
  const facts={...plan.facts,evidence,satisfies:()=>true};
  return workAdmission({...plan,facts,progress:{"S-01":"done"}},plan.units.find(u=>u.id==="S-02"));
}
const outcome=(plan,evidence=[],action="complete")=>evaluateOutcome(plan,evidence,action);
const status=(decision,expected)=>assert.equal(decision.status,expected,JSON.stringify(decision.reasons??[]));
const vote=(p,patch={})=>({...common,kind:"acceptance",type:"acceptance",id:"carol",principal:"carol",
  subject:planSubject,source:"user",decision:"approved",target:outcomeTarget(p,patch.subject??planSubject),...patch});

test("N24 R13 P40 feature/catalog и stable до начала S-02, итоговый MR ждёт приёмки плана",()=>{
  const plan=deliveryPlan(stable);
  const [a,b,c,d,final]=rows(plan);
  final.integrated=false;
  status(admission(plan,[a]),"UNKNOWN");
  status(admission(plan,[a,{...b,integrated:false}]),"BLOCKED");
  const canBeginS02=e=>admission(plan,e).status==="READY";
  assert.equal(canBeginS02([a,final]),false);
  assert.equal(canBeginS02([a,b,final]),true);
  status(outcome(plan,[a,b,c,d,final],"accept"),"BLOCKED");
  final.integrated=true;
  status(outcome(plan,[a,b,c,final]),"UNKNOWN");
  status(outcome(plan,[a,b,c,d,final]),"READY");
});
test("N20 N22 четыре маршрута этапов, чужая цель, отзыв и отмена коммита",()=>{
  for(const provider of ["git","gitlab"]) for(const route of [direct,epic]){
    const p=deliveryPlan({...route,provider,server:"git.example.invalid"});
    const [a,b,final]=rows(p);
    for(const patch of [{integrated:false},{reachable:false},{preserved:false},{revoked:true},{reverted:true},
      {units:["S-02"]},{results:[]},{basis:digest("old")},{server:"foreign"}])
      status(admission(p,[{...a,...patch}]),"BLOCKED");
    status(admission(p,[{...a,target:"wrong"}]),"UNKNOWN");
    status(admission(p,[a]),"READY");
    status(outcome(p,[a,b]),final?"UNKNOWN":"READY");
    status(outcome(p,[a,{...b,input:a.input,id:a.id},...final?[final]:[]]),"BLOCKED");
  }
});
test("N14 исходный SHA и вершина проверки CI, замена задания и неполный ответ",()=>{
  const p=deliveryPlan({...direct,jobs:["test"],workflow:{requireSuccessfulCI:true},exactHead:true});
  const [a]=rows(p);
  const parts=bindParts(p,ready(deliveryParts(p,"S-01")));
  const job={name:"test",revision:a.output,passed:true};
  const check=(jobs,extra={})=>verifyParts(parts,[{...a,jobs,jobsComplete:true,...extra}]);
  status(check([job],{jobsComplete:false}),"UNKNOWN");
  status(check([{...job,revision:a.input}]),"BLOCKED");
  status(check([job,{...job,name:"build",cancelled:true}]),"BLOCKED");
  status(check([job],{output:a.input}),"BLOCKED");
  const [proof]=ready(check([job,{...job,superseded:true}]));
  assert.equal(proof.input,a.input);
  assert.equal(proof.output,a.output);
});
test("Подтверждённый finish и реальный Git, коммит остаётся в истории после отмены",async t=>{
  const {client,root,stamp,git}=await activeFinish(t,{units:chain,rows:chain,
    settings:{delivery:direct,execution:{dependency:"delivered"}}});
  const o=client("one");
  o.now=()=>new Date(now);
  mkdirSync(join(root,"src/S-01"),{recursive:true});
  const path="src/S-01/api";
  const file=join(root,path);
  writeFileSync(file,"v1");
  git("add",path);
  const commit=message=>git("-c","user.name=A","-c","user.email=a@example.invalid","commit","-qm",message);
  commit("API");
  const input=git("rev-parse","HEAD");
  const finish=ready(await prepareFinish(o,{expected:stamp,unit:"S-01"}));
  const {stamp:expected}=ready(await applyFinish(o,finish));
  const request={expected,unit:"S-02"};
  o.workFacts={satisfies:()=>true};
  status(await prepareBegin(o,request),"UNKNOWN");
  const p=deliveryPlan(direct);
  p.stamp=expected;
  p.results["S-01"]=finish.result;
  const [link]=rows(p);
  async function observe(){
    const row=await localGitEvidence({git,link:{...link,id:input,paths:[path]},now});
    o.workFacts={targetHeads:{main:git("rev-parse","HEAD")},evidence:[row]};
    return prepareBegin(o,request);
  }
  status(await observe(),"READY");
  git("rm","-q",path);
  commit("Undo");
  status(await observe(),"BLOCKED");
});
test("P31 N25 R05 два автора, сеансы, внешний доступ, отзыв и неизвестное авторство",async()=>{
  const p=fixture({settings:{acceptance:{mode:"independent"}}});
  const approvals=["alice","bob"].flatMap(principal=>["x","y"].map(id=>vote(p,{id:principal+id,principal,independent:true})));
  const extra=vote(p,{independent:true});
  status(outcome(p,approvals),"BLOCKED");
  status(outcome(p,[...approvals,extra]),"READY");
  status(outcome(p,[{...extra,revoked:true}]),"BLOCKED");
  status(await clientOutcome({authorize:()=>true},p,approvals,"accept"),"BLOCKED");
  status(await clientOutcome({authorize:()=>false},p,[extra],"accept"),"BLOCKED");
  p.facts.authorsComplete=false;
  status(outcome(p,[extra]),"UNKNOWN");
});
test("Семь режимов, все группы, источник и кворум по разным principal",()=>{
  for(const mode of ["none","automatic","manual","independent","agent","external","combined"]) {
    const approvals=[{source:"user",quorum:2},{sources:["github","gitlab"]}];
    const p=fixture({settings:{acceptance:{mode,...(mode==="combined"&&{approvals})}}});
    const user=vote(p,{independent:true}),other=vote(p,{id:"d",principal:"d"}),remote=vote(p,{source:"github"});
    const agent=vote(p,{source:"agent",reportVerified:true});
    const evidence={none:[],automatic:[],manual:[user],independent:[user],agent:[agent],external:[remote],
      combined:[user,other,remote]}[mode];
    const decision=outcome(p,evidence);
    status(decision,"READY");
    assert.equal(Boolean(decision.automatic),mode==="automatic");
    if(evidence.length) status(outcome(p,evidence.slice(1)),"BLOCKED");
    if(mode==="combined") status(outcome(p,[user,{...user,id:"new-session"},remote]),"BLOCKED");
    if(mode==="agent") status(outcome(p,[{...agent,reportVerified:false}]),"BLOCKED");
    if(mode==="manual") status(outcome(p,[remote]),"BLOCKED");
  }
});
test("N30 N31 ревью замысла, кода и приёмка имеют разные основания",()=>{
  const subject={kind:"stage",id:"S-01"};
  const rule={subject,source:"user",type:"code",actions:["accept","complete"],independent:true};
  const p=fixture({settings:{review:{rules:[rule]},acceptance:{mode:"manual"}}});
  const approval=vote(p),code=vote(p,{subject,kind:"review",type:"code",independent:true});
  for(const action of ["accept","complete"]){
    status(outcome(p,[approval,{...code,type:"architecture"}],action),"BLOCKED");
    status(outcome(p,[code],action),"BLOCKED");
    status(outcome(p,[approval,code],action),"READY");
    status(outcome(p,[approval,code,{...code,decision:"rejected"}],action),"BLOCKED");
  }
  p.facts.result=digest("changed");
  status(outcome(p,[approval,code]),"BLOCKED");
});
test("P41 приёмка только задачи при незавершённом втором этапе",()=>{
  const subject={kind:"task",id:"T"};
  const p=fixture({units:[...stages,{...subject,parent:"S-01",criterion:"works"}],
    settings:{acceptance:{mode:"manual"},delivery:epic}});
  p.subject=subject;
  delete p.progress["S-02"];
  const evidence=[vote(p,{subject}),...rows(p,"T")];
  status(outcome(p,evidence,"accept"),"READY");
  status(outcome(p,evidence),"BLOCKED");
  p.progress["S-02"]="done";
  status(outcome(p,[evidence[0],...rows(p)]),"BLOCKED");
});
test("P39 проходят API и UI, общий сценарий нарушен, complete.enabled не отменяет проверок",async t=>{
  const {root}=temporaryProject(t);
  const p=fixture({checks:["API","UI","ALL"].map(id=>({id,type:"e2e"})),
    settings:{complete:{enabled:false,require:["release"]}}});
  const runners=Object.fromEntries(p.checks.map(({id})=>[id,{version:"v1",run:async()=>({
    complete:true,passed:id!=="ALL",observed:id,selected:1,executed:1,failed:id==="ALL"?1:0,skipped:0})}]));
  const options={root,runners,actor:{id:"alice"},operationId:"one",now:()=>new Date(now)};
  const {observations}=await runCoverage(p,options);
  const decision=outcome(coveragePlan(p,options),observations);
  status(decision,"BLOCKED");
  assert.deepEqual({...decision.coverage.checks},{API:true,UI:true,ALL:false});
});
test("Дополнительные условия complete, подтверждение перед протоколом и обязательные условия проекта",()=>{
  for(const enabled of [false,true]) for(const verifyBeforeReceipt of [false,true]){
    const p=fixture({settings:{complete:{enabled,require:["deployment"],verifyBeforeReceipt}},
      constraints:{complete:{require:["release"]}}});
    const release={...common,kind:"release",target:outcomeTarget(p,planSubject),source:"external",id:"v1",version:"1",passed:true};
    const deployment={...release,kind:"deployment",environment:"prod"};
    status(outcome(p,[],"accept"),"READY");
    status(outcome(p),"UNKNOWN");
    status(outcome(p,[release]),enabled?"UNKNOWN":"READY");
    if(enabled) status(outcome(p,[release,{...deployment,version:"2"}]),"BLOCKED");
    const initial=outcome(p,[release,deployment]);
    status(initial,"READY");
    p.receipt={basis:initial.basis};
    status(outcome(p,[release]),enabled&&verifyBeforeReceipt?"UNKNOWN":"READY");
    status(outcome(p,[deployment]),"UNKNOWN");
  }
});
test("N16 N17 порядок строк не меняет наследуемое условие и явное done",()=>{
  const a={id:"T-01",kind:"task",parent:"S-01",criterion:"API"};
  const b={...a,id:"T-02",parent:"S-02",dependsOn:["S-01"]};
  const c={...b,id:"T-03",dependsOn:[{id:"T-01",condition:"done"}]};
  for(const tasks of [[a,b,c],[c,b,a]]) for(const dependency of ["delivered","done"]) {
    const units=[...stages,...tasks];
    const project={version:4,project:"shop",defaults:{execution:{dependency}}};
    const delivery={...direct,provider:"gitlab",server:"git.example.invalid"};
    const effective=ready(resolveSettings(project,undefined,{units,settings:{delivery}}));
    const p=fixture({units,settings:effective.settings});
    p.progress={"T-01":"done","S-01":"done"};
    assert.equal(p.waits.edges.find(e=>e.from.id===b.id).condition,dependency);
    status(workAdmission(p,c),"READY");
    status(workAdmission(p,b),dependency==="done"?"READY":"UNKNOWN");
    p.facts.evidence=rows(p,"S-01");
    status(workAdmission(p,b),"READY");
  }
});

test("N18 обязательная B ждёт finish необязательной A, независимая C доступна",async t=>{
  const a={id:"A",kind:"task",parent:"S",criterion:"works",required:false};
  const units=[stage("S"),a,{...a,id:"B",required:true,dependsOn:[{id:"A",condition:"done"}]},{...a,id:"C",required:true}];
  const {client,stamp,state}=await activeFinish(t,{units});
  const o=client("one");
  const blocked=await prepareBegin(o,{expected:stamp,unit:"B"});
  status(blocked,"BLOCKED");
  assert.equal(blocked.reasons[0].code,"DEPENDENCY_PENDING");
  ready(await prepareBegin(o,{expected:stamp,unit:"C"}));
  const {stamp:expected}=ready(await applyFinish(o,ready(await prepareFinish(o,{expected:stamp,unit:"A"}))));
  const {applyBegin}=await installedModule("application/core-actions");
  ready(await applyBegin(o,ready(await prepareBegin(o,{expected,unit:"B"}))));
  const record=ready(await state.inspect(stamp));
  const snap=ready(await state.snapshot(record.events.find(e=>e.type==="activate").snapshot));
  assert.equal(snap.choice.effective.graph.units.find(u=>u.id==="A").required,false);
});

test("N21 свидетельство промежуточной ветки после сброса и восстановления маршрута",()=>{
  const p=deliveryPlan({...epic,integrationRequired:true});
  const [delivery]=rows(p);
  status(admission(p,[delivery]),"READY");
  const change=(saved,delivery)=>ready(resolveSettings({version:4,project:"shop"},saved,{settings:{delivery}})).graph;
  const reset=change(p.effective.graph,{epic:null});
  const changed=fixture(reset);
  status(admission(changed,[delivery]),"UNKNOWN");
  status(admission(changed,rows(changed,"S-01")),"READY");
  const restored=fixture(change(reset,{...epic,integrationRequired:true}));
  status(admission(restored,[delivery]),"READY");
});

test("N19 необязательная A вне этапа и её поставка остаются обязательными для B",()=>{
  const units=[{kind:"task",id:"A",required:false,criterion:"A"},{...stage("B"),dependsOn:["A"]}];
  const p=fixture({units,settings:{delivery:direct,execution:{dependency:"delivered"}}});
  const [a]=rows(p,"A"),[b]=rows(p);
  assert.equal(a.part,"plan");
  const begin=evidence=>workAdmission({...p,progress:{A:"done"},facts:{...p.facts,evidence}},units[1]);
  status(begin([]),"UNKNOWN");
  status(begin([{...a,results:[]}]),"BLOCKED");
  status(begin([a]),"READY");
  status(outcome(p,[b]),"UNKNOWN");
  status(outcome(p,[a,b]),"READY");
  status(outcome(p,[{...a,results:[]},b]),"BLOCKED");
});
test("Неполные сведения о цели и недоступный источник не равны известному отсутствию",()=>{
  const p=deliveryPlan(stable);
  const [a,b]=rows(p);
  status(admission(p,[a,{kind:"delivery",part:b.part,target:b.target,unavailable:true}]),"UNKNOWN");
  status(admission(p,[a,{...b,present:false}]),"BLOCKED");
  status(admission(p,[a,{...b,observedAt:"2026-12-19T10:00:00Z"}]),"UNKNOWN");
});
test("Происхождение, контрольная сумма и срок дополнительного свидетельства",()=>{
  const p=fixture({settings:{acceptance:{require:["planning"]}}});
  const row={...common,kind:"planning",source:"artifact",target:outcomeTarget(p,planSubject),
    id:"run",passed:true,checksum:digest("report")};
  p.facts.logs={run:JSON.stringify("report")};
  status(outcome(p,[row]),"READY");
  status(outcome(p,[{...row,source:"unregistered"}]),"BLOCKED");
  status(outcome(p,[{...row,checksum:digest("changed")}]),"BLOCKED");
  status(outcome(p,[{...row,expiresAt:now}]),"UNKNOWN");
});
test("N30 ревью из нескольких слоёв, минимумы групп, отозванное согласование и изменившийся результат",()=>{
  const code={source:"user",type:"code",actions:["accept"]};
  const acceptance={mode:"none"};
  const p=fixture({settings:{acceptance,review:{groups:[{minimum:2,rules:[code,{...code,source:"agent"},
    {...code,source:"external"}]}]}},constraints:{review:{rules:[{...code,source:"github",actions:["complete"]}]}}});
  const user=vote(p,{kind:"review",type:"code"}),agent={...user,source:"agent",reportVerified:true};
  const github={...user,source:"github"};
  status(outcome(p,[user,agent],"accept"),"READY");
  status(outcome(p,[user,agent]),"BLOCKED");
  status(outcome(p,[user,agent,github]),"READY");
  status(outcome(p,[user,agent,{...github,revoked:true}]),"BLOCKED");
  status(outcome(p,[user,github]),"BLOCKED");
  p.stamp.policyRevision++;
  status(outcome(p,[user,agent,github]),"BLOCKED");
});
test("Группы, серия и ручное подтверждение без ветки",()=>{
  for(const delivery of [{...direct,strategy:"group",groups:[["S-01","S-02"]]},
    {...direct,strategy:"incremental",parts:["one","two"]},{strategy:"manual",provider:"manual"}]){
    const p=fixture({settings:{delivery}});
    const records=rows(p);
    if(delivery.strategy==="manual") {
      status(outcome(p),"UNKNOWN");
      for(const part of bindParts(p,ready(deliveryParts(p)))) records.push({...common,kind:"delivery",part:part.id,
        units:part.units,results:part.results,basis:part.basis,id:part.id,author:"carol",source:"manual",
        reason:"Delivered",reference:"doc",human:true});
    }
    status(outcome(p,records),"READY");
    records[0].position=42;
    status(outcome(p,records),"BLOCKED");
  }
});
test("Путь от attach и finish до решения complete. Активный резерв, отзыв и смена результата",async t=>{
  const {client,stamp}=await activeFinish(t,{units:[stages[0]],rows:[stages[0]],
    settings:{acceptance:{mode:"manual"}}});
  const options=client("one");
  const finish=ready(await prepareFinish(options,{expected:stamp,unit:"S-01"}));
  const {stamp:expected}=ready(await applyFinish(options,finish));
  const {withVerifiedBinding}=await installedModule("application/core-root");
  const {activeWork}=await installedModule("application/core-actions");
  const {outcomeSnapshot}=await installedModule("application/core-access");
  options.outcomeFacts={result:digest("current"),acceptancesComplete:true};
  const work=await withVerifiedBinding(options,{id:expected.id},context=>activeWork(options,{expected},context));
  const snapshot=()=>coveragePlan(outcomeSnapshot(work,options),options);
  const p=snapshot();
  const approval=vote(p,{subject:{kind:"plan",id:expected.id},observedAt:p.now});
  status(await clientOutcome(options,p,[approval],"complete"),"READY");
  status(outcome({...p,leases:[{}]},[approval]),"BLOCKED");
  status(outcome({...p,results:{"S-01":digest("new")}},[approval]),"BLOCKED");
  status(outcome(p,[{...approval,revoked:true}]),"BLOCKED");
  options.finishFacts.criteria["S-01"]=false;
  status(outcome(snapshot(),[approval]),"BLOCKED");
});
test("Приёмка этапов по отдельности и проверка основания голоса после смены результата",()=>{
  const p=fixture({settings:{acceptance:{mode:"manual",scope:"stage"}}});
  const [a,b]=stages.map(({id,kind})=>vote(p,{subject:{id,kind}}));
  status(outcome(p,[a]),"BLOCKED");
  status(outcome(p,[a,b]),"READY");
  p.results["S-02"]=digest("new");
  status(outcome(p,[a,b]),"BLOCKED");
  status(outcome(p,[a,vote(p,{subject:b.subject})]),"READY");
});
test("Режим без отдельного акта не скрывает отозванное ревью кода и опровержение критерия",()=>{
  const p=fixture({settings:{review:{rules:[{type:"code",source:"user"}]}}});
  const approved=vote(p,{kind:"review",type:"code"});
  status(outcome(p,[approved]),"READY");
  status(outcome(p,[approved,{...approved,revoked:true}]),"BLOCKED");
  p.facts.criteria["S-01"]=false;
  status(outcome(p,[approved]),"BLOCKED");
});
test("Результат не подменяет согласование редакции из 10",()=>{
  const p=fixture({settings:{review:{plan:{required:true,type:"architecture",source:"user"}}}});
  const target=digest("approval");
  p.intentTarget=target;
  p.intentFacts={reviewsComplete:true,reviews:[{target,principal:"alice",id:"alice",source:"user",
    type:"architecture",at:now,authorized:true,decision:"approved"}]};
  status(outcome(p),"READY");
  p.intentFacts.reviews[0].revoked=true;
  status(outcome(p,[vote(p,{kind:"review",type:"code"})]),"BLOCKED");
});
test("Поставка задачи не обходит критерий составного этапа",()=>{
  const units=[...chain,{id:"T",kind:"task",parent:"S-01",criterion:"Works"}];
  const p=fixture({units,settings:{delivery:direct,execution:{dependency:"delivered"}}});
  p.facts.evidence=rows(p,"S-01");
  p.progress={T:"done"};
  status(workAdmission(p,chain[1]),"BLOCKED");
  p.progress["S-01"]="done";
  status(workAdmission(p,chain[1]),"READY");
});
test("N14 проверка новой вершины сохраняет исходную поставку, прежний CI не переносится",()=>{
  const p=deliveryPlan({...direct,exactHead:true,jobs:["build"]});
  const evidence=rows(p).map(row=>({...row,jobsComplete:true,jobs:[{name:"build",revision:row.output,passed:true}]}));
  const before=outcome(p,evidence);
  status(before,"READY");
  p.facts.targetHeads.main=sha("B");
  status(outcome(p,evidence),"BLOCKED");
  for(const row of evidence) row.output=p.facts.targetHeads.main;
  status(outcome(p,evidence),"BLOCKED");
  for(const row of evidence) row.jobs[0].revision=row.output;
  const after=outcome(p,evidence);
  status(after,"READY");
  assert.deepEqual(after.basis.deliveries.map(row=>row.input),before.basis.deliveries.map(row=>row.input));
});
test("R16 совокупность связей delivered не позволяет зачесть один коммит дважды",()=>{
  const units=[...stages,{...stage("S-03"),dependsOn:["S-01","S-02"]}];
  const p=fixture({units,settings:{delivery:direct,execution:{dependency:"delivered"}}});
  delete p.progress["S-03"];
  const [a,b]=rows(p);
  p.facts.evidence=[a,{...b,input:a.input,id:a.id}];
  status(workAdmission(p,units[2]),"BLOCKED");
  p.facts.evidence=[a,b];
  status(workAdmission(p,units[2]),"READY");
  p.waits.edges.push(structuredClone(p.waits.edges[0]));
  status(workAdmission(p,units[2]),"READY");
});
test("R16 межплановая поставка требует свидетельств действующей редакции при начале и приёмке",()=>{
  const p=fixture(),supplier=fixture({settings:{delivery:direct}});
  supplier.stamp.id="api";
  const subject=({stamp:{project,store,id,generation,revision}})=>({key:{project,store,id,generation},revision,
    kind:"stage",id:"S-01"});
  const link={type:"depends-on",condition:"delivered",source:"registry",from:subject(p),to:subject(supplier)};
  p.waits=ready(buildWaits({...p.effective.graph,...p.stamp,workspacePlans:[{...supplier.effective.graph,...supplier.stamp}]},[link]));
  p.facts.satisfies=()=>true;
  function expect(expected) {
    status(workAdmission({...p,progress:{}},stages[0]),expected);
    status(outcome(p),expected);
  }
  expect("UNKNOWN");
  p.facts.suppliers=[supplier];
  expect("UNKNOWN");
  supplier.facts.evidence=rows(supplier,"S-01");
  expect("READY");
  supplier.facts.evidence[0].revoked=true;
  expect("BLOCKED");
  supplier.stamp.revision++;
  supplier.facts.evidence=rows(supplier,"S-01");
  expect("UNKNOWN");
});
test("R16 отзыв отдельной записью исключает прежнее ревью замысла в обоих порядках",()=>{
  const rule={required:true,source:"user",type:"architecture"};
  const p=fixture({settings:{review:{plan:rule}}});
  const target=p.intentTarget=digest("proposal");
  const approved={target,principal:"alice",id:"alice",source:"user",type:"architecture",at:now,authorized:true,decision:"approved"};
  const revoked={...approved,revoked:true};
  for(const reviews of [[approved,revoked],[revoked,approved]]) {
    p.intentFacts={reviewsComplete:true,reviews};
    status(outcome(p),"BLOCKED");
  }
});
test("III-3 принимающий читает снимок без полномочия begin",async t=>{
  const {stamp,client}=await activeFinish(t);
  const a=client("a");
  a.actor.actions=["accept","complete"];
  const {withVerifiedBinding}=await installedModule("application/core-root");
  const {activeWork}=await installedModule("application/core-actions");
  for(const action of a.actor.actions) {
    const result=await withVerifiedBinding(a,{id:stamp.id},async context=>{
      try {return (await activeWork(a,{expected:stamp},context,undefined,action)).plan.stamp;}
      catch(error) {return error.result;}
    });
    assert.deepEqual(result,stamp);
  }
  const input={expected:stamp,unit:"T-01",action:"accept"};
  status(await prepareBegin(a,input),"BLOCKED");
  status(await prepareFinish(a,input),"BLOCKED");
});

test("C02 C07 задача T-01, предупреждение, поставка и независимое ревью кода",async t=>{
  const {finishSizes}=await installedModule("kernel/decision/execution");
  const plan=fixture({...example(2),...example(7)});
  assert.equal(plan.settings.review.mode,"impact");
  const task=id=>plan.units.find(u=>u.id===id);
  const api=task("T-01");
  const sizes=actual=>ready(finishSizes(plan.effective,[api],{"T-01":{actual}}));
  assert.deepEqual(sizes(500).warnings,[]);
  assert.deepEqual(sizes(501).warnings,[{code:"SIZE_LIMIT",unit:"T-01"}]);
  const deliveries=rows(plan);
  assert.deepEqual(deliveries.map(row=>[row.part,row.source,row.target]),[["S-01","gitlab","main"],["S-02","gitlab","main"]]);
  const start=(id,evidence)=>workAdmission({...plan,progress:{"T-01":"done","S-01":"done"},
    facts:{...plan.facts,evidence}},task(id));
  status(start("T-03",[]),"READY");
  assert.equal(start("T-02",[]).reasons[0].code,"DELIVERY_MISSING");
  status(start("T-02",[deliveries[0]]),"READY");
  const {root}=temporaryProject(t);
  mkdirSync(join(root,"src/api"),{recursive:true});
  writeFileSync(join(root,"src/api/items.ts"),"export const items = ['Tea'];");
  const runners={"C-01":{version:"1",run:async()=>({complete:true,passed:true,observed:"GET /items",
    selected:1,executed:1,failed:0,skipped:0})}};
  const options={root,runners,actor:{id:"alice"},operationId:"one",now:()=>new Date(now)};
  const {observations}=await runCoverage(plan,options);
  const checked=coveragePlan(plan,options);
  const approval=vote(checked);
  const code=vote(checked,{id:"d",principal:"d",subject:{kind:"task",id:"T-01"},kind:"review",type:"code",independent:true});
  for(const action of ["accept","complete"]){
    const decide=(...votes)=>outcome(checked,[...deliveries,...observations,...votes],action);
    status(decide(approval),"BLOCKED");
    status(decide(code),"BLOCKED");
    status(decide(approval,{...code,principal:"alice"}),"BLOCKED");
    status(decide(approval,code),"READY");
    status(outcome(checked,[...deliveries,approval,code],action),"UNKNOWN");
  }
});

test("C09 C12 C14 C16 сброс маршрута, три MR и две группы приёмки",()=>{
  const project={version:4,project:"shop"};
  const graph={...example(10),...example(12)};
  const saved=ready(resolveSettings(project,undefined,graph)).graph;
  const direct=ready(resolveSettings(project,saved,example(9))).graph;
  assert.deepEqual(direct.settings.delivery,example(14).settings.delivery);
  status(resolveSettings(project,{...saved,...example(9)},{}),"BLOCKED");
  status(resolveSettings({...project,defaults:example(9).settings},undefined,graph),"BLOCKED");
  const plan=fixture(graph);
  const [a,b,final]=rows(plan);
  assert.deepEqual([a,b,final].map(r=>[r.source,r.target]),[["gitlab",feature],["gitlab",feature],["gitlab","main"]]);
  status(admission(plan,[a]),"READY");
  status(outcome(plan,[a,b]),"UNKNOWN");
  status(outcome(plan,[a,b,{...final,integrated:false}]),"BLOCKED");
  status(outcome(plan,[a,b,final]),"READY");
  const p=fixture({...example(10),settings:{...example(14).settings,...example(16).settings}});
  const deliveries=rows(p);
  assert.deepEqual(deliveries.map(r=>[r.part,r.source,r.target]),[["S-01","gitlab","main"],["S-02","gitlab","main"]]);
  const user=vote(p),remote=vote(p,{source:"gitlab",id:"d",principal:"d",independent:true});
  for(const subset of [[],[user],[remote],[user,{...remote,principal:"alice"}],[user,{...remote,source:"github"}]])
    status(outcome(p,[...deliveries,...subset]),"BLOCKED");
  status(outcome(p,[...deliveries,user,remote]),"READY");
});

test("C10 C13 C15 два коммита Git, проверка ветки и отдельное свидетельство итогового MR",async t=>{
  for(const number of [13,15]) {
    const {root,git}=temporaryProject(t);
    const plan=fixture({...example(10),...example(number)});
    const target=number===13?feature:"main";
    git("branch","other");
    if(number===13) git("switch","-qc",feature);
    const [a,b,final]=rows(plan);
    const commits=[];
    for(const unit of plan.units) {
      const [path]=unit.paths;
      mkdirSync(join(root,path),{recursive:true});
      writeFileSync(join(root,path,"items"),unit.criterion);
      git("add",path);
      git("-c","user.name=A","-c","user.email=a@example.invalid","commit","-qm",unit.id);
      commits.push(git("rev-parse","HEAD"));
    }
    const head=git("rev-parse",target);
    plan.facts.targetHeads[target]=head;
    const observe=(part,i,branch=target)=>localGitEvidence({git,now,link:{kind:"delivery",id:commits[i],
      paths:[plan.units[i].paths[0]+"/items"],target:branch,part:part.part,basis:part.basis,
      units:part.units,results:part.results,author:"alice",revoked:false,authorized:true}});
    const first=await observe(a,0),second=await observe(b,1);
    for(const row of [first,second]) {
      assert.equal(row.integrated,true);
      assert.equal(row.preserved,true);
      assert.equal(row.output,head);
    }
    status(admission(plan,[first]),"READY");
    const wrong=await observe(b,1,"other");
    assert.equal(wrong.integrated,false);
    status(outcome(plan,[first,wrong]),"UNKNOWN");
    if(number===13) {
      status(outcome(plan,[first,second]),"UNKNOWN");
      git("switch","-q","main");
      git("merge","-q","--ff-only",feature);
      plan.facts.targetHeads.main=git("rev-parse","main");
      status(outcome(plan,[first,second]),"UNKNOWN");
      status(outcome(plan,[first,second,{...final,input:head,output:head}]),"READY");
    } else {
      assert.equal(final,undefined);
      status(outcome(plan,[first,second]),"READY");
    }
  }
});

for(const action of ["activate","revise"]) test("R16 после "+action+" межплановая поставка проверяется при начале и приёмке",async t=>{
  const {request,api,open,id,unit}=await catalog(t);
  const draft=await call(api,request);
  const prior=action==="activate"?draft:await call(api,{id,action:"activate",expected:draft.stamp});
  const supplier=fixture({settings:{delivery:direct}});
  supplier.stamp.id="api";
  supplier.stamp.revision=4;
  supplier.facts.evidence=rows(supplier,"S-01");
  const {waitSubject}=await installedModule("kernel/decision/links");
  const from=waitSubject(prior.stamp,request.graph.units[0]),to=waitSubject(supplier.stamp,stages[0]);
  const link={type:"depends-on",condition:"delivered",source:"registry",from,to};
  const revisionFacts={links:[link],workspacePlans:[{...supplier.effective.graph,...supplier.stamp}]};
  const client=()=>open({revisionFacts,now:()=>new Date(now),workFacts:{suppliers:[supplier]},
    outcomeFacts:{result:digest("Catalog shown")}});
  const graph={units:[{...request.graph.units[0],criterion:"Catalog shown"}]};
  const update={action,id,expected:prior.stamp,graph};
  const active=await call(client(),update);
  assert.equal(active.stamp.revision,prior.stamp.revision+1);
  const begin={id,action:"begin",unit,expected:active.stamp};
  supplier.stamp.revision++;
  status(await client().preview(begin),"UNKNOWN");
  supplier.stamp.revision--;
  const started=await call(client(),begin);
  const done=await call(client(),{...begin,action:"finish",expected:started.stamp});
  const accept={id,action:"accept",expected:done.stamp};
  supplier.facts.evidence[0].revoked=true;
  status(await client().preview(accept),"BLOCKED");
  supplier.facts.evidence[0].revoked=false;
  await call(client(),accept);
  const {waits}=apiReady(await client().read({id,action:"status"}));
  assert.deepEqual(waits.edges[0].from,{...from,revision:active.stamp.revision});
  assert.deepEqual(waits.edges[0].to,to);
  assert.deepEqual(waits.blocks[0].to,waits.edges[0].from);
  assert.deepEqual(waits.blocks[0].from,to);
});

test("N14 ручная поставка с проверкой вершины или CI требует свидетельства сохранности при complete",()=>{
  for(const rule of [{exactHead:true},{jobs:["tests"]},{workflow:{requireSuccessfulCI:true}},{}]) {
    const delivery={strategy:"manual",provider:"manual",target:"main",exactHead:false,...rule};
    const plan=fixture({settings:{delivery}});
    const evidence=rows(plan).map(row=>({...row,human:true,reason:"Delivered",reference:"doc",jobsComplete:true,
      jobs:[{name:"tests",revision:row.output,passed:true}]}));
    status(outcome(plan,evidence),"READY");
    const required=!!Object.keys(rule).length;
    for(const [preserved,expected] of [[false,"BLOCKED"],[undefined,"UNKNOWN"]]) {
      const decision=outcome(plan,evidence.map(row=>({...row,preserved})));
      status(decision,required?expected:"READY");
      if(required) assert.ok(decision.reasons.some(r=>r.code==="DELIVERY_PRESERVATION"));
    }
  }
});
