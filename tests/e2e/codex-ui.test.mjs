import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { request as http } from "node:http";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { startUI } from "../../dist/cli/ui.mjs";
import { desktop as adapter } from "../../dist/providers/codex-desktop.mjs";
import { bin, temp } from "../helpers/packed.mjs";
import { setup, draft, connect, ready, request } from "../helpers/managed.mjs";

const confirm = ({ requestId, digest }) => ({ requestId, digest });
const page = (data) => ({ data, nextCursor: null });
const profileHash = "b".repeat(64);
function mock(root) {
  return {
    checkCommand: "planstage",
    calls: [],
    thread: randomUUID(),
    async probe() {
      return { profileHash, canDiscuss: true, canImplement: true, canOpen: true, reasons: [] };
    },
    async read(id) {
      return { id, cwd: root, status: { type: "idle" } };
    },
    async create() {
      this.calls.push("create");
      return this.read(this.thread);
    },
    async open() {
      this.calls.push("open");
    },
    async enqueue(_, clientUserMessageId) {
      this.calls.push("enqueue");
      this.message = { id: randomUUID(), clientUserMessageId };
      return { queueId: this.message.id };
    },
    async queue() {
      return page([this.message]);
    },
    async turns() {
      return page([]);
    },
    close() {
      this.calls.push("close");
    },
  };
}

async function session(t, root, desktop) {
  const ui = await startUI(root, { desktop });
  t.after(() => ui.close());
  const { origin, hash } = new URL(ui.url);
  let token;
  const call = async (method, input = {}, expected = 200, headers = {}, signal) => {
    const res = await fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer " + token, ...headers },
      body: JSON.stringify(input),
      signal,
    });
    assert.equal(res.status, expected, method);
    const raw = await res.text();
    for (const secret of [root, profileHash, desktop?.thread].filter(Boolean))
      assert.ok(!raw.includes(secret), method);
    assert.doesNotMatch(raw, /threadId|profileHash|stderr/);
    return JSON.parse(raw);
  };
  const key = hash.slice(1);
  const info = await call("session", { key });
  token = info.token;
  assert.ok(token);
  await call("session", { key }, 403);
  return { call, info, ui, origin };
}

async function fixture(t, checkCommand = "planstage") {
  const { root, m } = setup();
  await connect(m);
  const d = await draft(m);
  ready(await m.publishBasis(request(d)));
  const desktop = Object.assign(mock(root), { checkCommand });
  const target = { plan: d.plan, actor: "alice", mode: "split", intent: "discuss" };
  return { root, m, desktop, target, ...(await session(t, root, desktop)) };
}

test("сверка отменяет неотправленный просмотр и сохраняет отправленное поручение", async (t) => {
  const { call, desktop, target } = await fixture(t);
  const input = confirm(ready(await call("codexPreview", target)).value);
  const subject = { plan: target.plan, actor: target.actor, requestId: input.requestId };
  assert.equal((await call("codexReconcile", { ...subject, actor: "bob" })).status, "BLOCKED");
  assert.deepEqual(ready(await call("codexReconcile", subject)).value, { recorded: false });
  assert.equal((await call("codexSend", input)).status, "BLOCKED");
  assert.deepEqual(desktop.calls, []);

  const next = confirm(ready(await call("codexPreview", target)).value);
  ready(await call("codexSend", next));
  assert.deepEqual(ready(await call("codexReconcile", { ...subject, requestId: next.requestId })).value, { recorded: true });
  assert.equal(desktop.calls.filter((call) => call === "enqueue").length, 1);
});

test("обычная сессия не включает Codex", async (t) => {
  const { root } = setup();
  const { info, call } = await session(t, root);
  assert.ok(!info.codex);
  await call("codexCapabilities", {}, 404);
  await call("overview");
  assert.ok(!existsSync(join(root, ".git", "planstage-codex")));
});

