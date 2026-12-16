import { isPending } from "../storage/codex-links.mjs";
import { blocked, unknown } from "./enroll.mjs";
export { isPending };

function requireMatch(condition) {
  if (!condition) throw Error("CODEX_OBSERVATION");
}

async function* entries(load, deadline) {
  const seen = new Set();
  let cursor;
  for (let page = 0; page < 20; page++) {
    requireMatch(performance.now() < deadline);
    const { data, nextCursor } = await load(cursor);
    requireMatch(Array.isArray(data) && data.length <= 50);
    yield* data;
    if (nextCursor === null) return;
    requireMatch(typeof nextCursor === "string" && nextCursor.trim() && !seen.has(nextCursor));
    seen.add(nextCursor);
    cursor = nextCursor;
  }
  throw Error("CODEX_LIMIT");
}

/** @param {Pick<import("./codex-types.js").Desktop,"queue">} desktop
 * @param {string} threadId
 * @returns {Promise<import("./codex-types.js").Result<void>>} */
export async function checkPlanningQueue(desktop, threadId, deadline = performance.now() + 15000) {
  try {
    const queue = new Set();
    for await (const entry of entries(cursor => desktop.queue(threadId, cursor), deadline)) {
      requireMatch(typeof entry.id === "string" && entry.id.trim() && !queue.has(entry.id) &&
        typeof entry.clientUserMessageId === "string" && entry.clientUserMessageId.trim());
      queue.add(entry.id);
    }
    if (queue.size) return blocked("CODEX_BUSY");
    requireMatch(performance.now() < deadline);
    return { status: "READY", value: undefined };
  } catch {
    return unknown("CODEX_OBSERVATION");
  }
}

// Только для нового поручения в исходном чате. Во время planning create
// и codex check вызывающий ход, напротив, ещё может выполняться.
/** @param {Pick<import("./codex-types.js").Desktop,"read"|"queue"|"turns">} desktop
 * @param {string} threadId
 * @returns {Promise<import("./codex-types.js").Result<void>>} */
export async function checkPlanningChatIdle(desktop, threadId) {
  const deadline = performance.now() + 15000;
  try {
    const thread = await desktop.read(threadId);
    requireMatch(thread.id === threadId);
    if (thread.status.type === "active") return blocked("CODEX_BUSY");
    requireMatch(thread.status.type === "idle");
    const queue = await checkPlanningQueue(desktop, threadId, deadline);
    if (queue.status !== "READY") return queue;
    // turns отсортирован от новых к старым. У обсуждения может быть
    // несколько ходов, поэтому исходный turnId не подходит.
    const turns = async cursor => {
      const page = await desktop.turns(threadId, cursor);
      requireMatch(page.nextCursor === null || (typeof page.nextCursor === "string" &&
        page.nextCursor.trim() && page.nextCursor !== cursor));
      requireMatch(new Set(page.data.map(turn => turn.id)).size === page.data.length);
      // Активный ход за более новым завершённым противоречит порядку
      // истории. Из такой страницы нельзя заключать, что чат свободен.
      requireMatch(page.data.slice(1).every(turn => ["completed", "failed", "interrupted"].includes(turn.status)));
      return page;
    };
    for await (const turn of entries(turns, deadline)) {
      requireMatch(typeof turn.id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(turn.id));
      if (turn.status === "inProgress" && turn.completedAt === null) return blocked("CODEX_BUSY");
      requireMatch(turn.status === "completed" && Number.isSafeInteger(turn.completedAt) &&
        turn.completedAt > 0 && performance.now() < deadline);
      return { status: "READY", value: undefined };
    }
  } catch { /* Нет подтверждения, что обсуждение завершено. */ }
  return unknown("CODEX_OBSERVATION");
}

