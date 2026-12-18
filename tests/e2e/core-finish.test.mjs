import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,readFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";
import {activeFinish,ready,start,stage,task} from "../helpers/core-finish.mjs";

const {prepareFinish,applyFinish,nextWork}=await installedModule("application/core-actions");
const {markTask}=await installedModule("kernel/planning/tracking");
const {sha256,digest}=await installedModule("kernel/hash");
const {finishSizes}=await installedModule("kernel/decision/execution");
const {measureWork}=await installedModule("git/size");
const fail=(r,status,code)=>{
  assert.equal(r.status,status,JSON.stringify(r));
  if(code) assert.equal(r.reasons[0].code,code);
};
const preview=async(o,expected,unit="T-01")=>ready(await prepareFinish(o,{expected,unit}));
const finish=async(...args)=>ready(await applyFinish(args[0],await preview(...args)));

for(const checked of [false,true]) test("R02 общий tasks.md, независимые копии и подтверждение двух попыток"+
  (checked?" III-6 с проверкой этапа":""),async t=>{
  const checks=checked?[{id:"C",unit:"S",type:"contract",required:true}]:[];
  const {client,clone,lease,state,stamp,read,original,registry}=await activeFinish(t,{exclusivity:"task",checks});
  const a=client("a"),b=clone("b");
  await lease(a,stamp);
  await lease(b,stamp,"T-02");
  const expected=await start(b,await start(a,stamp),"T-02");
  if(checked) {
    await verifyContract(a,expected);
    await verifyContract(b,expected);
  }
  const [p,q]=await Promise.all([preview(a,expected),preview(b,expected,"T-02")]);
  assert.deepEqual(p.checkProofs,[]);
  assert.deepEqual(q.checkProofs,[]);
  const results=await Promise.all([applyFinish(a,p),applyFinish(b,q)]);
  results.forEach(ready);
  const events=ready(await state.inspect(stamp)).events.filter(row=>row.type==="finish");
  const doneIds=events.map(row=>row.unit).sort();
  assert.deepEqual(doneIds,["T-01","T-02"]);
  assert.deepEqual(events.at(-1).doneUnits,["S"]);
  const last=events.at(-1).unit==="T-01"?a:b;
  assert.deepEqual(events[0].checkProofs,[]);
  if(checked) assert.deepEqual(events.at(-1).checkProofs,[{unit:"S",check:"C",actor:"alice",
    integrity:last.finishFacts.observations[0].integrity}]);
  assert.deepEqual(read(last),Buffer.from(original.replaceAll("[ ]","[x]")));
  for(const copy of [a,b]) assert.equal(read(copy).toString().replaceAll("[x]","[ ]"),original);
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
  assert.deepEqual(ready(await registry(a).read()).attempts,[]);
});

test("R02 R32 N25 прямой finish, запреты, критерий и проверка, правки списка",async t=>{
  const {client,state,stamp,read,put,original}=await activeFinish(t,{checks:[{id:"C",unit:"T-01",type:"contract",required:true}]});
  const a=client("a"),input={expected:stamp,unit:"T-01"};
  fail(await prepareFinish(a,input),"UNKNOWN","CHECK_REQUIRED");
  a.finishFacts.checks.C=false;
  fail(await prepareFinish(a,input),"BLOCKED","CHECK_REQUIRED");
  a.finishFacts.checks.C=true;
  fail(await prepareFinish(a,input),"UNKNOWN","CHECK_REQUIRED");
  await verifyContract(a,stamp);
  const p=await preview(a,stamp);
  for(const actions of [["finish"],["begin"]])
    fail(await applyFinish({...a,actor:{...a.actor,actions}},p),"BLOCKED","ACTION_DENIED");
  a.finishFacts.criteria["T-01"]=false;
  fail(await applyFinish(a,p),"BLOCKED","CRITERION_REQUIRED");
  a.finishFacts.criteria["T-01"]=true;
  const lines=original.split("\r\n");
  for(const text of [original.replace("API","UI"),[...lines.slice(0,2),...lines.slice(4),...lines.slice(2,4)].join("\r\n"),
      original.replace("[ ] 1.2","[x] 1.2"),original.replace("[ ]","[x]")]) {
    put("tasks.md",text);
    assert.notEqual((await applyFinish(a,p)).status,"READY");
    assert.deepEqual(read(a),Buffer.from(text));
    assert.deepEqual(ready(await state.read(stamp)),stamp);
  }
  put("tasks.md",original);
  ready(await applyFinish(a,p));
  assert.deepEqual(read(a),Buffer.from(original.replace("[ ]","[x]")));
});

test("R32 R23 N07 claim, соседний begin, новое поколение и прежний сеанс",async t=>{
  const {client,stamp,lease,control,read,original}=await activeFinish(t,{exclusivity:"stage"});
  const a=client("a"),b=client("b");
  const first=await lease(a,stamp);
  fail(await prepareFinish(a,{expected:stamp,unit:"T-01"}),"BLOCKED","BEGIN_REQUIRED");
  const expected=await start(a,stamp);
  fail(await prepareFinish(a,{expected,unit:"T-02"}),"BLOCKED","BEGIN_REQUIRED");
  const p=await preview(a,expected);
  control.now=first.expiresAt;
  const second=await lease(b,expected);
  fail(await applyFinish(a,p),"BLOCKED");
  fail(await prepareFinish(b,{expected,unit:"T-01"}),"BLOCKED","BEGIN_REQUIRED");
  control.now=second.expiresAt;
  await lease(a,expected);
  fail(await applyFinish(a,p),"BLOCKED");
  assert.deepEqual(read(a),Buffer.from(original));
});

