import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkPlanningOwner, planningCliCapabilities } from "../../dist/application/planning-access.mjs";
import { hash } from "../../dist/application/enroll.mjs";
import { actorSlot, changeSlot, gitIdentity, slot } from "../../dist/storage/git-files.mjs";
import { getWorktreeId, lockedAsync } from "../../dist/storage/transactions.mjs";
import { localRegistry } from "../../dist/index.js";
import { coordination, localV2, markProject } from "../helpers/coordination.mjs";
import { ready } from "../helpers/managed.mjs";
import { emptyProject } from "../helpers/packed.mjs";
import { mockDesktop, planningBase, planningFixture } from "../helpers/planning.mjs";

const bytes=root=>Object.fromEntries(readdirSync(root,{recursive:true}).sort()
  // Git может удалить временную блокировку фонового обслуживания между readdir и stat.
  .filter(name=>name!==join(".git","objects","maintenance.lock"))
  .filter(name=>statSync(join(root,name)).isFile()).map(name=>[name,readFileSync(join(root,name))]));

test("не наследовать возможность планирования от canImplement",async()=>{
  const {desktop,access,base}=await planningFixture();
  const cap=desktop.capabilities;
  for (const field of ["canPlan","canOpen","canDiscuss","canImplement","permissions","profileHash"]) {
    const saved=cap[field];
    delete cap[field];
    const result=await access();
    assert.equal(result.status,"BLOCKED",field);
    cap[field]=saved;
  }
  for (const field of ["planningCommand","checkCommand"]) {
    const saved=desktop[field];
    for (const command of [undefined,"missing-"+randomUUID(),"x; echo 1","./local"]) {
      desktop[field]=command;
      assert.equal((await access()).status,"BLOCKED");
    }
    desktop[field]=saved;
  }
  desktop.probe=()=>assert.fail();
  ready(await planningCliCapabilities(base));
  assert.deepEqual(desktop.calls,[]);
});

async function legacy(protocol) {
  const f=await localV2(), {root}=f, identity=gitIdentity(root);
  const scope=localRegistry(root,"repo").source, mode="declared";
  const binding={project:"repo",mode,active:true,source:scope,external:false};
  const state={project:"repo",mode,phase:"active",clones:[identity.clone],legacy:{},tracked:[],
    migrated:[],history:[],counters:{},bases:{},open:{},assignments:[]};
  const data={protocol,project:"repo",scope,version:1,state,operations:{init:{
    status:"READY",reasons:[],version:1,operationId:"init",kind:"init",scope,inputDigest:hash("init")}}};
  changeSlot(root,slot(identity,identity.location,true),()=>({value:{binding,checksum:hash([identity.clone,binding])}}));
  changeSlot(root,slot(identity,"repo"),()=>({value:{...data,digest:hash(data)}}));
  return f;
}

test("только подключённый реестр формата 3",async()=>{
  async function denied({cwd:root},reason,registry,status="BLOCKED") {
    const desktop=mockDesktop(root), before=bytes(root), snapshot=structuredClone(registry?.snapshots);
    const {base,access}=planningBase(root,{registry,desktop,...(reason==="FRESH" && {config:{schema:"strict"}})});
    for (const result of [await access(),await planningCliCapabilities(base)]) {
      assert.equal(result.status,status,reason);
      assert.deepEqual(result.reasons,[reason]);
    }
    assert.deepEqual(bytes(root),before);
    assert.deepEqual(registry?.snapshots,snapshot);
    assert.deepEqual(desktop.calls,[]);
  }
  await denied(emptyProject(),"FRESH");
  const old=await localV2();
  await denied(old,"LOCAL_V2");
  markProject(old.root);
  await denied(old,"INIT_REQUIRED");
  for (const protocol of [1,2]) await denied(await legacy(protocol),"LEGACY_REGISTRY");
  const local=await coordination();
  local.git("add","-A");
  local.git("switch","--detach","-q");
  await denied(local,"HEAD_REQUIRED");
  local.git("switch","main","-q");
  local.git("update-ref","-d","refs/heads/main");
  await denied(local,"HEAD_REQUIRED");
  const identity=gitIdentity(local.root);
  writeFileSync(join(identity.common,slot(identity,identity.location,true).file),"{}");
  await denied(local,"REGISTRY_UNAVAILABLE",undefined,"UNKNOWN");
  const remote=await coordination({external:true}), {registry}=remote;
  for (const phase of ["freeze","import","drain"]) {
    const {digest,...data}=await registry.read("repo");
    data.state.phase=phase;
    registry.snapshots.set("repo",{...data,digest:hash(data)});
    await denied(remote,"FROZEN",registry,"UNKNOWN");
  }
  registry.supportsV3Snapshot=false;
  await denied(remote,"REGISTRY_UNAVAILABLE",registry,"UNKNOWN");
  registry.supportsV3Snapshot=true;
  registry.read=async()=>{throw Error("offline")};
  await denied(remote,"REGISTRY_UNAVAILABLE",registry,"UNKNOWN");
});

