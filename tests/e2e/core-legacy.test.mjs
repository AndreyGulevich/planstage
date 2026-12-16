import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { manifest, temp } from "../helpers/packed.mjs";
import assert from "node:assert/strict";
import { MemoryRegistry, operation } from "../helpers/registry.mjs";
import { setup, request, ready } from "../helpers/managed.mjs";
import { seedRegistry } from "../helpers/coordination.mjs";
import { createPlanStage } from "../../dist/index.js";
import { readBinding, writeBinding } from "../../dist/storage/git-registry.js";
import {transfer} from "../../dist/application/transfer.js";
import { createRegistryReturn } from "../../dist/kernel/legacy/index.mjs";
import { appendFileSync, existsSync, readFileSync, writeFileSync, renameSync, symlinkSync } from "node:fs";
import { join,resolve } from "node:path";
import { fixture } from "./accept-fixture.mjs";
import { sections } from "../helpers/sections.mjs";
import { draft } from "../helpers/managed.mjs";
import { render, load, revisions } from "../../dist/kernel/document.mjs";
import { createMigration, migrationState } from "../../dist/kernel/legacy/index.mjs";
import { snapshotDigest as hash } from "../../dist/index.js";
import { initProject } from "../../dist/index.js";
import { fill } from "../helpers/enterprise-plan.mjs";
import { emptyProject } from "../helpers/packed.mjs";
import { decide } from "../../dist/kernel/decision/index.mjs";

async function pair() {
  const sources = [new MemoryRegistry("a"), new MemoryRegistry("b")];
  const clones = [];
  for (const [i, registry] of sources.entries()) {
    const {root} = setup();
    await seedRegistry(root,registry,{history:[{step:i}],counters:{sequence:9-i}});
    clones.push({root,source:registry.source});
  }
  return {
    project:"repo", operationId:"go", returnId:"back", participants:["a","b"], sources, clones,
    target:new MemoryRegistry("to"), restored:new MemoryRegistry("restored"),
    exclusive:true, compatible:async () => true,
  };
}

async function confirmTransfer(config) {
  const {digest,rollbackDigest}=ready(await createRegistryReturn(config).preview());
  Object.assign(config,{digest,rollbackDigest});
}

test("Отмена до freeze окончательна, включая потерю ответа и прежний путь transfer",async()=>{
  for(const interrupt of [true,false]) {
    const config=await pair(), {project,sources,target,clones}=config;
    await confirmTransfer(config);
    const original=clones.map(c=>readBinding(c.root));
    disconnect(sources[0],"drain");
    assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"UNKNOWN");
    if(interrupt) {
      disconnect(sources[0],"abort");
      assert.equal((await createRegistryReturn(config).rollback({digest:config.rollbackDigest})).status,"UNKNOWN");
      assert.notEqual((await createRegistryReturn(config).forward({digest:config.digest})).status,"READY");
    }
    const result=ready(await createRegistryReturn(config).rollback({digest:config.rollbackDigest}));
    assert.equal(result.cancelled,true);
    const after=await Promise.all(sources.map(s=>s.read(project)));
    assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"BLOCKED");
    assert.notEqual((await transfer(config)).status,"READY");
    const previous=await legacyClient();
    assert.notEqual((await previous.transfer(config)).status,"READY");
    assert.deepEqual(await Promise.all(sources.map(s=>s.read(project))),after);
    for(const row of after) assert.equal(row.state.phase,"active");
    assert.equal((await target.read(project)).version,0);
    assert.deepEqual(clones.map(c=>readBinding(c.root)),original);
  }
});

test("Для начала переноса необходим свежий отпечаток с верным направлением",async()=>{
  const config=await pair(), {project,sources}=config;
  await confirmTransfer(config);
  for(const digest of [undefined,config.rollbackDigest,"a".repeat(64)]) {
    assert.equal((await createRegistryReturn(config).forward({digest})).status,"BLOCKED");
    assert.equal((await sources[0].read(project)).version,1);
  }
  const op=operation("late",1,project);
  op.payload.state=(await sources[0].read(project)).state;
  ready(await sources[0].apply(op));
  assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"BLOCKED");
  assert.equal((await sources[0].read(project)).state.phase,"active");
});

test("Гонка первого freeze с отменой не замораживает второй источник",async()=>{
  const config=await pair(), {project,sources,target}=config;
  await confirmTransfer(config);
  const api=createRegistryReturn(config), apply=sources[0].apply.bind(sources[0]);
  sources[0].apply=async op=>{
    if(op.kind==="transfer:freeze") {
      sources[0].apply=apply;
      ready(await api.rollback({digest:config.rollbackDigest}));
    }
    return apply(op);
  };
  assert.notEqual((await api.forward({digest:config.digest})).status,"READY");
  for (const source of sources) assert.equal((await source.read(project)).state.phase,"active");
  assert.equal((await target.read(project)).version,0);
});

function disconnect(registry, phase) {
  const apply = registry.apply.bind(registry);
  registry.apply = async op => {
    const outcome = await apply(op);
    if (op.kind === "transfer:" + phase) {
      registry.apply = apply;
      throw Error("offline");
    }
    return outcome;
  };
}

let previousClient;
async function legacyClient() {
  if(previousClient) return previousClient;
  const archive=process.env.PLANSTAGE_0150_ARCHIVE;
  if(!archive) return {createPlanStage,initProject,transfer};
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),
    "5bbd3c4a04b84e97fc6aac050eae9483cca676fd0d02f7809323a5e46943789d");
  const dir=join(temp,"previous-0150");
  mkdirSync(dir);
  writeFileSync(join(dir,"package.json"),'{"private":true}');
  execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",
    resolve(archive)],{cwd:dir});
  const old=await import(pathToFileURL(join(dir,"node_modules/planstage/dist/index.js")));
  assert.equal(old.version,"0.15.0");
  previousClient=old;
  return previousClient;
}

test("Два клона продолжают прямой перенос и возврат после потери каждого ответа",async () => {
  const {createPlanStage:previous}=await legacyClient();
  for (const phase of ["drain","freeze","import","activate"]) {
    const config = await pair(), {sources,target,restored,clones,project} = config;
    const sourcePhase = ["drain","freeze"].includes(phase);
    await confirmTransfer(config);
    disconnect(sourcePhase ? sources[0] : target,phase);
    assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"UNKNOWN");
    ready(await createRegistryReturn(config).forward({digest:config.digest}));
    disconnect(sourcePhase ? target : restored,phase);
    assert.equal((await createRegistryReturn(config).rollback({digest:config.rollbackDigest})).status,"UNKNOWN");
    ready(await createRegistryReturn(config).rollback({digest:config.rollbackDigest}));
    ready(await createRegistryReturn(config).rollback({digest:config.rollbackDigest}));
    for (const registry of [...sources,target]) {
      const old = await registry.read(project);
      assert.equal(old.state.phase,"freeze");
      assert.equal((await registry.apply(operation("late",old.version,project))).status,"BLOCKED");
    }
    for (const {root} of clones) assert.equal(readBinding(root).source,restored.source);
    const after = await restored.read(project);
    assert.equal(after.state.counters.sequence,9);
    assert.deepEqual(after.state.history,[{step:0},{step:1}]);
    for (const source of [...sources,target]) {
      for (const [id,result] of Object.entries((await source.read(project)).operations))
        assert.deepEqual(after.state.imported[id],result);
    }
    const builder = previous({root:clones[0].root,registry:restored}).builder;
    const preset = request({key:"mine",composition:{actors:{count:"single",assignment:"self"}}});
    const save = {...preset,digest:ready(await builder.previewPreset(preset)).digest};
    ready(await builder.savePreset(save));
    ready(await builder.savePreset(save));
    assert.equal((await restored.read(project)).version,after.version+1);
    const peer = previous({root:clones[1].root,registry:restored});
    assert.ok((await peer.builder.catalog()).presets.some(p=>p.key==="mine"));
  }
});

