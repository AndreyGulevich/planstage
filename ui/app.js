import { workspace } from "./workspace.js";
import { stageSections } from "./stages.mjs";
const $ = (q) => document.querySelector(q),
  main = $("main"),
  dlg = $("dialog");
const paths = {
  edit: "M4 7h8m4 0h4M4 17h3m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  move: "M3 7h17l-4-4m4 14H3l4 4",
  plus: "M5 12h14M12 5v14",
  check: "M4 12l5 5L20 6",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  file: "M5 2h10l4 4v16H5zM14 2v5h5M9 12h6m-6 4h6",
  shield: "M12 2l9 4v6q-1 6-9 10-8-4-9-10V6zM8 12l3 3 5-6",
  fork: "M6 4v16M18 4v4q0 6-12 6M3 7l3-3 3 3m6 0 3-3 3 3",
  seq: "M3 12h18m-5-5 5 5-5 5",
  save: "M6 3h12v18l-6-4-6 4z",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21q0-7 8-7t8 7",
  code: "M8 6l-6 6 6 6m8-12 6 6-6 6",
  close: "M5 5l14 14M19 5L5 19",
  eye: "M2 12q10-16 20 0-10 16-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  box: "M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10",
};
const icon = (k, n = 18) =>
  '<svg width="' +
  n +
  '" height="' +
  n +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[k] +
  '"/></svg>';
const esc = (v) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
let token = sessionStorage.getItem("session"),
  catalog,
  sections = [],
  tab = "graph",
  page = 3;
