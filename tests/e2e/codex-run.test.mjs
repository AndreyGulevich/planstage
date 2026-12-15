import { claim } from "../../dist/storage/git-files.mjs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlanStage } from "../../dist/index.js";
import { setup, draft, connect, ready, request } from "../helpers/managed.mjs";

const value = async (promise) => ready(await promise).value;
const page = (data) => ({ data, nextCursor: null });
const confirm = ({ requestId, digest }) => ({ requestId, digest });
async function fixture({ verifyChecks, registry, legacy = false } = {}) {
  const hooks = verifyChecks ? { verifyChecks } : {};
  const { root, api, m, run, create } = setup({ hooks, registry });
  let d;
  if (legacy) {
    const { id, path, strategy } = run(create);
    const { sections } = await import("../helpers/sections.mjs");
    writeFileSync(join(root,path),api.render({id,strategy,title:"Clock",sections:sections(1)}));
    d = { plan:id };
  }
  else {
    await connect(m);
    d = await draft(m, { composition:{ preset:"batch", ...(verifyChecks && {review:{plan:"required"}}) } });
    ready(await m.publishBasis(request(d)));
  }
  const target = { plan: d.plan, actor: "alice", stage: "ST-01", intent: "implement", mode: "split" };
  const discuss = { plan: d.plan, actor: "alice", intent: "discuss", mode: "split" };
  const fake = {
    checkCommand: "planstage",
    enqueues: [],
    opens: [],
    creates: [],
    profileHash: "a".repeat(64),
    async probe() {
      return { profileHash: this.profileHash, canDiscuss: true, canOpen: true, canImplement: true, reasons: [] };
    },
    async create() {
      const id = randomUUID();
      this.creates.push(id);
      return this.read(id);
    },
    async read(id) {
      return { id, cwd: root, status: { type: "idle" } };
    },
    async open(id) {
      this.opens.push(id);
    },
    async enqueue(threadId, clientUserMessageId, text) {
      const id = randomUUID();
      this.enqueues.push({ threadId, clientUserMessageId, id, text, turn: randomUUID() });
      return { queueId: id };
    },
    async queue(id) {
      return page(this.enqueues.filter((e) => e.threadId === id && !e.status));
    },
    async turns(id) {
      return page(
        this.enqueues
          .filter((e) => e.threadId === id && e.status)
          .reverse()
          .map((e) => ({ id: e.turn, status: e.status, completedAt: e.status === "completed" ? 1 : null })),
      );
    },
    async items(id, turnId) {
      const e = this.enqueues.find((e) => e.turn === turnId);
      return page([
        { turnId, item: { type: "userMessage", clientId: e.clientUserMessageId } },
        { turnId, item: { type: "agentMessage", phase: "final_answer", text: e.answer ?? "done" } },
      ]);
    },
  };
  const restart = () => createPlanStage({ root, desktop: fake, registry, hooks });
  const connected = restart(),
    c = connected.codex;
  const journal = join(root, ".git", "planstage-codex", "v1.json");
  const send = async (t) => value(c.send(confirm(await value(c.preview(t)))));
  const finish = async (v) => {
    fake.enqueues.at(-1).status = "completed";
    assert.equal((await value(c.refresh(v.requestId))).phase, "answered");
  };
  return { root, api, m, target, discuss, fake, restart, c, journal, connected, send, finish };
}

test("два окна и потеря ответа очереди оставляют одно назначение и одно сообщение", async () => {
  const { target, fake, restart, c, journal, connected, m } = await fixture();
  const other = restart().codex;
  const one = await value(c.preview(target)),
    two = await value(other.preview(target));
  assert.equal(one.claim, true);
  assert.equal(existsSync(journal), false);
  assert.deepEqual(ready(await m.assignments({})).assignments, []);
  const claims = [],
    claim = connected.managed.claim,
    enqueue = fake.enqueue;
  connected.managed.claim = async (input) => {
    claims.push(input);
    return claim(input);
  };
  fake.enqueue = async function (...args) {
    await enqueue.apply(this, args);
    throw Error("lost");
  };
  const [v, loser] = await Promise.all([value(c.send(confirm(one))), other.send(confirm(two))]);
  assert.equal(v.phase, "unknown");
  assert.notEqual(loser.status, "READY");
  assert.equal(claims.length, 1);
  assert.equal(fake.enqueues.length, 1);
  assert.equal(fake.enqueues[0].text, one.text);
  assert.equal(ready(await m.assignments({})).assignments.length, 1);
  const resumed = restart().codex;
  assert.equal((await value(resumed.send(confirm(one)))).requestId, v.requestId);
  assert.notEqual((await resumed.send({ ...confirm(one), digest: two.digest })).status, "READY");
  assert.equal((await value(resumed.refresh(v.requestId))).phase, "queued");
  assert.notEqual((await resumed.check(v.requestId)).status, "READY");
  fake.enqueues[0].status = "inProgress";
  assert.deepEqual(await value(resumed.check(v.requestId)), {
    plan: target.plan,
    actor: "alice",
    stage: "ST-01",
    revision: one.revision,
  });
  fake.enqueues[0].status = "completed";
  assert.notEqual((await resumed.check(v.requestId)).status, "READY");
  assert.equal((await value(resumed.refresh(v.requestId, true))).excerpt, "done");
  assert.equal(fake.enqueues.length, 1);
  assert.ok(!readFileSync(journal, "utf8").includes("done"));
});

