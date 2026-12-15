import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlanStage } from "../../dist/index.js";
import { coordination, localV2, seedRegistry } from "../helpers/coordination.mjs";
import { draft, ready, request } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
import { fixture as completedV2 } from "./accept-fixture.mjs";

const automatic = /^wt-[a-f0-9]{24}$/;
const module = new URL("../../dist/index.js", import.meta.url).href;
function rules(root, change) {
  const file = join(root, ".planstage/config.yaml");
  writeFileSync(file, change(readFileSync(file, "utf8")));
}

test("Рабочие копии имеют собственные стабильные ID без записи при чтении", async () => {
  const { root, api, m, git, registry } = await coordination();
  const doc = await draft(m);
  ready(await m.publishBasis(request(doc)));
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Plan");
  const worktrees = [root+"-first", root+"-second"];
  git("worktree", "add", "-qb", "first", worktrees[0]);
  git("worktree", "add", "-qb", "second", worktrees[1]);
  const before = await registry.read("repo");
  const files = readdirSync(join(root, ".git"), { recursive: true }).sort();
  const ids = [];
  for (const dir of [root, ...worktrees]) {
    const client = dir === root ? api : createPlanStage({ root:dir });
    const { actor, source } = await client.workspace.actorOptions();
    assert.match(actor, automatic);
    assert.equal(source, "worktree");
    assert.equal(ready(await client.managed.available(doc)).actor, actor);
    assert.equal((await client.workspace.work()).actor, actor);
    ids.push(actor);
  }
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(readdirSync(join(root, ".git"), { recursive: true }).sort(), files);
  assert.equal((await registry.read("repo")).digest, before.digest);
  git("-C", worktrees[0], "switch", "-qc", "alternate");
  for (const [i, dir] of worktrees.entries()) {
    const actor = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import {createPlanStage} from ${JSON.stringify(module)};
      console.log((await createPlanStage({root:process.argv[1]}).workspace.actorOptions()).actor)`, dir],
      { encoding:"utf8" }).trim();
    assert.equal(actor, ids[i+1]);
  }
});

test("Явный ID имеет приоритет, справочник не выбирает участника, повреждение останавливает операцию", async () => {
  const { root } = await coordination();
  rules(root, text => text.replace(/actors: .+/, "actors: {alice: agent}"));
  const api = createPlanStage({ root });
  const doc = await draft(api.managed);
  const original = await api.workspace.actorOptions();
  assert.match(original.actor, automatic);
  assert.deepEqual(original.actors, ["alice"]);
  assert.equal(ready(await api.managed.publishBasis(request({...doc, actor:undefined}))).actor, original.actor);
  assert.equal(ready(await api.managed.available({...doc, actor:"bob"})).actor, "bob");
  assert.equal((await api.workspace.actorOptions()).actor, original.actor);
  const choice = ready(await api.verifiedNext(doc.plan));
  assert.equal(choice.actor, original.actor);
  const query = {revision:choice.revision, eligibilityDigest:choice.eligibilityDigest};
  assert.equal(ready(await api.verifiedContext(doc.plan, choice.next, query)).actor, original.actor);
  const bob = ready(await api.verifiedNext(doc.plan, undefined, {actor:"bob"}));
  assert.equal(ready(await api.context(doc.plan, bob.next, {actor:"bob",
    revision:bob.revision,eligibilityDigest:bob.eligibilityDigest})).actor, "bob");
  assert.deepEqual((await api.managed.available({...doc, actor:""})).reasons, ["ACTOR_REQUIRED"]);
  await api.workspace.selectActor("alice");
  assert.equal((await api.workspace.actorOptions()).source, "selected");
  assert.deepEqual((await api.verifiedContext(doc.plan, choice.next, query)).reasons, ["STALE_CONTEXT"]);
  const store = join(root, ".git/planstage");
  const slot = readdirSync(store).find(name => name.startsWith("actor-"));
  const file = join(store, slot, "actor.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({...saved, actor:"bob"}));
  const options = await api.workspace.actorOptions();
  assert.equal(options.actor, null);
  assert.equal(options.reason, "ACTOR_SELECTION_INVALID");
  assert.deepEqual((await api.managed.available(doc)).reasons, ["ACTOR_SELECTION_INVALID"]);
  assert.equal(ready(await api.managed.available({...doc, actor:"bob"})).actor, "bob");
  await api.workspace.selectActor("alice");
  assert.equal((await api.workspace.actorOptions()).actor, "alice");
});

test("Просмотр конструктора привязан к источнику и ID, назначение хранит исполнителя", async () => {
  const { api, m, registry } = await coordination();
  const input = {name:"Clock",slug:"preview-clock",issue:"TEST-1",base:"main",sections:sections(2)};
  const before = ready(await api.builder.preview(input));
  assert.match(before.actor, automatic);
  await api.workspace.selectActor(before.actor);
  const changed = await api.builder.create(request({...input, actor:undefined, digest:before.digest}));
  assert.deepEqual(changed.reasons, ["STALE_PREVIEW"]);
  const preview = ready(await api.builder.preview(input));
  const command = request({...input, actor:undefined, digest:preview.digest});
  const first = ready(await api.builder.create(command));
  await api.workspace.selectActor("bob");
  const repeated = ready(await api.builder.create({...command, actor:before.actor}));
  assert.equal(repeated.id, first.id);
  assert.equal(repeated.actor, first.actor);
  await api.workspace.selectActor(before.actor);
  const doc = await draft(m, {actor:undefined});
  ready(await m.publishBasis(request({...doc, actor:undefined})));
  const assigned = ready(await m.claim(request({...doc, stage:"ST-01", actor:undefined})));
  assert.equal(assigned.actor, before.actor);
  assert.equal((await registry.read("repo")).state.assignments[0].actor, before.actor);
  assert.deepEqual((await m.handoff(request({...doc, stage:"ST-01", actor:undefined,
    assignmentVersion:assigned.assignmentVersion, to:""}))).reasons, ["ACTOR_REQUIRED"]);
});

test("Смена исполнителя во время проверки не сохраняет назначение", async () => {
  let api, change;
  const verifyChecks = async r => {
    if (change) {
      change = false;
      await api.workspace.selectActor("bob");
    }
    return [{...r,source:"ci",version:"1",result:"passed",reviewer:"joe"}];
  };
  const fixture = await coordination({hooks:{verifyChecks}});
  api = fixture.api;
  const { m, registry } = fixture;
  const doc = await draft(m,{composition:{review:{plan:"required"}}});
  ready(await m.publishBasis(request(doc)));
  await api.workspace.selectActor("alice");
  const before = await registry.read("repo");
  change = true;
  const result = await m.claim(request({...doc,stage:"ST-01",actor:undefined}));
  assert.equal(result.status, "UNKNOWN");
  assert.deepEqual(result.reasons, ["ACTOR_CHANGED"]);
  assert.equal(result.actor, "alice");
  assert.equal((await registry.read("repo")).digest, before.digest);
  assert.equal((await api.workspace.actorOptions()).actor, "bob");
});

test("Допуск v3 требует ID с категорией из справочника", async () => {
  const { root } = await localV2();
  const api = createPlanStage({ root });
  const plan = "PLAN-20261214-CLOCK";
  const text = api.render({id:plan,title:"Clock",sections:sections(1),composition:{}});
  writeFileSync(join(root, "docs/plans/active/2026-12-14-clock.md"), text);
  await seedRegistry(root,undefined,{tracked:[plan]});
  const { revision, schemaVersion } = api.locate(plan);
  assert.equal(schemaVersion, 3);
  ready(await api.managed.publishBasis(request({plan,revision})));
  const denied = await api.managed.available({plan,revision});
  assert.equal(denied.status, "UNKNOWN");
  assert.deepEqual(denied.reasons, ["ACTOR_UNKNOWN"]);
  assert.match(denied.message, /из справочника проекта/);
  const next = await api.verifiedNext();
  assert.deepEqual(next.reasons, ["ACTOR_UNKNOWN"]);
  assert.equal(next.message, denied.message);
  const work = await api.workspace.work();
  const unavailable = work.denied.find(entry => entry.plan === plan);
  assert.deepEqual(unavailable.reasons, ["ACTOR_UNKNOWN"]);
  assert.equal(unavailable.message, denied.message);
  assert.equal(ready(await api.managed.available({plan,revision,actor:"alice"})).actor, "alice");
});

test("Вне Git исполнитель по умолчанию local", async () => {
  const { root } = await localV2();
  renameSync(join(root, ".git"), join(root, "saved-git"));
  const options = await createPlanStage({root}).workspace.actorOptions();
  assert.equal(options.actor, "local");
  assert.equal(options.source, "local");
  assert.ok(!existsSync(join(root, "saved-git/planstage")));
});

test("Назначение по просмотру проверяет исполнителя и текущий отпечаток этапа", async () => {
  const { api, m, registry } = await coordination();
  const doc = await draft(m);
  ready(await m.publishBasis(request(doc)));
  await api.workspace.selectActor("alice");
  const preview = ready(await m.available(doc));
  const input = {...doc,stage:preview.next,expectedRegistryVersion:preview.version};
  const before = await registry.read("repo");
  await api.workspace.selectActor("bob");
  const changed = await m.claim(request({...input,actor:undefined,eligibilityDigest:preview.eligibilityDigest}));
  assert.deepEqual(changed.reasons, ["STALE_PREVIEW"]);
  assert.equal((await registry.read("repo")).digest, before.digest);
  await api.workspace.selectActor("alice");
  const forged = await m.claim(request({...input,actor:undefined,eligibilityDigest:"0".repeat(64)}));
  assert.deepEqual(forged.reasons, ["STALE_PREVIEW"]);
  const match = ready(await m.claim(request({...input,actor:undefined,eligibilityDigest:preview.eligibilityDigest})));
  assert.equal(match.actor, "alice");
  await api.workspace.selectActor("bob");
  const other = ready(await m.available(doc));
  const versionOnly = await m.claim(request({plan:doc.plan,stage:other.next,actor:undefined,
    expectedRegistryVersion:other.version}));
  assert.deepEqual(versionOnly.reasons, ["STALE_REVISION"]);
  assert.equal(ready(await m.claim(request({...doc,stage:other.next,actor:undefined,
    expectedRegistryVersion:other.version}))).actor, "bob");
});

test("Просмотр закрытия зарегистрированного v2 привязан к исполнителю", async t => {
  const {root,api:local,id:plan,path,get,options} = completedV2(t);
  const legacy = {[plan]:{path,scope:local.locate(plan).scope}};
  const registry = await seedRegistry(root,undefined,{legacy});
  const api = createPlanStage({root});
  const {managed:m} = api;
  await api.workspace.selectActor("alice");
  const preview = ready(await m.complete({plan,...options}));
  assert.equal(preview.actor, "alice");
  assert.deepEqual(ready(await m.operations()).operations, []);
  const before = preview.files.map(get);
  const snap = await registry.read("repo");
  await api.workspace.selectActor("bob");
  const apply = request({plan,...options,actor:undefined,dryRun:false,previewDigest:preview.previewDigest});
  assert.deepEqual((await m.complete(apply)).reasons, ["STALE_PREVIEW"]);
  assert.deepEqual(preview.files.map(get), before);
  assert.equal((await registry.read("repo")).digest, snap.digest);
  await api.workspace.selectActor("alice");
  assert.deepEqual((await m.complete(apply)).reasons, ["OPERATION_CONFLICT"]);
  const [attempt] = ready(await m.operations()).operations;
  assert.equal(attempt.actor, "bob");
  assert.equal(attempt.state, "pending");
  const closed = ready(await m.complete({...apply, operationId:undefined}));
  assert.equal(closed.actor, "alice");
  assert.notEqual(closed.operationId, apply.operationId);
  assert.equal(api.locate(plan).status, "completed");
  assert.equal(api.receipt(plan).receipt.previewDigest, preview.previewDigest);
});

for (const field of ["actor","revision"])
test("Перед записью claim повторно проверяется "+field, async () => {
  const {root,api,m,registry}=await coordination({external:true});
  const doc=await draft(m);
  ready(await m.publishBasis(doc));
  await api.workspace.selectActor("alice");
  const read=registry.read.bind(registry), before=await read("repo");
  let reads=0;
  registry.read=async project=>{
    const snapshot=await read(project);
    // Проверка подключения, снимок допуска, контрольное чтение перед apply.
    if (++reads===3) {
      if (field==="actor") await api.workspace.selectActor("bob");
      else {
        const file=join(root,api.locate(doc.plan).path);
        writeFileSync(file,readFileSync(file,"utf8").replace("Пауза","Пауза 2"));
      }
    }
    return snapshot;
  };
  const out=await m.claim({...doc,stage:"ST-01"});
  assert.ok(reads>=3);
  assert.equal(out.status,"UNKNOWN"); assert.deepEqual(out.reasons,[field==="actor"?"ACTOR_CHANGED":"STALE_REVISION"]);
  assert.deepEqual((await read("repo")).digest,before.digest);
});

test("Повторное создание worktree не наследует исполнителя и операции",async()=>{
  const {root,git}=await coordination();
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.org","commit","-qm","Setup");
  const dir=root+"-task";
  git("worktree","add","-qb","first",dir);
  const first=createPlanStage({root:dir});
  const original=await first.workspace.actorOptions();
  await first.workspace.selectActor("alice");
  await draft(first.managed);
  assert.equal(ready(await first.managed.operations()).operations.length,1);
  git("worktree","remove","--force",dir);
  git("worktree","add","-qb","second",dir);
  const second=createPlanStage({root:dir});
  const current=await second.workspace.actorOptions();
  assert.equal(current.source,"worktree");
  assert.notEqual(current.actor,original.actor);
  assert.deepEqual(ready(await second.managed.operations()).operations,[]);
});
