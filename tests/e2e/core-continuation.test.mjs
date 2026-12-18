import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync,writeFileSync,readdirSync,readFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {catalog,call,ready} from "../helpers/core-public.mjs";
import {bin,temp} from "../helpers/packed.mjs";
import {installedModule} from "../helpers/openspec.mjs";
import {activeFinish,stage,task} from "../helpers/core-finish.mjs";

const {localRevisionSource}=await installedModule("kernel/store");
const taskPolicy={coordination:{registry:"local",exclusivity:"task",leaseSeconds:15}};
const inspectAttempt=()=>({status:"READY",value:{mode:"transfer",proof:"a".repeat(64),complete:true}});
async function active(t,check=false) {
  const data=await catalog(t,taskPolicy);
  const {request,id,unit,api}=data;
  if(check) request.graph.checks=[{id:"C",unit,type:"contract",required:true}];
  const draft=await call(api,request);
  const {stamp}=await call(api,{id,action:"activate",expected:draft.stamp});
  return {...data,stamp};
}
const checkpoint=root=>{
  const dir=dirname(localRevisionSource(root).file);
  return join(dir,readdirSync(dir).find(name=>name.startsWith("continuation-")));
};

for(const mode of ["finish","progress","recover","declined"]) test("Р23. Клиент снимает только освобождённый таймер · "+mode,async t=>{
  const {createCoreClient}=await installedModule("application/core-client");
  const shared=mode==="progress";
  const units=shared?[stage,task("A")]:[stage,task("A"),task("B")];
  const {stamp,control,client,state,registry}=await activeFinish(t,{exclusivity:shared?"stage":"task",units});
  const options=client("worker");
  const calls=[],paused=[];
  let lost=false,idle=!shared;
  const api=createCoreClient({...options,stageIdle:()=>idle,state:{...state,commit:async(...args)=>{
    const result=await state.commit(...args);
    return lost?{status:"UNKNOWN",reasons:[{code:"OFFLINE"}]}:result;
  }},activity:step=>{calls.push(step.unit);return {working:true}},onPause:r=>paused.push(r)});
  t.after(()=>api.close());
  const step={id:stamp.id,unit:"A",expected:stamp};
  t.mock.timers.enable({apis:["setTimeout"]});
  const {lease}=await call(api,{...step,action:"claim"});
  let next={...step,expected:(await call(api,{...step,action:"begin"})).stamp};
  if(!shared) await call(api,{...next,unit:"B",action:"claim"});
  if(mode==="declined") {
    await call(api,{...next,action:"release"});
    await call(api,{...next,action:"claim"});
    const other=client("worker");
    mkdirSync(join(other.root,"src"),{recursive:true});
    writeFileSync(join(other.root,"src/A"),"bad");
    const cmd={...next,action:"begin"};
    const view=ready(await api.preview(cmd));
    const reply=await api.apply({...cmd,operationId:view.operationId,digest:view.digest,confirmation:view.confirmation});
    assert.equal(reply.cleanup?.released,true,JSON.stringify(reply.reasons));
  } else {
    if(shared) options.finishFacts.criteria.S=false;
    const finish={...next,action:"finish"};
    const {operationId,digest,confirmation}=ready(await api.preview(finish));
    lost=mode==="recover";
    const result=await api.apply({...finish,operationId,digest,confirmation});
    if(lost) {
      assert.equal(result.status,"UNKNOWN");
      lost=false;
      ready(await api.recover({expected:next.expected,operationId,digest}));
    } else ready(result);
    if(shared) {
      assert.equal(ready(await registry(options).read()).value.entries.length,1);
      idle=true;
      options.finishFacts.criteria.S=true;
      await call(api,{...next,unit:"S",action:"progress",expected:result.stamp});
    }
  }
  assert.equal(ready(await registry(options).read()).value.entries.some(e=>e.unit==="A"),false);
  control.now=lease.renewAt;
  t.mock.timers.tick(lease.renewAt-lease.issuedAt);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,shared?[]:["B"]);
  assert.deepEqual(paused,[]);
});

