import { workspace } from "../../ui/workspace.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { actionFor, createCodexPanel } from "../../ui/codex.js";

const own = { actor: "alice", owner: "alice", eligible: true };
const answered = { phase: "answered", requestId: "1", updatedAt: "2026-12-14T12:00:00Z" };
for (const [model, action] of [
  [{ eligible: true }, "start"],
  [own, "start"],
  [{ ...own, request: answered }, "continue"],
  ...["queued", "accepted", "running", "unknown"].map((phase) => [{ request: { phase } }, "open"]),
  [{ ...own, owner: "bob", request: answered }, "why"],
  [{ ...own, stale: true }, "why"],
  [{ eligible: false }, "why"],
  [{ status: "verifying" }, "discuss"],
  [{ status: "completed", request: answered }, "history"],
  [{ status: "cancelled" }, "history"],
  [{ compatible: false }, "setup"],
])
  test("Codex · " + JSON.stringify(model) + " → " + action, () => {
    assert.equal(actionFor(model).action, action);
  });

const ready = (value) => ({ status: "READY", value });
const chat = (stage, request = answered) => ({
  stage,
  linkId: stage,
  role: "stage",
  state: "current",
  canOpen: true,
  requests: [{ ...request, stage }],
});
const history = (...links) => ready([{ mode: "split", generation: 1, links }]);
const model = {
  status: "active",
  actor: "alice",
  card: { id: "A", title: "A", stages: [] },
  report: { assigned: [], available: [], denied: [], legacy: [] },
};
function panel(api) {
  return createCodexPanel({ api, translate: (ru, en) => en });
}
for (const next of [{ actor: "bob" }, { card: { ...model.card, id: "B" } }]) {
  test("Поздняя история не переносится при смене " + Object.keys(next)[0], async () => {
    const late = Promise.withResolvers();
    let count = 0,
      html;
    const p = panel(async (action) =>
      action === "codexCapabilities"
        ? ready({ canOpen: true, canImplement: true, canDiscuss: true })
        : ++count === 1
          ? late.promise
          : history(chat("ST-02")),
    );
    const paint = (value) => {
      html = value;
    };
    const old = p.render(model, paint);
    await new Promise((resolve) => setImmediate(resolve));
    await p.render({ ...model, ...next }, paint);
    late.resolve(history(chat("ST-01")));
    await old;
    assert.match(html, /ST-02/);
    assert.doesNotMatch(html, /ST-01/);
    p.dispose();
  });
}
test("История показывает оба чата, фрагмент ответа безопасен", async () => {
  let html;
  const p = panel(
    async (action) =>
      ({
        codexCapabilities: ready({ canOpen: true, canImplement: true, canDiscuss: true }),
        codexHistory: history(chat("ST-01"), chat("ST-02", { ...answered, requestId: "2" })),
        codexRefresh: ready([ready({ ...answered, excerpt: "<img src=x>" })]),
      })[action],
  );
  await p.render(model, (value) => {
    html = value;
  });
  assert.match(html, /ST-01/);
  assert.match(html, /ST-02/);
  await p.handle("cx-excerpt", "1");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  p.dispose();
});
test("Опрос разбит на пачки, после ухода с карточки остановлен", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batches = [];
  const p = panel(async (action, input) => {
    if (action === "codexCapabilities") return ready({ canOpen: true, canDiscuss: true, canImplement: true });
    if (action === "codexHistory")
      return history(
        ...Array.from({ length: 21 }, (_, i) =>
          chat("ST-" + i, { ...answered, requestId: String(i), phase: "queued" }),
        ),
      );
    batches.push(input.requestIds.length);
    return ready(input.requestIds.map((requestId) => ready({ ...answered, requestId, phase: "queued" })));
  });
  await p.render(model, () => {});
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(batches, [20, 1]);
  p.dispose();
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(batches, [20, 1]);
});
test("Список обновляет только видимые известные поручения без запроса истории на строку", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const p = panel(async (action, input) => {
    calls.push(action);
    if (action === "codexCapabilities") return ready({ canOpen: true, canDiscuss: true, canImplement: true });
    if (action === "codexHistory")
      return history(chat("ST-01", { ...answered, requestId: input.plan, phase: "queued" }));
    assert.deepEqual(input.requestIds, ["A"]);
    return ready([ready({ ...answered, requestId: "A" })]);
  });
  await p.render(model, () => {});
  await p.render({ ...model, card: { ...model.card, id: "B" } }, () => {});
  calls.length = 0;
  let painted;
  for (const plans of [["A", "B"], ["A"]])
    p.watchRows(plans, "alice", () => {
      painted = p.row({ id: "A" }, null, true, "alice");
    });
  assert.deepEqual(calls, []);
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["codexRefresh"]);
  assert.match(painted, /Continue in Codex/);
  p.dispose();
});
test("Недоступная история блокирует отправку при неопределённом исходе", async () => {
  let html;
  const p = panel(async (action) =>
    action === "codexCapabilities"
      ? ready({ canImplement: true, canDiscuss: true, canOpen: true })
      : { status: "UNKNOWN", reasons: ["HISTORY_UNAVAILABLE"] },
  );
  await p.render(
    { ...model, report: { ...model.report, available: [{ plan: "A", stage: "ST-01" }] } },
    (value) => {
      html = value;
    },
  );
  assert.doesNotMatch(html, /Start in Codex/);
  p.dispose();
});
test("Открытое предупреждение не теряет подтверждение при очередном опросе", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let refreshed = 0,
    dismissed,
    warning;
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: (_, body) => {
      warning = body;
    },
    reload: async () => {},
    api: async (action, input) => {
      if (action === "codexCapabilities")
        return ready({ canOpen: true, canDiscuss: true, canImplement: true });
      if (action === "codexHistory") return history(chat("ST-01", { ...answered, phase: "unknown" }));
      if (action === "codexDismiss") {
        dismissed = input;
        return ready({ ...answered, phase: "dismissed" });
      }
      refreshed++;
      return ready([ready({ ...answered, phase: "unknown", dismissDigest: "digest-" + refreshed })]);
    },
  });
  await p.render(model, () => {});
  await p.handle("cx-refresh");
  await p.handle("cx-warn", "1");
  assert.match(warning, /duplicate/);
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refreshed, 1);
  assert.equal(dismissed, undefined);
  await p.handle("cx-dismiss");
  assert.deepEqual(dismissed, { requestId: "1", digest: "digest-1" });
  p.dispose();
});
test("После конфликта остаётся выбранный этап, повторная отправка требует нового просмотра", async () => {
  let content,
    sends = 0;
  const target = { mode: "single", intent: "implement", stage: "ST-02", plan: "A", actor: "alice" };

  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: (_, body) => {
      content = body;
    },
    api: async (action) => {
      if (action === "codexCapabilities")
        return ready({ canOpen: true, canDiscuss: true, canImplement: true });
      if (action === "codexHistory") return ready([]);
      if (action === "codexPreview")
        return ready({
          target,
          claim: true,
          head: "main",
          revision: "rev",
          text: "<b>test</b>",
          requestId: "1",
          digest: "hash",
          copyOnly: false,
        });
      sends++;
      return { status: "BLOCKED", reasons: ["CONFLICT"] };
    },
  });
  const stages = ["ST-01", "ST-02"].map((id) => ({ id, title: id, status: "Pending", dependencies: [] }));
  await p.render(
    {
      ...model,
      card: { ...model.card, stages },
      report: { ...model.report, available: stages.map((s) => ({ stage: s.id, plan: "A" })) },
    },
    () => {},
  );
  await p.handle("cx-implement", "", { stage: "ST-02", mode: "single" });
  assert.match(content, /&lt;b&gt;/);
  await p.handle("cx-send");
  await p.handle("cx-send");
  assert.equal(sends, 1);
  await p.handle("cx-options");
  assert.match(content, /value="ST-02" selected/);
  assert.match(content, /value="single" selected/);
  p.dispose();
});
test("Пока в едином чате обсуждение, нет повторной отправки или запуска этапа", async () => {
  let content;
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: (_, body) => {
      content = body;
    },
    api: async (action) => {
      if (action === "codexCapabilities")
        return ready({ canOpen: true, canDiscuss: true, canImplement: true });
      return ready([
        {
          mode: "single",
          generation: 1,
          links: [
            {
              state: "current",
              role: "main",
              linkId: "chat",
              canOpen: true,
              requests: [{ ...answered, phase: "queued", intent: "discuss" }],
            },
          ],
        },
      ]);
    },
  });
  await p.render(
    {
      ...model,
      card: { ...model.card, stages: [{ id: "ST-01", title: "Test", status: "Pending" }] },
      report: { ...model.report, available: [{ plan: "A", stage: "ST-01" }] },
    },
    () => {},
  );
  try {
    await p.handle("cx-options");
    assert.match(content, /cx-open/);
    assert.doesNotMatch(content, /cx-implement|cx-discuss/);
  } finally {
    p.dispose();
  }
});
const caps = ready({ canOpen: true, canDiscuss: true, canImplement: true });
const nextTick = () => new Promise((resolve) => setImmediate(resolve));
const assigned = {
  ...model,
  status: "active",
  card: { ...model.card, stages: [{ id: "ST-01", title: "One", status: "Pending", dependencies: [] }] },
  report: { ...model.report, assigned: [{ stage: "ST-01", plan: "A" }] },
};
for (const network of [true, false])
  test("Повтор заблокирован до сверки requestId при " + (network ? "потере связи" : "UNKNOWN"), async () => {
    let html,
      menu,
      sends = 0,
      groups = ready([]);
    const options = {
      translate: (_, en) => en,
      dialog: (_, body) => {
        menu = body;
      },
      reload: async () => {},
      api: async (action, target) => {
        if (action === "codexCapabilities") return caps;
        if (action === "codexHistory") return groups;
        if (action === "codexReconcile") {
          assert.equal(target.requestId, "lost");
          return ready({ recorded: false });
        }
        if (action === "codexPreview")
          return ready({
            target:{ ...target, actor:"alice" },
            head: "main",
            revision: "rev",
            text: "text",
            requestId: "lost",
            digest: "hash",
            copyOnly: false,
          });
        sends++;
        if (network) throw Error("network");
        return { status: "UNKNOWN", reasons: ["CODEX_UNAVAILABLE"] };
      },
    };
    const saved = new Map();
    options.storage = {
      getItem: (k) => saved.get(k),
      setItem: (k, v) => saved.set(k, v),
      removeItem: (k) => saved.delete(k),
    };
    let p = createCodexPanel(options);
    await p.render(assigned, (value) => {
      html = value;
    });
    await p.handle("cx-discuss", "", { mode: "split" });
    await p.handle("cx-send");
    if (network) {
      p.dispose();
      p = createCodexPanel(options);
    }
    for (const rows of [ready([]), history(chat("ST-01"))]) {
      groups = rows;
      await p.render(assigned, (value) => {
        html = value;
      });
      assert.match(html, /lost/);
      await p.handle("cx-options");
      assert.doesNotMatch(menu, /cx-implement|cx-discuss/);
      await p.handle("cx-discuss", "", { mode: "split" });
      await p.handle("cx-send");
      assert.equal(sends, 1);
    }
    if (network) await p.handle("cx-refresh");
    else groups = history(chat("ST-01", { ...answered, requestId: "lost" }));
    await p.render(assigned, (value) => {
      html = value;
    });
    await p.handle("cx-options");
    assert.match(menu, /cx-implement/);
    p.dispose();
  });
