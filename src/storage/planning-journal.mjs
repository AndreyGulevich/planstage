import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { actorId } from "../core/composition.js";
import { snapshotDigest } from "../core/delivery.js";
import { ownerAlive } from "./codex-links.mjs";
import { claim, durable, gitIdentity, hash, syncDirectory, worktreeKey } from "./git-files.mjs";
import { readBinding } from "./git-registry.js";

/** @typedef {{id:string, expectedVersion:number}} Registration */
/** @typedef {{operationId:string, inputDigest:string, planId:string, revision:string,
 * issueSection:"passport"|"goal", issueDigest:string, registration?:Registration}} PlanningWriteAttempt */
/** @typedef {{inputHash:string, contextDigest:string, builderDigest:string}} CandidateProof */
/** @typedef {"reserved"|"creating"|"opening"|"sending"|"queued"|"matched"|"previewed"|
 * "writing"|"created"|"linked"|"cancelled"} KnownPhase */
/** @typedef {KnownPhase|"unknown"} PlanningPhase */
/** @typedef {{requestId:string, actor:string, actorSource:"worktree"|"selected", actorDigest:string,
 * ownerScopeDigest:string, desktopDigest:string, scopeDigest:string, contextDigest:string, constraintsDigest:string,
 * digest:string, intentDigest:string, clientUserMessageId?:string}} PlanningReservation */
/** @typedef {PlanningReservation & {clientUserMessageId:string, rowVersion:number, phase:PlanningPhase,
 * lastPhase?:KnownPhase, ownerPid?:number, ownerHost?:string, createdAt:number, updatedAt:number, sentAt?:number,
 * threadId?:string, previousTurnId?:string|null, turnId?:string, queueId?:string, reason?:string,
 * candidateGeneration:number, candidateProof?:CandidateProof, attempt?:PlanningWriteAttempt,
 * previousOperationIds?:string[], groupId?:string, linkId?:string}} PlanningRow */
/** @typedef {Pick<PlanningReservation,"requestId"|"actor"|"actorSource"|"actorDigest"|"ownerScopeDigest"|"digest"> &
 * {expires:number}} PlanningCheck */
/** @typedef {{version:number, rows:PlanningRow[], checking?:PlanningCheck[]}} Snapshot */

const transitions = {
  reserved: ["creating", "cancelled", "unknown"],
  creating: ["opening", "cancelled", "unknown"],
  opening: ["sending", "cancelled", "unknown"],
  sending: ["queued", "matched", "cancelled", "unknown"],
  queued: ["matched", "cancelled", "unknown"],
  matched: ["previewed", "cancelled", "unknown"],
  previewed: ["matched", "writing", "cancelled", "unknown"],
  writing: ["matched", "created", "unknown"],
  created: ["linked"],
  linked: [],
  cancelled: [],
};
const hasThread = new Set(["opening", "sending", "queued", "matched", "previewed", "writing", "created", "linked"]);
const hasSent = new Set(["sending", "queued", "matched", "previewed", "writing", "created", "linked"]);
const hasMatched = new Set(["matched", "previewed", "writing", "created", "linked"]);
const writingOrCreated = new Set(["writing", "created", "linked"]);
const startsDesktopAction = new Set(["creating", "opening", "sending"]);
const canExpire = new Set(["reserved", "queued", "matched", "previewed", "created", "linked"]);
const maxBytes = 32 * 1024 * 1024;
const folderName = "planstage-planning";
const markerName = folderName + ".registered";
const ttl = 86_400_000;