test("Р23. Настоящий CLI сохраняет точку до release, читает history и возвращает очередь",async t=>{
  const {root,stamp,id,unit,options,put,pkg}=await active(t);
  const cli=(action,input,mode)=>{
    const r=spawnSync(process.execPath,[bin,"core",action,...mode?[mode]:[],"--json"],{cwd:root,
      env:{...process.env,HOME:temp,XDG_CONFIG_HOME:temp,XDG_CACHE_HOME:temp,PLANSTAGE_SESSION:"1".repeat(64)},
      input:JSON.stringify(input),encoding:"utf8"});
    assert.ok(r.stdout,r.stderr);
    return JSON.parse(r.stdout);
  };
  const exec=(action,expected)=>{
    const req={id,unit,expected};
    const {operationId,digest,confirmation}=ready(cli(action,req,"--preview"));
    return cli(action,{...req,operationId,digest,confirmation},"--apply");
  };
  ready(exec("claim",stamp));
  const begin=ready(exec("begin",stamp));
  put("src/a","first change");
  const release=ready(exec("release",begin.stamp));
  assert.ok(release.queue);
  assert.notEqual(release.continuation.workspace.untracked,begin.attempt.baseline.untracked);
  const next=pkg.createCoreClient(options);
  t.after(()=>next.close());
  assert.deepEqual(ready(cli("history",{id})).continuation,release.continuation);
  assert.deepEqual(ready(await next.read({action:"history",id})).continuation,release.continuation);
  ready(exec("claim",begin.stamp));
  writeFileSync(checkpoint(root),"corrupt");
  assert.equal(exec("release",begin.stamp).reasons[0].code,"CHECKPOINT_UNAVAILABLE");
  assert.equal(ready(cli("registry",{id})).registry.entries.length,1);
});

test("П29 Р25. Сводка показывает последнюю точку, изменения, устаревшие и недоступные проверки",async t=>{
  const {pkg,id,unit,options,stamp,put,open,root}=await active(t,true);
  put("src/a","old");
  const runners={C:{version:"v1",files:["src/a"],run:()=>({passed:true,complete:true,observed:"OK",
    selected:1,executed:1,failed:0,skipped:0,performer:"alice",artifact:"check.log",limitations:"web"})}};
  // Срок обоих резервов не зависит от скорости Git и нагрузки на машину.
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const first=pkg.createCoreClient({...options,runners});
  t.after(()=>first.close());
  const step={id,unit,expected:stamp};
  await call(first,{...step,action:"claim"});
  const {stamp:expected}=await call(first,{...step,action:"begin"});
  const {observations}=await call(first,{id,expected,action:"verify"});
  const released=await call(first,{id,unit,expected,action:"release"});
  put("src/a","changed since checkpoint");
  const actor={id:"bob",session:"b",workspace:"one"};
  const extra={actor,runners,inspectAttempt};
  const second=open(extra);
  const read=async client=>ready(await client.read({action:"context",id,unit})).context;
  const before=await read(second);
  assert.equal(before.action,"claim");
  assert.equal(before.canEdit,false);
  assert.equal(before.continuation.status,"restricted");
  assert.equal(before.unit.criterion,"Works");
  const {lease}=await call(second,{id,unit,expected,action:"claim"});
  const view=await read(open({...extra,evidence:observations}));
  assert.equal(view.continuation.operationId,released.operationId);
  assert.ok(view.continuation.changed.includes("untracked"));
  assert.equal(view.stage.id,unit);
  assert.deepEqual(view.attempts[0].checks,[observations[0].integrity]);
  assert.ok(view.verify.gaps.some(r=>r.check==="C"&&r.code==="INPUT_CHANGED"),JSON.stringify(view.verify));
  assert.equal(view.verify.source,"available");
  assert.ok(view.details.some(r=>r.action==="checks"));
  assert.doesNotMatch(JSON.stringify(view),/changed since checkpoint/);
  assert.equal((await read(second)).verify.source,"not-requested");
  assert.equal((await read(open({...extra,evidence:[]}))).verify.source,"empty");
  const unavailable=await read(open({...extra,observe:({action})=>action==="checks"?{status:"UNKNOWN"}:{}}));
  assert.equal(unavailable.verify.source,"unavailable");
  assert.equal(unavailable.continuation.checks,undefined);
  assert.equal(unavailable.attempts[0].checks,undefined);
  const limited=await read(open({...extra,observe:()=>({permissions:{history:false}})}));
  assert.equal(limited.continuation.status,"restricted");
  assert.equal(limited.attempts,undefined);
  writeFileSync(checkpoint(root),"corrupt");
  t.mock.timers.tick(lease.expiresAt-Date.now()-1);
  const damaged=await read(second);
  assert.equal(damaged.continuation.status,"unavailable");
  assert.equal(damaged.continuation.reason,"CHECKPOINT_UNAVAILABLE");
  t.mock.timers.tick(1);
  const expired=await read(second);
  assert.equal(expired.action,"claim");
  assert.equal(expired.canEdit,false);
  assert.equal(expired.continuation.status,"restricted");
  assert.equal(expired.continuation.reason,"CLAIM_REQUIRED");
});

