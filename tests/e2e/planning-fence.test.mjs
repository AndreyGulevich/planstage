import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "../../dist/application/enroll.mjs";
import { recoverCreation } from "../../dist/application/planning-recovery.mjs";
import { transition } from "../../dist/core/registry.js";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { ready } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";

async function delayed() {
  const f=await planningFixture({external:true});
  await f.api.workspace.selectActor("alice");
  await f.refreshCli();
  const {planning}=f.api, {registry}=f;
  const {requestId,digest}=ready(await planning.preview(f.brief)).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const data={constraints:f.brief.constraints,candidate:f.candidate};
  const view=ready(await planning.previewCandidate(requestId,data)).value;
  const create=()=>planning.create(requestId,{...data,digest:view.digest});
  const apply=registry.apply.bind(registry), read=registry.read.bind(registry);
  const calls=[];
  let open;
  registry.apply=async op=>{
    open=op;
    throw Error("timeout");
  };
  assert.equal((await create()).status,"UNKNOWN");
  assert.equal(open.kind,"open");
  const current=()=>planningJournal(f.root).read().rows[0], row=current();
  assert.equal(row.phase,"writing");
  assert.deepEqual(row.attempt.registration,{id:open.id,expectedVersion:open.expectedVersion});
  const before=await read("repo");
  assert.equal(before.version,open.expectedVersion);
  const recover=()=>recoverCreation(f.base,f.api,row);
  const intercept=fn=>registry.apply=op=>{
    calls.push(op);
    return fn(op);
  };
  intercept(apply);
  return {...f,open,apply,read,intercept,calls,row,current,before,create,recover};
}

test("задержанный open не применится после сверки",async()=>{
  const f=await delayed();
  assert.equal(ready(await f.api.planning.status(f.row.requestId)).value.phase,"writing");
  assert.deepEqual(await f.read("repo"),f.before);
  const result=ready(await f.recover());
  assert.equal(result.value.state,"notApplied");
  const {operationId}=f.row.attempt, kind="planningFence", project="repo", expectedVersion=f.before.version;
  assert.deepEqual(f.calls,[{project,kind,id:"planning-fence:"+hash(operationId),expectedVersion,
    inputDigest:hash({kind,operationId,project,expectedVersion}),payload:{state:f.before.state}}]);
  assert.deepEqual((await f.apply(f.open)).reasons,["VERSION_CONFLICT"]);
  const after=await f.read(project);
  assert.equal(after.version,expectedVersion+1);
  assert.deepEqual(after.state,f.before.state);
  assert.equal(f.current().phase,"matched");
  assert.deepEqual(f.current().previousOperationIds,[operationId]);
  assert.equal(f.current().candidateProof,undefined);
});

test("поздняя внешняя регистрация и сверка конкурируют по версии",async()=>{
  for (const first of ["open","planningFence"]) {
    const f=await delayed();
    let outcomes;
    f.intercept(async op=>{
      if (op.kind!=="planningFence") return f.apply(op);
      outcomes=await Promise.all((first==="open"?[f.open,op]:[op,f.open]).map(f.apply));
      return outcomes[Number(first==="open")];
    });
    assert.equal(ready(await f.recover()).value.state,"notApplied");
    assert.equal(outcomes[0].kind,first);
    assert.deepEqual(outcomes[1].reasons,["VERSION_CONFLICT"]);
    const won=first==="open";
    assert.deepEqual(f.calls.map(op=>op.kind),won?["planningFence","builderCreate"]:["planningFence"]);
    const after=await f.read("repo");
    assert.equal(after.version,f.before.version+1+Number(won));
    assert.deepEqual(after.state,f.before.state);
    assert.equal(after.operations[f.row.attempt.operationId]?.applied,won?false:undefined);
    assert.equal(f.current().phase,"matched");
  }
});

