import { snapshotDigest, type DeliveryRecord, type JsonValue } from "../core/delivery.js";
import { git, resolveBranch } from "../git/snapshot.mjs";
import { revision } from "../markdown/entities.mjs";
import { Blocked } from "../providers/gitlab.mjs";
import { record } from "../schemas/registry.js";

type Link = { stage: string; check: string; commits: string[]; testedSha: string };
export interface CommitSeries {
  version: 1;
  decision: string;
  base: string;
  head: string;
  commits: string[];
  links: Link[];
}
export interface SeriesContext {
  project: string; projectId: number; plan: string; revision: string; policy: string;
  target: string; targetSha: string; planMr: string; planSha: string;
}
export interface SeriesChallenge extends SeriesContext, CommitSeries {
  mapDigest: string; diffDigest: string; files: number;
  recordsDigest: string; records: DeliveryRecord[];
}
export interface SeriesApproval {
  version: string;
  approved: boolean;
  protected: boolean;
  requestDigest: string;
  ci: { project: string; target: string; sha: string; passed: boolean; required: string[]; passedJobs: string[] };
  review: { base: string; head: string; reviewer: string; independent: boolean; approved: boolean; open: number };
  results: { stage: string; check: string; testedSha: string; required: string[]; passed: string[]; valid: boolean }[];
}
// Провайдер сверяет решение владельца, авторов, результаты и исправления с независимым источником.
// requestDigest связывает ответ со всеми входами, включая цель на момент запроса.
export type SeriesVerifier = (request: SeriesChallenge) => Promise<SeriesApproval>;

function requireSeries(value: unknown, message: string): asserts value {
  if (!value) throw new Blocked(message);
}
const named = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !/[\r\n\0]/.test(v);
const full = (v: unknown) => named(v) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
const unique = (values: string[]) => Array.isArray(values) && values.length > 0 &&
  [...values].every(named) && new Set(values).size === values.length;
