const messages = {
  INPUT_CHANGED: ["Условия допуска изменились. Повторите проверку.", "Eligibility changed. Check again."],
  NOT_ENROLLED: [
    "Реестр не подключён. Доступен локальный просмотр.",
    "No registry connected. Local view only.",
  ],
  NO_ACTIVE_BASIS: [
    "Основа не опубликована. Обратитесь к координатору.",
    "Ask the coordinator to publish the plan basis.",
  ],
  STALE_BASIS: [
    "Основа устарела. Сверьте редакцию с координатором.",
    "Outdated basis. Check the revision with the coordinator.",
  ],
  OCCUPIED: ["Этап уже занят", "Already assigned"],
  ORDER: ["Сначала завершите предыдущий этап", "Complete the preceding stage first"],
  DEPENDENCY_OPEN: ["Сначала завершите зависимости", "Complete dependencies first"],
  DEPENDENCY_UNVERIFIED: ["Поставка зависимостей не подтверждена", "Dependency delivery is unverified"],
  PLAN_APPROVAL_UNKNOWN: [
    "Согласование не подтверждено. Для записи выберите разрешённую схему семейства enterprise.",
    "Approval is unverified. Choose an allowed enterprise schema to write.",
  ],
  PLAN_INACTIVE: ["План не активен", "Plan is inactive"],
  STAGE_CLOSED: ["Статус этапа исключает начало работы", "Stage status prevents starting"],
  AUTHORITY_REQUIRED: [
    "Нужна проверка личности через доверенный источник",
    "Identity verification requires a trusted provider",
  ],
  ACTOR_UNKNOWN: ["Проверьте ID исполнителя", "Check the executor ID"],
  ACTOR_CATEGORY: ["Правила плана не допускают этого исполнителя", "Plan rules exclude this executor"],
  DENIED: ["Недостаточно прав. Обратитесь к координатору.", "Access denied. Contact the coordinator."],
  SINGLE_ACTOR: ["План выполняет другой исполнитель", "Another executor is working on this plan"],
  PLANNED_OWNER: ["По плану назначен другой исполнитель", "Reserved for another executor"],
  COORDINATOR_REQUIRED: ["Назначает координатор", "Only the coordinator can assign this stage"],
  LIMIT: ["Достигнут лимит параллельной работы", "Parallel work limit reached"],
  FILE_CONFLICT: ["Файлы заняты другим этапом", "Files reserved by another stage"],
  INVALID_PLAN: ["Проверьте документ плана", "Check the plan document"],
  STALE_SNAPSHOT: ["Данные изменились. Обновите список.", "Data changed. Refresh the list."],
};
const acceptanceMessages = {
  ACCEPTANCE_UNAVAILABLE: ["Не удалось проверить приёмку.", "Could not check acceptance."],
  ACTIVE_ASSIGNMENTS: ["Освободите действующие назначения.", "Release active assignments."],
  AUTHORITY_REQUIRED: [
    "Нужно подтверждение через доверенный источник.",
    "Approval requires a trusted provider.",
  ],
  AUTHORITY_UNAVAILABLE: ["Источник подтверждения недоступен.", "The approval provider is unavailable."],
  BASIS_REQUIRED: ["Опубликуйте основу текущей редакции плана.", "Publish the basis for this plan revision."],
  DELIVERY_BLOCKED: ["В поставке есть ошибки.", "Delivery has errors."],
  DELIVERY_UNKNOWN: ["Подтвердите поставку этапов.", "Verify stage delivery."],
  EPIC_BLOCKED: ["Итоговое слияние заблокировано.", "The final merge is blocked."],
  EPIC_UNKNOWN: ["Подтвердите итоговое слияние.", "Verify the final merge."],
  FINAL_VALIDATION: ["Устраните замечания итоговой проверки.", "Resolve the final validation issues."],
  INCOMPLETE_CATALOG: ["Восстановите читаемость документов планов.", "Restore access to the plan documents."],
  INPUT_CHANGED: ["Редакция изменилась. Обновите карточку.", "The revision changed. Refresh the plan."],
  INVALID_STATUS: ["Проверьте статусы плана и его этапов.", "Check the plan and stage statuses."],
  MISSING_SECTION: ["Заполните обязательные разделы плана.", "Fill in the required plan sections."],
  NO_STAGES: ["Добавьте рабочий этап.", "Add a work stage."],
  STALE_SNAPSHOT: ["Реестр изменился. Обновите карточку.", "The registry changed. Refresh the plan."],
  UNASSIGNED_CHECK: ["Свяжите проверки с этапами.", "Link checks to stages."],
};
export function workspace({ main, api, esc, button, title, icon, navigate, dialog, dlg }) {
  let en = sessionStorage.getItem("lang") === "en";
  const t = (ru, eng) => (en ? eng : ru);
  const reason = (code) =>
    Object.hasOwn(messages, code)
      ? t(...messages[code])
      : t("Не удалось подтвердить допуск", "Could not verify access") + " · " + code;
  const notice = (text) => (text ? '<p role="status" class="notice">' + esc(text) + "</p>" : "");
  const registry = (code) =>
    !code
      ? ""
      : notice(
          code === "NOT_ENROLLED"
            ? reason(code)
            : code === "STALE_SNAPSHOT"
              ? t(
                  "Реестр изменился. Назначения нужно перечитать.",
                  "The registry changed. Refresh assignments.",
                )
              : t(
                  "Реестр недоступен. Назначения не подтверждены.",
                  "Registry unavailable. Assignments unverified.",
                ) +
                " · " +
                code,
        );
  const retry = () => button("reload", t("Обновить", "Refresh"));
  const create = () => button("page", t("Создать план", "New plan"), 0, "primary", "plus");
  const empty = () => '<p class="ws-empty">' + t("Нет результатов", "No results") + "</p>";
  const groups = () => [
    ["active", t("В работе", "In progress"), "layers"],
    ["overdue", t("Пересмотр просрочен", "Overdue reviews"), "eye"],
    ["blocked", t("С блокировками", "Blocked plans"), "shield"],
    ["waiting", t("Ожидают приёмки", "Awaiting acceptance"), "check"],
  ];
  const matches = (p, key) =>
    !key ||
    { active: p.status === "active", overdue: p.review?.overdue, blocked: p.blocked, waiting: p.waiting }[
      key
    ];
  const status = (key) =>
    ({
      active: t("В работе", "Active"),
      verifying: t("На проверке", "Verifying"),
      blocked: t("Заблокирован", "Blocked"),
      cancelled: t("Отменён", "Cancelled"),
      completed: t("Завершён", "Completed"),
      READY: t("Готово", "Ready"),
      UNKNOWN: t("Нет подтверждения", "Unknown"),
      BLOCKED: t("Заблокировано", "Blocked"),
    })[key] ?? key;
  let codex,
    intent,
    origin,
    data,
    actor = "",
    identity,
    saving,
    report,
    selected = "",
    offset = 0,
    filters = {},
    current,
    serial = 0;
  function navigation(page) {
    actorHeader();
    document.documentElement.lang = en ? "en" : "ru";
    document.querySelector(".project .pill").textContent = t("Локально", "Local") + " · 0.12.1";
    document.querySelector("nav").innerHTML = [
      [3, t("Обзор", "Overview"), "layers"],
      [4, t("Планы", "Plans"), "file"],
      [5, t("Моя работа", "My work"), "user"],
      [0, t("Конструктор", "Builder"), "edit"],
      [1, t("Каталог", "Catalog"), "grid"],
      [2, t("Миграция", "Migration"), "move"],
    ]
      .map(([i, name, path]) => button("page", name, i, i === page ? "on" : "", path))
      .join("");
    document.querySelector(".language").textContent = en ? "RU" : "EN";
  }
  function list(plans) {
    return (
      plans
        .map(
          (
            p,
          ) => `${codex ? '<div class="cx-row">' : ""}<button class="plan-row" data-action="detail" data-key="${esc(p.id)}" ${!p.id ? "disabled" : ""}>
    <span><strong>${esc(p.title)}</strong><small>${esc(p.id ?? "—")} · ${esc(p.scope)}</small></span>
    <span>${esc(p.schema ?? "—")} · ${esc(p.type ?? "—")}</span>
    <span class="${p.review?.overdue ? "late" : ""}">${esc(p.review?.date ?? "—")}</span>
    <span class="pill">${esc(p.invalid ? t("Ошибка данных", "Invalid data") : status(p.status))}</span>
    ${icon("seq")}</button>${codex ? codex.row(p, undefined, undefined, actor) + "</div>" : ""}`,
        )
        .join("") || empty()
    );
  }
  function watchRows() {
    if (!codex) return;
    const rows = [...main.querySelectorAll('[data-action="cx-row"]')];
    const plans = new Map(data.plans.map((p) => [p.id, p]));
    codex.watchRows(
      rows.map((row) => row.dataset.key.split("/")[0]),
      actor,
      () => {
        for (const row of rows) {
          const [id, stage] = row.dataset.key.split("/");
          const allowed =
            stage && report
              ? [...report.assigned, ...report.available, ...report.legacy].some(
                  (r) => r.plan === id && r.stage === stage && !r.stale,
                )
              : undefined;
          const template = document.createElement("template");
          template.innerHTML = codex.row(plans.get(id), stage, allowed, actor);
          const next = template.content.firstElementChild;
          row.textContent = next.querySelector("button").textContent;
          row.parentNode.querySelector("small")?.remove();
          const label = next.querySelector("small");
          if (label) row.before(label);
        }
      },
    );
  }
  function results() {
    const terms = (filters.search ?? "").toLowerCase().trim().split(/\s+/);
    const plans = data.plans.filter(
      (p) =>
        matches(p, filters.group) &&
        ["status", "schema", "type", "scope"].every((k) => !filters[k] || p[k] === filters[k]) &&
        terms.every((term) =>
          [p.title, p.id, p.scope, p.type, p.schema].join(" ").toLowerCase().includes(term),
        ),
    );
    main.querySelector(".results").innerHTML = list(plans);
    watchRows();
  }
  const warnings = () =>
    registry(data.registry) +
    notice(
      data.partial
        ? t(
            "Список неполный. Проверьте документы и обновите данные.",
            "Incomplete list. Check documents and refresh.",
          )
        : "",
    );
  function overview() {
    const open = data.plans.filter((p) => !["completed", "cancelled"].includes(p.status));
    main.innerHTML =
      title(
        t("Обзор", "Overview"),
        t("Состояние планов в этом проекте", "Plan status in this project"),
        retry() + create(),
      ) +
      warnings() +
      '<div class="metrics">' +
      groups()
        .map(
          ([key, name, path]) => `<button data-action="filter" data-key="${key}">
   <span>${icon(path, 21)} ${name}</span><b>${open.filter((p) => matches(p, key)).length}</b></button>`,
        )
        .join("") +
      "</div>" +
      '<section class="card"><div class="between ws-head"><h2>' +
      t("Открытые планы", "Open plans") +
      "</h2>" +
      button("page", t("Все планы", "All plans"), 4, "", "seq") +
      "</div>" +
      (open.length
        ? list(open)
        : '<p class="ws-empty">' +
          t(
            "Здесь появятся открытые планы. Создайте план в конструкторе.",
            "Open plans will appear here. Create one in the builder.",
          ) +
          "</p>") +
      "</section>";
  }
  function plans() {
    for (const field of ["status", "schema", "type", "scope"]) {
      if (!data.plans.some((p) => p[field] === filters[field])) delete filters[field];
    }
    const select = (key, label, options) =>
      `<label>${label}<select data-filter="${key}"><option value="">${t("Все", "All")}</option>${options.map(([value, name]) => `<option value="${esc(value)}" ${filters[key] === value ? "selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;
    main.innerHTML =
      title(
        t("Планы", "Plans"),
        t("Поиск по названию, ID и области", "Search by title, ID or scope"),
        retry() + create(),
      ) +
      warnings() +
      `<div class="filters"><label>${t("Поиск", "Search")}<input type="search" data-filter="search" value="${esc(filters.search ?? "")}"></label>` +
      select("group", t("Выборка", "View"), groups()) +
      [
        ["status", t("Статус", "Status")],
        ["scope", t("Область", "Scope")],
        ["schema", t("Схема", "Schema")],
        ["type", t("Тип", "Type")],
      ]
        .map(([key, label]) =>
          select(
            key,
            label,
            [...new Set(data.plans.map((p) => p[key]).filter(Boolean))].map((v) => [
              v,
              key === "status" ? status(v) : v,
            ]),
          ),
        )
        .join("") +
      button("clear", t("Сбросить", "Reset")) +
      '</div><section class="card results" aria-live="polite"></section>';
    results();
  }
  const editable = () => ["declared", "local"].includes(identity?.mode);
  const choose = () => t("Выбрать ID", "Choose ID");
  const actorIssue = () =>
    identity?.mode === "verified"
      ? t("Доверенный источник не подтвердил личность. Ручной выбор недоступен.",
          "The trusted provider did not confirm your identity. Manual selection is disabled.")
      : t("Не удалось определить исполнителя. Проверьте конфигурацию проекта и привязку реестра.",
          "Could not identify the executor. Check the project configuration and registry binding.");
  function actorHeader() {
    const header = document.querySelector(".executor");
    if (!identity || current === undefined || saving) {
      header.innerHTML = "";
      return;
    }
    const label = actor || (editable() ? choose() : t("Нет ID", "No ID"));
    const hint = t("Исполнитель", "Executor") + " · " + label;
    header.innerHTML = `<button data-action="executor" aria-haspopup="dialog" title="${esc(hint)}" aria-label="${esc(hint)}">
      ${icon(editable() ? "user" : "shield", 16)}<span>${esc(label)}</span></button>`;
  }
  function actorPrompt() {
    if (actor) return "";
    return editable()
      ? button("executor", t("Выбрать исполнителя", "Choose executor"), "", "", "user")
      : notice(actorIssue());
  }
  function chooseActor() {
    const title = t("Исполнитель", "Executor");
    if (!editable()) return dialog(title, notice(actor
      ? t("ID из доверенного источника", "ID from trusted provider") + " · " + actor
      : actorIssue()));
    dialog(
      title,
      notice(t("Выбор действует для «Моей работы» и Codex. Сам по себе ID не даёт прав.",
        "This ID applies to My work and Codex. Selecting an ID does not grant access.")) +
      '<div class="actor-list">' + identity.actors.map((id) =>
        button("pick-id", id, id, id === actor ? "sel" : "")).join("") + '</div>' +
      `<label class="field" for="executor-id">${t("ID исполнителя", "Executor ID")}</label>
      <input id="executor-id" required maxlength="128" pattern="[A-Za-z0-9][A-Za-z0-9_.@\\-]*" value="${esc(actor)}" autocomplete="off">`,
      "save-id", t("Выбрать", "Select"),
    );
    const field = dlg.querySelector("#executor-id");
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") dlg.querySelector('[data-action="save-id"]').click();
    });
    field.addEventListener("input", () => {
      for (const option of dlg.querySelectorAll(".actor-list button"))
        option.classList.toggle("sel", option.dataset.key === field.value);
    });
    if (!identity.actors.length) field.focus();
  }
  async function saveActor() {
    const field = dlg.querySelector("#executor-id");
    if (saving || !editable() || !field.reportValidity()) return;
    const id = field.value;
    dlg.close();
    intent = origin = null;
    report = null;
    codex?.setActor("");
    actor = "";
    saving = api("selectActor", { actor: id }).catch(() => null);
    await show(current, selected, true);
  }
  function detail(card) {
    const progress = card.progress;
    const percent = progress?.total ? Math.floor((100 * progress.completed) / progress.total) : 0;
    const acceptanceReasons = card.acceptanceReasons.map((code) =>
      Object.hasOwn(acceptanceMessages, code)
        ? t(...acceptanceMessages[code])
        : Object.hasOwn(messages, code)
          ? t(...messages[code])
          : code,
    );
    const openChecks = card.acceptanceOpenChecks;
    main.innerHTML =
      title(
        card.title,
        card.id,
        button("back", t("К списку", "Back to list")) +
          retry() +
          button("page", t("Моя работа", "My work"), 5, "primary", "user"),
      ) +
      (codex
        ? '<section class="card part cx-panel"><h2>Codex</h2>' +
          actorPrompt() +
          '<div class="cx-content" aria-live="polite"></div></section>'
        : "") +
      registry(card.registry) +
      notice(
        card.partial
          ? t("Список неполный. Допуск не проверен.", "Incomplete catalog. Eligibility unverified.")
          : "",
      ) +
      notice(card.restriction ? reason(card.restriction) : "") +
      '<section class="card part ws-info"><h2>' +
      t("Цель", "Goal") +
      "</h2><p>" +
      esc(card.goal?.trim() || "—") +
      "</p><div>" +
      t("Подтверждённая поставка", "Verified delivery") +
      " · " +
      (progress
        ? `<strong>${progress.completed} / ${progress.total} · ${percent}%</strong> <progress max="100" value="${percent}"></progress>`
        : status("UNKNOWN")) +
      "</div><div>" +
      t("Приёмка", "Acceptance") +
      " · " +
      status(card.acceptance) +
      "</div>" +
      (acceptanceReasons.length ? "<div>" + esc(acceptanceReasons.join(" · ")) + "</div>" : "") +
      (openChecks.length
        ? "<div>" + t("Открытые проверки", "Open checks") + " · " + esc(openChecks.join(", ")) + "</div>"
        : "") +
      "<div>" +
      t("Пересмотр", "Review") +
      " · " +
      esc(card.review?.date ?? "—") +
      "</div><small>" +
      t("Редакция", "Revision") +
      " · " +
      esc(card.revision) +
      "</small></section>" +
      '<h2 class="ws-label">' +
      t("Этапы", "Stages") +
      '</h2><section class="card">' +
      card.stages
        .map(
          (s) => `<article class="ws-item">
    <strong>${esc(s.id)} · ${esc(s.title)}</strong><p>${esc(s.status)} · ${t("Зависимости", "Dependencies")} · ${esc(s.dependencies.join(", ") || "—")}</p>
    <p>${t("Исполнитель", "Executor")} · ${esc(s.owner ?? "—")} ${s.stale ? t("(устарело)", "(stale)") : ""} ${s.planned ? t("По плану", "Planned") + " · " + esc(s.planned) : ""}</p>
    <div>${t("Базовый допуск", "Base eligibility")} · ${status(s.eligibility)} ${esc(s.reasons.map(reason).join(" · "))}</div>${codex ? '<div class="cx-step"></div>' : ""}</article>`,
        )
        .join("") +
      "</section>";
  }
  function work(error = "") {
    const section = (name, rows) =>
      '<h2 class="ws-label">' +
      name +
      '</h2><section class="card">' +
      (rows
        .map(
          (r) =>
            `<div class="ws-item"><strong>${esc(r.stage ?? "—")}</strong> ${esc(r.owner ?? "")} ${r.stale ? t("Устарело", "Stale") : ""} ${esc(r.reasons?.map(reason).join(" · ") ?? "")}${r.plan ? button("detail", r.plan, r.plan) : ""}${
              codex && r.plan
                ? codex.row(
                    data.plans.find((p) => p.id === r.plan),
                    r.stage,
                    !r.reasons && !r.stale,
                    actor,
                  )
                : ""
            }</div>`,
        )
        .join("") || empty()) +
      "</section>";
    const mode = report?.mode ?? data.mode;
    main.innerHTML =
      title(
        t("Моя работа", "My work"),
        codex
          ? t("Перед отправкой проверьте исполнителя и этап.", "Check the executor and stage before sending.")
          : t("Только просмотр. Назначения не изменяются.", "Read only. Assignments stay unchanged."),
        retry(),
      ) +
      registry(report ? report.registry : data.registry) +
      notice(error) +
      actorPrompt() +
      notice(
        mode === "declared"
          ? t("Личность указана пользователем и не проверяется.", "Self-declared identity. No verification.")
          : mode === "verified" && !!actor
            ? t(
                "ID получен из доверенного источника.",
                "The ID comes from a trusted provider.",
              )
            : "",
      ) +
      (report
        ? notice(report.partial ? t("Данные неполные", "Incomplete data") : "") +
          section(t("Назначено мне", "Assigned to me"), report.assigned) +
          section(t("Могу взять", "Available to me"), report.available) +
          (report.legacy.length
            ? section(
                t("Подсказки v2 без назначения", "Local v2 suggestions without assignment"),
                report.legacy,
              )
            : "") +
          (report.denied.length ? section(t("Почему недоступно", "Why unavailable"), report.denied) : "")
        : "");
  }
  async function panel(card, request) {
    const content = main.querySelector(".cx-content");
    if (!actor) {
      if (intent && editable() && !dlg.open) chooseActor();
      intent = null;
      return;
    }
    content.textContent = t("Проверка…", "Checking…");
    const id = actor;
    let next;
    try {
      next = await api("work", { actor: id });
    } catch {
      content.textContent = t("Проверьте ID исполнителя.", "Check the executor ID.");
      return;
    }
    if (serial !== request || actor !== id) return;
    report = next;
    const status = data.plans.find((p) => p.id === card.id)?.status;
    const steps = main.querySelectorAll(".cx-step");
    await codex.render({ actor, report, card, status }, (html, actions) => {
      const focus = document.activeElement;
      const restore = content.contains(focus) || focus.closest(".cx-step");
      content.innerHTML = html;
      steps.forEach((el, i) => {
        el.innerHTML = actions[i];
      });
      if (restore)
        main
          .querySelector(
            `[data-action="${focus.dataset.action}"][data-key="${CSS.escape(focus.dataset.key ?? "")}"]`,
          )
          ?.focus({ preventScroll: true });
    });
    if (serial !== request || actor !== id) return;
    const open = intent;
    intent = null;
    if (open && !dlg.open) await codex.handle(open.menu ? "cx-options" : "cx-stage", open.stage);
  }
  async function show(page, id = "", refresh = false) {
    codex?.dispose();
    if (!id) intent = null;
    const request = ++serial;
    current = page;
    selected = id;
    navigation(page);
    main.className = "workspace";
    main.innerHTML = '<p class="ws-empty" role="status">' + t("Чтение…", "Loading…") + "</p>";
    try {
      const pending = saving;
      const saved = await pending;
      if (serial !== request) return;
      saving = undefined;
      const nextIdentity = saved ?? await api("actorOptions").catch(() => ({ mode: "unavailable" }));
      if (serial !== request) return;
      if (actor !== (nextIdentity.actor ?? "") || identity?.mode !== nextIdentity.mode) {
        report = intent = origin = null;
        codex?.setActor("");
      }
      identity = nextIdentity;
      actor = identity.actor ?? "";
      codex?.setActor(actor);
      actorHeader();
      if (pending && !saved)
        dialog(t("Не удалось сохранить ID", "Could not save ID"), notice(t(
          "Проверьте ID и доступ к служебному каталогу Git.",
          "Check the ID and access to the Git directory.",
        )));
      if (!data || refresh) {
        const next = await api("overview");
        if (serial !== request) return;
        data = next;
      }
      if (id) {
        const card = await api("detail", { id });
        if (serial === request) {
          detail(card);
          if (codex) await panel(card, request);
        }
      } else if (page === 5) {
        const next = actor ? await api("work", { actor }) : null;
        if (serial !== request) return;
        report = next;
        work();
      } else if (page === 4) plans();
      else overview();
      if (!id && page !== 4) watchRows();
    } catch {
      if (serial === request && page === 5 && data) {
        report = null;
        work(t("Проверьте ID исполнителя и повторите запрос.", "Check the executor ID and retry."));
        return;
      }
      if (serial === request)
        main.innerHTML = title(
          t("Не удалось прочитать данные", "Could not load data"),
          t("Проверьте проект и повторите чтение.", "Check the project and retry."),
          button("back", t("К списку", "Back to list")) + retry(),
        );
    }
    if (serial === request && !intent && !document.querySelector("dialog").open)
      main.querySelector("h1")?.focus({ preventScroll: true });
  }
  main.addEventListener("input", (e) => {
    if (e.target.dataset.filter) {
      filters[e.target.dataset.filter] = e.target.value;
      results();
    }
  });
  async function action(op, key) {
    if (codex && op.startsWith("cx-")) {
      const selection =
        op === "cx-implement" || op === "cx-discuss"
          ? {
              mode: document.querySelector("#cx-mode").value,
              stage: document.querySelector("#cx-stage")?.value,
              replace: document.querySelector("#cx-new")?.checked === true,
            }
          : op === "cx-send"
            ? { acceptDesktopPermissions: dlg.querySelector("#cx-consent")?.checked === true }
            : undefined;
      await codex.handle(op, key, selection);
      return true;
    }
    switch (op) {
      case "executor":
        chooseActor();
        break;
      case "pick-id": {
        const field = dlg.querySelector("#executor-id");
        field.value = key;
        field.dispatchEvent(new Event("input"));
        break;
      }
      case "save-id":
        await saveActor();
        break;
      case "lang":
        en = !en;
        sessionStorage.setItem("lang", en ? "en" : "ru");
        if (current === undefined) return false;
        await show(current, selected);
        break;
      case "filter":
        filters = { group: key };
        await navigate(4);
        break;
      case "clear":
        filters = {};
        plans();
        break;
      case "detail":
        origin = null;
        offset = current === 4 ? scrollY : 0;
        await navigate(4, key);
        break;
      case "back": {
        const id = selected;
        const from = origin;
        origin = null;
        if (from) {
          await navigate(from.page);
          main
            .querySelector(`[data-action="${from.op}"][data-key="${CSS.escape(from.key)}"]`)
            ?.focus({ preventScroll: true });
          scrollTo(0, offset);
          break;
        }
        await show(4);
        main.querySelector(`[data-key="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        scrollTo(0, offset);
        break;
      }
      case "reload":
        await show(current, selected, true);
        break;
      default:
        return false;
    }
    return true;
  }
  return {
    enableCodex(create) {
      codex = create({
        api,
        translate: t,
        reason,
        dialog,
        async navigate(id, stage, menu) {
          origin = { page: current, op: menu ? "cx-menu" : "cx-row", key: id + "/" + stage };
          offset = scrollY;
          intent = { stage, menu };
          await navigate(4, id, true);
        },
        async reload(requestId) {
          dlg.close();
          const previous = actor;
          const request = serial + 1;
          await show(4, selected, true);
          if (requestId && selected && request === serial && actor === previous)
            await codex.handle("cx-refresh-pending");
        },
      });
      dlg.addEventListener("close", () => {
        if (!dlg.open) {
          codex.cancel();
          if (dlg.querySelector(".cx-body")) dlg.replaceChildren();
        }
      });
      codex.probe();
    },
    navigation,
    show,
    action,
    leave() {
      codex?.dispose();
      intent = null;
      serial++;
      current = undefined;
      main.className = "";
    },
    reset() {
      filters = {};
      offset = 0;
    },
  };
}
