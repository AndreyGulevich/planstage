import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { emptyProject } from "../helpers/packed.mjs";
import { join } from "node:path";
import { agentSkills, applyOperation, createSchema, createPlanStage, initProject, localRegistry, migrateDelivery, migrationReport, updateProject } from "../../dist/index.js";
import { snapshotDigest } from "../../dist/core/delivery.js";
import { changeSlot, gitIdentity, slot } from "../../dist/storage/git-files.mjs";
import { readBinding, writeBinding } from "../../dist/storage/git-registry.js";
import { checkedRegistry } from "../../dist/storage/registry.js";
import { coordination, localV2, markProject } from "../helpers/coordination.mjs";
import { MemoryRegistry, operation } from "../helpers/registry.mjs";

const create = {name:"Clock", slug:"clock", issue:"TEST-1", base:"main", actor:"alice", operationId:"op"};
const bytes = root => Object.fromEntries(readdirSync(root,{recursive:true}).sort()
  .filter(name => statSync(join(root,name)).isFile()).map(name => [name,readFileSync(join(root,name))]));

async function old(mode, protocol) {
  const f = await localV2(), {root, git} = f;
  const plan = f.run(f.create);
  git("add", "-A");
  const identity = gitIdentity(root), registry = localRegistry(root,"repo");
  const binding = {project:"repo", mode, source:registry.source, active:true, external:false};
  const b = slot(identity,identity.location,true), s = slot(identity,"repo");
  const op = operation("first",0,"repo");
  op.payload.state = {mode,project:"repo",phase:"active",clones:[identity.clone],legacy:{},tracked:[],
    migrated:[],history:[],counters:{},bases:{},open:{},assignments:[]};
  const data = {protocol,project:"repo",scope:registry.source,version:1,state:op.payload.state,
    operations:{first:{status:"READY",reasons:[],version:1,inputDigest:op.inputDigest,kind:op.kind,operationId:"first",scope:registry.source}}};
  changeSlot(root,b,()=>({value:{binding,checksum:snapshotDigest([identity.clone,binding])}}));
  changeSlot(root,s,()=>({value:{...data,digest:snapshotDigest(data)}}));
  return {...f, plan, identity, registry, binding:join(identity.common,b.file), snapshot:join(identity.common,s.file)};
}

function schemaDenied(root,run,reason) {
  assert.equal(createSchema(root,"demo-team","standard",true).dryRun,true);
  assert.throws(()=>createSchema(root,"demo-team"),new RegExp(reason));
  assert.equal(run(["schema","create","demo-team"],2).errors[0].message,reason);
}

test("Утрата обоих файлов привязки при явном projectId не открывает другую историю и запись v2",async()=>{
  for (const legacy of [false,true]) {
    const {cwd:root,run}=legacy ? await old("declared",2) : emptyProject();
    if (legacy) {
      const file=join(root,".planstage/config.yaml");
      writeFileSync(file,readFileSync(file,"utf8").split("\ncomposition:")[0]);
    } else {
      assert.equal((await initProject(root,{projectId:"repo"})).registry.status,"READY");
      assert.equal((await initProject(root)).registry.action,"reuse");
    }
    const identity=gitIdentity(root), binding=slot(identity,identity.location,true);
    for (const name of [binding.file,binding.anchor]) rmSync(join(identity.common,name));
    const before=bytes(root);
    for (const options of [{dryRun:true},{},{projectId:"other"}])
      assert.equal((await initProject(root,options)).registry.status,"UNKNOWN");
    assert.equal((await createPlanStage({root}).create(create)).status,"UNKNOWN");
    const other=localRegistry(root,"other");
    assert.equal((await other.apply(operation("extra",0,"other"))).status,"UNKNOWN");
    assert.equal((await other.read("other")).version,0);
    schemaDenied(root,run,"REGISTRY_UNAVAILABLE");
    assert.deepEqual(bytes(root),before);
  }
});

