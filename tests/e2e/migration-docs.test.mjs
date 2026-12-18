import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeBlocks } from "../helpers/doc-examples.mjs";
import { emptyProject, legacyProject, project, temp } from "../helpers/packed.mjs";
import {snapshot} from "../helpers/core-public.mjs";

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
  assert.equal(fresh.run(init).schemaVersion, 6);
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

test("Прежний запрос итоговой проверки v5 не выполняется в новом Core",()=>{
  const [request]=codeBlocks("docs/core-migration.ru.md","json");
  assert.ok(request);
  const {cwd,run}=emptyProject();
  run(["init"]);
  const before=snapshot(cwd);
  const result=run(["core","verify","--apply"],1,request);
  assert.equal(result.reasons[0].code,"INVALID_REQUEST");
  assert.deepEqual(snapshot(cwd),before);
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
  const state=run(["core","migrate","inspect"],2);
  assert.equal(state.reasons[0].code,"INVALID_CALL");
  assert.match(run(["init","--schema-version","5"],2).errors[0].message,/schema-version/);
  const create=["create","--name","Timer","--slug","timer","--issue","DEV-1"];
  assert.equal(run(create,1).reasons[0].code,"UNSUPPORTED_FORMAT");
  const first = run(command("create "));
  assert.equal(first.status, "READY");
  assert.match(readFileSync(join(cwd, first.path), "utf8"), /schemaVersion:\s*4\b/);
  assert.equal(existsSync(join(cwd, ".planstage/core.yaml")), false);
  const fresh = emptyProject();
  assert.equal(fresh.run(["init"]).schemaVersion, 6);
  assert.notEqual(fresh.run(create,2).status,"READY");
});

test("Проверки обновления различают несовместимые манифесты навыков и проекта v4", () => {
  const { cwd, run, create } = project();
  run(create);
  run(["agent", "install", "--agents", "codex"]);
  const update = command("update "), inspect = ["core","migrate","inspect"], skills = command("agent update ");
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
  assert.equal(denied.reasons[0].code, "INVALID_CALL");
  restoreProject();
  assert.equal(run(update).dryRun, true);
  assert.equal(run(skills).dryRun, true);
  assert.equal(run(inspect,2).reasons[0].code,"INVALID_CALL");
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


test("Перед обновлением опись v4 получают отдельной командой прежнего клиента",()=>{
  const line=codeBlocks(guide,"sh").flatMap(block=>block.split("\n")).find(row=>row.startsWith('"$OLD_PF" doctor'));
  assert.equal(line,'"$OLD_PF" doctor --json');
  const {run,create}=project();
  const created=run(create);
  const {plans}=run(line.split(" ").slice(1,-1));
  assert.equal(plans.length,1);
  assert.equal(plans[0].id,created.id);
  assert.equal(plans[0].revision,created.localRevision);
});