const fields = (value: unknown, keys: string[]) => record(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
const key = (stage: string, check: string, sha: string) => JSON.stringify([stage, check, sha]);

function coverage(series: CommitSeries, stages: { id: string; checks: string[] }[]) {
  requireSeries(fields(series, ["version", "decision", "base", "head", "commits", "links"]) &&
    series.version === 1 && named(series.decision) && full(series.base) && unique(series.commits) &&
    series.commits.every(sha => full(sha) && sha.length === series.base.length) &&
    !series.commits.includes(series.base) && series.commits.at(-1) === series.head &&
    Array.isArray(series.links), "Проверьте версию, решение и полные SHA серии коммитов");
  const order = new Map(series.commits.map((sha, index) => [sha, index]));
  const covered = new Set<string>();
  const scenarios = new Map<string, Set<string>>();
  const byStage = new Map<string, Set<string>>();
  const missing = new Set<string>();
  for (const { id, checks } of stages) {
    requireSeries(checks.length, "Нет обязательных CHECK для " + id);
    byStage.set(id, new Set());
    for (const check of checks) missing.add(id + " " + check);
  }
  for (const row of series.links) {
    requireSeries(fields(row, ["stage", "check", "commits", "testedSha"]) &&
      named(row.stage) && named(row.check) && unique(row.commits) && order.has(row.testedSha),
      "Некорректная строка карты серии");
    const { stage, check, testedSha } = row;
    const label = stage + " " + check;
    const id = key(stage, check, testedSha);
    requireSeries(stages.some(s => s.id === stage && s.checks.includes(check)) && !scenarios.has(id),
      "Лишняя или повторная связь " + label + " " + testedSha);
    missing.delete(label);
    scenarios.set(id, new Set());
    for (const sha of row.commits) {
      requireSeries(order.has(sha) && order.get(sha)! <= order.get(testedSha)!,
        label + " — снимок " + testedSha + " не покрывает " + sha);
      covered.add(sha);
      byStage.get(stage)!.add(sha);
    }
  }
  requireSeries(!missing.size, "В карте серии отсутствуют " + [...missing].join(", "));
  for (const sha of series.commits) requireSeries(covered.has(sha), "В карте серии отсутствует " + sha);
  const commits = Object.fromEntries([...byStage].map(([stage, set]) => [stage, series.commits.filter(sha => set.has(sha))]));
  return { commits, scenarios };
}

function history(root: string, series: CommitSeries, context: SeriesContext) {
  const { base, head, commits } = series;
  const run = (...args: string[]) => git(root, args, { GIT_GRAFT_FILE: "" });
  if (run("rev-parse", "--is-shallow-repository").toString().trim() !== "false")
    throw Error("Для серии нужна полная история Git");
  const local = resolveBranch(root, "refs/remotes/origin/" + context.target);
  requireSeries(local === context.targetSha, "Цель серии расходится с GitLab " + context.targetSha);
  // --first-parent ограничивает обход, --parents сохраняет всех родителей слияния.
  const path = run("-c", "core.commitGraph=false", "rev-list", "--parents", "--first-parent",
    "--max-count=" + commits.length, head, "--").toString().trim().split("\n").reverse();
  let previous = base;
  for (const [i, sha] of commits.entries()) {
    requireSeries(path[i] === sha + " " + previous,
      "Нарушена цепочка родителей серии " + previous + " → " + sha);
    previous = sha;
  }
  try {
    run("-c", "core.commitGraph=false", "merge-base", "--is-ancestor", head, local);
  } catch (error) {
    if (record(error) && error.status === 1) throw new Blocked("В цели отсутствует вершина серии " + head);
    throw error;
  }
  requireSeries(full(context.planSha) &&
    run("-c", "core.commitGraph=false", "merge-base", context.planSha, base).toString().trim() === context.planSha,
    "Согласование плана отсутствует в базе серии " + base);
  // Нулевые разделители сохраняют байты имён. Отключаем порядок файлов из конфигурации Git.
  const raw = run("diff-tree", "--raw", "--no-abbrev", "-r", "-z", "--no-renames", "--no-commit-id",
    "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-O/dev/null", base, head, "--");
  let files = 0;
  for (const byte of raw) if (byte === 0) files++;
  return { diffDigest: revision(raw), files: files / 2 };
}

function evidence(records: DeliveryRecord[], context: SeriesContext, scenarios: Map<string, Set<string>>) {
  const keys = ["plan", "stage", "check", "source", "revision", "input", "author", "limitations",
    "log", "digest", "result", "scenario", "actual", "complete"];
  for (const item of records) {
    const hasName = item && Object.hasOwn(item, "name");
    requireSeries(fields(item, hasName ? [...keys, "name"] : keys) && (!hasName || named(item.name)) &&
      item.source === "commit" && item.plan === context.plan &&
      item.revision === context.revision && named(item.author) && named(item.log) && named(item.digest) &&
      /^[a-f0-9]{64}$/.test(item.digest) && named(item.scenario) && named(item.actual) &&
      Array.isArray(item.limitations) && item.limitations.every(named) && typeof item.complete === "boolean",
      "Проверьте поля результата серии");
    const group = scenarios.get(key(item.stage, item.check, item.input));
    const label = [item.stage, item.check, item.input, item.scenario].join(" ");
    requireSeries(group, "Лишний результат серии " + label);
    if (item.result === "failed") continue;
    requireSeries(item.result === "passed" && item.complete && !group.has(item.scenario),
      "Неполный, отозванный или повторный результат " + label);
    group.add(item.scenario);
  }
  for (const [id, group] of scenarios) requireSeries(group.size, "Нет успешного результата " + id);
}

function approvalFor(request: SeriesChallenge, approval: SeriesApproval, scenarios: Map<string, Set<string>>) {
  requireSeries(approval?.approved === true && approval.protected === true && named(approval.version) &&
    approval.requestDigest === snapshotDigest(json(request)), "Решение владельца не подтверждено для серии " + request.head);
  const { ci, review, results } = approval;
  requireSeries(ci?.passed === true && ci.project === request.project && ci.target === request.target &&
    ci.sha === request.head && unique(ci.required) && unique(ci.passedJobs) && ci.required.every(job => ci.passedJobs.includes(job)),
    "Не подтверждены обязательные задания CI для " + request.head);
  requireSeries(review?.approved === true && review.independent === true && named(review.reviewer) &&
    review.base === request.base && review.head === request.head && review.open === 0,
    "Не подтверждены независимое ревью и устранение замечаний " + request.base + ".." + request.head);
  requireSeries(Array.isArray(results), "Нет подтверждений сценариев серии");
  for (const row of results) {
    const id = key(row?.stage, row?.check, row?.testedSha);
    const group = scenarios.get(id);
    requireSeries(group && row.valid === true && unique(row.required) && unique(row.passed) &&
      row.passed.length === group.size && row.passed.every(name => group.has(name)) &&
      row.required.every(name => group.has(name)), "Не подтверждены обязательные сценарии " + id);
    scenarios.delete(id);
  }
  requireSeries(!scenarios.size, "Нет подтверждений сценариев " + [...scenarios.keys()].join(", "));
}

export async function verifySeries(root: string, series: CommitSeries, stages: { id: string; checks: string[] }[],
  records: DeliveryRecord[], context: SeriesContext, verify?: SeriesVerifier) {
  const { commits, scenarios } = coverage(series, stages);

  const request = { ...context, ...series, ...history(root, series, context),
    mapDigest: snapshotDigest(json(series.links)), recordsDigest: snapshotDigest(json(records)), records };
  evidence(records, context, scenarios);
  if (!verify) throw Error("Недоступен доверенный провайдер серии коммитов");
  const approval = await verify(structuredClone(request));
  approvalFor(request, approval, scenarios);
  requireSeries(resolveBranch(root, "refs/remotes/origin/" + context.target) === context.targetSha,
    "Во время проверки изменилась цель серии " + context.targetSha);
  return { fact: json({ request, approval }), commits };
}