test("Смена фильтра не запускает параллельный опрос", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Promise.withResolvers();
  let calls = 0;
  const p = panel(async (action) => {
    if (action === "codexCapabilities") return caps;
    if (action === "codexHistory") return history(chat("ST-01", { ...answered, phase: "queued" }));
    if (++calls === 1) await first.promise;
    return ready([ready(answered)]);
  });
  await p.render(assigned, () => {});
  for (let i = 0; i < 2; i++) {
    p.watchRows(["A"], "alice", () => {});
    t.mock.timers.tick(2500);
    await nextTick();
  }
  const simultaneous = calls;
  first.resolve();
  await nextTick();
  assert.equal(simultaneous, 1);
  assert.equal(calls, 2);
  p.dispose();
});
test("Просмотр ждёт текущего чтения и отменяет оставшиеся пачки", async () => {
  const first = Promise.withResolvers();
  const calls = [];
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: () => {},
    api: async (action, input) => {
      if (action === "codexCapabilities") return caps;
      if (action === "codexHistory")
        return history(
          ...Array.from({ length: 21 }, (_, i) =>
            chat("ST-" + i, { ...answered, requestId: String(i), phase: "queued" }),
          ),
        );
      calls.push(action);
      if (action === "codexRefresh") {
        await first.promise;
        return ready(input.requestIds.map((requestId) => ready({ ...answered, requestId })));
      }
      return { status: "BLOCKED", reasons: ["CONFLICT"] };
    },
  });
  await p.render(assigned, () => {});
  const polling = p.handle("cx-refresh");
  await nextTick();
  await p.handle("cx-options");
  const reviewing = p.handle("cx-discuss", "", { mode: "split" });
  await nextTick();
  const early = [...calls];
  first.resolve();
  await Promise.all([polling, reviewing]);
  assert.deepEqual(early, ["codexRefresh"]);
  assert.deepEqual(calls, ["codexRefresh", "codexPreview"]);
  p.dispose();
});
for (const [status, step] of [
  ["blocked", "Pending"],
  ["active", "Completed"],
  ["active", "Blocked"],
]) {
  test("Назначение не открывает реализацию " + status + "/" + step, async () => {
    let menu;
    const p = createCodexPanel({
      translate: (_, en) => en,
      dialog: (_, body) => {
        menu = body;
      },
      api: async (action) => (action === "codexCapabilities" ? caps : ready([])),
    });
    await p.render(
      {
        ...assigned,
        status,
        card: { ...assigned.card, stages: [{ ...assigned.card.stages[0], status: step }] },
      },
      () => {},
    );
    await p.handle("cx-stage", "ST-01");
    assert.doesNotMatch(menu, /cx-implement/);
    p.dispose();
  });
}
test("Моя работа разделяет ответ этапа и состояние общего чата", async () => {
  const requests = [
    { ...answered, stage: "ST-01", intent: "implement" },
    { ...answered, stage: "ST-02", requestId: "2", phase: "failed", intent: "implement" },
    { ...answered, requestId: "3", intent: "discuss", phase: "queued" },
  ];
  const p = panel(async (action) =>
    action === "codexCapabilities"
      ? caps
      : ready([{ mode: "single", links: [{ state: "current", role: "main", requests }] }]),
  );
  await p.render(assigned, () => {});
  try {
    const row = (stage) => p.row({ id: "A" }, stage, true, "alice");
    assert.match(row("ST-01"), /ST-01 · Answer received/);
    assert.match(row("ST-02"), /ST-02 · Failed/);
    assert.match(row("ST-03"), /Discussion · Queued/);
    assert.doesNotMatch(row("ST-03"), /Failed|Answer received/);
    assert.match(row("ST-03"), /Open in Codex/);
    requests.at(-1).phase = "answered";
    assert.doesNotMatch(row("ST-03"), /Answer received/);
  } finally {
    p.dispose();
  }
});
test("Для плана v2 доступны оба независимых этапа с подтверждённым допуском", async () => {
  let menu;
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: (_, body) => { menu = body; },
    api: async (action) => (action === "codexCapabilities" ? caps : ready([])),
  });
  const stages = ["ST-01", "ST-02", "ST-03"].map((id, i) => ({
    ...assigned.card.stages[0], id, eligibility: i < 2 ? "READY" : "UNKNOWN",
  }));
  await p.render({
    ...assigned,
    card: { ...assigned.card, stages },
    report: { ...assigned.report, assigned: [], legacy: [{ plan: "A", stage: "ST-01" }] },
  }, () => {});
  await p.handle("cx-stage", "ST-02");
  assert.match(menu, /value="ST-02" selected/);
  assert.doesNotMatch(menu, /value="ST-03"/);
  p.dispose();
});