test("Продолжение после смены одной привязки и отказ возврата при новой рабочей записи", async () => {
  const config = await pair(), {target,clones,project} = config;
  await confirmTransfer(config);
  const root = clones[1].root, original = readBinding(root);
  const apply = target.apply.bind(target);
  target.apply = async op => {
    if (op.kind !== "transfer:activate") return apply(op);
    target.apply = apply;
    writeBinding(root,original,readBinding(root));
    throw Error("offline");
  };
  assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"UNKNOWN");
  assert.notEqual(readBinding(root).source,readBinding(clones[0].root).source);
  ready(await createRegistryReturn(config).forward({digest:config.digest}));
  const snapshot = await target.read(project);
  const edit = operation("work",snapshot.version,project);
  edit.payload.state = {...snapshot.state,history:[{step:"new"}]};
  ready(await target.apply(edit));
  assert.equal((await createRegistryReturn(config).rollback({digest:config.rollbackDigest})).status,"BLOCKED");
  assert.equal((await target.read(project)).state.phase,"active");
  assert.equal(readBinding(root).source,target.source);
});

test("Без изоляции и испытанного обратного пути первый drain невозможен", async () => {
  const config = await pair();
  for (const patch of [{exclusive:false},{compatible:async()=>false},{returnId:"go"}]) {
    assert.equal((await createRegistryReturn({...config,...patch}).forward()).status,"BLOCKED");
    assert.equal((await config.sources[0].read(config.project)).version,1);
  }
  await confirmTransfer(config);
  disconnect(config.sources[0],"drain");
  assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"UNKNOWN");
  ready(await createRegistryReturn(config).rollback({digest:config.rollbackDigest}));
  for (const registry of config.sources) assert.equal((await registry.read(config.project)).state.phase,"active");
});


const migration = (root,extra={}) => createMigration({root,render,load,exclusive:true,...extra});
const reason = (result,code) => assert.ok(result.reasons.some(r=>r.code===code),JSON.stringify(result.reasons));

test("v2 verifying и Blocked сохранены, новая правка защищена даже при возврате", async t => {
  const {root,git,body,path,put,get} = fixture(t);
  const old = body.replace("** active","** verifying").replace("Committed","Blocked") +
    "\n<!-- заметка -->\n[ссылка](../active/a.md)\n";
  const location = path.replace("/active/","/verifying/");
  put(path,old);
  renameSync(join(root,path),join(root,location));
  const m = migration(root);
  const before = git("status","--short");
  const inspect = ready(await m.inspect({}));
  assert.equal(inspect.inventory.documents[0].version,2);
  const view = ready(await m.preview({}));
  assert.equal(git("status","--short"),before);
  const plan = view.plans[0];
  assert.equal(plan.status,"active");
  assert.equal(plan.phase,"verifying");
  assert.equal(plan.executionRestricted,true);
  assert.equal(plan.units[0].blocked,true);
  assert.equal(plan.legacy.status,"verifying");
  assert.equal(plan.delivery.provider,"git");
  assert.equal(plan.coordination.mode,"none");
  const input = {operationId:"install",digest:view.digest};
  reason(await migration(root,{exclusive:false}).apply(input),"EXCLUSIVE_ACCESS_REQUIRED");
  ready(await m.apply(input));
  ready(await migration(root).apply(input));
  assert.equal(migrationState(root).active,true);
  ready(await m.verify(input));
  assert.deepEqual(load(root,plan.id).plan,plan);
  const rollback = ready(await m.rollback({operationId:"install"}));
  const target = "docs/plans/"+plan.id+".md";
  appendFileSync(join(root,target),"Чужая правка");
  assert.equal((await m.verify(input)).status,"BLOCKED");
  assert.equal((await m.rollback({operationId:"install",digest:rollback.digest})).status,"BLOCKED");
  assert.match(get(target),/Чужая правка/);
  assert.equal(get(location),old);
});

test("История приёмки 1 и 2 проверяется старым клиентом и не становится новым подтверждением", async t => {
  for (const version of [1,2]) {
    const {api,root,id,options,get,put,git} = fixture(t);
    const {previewDigest} = await api.complete(id,options);
    await api.complete(id,{...options,dryRun:false,previewDigest});
    const {path,receipt} = api.receipt(id);
    if (version===1) {
      const {strategy,scope,checksum,previewDigest,observedAt,...record} = receipt;
      const body = {...record,version,rulesVersion:version};
      const files = [...body.files,{path,before:null,after:hash(body)}].sort((a,b)=>a.path<b.path?-1:1);
      const signed = {...body,observedAt,previewDigest:hash({action:"complete",inputDigest:body.inputDigest,
        reason:body.reason,date:body.date,files})};
      put(path,JSON.stringify({...signed,checksum:hash(signed)}));
    }
    const original = get(path), index = git("ls-files","--stage");
    const m = migration(root);
    const view = ready(await m.preview({}));
    assert.equal(view.inventory.receipts[0].version,version);
    assert.equal(view.inventory.receipts[0].historical,true);
    assert.equal(view.plans[0].receipts,undefined);
    ready(await m.apply({operationId:"closed",digest:view.digest}));
    const {digest} = ready(await m.rollback({operationId:"closed"}));
    ready(await m.rollback({operationId:"closed",digest}));
    assert.equal(migrationState(root).active,false);
    assert.equal(load(root,id),null);
    assert.equal(get(path),original);
    assert.equal(git("ls-files","--stage"),index);
    put(path,original.replace(receipt.resultRevision,"f".repeat(64)));
    assert.equal((await m.preview({})).status,"BLOCKED");
  }
});

