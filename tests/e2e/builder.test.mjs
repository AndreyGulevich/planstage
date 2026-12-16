import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, connect, request, ready } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
import { appendFileSync } from "node:fs";
test("просмотр без подключения, повтор и изменение индекса", async () => {
  const { api, m, root } = setup(),
    b = api.builder;
  const data = request({
    slug: "clock",
    name: "Clock",
    issue: "TEST-1",
    sections: sections(1),
    composition: { schema: "strict" },
  });
  const presets = (await b.catalog()).presets;
  assert.equal(presets.length, 7);
  assert.ok(presets.some((p) => p.key === "batch"));
  assert.equal(ready(await b.preview(data)).canCreate, false);
  await connect(m);
  const before = ready(await b.preview(data));
  assert.ok(before.text.includes("schemaVersion: 4"));
  appendFileSync(root + "/docs/plans/active/README.md", "\n");
  assert.equal((await b.create({ ...data, digest: before.digest })).status, "BLOCKED");
  const after = ready(await b.preview(data));
  const apply = { ...data, digest: after.digest, operationId:"fresh-preview" };
  const saved = ready(await b.create(apply));
  assert.equal(ready(await b.create(apply)).id, saved.id);
  assert.equal(api.locate(saved.id).text, after.text);
  const preset = request({
    key: "my-test",
    composition: { schema: "standard", actors: { count: "single", assignment: "self" } },
  });
  const digest = ready(await b.previewPreset(preset)).digest;
  ready(await b.savePreset({ ...preset, digest }));
  assert.ok((await b.catalog()).presets.some((p) => p.key === "my-test"));
});
test("ошибка путей в параллельном плане видна до записи", async () => {
  const { api } = setup();
  const data = request({
    slug: "parallel",
    name: "Parallel",
    issue: "TEST-2",
    sections: sections(1),
    composition: { preset: "batch" },
  });
  assert.equal((await api.builder.preview(data)).status, "BLOCKED");
});
test("сохранённый набор доступен прямому create с реестром формата 3", async () => {
  const { api, m } = setup();
  await connect(m);
  const preset = request({ key: "mine", composition: { actors: { count: "single", assignment: "self" } } });
  ready(
    await api.builder.savePreset({
      ...preset,
      digest: ready(await api.builder.previewPreset(preset)).digest,
    }),
  );
  const created = ready(
    await m.createComposed(
      request({
        slug: "saved",
        name: "Saved",
        issue: "TEST-8",
        composition: { preset: "mine" },
        sections: sections(1),
      }),
    ),
  );
  assert.equal(api.model(created.id).plan.composition.actors.count, "single");
});

import { createPlanStage } from "../../dist/index.js";
import { project } from "../helpers/packed.mjs";

