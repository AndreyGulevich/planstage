import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hash } from "../../dist/application/enroll.mjs";
import { recoverCreation } from "../../dist/application/planning-recovery.mjs";
import { gitIdentity, operationSlot, slot } from "../../dist/storage/git-files.mjs";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { ready } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";

async function setup({external=true,selected=true}={}) {
  const f=await planningFixture({external});
  if (selected) {
    await f.api.workspace.selectActor("alice");
    await f.refreshCli();
  }
  const {planning}=f.api;
  const {requestId,digest}=ready(await planning.preview(f.brief)).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const data={constraints:f.brief.constraints,candidate:f.candidate};
  const preview=()=>planning.previewCandidate(requestId,data);
  const view=ready(await preview()).value;
  assert.equal(view.canCreate,true);
  const input={...data,digest:view.digest};
  const row=()=>planningJournal(f.root).read().rows[0];
  const create=(value=input)=>planning.create(requestId,value);
  const recover=(value=row())=>recoverCreation(f.base,f.api,value);
  const tx=join(f.root,".git/agent-plan-create.json");
  const index=view.files.find(file=>file.path.endsWith("/README.md"));
  return {...f,planning,requestId,row,create,preview,recover,view,input,tx,index};
}

function child(f,point) {
  const {root,requestId,input,desktop}=f;
  const snapshot=f.registry.snapshot?.("repo");
  const p=spawnSync(process.execPath,[join(import.meta.dirname,"../helpers/planning-interrupt.mjs")],{
    input:JSON.stringify({root,requestId,input,desktop,point,snapshot}),encoding:"utf8",timeout:30000,
  });
  assert.equal(p.status,snapshot?0:77,p.stderr);
  if (snapshot) {
    const out=JSON.parse(p.stdout);
    f.registry.snapshots.set("repo",out.snapshot);
    assert.equal(out.result.status,"UNKNOWN");
    assert.deepEqual(out.applied,point==="beforeClose"?["open"]:["open","builderCreate"]);
  }
}

async function created(f,id) {
  const {value}=ready(await f.recover());
  assert.deepEqual(value,{state:"created",plan:{id:f.view.id,path:f.view.path,revision:f.view.revision,linked:false}});
  assert.equal(f.row().phase,"created");
  assert.equal(f.row().attempt.operationId,id);
  assert.equal(existsSync(f.tx),false);
  assert.deepEqual(f.api.list().map(p=>p.id),[f.view.id]);
  assert.equal(readFileSync(join(f.root,f.index.path),"utf8"),f.index.after);
  const active=(await f.registry.read("repo")).state.phase==="active";
  const linked=ready(await f.create()).value;
  assert.deepEqual(linked,{...value.plan,linked:active,...(!active&&{reason:"RECONCILE_REQUIRED"})});
  assert.equal(f.row().phase,active?"linked":"created");
  const entries=ready(await f.m.operations()).operations;
  assert.deepEqual(entries.map(op=>[op.operationId,op.state]),[[id,"finished"]]);
}

test("смена выбора при закрытии не теряет результат",async()=>{
  for (const point of ["beforeClose","afterClose"]) {
    const f=await setup();
    child(f,point);
    const row=f.row(), id=row.attempt.operationId, tx=readFileSync(f.tx,"utf8");
    const snap=await f.registry.read("repo"), receipt=await f.registry.lookup("repo",id);
    assert.equal(row.phase,"writing");
    if (point==="beforeClose") {
      assert.equal(receipt,null);
      assert.ok(snap.state.open[id]);
    } else assert.equal(receipt.applied,true);
    assert.notEqual((await f.recover()).status,"READY");
    assert.notEqual((await f.create()).status,"READY");
    assert.notEqual((await f.planning.status(f.requestId)).status,"READY");
    assert.deepEqual(f.row(),row);
    assert.equal(readFileSync(f.tx,"utf8"),tx);
    assert.deepEqual(await f.registry.read("repo"),snap);
    await f.api.workspace.selectActor("alice");
    assert.equal(ready(await f.planning.status(f.requestId)).value.phase,"writing");
    assert.equal((await f.create()).status,"UNKNOWN");
    assert.equal(readFileSync(f.tx,"utf8"),tx);
    // Восстановление тоже должно остановиться, если выбор изменился,
    // пока проверяли квитанцию регистрации под блокировкой.
    const lookup=f.registry.lookup.bind(f.registry);
    f.registry.lookup=async(project,key)=>{
      if (key===row.attempt.registration.id) await f.api.workspace.selectActor("bob");
      return lookup(project,key);
    };
    assert.equal((await f.recover()).status,"UNKNOWN");
    assert.deepEqual(f.row(),row);
    assert.equal(readFileSync(f.tx,"utf8"),tx);
    assert.deepEqual(await f.registry.read("repo"),snap);
    f.registry.lookup=lookup;
    await f.api.workspace.selectActor("alice");
    await created(f,id);
    assert.equal((await f.registry.read("repo")).version,snap.version+Number(!receipt));
  }
});

