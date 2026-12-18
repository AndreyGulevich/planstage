import test from "node:test";
import assert from "node:assert/strict";
import {cpSync,existsSync,readFileSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {activeFinish,ready,stage,task} from "../helpers/core-finish.mjs";
import {timer,obsolete,title,block,external} from "../helpers/core-archive.mjs";

const {digest}=await installedModule("kernel/hash");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const {prepareChange,applyChange}=await installedModule("application/core-create");
const {prepareFinish,applyFinish,nextWork}=await installedModule("application/core-actions");
const {runOpenSpec}=await installedModule("application/core-openspec");
const {reconcile}=await installedModule("application/core");
const {previewClosure,advanceClosure,withdrawClosure,previewCancellation,applyCancellation,
  previewCancelledArchive,advanceCancelledArchive}=await installedModule("kernel/closure");
const {bindWaitLink,waitKey,waitSubject}=await installedModule("kernel/decision/links");

const reason="Conflict in main";
const A="a".repeat(40),B="b".repeat(40);
const status=(reply,want)=>assert.equal(reply.status,want,JSON.stringify(reply.reasons??reply.status));
const ok=value=>({status:"READY",value});
const cancel=(o,expected,extra={})=>previewCancellation(o,{expected,action:"cancel",reason,...extra});
const finish=async(o,expected)=>ready(await applyFinish(o,ready(await prepareFinish(o,{expected,unit:"T"})))).stamp;
async function example(t,plain=false) {
  const f=await activeFinish(t,{plain,units:[stage,task("T")]});
  const o=f.client("first");
  const expected=await finish(o,f.stamp);
  const control={calls:0};
  const publication={
    authorize:()=>true,assess:()=>({result:digest("test")}),
    publish:()=>{control.calls++;return ok({reference:"mr"});},
    observe:(origin)=>ok({origin,integrated:false,reference:"mr",base:A,target:"main"}),
    stop:origin=>ok({origin,target:"main",base:A,head:B,reference:"mr",reason,sha256:digest("proof"),
      stopped:{processes:true,jobs:true,queues:false,requests:true},absent:true,history:true,...control.patch})
  };
  const configure=client=>{
    if(!plain) client.projectBinding.branch="main";
    client.publication=publication;
    client.outcomeFacts={targetHeads:{main:A}};
    return client;
  };
  configure(o);
  return {...f,o,expected,other:plain?o:configure(f.clone("second")),control};
}

test("R30 P37 N15 отклонённый MR, позднее слияние, отзыв преемником и новый просмотр",async t=>{
  const {o,other,expected,state,control}=await example(t);
  const {request,bundle}=ready(await previewClosure(o,expected));
  status(await advanceClosure(request,bundle,o),"UNKNOWN");
  const revision={id:expected.id,action:"revise",reason,graph:{units:[stage,task("T",{criterion:"New requirement"})]}};
  const refused=await prepareRevision(other,{...revision,expected});
  assert.equal(refused.status,"UNKNOWN",JSON.stringify(refused.reasons));
  assert.equal(refused.reasons[0].code,"RECOVERY_REQUIRED");
  const withdraw=await withdrawClosure(request,other);
  assert.equal(withdraw.status,"UNKNOWN");
  assert.notEqual((await cancel(other,expected)).status,"READY");
  const stopped={processes:true,jobs:true,queues:true,requests:true};
  control.patch={stopped,absent:false};
  status(await withdrawClosure(request,other),"UNKNOWN");
  control.patch={stopped,target:"wrong"};
  status(await withdrawClosure(request,other),"BLOCKED");
  control.patch={stopped};
  const path=join(other.root,"openspec/changes/catalog/tasks.md");
  const bytes=readFileSync(path);
  writeFileSync(path,"manual");
  status(await withdrawClosure(request,other),"BLOCKED");
  assert.equal(readFileSync(path,"utf8"),"manual");
  writeFileSync(path,bytes);
  const progress=ready(await state.operation(request)).closure;
  const result=await withdrawClosure(request,other);
  status(result,"BLOCKED");
  assert.equal(result.reasons[0].code,"CLOSURE_WITHDRAWN");
  assert.equal(result.stamp.stateVersion,expected.stateVersion+1);
  assert.equal(result.stamp.generation,expected.generation);
  assert.equal(ready(await state.inspect(expected)).events.at(-1).reason,reason);
  assert.deepEqual(ready(await state.snapshot(progress.prepared)).choice.bundle,bundle);
  assert.equal(ready(await state.closureReceipt(expected)),null);
  const late=await state.progressClosure(request,progress,{stage:"published",publication:{reference:"mr"}},()=>ok(true));
  status(late,"BLOCKED");
  for(const client of [o,other]) assert.deepEqual(await advanceClosure(request,undefined,client),result);
  assert.deepEqual(await withdrawClosure(request,o),result);
  assert.equal(ready(await reconcile(request,other)).reasons[0].code,"CLOSURE_WITHDRAWN");
  const fresh=ready(await previewClosure(o,result.stamp));
  assert.notEqual(fresh.request.operationId,request.operationId);
  const stale=await previewClosure(other,expected,fresh.request.operationId);
  status(stale,"BLOCKED");
  assert.equal(stale.reasons[0].code,"STALE_REVISION");
  assert.notEqual((await advanceClosure({...fresh.request,operationId:request.operationId},fresh.bundle,o)).status,"READY");
  assert.equal(control.calls,1);
  const proposal=ready(await prepareRevision(other,{...revision,expected:result.stamp}));
  assert.match(proposal.diff[0].after,/New requirement/);
});

test("P21 P38 отмена раньше закрытия, обязательный архив с открытыми задачами и резерв",async t=>{
  const {o,other,expected,state,control}=await example(t);
  const {request,bundle}=ready(await previewClosure(o,expected));
  other.actor.id="bob";
  const result=await applyCancellation(ready(await cancel(other,expected)),other);
  status(result,"READY");
  status(await advanceClosure(request,bundle,o),"BLOCKED");
  assert.equal(control.calls,0);
  assert.equal(ready(await state.inspect(expected)).status,"cancelled");
  const f=await activeFinish(t,{plain:true,exclusivity:"task"});
  const client=f.client("first");
  const held=await f.lease(client,f.stamp);
  status(await cancel(client,f.stamp),"BLOCKED");
  await f.lease(client,f.stamp,"T-01",held);
  const stopped=await applyCancellation(ready(await cancel(client,f.stamp)),client);
  status(stopped,"READY");
  status(await nextWork(client,{expected:stopped.stamp}),"BLOCKED");
  const result2=await previewCancelledArchive(client,stopped.stamp);
  assert.ok(result2.reasons.some(r=>r.code==="ARCHIVE_OPEN_TASK"));
  assert.ok(existsSync(f.changeDir));
});

test("P36 отмена с дельтами, отдельное подтверждение --skip-specs, повторное имя и зависимость",async t=>{
  const {o,store,request}=await external(t);
  const {id}=request;
  o.archiveFacts={required:false};
  const p=ready(await prepareRevision(o,request));
  const {stamp}=ready(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}));
  const cmd=ready(await cancel(o,stamp));
  const result=await applyCancellation(cmd,o);
  status(result,"READY");
  assert.deepEqual(await applyCancellation(cmd,o),result);
  assert.ok(existsSync(join(store,"openspec/changes",id)));
  o.publication={authorize:()=>true};
  const {request:key,bundle}=ready(await previewCancelledArchive(o,result.stamp));
  assert.equal(bundle.skipSpecs,true);
  assert.equal(bundle.skips.T,reason);
  assert.equal(bundle.archived.some(row=>!row.valid),true);
  status(await advanceCancelledArchive(key,{...bundle,skipSpecs:false},o),"BLOCKED");
  const archived=await advanceCancelledArchive(key,bundle,o);
  status(archived,"READY");
  assert.equal(archived.receipt,undefined);
  assert.deepEqual(await advanceCancelledArchive(key,undefined,o),archived);
  const current=ready(await o.state.inspect(stamp));
  assert.equal(current.status,"cancelled");
  assert.equal(current.events.at(-2).reason,reason);
  assert.equal(ready(await o.state.closureReceipt(stamp)),null);
  assert.match(readFileSync(join(store,bundle.archive,"tasks.md"),"utf8"),/\[ \]/);
  for(const file of [timer,obsolete]) assert.equal(readFileSync(join(store,file),"utf8"),title+block);
  const from={...stamp,id:"second"},to={...stamp,status:current.status};
  const plans=new Map([from,to].map(p=>[waitKey(p),p]));
  status(bindWaitLink({from:waitSubject(from),to:waitSubject(to),source:"common",condition:"done"},plans),"BLOCKED");
  const create={id,action:"create"};
  assert.equal((await prepareChange(o,create)).reasons[0].code,"ARCHIVE_TARGET_EXISTS");
  const tomorrow=new Date();
  tomorrow.setDate(tomorrow.getDate()+1);
  o.now=()=>tomorrow;
  const view=ready(await prepareChange(o,create));
  const next=ready(await applyChange(o,{...create,operationId:view.operationId,digest:view.digest}));
  assert.equal(next.stamp.generation,stamp.generation+1);
  assert.deepEqual(await advanceCancelledArchive(key,undefined,o),archived);
  assert.equal(ready(await o.state.inspect(next.stamp)).status,"draft");
});

