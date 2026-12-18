import { test } from "node:test";
import { execFileSync,spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync,appendFileSync,readFileSync,writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { manifest, temp, emptyProject } from "../helpers/packed.mjs";
import assert from "node:assert/strict";
import { MemoryRegistry } from "../helpers/registry.mjs";
import { setup, ready } from "../helpers/managed.mjs";
import { seedRegistry } from "../helpers/coordination.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";
import { join,resolve } from "node:path";

async function checkProtocol(rows,clients) {
  const {requiredCases}=await import("../qualification/required.mjs");
  const {qualificationExitCode}=await import("../qualification/run.mjs");
  const required=requiredCases.filter(row=>clients.includes(row.client)).map(row=>({...row,environment:"simulation"}));
  assert.equal(qualificationExitCode(rows,required,rows[0].packageDigest),0,JSON.stringify(rows));
  for(let i=0;i<rows.length;i++)
    assert.equal(qualificationExitCode(rows.toSpliced(i,1),required,rows[0].packageDigest),2);
}

async function pair() {
  const sources = [new MemoryRegistry("a"), new MemoryRegistry("b")];
  const clones = [];
  for (const [i, registry] of sources.entries()) {
    const {root} = setup();
    await seedRegistry(root,registry,{history:[{step:i}],counters:{sequence:9-i}});
    clones.push({root,source:registry.source});
  }
  return {sources,clones};
}
let previousClient;
async function legacyClient() {
  if(previousClient) return previousClient;
  const archive=process.env.PLANSTAGE_0150_ARCHIVE;
  assert.ok(archive);
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),
    "5bbd3c4a04b84e97fc6aac050eae9483cca676fd0d02f7809323a5e46943789d");
  const dir=join(temp,"previous-0150");
  mkdirSync(dir);
  writeFileSync(join(dir,"package.json"),'{"private":true}');
  execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",
    resolve(archive)],{cwd:dir});
  const old=await import(pathToFileURL(join(dir,"node_modules/planstage/dist/index.js")));
  assert.equal(old.version,"0.15.0");
  previousClient=old;
  return previousClient;
}

test("Стенд служб запрещает запись без разрешения на каждую одноразовую цель",async()=>{
  const {runServiceTrial}=await import("../qualification/services.mjs");
  const {trialExitCode}=await import("../qualification/run.mjs");
  let calls=0;
  const cases=await runServiceTrial({candidate:join(temp,"node_modules/planstage"),
    packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
    registry:{target:"demo",open:()=>{calls++}},allow:[{effect:"claim",target:"demo",disposable:true}]});
  assert.equal(calls,0);
  assert.equal(trialExitCode(cases),2);
  assert.ok(cases.some(c=>c.client==="registry-v6"&&c.limitations.includes("WRITE_NOT_AUTHORIZED")));
  assert.ok(cases.every(c=>c.actual==="UNKNOWN"&&c.effects===0));
});

test("CLI служб различает пропуск разрешения на одну цель и подмену прежнего протокола",async()=>{
  const module=join(temp,"limited.mjs");
  for(const status of [2,1]) {
    const options={candidate:join(temp,"node_modules/planstage"),
      packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
      allow:["put","replace","complete"].flatMap(effect=>["receipt","report"].map(target=>({effect,target,disposable:true})))};
    if(status===2) options.allow.pop();
    const root=emptyProject().cwd;
    const changes=new URL("../qualification/changes.mjs",import.meta.url);
    writeFileSync(module,'import {publication} from '+JSON.stringify(changes.href)+';export function createTrial() {return {...'+JSON.stringify(options)+
      ',storage:{targets:{closure:["receipt","report"]},open:async(s,t,api)=>({fixture:await publication('+
      JSON.stringify(root)+',s,api),put(){},read:()=>"changed"})}}}');
    const result=spawnSync(process.execPath,["tests/qualification/run.mjs","services",module],
      {encoding:"utf8",timeout:45000});
    assert.equal(result.status,status,result.stderr);
    const row=JSON.parse(result.stdout).cases.find(c=>c.scenario==="closure");
    if(status===2) assert.deepEqual(row.limitations,["WRITE_NOT_AUTHORIZED"]);
    else assert.equal(row.actual,"MISMATCH");
  }
});

