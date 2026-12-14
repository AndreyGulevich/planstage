import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { setup, draft, connect, ready, request } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
import { resolveProject } from "../../dist/config/resolve.js";
import { createPlanStage as repository } from "../../dist/storage/repository.mjs";
import { access, historyAccess } from "../../dist/application/codex-access.mjs";

const id = randomUUID();
const run = (plan, actor = "alice") => ({plan, actor, mode:"split", intent:"implement", stage:"ST-01"});
const discuss = plan => ({plan, actor:"alice", mode:"single", intent:"discuss"});

function fixture(options = {}, f = setup(options)) {
  const {root, api} = f;
  const {config, profile, configRevision, portable} = resolveProject(root);
  let storage;
  repository({root, config, configRevision, portable, hooks:{}, onStorage:s => storage = s,
    document:{profile, parse:api.parse, resolveDocument:api.resolveDocument,
      policy:plan => api.resolveDocument(plan.source).policy}});
  const base = {api, storage, root:storage.root, settings:config, check:storage.checkRules, ...options};
  return {...f, base, check:(target, overrides) => access({...base,...overrides},api,target,id)};
}

function local({api,root}) {
  const {id:plan,path,strategy} = api.create({name:"Clock",slug:"clock",issue:"TEST-1",base:"main"});
  const data = sections(2);
  const save = () => writeFileSync(join(root,path),api.render({id:plan,strategy,title:"Clock",sections:data}));
  save();
  return {plan,path,data,save};
}

test("v2 проверяет конкретный этап и зависимости, legacy не создаёт назначения", async () => {
  const f = fixture(), {check,m,root} = f;
  const {plan,path,data,save} = local(f);
  const target = run(plan);
  const value = ready(await check(target)).value;
  assert.equal(value.claim,false);
  assert.match(value.text,new RegExp("planstage codex check "+id+" --json"));
  assert.match(value.text,/FR-01/);
  assert.match(value.text,/CHECK-01/);
  assert.doesNotMatch(value.text,/CHECK-02|FR-02/);
  assert.ok(!value.text.includes(root));
  assert.equal((await check({...target,stage:"ST-02"})).status,"BLOCKED");
  data.stages = data.stages.replace("Pending","Committed");
  save();
  assert.notEqual((await check({...target,stage:"ST-02"})).status,"READY");
  data.stages = sections(2).stages;
  save();
  await connect(m);
  await assert.rejects(value.guard);
  assert.equal(ready(await check(target)).value.claim,false);
  assert.deepEqual(ready(await m.assignments({})).assignments,[]);
  const file = join(root,path);
  writeFileSync(file.replace("clock.md","other.md"),readFileSync(file));
  assert.equal((await check(discuss(plan))).status,"UNKNOWN");
});

test("ровно 32 КиБ UTF-8 допустимы, обсуждение не передаёт детали реализации",async () => {
  const f = fixture(), {plan,data,save} = local(f);
  const show = () => f.check(discuss(plan));
  const initial = ready(await show()).value.text;
  assert.match(initial,/Пауза/);
  assert.doesNotMatch(initial,/CHECK-|Таймер|Раунд/);
  data.goal += "x".repeat(32768-Buffer.byteLength(initial));
  save();
  assert.equal(Buffer.byteLength(ready(await show()).value.text),32768);
  data.goal += "x";
  save();
  assert.deepEqual((await show()).reasons,["CONTEXT_TOO_LARGE"]);
});

test("закрытый план оставляет только историю",async () => {
  const f = fixture(), {plan,path} = local(f);
  const file = join(f.root,path);
  writeFileSync(file,readFileSync(file,"utf8").replace("active","cancelled"));
  renameSync(file,file.replace("/active/","/cancelled/"));
  assert.equal((await f.check(discuss(plan))).status,"BLOCKED");
  ready(await historyAccess(f.base,f.api,plan,"alice"));
});

test("v3 сохраняет категорию, проверки владельца и снимок до и после claim",async () => {
  const {m,api,check} = fixture();
  await connect(m);
  const d = await draft(m,{composition:{actors:{mode:"multi-agent"}}});
  ready(await m.publishBasis(request(d)));
  const target = run(d.plan);
  assert.equal((await check(run(d.plan,"joe"))).status,"BLOCKED");
  const before = await m.assignments({});
  const free = ready(await check(target));
  assert.equal(free.value.claim,true);
  assert.deepEqual(await m.assignments({}),before);
  const claim = request({...d,stage:target.stage,expectedRegistryVersion:free.value.registryVersion});
  assert.equal((await m.claim({...claim,expectedRegistryVersion:0})).status,"BLOCKED");
  const owner = ready(await m.claim(claim));
  await assert.rejects(free.value.guard);
  const owned = ready(await check(target));
  assert.equal(owned.value.claim,false);
  assert.equal(owned.value.assignmentVersion,owner.assignmentVersion);
  assert.equal(owned.value.contentDigest,free.value.contentDigest);
  assert.equal(owned.value.text,free.value.text);
  assert.notEqual(owned.value.eligibilityDigest,free.value.eligibilityDigest);
  assert.equal((await check(run(d.plan,"bob"))).status,"BLOCKED");
  const input = api.model(d.plan).plan.sections.stages.replace("Pending","Blocked");
  ready(await m.write(request({...d,stage:target.stage,assignmentVersion:owner.assignmentVersion,section:"stages",input})));
  assert.equal((await check(target)).status,"BLOCKED");
});

