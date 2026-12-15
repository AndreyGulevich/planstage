import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { installedCheckCommand } from "../providers/codex-rpc.mjs";
import { readBinding } from "../storage/git-registry.js";
import { links, ownerAlive, persistResult, reserve, reserveOpening, resolveLink } from "../storage/codex-links.mjs";
import { planningJournal } from "../storage/planning-journal.mjs";
import { actorContext } from "./actor.mjs";
import { access, historyAccess, sensitive } from "./codex-access.mjs";
import { checkPlanningChatIdle, isPending, observation } from "./codex-observe.mjs";
import { checkPlanningOwner } from "./planning-access.mjs";
import { blocked, environment, hash, unknown } from "./enroll.mjs";

// Все экземпляры сервиса в процессе должны отличать незавершённый вызов
// от уже вернувшего ошибку при записи. Чужого владельца считаем занятым.
const ended = new Map();
const activeOwner = (r) => ownerAlive(r) && !(r.ownerPid === process.pid && ended.has(r.clientUserMessageId));
const now = () => new Date().toISOString();
const ready = (value) => ({ status: "READY", value });
const sending = ["sending", "queued", "accepted", "running"];
const last = (r) => (r.phase === "unknown" ? r.lastPhase : r.phase);
const record = (j, id) => j.requests.find((r) => r.requestId === id);
const chat = (j, id) => j.links.find((l) => l.linkId === id);
const validHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const uuid = (value) => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const intentNeedsConfirmation = (link, { intent, mode }) =>
  !!link?.threadId && (["mixed", "desktop-current"].includes(link.threadIntent) ||
    (mode === "single" && link.threadIntent !== intent));
function requireMatch(ok) {
  if (!ok) throw Error("CONFLICT");
}
function view({ requestId, linkId, phase, updatedAt, stale, reason }) {
  return { requestId, linkId, phase, updatedAt, stale: !!stale, ...(reason && { reason }) };
}
function conditions({
  revision,
  head,
  contentDigest,
  eligibilityDigest,
  basis,
  registryVersion,
  assignmentVersion,
}) {
  return { revision, head, contentDigest, eligibilityDigest, basis, registryVersion, assignmentVersion };
}
function targetOf({ plan, actor, mode }, { intent, stage }) {
  return { plan, actor, mode, intent, stage };
}
function claimInput({ plan, actor }, { stage, revision, claimOperationId, registryVersion, claimDigest }) {
  return { plan, actor, stage, revision, operationId: claimOperationId, expectedRegistryVersion: registryVersion,
    ...(claimDigest && { eligibilityDigest:claimDigest }) };
}
function claimed(input, result) {
  return (
    result?.status === "READY" &&
    result.kind === "claim" &&
    result.operationId === input.operationId &&
    result.inputDigest === hash({ kind: "claim", input }) &&
    result.version === input.expectedRegistryVersion + 1 &&
    result.localRevision === input.revision &&
    Number.isSafeInteger(result.assignmentVersion) &&
    result.assignmentVersion > 0
  );
}
function matches(r, a) {
  return !a.claim && hash(conditions(r)) === hash(conditions(a));
}
function owns(r, result, a) {
  return (
    !a.claim &&
    a.contentDigest === r.contentDigest &&
    a.revision === r.revision &&
    a.registryVersion === result.version &&
    a.assignmentVersion === result.assignmentVersion
  );
}
function remember(map, id, value) {
  if (map.size >= 128) map.delete(map.keys().next().value);
  map.set(id, { ...value, expires: Date.now() + 300000 });
}
function selection(j, scope, target, requestId, a, canConfirmIntent, permissions) {
  const link = resolveLink(j, scope, target);
  if (link) {
    for (const r of j.requests.filter((r) => r.linkId === link.linkId)) {
      if (r.lastPhase === "creating" && !link.threadId) return blocked("NEW_CHAT_REQUIRED");
      if (
        r.assignmentVersion &&
        a.history?.some((h) => h.stage === r.stage && h.version > r.assignmentVersion && h.to !== target.actor)
      )
        return blocked("NEW_CHAT_REQUIRED");
    }
  }
  if (intentNeedsConfirmation(link, target) && !permissions && !canConfirmIntent) return blocked("CODEX_INTENT_UNCONFIRMED");
  // Проверяем те же ограничения на копии, без сохранения резерва.
  reserve(structuredClone(j), scope, target, { requestId });
  return ready(hash({ requestId, target, scope, permissions, version: j.version, link, ...conditions(a) }));
}

