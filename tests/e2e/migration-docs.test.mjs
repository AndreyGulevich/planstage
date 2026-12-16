import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { emptyProject, legacyProject, project, temp } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";

const guide = "docs/migration.md";
function command(prefix, path = guide) {
  const lines = codeBlocks(path, "sh").flatMap(block => block.split("\n"));
  const line = lines.find(line => line.startsWith("planstage " + prefix) || line.startsWith('"$PF" ' + prefix));
  assert.ok(line, path + " — " + prefix);
  // run добавляет --json и передаёт пустой stdin. Команды не исполняются оболочкой.
  return line.replace(/ < \/dev\/null$/, "").split(/\s+/).slice(1).filter(word => word !== "--json");
}

for (const path of ["docs/schemas.md", "docs/schemas.ru.md"]) {
  test(path + " показывает standard до init и фактическую схему после него", () => {
    const { cwd, run } = emptyProject();
    assert.equal(run(command("config ", path)).schema, "standard");
    assert.equal(existsSync(join(cwd, ".planstage")), false);
    run(["init", "--schema-version", "4", "--schema", "strict", "--agents", "none"]);
    assert.equal(run(command("config --json", path)).schema, "strict");
  });
}

test("Обычный init создаёт Core в новом проекте и подключает реестр в клоне v4", () => {
  const init = command("init --json", "docs/coordination.md");
  const fresh = emptyProject();
  assert.equal(fresh.run(init).schemaVersion, 5);
  const source = project(), clone = emptyProject();
  for (const dir of [".planstage", "docs"])
    cpSync(join(source.cwd, dir), join(clone.cwd, dir), { recursive: true });
  const { registry } = clone.run(init);
  assert.equal(registry.status, "READY");
  assert.equal(registry.protocol, 3);
  assert.equal(existsSync(join(clone.cwd, ".planstage/core.yaml")), false);
});

test("Привязка v4 запрещает даже просмотр карты migrate-delivery", () => {
  const { run } = project();
  const file = join(temp, "map.json");
  writeFileSync(file, JSON.stringify({ config: run(["config"]), plans: [] }));
  const preview = command('migrate-delivery --map "$MAP" --dry-run');
  const result = run(preview.map(arg => arg === '"$MAP"' ? file : arg), 2);
  assert.match(result.errors[0].message, /подключён к реестру/);
});

for (const path of [guide, "guide/legacy.md"]) {
  test(path + " обновляет проект и навыки v4 только со своими редакциями", () => {
    const { cwd, run, create } = project();
    const plan = join(cwd, run(create).path);
    const original = readFileSync(plan);
    run(["agent", "install", "--agents", "codex"]);
    // Изменяем только отступы, чтобы оба просмотра предложили запись без подмены версий и хешей.
    for (const file of [".planstage/manifest.json", ".agents/skills/.planstage.json"]) {
      const location = join(cwd, file);
      writeFileSync(location, JSON.stringify(JSON.parse(readFileSync(location))));
    }
    const update = (operation, own, other) => {
      const preview = command(operation + " --dry-run", path);
      const apply = command(operation + " --revision", path);
      const { revision, files } = run(preview);
      assert.ok(files.length);
      const args = value => apply.map(word => word === own ? value : word);
      assert.match(run(args(other), 2).errors[0].message, /--dry-run/);
      assert.deepEqual(run(args(revision)).files, files);
      assert.deepEqual(run(preview).files, []);
      return revision;
    };
    const agent = "agent update --agents codex";
    const old = run(command(agent + " --dry-run", path));
    const projectRevision = update("update", '"$PROJECT_REV"', old.revision);
    update(agent, '"$SKILLS_REV"', projectRevision);
    assert.deepEqual(readFileSync(plan), original);
    assert.equal(existsSync(join(cwd, ".planstage/core.yaml")), false);
  });
}

test("Повторная итоговая проверка v5 через доверенный клиент открывает приёмку", async () => {
  const [request] = codeBlocks("docs/core-migration.ru.md", "json");
  assert.ok(request, "Запрос повторной проверки CHECK");
  const { createPlanStageCore } = await installed();
  const { cwd: root } = emptyProject();
  const runner = { version: "1", noFilesReason: "Проверка таймера в памяти",
    run: () => ({ passed: true, observed: "60 секунд", selected: 1, executed: 1, failed: 0, skipped: 0 }) };
  const api = createPlanStageCore({ root, runners: { C: runner } });
  const apply = async input => {
    const view = await api.preview(input);
    assert.equal(view.status, "READY", JSON.stringify(view.reasons));
    const result = await api.apply({ ...input, operationId: view.operationId, digest: view.digest });
    assert.equal(result.status, "READY", JSON.stringify(result.reasons));
    return result;
  };
  const id = "timer";
  await apply({ id, action: "create", title: "Таймер", tasks: ["Запустить"], checks: [{ id: "C", type: "unit" }] });
  await apply({ id, action: "finish", unit: "T-01" });
  const complete = { id, action: "complete" };
  assert.notEqual((await api.preview(complete)).status, "READY");
  const result = await apply(JSON.parse(request));
  assert.deepEqual(result.outcome.results.map(check => check.id), ["C"]);
  assert.equal((await api.preview(complete)).status, "READY");
});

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
