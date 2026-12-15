function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
function group(className, ...children) {
  const node = element("div", "", className);
  node.append(...children);
  return node;
}
function button(key, label, action, className = "") {
  const node = element("button", label, className);
  node.id = "pl-" + key;
  node.type = "button";
  node.onclick = action;
  return node;
}

const maxBytes = 32768;
const project = ":project"; // Отдельно от буквального ID схемы или типа «project».
const asRule = (value) => (typeof value === "boolean" ? (value ? "required" : "optional") : value);
const strategyKind = (strategy) => strategy && (strategy.epic ? "epic-" : "direct-") + strategy.delivery;
const sameActor = (a, b) => a.actor === b.actor && a.source === b.source;

export function planningForm({ api, t, dialog, desktop, onCreated, onActor, onSent }) {
  let cleanup;
  function dispose() {
    cleanup?.();
  }
  async function open() {
    dispose();
    const opener = document.activeElement;
    const controller = new AbortController();
    const { signal } = controller;
    let version = 0,
      timer,
      tooltip,
      identity,
      checking = 0;
    const current = (n) => !signal.aborted && dialog.open && version === n;
    const title = t("Добавить план", "Add plan");
    const close = () => dialog.close();
    const cross = button("close", "×", close, "close");
    cross.setAttribute("aria-label", t("Закрыть", "Close"));
    const heading = group("between", element("h2", title), cross);
    const status = element("p", t("Чтение настроек…", "Loading settings…"), "pl-status");
    status.setAttribute("role", "status");
    dialog.className = "planning";
    dialog.setAttribute("aria-label", title);
    dialog.replaceChildren(heading, status);
    cleanup = () => {
      controller.abort();
      clearTimeout(timer);
      cleanup = undefined;
      if (dialog.open) close();
      dialog.className = "";
      dialog.removeAttribute("aria-label");
      dialog.replaceChildren();
      opener?.focus();
    };
    dialog.addEventListener(
      "close",
      () => {
        if (!dialog.open) dispose();
      },
      { signal },
    );
    dialog.showModal();
    const readActor = () => api("actorOptions").catch(() => ({ source: "unavailable" }));
    let catalog;
    try {
      [catalog, identity] = await Promise.all([api("catalog"), readActor()]);
    } catch {
      if (current(0))
        status.textContent = t("Не удалось прочитать правила проекта.", "Could not load the project rules.");
      return;
    }
    if (!current(0)) return;
    onActor?.(identity);
    const { profiles, target } = catalog.planning;
    const projectSchema = catalog.defaults.schema ?? catalog.schema;
    const auto = t("Авто", "Auto"),
      byProject = t("По проекту", "Project default");
    const labels = new Map([
      ["required", t("Обязательно", "Required")],
      ["optional", t("По выбору", "Optional")],
      ["sequential", t("Последовательно", "Sequential")],
      ["parallel", t("Параллельно", "Parallel")],
      ["direct-commit", t("Коммит", "Commit")],
      ["direct-mr", "Merge request"],
      ["direct-pr", "Pull request"],
      ["direct-manual", t("Вручную", "Manual")],
      ["epic-commit", t("Эпик · коммит", "Epic · commit")],
      ["epic-mr", t("Эпик · MR", "Epic · MR")],
      ["git", "Git"],
      ["mr", "MR"],
      ["none", t("Без слияния", "No merge")],
      ["feature", t("Новая функция", "Feature")],
      ["bugfix", t("Исправление ошибки", "Bug fix")],
      ["migration", t("Миграция", "Migration")],
      ["research", t("Исследование", "Research")],
      ["refactoring", t("Рефакторинг", "Refactoring")],
    ]);
    const kinds = new Map([
      ["text", t("Вставить текст", "Paste text")],
      ["file", t("Файл Markdown или TXT", "Markdown or TXT file")],
      ["path", t("Путь в проекте", "Project path")],
      ["issue", t("Задача GitLab или GitHub", "GitLab or GitHub issue")],
      ["chat", t("Ссылка на чат", "Chat link")],
      ["plan", t("ID плана", "Plan ID")],
    ]);
    const fields = {},
      rows = {};
    function hideTip() {
      if (tooltip) tooltip.hidden = true;
      tooltip = undefined;
    }
    dialog.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && tooltip) {
          event.preventDefault();
          event.stopPropagation();
          hideTip();
        }
      },
      { signal },
    );
    function help(key, name, hint) {
      const tip = element("div", hint, "pl-tip");
      tip.setAttribute("role", "tooltip");
      tip.id = "pl-tip-" + key;
      tip.hidden = true;
      const show = () => {
        hideTip();
        tooltip = tip;
        tip.hidden = false;
      };
      const trigger = button("help-" + key, "?", show, "pl-help");
      trigger.setAttribute("aria-label", t("Подсказка", "Help") + " · " + name);
      trigger.setAttribute("aria-describedby", tip.id);
      trigger.onfocus = trigger.onmouseenter = show;
      trigger.onmouseleave = () => {
        if (tooltip === tip && document.activeElement !== trigger) hideTip();
      };
      trigger.onblur = () => {
        if (tooltip === tip) hideTip();
      };
      return { trigger, tip };
    }
    function field(key, name, hint, tag = "input") {
      const control = (fields[key] = element(tag));
      control.id = "pl-" + key;
      control.autocomplete = "off";
      control.oninput = () => {
        reset();
        if (
          ["schema", "type", "delivery", "mode", "epic", "merge", "limit", ...rules.map(([key]) => key)].includes(key)
        )
          configure();
      };
      const label = element("label", name);
      label.htmlFor = control.id;
      const { trigger, tip } = help(key, name, hint);
      control.setAttribute("aria-describedby", tip.id);
      return (rows[key] = group("pl-field", group("pl-label", label, trigger), tip, control));
    }
    function choices(key, entries, value) {
      const control = fields[key];
      control.replaceChildren(...entries.map(([id, text]) => Object.assign(element("option", text), { value: id })));
      control.value = value;
    }
    const rules = [
      [
        "plan",
        "review",
        t("Ревью плана", "Plan review"),
        t("Проверка согласованного плана перед работой.", "Review the agreed plan before starting."),
      ],
      [
        "stage",
        "review",
        t("Ревью этапов", "Stage reviews"),
        t("Проверка результатов каждого этапа.", "Review each stage’s results."),
      ],
      [
        "independent",
        "review",
        t("Независимое ревью", "Independent review"),
        t("Результат проверяет другой исполнитель.", "A different executor reviews the result."),
      ],
      [
        "automated",
        "acceptance",
        t("Автоматическая приёмка", "Automated acceptance"),
        t("Подтверждение автоматическими проверками.", "Confirm the outcome with automated checks."),
      ],
      [
        "manual",
        "acceptance",
        t("Ручная приёмка", "Manual acceptance"),
        t("Человек подтверждает результат.", "A person confirms the outcome."),
      ],
    ];
    const optional = t("Необязательно", "Optional");
    const grid = group(
      "pl-grid",
      field(
        "name",
        t("Название плана", "Plan name"),
        t(
          "Codex предложит название и короткое имя файла. Введённое название сохранится.",
          "Codex suggests a title and slug. A supplied title is binding.",
        ),
      ),
      field(
        "issue",
        t("Задача", "Issue"),
        t(
          "ID или связь с задачей. Если ID обязателен, Codex уточнит его в чате.",
          "Issue ID or reference. Codex will ask in chat if an ID is required.",
        ),
      ),
      field(
        "type",
        t("Тип задачи", "Task type"),
        t(
          "Тип уточняет разделы плана. Авто оставляет выбор Codex в пределах схемы.",
          "The type refines plan sections. Auto lets Codex choose within the schema.",
        ),
        "select",
      ),
      field(
        "delivery",
        t("Способ поставки", "Delivery"),
        t(
          "По проекту закрепляет всю стратегию. Авто позволяет Codex предложить разрешённый вариант.",
          "Project default fixes the whole strategy. Auto lets Codex suggest an allowed option.",
        ),
        "select",
      ),
      field(
        "schema",
        t("Схема плана", "Plan schema"),
        t(
          "Определяет разделы и правила. Авто разрешает Codex выбрать схему из каталога.",
          "Sets sections and rules. Auto lets Codex choose a catalog schema.",
        ),
        "select",
      ),
      field(
        "mode",
        t("Организация работы", "Execution"),
        t(
          "Порядок этапов. При авто его предложит Codex. Для обсуждения всегда открывается один чат.",
          "Auto lets Codex suggest stage order. Discussion always uses one chat.",
        ),
        "select",
      ),
      field(
        "epic",
        t("Ветка эпика", "Epic branch"),
        t(
          "Промежуточная ветка для этапов. Если пусто, её предложит Codex.",
          "Intermediate branch for stages. Leave blank for Codex to suggest one.",
        ),
      ),
      field(
        "merge",
        t("Объединение эпика", "Epic merge"),
        t(
          "Как объединить эпик с целью. Авто оставляет только разрешённые варианты.",
          "How to merge into the target. Auto allows only permitted options.",
        ),
        "select",
      ),
      field(
        "target",
        t("Целевая ветка", "Target branch"),
        t("Закреплена в настройках проекта для всех поставок.", "Project settings fix this branch for every delivery."),
      ),
      field(
        "limit",
        t("Лимит параллельных этапов", "Parallel stage limit"),
        t(
          "Максимум одновременно выполняемых этапов. Пустое поле оставляет выбор Codex.",
          "Maximum concurrent stages. Leave blank for Codex to choose.",
        ),
      ),
    );
    fields.name.placeholder = fields.issue.placeholder = optional;
    fields.target.value = target;
    fields.target.readOnly = true;
    fields.limit.type = "number";
    fields.limit.min = 1;
    const sections = element("small");
    const checks = element("details");
    const projectRules = t(
      " По проекту закрепляет текущее значение. Обязательное правило нельзя ослабить.",
      " Project default fixes the current value. Required rules cannot be relaxed.",
    );
    checks.append(
      element("summary", t("Ревью и приёмка", "Review and acceptance")),
      group("pl-grid", ...rules.map(([key, , name, hint]) => field(key, name, hint + projectRules, "select"))),
    );
    const warnings = element("details", "", "pl-warnings");
    warnings.append(
      element("summary", t("В наборах не хватает источников подтверждения", "Presets missing evidence sources")),
    );
    const warningLabels = new Map(
      rules.map(([key, , name]) => [key === "stage" ? "reviewStage" : key === "plan" ? "reviewPlan" : key, name]),
    );
    warnings.hidden = true;
    for (const preset of catalog.presets)
      if (preset.warnings?.length) {
        warnings.hidden = false;
        warnings.append(
          element(
            "p",
            preset.label + " · " + preset.warnings.map((w) => warningLabels.get(w.kind) ?? w.kind).join(", "),
          ),
        );
      }
    const problem = element("div", "", "error");
    const description = field(
      "description",
      t("Описание задачи", "Task description"),
      t(
        "Укажите результат и ограничения или добавьте хотя бы один материал.",
        "Describe the outcome and constraints or add at least one source.",
      ),
      "textarea",
    );
    fields.description.placeholder = t("Какой результат нужен и для кого?", "What outcome do you need, and for whom?");
    const source = field(
      "kind",
      t("Материалы", "Materials"),
      t(
        "До 10 источников. Весь промпт до 32 КиБ. Удалите секреты и проверьте текст перед отправкой.",
        "Up to 10 sources and 32 KiB for the whole prompt. Remove secrets and check the text before sending.",
      ),
      "select",
    );
    const file = field(
      "file",
      t("Локальный файл", "Local file"),
      t(
        "Только UTF-8. В поручение попадёт содержимое без имени файла.",
        "UTF-8 only. Only the contents are included, without the file name.",
      ),
    );
    fields.file.type = "file";
    fields.file.accept = ".txt,.md,.markdown";
    const material = field(
      "material",
      t("Источник", "Source"),
      t(
        "Путь от корня проекта, полный ID плана, текст или HTTPS без параметров. Доступ по ссылке может отсутствовать.",
        "Use a project-relative path, full plan ID, text or HTTPS link without parameters. Access to links may be limited.",
      ),
      "textarea",
    );
    const add = button("add", t("＋ Добавить", "＋ Add"), addMaterial);
    const sources = element("div", "", "pl-sources");
    const materials = [];
    choices("kind", [...kinds], "text");
    const unfinished = t("Добавьте источник или очистите его поле.", "Add the source or clear its field.");
    let previousKind;
    function selectKind() {
      const kind = fields.kind.value;
      if (kind === "file" && fields.material.value.trim()) {
        fields.kind.value = previousKind;
        fail(unfinished);
        fields.material.focus();
        return;
      }
      previousKind = kind;
      file.hidden = kind !== "file";
      material.hidden = add.hidden = !file.hidden;
      fields.material.placeholder =
        {
          path: "docs/plan.md",
          issue: "https://github.com/org/repo/issues/1",
          chat: "https://chatgpt.com/c/…",
          plan: "PLAN-20261215-TIMER",
        }[kind] ?? t("Вставьте текст", "Paste text");
    }
    fields.kind.oninput = () => {
      reset();
      selectKind();
    };
    selectKind();
    const actor = element("span");
    const actorHelp = help(
      "actor",
      t("Исполнитель", "Executor"),
      t(
        "ID из шапки используется для координации. Владельцы этапов не назначаются.",
        "The header ID coordinates work. Stage owners are not assigned.",
      ),
    );
    function showActor() {
      const source = {
        worktree: t("ID рабочей копии", "Worktree ID"),
        selected: t("Выбор для рабочей копии", "Worktree selection"),
        explicit: t("Выбор для сеанса", "Session selection"),
        local: t("Локальный ID", "Local ID"),
      }[identity.source];
      actor.textContent = identity.actor
        ? identity.actor + " · " + source
        : t("Исполнитель недоступен", "Executor unavailable");
    }
    showActor();
    const local = t(
      "Доступен текст для копирования без команды создания.",
      "You can copy a prompt without a creation command.",
    );
    const state = catalog.registry.state;
    const notice = element("div", "", "pl-notice");
    const disconnected = ["legacy", "local-v2"].includes(state)
      ? t("Старая установка не поддерживает создание v4.", "This older installation cannot create v4 plans.")
      : t("Нет подтверждения подключения реестра v3.", "Registry v3 connection is unconfirmed.");
    if (state !== "connected") notice.textContent = disconnected + " " + local;
    else if (!desktop)
      notice.textContent = t("Сеанс запущен без --codex.", "Session started without --codex.") + " " + local;
    else if (!identity.actor)
      notice.textContent = t("Проверьте исполнителя в шапке.", "Check the header ID.") + " " + local;
    const bound = !notice.textContent;
    const generate = button("preview", t("Сформировать промпт", "Generate prompt"), () => generatePrompt(bound));
    const copyOnly = button("local", t("Текст без команды", "Text without command"), () => generatePrompt(false));
    copyOnly.hidden = !bound;
    const cancel = button("cancel", t("Отмена", "Cancel"), close);
    const copy = button("copy", t("Копировать", "Copy"), copyPrompt);
    const text = element("pre");
    const context = element("div", "", "pl-context");
    const output = group(
      "pl-preview",
      group("between", element("strong", t("Точный текст поручения", "Exact prompt")), copy),
      text,
      context,
    );
    const consent = (fields.consent = element("input"));
    consent.type = "checkbox";
    consent.id = "pl-consent";
    const consentLabel = element("label", "", "row");
    const permission = t(
      "Разрешаю отправку с текущими правами Codex Desktop",
      "Allow sending with current Codex Desktop permissions",
    );
    consentLabel.append(consent, permission);
    const warning = t(
      "Даже при обсуждении возможен полный доступ к файлам вне проекта и сети.",
      "Even during discussion, Codex may have full access to the network and files outside the project.",
    );
    const permissionHelp = help(
      "consent",
      permission,
      t(
        "Разрешение действует один раз. После изменения текста нужен новый просмотр.",
        "Valid once. Changes require a new preview.",
      ),
    );
    const permissions = group(
      "cx-permissions",
      element("div", warning),
      group("pl-label", consentLabel, permissionHelp.trigger),
      permissionHelp.tip,
    );
    const send = button("send", t("Создать через Codex", "Create via Codex"), submit, "primary");
    const reconcile = button("reconcile", t("Сверить отправку", "Check delivery"), () => delivery(false));
    const editor = group(
      "pl-editor",
      grid,
      sections,
      checks,
      warnings,
      problem,
      description,
      group("pl-materials", source, file, material, add),
      sources,
      group("row", generate, copyOnly),
    );
    dialog.replaceChildren(
      heading,
      group("pl-label", actor, actorHelp.trigger),
      actorHelp.tip,
      notice,
      editor,
      output,
      permissions,
      status,
      group("row modal-actions", cancel, reconcile, send),
    );
    reconcile.hidden = true;
    send.hidden = !bound;
    let preview, expires, submitted;
    const changed = t("Исполнитель изменился. Сформируйте промпт заново.", "Executor changed. Generate a new prompt.");
    const stale = t("Просмотр устарел. Сформируйте промпт заново.", "Preview expired. Generate a new prompt.");
    const tooLarge = t(
      "Сократите текст или укажите путь. Предел промпта — 32 КиБ.",
      "Shorten the text or use a path. Prompt limit is 32 KiB.",
    );
    const errors = {
      INVALID_BRIEF: t("Опишите задачу или добавьте материал.", "Describe your task or add a source."),
      INVALID_MATERIALS: t(
        "Проверьте материал, путь в проекте, HTTPS без параметров или полный ID плана.",
        "Check your source, project path, HTTPS URL without parameters or full plan ID.",
      ),
      SENSITIVE_CONTEXT: t("Удалите секреты и абсолютные пути.", "Remove secrets and absolute paths."),
      INVALID_CONSTRAINTS: t(
        "Проверьте совместимость схемы, типа, ветки и правил.",
        "Check the schema, type, branch and rules for compatibility.",
      ),
      PROMPT_TOO_LARGE: tooLarge,
      ACTOR_CHANGED: changed,
      PLANNING_OWNER_CHANGED: changed,
      STALE_PREVIEW: stale,
      HEAD_REQUIRED: t("Нужна именованная ветка с HEAD.", "A named branch with HEAD is required."),
      CONFLICT: t("Проверьте предыдущее поручение в Desktop.", "Check the previous request in Desktop."),
    };
    function reset(message = "") {
      version++;
      preview = undefined;
      clearTimeout(timer);
      text.textContent = context.textContent = "";
      consent.checked = false;
      output.hidden = permissions.hidden = send.disabled = true;
      status.textContent = message;
      status.className = "pl-status" + (message ? " error" : "");
      generate.disabled = copyOnly.disabled = false;
    }
    function feedback(message) {
      status.textContent = message;
      status.scrollIntoView?.({ block: "nearest" });
    }
    function fail(message) {
      reset(message);
      feedback(message);
    }
    function reason(code) {
      return Object.hasOwn(errors, code)
        ? errors[code]
        : t("Проверьте правила проекта и доступ к Codex.", "Check project rules and Codex availability.");
    }

    // Сохраняем несовместимый выбор до явного исправления.
    let sectionRequest = 0,
      sectionScope;
    async function showSections(schema, type) {
      const scope = JSON.stringify([schema, type]);
      if (scope === sectionScope) return;
      sectionScope = scope;
      const n = ++sectionRequest;
      sections.textContent = "";
      if (!schema || !type) return;
      try {
        const list = await api("sections", { schema, type });
        if (!signal.aborted && sectionRequest === n)
          sections.textContent = list
            .filter((s) => s.required)
            .map((s) => t(s.ru, s.en) ?? s.id)
            .join(" · ");
      } catch {
        if (!signal.aborted && sectionRequest === n)
          sections.textContent = t("Не удалось прочитать разделы.", "Could not load sections.");
      }
    }
    const value = (key) => fields[key].value;
    const resolve = (key, def) => (value(key) === project ? def : value(key));
    const preferred = new Set(["delivery", ...rules.map(([key]) => key)]);
    const fixed = new Map();
    function configure() {
      let invalid = false;
      function options(key, ids, def, lock) {
        const entries = [["", auto]];
        if (def !== undefined) entries.push([project, byProject + " · " + (labels.get(def) ?? def)]);
        for (const id of ids) entries.push([id, labels.get(id) ?? id]);
        let selected = fixed.get(key) ?? value(key);
        if (preferred.has(key) && def !== undefined) selected = project;
        if (selected === project && def === undefined) selected = "";
        const incompatible =
          !entries.some(([id]) => id === selected) ||
          (lock !== undefined && selected && selected !== project && selected !== lock);
        if (incompatible) {
          invalid = true;
          if (!ids.includes(selected)) entries.push([selected, "⚠ " + (labels.get(selected) ?? selected)]);
        }
        fields[key].setAttribute("aria-invalid", String(!!incompatible));
        fields[key].disabled = lock !== undefined && !incompatible;
        if (fields[key].disabled) {
          fixed.set(key, selected);
          selected = lock;
        } else fixed.delete(key);
        choices(key, entries, selected);
      }
      options("schema", Object.keys(profiles), Object.hasOwn(profiles, projectSchema) ? projectSchema : undefined);
      const schema = resolve("schema", projectSchema);
      const active = schema ? [profiles[schema]] : Object.values(profiles);
      const defaults =
        (Object.hasOwn(profiles, schema || projectSchema) && profiles[schema || projectSchema].defaults) || {};
      const allowed = (get) => [...new Set(active.flatMap(get))];
      const types = allowed((p) => p.types),
        modes = allowed((p) => p.executionModes),
        deliveries = allowed((p) => p.deliveryKinds);
      options("type", types, defaults.type);
      options("mode", modes, defaults.execution?.mode);
      options("delivery", deliveries, strategyKind(defaults.strategy));
      const kind = resolve("delivery", strategyKind(defaults.strategy));
      const epic = kind?.startsWith("epic-");
      const merges = allowed((p) => p.epicMergeByKind[kind] ?? []);
      const mode = resolve("mode", defaults.execution?.mode);
      const max = Math.max(...active.map((p) => p.maxParallel ?? Infinity));
      fields.limit.placeholder =
        value("mode") === project && defaults.execution?.maxParallel
          ? byProject + " · " + defaults.execution.maxParallel
          : Number.isFinite(max)
            ? t("До ", "Up to ") + max
            : auto;
      fields.limit.max = Number.isFinite(max) ? max : "";
      const badLimit =
        fields.limit.validity?.badInput ||
        (value("limit") &&
          (!Number.isSafeInteger(+value("limit")) ||
            +value("limit") < 1 ||
            +value("limit") > max ||
            ((mode === "sequential" || !modes.includes("parallel")) && +value("limit") > 1)));
      rows.limit.hidden = !value("limit") && !badLimit && (mode === "sequential" || !modes.includes("parallel"));
      fields.limit.setAttribute("aria-invalid", String(!!badLimit));
      const pinned = value("delivery") === project;
      if (epic || value("merge")) options("merge", merges, defaults.strategy?.epicMerge);
      const stray = !epic && (value("epic") || value("merge"));
      rows.merge.hidden = rows.epic.hidden = !epic && !stray;
      fields.epic.placeholder = pinned && epic ? defaults.strategy.epic : auto;
      fields.epic.readOnly = pinned && !value("epic");
      fields.merge.disabled = pinned && !value("merge");
      if (pinned && epic && !value("merge"))
        choices("merge", [["", byProject + " · " + labels.get(defaults.strategy.epicMerge)]], "");
      const mismatch = stray || (pinned && (value("merge") || value("epic")));
      for (const [key, group] of rules) {
        const locks = allowed((p) => [asRule(p.required[group]?.[key])]);
        options(
          key,
          ["required", "optional"],
          asRule(defaults[group]?.[key]),
          locks.length === 1 ? locks[0] : undefined,
        );
      }
      preferred.clear();
      if (invalid) checks.open = true;
      problem.textContent =
        !deliveries.length || (epic && !merges.length)
          ? t("Нет допустимого способа поставки или объединения.", "No permitted delivery or merge method.")
          : !types.length || !modes.length
            ? t("Нет совместимых типов или режимов работы.", "No compatible task types or execution modes.")
            : mismatch
              ? t(
                  "Очистите настройки эпика или выберите его способ поставки.",
                  "Clear epic settings or choose an epic delivery.",
                )
              : invalid || badLimit
                ? errors.INVALID_CONSTRAINTS
                : "";
      showSections(schema, resolve("type", defaults.type) || (schema && profiles[schema].types[0]));
    }
    function constraints() {
      const result = { version: 1 };
      for (const key of ["name", "issue"]) if (value(key).trim()) result[key] = value(key);
      for (const key of ["schema", "type"])
        if (value(key)) result[key] = value(key) === project ? { mode: "project" } : value(key);
      if (value("delivery") === project) result.strategy = "project";
      else if (value("delivery")) {
        result.strategy = { kind: value("delivery") };
        if (value("epic")) result.strategy.epic = value("epic");
        if (value("merge")) result.strategy.epicMerge = resolve("merge", "project");
      }
      if (value("mode") === project && !value("limit")) result.execution = "project";
      else if (value("mode") || value("limit")) {
        result.execution = {};
        if (value("mode")) result.execution.mode = resolve("mode", "project");
        if (value("limit")) result.execution.maxParallel = Number(value("limit"));
      }
      for (const [key, group] of rules) if (value(key)) (result[group] ??= {})[key] = resolve(key, "project");
      return result;
    }
    function listMaterials() {
      sources.replaceChildren(
        ...materials.map(({ kind, value, name }, i) => {
          const remove = button("remove-" + i, "×", () => {
            reset();
            materials.splice(i, 1);
            listMaterials();
          });
          remove.setAttribute("aria-label", t("Удалить материал ", "Remove source ") + (i + 1));
          const source = group(
            "pl-source",
            group("between", element("strong", kinds.get(kind) + (name ? " · " + name : "")), remove),
            element("div", value ?? t("Чтение…", "Reading…")),
          );
          if (kind === "path" || kind === "plan")
            source.append(element("small", t("Codex прочитает в проекте", "Codex will read this in the project")));
          if (kind === "chat" || kind === "issue")
            source.append(element("small", t("Доступ по ссылке не проверен.", "Link access is unverified.")));
          return source;
        }),
      );
    }
    const full = t("Допустимо до 10 источников.", "Use at most 10 sources.");
    function addMaterial() {
      reset();
      if (materials.length >= 10) return fail(full);
      if (!value("material").trim()) return fail(errors.INVALID_MATERIALS);
      materials.push({ kind: value("kind"), value: value("material") });
      fields.material.value = "";
      listMaterials();
    }
    fields.file.onchange = async () => {
      const file = fields.file.files[0];
      fields.file.value = "";
      reset();
      if (!file) return;
      if (materials.length >= 10) return fail(full);
      if (file.size > maxBytes) return fail(tooLarge);
      const invalid = t(
        "Нужен непустой файл Markdown или TXT в UTF-8.",
        "Choose a non-empty UTF-8 Markdown or TXT file.",
      );
      if (!/\.(md|markdown|txt)$/i.test(file.name)) return fail(invalid);
      const item = { kind: "file", name: file.name };
      materials.push(item);
      listMaterials();
      try {
        const data = await file.arrayBuffer();
        if (signal.aborted || !materials.includes(item)) return;
        item.value = new TextDecoder("utf-8", { fatal: true }).decode(data);
        if (!item.value.trim()) throw Error();
        reset();
      } catch {
        if (signal.aborted || !materials.includes(item)) return;
        materials.splice(materials.indexOf(item), 1);
        fail(invalid);
      }
      listMaterials();
    };

    async function checkActor(force = false) {
      const request = ++checking;
      const next = await readActor();
      if (signal.aborted || checking !== request || submitted) return false;
      if (force || !sameActor(identity, next)) {
        identity = next;
        onActor?.(next);
        showActor();
        fail(changed);
        return false;
      }
      return true;
    }
    window.addEventListener(
      "focus",
      () => {
        if (bound && !submitted) checkActor();
      },
      { signal },
    );
    async function generatePrompt(connected) {
      if (submitted) return;
      reset();
      if (problem.textContent) return fail(problem.textContent);
      if (materials.some((item) => item.value === undefined))
        return fail(t("Дождитесь чтения файла.", "Wait for the file to load."));
      if (value("material").trim()) return fail(unfinished);
      if (!value("description").trim() && !materials.length) return fail(errors.INVALID_BRIEF);
      const n = version;
      generate.disabled = copyOnly.disabled = true;
      status.textContent = t("Проверка…", "Checking…");
      const brief = {
        language: t("ru", "en"),
        description: value("description"),
        constraints: constraints(),
        materials: materials.map(({ kind, value }) => ({ kind, value })),
      };
      const deadline = Date.now() + 300000;
      try {
        const result = await api(connected ? "planningPreview" : "planningText", brief);
        if (!current(n)) return;
        if (connected && result.status !== "READY") {
          const code = result.reasons?.[0];
          if (code === "ACTOR_CHANGED") return checkActor(true);
          // Только planningPreview проверяет доступность создания в текущем профиле Desktop.
          if (result.status === "BLOCKED" && code === "PLANNING_UNAVAILABLE") {
            notice.textContent =
              t("Создание планов через Desktop недоступно.", "Planning via Desktop is unavailable.") + " " + local;
            return generatePrompt(false);
          }
          if (!Object.hasOwn(errors, code))
            notice.textContent = t("Отправка недоступна.", "Sending unavailable.") + " " + local;
          return fail(reason(code));
        }
        const data = connected ? result.value : result;
        if (connected) {
          if (data.actor !== identity.actor || data.actorSource !== identity.source) return checkActor(true);
          if (Date.now() >= deadline) return fail(stale);
          expires = deadline;
          timer = setTimeout(() => {
            if (current(n)) fail(stale);
          }, expires - Date.now());
          preview = data;
          context.textContent = [
            catalog.project || catalog.scope,
            data.branch,
            "HEAD " + data.head,
            data.actor,
            t("Новый чат", "New chat"),
          ].join(" · ");
        } else context.textContent = local;
        text.textContent = data.text;
        permissions.hidden = send.hidden = !connected;
        output.hidden = generate.disabled = copyOnly.disabled = false;
        status.textContent = "";
        output.scrollIntoView?.({ block: "start" });
      } catch (error) {
        if (current(n)) fail(reason(error.code));
      }
    }
    async function copyPrompt() {
      const n = version;
      try {
        await navigator.clipboard.writeText(text.textContent);
        if (current(n)) feedback(t("Текст скопирован.", "Prompt copied."));
      } catch {
        if (current(n))
          fail(t("Не удалось скопировать. Проверьте доступ к буферу обмена.", "Copy failed. Check clipboard access."));
      }
    }
    consent.onchange = () => {
      if (preview && Date.now() >= expires) return fail(stale);
      send.disabled = !consent.checked || !preview || !!submitted;
    };
    async function submit() {
      if (!preview || !consent.checked || submitted || send.disabled) return;
      const n = version;
      send.disabled = true;
      if (!(await checkActor()) || !current(n) || !consent.checked || submitted) return;
      if (Date.now() >= expires) return fail(stale);
      const { requestId, digest } = preview;
      submitted = { requestId, digest, acceptDesktopPermissions: true };
      reset();
      editor.hidden = send.hidden = true;
      cancel.textContent = t("Закрыть", "Close");
      onSent?.();
      await delivery(true);
    }
    async function delivery(first) {
      const n = version;
      const { requestId } = submitted;
      reconcile.disabled = true;
      status.textContent = (first ? t("Отправка…", "Sending…") : t("Сверка…", "Checking…")) + " " + requestId;
      let result;
      try {
        result = await api(first ? "planningSend" : "planningReconcile", first ? submitted : { requestId });
      } catch {
        result = { status: "UNKNOWN" };
      }
      if (!current(n)) return;
      const data = result.status === "READY" && result.value;
      const code = result.status === "BLOCKED" && result.reasons?.[0];
      const cancelled = data?.phase === "cancelled" || code === "CANCELLED";
      if ((first && result.status === "BLOCKED") || code === "NOT_SENT" || cancelled) {
        submitted = undefined;
        reconcile.hidden = true;
        editor.hidden = send.hidden = false;
        cancel.textContent = t("Отмена", "Cancel");
        if (cancelled || code === "NOT_SENT") {
          reset();
          const outcome = cancelled
            ? t("Поручение отменено.", "Request cancelled.")
            : t("Поручение не отправлено.", "Request was not sent.");
          feedback(
            outcome + " " + t("Можно сформировать новый промпт.", "You can generate a new prompt.") + " · " + requestId,
          );
          return;
        }
        if (["ACTOR_CHANGED", "PLANNING_OWNER_CHANGED"].includes(code)) return checkActor(true);
        return fail(reason(code));
      }
      const delivered = ["queued", "matched", "previewed", "writing", "created", "linked"].includes(data?.phase);
      if (data?.requestId) submitted = { requestId: data.requestId };
      reconcile.disabled = false;
      reconcile.hidden = data?.linked === true;
      feedback(
        (data?.plan
          ? (data.catalogMatch
              ? t("Найдено совпадение в каталоге. Повторно не отправлено. План ", "Catalog match. No new request sent. Plan ")
              : t("Создан план ", "Plan created ")) +
            data.plan +
            (data.linked ? "" : t(" · Привязка чата не подтверждена", " · Chat link unconfirmed"))
          : delivered
            ? t("Поручение передано. Продолжите в новом чате Desktop.", "Sent. Continue in the new Desktop chat.")
            : t(
                "Доставка не подтверждена. Сверьте поручение перед дальнейшими действиями.",
                "Delivery unconfirmed. Check the request before continuing.",
              )) +
          " · " +
          submitted.requestId,
      );
      if (data?.plan) await onCreated?.(data.plan);
    }
    reset();
    configure();
    fields.name.focus();
    dialog.scrollTop = 0;
  }
  return { open, dispose };
}