test("выбор того же ID из другого источника исключает восстановление",async()=>{
  const f=await setup({selected:false});
  child(f,"afterClose");
  const row=f.row(), tx=readFileSync(f.tx,"utf8");
  assert.equal(row.actorSource,"worktree");
  await f.api.workspace.selectActor(row.actor);
  assert.notEqual((await f.recover()).status,"READY");
  assert.equal(readFileSync(f.tx,"utf8"),tx);
  assert.deepEqual(f.row(),row);
});

async function retry(f,old) {
  assert.deepEqual(ready(await f.recover()).value,{state:"notApplied"});
  const row=f.row();
  assert.equal(row.phase,"matched");
  assert.deepEqual(row.previousOperationIds,[old.attempt.operationId]);
  assert.equal(row.attempt,undefined);
  assert.equal(row.candidateProof,undefined);
  assert.notEqual((await f.recover(old)).status,"READY");
  assert.equal((await f.create()).status,"BLOCKED");
  const {digest}=ready(await f.preview()).value;
  assert.notEqual(digest,f.input.digest);
  ready(await f.create({...f.input,digest}));
  assert.notEqual(f.row().attempt.operationId,old.attempt.operationId);
}

test("падение после writing до регистрации допускает новый просмотр",async()=>{
  for (const point of ["beforeIntent","beforeLock","beforeApply"]) {
    const f=await setup({external:false});
    child(f,point);
    const old=f.row();
    assert.equal(old.phase,"writing");
    assert.equal(!!old.attempt.registration,point==="beforeApply");
    assert.equal(existsSync(f.tx),false);
    assert.deepEqual(ready(await f.m.operations()).operations.map(op=>op.state),point==="beforeIntent"?[]:["pending"]);
    await retry(f,old);
  }
});

test("pending не доказывает создание",async()=>{
  const f=await setup(), read=f.registry.read.bind(f.registry);
  f.registry.read=async project=>{
    if (f.row().phase==="writing") {
      f.registry.read=read;
      appendFileSync(join(f.root,f.index.path),"\nЧужая правка\n");
    }
    return read(project);
  };
  assert.deepEqual((await f.create()).reasons,["STALE_PREVIEW"]);
  const old=f.row(), [entry]=ready(await f.m.operations()).operations;
  assert.equal(entry.state,"pending");
  assert.equal(existsSync(join(f.root,f.view.path)),false);
  assert.equal(ready(await f.preview()).value.state,"writing");
  const lookup=f.registry.lookup;
  f.registry.lookup=async()=>{throw Error("offline");};
  assert.equal((await f.recover()).status,"UNKNOWN");
  f.registry.lookup=lookup;
  const identity=gitIdentity(f.root), path=join(identity.common,operationSlot(identity,"repo",entry.operationId).file);
  const intent=readFileSync(path,"utf8");
  writeFileSync(path,"{}");
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.row(),old);
  writeFileSync(path,intent);
  await retry(f,old);
});