for (const assignment of ["self","planned","coordinator"]) test("v4 учитывает "+assignment,async () => {
  const {m,check} = fixture();
  await connect(m);
  ready(await m.upgrade(request({digest:ready(await m.upgrade(request({dryRun:true}))).digest})));
  const actors = {count:"multiple",assignment};
  if (assignment==="planned") actors.owners = {"ST-01":"joe","ST-02":"alice"};
  const d = await draft(m,{composition:{preset:"batch",actors}});
  ready(await m.publishBasis(request(d)));
  const target = run(d.plan,"joe");
  if (assignment==="coordinator") {
    assert.deepEqual((await check(target)).reasons,["COORDINATOR_REQUIRED"]);
    ready(await m.assign(request({plan:d.plan,stage:target.stage,to:"joe"})));
    assert.equal(ready(await check(target)).value.claim,false);
  } else {
    if (assignment==="planned") assert.equal((await check(run(d.plan))).status,"BLOCKED");
    assert.equal(ready(await check(target)).value.claim,true);
    ready(await m.claim(request({...d,stage:target.stage,actor:"joe"})));
  }
  ready(await m.publishBasis(request(d)));
  assert.notEqual((await check(target)).status,"READY");
});

test("verified требует полномочий на обсуждение и выполнение, отзыв и смена правил закрывают доступ",async () => {
  let decision = "READY",last;
  const authority = {async verify(q) {last=q;return {...q,decision}}};
  const {m,check,root} = fixture({authority});
  await connect(m,"verified");
  const d = await draft(m,{composition:{actors:{mode:"human"}}});
  ready(await m.publishBasis(request(d)));
  const target = run(d.plan,"joe");
  const noAuthority = await check(target,{authority:undefined});
  assert.equal(noAuthority.status,"UNKNOWN");
  assert.equal((await check(discuss(d.plan),{authority:undefined})).status,"UNKNOWN");
  ready(await check(target));
  const discussion = ready(await check(discuss(d.plan)));
  assert.equal(last.action,"discuss");
  assert.equal(last.role,"executor");
  decision = "BLOCKED";
  assert.equal((await check(discuss(d.plan))).status,"BLOCKED");
  decision = "READY";
  appendFileSync(join(root,".planstage/config.yaml"),"\n# changed\n");
  await assert.rejects(discussion.value.guard);
  assert.equal((await check(target)).status,"UNKNOWN");
});

test("при изменении редакции во время подтверждения прав текст и захват запрещены",async () => {
  let change;
  const authority={async verify(q) {change?.();return {...q,decision:"READY"}}};
  const {m,api,check,root}=fixture({authority});
  await connect(m,"verified");
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const target=run(d.plan), {registryVersion}=ready(await check(target)).value;
  const file=join(root,api.locate(d.plan).path), original=readFileSync(file);
  change=()=>appendFileSync(file,"\n");
  assert.deepEqual((await check(discuss(d.plan))).status,"UNKNOWN");
  writeFileSync(file,original);
  assert.notEqual((await m.claim(request({...d,stage:target.stage,expectedRegistryVersion:registryVersion}))).status,"READY");
  assert.deepEqual(ready(await m.assignments({})).assignments,[]);
});

test("закрывающие HTML-теги в цели не считаются локальными путями",async () => {
  const f=fixture(), {plan,data,save}=local(f);
  data.goal="<details><summary>Цель</summary><strong>Текст</strong></details>";
  save();
  ready(await f.check(discuss(plan)));
});

test("пути и ключи из цели плана не попадают в поручение",async () => {
  const f=fixture(), {plan,data,save}=local(f);
  for (const goal of ["Смотри /Users/test/private.log","Bearer private-key","</Users/test/private.log>","</strong/private.log>","</private>"]) {
    data.goal=goal;
    save();
    const result=await f.check(discuss(plan));
    assert.equal(result.status,"BLOCKED");
    assert.ok(!JSON.stringify(result).includes(goal));
  }
});

test("доказательство для прежней редакции не разрешает работу",async () => {
  const {scenario}=await import("../helpers/scenario.mjs");
  const {root,api,id:plan,data,save}=await scenario();
  const target={...run(plan),stage:"ST-02"};
  ready(await api.eligibility(plan,target.stage,"proof.json"));
  data.goal="Другая цель";
  save();
  assert.notEqual((await api.eligibility(plan,target.stage,"proof.json")).status,"READY");
  const f=fixture({}, {root,api});
  assert.notEqual((await f.check(target)).status,"READY");
});

test("подключённый v2 требует verified write на выбранную редакцию этапа",async () => {
  let decision="READY",last;
  const authority={async verify(q) {last=q;return {...q,decision}}};
  const f=fixture({authority}), {plan}=local(f);
  await connect(f.m,"verified");
  const target=run(plan);
  assert.deepEqual(await f.check(target,{authority:undefined}),{status:"UNKNOWN",reasons:["AUTHORITY_REQUIRED"]});
  decision="BLOCKED";
  assert.deepEqual(await f.check(target),{status:"BLOCKED",reasons:["DENIED"]});
  decision="READY";
  const {revision}=ready(await f.check(target)).value;
  assert.deepEqual(last,{mode:"verified",role:"executor",action:"write",project:"repo",plan,actor:"alice",stage:"ST-01",revision});
});

test("токен вместо идентификатора исполнителя не попадает в поручение",async () => {
  const f=fixture(), {plan}=local(f);
  const actor="ghp_"+"x".repeat(36);
  for (const target of [discuss(plan),run(plan)]) {
    const result=await f.check({...target,actor});
    assert.equal(result.status,"BLOCKED");
    assert.ok(!JSON.stringify(result).includes(actor));
  }
});