test("Свежий запрет на план важнее раннего активного статуса", async () => {
  let menu;
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: (_, body) => {
      menu = body;
    },
    api: async (action) => (action === "codexCapabilities" ? caps : ready([])),
  });
  await p.render(
    { ...assigned, report: { ...assigned.report, denied: [{ plan: "A", reasons: ["PLAN_INACTIVE"] }] } },
    () => {},
  );
  await p.handle("cx-stage", "ST-01");
  assert.doesNotMatch(menu, /cx-implement/);
  assert.match(menu, /PLAN_INACTIVE/);
  p.dispose();
});

for (const intent of ["implement", "discuss"]) {
  test("Desktop требует отдельного согласия на каждый просмотр · " + intent, async () => {
    const calls = [];
    let html;
    const p = createCodexPanel({
      translate: (_, en) => en,
      dialog: (_, body) => { html = body; },
      api: async (method, input) => {
        if (method === "codexCapabilities") return ready({ canDiscuss: true, canImplement: true });
        if (method === "codexHistory") return ready([{ mode: "single", links: [chat(undefined)] }]);
        if (method === "codexPreview") return ready({
          target: { ...input, actor:"alice" }, head: "main", revision: "rev", text: "exact <task>", requestId: "1",
          digest: "hash", permissions: "desktop-current", claim: intent === "implement",
        });
        calls.push([method, input]);
        return { status: "BLOCKED", reasons: ["CONFLICT"] };
      },
    });
    await p.render(model, () => {});
    const review = () => p.handle("cx-" + intent, "", { mode: "single", stage: "ST-01" });
    const consent = { acceptDesktopPermissions: true };
    await review();
    assert.match(html, /full access.*outside the project.*network/i);
    assert.match(html, /exact &lt;task&gt;/);
    assert.match(html, /type="checkbox"/);
    assert.doesNotMatch(html, /\bchecked\b/);
    await p.handle("cx-send");
    p.cancel();
    await p.handle("cx-send", "", consent);
    assert.deepEqual(calls, []);
    await review();
    await p.handle("cx-send", "", consent);
    await p.handle("cx-send", "", consent);
    await review();
    await p.handle("cx-send");
    assert.deepEqual(calls, [["codexSend", { requestId: "1", digest: "hash", ...consent }]]);
    p.dispose();
  });
}