test("Стенд служб через CLI проверяет гонки, версии, закрытие, возврат и связи четырёх проектов",async()=>{
  const sets={};
  if(process.env.PLANSTAGE_0150_ARCHIVE) {
    await legacyClient();
    for(const name of ["roundtrip","new-work"]) {
      const {clones,sources}=await pair();
      sets[name]={clones,snapshots:await Promise.all(sources.map(s=>s.read("repo")))};
    }
  }
  const options={dir:temp,candidate:join(temp,"node_modules/planstage"),archive:join(temp,manifest.filename),sets,
    previous:process.env.PLANSTAGE_0150_ARCHIVE&&pathToFileURL(join(temp,"previous-0150/node_modules/planstage/dist/index.js")).href};
  const module=join(temp,"trial.mjs");
  const simulation=new URL("../qualification/service-simulation.mjs",import.meta.url);
  writeFileSync(module,'import {simulation} from '+JSON.stringify(simulation.href)+';\n'+
    'export const createTrial=name=>name==="services"?simulation('+JSON.stringify(options)+'):null;');
  const result=spawnSync(process.execPath,["tests/qualification/run.mjs","services",module],
    {encoding:"utf8",timeout:300000});
  assert.equal(result.error,undefined);
  assert.equal(result.stdout.includes(temp),false);
  const {cases}=JSON.parse(result.stdout);
  const expected={path:1,slot:1,"lost-reply":1,external:1,native:0,markdown:0,openspec:5,closure:3,
    roundtrip:0,"new-work":1,mono:0,separate:0};
  assert.deepEqual(cases.map(c=>c.scenario),Object.keys(expected));
  const open=[];
  if(!options.previous) open.push("roundtrip","new-work");
  for(const row of cases) {
    assert.equal(row.environment,"simulation");
    assert.ok(row.policy.endsWith(row.client==="registry-v6"?"-2-clients":"-1-clients"));
    assert.equal(row.packageDigest,createHash("sha256").update(readFileSync(options.archive)).digest("hex"));
    assert.equal(row.actual,open.includes(row.scenario)?"UNKNOWN":"READY",JSON.stringify(row));
    assert.equal(row.effects,open.includes(row.scenario)?0:expected[row.scenario]);
  }
  assert.equal(result.status,open.length?2:0);
  if(!open.length) await checkProtocol(cases,["registry-v6","publication-v6","legacy-native",
    "legacy-markdown","openspec-2.4.1","receipt-v6","legacy-registry","workspace-v6"]);
});

test("Стенд служб не открывает хранилище с пропуском в списке целей",async()=>{
  const {runServiceTrial}=await import("../qualification/services.mjs");
  const calls=[];
  const storage={targets:{closure:new Array(1)},open(){
    calls.push("open");
    return {put:()=>calls.push("put"),read:()=>null};
  }};
  const cases=await runServiceTrial({candidate:join(temp,"node_modules/planstage"),
    packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
    storage,allow:[]});
  assert.deepEqual(calls,[]);
  const row=cases.find(c=>c.scenario==="closure");
  assert.equal(row.actual,"UNKNOWN");
  assert.deepEqual(row.limitations,["WRITE_NOT_AUTHORIZED"]);
});

test("Стенд служб замечает создание и подмену байтов в openspec/changes",
  async()=>{
    const {simulation}=await import("../qualification/service-simulation.mjs");
    const {copies}=simulation({dir:emptyProject().cwd,candidate:join(temp,"node_modules/planstage"),archive:join(temp,manifest.filename)});
    const adapter=await copies.open("openspec",copies.targets.openspec);
    const before=adapter.snapshot();
    const changes=join(adapter.root,"openspec/changes");
    mkdirSync(changes);
    const file=join(changes,"delta.md");
    writeFileSync(file,Buffer.from([0xff]));
    const added=adapter.snapshot();
    assert.notDeepEqual(added,before);
    writeFileSync(file,Buffer.from([0xfe]));
    assert.notDeepEqual(adapter.snapshot(),added);
  });