test("Смешанный каталог v2–v4 сохраняет привязки, граф и правила, чужая область блокирует переход",async () => {
  const {root,run,create} = setup();
  const old = run(create);
  const registry = new MemoryRegistry("shared");
  const api = createPlanStage({root,registry});
  const registered = {path:old.path,scope:api.locate(old.id).scope};
  const v3 = {plan:"PLAN-20261214-CLOCK"};
  const text = api.render({id:v3.plan,title:"Clock",sections:sections(1),composition:{actors:{mode:"agent"}}});
  writeFileSync(join(root,"docs/plans/active/2026-12-14-clock.md"),text);
  await seedRegistry(root,registry,{legacy:{[old.id]:registered},tracked:[v3.plan]});
  const v4 = await draft(api.managed,{slug:"third",schemaVersion:4,
    composition:{preset:"batch",actors:{count:"multiple",assignment:"planned",owners:{"ST-01":"alice","ST-02":"bob"}}}});
  for (const previous of [{plan:v3.plan,revision:api.locate(v3.plan).revision},v4])
    ready(await api.managed.publishBasis(request(previous)));
  const m = migration(root,{registry});
  const view = ready(await m.preview({}));
  const plans = new Map(view.plans.map(p=>[p.id,p]));
  assert.equal(plans.get(old.id).legacy.registered,true);
  assert.equal(plans.get(v3.plan).legacy.version,3);
  assert.equal(plans.get(v4.plan).legacy.version,4);
  assert.equal(plans.get(v4.plan).coordination.mode,"planned");
  assert.equal(plans.get(v4.plan).units[0].owner,"alice");
  assert.deepEqual(plans.get(v4.plan).units[1].paths,["b.ts"]);
  assert.deepEqual(plans.get(v4.plan).legacy.links,api.model(v4.plan).plan.links);
  for (const [plan,actors] of [[v3.plan,["alice","joe"]],[v4.plan,["alice","joe"]]]) {
    const current = plans.get(plan);
    for (const actor of actors) {
      const prior = await api.next(plan,{actor});
      const candidate = decide({plan:current,action:"claim",unit:"ST-01",actor:{id:actor},
        policy:{coordination:current.coordination},facts:{
          permissions:{claim:!current.coordination.category || current.coordination.category===({alice:"agent",joe:"human"})[actor]},
          registry:{version:view.inventory.registry.version,entries:[]}}});
      assert.equal(candidate.status,prior.status,JSON.stringify({actor,prior,reasons:candidate.reasons}));
    }
  }
  ready(await m.apply({operationId:"all",digest:view.digest}));
  const snap = await registry.read("repo");
  const wrong = operation("switch",snap.version,"repo");
  wrong.payload.state = {...snap.state,legacy:{[old.id]:{...registered,scope:"other"}}};
  ready(await registry.apply(wrong));
  assert.notEqual((await m.verify({operationId:"all"})).status,"READY");
  assert.notEqual((await m.rollback({operationId:"all"})).status,"READY");
});

test("Подмена привязки, файла, пути или результата render не допускает переключения", async t => {
  const {root,id,path,get,put} = fixture(t);
  const m = migration(root), {digest} = ready(await m.preview({}));
  const input={operationId:"same",digest};
  const old=get(path);
  put(path,old+"\n");
  reason(await m.apply(input),"STALE_PREVIEW");
  put(path,old);
  const target="docs/plans/"+id+".md";
  const lossy=migration(root,{render:p=>render({...p,units:[],checks:[]})});
  const bad = ready(await lossy.preview({}));
  assert.notEqual((await lossy.apply({operationId:"loss",digest:bad.digest})).status,"READY");
  assert.ok(!existsSync(join(root,target)));
  const unsafe=migration(root,{render:()=>({"../outside.md":"oops"})});
  assert.equal((await unsafe.preview({})).status,"BLOCKED");
  symlinkSync(join(root,path),join(root,target));
  assert.notEqual((await m.apply(input)).status,"READY");
  assert.equal(get(path),old);
});


test("draftsOnly сохраняет право редактирования без полномочий назначать и работать",async()=>{
  const {root,api,m} = setup();
  const options = {importDrafts:true};
  const scan = await initProject(root,{...options,dryRun:true});
  ready(scan.registry);
  ready((await initProject(root,{...options,revision:scan.revision})).registry);
  const old = await draft(m);
  const plan = ready(await migration(root).preview({})).plans[0];
  assert.equal(plan.status,"draft");
  assert.equal(plan.legacy.draftsOnly,true);
  assert.notEqual((await api.managed.claim(request({...old,stage:"ST-01"}))).status,"READY");
  for (const action of ["claim","assign","implement"]) {
    const current = decide({plan,unit:"ST-01",action});
    assert.equal(current.status,"BLOCKED");
    reason(current,"DRAFTS_ONLY");
  }
  await checkReturn(root,plan.id,"drafts-only");
});

async function checkReturn(root,id,operationId) {
  const {createPlanStage:previous}=await legacyClient();
  const source=previous({root}).locate(id);
  const core=createPlanStageCore({root,migration:{exclusive:true},legacyAdmission:()=>({status:"READY",reasons:[]})});
  const {digest}=ready(await core.migration.preview());
  ready(await core.migration.apply({digest,operationId}));
  ready(await core.migration.verify({digest,operationId}));
  const rollback=ready(await core.migration.rollback({operationId}));
  ready(await core.migration.rollback({operationId,digest:rollback.digest}));
  assert.equal(load(root,id),null);
  assert.equal(previous({root}).locate(id).text,source.text);
}

test("C13. Возврат verifying и Blocked сохраняет исходник прежнего клиента",async t=>{
  const {root,put,id,path,body}=fixture(t);
  put(path,body.replace("** active","** verifying").replace("Committed","Blocked"));
  renameSync(join(root,path),join(root,path.replace("/active/","/verifying/")));
  await checkReturn(root,id,"restricted-return");
});

async function ownerProject({initProject,createPlanStage}) {
  const {cwd:root,git} = emptyProject();
  const project = "https://git.example.test/team/owner";
  git("remote","add","origin",project);
  git("update-ref","refs/remotes/origin/next","HEAD");
  await initProject(root,{schema:"enterprise",agents:[],projectId:"test"});
  appendFileSync(join(root,".planstage/config.yaml"),"\ncoordination: {mode: single-owner}\n");
  function commit() {
    git("add","-A");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","fixture");
    return git("rev-parse","HEAD");
  }
  const start = commit();
  const facts = {user:10,approvers:[20]};
  const provider = {type:"gitlab",project,currentUser:async()=>({id:facts.user})};
  const api = createPlanStage({root,provider});
  const created = ready(await api.create({name:"Таймер",slug:"timer",issue:"TEST-1",
    composition:{strategy:{delivery:"mr",target:"next"}}}));
  const path = join(root,created.path);
  const planText = fill(readFileSync(path,"utf8"),{draft:true,project});
  writeFileSync(path,planText);
  const directory = join(root,"docs/feature-assets/timer/mr");
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,"plan.md"),"## Паспорт\n\n- ID плана — "+created.id+
    "\n- Операция — создание\n- MR плана — Ожидается после открытия\n");
  const mergedSha = commit();
  git("update-ref","refs/remotes/origin/next",mergedSha);
  const body = planText.replace("codex/plan-timer","codex/plan-timer !1 "+mergedSha);
  writeFileSync(path,body);
  provider.capture = async ()=>({projectId:7,targetSha:facts.tip??mergedSha,planTargetSha:facts.target??facts.tip??mergedSha,
    planText,deletions:[],sources:[{mr:project+"/-/merge_requests/1",stage:"plan",source:"codex/plan-timer",
      author:10,approvers:facts.approvers,target:"next",headSha:mergedSha,mergedSha,baseSha:start,start,
      pipeline:{sha:mergedSha,id:1,status:facts.pipeline??"success"}}]});
  const verifyOwner = async proof=>{
    assert.equal(proof.owner,10);
    assert.deepEqual(proof.targets,{next:facts.tip??mergedSha});
    return {status:"READY",digest:hash(proof)};
  };
  return {root,provider,verifyOwner,path,body,start,facts,git};
}