async function history(adapter, threadId, request, evidence, deadline) {
  let match;
  const phase = request.phase === "unknown" ? request.lastPhase : request.phase;
  const verified = request.turnVerified || (request.observedAt && ["accepted", "running", "answered"].includes(phase));
  const pinned = verified ? request.turnId : undefined;
  const seen = new Set();
  for await (const turn of entries((cursor) => adapter.turns(threadId, cursor), deadline)) {
    requireMatch(turn.id && !seen.has(turn.id));
    seen.add(turn.id);
    // Очередь начинает новый ход. Старые ходы предшествуют этому clientId.
    if (turn.id === request.previousTurnId) break;
    if (pinned && turn.id !== pinned) continue;
    let found = false,
      text;
    for await (const entry of entries((cursor) => adapter.items(threadId, turn.id, cursor), deadline)) {
      requireMatch(entry.turnId === turn.id);
      const { item } = entry;
      if (item.type === "userMessage" && item.clientId === request.clientUserMessageId) {
        requireMatch(!match && !found && (!request.turnId || request.turnId === turn.id));
        evidence.partialTurnId = turn.id;
        found = true;
      }
      if (item.type === "agentMessage" && item.phase === "final_answer" && item.text.trim()) text = item.text;
    }
    if (found) match = { turn, text };
    if (pinned) break;
  }
  return match;
}

function outcome({ status, completedAt }, text) {
  if (status === "completed") return text ? "answered" : "completed";
  if (status === "failed") return "failed";
  if (status === "interrupted" && Number.isSafeInteger(completedAt) && completedAt > 0) return "interrupted";
  requireMatch(status === "inProgress" || status === "interrupted");
  return "accepted";
}

/**
 * Only a successful, fresh userMessage match yields a turnId. Callers must
 * recheck access and the journal version before applying an observation.
 * @param {import("./codex-types.js").Desktop} adapter
 * @returns {Promise<{view:import("./codex-types.js").View,turnId?:string,partialTurnId?:string,queueId?:string}>}
 */
export async function observation(adapter, request, link, includeExcerpt = false) {
  const { requestId, linkId, updatedAt, phase } = request;
  const saved = { requestId, linkId, updatedAt, phase, stale: request.stale === true };
  const pending = isPending(phase);
  if (!pending && (!includeExcerpt || phase !== "answered")) return { view: saved };
  const evidence = {};
  const deadline = performance.now() + 15000;
  try {
    const { threadId } = link;
    // The root-bound adapter validates cwd during read.
    requireMatch(threadId && request.clientUserMessageId && link.linkId === linkId);
    requireMatch((await adapter.read(threadId)).id === threadId);
    let queueId;
    for await (const entry of entries((cursor) => adapter.queue(threadId, cursor), deadline)) {
      if (entry.clientUserMessageId !== request.clientUserMessageId) continue;
      requireMatch(entry.id && !queueId && (!request.queueId || request.queueId === entry.id));
      evidence.queueId = queueId = entry.id;
    }
    const match = await history(adapter, threadId, request, evidence, deadline);
    const now = new Date().toISOString();
    if (!match) {
      requireMatch(!request.turnId && pending && (queueId || request.queueId || phase === "queued"));
      return {
        view: { ...saved, phase: "queued", updatedAt: queueId ? now : updatedAt },
        ...(queueId && { queueId }),
      };
    }
    const { turn, text } = match;
    const next = outcome(turn, text);
    requireMatch(pending || next === phase);
    const view = { ...saved, phase: next, updatedAt: now };
    if (next === "answered" && includeExcerpt) view.excerpt = Array.from(text).slice(0, 1000).join("");
    return { view, turnId: turn.id, ...(queueId && { queueId }) };
  } catch {
    // Частичное совпадение запрещает снятие резерва, но не разрешает работу.
    return { ...evidence, view: { ...saved, phase: pending ? "unknown" : phase, reason: "CODEX_OBSERVATION" } };
  }
}

/** @param {import("./codex-types.js").Desktop} adapter
 * @returns {Promise<import("./codex-types.js").View>} */
export async function observe(adapter, request, link, includeExcerpt = false) {
  return (await observation(adapter, request, link, includeExcerpt)).view;
}