function deliverySnapshot(pkg,source,scenario,actorRole,settings) {
  const {coreDecision,corePlanning}=pkg;
  const project='demo',server='demo.invalid',now='2026-12-17T10:00:00Z';
  const units=['A','B'].map(id=>({id,kind:'stage',criterion:'Works',paths:['src/'+id]}));
  const effective=corePlanning.resolveSettings({version:4,project},undefined,{units,settings}).value;
  const stamp={project,store:'main',id:'change',generation:1,policyRevision:1,revision:2,stateVersion:4,intent:'a'.repeat(64)};
  const facts={authors:['alice'],authorsComplete:true,reviewsComplete:true,acceptancesComplete:true,
    result:'f'.repeat(64),criteria:{A:true,B:true},targetHeads:{main:'c'.repeat(40),integration:'d'.repeat(40)}};
  const results={A:'a'.repeat(64),B:'b'.repeat(64)};
  const plan={stamp,effective,now,facts,status:'active',results,progress:{A:'done',B:'done'}};
  const current={authorized:true,revoked:false,complete:true,observedAt:now,server,project,revision:stamp.revision};
  const parts=coreDecision.bindParts(plan,coreDecision.deliveryParts(effective.graph).value);
  const records=parts.map(({basis,targets:[target],id:part,position,from,units,results},i)=>{
    const output=facts.targetHeads[target];
    return {...current,basis,target,part,position,from,units,results,output,input:String(i+1).repeat(40),
      id:'m'+(i+1),kind:'delivery',author:'alice',authorVerified:true,preserved:true,integrated:true,reachable:true,
      method:'merge',source:settings.delivery.provider,jobsComplete:true,jobs:[{name:'test',revision:output,passed:true}]};
  });
  const first=records[0];
  const subject={kind:'plan',id:stamp.id};
  const review={...current,subject,id:'carol',principal:'carol',kind:'review',source,type:'code',independent:true,
    decision:'approved',target:coreDecision.outcomeTarget(plan,subject),change:first.id,input:first.input};
  const deliveries={records,complete:true};
  switch(scenario) {
    case 'manual':for(const row of records) Object.assign(row,{human:true,reason:'approved',reference:'case'});break;
    case 'direct':case 'squash':case 'rebase':Object.assign(first,{method:scenario,contentVerified:true});break;
    case 'foreign-merge': first.project='other';break;
    case 'revoked':first.revoked=true;break;
    case 'new-revision':first.revision--;first.basis='e'.repeat(64);break;
    case 'source-ci':first.jobs[0].revision=first.input;break;
    case 'cancelled':first.jobs[0].cancelled=true;break;
    case 'retry':first.jobs.unshift({...first.jobs[0],superseded:true,passed:false});break;
    case 'review-revoked':review.revoked=true;break;
    case 'review-stale':review.revision--;review.target='e'.repeat(64);break;
    case 'partial':deliveries.complete=false;break;
    case 'partial-jobs':first.jobsComplete=false;break;
  }
  const identity={project,server,source,id:actorRole==='delegate'?'bob':'alice',authorized:true,revoked:scenario==='delegate-revoked'};
  return {...plan,units,manualShaEdits:0,identity,deliveries:scenario==='offline'?null:deliveries,
    reviews:{complete:true,records:settings.review?[review]:[]}};
}
test('Поставка. Один архив и одинаковые случаи GitLab и GitHub через функцию и CLI стенда', async () => {
  const { runDeliveryTrial, deliveryScenarios } = await import('../qualification/delivery.mjs')
  const { trialExitCode } = await import('../qualification/run.mjs')
  const root=temp,archive=join(temp,manifest.filename),candidate=join(temp,"node_modules/planstage")
  const coreDecision=await import(pathToFileURL(join(candidate,"dist/index.js")))
  const packageDigest = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const module = join(root, 'trial.mjs')
  const run = (code, trial) => {
    writeFileSync(module, `import * as coreDecision from '${pathToFileURL(join(candidate, 'dist/index.js'))}'
      ${deliverySnapshot}
      export function createTrial(name) {
        if (name !== 'delivery') throw Error('private-value')
        const trial = ${JSON.stringify(trial)}
        trial.client.read = ({scenario, actorRole, policy}) => deliverySnapshot(coreDecision, trial.source, scenario, actorRole, policy)
        return trial
      }`)
    const result = spawnSync(process.execPath, ['tests/qualification/run.mjs', 'delivery', module], { encoding: 'utf8' })
    assert.equal(result.status, code, result.stdout + result.stderr)
    for (const value of [module, 'private-value', 'demo.invalid', 'alice']) assert.ok(!result.stdout.includes(value))
    return JSON.parse(result.stdout).cases
  }
  let previous
  for (const source of ['gitlab', 'github']) {
    const read = ({ scenario, actorRole, policy }) => deliverySnapshot(coreDecision, source, scenario, actorRole, policy)
    const trial = { source, candidate, packageDigest, environment: 'simulation', project: 'demo', scenarios: deliveryScenarios,
      actors: { owner: 'alice', delegate: 'bob', reviewer: 'carol' }, policy: { server: 'demo.invalid', target: 'main',
        jobs: ['test'], change: 'm1', groups: [['A', 'B']], parts: ['one', 'two'], epic: 'integration' },
      client: { project: 'demo', server: 'demo.invalid', read } }
    const rows = await runDeliveryTrial(trial)
    assert.equal(rows.length, 23)
    const falseAllows = rows.filter(r => r.expected !== 'READY' && r.actual === 'READY').length
    const falseDenials = rows.filter(r => r.expected === 'READY' && r.actual !== 'READY').length
    assert.equal(falseAllows + falseDenials, 0, JSON.stringify(rows.filter(r => r.expected !== r.actual)))
    assert.equal(trialExitCode(rows), 0, JSON.stringify(rows.filter(r => r.limitations.length || r.expected !== r.actual)))
    await checkProtocol(rows,[source])
    assert.deepEqual(run(0, trial), rows)
    const summary = rows.map(r => [r.scenario, r.actorRole, r.actual, r.reasons])
    if (previous) assert.deepEqual(previous, summary)
    previous = summary
    const missing = run(2, { ...trial, scenarios: ['plan'] })
    assert.equal(missing.filter(r => r.limitations.includes('SCENARIO_MISSING')).length, rows.length - 1)
    run(1, { ...trial, actors: { ...trial.actors, owner: 'other' } })
    for(const [name,patch,status] of [
      ['plan',s=>{s.identity.authorized=false},'BLOCKED'],
      ['plan',s=>{delete s.stamp.generation},'UNKNOWN'],
      ['review',s=>{s.reviews.complete=false},'UNKNOWN'],
      ['review',s=>{s.reviews.records[0].input='different'},'BLOCKED'],
      ['review',s=>{s.reviews.records[0].principal='alice'},'BLOCKED']
    ]) {
      const altered=await runDeliveryTrial({...trial,scenarios:[name],client:{...trial.client,read(input){
        const row=read(input);patch(row);return row;
      }}});
      assert.equal(altered.find(r=>r.scenario===name).actual,status);
    }
    const unknown = await runDeliveryTrial({ ...trial, client: { ...trial.client, read: () => { throw Error('private-value') } } })
    assert.equal(trialExitCode(unknown), 2)
    assert.ok(unknown.every(r => r.actual === 'UNKNOWN' && r.limitations.length))
    assert.ok(!JSON.stringify(unknown).includes('private-value'))
  }
})


