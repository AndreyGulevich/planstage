import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdirSync,writeFileSync,symlinkSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin} from "../helpers/packed.mjs";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const {createStateClient,coreEvent}=await installedModule("kernel/revisions");
const {createRegistryClient}=await installedModule("kernel/clients");
const {localRevisionSource}=await installedModule("kernel/store");
const {digest,sha256}=await installedModule("kernel/hash");
const {policyProof}=await installedModule("kernel/project");
const {resolveSettings}=await installedModule("kernel/settings");
const {prepareChange,applyChange}=await installedModule("application/core-create");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const ready=r=>{ assert.equal(r.status,"READY",JSON.stringify(r.reasons)); return r.value; };
const fail=(r,status="BLOCKED",code)=>{
  assert.equal(r.status,status,JSON.stringify(r));
  if(code) assert.equal(r.reasons[0].code,code);
};
const key={project:"shop",store:"main"};
const identity=session=>({actor:"alice",workspace:"copy-"+session,session});
const config=coordination=>({version:4,project:key.project,...(coordination&&{coordination})});
const hash=c=>policyProof({projectBinding:{}},config(c));
const local={registry:"local"}, shared={registry:"shared"};
const stage={id:"S",kind:"stage",criterion:"Shop works"};
const task=(id,path,parent="S")=>({id,kind:"task",criterion:"Works",parent,...(path&&{paths:[path]})});
const units=[stage,task("A","src/api"),task("B","src/ui")];
const request=(expected,operationId,extra)=>({expected,operationId,digest:digest(operationId),...extra});
const commit=(state,expected,operationId,type,details,extra)=>{
  const req=request(expected,operationId,extra);
  return state.commit(req,[coreEvent(req,type,"alice",details)]);
};
const command=async(registry,expected,unit,session,operationId,action="claim",lease)=>({
  expected,unit,session,operationId,action,registryVersion:ready(await registry.read()).version,
  leaseGeneration:lease?.leaseGeneration??0,...(lease&&{leaseId:lease.leaseId})
});
const issue=async(registry,...args)=>registry.transition(await command(registry,...args));
const change=async(state,operationId,coordination)=>({
  version:ready(await state.project()).version,operationId,policyHash:hash(coordination),...(coordination&&{coordination})
});
function fixture(t,initial,common=true) {
  const f=temporaryProject(t);
  const control={now:1_000_000};
  const authority=temporaryProject(t).root;
  const base=localRevisionSource(authority);
  const source=common?{...base,time:()=>control.now,
    compareAndSwapTimed(expected,prepare){
      if(control.offline) throw Error("offline");
      const saved=base.compareAndSwapTimed(expected,()=>prepare(control.now));
      if(control.drop && saved) throw Error("response lost");
      return saved;
    }}:undefined;
  const options={...key,root:f.root,source,coordination:initial,policyHash:hash(initial)};
  function client(session,c=initial,extra={}) {
    const state=createStateClient({...options,coordination:c,policyHash:hash(c),...extra});
    return {state,registry:createRegistryClient(state,identity(session))};
  }
  async function active(state,id="catalog",rows=units,operationId="attach") {
    const expected=ready(await state.lookup({...key,id}));
    const effective=ready(resolveSettings(config(initial),undefined,{units:rows}));
    const snapshot=ready(await state.saveSnapshot({before:{},after:{},choice:{effective}}));
    const reg=request(expected,operationId,{intent:digest(rows),snapshot,before:[],after:[]});
    const stamp=ready(await state.register(reg));
    const draft=ready(await commit(state,stamp,operationId,"prepare",{snapshot}));
    return ready(await commit(state,draft,"activate","activate",{snapshot}));
  }
  return {...f,client,active,control,options,source,authority};
}

