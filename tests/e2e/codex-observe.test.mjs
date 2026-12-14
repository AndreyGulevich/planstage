import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { emptyProject, temp } from "../helpers/packed.mjs";
import { server } from "../helpers/codex-server.mjs";
import { desktop } from "../../dist/providers/codex-desktop.mjs";

const page = (data = [], nextCursor = null) => ({ data, nextCursor });
const answer = (text) => ({ type: "agentMessage", phase: "final_answer", text });
async function setup() {
  const { cwd } = emptyProject();
  const api = await import("../../dist/application/codex-observe.mjs");
  const link = { threadId: randomUUID(), linkId: randomUUID() };
  const request = {
    requestId: randomUUID(),
    linkId: link.linkId,
    clientUserMessageId: randomUUID(),
    phase: "sending",
    updatedAt: new Date(0).toISOString(),
  };
  const user = { type: "userMessage", clientId: request.clientUserMessageId };
  const turn = { id: randomUUID(), status: "completed", completedAt: 123 };
  const adapter = {
    read: async (id) => ({ id, cwd, status: { type: "active" } }),
    queue: async () => page(),
    turns: async () => page([turn]),
    items: async (_, turnId) => page([user].map((item) => ({ turnId, item }))),
  };
  return { ...api, adapter, link, request, turn, user, cwd };
}

test("Чужой ответ и незавершённая история", async () => {
  const { adapter, link, request, turn, user, observe, observation } = await setup();
  const other = { ...turn, id: randomUUID() };
  const queued = { id: "q", clientUserMessageId: user.clientId };
  adapter.queue = async (_, cursor) => (cursor ? page([queued]) : page([], "q2"));
  adapter.turns = async () => page([]);
  const phases = [(await observe(adapter, request, link)).phase];
  adapter.turns = async (_, cursor) => (cursor ? page([turn]) : page([other], "t2"));
  adapter.items = async (_, turnId, cursor) => {
    if (turnId === other.id) return page([{ turnId, item: answer("Чужой ответ") }]);
    return cursor ? page([{ turnId, item: user }]) : page([{ turnId, item: answer("Ответ на ST-02") }], "i2");
  };
  Object.assign(turn, { status: "interrupted", completedAt: null });
  const result = await observation(adapter, request, link, true);
  assert.equal(result.turnId, turn.id);
  assert.equal(result.view.excerpt, undefined);
  phases.push(result.view.phase);
  Object.assign(turn, { status: "completed", completedAt: 123 });
  const view = await observe(adapter, { ...request, turnId: turn.id }, link, true);
  phases.push(view.phase);
  assert.deepEqual(phases, ["queued", "accepted", "answered"]);
  assert.equal(view.excerpt, "Ответ на ST-02");
  assert.deepEqual(Object.keys(view).sort(), [
    "excerpt",
    "linkId",
    "phase",
    "requestId",
    "stale",
    "updatedAt",
  ]);
  assert.equal((await observe(adapter, request, link)).excerpt, undefined);
});

test("Старые ходы за границей отправки не скрывают найденный ответ", async () => {
  const { adapter, link, request, turn, user, observation } = await setup();
  const boundary = { ...turn, id: randomUUID() };
  adapter.turns = async (_, cursor) =>
    cursor ? page([], String(Number(cursor) + 1)) : page([turn, boundary], "1");
  adapter.items = async (_, turnId) => page(
    turnId === turn.id ? [user, answer("Ответ")].map((item) => ({ turnId, item })) : [],
  );
  const result = await observation(adapter, { ...request, previousTurnId: boundary.id }, link, true);
  assert.equal(result.view.excerpt, "Ответ");
  assert.equal(result.turnId, turn.id);

  const reread = await observation(adapter, { ...request, turnId: turn.id, turnVerified: true }, link, true);
  assert.equal(reread.view.excerpt, "Ответ");
  assert.equal(reread.turnId, turn.id);
});