test("Смена исполнителя сбрасывает историю и опрос даже при возврате к первому ID", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const p = panel(async (method) => {
    if (method === "codexCapabilities") return ready({ canImplement: true });
    if (method === "codexHistory") return history(chat("ST-01", { ...answered, phase: "queued" }));
    calls.push(method);
    return ready([]);
  });
  await p.render(model, () => {});
  p.watchRows(["A"], "bob", () => {});
  p.watchRows(["A"], "alice", () => {});
  t.mock.timers.tick(10000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.doesNotMatch(p.row(model.card, "", true, "alice"), /ST-01/);
  p.dispose();
});

test("Моя работа использует текущий ID, игнорирует запоздалый отчёт и показывает источник", async (t) => {
  const { header, main } = workspaceDOM(t);
  let options = { mode: "connected", source:"selected", actor: "alice", actors: ["alice"] };
  const late = Promise.withResolvers();
  const report = (stage) => ({ available: [{ stage }], assigned: [], denied: [], legacy: [] });
  const calls = [];
  const screens = workspace({
    main, esc: String, button: (op) => op, icon: () => "", title: String,
    api: async (method, input) => {
      if (method === "overview") return { plans: [] };
      if (method === "actorOptions") return options;
      calls.push([method, input]);
      return options.actor === "alice" ? late.promise : { ...report("ST-02"), actor:options.actor,source:options.source };
    },
  });
  const old = screens.show(5);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["work", {}]]);
  options = { mode: "connected", source:"worktree", actor: "bob", actors: [] };
  await screens.show(5, "", true);
  late.resolve(report("ST-01"));
  await old;
  assert.match(header.innerHTML, /bob/);
  assert.match(main.innerHTML, /ST-02/);
  assert.doesNotMatch(main.innerHTML, /ST-01|<input/);
  options.actor = null;
  options.source = "unavailable";
  await screens.show(5, "", true);
  assert.match(main.innerHTML, /could not identify/i);
  assert.doesNotMatch(main.innerHTML, /ST-02|<input/);
  assert.deepEqual(calls, [["work", {}], ["work", {}]]);
});

