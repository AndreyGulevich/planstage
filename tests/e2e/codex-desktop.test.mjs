import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { emptyProject, temp } from "../helpers/packed.mjs";
import { server } from "../helpers/codex-server.mjs";

async function setup(fault) {
  const fake = server(temp, emptyProject().cwd, fault);
  const { desktop } = await import("../../dist/providers/codex-desktop.mjs");
  if (fault === "unsafe") {
    const copy = join(fake.root, "codex");
    copyFileSync(fake.installation.executable, copy);
    fake.installation.executable = copy;
  }
  const adapter = desktop(fake.root, fake.installation);
  return { ...fake, adapter, cap: await adapter.probe() };
}

test("Отдельный процесс создаёт именованный чат и освобождает его", async () => {
  const { adapter, cap, calls, opened, root } = await setup();
  assert.equal(cap.canDiscuss, true);
  assert.match(cap.profileHash, /^[a-f0-9]{64}$/);
  const thread = await adapter.create("P1 main", "discuss");
  assert.equal(thread.cwd, root);
  const log = calls();
  const start = log.find((x) => x.method === "thread/start");
  assert.equal(start.params.ephemeral, false);
  assert.equal(start.params.sandbox, "read-only");
  assert.equal(start.params.approvalPolicy, "on-request");
  assert.equal(start.params.cwd, root);
  assert.equal(log.find((x) => x.method === "thread/name/set").params.name, "P1 main");
  assert.notEqual(log.at(-1).pid, start.pid);
  await adapter.open(thread.id);
  assert.equal(opened[0], "codex://threads/" + thread.id);
  const client = randomUUID();
  assert.deepEqual(await adapter.enqueue(thread.id, client, "только stdio"), { queueId: "q" });
  assert.equal((await adapter.queue(thread.id)).nextCursor, "next");
  assert.equal((await adapter.turns(thread.id)).data[0].status, "completed");
  assert.equal((await adapter.items(thread.id, thread.id, "next")).data[0].item.text, "Ответ");
  const all = calls();
  assert.equal(all.filter((x) => x.method === "turn/start" || x.method === "thread/resume").length, 0);
  assert.ok(all.every((x) => !x.args.join(" ").includes("только stdio")));
  assert.ok(all.every((x) => x.method !== "initialize" || x.params.capabilities.experimentalApi));
  assert.equal(all.find((x) => x.method === "account/read").params.refreshToken, false);
  assert.equal(all.find((x) => x.method === "thread/items/list").params.cursor, "next");
});
for (const fault of ["schema", "version", "profile", "unsafe", "permission", "invalid", "oversize"])
  test("Запрет отправки • " + fault, async () => {
    const { cap, adapter } = await setup(fault);
    assert.equal(cap.canImplement, false);
    assert.equal(cap.canDiscuss, false);
    assert.ok(cap.reasons.length);
    await assert.rejects(adapter.create("P1 main", "discuss"));
    await assert.rejects(adapter.enqueue(randomUUID(), randomUUID(), "x"));
  });
for (const fault of ["wide", "cwd"])
  test("Проверка прав и корня • " + fault, async () => {
    const { adapter, calls } = await setup(fault);
    await assert.rejects(adapter.create("P1 ST-01", "implement"));
    assert.equal(calls().filter((x) => x.method === "thread/start").length, 1);
    assert.equal(calls().find((x) => x.method === "thread/start").params.sandbox, "workspace-write");
  });
test("Недопустимый UUID", async () => {
  const { adapter, opened } = await setup();
  await assert.rejects(adapter.open(randomUUID() + "?x"));
  assert.deepEqual(opened, []);
});
for (const fault of ["lost", "mismatch"])
  test("Не повторять отправку • " + fault, async () => {
    const { adapter, calls } = await setup(fault);
    const { id } = await adapter.create("P1 main", "discuss");
    await assert.rejects(adapter.enqueue(id, randomUUID(), "x"));
    assert.equal(calls().filter((x) => x.method === "thread/queue/add").length, 1);
  });