test("R04 R08 R20 R21 R22 R23 один слот, точная граница, продление и новый захват",async t=>{
  const {client,active,control}=fixture(t,{...shared,limit:1});
  const a=client("a"),b=client("b");
  const x=await active(a.state),y=await active(b.state,"second");
  const first=await command(a.registry,x,"A","a","claim");
  const second=await command(b.registry,y,"A","b","claim");
  const grants=(await Promise.all([a.registry.transition(first),b.registry.transition(second)])).filter(r=>r.status==="READY");
  assert.equal(grants.length,1);
  const lease=ready(grants[0]);
  assert.equal(lease.expiresAt,control.now+1800000);
  assert.equal(lease.renewAt,control.now+600000);
  assert.deepEqual(ready(await a.registry.transition(first)),lease);
  fail(await a.registry.transition({...first,unit:"B"}));
  fail(await issue(b.registry,x,"A","b","wrong","release",lease));
  fail(await issue(b.registry,y,"A","b","limit"),"BLOCKED","SLOT_LIMIT");
  control.now=lease.expiresAt-1;
  fail(await issue(b.registry,x,"A","b","early"));
  const renew=await command(a.registry,x,"A","a","renew","renew",lease);
  const claim=await command(b.registry,x,"A","b","later");
  control.now=lease.expiresAt;
  const [late,accepted]=await Promise.all([a.registry.transition(renew),b.registry.transition(claim)]);
  fail(late);
  const next=ready(accepted);
  assert.ok(next.leaseGeneration>lease.leaseGeneration);
  assert.deepEqual(ready(await a.registry.transition(first)),lease);
  fail(await issue(a.registry,x,"A","a","late","release",lease));
  assert.deepEqual(ready(await b.registry.read()).entries,[next]);
  assert.deepEqual(ready(await a.state.read(x)),x);
});

test("R08 R21 два процесса в рабочих деревьях одновременно запрашивают последнее место",async t=>{
  const {client,active,options,git,root,env}=fixture(t,{...local,limit:1},false);
  const a=client("a");
  const plans=[await active(a.state),await active(a.state,"second")];
  const second=join(root,"other");
  git("worktree","add","--quiet","--detach",second);
  const kernel=pathToFileURL(join(bin,"../../dist/kernel/")).href;
  const code=`
    import {createStateClient} from "${kernel}revisions.mjs";
    import {createRegistryClient} from "${kernel}clients.mjs";
    const [opts,identity,cmd]=JSON.parse(process.argv[1]);
    const client=createRegistryClient(createStateClient(opts),identity);
    process.once("message",async()=>process.send(await client.transition(cmd)));
    process.send("ready");
  `;
  let count=0;
  const gate=Promise.withResolvers();
  const results=await Promise.all(plans.map(async(expected,i)=>{
    const session=i?"b":"a";
    const cmd=await command(a.registry,expected,"A",session,"claim");
    const input=JSON.stringify([{...options,root:i?second:root},identity(session),cmd]);
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,["--input-type=module","-e",code,input],{cwd:root,env,stdio:["ignore","ignore","inherit","ipc"]});
      child.on("error",reject).on("exit",()=>reject(Error("child exited"))).on("message",value=>{
        if(value!=="ready") return resolve(value);
        if(++count===2) gate.resolve();
        gate.promise.then(()=>child.send("go"));
      });
    });
  }));
  assert.equal(results.filter(r=>r.status==="READY").length,1);
  assert.equal(ready(await a.registry.read()).entries.length,1);
});

test("N07 два плана оспаривают один путь при files, план не снимает защиту",async t=>{
  const coordination={...shared,exclusivity:"files"};
  const {client,active}=fixture(t,coordination);
  const clients=[client("a"),client("b")];
  const stamps=[await active(clients[0].state),await active(clients[1].state,"second")];
  const requests=await Promise.all(clients.map(({registry},i)=>command(registry,stamps[i],"A",i?"b":"a","claim")));
  const results=await Promise.all(clients.map(({registry},i)=>registry.transition(requests[i])));
  assert.equal(results.filter(r=>r.status==="READY").length,1);
  const loser=results.findIndex(r=>r.status!=="READY");
  const {state,registry}=clients[loser],stamp=stamps[loser];
  const event=ready(await state.inspect(stamp)).events.at(-1);
  const {effective}=ready(await state.snapshot(event.snapshot)).choice;
  for(const patch of [{coordination:null},{settings:{coordination:{exclusivity:"task"}}}]) {
    const rejected=resolveSettings(config(coordination),effective.graph,patch);
    fail(rejected,"BLOCKED","INVALID_SETTINGS");
    assert.match(rejected.reasons[0].message,/coordination/);
  }
  fail(await issue(registry,stamp,"A",loser?"b":"a","again"),"BLOCKED","PATH_BUSY");
  assert.deepEqual(ready(await registry.read()).entries,[ready(results[1-loser])]);
});