test("ответ CLI должен совпадать по всем полям",async()=>{
  const {base,cli,respond,wrapper,access,desktop}=await planningFixture({external:true});
  assert.deepEqual(cli.value.actions,["preview","create","status","cancel","reconcile"]);
  const token=process.env.PLANSTAGE_UI_TOKEN;
  process.env.PLANSTAGE_UI_TOKEN="synthetic";
  try { ready(await access()); }
  finally {
    if (token===undefined) delete process.env.PLANSTAGE_UI_TOKEN;
    else process.env.PLANSTAGE_UI_TOKEN=token;
  }
  for (const [field,value] of Object.entries({...cli.value,extra:true})) {
    const bad=field==="actions"?[...value.slice(0,-1),"preview"]:typeof value==="number"?0:"changed";
    respond({...cli,value:{...cli.value,[field]:bad}});
    assert.notEqual((await access()).status,"READY",field);
  }
  respond({...cli,status:"UNKNOWN"});
  assert.equal((await access()).status,"UNKNOWN");
  wrapper('if(process.argv[2]!=="codex") process.exit(1);');
  assert.notEqual((await access()).status,"READY");
  wrapper('process.stdout.write(" ".repeat(32768)+'+JSON.stringify(JSON.stringify(cli))+');');
  assert.notEqual((await access()).status,"READY");
  assert.deepEqual(desktop.calls,[]);
  assert.equal((await base.api.managed.operations()).operations.length,0);
});

test("тайм-аут CLI прекращает проверку",async()=>{
  const {wrapper,access,desktop}=await planningFixture();
  wrapper('setInterval(()=>{},1000);');
  assert.equal((await access()).status,"UNKNOWN");
  assert.deepEqual(desktop.calls,[]);
});

test("источник того же ID изменился",async()=>{
  const {api,base,access,refreshCli,desktop}=await planningFixture();
  const prior=ready(await access()).value;
  assert.equal(prior.actorSource,"worktree");
  await api.workspace.selectActor(prior.actor);
  assert.throws(prior.guardActor);
  assert.throws(()=>checkPlanningOwner(base,prior));
  assert.notEqual((await access()).status,"READY");
  await refreshCli();
  assert.equal(ready(await access()).value.actorSource,"selected");
  assert.notEqual((await access(prior)).status,"READY");
  const identity=gitIdentity(base.root);
  writeFileSync(join(identity.common,actorSlot(identity).file),"{}");
  assert.equal((await access()).status,"UNKNOWN");
  assert.deepEqual(desktop.calls,[]);
});

test("после обнаруженной смены Alice → Bob → Alice вызов остановлен",async()=>{
  const {api,access,refreshCli,desktop}=await planningFixture();
  await api.workspace.selectActor("alice");
  await refreshCli();
  const scope=ready(await access()).value;
  desktop.probe=async()=>{
    await api.workspace.selectActor("bob");
    return desktop.capabilities;
  };
  await assert.rejects(scope.guard);
  await api.workspace.selectActor("alice");
  assert.throws(scope.guardActor);
  await assert.rejects(scope.guard);
  assert.deepEqual(desktop.calls,[]);
});

