import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createPlanStage, initProject, revision } from "planstage";
import { directCommit } from "./direct-commit.mjs";
import { epicMr } from "./epic-mr.mjs";
import { epicCommit } from "./epic-commit.mjs";
import { gitlabFixture } from "./gitlab-fixture.mjs";

const { values } = parseArgs({ options:{
  schema:{ type:"string", default:"standard" },
  "team-merge":{ type:"string", default:"mr" },
  "solo-merge":{ type:"string", default:"git" },
} });
const { schema } = values;
if (!["standard", "lightweight", "strict"].includes(schema) ||
    !["team-merge","solo-merge"].every(key => ["git","mr","none"].includes(values[key])))
  throw Error("Укажите --schema standard|lightweight|strict и способы слияния git|mr|none");

// Этот процесс работает только с новым репозиторием, даже при вызове из Git hook.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:devNull, GIT_ALLOW_PROTOCOL:"" });
const root = mkdtempSync(join(tmpdir(), "planstage-delivery-"));
const gitText = (...args) => execFileSync("git", args, { cwd:root, encoding:"utf8" });
const git = (...args) => gitText(...args).trim();
const read = path => readFileSync(join(root, path), "utf8");
const write = (path, text) => writeFileSync(join(root, path), text);
git("init", "-q", "-b", "main");
git("config", "user.name", "Demo");
git("config", "user.email", "demo@example.invalid");
git("commit", "-qm", "Start", "--allow-empty");
const { provider, merge } = gitlabFixture(git);
git("remote", "add", "origin", provider.project);
const init = { schema, agents:[] };
initProject(root, { ...init, revision:initProject(root, { ...init, dryRun:true }).revision });
const config = ".planstage/config.yaml";
appendFileSync(join(root, config), `planDelivery:
  allowed: [direct-commit, epic-mr, epic-commit]
  epicMerge: [none, git, mr]
`);
const configBefore = revision(read(config));
const api = createPlanStage({ root, provider });
const plans = [directCommit(api), epicMr(api, values["team-merge"]), epicCommit(api, values["solo-merge"])];
const byPlan = {};
const steps = ["01", "02"];

function document({ id, path, name, slug, lines, strategy, done }) {
  const table = (labels, row) => {
    const header = "| " + labels.join(" | ") + " |";
    return [header, "|" + " --- |".repeat(labels.length), ...steps.map(row)].join("\n");
  };
  const content = {
    goal:"Подготовить русские подписи для раздела «" + name + "».",
    scope:"Только файл " + slug + ".txt.",
    stages:table(["ID","Подпись","Зависит от","+","−","Всего","Поставка","Статус"], (n,i) => {
      const proof = done[i] ?? "- | Pending";
      return `| ST-${n} | ${lines[i]} | ${i ? "ST-01" : "Нет"} | 1 | 0 | 1 | ${proof} |`;
    }),
    checks:table(["ID","Критерий","Статус"], (n,i) =>
      `| CHECK-${n} | ST-${n} Строка «${lines[i]}» | ${done[i] ? "Passed" : "Pending"} |`),
    architecture:"Текст в UTF-8 по одной подписи на строку.",
    risks:"Перестановку строк выявит проверка всего файла.",
    requirements:table(["ID","Требование"], (n,i) => `| FR-${n} | Строка ${i+1} содержит «${lines[i]}» |`),
    traceability:steps.map(n => `FR-${n} → ST-${n} → CHECK-${n}`).join("\n"),
    evidence:"Сверка файла в Git с ожидаемыми строками.",
    limits:"Одна новая строка на этап.",
  };
  const sections = Object.fromEntries(api.profile.sections.map(({ id }) => [id, content[id]]));
  write(path, api.render({ id, title:name, sections, strategy }));
}

for (const plan of plans) {
  plan.strategy = api.status(plan.id).strategy;
  plan.done = [];
  document(plan);
  byPlan[plan.id] = { records:[] };
}
assert.equal(api.list().length, 3);
git("add", ".");
git("commit", "-qm", "Add three active plans");
const base = git("rev-parse", "HEAD");
for (const { strategy:{ epic } } of plans) if (epic) git("branch", epic, base);