test("C13. Сравнение владельца, другого пользователя и явного отсутствия подтверждения",async()=>{
  const previous=await legacyClient();
  const {root,provider,verifyOwner}=await ownerProject(previous);
  const {project,plans:[plan]}=ready(await migration(root,{provider,verifyOwner}).preview());
  const owner={id:"10",project,server:"git.example.test",kind:"human",source:"gitlab",authorized:true};
  const other={...owner,id:"20"};
  const before=previous.createPlanStage({root,provider:{type:"gitlab",project:provider.project}});
  const noActor=await before.eligibility(plan.id,"ST-01",undefined,{actor:""});
  assert.equal(noActor.status,"BLOCKED");
  assert.equal((await before.eligibility(plan.id,"ST-01",undefined,{actor:owner.id})).status,"UNKNOWN");
  const preview=legacyAdmission=>createPlanStageCore({root,identify:()=>owner,
    migration:{provider,verifyOwner,comparisonActor:other},policy:{coordination:{server:owner.server}},
    legacyAdmission,observe:()=>({owner:{...owner,generation:plan.generation,revision:revisions(plan).intent}})
  }).migration.preview();
  const readyView=ready(await preview(()=>({status:"READY",reasons:[]})));
  const rows=readyView.inventory.admissions.checks.filter(row=>row.action==="begin" && row.unit==="ST-01");
  assert.deepEqual(rows.map(row=>[row.actor.id,row.before,row.after]),
    [["10","READY","READY"],["20","BLOCKED","BLOCKED"],["",noActor.status,"BLOCKED"]]);
  const offline=await preview(()=>({status:"UNKNOWN",reasons:[]}));
  assert.equal(offline.status,"UNKNOWN");
  reason(offline,"ADMISSION_UNPROVEN");
  assert.equal(load(root,plan.id),null);
});

test("v4 с владельцем переносит согласование только при проверяемой эквивалентности",async()=>{
  const {root,provider,verifyOwner,path,body,start,facts,git}=await ownerProject({initProject,createPlanStage});
  const m = migration(root,{provider,verifyOwner});
  const preview = ready(await m.preview({}));
  assert.equal(preview.plans[0].coordination.mode,"single-owner");
  assert.equal(preview.plans[0].status,"active");
  const owner={id:"10",project:preview.project,server:"git.example.test",kind:"human",source:"gitlab",authorized:true};
  const inspectOwner=actor=>createPlanStageCore({root,actor,migration:{provider,verifyOwner,comparisonActor:{...owner,id:"20"}},
    policy:{coordination:{server:owner.server}},legacyAdmission:()=>({status:"READY",reasons:[]}),
    observe:({plan})=>({owner:{...owner,generation:plan.generation,revision:revisions(preview.plans[0]).intent}})
  }).migration.preview();
  const qualified=await inspectOwner(owner);
  assert.equal(qualified.status,"READY",JSON.stringify([qualified.reasons,qualified.inventory?.admissions]));
  assert.ok(qualified.inventory.admissions.checks.some(c=>c.action==="begin" && c.before==="READY" && c.after==="READY"));
  assert.ok(qualified.inventory.admissions.checks.some(c=>c.action==="begin" && c.before==="BLOCKED" && c.after==="BLOCKED"));
  assert.ok(qualified.inventory.admissions.checks.some(c=>c.action==="begin" && c.actor.id==="20" && c.after==="BLOCKED"));
  assert.notEqual((await inspectOwner({...owner,id:"20"})).status,"READY");
  assert.notEqual((await inspectOwner({id:"local"})).status,"READY");
  reason(await migration(root,{provider}).preview({}),"OWNER_APPROVAL_REQUIRED");
  facts.user = 20;
  reason(await m.preview({}),"NOT_PLAN_OWNER");
  writeFileSync(path,body.replace("owner: 10","owner: 20"));
  assert.notEqual((await m.preview({})).status,"READY");
  writeFileSync(path,body);
  facts.user = 10;
  facts.target = start;
  assert.notEqual((await m.preview({})).status,"READY");
  delete facts.target;
  const input = {operationId:"owned",digest:preview.digest};
  ready(await m.apply(input));
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Unrelated","--allow-empty");
  const prior=git("rev-parse","refs/remotes/origin/next");
  facts.tip=git("rev-parse","HEAD");
  git("update-ref","refs/remotes/origin/next",facts.tip);
  reason(await m.verify(input),"MIGRATION_SOURCE_CHANGED");
  git("update-ref","refs/remotes/origin/next",prior);
  delete facts.tip;
  ready(await m.verify(input));
  facts.pipeline="canceled";
  assert.notEqual((await m.verify(input)).status,"READY");
  delete facts.pipeline;
  const capture=provider.capture;
  provider.capture=async()=>{throw Error("CI unavailable")};
  assert.equal((await m.verify(input)).status,"UNKNOWN");
  provider.capture=capture;
  facts.approvers = [10];
  assert.notEqual((await m.verify(input)).status,"READY");
});

test("Поставки v2 сохраняют провайдера и обязательность отдельных свидетельств",async t=>{
  for (const [type,method,provider] of [["local","commit","git"],["manual","manual","manual"],
    ["gitlab","mr","gitlab"],["github","pr","github"]]) {
    const {root} = fixture(t,type);
    const {delivery} = ready(await migration(root).preview({})).plans[0];
    assert.equal(delivery.provider,provider);
    assert.equal(delivery.method,method);
    assert.equal(delivery.strategy,type==="manual"?"manual":"stage");
    assert.equal(delivery.distinctPerStage,true);
  }
});

test("Потеря первого freeze завершается возвратом с сохранением старого результата операции",async()=>{
  const config = await pair(), {sources,clones,restored,project} = config;
  const root = clones[0].root;
  const old = createPlanStage({root,registry:sources[0]}).builder;
  const preset = request({key:"before",composition:{actors:{count:"single",assignment:"self"}}});
  const save = {...preset,digest:ready(await old.previewPreset(preset)).digest};
  const saved = ready(await old.savePreset(save));
  await confirmTransfer(config);
  disconnect(sources[0],"freeze");
  assert.equal((await createRegistryReturn(config).forward({digest:config.digest})).status,"UNKNOWN");
  ready(await createRegistryReturn(config).rollback({digest:config.rollbackDigest}));
  const version = (await restored.read(project)).version;
  const current = createPlanStage({root,registry:restored}).builder;
  assert.deepEqual(ready(await current.savePreset(save)),saved);
  assert.notEqual((await current.savePreset({...save,actor:"bob"})).status,"READY");
  assert.equal((await restored.read(project)).version,version);
});

test("Прерванное переключение не открывает запись и допускает возобновление только тем же субъектом",async t=>{
  const {root,id} = fixture(t);
  const actor = {id:"one"};
  const m = migration(root,{actor,load:(dir,id)=>{
    if (dir.endsWith(".candidate")) return load(dir,id);
    throw Error("offline");
  }});
  const {digest} = ready(await m.preview({}));
  const input = {operationId:"retry",digest};
  assert.equal((await m.apply(input)).status,"UNKNOWN");
  assert.equal(migrationState(root).status,"BLOCKED");
  reason(await migration(root,{actor:{id:"two"}}).apply(input),"OPERATION_CONFLICT");
  assert.equal(load(root,id).plan.version,5);
  const restored = migration(root,{actor});
  const result = ready(await restored.apply(input));
  assert.equal(migrationState(root).active,true);
  writeFileSync(result.backup,"{}");
  reason(await restored.rollback({operationId:input.operationId}),"BACKUP_MISMATCH");
  assert.equal(load(root,id).plan.id,id);
});

test("Новая запись непосредственно перед обратным drain оставляет цель действующей",async()=>{
  const config = await pair(), {target,project} = config;
  await confirmTransfer(config);
  ready(await createRegistryReturn(config).forward({digest:config.digest}));
  const read = target.read.bind(target);
  let count = 0;
  target.read = async p=>{
    if (++count===4) {
      const current = await read(p);
      const op = operation("live",current.version,p);
      op.payload.state = {...current.state,history:[...current.state.history,{work:true}]};
      ready(await target.apply(op));
    }
    return read(p);
  };
  assert.notEqual((await createRegistryReturn(config).rollback({digest:config.rollbackDigest})).status,"READY");
  const latest = await read(project);
  assert.equal(latest.state.phase,"active");
  assert.ok(latest.state.history.at(-1).work);
});

