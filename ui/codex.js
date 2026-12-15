const labels = {
  start: ["Запустить в Codex", "Start in Codex"],
  continue: ["Продолжить в Codex", "Continue in Codex"],
  open: ["Открыть в Codex", "Open in Codex"],
  why: ["Почему недоступно?", "Why unavailable?"],
  discuss: ["Обсудить в Codex", "Discuss in Codex"],
  history: ["История", "History"],
  setup: ["Настроить Codex", "Set up Codex"],
  split: ["Главный чат и чаты этапов", "Main chat and stage chats"],
  single: ["Один чат на весь план", "One chat for the whole plan"],
  reserved: ["Зарезервировано", "Reserved"],
  claiming: ["Назначение", "Assigning"],
  creating: ["Создание чата", "Creating chat"],
  opening: ["Открытие чата", "Opening chat"],
  sending: ["Отправка", "Sending"],
  queued: ["В очереди", "Queued"],
  accepted: ["Принято", "Accepted"],
  running: ["Выполняется", "Running"],
  answered: ["Ответ получен", "Answer received"],
  completed: ["Ход завершён без ответа", "Completed without an answer"],
  failed: ["Ошибка", "Failed"],
  interrupted: ["Прервано", "Interrupted"],
  unknown: ["Состояние неизвестно", "State unknown"],
  dismissed: ["Наблюдение завершено", "Observation ended"],
  CODEX_PERMISSIONS_REQUIRED: [
    "Подтвердите текущие права Desktop для этой отправки.",
    "Confirm current Desktop permissions for this send.",
  ],
  CODEX_UNQUALIFIED: [
    "Права Desktop не подтверждены. Отправка ограничена.",
    "Desktop permissions unverified. Sending is restricted.",
  ],
  HISTORY_UNAVAILABLE: [
    "Не удалось проверить историю. Обновите карточку.",
    "Could not verify history. Refresh the plan.",
  ],
  CLAIM_UNCERTAIN: [
    "Назначение не подтверждено. Проверьте реестр.",
    "Assignment unconfirmed. Check the registry.",
  ],
  CODEX_OBSERVATION: [
    "Нет подтверждения от Desktop. Обновите состояние.",
    "No confirmation from Desktop. Refresh the state.",
  ],
  CODEX_BUSY: ["Дождитесь завершения обсуждения и освобождения очереди.", "Wait for the discussion and queue to finish."],
  CODEX_INTENT_UNCONFIRMED: [
    "Права текущего чата не подтверждены. Выберите новый чат.",
    "Current chat permissions unverified. Choose a new chat.",
  ],
  CODEX_CHECK_UNAVAILABLE: [
    "Для адаптера нужна команда проверки допуска.",
    "The adapter requires an admission check command.",
  ],
  CODEX_UNAVAILABLE: [
    "Проверьте установку Codex и вход в Desktop.",
    "Check your Codex installation and Desktop sign-in.",
  ],
  CONFLICT: [
    "Данные изменились или есть незавершённое поручение. Обновите карточку.",
    "Data changed or a request is pending. Refresh the plan.",
  ],
  NEW_CHAT_REQUIRED: [
    "Проверьте прошлый чат и явно выберите новый.",
    "Check the previous chat and explicitly choose a new one.",
  ],
  POSSIBLE_EMPTY_CHAT: [
    "В Desktop мог остаться пустой чат. Проверьте его.",
    "Check Desktop for a possible empty chat.",
  ],
  ASSIGNED_NOT_SENT: ["Этап закреплён, поручение не отправлено.", "Assigned but not sent."],
  QUEUE_UNCERTAIN: ["Отправка не подтверждена. Проверьте Desktop.", "Delivery unconfirmed. Check Desktop."],
  CONTEXT_TOO_LARGE: ["Сократите контекст плана до 32 КиБ.", "Reduce the plan context to 32 KiB."],
  SENSITIVE_CONTEXT: [
    "Проверьте план на наличие секретов и локальных путей.",
    "Check for secrets and local paths in the plan.",
  ],
};
const launchable = (step) => ["Pending", "In progress", "InProgress", "Review"].includes(step?.status);
const closed = (status) => ["completed", "cancelled"].includes(status);
const pending = (request) =>
  !!request && !["answered", "completed", "failed", "interrupted", "dismissed"].includes(request.phase);