test("N07 после передачи files новый сеанс сверяет попытку, старый finish отклонён",async t=>{
  const {client,stamp,lease,control,read,original}=await activeFinish(t,{exclusivity:"files"});
  const a=client("a"),b=client("b");
  b.actor.workspace=a.actor.workspace;
  const first=await lease(a,stamp);
  const expected=await start(a,stamp);
  const p=await preview(a,expected);
  mkdirSync(join(a.root,"src/T-01"),{recursive:true});
  writeFileSync(join(a.root,"src/T-01/api"),"unfinished");
  control.now=first.expiresAt;
  await lease(b,expected);
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  const input={expected,unit:"T-01"};
  fail(ready(await prepareBegin(b,input)).context.resume,"UNKNOWN","ATTEMPT_REVIEW");
  b.inspectAttempt=(row,{current})=>({status:"READY",value:{mode:"continue",proof:digest([row.baseline,current]),complete:true}});
  const resumed=ready(await applyBegin(b,ready(await prepareBegin(b,input))));
  assert.equal(resumed.attempt.previous.length,1);
  fail(await applyFinish(a,p),"BLOCKED");
  assert.deepEqual(read(a),Buffer.from(original));
  await finish(b,resumed.stamp);
});

test("R37 N08 включение защиты непосредственно перед прямым finish",async t=>{
  const {client,stamp,state,source,read,registry,original}=await activeFinish(t);
  const a=client("a");
  const p=await preview(a,stamp);
  const before=source.read().state;
  a.state={...state,async start(...args){
    const version=ready(await state.project()).version;
    ready(await registry(a).switchPolicy({version,coordination:{registry:"shared"},policyHash:digest("new"),operationId:"change"}));
    return state.start(...args);
  }};
  fail(await applyFinish(a,p),"BLOCKED","POLICY_CHANGED");
  for(const key of ["changes","plan","snapshots"]) assert.deepEqual(source.read().state[key],before[key]);
  assert.deepEqual(read(a),Buffer.from(original));
});

test("R15 R17 долгий контроль, отказ соседу, необязательная работа и повторный захват",async t=>{
  const units=[stage,task("T-01"),task("T-02",{required:false})];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,exclusivity:"stage",limit:1});
  const a=client("a"),first=await lease(a,stamp);
  const expected=await start(a,stamp);
  a.stageIdle=()=>false;
  a.inspectAttempt=()=>({status:"UNKNOWN"});
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  fail(await applyBegin(a,ready(await prepareBegin(a,{expected,unit:"T-02"}))),"UNKNOWN");
  assert.equal(ready(await registry(a).read()).entries[0].leaseId,first.leaseId);
  a.stageIdle=()=>true;
  const result=await finish(a,expected);
  assert.deepEqual(result.doneUnits,["S"]);
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
  assert.ok((await lease(a,result.stamp,"T-02")).leaseGeneration>first.leaseGeneration);
  await finish(a,await start(a,result.stamp,"T-02"),"T-02");
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
});

test("R16 S ждёт X вне этапа при limit 1, next предлагает release без записи",async t=>{
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["X"]}),{...stage,id:"X"}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,rows:units.slice(1),exclusivity:"stage",limit:1});
  const a=client("a"),first=await lease(a,stamp);
  const result=await finish(a,await start(a,stamp));
  const before=ready(await registry(a).read());
  assert.equal(before.entries[0].leaseId,first.leaseId);
  for(const busy of ["checking","runnableChecks"]) {
    a.finishFacts[busy]=["S"];
    assert.notEqual((await nextWork(a,{expected:result.stamp})).value?.action,"release");
    delete a.finishFacts[busy];
  }
  assert.equal(ready(await nextWork(a,{expected:result.stamp})).action,"release");
  assert.deepEqual(ready(await registry(a).read()),before);
  await lease(a,result.stamp,"T-01",first);
  assert.equal(ready(await nextWork(a,{expected:result.stamp})).id,"X");
});

test("R03 позиция, отпечаток, ID и байты пользовательской схемы",()=>{
  const file=Buffer.from("Примечание\r\n\t+ [ ] сделать A\r\n");
  const task={description:"сделать A",sourcePath:"work/api.md",taskFormat:"custom",unitId:"A",sha256:sha256(file),line:2,done:false};
  for(const change of [{description:"сделать B"},{line:1},{unitId:"B"},{sha256:digest("other")}])
    fail(markTask(file,{...task,...change}),"BLOCKED");
  assert.deepEqual(Buffer.from(ready(markTask(file,task))),Buffer.from(file.toString().replace("[ ]","[x]")));
  assert.ok(file.includes("[ ]"));
});