test("Пустая очередь не доказывает потерю или выполнение", async () => {
  const { adapter, request, link, observe } = await setup();
  adapter.turns = async () => page();
  assert.equal((await observe(adapter, request, link)).phase, "unknown");
  assert.equal((await observe(adapter, { ...request, phase: "queued", queueId: "q" }, link)).phase, "queued");
});

test("повтор clientId до закрепления turnId в одном или разных ходах исключает допуск", async () => {
  const { adapter, request, link, turn, user, observation } = await setup();
  for (const changes of [
    { turns: async () => page([turn, { ...turn, id: randomUUID() }]) },
    { items: async (_, turnId) => page([user, user].map((item) => ({ turnId, item }))) },
  ]) {
    const result = await observation({ ...adapter, ...changes }, request, link, true);
    assert.equal(result.view.phase, "unknown");
    assert.equal(result.turnId, undefined);
  }
});

test("Ошибки обхода, неоднозначность и смена хода исключают допуск", async () => {
  const { adapter, request, link, turn, user, observation } = await setup();
  let calls = 0;
  for (const changes of [
    { turns: async () => page([], "loop") },
    { turns: async () => page([], String(++calls)) },
    { items: async (_, id) => page([{ turnId: id, item: user }], "loop") },
    { items: async (_, id, cursor) => (cursor ? undefined : page([{ turnId: id, item: user }], "missing")) },
    { items: async () => page([{ turnId: randomUUID(), item: user }]) },
    { turns: async () => page([turn, { ...turn, id: randomUUID() }]) },
    { queue: async () => page([1, 2].map((id) => ({ id: String(id), clientUserMessageId: user.clientId }))) },
    {
      read: async () => {
        throw Error("secret");
      },
    },
    { turns: async () => page([{ ...turn, id: randomUUID() }]) },
  ]) {
    const result = await observation(
      { ...adapter, ...changes },
      { ...request, turnId: turn.id, phase: "accepted" },
      link,
      true,
    );
    assert.equal(result.view.phase, "unknown");
    assert.equal(result.turnId, undefined);
    assert.equal(result.view.updatedAt, request.updatedAt);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  }
  assert.equal(calls, 20);
});

test("Фаза и резерв зависят от исхода связанного хода", async () => {
  const { adapter, request, link, turn, observe, isPending } = await setup();
  for (const [status, completedAt, phase] of [
    ["failed", null, "failed"],
    ["interrupted", 42, "interrupted"],
    ["inProgress", null, "accepted"],
    ["completed", 42, "completed"],
  ]) {
    Object.assign(turn, { status, completedAt });
    assert.equal((await observe(adapter, request, link)).phase, phase);
  }
  for (const phase of ["answered", "completed", "failed", "interrupted", "dismissed"]) {
    assert.equal(isPending(phase), false);
    const saved = { ...request, phase, turnId: turn.id };
    const result = await observe({}, saved, link, true);
    assert.equal(result.phase, phase);
    assert.equal(result.updatedAt, saved.updatedAt);
  }
  for (const phase of ["unknown", "queued", "accepted", "running"]) assert.equal(isPending(phase), true);
});

test("Только явный финальный текст до 1000 символов", async () => {
  const { adapter, request, link, user, observe } = await setup();
  const items = [
    user,
    { type: "other", text: "secret" },
    ...["partial_answer", "commentary", null].map((phase) => ({ ...answer("secret"), phase })),
  ];
  adapter.items = async (_, turnId) => page(items.map((item) => ({ item, turnId })));
  assert.equal((await observe(adapter, request, link, true)).phase, "completed");
  items.push(answer("🌍".repeat(1002)));
  assert.equal((await observe(adapter, request, link, true)).excerpt, "🌍".repeat(1000));
});

test("Чужой cwd не позволяет читать содержимое", async () => {
  const { request, link, cwd, observe } = await setup();
  const fake = server(temp, cwd, "cwd");
  const adapter = desktop(cwd, fake.installation);
  await adapter.probe();
  link.threadId = fake.id;
  assert.equal((await observe(adapter, request, link, true)).phase, "unknown");
  assert.equal(fake.calls().filter((x) => x.method.endsWith("/list")).length, 0);
});