test("отказ без редакции подтверждается повторным чтением и отзывает просмотр",async()=>{
  const f=await setup(), apply=f.registry.apply.bind(f.registry);
  f.registry.apply=async op=>{
    const out=await apply(op);
    if (op.kind==="open") throw Error("offline");
    return out;
  };
  assert.equal((await f.create()).status,"UNKNOWN");
  const row=f.row();
  assert.equal(existsSync(f.tx),false);
  const opened=await f.registry.read("repo"), id=row.attempt.operationId;
  for (const change of [
    snap=>delete snap.state.open[id],
    snap=>snap.state.open[id].actor="bob",
    snap=>snap.operations[row.attempt.registration.id].inputDigest=hash("other"),
  ]) {
    const {digest,...snap}=structuredClone(opened);
    change(snap);
    f.registry.snapshots.set("repo",{...snap,digest:hash(snap)});
    assert.equal((await f.recover()).status,"UNKNOWN");
    assert.deepEqual(f.row(),row);
  }
  f.registry.snapshots.set("repo",opened);
  f.registry.apply=async op=>{
    await apply(op);
    throw Error("offline");
  };
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.row(),row);
  const receipt=await f.registry.lookup("repo",row.attempt.operationId);
  assert.equal(receipt.applied,false);
  assert.equal(receipt.localRevision,undefined);
  const closed=await f.registry.read("repo");
  const {digest,...other}=structuredClone(closed);
  other.operations[id].actor="bob";
  f.registry.snapshots.set("repo",{...other,digest:hash(other)});
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.row(),row);
  f.registry.snapshots.set("repo",closed);
  f.registry.apply=apply;
  await retry(f,row);
});

test("закрытие после 24 часов разрешено в active и drain",async t=>{
  const now=Date.now();
  t.mock.timers.enable({apis:["Date"],now});
  for (const phase of ["active","drain"]) {
    const f=await setup(), apply=f.registry.apply.bind(f.registry);
    const other={...f.candidate,slug:"other",name:"Другая задача",issue:"TEST-2"};
    const preview=phase==="drain" && ready(await f.api.builder.preview(other));
    f.registry.apply=op=>{
      if (op.kind==="builderCreate") throw Error("offline");
      return apply(op);
    };
    assert.equal((await f.create()).status,"UNKNOWN");
    f.registry.apply=apply;
    const {state,version}=await f.registry.read("repo");
    if (phase==="drain") {
      state.phase=phase;
      ready(await apply({project:"repo",id:"drain",kind:"transfer:drain",expectedVersion:version,
        inputDigest:hash("drain"),payload:{state}}));
      assert.notEqual((await f.planning.preview(f.brief)).status,"READY");
    }
    t.mock.timers.setTime(Date.now()+86400001);
    await created(f,f.row().attempt.operationId);
    if (phase==="drain") {
      const denied=await f.api.builder.create({...other,digest:preview.digest});
      assert.deepEqual(denied.reasons,["FROZEN"]);
      assert.equal(existsSync(join(f.root,preview.path)),false);
    }
  }
});

test("испорченные подтверждения не разрешают очистку транзакции",async()=>{
  const f=await setup(), apply=f.registry.apply.bind(f.registry);
  f.registry.apply=async op=>{
    const out=await apply(op);
    if (op.kind==="builderCreate") throw Error("offline");
    return out;
  };
  assert.equal((await f.create()).status,"UNKNOWN");
  const row=f.row(), id=row.attempt.operationId, tx=readFileSync(f.tx,"utf8");
  const original=await f.registry.read("repo");
  for (const patch of [{actor:"bob"},{plan:"other"},{inputDigest:hash("other")},{worktree:hash("other")},
      {localRevision:hash("other")},{path:"other.md"},{status:"UNKNOWN"},{applied:undefined}]) {
    const {digest,...snap}=structuredClone(original);
    Object.assign(snap.operations[id],patch);
    f.registry.snapshots.set("repo",{...snap,digest:hash(snap)});
    assert.equal((await f.recover()).status,"UNKNOWN",JSON.stringify(patch));
    assert.deepEqual(f.row(),row);
    assert.equal(readFileSync(f.tx,"utf8"),tx);
  }
  const {digest,...conflict}=structuredClone(original);
  conflict.state.imported={[id]:{...original.operations[id],actor:"bob"}};
  f.registry.snapshots.set("repo",{...conflict,digest:hash(conflict)});
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.equal(readFileSync(f.tx,"utf8"),tx);
  f.registry.snapshots.set("repo",original);
  await created(f,id);
});