test("R14 единая разница Git, 500 и 501, режимы и независимый предел проекта",t=>{
  const {root,git}=temporaryProject(t);
  const base=commitBase(git);
  mkdirSync(join(root,"src"));
  const file=join(root,"src/a");
  writeFileSync(file,"first\n".repeat(900));
  git("add","src");
  const index=readFileSync(join(root,".git/index"));
  writeFileSync(file,"last\n".repeat(500));
  const sample=measureWork(root,base);
  assert.equal(sample.actual,500);
  writeFileSync(file,"last\n".repeat(501));
  const over=measureWork(root,base);
  assert.equal(over.actual,501);
  assert.deepEqual(readFileSync(join(root,".git/index")),index);
  const run=(mode,value,hard=mode==="hard")=>finishSizes({settings:{execution:{size:{stage:{mode,limit:500}}}},
    obligations:{limits:hard?{stage:500}:{}}},[stage],{S:value});
  ready(run("hard",sample));
  fail(run("hard",over),"BLOCKED","SIZE_LIMIT");
  fail(run("hard"),"UNKNOWN","SIZE_UNKNOWN");
  ready(run("off"));
  fail(run("off",over,true),"BLOCKED","SIZE_LIMIT");
  assert.equal(ready(run("warn",over)).warnings[0].code,"SIZE_LIMIT");
  assert.equal(ready(run("warn")).warnings[0].code,"SIZE_UNKNOWN");
  fail(run("custom"),"UNKNOWN","SIZE_CUSTOM");
  fail(run("custom",{allowed:false}),"BLOCKED","SIZE_CUSTOM");
  ready(run("custom",{allowed:true}));
  fail(run("custom",{...over,allowed:true},true),"BLOCKED","SIZE_LIMIT");
});

function commitBase(git) {
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","Base");
  return git("rev-parse","HEAD");
}

test("R14 предел проекта сильнее оценки и off этапа",async t=>{
  const settings={execution:{size:{stage:{mode:"off"},task:{mode:"custom"}}}};
  const constraints={execution:{size:{stage:{mode:"hard",limit:500}}}};
  const {client,root,git,stamp}=await activeFinish(t,{settings,constraints});
  const base=commitBase(git),a=client("a");
  const file=join(root,"sample");
  const prepare=()=>prepareFinish(a,{expected:stamp,unit:"T-01"});
  fail(await prepare(),"UNKNOWN","SIZE_CUSTOM");
  a.finishFacts.sizes["T-01"]={allowed:true};
  fail(await prepare(),"UNKNOWN","SIZE_UNKNOWN");
  a.finishFacts.sizes.S={base};
  writeFileSync(file,"item\n".repeat(501));
  fail(await prepare(),"BLOCKED","SIZE_LIMIT");
  writeFileSync(file,"item\n".repeat(500));
  const result=await finish(a,stamp);
  assert.equal(result.measurements.find(m=>m.unit==="S").actual,500);
  writeFileSync(file,"new\n".repeat(500));
  a.finishFacts.sizes["T-02"]={allowed:true};
  delete a.finishFacts.sizes.S;
  const second=await finish(a,result.stamp,"T-02");
  assert.equal(second.measurements.find(m=>m.unit==="S").actual,500);
});

test("R15 контроль этапа после последней задачи снимает только текущий резерв",async t=>{
  const {prepareProgress,applyProgress}=await installedModule("application/core-actions");
  const units=[stage,task("T-01")];
  const checks=[{id:"C",unit:"S",type:"contract",required:true}];
  const {client,stamp,lease,registry}=await activeFinish(t,{units,checks,exclusivity:"stage",limit:1});
  const a=client("a"),first=await lease(a,stamp);
  a.finishFacts.checking=["S"];
  const result=await finish(a,await start(a,stamp));
  assert.deepEqual(result.doneUnits,[]);
  assert.equal(ready(await registry(a).read()).entries[0].leaseId,first.leaseId);
  await verifyContract(a,result.stamp);
  a.finishFacts.checking=[];
  a.finishFacts.criteria["T-01"]=false;
  fail(await prepareProgress(a,{expected:result.stamp,unit:"S"}),"BLOCKED");
  a.finishFacts.criteria["T-01"]=true;
  const p=ready(await prepareProgress(a,{expected:result.stamp,unit:"S"}));
  a.finishFacts.checking=["S"];
  fail(await applyProgress(a,p),"BLOCKED");
  assert.equal(ready(await registry(a).read()).entries[0].leaseId,first.leaseId);
  a.finishFacts.checking=[];
  const verified=ready(await applyProgress(a,p));
  assert.deepEqual(verified.doneUnits,["S"]);
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
});

test("R03 самостоятельный этап и другая задача в двух файлах без общей копии",async t=>{
  const schema={name:"team",version:1,description:"Work",artifacts:[{
    id:"worklist",description:"Work",generates:"work/*.md",template:"list.md",requires:[]}],
    apply:{tracks:"work/*.md",requires:["worklist"]}};
  const units=[{...stage,sourcePath:"work/api.md"},task("T-01",{sourcePath:"work/ui.md",required:false})];
  const {client,stamp,read}=await activeFinish(t,{units,rows:units,schema});
  const a=client("a"),original=read(a,"work/ui.md");
  writeFileSync(join(a.root,"openspec/schemas/team/templates/list.md"),"## New template");
  await finish(a,stamp,"S");
  assert.deepEqual(read(a,"work/api.md"),Buffer.from("- [x] сделать S\r\n"));
  assert.deepEqual(read(a,"work/ui.md"),original);
});