test("Отбросить чужой ход", async () => {
  const { adapter } = await setup("turn");
  const { id } = await adapter.create("P1 main", "discuss");
  await assert.rejects(adapter.items(id, id));
});
test("Имя сохраняется с задержкой, создание не повторяется", async () => {
  const { adapter, calls } = await setup("late");
  await adapter.create("P1 ST-01", "implement");
  const starts = calls().filter((x) => x.method === "thread/start");
  assert.equal(starts.length, 1);
  assert.equal(starts[0].params.config.sandbox_workspace_write.exclude_slash_tmp, true);
  assert.equal(starts[0].params.config.sandbox_workspace_write.exclude_tmpdir_env_var, true);
  assert.equal(calls().filter((x) => x.method === "thread/read").length, 3);
});
test("Отклонить схему без QueuedSubmission.input до отправки", async () => {
  const { cap, adapter } = await setup("missing-input");
  assert.deepEqual(cap.reasons, ["CODEX_SCHEMA"]);
  assert.equal(cap.canDiscuss, false);
  assert.equal(cap.canImplement, false);
  await assert.rejects(adapter.create("P1 main", "discuss"));
  await assert.rejects(adapter.enqueue(randomUUID(), randomUUID(), "x"));
});
test("Закрытие RPC не ждёт потомка, унаследовавшего stdout", { timeout: 2500 }, async () => {
  const { cap } = await setup("inherited");
  assert.deepEqual(cap.reasons, ["CODEX_RPC"]);
  assert.equal(cap.canDiscuss, false);
});

test("установленный Desktop выбирает собственный CLI и отвергает подмену в PATH", async (t) => {
  const { desktop } = await import(join(temp, "node_modules/planstage/dist/providers/codex-desktop.mjs"));
  const { symlinkSync, writeFileSync, unlinkSync } = await import("node:fs");
  const { cwd } = emptyProject();
  const fake = server(temp, cwd);
  fake.installation.matrix[0].permissions = "desktop-current";
  const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  process.env.PATH = cwd;
  const adapter = desktop(cwd, fake.installation);
  assert.equal(adapter.checkCommand, undefined);
  const local = join(cwd, "node_modules");
  symlinkSync(join(temp, "node_modules"), local);
  assert.equal(adapter.checkCommand, "./node_modules/planstage/bin/planstage.mjs");
  const cap = await adapter.probe();
  assert.equal(cap.permissions, "desktop-current");
  assert.equal(cap.canDiscuss && cap.canOpen && cap.canImplement, true);
  unlinkSync(local);
  process.env.PATH = join(temp, "node_modules/.bin");
  assert.equal(adapter.checkCommand, "planstage");
  writeFileSync(join(cwd, "planstage"), "#!/bin/sh\nexit 1", { mode: 0o755 });
  process.env.PATH = cwd + ":" + process.env.PATH;
  assert.equal(adapter.checkCommand, undefined);
});

test("планирование включено только для испытанной пары", async (t) => {
  const { desktop } = await import(join(temp, "node_modules/planstage/dist/providers/codex-desktop.mjs"));
  const { project } = await import("../helpers/packed.mjs");
  const { cwd } = project("strict", "local");
  const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  process.env.PATH = join(temp, "node_modules/.bin") + ":" + previous;

  async function check(fault, expected, options = {}) {
    const fake = server(temp, options.cwd ?? cwd, fault);
    Object.assign(fake.installation.matrix[0], {
      canPlan: true, permissions: "desktop-current", ...options.entry,
    });
    if (fault === "missing") fake.installation.executable += ".missing";
    const adapter = desktop(fake.root, fake.installation);
    try {
      const cap = await adapter.probe();
      assert.equal(cap.canPlan, expected, fault);
      if (fault === "cwd") {
        await assert.rejects(adapter.create("Planning", "implement"), /CODEX_CWD/);
        assert.equal(fake.calls().some(x => x.method === "thread/queue/add"), false);
      }
    } finally { adapter.close(); }
  }
  await check("qualified", true);
  await check("disabled", false, {entry:{canPlan:false}});
  await check("permissions", false, {entry:{permissions:undefined}});
  await check("version", false);
  await check("other-cli", false, {entry:{cli:"1.0.1"}});
  await check("missing", false);
  await check("profile", false);
  await check("cwd", true);
  await check("unbound", false, {cwd:emptyProject().cwd});
  process.env.PATH = cwd;
  await check("no-planstage", false);
});

test("в поставляемой матрице Desktop планирование отключено", async () => {
  const { systemMatrix } = await import(join(temp, "node_modules/planstage/dist/providers/codex-desktop.mjs"));
  const matrix = systemMatrix();
  assert.ok(matrix.some(({ cli, desktop }) => cli === "0.177.4" && desktop === "26.1209.41427"));
  for (const entry of matrix) assert.equal(entry.canPlan, false, entry.desktop);
});