test("Р23. При неожиданной потере резерва сохраняется уведомление об остановке",async t=>{
  const {createCoreClient}=await installedModule("application/core-client");
  const {stamp,control,client,lease}=await activeFinish(t,{exclusivity:"task"});
  const options=client("worker");
  const {promise,resolve}=Promise.withResolvers();
  const api=createCoreClient({...options,activity:()=>({working:true}),onPause:resolve});
  t.after(()=>api.close());
  t.mock.timers.enable({apis:["setTimeout"]});
  const {lease:held}=await call(api,{id:stamp.id,unit:"T-01",expected:stamp,action:"claim"});
  await lease(options,stamp,"T-01",held);
  control.now=held.renewAt;
  t.mock.timers.tick(held.renewAt-held.issuedAt);
  const result=await promise;
  assert.equal(result.canEdit,false);
  assert.equal(result.reasons[0].code,"LEASE_REQUIRED");
});

test("Р23 П30. Идущая проверка удерживает свою выдачу и участвует в сверке после истечения",async t=>{
  const {createCoreClient}=await installedModule("application/core-client");
  const {stamp,control,client,registry}=await activeFinish(t,{exclusivity:"task",
    checks:[{id:"C",unit:"T-01",type:"contract",required:true}]});
  const running=Promise.withResolvers(),wait=Promise.withResolvers();
  t.after(()=>wait.resolve());
  const runners={C:{version:"1",run:async()=>{
    running.resolve();await wait.promise;
    return {passed:true,complete:true,observed:"OK",performer:"alice",artifact:"check.log",
      limitations:"web",selected:1,executed:1,failed:0,skipped:0};
  }}};
  const first=client("worker");
  const api=createCoreClient({...first,runners});
  const other=client("worker");
  other.actor={id:"bob",session:"bob",workspace:"worker"};
  const bob=createCoreClient({...other,runners});
  t.after(()=>{api.close();bob.close()});
  const input={id:stamp.id,expected:stamp,unit:"T-01"};
  const {lease}=await call(api,{...input,action:"claim"});
  let {stamp:expected}=await call(api,{...input,action:"begin"});
  const step={...input,expected};
  const release={...step,action:"release"};
  const before=ready(await api.preview(release));
  const cmd={id:stamp.id,expected,action:"verify"};
  const {operationId,digest}=ready(await api.preview(cmd));
  const request={...cmd,operationId,digest};
  const checking=api.apply(request);
  await running.promise;
  const blocked=await api.apply({...release,operationId:before.operationId,digest:before.digest});
  assert.equal(blocked.reasons[0]?.code,"WORK_IN_PROGRESS");
  assert.equal(ready(await registry(first).read()).value.entries[0].leaseId,lease.leaseId);
  const neighbor={...step,unit:"T-02"};
  await call(bob,{...neighbor,action:"claim"});
  expected=(await call(bob,{...neighbor,action:"begin"})).stamp;
  control.now=lease.expiresAt;
  await call(bob,{...step,expected,action:"claim"});
  const status=async()=>ready(await bob.read({action:"context",id:stamp.id,unit:"T-01"})).context;
  const resume={...step,expected,action:"begin"};
  for(const view of [await status(),ready(await bob.preview(resume)).context]) {
    assert.equal(view.resume.status,"UNKNOWN");
    assert.deepEqual(view.attempts[0].operations,[operationId]);
  }
  const attempt=ready(await bob.preview(resume));
  const denied=await bob.apply({...resume,operationId:attempt.operationId,digest:attempt.digest,confirmation:attempt.confirmation});
  assert.notEqual(denied.canEdit,true);
  assert.equal(denied.cleanup.released,true);
  wait.resolve();
  const result=ready(await checking);
  assert.deepEqual((await api.recover({expected:cmd.expected,operationId,digest})).observations,result.observations);
  await call(bob,{...step,expected,action:"claim"});
  const done=await status();
  assert.deepEqual(done.attempts[0].operations,[]);
  assert.deepEqual(done.attempts[0].checks,[result.observations[0].integrity]);
  assert.equal(done.resume.status,"READY");
  assert.equal((await call(bob,resume)).canEdit,true);
});