test("только рост версии подтверждает сверку, потерянный ответ допускает повтор с тем же ID",async()=>{
  const f=await delayed();
  f.intercept(async op=>transition(f.before,op).outcome);
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.current(),f.row);
  f.intercept(async()=>{ throw Error("offline"); });
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.current(),f.row);
  f.registry.read=async()=>{ throw Error("offline"); };
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.notEqual((await f.create()).status,"READY");
  assert.deepEqual(f.current(),f.row);
  assert.equal(f.calls.length,2);
  f.registry.read=f.read;
  f.intercept(async op=>{
    await f.apply(op);
    throw Error("timeout");
  });
  assert.equal(ready(await f.recover()).value.state,"notApplied");
  assert.equal(f.calls.length,3);
  assert.deepEqual(f.calls[1],f.calls[0]);
  assert.deepEqual(f.calls[2],f.calls[0]);
  assert.equal((await f.read("repo")).version,f.before.version+1);
});

test("смена выбора при внутреннем чтении перед apply останавливает сверку",async()=>{
  const f=await delayed();
  let reads=0;
  f.registry.read=async project=>{
    // Два чтения inspectAttempt, затем внутреннее чтение checkedRegistry.apply.
    if (++reads===3) await f.api.workspace.selectActor("bob");
    return f.read(project);
  };
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.ok(reads>=3);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.current(),f.row);
  assert.deepEqual(await f.read("repo"),f.before);
});

test("в drain сверка не начинает запись, рост версии исключает поздний open",async()=>{
  const f=await delayed();
  const {digest,...snapshot}=structuredClone(f.before);
  snapshot.state.phase="drain";
  f.registry.snapshots.set("repo",{...snapshot,digest:hash(snapshot)});
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.current(),f.row);
  f.registry.snapshots.set("repo",f.before);
  ready(await f.apply({project:"repo",kind:"transfer:drain",id:"drain",expectedVersion:f.before.version,
    inputDigest:hash("drain"),payload:{state:snapshot.state}}));
  assert.equal(ready(await f.recover()).value.state,"notApplied");
  assert.deepEqual(f.calls,[]);
  assert.deepEqual((await f.apply(f.open)).reasons,["VERSION_CONFLICT"]);
});

for (const change of ["branch","binding","permission"]) test("создание не переносит допуск через изменение "+change, async()=>{
  const {existsSync,readFileSync} = await import("node:fs");
  const {join} = await import("node:path");
  const {readBinding,writeBinding} = await import("../../dist/storage/git-registry.js");
  const f = await planningFixture({external:true});
  const planning = f.api.planning;
  const {requestId,digest} = ready(await planning.preview(f.brief)).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const data = {constraints:f.brief.constraints,candidate:f.candidate};
  const view = ready(await planning.previewCandidate(requestId,data)).value;
  assert.equal(view.canCreate,true);
  const read = ()=>view.files.map(({path})=>existsSync(join(f.root,path))?readFileSync(join(f.root,path)):null);
  const before = read(), calls = [...f.desktop.calls];
  const apply = f.registry.apply.bind(f.registry), writes = [];
  f.registry.apply = op=>{writes.push(op);return apply(op);};
  const probe = f.desktop.probe.bind(f.desktop);
  const head = f.git("rev-parse","HEAD");
  let switched = false;
  if (change==="permission") f.desktop.capabilities.canPlan=false;
  else f.desktop.probe = async()=>{
    const answer = await probe();
    if (change==="branch") {
      if (!switched) f.git("switch","-qc","another");
      switched = true;
    } else {
      const binding = readBinding(f.root);
      writeBinding(f.root,{...binding,active:false},binding);
    }
    return answer;
  };
  const outcome = await planning.create(requestId,{...data,digest:view.digest});
  if (change==="branch") {
    assert.ok(switched);
    assert.equal(f.git("branch","--show-current"),"another");
    assert.equal(f.git("rev-parse","HEAD"),head);
  }
  if (change==="binding") assert.equal(readBinding(f.root).active,false);
  assert.notEqual(outcome.status,"READY");
  assert.deepEqual(read(),before);
  assert.deepEqual(writes,[]);
  assert.deepEqual(f.desktop.calls,calls);
});
