import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";
import {activeFinish,ready} from "../helpers/core-finish.mjs";

const {resolveSettings}=await installedModule("kernel/settings");
const {digest}=await installedModule("kernel/hash");
const {coverage}=await installedModule("kernel/planning/coverage");
const {coveragePlan,runCoverage}=await installedModule("application/core-extension-results");
const {prepareFinish,applyFinish}=await installedModule("application/core-actions");
const web={environment:"production",platform:"chrome"};
const app={environment:"production",platform:"android"};
const time=Date.parse("2026-12-17T00:00:00Z");
const api={id:"C-API",type:"contract",unit:"T",scenarios:["off","on"]};
const e2e={id:"C-E2E",type:"e2e",scenarios:["on","reset"]};
const delta=(id,names)=>({id,area:id,rule:"stock",name:"Stock",operation:"ADDED",
  scenarios:names.map(name=>({name,sha256:digest(name)})),baseScenarios:[]});
const row=(scenario,extra={})=>({...web,delta:"D",scenario,build:"build1",observed:"Full list",passed:true,...extra});
const result=(cases,extra={})=>({passed:true,complete:true,observed:"Shop",artifact:"run.log",limitations:"web",
  performer:"Alice",selected:cases.length,executed:cases.length,failed:0,skipped:0,cases,...extra});
