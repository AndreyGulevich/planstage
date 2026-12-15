import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { snapshotDigest } from "../../dist/core/delivery.js";
import { gitIdentity, hash } from "../../dist/storage/git-files.mjs";
import { readBinding, writeBinding } from "../../dist/storage/git-registry.js";
import { cancelPlanning, expiredPlanning, planningJournal, reservePlanning } from "../../dist/storage/planning-journal.mjs";
import { coordination } from "../helpers/coordination.mjs";
import { temp } from "../helpers/packed.mjs";

const ttl = 86_400_000, now = 1_800_000_000_000;
const digest = value => hash(value);
const reservation = (overrides = {}) => ({
  requestId: randomUUID(), actor: "alice", actorSource: "worktree",
  actorDigest: digest("actor"), ownerScopeDigest: digest("owner"), desktopDigest: digest("desktop"),
  scopeDigest: digest("scope"), contextDigest: digest("context"),
  constraintsDigest: digest("constraints"), digest: digest("form"), intentDigest: digest("same intent"),
  ...overrides,
});
const reserve = (journal, input, time = now) => journal.change(journal.read().version, draft =>
  reservePlanning(draft, input, time));
const update = (journal, patch) => journal.change(journal.read().version, draft => Object.assign(draft.rows[0], patch));
const folder = root => join(gitIdentity(root).dir, "planstage-planning");
const file = root => join(folder(root), "v1.json");
const moduleUrl = new URL("../../dist/storage/planning-journal.mjs", import.meta.url).href;
const reserveFromChild = async (root, input) => {
  const script = `
    import { planningJournal, reservePlanning } from "${moduleUrl}";
    try {
      const journal = planningJournal(process.cwd());
      journal.change(0, draft => reservePlanning(draft, ${JSON.stringify(input)}, ${now}));
      console.log("saved");
    } catch (error) { console.log(error.message); }`;
  return (await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: root })).stdout.trim();
};

test("два окна, один резерв", async () => {
  const { root, git } = await coordination();
  const before = git("status", "--porcelain");
  const journal = planningJournal(root);
  assert.deepEqual(journal.read(), { version: 0, rows: [] });
  assert.equal(existsSync(folder(root)), false);
  const a = reservation(), b = reservation({ actorSource: "selected", actorDigest: digest("selected") });
  const result = await Promise.all([reserveFromChild(root, a), reserveFromChild(root, b)]);
  assert.equal(result.filter(x => x === "saved").length, 1);
  assert.ok(result.some(x => ["UNKNOWN", "CONFLICT"].includes(x)));
  const { rows } = journal.read();
  assert.equal(rows.length, 1);
  const winner = result[0] === "saved" ? a : b;
  assert.equal(rows[0].requestId, winner.requestId);
  assert.equal(rows[0].rowVersion, 1);
  assert.equal(reserve(journal, winner).version, 1);
  assert.throws(() => reserve(journal, { ...winner, digest: digest("changed") }), /CONFLICT/);
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(statSync(file(root)).mode & 0o777, 0o600);
});

test("порча, потеря зарегистрированного файла и неопределённый владелец", async () => {
  const { root } = await coordination();
  const journal = planningJournal(root);
  reserve(journal, reservation());
  const path = file(root), original = readFileSync(path, "utf8");
  writeFileSync(path, original.replace("alice", "bob"));
  assert.throws(() => planningJournal(root).read(), /UNKNOWN/);
  writeFileSync(path, original);
  const lock = join(folder(root), "lock");
  mkdirSync(lock);
  assert.throws(() => journal.change(1, () => {}), /UNKNOWN/);
  writeFileSync(join(lock, digest("other host") + "-1-" + randomUUID()), "");
  assert.throws(() => journal.change(1, () => {}), /UNKNOWN/);
  unlinkSync(path);
  assert.throws(() => planningJournal(root).read(), /UNKNOWN/);
  renameSync(folder(root), join(gitIdentity(root).dir, "lost-planning"));
  assert.throws(() => planningJournal(root).read(), /UNKNOWN/);
});