function deliver(plan, i) {
  const { id, slug, lines, strategy:{ epic, delivery }, done } = plan;
  const evidence = byPlan[id], stage = "ST-" + steps[i];
  const target = epic ?? "main", branch = slug + "-" + steps[i];
  const file = slug + ".txt", mr = delivery === "mr";
  git("switch", "-q", ...(mr ? ["-c", branch, target] : [target]));
  appendFileSync(join(root, file), lines[i] + "\n");
  git("add", file);
  git("commit", "-qm", "Add " + slug + " label " + steps[i]);
  if (mr) {
    evidence.mergeRequests ??= {};
    evidence.mergeRequests[stage] = merge(i+1, branch, target);
    // В каждом запросе base указывает на текущую общую вершину назначения.
    for (const request of Object.values(evidence.mergeRequests)) request.base = git("rev-parse", target);
  }
  const input = git("rev-parse", target);
  done.push(mr ? "!" + (i+1) + " | Merged" : input + " | Committed");
  document(plan);
  // С новой редакцией заново проверяем все завершённые этапы по их собственным SHA.
  evidence.records.push({ stage, input });
  const sha = revision(read(plan.path));
  evidence.records = evidence.records.map(({stage,input}, j) => {
    const actual = gitText("show", input + ":" + file);
    assert.equal(actual, lines.slice(0,j+1).join("\n") + "\n");
    const log = slug + "-" + stage + ".log";
    write(log, input + " " + file + "\n" + actual);
    return { plan:id, stage, check:"CHECK-" + steps[j], input, revision:sha, log, digest:revision(read(log)),
      source:mr ? "gitlab" : "commit", result:"passed", author:"Demo", limitations:["Локальный пример"] };
  });
}

// В каждом проходе доступны три одноимённых этапа. Сопоставляем их по полному ID.
for (const [i,n] of steps.entries()) {
  const { candidates } = await api.verifiedNext(undefined, { byPlan });
  assert.equal(candidates.length, 3);
  for (const plan of plans) {
    assert.equal(candidates.find(c => c.id === plan.id)?.stage, "ST-" + n);
    deliver(plan, i);
  }
}

git("switch", "-q", "main");
git("add", "docs");
git("commit", "-qm", "Record stage results");
const results = [];
for (const [i, {id, path, slug, strategy}] of plans.entries()) {
  const evidence = byPlan[id], { epic, epicMerge } = strategy;
  const options = { revision:revision(read(path)), evidence, reason:"Обе подписи проверены" };
  assert.deepEqual(api.validate(id, { mode:"final" }).errors, []);
  assert.equal((await api.delivery(id, evidence)).status, "READY");
  let beforeMerge;
  if (epic && epicMerge !== "none") {
    const waiting = await api.complete(id, { ...options, dryRun:true });
    beforeMerge = waiting.status;
    assert.equal(beforeMerge, "BLOCKED");
    assert.equal(waiting.acceptance.epic.status, "BLOCKED");
    if (epicMerge === "mr") evidence.epicRequest = merge(10+i, epic, "main");
    else git("merge", "-q", "--no-ff", "-m", "Merge " + epic, epic);
  }
  options.evidence = slug + "-evidence.json";
  write(options.evidence, JSON.stringify(evidence, null, 2) + "\n");
  const preview = await api.complete(id, { ...options, dryRun:true });
  assert.equal(preview.status, "READY", JSON.stringify(preview.acceptance));
  const result = await api.complete(id, { ...options, dryRun:false, previewDigest:preview.previewDigest });
  results.push({ id, activePath:path, path:result.path, strategy, beforeMerge, status:result.status,
    evidence:options.evidence, receipt:api.receipt(id).path });
}
git("add", "docs");
git("commit", "-qm", "Close the plans and record receipts");
assert.equal(revision(read(config)), configBefore);
console.log(JSON.stringify({ root, base, schema, plans:results }, null, 2));