test("P33 прямой OpenSpec archive требует сверки, протокола нет",async t=>{
  const {o,expected,state,root}=await example(t,true);
  const home=join(root,"home");
  mkdirSync(home);
  const {archive}=ready(await runOpenSpec(root,["archive",expected.id,"--skip-specs","--yes","--json"],expected.id,home));
  const result=await previewClosure(o,expected);
  assert.equal(result.reasons[0].code,"DIRECT_ARCHIVE");
  assert.ok(result.reasons[0].message.includes(archive.archivedAs));
  assert.equal(ready(await state.closureReceipt(expected)),null);
  assert.equal(ready(await state.inspect(expected)).status,"active");
  rmSync(archive.path,{recursive:true});
  status(await previewClosure(o,expected),"UNKNOWN");
});

test("P36 замена связана с поколением, отказ OpenSpec и потеря ответа после переноса",async t=>{
  const {o,state,root,expected,changeDir}=await example(t,true);
  const input={id:"new-shop",action:"create"};
  const preview=ready(await prepareChange(o,input));
  const next=ready(await applyChange(o,{...input,operationId:preview.operationId,digest:preview.digest}));
  const replace=id=>cancel(o,expected,{action:"supersede",replacement:id});
  status(await replace(expected.id),"BLOCKED");
  const cmd=ready(await replace(input.id));
  const stopped=await applyCancellation(cmd,o);
  status(stopped,"READY");
  const event=ready(await state.inspect(expected)).events.at(-1);
  assert.equal(event.replacement.id,input.id);
  assert.equal(event.replacement.generation,next.stamp.generation);
  const dir=join(root,"openspec/changes/archive");
  mkdirSync(dir,{recursive:true});
  const lock=join(dir,".openspec-archive.lock");
  writeFileSync(lock,"busy");
  const refused=await previewCancelledArchive(o,stopped.stamp);
  assert.equal(refused.reasons[0].code,"ARCHIVE_TARGET_EXISTS");
  assert.ok(existsSync(changeDir));
  rmSync(lock);
  const {request,bundle}=ready(await previewCancelledArchive(o,stopped.stamp));
  const progress=state.progressClosure;
  state.progressClosure=(key,old,update,verify,write)=>progress(key,old,update,verify,
    write&&(()=>{write();throw Error("interrupt");}));
  status(await advanceCancelledArchive(request,bundle,o),"UNKNOWN");
  state.progressClosure=progress;
  assert.equal(existsSync(changeDir),false);
  const result=ready(await reconcile(request,o));
  assert.equal(result.receipt,undefined);
  assert.equal(ready(await state.inspect(expected)).status,"superseded");
  assert.equal(ready(await state.inspect(next.stamp)).status,"draft");
});