for (const mode of ["declared","verified"]) for (const protocol of [1,2])
  test("Реестр "+mode+" формата "+protocol+" доступен только для чтения",async()=>{
    const {root,registry,plan,run,create:args} = await old(mode,protocol);
    const before = bytes(root), api = createPlanStage({root});
    assert.equal(api.list({status:"active"})[0].id,plan.id);
    assert.equal(readBinding(root).mode,mode);
    schemaDenied(root,run,"LEGACY_REGISTRY");
    assert.ok((await migrationReport(root)).issues.some(i=>i.code==="LEGACY_REGISTRY"));
    const snapshot = await registry.read("repo"), op = operation("new",1,"repo");
    assert.equal(applyOperation(snapshot,op).outcome.status,"BLOCKED");
    for (const result of [await registry.apply(op),
      await api.create(create), await api.managed.recover({...create,plan:plan.id}),
      await api.builder.create({...create,digest:"0".repeat(64)}), run(args,1)]) {
      assert.equal(result.status,"BLOCKED");
      assert.deepEqual(result.reasons,["LEGACY_REGISTRY"]);
    }
    await assert.rejects(async()=>initProject(root),/LEGACY_REGISTRY/);
    for (const call of [()=>updateProject(root),()=>agentSkills(root,"install",{agents:["codex"]}),
      ()=>migrateDelivery(root,{apply:true})]) assert.throws(call,/LEGACY_REGISTRY/);
    assert.deepEqual(bytes(root),before);
  });

test("Неполная или повреждённая привязка и снимок не дают локального допуска",async()=>{
  for (const field of ["binding","snapshot","source","checksum","digest","manifest","project"]) {
    const {root,binding,snapshot,identity} = await old("declared",1);
    if (field==="manifest") rmSync(join(root,".planstage/manifest.json"));
    else if (field==="binding" || field==="snapshot") rmSync(field==="binding"?binding:snapshot);
    else {
      const file = field==="digest" ? snapshot : binding;
      const data = JSON.parse(readFileSync(file,"utf8"));
      if (["source","project"].includes(field)) {
        data.binding[field]="other";
        data.checksum=snapshotDigest([identity.clone,data.binding]);
      } else data[field]="0".repeat(64);
      writeFileSync(file,JSON.stringify(data));
    }
    const before=bytes(root);
    const out=await createPlanStage({root}).create(create);
    assert.equal(out.status,"UNKNOWN",field);
    assert.deepEqual(out.reasons,["REGISTRY_UNAVAILABLE"],field);
    assert.throws(()=>updateProject(root),/REGISTRY_UNAVAILABLE/);
    assert.deepEqual(bytes(root),before);
  }
});

test("Новый клон без привязки не создаёт v2, старый v2 обновляется без признака реестра",async()=>{
  const {root,run,create:args} = await localV2();
  updateProject(root);
  assert.equal(JSON.parse(readFileSync(join(root,".planstage/manifest.json"))).registryFormat,undefined);
  const api=createPlanStage({root});
  assert.equal(api.locate((await api.create(create)).id).schemaVersion,2);
  markProject(root);
  const before=bytes(root);
  assert.deepEqual((await api.create({...create,slug:"timer"})).reasons,["INIT_REQUIRED"]);
  assert.deepEqual(run(args,1).reasons,["INIT_REQUIRED"]);
  schemaDenied(root,run,"INIT_REQUIRED");
  assert.deepEqual(bytes(root),before);
  markProject(root,2);
  assert.deepEqual((await api.create(create)).reasons,["REGISTRY_UNAVAILABLE"]);
});

test("Запись через адаптер требует явной поддержки нового формата",async()=>{
  const registry=new MemoryRegistry();
  registry.supportsV3Snapshot=undefined;
  assert.equal((await checkedRegistry(registry).apply(operation("op"))).status,"UNKNOWN");
  assert.equal((await registry.read("p")).version,0);
});

test("Утрата привязки в проекте с v4 запрещает откат даже без признака в манифесте",async()=>{
  const {root,api}=await coordination({external:true});
  const draft=await api.create(create);
  assert.equal(draft.status,"READY",JSON.stringify(draft));
  assert.equal(api.locate(draft.id).schemaVersion,4);

  const file=join(root,".planstage/manifest.json"), data=JSON.parse(readFileSync(file));
  delete data.registryFormat;
  writeFileSync(file,JSON.stringify(data));
  const identity=gitIdentity(root), b=slot(identity,identity.location,true);
  for (const path of [b.file,b.anchor]) rmSync(join(identity.common,path));
  assert.deepEqual((await api.create({...create,slug:"other"})).reasons,["INIT_REQUIRED"]);
  assert.equal(api.list({status:"active"}).length,1);
});