test("Повреждение установки и отсутствие внешней привязки не открывают локальную миграцию v2",async()=>{
  const {root,run,create,api} = setup();
  const old = run(create), legacy = {[old.id]:{path:old.path,scope:api.locate(old.id).scope}};
  const registry = new MemoryRegistry("external");
  await seedRegistry(root,registry,{legacy});
  const unavailable = await migration(root).inspect({});
  assert.notEqual(unavailable.status,"READY");
  assert.deepEqual(unavailable.plans,[]);
  const m = migration(root,{registry});
  ready(await m.preview({}));
  appendFileSync(join(root,"docs/plans/active/_feature-template.md"),"изменение");
  reason(await m.preview({}),"INSTALLATION_CHANGED");
});

test("Прежний клиент: чтение после перехода, запрет записи вплоть до возврата",async t=>{
  const {root,api,id,path,get} = fixture(t);
  const old = get(path), edit = {revision:api.locate(id).revision,section:"goal",input:"Снова в работе"};
  const m = migration(root);
  const input = {operationId:"lock",digest:ready(await m.preview({})).digest};
  ready(await m.apply(input));
  for (const client of [api,createPlanStage({root})]) {
    assert.equal(client.locate(id).text,old);
    assert.ok(client.list().some(plan=>plan.id===id));
    const result = await client.write(id,edit);
    assert.equal(result.status,"BLOCKED");
    assert.deepEqual(result.reasons,["MIGRATION_REQUIRED"]);
    assert.equal(get(path),old);
  }
  const preview = ready(await m.rollback({operationId:"lock"}));
  ready(await m.rollback({operationId:"lock",digest:preview.digest}));
  assert.equal((await api.write(id,edit)).changed,true);
  assert.match(get(path),/Снова в работе/);
});

test("Прерванный перенос закрывает старые операции реестра, конструктора и Desktop",async()=>{
  const {root,api} = setup();
  const registry = await seedRegistry(root);
  const doc = await draft(api.managed);
  const preset = request({key:"mine",composition:{actors:{count:"single",assignment:"self"}}});
  const save = {...preset,digest:ready(await api.builder.previewPreset(preset)).digest};
  const m = migration(root,{load:(directory,id)=>{
    if (directory.endsWith(".candidate")) return load(directory,id);
    throw Error("offline");
  }});
  const input = {operationId:"stopped",digest:ready(await m.preview({})).digest};
  assert.equal((await m.apply(input)).status,"UNKNOWN");
  assert.equal(migrationState(root).status,"BLOCKED");
  const latest = await registry.read("repo");
  for (const result of [await api.managed.publishBasis(request(doc)),await api.builder.savePreset(save),
    await api.planning.send({}),await api.codex.send({}),await registry.apply(operation("late",latest.version,"repo"))]) {
    assert.equal(result.status,"BLOCKED");
    assert.deepEqual(result.reasons,["MIGRATION_REQUIRED"]);
  }
  assert.deepEqual(await registry.read("repo"),latest);
  assert.equal(api.locate(doc.plan).revision,doc.revision);
  const rollback = ready(await m.rollback({operationId:input.operationId}));
  ready(await m.rollback({operationId:input.operationId,digest:rollback.digest}));
  ready(await api.managed.publishBasis(request(doc)));
});

import {createPlanStageCore} from "../../dist/index.js";

test("Перенос доступен новому клиенту — неизвестное поле и запрет чтения блокируют переключение",async t=>{
  const {root,put,id,api}=fixture(t);
  put(".planstage/core.yaml","version: 3\nproject: test\nunknownField: true\n");
  const invalid=await migration(root).preview();
  assert.equal(invalid.status,"BLOCKED");
  reason(invalid,"CONFIG_INVALID");
  assert.equal(api.locate(id).id,id);
  put(".planstage/core.yaml","version: 3\nproject: test\n");
  const candidate=createPlanStageCore({root,migration:{exclusive:true},
    observe:({plan})=>({permissions:{read:plan.id!==id,migrate:true}})});
  const denied=await candidate.migration.preview();
  assert.equal(denied.status,"BLOCKED");
  for(const result of [denied,await candidate.migration.inspect()]) {
    assert.equal(result.status,"BLOCKED");
    assert.ok(!JSON.stringify(result).includes(id));
  }
  assert.equal(migrationState(root).active,false);
  assert.equal(load(root,id),null);
});

test("Публичная запись сохраняет draftsOnly даже при положительном ответе адаптера",async()=>{
  const {root,m}=setup();
  const options={importDrafts:true};
  const scan=await initProject(root,{...options,dryRun:true});
  ready((await initProject(root,{...options,revision:scan.revision})).registry);
  const {plan:id}=await draft(m);
  const api=createPlanStageCore({root,migration:{exclusive:true},legacyAdmission:()=>({status:"READY",reasons:[]})});
  const {digest}=ready(await api.migration.preview());
  ready(await api.migration.apply({operationId:"drafts",digest}));
  for(const action of ["activate","claim","finish"]) {
    const input={id,action,operationId:"test-"+action,...(action!=="activate"&&{unit:"ST-01"})};
    assert.equal((await api.preview(input)).status,"BLOCKED",action);
    assert.equal((await api.apply({...input,digest})).status,"BLOCKED",action);
  }
  const input={id,action:"revise",change:{title:"Другой заголовок"},reason:"Уточнение",operationId:"edit"};
  const edit=ready(await api.preview(input));
  ready(await api.apply({...input,digest:edit.digest}));
  const current=ready(await api.read({id,action:"status"}));
  assert.equal(current.plan.status,"draft");
  assert.equal(current.plan.title,input.change.title);
  assert.equal(current.plan.legacy.draftsOnly,true);
  const tampered=structuredClone(current.plan);
  tampered.legacy.draftsOnly=false;
  for(const [name,text] of Object.entries(render(tampered))) writeFileSync(join(root,name),text);
  assert.notEqual((await api.preview({action:"activate",id})).status,"READY");
});

test("Авторский заголовок перед блоком и полный резерв AGENTS.md",async()=>{
  const {cwd:root}=emptyProject();
  const path=join(root,"AGENTS.md");
  writeFileSync(path,"# Правила команды\r\n\r\n");
  ready((await initProject(root,{schema:"strict",agents:["codex"]})).registry);
  const old=createPlanStage({root});
  ready(await old.create({name:"Clock",issue:"TEST-1",slug:"clock",base:"main"}));
  appendFileSync(path,"\r\nРучной текст\r\n");
  const original=readFileSync(path,"utf8");
  const m=migration(root);
  ready(await m.inspect());
  const api=createPlanStageCore({root});
  const doctor=ready(await api.read({action:"doctor"}));
  assert.ok(doctor.inventory.documents.length);
  assert.deepEqual(doctor.pending,[]);
  assert.deepEqual(doctor.issues,[]);
  assert.ok(doctor.nextActions.length);
  const {digest}=ready(await m.preview());
  const result=ready(await m.apply({operationId:"header",digest}));
  const files=JSON.parse(readFileSync(result.backup,"utf8")).files;
  assert.equal(Buffer.from(files.find(f=>f.path==="AGENTS.md").bytes,"base64").toString(),original);
  writeFileSync(path,original.replace("<!-- planstage:start -->","<!-- planstage:start --> правка"));
  reason(await m.inspect(),"INSTALLATION_CHANGED");
  assert.equal((await api.read({action:"doctor"})).status,"BLOCKED");
});