test("R30 P37 до отправки и после условного отзыва теряется ответ, старая запись запрещена",async t=>{
  const {o,state,expected,other,control}=await example(t);
  const {request,bundle}=ready(await previewClosure(o,expected));
  const start=state.start;
  state.start=async(...args)=>{ready(await start(...args));throw Error("lost");};
  status(await advanceClosure(request,bundle,o),"UNKNOWN");
  state.start=start;
  assert.equal(control.calls,0);
  assert.equal(ready(await state.operation(request)).closure,undefined);
  control.patch={stopped:{processes:true,jobs:true,queues:true,requests:true}};
  const withdraw=state.withdraw;
  state.withdraw=async(...args)=>{ready(await withdraw(...args));throw Error("lost");};
  status(await withdrawClosure(request,other),"UNKNOWN");
  state.withdraw=withdraw;
  const replay=await advanceClosure(request,bundle,o);
  assert.equal(replay.reasons[0].code,"CLOSURE_WITHDRAWN");
  assert.deepEqual(await withdrawClosure(request,other),replay);
  assert.equal(control.calls,0);
});

test("P36 общая ветка требует подтверждения неизменности всех действующих правил",async t=>{
  const {o,control,expected,state}=await example(t);
  const stopped=await applyCancellation(ready(await cancel(o,expected)),o);
  const {request,bundle}=ready(await previewCancelledArchive(o,stopped.stamp));
  const {publicationEffects}=await installedModule("kernel/clients");
  let unchangedSpecs;
  o.publication.observe=origin=>ok({origin,integrated:true,reference:"mr",base:A,merge:B,head:B,target:"main",
    complete:true,diffVerified:true,reviewed:true,activeAbsent:true,unchangedSpecs,effects:publicationEffects(bundle)});
  const run=()=>advanceCancelledArchive(request,bundle,o);
  status(await run(),"UNKNOWN");
  unchangedSpecs=digest("wrong");
  status(await run(),"BLOCKED");
  unchangedSpecs=bundle.cancellation.specs;
  status(await run(),"READY");
  assert.equal(ready(await state.inspect(expected)).status,"cancelled");
  assert.equal(control.calls,1);
});