async function ownerProject({initProject,createPlanStage}) {
  const {cwd:root,git} = emptyProject();
  const project = "https://git.example.test/team/owner";
  git("remote","add","origin",project);
  git("update-ref","refs/remotes/origin/next","HEAD");
  await initProject(root,{schema:"enterprise",agents:[],projectId:"test"});
  appendFileSync(join(root,".planstage/config.yaml"),"\ncoordination: {mode: single-owner}\n");
  function commit() {
    git("add","-A");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","fixture");
    return git("rev-parse","HEAD");
  }
  const start = commit();
  const facts = {user:10,approvers:[20]};
  const provider = {type:"gitlab",project,currentUser:async()=>({id:facts.user})};
  const api = createPlanStage({root,provider});
  const created = ready(await api.create({name:"Таймер",slug:"timer",issue:"TEST-1",
    composition:{strategy:{delivery:"mr",target:"next"}}}));
  const path = join(root,created.path);
  const planText = fill(readFileSync(path,"utf8"),{draft:true,project});
  writeFileSync(path,planText);
  const directory = join(root,"docs/feature-assets/timer/mr");
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,"plan.md"),"## Паспорт\n\n- ID плана — "+created.id+
    "\n- Операция — создание\n- MR плана — Ожидается после открытия\n");
  const mergedSha = commit();
  git("update-ref","refs/remotes/origin/next",mergedSha);
  const body = planText.replace("codex/plan-timer","codex/plan-timer !1 "+mergedSha);
  writeFileSync(path,body);
  provider.capture = async ()=>({projectId:7,targetSha:facts.tip??mergedSha,planTargetSha:facts.target??facts.tip??mergedSha,
    planText,deletions:[],sources:[{mr:project+"/-/merge_requests/1",stage:"plan",source:"codex/plan-timer",
      author:10,approvers:facts.approvers,target:"next",headSha:mergedSha,mergedSha,baseSha:start,start,
      pipeline:{sha:mergedSha,id:1,status:facts.pipeline??"success"}}]});
  return {root,provider,plan:created.id,git};
}