test("отзыв одобрения после открытия чата запрещает отправку", async () => {
  let result = "passed";
  const { fake, send, target } = await fixture({
    verifyChecks: async q => [{ ...q, reviewer:"bob", source:"ci", version:"1", result }],
  });
  fake.open = async () => { result = "revoked"; };
  assert.equal((await send(target)).phase, "failed");
  assert.deepEqual(fake.enqueues, []);
});

for (const operation of ["send", "check"])
  for (const change of ["canImplement", "cwd", "profileHash"])
    test(`Desktop меняется во время проверки ревью • ${operation} • ${change}`, async () => {
      let armed = false, changed = false;
      const { fake, send, target, root, c } = await fixture({
        verifyChecks: async (q) => {
          if (armed && fake.opens.length) changed = true;
          return [{ ...q, reviewer: "bob", source: "ci", version: "1", result: "passed" }];
        },
      });
      const probe = fake.probe.bind(fake);
      fake.probe = async () => ({
        ...await probe(),
        ...(changed && change === "canImplement" && { canImplement: false }),
        ...(changed && change === "profileHash" && { profileHash: "b".repeat(64) }),
      });
      const read = fake.read.bind(fake);
      fake.read = async (id) => ({
        ...await read(id),
        ...(changed && change === "cwd" && { cwd: join(root, ".git") }),
      });
      armed = operation === "send";
      const result = await send(target);
      if (operation === "send") {
        assert.ok(changed);
        assert.equal(fake.enqueues.length, 0);
        assert.equal(result.phase, "failed");
      } else {
        fake.enqueues[0].status = "inProgress";
        armed = true;
        const check = await c.check(result.requestId);
        assert.ok(changed);
        assert.notEqual(check.status, "READY");
      }
    });

test("адаптер без команды проверки не может отправить этап, обсуждение доступно", async () => {
  const { fake, restart, target, discuss } = await fixture();
  delete fake.checkCommand;
  const { codex } = restart();
  assert.equal((await codex.preview(target)).status, "BLOCKED");
  await value(codex.preview(discuss));
});

test("поручение вызывает команду проверки того же адаптера", async () => {
  const { fake, restart, target } = await fixture();
  fake.checkCommand = "project-planstage";
  const preview = await value(restart().codex.preview(target));
  assert.ok(preview.text.includes("project-planstage codex check " + preview.requestId + " --json"));
});

test("смена владельца во время открытия запрещает отправку", async () => {
  const { m, target, fake, send } = await fixture();
  fake.open = async () =>
    ready(await m.handoff(request({ plan: target.plan, stage: target.stage, to: "bob", assignmentVersion: 1 })));
  assert.equal((await send(target)).phase, "failed");
  assert.equal(fake.enqueues.length, 0);
  assert.equal(ready(await m.assignments({})).assignments[0].actor, "bob");
});

test("при активной отправке нельзя снять резерв, потерянное подтверждение снимается один раз", async () => {
  const { target, c, restart, fake, m } = await fixture();
  const p = await value(c.preview(target)),
    other = restart().codex;
  const entered = Promise.withResolvers(),
    stop = Promise.withResolvers();
  fake.enqueue = async () => {
    entered.resolve();
    await stop.promise;
    throw Error("lost");
  };
  const pending = c.send(confirm(p));
  await Promise.race([entered.promise, pending.then((r) => assert.fail(JSON.stringify(r)))]);
  const live = await value(other.refresh(p.requestId));
  assert.equal(live.dismissDigest, undefined);
  assert.notEqual((await other.dismiss(confirm(p))).status, "READY");
  stop.resolve();
  assert.equal((await value(pending)).phase, "unknown");
  const v = await value(other.refresh(p.requestId));
  assert.match(v.dismissDigest, /^[a-f0-9]{64}$/);
  const input = { requestId: p.requestId, digest: v.dismissDigest };
  assert.equal((await value(other.dismiss(input))).phase, "dismissed");
  assert.notEqual((await other.dismiss(input)).status, "READY");
  assert.equal(ready(await m.assignments({})).assignments.length, 1);
});