test("Обновлённый в другой вкладке ID отменяет переход к действию прежнего исполнителя", async (t) => {
  const calls = [];
  const { main, dlg } = workspaceDOM(t);
  let actor = "alice";
  const screens = workspace({
    main, dlg, esc: String, button: (op) => op, icon: () => "", title: String,
    navigate: (...args) => screens.show(...args),
    api: async (method) => ({
      actorOptions: { mode: "connected", source:"selected", actor, actors: ["alice", "bob"] },
      overview: { plans: [{ id: "A", status: "active" }] },
      detail: { ...model.card, acceptanceReasons: [], acceptanceOpenChecks: [] },
      work: { ...model.report, actor,source:"selected" },
    })[method],
  });
  screens.enableCodex(({ navigate }) => ({
    probe() {}, dispose() {}, setActor() {}, watchRows() {}, row: () => "",
    render: ({ actor }) => calls.push(actor),
    handle: (op) => op === "cx-row" ? navigate("A", "ST-01", false) : calls.push(op),
  }));
  await screens.show(3);
  actor = "bob";
  await screens.action("cx-row", "A/ST-01");
  assert.deepEqual(calls, ["bob"]);
});

function workspaceDOM(t) {
  const header = {};
  const dlg = { addEventListener() {} };
  const main = {
    addEventListener() {},
    querySelector: (q) => q === ".cx-content" ? {} : null,
    querySelectorAll: () => [],
  };
  const elements = { ".executor": header, dialog: dlg };
  for (const [key, value] of Object.entries({
    scrollY: 0,
    sessionStorage: { getItem: () => "en" },
    document: { documentElement: {}, querySelector: (q) => elements[q] ?? {} },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key]);
  }
  return { header, main, dlg };
}