test("маркер первой записи без снимка сохраняет неопределённое состояние", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  const marker = join(gitIdentity(root).dir, "planstage-planning.registered");
  writeFileSync(marker, journal.scope, { mode: 0o600 });
  assert.throws(() => journal.read(), /UNKNOWN/);
  assert.throws(() => journal.change(0, draft => reservePlanning(draft, reservation(), now)), /UNKNOWN/);
  assert.equal(readFileSync(marker, "utf8"), journal.scope);
  assert.equal(existsSync(file(root)), false);
});

test("символическая ссылка вместо каталога или файла блокирует журнал", async () => {
  for (const leaf of [false, true]) {
    const { root } = await coordination();
    if (leaf) mkdirSync(folder(root), { mode: 0o700 });
    symlinkSync(temp, leaf ? file(root) : folder(root));
    const journal = planningJournal(root);
    assert.throws(() => journal.read(), /UNKNOWN/);
    assert.throws(() => journal.change(0, () => {}), /UNKNOWN/);
  }
});

test("чужой журнал и вновь созданная связанная копия", async () => {
  const { root, git } = await coordination(), copy = join(temp, "planning-linked");
  git("worktree", "add", "--detach", copy);
  const old = planningJournal(copy), input = reservation();
  reserve(old, input);
  const marker = "planstage-planning.registered";
  mkdirSync(folder(root), { mode: 0o700 });
  writeFileSync(file(root), readFileSync(file(copy)), { mode: 0o600 });
  writeFileSync(join(gitIdentity(root).dir, marker), readFileSync(join(gitIdentity(copy).dir, marker)), { mode: 0o600 });
  assert.throws(() => planningJournal(root).read(), /UNKNOWN/);
  git("worktree", "remove", copy);
  git("worktree", "add", "--detach", copy);
  const newJournal = planningJournal(copy);
  assert.notEqual(newJournal.scope, old.scope);
  assert.throws(() => old.read(), /UNKNOWN/);
  assert.equal(newJournal.read().rows.length, 0);
  assert.throws(() => newJournal.change(0, draft => cancelPlanning(draft, input.requestId, now)), /CONFLICT/);
});

test("смена источника отключает прежний журнал", async () => {
  const { root } = await coordination();
  const journal = planningJournal(root), binding = readBinding(root);
  reserve(journal, reservation());
  const original = readFileSync(file(root), "utf8");
  writeBinding(root, { ...binding, source: "external:replacement", external: true }, binding);
  assert.throws(() => journal.read(), /UNKNOWN/);
  assert.throws(() => planningJournal(root).read(), /UNKNOWN/);
  assert.equal(readFileSync(file(root), "utf8"), original);
});

test("истечение до отправки требует доказанного завершения владельца", async () => {
  const { root } = await coordination();
  assert.equal(await reserveFromChild(root, reservation()), "saved");
  const journal = planningJournal(root);
  const [row] = journal.read().rows;
  const deadOwner = row.ownerPid;
  assert.equal(expiredPlanning(row, now + ttl - 1), false);
  assert.equal(expiredPlanning(row, now + ttl), true);
  assert.throws(() => reserve(journal, reservation(), now + ttl - 1), /CONFLICT/);
  const other = reservation({ actorSource: "selected" });
  const { rows } = reserve(journal, other, now + ttl);
  assert.deepEqual(rows.map(x => x.phase), ["cancelled", "reserved"]);
  assert.throws(() => reserve(journal, reservation(), now + 2 * ttl), /CONFLICT/);
  // Иностранный владелец остаётся неопределённым, даже если на этой машине PID свободен.
  journal.change(journal.read().version, draft => Object.assign(draft.rows[1], {
    ownerPid: deadOwner,
    ownerHost: digest("other host"),
  }));
  assert.equal(journal.read().rows[1].ownerHost, digest("other host"));
  assert.throws(() => reserve(journal, { ...other, requestId: randomUUID() }, now + 2 * ttl), /CONFLICT/);
});