test("история и открытие перепроверяют профиль и права, без профиля доступен только просмотр обсуждения", async () => {
  const { fake, c, target, discuss, send, api } = await fixture();
  const v = await send(discuss);
  assert.deepEqual(await value(c.history(target.plan, "bob")), []);
  assert.equal((await value(c.open(v.linkId))).opened, true);
  assert.equal((await value(c.capabilities())).profileHash, undefined);
  assert.equal((await value(api.codex.capabilities())).canOpen, false);
  const original = fake.profileHash;
  fake.profileHash = "";
  for (const result of [
    await c.history(target.plan, "alice"),
    await c.open(v.linkId),
    await c.refresh(v.requestId, true),
  ])
    assert.notEqual(result.status, "READY");
  fake.profileHash = original.replaceAll("a","b");
  assert.notEqual((await c.open(v.linkId)).status, "READY");
  fake.profileHash = "";
  const p = await value(c.preview(discuss));
  assert.equal(p.copyOnly, true);
  assert.notEqual((await c.send(confirm(p))).status, "READY");
  assert.notEqual((await c.preview(target)).status, "READY");
  assert.equal(fake.opens.length, 2);
});

for (const point of ["preview", "send", "create", "open"])
  test("отзыв права Desktop на выполнение на шаге " + point, async () => {
    let allowed = true;
    const { c, fake, m, target, discuss, send, finish } = await fixture();
    const probe = fake.probe.bind(fake);
    fake.probe = async () => ({ ...await probe(), canImplement:allowed });
    target.mode = "single";
    if (point === "send") {
      await finish(await send({ ...discuss, mode: "single" }));
      fake.confirmIntent = async () => true;
    }
    if (point === "preview") {
      allowed = false;
      assert.equal((await c.preview(target)).status, "BLOCKED");
      return;
    }
    const input = confirm(await value(c.preview(target)));
    if (point === "send") {
      allowed = false;
      assert.equal((await c.send(input)).status, "BLOCKED");
      assert.deepEqual(ready(await m.assignments({})).assignments, []);
      assert.equal(fake.opens.length, 1);
      assert.equal(fake.enqueues.length, 1);
      return;
    }
    const effect = fake[point];
    fake[point] = async function (...args) {
      const result = await effect.apply(this, args);
      allowed = false;
      return result;
    };
    assert.equal((await value(c.send(input))).phase, "failed");
    assert.equal(fake.opens.length, point === "open" ? 1 : 0);
    assert.equal(fake.enqueues.length, 0);
    assert.equal((await c.preview(target)).status, "BLOCKED");
  });

test("split разделяет чаты, single переиспользует главный чат с новым ID сообщения", async () => {
  const { target, discuss, fake, c, send, finish, journal } = await fixture();
  for (const t of [discuss, target, { ...target, stage: "ST-02" }, { ...target, newChat: true }])
    await finish(await send(t));
  assert.equal(new Set(fake.creates).size, 4);
  for (const stage of ["ST-01", "ST-02"]) await finish(await send({ ...target, stage, mode: "single" }));
  const last = fake.enqueues.slice(-2);
  const saved = JSON.parse(readFileSync(journal, "utf8")).requests.at(-1);
  assert.equal(saved.previousTurnId, last[0].turn);
  assert.equal(saved.turnId, last[1].turn);
  assert.equal(saved.turnVerified, true);
  assert.equal(new Set(last.map((e) => e.threadId)).size, 1);
  assert.equal(new Set(last.map((e) => e.clientUserMessageId)).size, 2);
  const groups = await value(c.history(target.plan, "alice"));
  assert.deepEqual(
    groups.map((g) => g.mode),
    ["split", "single"],
  );
  assert.ok(groups[0].links.every((l) => l.state === "history"));
  assert.equal(groups[1].links[0].requests.length, 2);
  for (const secret of [last[0].threadId, last[0].clientUserMessageId, last[0].text, "done"])
    assert.ok(!JSON.stringify(groups).includes(secret));
});

test("после смены редакции и перезапуска старый просмотр недействителен", async () => {
  const { root, api, c, restart, discuss, fake } = await fixture();
  const p = confirm(await value(c.preview(discuss)));
  assert.notEqual((await restart().codex.send(p)).status, "READY");
  appendFileSync(join(root, api.locate(discuss.plan).path), "\n");
  assert.notEqual((await c.send(p)).status, "READY");
  assert.equal(fake.creates.length, 0);
});

