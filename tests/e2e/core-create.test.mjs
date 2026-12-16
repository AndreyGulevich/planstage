import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, appendFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { emptyProject, project, legacyProject } from "../helpers/packed.mjs";

const create = ["create", "--name", "Clock", "--slug", "clock", "--issue", "TASK-1"];

test("Обычный create создаёт черновик Core v5 с init и без него", () => {
  for (const initialize of [true, false]) {
    const { run, cwd, git } = emptyProject();
    if (initialize) {
      const preview = run(["init", "--dry-run"]);
      assert.deepEqual(preview.files, [".planstage/core.yaml"]);
      assert.equal(existsSync(join(cwd, ".planstage")), false);
      const init = run(["init", "--revision", preview.revision]);
      assert.equal(init.schemaVersion, 5);
      assert.deepEqual(run(["init"]).files, []);
    }
    const before = git("status", "--porcelain");
    const preview = run([...create, "--dry-run"]);
    assert.equal(preview.plan.version, 5);
    assert.equal(git("status", "--porcelain"), before);
    const created = run(create);
    assert.equal(created.schemaVersion, 5);
    assert.equal(created.path, "docs/plans/clock.md");
    assert.equal(created.plan.status, "draft");
    assert.equal(created.actor, "local");
    const retry = [...create, "--operation-id", created.operationId];
    assert.deepEqual(run(retry), created);
    assert.equal(run([...retry, "--type", "bugfix"], 1).reasons[0].code, "OPERATION_CONFLICT");
    assert.equal(created.plan.documents.issue, "TASK-1");
    assert.equal(existsSync(join(cwd, ".planstage/config.yaml")), false);
    assert.deepEqual(run(["core", "status"], 0, JSON.stringify({ id: created.id })).plan, created.plan);
    assert.equal(run(create, 1).reasons[0].code, "PLAN_EXISTS");
    assert.match(run(["create", "--help"]).help, /v5/);
  }
});

test("Просмотр v5 связывает подтверждение с запросом, настройками и SHA базы", () => {
  const { run, cwd, git } = emptyProject();
  run(["init", "--schema", "standard"]);
  const args = [...create, "--schema-version=5", "--base", "main"];
  const view = run([...args, "--dry-run"]);
  const confirm = ["--operation-id", view.operationId, "--digest", view.digest];
  assert.equal(view.plan.schema, "standard");
  assert.equal(view.plan.documents.base, "main " + git("rev-parse", "main"));
  assert.equal(run([...args, "--type", "bugfix", ...confirm], 1).reasons[0].code, "STALE_PREVIEW");
  appendFileSync(join(cwd, ".planstage/core.yaml"), "\n# edit\n");
  assert.equal(run([...args, ...confirm], 1).reasons[0].code, "STALE_PREVIEW");
  assert.equal(existsSync(join(cwd, view.path)), false);
  const next = run([...args, "--dry-run"]);
  const apply = [...args, "--operation-id", next.operationId, "--digest", next.digest];
  const result = run(apply);
  assert.deepEqual(run(apply), result);
  assert.equal(result.plan.version, 5);
});

test("Прежние параметры не включают запись v4, прежний каталог требует переноса", () => {
  for (const setup of [project, legacyProject]) {
    const { run, cwd, create: previous } = setup();
    const old = run(previous);
    const path = join(cwd, old.path);
    const original = readFileSync(path);
    for (const args of [create, [...create, "--dry-run"]])
      assert.equal(run(args, 1).reasons[0].code, "MIGRATION_REQUIRED");
    for (const extra of [["--composition", "{}"], ["--actor", "alice"], ["--schema-version", "3"],
      ["--schema-version", "4", "--schema-version=5"]])
      assert.ok(run([...create, ...extra], 2).errors.length);
    assert.equal(existsSync(join(cwd, ".planstage/core.yaml")), false);
    assert.deepEqual(readFileSync(path), original);
    const migrate = (mode, input = {}, flags = []) =>
      run(["core", "migrate", mode, ...flags], 0, JSON.stringify(input));
    const { digest } = migrate("preview");
    const operationId = "switch";
    migrate("apply", { operationId, digest }, ["--isolated-copy"]);
    migrate("verify", { operationId });
    assert.equal(run(create).plan.version, 5);
    assert.deepEqual(readFileSync(path), original);
  }
});

test("Потеря конфигурации при наличии реестра запрещает автоматическое создание v5", () => {
  const { cwd, run, git } = project();
  unlinkSync(join(cwd, ".planstage/config.yaml"));
  const before = git("status", "--porcelain");
  const result = run(create, 2);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.reasons[0].code, "REGISTRY_UNAVAILABLE");
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(existsSync(join(cwd, ".planstage/core.yaml")), false);
  assert.equal(existsSync(join(cwd, "docs/plans/clock.md")), false);
});
