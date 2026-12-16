import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { emptyProject, legacyProject, project } from "../helpers/packed.mjs";

const guide = "docs/migration.md";
function command(prefix, path = guide) {
  const lines = codeBlocks(path, "sh").flatMap(block => block.split("\n"));
  const line = lines.find(line => line.startsWith("planstage " + prefix) || line.startsWith('"$PF" ' + prefix));
  assert.ok(line, path + " — " + prefix);
  // run добавляет --json и передаёт пустой stdin. Команды не исполняются оболочкой.
  return line.replace(/ < \/dev\/null$/, "").split(/\s+/).slice(1).filter(word => word !== "--json");
}

test("При переходе с 0.6.1 пример с registryFormat 3 явно выбирает прежний установщик", () => {
  const section = readFileSync(guide, "utf8").split("## From 0.6.1")[1].split("###")[0];
  const [_, init] = section.match(/`(init(?: [^`]+)?)`/) ?? [];
  assert.ok(init);
  const { run, cwd } = emptyProject();
  const result = run([...init.split(" "), "--non-interactive"]);
  assert.equal(result.registry?.status, "READY");
  assert.equal(JSON.parse(readFileSync(join(cwd, ".planstage/manifest.json"))).registryFormat, 3);
});

test("Пустой каталог v4 блокирует перенос, первый план создаётся по инструкции в v4", () => {
  const { run, cwd } = project();
  const state = run(command("core migrate inspect", "docs/core-migration.ru.md"), 1);
  assert.equal(state.status, "BLOCKED");
  assert.equal(state.reasons[0].code, "NO_PLANS");
  assert.equal(run(["init", "--schema-version", "5"], 2).errors[0].message, "MIGRATION_REQUIRED");
  const create = ["create", "--name", "Timer", "--slug", "timer", "--issue", "DEV-1"];
  assert.equal(run(create, 1).reasons[0].code, "MIGRATION_REQUIRED");
  const first = run(command("create "));
  assert.equal(first.status, "READY");
  assert.match(readFileSync(join(cwd, first.path), "utf8"), /schemaVersion:\s*4\b/);
  assert.equal(existsSync(join(cwd, ".planstage/core.yaml")), false);
  const fresh = emptyProject();
  assert.equal(fresh.run(["init"]).schemaVersion, 5);
  assert.equal(fresh.run(create).schemaVersion, 5);
});

test("Проверки обновления различают несовместимые манифесты навыков и проекта v4", () => {
  const { cwd, run, create } = project();
  run(create);
  run(["agent", "install", "--agents", "codex"]);
  const update = command("update "), inspect = command("core migrate inspect"), skills = command("agent update ");
  const unsupported = path => {
    const file = join(cwd, path);
    const original = readFileSync(file);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), version: "0.16.0-alpha.99" }));
    return () => writeFileSync(file, original);
  };
  const checkError = (args, file) => {
    const error = run(args, 2).errors[0];
    assert.match(error.message, /UNSUPPORTED_MANIFEST_VERSION/);
    assert.equal(error.file, file);
  };
  const skillsPath = ".agents/skills/.planstage.json";
  const projectPath = ".planstage/manifest.json";
  const restoreSkills = unsupported(skillsPath);
  checkError(skills, skillsPath);
  restoreSkills();
  const restoreProject = unsupported(projectPath);
  checkError(update, projectPath);
  checkError(skills, projectPath);
  const denied = run(inspect, 2);
  assert.equal(denied.status, "UNKNOWN");
  assert.equal(denied.reasons[0].code, "UNSUPPORTED_MANIFEST_VERSION");
  restoreProject();
  assert.equal(run(update).dryRun, true);
  assert.equal(run(skills).dryRun, true);
  assert.equal(run(inspect).status, "READY");
});

test("После переноса конфигурации PlanFlow просмотр установки навыков требует манифест", () => {
  const { cwd, run } = legacyProject();
  renameSync(join(cwd, ".planstage"), join(cwd, ".planflow"));
  const manifest = join(cwd, ".planflow/manifest.json"), backup = join(cwd, "saved-manifest.json");
  renameSync(manifest, backup);
  const install = command("agent install ");
  assert.equal(run(install, 2).errors[0].message, "REGISTRY_UNAVAILABLE");
  renameSync(backup, manifest);
  assert.equal(run(install).dryRun, true);
  assert.equal(existsSync(join(cwd, ".agents")), false);
});
