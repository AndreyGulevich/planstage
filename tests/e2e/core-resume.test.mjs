import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const {createStateClient}=await installedModule("kernel/revisions");
const {localRevisionSource}=await installedModule("kernel/store");
const {digest,sha256}=await installedModule("kernel/hash");
const {policyProof}=await installedModule("kernel/project");
const {prepareChange,applyChange}=await installedModule("application/core-create");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const {prepareBegin,applyBegin,nextWork}=await installedModule("application/core-actions");
const {selectWork}=await installedModule("kernel/context");
const ready=r=>{ assert.equal(r.status,"READY",JSON.stringify(r.reasons)); return r.value; };
const fail=(r,status,code)=>{
  assert.equal(r.status,status,JSON.stringify(r));
  if(code) assert.equal(r.reasons[0].code,code);
};
const stage={id:"S",kind:"stage",criterion:"Shop works"};
const task=(id,path,extra)=>({id,kind:"task",parent:"S",criterion:"Works",...(path&&{paths:[path]}),...extra});
const actor=(session,workspace="copy")=>({session,workspace,id:"alice"});
const key={project:"shop",store:"main"};
const start=async(o,input)=>applyBegin(o,ready(await prepareBegin(o,input)));
const input=(expected,unit="T-01")=>({expected,unit});