for (const [point, effects, phase] of [
  ["before-claim", 0, "failed"],
  ["after-claim", 1, "failed"],
  ["before-create", 1, "unknown"],
  ["after-create", 2, "unknown"],
  ["thread-saved", 2, "failed"],
  ["before-open", 2, "failed"],
  ["after-open", 3, "failed"],
  ["before-enqueue", 3, "unknown"],
  ["after-enqueue", 4, "unknown"],
  ["queue-saved", 4, "queued"],
])
  test("остановка процесса " + point + " не повторяет внешние действия", async () => {
    const { root, target, m, restart, fake, journal } = await fixture();
    const worker = join(import.meta.dirname, "../helpers/codex-interrupt.mjs");
    const child = spawnSync(process.execPath, [worker, root, target.plan, point], {
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(child.status, 77, child.stderr);
    const input = JSON.parse(readFileSync(join(root, ".git", "confirmation"), "utf8"));
    assert.deepEqual(
      readFileSync(join(root, ".git", "events"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean),
      ["claim", "create", "open", "enqueue"].slice(0, effects),
    );
    const resumed = restart().codex;
    await value(resumed.capabilities());
    const replay = await value(resumed.send(input));
    assert.equal(replay.phase, phase);
    const saved = JSON.parse(readFileSync(journal, "utf8"));
    assert.equal(saved.requests.length, 1);
    assert.equal(!!saved.links[0].threadId, effects >= 2 && point !== "after-create");
    assert.equal(!!saved.requests[0].queueId, point === "queue-saved");
    assert.equal(ready(await m.assignments({})).assignments.length, effects ? 1 : 0);
    assert.deepEqual([fake.creates, fake.opens, fake.enqueues], [[], [], []]);
    if (point === "before-claim") {
      assert.equal(replay.reason, "NOT_SENT");
      const next = await value(resumed.preview(target));
      assert.notEqual(next.requestId, input.requestId);
      assert.equal((await value(resumed.send(confirm(next)))).phase, "queued");
      assert.deepEqual(await value(resumed.send(input)), replay);
      assert.equal(fake.enqueues.length, 1);
      assert.equal(ready(await m.assignments({})).assignments.length, 1);
    }
  });

test("пустой lookup внешнего реестра не снимает резерв claim", async () => {
  const { MemoryRegistry } = await import("../helpers/registry.mjs");
  const registry = Object.assign(new MemoryRegistry(), { supportsV4: true });
  const { connected, target, send, restart, fake } = await fixture({ registry });
  connected.managed.claim = async () => { throw Error("lost"); };
  const v = await send(target);
  const resumed = restart().codex;
  assert.equal((await value(resumed.refresh(v.requestId))).reason, "CLAIM_UNCERTAIN");
  assert.notEqual((await resumed.preview(target)).status, "READY");
  assert.deepEqual([fake.creates, fake.opens, fake.enqueues], [[], [], []]);
});

test("потерянный ответ claim сверяется с реестром, handoff исключает повторное использование", async () => {
  const { connected, m, send, target, c, finish } = await fixture();
  const claim = connected.managed.claim;
  connected.managed.claim = async (input) => {
    await claim(input);
    throw Error("lost");
  };
  const v = await send({ ...target, mode: "single" });
  assert.equal(v.phase, "queued");
  await finish(v);
  ready(await m.handoff(request({ plan: target.plan, stage: target.stage, to: "bob", assignmentVersion: 1 })));
  const next = { ...target, mode: "single", stage: "ST-02" };
  assert.deepEqual((await c.preview(next)).reasons, ["NEW_CHAT_REQUIRED"]);
  await value(c.preview({ ...next, newChat: true }));
});

test("подтверждённый приём не допускает dismiss при временной ошибке чтения", async () => {
  const { send, target, c, fake } = await fixture();
  const { requestId } = await send(target);
  fake.enqueues[0].status = "inProgress";
  assert.equal((await value(c.refresh(requestId))).phase, "accepted");
  fake.queue = async () => {
    throw Error("offline");
  };
  assert.equal((await value(c.refresh(requestId))).dismissDigest, undefined);
});

test("check запрещён при неверной рабочей копии чата", async () => {
  const { send, target, c, fake, root } = await fixture();
  const { requestId } = await send(target);
  fake.enqueues[0].status = "inProgress";
  fake.read = async (id) => ({ id, cwd: join(root, ".git"), status: { type: "idle" } });
  assert.notEqual((await c.check(requestId)).status, "READY");
});

test("два процесса не могут одновременно захватить и отправить один этап", async () => {
  const { root, target, m } = await fixture();
  const worker = join(import.meta.dirname, "../helpers/codex-interrupt.mjs");
  const launch = async () => {
    const child = spawn(process.execPath, [worker, root, target.plan, "race"], { timeout: 60000 });
    return (await once(child, "exit"))[0];
  };
  assert.deepEqual((await Promise.all([launch(), launch()])).sort(), [0, 2]);
  assert.deepEqual(
    readFileSync(join(root, ".git", "events"), "utf8")
      .trim()
      .split("\n"),
    ["claim", "create", "open", "enqueue"],
  );
  assert.equal(ready(await m.assignments({})).assignments.length, 1);
});

test("после возможного пустого чата требуется явный выбор нового", async () => {
  const { c, fake, discuss, send } = await fixture();
  fake.create = async () => {
    throw Error("lost");
  };
  const v = await send(discuss);
  assert.equal(v.reason, "POSSIBLE_EMPTY_CHAT");
  const { dismissDigest } = await value(c.refresh(v.requestId));
  await value(c.dismiss({ requestId: v.requestId, digest: dismissDigest }));
  assert.deepEqual((await c.preview(discuss)).reasons, ["NEW_CHAT_REQUIRED"]);
  await value(c.preview({ ...discuss, newChat: true }));
});

test("два одновременных подтверждения одного просмотра видят единственную операцию", async () => {
  const { c, fake, discuss } = await fixture();
  const input = confirm(await value(c.preview(discuss)));
  const responses = await Promise.all([value(c.send(input)), value(c.send(input))]);
  assert.ok(responses.every((v) => v.requestId === input.requestId));
  assert.equal(fake.enqueues.length, 1);
});

test("освобождение и назначение другому исполнителю исключают продолжение в едином чате", async () => {
  const { m, target, send, finish, c } = await fixture();
  const t = { ...target, mode: "single" };
  await finish(await send(t));
  ready(await m.release(request({ plan: t.plan, stage: t.stage, assignmentVersion: 1 })));
  await value(c.preview({ ...t, stage: "ST-02" }));
  ready(await m.claim(request({ actor: "bob", plan: t.plan, stage: t.stage })));
  assert.deepEqual((await c.preview({ ...t, stage: "ST-02" })).reasons, ["NEW_CHAT_REQUIRED"]);
});

test("одновременное чтение независимых чатов не теряет ответы", async () => {
  const { target, discuss, c, fake, send } = await fixture();
  const one = await send(discuss),
    two = await send(target);
  fake.enqueues.forEach((e) => (e.status = "completed"));
  fake.enqueues.push({
    ...fake.enqueues[1],
    turn: randomUUID(),
    clientUserMessageId: randomUUID(),
    answer: "manual",
  });
  for (const v of await Promise.all([one, two].map((r) => value(c.refresh(r.requestId, true))))) {
    assert.equal(v.phase, "answered");
    assert.equal(v.excerpt, "done");
  }
});

test("отзыв полномочий во время чтения открытого чата запрещает отправку", async () => {
  const { fake, target, send } = await fixture();
  const read = fake.read;
  fake.read = async (id) => {
    if (fake.opens.length) fake.profileHash = "";
    return read(id);
  };
  assert.equal((await send(target)).phase, "failed");
  assert.equal(fake.enqueues.length, 0);
});

for (const kind of ["queue", "items"])
  test("частичное подтверждение " + kind + " сохраняет резерв даже при dismiss", async () => {
    const { fake, c, discuss, send, journal } = await fixture();
    const enqueue = fake.enqueue;
    let actual;
    fake.enqueue = async function (...args) {
      await enqueue.apply(this, args);
      actual = this.enqueues.pop();
      throw Error("lost");
    };
    const { requestId } = await send(discuss);
    const { dismissDigest } = await value(c.refresh(requestId));
    assert.ok(dismissDigest);
    fake.enqueues.push(actual);
    if (kind === "queue")
      fake.turns = async () => {
        throw Error("offline");
      };
    else {
      actual.status = "inProgress";
      const items = fake.items;
      fake.items = async function (id, turnId, cursor) {
        if (cursor) throw Error("offline");
        return { ...(await items.call(this, id, turnId)), nextCursor: "lost" };
      };
    }
    assert.notEqual((await c.dismiss({ requestId, digest: dismissDigest })).status, "READY");
    const row = JSON.parse(readFileSync(journal, "utf8")).requests[0];
    assert.equal(kind === "queue" ? row.queueId : row.turnId, kind === "queue" ? actual.id : actual.turn);
    assert.equal((await value(c.refresh(requestId))).dismissDigest, undefined);
    fake.enqueues = [];
    assert.equal((await value(c.refresh(requestId))).dismissDigest, undefined);
  });

test("невозможная смена режима не открывает чат и не занимает этап", async () => {
  const { fake, target, discuss, send, finish, c, m } = await fixture();
  const stage = { ...target, mode: "single" };
  await finish(await send({ ...discuss, mode: "single" }));
  assert.equal((await c.preview(stage)).status, "BLOCKED");
  fake.confirmIntent = async () => false;
  assert.equal((await send(stage)).phase, "failed");
  assert.deepEqual(ready(await m.assignments({})).assignments, []);
  assert.equal(fake.opens.length, 1);
  assert.equal(fake.enqueues.length, 1);
  await value(c.preview({ ...stage, newChat: true }));
});

for (const first of ["implement", "discuss"])
  test("смена цели " + first + " требует подтверждения режима этого чата", async () => {
    const { fake, target, discuss, send, finish, c } = await fixture();
    const [a, b] = (first === "implement" ? [target, discuss] : [discuss, target]).map((t) => ({
      ...t,
      mode: "single",
    }));
    await finish(await send(a));
    assert.equal((await c.preview(b)).status, "BLOCKED");
    assert.equal(fake.enqueues.length, 1);
    const resumed = await send(a);
    assert.equal(resumed.phase, "queued");
    await finish(resumed);
    fake.confirmIntent = async (id, intent) => id === fake.creates[0] && intent === b.intent;
    const changed = await send(b);
    assert.equal(changed.phase, "queued");
    await finish(changed);
    delete fake.confirmIntent;
    assert.equal((await c.preview(a)).status, "BLOCKED");
    assert.equal(fake.creates.length, 1);
    assert.equal(fake.enqueues.length, 3);
  });

test("заменённый во время чтения токен dismiss нельзя использовать вместо нового", async () => {
  const { fake, c, discuss, send } = await fixture();
  fake.enqueue = async () => {
    throw Error("lost");
  };
  const { requestId } = await send(discuss);
  const { dismissDigest } = await value(c.refresh(requestId));
  const entered = Promise.withResolvers(),
    stop = Promise.withResolvers(),
    queue = fake.queue;
  fake.queue = async () => {
    fake.queue = queue;
    entered.resolve();
    await stop.promise;
    return page([]);
  };
  const pending = c.dismiss({ requestId, digest: dismissDigest });
  await entered.promise;
  const newer = await value(c.refresh(requestId));
  stop.resolve();
  assert.notEqual((await pending).status, "READY");
  assert.equal((await value(c.dismiss({ requestId, digest: newer.dismissDigest }))).phase, "dismissed");
});

for (const delayed of [false, true])
  test("блокировка журнала после enqueue " + (delayed ? "до завершения вызова" : "на время"), async () => {
    const { fake, root, c, discuss, restart } = await fixture();
    const enqueue = fake.enqueue;
    let release;
    fake.enqueue = async function (...args) {
      const result = await enqueue.apply(this, args);
      release = claim(join(root, ".git", "planstage-codex"));
      if (!delayed) setTimeout(release, 35);
      return result;
    };
    const p = await value(c.preview(discuss));
    const out = await c.send(confirm(p));
    if (delayed) {
      fake.queue = async () => page([]);
      const other = restart().codex;
      await value(other.capabilities());
      release();
      await value(other.capabilities());
      assert.equal((await value(other.send(confirm(p)))).phase, "queued");
    } else assert.equal(ready(out).value.phase, "queued");
    assert.equal(fake.enqueues.length, 1);
  });

function desktopCurrent(fake) {
  const probe = fake.probe.bind(fake);
  fake.probe = async () => ({ ...await probe(), permissions: "desktop-current" });
}
const accepted = (preview) => ({ ...confirm(preview), acceptDesktopPermissions: true });

test("текущие права требуют согласия до резерва, назначения и начала работы", async () => {
  const { fake, c, target, journal, m } = await fixture();
  desktopCurrent(fake);
  const p = await value(c.preview(target));
  for (const acceptDesktopPermissions of [undefined, false, 1, "true"]) {
    const result = await c.send({ ...confirm(p), acceptDesktopPermissions });
    assert.equal(result.status, "BLOCKED");
  }
  assert.equal(existsSync(journal), false);
  assert.deepEqual(ready(await m.assignments({})).assignments, []);
  assert.deepEqual([fake.enqueues, fake.creates, fake.opens], [[], [], []]);
  assert.equal(p.permissions, "desktop-current");
  assert.equal((await value(c.capabilities())).permissions, "desktop-current");
  assert.equal((await value(c.send(accepted(p)))).phase, "queued");
});

test("смена модели прав в обе стороны отменяет просмотр, включая последнюю проверку", async () => {
  const { fake, c, discuss, journal } = await fixture();
  const original = fake.probe;
  const first = await value(c.preview(discuss));
  desktopCurrent(fake);
  assert.equal((await c.send(accepted(first))).status, "BLOCKED");
  const second = await value(c.preview(discuss));
  fake.probe = original;
  assert.equal((await c.send(accepted(second))).status, "BLOCKED");
  assert.equal(existsSync(journal), false);
  desktopCurrent(fake);
  fake.turns = async () => {
    fake.probe = original;
    return page([]);
  };
  assert.equal((await value(c.send(accepted(second)))).phase, "failed");
  assert.equal(fake.enqueues.length, 0);
});

test("один чат Desktop допускает продолжение и смену цели с новым согласием на каждый текст", async () => {
  const { fake, c, discuss, target, finish, restart } = await fixture();
  desktopCurrent(fake);
  let linkId;
  for (const t of [discuss, discuss, target, discuss]) {
    const p = await value(c.preview({ ...t, mode: "single", linkId }));
    assert.equal(p.permissions, "desktop-current");
    assert.equal((await c.send(confirm(p))).status, "BLOCKED");
    const v = await value(c.send(accepted(p)));
    assert.equal(v.phase, "queued");
    if (linkId) assert.equal(v.linkId, linkId);
    linkId = v.linkId;
    await finish(v);
  }
  await value(restart().codex.open(linkId));
  assert.equal(fake.creates.length, 1);
  assert.equal(fake.enqueues.length, 4);
  assert.equal(fake.opens.length, 5);
});

test("после потери ответа Desktop перезапуск не повторяет отправку и сверяет допуск", async () => {
  const { fake, c, target, restart } = await fixture();
  desktopCurrent(fake);
  const enqueue = fake.enqueue.bind(fake);
  fake.enqueue = async (...args) => { await enqueue(...args); throw Error("lost"); };
  const p = await value(c.preview(target));
  assert.equal((await value(c.send(accepted(p)))).phase, "unknown");
  const resumed = restart().codex;
  assert.equal((await resumed.send(confirm(p))).status, "BLOCKED");
  assert.equal((await value(resumed.send(accepted(p)))).phase, "unknown");
  assert.equal((await value(resumed.refresh(p.requestId))).phase, "queued");
  assert.equal((await resumed.check(p.requestId)).status, "BLOCKED");
  fake.enqueues[0].status = "inProgress";
  assert.equal((await value(resumed.check(p.requestId))).stage, target.stage);
  assert.equal(fake.enqueues.length, 1);
});

test("адаптер не может выбрать непроверенный локальный путь к команде", async () => {
  const { fake, c, target } = await fixture();
  for (const command of ["./node_modules/planstage/bin/planstage.mjs", "./planstage", "planstage && other"]) {
    fake.checkCommand = command;
    assert.equal((await value(c.capabilities())).canImplement, false);
    assert.equal((await c.preview(target)).status, "BLOCKED");
  }
});

test("допуск Desktop не переносится на другой режим адаптера", async () => {
  const { fake, c, target, restart } = await fixture();
  const original = fake.probe;
  desktopCurrent(fake);
  const p = await value(c.preview(target));
  await value(c.send(accepted(p)));
  fake.enqueues[0].status = "inProgress";
  fake.probe = original;
  assert.equal((await restart().codex.check(p.requestId)).status, "BLOCKED");
});

test("после Desktop ограниченный адаптер сверяет права split до и после открытия", async () => {
  const { fake, c, discuss, finish, send } = await fixture();
  const original = fake.probe;
  desktopCurrent(fake);
  await finish(await value(c.send(accepted(await value(c.preview(discuss))))));
  fake.probe = original;
  assert.equal((await c.preview(discuss)).status, "BLOCKED");
  const checks = [];
  fake.confirmIntent = async () => {
    checks.push(fake.opens.length);
    return checks.length === 1;
  };
  assert.equal((await send(discuss)).phase, "failed");
  assert.deepEqual(checks, [1, 2]);
  assert.equal(fake.enqueues.length, 1);
});

for (const operation of ["open", "send"])
  test("потеря ответа Desktop оставляет чат без подтверждённых ограничений • " + operation, async () => {
    const { fake, c, discuss, finish, send, restart } = await fixture();
    const target = { ...discuss, mode: "single" };
    const first = await send(target);
    await finish(first);
    const { linkId } = first;
    const original = fake.probe;
    desktopCurrent(fake);
    fake.open = async (id) => {
      fake.opens.push(id);
      throw Error("lost");
    };
    if (operation === "open") assert.equal((await c.open(linkId)).status, "UNKNOWN");
    else assert.equal((await value(c.send(accepted(await value(c.preview(target)))))).phase, "failed");
    assert.equal(fake.opens.length, 2);
    fake.probe = original;
    assert.equal((await restart().codex.preview(target)).status, "BLOCKED");
  });

test("Desktop не открывает чат с резервом ограниченного адаптера", async () => {
  const { fake, discuss, finish, send, root } = await fixture();
  const first = await send(discuss);
  await finish(first);
  const desktop = { ...fake, opens: [] };
  desktopCurrent(desktop);
  const other = createPlanStage({ root, desktop }).codex;
  let outcome;
  fake.open = async () => { outcome = await other.open(first.linkId); };
  assert.equal((await send(discuss)).phase, "queued");
  assert.equal(outcome.status, "BLOCKED");
  assert.deepEqual(desktop.opens, []);
});

test("резерв открытия Desktop исключает отправку ограниченным адаптером до завершения вызова", async () => {
  const { root, fake, discuss, send, finish, c } = await fixture();
  const first = await send(discuss);
  await finish(first);
  fake.confirmIntent = async () => true;
  const desktop = { ...fake };
  desktopCurrent(desktop);
  const other = createPlanStage({ root, desktop }).codex;
  // Повторное открытие уже смешанного чата тоже должно брать резерв.
  await value(other.open(first.linkId));
  const before = await value(c.preview(discuss));
  let during, previous;
  desktop.open = async () => {
    previous = await c.send(confirm(before));
    during = await c.preview(discuss);
  };
  await value(other.open(first.linkId));
  assert.equal(previous.status, "BLOCKED");
  assert.equal(during.status, "BLOCKED");
  assert.equal(fake.enqueues.length, 1);
  assert.equal((await send(discuss)).phase, "queued");
});

const archive0110 = process.env.PLANSTAGE_0110_ARCHIVE;
test("откат на 0.11.0 не разрешает повторное использование split после открытия без отправки",
  { skip: !archive0110 }, async () => {
    const { temp } = await import("../helpers/packed.mjs");
    const { hash } = await import("../helpers/scenario.mjs");
    const { resolve } = await import("node:path");
    assert.equal(hash(readFileSync(archive0110)), "47fc62a6d7792ef163ca53c0974ac0d0948df2fbceb96a738de985a1cc3ab576");
    const prefix = join(temp, "old-codex");
    const install = spawnSync("npm", ["install", "--prefix", prefix, "--offline", "--ignore-scripts",
      "--no-audit", "--no-fund", "--omit=peer", resolve(archive0110)], { encoding: "utf8" });
    assert.equal(install.status, 0, install.stderr);
    const old = await import(join(prefix, "node_modules/planstage/dist/index.js"));
    // Читатели прежнего формата не принимают новый реестр. На локальном v2
    // отдельно проверяем журнал 0.11.0 и защиту при откате.
    const { root, fake, discuss, c } = await fixture({ legacy:true });
    const previous = old.createPlanStage({ root, desktop: fake }).codex;
    const first = await value(previous.send(confirm(await value(previous.preview(discuss)))));
    fake.enqueues.at(-1).status = "completed";
    assert.equal((await value(previous.refresh(first.requestId))).phase, "answered");
    await value(previous.preview(discuss));
    assert.equal((await value(c.history(discuss.plan,discuss.actor)))[0].links[0].linkId, first.linkId);
    const desktop = { ...fake };
    desktopCurrent(desktop);
    await value(createPlanStage({ root, desktop }).codex.open(first.linkId));
    assert.equal((await previous.preview(discuss)).status, "UNKNOWN");
  });

test("резерв открытия Desktop восстанавливается после остановки процесса, проверка прав сохраняется", async () => {
  const { root, fake, discuss, send, finish, c } = await fixture();
  const first = await send(discuss);
  await finish(first);
  const script = `
    import { createPlanStage } from ${JSON.stringify(new URL("../../dist/index.js", import.meta.url).href)};
    const root = process.cwd();
    const desktop = {
      async probe() { return { profileHash: "a".repeat(64), permissions: "desktop-current", canOpen: true, reasons: [] }; },
      async read(id) { return { id, cwd: root }; },
      async open() {
        process.send("opening");
        await new Promise(resolve => process.once("message", resolve));
        process.exit(42);
      }
    };
    await createPlanStage({ root, desktop }).codex.open("${first.linkId}");`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 30000,
  });
  const exit = once(child, "exit");
  fake.confirmIntent = async () => true;
  try {
    assert.equal((await Promise.race([once(child, "message"), exit]))[0], "opening");
    assert.equal((await c.preview(discuss)).status, "BLOCKED");
  } finally {
    if (child.connected) child.send("stop");
    await exit;
  }
  assert.equal(child.exitCode, 42);
  delete fake.confirmIntent;
  assert.equal((await c.preview(discuss)).status, "BLOCKED");
  fake.confirmIntent = async () => true;
  assert.equal((await send(discuss)).phase, "queued");
});

test("резерв открытия Desktop снимается после длительной блокировки журнала без перезапуска", async () => {
  const { root, fake, discuss, send, finish, restart } = await fixture();
  const first = await send(discuss);
  await finish(first);
  let release;
  const desktop = { ...fake, async open() { release = claim(join(root, ".git", "planstage-codex")); } };
  desktopCurrent(desktop);
  const other = createPlanStage({ root, desktop }).codex;
  try {
    assert.equal((await other.open(first.linkId)).status, "UNKNOWN");
  } finally {
    release();
  }
  const resumed = restart().codex;
  assert.equal((await resumed.preview(discuss)).status, "BLOCKED");
  fake.confirmIntent = async () => true;
  const preview = await value(resumed.preview(discuss));
  assert.equal((await value(resumed.send(confirm(preview)))).phase, "queued");
  assert.equal(fake.enqueues.length, 2);
});

test("Общий ID рабочей копии сохраняется при захвате, передача отменяет отложенное поручение", async () => {
  const { c, api, m, target, fake, connected, restart } = await fixture();
  const { actor } = await api.workspace.actorOptions();
  delete target.actor;
  const preview = await value(c.preview(target));
  assert.equal(preview.target.actor, actor);
  assert.equal((await api.workspace.work()).actor, actor);
  const claim = connected.managed.claim;
  connected.managed.claim = async (input) => {
    assert.equal(input.actor, undefined);
    assert.equal(input.eligibilityDigest, (await m.available({plan:target.plan})).eligibilityDigest);
    await claim(input);
    throw Error("lost");
  };
  const sent = await value(c.send(confirm(preview)));
  assert.equal(sent.phase,"queued");
  fake.enqueues[0].status = "inProgress";
  assert.equal((await value(restart().codex.check(sent.requestId))).actor, actor);
  ready(await m.handoff({plan:target.plan,stage:target.stage,to:"bob",assignmentVersion:1}));
  assert.notEqual((await c.check(sent.requestId)).status, "READY");
  assert.equal(fake.enqueues.length, 1);
});

test("Смена источника того же ID отменяет подтверждение, разовый actor не изменяет историю", async () => {
  const { c, api, discuss, fake } = await fixture();
  const { actor } = await api.workspace.actorOptions();
  const explicit = await value(c.preview(discuss));
  delete discuss.actor;
  const preview = await value(c.preview(discuss));
  await api.workspace.selectActor(actor);
  assert.notEqual((await c.send(confirm(preview))).status, "READY");
  assert.equal((await value(c.send(confirm(explicit)))).phase, "queued");
  assert.deepEqual(await value(c.history(discuss.plan)), []);
  assert.equal((await value(c.history(discuss.plan,"alice"))).length, 1);
  assert.equal(fake.enqueues.length, 1);
});