test("пустой черновик в обзоре объяснён на обоих языках, ошибки каталога видны отдельно", async (t) => {
  const { main } = workspaceDOM(t);
  const overview = { partial: true, draftsOnly: true, plans: [{ id: "A", status: "active", invalid: true, draft: true }] };
  for (const [lang, draft, hint, warning] of [
    ["ru", />Черновик</, /Заполните обязательные разделы/, /Список неполный/],
    ["en", />Draft</, /Fill in the required sections/, /Incomplete list/],
  ]) {
    sessionStorage.getItem = () => lang;
    const screens = workspace({
      main, esc: String, button: (op) => op, icon: () => "", title: String,
      api: async (method) => method === "overview" ? overview : { actors: [] },
    });
    overview.draftsOnly = true;
    await screens.show(3);
    assert.match(main.innerHTML, draft);
    assert.match(main.innerHTML, hint);
    assert.doesNotMatch(main.innerHTML, warning);
    assert.doesNotMatch(main.innerHTML, /Ошибка данных|Invalid data/);
    overview.draftsOnly = false;
    await screens.show(3, "", true);
    assert.match(main.innerHTML, warning);
  }
});

test("Опрос одного ID не задерживает другой и не снимает его блокировку поздним ответом", async () => {
  const polls = { alice: Promise.withResolvers(), bob: Promise.withResolvers() };
  const calls = [];
  const p = createCodexPanel({
    translate: (_, en) => en,
    dialog: () => {},
    api: async (method, input) => {
      if (method === "codexCapabilities") return caps;
      if (method === "codexHistory")
        return history(chat("ST-01", { ...answered, requestId: input.actor, phase: "queued" }));
      if (method === "codexRefresh") {
        const [requestId] = input.requestIds;
        calls.push("poll " + requestId);
        await polls[requestId].promise;
        return ready([ready({ ...answered, requestId })]);
      }
      assert.equal(input.actor,undefined);
      calls.push("preview");
      return { status: "BLOCKED", reasons: ["CONFLICT"] };
    },
  });
  const review = () => p.handle("cx-discuss", "", { mode: "split" });
  await p.render(model, () => {});
  const alice = p.handle("cx-refresh");
  await nextTick();
  await p.render({ ...model, actor: "bob" }, () => {});
  const first = review();
  await nextTick();
  p.cancel();
  const bob = p.handle("cx-refresh");
  await nextTick();
  const before = [...calls];
  polls.alice.resolve();
  await alice;
  const second = review();
  await nextTick();
  const waiting = [...calls];
  polls.bob.resolve();
  await Promise.all([bob, first, second]);
  p.dispose();
  assert.deepEqual(before, ["poll alice", "preview", "poll bob"]);
  assert.deepEqual(waiting, before);
  assert.deepEqual(calls, [...before, "preview"]);
});