test("область поручения и изменяемый снимок",async()=>{
  const {root,access,base,desktop,git,options}=await planningFixture();
  const prior=ready(await access()).value;
  const {capabilities:cap}=desktop;
  for (const [key,value] of [["profileHash","c".repeat(64)],["permissions","other"]]) {
    const saved=cap[key];
    cap[key]=value;
    assert.notEqual((await access(prior)).status,"READY");
    cap[key]=saved;
  }
  const other=await planningFixture();
  assert.throws(()=>checkPlanningOwner(other.base,prior));
  assert.notEqual((await other.access(prior)).status,"READY");
  git("switch","-qc","changed");
  assert.notEqual((await access(prior)).status,"READY");
  git("switch","-q","main");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","Next","--allow-empty");
  const same=ready(await access({...prior,sentAt:1})).value;
  assert.notEqual((await access(prior)).status,"READY");
  assert.notEqual((await access({...prior,sentAt:1,phase:"writing"})).status,"READY");
  assert.equal(same.scopeDigest,prior.scopeDigest);
  assert.notEqual(same.contextDigest,prior.contextDigest);
  await assert.rejects(prior.guard);
  appendFileSync(join(root,"docs/plans/active/README.md"),"\n");
  await assert.rejects(same.guard);
  const updated=ready(await access()).value;
  assert.notEqual(updated.contextDigest,same.contextDigest);
  const provider={type:"gitlab",project:"example",inspect() {},toJSON(){assert.fail()}};
  for (const extra of [{provider},{hooks:{verifyChecks() {}}},{hooks:{verifySeries() {}}},{trusted:{schema:"strict"}}]) {
    const client=planningBase(root,{...options,...extra});
    assert.notEqual((await client.access()).status,"READY");
  }
  desktop.probe=()=>assert.fail();
  checkPlanningOwner(base,prior);
  assert.deepEqual(desktop.calls,[]);
});

test("под блокировкой допускается только собственная подтверждённая регистрация",async()=>{
  const {access,base,registry}=await planningFixture({external:true});
  const scope=ready(await access()).value;
  const attempt={operationId:randomUUID(),inputDigest:hash("input"),planId:"PLAN-20261214-CLOCK",
    revision:hash("plan"),issueSection:"goal",issueDigest:hash("issue")};
  const {operationId:id}=attempt;
  const original=await registry.read("repo"), {state,version}=structuredClone(original);
  await lockedAsync(base.root,async lock=>{
    await scope.guardWriting(attempt,"beforeRegister");
    const op=state.open[id]={operationId:id,inputDigest:attempt.inputDigest,kind:"builderCreate",plan:attempt.planId,
      actor:scope.actor,exclusive:true,localRevision:attempt.revision,worktree:getWorktreeId(lock)};
    attempt.registration={id:"open:"+hash(id),expectedVersion:version};
    ready(await registry.apply({project:"repo",kind:"open",...attempt.registration,inputDigest:hash(op),payload:{state}}));
    await scope.guardWriting(attempt,"beforeCommit");
    await assert.rejects(scope.guard);
    await assert.rejects(()=>scope.guardWriting({...attempt,revision:hash("changed")},"beforeCommit"));
    await assert.rejects(()=>scope.guardWriting({...attempt,registration:undefined},"beforeCommit"));
    const saved=await registry.read("repo");
    for (const patch of [{actor:"bob"},{worktree:hash("elsewhere")},{inputDigest:hash("other")}]) {
      const {digest,...altered}=structuredClone(saved);
      const forged=Object.assign(altered.state.open[id],patch);
      altered.operations[attempt.registration.id].inputDigest=hash(forged);
      registry.snapshots.set("repo",{...altered,digest:hash(altered)});
      await assert.rejects(()=>scope.guardWriting(attempt,"beforeCommit"),/REGISTRATION_CHANGED/);
    }
    registry.snapshots.set("repo",saved);
    const {digest,...changed}=await registry.read("repo");
    changed.state.tracked.push("PLAN-20261214-OTHER");
    registry.snapshots.set("repo",{...changed,digest:hash(changed)});
    await assert.rejects(()=>scope.guardWriting(attempt,"beforeCommit"));
  });
});

for (const action of ["guard","guardWriting"]) test(action+" замечает замену команды при последнем чтении реестра",async()=>{
  const {base,registry,desktop,access,executable}=await planningFixture({external:true});
  const scope=ready(await access()).value;
  const read=registry.read.bind(registry), probe=desktop.probe.bind(desktop);
  let afterProbe=false, changed=false;
  desktop.probe=async()=>{
    afterProbe=true;
    return probe();
  };
  registry.read=async project=>{
    const snapshot=await read(project);
    if (afterProbe && !changed) {
      changed=true;
      if (action==="guard") desktop.planningCommand="node";
      else appendFileSync(executable,"\n// updated\n");
    }
    return snapshot;
  };
  const attempt={operationId:randomUUID(),inputDigest:hash("input"),planId:"PLAN-20261214-CLOCK",
    revision:hash("plan"),issueSection:"goal",issueDigest:hash("issue")};
  await assert.rejects(action==="guard" ? scope.guard :
    ()=>lockedAsync(base.root,()=>scope.guardWriting(attempt,"beforeRegister")),/PLANNING_CLI_MISMATCH/);
  assert.equal(changed,true);
  assert.deepEqual(desktop.calls,[]);
});