test("R02 общий файл в одном дереве сохраняет соседний finish без переписывания текста",async t=>{
  const {client,stamp,read,original,state}=await activeFinish(t);
  const a=client("a"),b=client("b");
  const [p,q]=await Promise.all([preview(a,stamp),preview(b,stamp,"T-02")]);
  const results=await Promise.all([applyFinish(a,p),applyFinish(b,q)]);
  results.forEach(ready);
  assert.deepEqual(read(a),Buffer.from(original.replaceAll("[ ]","[x]")));
  assert.equal(ready(await state.read(stamp)).stateVersion,stamp.stateVersion+2);
});

test("R02 медленный соседний finish в общем дереве сохраняет обе отметки",async t=>{
  const {client,stamp,read,original,state}=await activeFinish(t);
  const a=client("a"),b=client("b");
  const [p,q]=await Promise.all([preview(a,stamp),preview(b,stamp,"T-02")]);
  const locked=Promise.withResolvers(),release=Promise.withResolvers();
  a.state={...state,async start(...args){
    const row=await state.start(...args);
    locked.resolve(row);
    await release.promise;
    return row;
  }};
  const first=applyFinish(a,p);
  let second;
  try {
    ready(await Promise.race([locked.promise,first]));
    second=applyFinish(b,q);
    // Удерживаем первую запись дольше прежнего суммарного ожидания 1,55 с.
    await delay(4000);
    assert.deepEqual(read(a),Buffer.from(original));
  } finally {release.resolve();}
  (await Promise.all([first,second])).forEach(ready);
  assert.deepEqual(read(a),Buffer.from(original.replaceAll("[ ]","[x]")));
  const current=ready(await state.inspect(stamp));
  assert.equal(current.stamp.stateVersion,stamp.stateVersion+2);
  assert.deepEqual(current.events.filter(row=>row.type==="finish").map(row=>row.unit),["T-01","T-02"]);
  assert.deepEqual(current.pending,[]);
});

test("R02 предел ожидания занятой копии не даёт второму finish снять блокировку",async t=>{
  const {client,stamp,read,original,state}=await activeFinish(t);
  const a=client("a");
  const p=await preview(a,stamp);
  const {lockedChange}=await installedModule("storage/transactions");
  let now=performance.now();
  t.mock.method(performance,"now",()=>now);
  let observations=0;
  a.state={...state,async inspect(...args){
    observations++;
    now+=31_000;
    return state.inspect(...args);
  }};
  await lockedChange(a.root,async lock=>{
    fail(await applyFinish(a,p),"UNKNOWN","WORKTREE_BUSY");
    lock.check();
  });
  assert.equal(observations,1);
  assert.deepEqual(read(a),Buffer.from(original));
  const current=ready(await state.inspect(stamp));
  assert.deepEqual(current.stamp,stamp);
  assert.deepEqual(current.pending,[]);
});

test("R15 R17 занятый сосед и группа с отдельным критерием",async t=>{
  const units=[stage,{id:"G",kind:"group",parent:"S",criterion:"Passed"},
    task("T-01",{parent:"G"}),task("T-02",{required:false})];
  const {client,lease,stamp,registry}=await activeFinish(t,{units,exclusivity:"stage"});
  const a=client("a"),held=await lease(a,stamp);
  const expected=await start(a,await start(a,stamp),"T-02");
  a.finishFacts.criteria.G=false;
  const incomplete=await preview(a,expected);
  assert.deepEqual(incomplete.doneUnits,[]);
  a.finishFacts.criteria.G=true;
  const result=await finish(a,expected);
  assert.deepEqual(result.doneUnits,["G","S"]);
  assert.equal(ready(await registry(a).read()).entries[0].leaseId,held.leaseId);
  await finish(a,result.stamp,"T-02");
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
});

test("R23 истечение после записи намерения останавливает прежний сеанс до правки",async t=>{
  const {client,lease,stamp,state,control,read,original}=await activeFinish(t,{exclusivity:"task"});
  const a=client("a"),held=await lease(a,stamp);
  const expected=await start(a,stamp);
  const p=await preview(a,expected);
  a.state={...state,async start(...args){
    const result=await state.start(...args);
    control.now=held.expiresAt;
    return result;
  }};
  fail(await applyFinish(a,p),"BLOCKED","LEASE_REQUIRED");
  assert.deepEqual(read(a),Buffer.from(original));
  assert.deepEqual(ready(await state.read(stamp)),expected);
});

test("R02 R18 отставшая копия не начинает и не завершает зависимую задачу",async t=>{
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["T-01"]})];
  const {client,clone,state,stamp,read,original}=await activeFinish(t,{units});
  const a=client("a"),b=clone("b");
  mkdirSync(join(a.root,"src"));
  writeFileSync(join(a.root,"src/T-01"),"result\n");
  const {stamp:expected}=await finish(a,stamp);
  const input={expected,unit:"T-02"};
  fail(await nextWork(b,input),"UNKNOWN","PROGRESS_UNKNOWN");
  fail(await prepareFinish(b,input),"UNKNOWN","PROGRESS_UNKNOWN");
  assert.deepEqual(read(b),Buffer.from(original));
  assert.deepEqual(ready(await state.read(expected)),expected);
  // Даже если список уже получен, нужно сверить сам результат.
  writeFileSync(join(b.root,"openspec/changes/catalog/tasks.md"),read(a));
  fail(await prepareFinish(b,input),"UNKNOWN","PROGRESS_UNKNOWN");
  mkdirSync(join(b.root,"src"));
  writeFileSync(join(b.root,"src/T-01"),"result\n");
  await finish(b,expected,"T-02");
});

