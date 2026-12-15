import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { safe, stat } from "../config/roots.mjs";
import { claim, durable, gitIdentity, hash, syncDirectory } from "./git-files.mjs";

const maxBytes = 32 * 1024 * 1024;
const host = hash(hostname());
// Завершённый вызов мог не успеть записать снятие резерва. Только владелец
// этой операции может подтвердить её завершение при живом процессе.
const finishedOpenings = new Map();
function openingActive({ linkId, opening }) {
  return opening && ownerAlive(opening) && !(opening.ownerHost === host &&
    opening.ownerPid === process.pid && finishedOpenings.get(linkId) === opening.operationId);
}
const terminal = ["answered", "completed", "failed", "interrupted", "dismissed"];
const phases = ["reserved", "claiming", "creating", "opening", "sending", "queued", "accepted", "running", "unknown", ...terminal];
/** @param {import("../application/codex-types.js").Phase} phase */
export const isPending = phase => !terminal.includes(phase);
const digest = x => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const uuid = x => typeof x === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(x);
const id = x => typeof x === "string" && /^[^\s\x00-\x1f]{1,512}$/u.test(x);
const natural = x => Number.isSafeInteger(x) && x >= 0;
const positive = x => natural(x) && x > 0;
const time = x => typeof x === "string" && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const optional = check => x => x === undefined || check(x);
const phase = x => phases.includes(x);
const flag = x => typeof x === "boolean";
function ensure(ok) { if (!ok) throw Error("UNKNOWN"); }
function conflict() { throw Error("CONFLICT"); }

function check(row, fields) {
  ensure(row && Object.keys(row).every(key => Object.hasOwn(fields, key)));
  for (const [key, valid] of Object.entries(fields)) ensure(valid(row[key]));
}

const groupFields = {
  groupId: uuid, scope: digest, plan: id, actor: id, mode: x => ["single", "split"].includes(x),
  generation: positive, version: positive,
};
const linkFields = {
  planning: optional(x => x === true),
  groupId: uuid, linkId: uuid, role: x => ["stage", "main"].includes(x), stage: optional(id),
  threadIntent: optional(x => ["discuss", "implement", "mixed", "desktop-current"].includes(x)),
  opening: optional(x => x && typeof x === "object" && !Array.isArray(x)),
  threadId: optional(uuid), state: x => ["current", "history"].includes(x), updatedAt: time,
};
const requestFields = {
  permissions: optional(x => x === "desktop-current"),
  requestId: uuid, linkId: uuid, clientUserMessageId: uuid, claimOperationId: uuid,
  intent: x => ["discuss", "implement"].includes(x), stage: optional(id),
  revision: digest, digest, contentDigest: digest, eligibilityDigest: digest,
  actorSource: optional(x => ["explicit", "selected", "worktree"].includes(x)), claimDigest: optional(digest),
  head: optional(x => typeof x === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(x)),
  basis: optional(digest), registryVersion: optional(natural), assignmentVersion: optional(positive),
  phase, lastPhase: optional(phase), queueId: optional(id), turnId: optional(uuid),
  previousTurnId: optional(x => x === null || uuid(x)), turnVerified: optional(flag),
  ownerPid: optional(positive), ownerHost: optional(digest), stale: optional(flag),
  updatedAt: time, createdAt: time, observedAt: optional(time),
  reason: optional(x => typeof x === "string" && /^[A-Z0-9_]{1,128}$/.test(x)),
};

const keyOf = ({ scope, plan, actor }) => JSON.stringify([scope, plan, actor]);
function validate(journal) {
  check(journal, { format: x => x === 1, version: natural, groups: Array.isArray, links: Array.isArray,
    requests: Array.isArray, checksum: digest });
  const { checksum, ...body } = journal;
  ensure(hash(JSON.stringify(body)) === checksum);
  const groups = new Map(), latest = new Map(), byLink = new Map(), seen = new Set();
  function unique(key) { ensure(!seen.has(key)); seen.add(key); }
  for (const group of body.groups) {
    check(group, groupFields);
    unique(group.groupId);
    ensure(group.generation === (latest.get(keyOf(group))?.generation ?? 0) + 1);
    latest.set(keyOf(group), group);
    groups.set(group.groupId, group);
  }
  for (const link of body.links) {
    check(link, linkFields);
    unique(link.linkId);
    if (link.threadId) unique(link.threadId.toLowerCase());
    if (link.opening) {
      ensure(link.threadId && link.threadIntent === "desktop-current");
      check(link.opening, { operationId: uuid, ownerPid: positive, ownerHost: digest });
      unique(link.opening.operationId);
    }
    const group = groups.get(link.groupId);
    ensure(group && (link.role === "stage" ? group.mode === "split" && link.stage : !link.stage));
    if (link.planning) ensure(group.mode === "single" && link.role === "main" &&
      link.threadId && link.threadIntent === "desktop-current");
    if (link.state === "current") {
      ensure(group === latest.get(keyOf(group)));
      unique(JSON.stringify([link.groupId, link.stage]));
    }
    byLink.set(link.linkId, link);
  }
  for (const request of body.requests) {
    check(request, requestFields);
    ensure(!request.turnVerified || request.turnId);
    unique(request.requestId);
    unique(request.clientUserMessageId);
    unique(request.claimOperationId);
    const link = byLink.get(request.linkId);
    ensure(link && (request.intent === "implement" ? request.stage : !request.stage));
    ensure(link.role === "stage" ? link.stage === request.stage :
      groups.get(link.groupId).mode === "single" || request.intent === "discuss");
    if (isPending(request.phase)) {
      ensure(link.state === "current");
      unique("pending:" + link.linkId);
      if (request.intent === "implement") unique("implementation");
    }
  }
  return journal;
}

