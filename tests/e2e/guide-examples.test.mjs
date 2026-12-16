import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { emptyProject, temp } from "../helpers/packed.mjs";

function commands(run) {
  const core = (args, body, code = 0) => run(["core", ...args], code, JSON.stringify(body));
  function confirm(action, body, preview = core([action, "--preview"], body)) {
    const { status, operationId, digest } = preview;
    assert.equal(status, "READY");
    return core([action, "--apply"], { ...body, operationId, digest });
  }
  return { core, confirm };
}

test("Правка из руководства сохраняет документы и не перезаписывает параллельное изменение", () => {
  const page = join(temp, "node_modules/planstage/guide/continuation.md");
  const [example] = codeBlocks(page, "js").filter(block => block.includes("export function reviseSearch("));
  assert.ok(example, "В главе о продолжении нужен пример reviseSearch");
  const script = new Script(example.replace("export function ", "function ") +
    "\nJSON.stringify(reviseSearch(JSON.parse(snapshot)))", { filename: page });
  const request = snapshot => JSON.parse(script.runInNewContext({ snapshot: JSON.stringify(snapshot) },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } }));
  const { run, git } = emptyProject();
  const { id, plan } = run(["create", "--name", "Поиск", "--slug", "search", "--issue", "CAT-1", "--base", "main"]);
  assert.equal(plan.status, "draft");
  const { core, confirm } = commands(run);
  const status = () => core(["status"], { id });
  const initial = status();
  assert.deepEqual(initial.plan.documents, { issue: "CAT-1", base: "main " + git("rev-parse", "HEAD") });
  const stale = request(initial);
  const documents = { ...initial.plan.documents, contract: "Не менять API" };
  confirm("revise", {
    id, reason: "Согласован контракт", expectedRevision: initial.revisions.files,
    change: { documents, units: [{ id: "T-03", title: "Интерфейс", paths: ["src/ui"] }] }
  });
  const current = status();
  const denied = core(["revise", "--preview"], stale, 1);
  assert.equal(denied.status, "BLOCKED");
  assert.ok(denied.reasons.some(r => r.code === "STALE_REVISION"));
  assert.deepEqual(status().revisions, current.revisions);
  const body = request(current);
  assert.equal(body.expectedRevision, current.revisions.files);
  const view = core(["revise", "--preview"], body);
  assert.deepEqual(view.impact.documents, ["retry"]);
  confirm("revise", body, view);
  const saved = status();
  assert.deepEqual(saved.plan.units, current.plan.units);
  assert.match(saved.plan.documents.retry, /Повторить/);
  assert.deepEqual(saved.plan.documents, { ...documents, retry: saved.plan.documents.retry });
  assert.throws(() => request(saved), /retry/);

  confirm("activate", { id });
  const contexts = codeBlocks(join(temp, "node_modules/planstage/guide/agents.md"), "sh")
    .map(block => block.match(/^echo '(.+)' \| npx --offline planstage core context --json$/m))
    .filter(Boolean).map(match => JSON.parse(match[1]));
  const focused = contexts.find(input => input.mode === "focused");
  const full = contexts.find(input => input.mode === "full");
  assert.ok(focused && full);
  for (const input of [focused, { ...focused, mode: "stage" }]) {
    const result = core(["context"], input);
    assert.ok(result.omitted.includes("documents"));
    assert.equal(result.plan, undefined);
    assert.deepEqual(result.boundaries.paths, ["src/ui"]);
    assert.equal(result.authority.confirmed, false);
    assert.match(result.text, /Обсуди план без записи/);
    assert.ok(!result.text.includes(documents.contract));
  }
  const result = core(["context"], full);
  assert.deepEqual(result.plan.documents, saved.plan.documents);
  assert.ok(!result.text.includes(documents.contract));
});

test("Практикум v5 с ручной приёмкой требует голоса и сохраняет протокол поколения", () => {
  const { cwd, run } = emptyProject();
  const pkg = join(temp, "node_modules/planstage");
  const [settings] = codeBlocks(join(pkg, "guide/configuration.md"), "yaml");
  const [change] = codeBlocks(join(pkg, "README.ru.md"), "json");
  mkdirSync(join(cwd, ".planstage"));
  writeFileSync(join(cwd, ".planstage/core.yaml"), settings + "\n");
  const { id } = run(["create", "--name", "Поиск по каталогу", "--slug", "search", "--issue", "CAT-1"]);
  const { core, confirm } = commands(run);
  confirm("revise", JSON.parse(change));
  confirm("activate", { id });
  const denied = core(["begin", "--preview"], { id, unit: "T-03" }, 1);
  assert.ok(denied.reasons.some(r => r.code === "DEPENDENCY_PENDING"));
  for (const unit of ["T-01", "T-02", "T-03", "T-04"]) {
    confirm("begin", { id, unit });
    confirm("finish", { id, unit });
  }
  const pending = core(["complete", "--preview"], { id }, 2);
  assert.equal(pending.status, "UNKNOWN");
  assert.ok(pending.reasons.some(r => r.code === "APPROVAL_REQUIRED"));

  // Из примера берём только аргументы, не исполняя произвольный текст из Markdown.
  const calls = codeBlocks(join(pkg, "guide/verification.md"), "sh");
  const vote = calls.map(s => s.match(/^planstage_preview accept '(.+)'$/m)).find(Boolean);
  assert.ok(vote, "В главе о ручной приёмке нужен пример записи решения через accept");
  const input = JSON.parse(vote[1]);
  assert.equal(input.decision, "approved");
  confirm("accept", input);
  confirm("complete", { id });
  const { receipt, checksum } = core(["receipt"], { id, generation: 1 });
  assert.equal(receipt.version, 1);
  assert.equal(receipt.decision, "accepted");
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, ".planstage/receipts/search/1.json"), "utf8")),
    { receipt, checksum });
  assert.equal(core(["status"], { id }).axes.acceptance.current, "READY");
});