test("Р23 Р29. Отказ после резервирования verify до первого вызова допускает отмену намерения",async t=>{
  const {stamp,client,state}=await activeFinish(t,{exclusivity:"task",
    checks:[{id:"C",unit:"T-01",type:"contract",required:true}]});
  const {createPlanStageCore}=await installedModule("application/core");
  let reserved=false,calls=0;
  const options={...client("worker"),runners:{C:{version:"1",run(){calls++;throw Error("unexpected");}}}};
  const api=createPlanStageCore({...options,state:{...state,start:async(...args)=>{
    const response=await state.start(...args);
    if(args[0].verification && response.status==="READY") reserved=true;
    return response;
  }},observe:({action})=>{
    if(reserved && action==="verify") throw Error("offline");
    return {};
  }});
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  await call(api,{...step,action:"claim"});
  const {stamp:expected}=await call(api,{...step,action:"begin"});
  const input={id:stamp.id,action:"verify",expected};
  const {operationId,digest}=ready(await api.preview(input));
  const command={...input,operationId,digest};
  const lost=await api.apply(command);
  assert.equal(lost.reasons[0]?.code,"ACCESS_UNAVAILABLE");
  assert.equal(calls,0);
  const retry=createPlanStageCore(options);
  assert.equal((await retry.recover(lost.recovery)).reasons[0]?.code,"CHECK_NOT_STARTED");
  assert.equal((await retry.apply(command)).reasons[0]?.code,"CHECK_NOT_STARTED");
  await call(retry,{...step,action:"release",expected});
  assert.equal(calls,0);
});