test("v4 объединяет четыре схемы, сохраняя паспорт и допуск enterprise", async () => {
  const { api, root, m, run } = setup();
  const catalog = run(["catalog"]);
  for (const id of ["standard", "lightweight", "strict", "enterprise"])
    assert.ok(catalog.schemas.includes(id), id);
  const fields = api.builder.sections({ schema: "enterprise", type: "feature" });
  assert.equal(fields.length, 24);
  const composition = { schema: "enterprise", strategy: { delivery: "commit", target: "main" } };
  const draft = request({
    slug: "big",
    passport: { owner: "alice", participants: "alice и bob", reviewDate: "2099-12-14" },
    name: "Big",
    issue: "TEST-1",
    composition,
    sections: {
      ...Object.fromEntries(fields.map((s) => [s.id, "Текст"])),
      stages: "| ST-01 | Этап | Нет | 1 | 0 | 1 | - | Pending |",
      checks: "| CHECK-01 | ST-01 Проверка | Pending |",
    },
  });
  assert.throws(() => api.resolveComposition(composition));
  assert.throws(() => api.resolveComposition({ ...composition, schemaVersion: 4, type: "bugfix" }));
  const limited = createPlanStage({ root, trusted: { composition: { allowed: { schemas: ["strict"] } } } });
  assert.ok(!(await limited.builder.catalog()).schemas.includes("enterprise"));
  assert.notEqual((await limited.builder.preview(draft)).status, "READY");
  await connect(m);
  for (const input of [
    draft,
    request({ slug: "small", name: "Small", issue: "TEST-2", sections: sections(1) }),
  ]) {
    const preview = ready(await api.builder.preview(input));
    const made = ready(await api.builder.create({ ...input, digest: preview.digest }));
    assert.equal(api.locate(made.id).text, preview.text);
    if (input === draft) {
      assert.match(preview.text, /\| Исходное состояние \|/);
      assert.equal((preview.text.match(/^## /gm) ?? []).length, 24);
      assert.equal(api.model(made.id).plan.schema, "enterprise");
      assert.match(preview.text, /Следующий пересмотр:\*\* 2099-12-14/);
      assert.match(preview.text, /Автор и участники приёмки \| alice и bob/);
      assert.deepEqual(api.checkAll().errors, []);
      assert.deepEqual(api.validate(made.id, {mode:"draft"}).errors, []);
      assert.ok(api.validate(made.id, { mode: "review" }).errors.length);
      assert.notEqual((await api.delivery(made.id, {})).status, "READY");
    }
  }
  assert.deepEqual(
    api
      .list()
      .map((p) => p.schema)
      .sort(),
    ["enterprise", "strict"],
  );
});

test("переносимый v4 в enterprise не отменяет обязательные проверки проекта", async () => {
  const { cwd: root } = project("enterprise");
  const api = createPlanStage({ root });
  assert.ok((await api.builder.catalog()).schemas.includes("lightweight"));
  const strategy = { delivery: "mr", target: (await api.builder.catalog()).target };
  const composition = { schemaVersion: 4, schema: "lightweight", strategy };
  const result = api.resolveComposition(composition);
  assert.equal(result.policy.workflow.requirePlanApproval, true);
  assert.equal(result.policy.workflow.requireSuccessfulCI, true);
  assert.throws(() =>
    api.resolveComposition({ ...composition, strategy: { ...strategy, delivery: "commit" } }),
  );
  const preview = ready(
    await api.builder.preview(
      request({
        slug: "lite",
        name: "Lite",
        issue: "TEST-3",
        composition,
        sections: {
          goal: "Цель",
          scope: "Объём",
          stages: "| ST-01 | Этап | Нет | 1 | 0 | 1 | - | Pending |",
          checks: "| CHECK-01 | ST-01 Проверка | Pending |",
        },
      }),
    ),
  );
  assert.doesNotMatch(preview.text, /Паспорт функциональности/);
});

test("Конструктор отклоняет несовместимую версию и стратегию вне composition",async()=>{
  const {api,m}=setup();
  await connect(m);
  const data=request({slug:"sample",name:"Sample",issue:"TEST-1",sections:sections(1)});
  const {digest}=ready(await api.builder.preview(data));
  for (const extra of [{target:"other"},{delivery:"mr"},{epic:"demo"},{epicMerge:"git"},{schemaVersion:3},{composition:{schemaVersion:3}}]) {
    assert.equal((await api.builder.preview({...data,...extra})).status,"BLOCKED");
    assert.equal((await api.builder.create({...data,...extra,digest})).status,"BLOCKED");
  }
  assert.equal(api.list().length,0);
});

test("Обязательное согласование enterprise исключает запись неисполнимого переносимого плана", async () => {
  const { cwd: root } = project("enterprise");
  const api = createPlanStage({ root }), m = api.managed;
  const data = request({
    name: "Lite", slug: "lite", issue: "TEST-4",
    composition: { schema: "lightweight", strategy: { delivery: "mr", target: "next" } },
    sections: { goal: "Цель", scope: "Объём", stages: "| ST-01 | Этап | Нет | 1 | 0 | 1 | - | Pending |",
      checks: "| CHECK-01 | ST-01 Проверка | Pending |" },
  });
  const preview = ready(await api.builder.preview(data));
  assert.equal(preview.canCreate, false);
  assert.deepEqual(preview.restrictions, ["PLAN_APPROVAL_UNKNOWN"]);
  assert.match(preview.message, /enterprise/);
  assert.deepEqual((await api.builder.create({ ...data, digest: preview.digest })).reasons, preview.restrictions);
  assert.deepEqual((await m.createComposed({...data, operationId:"direct"})).reasons, preview.restrictions);
  assert.deepEqual(api.list(), []);
});

test("Обязательные подтверждения видны до записи и после неё, без вызова источника", async () => {
  const { root, m, api, run } = setup();
  await connect(m);
  const input = { name:"Clock", slug:"clock", issue:"TEST-1", sections:sections(1) };
  assert.deepEqual(ready(await api.builder.preview(input)).warnings, []);
  const data = {...input,sections:{...input.sections,"current-state":"До","target-state":"После",rollback:"Откат"},
    composition:{preset:"safe-migration",strategy:{delivery:"commit"}},stageFiles:{"ST-01":["a.ts"]}};
  const warnings = ["reviewStage","automated","manual"].map(kind=>({kind,reason:"CHECK_EVIDENCE_REQUIRED"}));
  const preview = ready(await api.builder.preview(data));
  assert.deepEqual(preview.warnings, warnings);
  assert.equal(preview.canCreate, true);
  assert.deepEqual(run(["builder","preview"],0,JSON.stringify(data)).warnings, warnings);
  assert.deepEqual(ready(await api.create({...data,dryRun:true})).warnings, warnings);
  let calls = 0;
  const client = createPlanStage({ root, hooks:{verifyChecks:async () => { calls++; return []; }} });
  assert.deepEqual(ready(await client.builder.preview(data)).warnings, []);
  assert.equal(calls, 0);
  assert.deepEqual(ready(await api.builder.create({...data,digest:preview.digest})).warnings, warnings);
});

test("Прямой create возвращает поле стратегии v4 и подсказку вместо неопределённой записи", async () => {
  const { m, api, run } = setup();
  await connect(m);
  const data = { name:"Clock", slug:"clock", issue:"TEST-1" };
  const create = ["create", "--schema-version", "4", "--name", data.name, "--slug", data.slug, "--issue", data.issue];
  for (const result of [await api.create({...data,delivery:"commit"}), run([...create,"--delivery","commit"],1)]) {
    assert.equal(result.status,"BLOCKED");
    assert.deepEqual(result.reasons,["INVALID_FIELD"]);
    assert.equal(result.field,"delivery");
    assert.match(result.message,/composition\.strategy/);
  }
  assert.deepEqual(api.list(), []);
});

test("Каталог показывает требования safe-migration до заполнения плана без сетевых обращений", async () => {
  const {cwd:root,git} = project("strict","gitlab");
  git("update-ref","refs/remotes/origin/main","HEAD");
  let calls = 0;
  const provider = {type:"gitlab",project:"https://example.test/team/repo",async inspect(){calls++;throw Error();}};
  for (const [client,kinds] of [[undefined,["reviewStage","automated","manual"]],[provider,["manual"]]]) {
    const { builder } = createPlanStage({root,provider:client});
    const catalog = await builder.catalog();
    const preset = catalog.presets.find(p => p.key === "safe-migration");
    assert.deepEqual(preset.warnings.map(w => w.kind),kinds);
    const input = {
      name:"Clock",slug:"clock",issue:"TEST-1",composition:{preset:preset.key},stageFiles:{"ST-01":["a.ts"]},
      sections:{...sections(1),"current-state":"До","target-state":"После",rollback:"Откат"},
    };
    const preview = ready(await builder.preview(input));
    assert.deepEqual(preview.warnings,preset.warnings);
    assert.equal(preview.canCreate,true);
  }
  assert.equal(calls,0);
});
