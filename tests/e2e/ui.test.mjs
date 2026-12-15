import { test } from "node:test";
import assert from "node:assert/strict";
import { sections } from "../helpers/sections.mjs";
import { setup, request as operation, connect, ready } from "../helpers/managed.mjs";
import { startUI } from "../../dist/cli/ui.mjs";
import { request } from "node:http";
test("локальная сессия ограничена источником и одноразовым ключом", async (t) => {
  const { root } = setup(),
    ui = await startUI(root);
  t.after(() => ui.close());
  const url = new URL(ui.url),
    origin = url.origin;
  const call = (method, body, headers = {}) =>
    fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const key = url.hash.slice(1);
  assert.equal((await call("session", { key }, { origin: "https://example.org" })).status, 403);
  assert.equal(
    await new Promise((resolve) => {
      request(origin + "/", { headers: { host: "example.org" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).end();
    }),
    403,
  );
  const { token } = await (await call("session", { key })).json();
  assert.ok(token);
  assert.equal((await call("session", { key })).status, 403);
  const auth = { authorization: "Bearer " + token };
  for (const action of ["catalog", "actorOptions", "selectActor"])
    assert.equal((await call(action, {})).status, 403);
  assert.equal((await call("catalog", {}, auth)).status, 200);
  assert.equal((await call("create", {}, { ...auth, origin: "https://example.org" })).status, 403);
  assert.equal((await call("other", {}, auth)).status, 404);
  assert.equal((await call("catalog", { data: "x".repeat(1100000) }, auth)).status, 413);
  assert.ok((await fetch(origin)).headers.get("content-security-policy").includes("frame-ancestors 'none'"));
});

test("браузер, API и CLI подтверждают один снимок только в выбранном корне", async (t) => {
  const { root, m, api, run } = setup();
  await connect(m);
  const ui = await startUI(root);
  t.after(() => ui.close());
  const { origin, hash } = new URL(ui.url);
  let token;
  const call = async (method, input) => {
    const res = await fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(input),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  token = (await call("session", { key: hash.slice(1) })).token;
  const draft = { actor: "alice", name: "Shared", slug: "shared", issue: "TEST-1", sections: sections(1) };
  const preview = ready(await call("preview", draft));
  assert.equal(preview.digest, ready(await api.builder.preview(draft)).digest);
  assert.equal(preview.digest, run(["builder", "preview"], 0, JSON.stringify(draft)).digest);
  assert.notEqual((await call("preview", { ...draft, slug: "../../outside" })).status, "READY");
  assert.notEqual((await call("create", operation(draft))).status, "READY");
  assert.equal(api.list().length, 0);
  const confirm = operation({ ...draft, digest: preview.digest });
  const first = ready(await call("create", confirm));
  assert.equal(ready(await call("create", confirm)).id, first.id);
  assert.equal(api.locate(first.id).text, preview.text);
  assert.equal(api.list().length, 1);
  ui.close();
  await assert.rejects(fetch(origin));
});

test("мастера формируют сводку и открытые проверки enterprise из введённых этапов", async () => {
  const { stageSections } = await import("../../dist/cli/stages.mjs");
  const steps = [
    { id: "ST-01", title: "Первый", deps: "", size: "2", check: "Начало" },
    { id: "ST-02", title: "Второй", deps: "ST-01", size: "3", check: "Окончание" },
  ];
  const result = stageSections(steps, true, "commit");
  assert.match(result.stages, /Коммиты реализации \| 2/);
  assert.match(result.stages, /Общий объём логики \| 5/);
  assert.match(result.stages, /ST-02 \| Второй \| ST-01 \| 3 \| 0 \| 3 \| Нет \| Pending/);
  assert.match(result.checks, /- \[ \] CHECK-02: Окончание/);
  assert.match(stageSections(steps, true, "mr").stages, /MR реализации \| 2/);
  assert.doesNotMatch(stageSections(steps, false, "commit").stages, /Коммиты реализации/);
});

import { draft as makePlan } from "../helpers/managed.mjs";
import { writeFileSync, readFileSync, readdirSync, symlinkSync, renameSync } from "node:fs";
import { join } from "node:path";
import { MemoryRegistry } from "../helpers/registry.mjs";

async function session(t, root, options) {
  const ui = await startUI(root, options);
  t.after(() => ui.close());
  const { origin, hash } = new URL(ui.url);
  let token;
  const call = async (method, input = {}, expected = 200) => {
    const res = await fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(input),
    });
    assert.equal(res.status, expected, method);
    return res.json();
  };
  token = (await call("session", { key: hash.slice(1) })).token;
  return call;
}

test("пустой черновик v4 в обзоре отличим от повреждения и не даёт допуска", async (t) => {
  const { project } = await import("../helpers/packed.mjs");
  const { createPlanStage } = await import("../../dist/index.js");
  const { cwd: root, run, create } = project();
  const { id, path } = run(create);
  const call = await session(t, root);
  const overview = await call("overview");
  assert.equal(overview.partial, true);
  const [row] = overview.plans;
  assert.equal(row.invalid, true);
  assert.equal(row.draft, true);
  assert.equal(overview.draftsOnly, true);
  assert.equal((await call("detail", { id })).draft, true);
  const work = await call("work");
  assert.deepEqual(work.available, []);
  assert.deepEqual(work.denied, [{ plan: id, reasons: ["INVALID_PLAN"] }]);
  const { managed } = createPlanStage({ root });
  assert.notEqual((await managed.publishBasis(operation({ plan: id, revision: row.revision }))).status, "READY");
  const file = join(root, path), other = join(file, "../other.md");
  const template = readFileSync(file, "utf8");
  writeFileSync(file, template.replace(/^## .*\{#goal\}$/m, ""));
  const damaged = await call("overview");
  assert.ok(damaged.plans[0].invalid && !damaged.plans[0].draft);
  assert.ok(damaged.partial && !damaged.draftsOnly);
  writeFileSync(file, template);
  writeFileSync(other, Buffer.from([255]));
  const broken = await call("overview");
  assert.equal(broken.partial, true);
  assert.equal(broken.plans[0].draft, true);
  assert.ok(!broken.draftsOnly);
  writeFileSync(other, template);
  const duplicate = await call("overview");
  assert.equal(duplicate.plans.length, 2);
  assert.ok(duplicate.plans.every((p) => p.invalid && !p.draft));
  assert.ok(!duplicate.draftsOnly);
});

test("обзор сохраняет локальные планы без реестра и изолирует ошибки документов", async (t) => {
  const { root, api, m } = setup({ registry: new MemoryRegistry() });
  const call = await session(t, root);
  assert.deepEqual((await call("overview")).plans, []);
  assert.equal((await call("overview")).registry, "LOCAL_V2");
  await connect(m);
  const { plan, revision } = await makePlan(m);
  const doc = api.locate(plan);
  writeFileSync(join(root, doc.path, "../broken.md"), "---\nschemaVersion: 9\n---\n# Broken");
  const result = await call("overview");
  assert.ok(result.partial);
  assert.ok(result.registry);
  const row = result.plans.find((p) => p.id === plan);
  assert.equal(row.title, "Clock");
  assert.equal(row.schema, "strict");
  assert.equal(row.revision, revision);
  assert.equal(row.status, "active");
  assert.equal(row.path, undefined);
  const card = await call("detail", { id: plan });
  assert.equal(card.goal.trim(), "Пауза");
  assert.equal(card.revision, revision);
  assert.deepEqual(card.progress, (await api.graph(plan)).progress);
  assert.equal(card.stages.length, 2);
  assert.deepEqual((await call("work", { actor: "alice" })).available, []);
  await call("detail", { id: "../config.yaml" }, 400);
  await call("work", { actor: "alice", mode: "declared" }, 400);
});

test("персональный допуск совпадает с CLI и не выдаёт занятый READY", async (t) => {
  const { root, m, api, run } = setup();
  await connect(m);
  const d = await makePlan(m);
  ready(await m.publishBasis(operation(d)));
  ready(await m.claim(operation({ ...d, stage: "ST-01" })));
  const before = await m.assignments({});
  const file = join(root, api.locate(d.plan).path);
  const bytes = readFileSync(file);
  const call = await session(t, root);
  const card = await call("detail", { id: d.plan });
  assert.equal(card.stages[0].eligibility, "READY");
  assert.equal(card.stages[0].owner, "alice");
  assert.deepEqual(card.progress, run(["graph", d.plan]).progress);
  const acceptance = await api.acceptance(d.plan);
  assert.equal(card.acceptance, acceptance.status);
  assert.ok(card.acceptanceReasons.length);
  assert.deepEqual(card.acceptanceReasons, acceptance.reasons);
  assert.ok(card.acceptanceOpenChecks.includes("CHECK-01"));
  assert.deepEqual(card.acceptanceOpenChecks, acceptance.openChecks);
  const work = await call("work", { actor: "bob" });
  assert.equal(work.mode, "connected");
  assert.deepEqual(work.assigned, []);
  const cli = run(["next", d.plan, "--verified", "--actor", "bob"]);
  assert.deepEqual(
    work.available.map((r) => r.stage),
    [cli.next],
  );
  assert.equal(cli.next, "ST-02");
  assert.ok(work.denied.some((r) => r.stage === "ST-01" && r.reasons.includes("OCCUPIED")));
  assert.deepEqual(
    (await call("work", { actor: "alice" })).assigned.map((r) => r.stage),
    ["ST-01"],
  );
  assert.deepEqual((await call("work", { actor: "unknown" })).available, work.available);
  assert.deepEqual(await m.assignments({}), before);
  assert.deepEqual(readFileSync(file), bytes);
});

test("карточка убирает назначение, изменившееся после чтения реестра", async () => {
  const registry = new MemoryRegistry();
  const { m, api } = setup({ registry });
  await connect(m);
  const d = await makePlan(m);
  ready(await m.publishBasis(operation(d)));
  const stage = "ST-01";
  const { assignmentVersion } = ready(await m.claim(operation({ ...d, stage })));

  const read = registry.read.bind(registry);
  let reads = 0;
  registry.read = async (project) => {
    const snapshot = await read(project);
    if (++reads === 2) ready(await m.release(operation({ ...d, stage, assignmentVersion })));
    return snapshot;
  };
  const card = await api.workspace.detail(d.plan);
  assert.equal(card.revision, d.revision);
  assert.equal(card.registry, "STALE_SNAPSHOT");
  assert.equal(card.stages.find((s) => s.id === stage).owner, undefined);
  assert.deepEqual(card.acceptanceReasons, ["STALE_SNAPSHOT"]);
  const refreshed = await api.workspace.detail(d.plan);
  assert.equal(refreshed.registry, null);
  assert.equal(refreshed.stages.find((s) => s.id === stage).owner, undefined);
});

test("список v2 показывает архив, пересмотр и блокировку, сбой чтения соседа не скрывает цель", async (t) => {
  const { root, run, create, api } = setup();
  const plan = run(create);
  const file = join(root, plan.path);
  const source = readFileSync(file, "utf8");
  const body = source
    .replace("P2", "P2\n- **Следующий пересмотр:** 2001-01-01")
    .replace("{#goal}", "{#goal}\n\nТаймер");
  writeFileSync(file, body);
  for (const state of ["completed", "cancelled", "blocked", "verifying"]) {
    writeFileSync(
      join(file, "../../", state === "blocked" ? "active" : state, state + ".md"),
      body.replace(plan.id, plan.id + "-" + state.toUpperCase()).replace("active", state),
    );
  }
  const call = await session(t, root);
  const { plans } = await call("overview");
  assert.equal(plans.length, 5);
  for (const p of plans) {
    assert.equal(p.schema, "strict");
    assert.equal(p.review.overdue, !["completed", "cancelled"].includes(p.status));
    assert.equal(p.blocked, p.status === "blocked");
    assert.equal(p.waiting, p.status === "verifying");
    assert.ok(api.list({ status: p.status }).some((r) => r.id === p.id));
  }
  await assert.rejects(api.graph(plan.id));
  const { review } = await call("detail", { id: plan.id });
  assert.deepEqual(review, { date: "2001-01-01", overdue: true });
  writeFileSync(join(file, "../invalid.md"), Buffer.from([255]));
  assert.ok((await call("overview")).partial);
  const card = await call("detail", { id: plan.id });
  assert.match(card.goal, /Таймер/);
  assert.equal(card.acceptance, "UNKNOWN");
});

test("Без доверенных фактов выбор исполнителя не даёт допуска к этапу", async (t) => {
  const { root, m } = setup({hooks:{verifyChecks: async q => [{
    ...q, reviewer:"bob", source:"ci", version:"1", result:"passed",
  }]}});
  await connect(m);
  const d = await makePlan(m,{composition:{review:{plan:"required"}}});
  ready(await m.publishBasis(operation(d)));
  const call = await session(t, root);
  await call("selectActor",{actor:"alice"});
  const work = await call("work");
  assert.equal(work.mode, "connected");
  assert.deepEqual(work.available, []);
  assert.ok(work.denied.some((r) => r.reasons.includes("CHECK_EVIDENCE_REQUIRED")));
});

test("правка первого плана во время проверки второго отменяет персональный допуск", async () => {
  let change;
  const hooks = {
    async verifyChecks(input) {
      if (change && input.plan.endsWith("-SECOND")) {
        change();
        change = undefined;
      }
      return [{ ...input, reviewer:"bob", source:"ci", version:"1", result:"passed" }];
    },
  };
  const { root, m, api } = setup({ hooks });
  await connect(m);
  const first = await makePlan(m);
  const second = await makePlan(m, { slug: "second", composition:{review:{plan:"required"}} });
  for (const plan of [first, second]) ready(await m.publishBasis(operation(plan)));
  const file = join(root, api.locate(first.plan).path);
  change = () => writeFileSync(file, readFileSync(file, "utf8").replace("Пауза", "Отмена"));
  const work = await api.workspace.work("alice");
  assert.equal(change, undefined);
  assert.deepEqual(work.available, []);
  assert.ok(work.partial);
});

test("изменение цели при проверке следующего плана отменяет подсказку v2", async () => {
  let change;
  const hooks = {
    async verifyChecks(input) {
      if (change && input.plan.endsWith("-ZZ-MANAGED")) {
        change();
        change = undefined;
      }
      return [{ ...input, reviewer:"bob", source:"ci", version:"1", result:"passed" }];
    },
  };
  const { root, m, api, git, run, create } = setup({ hooks });
  const { id, path, strategy } = run(create);
  const file = join(root, path);
  const text = api.render({ id, title: "Таймер", strategy, sections: sections(1) });
  writeFileSync(file, text);
  await connect(m);
  const managed = await makePlan(m, { slug: "zz-managed", composition:{review:{plan:"required"}} });
  ready(await m.publishBasis(operation(managed)));
  assert.deepEqual((await api.workspace.work("alice")).legacy, [{ plan: id, stage: "ST-01" }]);

  change = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit", "-qm", "Advance target", "--allow-empty");
  const work = await api.workspace.work("alice");
  assert.equal(change, undefined);
  assert.equal(readFileSync(file, "utf8"), text);
  assert.deepEqual(work.legacy, []);
  assert.deepEqual(work.denied, [{ reasons: ["INPUT_CHANGED"] }]);
});

test("Автоматический ID не зависит от справочника, выбранный ID сохраняется", async (t) => {
  const { root, m, api } = setup();
  const file = join(root, ".planstage/config.yaml");
  const config = readFileSync(file, "utf8");
  const actors = (list) => writeFileSync(file, config.replace(/actors: .+/, "actors: " + list));
  const call = await session(t, root);
  const initial = readdirSync(join(root, ".git"), { recursive: true });
  const first = await call("actorOptions");
  assert.match(first.actor,/^wt-[a-f0-9]{24}$/);
  assert.deepEqual(first, {mode:"local", actors:["alice","bob","joe"],actor:first.actor,source:"worktree"});
  actors("{joe: human}");
  assert.equal((await call("actorOptions")).actor, first.actor);
  assert.equal((await api.workspace.actorOptions()).source, "unavailable");
  await assert.rejects(api.workspace.selectActor("joe"));
  actors("{}");
  assert.deepEqual(await call("actorOptions"), { ...first, actors:[] });
  assert.deepEqual(readdirSync(join(root, ".git"), { recursive: true }), initial);
  writeFileSync(file, config);
  await call("actorOptions", { actor: "bob" }, 400);
  await call("selectActor", { actor: "a/b" }, 400);
  await call("selectActor", { actor: "alice", path: "x" }, 400);
  assert.equal((await call("selectActor", { actor: "alice" })).source, "selected");
  assert.equal((await (await session(t, root))("actorOptions")).actor, "alice");
  await connect(m);
  assert.equal((await api.workspace.actorOptions()).actor, "alice");
  const d = await makePlan(m);
  ready(await m.publishBasis(operation(d)));
  ready(await m.claim(operation({ ...d, stage: "ST-01" })));
  assert.equal((await call("actorOptions")).actor, "alice");
  await call("selectActor", { actor: "bob" });
  actors("{joe: human}");
  assert.equal((await call("actorOptions")).actor, "bob");
  actors("{}");
  assert.deepEqual(await call("actorOptions"), { mode: "connected", actors: [], actor: "bob", source:"selected" });
  actors("{joe: human}");
  await call("selectActor", { actor: "ext@example.org" });
  assert.equal((await (await session(t, root))("actorOptions")).actor, "ext@example.org");
  writeFileSync(file, config.replace("projectId: repo", "projectId: other"));
  assert.deepEqual(await call("actorOptions"), { mode: "unavailable", actors: [], actor: null,source:"unavailable" });
  await call("selectActor", { actor: "alice" }, 400);
});

test("выбор изолирован в рабочей копии Git, ссылки и повреждённая привязка закрывают выбор", async (t) => {
  const { root, git, m } = setup();
  git("add", ".planstage/config.yaml");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "config");
  const other = root + "-linked";
  git("worktree", "add", "--detach", other);
  const call = await session(t, root);
  await call("selectActor", { actor: "bob" });
  assert.match((await (await session(t, other))("actorOptions")).actor, /^wt-/);
  const directory = join(root, ".git", "planstage");
  const path = join(directory, readdirSync(directory)[0]);
  renameSync(path, path + "-saved");
  symlinkSync(path + "-saved", path, "dir");
  assert.equal((await call("actorOptions")).actor, null);
  await call("selectActor", { actor: "joe" }, 400);
  await connect(m);
  const binding = readdirSync(directory).find((name) => name.startsWith("binding-"));
  writeFileSync(join(directory, binding, "binding.json"), "{}");
  assert.deepEqual(await call("actorOptions"), { mode: "unavailable", actors: [], actor: null,source:"unavailable" });
  await call("selectActor", { actor: "alice" }, 400);
});

test("Переопределение исполнителя действует один раз, старый параметр authority отклоняется", async (t) => {
  const { root, m } = setup();
  await assert.rejects(startUI(root, { authority:{} }),/authority/);
  const call = await session(t, root);
  await connect(m);
  await call("selectActor", {actor:"alice"});
  assert.equal((await call("work",{actor:"bob"})).actor,"bob");
  assert.equal((await call("work")).actor,"alice");
  await call("work",{actor:"../x"},400);
});

test("вне Git ручной ID действует только в текущей сессии и конфигурации", async (t) => {
  const { root } = setup();
  renameSync(join(root, ".git"), join(root, "saved-git"));
  const file = join(root, ".planstage/config.yaml");
  const config = readFileSync(file, "utf8");
  writeFileSync(file, config.replace(/actors: .+/, "actors: {}"));
  const call = await session(t, root);
  await call("selectActor", { actor: "alice" });
  assert.equal((await call("actorOptions")).actor, "alice");
  assert.equal((await (await session(t, root))("actorOptions")).actor, "local");
  writeFileSync(file, config);
  assert.equal((await call("actorOptions")).actor, "local");
  await call("selectActor", { actor: "bob" });
  renameSync(join(root, "saved-git"), join(root, ".git"));
  assert.match((await call("actorOptions")).actor, /^wt-/);
});

test("пустой ключ actors допускает автоматический и ручной выбор ID", async (t) => {
  const { root } = setup();
  const file = join(root, ".planstage/config.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/actors: .+/, "actors:"));
  const call = await session(t, root);
  assert.equal((await call("actorOptions")).source, "worktree");
  await call("selectActor", { actor: "alice" });
  assert.equal((await call("actorOptions")).actor, "alice");
  const { createPlanStage } = await import("../../dist/index.js");
  await connect(createPlanStage({ root }).managed,{root});
  assert.deepEqual(await call("actorOptions"), { mode: "connected", actors: [], actor:"alice",source:"selected" });
  await call("selectActor", { actor: "bob" });
  assert.equal((await call("actorOptions")).actor, "bob");
});

test("Предупреждения конструктора видны в UI и не снимают проверку при публикации",async t => {
  const {root,m}=setup();
  await connect(m);
  const call = await session(t,root);
  const data = {slug:"plan",name:"Plan",issue:"TEST-1",sections:sections(1),composition:{review:{plan:"required"}}};
  const preview = ready(await call("preview",data));
  assert.deepEqual(preview.warnings,[{kind:"reviewPlan",reason:"CHECK_EVIDENCE_REQUIRED"}]);
  const created = ready(await call("create",{...data,digest:preview.digest}));
  assert.deepEqual(created.warnings,preview.warnings);
  assert.equal((await m.publishBasis({plan:created.id,revision:created.localRevision})).status,"UNKNOWN");
});