test("сессия Codex отклоняет подмену входа до обращения к адаптеру", async (t) => {
  const { info, call, origin, desktop, target, m } = await fixture(t);
  assert.equal(info.codex, true);
  let probes = 0;
  desktop.probe = async () => {
    probes++;
    throw Error();
  };
  await call("codexCapabilities", {}, 403, { authorization: "Bearer fake" });
  await call("codexCapabilities", {}, 403, { origin: "https://example.org" });
  await call("codexCapabilities", {}, 403, { "content-type": "text/plain" });
  assert.equal(
    await new Promise((resolve) => {
      http(
        origin + "/api/codexCapabilities",
        {
          method: "POST",
          headers: {
            host: "example.org",
            origin,
            "content-type": "application/json",
            authorization: "Bearer " + info.token,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      ).end("{}");
    }),
    403,
  );
  await call("codexCapabilities", { text: "z".repeat(1048576) }, 413);
  await call("codexCheck", {}, 404);
  const id = randomUUID();
  for (const [action, input] of [
    ["Capabilities", { root: "." }],
    ["Preview", { ...target, text: "do it" }],
    ["Preview", { ...target, newChat: 1 }],
    ["Preview", { ...target, stage: "ST-01" }],
    ["Preview", { ...target, intent: "implement", stage: "../" }],
    ["Preview", { ...target, linkId: id, newChat: true }],
    ["Send", { requestId: id }],
    ["Dismiss", { requestId: id, digest: ["0".repeat(64)] }],
    ["Open", { linkId: id, threadId: id }],
    ["Open", { linkId: [id] }],
    ["History", { plan: target.plan, actor: "../" }],
    ["Refresh", { requestIds: [] }],
    ["Refresh", { requestIds: Array.from({ length: 21 }, () => randomUUID()) }],
    ["Refresh", { requestIds: [id, randomUUID()], includeExcerpt: true }],
    ["Refresh", { requestIds: [id], includeExcerpt: "false" }],
  ])
    await call("codex" + action, input, 400);
  assert.equal(probes, 0);
  assert.deepEqual(desktop.calls, []);
  assert.deepEqual(ready(await m.assignments({})).assignments, []);
});

test("потеря HTTP-ответа и второе подтверждение дают одно обсуждение без назначения", async (t) => {
  const { call, desktop, target, m } = await fixture(t);
  assert.equal(ready(await call("codexCapabilities")).value.canDiscuss, true);
  const one = confirm(ready(await call("codexPreview", target)).value);
  const two = confirm(ready(await call("codexPreview", target)).value);
  assert.deepEqual(desktop.calls, []);
  const controller = new AbortController();
  const enqueue = desktop.enqueue;
  desktop.enqueue = async (...args) => {
    controller.abort();
    return enqueue.apply(desktop, args);
  };
  await assert.rejects(call("codexSend", one, 200, {}, controller.signal), { name: "AbortError" });
  const result = ready(await call("codexSend", one)).value;
  assert.equal(result.phase, "queued");
  assert.notEqual((await call("codexSend", two)).status, "READY");
  assert.deepEqual(desktop.calls, ["create", "open", "enqueue"]);
  assert.deepEqual(ready(await m.assignments({})).assignments, []);
  const groups = ready(await call("codexHistory", { plan: target.plan, actor: target.actor })).value;
  assert.equal(groups[0].links[0].linkId, result.linkId);
  const batch = ready(await call("codexRefresh", { requestIds: [one.requestId, randomUUID()] })).value;
  assert.equal(ready(batch[0]).value.phase, "queued");
  assert.equal(batch[1].status, "BLOCKED");
  ready(await call("codexOpen", { linkId: result.linkId }));
  assert.notEqual((await call("codexDismiss", one)).status, "READY");
  const other = setup();
  const second = mock(other.root);
  const foreign = await session(t, other.root, second);
  assert.notEqual((await foreign.call("codexOpen", { linkId: result.linkId })).status, "READY");
  assert.deepEqual(second.calls, []);
});

test("смена настроек аннулирует просмотр и разрешает новый без перезапуска", async (t) => {
  const { call, root, desktop, target } = await fixture(t);
  const first = confirm(ready(await call("codexPreview", target)).value);
  const file = join(root, ".planstage/config.yaml");
  appendFileSync(file, "\n# new revision\n");
  assert.notEqual((await call("codexSend", first)).status, "READY");
  assert.deepEqual(desktop.calls, []);
  const second = confirm(ready(await call("codexPreview", target)).value);
  ready(await call("codexSend", second));
});

test("на процесс одновременно читают не более двух запросов из всех пачек и сессий", async (t) => {
  let active = 0,
    peak = 0,
    calls = 0;
  const sessions = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const { root } = setup(),
        desktop = mock(root),
        probe = desktop.probe;
      desktop.probe = async () => {
        calls++;
        peak = Math.max(peak, ++active);
        await delay(15);
        active--;
        return probe();
      };
      return session(t, root, desktop);
    }),
  );
  await Promise.all(
    sessions.map(({ call }) => call("codexRefresh", { requestIds: [randomUUID(), randomUUID()] })),
  );
  assert.equal(calls, 6);
  assert.ok(peak <= 2);
});