test("Пустой клон с манифестом 3 ждёт init даже без единого плана",async()=>{
  const {root,run,create:args}=await localV2();
  markProject(root);
  const api=createPlanStage({root});
  const before=bytes(root);
  assert.deepEqual((await api.create(create)).reasons,["INIT_REQUIRED"]);
  assert.deepEqual(run(args,1).reasons,["INIT_REQUIRED"]);
  assert.deepEqual(bytes(root),before);
});

test("Прямая запись не обходит неверный источник или утраченную привязку",async()=>{
  const {root,registry}=await coordination();
  const op=operation("replace",1,"repo");
  const binding=readBinding(root);
  writeBinding(root,{...binding,source:"wrong"},binding);
  const before=await registry.read("repo");
  assert.equal((await registry.apply(op)).status,"UNKNOWN");
  assert.deepEqual(await registry.read("repo"),before);
});

test("Снимок 1 за новой привязкой останавливает и конструктор, и обычные команды",async()=>{
  const {api,registry}=await coordination({external:true});
  const {digest,...data}=await registry.read("repo");
  data.protocol=1;
  data.state.mode="declared";
  registry.snapshots.set("repo",{...data,digest:snapshotDigest(data)});
  for (const result of [await api.create(create),await api.builder.create({...create,digest:"0".repeat(64)})])
    assert.deepEqual(result.reasons,["LEGACY_REGISTRY"]);
  assert.equal((await registry.read("repo")).version,1);
});

import { randomUUID } from "node:crypto";
import { resolveProject } from "../../dist/config/resolve.js";
import { createPlanStage as repository } from "../../dist/storage/repository.mjs";
import { access } from "../../dist/application/codex-access.mjs";
import { sections } from "../helpers/sections.mjs";

for (const format of [3,2]) test("Допуск Codex для v2 перепроверяет манифест без привязки, формат "+format,async()=>{
  const {root}=await localV2();
  const api=createPlanStage({root});
  const {id:plan,path,strategy}=api.create(create);
  writeFileSync(join(root,path),api.render({id:plan,strategy,title:"Clock",sections:sections(2)}));
  const {config,profile,configRevision,portable}=resolveProject(root);
  let storage;
  repository({root,config,configRevision,portable,hooks:{},onStorage:s=>storage=s,
    document:{profile,parse:api.parse,resolveDocument:api.resolveDocument}});
  const base={root,api,storage,settings:config,check:storage.checkRules};
  const discuss=()=>access(base,api,{plan,actor:"alice",mode:"single",intent:"discuss"},randomUUID());
  const before=await discuss();
  assert.equal(before.status,"READY",JSON.stringify(before));
  markProject(root,format);
  const result=await discuss();
  assert.equal(result.status,format===3?"BLOCKED":"UNKNOWN");
  assert.deepEqual(result.reasons,[format===3?"INIT_REQUIRED":"REGISTRY_UNAVAILABLE"]);
  await assert.rejects(before.value.guard);
});

for (const field of ["clones","open"]) test("Прямой apply проверяет "+field+" даже при верной контрольной сумме",async()=>{
  const {root}=await coordination();
  const identity=gitIdentity(root);
  const file=join(identity.common,slot(identity,"repo").file);
  const {digest,...data}=JSON.parse(readFileSync(file,"utf8"));
  if (field==="clones") data.state.clones=["0".repeat(64)];
  else delete data.state.open;
  writeFileSync(file,JSON.stringify({...data,digest:snapshotDigest(data)}));
  const before=bytes(root);
  const result=await localRegistry(root,"repo").apply(operation("invalid",data.version,"repo"));
  assert.equal(result.status,"UNKNOWN");
  assert.deepEqual(result.reasons,["REGISTRY_UNAVAILABLE"]);
  assert.deepEqual(bytes(root),before);
});

for (const path of ["completed/_old.md","active/orphan/plan.md","active/orphan/stages/ST-01.md"])
test("Строгая опись блокирует локальную запись при наличии "+path,async()=>{
  const {root}=await localV2();
  const api=createPlanStage({root});
  const text=api.render({id:"PLAN-20261214-HIDDEN",title:"Old",composition:{schemaVersion:4}});
  const file=join(root,"docs/plans",path);
  mkdirSync(join(file,".."),{recursive:true});
  writeFileSync(file,text);
  const before=bytes(root);
  const result=await api.create({name:"Clock",slug:"clock",issue:"TEST-1",base:"main"});
  assert.ok(["UNKNOWN","BLOCKED"].includes(result.status));
  assert.deepEqual(bytes(root),before);
});
