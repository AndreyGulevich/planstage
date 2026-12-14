import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, connect, draft, ready, request } from "../helpers/managed.mjs";
import { localRegistry } from "../../dist/index.js";
test("смена протокола и перенос v3 только после освобождения", async () => {
  const { m, api, root } = setup();
  await connect(m);
  assert.equal(
    (
      await m.createComposed(
        request({
          schemaVersion: 3,
          composition: { schemaVersion: 4 },
          slug: "wrong",
          name: "Wrong",
          issue: "TEST-2",
        }),
      )
    ).status,
    "BLOCKED",
  );
  const d = await draft(m, { composition: { actors: { mode: "agent" } } });
  ready(await m.publishBasis(request(d)));
  const args = { plan: d.plan, stage: "ST-01" };
  const a = ready(await m.claim(request(args)));
  assert.equal((await m.upgrade(request({ dryRun: true }))).status, "BLOCKED");
  ready(await m.release(request({ ...args, assignmentVersion: a.assignmentVersion })));
  const before = ready(await m.upgrade(request({ dryRun: true })));
  const confirm = request({ digest: before.digest });
  ready(await m.upgrade(confirm));
  ready(await m.upgrade(confirm));
  assert.equal((await localRegistry(root, "repo").read("repo")).protocol, 2);
  const move = request({ ...d, composition: { schemaVersion: 4 } });
  const preview = ready(await m.previewComposition(move));
  assert.equal(preview.composition.actors.count, "single");
  ready(await m.applyComposition({ ...move, digest: preview.digest }));
  assert.equal(api.locate(d.plan).schemaVersion, 4);
});
test("права отдельного плана не дают права на смену протокола", async () => {
  const authority = {
    verify: async (r) => ({
      ...r,
      decision: r.action === "enroll" || r.plan === "local" ? "READY" : "BLOCKED",
    }),
  };
  const { m } = setup({ authority });
  await connect(m, "verified");
  assert.equal((await m.upgrade(request({ dryRun: true, plan: "local" }))).status, "BLOCKED");
});

test("Набор с одним execution не снимает ограничения v3 при переносе", async () => {
  const {m}=setup();
  await connect(m);
  const d=await draft(m,{composition:{actors:{mode:"human"},review:{stage:"required"},acceptance:{manual:"required"}}});
  ready(await m.upgrade(request({digest:ready(await m.upgrade(request({dryRun:true}))).digest})));
  const move=request({...d,composition:{schemaVersion:4,preset:"batch"}});
  const preview=ready(await m.previewComposition(move));
  assert.equal(preview.composition.execution.mode,"parallel");
  assert.equal(preview.composition.actors.count,"single");
  assert.equal(preview.composition.review.stage,"required");
  assert.equal(preview.composition.acceptance.manual,"required");
  ready(await m.applyComposition({...move,digest:preview.digest}));
});

test("Смена planned очищает только унаследованных владельцев",async()=>{
  const {m}=setup();
  await connect(m);
  ready(await m.upgrade(request({digest:ready(await m.upgrade(request({dryRun:true}))).digest})));
  const owners={"ST-01":"joe","ST-02":"alice"};
  const d=await draft(m,{composition:{actors:{assignment:"planned",owners}}});
  for (const assignment of ["self","coordinator"]) {
    const move=request({...d,composition:{actors:{assignment}}});
    const preview=ready(await m.previewComposition(move));
    assert.equal(preview.composition.actors.assignment,assignment);
    assert.ok(!Object.hasOwn(preview.composition.actors,"owners"));
    assert.notEqual((await m.previewComposition({...move,composition:{actors:{assignment,owners}}})).status,"READY");
    if (assignment==="coordinator") ready(await m.applyComposition({...move,digest:preview.digest}));
  }
});

test("Протокол 1 отклоняет готовую композицию v4 до записи", async () => {
  const { api, m, root } = setup();
  await connect(m);
  const registry = localRegistry(root, "repo");
  const before = await registry.read("repo");
  const composition = api.resolveComposition({ schemaVersion: 4 }).composition;
  const result = await m.createComposed(request({ name: "Test", slug: "test", issue: "T-1", composition }));
  assert.deepEqual(result.reasons, ["UPGRADE_REQUIRED"]);
  assert.deepEqual(await registry.read("repo"), before);
  assert.deepEqual(api.list(), []);
});

test("Явный запрос v3 без подключения не создаёт v2", async () => {
  const { api } = setup();
  const result = await api.create({ name: "Test", slug: "test", issue: "T-1", schemaVersion: 3 });
  assert.deepEqual(result.reasons, ["ENROLL_REQUIRED"]);
  assert.deepEqual(api.list(), []);
});

test("Несовместимая версия при правке v4 отклоняется до подтверждения", async () => {
  const { m } = setup();
  await connect(m);
  ready(await m.upgrade(request({ digest: ready(await m.upgrade(request({ dryRun: true }))).digest })));
  const d = await draft(m);
  for (const schemaVersion of [2, 3]) {
    const input = request({ ...d, composition: { schemaVersion, actors: { count: "single" } } });
    assert.deepEqual((await m.previewComposition(input)).reasons, ["VERSION_CONFLICT"]);
    assert.deepEqual((await m.applyComposition(input)).reasons, ["VERSION_CONFLICT"]);
  }
});
