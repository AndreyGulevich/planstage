import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyProject } from "../helpers/packed.mjs";
import { hash } from "../helpers/scenario.mjs";
import { verifySeries } from "../../dist/application/commit-series.js";
import { snapshotDigest } from "../../dist/core/delivery.js";
import { Blocked } from "../../dist/providers/gitlab.mjs";

function fixture() {
  const { cwd, git } = emptyProject();
  const commit = (...args) => git("-c", "user.name=Author", "-c", "user.email=a@example.invalid",
    "commit-tree", "HEAD^{tree}", "-m", "Merge", ...args);
  const save = () => {
    git("add", ".");
    git("-c", "user.name=Author", "-c", "user.email=a@example.invalid", "commit", "-qm", "Step");
    return git("rev-parse", "HEAD");
  };
  writeFileSync(join(cwd, "old"), "old");
  const base = save();
  git("mv", "old", "new");
  const first = save();
  writeFileSync(join(cwd, "last"), "last");
  const head = save();
  const target = "refs/remotes/origin/main";
  git("update-ref", target, head);
  const context = { project: "https://gitlab.example.test/group/repo", projectId: 7, target: "main",
    targetSha: head, plan: "PLAN-1", revision: hash("text"), policy: hash("policy"), planMr: "!1", planSha: base };
  const pair = { stage: "ST-01", check: "CHECK-01" };
  const series = { version: 1, decision: "id", base, head, commits: [first, head],
    links: [{ ...pair, commits: [first, head], testedSha: head }] };
  const stages = [{ id: pair.stage, checks: [pair.check] }];
  const item = { ...pair, source: "commit", input: head, revision: context.revision, plan: context.plan,
    author: "Tester", limitations: [], log: "run.log", digest: hash("run"), result: "passed", scenario: "load",
    actual: "ok", complete: true };
  const records = [{ ...item, result: "failed", actual: "error", complete: false }, item, { ...item, scenario: "save" }];
  const approve = async request => ({
    approved: true, protected: true, version: "v1", requestDigest: snapshotDigest(request),
    ci: { project: context.project, target: "main", sha: request.head, passed: true, required: ["test"], passedJobs: ["test"] },
    review: { base, head: request.head, reviewer: "Reviewer", independent: true, approved: true, open: 0 },
    results: [{ ...pair, testedSha: request.head, valid: true, required: ["load", "save"], passed: ["save", "load"] }],
  });
  const run = (verify = approve) => verifySeries(cwd, series, stages, records, context, verify);
  return { cwd, git, commit, base, first, head, target, series, records, context, run, approve };
}

test("Разница фиксирует удаление и добавление с режимами и исходными именами даже при настройках Git", async () => {
  const { cwd, git, base, head, run } = fixture();
  const expected = git("diff-tree", "--raw", "--no-abbrev", "-r", "-z", "--no-renames", base, head, "--");
  writeFileSync(join(cwd, "order"), "old\nnew\nlast\n");
  git("config", "diff.orderFile", "order");
  git("config", "diff.renames", "true");
  const { fact: { request } } = await run();
  assert.equal(request.files, 3);
  assert.equal(request.diffDigest, hash(expected));
  assert.equal(request.records[0].result, "failed");
});

test("Первый родитель слияния не доказывает линейную поставку, даже при локальной подмене истории", async () => {
  const { git, first, base, target, commit, context, series, records, run } = fixture();
  const side = commit("-p", base);
  const merge = commit("-p", first, "-p", side);
  git("update-ref", target, merge);
  git("replace", "--graft", merge, first);
  series.head = series.commits[1] = series.links[0].testedSha = series.links[0].commits[1] = context.targetSha = merge;
  for (const item of records) item.input = merge;
  await assert.rejects(run(), { message: /цепочка родителей/ });
});

test("Открытый журнал прошлой неудачи не заменяет успешный сценарий, повтор результата запрещён", async () => {
  const { records, run } = fixture();
  const [success] = records.splice(1, 1);
  await assert.rejects(run(), /обязательные сценарии/);
  records.push(success, success);
  await assert.rejects(run(), /повторный результат/);
});

test("Провайдер не может повторить старый ответ для изменённой политики, решения или карты", async () => {
  const { run, context, series } = fixture();
  const { fact: { approval } } = await run();
  const replay = async () => approval;
  const old = context.policy;
  context.policy = hash("new");
  await assert.rejects(run(replay), Blocked);
  context.policy = old;
  series.decision = "new";
  await assert.rejects(run(replay), Blocked);
  series.decision = "id";
  series.links[0].commits.reverse();
  await assert.rejects(run(replay), Blocked);
});

test("Смена локальной цели при ответе и недостижимая вершина блокируют подтверждение", async () => {
  const { git, target, first, context, run, approve } = fixture();
  await assert.rejects(run(request => {
    git("update-ref", target, first);
    return approve(request);
  }), /изменилась цель/);
  context.targetSha = first;
  await assert.rejects(run(), /отсутствует вершина/);
});

test("Неглубокая копия оставляет результат неизвестным", async () => {
  const { cwd, first, run } = fixture();
  writeFileSync(join(cwd, ".git/shallow"), first + "\n");
  await assert.rejects(run(), e => !(e instanceof Blocked) && e.message.includes("полная история"));
});