const hash = location.hash.slice(1);
history.replaceState(null, "", "/");
async function api(action, input = {}) {
  const response = await fetch("/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok && action === "planningText") throw Object.assign(Error(), { code: result.code });
  if (!response.ok) throw Error(result.message || "Сессия недоступна. Запустите planstage ui заново.");
  if (!action.startsWith("codex") && !action.startsWith("planning") && result.status && result.status !== "READY" && action !== "migration") {
    const errors = result.diagnostics
      ?.map((d) => [d.entityId, d.message].filter(Boolean).join(" · "))
      .join("\n");
    throw Error(errors || result.message || [result.field, ...result.reasons].filter(Boolean).join(" · "));
  }
  return result;
}
const labels = {
  feature: "Новая функция",
  bugfix: "Исправление ошибки",
  migration: "Миграция",
  refactoring: "Рефакторинг",
  research: "Исследование",
  commit: "Коммит",
  pr: "Pull request",
  mr: "Merge request",
  manual: "Вручную",
  single: "Один",
  multiple: "Несколько",
  self: "Свободный выбор",
  coordinator: "Назначение координатором",
  planned: "Предварительное распределение",
  sequential: "Последовательно",
  parallel: "Параллельно",
  lightweight: "Lightweight",
  standard: "Standard",
  strict: "Strict",
  enterprise: "Enterprise",
};
const label = (k) => labels[k] ?? k;
const button = (action, text, key = "", cls = "", ic = "") =>
  '<button data-action="' +
  action +
  '" data-key="' +
  esc(key) +
  '" class="' +
  cls +
  '">' +
  (ic ? icon(ic) : "") +
  esc(text) +
  "</button>";
const field = (key, title, value = "", options, hint = "") =>
  '<div><label class="field" for="' +
  key +
  '">' +
  esc(title) +
  "</label>" +
  (options
    ? '<select id="' +
      key +
      '">' +
      options
        .map(
          (v) =>
            '<option value="' +
            esc(v) +
            '" ' +
            (v === value ? "selected" : "") +
            ">" +
            esc(label(v)) +
            "</option>",
        )
        .join("") +
      "</select>"
    : '<input id="' + key + '" value="' + esc(value) + '" placeholder="' + esc(hint) + '">') +
  "</div>";
const title = (name, sub, actions = "") =>
  '<div class="between title"><div><h1 tabindex="-1">' +
  esc(name) +
  "</h1><p>" +
  esc(sub) +
  '</p></div><div class="row">' +
  actions +
  "</div></div>";
const part = (i, name, body) =>
  '<section class="part"><div class="row"><span class="num">' +
  i +
  "</span><h2>" +
  name +
  "</h2></div>" +
  body +
  "</section>";
const pair = (a, b) => '<div class="fields">' + a + b + "</div>";
function dialog(title, content, action, text) {
  const en = document.documentElement.lang === "en";
  dlg.innerHTML =
    '<div class="between"><h2>' +
    esc(title) +
    '</h2><button aria-label="' + (en ? "Close" : "Закрыть") + '" class="close" data-action="close">' +
    icon("close") +
    "</button></div>" +
    content +
    '<div class="row modal-actions">' +
    button("close", en ? (action ? "Cancel" : "Close") : (action ? "Отмена" : "Закрыть")) +
    (action ? button(action, text, "", "primary") : "") +
    "</div>";
  const consent = dlg.querySelector("#cx-consent");
  if (consent) {
    const send = dlg.querySelector('[data-action="cx-send"]');
    send.disabled = true;
    consent.addEventListener("change", () => { send.disabled = !consent.checked; });
  }
  dlg.scrollTop = 0;
  if (!dlg.open) dlg.showModal();
}
const stage = (id, deps = "") => ({ id, title: "", deps, files: "", check: "", owner: "", size: "1" });
let m,
  steps = [stage("ST-01")],
  values = {},
  draft,
  serial = 1;
const enterprise = (schema) => catalog.enterpriseSchemas.includes(schema);
const deliveryOptions = (schema) =>
  enterprise(schema) ? ["commit", "mr"] : ["commit", "pr", "mr", "manual"];
function initial(c) {
  const required = catalog.required;
  return {
    schema: c.schema ?? catalog.schema,
    type: c.type ?? "feature",
    delivery: c.strategy?.delivery ?? catalog.delivery,
    target: catalog.target,
    epic: c.strategy?.epic ?? "",
    merge: c.strategy?.epicMerge ?? "git",
    mode: c.execution?.mode ?? "sequential",
    limit: Math.min(catalog.maxParallel ?? 100, c.execution?.maxParallel ?? 2),
    count: c.actors?.count ?? "multiple",
    assign: c.actors?.assignment ?? "self",
    ...Object.fromEntries(
      checks.map(([group, k]) => [k, !!required[group]?.[k] || [true, "required"].includes(c[group]?.[k])]),
    ),
  };
}
const checks = [
  ["review", "plan", "Согласование плана"],
  ["review", "stage", "Ревью каждого этапа"],
  ["review", "independent", "Независимое ревью"],
  ["acceptance", "automated", "Автоматическая проверка"],
  ["acceptance", "manual", "Ручная приёмка"],
];
function compose() {
  const strategy = { delivery: m.delivery, target: m.target };
  if (m.epic) Object.assign(strategy, { epic: m.epic, epicMerge: m.merge });
  const actors = { count: m.count, assignment: m.assign };
  if (m.assign === "planned")
    actors.owners = Object.fromEntries(steps.map((s) => [s.id, m.count === "single" ? m.owner : s.owner]));
  const out = {
    type: m.type,
    schema: m.schema,
    actors,
    strategy,
    execution: { mode: m.mode, maxParallel: m.mode === "parallel" ? Number(m.limit) : 1 },
    review: {},
    acceptance: {},
  };
  for (const [g, k] of checks) out[g][k] = k === "independent" ? m[k] : m[k] ? "required" : "optional";
  return out;
}
function input() {
  const { name, issue, base, scope, slug } = m;
  const content = Object.fromEntries(sections.filter((s) => values[s.id]).map((s) => [s.id, values[s.id]]));
  const stageFiles = {};
  Object.assign(content, stageSections(steps, enterprise(m.schema), m.delivery));
  for (const s of steps) {
    stageFiles[s.id] = s.files
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (m.mode === "parallel" && !stageFiles[s.id].length) throw Error("Укажите пути для " + s.id);
  }
  const passport = enterprise(m.schema)
    ? {
        owner: m.planOwner || "",
        participants: m.participants || "",
        reviewDate: m.reviewDate || "",
      }
    : undefined;
  return {
    name,
    slug,
    issue,
    base,
    scope,
    sections: content,
    stageFiles,
    composition: compose(),
    passport,
  };
}
async function configure(changes) {
  const turn = route;
  const next = { ...m, ...changes };
  if (enterprise(next.schema)) {
    next.type = "feature";
    if (!deliveryOptions(next.schema).includes(next.delivery))
      next.delivery = catalog.deliveryKinds.some((k) => k.endsWith("-mr")) ? "mr" : "commit";
    if (next.merge === "none") next.merge = "mr";
  }
  const fields = await api("sections", { schema: next.schema, type: next.type });
  if (turn !== route) return;
  const lost = sections.filter((s) => values[s.id] && !fields.some((f) => f.id === s.id));
  if (
    lost.length &&
    !confirm("В новый план не войдут разделы " + lost.map((s) => s.ru).join(", ") + ". Сменить схему?")
  )
    return render();
  m = next;
  sections = fields;
  page = 0;
  render();
}
function render() {
  screens.navigation(page);
  if (page === 1) return showCatalog();
  if (page === 2) return;
  main.innerHTML =
    title(
      "Новый план",
      "Настройте структуру плана и порядок работы над этапами.",
      button("save", "Сохранить набор", "", "", "save") +
        button("preview", "Просмотреть", "", "primary", "eye"),
    ) +
    '<div class="grid"><div class="card">' +
    part(
      1,
      "Основные параметры",
      field("name", "Название плана", m.name, null, "Например, личный кабинет") +
        pair(
          field("slug", "Короткое имя", m.slug, null, "user-profile"),
          field("issue", "Задача", m.issue, null, "APP-42"),
        ) +
        pair(
          field("type", "Тип задачи", m.type, enterprise(m.schema) ? ["feature"] : catalog.types),
          field("delivery", "Способ поставки", m.delivery, deliveryOptions(m.schema)),
        ) +
        '<div class="field">Схема плана</div><div class="opts">' +
        catalog.schemas
          .map((s) =>
            button(
              "schema",
              label(s),
              s,
              "opt " + (s === m.schema ? "sel" : ""),
              { lightweight: "file", strict: "shield" }[s] || "layers",
            ),
          )
          .join("") +
        "</div>" +
        (enterprise(m.schema)
          ? '<p class="notice">Enterprise · 24 раздела, только новая функция. Для допуска нужны согласование и слияние плана в GitLab.</p>'
          : "") +
        '<details class="notice"><summary>Репозиторий и ветки · ' +
        esc(m.target) +
        "</summary>" +
        pair(field("scope", "Область", m.scope, catalog.scopes), field("base", "Базовая ветка", m.base)) +
        field("target", "Целевая ветка", m.target) +
        pair(
          field("epic", "Ветка эпика", m.epic),
          field(
            "merge",
            "Объединение эпика",
            m.merge,
            enterprise(m.schema) ? ["git", "mr"] : ["git", "mr", "none"],
          ),
        ) +
        "</details>",
    ) +
    part(
      2,
      "Организация работы",
      '<div class="modes">' +
        ["sequential", "parallel"]
          .map((k) =>
            button("mode", label(k), k, m.mode === k ? "sel" : "", k === "parallel" ? "fork" : "seq"),
          )
          .join("") +
        "</div>" +
        (m.mode === "parallel" ? field("limit", "Лимит параллельных этапов", m.limit) : ""),
    ) +
    part(
      3,
      "Исполнители",
      '<p class="notice">Любой этап можно поручить человеку или ИИ-агенту.</p>' +
        pair(
          field("count", "Количество исполнителей", m.count, ["single", "multiple"]),
          field("assign", "Способ назначения", m.assign, ["self", "coordinator", "planned"]),
        ) +
        (m.assign === "planned"
          ? m.count === "single"
            ? field("owner", "Один исполнитель на весь план", m.owner)
            : '<p class="notice">Укажите владельца в редакторе каждого этапа.</p>'
          : "") +
        '<p class="tip">' +
        (m.count === "single"
          ? "Одновременно может работать один исполнитель."
          : "Исполнители могут брать разные этапы.") +
        "</p>",
    ) +
    part(
      4,
      "Этапы и проверки",
      steps
        .map(
          (s) =>
            '<div class="stage"><small>' +
            s.id +
            "</small>" +
            button("edit", s.title || "Заполнить этап", s.id) +
            button("remove", "×", s.id) +
            "</div>",
        )
        .join("") +
        '<div class="row inline">' +
        button("add", "Добавить этап", "", "link", "plus") +
        "</div>",
    ) +
    part(
      5,
      "Разделы плана",
      (enterprise(m.schema)
        ? pair(
            field("planOwner", "Владелец плана", m.planOwner || ""),
            field("reviewDate", "Следующий пересмотр", m.reviewDate || "", null, "YYYY-MM-DD"),
          ) + field("participants", "Автор и участники приёмки", m.participants || "")
        : "") +
        sections
          .filter((s) => !["stages", "checks"].includes(s.id))
          .map(
            (s) =>
              '<label class="field" for="s-' +
              s.id +
              '">' +
              esc(s.ru) +
              (s.required ? " *" : "") +
              '</label><textarea id="s-' +
              s.id +
              '" placeholder="' +
              esc(
                { requirements: "| FR-01 | Ожидаемый результат |", traceability: "FR-01 → ST-01 → CHECK-01" }[
                  s.id
                ] || "",
              ) +
              '">' +
              esc(values[s.id] || "") +
              "</textarea>",
          )
          .join(""),
    ) +
    part(
      6,
      "Ревью и приёмка",
      checks
        .map(
          ([g, k, t]) =>
            '<label class="check"><input type="checkbox" id="' +
            k +
            '" ' +
            (m[k] ? "checked" : "") +
            (catalog.required[g]?.[k] ? " disabled" : "") +
            ">" +
            t +
            (catalog.required[g]?.[k] ? " · правило проекта" : "") +
            "</label>",
        )
        .join("") +
        '<div class="row inline">' +
        button("preview", "Просмотреть изменения", "", "primary") +
        "</div>",
    ) +
    '</div><div class="side card" id="preview"></div></div>';
  preview();
}
function graph() {
  const positions = new Map(),
    layers = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i],
      deps = s.deps
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    const depth =
      m.mode === "sequential" ? i : Math.max(0, ...deps.map((id) => (positions.get(id)?.depth ?? -1) + 1));
    const row = (layers[depth] ??= []);
    positions.set(s.id, { depth, row, index: row.length, deps });
    row.push(s.id);
  }
  const width = Math.max(2, ...layers.map((l) => l.length)) * 220,
    height = Math.max(300, layers.length * 100 + 32);
  for (const p of positions.values()) {
    p.x = width / 2 + (p.index - (p.row.length - 1) / 2) * 220;
    p.y = (height - (layers.length - 1) * 100) / 2 + p.depth * 100;
  }
  let lines = "",
    nodes = "";
  steps.forEach((s, i) => {
    const { x, y, deps } = positions.get(s.id);
    for (const id of m.mode === "sequential" && i ? [steps[i - 1].id] : deps) {
      const prev = positions.get(id);
      if (prev)
        lines +=
          '<path class="lines" d="M' +
          prev.x +
          " " +
          (prev.y + 30) +
          " C" +
          prev.x +
          " " +
          (prev.y + 55) +
          " " +
          x +
          " " +
          (y - 55) +
          " " +
          x +
          " " +
          (y - 30) +
          '"/>';
    }
    const owner = m.assign === "planned" ? (m.count === "single" ? m.owner : s.owner) : "";
    const text = s.title || "Заполнить этап";
    nodes +=
      '<g class="node" role="button" tabindex="0" data-action="edit" data-key="' +
      s.id +
      '" transform="translate(' +
      x +
      " " +
      y +
      ')"><title>' +
      esc(text) +
      '</title><rect x="-99" y="-30" width="198" height="60" rx="11" fill="#303352" stroke="#62668f"/><text x="-84" y="-6" font-size="12" fill="' +
      ["#bfaeff", "#78cfff", "#ffbf7c", "#6ae1be"][i % 4] +
      '">' +
      s.id +
      esc(owner ? " · " + owner.slice(0, 12) : "") +
      '</text><text x="-84" y="15" font-size="14" fill="white">' +
      esc(text.length > 20 ? text.slice(0, 19) + "…" : text) +
      "</text></g>";
  });
  return (
    '<svg class="graph" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="0 0 ' +
    width +
    " " +
    height +
    '">' +
    lines +
    nodes +
    "</svg>"
  );
}
function preview() {
  const box = $("#preview");
  if (!box) return;
  const config = compose();
  const kind = (m.epic ? "epic-" : "direct-") + m.delivery;
  const warnings = [];
  if (enterprise(m.schema) && !catalog.deliveryKinds.some((k) => /-(commit|mr)$/.test(k)))
    warnings.push("Для Enterprise проект должен разрешать поставку коммитом или через MR.");
  else if (!catalog.deliveryKinds.includes(kind))
    warnings.push("Выберите разрешённую поставку · " + catalog.deliveryKinds.join(", "));
  if (catalog.maxParallel && config.execution.maxParallel > catalog.maxParallel)
    warnings.push("Проект ограничивает число этапов до " + catalog.maxParallel);
  if (!catalog.schemas.includes(m.schema) || !catalog.types.includes(m.type))
    warnings.push("Выберите разрешённую схему и тип задачи.");
  const yaml = Object.entries(config)
    .map(([k, v]) => k + ": " + JSON.stringify(v))
    .join("\n");
  box.innerHTML =
    '<div class="dark"><div class="between"><h2>Предпросмотр</h2><div class="tabs">' +
    button("tab", "Граф", "graph", tab === "graph" ? "active" : "") +
    button("tab", "YAML", "yaml", tab === "yaml" ? "active" : "") +
    '</div></div><div class="canvas">' +
    (tab === "graph" ? graph() : "<pre>schemaVersion: 4\n" + esc(yaml) + "</pre>") +
    '</div></div><div class="summary"><h2>' +
    esc(m.name || "Без названия") +
    "</h2>" +
    [
      ["layers", "Схема", label(m.schema)],
      ["user", "Исполнители", label(m.count)],
      ["edit", "Назначение", label(m.assign)],
      ["fork", "Поставка", label(m.delivery) + " → " + m.target],
    ]
      .map(
        ([i, k, v]) =>
          '<div class="between"><span class="row">' + icon(i, 16) + k + "</span><b>" + esc(v) + "</b></div>",
      )
      .join("") +
    warnings.map((t) => '<div class="good warn">' + esc(t) + "</div>").join("") +
    '<div class="notice">' +
    esc(catalog.registry.action) +
    "</div></div>";
}
function checkWarnings(warnings) {
  const en = sessionStorage.getItem("lang") === "en";
  const labels = en
    ? { reviewPlan:"plan review", reviewStage:"stage reviews", automated:"automated acceptance", manual:"manual acceptance" }
    : { reviewPlan:"ревью плана", reviewStage:"ревью этапов", automated:"автоматическая приёмка", manual:"ручная приёмка" };
  if (!warnings.length) return "";
  return '<div class="good warn">' + (en ? "Missing evidence source" : "Нет источника подтверждения") +
    " · " + warnings.map(({kind}) => esc(labels[kind] ?? kind)).join(", ") + "</div>";
}
function showCatalog() {
  main.innerHTML =
    title("Каталог процессов", catalog.registry.action) +
    '<div class="catalog">' +
    catalog.presets
      .map((p, i) => {
        const c = p.composition;
        return (
          '<div class="card preset"><div class="tile">' +
          icon("layers", 24) +
          "</div><h2>" +
          esc(p.label) +
          "</h2><p>" +
          esc(label(c.type ?? catalog.type ?? "feature")) +
          " · " +
          esc(label(c.execution?.mode ?? "sequential")) +
          '</p><div class="row"><span class="pill">' +
          esc(label(c.schema ?? catalog.schema)) +
          '</span><span class="pill">' +
          esc(label(c.strategy?.delivery ?? catalog.delivery)) +
          "</span></div>" +
          checkWarnings(p.warnings) +
          button("preset", "Применить набор", i, "", "seq") +
          "</div>"
        );
      })
      .join("") +
    "</div>";
}
async function migration() {
  main.innerHTML = title("Помощник миграции", "Чтение проекта без записи…");
  const report = await api("migration");
  if (page !== 2) return;
  main.innerHTML =
    title("Помощник миграции", "Проверка без изменений в проекте.", button("page", "Повторить проверку", 2)) +
    '<div class="card part"><h2>Замечаний · ' +
    report.issues.length +
    "</h2>" +
    report.issues
      .map(
        (i) =>
          '<div class="issue"><small>' +
          esc(i.code) +
          "</small><h3>" +
          esc(i.path) +
          "</h3><p>" +
          esc(i.action) +
          "</p></div>",
      )
      .join("") +
    "</div>";
}
function edit(s) {
  dialog(
    s.id,
    field("title", "Название этапа", s.title) +
      field("deps", "После этапов через запятую", s.deps, null, "ST-01, ST-02") +
      field("files", "Пути через запятую", s.files, null, "src/index.ts") +
      field("size", "Оценка добавленных строк", s.size) +
      field("check", "Приёмочная проверка", s.check) +
      (m.assign === "planned" && m.count === "multiple" ? field("person", "ID исполнителя", s.owner) : ""),
    "stageSave",
    "Сохранить",
  );
  dlg.dataset.stage = s.id;
}
function message(error) {
  const el = document.createElement("p");
  el.className = "error";
  el.role = "alert";
  el.textContent = error.message;
  if (dlg.open) {
    dlg.querySelector(".error")?.remove();
    dlg.append(el);
  } else dialog("Нужно уточнить", "<pre>" + esc(error.message) + "</pre>");
}
async function action(op, key) {
  if (await screens.action(op, key)) return;
  const s = steps.find((x) => x.id === key);
  switch (op) {
    case "close":
      return dlg.close();
    case "page":
      return navigate(Number(key));
    case "lang":
      return render();
    case "schema":
      return configure({ schema: key });
    case "preset": {
      const c = catalog.presets[key].composition;
      if (
        !catalog.schemas.includes(c.schema ?? catalog.schema) ||
        !catalog.types.includes(c.type ?? "feature")
      )
        throw Error("Набор несовместим с разрешёнными схемами или типами.");
      const base = initial(catalog.defaults);
      const merged = structuredClone(catalog.defaults);
      for (const [k, v] of Object.entries(c)) merged[k] = typeof v === "object" ? { ...merged[k], ...v } : v;
      return configure({ ...base, ...initial(merged) });
    }
    case "mode":
      m.mode = key;
      return render();
    case "tab":
      tab = key;
      return preview();
    case "edit":
      return edit(s);
    case "add":
      return edit(
        stage("ST-" + String(serial + 1).padStart(2, "0"), m.mode === "sequential" ? steps.at(-1)?.id : ""),
      );
    case "stageSave": {
      const id = dlg.dataset.stage,
        next = stage(id);
      for (const k of ["title", "deps", "files", "check", "size"]) next[k] = $("#" + k).value.trim();
      const old = steps.find((x) => x.id === id);
      next.owner = $("#person")?.value.trim() || old?.owner || "";
      if (!next.title || !next.check || !/^\d+$/.test(next.size))
        throw Error("Нужны название, оценка и проверка.");
      const deps = next.deps
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (deps.some((d) => d === id || !steps.some((x) => x.id === d)))
        throw Error("Проверьте номера зависимостей.");
      if (old) Object.assign(old, next);
      else {
        steps.push(next);
        serial++;
      }
      dlg.close();
      return render();
    }
    case "remove":
      if (
        steps.length === 1 ||
        steps.some((x) => x.deps.split(",").some((v) => v.trim() === key)) ||
        Object.values(values).some((t) => t.includes(key))
      )
        throw Error("Оставьте хотя бы один этап и исправьте ссылки на удаляемый этап.");
      if (confirm("Удалить " + key + "?")) steps = steps.filter((x) => x !== s);
      return render();
    case "save":
      return dialog(
        "Сохранить набор",
        field("key", "Имя набора", "", null, "team-process"),
        "presetPreview",
        "Просмотреть",
      );
    case "presetPreview": {
      const composition = compose();
      if (composition.actors.assignment === "planned") composition.actors.owners = {};
      draft = { key: $("#key").value, composition };
      const result = await api("previewPreset", draft);
      draft.digest = result.digest;
      return dialog(
        "Новый набор в реестре",
        "<p>Исполнитель · " + esc(result.actor) + "</p><pre>" + esc(JSON.stringify(result.preset, null, 2)) + "</pre>",
        "presetSave",
        "Сохранить",
      );
    }
    case "presetSave":
      draft.operationId ??= crypto.randomUUID();
      await api("savePreset", draft);
      catalog = await api("catalog");
      dlg.close();
      page = 1;
      return render();
    case "preview": {
      draft = input();
      const result = await api("preview", draft);
      draft.digest = result.digest;
      const diff = result.files
        .map(
          (f) =>
            "<h3>" +
            esc(f.path) +
            "</h3><pre>" +
            esc(
              f.before === null
                ? f.after
                : f.after
                    .split("\n")
                    .filter((l) => !f.before.split("\n").includes(l))
                    .map((l) => "+ " + l)
                    .join("\n"),
            ) +
            "</pre>",
        )
        .join("");
      dialog(
        "Изменения в проекте",
        "<p>Исполнитель · " + esc(result.actor) + "</p>" +
          checkWarnings(result.warnings) +
          diff +
          (result.canCreate ? "" : "<p>" + esc(result.message || result.restrictions.join(", ")) + "</p>"),
        result.canCreate ? "create" : null,
        "Создать план",
      );
      return;
    }
    case "create": {
      draft.operationId ??= crypto.randomUUID();
      const result = await api("create", draft);
      dlg.close();
      screens.reset();
      return navigate(4, result.id, true);
    }
  }
}
document.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-action]");
  if (!target || target.disabled) return;
  target.disabled = true;
  try {
    await action(target.dataset.action, target.dataset.key);
  } catch (error) {
    message(error);
  } finally {
    target.disabled = false;
  }
});
document.addEventListener("keydown", (e) => {
  if (e.target.matches("g.node") && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});
main.addEventListener("input", (e) => {
  if (page !== 0) return;
  const { id, value, type, checked } = e.target;
  if (id.startsWith("s-")) values[id.slice(2)] = value;
  else if (id === "type") configure({ type: value }).catch(message);
  else if (id) {
    m[id] = type === "checkbox" ? checked : value;
    if (["count", "assign"].includes(id)) render();
    else preview();
  }
});
const screens = workspace({ main, api, esc, button, title, icon, navigate, dialog, dlg });
window.addEventListener("focus", () => screens.resume());
let route = 0;
async function navigate(next, id = "", refresh = false) {
  const turn = ++route;
  page = next;
  scrollTo(0, 0);
  if (page >= 3) return screens.show(page, id, refresh || next === 3);
  screens.leave();
  screens.navigation(page);
  await screens.showActor();
  if (turn !== route) return;
  if (page === 2) return migration();
  if (!catalog || !m) {
    catalog = await api("catalog");
    $(".repo").textContent = catalog.base + " → " + catalog.target;
    m = {
      name: "",
      slug: "",
      issue: "",
      scope: catalog.scope,
      base: catalog.base,
      owner: "",
      ...initial(catalog.defaults),
    };
    if (turn !== route) return;
  }
  if (page === 0 && !sections.length) return configure({});
  render();
}
try {
  if (hash) {
    const session = await api("session", { key: hash });
    token = session.token;
    if (session.codex === true) sessionStorage.setItem("codex", "true");
    else sessionStorage.removeItem("codex");
    sessionStorage.setItem("session", token);
  }
  if (sessionStorage.getItem("codex") === "true") {
    const { createCodexPanel } = await import("./codex.js");
    screens.enableCodex(createCodexPanel);
  }
  await navigate(3);
} catch (error) {
  message(error);
}
