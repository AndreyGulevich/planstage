import { coordination, localV2 } from "../helpers/coordination.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { draft, ready, request } from "../helpers/managed.mjs";
import { createPlanStage, initProject, localRegistry } from "../../dist/index.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sections } from "../helpers/sections.mjs";

async function existingV3(composition) {
  const {root}=await localV2();
  const api=createPlanStage({root});
  const plan="PLAN-20261214-CLOCK";
  const text=api.render({id:plan,title:"Clock",sections:sections(1),composition});
  writeFileSync(join(root,"docs/plans/active/2026-12-14-clock.md"),text);
  const review=await initProject(root,{independent:true,dryRun:true});
  ready(review.registry);
  ready((await initProject(root,{independent:true,revision:review.revision})).registry);
  const registry=localRegistry(root,"repo");
  const {revision,schemaVersion}=api.locate(plan);
  assert.equal(schemaVersion,3);
  return {api,m:api.managed,registry,d:{plan,revision}};
}

test("Перенос существующего v3 только после освобождения", async () => {
  const {m,api,d,registry}=await existingV3({actors:{mode:"agent"}});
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
  ready(await m.publishBasis(request(d)));
  const args = { plan: d.plan, stage: "ST-01" };
  const a = ready(await m.claim(request(args)));
  const move = request({ ...d, composition: { schemaVersion: 4 } });
  assert.deepEqual((await m.previewComposition(move)).reasons,["ACTIVE_ASSIGNMENTS"]);
  ready(await m.release(request({ ...args, assignmentVersion: a.assignmentVersion })));
  assert.equal((await registry.read("repo")).protocol, 3);
  const preview = ready(await m.previewComposition(move));
  assert.equal(preview.composition.actors.count, "single");
  ready(await m.applyComposition({ ...move, digest: preview.digest }));
  assert.equal(api.locate(d.plan).schemaVersion, 4);
});
test("Набор с одним execution не снимает ограничения v3 при переносе", async () => {
  const {m,d}=await existingV3({actors:{mode:"human"},review:{stage:"required"},acceptance:{manual:"required"}});
  const move=request({...d,composition:{schemaVersion:4,preset:"batch"}});
  const preview=ready(await m.previewComposition(move));
  assert.equal(preview.composition.execution.mode,"parallel");
  assert.equal(preview.composition.actors.count,"single");
  assert.equal(preview.composition.review.stage,"required");
  assert.equal(preview.composition.acceptance.manual,"required");
  ready(await m.applyComposition({...move,digest:preview.digest}));
});

test("Смена planned очищает только унаследованных владельцев",async()=>{
  const {m}=await coordination();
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

test("Формат 3 отклоняет готовую композицию v3 до записи", async () => {
  const { api, m, registry } = await coordination();
  const before = await registry.read("repo");
  const composition = api.resolveComposition({}).composition;
  const result = await m.createComposed(request({ name: "Test", slug: "test", issue: "T-1", composition }));
  assert.deepEqual(result.reasons, ["V4_REQUIRED"]);
  assert.deepEqual(await registry.read("repo"), before);
  assert.deepEqual(api.list(), []);
});

test("Явный запрос v3 без подключения не создаёт v2", async () => {
  const {root}=await localV2();
  const api=createPlanStage({root});
  const result = await api.create({ name: "Test", slug: "test", issue: "T-1", schemaVersion: 3 });
  assert.deepEqual(result.reasons, ["INIT_REQUIRED"]);
  assert.deepEqual(api.list(), []);
});

test("Несовместимая версия при правке v4 отклоняется до подтверждения", async () => {
  const { m } = await coordination();
  const d = await draft(m);
  for (const schemaVersion of [2, 3]) {
    const input = request({ ...d, composition: { schemaVersion, actors: { count: "single" } } });
    assert.deepEqual((await m.previewComposition(input)).reasons, ["VERSION_CONFLICT"]);
    assert.deepEqual((await m.applyComposition(input)).reasons, ["VERSION_CONFLICT"]);
  }
});

import { snapshotDigest } from "../../dist/index.js";
test("Старый внешний источник запрещает сохранение исполнителя", async () => {
  const {api,registry}=await coordination({external:true});
  const before=await api.workspace.actorOptions();
  const {digest,...data}=await registry.read("repo");
  data.protocol=2;
  data.state.mode="verified";
  registry.snapshots.set("repo",{...data,digest:snapshotDigest(data)});
  await assert.rejects(api.workspace.selectActor("joe"),/LEGACY_REGISTRY/);
  assert.deepEqual(await api.workspace.actorOptions(),before);
});
