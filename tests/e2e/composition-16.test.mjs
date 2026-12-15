import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { legacyProject } from "../helpers/packed.mjs";
import { hash } from "../helpers/scenario.mjs";
import { createPlanStage, initProject, localRegistry, resolveConfig } from "../../dist/index.js";
import { prepareComposition } from "../../dist/application/migrate-composition.js";
import { connect, ready, request, setup } from "../helpers/managed.mjs";
import { MemoryRegistry } from "../helpers/registry.mjs";
import { sections } from "../helpers/sections.mjs";
import { currentPlan } from "../../dist/markdown/directory.js";

const manual = "Сохраняемый ручной абзац.\n\n```yaml\ntype: literal\n```";
const stages = "| ST-01 | Этап | None | 1 | 0 | 1 | - | Pending |";
const write = (root, path, text) => writeFileSync(join(root, path), text);
const apply = (root, { files, dirs }) => {
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  for (const { path, after } of files) write(root, path, after);
};

for (const directory of [false, true]) {
  test("подготовка миграции сохраняет ручные байты " + (directory ? "каталога" : "файла"), () => {
    const { cwd: root, run, create } = legacyProject("standard", "local");
    const { id, path, strategy } = run(create);
    const api = createPlanStage({ root });
    const text = "\uFEFF" + api.render({ id, title: "Заголовок", strategy, sections: { goal: manual, stages } }).replaceAll("\n", "\r\n");
    write(root, path, text);
    if (directory) {
      const first = api.migrate(id, { to: "directory", dryRun: true });
      api.migrate(id, { to: "directory", revision: first.revision });
    }
    const env = { root, api, settings: resolveConfig(root), trusted: {} };
    const plan = api.locate(id);
    const request = { plan: id, revision: plan.revision, composition: { type: "bugfix" } };
    const before = currentPlan(root, path);
    const prepared = prepareComposition(env, request, { version: 3 });
    assert.equal(prepared.migrated, true);
    assert.equal(currentPlan(root, path), before);
    assert.notEqual(prepareComposition(env, request, { version: 4 }).digest, prepared.digest);
    assert.throws(() => prepareComposition(env, { ...request, revision: "0".repeat(64) }, { version: 3 }), /редакц/i);
    const { plan: after } = api.parse(prepared.text);
    assert.equal(after.schemaVersion, 3);
    assert.equal(after.status, "active");
    assert.equal(after.type, "bugfix");
    assert.equal(hash(after.sections.goal), hash(api.parse(before).plan.sections.goal));
    assert.deepEqual(after.strategy, strategy);
    assert.equal(after.stages[0].status, "Pending");
    prepared.change.guard();
    apply(root, prepared.change);
    assert.equal(currentPlan(root, path), prepared.text);
    assert.equal(readFileSync(join(root, path), "utf8").startsWith("<!-- planflow:directory:1 -->"), directory);
  });
}

test("предпросмотр пересмотра привязан к изменившемуся родителю определения", () => {
  const { cwd: root, run, create } = legacyProject("standard", "local");
  const { id, path } = run(create);
  const api = createPlanStage({ root });
  const dir = ".planstage/schemas/custom";
  const parent = ".planstage/schemas/parent";
  for (const folder of [dir,parent]) mkdirSync(join(root,folder), { recursive: true });
  write(root, dir + "/schema.yaml", "version: 1\nextends: parent\nsections: {}\n");
  const definition = "version: 1\nextends: standard\nsections: {}\n";
  write(root, parent + "/schema.yaml", definition);
  const text = api.render({ id, title: "План", composition: { schema: "custom", type: "bugfix" }, sections: { goal: manual, stages } });
  write(root, path, text);
  const env = { root, api, settings: resolveConfig(root), trusted: {} };
  const input = { plan: id, revision: api.locate(id).revision, composition: {} };
  const before = prepareComposition(env, input, { version: 1 });
  write(root, parent + "/schema.yaml", definition + "# изменён родитель\n");
  assert.throws(() => before.change.guard(), /определени|правил/i);
  const after = prepareComposition(env, input, { version: 1 });
  assert.equal(after.migrated, false);
  assert.notEqual(after.digest, before.digest);
  assert.equal(api.parse(after.text).plan.type, "bugfix");
  assert.equal(hash(api.parse(after.text).plan.sections.goal), hash(manual));
});

function fixture(options = {}) {
  const f = setup(options);
  const old = f.run(f.create);
  write(f.root, old.path, f.api.render({ id: old.id, title: "Таймер", strategy: old.strategy,
    sections: { ...sections(1), goal: manual } }));
  commitFixture(f.git);
  return { ...f, old };
}