function fixture(t,exclusivity) {
  const {root,git}=temporaryProject(t);
  const control={now:1_000_000};
  const base=localRevisionSource(temporaryProject(t).root);
  const source={...base,time:()=>control.now,
    compareAndSwapTimed:(expected,prepare)=>base.compareAndSwapTimed(expected,()=>prepare(control.now))};
  const coordination=exclusivity&&{registry:"shared",exclusivity,limit:1};
  const config={version:4,project:key.project,...(coordination&&{coordination})};
  function put(path,data) {
    const file=join(root,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,data);
  }
  put(".planstage/core.yaml",JSON.stringify(config));
  const projectBinding={root,store:root,project:key.project,projectHash:sha256(JSON.stringify(config))};
  const state=createStateClient({...key,root,source,coordination,policyHash:policyProof({projectBinding},config)});
  const client=(session,workspace)=>({state,root,archiveFacts:{required:true},projectBinding,actor:actor(session,workspace)});
  const registry=o=>state.registry({actor:o.actor.id,session:o.actor.session,workspace:o.actor.workspace});
  async function lease(o,expected,unit="T-01",held) {
    const r=registry(o);
    return ready(await r.transition({expected,unit,session:o.actor.session,operationId:randomUUID(),
      action:held?"release":"claim",registryVersion:ready(await r.read()).version,
      leaseGeneration:held?.leaseGeneration??0,...(held&&{leaseId:held.leaseId})}));
  }
  function tasks(id,rows) {
    put("openspec/changes/"+id+"/tasks.md","## 1. Catalog\n"+
      rows.map(({id},index)=>"- [ ] 1."+(index+1)+" "+id+" Implement API\n").join(""));
  }
  async function active(rows=[task("T-01","src/api")],id="catalog") {
    const o=client("a");
    const dir="openspec/changes/"+id+"/";
    put(dir+".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
    put(dir+"proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n");
    put(dir+"design.md","## Context\nCatalog API design\n");
    tasks(id,rows);
    const input={id,action:"attach",graph:{units:[stage,...rows],noDeltaReason:"Internal change"}};
    const p=ready(await prepareChange(o,input));
    const draft=ready(await applyChange(o,{...input,operationId:p.operationId,digest:p.digest}));
    const preview=ready(await prepareRevision(o,{id,action:"activate",expected:draft.stamp}));
    return ready(await applyRevision(o,{...preview.input,operationId:preview.operationId,digest:preview.digest})).stamp;
  }
  return {root,git,control,put,client,registry,lease,active,state,tasks};
}

test("R20 R24 R28 P30 А оставил правки, Б исчез до begin, В сверяет А в том же дереве",async t=>{
  const {client,active,lease,put,root,git,control,state}=fixture(t,"task");
  const a=client("a"),b=client("b"),c=client("c");
  const initial=await active();
  const held=await lease(a,initial);
  fail(await prepareBegin(b,input(initial)),"BLOCKED");
  const {attempt:first,stamp}=ready(await start(a,input(initial)));
  put("src/api/a","index");
  git("add","src/api/a");
  put("src/api/a","working");
  put("src/api/b","new");
  const index=readFileSync(join(root,".git/index"));
  control.now=held.expiresAt;
  const second=await lease(b,stamp);
  control.now=second.expiresAt;
  await lease(c,stamp);
  const review=ready(await prepareBegin(c,input(stamp)));
  fail(review.context.resume,"UNKNOWN","ATTEMPT_REVIEW");
  assert.deepEqual(review.context.attempts[0].changed,["index","working","untracked"]);
  c.inspectAttempt=(row,{current})=>({status:"READY",value:{mode:"continue",proof:digest([row.baseline,current]),complete:true}});
  const preview=ready(await prepareBegin(c,input(stamp)));
  assert.equal(preview.context.attempts.some(a=>a.id===first.id),true);
  assert.equal(preview.context.resume.value.mode,"continue");
  assert.equal(preview.context.verify.actor,"alice");
  assert.equal(preview.context.verify.session,"c");
  const result=ready(await applyBegin(c,preview));
  assert.equal(result.attempt.session,"c");
  assert.deepEqual(result.attempt.previous.map(row=>row.id),[first.id]);
  assert.notEqual(result.attempt.baseline.index,first.baseline.index);
  assert.notEqual(result.attempt.baseline.working,first.baseline.working);
  assert.notEqual(result.attempt.baseline.untracked,first.baseline.untracked);
  assert.deepEqual(readFileSync(join(root,".git/index")),index);
  assert.equal(readFileSync(join(root,"src/api/a"),"utf8"),"working");
  assert.equal(ready(await state.inspect(stamp)).events.filter(row=>row.type==="begin").length,2);
});

for(const status of ["UNKNOWN","BLOCKED"]) test("N07 R26 R27 files, другая задача и limit: 1, "+status,async t=>{
  const {client,active,lease,put,control,registry}=fixture(t,"files");
  const a=client("a"),b=client("b","other");
  const first=await active();
  const second=await active([task("T-02","src/api/items.ts",{priority:10}),task("UI","src/ui")],"other");
  const held=await lease(a,first);
  const {attempt}=ready(await start(a,input(first)));
  put("src/api/items.ts","changes");
  control.now=held.expiresAt;
  if(status==="BLOCKED") b.inspectAttempt=()=>({status:"BLOCKED",reasons:[{code:"CONFLICT",message:"resolve"}]});
  const queue=()=>nextWork(b,{expected:second});
  const choice=ready(await queue());
  assert.equal(choice.id,"T-02");
  assert.equal(choice.canClaim,true);
  assert.equal(choice.canBegin,false);
  await lease(b,second,"T-02");
  const begin=await start(b,input(second,"T-02"));
  fail(begin,status);
  assert.equal(ready(await registry(b).read()).entries.length,0);
  for(let i=0;i<2;i++) assert.equal(ready(await queue()).id,"UI");
  const ui=await lease(b,second,"UI");
  const {stamp}=ready(await start(b,input(second,"UI")));
  await lease(b,stamp,"UI",ui);
  assert.equal(ready(await nextWork(b,{expected:stamp})).id,"UI");
  b.inspectAttempt=previous=>({status:"READY",value:{mode:"isolate",proof:digest([previous.id,"protected"])}});
  await lease(b,stamp,"T-02");
  ready(await start(b,input(stamp,"T-02")));
  assert.ok(ready(await registry(b).read()).attempts.some(row=>row.id===attempt.id));
});

test("R19 R26 без резервов, файл и сеанс изменились после просмотра",async t=>{
  const {client,active,put,state}=fixture(t);
  const o=client("one");
  const expected=await active();
  fail(await nextWork({...o,actor:undefined},{expected}),"UNKNOWN","IDENTITY_REQUIRED");
  const p=ready(await prepareBegin(o,input(expected)));
  fail(await applyBegin(client("two"),p),"BLOCKED");
  put("src/api/a","late edit");
  fail(await applyBegin(o,p),"BLOCKED","STALE_PREVIEW");
  assert.deepEqual(ready(await state.read(expected)),expected);
  const {stamp}=ready(await start(o,input(expected)));
  const other=client("two","missing");
  fail(await start(other,input(stamp)),"UNKNOWN");
  assert.deepEqual(ready(await state.read(expected)),stamp);
  put("openspec/changes/catalog/tasks.md","## 1. Catalog\n- [ ] 1.1 T-01 Replaced\n");
  fail(await prepareBegin(o,input(stamp)),"BLOCKED");
});

test("R11 R12 R13 R14 R18 предпочтение, приоритет, прерывание, явная цель и допуск",()=>{
  const units=[stage,task("B",null,{assignee:"bob",priority:100}),task("C"),task("D",null,{assignee:"alice"}),
    task("E",null,{assignee:"alice",priority:5}),task("F",null,{assignee:"alice",priority:5}),
    task("G",null,{assignee:"alice",priority:8,dependsOn:["B"]})];
  const plan={version:6,units,status:"active",settings:{execution:{dependency:"delivered"}},stamp:{...key,id:"demo",generation:1},
    progress:{F:"in_progress"},facts:{},attempts:[]};
  const choose=(patch={})=>ready(selectWork({...plan,...patch},actor("me"),[]));
  assert.equal(choose().id,"F");
  assert.equal(choose({unit:"B"}).id,"B");
  assert.equal(choose({progress:{}}).id,"E");
  assert.equal(choose({progress:{E:"done",D:"done",F:"done"}}).id,"C");
  assert.equal(choose({progress:{B:"done"}}).id,"E");
  assert.equal(choose({units:[...units.slice(0,-1),{...units.at(-1),dependsOn:[{id:"B",condition:"done"}]}],
    progress:{B:"done"}}).id,"G");
  const effective={settings:{execution:{}},obligations:{limits:{task:500}}};
  fail(selectWork({...plan,effective,unit:"E",facts:{sizes:{E:{actual:501}}}},actor("me"),[]),"BLOCKED","SIZE_LIMIT");
});

test("R25 R35 без paths, T-01 → T-02/T-03 → объединение с T-04, частичная сверка",async t=>{
  const {client,active,lease,control,registry,tasks,state}=fixture(t,"task");
  const a=client("a"),b=client("b","other");
  const initial=await active([task("T-01"),task("T-04","src/docs")]);
  const held=await lease(a,initial);
  const first=ready(await start(a,input(initial)));
  control.now=held.expiresAt;
  const previous=await lease(a,first.stamp,"T-04");
  const fourth=ready(await start(a,input(first.stamp,"T-04")));
  control.now=previous.expiresAt;
  const r=registry(b);
  fail(await r.switchPolicy({operationId:"files",version:ready(await state.project()).version,
    policyHash:digest("files"),coordination:{registry:"shared",exclusivity:"files"}}),"UNKNOWN","PATHS_UNKNOWN");
  async function revise(expected,rows,mapping) {
    tasks(expected.id,rows);
    const p=ready(await prepareRevision(a,{id:expected.id,expected,action:"revise",graph:{units:[stage,...rows]},mapping}));
    return ready(await applyRevision(a,{...p.input,digest:p.digest,operationId:p.operationId})).stamp;
  }
  const split=await revise(fourth.stamp,[task("T-02","src/api"),task("T-03","src/ui"),task("T-04","src/docs")],
    {"T-01":["T-02","T-03"]});
  for(const unit of ["T-02","T-03"]) {
    await lease(b,split,unit);
    const review=ready(await prepareBegin(b,input(split,unit)));
    assert.deepEqual(review.context.attempts.map(row=>row.id),[first.attempt.id]);
    fail(review.context.resume,"UNKNOWN","ATTEMPT_UNAVAILABLE");
    const refused=await applyBegin(b,review);
    fail(refused,"UNKNOWN","ATTEMPT_UNAVAILABLE");
    assert.equal(refused.reasons[0].target,first.attempt.id);
    assert.deepEqual(ready(await state.read(split)),split);
    assert.deepEqual(ready(await r.read()).entries,[]);
  }
  b.inspectAttempt=row=>({status:"READY",value:{mode:"transfer",proof:digest(row.id)}});
  const partial=await lease(b,split,"T-02");
  const second=ready(await start(b,input(split,"T-02")));
  await lease(b,second.stamp,"T-02",partial);
  delete b.inspectAttempt;
  const merged=await revise(second.stamp,[task("T-02","src/api"),{...task("T-05"),paths:["src/ui","src/docs"]}],
    {"T-03":["T-05"],"T-04":["T-05"]});
  await lease(b,merged,"T-05");
  const preview=ready(await prepareBegin(b,input(merged,"T-05")));
  assert.deepEqual(preview.context.attempts.map(row=>row.id),[first.attempt.id,fourth.attempt.id]);
  fail(await applyBegin(b,preview),"UNKNOWN");
});

test("R28 новая пересекающаяся попытка после просмотра, без резервов",async t=>{
  const {client,active,state}=fixture(t);
  const a=client("a"),b=client("b","other");
  const x=await active(),y=await active([task("T-02","src/api/items")],"second");
  const p=ready(await prepareBegin(b,input(y,"T-02")));
  ready(await start(a,input(x)));
  fail(await applyBegin(b,p),"BLOCKED","STALE_PREVIEW");
  assert.deepEqual(ready(await state.read(y)),y);
  fail(await start(b,input(y,"T-02")),"UNKNOWN");
});

test("R11 R17 R19 R26 выбор текущего сеанса и согласование начала",()=>{
  const units=[stage,task("B",null,{assignee:"bob"}),task("A",null,{assignee:"alice"})];
  const stamp={...key,id:"demo",generation:1};
  const plan={version:6,units,status:"active",settings:{execution:{}},stamp,coordination:{registry:"shared",exclusivity:"task"},
    progress:{},facts:{},attempts:[]};
  const lease={actor:"alice",session:"me",workspace:"copy",expected:stamp,scope:{unit:"B",members:["B"]}};
  const choose=(patch={},session="me")=>selectWork({...plan,...patch},actor(session),[lease]);
  assert.equal(ready(choose()).id,"B");
  assert.equal(ready(choose({},"second")).id,"A");
  fail(choose({identitySource:"gitlab"}),"UNKNOWN");
  assert.equal(ready(choose({beginReviews:{B:{status:"UNKNOWN",reasons:[{code:"APPROVAL_INCOMPLETE"}]}}})).id,"A");
});

test("R24 R25 R26 сверка прежнего состояния одного сеанса, замена под блокировкой",async t=>{
  const {client,active,lease,put,control,registry,state}=fixture(t,"task");
  const a=client("a"),b=client("b","other");
  const expected=await active();
  const first=await lease(a,expected);
  const {stamp}=ready(await start(a,input(expected)));
  put("src/api/a","result");
  control.now=first.expiresAt;
  await lease(b,stamp);
  let observations=0;
  b.inspectAttempt=()=>++observations<3?
    {status:"READY",value:{mode:"transfer",proof:digest("checked"),complete:true}}:
    {status:"UNKNOWN",reasons:[{code:"LOST"}]};
  const begin=await start(b,input(stamp));
  fail(begin,"UNKNOWN","ATTEMPT_UNAVAILABLE");
  assert.equal(ready(await registry(b).read()).entries.length,0);
  assert.deepEqual(ready(await state.read(stamp)),stamp);
});

test("R17 при занятом этапе отказ соседу сохраняет текущую работу",async t=>{
  const {client,active,lease,registry}=fixture(t,"stage");
  const a=client("a");
  const expected=await active([task("T-01","src/api"),task("UI","src/ui")]);
  const first=await lease(a,expected);
  const {stamp}=ready(await start(a,input(expected)));
  a.inspectAttempt=()=>({status:"BLOCKED",reasons:[{code:"CONFLICT"}]});
  a.stageIdle=()=>true;
  fail(await start(a,input(stamp,"UI")),"BLOCKED","ATTEMPT_CONFLICT");
  const view=ready(await registry(a).read());
  assert.equal(view.entries[0].leaseId,first.leaseId);
  assert.equal(view.attempts.length,1);
  assert.equal(ready(await nextWork(a,{expected:stamp})).id,"T-01");
});

function conflictIndex({git,put,root},path) {
  const entries=["base","first","second"].map((data,index)=>{
    put(path,data);
    return "100644 "+git("hash-object","-w",path)+" "+(index+1)+"\t"+path+"\n";
  });
  execFileSync("git",["update-index","--index-info"],{cwd:root,input:entries.join(""),
    env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""}});
  assert.equal(git("ls-files","--unmerged").split("\n").length,3);
  return readFileSync(join(root,".git/index"));
}