test("Известный допуск прежнего клиента сопоставляется с рабочим началом после переноса",async t=>{
  const {root,put,id,path,body,api}=fixture(t);
  put(path,body.replace(/[a-f0-9]{40} \| Committed/,"- | Pending").replace("Passed","Pending"));
  ready(await api.eligibility(id,"ST-01"));
  const {coreMigration}=await import("../../dist/index.js");
  const unproven=await coreMigration.createMigration({root}).preview();
  assert.equal(unproven.status,"UNKNOWN");
  assert.equal(unproven.inventory.admissions.differences[0].before,"READY");
  const {createExtensions}=await import("../../dist/index.js");
  let calls=0;
  const extensions=createExtensions({modules:[{id:"hook",kind:"report",capabilities:["beforeStage"],
    version:"1",apiVersion:1,invoke:()=>{calls++;return {status:"READY",reasons:[]}}}],
    hooks:[{id:"one",module:"hook",event:"beforeStage",mode:"required",executor:"auto"}]});
  const open=status=>createPlanStageCore({root,extensions,migration:{exclusive:true},legacyAdmission:()=>({status,reasons:[]})});
  const denied=await open("BLOCKED").migration.preview();
  assert.equal(denied.status,"BLOCKED");
  reason(denied,"ADMISSION_CHANGED");
  assert.equal(load(root,id),null);
  const core=open("READY");
  const view=ready(await core.migration.preview());
  assert.deepEqual(view.inventory.admissions.differences,[]);
  const request={operationId:"install-active",digest:view.digest};
  ready(await core.migration.apply(request));
  ready(await core.migration.verify(request));
  ready(await core.preview({action:"begin",id,unit:"ST-01"}));
  const result=ready(await core.read({id,action:"status"}));
  assert.equal(result.delivery.status,"UNKNOWN");
  reason(result.delivery,"DELIVERY_REQUIRED");
  assert.equal(result.next.id,"ST-01");
  const input={id,action:"begin",unit:"ST-01"};
  const {operationId,digest}=ready(await core.preview(input));
  assert.equal(calls,0);
  ready(await core.apply({...input,operationId,digest}));
  assert.equal(calls,1);
  const refused=await core.migration.rollback({operationId:request.operationId});
  assert.equal(refused.status,"BLOCKED");
  reason(refused,"MIGRATION_SOURCE_CHANGED");
});

test("Doctor показывает исходную версию, сообщает о повреждении конфигурации и оставляет Git без правок",async t=>{
  const {root,put,id,git}=fixture(t);
  const api=createPlanStageCore({root});
  const before=git("status","--short");
  const bin=resolve("bin/planstage.mjs");
  const output=execFileSync(process.execPath,[bin,"core","doctor","--json"],{cwd:root,input:"{}"});
  const view=ready(JSON.parse(output));
  assert.equal(view.inventory.documents[0].id,id);
  assert.equal(view.inventory.documents[0].version,2);
  assert.equal(git("status","--short"),before);
  put(".planstage/core.yaml","version: 3\nproject: test\nunsupported: true\n");
  const broken=await api.read({action:"doctor"});
  assert.equal(broken.status,"BLOCKED");
  assert.ok(broken.issues?.some(issue=>issue.code==="CONFIG_INVALID"));
  assert.ok(broken.nextActions.length);
});

import {interrupted} from "./core-document-faults.mjs";

test("Две копии сохраняют оба исходника при обрыве каждой записи и возврата",async t=>{
  const {root,put,id,body,api,git,commit}=fixture(t);
  const second=api.create({name:"Clock",issue:"TEST-1",slug:"clock",base:"main"});
  put(second.path,body.replaceAll(id,second.id).replace("# Test","# Clock"));
  git("add","-A");
  commit();
  const clone=join(temp,"migration-clone");
  execFileSync("git",["clone","-q","--no-local",root,clone]);
  const {createPlanStage:previous}=await legacyClient();
  for(const [index,directory] of [root,clone].entries()) {
    const operationId="restart-"+index;
    const open=()=>createPlanStageCore({root:directory,migration:{exclusive:true}}).migration;
    const {digest,targets}=ready(await open().preview());
    const input={operationId,digest};
    assert.equal(targets.length,2);
    await interrupted(directory,index+1,()=>open().apply(input));
    assert.equal(migrationState(directory).status,"BLOCKED");
    ready(await open().apply(input));
    ready(await open().verify(input));
    const rollback=ready(await open().rollback({operationId}));
    const request={operationId,digest:rollback.digest};
    await interrupted(directory,index+1,()=>open().rollback(request));
    assert.equal(migrationState(directory).status,"BLOCKED");
    ready(await open().rollback(request));
    assert.equal(migrationState(directory).active,false);
    const original=previous({root:directory});
    assert.equal(original.locate(id).text,body);
    assert.ok(original.locate(second.id).text.includes(second.id));
    assert.ok(targets.every(path=>!existsSync(join(directory,path))));
  }
});

test("Перенесённый verifying требует сохранённой корректировки, Blocked требует возобновления",async t=>{
  const {root,put,id,path,body}=fixture(t);
  put(path,body.replace("** active","** verifying").replace("Committed","Blocked"));
  renameSync(join(root,path),join(root,path.replace("/active/","/verifying/")));
  const api=createPlanStageCore({root,migration:{exclusive:true},legacyAdmission:()=>({status:"READY",reasons:[]})});
  const {digest}=ready(await api.migration.preview());
  ready(await api.migration.apply({operationId:"restricted",digest}));
  const begin=()=>api.preview({id,action:"begin",unit:"ST-01"});
  reason(await begin(),"EXECUTION_RESTRICTED");
  const source=load(root,id);
  const tampered=structuredClone(source.plan);
  delete tampered.phase;
  delete tampered.executionRestricted;
  for(const [name,text] of Object.entries(render(tampered))) writeFileSync(join(root,name),text);
  reason(await begin(),"EXECUTION_RESTRICTED");
  for(const [name,text] of Object.entries(source.files)) writeFileSync(join(root,name),text);
  async function change(input) {
    const {digest,operationId}=ready(await api.preview({id,...input}));
    ready(await api.apply({id,...input,digest,operationId}));
  }
  await change({action:"revise",reason:"Нужна доработка",change:{title:"Возврат"},returnToWork:true});
  reason(await begin(),"UNIT_BLOCKED");
  await change({action:"resume",unit:"ST-01",reason:"Причина устранена"});
  ready(await begin());
});

test("Ревью. Журнал переноса в каталоге и диагностике скрывает закрытый план",async t=>{
  const {root,put,id,path,body}=fixture(t);
  put(path,body.replace(/[a-f0-9]{40} \| Committed/,"- | Pending").replace("Passed","Pending"));
  let hidden=false;
  const core=createPlanStageCore({root,migration:{exclusive:true},legacyAdmission:()=>({status:"READY",reasons:[]}),
    observe:({plan})=>({permissions:{read:!hidden||plan.id!==id,migrate:true}})});
  const {digest}=ready(await core.migration.preview());
  const input={operationId:"transfer-"+id,digest};
  const applied=ready(await core.migration.apply(input));
  assert.ok(ready(await core.read()).migration.ids.includes(id));
  hidden=true;
  for(const action of ["list","explore","doctor"])
    assert.ok(!JSON.stringify(await core.read({action})).includes(id),action);
  const retry=await core.migration.apply(input);
  assert.notEqual(retry.status,"READY");
  assert.ok(!JSON.stringify(retry).includes(id));
  hidden=false;
  assert.deepEqual(ready(await core.migration.apply(input)),applied);
});