function fixture(t,{checks=[api,e2e],settings={},deltas=[delta("D",["off","on","reset"])],prepared,constraints}={}) {
  const {root}=temporaryProject(t);
  writeFileSync(join(root,"code"),"dirty");
  const requirements=deltas.map(({id,area,rule,name,operation,absenceCheck})=>({id,area,rule,name,operation,units:["T"],
    checks:checks.filter(c=>c.required!==false).map(c=>c.id),...(absenceCheck&&{absenceCheck})}));
  const effective=ready(resolveSettings({version:4,project:"shop",...(constraints&&{constraints})},undefined,{
    units:[{kind:"stage",id:"T",criterion:"Shop works",paths:["code"]}],checks,
    requirements,settings:{checks:{policy:"explicit",exactBuild:true,...settings}}}));
  const stamp={project:"shop",store:"main",id:"shop",generation:1,policyRevision:1,
    revision:1,stateVersion:1,intent:digest(effective.graph)};
  const plan={stamp,effective,deltas,prepared,facts:{build:"build1"}};
  const reports={"C-API":result([row("off"),row("on")]),"C-E2E":result([row("on"),row("reset")])};
  const runners=Object.fromEntries(effective.obligations.checks.map(({id})=>[id,{version:"v1",targets:[web],
    run:async()=>reports[id]}]));
  const options={root,runners,actor:{id:"alice"},operationId:"one",now:()=>new Date(time)};
  const run=patch=>runCoverage(plan,{...options,...patch});
  const read=(observations,patch)=>coverage(coveragePlan(plan,{...options,...patch}),observations);
  return {root,plan,runners,reports,options,run,read};
}
test("P29 off/on/reset. Общий успех, пропуск, чужая сборка и новая попытка",async t=>{
  const {reports,run,read}=fixture(t);
  reports["C-E2E"]=result([row("on",{skipped:true}),row("reset",{build:"other"})]);
  const {observations}=await run();
  const decision=read(observations);
  assert.equal(decision.status,"UNKNOWN");
  const report=decision.report;
  assert.equal(report.covered,1);
  assert.equal(report.total,3);
  assert.equal(report.confirmed.length,2);
  assert.deepEqual(report.gaps.map(g=>[g.scenario,g.code]),[["on","NOT_OBSERVED"],["reset","BUILD_MISMATCH"]]);
  reports["C-E2E"]=result([row("on"),row("reset")]);
  const again=await run({operationId:"two",after:observations});
  assert.equal(ready(read([...again.observations,...observations])).covered,3);
  assert.equal(read(observations).report.covered,1);
});
test("P27 неоднозначная дельта, повтор ID, две платформы и отсутствующая среда",async t=>{
  const deltas=[delta("D",["on"]),delta("X",["on"])];
  const invalid=fixture(t,{checks:[{...api,scenarios:["on"]}],deltas});
  assert.equal(invalid.read([]).status,"BLOCKED");
  const {reports,runners,run,read}=fixture(t,{checks:[{...api,scenarios:deltas.map(({id:delta})=>({delta,scenario:"on"}))}],deltas});
  runners["C-API"].targets.push(app);
  reports["C-API"]=result([row("on"),row("on",{...app,delta:"X"}),row("on",{environment:undefined,delta:"X"})]);
  const {observations}=await run();
  assert.equal(read(observations).report.gaps.length,2);
  assert.equal(read(observations).report.covered,0);
  reports["C-API"].cases=[web,app].flatMap(target=>deltas.map(d=>row("on",{...target,delta:d.id})));
  assert.equal(ready((await run()).decision).covered,2);
});
test("P28 необязательная ошибка видна отдельно, опровержение обязательного критерия блокирует",async t=>{
  const {reports,run}=fixture(t,{checks:[api,e2e,{id:"extra",type:"lint",required:false}]});
  reports.extra=result([],{passed:false,observed:"lint failed"});
  assert.equal(ready((await run()).decision).warnings.length,1);
  reports.extra.violates="T";
  assert.equal((await run()).decision.status,"READY"); // точная сборка ещё неизвестна
  reports.extra.build="build1";
  const {decision}=await run();
  assert.equal(decision.status,"BLOCKED");
  assert.equal(decision.report.refuted[0].violates,"T");
});
test("P39 конкурирующие отчёты, частичный verify и обязательный общий сценарий",async t=>{
  const {reports,run,read}=fixture(t);
  const a=await run();
  reports["C-E2E"].cases[1].passed=false;
  const b=await run({operationId:"parallel"});
  assert.equal(b.decision.status,"BLOCKED");
  const other=await run({operationId:"other",actor:{id:"other"}});
  assert.equal(read([...a.observations,...other.observations]).status,"BLOCKED");
  for(const rows of [[...a.observations,...b.observations],[...b.observations,...a.observations]])
    assert.equal(read(rows).status,"BLOCKED");
  reports["C-E2E"].cases[1].passed=true;
  const c=await run({operationId:"later",after:b.observations});
  assert.equal(read([...b.observations,...c.observations]).status,"READY");
  assert.equal((await run({mode:"focused",focus:"T"})).decision.status,"UNKNOWN");
  reports["C-E2E"].cases=[];
  assert.equal((await run()).decision.status,"UNKNOWN");
});
test("N08 explicit, adaptive, strict, полное влияние и обязательное правило проекта",async t=>{
  const extra={id:"extra",type:"lint",required:false},other={...extra,id:"other"};
  for(const policy of ["explicit","adaptive","strict"]) {
    const {plan,run,read}=fixture(t,{settings:{policy},checks:[api,e2e,extra,other,{...extra,id:"unrelated"}],
      constraints:{checks:{rules:[{...other,required:true}]}}});
    const analysis={checks:["extra"],complete:true,inputDigest:digest("analysis")};
    const {decision}=await run({analysis});
    assert.equal(decision.status,"UNKNOWN");
    assert.deepEqual(decision.report.required.sort(),["C-API","C-E2E","other",...(policy==="explicit"?[]:["extra"]),...(policy==="strict"?["unrelated"]:[])].sort());
    assert.equal(read([],{analysis:{...analysis,complete:false}}).reasons.some(r=>r.code==="COVERAGE_UNKNOWN"),policy!=="explicit");
    assert.equal(plan.effective.obligations.checks.find(c=>c.id==="other").required,true);
  }
});
test("P29 происхождение, время, отзыв, fresh и незакоммиченные правки",async t=>{
  const {runners,root,run,read,plan}=fixture(t,{checks:[{...api,ttl:20},e2e]});
  const runner=runners["C-API"];
  runner.ttl=10;
  runner.fresh=true;
  const {observations}=await run();
  assert.equal(read(observations).status,"READY");
  plan.stamp.revision++;
  assert.equal(read(observations).status,"UNKNOWN");
  plan.stamp.revision--;
  for(const patch of [{operationId:"new"},{actor:{id:"bob"}},{now:()=>new Date(time+10)},{now:()=>new Date(time-1)}])
    assert.equal(read(observations,patch).status,"UNKNOWN");
  const changed=structuredClone(observations);
  changed[0].report.observed="forged";
  assert.equal(read(changed).status,"UNKNOWN");
  runner.revoked=true;
  assert.notEqual(read(observations).status,"READY");
  runner.revoked=false;
  runner.version="v2";
  assert.equal(read(observations).status,"UNKNOWN");
  runner.version="v1";
  plan.stamp.stateVersion++;
  assert.equal(read(observations).status,"READY");
  writeFileSync(join(root,"code"),"dirty v2");
  assert.equal(read(observations).status,"UNKNOWN");
});
test("P17 P18 отрицательный результат исследования и пропуск второго случая",async t=>{
  const cases=["copy-available","copy-unavailable"];
  const prepared={experiments:[{question:"Q",method:"restore",revision:digest("experiment"),
    cases:cases.map(scenario=>({scenario,check:"C",unit:"T"}))}]};
  const {reports,run,read}=fixture(t,{deltas:[],checks:[{id:"C",unit:"T",type:"manual",scenarios:cases}],prepared});
  const observed=cases.map(s=>row(s,{delta:undefined,question:"Q",conclusion:"negative",basis:"log",method:"restore"}));
  reports.C=result(observed,{procedure:"Restore the work in each copy and inspect the result"});
  const {observations}=await run();
  assert.equal(ready(read(observations)).covered,2);
  reports.C.cases.pop();
  assert.equal((await run()).decision.report.gaps[0].scenario,"copy-unavailable");
  prepared.experiments[0].revision=digest("new");
  assert.equal(read(observations).status,"UNKNOWN");
});
test("P23 отсутствие поведения подтверждают отдельно от успеха другой команды",async t=>{
  const d={...delta("D",[]),operation:"REMOVED",absenceCheck:"C",baseScenarios:delta("D",["old"]).scenarios};
  const {reports,run}=fixture(t,{deltas:[d],checks:[{id:"C",type:"contract"}]});
  reports.C=result([row("new")]);
  assert.equal((await run()).decision.status,"UNKNOWN");
  reports.C=result([row("old",{behavior:"preserved"})]);
  assert.equal((await run()).decision.status,"BLOCKED");
  reports.C=result([row("old",{behavior:"absent"})]);
  assert.equal((await run()).decision.status,"READY");
});
test("Семь направлений сверки реализации и основания неприменимости",async t=>{
  const {plan,run,read}=fixture(t,{settings:{verifyImplementation:true}});
  plan.facts.result=digest("files");
  const {observations}=await run();
  assert.equal(read(observations).report.verification.missing.length,7);
  const findings=["completeness","correctness","architecture","scenarios","regressions","scope","documentation"]
    .map(area=>({area,subject:{kind:"plan",id:plan.stamp.id},revision:plan.stamp.intent,result:plan.facts.result,
      authorized:true,revoked:false,source:"test",kind:"behavior",location:"code",reason:"not public",
      observed:"works",recommendation:"keep",gaps:[],severity:"info",status:area==="documentation"?"NOT_APPLICABLE":"VERIFIED"}));
  plan.facts.verification={findings};
  assert.equal(ready(read(observations)).notApplicable.length,1);
  findings[1].kind="structure";
  assert.equal(read(observations).status,"UNKNOWN");
});
test("Из реального attach в finish принимается только подтверждённая проверка задачи",async t=>{
  const {client,stamp,state,root}=await activeFinish(t,{checks:[{id:"C",type:"contract",unit:"T-01",scenarios:["on"]}]});
  const o=client("a");
  writeFileSync(join(root,"code"),"result");
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  const plan={...choice,stamp};
  o.operationId="one";
  o.runners={C:{version:"v1",files:["code"],targets:[web],run:()=>result([row("on",{delta:undefined})])}};
  assert.equal((await prepareFinish(o,{expected:stamp,unit:"T-01"})).status,"UNKNOWN");
  const {decision,observations}=await runCoverage(plan,o);
  o.finishFacts.checks=ready(decision).checks;
  assert.equal((await prepareFinish(o,{expected:stamp,unit:"T-01"})).status,"UNKNOWN");
  o.finishFacts.observations=observations;
  const preview=ready(await prepareFinish(o,{expected:stamp,unit:"T-01"}));
  assert.equal(ready(await applyFinish(o,preview)).unit,"T-01");
});
test("P29 наблюдения разных сред дополняют друг друга, неполный повтор не отменяет отказ",async t=>{
  const {reports,runners,run,read}=fixture(t,{checks:[{...api,scenarios:["on"]}],deltas:[delta("D",["on"])]});
  runners["C-API"].targets.push(app);
  reports["C-API"]=result([row("on")]);
  const webRun=await run();
  reports["C-API"]=result([row("on",app)]);
  const appRun=await run({operationId:"app"});
  assert.equal(read([...webRun.observations,...appRun.observations]).status,"READY");
  reports["C-API"]=result([row("on",{passed:false})]);
  const bad=await run({operationId:"bad"});
  reports["C-API"]=result([row("on",app)]);
  const later=await run({operationId:"later",after:bad.observations});
  assert.equal(read([...bad.observations,...later.observations]).status,"BLOCKED");
});
test("P17 единственный опыт без checks[] и проверка метода",async t=>{
  const prepared={experiments:[{question:"Q",method:"restore",revision:digest("question"),cases:[{unit:"T"}]}]};
  const {runners,run}=fixture(t,{deltas:[],checks:[],prepared});
  const proof=row(undefined,{delta:undefined,question:"Q",basis:"log",method:"restore",conclusion:"negative"});
  runners["question:Q"]={version:"1",targets:[web],run:()=>result([proof],{procedure:"Restore the work and inspect the result"})};
  assert.equal((await run()).decision.status,"READY");
  proof.method="other";
  assert.equal((await run()).decision.status,"UNKNOWN");
});
test("Проверка изменения входа во время запуска и предварительный просмотр",async t=>{
  const {root,run,runners}=fixture(t);
  let count=0;
  runners["C-API"].run=()=>{
    count++;
    writeFileSync(join(root,"code"),"new");
    return result([row("off"),row("on")]);
  };
  assert.equal((await run({mode:"plan"})).observations.length,0);
  assert.equal(count,0);
  assert.equal((await run()).decision.status,"UNKNOWN");
  assert.equal(count,1);
});
test("P29 тип источника, отзыв попытки, журнал и текущий снимок плана",async t=>{
  const {plan,run,read,reports,options,runners}=fixture(t,{checks:[{id:"A",type:"agent"},{id:"X",type:"external"}],deltas:[]});
  const proof=row(undefined,{delta:undefined});
  reports.A=result([proof]);
  reports.X=result([proof]);
  assert.equal((await run()).decision.status,"UNKNOWN");
  reports.A.reportVerified=true;
  assert.equal((await run()).decision.status,"UNKNOWN");
  reports.X.runId="job-1";
  runners.X.run=({key})=>({...reports.X,input:key});
  const {sha256}=await installedModule("kernel/hash");
  reports.X.checksum=sha256("real");
  plan.facts.logs={"run.log":"real"};
  const {observations}=await run();
  assert.equal(read(observations).status,"READY");
  assert.notEqual(read(observations,{actor:{id:"alice",revoked:true}}).status,"READY");
  plan.facts.revoked=[observations[0].attempt];
  assert.equal(read(observations).status,"UNKNOWN");
  plan.facts.revoked=[];
  plan.facts.logs["run.log"]="other";
  assert.equal(read(observations).status,"UNKNOWN");
  plan.facts.logs["run.log"]="real";
  const snapshot=coveragePlan(plan,options);
  snapshot.stamp={...snapshot.stamp,policyRevision:2};
  assert.equal(coverage(snapshot,observations).status,"UNKNOWN");
});
test("P29 проверка одной попытки с неполным ответом и предыдущим успехом",async t=>{
  const {run,reports}=fixture(t);
  const {observations}=await run();
  reports["C-E2E"].cases.pop();
  const next=await run({operationId:"retry",after:observations});
  assert.equal(next.decision.status,"UNKNOWN");
});
test("P28 повторная проверка опровергнутого критерия должна подтвердить тот же случай",async t=>{
  const {reports,runners,run}=fixture(t,{checks:[api,e2e,{id:"extra",type:"lint",required:false}]});
  runners.extra.targets.push(app);
  reports.extra=result([row("on",{violates:"T",passed:false})]);
  const first=await run();
  assert.equal(first.decision.status,"BLOCKED");
  for(const retry of [{complete:false},result([row("on",{criterion:"T",...app})]),
    result([row("off",{criterion:"T"})]),result([row("on")]),result([row("on",{criterion:"T",build:"build2"})])]) {
    reports.extra=retry;
    const {decision}=await run({operationId:"retry",after:first.observations});
    assert.equal(decision.status,"BLOCKED",JSON.stringify(retry));
    assert.equal(decision.report.refuted[0].violates,"T");
  }
  reports.extra=result([row("on",{criterion:"T"})]);
  assert.equal((await run({operationId:"fixed",after:first.observations})).decision.status,"READY");
});
test("P29 ослабление ttl или fresh в обработчике не продлевает полученное свидетельство",async t=>{
  const {runners,run,read}=fixture(t,{checks:[{...api,ttl:20},e2e]});
  const runner=runners["C-API"];
  runner.ttl=10;
  runner.fresh=true;
  const {observations}=await run();
  runner.ttl=100;
  runner.fresh=false;
  assert.equal(read(observations,{now:()=>new Date(time+15)}).status,"UNKNOWN");
  assert.equal(read(observations,{operationId:"new"}).status,"UNKNOWN");
  assert.equal(read(observations,{now:()=>new Date(time+9)}).status,"READY");
  const next=await run();
  runner.ttl=5;
  assert.equal(read(next.observations,{now:()=>new Date(time+7)}).status,"UNKNOWN");
  runner.fresh=true;
  assert.equal(read(next.observations,{operationId:"new"}).status,"UNKNOWN");
});
test("P29 недоступная попытка сохраняется, прежний успех не подменяет повтор, отказ остаётся",async t=>{
  const {reports,runners,run}=fixture(t);
  const success=await run();
  reports["C-E2E"]=result([],{passed:false,build:"build1"});
  const bad=await run({operationId:"bad"});
  for(const attempt of [()=>null,()=>{throw Error("private");}]) {
    runners["C-E2E"].run=attempt;
    const retry=await run({operationId:"retry",after:success.observations});
    assert.equal(retry.decision.status,"UNKNOWN");
    assert.equal(retry.observations.length,2);
    assert.ok(retry.decision.reasons.some(r=>r.code==="CHECK_UNAVAILABLE"));
    assert.equal(JSON.stringify(retry).includes("private"),false);
    assert.equal((await run({operationId:"retry",after:bad.observations})).decision.status,"BLOCKED");
  }
});
test("P29 процедура ручной проверки, внешний ответ и его привязка к запуску",async t=>{
  const {reports,runners,run,plan}=fixture(t,{checks:[{id:"M",type:"manual"},{id:"X",type:"external"}],deltas:[]});
  const proof=row(undefined,{delta:undefined});
  reports.M=result([proof]);
  reports.X=result([proof],{runId:"service-1"});
  const incomplete=await run();
  assert.equal(incomplete.decision.status,"UNKNOWN");
  assert.equal(incomplete.decision.report.gaps.length,2);
  reports.M.procedure="Start browser, enable stock filter and inspect the list";
  const {sha256}=await installedModule("kernel/hash");
  plan.facts.logs={"run.log":"service-1 result"};
  reports.X.checksum=sha256(plan.facts.logs["run.log"]);
  reports.X.input=digest("wrong");
  assert.equal((await run()).decision.status,"UNKNOWN");
  runners.X.run=({key})=>({...reports.X,input:key});
  const complete=await run();
  assert.equal(complete.decision.status,"READY");
  assert.equal(complete.observations.find(r=>r.check==="M").report.procedure,reports.M.procedure);
  delete plan.facts.logs;
  assert.equal((await run()).decision.status,"UNKNOWN");
});
test("P28 общий отчёт связывает опровержение и повтор с фактической средой",async t=>{
  const {reports,run}=fixture(t,{checks:[api,e2e,{id:"extra",type:"lint",required:false}]});
  reports.extra=result([row("on")],{passed:false,violates:"T"});
  const bad=await run();
  assert.equal(bad.decision.status,"BLOCKED");
  reports.extra=result([row("on",app)],{criterion:"T",build:"build1"});
  assert.equal((await run({operationId:"retry",after:bad.observations})).decision.status,"BLOCKED");
  reports.extra=result([row("on")],{criterion:"T",build:"build1"});
  assert.equal((await run({operationId:"fixed",after:bad.observations})).decision.status,"READY");
});
test("P28 противоречия общего отчёта со случаями не снимают опровержение",async t=>{
  const {reports,run}=fixture(t,{checks:[api,e2e,{id:"extra",type:"lint",required:false}]});
  reports.extra=result([row("on")],{passed:false,violates:"T"});
  const bad=await run();
  assert.equal(bad.decision.status,"BLOCKED");
  const statuses=[];
  for(const [summary,cases] of [[{build:"build1"},[row("on",{build:"build2"})]],
    [{platform:"android"},[row("on")]],[{environment:"mock"},[row("on")]],
    [{},[row("on"),row("reset",{build:"build2"})]]]) {
    reports.extra=result(cases,{criterion:"T",...summary});
    statuses.push((await run({operationId:"retry",after:bad.observations})).decision.status);
  }
  assert.deepEqual(statuses,Array(4).fill("BLOCKED"));
});
test("P28 неполный необязательный отчёт не скрывает фактический сбой случая",async t=>{
  const {reports,run}=fixture(t,{checks:[api,e2e,{id:"extra",type:"lint",required:false}]});
  reports.extra={complete:false,cases:[row("on",{passed:false})]};
  const {decision}=await run();
  assert.deepEqual(ready(decision).warnings.map(r=>[r.check,r.code]),[["extra","OPTIONAL_FAILED"]]);
});
test("III-2 запись finish повторно сверяет runner.files, срок и отзыв",async t=>{
  const {client,stamp,state,root}=await activeFinish(t,{checks:[{id:"C",type:"contract",unit:"T-01",scenarios:["on"]}]});
  const o=client("a"),file=join(root,"code");
  writeFileSync(file,"before");
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  let elapsed=0;
  o.now=()=>new Date(time+elapsed);
  o.operationId="one";
  o.runners={C:{version:"v1",ttl:1000,files:["code"],targets:[web],run:()=>result([row("on",{delta:undefined})])}};
  const {observations,decision}=await runCoverage({...choice,stamp},o);
  o.finishFacts.checks=ready(decision).checks;
  o.finishFacts.observations=observations;
  const preview=ready(await prepareFinish(o,{expected:stamp,unit:"T-01"}));
  writeFileSync(file,"changed");
  assert.equal((await applyFinish(o,preview)).status,"UNKNOWN");
  writeFileSync(file,"before");
  elapsed=1000;
  assert.equal((await applyFinish(o,preview)).status,"UNKNOWN");
  elapsed=0;
  o.outcomeFacts={revoked:[observations[0].attempt]};
  assert.equal((await applyFinish(o,preview)).status,"UNKNOWN");
  delete o.outcomeFacts;
  assert.deepEqual(ready(await state.read(stamp)),stamp);
  ready(await applyFinish(o,preview));
});
test("III-5 P17 R32 исследование без checks[] требует наблюдения вопроса перед finish",async t=>{
  const units=[{kind:"stage",id:"S",criterion:"Evidence"},{kind:"task",id:"T-01",parent:"S",criterion:"Measure"}];
  const research={questions:[{id:"Q-01",section:"proposal.md#Why",method:"Measure",criterion:"Works",units:["T-01"]}]};
  const {client,state,stamp,read,original}=await activeFinish(t,{units,research});
  const o=client("a"),input={expected:stamp,unit:"T-01"};
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  const proof=row(undefined,{delta:undefined,question:"Q-01",basis:"log",method:"Measure",conclusion:"negative"});
  o.operationId="question";
  o.runners={"question:Q-01":{version:"1",targets:[web],run:()=>result([proof],{procedure:"Measure the change"})}};
  const plan={...choice,stamp};
  assert.equal(coverage(coveragePlan(plan,o),[]).report.gaps[0].code,"NOT_OBSERVED");
  const missing=await prepareFinish(o,input);
  assert.equal(missing.status,"UNKNOWN");
  assert.equal(missing.reasons[0].message,"question:Q-01");
  assert.equal(read(o).toString(),original);
  const {observations,decision}=await runCoverage(plan,o);
  ready(decision);
  o.finishFacts.observations=observations;
  const preview=ready(await prepareFinish(o,input));
  assert.deepEqual(preview.checks,["question:Q-01"]);
  assert.deepEqual(ready(await applyFinish(o,preview)).doneUnits,["S"]);
});
test("III-4 R32 первая отметка требует подтверждения именно текущего исполнителя",async t=>{
  const {client,state,stamp}=await activeFinish(t,{checks:[{id:"C",unit:"T-01",type:"contract"}]});
  const o=client("a");
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  o.operationId="one";
  o.runners={C:{version:"1",run:()=>({...result([row("ok")]),cases:undefined})}};
  const {observations,decision}=await runCoverage({...choice,stamp},o);
  ready(decision);
  o.finishFacts.observations=observations;
  const input={expected:stamp,unit:"T-01"};
  const b={...o,actor:{...o.actor,id:"bob",session:"b",workspace:"b"}};
  assert.equal((await prepareFinish(b,input)).status,"UNKNOWN");
  ready(await prepareFinish(o,input));
});
test("F1 общий отчёт не переносится между платформами",async t=>{
  const target={environment:"local",platform:"windows"};
  for(const [fields,exactBuild,accepted] of [
    [{environment:"prod",platform:"android"},false,false],
    [{environment:"local",platform:"android"},true,false],
    [{environment:"prod",platform:"windows"},true,false],
    [{platform:"android"},false,false],
    [{environment:"prod"},false,false],
    [target,true,true],
    [{},true,true]
  ]) await t.test(JSON.stringify(fields),async t=>{
    const {reports,runners,run,read}=fixture(t,{checks:[{id:"C",unit:"T",type:"e2e",required:true}],
      deltas:[],settings:{exactBuild}});
    runners.C.targets=[target];
    reports.C=result([{}],{cases:undefined,...(exactBuild&&{build:"build1"}),...fields});
    const attempt=await run();
    assert.equal(attempt.observations.length,1);
    for(const decision of [attempt.decision,read(attempt.observations)]) {
      if(accepted) assert.equal(ready(decision).covered,1);
      else {
        assert.equal(decision.status,"UNKNOWN");
        assert.equal(decision.report.covered,0);
        assert.equal(decision.report.gaps[0].code,"NOT_OBSERVED");
      }
    }
  });
});
test("B1 P29 чужая сборка не снимает общий отказ обязательной проверки при complete",async t=>{
  const {buildWaits}=await installedModule("kernel/decision/waits");
  const {evaluateOutcome}=await installedModule("kernel/decision/decide");
  const {plan,reports,run,read,options,runners}=fixture(t);
  Object.assign(plan,plan.effective.graph,{status:"active",progress:{T:"done"},results:{T:digest("result")},
    waits:ready(buildWaits({...plan.effective.graph,...plan.stamp}))});
  Object.assign(plan.facts,{criteria:{T:true},result:digest("shop"),authors:["alice","bob"],
    authorsComplete:true,reviewsComplete:true,acceptancesComplete:true});
  const check=(history,status)=>{
    for(const rows of [history,history.toReversed()]) {
      for(const d of [read(rows),evaluateOutcome(coveragePlan(plan,options),rows,"complete")]) {
        assert.equal(d.status,status);
        if(status==="BLOCKED") assert.ok(d.reasons.some(r=>r.code==="CHECK_FAILED"&&r.target==="C-E2E"));
      }
    }
  };
  const alice=(await run()).observations;
  check(alice,"READY");
  reports["C-API"].performer="Bob";
  const bob=async(operationId,build,after,extra={})=>{
    const cases=["on","reset","teardown"].map(name=>row(name,{build}));
    if(extra.failed) cases[2].passed=false;
    reports["C-E2E"]=result(cases,{performer:"Bob",...extra});
    return (await run({actor:{id:"bob"},operationId,after})).observations;
  };
  const failed=await bob("failed","build1",[],{failed:1,passed:false});
  check([...alice,...failed],"BLOCKED");
  const other=await bob("other","build2",failed);
  assert.equal(read(other).status,"UNKNOWN");
  const history=[...alice,...failed,...other];
  check(history,"BLOCKED");
  const conflicting=await bob("conflicting","build2",failed,{build:"build1"});
  check([...history,...conflicting],"BLOCKED");
  const skipped=await bob("skipped","build1",failed,{executed:2,skipped:1});
  check([...history,...skipped],"BLOCKED");
  const indirect=await bob("indirect","build1",other);
  check([...history,...indirect],"BLOCKED");
  for(const [operationId,cases] of [
    ["android",[row("teardown",app)]],
    ["staging",[row("teardown",{environment:"staging"})]],
    ["missing",[row("on"),row("reset")]],
    ["mixed",[row("on"),row("teardown",{build:"build2"})]],
  ]) {
    const retry=await bob(operationId,"build1",failed,{cases,selected:cases.length,executed:cases.length});
    check([...history,...retry],"BLOCKED");
  }
  const fixed=await bob("fixed","build1",[...failed,...other]);
  check([...history,...fixed],"READY");

  runners["C-E2E"].targets.push(app);
  reports["C-E2E"]=result([row("on"),row("reset"),row("on",app),row("reset",app)]);
  const both=(await run({operationId:"both"})).observations;
  check(both,"READY");
  // Среда и платформа могут быть указаны только на уровне отчёта.
  const summary=(target,passed,fields={})=>({...target,passed,failed:passed?0:1,selected:1,executed:1,
    cases:[row("teardown",{environment:undefined,platform:undefined,passed,...fields})]});
  const failedSummary=await bob("failedSummary","build1",[],summary(web,false));
  for(const [operationId,retry,status] of [
    ["otherPlatform",summary(app,true),"BLOCKED"],
    ["otherEnvironment",summary({...web,environment:"staging"},true),"BLOCKED"],
    ["unknown",summary({},true),"BLOCKED"],
    ["contradiction",summary(app,true,web),"BLOCKED"],
    ["same",summary(web,true),"READY"],
    ["caseOnly",summary({},true,web),"READY"],
  ]) {
    const next=await bob(operationId,"build1",failedSummary,retry);
    check([...both,...failedSummary,...next],status);
  }
  for(const first of [summary({},false),summary(app,false,web)]) {
    const failure=await bob("ambiguous","build1",[],first);
    const retry=await bob("retry","build1",failure,first.platform?summary(web,true,web):summary({},true));
    check([...both,...failure,...retry],"BLOCKED");
  }
  const failedWeb=await bob("failedWeb","build1",[],{failed:1,passed:false});
  const android=await bob("androidOnly","build1",failedWeb,{cases:[row("teardown",app)],selected:1,executed:1});
  check([...both,...failedWeb,...android],"BLOCKED");
  check([...both,...failedWeb,...await bob("repaired","build1",failedWeb)],"READY");
  const generalFailure=target=>bob("general","build1",[],{failed:1,passed:false,build:"build1",cases:undefined,...target});
  const general=await generalFailure({});
  check([...both,...general,...await bob("partial","build1",general)],"BLOCKED");
  const incomplete=await bob("incomplete","build1",general,{cases:[row("on"),row("on",app)],selected:2,executed:2});
  check([...both,...general,...incomplete],"BLOCKED");
  const cases=[row("on"),row("reset"),row("on",app),row("reset",app)];
  const all={cases,selected:4,executed:4};
  const staging={...web,environment:"staging"};
  check([...both,...general,...await bob("all","build1",general,all)],"READY");
  for(const [target,retry,status] of [
    [{platform:"chrome"},{},"READY"],
    [{environment:"staging"},all,"BLOCKED"],
    [{platform:"android"},{},"BLOCKED"],
    [{environment:"production"},{},"BLOCKED"],
    [{environment:"production"},all,"READY"],
    [web,{},"READY"],
    [staging,all,"BLOCKED"],
    [staging,{cases:[row("on",staging),row("reset",staging)],selected:2,executed:2},"READY"],
  ]) {
    const failure=await generalFailure(target);
    check([...both,...failure,...await bob("retry","build1",failure,retry)],status);
  }
});