test(process.env.PLANSTAGE_0150_ARCHIVE
  ? "R36. Два участника и две независимые копии сохраняют старые права, индекс и SHA при отказе Core"
  : "R36. Без установленного клиента 0.15.0 стенд не подтверждает права потребителя",async()=>{
  const {runConsumerTrial}=await import("../qualification/consumer.mjs");
  const {trialExitCode}=await import("../qualification/run.mjs");
  if(!process.env.PLANSTAGE_0150_ARCHIVE) {
    const copies=[emptyProject(),emptyProject()].map(({cwd:root})=>({root,disposable:true}));
    const {cases}=await runConsumerTrial({copies,packageDigest:"a".repeat(64)});
    assert.equal(trialExitCode(cases),2);
    assert.deepEqual(cases[0].limitations,["CLIENT_REQUIRED"]);
    return;
  }
  const old=await legacyClient();
  const projects=await Promise.all([ownerProject(old),ownerProject(old)]);
  const owner={id:"10",project:projects[0].provider.project,server:"git.example.test",kind:"human",source:"gitlab",authorized:true,revoked:false};
  const actors={owner,other:{...owner,id:"20"}};
  const copies=projects.map(({root,plan,provider})=>({root,plan,change:"timer",disposable:true,
    providers:{owner:provider,other:{...provider,currentUser:async()=>({id:20})}}}));
  const allow=copies.flatMap(({root})=>["probe.attach","probe.migrate","probe.rollback"].map(effect=>({effect,target:root,disposable:true})));
  const trial={copies,allow,actors,environment:"simulation",packageDigest:createHash("sha256")
    .update(readFileSync(join(temp,manifest.filename))).digest("hex"),
    previous:join(temp,"previous-0150/node_modules/planstage"),candidate:join(temp,"node_modules/planstage")};
  const altered=join(temp,"altered-client");
  mkdirSync(join(altered,"dist"),{recursive:true});
  writeFileSync(join(altered,"package.json"),'{"type":"module"}');
  const previousURL=pathToFileURL(join(trial.previous,"dist/index.js")).href;
  writeFileSync(join(altered,"dist/index.js"),`
    import * as old from ${JSON.stringify(previousURL)};
    export const version=old.version;
    export function createPlanStage(options) {
      const api=old.createPlanStage(options);
      return {locate:id=>api.locate(id),async eligibility(...args) {
        const decision=await api.eligibility(...args);
        return decision.status==="BLOCKED"?{...decision,reasons:["PLAN_INACTIVE"]}:decision;
      }};
    }`);
  const alteredRows=(await runConsumerTrial({...trial,previous:altered})).cases;
  assert.equal(trialExitCode(alteredRows),1);
  assert.equal(alteredRows.find(row=>row.scenario==="copy-1.baseline.other").actual,"MISMATCH");
  const peer=join(temp,"linked-copy");
  for(const bad of [copies[0],{...copies[1],registry:{source:"production"}},{...copies[1],root:peer}]) {
    if(bad.root===peer) projects[0].git("worktree","add","--quiet","--detach",peer);
    const result=await runConsumerTrial({...trial,copies:[copies[0],bad]});
    assert.equal(trialExitCode(result.cases),1);
    assert.equal(result.cases[0].actual,"BLOCKED");
  }
  projects[0].git("worktree","remove",peer);
  for(const overrides of [{allow:undefined},{allow:allow.slice(0,-1)},{actors:{owner,other:{...owner,id:"30"}}}]) {
    const result=await runConsumerTrial({...trial,...overrides});
    assert.equal(trialExitCode(result.cases),overrides.actors?1:2);
  }
  // Отказ в одной копии не должен помешать проверке сохранности другой.
  let secondStarted=false,offline=false;
  const interrupted=copies.map(({providers,...copy},index)=>({
    ...copy,providers:{...providers,other:{...providers.other,currentUser:async()=>{
      if(index===1) secondStarted=true;
      else if(secondStarted&&!offline) {offline=true;throw Error("offline");}
      return {id:20};
    }}}
  }));
  const uncertain=await runConsumerTrial({...trial,copies:interrupted});
  assert.ok(offline);
  assert.equal(trialExitCode(uncertain.cases),2);
  assert.equal(uncertain.cases.filter(c=>c.scenario.endsWith(".preservation")&&c.actual==="READY").length,2);
  const {cases,differences}=await runConsumerTrial(trial);
  assert.deepEqual(differences,[],JSON.stringify(cases.filter(r=>r.actual!==r.expected)));
  assert.equal(trialExitCode(cases),0,JSON.stringify(cases.filter(r=>r.actual!==r.expected)));
  assert.equal(cases.filter(c=>c.scenario.endsWith("preservation") && c.actual==="READY").length,2);
  assert.equal(cases.filter(c=>c.actorRole==="other" && c.actual==="BLOCKED").length,14);
  await checkProtocol(cases,["core-v6"]);
  assert.ok(cases.every(c=>!c.manualShaEdits&&!c.effects));
  assert.ok(!JSON.stringify({cases,differences}).includes(temp));
});