const last = (link) => link?.requests.at(-1);
const result = (action, reason) => ({ action, labelKey: action, reason });

export function actionFor({ status, compatible, request, planning, owner, actor, eligible, stale, reason }) {
  if (closed(status)) return result("history");
  if (pending(request)) return result("open");
  if (compatible === false) return result("setup");
  if (status === "verifying") return result("discuss");
  if (status === "blocked" || stale || eligible === false || (owner && actor && owner !== actor))
    return result("why", reason || (owner && owner !== actor ? "OCCUPIED" : "INPUT_CHANGED"));
  return result(request || planning ? "continue" : "start");
}

const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function button(action, label, key = "", cls = "") {
  return `<button type="button" class="${cls}" data-action="cx-${action}" data-key="${escape(key)}">${escape(label)}</button>`;
}

export function createCodexPanel({
  api,
  translate: t,
  navigate,
  dialog,
  reason = (code) => code,
  reload,
  storage = globalThis.sessionStorage,
}) {
  const name = (key) => (Object.hasOwn(labels, key) ? t(...labels[key]) : reason(key));
  const explain = (codes) => escape(codes.map(name).join(" · "));
  const mainChat = () => t("Главный чат", "Main chat");
  const refresh = () => t("Обновить", "Refresh");
  const cache = new Map();
  // Записываем только номер поручения до отправки. После обрыва связи даже
  // перезагрузка вкладки не разрешает повтор при пустой истории.
  const uncertain = new Map();
  const marker = (plan, actor) => "codex-pending." + JSON.stringify([plan, actor]);
  const unresolved = (plan, actor) =>
    uncertain.get(marker(plan, actor)) ?? storage?.getItem(marker(plan, actor));
  function remember(s, id) {
    const key = marker(s.card.id, s.actor);
    storage?.setItem(key, id);
    uncertain.set(key, id);
    s.uncertain = id;
  }
  function reconcile(s, id) {
    const key = marker(s.card.id, s.actor);
    if (!id || unresolved(s.card.id, s.actor) !== id) return;
    storage?.removeItem(key);
    uncertain.delete(key);
    s.uncertain = undefined;
  }
  const readings = new Map();
  let active,
    timer,
    capabilities,
    knownActor,
    preview,
    dialogVersion = 0;
  async function call(method, input) {
    try {
      return await api("codex" + method, input);
    } catch {
      return { status: "UNKNOWN", reasons: ["CODEX_UNAVAILABLE"] };
    }
  }
  let probing;
  async function probe() {
    probing ??= call("Capabilities");
    const response = await probing;
    probing = undefined;

    capabilities = response.value ?? {
      canOpen: false,
      canDiscuss: false,
      canImplement: false,
      reasons: response.reasons,
    };
    active?.redraw?.();
  }
  function setActor(actor) {
    if (knownActor === actor) return;
    dispose();
    cache.clear();
    knownActor = actor;
  }
  function dispose() {
    active = preview = undefined;
    dialogVersion++;
    clearTimeout(timer);
    globalThis.document?.removeEventListener("visibilitychange", visibility);
  }
  function visibility() {
    clearTimeout(timer);
    if (active && !document.hidden) schedule(active);
  }
  const current = (groups) => groups?.at(-1)?.links.filter((l) => l.state === "current") ?? [];
  function row(plan, stage, eligible, actor) {
    if (!plan?.id) return "";
    const groups = actor && knownActor === actor ? cache.get(plan.id) : undefined;
    const links = current(groups).filter(
      (l) => !stage || groups.at(-1).mode === "single" || l.stage === stage,
    );
    const link = links.find((l) => pending(last(l))) ?? links[0];
    const request = last(link);
    const own = stage ? link?.requests.findLast((r) => r.stage === stage) : request;
    const scope = (r) => escape(r.stage ?? t("Обсуждение", "Discussion")) + " · " + escape(name(r.phase));
    const details = [];
    if (own) details.push(scope(own));
    if (request !== own && pending(request)) details.push(mainChat() + " · " + scope(request));
    const missing = actor && unresolved(plan.id, actor);
    if (missing) details.push(name("unknown"));
    const model = actionFor({
      status: plan.status,
      eligible: plan.invalid || missing ? false : eligible,
      compatible: capabilities && (plan.waiting ? capabilities.canDiscuss : capabilities.canImplement),
      request,
      planning: link?.planning,
    });
    const key = [plan.id, stage].join("/");
    return `<div class="cx-actions">${details.length ? "<small>" + details.join(" / ") + "</small>" : ""}${button("row", name(model.action), key, "cx-main")}<button type="button" aria-label="${t("Меню Codex", "Codex menu")}" data-action="cx-menu" data-key="${escape(key)}">⋯</button></div>`;
  }
  // Список использует только уже известные связи. Поиск не запускает проверку Desktop.
  function watchRows(plans, actor, redraw) {
    dispose();
    setActor(actor);
    const groups =
      actor ? [...new Set(plans)].flatMap((id) => cache.get(id) ?? []) : [];
    active = { actor, groups, redraw, started: Date.now() };
    globalThis.document?.addEventListener("visibilitychange", visibility);
    schedule(active);
  }
  const requests = (s) => s.groups.flatMap((group) => group.links.flatMap((link) => link.requests));
  const pendingIds = (s) =>
    requests(s)
      .filter(pending)
      .map((r) => r.requestId);
  function schedule(s) {
    clearTimeout(timer);
    if (active !== s || s.paused || globalThis.document?.hidden || !pendingIds(s).length || s.reading) return;
    timer = setTimeout(() => observe(s), Date.now() - s.started >= 60000 ? 10000 : 2000);
  }
  async function observe(s, id) {
    if (active !== s) return;
    while (active === s && readings.has(s.actor)) await readings.get(s.actor);
    if (active !== s || (!id && s.paused)) return;
    clearTimeout(timer);
    const ids = id ? [id] : pendingIds(s);
    const byId = new Map(requests(s).map((r) => [r.requestId, r]));
    s.reading = (async () => {
      while (ids.length && active === s && (id || !s.paused) && !globalThis.document?.hidden) {
        const batch = ids.splice(0, 20);
        const response = await call("Refresh", { requestIds: batch, includeExcerpt: !!id });
        if (active !== s) return;
        for (const [index, key] of batch.entries()) {
          const r = byId.get(key),
            update = response.value?.[index]?.value;
          if (!r) continue;
          if (update?.requestId !== key) {
            r.offline = true;
            continue;
          }
          delete r.dismissDigest;
          delete r.reason;
          Object.assign(r, update, { offline: false });
          if (id && !update.excerpt) r.noExcerpt = true;
        }
      }
    })();
    readings.set(s.actor, s.reading);
    try {
      await s.reading;
    } finally {
      readings.delete(s.actor);
      s.reading = null;
    }
    if (active === s) {
      if (s.redraw) s.redraw();
      else paint(s);
      schedule(s);
    }
  }
  const linkFor = (s, stage) => s.links.find((l) => l.stage === (s.mode === "single" ? undefined : stage));
  function choice(s, stage) {
    const link = linkFor(s, stage);
    const step = s.card.stages.find((a) => a.id === stage);
    const denial = s.report.denied.find((a) => a.plan === s.card.id && (!a.stage || a.stage === stage));
    return actionFor({
      status: s.status,
      actor: s.actor,
      request: last(link),
      planning: link?.planning,
      owner: step?.owner,
      stale: step?.stale,
      compatible: capabilities.canImplement,
      eligible: !s.unverified && s.available.includes(stage),
      reason:
        s.status === "blocked" ? "PLAN_INACTIVE" : !launchable(step) ? "STAGE_CLOSED" : denial?.reasons?.[0],
    });
  }
  function requestHtml(r) {
    const delayed =
      r.phase === "queued" && Date.now() - Math.min(active.started, Date.parse(r.updatedAt)) >= 60000;
    return `<div class="cx-request">
    <strong>${escape(r.stage ?? t("Обсуждение", "Discussion"))} · ${escape(name(r.phase))}</strong>
    <small>${escape(new Date(r.updatedAt).toLocaleString(t("ru", "en")))} · ${escape(r.revision?.slice(0, 8) ?? "")}</small>
    ${r.offline ? t("Нет связи. Показаны последние данные.", "Offline. Showing last known state.") : ""}
    ${delayed ? t("Проверьте очередь в Desktop.", "Check the Desktop queue.") : ""}
    ${r.stale ? t("Условия изменились", "Conditions changed") : ""}
    ${r.reason ? explain([r.reason]) : ""}
    ${r.dismissDigest ? button("warn", t("Завершить наблюдение", "End observation"), r.requestId) : ""}
    ${r.excerpt ? "<pre>" + escape(r.excerpt) + "</pre>" : r.noExcerpt ? t("Фрагмент недоступен", "Excerpt unavailable") : r.phase === "answered" ? button("excerpt", t("Показать ответ", "Show answer"), r.requestId) : ""}
    </div>`;
  }
  function chatHtml(link, history = false) {
    const list = history ? link.requests.slice().reverse() : link.requests.slice(-1);
    return `<div class="cx-chat"><div class="cx-actions"><b>${escape(link.stage ?? mainChat())}</b>
    ${link.canOpen ? button("open", name("open"), link.linkId) : ""}</div>${list.map(requestHtml).join("")}</div>`;
  }
  function paint(s) {
    const first = s.links.find((l) => pending(last(l))) ?? s.links[0];
    const action = actionFor({
      status: s.status,
      compatible: capabilities.canImplement || capabilities.canDiscuss,
      request: last(first),
      planning: first?.planning,
      eligible: !s.unverified && !!s.available.length,
    });
    const menu = button("options", t("Меню Codex", "Codex menu"));
    const stages = s.card.stages.map((step) => {
      const c = choice(s, step.id);
      const label =
        s.mode === "single" && c.action === "continue" && last(linkFor(s, step.id)) &&
          last(linkFor(s, step.id)).stage !== step.id
          ? t("Следующий этап в этом чате", "Next stage in this chat")
          : name(c.action);
      return (
        button("stage", label, step.id, "cx-main") +
        (c.reason ? " <small>" + explain([c.reason]) + "</small>" : "")
      );
    });
    s.paint(
      `<div class="cx-actions">${button("primary", name(action.action), "", "primary")}${menu}${button("refresh", refresh())}</div>
    <p>${escape(s.actor)} · ${name(s.mode)}</p>
    ${s.warning ? "<p role='status'>" + s.warning + "</p>" : ""}
    ${s.links.map((l) => chatHtml(l)).join("")}`,
      stages,
    );
  }
  async function render(model, paintView) {
    dispose();
    setActor(model.actor);
    const s = (active = { ...model, paint: paintView, started: Date.now(), groups: [], links: [] });
    if (!capabilities) await probe();
    if (active !== s) return;
    const response = await call("History", { plan: s.card.id, actor: s.actor });
    if (active !== s) return;
    s.groups = response.value ?? [];
    s.uncertain = unresolved(s.card.id, s.actor);
    if (requests(s).some((r) => r.requestId === s.uncertain)) reconcile(s, s.uncertain);
    s.unverified = response.status !== "READY" || !!s.uncertain;
    cache.set(s.card.id, s.groups);
    s.links = current(s.groups);
    s.mode = s.groups.at(-1)?.mode ?? "split";
    s.warning = explain([...new Set([...(capabilities.reasons ?? []), ...(response.reasons ?? [])])]);
    if (s.uncertain)
      s.warning +=
        " " +
        name("QUEUE_UNCERTAIN") +
        " " +
        escape(s.uncertain) +
        " " +
        t("Обновите карточку для сверки.", "Refresh the plan to reconcile.");
    const planDenied = s.report.denied.some((r) => r.plan === s.card.id && !r.stage);
    const permitted = new Set(
      s.card.stages
        .filter((step) => launchable(step) && !step.stale && (!step.owner || step.owner === s.actor))
        .map((step) => step.id),
    );
    const legacy = s.report.legacy.some((r) => r.plan === s.card.id);
    const available = new Set(
      [...s.report.assigned, ...s.report.available, ...s.report.legacy]
        .filter((r) => r.plan === s.card.id && !r.stale)
        .map((r) => r.stage),
    );
    s.available = s.status === "active" && !planDenied
      ? s.card.stages
          .filter((step) => permitted.has(step.id) && (available.has(step.id) || (legacy && step.eligibility === "READY")))
          .map((step) => step.id)
      : [];
    paint(s);
    globalThis.document?.addEventListener("visibilitychange", visibility);
    schedule(s);
  }
  function modal(s, body, action, label) {
    // Новое чтение может аннулировать подтверждение, привязанное к версии журнала.
    clearTimeout(timer);
    s.paused = true;
    dialog(
      "Codex · " + s.card.title,
      '<div class="cx-body">' + body + "</div>",
      action && "cx-" + action,
      label,
    );
  }
  function options(s, stage, menu = false) {
    if (menu && !stage) stage = s.selection?.stage;
    const c = stage ? choice(s, stage) : null;
    const pendingLink = stage ? linkFor(s, stage) : s.links.find((l) => pending(last(l)));
    if (closed(s.status)) return history(s);
    if (!menu && pending(last(pendingLink)) && pendingLink.canOpen && (stage || s.links.length === 1))
      return open(s, pendingLink.linkId);
    const list = s.available.map((id) => s.card.stages.find((step) => step.id === id)).filter(Boolean);
    const main = linkFor(s);
    const reason =
      c?.reason ??
      (!list.length && s.status !== "verifying"
        ? s.report.denied.find((r) => r.plan === s.card.id)?.reasons?.[0]
        : null);
    const disabled =
      s.unverified ||
      !capabilities.canImplement ||
      s.links.some((l) => pending(last(l)) && (s.mode === "single" || last(l).intent === "implement"));
    const explainSetup = !capabilities.canImplement || !capabilities.canDiscuss;
    const choices = list
      .map(
        (step) =>
          `<option value="${escape(step.id)}" ${stage === step.id ? "selected" : ""}>${escape(step.id + " · " + step.title)}</option>`,
      )
      .join("");
    const start = !disabled && choices && (!stage || s.available.includes(stage)) && s.status !== "verifying";
    const busy = s.links.some((l) => pending(last(l)));
    modal(
      s,
      `
    <p>${escape(s.actor)} · ${identity(s)}</p>
    ${s.warning ? "<p>" + s.warning + "</p>" : ""}
    ${reason ? "<p>" + explain([reason]) + "</p>" : ""}
    ${explainSetup ? "<p>" + t("Проверьте совместимость Desktop. Если отправка обсуждения недоступна, можно скопировать текст.", "Check Desktop compatibility. If discussion sending is unavailable, you can copy the text.") + "</p>" + button("recheck", t("Проверить Codex", "Check Codex")) : ""}
    ${s.links
      .filter((l) => l.canOpen)
      .map((l) => button("open", t("Открыть · ", "Open · ") + (l.stage ?? mainChat()), l.linkId))
      .join("")}
    <label>${t("Режим чатов", "Chat mode")}<select id="cx-mode" ${busy ? "disabled" : ""}>${["split", "single"].map((key) => `<option value="${key}" ${key === (s.selection?.mode ?? s.mode) ? "selected" : ""}>${name(key)}</option>`).join("")}</select></label>
    ${
      start
        ? `<label>${t("Этап", "Stage")}<select id="cx-stage">${choices}</select></label>
    ${button("implement", t("Показать задание", "Preview task"), "", "primary")}`
        : ""
    }
    ${!busy && s.links.length ? '<label class="cx-check"><input id="cx-new" type="checkbox">' + t("Новый чат вместо текущего", "Replace current chat") + "</label>" : ""}
    ${!s.uncertain && (!capabilities.canDiscuss || (!s.unverified && !pending(last(main)))) ? button("discuss", t("Обсудить план", "Discuss plan")) : ""}
    ${button("history", name("history"))}`,
    );
  }
  function identity(s) {
    return s.report.source === "worktree"
      ? t("Автоматический ID рабочей копии", "Automatic worktree ID")
      : t("Выбранный ID", "Selected ID");
  }
  function history(s) {
    modal(
      s,
      "<h3>" +
        name("history") +
        "</h3>" +
        (s.groups
          .slice()
          .reverse()
          .map(
            (g) =>
              `<h4>${name(g.mode)} · ${escape(g.generation)}</h4>${g.links.map((link) => chatHtml(link, true)).join("")}`,
          )
          .join("") || t("Поручений нет", "No requests")),
    );
  }
  function failure(s, response) {
    modal(
      s,
      "<p role='alert'>" +
        explain(response.reasons) +
        "</p>" +
        button("reload", t("Обновить карточку", "Refresh plan")) +
        button("options", t("Вернуться к выбору", "Back to selection")),
    );
  }
  async function open(s, linkId) {
    const version = ++dialogVersion;
    const response = await call("Open", { linkId });
    if (active !== s || version !== dialogVersion) return;
    if (!response.value) return failure(s, response);
    document.querySelector("dialog").close();
  }
  function desktopConsent() {
    return `<section class="cx-permissions">
      <strong>${t("Текущие права Codex Desktop", "Current Codex Desktop permissions")}</strong>
      <p>${t(
        "Действуют настройки Desktop на момент обработки, даже при обсуждении. Возможен полный доступ к файлам вне проекта и к сети. PlanStage не проверяет и не меняет эти права.",
        "Desktop settings at processing time apply even to discussions. This may include full access to files outside the project and to the network. PlanStage does not verify or change these permissions.",
      )}</p>
      <label class="cx-check"><input id="cx-consent" type="checkbox">${t(
        "Согласен на эти права для этой отправки",
        "I accept these permissions for this send",
      )}</label>
    </section>`;
  }
  async function review(s, intent, { stage, mode, replace }) {
    preview = undefined;
    const version = ++dialogVersion;
    if (intent === "discuss") stage = undefined;
    s.selection = { mode, stage };
    const target = { plan: s.card.id, mode, intent, stage };
    if (replace) target.newChat = true;
    else if (mode === s.mode && (stage || capabilities.canDiscuss)) target.linkId = linkFor(s, stage)?.linkId;
    modal(s, t("Проверка допуска…", "Checking access…"));
    while (active === s && readings.has(s.actor)) await readings.get(s.actor);
    if (active !== s || version !== dialogVersion) return;
    if (unresolved(s.card.id, s.actor)) return failure(s, { reasons: ["QUEUE_UNCERTAIN"] });
    const response = await call("Preview", target);
    if (active !== s || version !== dialogVersion) return;
    if (response.status !== "READY" || !response.value) return failure(s, response);
    if (response.value.target?.actor !== s.actor)
      return failure(s, { reasons: ["ACTOR_CHANGED"] });
    if (s.unverified && !response.value.copyOnly) return failure(s, { reasons: ["HISTORY_UNAVAILABLE"] });
    const p = (preview = response.value);
    const change = !p.copyOnly && (replace || (mode !== s.mode && s.groups.length));
    const step = s.card.stages.find((r) => r.id === stage);
    modal(
      s,
      `<p>${escape(s.actor)} · ${identity(s)}<br>${name(mode)} · ${escape(stage ?? t("Обсуждение плана", "Plan discussion"))}</p>
    <p>${t("Текущая рабочая копия", "Current working copy")} · ${escape(p.branch)} · ${escape(p.head.slice(0, 8))}<br>
    ${t("Редакция", "Revision")} · ${escape(p.revision.slice(0, 8))}</p>
    ${step ? "<p>" + t("Зависимости", "Dependencies") + " · " + escape(step.dependencies.join(", ") || "—") + "</p>" : ""}
    ${!p.copyOnly && mode !== s.mode && s.groups.length ? "<p>" + name(s.mode) + " → " + name(mode) + "</p>" : ""}
    ${change ? "<p>" + t("Будет создан новый чат. Прежняя связь останется в истории.", "A new chat will be created. The previous link stays in history.") + "</p>" : ""}
    <p>${p.claim ? t("Закрепить этап за ", "Assign stage to ") + escape(s.actor) : t("Без изменения назначений", "Assignments unchanged")}</p>
    <pre tabindex="0">${escape(p.text)}</pre>
    <p>${p.copyOnly ? t("Только копирование. Чат не открывается.", "Copy only. No chat will open.") : t("После подтверждения этот текст будет передан в Codex.", "Confirm to send this text to Codex.")}</p>
    ${!p.copyOnly && p.permissions === "desktop-current" ? desktopConsent() : ""}`,
      p.copyOnly ? "copy" : "send",
      p.copyOnly
        ? t("Скопировать", "Copy")
        : p.claim
          ? t("Взять этап и запустить", "Claim and start")
          : t("Отправить в Codex", "Send to Codex"),
    );
  }
  function cancel() {
    preview = undefined;
    dialogVersion++;
    if (active?.paused) {
      active.paused = false;
      schedule(active);
    }
  }
  async function handle(op, key, selection) {
    if (op === "cx-row" || op === "cx-menu") {
      const [id, stage] = key.split("/");
      return navigate(id, stage, op === "cx-menu");
    }
    const s = active;
    if (!s || s.redraw) return;
    switch (op) {
      case "cx-primary":
      case "cx-stage":
      case "cx-options":
        return options(s, key, op === "cx-options");
      case "cx-history":
        return history(s);
      case "cx-open":
        return open(s, key);
      case "cx-excerpt":
        if (globalThis.document?.querySelector("dialog").open) document.querySelector("dialog").close();
        await observe(s, key);
        if (active === s && !s.links.some((l) => last(l)?.requestId === key)) history(s);
        return;
      case "cx-refresh-pending":
        return observe(s);
      case "cx-refresh": {
        if (s.uncertain) {
          const requestId = s.uncertain;
          const result = await call("Reconcile", { plan: s.card.id, actor: s.actor, requestId });
          if (active !== s) return;
          if (result.status === "READY") reconcile(s, requestId);
        } else if (pendingIds(s).length) return observe(s);
        return reload();
      }
      case "cx-recheck":
        capabilities = undefined;
        return reload();
      case "cx-reload":
        return reload();
      case "cx-implement":
      case "cx-discuss":
        return review(s, op.slice(3), selection);
      case "cx-copy":
        if (preview?.copyOnly && preview.target.intent === "discuss") {
          try {
            await navigator.clipboard.writeText(preview.text);
            if (active === s && preview) modal(s, t("Скопировано", "Copied"));
          } catch {
            if (active === s && preview)
              modal(
                s,
                t("Скопируйте текст вручную", "Copy the text manually") +
                  "<pre>" +
                  escape(preview.text) +
                  "</pre>",
              );
          }
        }
        return;
      case "cx-warn": {
        while (active === s && readings.has(s.actor)) await readings.get(s.actor);
        if (active !== s) return;
        const r = requests(s).find((r) => r.requestId === key);
        if (!r?.dismissDigest) return;
        preview = { requestId: key, digest: r.dismissDigest, dismiss: true };
        return modal(
          s,
          t(
            "Задание могло быть принято. Повтор создаст дубликат. Завершится только наблюдение, назначение сохранится.",
            "The request may have been accepted. Retrying could duplicate it. Only observation will end, the assignment remains.",
          ),
          "dismiss",
          t("Завершить наблюдение", "End observation"),
        );
      }
      case "cx-send":
      case "cx-dismiss": {
        if (!preview || preview.copyOnly || !!preview.dismiss !== (op === "cx-dismiss")) return;
        const { requestId, digest } = preview;
        const confirmation = { requestId, digest };
        if (op === "cx-send" && preview.permissions === "desktop-current") {
          if (selection?.acceptDesktopPermissions !== true) return;
          confirmation.acceptDesktopPermissions = true;
        }
        cancel();
        const version = dialogVersion;
        modal(s, t("Ожидание результата…", "Waiting for result…"));
        if (op === "cx-send") {
          if (unresolved(s.card.id, s.actor)) return failure(s, { reasons: ["QUEUE_UNCERTAIN"] });
          remember(s, requestId);
        }
        const response = await call(op === "cx-send" ? "Send" : "Dismiss", confirmation);
        if (op === "cx-send" && response.status === "BLOCKED") reconcile(s, requestId);
        if (active !== s) return;
        if (!response.value && version === dialogVersion && response.status === "BLOCKED")
          return failure(s, response);
        await reload(requestId);
      }
    }
  }
  return { render, handle, setActor, dispose, row, probe, cancel, watchRows };
}