test("изменённый после очистки документ сохраняется без допуска к привязке",async()=>{
  const f=await setup({external:false});
  child(f,"afterCleanup");
  const row=f.row(), id=row.attempt.operationId, identity=gitIdentity(f.root);
  const file=join(identity.common,slot(identity,"repo").file), original=readFileSync(file,"utf8");
  const {digest,...snapshot}=JSON.parse(original);
  assert.equal(existsSync(f.tx),false);
  assert.equal(snapshot.operations[id].applied,true);
  assert.equal(snapshot.operations[id].status,"READY");
  snapshot.operations[id].applied=false;
  writeFileSync(file,JSON.stringify({...snapshot,digest:hash(snapshot)}));
  assert.equal((await f.registry.lookup("repo",id)).applied,false);
  assert.equal((await f.recover()).status,"UNKNOWN");
  assert.deepEqual(f.row(),row);
  assert.equal(ready(await f.preview()).value.state,"writing");
  writeFileSync(file,original);
  const path=join(f.root,f.view.path);
  appendFileSync(path,"\nЧужая правка\n");
  const text=readFileSync(path,"utf8");
  const {plan}=ready(await f.recover()).value;
  assert.equal(plan.reason,"REVISION_CHANGED");
  assert.equal(readFileSync(path,"utf8"),text);
});

function onlyPlanning(result,f) {
  assert.equal(result.status,"BLOCKED");
  assert.deepEqual(result.reasons,["PLANNING_RECONCILE_REQUIRED"]);
  assert.match(result.message,/planstage planning reconcile REQUEST_ID --json/);
  for (const secret of [f.requestId,f.view.path,f.view.id,f.view.revision,f.row().threadId])
    assert.equal(JSON.stringify(result).includes(secret),false);
}

for (const point of ["beforeClose","afterClose"]) {
  test("общий recover оставляет запись для planning reconcile · "+point,async()=>{
    const f=await setup();
    child(f,point);
    const row=f.row(), operationId=row.attempt.operationId;
    const tx=readFileSync(f.tx,"utf8"), snapshot=await f.registry.read("repo");
    const denied=await f.planning.reconcileCreation(f.requestId);
    assert.deepEqual(denied.reasons,["PLANNING_OWNER_CHANGED"]);
    for (const actor of [undefined,"alice"])
      onlyPlanning(await f.m.recover({operationId,actor}),f);
    await f.api.workspace.selectActor("alice");
    onlyPlanning(await f.m.recover({operationId}),f);
    assert.deepEqual(f.row(),row);
    assert.equal(readFileSync(f.tx,"utf8"),tx);
    assert.deepEqual(await f.registry.read("repo"),snapshot);
    assert.equal(ready(await f.planning.reconcileCreation(f.requestId)).value.plan,f.view.id);
    assert.equal(existsSync(f.tx),false);
    onlyPlanning(await f.m.recover({operationId}),f);
  });
}

test("повтор builder.create не выдаёт квитанцию planning и не очищает файлы",async()=>{
  const f=await setup();
  child(f,"afterClose");
  const row=f.row(), operationId=row.attempt.operationId, tx=readFileSync(f.tx,"utf8");
  const candidate=structuredClone(f.candidate);
  if (row.attempt.issueSection==="goal")
    candidate.sections.goal="Связь — "+candidate.issue+"\n\n"+candidate.sections.goal;
  const command={...candidate,digest:row.candidateProof.builderDigest,operationId,actor:"alice"};
  assert.equal(hash({kind:"builderCreate",input:command}),row.attempt.inputDigest);
  onlyPlanning(await f.api.builder.create(command),f);
  assert.equal(readFileSync(f.tx,"utf8"),tx);
  await f.api.workspace.selectActor("alice");
  await created(f,operationId);
});

test("подмена вида операции в квитанции не позволяет общий recover",async()=>{
  const f=await setup();
  child(f,"afterClose");
  const row=f.row(), operationId=row.attempt.operationId, tx=readFileSync(f.tx,"utf8");
  const {digest,...snap}=await f.registry.read("repo");
  snap.operations[operationId].kind="createComposed";
  f.registry.snapshots.set("repo",{...snap,digest:hash(snap)});
  onlyPlanning(await f.m.recover({operationId}),f);
  assert.equal(readFileSync(f.tx,"utf8"),tx);
});

test("импорт под другим ID не позволяет очистить транзакцию planning",async()=>{
  const f=await setup();
  child(f,"afterClose");
  const row=f.row(), tx=readFileSync(f.tx,"utf8");
  const {digest,...snap}=await f.registry.read("repo");
  snap.state.imported={other:snap.operations[row.attempt.operationId]};
  f.registry.snapshots.set("repo",{...snap,digest:hash(snap)});
  const result=await f.m.recover({operationId:"other"});
  assert.equal(result.status,"UNKNOWN");
  assert.equal(JSON.stringify(result).includes(f.view.id),false);
  assert.equal(readFileSync(f.tx,"utf8"),tx);
});