async function alteredTrial(key,scenarios,alter) {
  const {simulation}=await import("../qualification/service-simulation.mjs");
  const {runServiceTrial}=await import("../qualification/services.mjs");
  const trial=simulation({dir:emptyProject().cwd,candidate:join(temp,"node_modules/planstage"),archive:join(temp,manifest.filename)});
  const provider=trial[key];
  const targets=Object.fromEntries(scenarios.map(name=>[name,provider.targets[name]]));
  const rows=await runServiceTrial({candidate:trial.candidate,packageDigest:trial.packageDigest,environment:trial.environment,
    allow:trial.allow,fault:trial.fault,[key]:{targets,async open(name,...args){
      return alter(await provider.open(name,...args),name);
    }}});
  return rows.filter(row=>scenarios.includes(row.scenario));
}

test("Стенд служб перечитывает состояние проигравшего перед повторным просмотром",async()=>{
  const requests=[];
  const [row]=await alteredTrial("registry",["path"],adapter=>({
    ...adapter,transport(message){
      const {method,input}=message.request;
      requests.push({method,action:input.action,actor:message.auth});
      return adapter.transport(message);
    }
  }));
  assert.equal(row.actual,"READY");
  const index=requests.findLastIndex(r=>r.method==="preview");
  assert.deepEqual(requests[index-1],{method:"read",action:"status",actor:requests[index].actor});
});

test("Стенд служб различает обрыв до записи и потерю ответа о выданном резерве",async()=>{
  let attempts=0;
  const [row]=await alteredTrial("registry",["lost-reply"],adapter=>{
    let offline=false;
    return {...adapter,disconnect(){offline=true;},
      async restart(){await adapter.restart();offline=false;},
      transport(message){
        if(message.request.method==="apply") attempts++;
        return offline?null:adapter.transport(message);
      }};
  });
  assert.equal(row.actual,"MISMATCH");
  assert.equal(row.effects,0);
  assert.equal(attempts,1);
});

