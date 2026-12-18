import {execFileSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import {bin} from "../helpers/packed.mjs";
import {catalog,snapshot,call,ready as reply} from "../helpers/core-public.mjs";
import assert from "node:assert/strict";
import {statSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {installedModule} from "../helpers/openspec.mjs";
import {activeFinish,ready,start,stage,task} from "../helpers/core-finish.mjs";

const {prepareFinish,applyFinish}=await installedModule("application/core-actions");
const {reconcile}=await installedModule("application/core");
const {coreEvent}=await installedModule("kernel/revisions");
const {digest}=await installedModule("kernel/hash");
const fail=(result,status,code)=>{
  assert.equal(result.status,status,JSON.stringify(result));
  if(code) assert.equal(result.reasons[0].code,code);
};
const preview=async(o,expected,unit="T-01")=>ready(await prepareFinish(o,{expected,unit}));
const key=({expected,operationId,digest})=>({expected,operationId,digest});
function successor(client) {
  const b=client("b");
  b.actor={...b.actor,id:"bob",actions:["recover"]};
  return b;
}

async function interrupt(t,when,config={exclusivity:"task"}) {
  const f=await activeFinish(t,config);
  const a=f.client("a"),b=successor(f.client);
  const lease=config.exclusivity && await f.lease(a,f.stamp);
  const expected=lease?await start(a,f.stamp):f.stamp;
  const p=await preview(a,expected);
  let effectCount=0;
  a.state={...f.state,
    async start(...args) {
      const result=await f.state.start(...args);
      if(when==="before") throw Error("lost");
      return result;
    },
    async commit(...args) {
      effectCount++;
      if(when==="effect") throw Error("lost");
      const result=await f.state.commit(...args);
      if(when==="committed") throw Error("lost");
      return result;
    },
    async finishCleanup(){throw Error("lost");}
  };
  const lost=await applyFinish(a,p);
  fail(lost,"UNKNOWN");
  return {...f,b,held:lease,req:key(p),lost,effects:()=>effectCount};
}

function twoLists() {
  const schema={name:"team",version:1,description:"Work",artifacts:[{
    id:"worklist",description:"Work",generates:"work/*.md",template:"list.md",requires:[]}],
    apply:{tracks:"work/*.md",requires:["worklist"]}};
  const units=[stage,task("T-01",{sourcePath:"work/api.md"}),task("T-02",{sourcePath:"work/ui.md"})];
  return {units,schema};
}

// Имитация записи alpha.5. Воспроизводим старый граф и намерение через
// журнал, поскольку новая версия не позволит активировать такую ссылку.
async function oldFinish(t,partial=false) {
  const {changeIntent,fileIdentities}=await installedModule("application/core-change-files");
  const {snapshotEntries}=await installedModule("kernel/revisions");
  const {sha256}=await installedModule("kernel/hash");
  const scope={kind:"task",id:"T-01"};
  const f=await activeFinish(t,{...partial&&twoLists(),settings:{acceptance:{mode:"manual",scope}}});
  const {state,client,changeDir,put}=f;
  const a=client("a");
  let {stamp}=f;
  if(partial) {
    const b=f.clone("b");
    stamp=ready(await applyFinish(b,await preview(b,stamp,"T-02"))).stamp;
  }
  let pending;
  const p=await preview(a,stamp);
  fail(await applyFinish({...a,state:{...state,start(request,[event],verify,saved){
    pending={request,event,saved};
    throw Error("offline");
  }}},p),"UNKNOWN");

  const active=ready(await state.inspect(stamp)).events.findLast(e=>e.type==="activate");
  const {choice,after}=ready(await state.snapshot(active.snapshot));
  const decode=files=>Object.fromEntries(Object.entries(files).map(([k,v])=>[k,Buffer.from(v,"base64")]));
  const files=decode(after);
  const {graph,settings}=choice.effective;
  settings.acceptance.scope.id=graph.settings.acceptance.scope.id="missing";
  choice.input.action="revise";
  const bytes=files["stages.yaml"]=Buffer.from(JSON.stringify(graph));
  put("stages.yaml",bytes);
  const intent=changeIntent(choice.proof,graph,files,choice.tasks);
  const snapshot=ready(await state.saveSnapshot({before:decode(after),after:files,choice}));
  const revision={expected:stamp,digest:digest(snapshot),operationId:"old-revision"};
  const expected=ready(await state.commit(revision,[coreEvent(revision,"revise","alice",{
    intent,snapshot,graphHash:sha256(bytes),scope:choice.scope
  })]));

  const {request,saved,event:{digest:ignored,...details}}=pending;
  saved.before["stages.yaml"]=saved.after["stages.yaml"]=bytes.toString("base64");
  const hash=digest(saved);
  request.expected=request.confirmedExpected=expected;
  request.projectVersion=ready(await state.project()).version;
  request.digest=digest({...p,expected});
  Object.assign(request.effect,snapshotEntries({before:decode(saved.before),after:decode(saved.after)}),
    {snapshot:{sha256:hash,ref:"sha256:"+hash}});
  ready(await state.start(request,[coreEvent(request,"finish","alice",details)],undefined,saved));
  const [first,...rest]=saved.choice.writes;
  assert.equal(rest.length,partial?1:0);
  const path=join(changeDir,first);
  const result=await state.writeFinish(request,undefined,()=>({status:"READY"}),()=>{
    const identities={};
    for(const file of saved.choice.writes) {
      const tmp=file+".tmp";
      writeFileSync(join(changeDir,tmp),decode(saved.after)[file]);
      identities[file]=fileIdentities({changeDir},[tmp],true)[tmp];
    }
    return identities;
  },guard=>{
    guard();
    renameSync(path+".tmp",path);
    if(partial) throw Error("offline");
    return true;
  });
  if(partial) {
    fail(result,"UNKNOWN");
    renameSync(join(changeDir,rest[0]+".tmp"),join(f.root,"interrupted.tmp"));
  } else ready(result);
  return {...f,a,path,req:key(request),scope};
}

test("F2 сверка записанного finish на старом графе до исправления области",async t=>{
  const {a,path,req,state,scope,read,put,original}=await oldFinish(t);
  const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
  const revise=expected=>prepareRevision(a,{action:"revise",id:expected.id,expected,graph:{settings:{acceptance:{scope}}}});
  const inode=statSync(path).ino;
  assert.deepEqual(read(a),Buffer.from(original.replace("[ ]","[x]")));
  fail(await revise(req.expected),"UNKNOWN","RECOVERY_REQUIRED");
  const graph=read(a,"stages.yaml");
  put("stages.yaml",Buffer.concat([graph,Buffer.from(" ")]));
  fail(await reconcile(req,a),"BLOCKED","CHANGE_CHANGED");
  put("stages.yaml",graph);
  a.finishFacts.criteria["T-01"]=false;
  fail(await reconcile(req,a),"BLOCKED","CRITERION_REQUIRED");
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
  a.finishFacts.criteria["T-01"]=true;
  const result=ready(await reconcile(req,a));
  assert.equal(result.status,"READY");
  assert.deepEqual(ready(await reconcile(req,a)),result);
  assert.equal(statSync(path).ino,inode);
  assert.deepEqual(read(a),Buffer.from(original.replace("[ ]","[x]")));
  const current=ready(await state.inspect(req.expected));
  assert.deepEqual(current.pending,[]);
  assert.equal(current.events.filter(e=>e.type==="finish").length,1);
  fail(await prepareFinish(a,{expected:current.stamp,unit:"T-02"}),"BLOCKED","INVALID_SETTINGS");
  const p=ready(await revise(current.stamp));
  ready(await applyRevision(a,{...p.input,digest:p.digest,operationId:p.operationId}));
  assert.deepEqual(p.effective.settings.acceptance.scope,scope);
});

test("F2 сверка старого графа не дописывает частичную отметку",async t=>{
  const {a,req,state,read}=await oldFinish(t,true);
  const before=read(a,"work/ui.md");
  assert.ok(read(a,"work/api.md").includes("[x]"));
  assert.ok(before.includes("[ ]"));
  fail(await reconcile(req,a),"BLOCKED","INVALID_SETTINGS");
  assert.deepEqual(read(a,"work/ui.md"),before);
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
});

test("R29 R24 finish после эффекта и до ответа сверяет преемник без повторного эффекта",async t=>{
  const {b,held,req,state,registry,changeDir,effects,control,source}=await interrupt(t,"effect");
  const path=join(changeDir,"tasks.md");
  const inode=statSync(path).ino;
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
  control.now=held.expiresAt;
  const decision=ready(await reconcile(req,b));
  assert.equal(decision.status,"READY");
  assert.deepEqual(ready(await reconcile(req,b)),decision);
  const effectCount=effects();
  assert.equal(effectCount,1);
  assert.equal(statSync(path).ino,inode);
  const current=ready(await state.inspect(req.expected));
  assert.equal(current.pending.length,0);
  assert.deepEqual(current.events.filter(e=>e.type==="finish").map(e=>e.actor),["alice"]);
  const row=Object.values(source.read().state.plan).find(row=>row.request.operationId===req.operationId);
  assert.equal(row.proof.reconciledBy.actor,"bob");
  assert.deepEqual(ready(await registry(b).read()).entries,[]);
  assert.deepEqual(ready(await registry(b).read()).attempts,[]);
});

test("R29 потеря ответа регистрации, отмена только при доказанном отсутствии записи",async t=>{
  const {b,req,state,clone,read,original}=await interrupt(t,"before");
  fail(await reconcile(req,successor(clone)),"UNKNOWN");
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
  const result=ready(await reconcile(req,b));
  assert.equal(result.status,"BLOCKED");
  assert.deepEqual(ready(await reconcile(req,b)),result);
  assert.deepEqual(ready(await state.read(req.expected)),req.expected);
  assert.deepEqual(read(b),Buffer.from(original));
  assert.equal(ready(await state.inspect(req.expected)).pending.length,0);
});

test("R29 R19 локальный журнал без Git, потеря ответа фиксации, ограниченный доступ",async t=>{
  const {b,req,state,read,original}=await interrupt(t,"committed",{plain:true});
  for(const actor of [{actions:["finish"]},{project:"other"},{revoked:true}])
    fail(await reconcile(req,{...b,actor:{...b.actor,...actor}}),"BLOCKED");
  fail(await reconcile(req,{...b,actor:undefined}),"UNKNOWN");
  fail(await reconcile({...req,digest:digest("wrong")},b),"BLOCKED");
  fail(await reconcile({...req,expected:{...req.expected,stateVersion:1}},b),"BLOCKED");
  const result=ready(await reconcile(req,b));
  assert.deepEqual(result,ready(await state.outcome(req.expected,req.operationId)));
  assert.deepEqual(Object.keys(result).sort(),["digest","operationId","reasons","stamp","status","version"]);
  assert.deepEqual(read(b),Buffer.from(original.replace("[ ]","[x]")));
});

test("R29 R23 незавершённая очистка общей выдачи после finish и новое поколение",async t=>{
  const {b,req,held,state,control,registry,lease,lost,clone}=await interrupt(t,"cleanup");
  fail(lost,"UNKNOWN","CLEANUP_PENDING");
  const current=ready(await state.inspect(req.expected));
  assert.equal(current.events.at(-1).type,"finish");
  assert.equal(ready(await registry(b).read()).entries[0].leaseId,held.leaseId);
  control.now=held.expiresAt;
  const next=await lease(b,current.stamp);
  const result=ready(await reconcile(req,successor(clone)));
  assert.equal(result.status,"READY");
  assert.deepEqual(ready(await reconcile(req,b)),result);
  assert.deepEqual(ready(await registry(b).read()).entries,[next]);
});

test("R29 R33 потеря фиксации, смена поколения до сверки и отказ старому запросу",async t=>{
  const {b,req,held,state,control,registry,lease,put,read,original,source}=await interrupt(t,"effect");
  control.now=held.expiresAt;
  const next=await lease(b,req.expected);
  assert.notEqual((await reconcile(req,b)).status,"READY");
  assert.deepEqual(ready(await registry(b).read()).entries,[next]);
  await lease(b,req.expected,"T-01",next);
  const bytes=read(b);
  put("tasks.md",original+"\nmanual");
  fail(await reconcile(req,b),"BLOCKED");
  assert.deepEqual(read(b),Buffer.from(original+"\nmanual"));
  put("tasks.md",bytes);
  const cas=source.compareAndSwapTimed;
  delete source.compareAndSwapTimed;
  fail(await reconcile(req,b),"UNKNOWN");
  source.compareAndSwapTimed=cas;
  b.finishFacts.criteria["T-01"]=false;
  fail(await reconcile(req,b),"BLOCKED");
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
  b.finishFacts.criteria["T-01"]=true;
  assert.equal(ready(await reconcile(req,b)).status,"READY");
});

test("R03 R29 посреди двух файлов доступна только исходная копия и проверенные байты",async t=>{
  const {client,clone,stamp,read,changeDir,state}=await activeFinish(t,twoLists());
  const a=client("a"),b=clone("b");
  const first=ready(await applyFinish(b,await preview(b,stamp,"T-02")));
  const p=await preview(a,first.stamp);
  a.now=()=>{
    if(read(a,"work/api.md").includes("[x]")) throw Error("interrupt");
    return new Date();
  };
  fail(await applyFinish(a,p),"UNKNOWN");
  const path=join(changeDir,"work/api.md");
  const inode=statSync(path).ino;
  assert.ok(read(a,"work/api.md").includes("[x]"));
  assert.ok(read(a,"work/ui.md").includes("[ ]"));
  fail(await reconcile(key(p),successor(clone)),"UNKNOWN");
  assert.equal(ready(await state.inspect(stamp)).pending.length,1);
  assert.equal(ready(await reconcile(key(p),successor(client))).status,"READY");
  assert.equal(statSync(path).ino,inode);
  assert.ok(read(a,"work/ui.md").includes("[x]"));
});

test("R29 внешний исход, тайм-аут, неверный ответ, отсутствие эффекта и запрет чужого голоса",async t=>{
  const {client,state,stamp}=await activeFinish(t);
  const b=successor(client);
  const snapshot=ready(await state.saveSnapshot({before:{},after:{},choice:{}}));
  async function begin(operationId,type) {
    const req={operationId,digest:digest(operationId),expected:stamp,effect:{external:true,snapshot,before:[],after:[]}};
    ready(await state.start(req,[coreEvent(req,type,"alice",{unit:"T-01",secret:"private"})]));
    return key(req);
  }
  const req=await begin("publish","deliver");
  const observation={...req,status:"BLOCKED",absent:true,final:true,sha256:digest("proof")};
  for(const result of [undefined,{status:"BLOCKED"},{...observation,final:false},{...observation,digest:digest("other")}]) {
    b.resolveOutcome=()=>result;
    assert.notEqual((await reconcile(req,b)).status,"READY");
    assert.equal(ready(await state.inspect(stamp)).pending.length,1);
  }
  b.resolveOutcome=()=>observation;
  assert.equal(ready(await reconcile(req,b)).status,"BLOCKED");
  const vote=await begin("approve","review");
  b.resolveOutcome=()=>({...vote,status:"READY",final:true,sha256:digest("proof")});
  assert.notEqual((await reconcile(vote,b)).status,"READY");
  assert.equal(ready(await state.inspect(stamp)).pending.length,1);
});

test("R29 исходный текст после ручного возврата не доказывает отсутствия эффекта",async t=>{
  const {b,req,state,put,original}=await interrupt(t,"effect",{});
  put("tasks.md",original);
  fail(await reconcile(req,b),"UNKNOWN");
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
});

test("R29 R23 локальная защита объединяет finish и освобождение до потери ответа",async t=>{
  const {b,req,state,registry}=await interrupt(t,"committed",{plain:true,exclusivity:"task"});
  assert.equal(ready(await state.outcome(req.expected,req.operationId)).status,"READY");
  assert.deepEqual(ready(await registry(b).read()).entries,[]);
  assert.equal(ready(await reconcile(req,b)).status,"READY");
});

test("R29 проверка актуальной выдачи под блокировкой до первого эффекта",async t=>{
  const {client,state,lease,stamp,control,read,original}=await activeFinish(t,{exclusivity:"task"});
  const a=client("a");
  const held=await lease(a,stamp);
  const expected=await start(a,stamp);
  const p=await preview(a,expected);
  a.state={...state,writeFinish(...args) {
    control.now=held.expiresAt;
    return state.writeFinish(...args);
  }};
  fail(await applyFinish(a,p),"BLOCKED","LEASE_REQUIRED");
  assert.deepEqual(read(a),Buffer.from(original));
  assert.equal(ready(await reconcile(key(p),successor(client))).status,"BLOCKED");
});

test("R29 внешний исход без повторного вызова, доступ отозван перед фиксацией",async t=>{
  const {client,state,stamp}=await activeFinish(t);
  const b=successor(client);
  const snapshot=ready(await state.saveSnapshot({before:{},after:{},choice:{}}));
  const req={operationId:"delivery",digest:digest("delivery"),expected:stamp,
    effect:{external:true,snapshot,before:[],after:[]}};
  ready(await state.start(req,[coreEvent(req,"deliver","alice",{unit:"T-01",secret:"private"})]));
  let lookups=0;
  b.resolveOutcome=(id,phase)=>{
    lookups++;
    assert.equal(id,req.operationId);
    assert.equal(phase,"deliver");
    if(lookups===1) b.actor.revoked=true;
    return {...key(req),status:"READY",final:true,sha256:digest("receipt"),token:"private"};
  };
  fail(await reconcile(req,b),"BLOCKED");
  assert.equal(ready(await state.inspect(stamp)).pending.length,1);
  b.actor.revoked=false;
  const result=ready(await reconcile(req,b));
  assert.equal(result.status,"READY");
  assert.equal(JSON.stringify(result).includes("private"),false);
  assert.deepEqual(ready(await reconcile(req,b)),result);
  assert.equal(lookups,2);
});

test("R29 одиночная ручная отметка после прерывания до записи не даёт подтвердить finish",async t=>{
  const {b,req,state,put,original}=await interrupt(t,"before",{});
  put("tasks.md",original.replace("[ ]","[x]"));
  fail(await reconcile(req,b),"UNKNOWN");
  assert.equal(ready(await state.inspect(req.expected)).pending.length,1);
});

test("R29 ответ очистки потерян после освобождения, сверка из другой копии",async t=>{
  const {client,lease,stamp,state,registry,clone}=await activeFinish(t,{exclusivity:"task"});
  const a=client("a");
  await lease(a,stamp);
  const p=await preview(a,await start(a,stamp));
  a.state={...state,async finishCleanup(...args) {
    ready(await state.finishCleanup(...args));
    throw Error("offline");
  }};
  fail(await applyFinish(a,p),"UNKNOWN","CLEANUP_PENDING");
  assert.deepEqual(ready(await registry(a).read()).entries,[]);
  const result=ready(await reconcile(key(p),successor(clone)));
  assert.equal(result.status,"READY");
  assert.equal(ready(await state.inspect(p.expected)).events.filter(row=>row.type==="finish").length,1);
});

test("R29 потеря ответа writing и ручной флажок до первой замены не подтверждают finish",async t=>{
  const {client,source,state,put,read,stamp,original}=await activeFinish(t);
  const a=client("a");
  const p=await preview(a,stamp);
  const cas=source.compareAndSwapTimed;
  source.compareAndSwapTimed=(...args)=>{
    const result=cas(...args);
    if(Object.values(source.read().state.plan).some(row=>row.localPhase==="writing")) throw Error("offline");
    return result;
  };
  fail(await applyFinish(a,p),"UNKNOWN");
  source.compareAndSwapTimed=cas;
  assert.equal(ready(await state.operation(key(p))).localPhase,"writing");
  assert.deepEqual(read(a),Buffer.from(original));
  put("tasks.md",original.replace("[ ]","[x]"));
  fail(await reconcile(key(p),successor(client)),"UNKNOWN");
  const plan=ready(await state.inspect(stamp));
  assert.equal(plan.pending.length,1);
  assert.equal(plan.events.some(e=>e.type==="finish"),false);
});

test("R29 R23 локальная сверка после истечения и потеря ответа сразу после commit",async t=>{
  const {state,b,req,held,registry}=await interrupt(t,"effect",{plain:true,exclusivity:"task"});
  t.mock.method(Date,"now",()=>held.expiresAt);
  let committed=false;
  b.state={...state,async commit(...args) {
    ready(await state.commit(...args));
    committed=true;
    throw Error("offline");
  }};
  fail(await reconcile(req,b),"UNKNOWN");
  assert.equal(committed,true);
  const row=ready(await state.operation(req));
  assert.equal(row.phase,"done");
  assert.ok(row.proof.recoveryLease.leaseGeneration>held.leaseGeneration);
  assert.deepEqual(ready(await registry(b).read()).entries,[]);
  assert.equal(row.result.cleanupPending,undefined);
  assert.equal(ready(await reconcile(req,b)).status,"READY");
});

test("III-2 III-4 R29 восстановление после отметки сверяет входы проверки исполнителя",async t=>{
  const {writeFileSync}=await import("node:fs");
  const {runCoverage}=await installedModule("application/core-extension-results");
  const {stamp,state,client,root,read}=await activeFinish(t,{checks:[{id:"C",unit:"T-01",type:"contract"}]});
  const o=client("a"),file=join(root,"code");
  writeFileSync(file,"before");
  const {events}=ready(await state.inspect(stamp));
  const {choice}=ready(await state.snapshot(events.find(e=>e.type==="activate").snapshot));
  o.operationId="test";
  o.runners={C:{version:"v1",files:["code"],run:()=>({passed:true,complete:true,observed:"ok",
    selected:1,executed:1,failed:0,skipped:0})}};
  const {decision,observations}=await runCoverage({...choice,stamp},o);
  o.finishFacts.checks=ready(decision).checks;
  o.finishFacts.observations=observations;
  const p=await preview(o,stamp);
  fail(await applyFinish({...o,state:{...state,async commit(){throw Error("lost");}}},p),"UNKNOWN");
  assert.match(read(o).toString(),/\[x\]/);
  writeFileSync(file,"changed");
  fail(await reconcile(key(p),o),"UNKNOWN","CHECK_REQUIRED");
  assert.equal(ready(await state.inspect(stamp)).pending.length,1);
  writeFileSync(file,"before");
  const b={...o,actor:successor(client).actor};
  fail(await reconcile(key(p),{...b,outcomeFacts:{revoked:[observations[0].attempt]}}),"UNKNOWN","CHECK_REQUIRED");
  assert.equal(ready(await reconcile(key(p),b)).status,"READY");
  const current=ready(await state.inspect(stamp));
  assert.equal(current.pending.length,0);
  const finish=current.events.find(e=>e.type==="finish");
  assert.equal(finish.actor,"alice");
  assert.deepEqual(finish.checkProofs,[{unit:"T-01",check:"C",actor:"alice",integrity:observations[0].integrity}]);
});

for(const action of ["attach","activate"]) test("Потерянный ответ "+action+" восстанавливается из истории в новом процессе",async t=>{
  const {request,id,api,open,pkg,root}=await catalog(t);
  const input=action==="attach"?request:{action,id,expected:(await call(api,request)).stamp};
  const preview=reply(await api.preview(input));
  const saved={...input,operationId:preview.operationId,digest:preview.digest};
  reply(await api.apply(saved));
  const before=snapshot(root);
  const fresh=open();
  const history=reply(await fresh.read({action:"history",id}));
  const event=history.events.find(e=>e.operationId===saved.operationId);
  const conflict=await fresh.recover(key(event));
  fail(conflict,"BLOCKED","OPERATION_CONFLICT");
  assert.match(conflict.reasons[0].message,/digest/);
  assert.ok(!JSON.stringify(conflict).includes(event.digest));
  const recovery=pkg.coreRecoveryKey(saved,history);
  assert.equal(pkg.coreRecoveryKey(saved,{...history,events:[{...event,digest:"0".repeat(64)}]}),undefined);
  assert.deepEqual(recovery,{expected:event.expected,operationId:saved.operationId,digest:saved.digest});
  // Достоверный отпечаток не заменяет проверку принадлежности события запросу.
  const {digest:originalDigest,...details}=event;
  assert.equal(digest(details),originalDigest);
  const changes=[{subject:"other"},{type:"revise"}];
  if(action==="attach") changes.push({action:"create"});
  for(const change of changes) {
    const changed={...details,...change};
    const events=[{...changed,digest:digest(changed)}];
    assert.equal(pkg.coreRecoveryKey(saved,{...history,events}),undefined,JSON.stringify(change));
  }
  for(const events of [[],[event,event]])
    assert.equal(pkg.coreRecoveryKey(saved,{...history,events}),undefined);
  assert.equal(pkg.coreRecoveryKey(saved,{...history,pending:[{phase:"preparing"}]}),undefined);
  if(action==="attach") {
    const invalid=await fresh.recover(key(preview));
    fail(invalid,"BLOCKED","INVALID_REQUEST");
    assert.match(invalid.reasons[0].message,/expected/);
  }
  const missing=await fresh.recover({...recovery,operationId:"unknown-secret"});
  fail(missing,"UNKNOWN","OPERATION_NOT_FOUND");
  assert.match(missing.reasons[0].message,/operationId/);
  assert.ok(!JSON.stringify(missing).includes("unknown-secret"));
  assert.deepEqual(reply(await fresh.recover(recovery)).stamp,history.stamp);
  const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"",
    PLANSTAGE_SESSION:randomBytes(32).toString("hex")};
  const cli=()=>reply(JSON.parse(execFileSync(process.execPath,[bin,"core","recover","--json"],{
    cwd:root,input:JSON.stringify(recovery),env,encoding:"utf8"
  })));
  assert.deepEqual(cli().stamp,history.stamp);
  // Первая сверка каждым участником сохраняет reconciledBy в журнале.
  const recorded=snapshot(root);
  const files=rows=>rows.filter(([path])=>!/^\.git\/planstage-core-[a-f0-9]+\/project\.json$/.test(path));
  assert.deepEqual(files(recorded),files(before));
  const journal=rows=>JSON.parse(Buffer.from(rows.find(([path])=>path.endsWith("/project.json"))[1],"base64")).state;
  const original=journal(before),updated=journal(recorded);
  const row=Object.values(updated.plan).find(row=>row.request.operationId===saved.operationId);
  assert.equal(row.reconciledBy.length,2);
  delete row.reconciledBy;
  assert.deepEqual(updated,{...original,version:original.version+2});
  assert.deepEqual(cli().stamp,history.stamp);
  assert.deepEqual(await fresh.read({action:"history",id}),history);
  assert.deepEqual(snapshot(root),recorded);
});