test("P37 R30 потеря ответа после локального переноса продолжает закрытие вместо отзыва",async t=>{
  const {o,state,expected}=await example(t,true);
  const {request,bundle}=ready(await previewClosure(o,expected));
  const progress=state.progressClosure;
  state.progressClosure=(key,old,update,verify,write)=>progress(key,old,update,verify,
    write&&(()=>{write();throw Error("interrupt");}));
  status(await advanceClosure(request,bundle,o),"UNKNOWN");
  state.progressClosure=progress;
  o.publication.stop=()=>{throw Error("cannot withdraw");};
  const result=await withdrawClosure(request,o);
  status(result,"READY");
  assert.ok(result.receipt);
  assert.equal(ready(await state.inspect(expected)).status,"completed");
});

test("R30 запрет остановки публикации и потеря прав после подтверждения",async t=>{
  const {o,state,expected,control}=await example(t);
  const {request,bundle}=ready(await previewClosure(o,expected));
  status(await advanceClosure(request,bundle,o),"UNKNOWN");
  control.patch={stopped:{processes:true,jobs:true,queues:true,requests:true}};
  const stop=o.publication.stop;
  let calls=0;
  o.publication.stop=origin=>{calls++;return stop(origin);};
  o.publication.authorize=()=>false;
  status(await withdrawClosure(request,o),"BLOCKED");
  assert.equal(calls,0);
  o.publication.authorize=()=>true;
  o.publication.stop=origin=>{o.actor.revoked=true;return stop(origin);};
  status(await withdrawClosure(request,o),"BLOCKED");
  assert.equal(ready(await state.inspect(expected)).pending.length,1);
});