test("Сверка сохраняет вместе недоказанный допуск и установленное расхождение",async()=>{
  const {compareAdmissions}=await import("../../dist/kernel/legacy/parity.mjs");
  const result=await compareAdmissions({subjects:["changed","unproven"],
    legacy:()=>({status:"READY"}),core:({subject})=>({status:subject==="changed"?"BLOCKED":"UNKNOWN"})});
  assert.equal(result.status,"BLOCKED");
  reason(result,"ADMISSION_CHANGED");
  reason(result,"ADMISSION_UNPROVEN");
  const unknown=()=>({status:"UNKNOWN"});
  const pair=await compareAdmissions({subjects:[{id:"offline"}],legacy:unknown,core:unknown});
  assert.equal(pair.status,"UNKNOWN");
  assert.deepEqual(pair.differences,[{id:"offline",before:"UNKNOWN",after:"UNKNOWN"}]);
});

import {runConsumerTrial} from "../qualification/consumer.mjs";
import {trialExitCode} from "../qualification/run.mjs";

async function consumerFixture() {
    const previous=await legacyClient();
    const projects=await Promise.all([ownerProject(previous),ownerProject(previous)]);
    const {project}=ready(await migration(projects[0].root).inspect());
    const owner={id:"10",project,server:"git.example.test",kind:"human",source:"gitlab",authorized:true};
    const actors={owner,other:{...owner,id:"20"}};
    const copies=projects.map(({root,provider,verifyOwner})=>({root,disposable:true,verifyOwner,
      providers:{owner:provider,other:{...provider,currentUser:async()=>({id:20})}}}));
    const allow=copies.flatMap(({root})=>["migrate.apply","migrate.rollback"].map(effect=>({effect,target:root,disposable:true})));
    const trial={copies,allow,actors,environment:"local",packageDigest:createHash("sha256")
        .update(readFileSync(join(temp,manifest.filename))).digest("hex"),
      previous:join(temp,"previous-0150/node_modules/planstage"),candidate:join(temp,"node_modules/planstage"),
      observe:({plan})=>plan.id?{owner:{...owner,generation:plan.generation,revision:revisions(plan).intent}}:{},
      legacyAdmission:({previous,plan,unit,actor,action})=>action==="status"?
        {status:previous.locate(plan.id)?.revision===plan.legacy.revision?"READY":"BLOCKED",reasons:[]}:
        previous.eligibility(plan.id,unit,undefined,{actor:actor.id})};
    return {trial,projects};
}

test("Ревью репетиции. Отсутствие стенда или клиента оставляет открытое ограничение",async()=>{
  const packageDigest="a".repeat(64);
  const copies=[emptyProject(),emptyProject()].map(({cwd:root})=>({root,disposable:true}));
  for(const options of [{},{copies:[]},{copies},{copies,observe:()=>({}),legacyAdmission:()=>({status:"UNKNOWN"})}]) {
    const {cases}=await runConsumerTrial({packageDigest,...options});
    assert.equal(trialExitCode(cases),2);
    assert.equal(cases[0].actual,"UNKNOWN");
    assert.ok(cases[0].limitations.length);
  }
});

test("Ревью репетиции. Смешанный отказ передаёт оба кода",
  {skip:!process.env.PLANSTAGE_0150_ARCHIVE},async()=>{
    const {trial}=await consumerFixture();
    const legacyAdmission=scope=>scope.action==="begin"?
      {status:scope.unit==="ST-01"?"BLOCKED":"UNKNOWN",reasons:[]}:trial.legacyAdmission(scope);
    const {cases}=await runConsumerTrial({...trial,legacyAdmission});
    assert.equal(trialExitCode(cases),1);
    assert.deepEqual(cases.at(-1).reasons,["ADMISSION_CHANGED","ADMISSION_UNPROVEN"]);
  });

test("Ревью репетиции. Потеря ответа после записи не оставляет незавершённый перенос",
  {skip:!process.env.PLANSTAGE_0150_ARCHIVE},async()=>{
    const {trial}=await consumerFixture();
    const {root,providers}=trial.copies[0];
    const capture=providers.owner.capture;
    let interrupted=false;
    providers.owner.capture=async(...args)=>{
      if(!interrupted && migrationState(root).phase==="writing") {
        interrupted=true;
        throw Error("offline");
      }
      return capture(...args);
    };
    const {cases,rollback}=await runConsumerTrial(trial);
    assert.ok(interrupted);
    assert.equal(trialExitCode(cases),2);
    assert.deepEqual(rollback,["READY"]);
    assert.equal(cases.find(c=>c.scenario==="copy-1.apply").effects,1);
    assert.equal(cases.at(-1).scenario,"copy-1.restore");
    assert.equal(cases.at(-1).actual,"READY");
    assert.equal(migrationState(root).status,"READY");
    assert.equal(migrationState(root).active,false);
    assert.ok(!existsSync(join(trial.copies[1].root,".git/planstage-v5")));
  });

test("Ревью репетиции. Ошибка сверки одной копии не скрывает незавершённый возврат другой",
  {skip:!process.env.PLANSTAGE_0150_ARCHIVE},async()=>{
    const {trial}=await consumerFixture();
    const [first,second]=trial.copies;
    let active=false;
    first.providers.other.currentUser=async()=>{
      if(migrationState(first.root).active) active=true;
      else if(active) throw Error("offline");
      return {id:20};
    };
    const capture=second.providers.owner.capture;
    second.providers.owner.capture=async(...args)=>{
      if(migrationState(second.root).phase==="writing") throw Error("offline");
      return capture(...args);
    };
    const {cases,rollback}=await runConsumerTrial(trial);
    assert.equal(trialExitCode(cases),2);
    assert.deepEqual(rollback,["READY","UNKNOWN"]);
    for(const scenario of ["copy-1.restore","copy-2.rollback"]) {
      const row=cases.find(c=>c.scenario===scenario);
      assert.equal(row.actual,"UNKNOWN");
      assert.ok(row.limitations.includes("RESTORE_UNPROVEN"));
    }
    assert.equal(migrationState(first.root).active,false);
    assert.equal(migrationState(second.root).phase,"writing");
  });