test("R14 две копии с общей базой и разными добавлениями по 300 строк",async t=>{
  const settings={execution:{size:{stage:{mode:"hard",limit:500}}}};
  const {client,clone,state,root,git,stamp,read}=await activeFinish(t,{settings});
  const base=commitBase(git),a=client("a"),b=clone("b");
  // Обе рабочие копии происходят от одной базы, но правки независимы.
  const {execFileSync}=await import("node:child_process");
  const run=(...args)=>execFileSync("git",args,{cwd:b.root,env:{PATH:process.env.PATH,HOME:b.root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file"}});
  run("fetch","-q",root,base);
  run("reset","--mixed","-q",base);
  for(const copy of [a,b]) {
    copy.finishFacts.sizes.S={base};
    writeFileSync(join(copy.root,copy.actor.session),"new\n".repeat(300));
  }
  const {stamp:expected}=await finish(a,stamp);
  const original=read(b);
  const prepare=()=>prepareFinish(b,{expected,unit:"T-02"});
  fail(await prepare(),"UNKNOWN","SIZE_UNKNOWN");
  assert.deepEqual(read(b),original);
  assert.deepEqual(ready(await state.read(expected)),expected);
  writeFileSync(join(b.root,"a"),"new\n".repeat(300));
  fail(await prepare(),"BLOCKED","SIZE_LIMIT");
  writeFileSync(join(b.root,"b"),"new\n".repeat(200));
  const result=await finish(b,expected,"T-02");
  assert.equal(result.measurements.find(m=>m.unit==="S").actual,500);
});

for(const mode of ["запрет клиента","отложенная сверка","конфликт правок"]) test("R17 обязательный сосед, "+mode,async t=>{
  const {client,stamp,lease,registry,control}=await activeFinish(t,{exclusivity:"stage",limit:1});
  const a=client("a");
  let initial=stamp;
  if(mode!=="запрет клиента") {
    const b=client("b"),prior=await lease(b,stamp,"T-02");
    initial=await start(b,stamp,"T-02");
    control.now=prior.expiresAt;
    a.inspectAttempt=()=>({status:"READY",value:{mode:"isolate",proof:digest("isolate")}});
  }
  const held=await lease(a,initial);
  const expected=await start(a,initial);
  a.finishFacts.checking=["T-01"];
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  if(mode==="запрет клиента") {
    a.workFacts={allowed:{"T-01":true,"T-02":false}};
    fail(await prepareBegin(a,{expected,unit:"T-02"}),"BLOCKED","ACTION_DENIED");
  } else {
    const status=mode==="отложенная сверка"?"UNKNOWN":"BLOCKED";
    a.inspectAttempt=row=>row.unit==="T-02"?{status}:
      {status:"READY",value:{mode:"continue",proof:digest("ok")}};
    fail(await applyBegin(a,ready(await prepareBegin(a,{expected,unit:"T-02"}))),status);
  }
  assert.equal(ready(await registry(a).read()).entries[0].leaseId,held.leaseId);
  const {createCoreClient}=await installedModule("application/core-client");
  const api=createCoreClient(a);
  t.after(()=>api.close());
  control.now=held.renewAt;
  const renewed=await api.maintain({id:stamp.id,unit:"T-01",expected},{checking:true});
  assert.equal(renewed.status,"READY",JSON.stringify(renewed.reasons));
  assert.equal(renewed.lease.leaseId,held.leaseId);
  assert.ok(renewed.lease.expiresAt>held.expiresAt);
  control.now=held.expiresAt;
  for(let i=0;i<2;i++) {
    const next=ready(await nextWork(a,{expected}));
    assert.equal(next.id,"T-01");
    assert.equal(next.excluded.find(row=>row.unit==="T-02")?.status,mode==="отложенная сверка"?"UNKNOWN":"BLOCKED");
  }
  a.finishFacts.checking=[];
  const result=await finish(a,expected);
  assert.deepEqual(result.doneUnits,[]);
  const before=ready(await registry(a).read());
  assert.equal(before.entries[0].leaseId,held.leaseId);
  for(const key of ["checking","runnableChecks","working"]) {
    a.finishFacts[key]=["S"];
    assert.notEqual((await nextWork(a,{expected:result.stamp})).value?.action,"release");
    delete a.finishFacts[key];
  }
  const release=ready(await nextWork(a,{expected:result.stamp}));
  assert.equal(release.action,"release");
  assert.equal(release.lease.leaseId,held.leaseId);
  assert.deepEqual(ready(await registry(a).read()),before);
  await lease(a,result.stamp,"T-01",held);
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
});

for(const variant of ["другой workspace","пересозданный клон"]) test("R02 R14 один путь, "+variant,async t=>{
  const {cpSync,renameSync,unlinkSync}=await import("node:fs");
  const units=[stage,task("T-01"),task("T-02",{dependsOn:["T-01"]}),task("T-03")];
  const settings={execution:{size:{stage:{mode:"hard",limit:500}}}};
  const {client,root,git,stamp,read,state}=await activeFinish(t,{units,settings});
  const base=commitBase(git),a=client("a");
  a.finishFacts.sizes.S={base};
  const source=join(root,"src/T-01"),content="one\n".repeat(300);
  mkdirSync(join(root,"src"));
  writeFileSync(source,content);
  const {stamp:expected}=await finish(a,stamp);
  const checked=read(a);
  const pending=await preview(a,expected,"T-02");
  if(variant==="пересозданный клон") {
    // Путь и удостоверенный клиент те же. Физически Git-каталог и
    // рабочая копия созданы заново, локальный результат не перенесён.
    const preserved=join(temporaryProject(t).root,"preserved");
    renameSync(root,preserved);
    for(const dir of [".git",".planstage","openspec"]) cpSync(join(preserved,dir),join(root,dir),{recursive:true});
    mkdirSync(join(root,"src"));
  } else {
    // На другой машине путь и даже номера inode могут совпасть.
    unlinkSync(source);
  }
  const b=client(variant==="другой workspace"?"b":"a");
  b.finishFacts.sizes.S={base};
  writeFileSync(join(root,"src/T-03"),"two\n".repeat(300));
  const dependent=await nextWork(b,{expected,unit:"T-02"});
  const independent=await prepareFinish(b,{expected,unit:"T-03"});
  assert.deepEqual([dependent.status,independent.status],["UNKNOWN","UNKNOWN"]);
  fail(dependent,"UNKNOWN","PROGRESS_UNKNOWN");
  fail(independent,"UNKNOWN","SIZE_UNKNOWN");
  assert.deepEqual(read(b),checked);
  assert.deepEqual(ready(await state.read(expected)),expected);
  writeFileSync(source,content);
  fail(await prepareFinish(b,{expected,unit:"T-03"}),"BLOCKED","SIZE_LIMIT");
  unlinkSync(join(root,"src/T-03"));
  fail(await applyFinish(b,pending),"BLOCKED","STALE_PREVIEW");
  await finish(b,expected,"T-02");
});

test("R02 R14 обычный каталог без Git, смена привязки и завершение",async t=>{
  const {renameSync}=await import("node:fs");
  const {client,root,stamp,original,read,registry,lease}=await activeFinish(t,{exclusivity:"task"});
  const moved=join(temporaryProject(t).root,"preserved-git");
  const a=client("a");
  renameSync(join(root,".git"),moved);
  await lease(a,stamp);
  const expected=await start(a,stamp);
  const p=await preview(a,expected);
  renameSync(moved,join(root,".git"));
  fail(await applyFinish(a,p),"BLOCKED","STALE_PREVIEW");
  assert.deepEqual(read(a),Buffer.from(original));
  renameSync(join(root,".git"),moved);
  ready(await applyFinish(a,p));
  assert.deepEqual(read(a),Buffer.from(original.replace("[ ]","[x]")));
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
});

test("R02 обычный каталог без Git от attach до прямого finish с локальным журналом",async t=>{
  const units=[stage,{id:"T-01",kind:"task",parent:"S",criterion:"Works"}];
  const {client,stamp,original,read,root,state}=await activeFinish(t,{plain:true,units});
  const a=client("a");
  const p=await preview(a,stamp);
  writeFileSync(join(root,"product.txt"),"after preview");
  fail(await applyFinish(a,p),"BLOCKED","STALE_PREVIEW");
  assert.deepEqual(read(a),Buffer.from(original));
  const result=await finish(a,stamp);
  assert.deepEqual(result.doneUnits,["S"]);
  assert.deepEqual(read(a),Buffer.from(original.replace("[ ]","[x]")));
  assert.equal(ready(await state.inspect(stamp)).events.at(-1).type,"finish");
});

async function verifyContract(o,stamp) {
  const {runCoverage}=await installedModule("application/core-extension-results");
  const {events}=ready(await o.state.inspect(stamp));
  const {choice}=ready(await o.state.snapshot(events.find(e=>e.type==="activate").snapshot));
  o.operationId="contract";
  o.runners={C:{version:"v1",run:()=>({passed:true,complete:true,observed:"ok",
    selected:1,executed:1,failed:0,skipped:0})}};
  const {decision,observations}=await runCoverage({...choice,stamp},o);
  o.finishFacts.checks=ready(decision).checks;
  o.finishFacts.observations=observations;
}
test("III-1 R18 зависимый этап при пропаже finishFacts и доступность независимой работы",async t=>{
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  const units=[stage,task("T-01"),{...stage,id:"S2",dependsOn:["S"]},{...stage,id:"S3"}];
  const {client,stamp}=await activeFinish(t,{units,rows:units.slice(1),checks:[{id:"C",unit:"S",type:"contract"}]});
  const a=client("a");
  await verifyContract(a,stamp);
  const {stamp:expected}=await finish(a,stamp);
  const begin=ready(await prepareBegin(a,{expected,unit:"S2"}));
  delete a.finishFacts;
  fail(await prepareBegin(a,{expected,unit:"S2"}),"UNKNOWN");
  fail(await applyBegin(a,begin),"UNKNOWN");
  ready(await prepareBegin(a,{expected,unit:"S3"}));
});
test("III-4 R18 преемник использует только зафиксированную проверку завершённого этапа",async t=>{
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  const units=[stage,task("T-01"),{...stage,id:"S2",dependsOn:["S"]}];
  const {client,stamp}=await activeFinish(t,{units,rows:units.slice(1),checks:[{id:"C",unit:"S",type:"contract"}]});
  const a=client("a");
  await verifyContract(a,stamp);
  const b={...a,actor:{...a.actor,id:"bob",session:"b",workspace:"b"}};
  const {stamp:expected}=await finish(a,stamp);
  const input={expected,unit:"S2"};
  const begin=ready(await prepareBegin(b,input));
  const [record]=a.finishFacts.observations;
  const event=ready(await a.state.inspect(expected)).events.at(-1);
  assert.deepEqual(event.checkProofs,[{unit:"S",check:"C",actor:"alice",integrity:record.integrity}]);
  const {integrity,...changed}=structuredClone(record);
  changed.report.observed="Another report";
  const observations=[{...changed,integrity:digest(changed)}];
  fail(await prepareBegin({...b,finishFacts:{...b.finishFacts,observations}},input),"UNKNOWN");
  fail(await prepareBegin({...b,outcomeFacts:{revoked:[record.attempt]}},input),"UNKNOWN");
  assert.equal(ready(await applyBegin(b,begin)).canEdit,true);
});

test("III-6 R02 соседний finish не разрешает заменить исходное доказательство задачи",async t=>{
  const checks=[{id:"C",unit:"T-02",type:"contract",required:true}];
  const {client,stamp,state}=await activeFinish(t,{checks});
  const a=client("a");
  await verifyContract(a,stamp);
  const p=await preview(a,stamp,"T-02");
  assert.equal(p.checkProofs.length,1);
  const first=await finish(a,stamp);
  const [record]=a.finishFacts.observations;
  const {integrity,...replacement}=structuredClone(record);
  replacement.report.observed="another successful result";
  a.finishFacts.observations=[{...replacement,integrity:digest(replacement)}];
  fail(await applyFinish(a,p),"BLOCKED","STALE_PREVIEW");
  assert.deepEqual(ready(await state.read(stamp)),first.stamp);
  a.finishFacts.observations=[record];
  ready(await applyFinish(a,p));
});

test("P12 удалён обязательный тест, остальные отметки не открывают зависимость",async t=>{
  const {prepareBegin}=await installedModule("application/core-actions");
  const testUnit=task("Test",{criterion:"Regression passes"});
  const downstream={...stage,id:"Deploy",dependsOn:[{id:"S",condition:"done"}]};
  const rows=[task("API"),testUnit,downstream];
  const {client,stamp,put,read,state}=await activeFinish(t,{units:[stage,...rows],rows});
  const o=client("a");
  const expected=(await finish(o,stamp,"API")).stamp;
  const before=read(o).toString();
  const begin=()=>prepareBegin(o,{expected,unit:"Deploy"});
  assert.notEqual((await begin()).status,"READY");
  const edited=before.replace(/  - \[ \] 1.2 Test[^\n]*\n    и тесты\r\n/,"").replace("1.3","1.2").replace("[ ]","[x]");
  assert.ok(!edited.includes("Test") && !edited.includes("[ ]"));
  assert.equal(edited.match(/\[x\]/g).length,2);
  put("tasks.md",edited);
  for(const rejected of [await begin(),await nextWork(o,{expected})]) {
    fail(rejected,"BLOCKED","TASK_BINDING");
    assert.match(rejected.reasons[0].message,/Отсутствуют пункты Test/);
  }
  assert.deepEqual(ready(await state.read(expected)),expected);
  assert.equal(read(o).toString(),edited);
  put("tasks.md",before);
  const done=await finish(o,expected,"Test");
  ready(await prepareBegin(o,{expected:done.stamp,unit:"Deploy"}));
});

test("P01 прежняя отметка после attach не открывает зависимость без сверки",async t=>{
  const {prepareBegin}=await installedModule("application/core-actions");
  const units=[stage,task("API"),task("UI",{dependsOn:[{id:"API",condition:"done"}]})];
  const {client,stamp,read,put}=await activeFinish(t,{units,marked:["API"]});
  const o=client("a");
  assert.match(read(o).toString(),/\[x\] 1.1 API/);
  const refused=await prepareBegin(o,{expected:stamp,unit:"UI"});
  fail(refused,"UNKNOWN","PROGRESS_UNKNOWN");
  fail(await prepareFinish(o,{expected:stamp,unit:"API"}),"BLOCKED","PROGRESS_CHANGED");
  put("tasks.md",read(o).toString().replace("[x]","[ ]"));
  fail(await prepareBegin(o,{expected:stamp,unit:"UI"}),"BLOCKED","DEPENDENCY_PENDING");
  const done=await finish(o,stamp,"API");
  ready(await prepareBegin(o,{expected:done.stamp,unit:"UI"}));
});

test("R03 резерв и сверка задачи work/api.md при смене схемы и пути",async t=>{
  const schema={name:"team",version:1,description:"Work",artifacts:[{
    id:"worklist",description:"Work",generates:"work/*.md",template:"list.md",requires:[]}],
    apply:{tracks:"work/*.md",requires:["worklist"]}};
  const units=[stage,task("T-01",{sourcePath:"work/api.md"}),task("T-02",{sourcePath:"work/ui.md"})];
  const {client,stamp,read,lease,registry,changeDir,control,put}=await activeFinish(t,{units,schema,exclusivity:"task"});
  const a=client("a"),b=client("b"),unit="T-01";
  b.actor.workspace=a.actor.workspace;
  const held=await lease(a,stamp);
  const expected=await start(a,stamp);
  const prior=ready(await registry(a).read()).attempts[0];
  const api=read(a,"work/api.md"),ui=read(a,"work/ui.md");
  mkdirSync(join(a.root,"src"));
  writeFileSync(join(a.root,"src/T-01"),"unfinished");
  control.now=held.expiresAt;
  const current=await lease(b,expected);
  const {prepareBegin,applyBegin}=await installedModule("application/core-actions");
  const inspect=async()=>prepareBegin(b,{expected,unit});
  fail(ready(await inspect()).context.resume,"UNKNOWN","ATTEMPT_REVIEW");
  b.inspectAttempt=(row,{current})=>({status:"READY",value:{mode:"continue",proof:digest([row.baseline,current]),complete:true}});
  const confirmed=ready(await inspect());
  assert.equal(confirmed.context.task.sourcePath,"work/api.md");
  assert.equal(confirmed.context.attempts[0].id,prior.id);
  const path=join(changeDir,"work/api.md"),other=join(changeDir,"work/other.md");
  renameSync(path,other);
  fail(await applyBegin(b,confirmed),"BLOCKED");
  assert.deepEqual(read(a,"work/other.md"),api);
  renameSync(other,path);
  const original=read(a,".openspec.yaml");
  put(".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  fail(await applyBegin(b,confirmed),"BLOCKED");
  put(".openspec.yaml",original);
  assert.deepEqual(ready(await registry(b).read()).entries,[current]);
  const resumed=ready(await applyBegin(b,ready(await inspect())));
  assert.deepEqual(resumed.attempt.previous.map(row=>row.id),[prior.id]);
  await finish(b,resumed.stamp);
  assert.deepEqual(read(b,"work/api.md"),Buffer.from(api.toString().replace("[ ]","[x]")));
  assert.deepEqual(read(b,"work/ui.md"),ui);
  assert.deepEqual(ready(await registry(b).read()).entries,[]);
});

for(const reverse of [false,true]) test("R18 R31 явная зависимость done и независимый захват в отставшей копии, "+
  (reverse?"обратный порядок":"прямой порядок"),async t=>{
  const rows=[task("A",{assignee:"bob"}),task("B",{assignee:"alice",dependsOn:[{id:"A",condition:"done"}]}),task("C")];
  const units=[stage,...(reverse?rows.reverse():rows)];
  const {client,clone,stamp,lease,read,registry,original}=await activeFinish(t,{units,exclusivity:"task"});
  const a=client("a"),b=clone("b");
  const before=ready(await nextWork(b,{expected:stamp}));
  assert.equal(before.id,"C");
  assert.ok(before.excluded.some(row=>row.unit==="B"&&row.code==="DEPENDENCY_PENDING"));
  const c=await lease(b,stamp,"C");
  await lease(b,stamp,"C",c);
  await lease(a,stamp,"A");
  const {stamp:expected}=await finish(a,await start(a,stamp,"A"),"A");
  assert.equal(ready(await nextWork(a,{expected})).id,"B");
  const {createCoreClient}=await installedModule("application/core-client");
  const api=createCoreClient(b);
  t.after(()=>api.close());
  const claim=unit=>api.preview({action:"claim",id:stamp.id,unit,expected});
  fail(await claim("A"),"BLOCKED","NO_WORK");
  fail(await claim("B"),"UNKNOWN","PROGRESS_UNKNOWN");
  assert.deepEqual(ready(await registry(b).read()).entries,[]);
  assert.equal(ready(await nextWork(b,{expected})).id,"C");
  const other=await lease(b,expected,"C");
  await lease(b,expected,"C",other);
  assert.deepEqual(read(b),Buffer.from(original));
  writeFileSync(join(b.root,"openspec/changes/catalog/tasks.md"),read(a));
  assert.equal(ready(await nextWork(b,{expected})).id,"B");
  assert.equal((await claim("B")).status,"READY");
});
test("F1 finish требует целевую платформу",async t=>{
  const {runCoverage}=await installedModule("application/core-extension-results");
  const checks=[{id:"C",unit:"T-01",type:"e2e",required:true}];
  const {client,state,stamp,read,original}=await activeFinish(t,{checks});
  const o=client("a");
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  for(const platform of ["android","windows"]) {
    o.operationId="run-"+platform;
    o.runners={C:{version:"v1",targets:[{environment:"local",platform:"windows"}],
      run:()=>({passed:true,complete:true,observed:"ok",environment:"local",platform,
        selected:1,executed:1,failed:0,skipped:0})}};
    const {observations}=await runCoverage({...choice,stamp},o);
    o.finishFacts.observations=observations;
    const decision=await prepareFinish(o,{expected:stamp,unit:"T-01"});
    if(platform==="android") fail(decision,"UNKNOWN","CHECK_REQUIRED");
    else ready(decision);
    assert.deepEqual(read(o),Buffer.from(original));
  }
});