test("Стенд служб не подтверждает публикацию по неполному снимку",async t=>{
  for(const field of ["revoked","published","verified"]) await t.test(field,async()=>{
    const rows=await alteredTrial("workspaceClients",["mono","separate"],(adapter,scenario)=>({
      ...adapter,async evidence(){
        const result=await adapter.evidence();
        if(scenario==="mono") delete result[0][field];
        else result[0][field]=field==="revoked"?0:"true";
        return result;
      }
    }));
    assert.deepEqual(rows.map(row=>row.actual),["UNKNOWN","UNKNOWN"]);
    assert.ok(rows.every(row=>row.limitations.includes("SERVICE_UNAVAILABLE")));
  });
});

test("v6 комплект доказательств",async()=>{
  const {caseResult,qualificationExitCode}=await import("../qualification/run.mjs");
  const hash="a".repeat(64);
  const required=["plan","offline","cancelled"].map(scenario=>({scenario,client:"github",environment:"real"}));
  const rows=required.map(({scenario,client,environment},i)=>{
    const expected=["READY","UNKNOWN","BLOCKED"][i];
    return caseResult({environment,packageDigest:hash},{scenario,client,expected,actual:expected,
      actorRole:"owner",policy:"plan",reasons:[[],["DELIVERY_MISSING"],["JOB_REQUIRED"]][i]});
  });
  assert.equal(qualificationExitCode([],required,hash),2);
  assert.equal(qualificationExitCode(rows,required,hash),0);
  assert.equal(qualificationExitCode(rows.slice(1),required,hash),2);
  assert.equal(qualificationExitCode(rows,required,"b".repeat(64)),1);
  assert.equal(qualificationExitCode(rows,[],hash),2);
  for(const [index,patch,status] of [
    [0,{manualShaEdits:1},1],[0,{environment:"simulation"},2],[0,{environment:"local"},2],
    [0,{expected:"UNKNOWN",actual:"UNKNOWN",reasons:["OFFLINE"]},1],
    [1,{reasons:[]},2],[1,{reasons:["OFFLINE"]},1],[1,{limitations:["NO_CLIENT"]},2],
    [2,{expected:"READY",actual:"READY"},1],[2,{reasons:[]},2],
  ]) assert.equal(qualificationExitCode(rows.with(index,{...rows[index],...patch}),required,hash),status);
  const summary=join(temp,"summary.json"),manifestPath=join(temp,"required.json");
  const {requiredCases}=await import("../qualification/required.mjs");
  const targets=JSON.parse(execFileSync(process.execPath,["tests/qualification/required.mjs"],{encoding:"utf8"}));
  const all=requiredCases.map(row=>caseResult({...row,packageDigest:hash},{...row,actorRole:row.actorRole??"owner",
    policy:row.policy??"plan",actual:row.expected,reasons:row.reason?[row.reason]:[],effects:row.effects??row.minEffects??0}));
  const run=(cases,list)=>{
    writeFileSync(manifestPath,JSON.stringify(list));
    writeFileSync(summary,JSON.stringify(cases));
    return spawnSync(process.execPath,["tests/qualification/summary.mjs",summary,manifestPath,hash]).status;
  };
  assert.equal(run(all,targets),0);
  for(const [client,scenario,patch] of [
    ["registry-v6","lost-reply",{effects:0}],
    ["registry-v6","slot",{effects:2}],
    ["publication-v6","external",{actorRole:"owner"}],
    ["receipt-v6","closure",{policy:"registry-1-clients"}],
    ["openspec-2.4.1","openspec",{effects:4}],
    ["github","delegate",{actorRole:"owner"}],
    ["gitlab","epic",{policy:"plan"}],
    ["github","plan",{effects:1}],
    ["core-v6","copy-1.baseline.other",{actorRole:"owner"}],
    ["core-v6","copy-2.baseline.other",{reasons:["NOT_PLAN_OWNER","PLAN_INACTIVE"]}],
    ["core-v6","copy-2.probe.attach.apply.other",{effects:1}],
    ["core-v6","copy-1.preservation",{reasons:["RESTORE_MISMATCH"]}],
  ]) {
    const i=all.findIndex(row=>row.client===client && row.scenario===scenario);
    assert.ok(i>=0);
    assert.equal(qualificationExitCode(all.with(i,{...all[i],...patch}),targets,hash),1,scenario);
  }
  assert.equal(run([],targets),2);
  assert.equal(run(all.slice(1),targets),2);
  assert.equal(run(all.concat(all),targets),1);
  assert.equal(run(rows,required),2);
  assert.equal(run(all.slice(1),targets.slice(1)),2);
  assert.equal(run(all.with(0,{...all[0],environment:"simulation"}),
    targets.with(0,{...targets[0],environment:"simulation"})),1);
});