test("R04 R08 R34 files, составная область, вложенность, регистр, неполные пути и ссылки",async t=>{
  const {client,active,root}=fixture(t,{...shared,exclusivity:"files"});
  const {state,registry}=client("a");
  const x=await active(state);
  const y=await active(state,"second",[stage,task("A","src/api/items"),task("B","src/ui2"),task("C"),
    task("D","src/API/items"),task("E","link/external")]);
  symlinkSync(temporaryProject(t).root,join(root,"link"));
  const held=ready(await issue(registry,x,"S","a","first"));
  assert.deepEqual(held.scope.paths,["src/api","src/ui"]);
  fail(await issue(registry,y,"A","a","nested"),"BLOCKED","PATH_BUSY");
  fail(await issue(registry,y,"D","a","case"));
  fail(await issue(registry,y,"S","a","missing"),"UNKNOWN","PATHS_UNKNOWN");
  fail(await issue(registry,y,"E","a","link"));
  ready(await issue(registry,y,"B","a","other"));
});

test("R01 R07 R34 task и stage защищают дерево и ближайший этап действующей редакции",async t=>{
  for(const exclusivity of ["task","stage"]) {
    const {client,active}=fixture(t,{...shared,exclusivity});
    const {state,registry}=client("a");
    const rows=[stage,{...stage,id:"N",parent:"S"},task("A","src/api","N"),task("B","src/ui","N"),task("C","src"),{...stage,id:"P"},task("D","src","P")];
    const x=await active(state,"catalog",rows);
    const held=ready(await issue(registry,x,"A","a","first"));
    assert.equal(held.scope.unit,exclusivity==="stage"?"N":"A");
    fail(await issue(registry,x,"S","a","parent"));
    const sibling=await issue(registry,x,"B","a","sibling");
    if(exclusivity==="stage") fail(sibling); else ready(sibling);
    const outer=await issue(registry,x,"C","a","outer");
    if(exclusivity==="stage") fail(outer); else ready(outer);
    ready(await issue(registry,x,"D","a","independent"));
    const effective=ready(resolveSettings(config({...shared,exclusivity}),undefined,{units:rows.map(u=>u.id==="A"?{...u,parent:"S"}:u)}));
    const snapshot=ready(await state.saveSnapshot({before:{},after:{},choice:{effective}}));
    fail(await commit(state,x,"move","revise",{snapshot,intent:digest("new")}));
    assert.deepEqual(ready(await state.read(x)),x);
  }
});

test("R09 R33 срок, снижение лимита, разделение сети, потеря ответа и откат времени",async t=>{
  const c={...shared,limit:2,leaseSeconds:30};
  const {client,active,control,source}=fixture(t,c);
  const a=client("a"),x=await active(a.state),y=await active(a.state,"second");
  const first=ready(await issue(a.registry,x,"A","a","claim"));
  ready(await issue(a.registry,x,"B","a","other"));
  const reduced={...shared,limit:1,leaseSeconds:60};
  ready(await a.registry.switchPolicy(await change(a.state,"lower",reduced)));
  const b=client("a",reduced),stamp=ready(await b.state.read(x));
  assert.equal(ready(await b.registry.read()).entries.length,2);
  assert.equal(ready(await b.registry.read()).entries[0].expiresAt,first.expiresAt);
  fail(await issue(b.registry,ready(await b.state.read(y)),"A","a","limit"),"BLOCKED","SLOT_LIMIT");
  const renew=await command(b.registry,stamp,"A","a","renew","renew",first);
  control.now=first.renewAt;
  control.offline=true;
  fail(await b.registry.transition(renew),"UNKNOWN");
  control.offline=false;
  control.drop=true;
  fail(await b.registry.transition(renew),"UNKNOWN");
  control.drop=false;
  const result=ready(await b.registry.outcome(x,"renew"));
  assert.equal(result.leaseGeneration,first.leaseGeneration);
  assert.equal(result.expiresAt,control.now+60000);
  control.now++;
  assert.deepEqual(ready(await b.registry.transition(renew)),result);
  control.now=first.renewAt-1;
  fail(await b.registry.read(),"UNKNOWN","CLOCK_ROLLBACK");
  control.now=result.expiresAt;
  assert.equal(ready(await b.registry.read()).entries.length,0);
  fail(await client("a",reduced,{source:{read:source.read,compareAndSwap:source.compareAndSwap}}).registry.read(),"UNKNOWN");
});