for (const phase of ["creating", "opening", "sending"]) {
  test(`срок резерва проверяется при переходе в ${phase}`, async () => {
    const { root } = await coordination(), journal = planningJournal(root);
    reserve(journal, reservation());
    const threadId = randomUUID();
    if (phase !== "creating") update(journal, { phase: "creating", updatedAt: now + 1 });
    if (phase === "sending") update(journal, { phase: "opening", threadId, updatedAt: now + 2 });
    const start = time => update(journal, {
      phase, updatedAt: time,
      ...(phase === "opening" && { threadId }),
      ...(phase === "sending" && { sentAt: time, previousTurnId: null }),
    });
    const before = journal.read();
    assert.throws(() => start(now + ttl), /UNKNOWN/);
    assert.deepEqual(journal.read(), before);
    assert.equal(start(now + ttl - 1).rows[0].phase, phase);
  });
}

test("после истечения срока результат создания сохраняет ID для сверки", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  reserve(journal, reservation());
  update(journal, { phase: "creating", updatedAt: now + 1 });
  const threadId = randomUUID();
  const result = update(journal, { phase: "unknown", lastPhase: "creating", threadId, updatedAt: now + ttl });
  assert.equal(result.rows[0].threadId, threadId);
  assert.throws(() => update(journal, {
    phase: "opening", lastPhase: undefined, updatedAt: now + ttl + 1,
  }), /UNKNOWN/);
  assert.throws(() => reserve(journal, reservation(), now + ttl + 1), /CONFLICT/);
  assert.deepEqual(journal.read(), result);
});

function sent(journal) {
  const start = reservation();
  reserve(journal, start);
  update(journal, { phase: "creating", updatedAt: now + 1 });
  update(journal, { phase: "opening", threadId: randomUUID(), updatedAt: now + 2 });
  update(journal, { phase: "sending", sentAt: now + 3, previousTurnId: null, updatedAt: now + 3 });
  return start;
}
const proof = { inputHash: digest("input"), contextDigest: digest("context"), builderDigest: digest("builder") };
function preview(journal) {
  update(journal, { phase: "matched", turnId: randomUUID(), updatedAt: now + 4, ownerPid: undefined, ownerHost: undefined });
  update(journal, { candidateGeneration: 1, updatedAt: now + 5 });
  update(journal, { phase: "previewed", candidateProof: proof, updatedAt: now + 6 });
}
const attempt = () => ({
  operationId: randomUUID(), inputDigest: digest("builder input"), planId: "PLAN-20261215-TIMER",
  revision: digest("revision"), issueSection: "goal", issueDigest: digest("linked issue"),
});
const cancel = (journal, id, time) => journal.change(journal.read().version, draft => cancelPlanning(draft, id, time));

test("отмена и поздний результат конкурируют за версию строки", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  const input = sent(journal);
  preview(journal);
  const prior = journal.read();
  assert.equal(expiredPlanning(prior.rows[0], now + 3 + ttl - 1), false);
  assert.equal(expiredPlanning(prior.rows[0], now + 3 + ttl), true);
  assert.throws(() => reserve(journal, reservation(), now + 3 + ttl - 1), /CONFLICT/);
  const current = cancel(journal, input.requestId, now + 7);
  assert.equal(current.rows[0].phase, "cancelled");
  assert.equal(current.rows[0].candidateProof, undefined);
  assert.equal(current.rows[0].rowVersion, prior.rows[0].rowVersion + 1);
  assert.throws(() => journal.change(prior.version, () => {}), /CONFLICT/);
  assert.throws(() => update(journal, { phase: "writing", attempt: attempt(), updatedAt: now + 8 }), /UNKNOWN/);
  assert.deepEqual(journal.read(), current);
  assert.equal(reserve(journal, reservation(), now + 8).rows.length, 2);
});