test("v6 чтение списка без записей и отдельный пилот с общим реестром",async()=>{
  const {caseResult,qualificationExitCode}=await import("../qualification/run.mjs");
  const {requiredCases}=await import("../qualification/required.mjs");
  const hash="a".repeat(64);
  const check=(target,fields)=>qualificationExitCode([caseResult({...target,packageDigest:hash},{
    ...target,expected:"READY",actual:"READY",actorRole:"owner",policy:"read",...fields
  })],[target],hash);
  const reads=requiredCases.filter(row=>row.group==="10.discovery-execution");
  assert.equal(reads.length,14);
  for(const target of reads) {
    assert.equal(check(target,{effects:0}),0);
    assert.equal(check(target,{effects:1}),1,target.client+"/"+target.scenario);
  }
  const pilot={client:"vinteo-v6",scenario:"14.consumer",environment:"real"};
  const trial={policy:"shared-registry",effects:8};
  assert.equal(check(pilot,trial),0);
  for(const patch of [{policy:"legacy-refusal",effects:0},{policy:"legacy-refusal"},{effects:0},
    {actorRole:"other"},{reasons:["NOT_PLAN_OWNER"]}])
    assert.equal(check(pilot,{...trial,...patch}),1,JSON.stringify(patch));
  assert.equal(check(pilot,{...trial,actual:"UNKNOWN",effects:0,reasons:["OFFLINE"]}),2);
});

test("v6 Desktop проверяет число отправок",async()=>{
  const {caseResult,qualificationExitCode}=await import("../qualification/run.mjs");
  const hash="a".repeat(64);
  for(const [scenario,actual,reasons,effects] of [
    ["missing-intent","UNKNOWN",["DESKTOP_INTENT_REQUIRED"],0],["lost-reply","READY",[],1]
  ]) {
    const target={scenario,environment:"real",client:"codex-desktop"};
    const row=caseResult({...target,packageDigest:hash},{...target,actorRole:"owner",policy:"desktop",
      expected:actual,actual,reasons,effects});
    for(const n of [0,1,2])
      assert.equal(qualificationExitCode([{...row,effects:n}],[target],hash),n===effects?0:1);
  }
});

test("v6 новый change проходит attach, activate, claim, begin, finish и complete",async()=>{
  const {project,change,apply,startWork,sha}=await import("../qualification/project.mjs");
  const candidate=join(temp,"node_modules/planstage");
  const {createPlanStageCore}=await import(pathToFileURL(join(candidate,"dist/index.js")));
  const root=join(temp,"new-change");
  mkdirSync(root);
  const {options,put}=project(root,{registry:"local",exclusivity:"task"});
  const resultHash=sha("60");
  const core=createPlanStageCore({...options,finishFacts:{criteria:{S:true}},archiveFacts:{required:true},
    outcomeFacts:{result:resultHash},publication:{authorize:(_,route)=>route.mode==="local",
      assess:()=>({result:sha(readFileSync(join(root,"src/timer")))})}});
  const request=change(put,"trial",[{id:"S",kind:"stage",criterion:"Works",paths:["src/timer"]}]);
  const begun=await startWork(core,request,"S");
  assert.equal(begun.canEdit,true);
  put("src/timer","60");
  const done=await apply(core,{id:"trial",action:"finish",unit:"S",expected:begun.stamp});
  const result=await apply(core,{id:"trial",action:"complete",expected:done.stamp});
  assert.ok(result.receipt);
});