for(const previous of [false,true]) test("R26 R27 конфликт индекса, limit: 1, "+(previous?"прежняя область":"целевая область"),async t=>{
  const f=fixture(t,"files");
  const {client,active,lease,registry,control,root}=f;
  const a=client("a"),b=client("b");
  if(previous) {
    const source=await active();
    const held=await lease(a,source);
    ready(await start(a,input(source)));
    control.now=held.expiresAt;
  }
  const expected=await active([task("T-02","src/api/items"),task("UI","src/ui")],"second");
  const held=await lease(b,expected,"T-02");
  const before=conflictIndex(f,previous?"src/api/left":"src/api/items");
  const preview=ready(await prepareBegin(b,input(expected,"T-02")));
  fail(preview.context.resume,"BLOCKED","INDEX_CONFLICT");
  assert.equal(ready(await registry(b).read()).entries[0].leaseId,held.leaseId);
  fail(await applyBegin(b,preview),"BLOCKED","INDEX_CONFLICT");
  assert.equal(ready(await registry(b).read()).entries.length,0);
  for(let n=0;n<2;n++) assert.equal(ready(await nextWork(b,{expected})).id,"UI");
  await lease(b,expected,"UI");
  ready(await start(b,input(expected,"UI")));
  assert.deepEqual(readFileSync(join(root,".git/index")),before);
});