test("Р23 Р29. После тайм-аута verify преемник сверяет ключ и отсутствие эффекта до begin",async t=>{
  const {stamp,client,control}=await activeFinish(t,{exclusivity:"task",
    checks:[{id:"C",unit:"T-01",type:"contract",required:true}]});
  const {createPlanStageCore}=await installedModule("application/core");
  let calls=0,proof;
  const runners={C:{version:"1",run(){calls++;throw Error("timeout");}}};
  const api=createPlanStageCore({...client("worker"),runners});
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  const {lease}=await call(api,{...step,action:"claim"});
  const {stamp:expected}=await call(api,{...step,action:"begin"});
  const input={id:stamp.id,action:"verify",expected};
  const {operationId,digest}=ready(await api.preview(input));
  const command={...input,operationId,digest};
  const lost=await api.apply(command);
  assert.equal(lost.status,"UNKNOWN");
  assert.equal((await api.preview({...step,expected,action:"release"})).reasons[0]?.code,"WORK_IN_PROGRESS");
  control.now=lease.expiresAt;
  const bob=createPlanStageCore({...client("worker"),actor:{id:"bob",session:"b",workspace:"worker"},runners,
    resolveOutcome:(id,phase)=>id===operationId && phase==="verify"?proof:undefined});
  const work={...step,expected};
  await call(bob,{...work,action:"claim"});
  const context=ready(await bob.read({action:"context",id:stamp.id,unit:step.unit})).context;
  assert.equal(context.resume.status,"UNKNOWN");
  const [key]=context.attempts[0].recoveries;
  assert.deepEqual(key,{expected,operationId,digest});
  const resume={...work,action:"begin"};
  const limited=createPlanStageCore({...client("worker"),actor:{id:"bob",session:"b",workspace:"worker"},runners,
    observe:()=>({permissions:{checks:false,history:false,recover:false}})});
  const summary=ready(await limited.read({action:"context",id:stamp.id,unit:step.unit}));
  assert.equal(summary.context.recoveries,undefined);
  assert.equal(summary.context.attempts,undefined);
  const restricted=ready(await limited.preview(resume));
  for(const view of [restricted,restricted.confirmation]) {
    assert.equal(view.context.recoveries,undefined);
    assert.equal(view.context.attempts[0]?.recoveries,undefined);
    assert.equal(JSON.stringify(view).includes(digest),false);
  }
  const preview=ready(await bob.preview(resume));
  const denied=await bob.apply({...resume,operationId:preview.operationId,digest:preview.digest,confirmation:preview.confirmation});
  assert.notEqual(denied.canEdit,true);
  assert.equal(denied.cleanup.released,true);
  assert.equal((await bob.recover(key)).status,"UNKNOWN");
  proof={...key,status:"BLOCKED",absent:true,final:true,sha256:"f".repeat(64),digest:"e".repeat(64)};
  assert.equal((await bob.recover(key)).reasons[0]?.code,"OPERATION_CONFLICT");
  proof.digest=digest;
  const result=await bob.recover(key);
  assert.equal(result.reasons[0]?.code,"CHECK_NOT_STARTED");
  assert.equal(result.observations,undefined);
  await call(bob,{...work,action:"claim"});
  assert.equal((await call(bob,resume)).canEdit,true);
  assert.equal((await api.apply(command)).reasons[0]?.code,"CHECK_NOT_STARTED");
  assert.equal(calls,1);
});

test("Р29. После отказа при записи отчёта сверка verify не выдаёт успех и не запускает проверку снова",async t=>{
  const {stamp,client}=await activeFinish(t,{exclusivity:"task",
    checks:[{id:"C",unit:"T-01",type:"contract",required:true,fresh:true}]});
  const {createPlanStageCore}=await installedModule("application/core");
  let calls=0;
  const options={...client("worker"),runners:{C:{version:"1",run(){
    calls++;
    return {passed:true,complete:true,observed:"OK",performer:"alice",artifact:"check.log",
      limitations:"web",selected:1,executed:1,failed:0,skipped:0};
  }}}};
  const api=createPlanStageCore({...options,observe:({action})=>{
    if(calls && action==="verify") throw Error("offline");
    return {};
  }});
  const step={id:stamp.id,unit:"T-01",expected:stamp};
  await call(api,{...step,action:"claim"});
  const {stamp:expected}=await call(api,{...step,action:"begin"});
  const input={id:stamp.id,action:"verify",expected};
  const {operationId,digest}=ready(await api.preview(input));
  const command={...input,operationId,digest};
  const lost=await api.apply(command);
  assert.equal(lost.status,"UNKNOWN");
  assert.equal(calls,1);
  assert.equal((await api.recover(lost.recovery)).status,"UNKNOWN");
  assert.equal((await api.preview({...step,expected,action:"release"})).reasons[0]?.code,"WORK_IN_PROGRESS");
  const retry=createPlanStageCore({...options,resolveOutcome:()=>({...lost.recovery,
    status:"READY",final:true,absent:false,sha256:"f".repeat(64)})});
  const result=await retry.recover(lost.recovery);
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.reasons[0]?.code,"CHECK_REVIEW_REQUIRED");
  assert.deepEqual(result.observations,[]);
  assert.equal((await retry.apply(command)).reasons[0]?.code,"CHECK_REVIEW_REQUIRED");
  assert.equal(calls,1);
  await call(retry,{...step,expected,action:"release"});
});