function finish(r, phase, reason) {
  if (phase === "unknown") r.lastPhase = last(r);
  Object.assign(r, { phase, reason, updatedAt: now() });
  delete r.ownerPid;
  delete r.ownerHost;
}

async function safe(action) {
  try {
    return await action();
  } catch (error) {
    if (["CONFLICT","ACTOR_REQUIRED","ACTOR_CHANGED"].includes(error.message)) return blocked(error.message);
    return unknown(error.message === "ACTOR_SELECTION_INVALID" ? error.message : "CODEX_UNAVAILABLE");
  }
}

/** @param {{desktop?:import("./codex-types.js").Desktop} & Record<string,any>} base
 * @returns {import("./codex-types.js").Codex} */
export function codex(base, api) {
  const { root, desktop } = base,
    previews = new Map(),
    decisions = new Map();
  function checkCommand() {
    const command = desktop?.checkCommand;
    if (typeof command !== "string") return;
    if (command.startsWith("./") && command === installedCheckCommand(root)) return command;
    return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(command) ? command : undefined;
  }
  async function admission(target, requestId, actorSource) {
    const command = checkCommand();
    if (target.intent === "implement" && !command) return blocked("CODEX_CHECK_UNAVAILABLE");
    const result = await access(base, api, target, requestId, command, actorSource);
    if (target.intent === "implement" && result.status === "READY") {
      const guard = result.value.guard;
      result.value.guard = async () => {
        await guard();
        requireMatch(command === checkCommand());
      };
    }
    return result;
  }
  const canConfirmIntent = () => typeof desktop?.confirmIntent === "function";
  async function probe() {
    try {
      const p = await desktop?.probe();
      if (p?.permissions !== undefined && p.permissions !== "desktop-current") throw Error("CODEX_PERMISSIONS");
      const command = checkCommand();
      const canOpen = p?.canOpen === true && validHash(p.profileHash);
      const reasons = p?.reasons.filter((s) => /^CODEX_[A-Z_]+$/.test(s)) ?? ["CODEX_DISABLED"];
      if (canOpen && p.canImplement && !command) reasons.push("CODEX_CHECK_UNAVAILABLE");
      return {
        canOpen,
        profileHash: p?.profileHash,
        canDiscuss: canOpen && p.canDiscuss === true,
        canImplement: canOpen && p.canImplement === true && !!command,
        ...(p?.permissions && { permissions: p.permissions }),
        reasons,
      };
    } catch {
      return { canOpen: false, canDiscuss: false, canImplement: false, reasons: ["CODEX_UNAVAILABLE"] };
    }
  }
  const enabled = (p, t) => (t.intent === "implement" ? p.canImplement : p.canDiscuss);
  const storeFor = (p) => links(root, p.profileHash, readBinding(root));
  // Маркер нужен и после первого поручения. Отсутствие журнала planning
  // не должно превращать исходный чат в обычную ссылку.
  function planningOwner(link, { plan, actor }) {
    if (!link?.planning) return;
    const row = planningJournal(root).read().rows.find(r => r.groupId === link.groupId && r.linkId === link.linkId);
    requireMatch(row?.phase === "linked" && row.threadId === link.threadId &&
      row.attempt.planId === plan && row.actor === actor);
    checkPlanningOwner(base, row);
    return row;
  }
  async function idle(p, store, link, target) {
    const row = planningOwner(link, target);
    requireMatch(p.permissions === "desktop-current");
    const checked = async result => {
      try { return await result; }
      finally { checkPlanningOwner(base, row); }
    };
    let previousTurnId;
    const result = await checkPlanningChatIdle({
      read: id => checked(readThread(id)),
      queue: (...args) => checked(desktop.queue(...args)),
      turns: async (...args) => {
        const page = await checked(desktop.turns(...args));
        previousTurnId = page.data[0]?.id;
        return page;
      },
    }, link.threadId);
    if (result.status !== "READY") return result;
    await verify(p, store, target);
    checkPlanningOwner(base, row);
    return ready(previousTurnId);
  }
  async function verify(p, store, target) {
    const current = await probe();
    requireMatch(
      current.profileHash === p.profileHash && current.permissions === p.permissions &&
        (!target || enabled(current, target)) &&
        storeFor(current).scope === store.scope,
    );
    return current;
  }
  async function preview(input) {
    const selected = actorContext(base, input.actor);
    const { actor, actorSource } = selected;
    const target = { ...structuredClone(input), actor },
      requestId = randomUUID(),
      p = await probe();
    if (target.intent === "implement" && p.reasons.includes("CODEX_CHECK_UNAVAILABLE"))
      return blocked("CODEX_CHECK_UNAVAILABLE");
    const result = await admission(target, requestId, actorSource);
    if (result.status !== "READY") return result;
    const a = result.value,
      { revision, text, claim, branch, head } = a;
    const copyOnly = !enabled(p, target);
    if (copyOnly && (target.intent !== "discuss" || target.linkId)) return blocked("CODEX_UNAVAILABLE");
    const store = !copyOnly && links(root, p.profileHash, a.binding);
    const snapshot = !copyOnly && store.read();
    const link = snapshot && resolveLink(snapshot, store.scope, target);
    if (link?.planning) {
      const state = await idle(p, store, link, target);
      if (state.status !== "READY") return state;
      await a.guard();
    }
    const digest = copyOnly
      ? ready(hash({ target, requestId, text }))
      : selection(snapshot, store.scope, target, requestId, a, canConfirmIntent(), p.permissions);
    if (digest.status !== "READY") return digest;
    if (!copyOnly) remember(previews, requestId, { actorSource, target: structuredClone(target), scope: store.scope, digest: digest.value, permissions: p.permissions });
    return ready({ requestId, digest: digest.value, revision, text, claim, copyOnly, branch, head, target,
      ...(!copyOnly && p.permissions && { permissions: p.permissions }) });
  }

  async function lookup(input) {
    const env = environment(base);
    const result = await env.registry.lookup(env.project, input.operationId);
    env.guard();
    return { outcome: result, external: env.binding.external };
  }

  async function checkGroup(p, store, j, link) {
    const group = j.groups.find((g) => g.groupId === link?.groupId && g.scope === store.scope);
    if (!group) return blocked("NOT_FOUND");
    const owner = planningOwner(link, group);
    const result = await historyAccess(base, api, group.plan, group.actor, owner?.actorSource);
    if (result.status !== "READY") return result;
    requireMatch(links(root, p.profileHash, result.value.binding).scope === store.scope);
    return ready({ group, guard: result.value.guard });
  }

  async function readThread(id) {
    const thread = await desktop.read(id);
    requireMatch(id && thread.id === id && realpathSync(thread.cwd) === realpathSync(root));
    return thread;
  }

  async function open(id) {
    const p = await probe();
    if (!p.canOpen) return blocked("CODEX_UNAVAILABLE");
    const store = storeFor(p),
      j = store.read(),
      link = chat(j, id);
    const allowed = await checkGroup(p, store, j, link);
    if (allowed.status !== "READY") return allowed;
    if (!link.threadId) return blocked("NO_CHAT");
    await readThread(link.threadId);
    requireMatch((await verify(p, store)).canOpen);
    const fresh = await checkGroup(p, store, j, link);
    if (fresh.status !== "READY") return fresh;
    await allowed.value.guard();
    const latest = store.read(),
      current = chat(latest, id);
    requireMatch(current?.threadId === link.threadId);
    if (p.permissions) {
      const operationId = randomUUID();
      store.change(latest.version, (draft) => reserveOpening(draft, chat(draft, id), operationId));
      try {
        await desktop.open(link.threadId);
      } finally {
        await store.finishOpening(id, operationId);
      }
    } else await desktop.open(link.threadId);
    return ready({ opened: true });
  }

  async function reconcile({ plan, actor:explicit, requestId }) {
    const { actor, guardActor } = actorContext(base, explicit);
    if (!uuid(requestId)) return blocked("INVALID_TARGET");
    const p = await probe();
    if (!validHash(p.profileHash)) return blocked("CODEX_UNAVAILABLE");
    const allowed = await historyAccess(base, api, plan, actor);
    if (allowed.status !== "READY") return allowed;
    const store = links(root, p.profileHash, allowed.value.binding);
    await verify(p, store);
    const fresh = await historyAccess(base, api, plan, actor);
    if (fresh.status !== "READY") return fresh;
    await allowed.value.guard();
    guardActor();
    const journal = store.read();
    const existing = record(journal, requestId);
    if (existing) {
      const { groupId } = chat(journal, existing.linkId);
      requireMatch(journal.groups.some((g) =>
        g.groupId === groupId && g.scope === store.scope && g.plan === plan && g.actor === actor));
    } else {
      const saved = previews.get(requestId);
      requireMatch(!saved || (saved.scope === store.scope && saved.target.plan === plan && saved.target.actor === actor));
      // send сверяет тот же просмотр непосредственно перед созданием записи журнала.
      previews.delete(requestId);
    }
    return ready({ recorded: !!existing });
  }

  async function send({ requestId, digest, acceptDesktopPermissions }) {
    const saved = previews.get(requestId);
    if (saved?.permissions && acceptDesktopPermissions !== true) return blocked("CODEX_PERMISSIONS_REQUIRED");
    const p = await probe();
    if (!validHash(p.profileHash)) return blocked("CODEX_UNAVAILABLE");
    const store = storeFor(p),
      j = store.read();
    async function replay(snapshot) {
      const existing = record(snapshot, requestId);
      requireMatch(existing && existing.digest === digest);
      if (existing.permissions && acceptDesktopPermissions !== true) return blocked("CODEX_PERMISSIONS_REQUIRED");
      const allowed = await checkGroup(p, store, snapshot, chat(snapshot, existing.linkId));
      if (allowed.status !== "READY") return allowed;
      await allowed.value.guard();
      if (existing.actorSource && existing.actorSource !== "explicit") {
        const current = actorContext(base);
        if (current.actor !== allowed.value.group.actor || current.actorSource !== existing.actorSource)
          return unknown("ACTOR_CHANGED");
      }
      return ready(view(existing));
    }
    if (record(j, requestId)) return replay(j);
    requireMatch(saved && saved.permissions === p.permissions && saved.digest === digest && saved.expires > Date.now());
    const { target, actorSource } = saved;
    const selectedActor = actorContext(base, actorSource === "explicit" ? target.actor : undefined);
    if (selectedActor.actor !== target.actor || selectedActor.actorSource !== actorSource) {
      previews.delete(requestId);
      return blocked("ACTOR_CHANGED");
    }
    if (!enabled(p, target)) return blocked("CODEX_UNAVAILABLE");
    const result = await admission(target, requestId, actorSource);
    if (result.status !== "READY") return result;
    const a = result.value;
    const selected = selection(j, store.scope, target, requestId, a, canConfirmIntent(), p.permissions);
    if (selected.status !== "READY") return selected;
    requireMatch(selected.value === digest);
    await verify(p, store, target);
    const link = resolveLink(j, store.scope, target);
    if (link?.planning) {
      const state = await idle(p, store, link, target);
      if (state.status !== "READY") {
        previews.delete(requestId);
        return state;
      }
    }
    await a.guard();
    let reserved;
    try {
      requireMatch(previews.get(requestId) === saved && saved.expires > Date.now());
      reserved = store.change(j.version, (draft) => {
        reserve(draft, store.scope, target, { requestId, digest, permissions: p.permissions, actorSource, claimDigest:a.claimDigest, ...conditions(a) });
      });
    } catch (error) {
      if (error.message === "CONFLICT") return replay(store.read());
      throw error;
    }
    previews.delete(requestId);
    const row = record(reserved, requestId);
    // В случае длительной блокировки сохраняем подтверждение очереди
    // до первой успешной сверки в любом экземпляре этого процесса.
    const receipt = {};
    try {
      const result = await dispatch(p, store, target, row, a, receipt);
      // После отправки исход уже может быть записан. Не сбрасывать в UI
      // резерв запроса до сверки от имени первоначального исполнителя.
      try { selectedActor.guardActor(); }
      catch { return unknown("ACTOR_CHANGED"); }
      return result;
    } catch (error) {
      ended.set(row.clientUserMessageId, receipt);
      throw error;
    }
  }

  async function dispatch(p, store, target, r, a, receipt) {
    const { requestId, linkId } = r;
    let link = chat(store.read(), linkId);
    function save(action) {
      const j = store.read();
      const updated = store.change(j.version, (draft) => {
        const current = record(draft, requestId),
          currentLink = chat(draft, linkId);
        requireMatch(
          hash(current) === hash(r) && currentLink.state === "current" && currentLink.threadId === link.threadId,
        );
        current.updatedAt = now();
        action(current, currentLink);
      });
      r = record(updated, requestId);
      link = chat(updated, linkId);
    }
    const saveResult = (action) => persistResult(() => save(action));
    async function done(phase, reason, details) {
      await saveResult((row) => finish(Object.assign(row, details), phase, reason));
      return ready(view(r));
    }
    async function stopped(result) {
      const assigned = !!a.assignmentVersion;
      await done("failed", assigned ? "ASSIGNED_NOT_SENT" : result.reasons[0]);
      return assigned ? { ...result, reasons: ["ASSIGNED_NOT_SENT", ...result.reasons] } : result;
    }
    try {
      const switchIntent = !p.permissions && intentNeedsConfirmation(link, target);
      if (switchIntent) {
        await verify(p, store, target);
        await readThread(link.threadId);
        if ((await desktop.confirmIntent?.(link.threadId, target.intent)) !== true)
          return done("failed", "CODEX_INTENT_UNCONFIRMED");
      }
      if (a.claim) {
        const input = claimInput(target, r);
        if (link.planning) {
          const state = await idle(p, store, link, target);
          if (state.status !== "READY") return stopped(state);
        }
        await a.guard();
        save((row) => (row.phase = "claiming"));
        // Передаём явное имя только при разовом выборе. Для сверки результата
        // нужен уже нормализованный вход с определённым ID.
        const claim = r.actorSource === "explicit" ? input : { ...input, actor:undefined };
        let result = await api.managed.claim(claim).catch(() => null);
        if (result?.status === "BLOCKED") return done("failed", "CLAIM_BLOCKED");
        if (!claimed(input, result)) result = (await lookup(input)).outcome;
        if (!claimed(input, result)) return done("unknown", "CLAIM_UNCERTAIN");
        const after = await admission(target, requestId, r.actorSource);
        if (after.status !== "READY" || !owns(r, result, after.value)) return done("failed", "CLAIM_CHANGED");
        a = after.value;
        await saveResult((row) => Object.assign(row, conditions(a), { phase: "reserved" }));
      }
      if (!link.threadId) {
        await verify(p, store, target);
        await a.guard();
        save((row) => (row.phase = "creating"));
        const created = await desktop.create([target.plan, target.stage].filter(Boolean).join(" "), target.intent);
        requireMatch(created.id && realpathSync(created.cwd) === realpathSync(root));
        await saveResult((row, l) => {
          Object.assign(l, { threadId: created.id, threadIntent: p.permissions ?? target.intent, updatedAt: now() });
          row.phase = "opening";
        });
      } else {
        // После открытия прежние ограничения нельзя считать подтверждёнными,
        // даже если ответ Desktop или повторное чтение чата потеряны.
        save((row, l) => {
          row.phase = "opening";
          if ((switchIntent || p.permissions) && l.threadIntent !== "desktop-current")
            Object.assign(l, { threadIntent: p.permissions ?? "mixed", updatedAt: now() });
        });
      }
      if (link.planning) {
        const state = await idle(p, store, link, target);
        if (state.status !== "READY") return stopped(state);
      } else {
        await readThread(link.threadId);
        await verify(p, store, target);
      }
      await a.guard();
      await desktop.open(link.threadId);
      let previousTurnId;
      if (!link.planning) {
        await readThread(link.threadId);
        if (switchIntent) {
          if ((await desktop.confirmIntent?.(link.threadId, target.intent)) !== true)
            return done("failed", "CODEX_INTENT_UNCONFIRMED");
        }
        const { data: turns, nextCursor } = await desktop.turns(link.threadId);
        requireMatch(Array.isArray(turns) && turns.length <= 50 &&
          (turns.length ? uuid(turns[0]?.id) : nextCursor === null));
        previousTurnId = turns[0]?.id ?? null;
      }
      await verify(p, store, target);
      const final = await admission(target, requestId, r.actorSource);
      if (final.status !== "READY" || !matches(r, final.value))
        return done("failed", "ACCESS_CHANGED", { stale: true });
      // Пока внешний источник подтверждал ревью, Desktop мог сменить чат или профиль.
      if (link.planning) {
        const state = await idle(p, store, link, target);
        if (state.status !== "READY") return stopped(state);
        previousTurnId = state.value;
      } else {
        await readThread(link.threadId);
        await verify(p, store, target);
      }
      await final.value.guard();
      save((row) => Object.assign(row, { phase: "sending", previousTurnId }));
      const { queueId } = await desktop.enqueue(link.threadId, r.clientUserMessageId, final.value.text);
      requireMatch(typeof queueId === "string" && /^[^\s\x00-\x1f]{1,512}$/u.test(queueId));
      receipt.queueId = queueId;
      return done("queued", undefined, receipt);
    } catch {
      if (r.phase === "sending") return done("unknown", "QUEUE_UNCERTAIN");
      if (r.phase === "claiming") return done("unknown", "CLAIM_UNCERTAIN");
      if (r.phase === "creating") return done("unknown", "POSSIBLE_EMPTY_CHAT");
      if (link.planning) return stopped(unknown("CODEX_OBSERVATION"));
      return done("failed", a.assignmentVersion ? "ASSIGNED_NOT_SENT" : "NOT_SENT");
    }
  }

  async function recoverClaim(group, r, result) {
    const input = claimInput(group, r);
    const { outcome, external } = await lookup(input);
    // После остановки владельца локальная операция уже не может завершиться
    // позже. У внешнего реестра пустой ответ не исключает отложенный claim.
    if (outcome === null && external === false) return finish(r, "failed", "NOT_SENT");
    if (!claimed(input, outcome)) return finish(r, "unknown", "CLAIM_UNCERTAIN");
    if (result.status === "READY" && owns(r, outcome, result.value)) {
      Object.assign(r, conditions(result.value));
      finish(r, "failed", "ASSIGNED_NOT_SENT");
    } else finish(r, "failed", "CLAIM_CHANGED");
  }

  async function inspect(requestId, { includeExcerpt = false, check = false, dismiss } = {}) {
    const p = await probe();
    if (!validHash(p.profileHash)) return blocked("CODEX_UNAVAILABLE");
    const store = storeFor(p),
      j = store.read(),
      r = record(j, requestId);
    if (!r) return blocked("NOT_FOUND");
    const link = chat(j, r.linkId);
    const allowed = await checkGroup(p, store, j, link);
    if (allowed.status !== "READY") return allowed;
    const { group, guard } = allowed.value,
      target = targetOf(group, r);
    const active = activeOwner(r),
      phase = last(r);
    if (check && (r.intent !== "implement" || r.permissions !== p.permissions || !p.canImplement || !sending.includes(r.phase)))
      return blocked("NOT_ACTIVE");
    const decision = decisions.get(requestId);
    if (dismiss !== undefined)
      requireMatch(
        !active &&
          decision &&
          decision.digest === dismiss &&
          decision.expires > Date.now() &&
          decision.version === j.version &&
          r.phase === "unknown",
      );
    if (active && !check) return ready(view(r));
    const observe = sending.includes(phase) || (includeExcerpt && phase === "answered");
    const receipt = r.phase === "sending" ? ended.get(r.clientUserMessageId) : undefined;
    const seen =
      observe &&
      (await observation(
        {
          read: readThread,
          queue: (...args) => desktop.queue(...args),
          turns: (...args) => desktop.turns(...args),
          items: (...args) => desktop.items(...args),
        },
        { ...r, ...receipt },
        link,
        includeExcerpt,
      ));
    const result = await admission(target, requestId, r.actorSource);
    const stale = result.status !== "READY" || !matches(r, result.value);
    if (check) await readThread(link.threadId);
    await verify(p, store, check ? target : undefined);
    if (check) {
      await guard();
      if (stale || !seen.turnId || seen.view.phase !== "accepted") return blocked("NOT_ACTIVE");
      await result.value.guard();
      const latest = store.read();
      requireMatch(hash(record(latest, requestId)) === hash(r) &&
        link.state === "current" && hash(chat(latest, r.linkId)) === hash(link));
      return ready({ plan: group.plan, stage: r.stage, revision: r.revision, actor: group.actor });
    }
    const next = { ...r, ...receipt, stale };
    let canDismiss = false;
    if (isPending(r.phase)) {
      if (phase === "claiming") await recoverClaim(group, next, result);
      else if (phase === "creating") {
        finish(next, "unknown", "POSSIBLE_EMPTY_CHAT");
        canDismiss = true;
      } else if (observe) {
        const { view: v, queueId, turnId } = seen;
        if (queueId) next.queueId = queueId;
        if (turnId || seen.partialTurnId) next.turnId = turnId ?? seen.partialTurnId;
        if (turnId) next.turnVerified = true;
        if (v.phase !== "unknown") {
          finish(next, v.phase);
          next.observedAt = next.updatedAt = v.updatedAt;
        } else {
          finish(next, "unknown", v.reason);
          next.updatedAt = r.updatedAt;
        }
        canDismiss = v.phase === "unknown" && !next.turnId && !next.queueId;
      } else finish(next, "failed", r.assignmentVersion ? "ASSIGNED_NOT_SENT" : "NOT_SENT");
    }
    // Устаревший допуск к этапу не отменяет проверку права читать и менять журнал.
    const fresh = await checkGroup(p, store, j, link);
    if (fresh.status !== "READY") return fresh;
    await guard();
    if (dismiss !== undefined && canDismiss) finish(next, "dismissed");
    // Другие чаты могли измениться за время наблюдения. Для обычного обновления
    // сверяем запись под блокировкой, для снятия резерва ещё и версию журнала.
    const latest = store.read();
    const updated =
      hash(next) === hash(r)
        ? latest
        : store.change(latest.version, (draft) => {
            const current = record(draft, requestId);
            requireMatch(hash(current) === hash(r) && !activeOwner(current));
            if (dismiss !== undefined)
              requireMatch(
                current.phase === "unknown" &&
                  decisions.get(requestId) === decision &&
                  decision.version === draft.version &&
                  decision.digest === dismiss &&
                  decision.expires > Date.now(),
              );
            draft.requests[draft.requests.indexOf(current)] = next;
          });
    requireMatch(hash(record(updated, requestId)) === hash(next));
    ended.delete(r.clientUserMessageId);
    if (dismiss !== undefined) {
      if (decisions.get(requestId) === decision) decisions.delete(requestId);
      requireMatch(canDismiss);
    }
    const output = view(next);
    const excerpt = seen?.view?.excerpt;
    if (excerpt && !sensitive(excerpt)) {
      const text = excerpt.toLowerCase();
      const internal = [
        p.profileHash, link.threadId, next.clientUserMessageId, next.claimOperationId,
        next.queueId, next.turnId, next.previousTurnId, seen.queueId, seen.turnId, seen.partialTurnId,
      ];
      if (!internal.some((id) => id && text.includes(id.toLowerCase()))) output.excerpt = excerpt;
    }
    if (seen?.view?.reason) output.reason = seen.view.reason;
    if (canDismiss && dismiss === undefined) {
      output.dismissDigest = hash({ requestId, version: updated.version, nonce: randomUUID() });
      remember(decisions, requestId, { digest: output.dismissDigest, version: updated.version });
    }
    return ready(output);
  }

  // Восстановление при первом чтении после запуска. Отправку не продолжаем.
  const recovered = new Set();
  async function recover(p, store, groups) {
    const j = store.read();
    const ids = new Set(
      j.links
        .filter((l) => groups.some((g) => g.groupId === l.groupId && g.scope === store.scope))
        .map((l) => l.linkId),
    );
    for (const r of j.requests) {
      if (ids.has(r.linkId) && isPending(r.phase) && !activeOwner(r) && !recovered.has(r.requestId)) {
        const result = await safe(() => inspect(r.requestId));
        if (result.status === "READY") recovered.add(r.requestId);
      }
    }
    if (ids.size) await verify(p, store);
  }

  async function history(plan, explicit) {
    const { actor, guardActor } = actorContext(base, explicit);
    const p = await probe();
    if (!validHash(p.profileHash)) return blocked("CODEX_UNAVAILABLE");
    const allowed = await historyAccess(base, api, plan, actor);
    if (allowed.status !== "READY") return allowed;
    const store = links(root, p.profileHash, allowed.value.binding);
    const groups = store
      .read()
      .groups.filter((g) => g.scope === store.scope && g.plan === plan && g.actor === actor);
    await recover(p, store, groups);
    const fresh = await historyAccess(base, api, plan, actor);
    if (fresh.status !== "READY") return fresh;
    await allowed.value.guard();
    guardActor();
    const j = store.read();
    return ready(
      groups.map(({ mode, generation, groupId }) => ({
        mode,
        generation,
        links: j.links
          .filter((l) => l.groupId === groupId)
          .map(({ linkId, role, stage, state, threadId, planning }) => ({
            linkId,
            role,
            stage,
            state,
            canOpen: p.canOpen && !!threadId,
            ...(planning && planningOwner(chat(j, linkId), { plan, actor }) && { planning: true }),
            requests: j.requests
              .filter((r) => r.linkId === linkId)
              .map((r) => ({ ...view(r), intent: r.intent, stage: r.stage, revision: r.revision })),
          })),
      })),
    );
  }

  async function capabilities() {
    const p = await probe();
    const { profileHash, ...publicFields } = p;
    if (validHash(profileHash)) {
      const store = storeFor({ profileHash });
      await recover(p, store, store.read().groups);
    }
    return ready(publicFields);
  }
  return {
    capabilities: () => safe(capabilities),
    preview: (target) => safe(() => preview(target)),
    send: (input) => safe(() => send(input)),
    reconcile: (input) => safe(() => reconcile(input)),
    open: (id) => safe(() => open(id)),
    history: (plan, actor) => safe(() => history(plan, actor)),
    refresh: (id, includeExcerpt = false) => safe(() => inspect(id, { includeExcerpt })),
    check: (id) => safe(() => inspect(id, { check: true })),
    dismiss: (input) => safe(() => inspect(input.requestId, { dismiss: input.digest ?? null })),
  };
}