test("Репетиция на двух независимых копиях с установленным прежним клиентом",
  {skip:!process.env.PLANSTAGE_0150_ARCHIVE},async()=>{
    const {trial,projects}=await consumerFixture();
    const {copies,actors:{owner},allow}=trial;
    const peer=join(temp,"linked-copy");
    for(const bad of [copies[0],{...copies[1],registry:{source:"production"}},{...copies[1],root:peer}]) {
      if(bad.root===peer) projects[0].git("worktree","add","--quiet","--detach",peer);
      const result=await runConsumerTrial({...trial,copies:[copies[0],bad]});
      assert.equal(trialExitCode(result.cases),1);
      assert.equal(result.cases[0].actual,"BLOCKED");
    }
    projects[0].git("worktree","remove",peer);
    for(const overrides of [{legacyAdmission:undefined},{allow:undefined},{allow:allow.slice(0,-1)},
        {actors:{owner,other:{...owner,id:"30"}}}]) {
      const result=await runConsumerTrial({...trial,...overrides});
      assert.notEqual(trialExitCode(result.cases),0);
      if("legacyAdmission" in overrides)
        assert.ok(result.cases.some(c=>c.reasons.includes("ADMISSION_UNPROVEN")));
      if("allow" in overrides) {
        assert.equal(trialExitCode(result.cases),2,JSON.stringify(result.cases));
        assert.equal(result.cases.filter(c=>c.limitations.includes("WRITE_NOT_AUTHORIZED")).length,4);
      }
      assert.ok(copies.every(c=>!existsSync(join(c.root,".git/planstage-v5"))));
    }
    const {cases,differences,rollback}=await runConsumerTrial(trial);
    assert.deepEqual(differences,[],JSON.stringify(cases));
    assert.equal(trialExitCode(cases),0,JSON.stringify(cases));
    assert.equal(rollback.length,2);
    assert.equal(cases.filter(c=>c.scenario.endsWith("rollback") && c.actual==="READY").length,2);
    assert.equal(cases.filter(c=>c.actorRole==="other" && c.actual==="BLOCKED").length,2);
    assert.equal(cases.reduce((count,row)=>count+row.manualShaEdits,0),0);
    assert.ok(!JSON.stringify({cases,differences,rollback}).includes(temp));
  });

test("Стенд служб запрещает запись без разрешения на каждую одноразовую цель",async()=>{
  const {runServiceTrial}=await import("../qualification/services.mjs");
  const {trialExitCode}=await import("../qualification/run.mjs");
  let calls=0;
  const cases=await runServiceTrial({candidate:join(temp,"node_modules/planstage"),
    packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
    registry:{target:"demo",open:()=>{calls++}},allow:[{effect:"claim",target:"demo",disposable:true}]});
  assert.equal(calls,0);
  assert.equal(trialExitCode(cases),2);
  assert.ok(cases.some(c=>c.client==="registry-v1"&&c.limitations.includes("WRITE_NOT_AUTHORIZED")));
  assert.ok(cases.every(c=>c.actual==="UNKNOWN"&&c.effects===0));
});

test("CLI служб различает пропуск разрешения на одну цель и подмену прежнего протокола",async()=>{
  const {spawnSync}=await import("node:child_process");
  const module=join(temp,"limited.mjs");
  for(const status of [2,1]) {
    const options={candidate:join(temp,"node_modules/planstage"),
      packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
      allow:["put","replace"].flatMap(effect=>["receipt","report"].map(target=>({effect,target,disposable:true})))};
    if(status===2) options.allow.pop();
    writeFileSync(module,'export function createTrial() {return {...'+JSON.stringify(options)+
      ',storage:{targets:{closure:["receipt","report"]},open:()=>({put(){},read:()=>"changed"})}}}');
    const result=spawnSync(process.execPath,["tests/qualification/run.mjs","services",module],
      {encoding:"utf8",timeout:15000});
    assert.equal(result.status,status,result.stderr);
    const row=JSON.parse(result.stdout).cases.find(c=>c.scenario==="closure");
    if(status===2) assert.deepEqual(row.limitations,["WRITE_NOT_AUTHORIZED"]);
    else assert.equal(row.actual,"MISMATCH");
  }
});

test("Стенд служб через CLI проверяет гонки, версии, закрытие, возврат и связи четырёх проектов",async()=>{
  const {spawnSync}=await import("node:child_process");
  const sets={};
  if(process.env.PLANSTAGE_0150_ARCHIVE) {
    await legacyClient();
    for(const name of ["roundtrip","new-work"]) {
      const {clones,sources}=await pair();
      sets[name]={clones,snapshots:await Promise.all(sources.map(s=>s.read("repo")))};
    }
  }
  const options={dir:temp,candidate:join(temp,"node_modules/planstage"),archive:join(temp,manifest.filename),sets,
    previous:process.env.PLANSTAGE_0150_ARCHIVE&&pathToFileURL(join(temp,"previous-0150/node_modules/planstage/dist/index.js")).href};
  const module=join(temp,"trial.mjs");
  const simulation=new URL("../qualification/service-simulation.mjs",import.meta.url);
  writeFileSync(module,'import {simulation} from '+JSON.stringify(simulation.href)+';\n'+
    'export const createTrial=name=>name==="services"?simulation('+JSON.stringify(options)+'):null;');
  const result=spawnSync(process.execPath,["tests/qualification/run.mjs","services",module],
    {encoding:"utf8",timeout:120000});
  assert.equal(result.error,undefined);
  assert.equal(result.stdout.includes(temp),false);
  const {cases}=JSON.parse(result.stdout);
  const expected={path:1,slot:1,"lost-reply":1,external:5,native:5,markdown:2,openspec:5,closure:3,
    roundtrip:15,"new-work":10,mono:4,separate:4};
  assert.deepEqual(cases.map(c=>c.scenario),Object.keys(expected));
  const open=[];
  if(!options.previous) open.push("roundtrip","new-work");
  if(!process.env.PLANSTAGE_OPENSPEC_CLI) open.push("openspec");
  for(const row of cases) {
    assert.equal(row.environment,"simulation");
    assert.ok(row.policy.endsWith(row.client==="registry-v1"?"-2-clients":"-1-clients"));
    assert.equal(row.packageDigest,createHash("sha256").update(readFileSync(options.archive)).digest("hex"));
    assert.equal(row.actual,open.includes(row.scenario)?"UNKNOWN":"READY",JSON.stringify(row));
    assert.equal(row.effects,open.includes(row.scenario)?0:expected[row.scenario]);
  }
  assert.equal(result.status,open.length?2:0);
});

test("Стенд служб не открывает хранилище с пропуском в списке целей",async()=>{
  const {runServiceTrial}=await import("../qualification/services.mjs");
  const calls=[];
  const storage={targets:{closure:new Array(1)},open(){
    calls.push("open");
    return {put:()=>calls.push("put"),read:()=>null};
  }};
  const cases=await runServiceTrial({candidate:join(temp,"node_modules/planstage"),
    packageDigest:createHash("sha256").update(readFileSync(join(temp,manifest.filename))).digest("hex"),
    storage,allow:[]});
  assert.deepEqual(calls,[]);
  const row=cases.find(c=>c.scenario==="closure");
  assert.equal(row.actual,"UNKNOWN");
  assert.deepEqual(row.limitations,["WRITE_NOT_AUTHORIZED"]);
});

test("Стенд служб замечает создание и подмену байтов в openspec/changes",
  {skip:!process.env.PLANSTAGE_OPENSPEC_CLI},async()=>{
    const {simulation}=await import("../qualification/service-simulation.mjs");
    const {copies}=simulation({dir:emptyProject().cwd,candidate:join(temp,"node_modules/planstage"),archive:join(temp,manifest.filename)});
    const adapter=await copies.open("openspec",copies.targets.openspec);
    const before=adapter.snapshot();
    const changes=join(adapter.root,"openspec/changes");
    mkdirSync(changes);
    const file=join(changes,"delta.md");
    writeFileSync(file,Buffer.from([0xff]));
    const added=adapter.snapshot();
    assert.notDeepEqual(added,before);
    writeFileSync(file,Buffer.from([0xfe]));
    assert.notDeepEqual(adapter.snapshot(),added);
  });