function commitFixture(git) {
  git("add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "Legacy input");
}

function deferredOperation(adapter, input, kind, point) {
  const original = adapter.apply.bind(adapter);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  adapter.apply = async op => {
    if (point === "after" && op.kind === kind && op.id === input.operationId)
      throw Error("Ответ закрытия потерян");
    const result = await original(op);
    if (op.kind === "open" && op.payload.state.open[input.operationId]) {
      entered.resolve();
      await resume.promise;
      if (point === "before") throw Error("Ответ регистрации потерян");
    }
    return result;
  };
  return {
    entered: entered.promise,
    resume: resume.resolve,
    restore: () => { adapter.apply = original; },
  };
}

async function reachBarrier(barrier, writing, during) {
  try {
    await Promise.race([barrier.entered, writing.then(value => assert.fail(JSON.stringify(value)))]);
    await during();
  } finally { barrier.resume(); }
  try {
    assert.equal((await writing).status, "UNKNOWN");
  } finally { barrier.restore(); }
}

for (const source of ["shared-clones", "local-worktrees"]) {
  test("запись v2 и миграция сериализуются и восстанавливаются — " + source, { timeout: 20000 }, async t => {
    const shared = source === "shared-clones" ? new MemoryRegistry() : undefined;
    const { old, root, git } = fixture(shared ? { registry: shared } : {});
    const adapter = shared ?? localRegistry(root, "repo");
    const api = createPlanStage({ root, registry: adapter });
    await connect(api.managed,{root,registry:adapter});
    const temporary = mkdtempSync(join(root, "..", "migration-peer-"));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const peerRoot = join(temporary, "repo");
    if (shared) execFileSync("git", ["clone", "-q", "--no-local", root, peerRoot]);
    else git("worktree", "add", "-qb", "migration-peer", peerRoot);
    const peerAdapter = shared ?? localRegistry(peerRoot, "repo");
    const peer = createPlanStage({ root: peerRoot, registry: peerAdapter });
    if (shared) await connect(peer.managed,{root:peerRoot,registry:peerAdapter});
    const sourceText = api.locate(old.id).text;
    const forMigration = () => request({ plan: old.id, revision: api.locate(old.id).revision, composition: {} });
    const forWrite = () => request({ revision: peer.locate(old.id).revision, section: "goal", input: "Другая редакция." });

    const migration = forMigration();
    const preview = ready(await api.managed.previewComposition(migration));
    const edit = forWrite();
    const holdWrite = deferredOperation(peerAdapter, edit, "write", "before");
    const writing = peer.write(old.id, edit);
    await reachBarrier(holdWrite, writing, async () => {
      assert.notEqual((await api.managed.applyComposition({ ...migration, digest: preview.digest })).status, "READY");
      assert.equal(api.locate(old.id).text, sourceText);
      assert.equal(peer.locate(old.id).text, sourceText);
    });
    const aborted = await peer.managed.recover({ actor: edit.actor, operationId: edit.operationId });
    assert.equal(aborted.applied, false, JSON.stringify(aborted));
    assert.deepEqual(await peer.write(old.id, edit), aborted);

    const migrate = forMigration();
    const proposal = ready(await api.managed.previewComposition(migrate));
    const holdMigration = deferredOperation(adapter, migrate, "applyComposition", "after");
    const applying = api.managed.applyComposition({ ...migrate, digest: proposal.digest });
    await reachBarrier(holdMigration, applying, async () => {
      assert.equal((await peer.write(old.id, forWrite())).status, "UNKNOWN");
      assert.equal(api.locate(old.id).text, sourceText);
      assert.equal(peer.locate(old.id).text, sourceText);
    });
    assert.equal(api.locate(old.id).schemaVersion, 3);
    assert.equal((await peer.write(old.id, forWrite())).status, "UNKNOWN");
    const migrated = ready(await api.managed.recover({ actor: migrate.actor, operationId: migrate.operationId }));
    assert.equal(migrated.applied, true);
    const final = await adapter.read("repo");
    assert.equal(final.state.legacy[old.id], undefined);
    assert.ok(final.state.migrated.includes(old.id));
    assert.equal(peer.locate(old.id).schemaVersion, 2);
    assert.equal((await peer.write(old.id, forWrite())).status, "UNKNOWN");
    assert.equal(peer.locate(old.id).text, sourceText);
    assert.deepEqual(await api.managed.applyComposition({ ...migrate, digest: proposal.digest }), migrated);
    assert.equal((await adapter.read("repo")).version, final.version);
  });
}

test("публичная миграция проверяет дрейф определений и штатный перенос v2", async () => {
  const { root, api, old } = fixture();
  await connect(api.managed);
  const moved = ready(await api.transition(old.id, "verify", request({
    reason: "Проверка проекта", revision: api.locate(old.id).revision, to: "verifying"
  })));
  assert.match(moved.path, /\/verifying\//);
  const index = moved.path.replace(/[^/]+$/, "README.md");
  assert.match(readFileSync(join(root, index), "utf8"), new RegExp(moved.path.split("/").at(-1)));
  const dir = ".planstage/schemas/custom";
  const parent = ".planstage/schemas/parent";
  for (const folder of [dir,parent]) mkdirSync(join(root,folder), { recursive: true });
  write(root, dir + "/schema.yaml", "version: 1\nextends: parent\nsections: {}\n");
  const definition = "version: 1\nextends: strict\nsections: {}\n";
  const parentFile = parent + "/schema.yaml";
  write(root, parentFile, definition);
  const input = request({ plan: old.id, revision: api.locate(old.id).revision, composition: { schema: "custom" } });
  const first = ready(await api.managed.previewComposition(input));
  write(root, parentFile, definition + "# изменился после просмотра\n");
  assert.notEqual((await api.managed.applyComposition({ ...input, digest: first.digest })).status, "READY");
  assert.equal(api.locate(old.id).schemaVersion, 2);
  const second = ready(await api.managed.previewComposition(input));
  assert.deepEqual((await api.managed.applyComposition({ ...input, digest: second.digest })).reasons, ["OPERATION_CONFLICT"]);
  const result = ready(await api.managed.applyComposition({ ...input, operationId:undefined, digest: second.digest }));
  assert.equal(api.locate(old.id).path, moved.path);
  assert.equal(api.model(old.id).plan.status, "verifying");
  assert.equal(result.localRevision, api.locate(old.id).revision);

  write(root, parentFile, definition + "# новое определение действующего плана\n");
  assert.ok(api.model(old.id).diagnostics.some(d => d.code === "DEFINITIONS_CHANGED"));
  assert.notEqual((await api.write(old.id, request({ revision: result.localRevision, section: "goal", input: "Обход" }))).status, "READY");
  const revise = request({ plan: old.id, revision: result.localRevision, composition: {} });
  const approved = ready(await api.managed.previewComposition(revise));
  ready(await api.managed.applyComposition({ ...revise, digest: approved.digest }));
  assert.equal(api.model(old.id).diagnostics.some(d => d.code === "DEFINITIONS_CHANGED"), false);
  assert.equal(hash(api.model(old.id).plan.sections.goal), hash(manual));
});

test("Пересмотр процесса не разрешает откатить поставку до и после применения",async()=>{
  const {root,api,old,git}=fixture();
  const sha=git("rev-parse","HEAD");
  const {sections}=await import("../helpers/sections.mjs");
  const file=join(root,old.path);
  const original=api.render({id:old.id,title:"Delivered",strategy:old.strategy,sections:sections(1,sha)});
  writeFileSync(file,original);
  await connect(api.managed);
  const m=api.managed,plan=old.id;
  const preview=composition=>request({plan,revision:api.locate(plan).revision,composition});
  const apply=async input=>{
    const report=ready(await m.previewComposition(input));
    return ready(await m.applyComposition({...input,digest:report.digest}));
  };
  const migrated=await apply(preview({type:"feature"}));
  const evidence=revision=>({records:[{plan,stage:"ST-01",check:"CHECK-01",revision,source:"commit",
    author:"alice",log:"proof.log",digest:hash("proof"),input:sha,result:"passed",limitations:[]}]});
  writeFileSync(join(root,"proof.log"),"proof");
  ready(await m.publishBasis(request({plan,revision:migrated.localRevision,evidence:evidence(migrated.localRevision)})));
  const current=readFileSync(file,"utf8");
  const rollback=()=>writeFileSync(file,readFileSync(file,"utf8").replace(sha+" | Committed","- | Pending"));
  const change={execution:{mode:"parallel",maxParallel:2}};
  rollback();
  assert.notEqual((await m.previewComposition(preview(change))).status,"READY");
  writeFileSync(file,current);
  await apply(preview(change));
  rollback();
  assert.notEqual((await m.publishBasis(request({plan,revision:api.locate(plan).revision}))).status,"READY");
});

test("Отдельный старт не переносит результат поставки из v2 через промежуточный v3",async()=>{
  const {root,api,old,git}=fixture();
  const sha=git("rev-parse","HEAD");
  write(root,old.path,api.render({id:old.id,title:"Delivered",strategy:old.strategy,sections:sections(1,sha)}));
  const env={root,api,settings:resolveConfig(root),trusted:{}};
  const moved=prepareComposition(env,{plan:old.id,revision:api.locate(old.id).revision,composition:{}},{version:1});
  apply(root,moved.change);
  const before=currentPlan(root,old.path);
  const view=await initProject(root,{independent:true,dryRun:true});
  assert.equal(view.registry.status,"BLOCKED");
  assert.ok(view.registry.plans[0].reasons.includes("STAGE_RESULT"));
  assert.equal(currentPlan(root,old.path),before);
  assert.equal((await localRegistry(root,"repo").read("repo")).version,0);
});
