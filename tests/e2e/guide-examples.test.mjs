import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { emptyProject, temp } from "../helpers/packed.mjs";

test("Практикум v5 с ручной приёмкой требует голоса и сохраняет протокол поколения", () => {
  const { cwd, run } = emptyProject();
  const pkg = join(temp, "node_modules/planstage");
  const [settings] = codeBlocks(join(pkg, "guide/configuration.md"), "yaml");
  const [change] = codeBlocks(join(pkg, "README.ru.md"), "json");
  mkdirSync(join(cwd, ".planstage"));
  writeFileSync(join(cwd, ".planstage/core.yaml"), settings + "\n");
  const { id } = run(["create", "--name", "Поиск по каталогу", "--slug", "search", "--issue", "CAT-1"]);
  const core = (args, body, code = 0) => run(["core", ...args], code, JSON.stringify(body));
  function confirm(action, body) {
    const { status, operationId, digest } = core([action, "--preview"], body);
    assert.equal(status, "READY");
    return core([action, "--apply"], { ...body, operationId, digest });
  }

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