test("начатая и неопределённая запись переживает отмену и срок", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  const input = sent(journal);
  preview(journal);
  const first = attempt();
  update(journal, { phase: "writing", attempt: first, updatedAt: now + 7 });
  const registration = { id: "open:" + snapshotDigest(first.operationId), expectedVersion: 3 };
  assert.throws(() => update(journal, { attempt: { ...first, issue: "PRIVATE-ISSUE" } }), /UNKNOWN/);
  update(journal, { attempt: { ...first, registration }, updatedAt: now + 8 });
  assert.throws(() => update(journal, {
    attempt: { ...first, registration: { ...registration, expectedVersion: 4 } },
  }), /UNKNOWN/);
  assert.equal(cancel(journal, input.requestId, now + ttl + 3).rows[0].phase, "writing");
  assert.throws(() => reserve(journal, reservation(), now + ttl + 3), /CONFLICT/);
  update(journal, { phase: "unknown", lastPhase: "writing", reason: "REGISTRY_UNAVAILABLE", updatedAt: now + 9 });
  assert.equal(cancel(journal, input.requestId, now + ttl + 3).rows[0].phase, "unknown");
  assert.throws(() => reserve(journal, reservation(), now + ttl + 3), /CONFLICT/);
  update(journal, { phase: "matched", lastPhase: undefined, reason: undefined, attempt: undefined, candidateProof: undefined,
    previousOperationIds: [first.operationId], updatedAt: now + ttl + 4 });
  assert.deepEqual(journal.read().rows[0].previousOperationIds, [first.operationId]);
  assert.equal(reserve(journal, reservation(), now + ttl + 4).rows.length, 2);
});

test("план и связь подтверждаются по текущей попытке со стабильными идентификаторами", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  const input = sent(journal);
  preview(journal);
  update(journal, { phase: "writing", attempt: attempt(), updatedAt: now + 7 });
  const ids = { groupId: randomUUID(), linkId: randomUUID() };
  update(journal, { phase: "created", ...ids, updatedAt: now + 8 });
  assert.throws(() => update(journal, { linkId: randomUUID(), updatedAt: now + 9 }), /UNKNOWN/);
  update(journal, { phase: "linked", updatedAt: now + 9 });
  assert.throws(() => reserve(journal, reservation(), now + ttl + 2), /CONFLICT/);
  const [linked, next] = reserve(journal, reservation(), now + ttl + 3).rows;
  assert.equal(linked.requestId, input.requestId);
  assert.equal(linked.phase, "linked");
  assert.equal(linked.linkId, ids.linkId);
  assert.equal(next.phase, "reserved");
  assert.equal(reserve(journal, input, now + ttl + 3).rows[0].phase, "linked");
});

test("журнал хранит отпечатки вместо пользовательских данных", async () => {
  const { root } = await coordination(), journal = planningJournal(root);
  const materials = ["private description", "private plan name", "private file body", "docs/private-input.md", "SECRET-ISSUE"];
  const input = reservation({ digest: digest(JSON.stringify(materials)), constraintsDigest: digest(materials[1]) });
  reserve(journal, input);
  for (const [field, secret] of materials.map((value, i) => [["description", "name", "text", "path", "issue"][i], value])) {
    assert.throws(() => update(journal, { [field]: secret }), /UNKNOWN/);
  }
  assert.throws(() => journal.change(1, draft => { draft.rows.length = 0; }), /UNKNOWN/);
  assert.throws(() => journal.change(1, async () => {}), /UNKNOWN/);
  const raw = readFileSync(file(root), "utf8");
  for (const secretMarker of materials) assert.ok(!raw.includes(secretMarker));
});

test("ожидание проверки отзывается без резерва и не допускает повторного потребления",async()=>{
  const {root} = await coordination(), journal = planningJournal(root);
  const {startPlanningCheck,takePlanningCheck} = await import(moduleUrl);
  const a = reservation(), b = reservation();
  const first = journal.change(0,draft=>startPlanningCheck(draft,a,now+300000,now));
  assert.deepEqual(first.rows,[]);
  assert.deepEqual(first.checking.map(x=>x.requestId),[a.requestId]);
  assert.throws(()=>journal.change(first.version,draft=>startPlanningCheck(draft,a,now+300000,now)),/CONFLICT/);
  assert.throws(()=>journal.change(first.version,draft=>{ draft.checking[0].text = "secret"; }),/UNKNOWN/);
  const next = journal.change(first.version,draft=>startPlanningCheck(draft,b,now+600000,now+300000));
  assert.deepEqual(next.checking.map(x=>x.requestId),[b.requestId]);
  assert.throws(()=>journal.change(next.version,draft=>takePlanningCheck(draft,a.requestId)),/CONFLICT/);
  const empty = journal.change(next.version,draft=>takePlanningCheck(draft,b.requestId));
  assert.equal(empty.checking,undefined);
  assert.throws(()=>journal.change(empty.version,draft=>takePlanningCheck(draft,b.requestId)),/CONFLICT/);
});