test("R35 R37 включение дважды, перенос незавершённой попытки, обрыв и поздняя запись",async t=>{
  const {client,active,control}=fixture(t,undefined);
  let a=client("a"),stamp=await active(a.state);
  for(const cycle of ["first","second"]) {
    const attempt={id:cycle,session:"a",unit:"A",paths:["src/api"],checkpoint:digest(cycle)};
    stamp=ready(await commit(a.state,stamp,"begin-"+cycle,"begin",{unit:"A",attempt}));
    fail(await issue(a.registry,stamp,"A","a","disabled-"+cycle));
    const b=client("b");
    const enable=await change(b.state,"enable-"+cycle,shared);
    control.drop=true;
    fail(await b.registry.switchPolicy(enable),"UNKNOWN");
    control.drop=false;
    const pending=ready(await b.registry.read()).pending;
    assert.deepEqual(pending.request,enable);
    const c=client("c",shared);
    const grants=[await c.registry.transition({expected:stamp,unit:"A",session:"c",action:"claim",
      registryVersion:0,leaseGeneration:0,operationId:cycle})].filter(r=>r.status==="READY");
    assert.equal(grants.length,0);
    fail(await commit(a.state,stamp,"late-"+cycle,"begin",{unit:"A"}));
    ready(await b.registry.switchPolicy(pending.request));
    const fresh=ready(await c.state.read(stamp));
    assert.equal(fresh.stateVersion,stamp.stateVersion);
    fail(await commit(a.state,stamp,"late-again-"+cycle,"begin",{unit:"A"}));
    const held=ready(await issue(c.registry,fresh,"A","c",cycle));
    assert.ok(ready(await c.registry.read()).attempts.some(row=>row.id===cycle&&row.checkpoint===attempt.checkpoint));
    fail(await commit(c.state,fresh,"no-fence-"+cycle,"begin",{unit:"A"}));
    const lease={...identity("c"),leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
    const updated=ready(await commit(c.state,fresh,"recover-"+cycle,"begin",
      {unit:"A",resolvedAttempts:[cycle],attempt:{...attempt,id:"continued-"+cycle,session:"c"}},{lease}));
    stamp=ready(await commit(c.state,updated,"done-"+cycle,"finish",
      {unit:"A",resolvedAttempts:["continued-"+cycle]},{lease,releaseLease:true}));
    ready(await c.registry.switchPolicy(await change(c.state,"disable-"+cycle,undefined)));
    stamp=ready(await a.state.read(stamp));
  }
});

test("R09 R35 R37 смена реестра, ожидание освобождения и восстановление прежней области",async t=>{
  const {client,active,control}=fixture(t,local);
  const a=client("a"),x=await active(a.state);
  const held=ready(await issue(a.registry,x,"A","a","claim"));
  const lease={...identity("a"),leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
  const stamp=ready(await commit(a.state,x,"begin","begin",{unit:"A",attempt:{id:"unfinished",session:"a",unit:"A"}},{lease}));
  const move=await change(a.state,"move",{...shared,exclusivity:"files"});
  fail(await a.registry.switchPolicy(move),"BLOCKED","ACTIVE_RESERVATION");
  fail(await issue(a.registry,stamp,"A","a","renew","renew",held));
  fail(await issue(a.registry,stamp,"B","a","blocked"));
  ready(await issue(a.registry,stamp,"A","a","release","release",held));
  const before=ready(await a.registry.read());
  fail(await a.registry.switchPolicy(move),"UNKNOWN","PATHS_UNKNOWN");
  fail(await a.registry.switchPolicy(await change(a.state,"disable",undefined)),"UNKNOWN","ATTEMPTS_UNRESOLVED");
  const restored=ready(await a.registry.read());
  assert.equal(restored.protection,before.protection);
  const next=ready(await issue(a.registry,stamp,"A","a","again"));
  assert.ok(next.leaseGeneration>held.leaseGeneration);
  control.now=next.expiresAt;
  const switchRegistry=await change(a.state,"switch",shared);
  control.drop=true;
  fail(await a.registry.switchPolicy(switchRegistry),"UNKNOWN");
  control.drop=false;
  ready(await a.registry.switchPolicy(switchRegistry));
  const other=client("b",shared);
  const fresh=ready(await other.state.read(stamp));
  const newer=ready(await issue(other.registry,fresh,"A","b","claim-next"));
  assert.ok(newer.leaseGeneration>next.leaseGeneration);
  fail(await a.registry.switchPolicy(switchRegistry));
  assert.deepEqual(ready(await other.registry.read()).entries,[newer]);
});

test("R01 R22 реальная активация OpenSpec, недоступный CLI и истечение под защитой записи",async t=>{
  const {client,root,put,id,control}=fixture(t,shared);
  const text=JSON.stringify(config(shared));
  mkdirSync(join(root,".planstage"));
  writeFileSync(join(root,".planstage/core.yaml"),text);
  put(".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put("proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n");
  put("design.md","## Context\nCatalog API design\n");
  put("tasks.md","## 1. Catalog\n- [ ] 1.1 S Implement API\n");
  const {state,registry}=client("a");
  const o={root,state,archiveFacts:{required:true},actor:{id:"alice"},projectBinding:{project:"shop",root,store:root,projectHash:sha256(text)}};
  const input={id,action:"attach",graph:{units:[stage],noDeltaReason:"Internal change"}};
  const p=ready(await prepareChange(o,input));
  const draft=ready(await applyChange(o,{...input,operationId:p.operationId,digest:p.digest}));
  fail(await issue(registry,draft.stamp,"S","a","early"));
  const preview=ready(await prepareRevision(o,{id,action:"activate",expected:draft.stamp}));
  const {stamp}=ready(await applyRevision(o,{...preview.input,operationId:preview.operationId,digest:preview.digest}));
  const lease=ready(await issue(registry,stamp,"S","a","hold"));
  put(".openspec.yaml","schema: unavailable\n");
  const req=request(stamp,"late",{lease:{...identity("a"),leaseId:lease.leaseId,leaseGeneration:lease.leaseGeneration}});
  const event=coreEvent(req,"begin","alice",{unit:"S"});
  const late=await state.commit(req,[event],undefined,()=>{control.now=lease.expiresAt;return {status:"READY",value:true};});
  fail(late);
  assert.deepEqual(ready(await state.read(stamp)),stamp);
  assert.equal(ready(await registry.read()).entries.length,0);
});

test("R06 R10 R19 настройки, личность и неполный снимок не дают допуска",async t=>{
  const {client,active,source,options}=fixture(t,shared);
  const a=client("a");
  for(const coordination of [{},{registry:"none"},{...local,limit:0},{...shared,leaseSeconds:0},{...shared,mode:"free"}])
    fail(await client("a",coordination).state.project(),"BLOCKED","INVALID_COORDINATION");
  const x=await active(a.state);
  const cmd=await command(a.registry,x,"A","a","one");
  fail(await createRegistryClient(a.state,{session:"a"}).transition(cmd),"UNKNOWN","IDENTITY_REQUIRED");
  fail(await client("b").registry.transition(cmd));
  ready(await a.registry.transition(cmd));
  const incomplete={...source,read(){
    const {state}=source.read();
    state.registry.entries=[];
    return {state,checksum:digest(state)};
  }};
  fail(await client("b",shared,{source:incomplete}).registry.read(),"UNKNOWN","REGISTRY_INCOMPLETE");
  fail(await client("b",shared,{source:undefined}).registry.read(),"UNKNOWN");
  fail(await createStateClient({...options,coordination:undefined}).read(x));
});

test("R23 R33 автоматическое продление зависит от активности, новая выдача не наследует сеанс",async t=>{
  const {client,active,control}=fixture(t,{...shared,leaseSeconds:3});
  const a=client("a"),b=client("b"),x=await active(a.state);
  const first=ready(await issue(a.registry,x,"A","a","claim"));
  const renew=await command(a.registry,x,"A","a","renew","renew",first);
  control.now=first.renewAt-1;
  assert.deepEqual(ready(await a.registry.maintain(renew,{working:true})),first);
  control.now++;
  assert.deepEqual(ready(await a.registry.maintain(renew,{})),first);
  const next=ready(await a.registry.maintain(renew,{checking:true}));
  assert.equal(next.expiresAt,first.expiresAt+1000);
  assert.equal(next.leaseGeneration,first.leaseGeneration);
  control.now=next.expiresAt;
  ready(await issue(b.registry,x,"A","b","again"));
  const lease={...identity("a"),leaseId:first.leaseId,leaseGeneration:first.leaseGeneration};
  for(const action of ["begin","finish"])
    fail(await commit(a.state,x,"late-"+action,action,{unit:"A"},{lease}),"BLOCKED","LEASE_REQUIRED");
  assert.deepEqual(ready(await a.state.read(x)),x);
});

test("R29 R37 неизвестный исход до включения защиты и потерянный ответ последней записи",async t=>{
  const {client,active,source}=fixture(t,undefined);
  const a=client("a");
  const x=await active(a.state);
  const snapshot=ready(await a.state.saveSnapshot({before:{},after:{},choice:{}}));
  const req=request(x,"pending",{effect:{before:[],after:[],external:true,snapshot}});
  const events=[coreEvent(req,"begin","alice",{unit:"A",attempt:{id:"pending",unit:"A",session:"a",paths:["src"]}})];
  ready(await a.state.start(req,events));
  const enable=await change(a.state,"enable",shared);
  fail(await a.registry.switchPolicy(enable),"UNKNOWN","RECOVERY_REQUIRED");
  fail(await commit(a.state,x,"late","begin",{unit:"A"}));
  fail(await a.state.setPolicy(ready(await a.state.project()).version,hash(shared)));
  const stamp=ready(await a.state.commit(req,events,{operationId:req.operationId,digest:req.digest,status:"READY",sha256:digest("done")}));
  const drop={...source,compareAndSwapTimed(...args){source.compareAndSwapTimed(...args);throw Error("lost");}};
  fail(await client("a",undefined,{source:drop}).registry.switchPolicy(enable),"UNKNOWN");
  const b=client("b",shared);
  const fresh=ready(await b.state.read(stamp));
  const held=ready(await issue(b.registry,fresh,"A","b","hold"));
  const replay=ready(await b.registry.switchPolicy(enable));
  assert.equal(replay.policyRevision,fresh.policyRevision);
  const view=ready(await b.registry.read());
  assert.deepEqual(view.entries,[held]);
  assert.equal(view.attempts[0].id,"pending");
});

test("R29 R37 finish начат до смены защиты, после истечения доступна только сверка",async t=>{
  const {client,active,control}=fixture(t,shared);
  const a=client("a"),b=client("b"),x=await active(a.state);
  const held=ready(await issue(a.registry,x,"A","a","claim"));
  const lease={...identity("a"),leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
  const stamp=ready(await commit(a.state,x,"begin","begin",{unit:"A",attempt:{id:"work",unit:"A",session:"a"}},{lease}));
  const snapshot=ready(await a.state.saveSnapshot({before:{tasks:"[ ]"},after:{tasks:"[x]"},choice:{}}));
  const req=request(stamp,"pending-finish",{lease,releaseLease:true,effect:{external:false,snapshot,
    before:[{path:"tasks",sha256:sha256("[ ]")}],after:[{path:"tasks",sha256:sha256("[x]")}]}});
  const events=[coreEvent(req,"finish","alice",{unit:"A",resolvedAttempts:["work"]})];
  ready(await a.state.start(req,events));
  const disable=await change(a.state,"disable",undefined);
  fail(await a.registry.switchPolicy(disable),"BLOCKED","ACTIVE_RESERVATION");
  control.now=held.expiresAt;
  const proof={operationId:req.operationId,digest:req.digest,status:"READY",sha256:sha256("[x]")};
  fail(await a.state.commit(req,events,proof),"BLOCKED","LEASE_REQUIRED");
  fail(await b.registry.switchPolicy(disable),"UNKNOWN","RECOVERY_REQUIRED");
  b.registry=createRegistryClient(b.state,{...identity("b"),actor:"bob"});
  const recover=await command(b.registry,stamp,"A","b","recover");
  fail(await b.registry.transition(recover));
  fail(await b.registry.transition({...recover,recoveryOf:"unrelated"}));
  fail(await b.registry.transition({...recover,unit:"B",recoveryOf:req.operationId}));
  const next=ready(await b.registry.transition({...recover,recoveryOf:req.operationId}));
  const recoveryLease={...identity("b"),actor:"bob",leaseId:next.leaseId,leaseGeneration:next.leaseGeneration};
  fail(await commit(b.state,stamp,"other","finish",{unit:"A"},{lease:recoveryLease}));
  fail(await b.state.commit(req,events,{...proof,recoveryLease:{...recoveryLease,session:"wrong"}}));
  const result=ready(await b.state.commit(req,events,{...proof,recoveryLease}));
  const committed=ready(await b.state.inspect(stamp)).events.at(-1);
  assert.equal(committed.operationId,req.operationId);
  assert.equal(committed.actor,"alice");
  assert.deepEqual(ready(await b.registry.read()).entries,[next]);
  ready(await issue(b.registry,result,"A","b","release","release",next));
  const pending=ready(await b.registry.read()).pending;
  assert.deepEqual(pending.request,disable);
  ready(await b.registry.switchPolicy(pending.request));
});

for(const mode of ["read","renew","verify-rejected","verify-rollback","verify-expired"]) test("R22 R33 откат после "+mode+" на границе и перезапуска клиента",async t=>{
  const {client,active,control,source,authority}=fixture(t,shared);
  const a=client("a"),x=await active(a.state);
  const held=ready(await issue(a.registry,x,"A","a","claim"));
  const renew=await command(a.registry,x,"A","a","renew","renew",held);
  control.now=held.expiresAt;
  const previous=source.read();
  if(mode==="read") assert.equal(ready(await a.registry.read()).entries.length,0);
  else if(mode==="renew") fail(await a.registry.transition(renew),"BLOCKED","LEASE_REQUIRED");
  else {
    if(mode==="verify-expired") control.now--;
    const lease={...identity("a"),leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
    const req=request(x,"begin",{lease});
    const result=await a.state.commit(req,[coreEvent(req,"begin","alice",{unit:"A"})],undefined,()=>{
      if(mode==="verify-rollback") {
        control.now--;
        return {status:"READY",value:true};
      }
      if(mode==="verify-expired") control.now++;
      return {status:"BLOCKED",reasons:[{code:"TASKS_CHANGED",message:"TASKS_CHANGED"}]};
    });
    if(mode==="verify-rollback") fail(result,"UNKNOWN","CLOCK_ROLLBACK");
    else fail(result,"BLOCKED","TASKS_CHANGED");
  }
  assert.deepEqual(source.read(),previous);
  control.now=held.expiresAt-1;
  const restarted=client("a",shared,{source:{...source,observeTime:localRevisionSource(authority).observeTime}});
  fail(await restarted.registry.transition(renew),"UNKNOWN","CLOCK_ROLLBACK");
  fail(await restarted.registry.read(),"UNKNOWN","CLOCK_ROLLBACK");
  assert.deepEqual(source.read(),previous);
  control.now++;
  assert.equal(ready(await restarted.registry.read()).entries.length,0);
});

test("R26 замена входов перед вызовом prepare под блокировкой запрещает commit",async t=>{
  const {client,active,source,put,changeDir}=fixture(t,shared);
  const a=client("a"),x=await active(a.state);
  const held=ready(await issue(a.registry,x,"A","a","claim"));
  const lease={...identity("a"),leaseId:held.leaseId,leaseGeneration:held.leaseGeneration};
  put("tasks.md","old");
  const req=request(x,"begin",{lease});
  const events=[coreEvent(req,"begin","alice",{unit:"A"})];
  const racing=client("a",shared,{source:{...source,compareAndSwapTimed(expected,prepare){
    return source.compareAndSwapTimed(expected,now=>{
      put("tasks.md","new");
      return prepare(now);
    });
  }}});
  const verify=()=>readFileSync(join(changeDir,"tasks.md"),"utf8")==="old"?{status:"READY",value:true}:
    {status:"BLOCKED",reasons:[{code:"TASKS_CHANGED",message:"TASKS_CHANGED"}]};
  fail(await racing.state.commit(req,events,undefined,verify),"BLOCKED","TASKS_CHANGED");
  assert.deepEqual(ready(await a.state.read(x)),x);
  assert.equal(ready(await a.registry.read()).attempts.length,0);
});

test("R04 повторное подключение того же имени не передаёт резерв прошлому поколению",async t=>{
  const {client,active}=fixture(t,shared);
  const a=client("a"),b=client("b");
  const old=await active(a.state);
  const first=ready(await issue(a.registry,old,"A","a","claim"));
  ready(await issue(a.registry,old,"A","a","release","release",first));
  ready(await commit(a.state,old,"close","complete",{receipt:{id:"one",sha256:digest("receipt")}}));
  const next=await active(b.state,old.id,units,"attach-next");
  assert.equal(next.generation,old.generation+1);
  const current=ready(await issue(b.registry,next,"A","b","claim"));
  assert.equal(current.expected.generation,next.generation);
  assert.notEqual(current.leaseId,first.leaseId);
  fail(await issue(a.registry,old,"A","a","late"),"BLOCKED","STALE_GENERATION");
  assert.deepEqual(ready(await a.registry.outcome(old,"claim")),first);
  assert.deepEqual(ready(await a.registry.read()).entries,[current]);
});

function memorySource(control) {
  let saved=null,observed=0;
  const swap=(checksum,prepare)=>{
    if((saved?.checksum??null)!==checksum) return false;
    const value=prepare(control.now);
    if(value) saved=structuredClone(value);
    return true;
  };
  return {read:()=>structuredClone(saved),time:()=>control.now,
    observeTime(now,floor){
      if(now<Math.max(observed,floor)) return false;
      observed=now;
      return true;
    },
    compareAndSwap:(checksum,next)=>swap(checksum,()=>next),compareAndSwapTimed:swap};
}

for(const variant of ["Git","память"]) test("R10 shared, условная запись, срок и сверка исхода через источник "+variant,async t=>{
  const {client,active,control,source}=fixture(t,shared);
  const adapter=variant==="Git"?source:memorySource(control);
  const a=client("a",shared,{source:adapter}),b=client("b",shared,{source:adapter});
  const stamp=await active(a.state);
  const stale=await command(b.registry,stamp,"A","b","stale");
  const first=ready(await issue(a.registry,stamp,"A","a","hold"));
  fail(await b.registry.transition(stale),"BLOCKED","REGISTRY_CONFLICT");
  fail(await issue(b.registry,stamp,"A","b","early"),"BLOCKED","UNIT_BUSY");
  control.now=first.renewAt;
  const renewed=ready(await issue(a.registry,stamp,"A","a","extend","renew",first));
  assert.equal(renewed.leaseId,first.leaseId);
  assert.ok(renewed.expiresAt>first.expiresAt);
  assert.deepEqual(ready(await b.registry.outcome(stamp,"extend")),renewed);
  control.now=renewed.expiresAt-1;
  fail(await issue(b.registry,stamp,"A","b","last"),"BLOCKED","UNIT_BUSY");
  control.now++;
  fail(await issue(a.registry,stamp,"A","a","late","renew",renewed),"BLOCKED","LEASE_REQUIRED");
  const current=ready(await issue(b.registry,stamp,"A","b","next"));
  assert.ok(current.leaseGeneration>renewed.leaseGeneration);
  assert.deepEqual(ready(await a.registry.read()).entries,[current]);
  const incomplete=client("a",shared,{source:{...adapter,compareAndSwapTimed:undefined}});
  fail(await incomplete.registry.read(),"UNKNOWN","CONDITIONAL_TIME_REQUIRED");
});