test("закрытие UI завершает процесс проверки версии", async (t) => {
  const { root } = setup();
  const executable = join(temp, "probe.mjs"),
    marker = join(temp, "started");
  writeFileSync(
    executable,
    "#!" +
      process.execPath +
      "\nimport {writeFileSync} from 'node:fs'; writeFileSync(" +
      JSON.stringify(marker) +
      ",String(process.pid)); setTimeout(()=>{},5000)",
    { mode: 0o700 },
  );
  const { call, ui } = await session(t, root, adapter(root, { executable }));
  const pending = call("codexCapabilities").catch(() => {});
  for (let i = 0; i < 100 && !existsSync(marker); i++) await delay(10);
  const pid = Number(readFileSync(marker));
  ui.close();
  await pending;
  await delay(100);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

// Подменяем только системную установку в дочернем процессе установленного CLI.
function preloadMock(message, installed = false) {
  const data = (source) => "data:text/javascript," + encodeURIComponent(source);
  const fake = data(`
    import {randomUUID} from "node:crypto";
    import {appendFileSync} from "node:fs";
    const profileHash=${JSON.stringify(profileHash)}, page=${page};
    export function desktop(root) {
      appendFileSync("spawns", "init\\n");
      const adapter = (${mock})(root);
      if (${installed}) {
        const probe = adapter.probe;
        adapter.probe = async () => ({ ...await probe(), permissions: "desktop-current" });
        adapter.checkCommand = "./node_modules/planstage/bin/planstage.mjs";
      }
      return {...adapter, async queue(){return page([])},
        async turns(){return page([{id:"turn",status:"inProgress",completedAt:null}])},
        async items(){return page([{turnId:"turn",item:{type:"userMessage",clientId:${JSON.stringify(message)}}}])}};
    }
  `);
  const hook = data(`export async function resolve(specifier,context,next) {
    return specifier.endsWith("/codex-desktop.mjs") ? {url:${JSON.stringify(fake)},shortCircuit:true}:next(specifier,context);
  }`);
  return data(`import {register} from "node:module"; register(${JSON.stringify(hook)});`);
}
function cli(root, args, message) {
  return spawnSync(process.execPath, ["--import", preloadMock(message), bin, ...args, "--json"], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    timeout: 10000,
  });
}
test("установленный check только читает связанный ход в своей копии", async (t) => {
  const { root, call, target, desktop } = await fixture(t);
  const preview = ready(await call("codexPreview", { ...target, intent: "implement", stage: "ST-01" })).value;
  ready(await call("codexSend", confirm(preview)));
  const args = ["codex", "check", preview.requestId];
  const journal = join(root, ".git", "planstage-codex", "v1.json"),
    before = readFileSync(journal);
  const message = desktop.message.clientUserMessageId;
  const result = cli(root, args, message);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(ready(JSON.parse(result.stdout)).value.plan, target.plan);
  assert.deepEqual(readFileSync(journal), before);
  const other = cli(setup().root, args, message);
  assert.equal(other.status, 1);
  assert.equal(JSON.parse(other.stdout).status, "BLOCKED");
  assert.equal(cli(root, ["codex", "check", "../"]).status, 2);
  appendFileSync(join(root, ".planstage/config.yaml"), "\nwrong: true\n");
  const unavailable = cli(root, args, message);
  assert.equal(unavailable.status, 2);
  assert.equal(JSON.parse(unavailable.stdout).status, "UNKNOWN");
});

test("локальная команда из поручения Desktop подтверждает допуск без planstage в PATH", async (t) => {
  const { root, target, desktop } = await fixture(t);
  const { symlinkSync } = await import("node:fs");
  symlinkSync(join(temp, "node_modules"), join(root, "node_modules"));
  const { createPlanStage } = await import(join(temp, "node_modules/planstage/dist/index.js"));
  const probe = desktop.probe;
  desktop.probe = async () => ({ ...await probe(), permissions: "desktop-current" });
  desktop.checkCommand = "./node_modules/planstage/bin/planstage.mjs";
  const { codex } = createPlanStage({ root, desktop });
  const preview = ready(await codex.preview({ ...target, intent: "implement", stage: "ST-01" })).value;
  const command = desktop.checkCommand;
  const args = ["codex", "check", preview.requestId, "--json"];
  assert.ok(preview.text.includes([command, ...args].join(" ")));
  assert.equal(ready(await codex.send({ ...confirm(preview), acceptDesktopPermissions: true })).value.phase, "queued");
  const result = spawnSync(command, args, {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1",
      NODE_OPTIONS: "--import=" + preloadMock(desktop.message.clientUserMessageId, true) },
    encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(ready(JSON.parse(result.stdout)).value.plan, target.plan);
});

test("команда из поручения сверяет допуск с библиотечным адаптером в другом процессе", async (t) => {
  const name = "project-planstage";
  const { root, call, target, desktop } = await fixture(t, name);
  const preview = ready(await call("codexPreview", { ...target, intent: "implement", stage: "ST-01" })).value;
  ready(await call("codexSend", confirm(preview)));
  const turn = { id: randomUUID(), status: "inProgress", completedAt: null };
  const user = { type: "userMessage", clientId: desktop.message.clientUserMessageId };
  const runner = join(temp, name);
  const entry = pathToFileURL(join(bin, "../../dist/index.js")).href;
  writeFileSync(runner, `#!${process.execPath}
void (async () => {
  const { createPlanStage } = await import(${JSON.stringify(entry)});
  const root = process.cwd();
  const [area, operation, id, format] = process.argv.slice(2);
  if (area !== "codex" || operation !== "check" || format !== "--json") {
    process.exitCode = 2;
    return;
  }
  const page = (data) => ({ data, nextCursor: null });
  const desktop = {
    checkCommand: ${JSON.stringify(name)},
    probe: async () => ({
      profileHash: ${JSON.stringify(profileHash)}, canOpen: true, canDiscuss: true, canImplement: true, reasons: [],
    }),
    read: async (id) => ({ id, cwd: root, status: { type: "active" } }),
    queue: async () => page([]),
    turns: async () => page([${JSON.stringify(turn)}]),
    items: async (_, turnId) => page([{ turnId, item: ${JSON.stringify(user)} }]),
  };
  const result = await createPlanStage({ root, desktop }).codex.check(id);
  console.log(JSON.stringify(result));
  process.exitCode = { READY: 0, BLOCKED: 1, UNKNOWN: 2 }[result.status];
})();
`, { mode: 0o700 });
  const [command, ...args] = preview.text.match(/\b[\w.-]+ codex check [\da-f-]+ --json\b/)[0].split(" ");
  const result = spawnSync(command, args, {
    cwd: root, env: { ...process.env, PATH: temp + ":" + process.env.PATH }, encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(ready(JSON.parse(result.stdout)).value, {
    plan: target.plan, stage: "ST-01", revision: preview.revision, actor: target.actor,
  });
});

test("установленный CLI подключает адаптер только по ui --codex", async (t) => {
  for (const enabled of [false, true]) {
    const { root } = setup();
    const child = spawn(
      process.execPath,
      ["--import", preloadMock(), bin, "ui", ...(enabled ? ["--codex"] : [])],
      {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
        timeout: 10000,
      },
    );
    t.after(() => child.kill());
    const exited = once(child, "exit");
    const line = await Promise.race([
      once(child.stdout, "data").then(([chunk]) => String(chunk)),
      exited.then(() => ""),
    ]);
    const { origin, hash } = new URL(line.match(/http:\/\/\S+/)[0]);
    const session = await fetch(origin + "/api/session", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ key: hash.slice(1) }),
    });
    assert.equal(!!(await session.json()).codex, enabled);
    child.kill("SIGINT");
    assert.equal((await exited)[0], 0);
    const marker = join(root, "spawns");
    const spawns = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").length : 0;
    assert.equal(spawns, enabled ? 1 : 0);
  }
});

test("запрошенный фрагмент не раскрывает путь и идентификаторы Desktop", async (t) => {
  const { root, desktop, call, target } = await fixture(t);
  const { requestId } = ready(
    await call("codexSend", confirm(ready(await call("codexPreview", target)).value)),
  ).value;
  const turnId = randomUUID();
  let text = "Ход " + turnId.toUpperCase();
  desktop.queue = async () => page([]);
  desktop.turns = async () => page([{ id: turnId, status: "completed", completedAt: 1 }]);
  desktop.items = async () =>
    page([
      { turnId, item: { type: "userMessage", clientId: desktop.message.clientUserMessageId } },
      { turnId, item: { type: "agentMessage", phase: "final_answer", text } },
    ]);
  const excerpt = async (includeExcerpt) =>
    ready(ready(await call("codexRefresh", { requestIds: [requestId], includeExcerpt })).value[0]).value
      .excerpt;
  assert.equal(await excerpt(true), undefined);
  text = "готово";
  assert.equal(await excerpt(false), undefined);
  assert.equal(await excerpt(true), "готово");
  for (const id of [
    root,
    desktop.thread,
    profileHash,
    turnId,
    desktop.message.id,
    desktop.message.clientUserMessageId,
  ]) {
    text = id === root ? root : "Ссылка " + id.toUpperCase();
    assert.equal(await excerpt(true), undefined);
  }
});

test("фрагмент скрывает впервые найденный ID очереди после потери подтверждения", async (t) => {
  const { desktop, call, target } = await fixture(t);
  const enqueue = desktop.enqueue;
  desktop.enqueue = async (...args) => {
    await enqueue.apply(desktop, args);
    throw Error("lost");
  };
  const submission = ready(
    await call("codexSend", confirm(ready(await call("codexPreview", target)).value)),
  ).value;
  assert.equal(submission.phase, "unknown");
  const turnId = randomUUID();
  const { clientUserMessageId, id } = desktop.message;
  desktop.turns = async () => page([{ id: turnId, status: "completed", completedAt: 1 }]);
  desktop.items = async () =>
    page([
      { turnId, item: { type: "userMessage", clientId: clientUserMessageId } },
      { turnId, item: { type: "agentMessage", phase: "final_answer", text: "Очередь " + id.toUpperCase() } },
    ]);
  const batch = ready(
    await call("codexRefresh", { requestIds: [submission.requestId], includeExcerpt: true }),
  ).value;
  assert.equal(ready(batch[0]).value.phase, "answered");
  assert.equal(batch[0].value.excerpt, undefined);
});

test("Терминал, Моя работа, конструктор и Codex используют одну рабочую копию", async (t) => {
  const { root, m, run } = setup();
  await connect(m);
  const {plan} = await draft(m);
  const desktop = mock(root);
  const { call } = await session(t, root, desktop);
  const tab = await session(t,root);
  const {actor,source} = await call("actorOptions");
  assert.match(actor,/^wt-[a-f0-9]{24}$/);
  assert.equal(source,"worktree");
  const input = {name:"New",slug:"new",issue:"TEST-1",sections:(await import("../helpers/sections.mjs")).sections(1)};
  const target = { plan, mode:"split", intent:"discuss" };
  const draftPreview = ready(await call("preview", input));
  const preview = ready(await call("codexPreview",target)).value;
  assert.equal((await call("work")).actor, actor);
  assert.equal(draftPreview.actor, actor);
  assert.equal(preview.target.actor, actor);
  assert.equal(run(["builder","preview"],0,JSON.stringify(input)).actor,actor);
  assert.equal(run(["create","--schema-version","4","--name","New","--slug","new","--issue","TASK-1","--dry-run"]).actor,actor);
  await tab.call("selectActor",{actor:"bob"});
  assert.deepEqual((await call("create",{...input,digest:draftPreview.digest})).reasons,["STALE_PREVIEW"]);
  assert.deepEqual((await call("codexSend",confirm(preview))).reasons,["ACTOR_CHANGED"]);
  assert.deepEqual(desktop.calls,[]);
  const second = ready(await call("codexPreview",target)).value;
  assert.equal(second.target.actor,"bob");
  ready(await call("codexSend",confirm(second)));
  const history = ready(await call("codexHistory",{plan})).value;
  assert.equal(history.length,1);
  assert.equal(run(["create","--schema-version","4","--name","New","--slug","new","--issue","TASK-1","--dry-run","--actor","alice"]).actor,"alice");
  assert.deepEqual(ready(await call("codexHistory",{plan})).value,history);
  assert.deepEqual(ready(await call("codexHistory",{plan,actor:"alice"})).value,[]);
});

test("Изменение правил при наблюдении закрывает историю, обновление и снятие резерва", async (t) => {
  const {root, desktop, call, target} = await fixture(t);
  const file = join(root,".planstage/config.yaml");
  const original = readFileSync(file);
  desktop.enqueue = async () => { throw Error("lost"); };
  desktop.queue = async () => page([]);
  const input = confirm(ready(await call("codexPreview", target)).value);
  assert.equal(ready(await call("codexSend", input)).value.phase, "unknown");
  const refresh = async () => ready(await call("codexRefresh", { requestIds: [input.requestId] })).value[0];
  const dismiss = { requestId: input.requestId, digest: ready(await refresh()).value.dismissDigest };
  assert.ok(dismiss.digest);
  desktop.queue = async () => {
    appendFileSync(file, "\n# изменено\n");
    return page([]);
  };
  const {plan,actor} = target;
  for (const action of [refresh, () => call("codexHistory", { plan, actor }), () => call("codexDismiss", dismiss)]) {
    const result = await action();
    assert.notEqual(result.status, "READY");
    assert.equal(result.value, undefined);
    writeFileSync(file,original);
  }
  desktop.queue = async () => page([]);
  assert.equal(ready(await call("codexDismiss", dismiss)).value.phase, "dismissed");
});

test("HTTP принимает только явное согласие для отправки с текущими правами", async (t) => {
  const { desktop, call, target } = await fixture(t);
  const probe = desktop.probe.bind(desktop);
  desktop.probe = async () => ({ ...await probe(), permissions: "desktop-current" });
  const p = ready(await call("codexPreview", target)).value;
  const input = confirm(p);
  assert.equal((await call("codexSend", input)).status, "BLOCKED");
  const ok = { ...input, acceptDesktopPermissions: true };
  for (const extra of [{ permissions: "desktop-current" }, { checkCommand: "other" }, { acceptDesktopPermissions: "true" }])
    await call("codexSend", { ...ok, ...extra }, 400);
  await call("codexDismiss", ok, 400);
  assert.deepEqual(desktop.calls, []);
  assert.equal(p.permissions, "desktop-current");
  assert.equal(ready(await call("codexSend", ok)).value.phase, "queued");
  assert.equal(ready(await call("codexSend", ok)).value.phase, "queued");
  assert.deepEqual(desktop.calls, ["create", "open", "enqueue"]);
});

async function selectedSession(t) {
  const { root, m, api } = setup();
  await connect(m);
  const { plan } = await draft(m);
  const desktop = mock(root);
  const { call } = await session(t, root, desktop);
  const select = actor => api.workspace.selectActor(actor);
  await select("alice");
  const preview = async () => confirm(ready(await call("codexPreview", {
    plan, mode: "split", intent: "discuss",
  })).value);
  return { select, plan, desktop, call, preview };
}

for (const sent of [true, false]) {
  test("Смена исполнителя при сверке Desktop защищает " + (sent ? "статус" : "просмотр"), async (t) => {
    const { select, plan, desktop, call, preview } = await selectedSession(t);
    const input = await preview();
    if (sent) ready(await call("codexSend", input));
    const probe = desktop.probe;
    let probes = 0;
    desktop.probe = async () => {
      if (++probes === 2) await select("bob");
      return probe();
    };
    const result = await call("codexReconcile", { plan, requestId: input.requestId });
    assert.equal((await call("actorOptions")).actor, "bob");
    await select("alice");
    if (!sent) ready(await call("codexSend", input));
    assert.notEqual(result.status, "READY");
    assert.equal(result.value, undefined);
  });
}

for (const change of ["между поручениями", "после чтения", "перед выдачей"]) {
  test("Пакет обновлений скрывает все результаты при смене исполнителя " + change, async (t) => {
    const { select, desktop, call, preview } = await selectedSession(t);
    const alice = await preview();
    ready(await call("codexSend", alice));
    await select("bob");
    desktop.thread = randomUUID();
    const bob = await preview();
    ready(await call("codexSend", bob));
    await select("alice");
    const probe = desktop.probe;
    let probes = 0;
    const changeAt = change === "после чтения" ? 2 : 3;
    desktop.probe = async () => {
      if (++probes === changeAt) await select("bob");
      return probe();
    };
    const requestIds = [alice.requestId, change === "перед выдачей" ? randomUUID() : bob.requestId];
    const batch = ready(await call("codexRefresh", { requestIds })).value;
    assert.ok(probes >= changeAt);
    assert.equal(batch.length, requestIds.length);
    for (const result of batch) {
      assert.notEqual(result.status, "READY");
      assert.equal(result.value, undefined);
    }
  });
}

test("UI без источника подтверждений не позволяет заменить ревью исполнителем", async (t) => {
  let reviewer = "bob";
  const { root, m, api } = setup({hooks:{verifyChecks:async q=>[{
    ...q, reviewer, source:"ci", version:"1", result:"passed", authors:["alice"],
  }]}});
  await connect(m);
  const d = await draft(m, { composition: {
    preset: "batch", review: { plan: "required", independent: true },
  } });
  ready(await m.publishBasis(request(d)));
  const desktop = mock(root);
  const { call } = await session(t, root, desktop);
  const target = { plan: d.plan, stage: "ST-01", actor: "alice", mode: "split", intent: "implement" };
  assert.ok((await api.workspace.work("alice")).available.some(s=>s.stage===target.stage));
  assert.deepEqual((await call("work", { actor:"alice" })).available, []);
  for (const actor of ["alice","bob"])
    assert.deepEqual((await call("codexPreview", {...target,actor})).reasons,["CHECK_EVIDENCE_REQUIRED"]);
  reviewer = "alice";
  assert.deepEqual((await api.workspace.work("alice")).available, []);
  assert.deepEqual(desktop.calls, []);
});

test("Смена выбора в очереди сохраняет поручение для исходного исполнителя", async (t) => {
  const { select, desktop, call, preview, plan } = await selectedSession(t);
  const input = await preview();
  const enqueue = desktop.enqueue.bind(desktop);
  desktop.enqueue = async (...args) => {
    const result = await enqueue(...args);
    await select("bob");
    return result;
  };
  const response = await call("codexSend", input);
  assert.equal(response.status, "UNKNOWN");
  assert.equal(response.value, undefined);
  assert.equal((await call("codexSend",input)).status,"UNKNOWN");
  assert.deepEqual(ready(await call("codexHistory",{plan})).value,[]);
  await select("alice");
  assert.equal(ready(await call("codexSend", input)).value.phase, "queued");
  assert.equal(desktop.calls.filter((op) => op === "enqueue").length, 1);
});