test("R25 R27 stage с неполной областью расширяет снимок и поиск между планами",async t=>{
  const {client,active,lease,put,control,git}=fixture(t,"stage");
  const a=client("a"),b=client("b","other");
  const expected=await active([task("T-01"),task("UI","src/ui")]);
  const other=await active([task("API","src/api")],"second");
  const held=await lease(a,expected);
  const preview=ready(await prepareBegin(a,input(expected)));
  put("src/api/extra","outside known paths");
  fail(await applyBegin(a,preview),"BLOCKED","STALE_PREVIEW");
  put(".gitignore","src/ui/local.json\n");
  put("src/ui/local.json","{}");
  assert.equal(git("check-ignore","src/ui/local.json"),"src/ui/local.json");
  const ignored=ready(await prepareBegin(a,input(expected)));
  put("src/ui/local.json",'{"changed":true}');
  fail(await applyBegin(a,ignored),"BLOCKED","STALE_PREVIEW");
  const {attempt,stamp}=ready(await start(a,input(expected)));
  put("src/ui/local.json","{}");
  const again=ready(await prepareBegin(a,input(stamp)));
  fail(again.context.resume,"UNKNOWN","ATTEMPT_REVIEW");
  assert.deepEqual(again.context.attempts[0].changed,["untracked"]);
  assert.equal(attempt.pathsComplete,false);
  assert.deepEqual(attempt.paths,["src/ui"]);
  control.now=held.expiresAt;
  await lease(b,other,"API");
  const inspected=ready(await prepareBegin(b,input(other,"API")));
  assert.equal(inspected.context.attempts[0].id,attempt.id);
  fail(await applyBegin(b,inspected),"UNKNOWN","ATTEMPT_UNAVAILABLE");
});