test("Меню и просмотр показывают источник автоматического ID", async () => {
  for (const [translate, source] of [[(ru) => ru, /рабочей копии/], [(_, en) => en, /worktree ID/]]) {
    let html;
    const p = createCodexPanel({
      translate,
      dialog: (_, body) => { html = body; },
      api: async (method) => {
        if (method === "codexCapabilities") return caps;
        if (method === "codexHistory") return ready([]);
        return ready({ target:{actor:"alice"}, head: "main", revision: "rev", text: "task" });
      },
    });
    await p.render({ ...model, report: { ...model.report, mode: "connected", source:"worktree" } }, () => {});
    await p.handle("cx-options");
    assert.match(html, source);
    await p.handle("cx-discuss", "", { mode: "split" });
    assert.match(html, source);
    p.dispose();
  }
});

test("Просмотр Codex с другим или отсутствующим исполнителем нельзя подтвердить", async () => {
  for (const target of [undefined, { actor:"bob" }]) {
    let html, sends = 0;
    const p = createCodexPanel({
      translate: (_,en) => en,
      dialog: (_,body) => { html = body; },
      api: async method => {
        if (method === "codexCapabilities") return caps;
        if (method === "codexHistory") return ready([]);
        if (method === "codexPreview") return ready({target,head:"main",revision:"rev",text:"task"});
        sends++;
        return {status:"BLOCKED",reasons:["CONFLICT"]};
      },
    });
    await p.render(model,() => {});
    await p.handle("cx-discuss","",{mode:"split"});
    await p.handle("cx-send");
    assert.equal(sends,0);
    assert.match(html,/ACTOR_CHANGED/);
    p.dispose();
  }
});

test("главная ссылка planning без поручений продолжает чат",async()=>{
  const link={linkId:"existing",role:"main",state:"current",canOpen:true,planning:true,requests:[]};
  const p=createCodexPanel({
    translate:ru=>ru,
    api:async action=>action==="codexCapabilities"
      ? ready({canOpen:true,canImplement:true,canDiscuss:true})
      : ready([{mode:"single",generation:1,links:[link]}]),
  });
  let html,stages;
  const card={...model.card,stages:[{id:"ST-01",status:"Pending"}]};
  const report={...model.report,available:[{plan:"A",stage:"ST-01"}]};
  await p.render({...model,card,report},(body,rows)=>{html=body;stages=rows;});
  assert.match(html,/Продолжить в Codex/);
  assert.match(html,/Главный чат/);
  assert.match(stages[0],/Продолжить в Codex/);
  assert.match(p.row(card,"ST-01",true,"alice"),/Продолжить в Codex/);
  p.dispose();
});
