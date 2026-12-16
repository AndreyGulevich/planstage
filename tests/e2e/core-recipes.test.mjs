import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { parse } from "yaml";
import { coreDecision, corePlanning, createPlanStageCore } from "planstage";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { catalogChecks } from "../../examples/core/checks.mjs";

const examples = resolve(import.meta.dirname, "../../examples/core");
const first = { unit: "T-01" };
function ready(result) {
  assert.equal(result.status, "READY", JSON.stringify(result.reasons));
  return result;
}
function denied(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.reasons));
  assert.ok(result.reasons.some(r => r.code === code), JSON.stringify(result.reasons));
}

function example(t, name) {
  const root = mkdtempSync(join(tmpdir(), "planstage-example-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  const dir = join(examples, name);
  const local = join(root, ".planstage");
  mkdirSync(local);
  assert.ok(existsSync(join(dir, "core.yaml")), "Нет настроек примера " + name);
  cpSync(join(dir, "core.yaml"), join(local, "core.yaml"));
  const config = parse(readFileSync(join(local, "core.yaml"), "utf8"));
  for (const files of Object.values(config.declarations ?? {}))
    for (const file of files) cpSync(join(dir, file), join(local, file));
  const plan = JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"));
  function client(actor = "alice", options = {}) {
    const api = createPlanStageCore({ root, actor: { id: actor, source: "local" }, ...options });
    const input = (action, data) => ({ id: plan.id, ...data, action });
    const view = (action, data) => api.preview(input(action, data));
    const read = (action, data) => api.read(input(action, data));
    async function apply(action, data) {
      const { operationId, digest } = ready(await view(action, data));
      return api.apply({ ...input(action, data), operationId, digest });
    }
    const run = async (action, data) => ready(await apply(action, data));
    return { api, view, read, apply, run };
  }
  return { root, plan, config, client };
}

async function finish(client, unit = "T-01") {
  await client.run("begin", { unit });
  await client.run("finish", { unit });
}

async function close(client) {
  const result = await client.run("complete");
  assert.equal(result.plan.status, "completed");
  const { receipt } = ready(await client.read("receipt", { generation: 1 }));
  assert.equal(receipt.decision, "accepted");
  assert.equal(receipt.plan, result.plan.id);
}

for (const [name, schema, type, workflow, field] of [
  ["quick", "lightweight", "feature", "quick"],
  ["bugfix", "standard", "bugfix", "quick", "reproduction"],
  ["research", "lightweight", "research", "guided", "questions"],
  ["feature", "standard", "feature", "spec-driven", "proposal"]
]) test("Пример " + name + " требует свой состав до активации и закрывается после работы", async t => {
  const { client, plan } = example(t, name);
  const c = client();
  const incomplete = structuredClone(plan);
  if (field) delete incomplete.documents[field];
  else incomplete.units = [];
  const blocked = await c.view("create", incomplete);
  denied(blocked, "BLOCKED", "PLANNING_DOCUMENT");
  assert.ok(blocked.reasons.some(r => r.id === (field ?? "tasks")));
  const draft = (await c.run("propose", plan)).plan;
  assert.deepEqual([draft.status, draft.schema, draft.type, draft.workflow], ["draft", schema, type, workflow]);
  assert.equal((await c.run("activate")).plan.status, "active");
  if (name === "feature") denied(await c.view("begin", { unit: "T-02" }), "BLOCKED", "DEPENDENCY_PENDING");
  for (const { id } of plan.units) await finish(c, id);
  await close(c);
});

test("Пример owner сохраняет план в каталоге, ограничивает запись и требует приёмки", async t => {
  const { root, plan, client } = example(t, "owner");
  const c = client();
  await c.run("create", plan);
  assert.ok(existsSync(join(root, "docs/plans", plan.id, "plan.md")));
  denied(await client("bob").view("begin", first), "BLOCKED", "NOT_OWNER");
  await finish(c);
  denied(await c.view("complete"), "UNKNOWN", "APPROVAL_REQUIRED");
  await c.run("accept", { decision: "approved" });
  await close(c);
});

test("Пример parallel разводит пути, показывает причину отсутствия next и требует освобождения", async t => {
  const { plan, client } = example(t, "parallel");
  const a = client(), b = client("bob");
  const second = { unit: "T-02" };
  await a.run("create", plan);
  const next = await a.read("next");
  denied(next, "BLOCKED", "NO_ELIGIBLE_UNIT");
  assert.ok(next.eligible.every(u => u.reasons.some(r => r.code === "CLAIM_REQUIRED")));
  await a.run("claim", first);
  await b.run("claim", second);
  denied(await b.view("claim", { unit: "T-03" }), "BLOCKED", "PATH_BUSY");
  await finish(a);
  await finish(b, second.unit);
  await a.run("release", first);
  await b.run("claim", { unit: "T-03" });
  await finish(b, "T-03");
  denied(await b.view("complete"), "BLOCKED", "ACTIVE_RESERVATION");
  for (const unit of ["T-02", "T-03"]) await b.run("release", { unit });
  await close(b);
});

test("Пример coordinator запрещает самоназначение и отделяет полномочия координатора", async t => {
  const { plan, client } = example(t, "coordinator");
  const lead = client("lead"), worker = client("bob");
  await lead.run("create", plan);
  const assignment = { ...first, assignee: { id: "bob" } };
  denied(await worker.view("claim", first), "BLOCKED", "CLAIM_DENIED");
  denied(await worker.view("assign", assignment), "BLOCKED", "PERMISSION_DENIED");
  await lead.run("assign", assignment);
  denied(await lead.view("begin", first), "BLOCKED", "CLAIM_REQUIRED");
  await finish(worker);
  await worker.run("release", first);
  await close(lead);
});

test("Пример strict отделяет документы от обязательного запуска, ревью и актуальности входов", async t => {
  const { root, plan, client } = example(t, "strict");
  const file = join(root, "copy.json");
  writeFileSync(file, '{"empty":"Ошибка сети"}');
  const c = client("alice", catalogChecks(root));
  for (const change of [{ schema: "lightweight" }, { workflow: "guided" }, { type: "bugfix" }])
    denied(await c.view("propose", { ...plan, ...change }), "BLOCKED", "PLAN_POLICY");
  await c.run("propose", plan);
  denied(await c.view("activate"), "UNKNOWN", "APPROVAL_REQUIRED");
  await c.run("review", { type: "architecture", decision: "approved" });
  await c.run("activate");
  await finish(c);
  denied(await c.view("complete"), "UNKNOWN", "CHECK_REQUIRED");
  const failed = await c.apply("verify", { mode: "final" });
  assert.equal(failed.outcome.results[0].status, "BLOCKED");
  denied(await c.view("complete"), "BLOCKED", "CHECK_FAILED");
  cpSync(join(examples, "copy.json"), file);
  const checked = await c.run("verify", { mode: "final" });
  assert.equal(checked.outcome.results[0].report.executed, 1);
  ready(await c.view("complete"));
  writeFileSync(file, '{"empty":"Нет данных"}');
  denied(await c.view("complete"), "UNKNOWN", "CHECK_NOT_CURRENT");
  cpSync(join(examples, "copy.json"), file);
  await c.run("verify", { mode: "final" });
  await close(c);
});

test("Пример enterprise требует структурированный CHECK, поставку на main и успешный CI", async t => {
  const { root, plan, config, client } = example(t, "enterprise");
  cpSync(join(examples, "copy.json"), join(root, "copy.json"));
  const facts = {};
  const c = client("alice", { ...catalogChecks(root), observe: () => facts });
  denied(await c.view("create", { ...plan, checks: [] }), "BLOCKED", "CHECK_REQUIRED");
  const active = (await c.run("create", plan)).plan;
  await finish(c);
  await c.run("verify", { mode: "final" });
  denied(await c.view("accept", { decision: "approved" }), "UNKNOWN", "DELIVERY_REQUIRED");
  facts.deliveries = [];
  denied(await c.view("accept", { decision: "approved" }), "BLOCKED", "DELIVERY_MISSING");
  // Имитация наблюдения доверенного клиента. Оба исхода относятся к одному результату.
  const { project, version, ...policy } = config;
  const job = { name: "test", revision: "merged", passed: false };
  facts.targetHead = "merged";
  facts.deliveries = [{
    source: "gitlab", server: "git.example.invalid", project, plan: active.id, generation: 1,
    revision: coreDecision.decisionRevision(active), policyDigest: coreDecision.decisionPolicyDigest(policy),
    id: "17", target: "main", units: ["plan"], author: "alice", authorVerified: true,
    input: "source", output: "merged", complete: true, observedAt: new Date().toISOString(),
    authorized: true, integrated: true, preserved: true, revoked: false, jobsComplete: true, jobs: [job]
  }];
  denied(await c.view("accept", { decision: "approved" }), "BLOCKED", "JOB_REQUIRED");
  job.passed = true;
  await c.run("accept", { decision: "approved" });
  await close(c);
});

test("Пример custom загружает шесть каталогов, шаблон и обязательное правило из файлов", async t => {
  const { root, plan, client } = example(t, "custom");
  cpSync(join(examples, "copy.json"), join(root, "copy.json"));
  const c = client("alice", catalogChecks(root));
  ready(await c.api.tools({ tool: "extensions", mode: "validate" }));
  const missing = await c.view("create", { ...plan, documents: {} });
  denied(missing, "BLOCKED", "PLANNING_DOCUMENT");
  assert.ok(missing.nextNodes.some(n => n.id === "scope" && n.template.includes(plan.goal)));
  const active = (await c.run("create", plan)).plan;
  assert.deepEqual([active.schema, active.workflow], ["brief", "editorial"]);
  await finish(c);
  denied(await c.view("complete"), "UNKNOWN", "CHECK_REQUIRED");
  await c.run("verify", { mode: "final" });
  await close(c);
});

test("Пример refactoring сохраняет инварианты и допускает только назначенного исполнителя", async t => {
  const { plan, client } = example(t, "refactoring");
  const c = client();
  denied(await c.view("create", { ...plan, documents: {} }), "BLOCKED", "PLANNING_DOCUMENT");
  await c.run("create", plan);
  denied(await client("bob").view("claim", first), "BLOCKED", "NOT_PLANNED");
  await c.run("claim", first);
  await finish(c);
  await c.run("release", first);
  await close(c);
});

test("Пример migration требует откат, порядок задач и измерение размера", async t => {
  const { plan, client } = example(t, "migration");
  const sizes = {};
  const c = client("alice", { observe: () => ({ sizes }) });
  const incomplete = structuredClone(plan);
  delete incomplete.documents.rollback;
  denied(await c.view("create", incomplete), "BLOCKED", "PLANNING_DOCUMENT");
  await c.run("create", plan);
  denied(await c.view("begin", first), "UNKNOWN", "SIZE_UNKNOWN");
  sizes["T-01"] = { added: 65, deleted: 40, complete: true };
  sizes["T-02"] = { added: 10, deleted: 5, complete: true };
  denied(await c.view("begin", first), "BLOCKED", "SIZE_LIMIT");
  denied(await c.view("begin", { unit: "T-02" }), "BLOCKED", "ORDER");
  sizes["T-01"].deleted = 35;
  await finish(c);
  await finish(c, "T-02");
  await close(c);
});

test("Схема strict сама по себе не требует запуска, политика strict требует анализа", async t => {
  const { plan, client } = example(t, "quick");
  const { documents } = JSON.parse(readFileSync(join(examples, "strict/plan.json"), "utf8"));
  const c = client();
  const active = (await c.run("create", { ...plan, schema: "strict", documents })).plan;
  assert.equal(active.schema, "strict");
  assert.equal(active.checks.length, 0);
  await finish(c);
  await close(c);
  const strict = example(t, "strict");
  const api = strict.client();
  await api.run("propose", strict.plan);
  await api.run("review", { type: "architecture", decision: "approved" });
  await api.run("activate");
  denied(await api.view("verify", { mode: "final" }), "UNKNOWN", "COVERAGE_UNKNOWN");
});

test("Политика API заменяет раздел acceptance целиком", async t => {
  for (const keepManual of [true, false]) {
    const { plan, config, client } = example(t, "owner");
    const acceptance = keepManual ? { ...config.acceptance, require: [] } : { require: [] };
    const c = client("alice", { policy: { acceptance } });
    await c.run("create", plan);
    await finish(c);
    if (keepManual) denied(await c.view("complete"), "UNKNOWN", "APPROVAL_REQUIRED");
    else ready(await c.view("complete"));
  }
});

test("Раскладку задают внутри storage, верхний уровень YAML её не принимает", async t => {
  const { root, plan, config, client } = example(t, "owner");
  const { storage, ...rest } = config;
  writeFileSync(join(root, ".planstage/core.yaml"), JSON.stringify({ ...rest, ...storage }));
  denied(await client().view("create", plan), "BLOCKED", "CONFIG_INVALID");
});

test("Подготовка всех 80 сочетаний встроенных схем, типов и процессов на документах примеров", () => {
  const sources = {};
  for (const dir of readdirSync(examples, { withFileTypes: true }).filter(d => d.isDirectory())) {
    const { documents } = JSON.parse(readFileSync(join(examples, dir.name, "plan.json"), "utf8"));
    Object.assign(sources, documents);
  }
  const standard = ["scope", "architecture", "risks", "requirements"];
  const schemas = {
    lightweight: [], standard, strict: [...standard, "traceability", "evidence", "limits"],
    enterprise: "passport summary risks impacts scenarios screens requirements quality analysis architecture files errors safety testing details traceability release questions decisions acceptance results".split(" ")
  };
  const types = { feature: [], bugfix: ["reproduction"], migration: ["rollback"],
    refactoring: ["invariants"], research: ["questions"] };
  const workflows = { quick: [], guided: ["research", "questions"], "spec-driven": ["proposal", "requirements", "design"],
    superpowers: ["research", "options", "design", "implementation"] };
  const seed = JSON.parse(readFileSync(join(examples, "enterprise/plan.json"), "utf8"));
  for (const [schema, base] of Object.entries(schemas))
    for (const [type, extra] of Object.entries(types))
      for (const [workflow, steps] of Object.entries(workflows)) {
        const documents = Object.fromEntries([...base, ...extra, ...steps].map(id => [id, sources[id]]));
        const plan = { ...seed, project: "matrix", generation: 1, version: 5, schema, type, workflow, documents,
          checks: schema === "enterprise" ? seed.checks : [] };
        const status = corePlanning.planningStatus({ plan });
        if (workflow !== "superpowers") ready(status);
        else {
          denied(status, "BLOCKED", "PLANNING_APPROVAL");
          const revision = status.nodes.find(n => n.id === "design").revision;
          ready(corePlanning.planningStatus({ plan, facts: { approvals: { design: { revision, approved: true } } } }));
        }
      }
});

test("Команды практикума quick создают активный план в CLI", t => {
  const { root, plan } = example(t, "quick");
  const bin = resolve("bin/planstage.mjs");
  const run = (action, flags, body) => JSON.parse(execFileSync(process.execPath, [bin, "core", action, ...flags, "--json"],
    { cwd: root, input: JSON.stringify(body), encoding: "utf8" }));
  const { operationId, digest } = ready(run("create", ["--preview"], plan));
  const result = ready(run("create", ["--apply"], { ...plan, operationId, digest }));
  assert.equal(result.plan.status, "active");
  assert.equal(ready(run("next", [], { id: plan.id })).next.id, "T-01");
});

test("Практикум strict из README получает протокол после запуска проверки", async t => {
  const { root, plan, client } = example(t, "strict");
  const blocks = codeBlocks(join(examples, "README.md"), "js");
  // Читаем команды сессии без загрузчика модулей и доступа к произвольным файлам.
  const start = blocks[0].indexOf("let pending");
  assert.ok(start > 0);
  const body = [blocks[0].slice(start), ...blocks.slice(1)].join("\n");
  const session = new Script("(async () => {\n" + body + "\nreturn receipt\n})()");
  const result = await session.runInNewContext({
    api: client("alice", catalogChecks(root)).api, plan, root, join,
    copyFileSync(source, target) {
      assert.equal(source, "examples/core/copy.json");
      assert.equal(target, join(root, "copy.json"));
      cpSync(join(examples, "copy.json"), target);
    }
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  assert.equal(result.decision, "accepted");
  assert.equal(result.plan, "review-copy");
});
