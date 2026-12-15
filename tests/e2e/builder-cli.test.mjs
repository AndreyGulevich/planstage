import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, connect } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
import example from "../../examples/builder/input.json" with { type: "json" };

test("Пример из руководства создаёт один план v4 даже при повторе запроса", async () => {
  const { run, api, m } = setup();
  await connect(m);
  const preview = run(["builder", "preview"], 0, JSON.stringify(example));
  assert.equal(preview.status, "READY");
  assert.equal(preview.canCreate, true);
  const request = JSON.stringify({ ...example, digest: preview.digest, operationId: "create-bell" });
  const create = () => run(["builder", "create"], 0, request);
  const result = create();
  assert.equal(result.status, "READY");
  assert.equal(result.id, preview.id);
  assert.equal(api.locate(result.id).schemaVersion, 4);
  assert.equal(create().localRevision, result.localRevision);
  assert.deepEqual(api.list().map(plan => plan.id), [result.id]);
});

test("CLI каталога, подключения и подтверждения совпадает с библиотекой", async () => {
  const { run, api, m } = setup();
  assert.deepEqual(run(["catalog"]), JSON.parse(JSON.stringify(await api.builder.catalog())));
  assert.match(run(["create", "--interactive"], 2).errors[0].message, /TTY/);
  await connect(m);
  const data = { actor: "alice", name: "Clock", slug: "clock", issue: "TEST-1", sections: sections(1) };
  const preview = run(["builder", "preview"], 0, JSON.stringify(data));
  assert.equal(preview.digest, (await api.builder.preview(data)).digest);
  const created = run(
    ["builder", "create"],
    0,
    JSON.stringify({ ...data, digest: preview.digest, operationId: "create" }),
  );
  assert.equal(api.locate(created.id).schemaVersion, 4);
  assert.deepEqual(run(["migration-report"]).issues, []);
});

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
test("опись обнаруживает манифест навыков 0.6.1 и старую схему до загрузки проекта", () => {
  const { run, root } = setup();
  const dir = join(root, ".agents/skills");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".planstage.json"), JSON.stringify({ version: "0.6.1" }));
  writeFileSync(join(root, ".planstage/config.yaml"), "version: 1\nschema: vinteo-v1\n");
  const report = run(["migration-report"], 1);
  assert.deepEqual(
    report.issues.map((i) => i.code),
    ["OLD_SCHEMA", "MANIFEST"],
  );
});

test("Опись не пропускает план без ID в реестре формата 3",async()=>{
  const {m,api,root,run}=setup();
  await connect(m);
  const data={actor:"alice",name:"Clock",slug:"clock",issue:"TEST-1",sections:sections(1)};
  const {digest}=await api.builder.preview(data);
  const {id,path}=await api.builder.create({...data,digest,operationId:"create"});
  writeFileSync(join(root,path),api.locate(id).text.replace(id,""));
  const report=run(["migration-report"],1);
  assert.ok(report.issues.some(i=>i.path===path && i.code==="MISSING_ID"));
});

test("Действия каталога и описи учитывают локальный v2 и клон без привязки",async()=>{
  const {root,run,create} = setup();
  const {markProject} = await import("../helpers/coordination.mjs");
  const local = run(create);
  assert.equal(run(["catalog"]).registry.state,"local-v2");
  assert.match(run(["migration-report"]).issues.find(i=>i.path===local.path).action,/локальную работу с v2/);
  markProject(root);
  const registry = run(["catalog"]).registry;
  assert.equal(registry.state,"needs-init");
  assert.match(registry.action,/общий источник/);
  assert.equal(run(["migration-report"],1).issues.find(i=>i.code==="INIT_REQUIRED").action,registry.action);
});