test("Р29 Р26. Проверка до begin защищает исходные пути после revise и в другом плане",async t=>{
  const {id,unit,open,request,path,root,put}=await catalog(t,{coordination:{registry:"local",exclusivity:"files"}});
  const sibling={...request.graph.units[0],id:"T-02",paths:["src/a/item"]};
  request.graph.units.push(sibling);
  request.graph.checks=[{id:"C",unit,type:"contract",required:true}];
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n- [ ] 1.2 T-02 UI\n");
  const other="change-ui";
  const dir="openspec/changes/"+other+"/";
  for(const name of [".openspec.yaml","proposal.md","design.md"])
    put(dir+name,readFileSync(join(root,path+name)));
  put(dir+"tasks.md","## 1. Экран\n- [ ] 1.1 UI Форма\n- [ ] 1.2 CSS Стили\n");
  const api=open({runners:{C:{version:"1",run(){throw Error("timeout");}}}});
  const activate=async input=>{
    const draft=await call(api,input);
    return (await call(api,{action:"activate",id:input.id,expected:draft.stamp})).stamp;
  };
  const expected=await activate(request);
  const remote=await activate({action:"attach",id:other,graph:{noDeltaReason:"Internal",
    units:[{...sibling,id:"UI",paths:["src/a"]},{...sibling,id:"CSS",paths:["src/b"]}]}});
  const input={id,action:"verify",expected};
  const {operationId,digest}=ready(await api.preview(input));
  const pending=await api.apply({...input,operationId,digest});
  assert.deepEqual(pending.pendingChecks,["C"]);
  const actor={id:"bob",session:"b",workspace:"one"};
  const bob=open({actor});
  const inspect=async(expected,unit)=>{
    const step={id:expected.id,expected,unit};
    await call(bob,{...step,action:"claim"});
    const context=ready(await bob.read({action:"context",id:step.id,unit})).context;
    assert.equal(context.resume.status,"UNKNOWN");
    assert.deepEqual(context.recoveries,[pending.recovery]);
    if(step.id===other) {
      const limited=open({actor,observe:q=>q.id===id?{permissions:{history:false,checks:false}}:{}});
      const hidden=ready(await limited.read({action:"context",id:step.id,unit})).context;
      assert.equal(hidden.resume.status,"UNKNOWN");
      assert.equal(hidden.recoveries,undefined);
    }
    const resume={...step,action:"begin"};
    const view=ready(await bob.preview(resume));
    const denied=await bob.apply({...resume,digest:view.digest,operationId:view.operationId,confirmation:view.confirmation});
    assert.notEqual(denied.canEdit,true);
    assert.equal(denied.cleanup.released,true);
  };
  await inspect(expected,sibling.id);
  const graph=structuredClone(request.graph);
  graph.units[0].paths=["src/moved"];
  const revised=await call(api,{id,action:"revise",expected,graph});
  await inspect(revised.stamp,sibling.id);
  await inspect(remote,"UI");
  const independent={id:other,unit:"CSS",expected:remote};
  await call(bob,{...independent,action:"claim"});
  assert.equal((await call(bob,{...independent,action:"begin"})).canEdit,true);
  const retry=open({actor,resolveOutcome:()=>({...pending.recovery,
    final:true,status:"BLOCKED",absent:true,sha256:"c".repeat(64)})});
  assert.equal((await retry.recover(pending.recovery)).reasons[0]?.code,"CHECK_NOT_STARTED");
  const done={id,expected:revised.stamp,unit:sibling.id};
  await call(bob,{...done,action:"claim"});
  assert.equal((await call(bob,{...done,action:"begin"})).canEdit,true);
});
