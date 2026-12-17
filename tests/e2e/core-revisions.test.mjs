import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {realpathSync,existsSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {temp,emptyProject} from "../helpers/packed.mjs";
import {installedModule} from "../helpers/openspec.mjs";

const key={project:"shop",store:"main",id:"catalog"};
const path="openspec/changes/catalog/tasks.md";
const bytes=Buffer.from("one\r\n");
const choice={delivery:{strategy:"stage"}};
function value(result) {
  assert.equal(result.status,"READY",JSON.stringify(result));
  return result.value;
}

async function setup(options={}) {
  const {createStateClient,coreEvent,snapshotEntries}=await installedModule("kernel/revisions");
  const {localRevisionSource}=await installedModule("kernel/store");
  const {digest}=await installedModule("kernel/hash");
  const f=emptyProject();
  f.cwd=realpathSync(f.cwd);
  const client=extra=>createStateClient({...key,root:f.cwd,policyHash:digest("initial"),...options,...extra});
  const a=client();
  const request=(expected,operationId,rest={})=>({expected,operationId,digest:digest(operationId),...rest});
  const event=(req,type,extra={})=>coreEvent(req,type,"alice",extra);
  const commit=(c,req,type,extra)=>c.commit(req,[event(req,type,extra)]);
  async function draft(c=a,k=key,id="attach") {
    const expected=value(await c.lookup(k));
    const input={before:{[path]:bytes},after:{[path]:"two\n"},choice};
    const snapshot=value(await c.saveSnapshot(input));
    return request(expected,id,{intent:digest("A"),snapshot,...snapshotEntries(input)});
  }
  async function register(c=a,k=key,id) {
    const req=await draft(c,k,id);
    const stamp=value(await c.register(req));
    return value(await commit(c,request(stamp,req.operationId),"prepare"));
  }
  async function active(c=a,k=key) {
    const stamp=await register(c,k);
    return value(await commit(c,request(stamp,"activate"),"activate"));
  }
  return {f,a,client,localRevisionSource,digest,request,event,commit,draft,register,active};
}

for(const shared of [false,true]) for(const coordinated of [false,true]) {
  test("N11 concurrent edits "+(shared?"clones":"worktrees")+(coordinated?" with coordination":" without coordination"),async()=>{
    const coordination=coordinated?{registry:shared?"shared":"local"}:undefined;
    const {client,localRevisionSource,active,request,commit,f,digest}=await setup({shared,coordination});
    const second=join(realpathSync(temp),"second-"+shared+"-"+coordinated);
    if(shared) execFileSync("git",["clone","-q","--no-local",f.cwd,second],{cwd:f.cwd,env:{...f.env,GIT_ALLOW_PROTOCOL:"file"}});
    else f.git("worktree","add","--quiet","--detach",second);
    const source=localRevisionSource(shared?realpathSync(emptyProject().cwd):f.cwd);
    const a=client(shared?{source}:{});
    const stamp=await active(a);
    const b=client({root:second,...(shared&&{source})});
    const gate=Promise.withResolvers();
    let arrived=0;
    async function compete(c,id) {
      const expected=value(await c.read(stamp));
      assert.deepEqual(expected,stamp);
      if(++arrived===2) gate.resolve();
      await gate.promise;
      return commit(c,request(expected,id),"revise",{intent:digest(id)});
    }
    const results=await Promise.all([compete(a,"B"),compete(b,"C")]);
    assert.equal(results.filter(r=>r.status==="READY").length,1);
    assert.deepEqual(value(await b.read(stamp)),value(results.find(r=>r.status==="READY")));
    if(shared) {
      assert.equal((await client().lookup(key)).status,"UNKNOWN");
      assert.equal((await client({source:{read(){throw Error();}}}).read(stamp)).status,"UNKNOWN");
      assert.equal(existsSync(localRevisionSource(f.cwd).file),false);
    }
  });
}

test("N08 N13 stale policy, project CAS and A B A intent revisions",async()=>{
  const {a,client,active,request,commit,digest}=await setup();
  const first=await active();
  const b=value(await commit(a,request(first,"B"),"revise",{intent:digest("B")}));
  const again=value(await commit(a,request(b,"A"),"revise",{intent:first.intent}));
  assert.equal(again.revision,first.revision+2);
  assert.equal((await commit(a,request(first,"stale"),"finish")).status,"BLOCKED");
  const project=value(await a.project());
  const progress=value(await commit(a,request(again,"finish",{projectChange:{version:project.version,data:{unit:"T1"}}}),"finish"));
  assert.equal(progress.revision,again.revision);
  assert.equal(progress.stateVersion,again.stateVersion+1);
  assert.deepEqual(value(await a.project()).data,{unit:"T1"});
  assert.equal((await commit(a,request(progress,"stale-project",{projectChange:{version:project.version,data:{}}}),"begin")).status,"BLOCKED");
  const prev=value(await a.project());
  const next=value(await a.setPolicy(prev.version,digest("new")));
  assert.equal(next.policyRevision,progress.policyRevision+1);
  assert.equal((await commit(a,request(progress,"late"),"finish")).status,"BLOCKED");
  assert.equal((await client({policyHash:digest("old")}).read(progress)).status,"BLOCKED");
  assert.equal((await a.setPolicy(prev.version,digest("old"))).status,"BLOCKED");
});

test("registration pins exact bytes, manifests, binding and draft choice across generations",async()=>{
  const {a,client,f,localRevisionSource,request,commit,draft,digest}=await setup();
  const req=await draft();
  const other=client({shared:true,root:realpathSync(emptyProject().cwd),source:localRevisionSource(f.cwd)});
  for(const change of [{snapshot:{...req.snapshot,sha256:digest("bad")}},{before:[]},{after:[]},
    {expected:{...req.expected,store:"another"}},{expected:{...req.expected,policyRevision:3}}])
    assert.notEqual((await a.register({...req,...change})).status,"READY");
  const stamp=value(await a.register(req));
  assert.deepEqual(value(await other.register(req)),stamp);
  const saved=value(await other.registration(key,req.operationId));
  assert.deepEqual(saved.request,req);
  assert.deepEqual(saved.stamp,stamp);
  const original=value(await other.snapshot(saved.request.snapshot));
  assert.deepEqual(original.choice,choice);
  assert.deepEqual(Buffer.from(original.before[path],"base64"),bytes);
  assert.equal(Buffer.from(original.after[path],"base64").toString(),"two\n");
  for(const change of [{intent:digest("B")},{digest:digest("new")},{snapshot:{...req.snapshot,ref:"other"}},
    {before:[]},{after:[]},{expected:{...req.expected,lastGeneration:1}},{operationId:"competing"}])
    assert.equal((await other.register({...req,...change})).status,"BLOCKED");
  assert.equal((await commit(a,request(stamp,"early"),"begin")).status,"BLOCKED");
  const prepared=value(await commit(other,request(stamp,req.operationId),"prepare"));
  const active=value(await commit(a,request(prepared,"activate"),"activate"));
  value(await commit(other,request(active,"close"),"complete",{receipt:{id:"one",sha256:digest("receipt")}}));
  const next=value(await a.register(await draft(a,key,"next")));
  assert.equal(next.generation,2);
  assert.deepEqual(value(await other.register(req)),stamp);
  assert.equal((await commit(a,request(stamp,"late"),"finish")).status,"BLOCKED");
  assert.equal((await commit(a,request(active,"another"),"begin")).status,"BLOCKED");
  assert.equal((await a.lookup({...key,project:"other"})).status,"BLOCKED");
});

test("N12 R29 interruptions before and after CAS, terminal replay and outcome by generation",async()=>{
  const {a,active,client,f,localRevisionSource,request,commit,digest}=await setup();
  const stamp=await active();
  const req=request(stamp,"close");
  const source=localRevisionSource(f.cwd);
  const interrupted=after=>client({shared:true,source:{read:source.read,async compareAndSwap(...args) {
    if(after) await source.compareAndSwap(...args);
    throw Error("offline");
  }}});
  const details={receipt:{id:"one",sha256:digest("receipt")}};
  assert.equal((await commit(interrupted(false),req,"complete",details)).status,"UNKNOWN");
  assert.deepEqual(value(await a.read(stamp)),stamp);
  assert.equal((await commit(interrupted(true),req,"complete",details)).status,"UNKNOWN");
  const result=value(await a.outcome(stamp,"close"));
  assert.deepEqual(result.receipt,details.receipt);
  assert.deepEqual(value(await commit(a,req,"complete",details)),result.stamp);
  assert.equal((await commit(a,req,"complete",{receipt:{...details.receipt,id:"changed"}})).status,"BLOCKED");
  assert.equal((await commit(a,request(stamp,"second"),"complete",details)).status,"BLOCKED");
  assert.equal((await a.outcome({...stamp,generation:2},"close")).status,"UNKNOWN");
});

test("R29 uncertain effects protect overlapping, unknown and same-plan scopes, separate lease log",async()=>{
  const {a,active,draft,request,event,commit,digest}=await setup();
  const stamp=await active(), other=await active(a,{...key,id:"other"});
  const {snapshot,before,after}=await draft();
  const req=request(stamp,"publish",{effect:{snapshot,before,after,external:true,paths:["src/api",path]}});
  const action=event(req,"deliver");
  assert.equal((await a.start(req,[action])).status,"READY");
  assert.equal((await a.start(req,[action])).status,"UNKNOWN");
  assert.equal((await a.outcome(stamp,"publish")).status,"UNKNOWN");
  assert.equal((await a.commit(req,[action])).status,"UNKNOWN");
  assert.equal((await commit(a,request(stamp,"edit"),"begin")).status,"UNKNOWN");
  for(const paths of [[],["src"],["src/api/v1"],["SRC/API"]])
    assert.equal((await commit(a,request(other,"lease"),"lease",{paths})).status,"UNKNOWN");
  value(await commit(a,request(other,"lease"),"lease",{paths:["src/ui"]}));
  assert.equal((await a.outcome(other,"lease","lease")).status,"READY");
  assert.equal((await a.outcome(other,"lease")).status,"UNKNOWN");
  assert.equal((await a.commit(req,[action],{operationId:"wrong",digest:req.digest,status:"READY"})).status,"BLOCKED");
  const proof={operationId:req.operationId,digest:req.digest,status:"READY",sha256:digest("proof")};
  const next=value(await a.commit(req,[action],proof));
  assert.deepEqual(value(await a.outcome(stamp,"publish")).stamp,next);
  value(await commit(a,request(next,"after"),"begin"));
});

test("lost or corrupt journal cannot silently recreate a generation",async()=>{
  const {a,active,f,localRevisionSource,request,commit}=await setup();
  const stamp=await active();
  const {file}=localRevisionSource(f.cwd);
  const raw=readFileSync(file,"utf8");
  writeFileSync(file,raw.replace("catalog","changed"));
  assert.equal((await a.lookup(key)).status,"UNKNOWN");
  assert.equal((await commit(a,request(stamp,"late"),"begin")).status,"UNKNOWN");
  rmSync(file);
  assert.equal((await a.lookup(key)).status,"UNKNOWN");
});

test("policy change during registration and repeated identical policy",async()=>{
  const {a,client,localRevisionSource,f,draft,digest}=await setup();
  const req=await draft();
  const source=localRevisionSource(f.cwd);
  const old=value(await a.project());
  const racing=client({source:{read:source.read,async compareAndSwap(...args) {
    value(await a.setPolicy(old.version,digest("mandatory")));
    return source.compareAndSwap(...args);
  }}});
  assert.equal((await racing.register(req)).status,"BLOCKED");
  assert.equal((await a.lookup(key)).status,"BLOCKED");
  const updated=client({policyHash:digest("mandatory")});
  assert.equal(value(await updated.lookup(key)).lastGeneration,0);
  const current=value(await updated.project());
  assert.deepEqual(value(await updated.setPolicy(current.version,current.policyHash)),current);
  assert.deepEqual(value(await updated.project()),current);
});

test("unavailable snapshot and damaged bytes cannot authorize registration or recovery",async()=>{
  const {a,draft,client,localRevisionSource,f,digest}=await setup();
  const request=await draft();
  const {read}=localRevisionSource(f.cwd);
  for(const missing of [true,false]) {
    const source={read(){
      const {state}=read();
      if(missing) delete state.snapshots[request.snapshot.sha256];
      else state.snapshots[request.snapshot.sha256].choice={delivery:{strategy:"other"}};
      return {state,checksum:digest(state)};
    },compareAndSwap(){throw Error("unexpected write");}};
    const damaged=client({source});
    const result=await damaged.register(request);
    assert.equal(result.reasons[0].code,missing?"SNAPSHOT_MISSING":"SNAPSHOT_CORRUPT");
    assert.equal((await damaged.snapshot(request.snapshot)).status,missing?"UNKNOWN":"BLOCKED");
  }
  assert.equal(value(await a.lookup(key)).lastGeneration,0);
});

test("same ID in separate journals and malformed event binding",async()=>{
  const {a,active,request,event,commit}=await setup();
  const stamp=await active();
  const req=request(stamp,"shared");
  value(await commit(a,req,"lease"));
  const valid=event(req,"begin");
  for(const changed of [{actor:"bob"},{subject:"other"},{expected:{...stamp,revision:0}},{type:"unknown"}])
    assert.equal((await a.commit(req,[{...valid,...changed}])).status,"BLOCKED");
  const next=value(await a.commit(req,[valid]));
  assert.deepEqual(value(await a.outcome(stamp,"shared","lease")).stamp,stamp);
  assert.deepEqual(value(await a.outcome(stamp,"shared")).stamp,next);
});

test("a serialized null is a corrupt journal, not a fresh project",async()=>{
  const {a,active,f,localRevisionSource}=await setup();
  await active();
  writeFileSync(localRevisionSource(f.cwd).file,"null");
  assert.equal((await a.lookup(key)).status,"UNKNOWN");
});

test("orphaned plan or lease journals and inconsistent generations require recovery",async()=>{
  const {a,client,localRevisionSource,f,draft,active,request,commit,digest}=await setup();
  const first=await draft();
  const stamp=await active();
  value(await commit(a,request(stamp,"lease"),"lease"));
  const {read}=localRevisionSource(f.cwd);
  const changes=[
    state=>{state.changes={};state.registrations={};},
    state=>{state.changes={};state.registrations={};state.plan={};},
    state=>{state.changes={};},
    state=>{state.registrations={};},
    state=>{state.plan={};},
    state=>{Object.values(state.lease)[0].stamp.generation++;},
    state=>{state.changes[key.id].stamp.generation++;}
  ];
  for(const damage of changes) {
    const {state}=read();
    damage(state);
    let writes=0;
    const damaged=client({source:{read:()=>({state,checksum:digest(state)}),compareAndSwap(){writes++;return true;}}});
    const lookup=await damaged.lookup(key);
    const registration=await damaged.register({...first,operationId:"replacement"});
    assert.deepEqual([lookup.status,registration.status,writes],["UNKNOWN","UNKNOWN",0],damage.toString());
  }
});

test("non-string event type cannot close an active plan without a receipt",async()=>{
  const {a,active,request,commit}=await setup();
  const stamp=await active();
  const req=request(stamp,"close");
  assert.equal((await commit(a,req,["complete"])).status,"BLOCKED");
  assert.equal((await commit(a,req,"complete")).status,"BLOCKED");
  assert.equal(value(await a.inspect(stamp)).status,"active");
  assert.deepEqual(value(await a.read(stamp)),stamp);
  assert.equal((await a.outcome(stamp,"close")).status,"UNKNOWN");
});

test("N10 отсутствие локального отпечатка не отключает проверку общей политики",async()=>{
  const {client,a,digest}=await setup();
  const old=value(await a.project());
  const mandatory=digest("new-policy");
  value(await a.setPolicy(old.version,mandatory));
  const anonymous=client({policyHash:undefined});
  assert.equal((await anonymous.lookup(key)).status,"UNKNOWN");
  assert.equal((await anonymous.setPolicy(old.version+1,old.policyHash)).status,"UNKNOWN");
  assert.equal(value(await client({policyHash:mandatory}).project()).policyHash,mandatory);
});

test("явное подтверждение начальной политики сохраняется до первой операции плана",async()=>{
  const {client,digest}=await setup();
  const first=client({policyHash:digest("A")});
  const project=value(await first.setPolicy(0,digest("A")));
  assert.deepEqual(value(await first.project()),project);
  assert.equal((await client({policyHash:digest("B")}).lookup(key)).status,"BLOCKED");
});
