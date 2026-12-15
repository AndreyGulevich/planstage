import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { temp } from "../helpers/packed.mjs";
import assert from "node:assert/strict";
import { MemoryRegistry, operation } from "../helpers/registry.mjs";
import { setup, request, ready } from "../helpers/managed.mjs";
import { seedRegistry } from "../helpers/coordination.mjs";
import { createPlanStage } from "../../dist/index.js";
import { readBinding, writeBinding } from "../../dist/storage/git-registry.js";
import { createRegistryReturn } from "../../dist/kernel/legacy/index.mjs";
import { appendFileSync, existsSync, readFileSync, writeFileSync, renameSync, symlinkSync } from "node:fs";
import { join,resolve } from "node:path";
import { fixture } from "./accept-fixture.mjs";
import { sections } from "../helpers/sections.mjs";
import { draft } from "../helpers/managed.mjs";
import { render, load } from "../../dist/kernel/document.mjs";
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

async function legacyClient() {
  const archive=process.env.PLANSTAGE_0150_ARCHIVE;
  if(!archive) return createPlanStage;
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),
    "5bbd3c4a04b84e97fc6aac050eae9483cca676fd0d02f7809323a5e46943789d");
  const dir=join(temp,"previous-0150");
  mkdirSync(dir);
  writeFileSync(join(dir,"package.json"),'{"private":true}');
  execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",
    resolve(archive)],{cwd:dir});
  const old=await import(pathToFileURL(join(dir,"node_modules/planstage/dist/index.js")));
  assert.equal(old.version,"0.15.0");
  return old.createPlanStage;
}

test("Два клона продолжают прямой перенос и возврат после потери каждого ответа",async () => {
  const previous=await legacyClient();
  for (const phase of ["drain","freeze","import","activate"]) {
    const config = await pair(), {sources,target,restored,clones,project} = config;
    const sourcePhase = ["drain","freeze"].includes(phase);
    disconnect(sourcePhase ? sources[0] : target,phase);
    assert.equal((await createRegistryReturn(config).forward()).status,"UNKNOWN");
    ready(await createRegistryReturn(config).forward());
    disconnect(sourcePhase ? target : restored,phase);
    assert.equal((await createRegistryReturn(config).rollback()).status,"UNKNOWN");
    ready(await createRegistryReturn(config).rollback());
    ready(await createRegistryReturn(config).rollback());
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
  const root = clones[1].root, original = readBinding(root);
  const apply = target.apply.bind(target);
  target.apply = async op => {
    if (op.kind !== "transfer:activate") return apply(op);
    target.apply = apply;
    writeBinding(root,original,readBinding(root));
    throw Error("offline");
  };
  assert.equal((await createRegistryReturn(config).forward()).status,"UNKNOWN");
  assert.notEqual(readBinding(root).source,readBinding(clones[0].root).source);
  ready(await createRegistryReturn(config).forward());
  const snapshot = await target.read(project);
  const edit = operation("work",snapshot.version,project);
  edit.payload.state = {...snapshot.state,history:[{step:"new"}]};
  ready(await target.apply(edit));
  assert.equal((await createRegistryReturn(config).rollback()).status,"BLOCKED");
  assert.equal((await target.read(project)).state.phase,"active");
  assert.equal(readBinding(root).source,target.source);
});

test("Без изоляции и испытанного обратного пути первый drain невозможен", async () => {
  const config = await pair();
  for (const patch of [{exclusive:false},{compatible:async()=>false},{returnId:"go"}]) {
    assert.equal((await createRegistryReturn({...config,...patch}).forward()).status,"BLOCKED");
    assert.equal((await config.sources[0].read(config.project)).version,1);
  }
  disconnect(config.sources[0],"drain");
  assert.equal((await createRegistryReturn(config).forward()).status,"UNKNOWN");
  ready(await createRegistryReturn(config).rollback());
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
});

test("v4 с владельцем переносит согласование только при проверяемой эквивалентности",async()=>{
  const {cwd:root,git} = emptyProject();
  const project = "https://git.example.test/team/owner";
  git("remote","add","origin",project);
  git("update-ref","refs/remotes/origin/next","HEAD");
  await initProject(root,{schema:"enterprise",agents:[]});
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
  provider.capture = async ()=>({projectId:7,targetSha:mergedSha,planTargetSha:facts.target??mergedSha,
    planText,deletions:[],sources:[{mr:project+"/-/merge_requests/1",stage:"plan",source:"codex/plan-timer",
      author:10,approvers:facts.approvers,target:"next",headSha:mergedSha,mergedSha,baseSha:start,start,
      pipeline:{sha:mergedSha,id:1,status:"success"}}]});
  const verifyOwner = async proof=>{
    assert.equal(proof.owner,10);
    assert.deepEqual(proof.targets,{next:mergedSha});
    return {status:"READY",digest:hash(proof)};
  };
  const m = migration(root,{provider,verifyOwner});
  const preview = ready(await m.preview({}));
  assert.equal(preview.plans[0].coordination.mode,"single-owner");
  assert.equal(preview.plans[0].status,"active");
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
  disconnect(sources[0],"freeze");
  assert.equal((await createRegistryReturn(config).forward()).status,"UNKNOWN");
  ready(await createRegistryReturn(config).rollback());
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
  ready(await createRegistryReturn(config).forward());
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
  assert.notEqual((await createRegistryReturn(config).rollback()).status,"READY");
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