const sha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => natural(value) && value > 0;
const optional = check => value => value === undefined || check(value);
const knownPhase = value => typeof value === "string" && Object.hasOwn(transitions, value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const origin = row => row.lastPhase ?? row.phase;

function ensure(ok) { if (!ok) throw Error("UNKNOWN"); }

function protect(action) {
  try { return action(); }
  catch (error) {
    if (error.message === "CONFLICT") throw error;
    throw Error("UNKNOWN", { cause: error });
  }
}

function check(value, fields) {
  ensure(value && Object.getPrototypeOf(value) === Object.prototype);
  ensure(Reflect.ownKeys(value).every(key => Object.hasOwn(fields, key)));
  for (const [key, valid] of Object.entries(fields)) ensure(valid(value[key]));
  return true;
}

const reservationFields = {
  requestId: uuid, actor: actorId, actorSource: value => ["worktree", "selected"].includes(value),
  actorDigest: sha256, ownerScopeDigest: sha256, desktopDigest: sha256, scopeDigest: sha256,
  contextDigest: sha256, constraintsDigest: sha256, digest: sha256, intentDigest: sha256,
  clientUserMessageId: optional(uuid),
};
const attemptFields = {
  operationId: uuid, inputDigest: sha256, planId: value => typeof value === "string" && /^PLAN-\d{8}-[A-Z0-9-]+$/.test(value),
  revision: sha256, issueSection: value => ["passport", "goal"].includes(value), issueDigest: sha256,
  registration: optional(value => check(value, {
    id: value => typeof value === "string" && /^open:[\da-f]{64}$/.test(value),
    expectedVersion: natural,
  })),
};
const rowFields = {
  ...reservationFields, clientUserMessageId: uuid,
  rowVersion: positive, phase: value => value === "unknown" || knownPhase(value), lastPhase: optional(knownPhase),
  ownerPid: optional(positive), ownerHost: optional(sha256), createdAt: natural, updatedAt: natural, sentAt: optional(natural),
  threadId: optional(uuid), previousTurnId: optional(value => value === null || uuid(value)), turnId: optional(uuid),
  queueId: optional(value => typeof value === "string" && /^[^\s\x00-\x1f]{1,512}$/u.test(value)),
  reason: optional(value => typeof value === "string" && /^[A-Z0-9_]{1,128}$/.test(value)),
  candidateGeneration: natural,
  candidateProof: optional(value => check(value, { inputHash: sha256, contextDigest: sha256, builderDigest: sha256 })),
  attempt: optional(value => check(value, attemptFields)),
  previousOperationIds: optional(value => Array.isArray(value) && value.every(uuid)),
  groupId: optional(uuid), linkId: optional(uuid),
};

function validateRow(row) {
  check(row, rowFields);
  const phase = origin(row), unknown = row.phase === "unknown";
  ensure(unknown === (row.lastPhase !== undefined) && (!unknown || transitions[phase].includes("unknown")));
  ensure((row.ownerPid === undefined) === (row.ownerHost === undefined));
  ensure(row.phase !== "reserved" || row.ownerPid !== undefined);
  ensure(row.createdAt <= row.updatedAt && (row.sentAt === undefined || row.createdAt <= row.sentAt && row.sentAt <= row.updatedAt));
  ensure(!hasThread.has(phase) || row.threadId);
  if (phase !== "cancelled") {
    ensure(hasSent.has(phase) === (row.sentAt !== undefined));
    ensure(hasMatched.has(phase) === (row.turnId !== undefined));
  }
  ensure(row.sentAt !== undefined || row.previousTurnId === undefined && row.queueId === undefined);
  ensure(!row.candidateGeneration || hasMatched.has(phase) || phase === "cancelled");
  ensure(!!row.candidateProof === (phase === "previewed" || writingOrCreated.has(phase)));
  ensure(!row.candidateProof || row.candidateGeneration > 0);
  ensure(!!row.attempt === writingOrCreated.has(phase));
  if (row.attempt?.registration) {
    ensure(row.attempt.registration.id === "open:" + snapshotDigest(row.attempt.operationId));
  }
  ensure((!row.groupId) === (!row.linkId));
  ensure(!row.groupId || phase === "created" || phase === "linked");
  ensure(phase !== "linked" || row.groupId);
}

function validateSnapshot(snapshot) {
  check(snapshot, { version: natural, rows: Array.isArray, checking: optional(Array.isArray) });
  const seen = new Set();
  function unique(value) {
    if (!value) return;
    const key = value.toLowerCase();
    ensure(!seen.has(key));
    seen.add(key);
  }
  for (const pending of snapshot.checking ?? []) {
    check(pending, {
      requestId: uuid, actor: actorId, actorSource: reservationFields.actorSource, actorDigest: sha256,
      ownerScopeDigest: sha256, digest: sha256, expires: positive,
    });
    unique(pending.requestId);
  }
  for (const row of snapshot.rows) {
    validateRow(row);
    ensure(row.rowVersion <= snapshot.version);
    for (const id of [row.requestId, row.clientUserMessageId, row.threadId, row.attempt?.operationId,
      row.groupId, row.linkId, ...(row.previousOperationIds ?? [])]) unique(id);
  }
}

function canRelease(row, now) {
  return row.phase === "cancelled" ||
    canExpire.has(row.phase) && expiredPlanning(row, now) && !ownerAlive(row);
}

function sameIntent(a, b) {
  return a.actor === b.actor && a.intentDigest === b.intentDigest;
}

function checkChange(before, after) {
  const phase = origin(before);
  for (const key of [...Object.keys(reservationFields), "createdAt", "rowVersion"])
    ensure(before[key] === after[key]);
  for (const key of ["threadId", "sentAt", "previousTurnId", "turnId", "queueId", "groupId", "linkId"])
    ensure(before[key] === undefined || before[key] === after[key]);
  ensure(before.updatedAt <= after.updatedAt);
  ensure(before.phase !== "cancelled" && before.phase !== "linked");
  ensure(after.phase === phase || transitions[phase].includes(after.phase));
  ensure(after.lastPhase === undefined || after.lastPhase === phase);
  if (after.phase !== before.phase && startsDesktopAction.has(after.phase))
    ensure(!expiredPlanning(before, after.updatedAt));
  ensure(after.sentAt === before.sentAt || after.phase === "sending" && after.sentAt === after.updatedAt);
  // Поздний ответ создания может дать ID для сверки даже после утраты допуска к открытию.
  ensure(after.threadId === before.threadId ||
    phase === "creating" && (after.phase === "opening" || after.phase === "unknown"));
  ensure(after.candidateGeneration === before.candidateGeneration ||
    after.candidateGeneration === before.candidateGeneration + 1 &&
    (phase === "matched" || phase === "previewed") && after.phase === "matched" && !after.candidateProof);
  if (after.candidateProof && !same(before.candidateProof, after.candidateProof)) {
    ensure(phase === "matched" && after.phase === "previewed" && after.candidateGeneration === before.candidateGeneration);
  }
  if (after.phase === "writing" && phase !== "writing")
    ensure(phase === "previewed" && !expiredPlanning(before, after.updatedAt) && !after.attempt?.registration);
  const priorIds = before.previousOperationIds ?? [];
  if (before.attempt && !after.attempt) {
    ensure(phase === "writing" && after.phase === "matched");
    ensure(same(after.previousOperationIds, [...priorIds, before.attempt.operationId]));
  } else {
    ensure(same(after.previousOperationIds ?? [], priorIds));
    if (before.attempt) {
      const { registration, ...attempt } = before.attempt;
      const { registration: nextRegistration, ...nextAttempt } = after.attempt;
      ensure(same(attempt, nextAttempt) && (!registration || same(registration, nextRegistration)));
      if (!same(registration, nextRegistration)) ensure(phase === "writing" && after.phase === "writing");
    }
  }
}

function nextSnapshot(current, draft) {
  check(draft, { version: value => value === current.version, rows: Array.isArray, checking: optional(Array.isArray) });
  ensure(draft.rows.length >= current.rows.length);
  for (const [i, row] of draft.rows.entries()) {
    validateRow(row);
    const before = current.rows[i];
    if (before) {
      if (!same(before, row)) {
        checkChange(before, row);
        row.rowVersion++;
      }
    } else {
      ensure(row.phase === "reserved" && row.rowVersion === 1 && row.createdAt === row.updatedAt &&
        row.candidateGeneration === 0 && !row.threadId && !row.reason && !row.previousOperationIds?.length);
      for (const other of draft.rows.slice(0, i)) {
        if (!sameIntent(row, other)) continue;
        ensure(other.phase === "cancelled" ||
          (other.phase === "created" || other.phase === "linked") && canRelease(other, row.createdAt));
      }
    }
  }
  if (same(current, draft)) return current;
  draft.version++;
  validateSnapshot(draft);
  return draft;
}

/** @returns {{ownerPid:number, ownerHost:string}} */
export function planningOwner() {
  return { ownerPid: process.pid, ownerHost: hash(hostname()) };
}

/** @param {PlanningRow} row @param {number} nowMs */
export function expiredPlanning(row, nowMs) {
  ensure(natural(nowMs));
  return nowMs - (row.sentAt ?? row.createdAt) >= ttl;
}

// Метка допускает отзыв из другого процесса, но не занимает намерение и не содержит текста.
/** @param {Snapshot} draft @param {PlanningReservation} input @param {number} expires @param {number} nowMs */
export function startPlanningCheck(draft,input,expires,nowMs) {
  check(input,reservationFields);
  ensure(natural(nowMs) && positive(expires) && expires<=nowMs+300000);
  const {requestId,actor,actorSource,actorDigest,ownerScopeDigest,digest} = input;
  draft.checking = (draft.checking ?? []).filter(entry=>entry.expires>nowMs);
  if (expires<=nowMs || draft.checking.some(entry=>entry.requestId===requestId)) throw Error("CONFLICT");
  draft.checking.push({requestId,actor,actorSource,actorDigest,ownerScopeDigest,digest,expires});
}

/** @param {Snapshot} draft @param {string} requestId @returns {PlanningCheck} */
export function takePlanningCheck(draft,requestId) {
  const index = draft.checking?.findIndex(entry=>entry.requestId===requestId) ?? -1;
  if (index<0) throw Error("CONFLICT");
  const [entry] = draft.checking.splice(index,1);
  if (!draft.checking.length) delete draft.checking;
  return entry;
}

/** @param {Snapshot} draft @param {PlanningReservation} input @param {number} nowMs */
export function reservePlanning(draft, input, nowMs) {
  check(input, reservationFields);
  ensure(natural(nowMs));
  const existing = draft.rows.find(row => row.requestId.toLowerCase() === input.requestId.toLowerCase());
  if (existing) {
    if (existing.digest !== input.digest) throw Error("CONFLICT");
    return;
  }
  const duplicates = draft.rows.filter(row => sameIntent(row, input));
  if (duplicates.some(row => !canRelease(row, nowMs))) throw Error("CONFLICT");
  for (const row of duplicates) {
    if (!["cancelled", "created", "linked"].includes(row.phase)) cancelPlanning(draft, row.requestId, nowMs);
  }
  draft.rows.push({
    ...input, clientUserMessageId: input.clientUserMessageId ?? randomUUID(),
    phase: "reserved", rowVersion: 1, candidateGeneration: 0, ...planningOwner(),
    createdAt: nowMs, updatedAt: nowMs,
  });
}

/** @param {Snapshot} draft @param {string} requestId @param {number} nowMs */
export function cancelPlanning(draft, requestId, nowMs) {
  ensure(uuid(requestId) && natural(nowMs));
  const row = draft.rows.find(row => row.requestId.toLowerCase() === requestId.toLowerCase());
  if (!row) throw Error("CONFLICT");
  if (row.phase === "cancelled" || writingOrCreated.has(origin(row))) return;
  row.phase = "cancelled";
  row.updatedAt = nowMs;
  delete row.lastPhase;
  delete row.candidateProof;
  delete row.ownerPid;
  delete row.ownerHost;
}

/** @param {string} root @returns {{dir:string, scope:string}} */
function area(root) {
  const identity = gitIdentity(root), binding = readBinding(root);
  ensure(binding && binding.format === 3);
  const { dir, clone } = identity;
  return { dir, scope: hash(JSON.stringify([clone, worktreeKey(identity), realpathSync(root), binding.project, binding.source])) };
}

// Ручные операции могут использовать реестр без установленной привязки.
// Только полное отсутствие следов позволяет обойти чтение журнала.
export function hasPlanningOperation(lock,id) {
  lock.check();
  const dir = dirname(lock.journal);
  if (!stat(safe(dir,folderName)) && !stat(safe(dir,markerName))) return false;
  const {rows} = planningJournal(lock.root).read();
  return rows.some(row=>row.attempt?.operationId===id || row.previousOperationIds?.includes(id));
}

/** @param {string} root */
export function planningJournal(root) {
  const { dir, scope } = protect(() => area(root));

  function directory() {
    ensure(area(root).scope === scope);
    const path = safe(dir, folderName), info = stat(path);
    if (info) ensure(info.isDirectory() && !(info.mode & 0o077));
    return path;
  }

  function load() {
    const folder = directory(), file = safe(folder, "v1.json"), info = stat(file);
    const marker = safe(dir, markerName), anchor = stat(marker);
    if (!info) {
      ensure(!anchor);
      return { checksum: null, snapshot: { version: 0, rows: [] } };
    }
    ensure(anchor?.isFile() && anchor.nlink === 1 && anchor.size === 64 && (anchor.mode & 0o777) === 0o600 &&
      readFileSync(marker, "utf8") === scope);
    ensure(info.isFile() && info.nlink === 1 && info.size <= maxBytes && (info.mode & 0o777) === 0o600);
    const value = JSON.parse(readFileSync(file, "utf8"));
    check(value, { format: value => value === 1, scope: value => value === scope, snapshot: value => !!value, checksum: sha256 });
    const { checksum, ...body } = value;
    ensure(body.snapshot.version > 0 && hash(JSON.stringify(body)) === checksum);
    validateSnapshot(body.snapshot);
    return { checksum, snapshot: body.snapshot };
  }

  /** @param {number} expectedVersion @param {(draft:Snapshot)=>void} mutate @returns {Snapshot} */
  function change(expectedVersion, mutate) {
    return protect(() => {
      ensure(natural(expectedVersion));
      const folder = directory();
      mkdirSync(folder, { mode: 0o700, recursive: true });
      const lock = safe(directory(), "lock");
      // rename может заменить пустой каталог, минуя проверку владельца в claim.
      if (stat(lock)) ensure(readdirSync(lock).length === 1);
      const release = claim(folder, { atomicRelease: true });
      try {
        const { checksum, snapshot } = load();
        if (snapshot.version !== expectedVersion) throw Error("CONFLICT");
        const draft = structuredClone(snapshot);
        const returned = mutate(draft);
        ensure(!returned?.then);
        const next = nextSnapshot(snapshot, draft);
        if (next === snapshot) return snapshot;
        const body = { format: 1, scope, snapshot: next };
        const content = JSON.stringify({ ...body, checksum: hash(JSON.stringify(body)) });
        ensure(Buffer.byteLength(content) <= maxBytes);
        const tmp = safe(folder, ".tmp-" + randomUUID());
        try {
          durable(tmp, content);
          ensure(load().checksum === checksum);
          if (checksum === null) {
            durable(safe(dir, markerName), scope);
            syncDirectory(dir);
          }
          renameSync(tmp, safe(folder, "v1.json"));
          syncDirectory(folder);
          return JSON.parse(content).snapshot;
        } finally { if (stat(tmp)) unlinkSync(tmp); }
      } finally { release(); }
    });
  }

  /** @returns {Snapshot} */
  const read = () => protect(load).snapshot;
  return { scope, read, change };
}