test("R24 R26 прежняя копия после смены HEAD и индекса требует подтверждения",async t=>{
  const {client,active,lease,git,put,control,registry}=fixture(t,"task");
  const a=client("a"),b=client("b");
  const initial=await active();
  const first=await lease(a,initial);
  const {stamp,attempt}=ready(await start(a,input(initial)));
  put("src/api/change","new commit");
  git("add","src/api/change");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","Fixture changed");
  put("src/api/change","index");
  git("add","src/api/change");
  put("src/api/change","working");
  control.now=first.expiresAt;
  await lease(b,stamp);
  const p=ready(await prepareBegin(b,input(stamp)));
  fail(p.context.resume,"UNKNOWN","ATTEMPT_REVIEW");
  assert.deepEqual(p.context.attempts[0].changed,["head","index","working"]);
  fail(await applyBegin(b,p),"UNKNOWN","ATTEMPT_REVIEW");
  assert.equal(ready(await registry(b).read()).attempts[0].id,attempt.id);
  await lease(b,stamp);
  b.inspectAttempt=(row,{current})=>({status:"READY",value:{mode:"continue",proof:digest([row.baseline,current]),complete:true}});
  const confirmed=ready(await start(b,input(stamp)));
  assert.deepEqual(confirmed.attempt.previous.map(row=>row.id),[attempt.id]);
  assert.deepEqual(ready(await registry(b).read()).attempts.map(row=>row.id),[confirmed.attempt.id]);
});