test("P36 отмена поставщика после активации зависимого плана запрещает начало по прежнему подтверждению",async t=>{
  const {client,state,root,stamp,changeDir}=await activeFinish(t,{plain:true,units:[stage,task("T")]});
  const o=client("first");
  const expected=await finish(o,stamp);
  const event=ready(await state.inspect(expected)).events.find(e=>e.type==="activate");
  const {choice}=ready(await state.snapshot(event.snapshot));
  const graph=choice.effective.graph;
  const id="consumer",dir=join(root,"openspec/changes",id);
  cpSync(changeDir,dir,{recursive:true});
  rmSync(join(dir,"stages.yaml"));
  writeFileSync(join(dir,"tasks.md"),"## 1. Consumer\n- [ ] 1.1 T consumer\n");
  const input={id,action:"attach",graph:{units:[stage,task("T")],noDeltaReason:"Internal change"}};
  const attach=ready(await prepareChange(o,input));
  const draft=ready(await applyChange(o,{...input,operationId:attach.operationId,digest:attach.digest}));
  const request={id,action:"activate",expected:draft.stamp};
  const supplier={...graph,...expected,status:"active"};
  o.revisionFacts.workspacePlans=[supplier];
  o.revisionFacts.links=[{from:waitSubject(draft.stamp,task("T")),to:waitSubject(expected,task("T")),
    type:"depends-on",condition:"done",source:"registry"}];
  const view=ready(await prepareRevision(o,request));
  const consumer=ready(await applyRevision(o,{...request,operationId:view.operationId,digest:view.digest}));
  o.workFacts={satisfies:()=>true};
  const begin=()=>nextWork(o,{expected:consumer.stamp,unit:"T"});
  ready(await begin());
  status(await applyCancellation(ready(await cancel(o,expected)),o),"READY");
  status(await begin(),"BLOCKED");
});

test("IV-5 P37 R30 отзыв после пропавшего ответа start на следующие сутки сверяет исходный путь",async t=>{
  const {o,state,expected,root}=await example(t,true);
  const {request,bundle}=ready(await previewClosure(o,expected));
  const start=state.start;
  state.start=async(...args)=>{ready(await start(...args));throw Error("lost");};
  status(await advanceClosure(request,bundle,o),"UNKNOWN");
  state.start=start;
  const tomorrow=new Date();
  tomorrow.setDate(tomorrow.getDate()+1);
  o.now=()=>tomorrow;
  o.publication.stop=origin=>ok({origin,reason,sha256:digest("proof"),history:true,absent:true,
    stopped:{processes:true,jobs:true,queues:true,requests:true}});
  const target=join(root,bundle.archive);
  mkdirSync(target,{recursive:true});
  status(await withdrawClosure(request,o),"BLOCKED");
  assert.equal(ready(await state.inspect(expected)).pending.length,1);
  rmSync(target,{recursive:true});
  const withdrawn=await withdrawClosure(request,o);
  assert.equal(withdrawn.reasons[0].code,"CLOSURE_WITHDRAWN");
  assert.deepEqual(await advanceClosure(request,bundle,o),withdrawn);
  assert.equal(ready(await state.inspect(expected)).pending.length,0);
});

test("IV-6 P38 ручные отметки без finish после отмены не разрешают перенос",async t=>{
  const f=await activeFinish(t,{plain:true});
  const o=f.client("first");
  const stopped=await applyCancellation(ready(await cancel(o,f.stamp)),o);
  status(stopped,"READY");
  const preview=()=>previewCancelledArchive(o,stopped.stamp);
  assert.ok((await preview()).reasons.some(r=>r.code==="ARCHIVE_OPEN_TASK"));
  const edited=f.original.replaceAll("[ ]","[x]");
  f.put("tasks.md",edited);
  const result=await preview();
  status(result,"BLOCKED");
  assert.equal(result.reasons[0].code,"TASK_CHANGED");
  assert.equal(f.read(o).toString(),edited);
  assert.equal(ready(await f.state.inspect(f.stamp)).status,"cancelled");
});