function seal(body) { return { ...body, checksum: hash(JSON.stringify(body)) }; }
function protect(action) {
  try { return action(); }
  catch (error) { if (error.message === "CONFLICT") throw error; throw Error("UNKNOWN", { cause: error }); }
}

// Повторяем только локальную фиксацию результата. Перед каждым внешним
// действием запись намерения должна пройти с первого раза.
export async function persistResult(save) {
  for (const wait of [0, 10, 30, 80, 160]) {
    if (wait) await delay(wait);
    try {
      return save();
    } catch (error) {
      if (!["CONFLICT", "UNKNOWN"].includes(error.message) || wait === 160) throw error;
    }
  }
}

// Неизвестный владелец не даёт разрешения на восстановление или снятие резерва.
export function ownerAlive({ ownerPid, ownerHost }) {
  if (ownerPid === undefined) return false;
  if (ownerHost !== host || !positive(ownerPid)) return true;
  try { process.kill(ownerPid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

/** @param {{project:string, source:string}|null} binding */
export function links(root, profileHash, binding = null) {
  ensure(digest(profileHash) && (binding === null || (id(binding.project) && id(binding.source))));
  const { clone, dir, location } = protect(() => gitIdentity(root));
  const scope = hash(JSON.stringify([clone, dir, location, realpathSync(root),
    binding ? [binding.project, binding.source] : "local-v2", profileHash]));

  function directory() {
    ensure(realpathSync(dir) === dir);
    const path = safe(dir, "planstage-codex"), info = stat(path);
    if (info) ensure(info.isDirectory() && !(info.mode & 0o077));
    return path;
  }
  function load() {
    const folder = directory(), file = safe(folder, "v1.json"), info = stat(file);
    const marker = safe(dir, "planstage-codex.registered"), anchor = stat(marker);
    if (!info) {
      ensure(!anchor);
      return seal({ format: 1, version: 0, groups: [], links: [], requests: [] });
    }
    ensure(anchor?.isFile() && anchor.nlink === 1 && anchor.size === 1 && readFileSync(marker, "utf8") === "1");
    ensure(info.isFile() && info.nlink === 1 && info.size <= maxBytes && (info.mode & 0o777) === 0o600);
    return validate(JSON.parse(readFileSync(file, "utf8")));
  }
  function change(expectedVersion, update) {
    return protect(() => {
      const folder = directory();
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      // rename на macOS может заменить пустой каталог, не проверив владельца.
      const lock = safe(directory(), "lock");
      if (stat(lock)) ensure(readdirSync(lock).length === 1);
      const release = claim(directory(), {atomicRelease:true});
      try {
        const draft = load();
        if (draft.version !== expectedVersion) conflict();
        const original = draft.checksum;
        ensure(!update(draft)?.then);
        delete draft.checksum;
        draft.version = expectedVersion + 1;
        const text = JSON.stringify(seal(draft));
        ensure(Buffer.byteLength(text) <= maxBytes);
        const result = validate(JSON.parse(text));
        const tmp = safe(folder, ".tmp-" + randomUUID());
        try {
          durable(tmp, text);
          ensure(load().checksum === original);
          // Регистрация переживает утрату каталога журнала вместе с резервом.
          if (!expectedVersion) {
            durable(safe(dir, "planstage-codex.registered"), "1");
            syncDirectory(dir);
          }
          renameSync(tmp, safe(folder, "v1.json"));
          syncDirectory(folder);
          if (finishedOpenings.size) {
            for (const link of result.links) {
              if (!link.opening) finishedOpenings.delete(link.linkId);
            }
          }
        } finally { if (stat(tmp)) unlinkSync(tmp); }
        return result;
      } finally { release(); }
    });
  }
  async function finishOpening(linkId, operationId) {
    try {
      await persistResult(() => change(protect(load).version, draft => {
        const link = draft.links.find(l => l.linkId === linkId);
        if (link?.opening?.operationId !== operationId) conflict();
        delete link.opening;
      }));
    } catch (error) {
      finishedOpenings.set(linkId, operationId);
      throw error;
    }
  }
  return { scope, read: () => protect(load), change, finishOpening };
}

function latestGroup(journal, scope, target) {
  return journal.groups.findLast(g => g.scope === scope && g.plan === target.plan && g.actor === target.actor);
}

// Стабильные идентификаторы уже сохранены в planning. При повторе после
// сбоя распознаём исходную ссылку, не меняя ни её, ни историю поручений.
export function attachPlanningChat(journal, scope, { plan, actor, threadId, groupId, linkId }) {
  const group = journal.groups.find(g => g.groupId === groupId);
  const link = journal.links.find(l => l.linkId === linkId);
  if (group || link) {
    if (group?.scope === scope && group.plan === plan && group.actor === actor && group.mode === "single" &&
        link?.groupId === groupId && link.planning && link.role === "main" && link.state === "current" &&
        link.threadId === threadId && link.threadIntent === "desktop-current") return;
    conflict();
  }
  if (journal.groups.some(g => g.scope === scope && g.plan === plan) ||
      journal.links.some(l => l.threadId?.toLowerCase() === threadId.toLowerCase())) conflict();
  journal.groups.push({ groupId, scope, plan, actor, mode: "single", generation: 1, version: 1 });
  journal.links.push({ groupId, linkId, threadId, role: "main", state: "current", planning: true,
    threadIntent: "desktop-current", updatedAt: new Date().toISOString() });
}

// Резерв живёт в журнале, файловая блокировка не удерживается при вызове Desktop.
export function reserveOpening(journal, link, operationId) {
  if (openingActive(link)) conflict();
  if (journal.requests.some(r => r.linkId === link.linkId && !r.permissions && isPending(r.phase))) conflict();
  // Сохраняем даже при потере ответа. Старый читатель не должен принять такой
  // split-чат за чат с подтверждёнными ограничениями.
  link.threadIntent = "desktop-current";
  link.updatedAt = new Date().toISOString();
  link.opening = { operationId, ownerPid: process.pid, ownerHost: host };
}

/** @param {import("../application/codex-types.js").Target} target */
export function resolveLink(journal, scope, target) {
  const group = latestGroup(journal, scope, target);
  if (!group || group.mode !== target.mode || target.newChat) return null;
  const stage = target.mode === "split" ? target.stage : undefined;
  return journal.links.find(link => link.groupId === group.groupId && link.state === "current" &&
    link.stage === stage && (target.linkId === undefined || target.linkId === link.linkId)) ?? null;
}

/** Вызывать только в синхронном change после подтверждения.
 * @param {import("../application/codex-types.js").Target} target */
export function reserve(journal, scope, target, details) {
  let group = latestGroup(journal, scope, target);
  let link = resolveLink(journal, scope, target);
  if (target.linkId !== undefined && !link) conflict();
  const { mode, plan, actor, intent, stage } = target;
  const next = !group || group.mode !== mode || (target.newChat && mode === "single");
  const separate = mode === "split" && stage !== undefined;
  const affected = journal.links.filter(l => l.groupId === group?.groupId && l.state === "current" &&
    (next || l.stage === (separate ? stage : undefined)));
  for (const current of affected) {
    if (!current.opening) continue;
    if (openingActive(current)) conflict();
    delete current.opening;
  }
  const busy = new Set(affected.map(l => l.linkId));
  if (journal.requests.some(r => r.requestId === details.requestId ||
    (isPending(r.phase) && (busy.has(r.linkId) || (r.intent === "implement" && intent === "implement"))))) conflict();
  const updatedAt = new Date().toISOString();
  if (!link) {
    for (const old of affected) Object.assign(old, { state: "history", updatedAt });
    if (next) {
      group = { groupId: randomUUID(), scope, plan, actor, mode, generation: (group?.generation ?? 0) + 1, version: 0 };
      journal.groups.push(group);
    }
    link = { linkId: randomUUID(), groupId: group.groupId, role: separate ? "stage" : "main",
      stage: separate ? stage : undefined, state: "current", updatedAt };
    journal.links.push(link);
  }
  group.version++;
  const request = { ...details, linkId: link.linkId, intent, stage, phase: "reserved",
    ownerPid: process.pid, ownerHost: host, clientUserMessageId: randomUUID(), claimOperationId: randomUUID(),
    createdAt: updatedAt, updatedAt };
  journal.requests.push(request);
  return { link, request };
}
