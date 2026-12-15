import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { createPlanStage } from "../../dist/index.js";
import { coordination } from "../helpers/coordination.mjs";
import { planningForm } from "../../ui/planning.js";
import { workspace } from "../../ui/workspace.js";

class Element extends EventTarget {
  children = [];
  value = "";
  className = "";
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(key, value) {
    this[key] = value;
  }
  removeAttribute(key) {
    delete this[key];
  }
  append(...items) {
    this.children.push(...items);
  }
  replaceChildren(...items) {
    this.children = items;
  }
  set textContent(value) {
    this.replaceChildren(value);
  }
  get textContent() {
    return this.children.map((child) => (child instanceof Element ? child.textContent : child)).join("");
  }
  *tree() {
    yield this;
    for (const child of this.children) if (child instanceof Element) yield* child.tree();
  }
  focus() {
    document.activeElement = this;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  }
}

const ready = (value) => ({ status: "READY", value });
const preview = {
  requestId: "number",
  digest: "digest",
  branch: "main",
  head: "abcd",
  actor: "alice",
  actorSource: "selected",
  text: "prompt",
};
const profile = {
  defaults: {
    type: "feature",
    strategy: { delivery: "commit" },
    review: { plan: "optional" },
    execution: {},
    acceptance: {},
  },
  types: ["feature", "bugfix"],
  executionModes: ["sequential", "parallel"],
  maxParallel: 3,
  required: {},
  deliveryKinds: ["direct-commit"],
  epicMergeByKind: {},
};
const catalog = {
  presets: [],
  schema: "standard",
  defaults: {},
  registry: { state: "connected" },
  project: "repo",
  planning: { profiles: { standard: profile }, target: "main" },
};
function dom(t) {
  const dialog = new Element("dialog");
  for (const [key, value] of Object.entries({
    sessionStorage: { getItem: () => null },
    window: new EventTarget(),
    document: {
      createElement: (tag) => new Element(tag),
      documentElement: {},
      querySelector: (q) => (q === "dialog" ? dialog : {}),
    },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => (before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key]));
  }
  return dialog;
}
async function harness(t, mocks = {}, desktop = true, language = "ru") {
  const dialog = dom(t),
    calls = [],
    sent = [],
    results = [];
  const actions = {
    catalog: () => catalog,
    sections: () => [],
    actorOptions: () => ({ actor: "alice", source: "selected" }),
    planningPreview: () => ready(preview),
    planningSend: (input) => {
      sent.push(input);
      return { status: "UNKNOWN" };
    },
    ...mocks,
  };
  const form = planningForm({
    dialog,
    t: (ru, en) => language === "ru" ? ru : en,
    desktop,
    onCreated: (id) => results.push(id),
    api: async (action, input) => {
      calls.push([action, input]);
      return actions[action](input);
    },
  });
  t.after(form.dispose);
  const el = (id) => [...dialog.tree()].find((node) => node.id === "pl-" + id);
  const change = (id, value) => {
    const node = el(id);
    node.value = value;
    return node.oninput();
  };
  const click = (id) => el(id).onclick();
  await form.open();
  assert.ok(el("description"));
  return { form, dialog, change, click, el, sent, calls, results };
}
test("две точки входа и неизменный ручной конструктор", async (t) => {
  const dlg = dom(t),
    main = { addEventListener() {}, querySelector: () => ({ focus() {} }) };
  const screens = workspace({
    dlg,
    main,
    icon: () => "",
    esc: String,
    title: (name, sub, buttons) => buttons,
    button: (op, text, key) => `[${op}.${key} ${text}]`,
    api: async (method) => (method === "overview" ? { plans: [] } : { actor: "alice", source: "selected" }),
  });
  for (const page of [3, 4]) {
    await screens.show(page);
    assert.match(main.innerHTML, /\[page.0 Создать план\]/);
    assert.match(main.innerHTML, /\[add-plan.\w* Добавить план\]/);
  }
});
test("удалённый материал не возвращается", async (t) => {
  const read = Promise.withResolvers(),
    late = Promise.withResolvers(),
    started = Promise.withResolvers();
  const { el, click, change, dialog } = await harness(t, {
    planningPreview: () => {
      started.resolve();
      return late.promise;
    },
  });
  change("description", "Задача");
  change("kind", "file");
  el("file").files = [{ name: "<svg>.md", size: 9, arrayBuffer: () => read.promise }];
  const pending = el("file").onchange();
  assert.ok(dialog.textContent.includes("<svg>.md"));
  click("remove-0");
  read.resolve(new TextEncoder().encode("secret"));
  await pending;
  assert.ok(!dialog.textContent.includes("secret"));
  change("kind", "text");
  change("material", "<img src=x>");
  click("add");
  const generating = click("preview");
  await started.promise;
  click("remove-0");
  late.resolve(ready(preview));
  await generating;
  assert.ok(!dialog.textContent.includes("prompt"));
  assert.equal(el("send").disabled, true);
});
test("отдельное подтверждение каждой отправки", async (t) => {
  const { el, click, change, sent, calls, dialog, results } = await harness(t, {
    planningReconcile: () => ready({ phase: "created", plan: "P", linked: false }),
  });
  change("description", "<svg onload=alert(1)>");
  await click("preview");
  const send = el("send"),
    consent = el("consent");
  assert.equal(send.disabled, true);
  const sentBrief = calls.find(([op]) => op === "planningPreview")[1];
  assert.equal(Object.hasOwn(sentBrief, "actor"), false);
  consent.checked = true;
  consent.onchange();
  assert.equal(send.disabled, false);
  change("issue", "ST-01");
  assert.equal(send.disabled, true);
  await click("preview");
  assert.equal(consent.checked, false);
  consent.checked = true;
  consent.onchange();
  await Promise.all([click("send"), click("send")]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { requestId: "number", digest: "digest", acceptDesktopPermissions: true });
  assert.ok(dialog.textContent.includes("number"));
  await click("reconcile");
  assert.deepEqual(results, ["P"]);
  assert.match(dialog.textContent, /привяз/i);
});
test("форма использует доверенные ограничения каталога и разделы конструктора", async (t) => {
  const { root } = await coordination();
  const file = join(root, ".planstage/config.yaml");
  const config = parse(readFileSync(file, "utf8"));
  config.composition.allowed = { execution: ["sequential"], types: ["feature", "bugfix"] };
  config.composition.required = { review: { independent: true } };
  config.planDelivery = { allowed: ["epic-mr"], epicMerge: ["git", "mr"] };
  writeFileSync(file, stringify(config));
  const { builder } = createPlanStage({
    root,
    trusted: { planDelivery: { allowed: ["epic-mr"], epicMerge: ["mr"] } },
    provider: { type: "gitlab", inspect: () => assert.fail() },
  });
  const { el, dialog, change, click, calls } = await harness(t, {
    catalog: () => builder.catalog(),
    sections: (args) => builder.sections(args),
  });
  const options = (id) =>
    el(id)
      .children.map((o) => o.value)
      .filter((v) => v && v !== ":project");
  assert.deepEqual(options("mode"), ["sequential"]);
  assert.equal(el("target").value, "main");
  assert.equal(el("target").readOnly, true);
  assert.equal(el("independent").disabled, true);
  assert.match(dialog.textContent, /источников подтверждения/);
  change("delivery", "epic-mr");
  assert.deepEqual(options("merge"), ["mr"]);
  change("type", "bugfix");
  change("schema", "enterprise");
  assert.equal(el("type").value, "bugfix");
  assert.equal(el("type")["aria-invalid"], "true");
  change("description", "Функция");
  await click("preview");
  assert.ok(!calls.some(([action]) => action === "planningPreview"));
  change("type", "feature");
  change("merge", "mr");
  change("epic", "epic/ui");
  assert.ok(
    calls.some(([action, input]) => action === "sections" && input.schema === "enterprise" && input.type === "feature"),
  );
  await click("preview");
  const { constraints } = calls.find(([action]) => action === "planningPreview")[1];
  assert.deepEqual(constraints.strategy, { kind: "epic-mr", epicMerge: "mr", epic: "epic/ui" });
});
test("истечение просмотра и смена источника ID отзывают согласие", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let source = "selected";
  const { el, change, click, calls, sent, dialog } = await harness(t, {
    actorOptions: () => ({ source, actor: "alice" }),
  });
  change("description", "Новый план");
  await click("preview");
  const consent = el("consent");
  consent.checked = true;
  consent.onchange();
  t.mock.timers.tick(300000);
  assert.equal(consent.checked, false);
  assert.equal(el("send").disabled, true);
  await click("preview");
  source = "worktree";
  consent.checked = true;
  consent.onchange();
  await click("send");
  assert.equal(consent.checked, false);
  assert.equal(sent.length, 0);
  await click("preview");
  assert.match(dialog.textContent, /Исполнитель изменился/);
  assert.ok(calls.filter(([op]) => op === "actorOptions").length >= 3);
  assert.equal(el("description").value, "Новый план");
});
test("нечитаемый и слишком большой файл не попадают в поручение", async (t) => {
  let reads = 0;
  const { el, change, click, calls } = await harness(t);
  change("kind", "file");
  for (const size of [32769, 1]) {
    el("file").files = [
      {
        name: "notes.md",
        size,
        arrayBuffer: async () => {
          reads++;
          return new Uint8Array([255]);
        },
      },
    ];
    await el("file").onchange();
    assert.equal(el("remove-0"), undefined);
  }
  assert.equal(reads, 1);
  await click("preview");
  assert.ok(!calls.some(([op]) => op === "planningPreview"));
});
for (const [state, desktop, explanation] of [
  ["legacy", true, /Старая установка/],
  ["local-v2", true, /Старая установка/],
  ["needs-init", true, /реестра v3/],
  ["uncertain", true, /реестра v3/],
  ["connected", false, /--codex/],
]) {
  test("копирование без отправки · " + state, async (t) => {
    const { change, click, calls, dialog, el, form } = await harness(
      t,
      {
        catalog: () => ({ ...catalog, registry: { state } }),
        planningText: () => ({ text: "safe local text" }),
      },
      desktop,
    );
    assert.match(dialog.textContent, explanation);
    change("description", "Задача");
    await click("preview");
    assert.ok(dialog.textContent.includes("safe local text"));
    assert.equal(el("send").hidden, true);
    assert.deepEqual(
      calls.map(([op]) => op),
      ["catalog", "actorOptions", "planningText"],
    );
    form.dispose();
    assert.equal(dialog.textContent, "");
  });
}
test("Desktop без canPlan оставляет только безопасный текст", async (t) => {
  const { el, click, change, dialog, calls } = await harness(t, {
    planningPreview: () => ({ status: "BLOCKED", reasons: ["PLANNING_UNAVAILABLE"] }),
    planningText: () => ({ text: "safe local text" }),
  });
  change("description", "Задача");
  await click("preview");
  assert.ok(dialog.textContent.includes("safe local text"));
  assert.equal(el("send").hidden, true);
  assert.deepEqual(
    calls.map(([op]) => op),
    ["catalog", "actorOptions", "planningPreview", "planningText"],
  );
});
test("после смены поставки очистка ветки эпика снимает конфликт", async (t) => {
  const epic = { ...profile, deliveryKinds: ["epic-mr", "direct-commit"], epicMergeByKind: { "epic-mr": ["mr"] } };
  const { change, click, calls } = await harness(t, {
    catalog: () => ({ ...catalog, planning: { target: "main", profiles: { standard: epic } } }),
  });
  change("description", "Эпик");
  change("delivery", "epic-mr");
  change("epic", "epic/ui");
  change("delivery", "direct-commit");
  await click("preview");
  assert.ok(!calls.some(([op]) => op === "planningPreview"));
  change("epic", "");
  await click("preview");
  const payload = calls.find(([op]) => op === "planningPreview")?.[1];
  assert.deepEqual(payload?.constraints.strategy, { kind: "direct-commit" });
});
for (const [result, message] of [
  [{ status: "BLOCKED", reasons: ["NOT_SENT"] }, /Поручение не отправлено/],
  [ready({ phase: "cancelled" }), /Поручение отменено/],
]) {
  test("окончательная сверка возвращает форму без согласия · " + message, async (t) => {
    const { el, click, change, sent, calls, dialog } = await harness(t, { planningReconcile: () => result });
    change("description", "Задача");
    await click("preview");
    el("consent").checked = true;
    el("consent").onchange();
    await click("send");
    await click("reconcile");
    assert.match(dialog.textContent, message);
    assert.equal(el("reconcile").hidden, true);
    assert.equal(el("description").value, "Задача");
    assert.equal(el("send").disabled, true);
    assert.equal(el("consent").checked, false);
    await click("preview");
    assert.equal(calls.filter(([op]) => op === "planningPreview").length, 2);
    assert.equal(sent.length, 1);
  });
}
test("неопределённая сверка не открывает повторную отправку", async (t) => {
  const { el, click, change, sent, calls } = await harness(t, {
    planningReconcile: () => ({ status: "BLOCKED", reasons: ["REQUEST_NOT_FOUND"] }),
  });
  change("description", "Задача");
  await click("preview");
  el("consent").checked = true;
  el("consent").onchange();
  await click("send");
  await click("reconcile");
  assert.equal(el("reconcile").hidden, false);
  await click("preview");
  assert.equal(calls.filter(([op]) => op === "planningPreview").length, 1);
  assert.equal(sent.length, 1);
});
test("незавершённый источник остаётся видимым при выборе файла", async (t) => {
  const { el, change, click, dialog, calls } = await harness(t);
  change("kind", "path");
  change("material", "docs/task.md");
  change("kind", "file");
  assert.equal(el("kind").value, "path");
  assert.equal(el("material").value, "docs/task.md");
  assert.equal(el("add").hidden, false);
  assert.match(dialog.textContent, /Добавьте источник или очистите/);
  click("add");
  change("kind", "file");
  assert.equal(el("kind").value, "file");
  await click("preview");
  const payload = calls.find(([op]) => op === "planningPreview")[1];
  assert.deepEqual(payload.materials, [{ kind: "path", value: "docs/task.md" }]);
});

for (const [language, message] of [["ru", /совпадение в каталоге/i], ["en", /catalog match/i]]) {
  test("повтор показывает и сверяет номер первого поручения · " + language, async (t) => {
    const original = { requestId: "original-request", phase: "created", plan: "P", linked: false };
    const { el, click, change, dialog, calls } = await harness(t, {
      planningSend: () => ready({ ...original, catalogMatch: true }),
      planningReconcile: () => ready(original),
    }, true, language);
    change("description", "Задача");
    await click("preview");
    el("consent").checked = true;
    el("consent").onchange();
    await click("send");
    const notice = dialog.textContent;
    await click("reconcile");
    assert.deepEqual(calls.at(-1), ["planningReconcile", { requestId: original.requestId }]);
    assert.ok(notice.includes(original.requestId));
    assert.match(notice, message);
    assert.ok(dialog.textContent.includes(original.requestId));
    assert.equal(calls.filter(([op]) => op === "planningSend").length, 1);
  });
}
