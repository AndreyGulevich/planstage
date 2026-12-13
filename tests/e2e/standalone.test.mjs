import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, renameSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";

let bin, manifest, temp;
before((t) => {
  temp = mkdtempSync(join(tmpdir(), "planstage test "));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const npm = (cwd, ...args) => execFileSync("npm", args, { cwd, encoding: "utf8" });
  [manifest] = JSON.parse(
    npm(import.meta.dirname + "/../..", "pack", "--ignore-scripts", "--json", "--pack-destination", temp),
  );
  writeFileSync(join(temp, "package.json"), '{"private":true}');
  npm(
    temp,
    "install",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--omit=peer",
    "./" + manifest.filename,
  );
  assert.ok(!existsSync(join(temp, "node_modules/typescript")));
  bin = join(temp, "node_modules/planstage/bin/planstage.mjs");
});

function project(schema = "standard", provider) {
  const cwd = mkdtempSync(join(temp, "project "));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "" };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Fixture",
    "--allow-empty",
  );
  const run = (args, code = 0, input = "") => {
    const out = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd,
      env,
      input,
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(out.status, code, args.join(" ") + " " + (out.stdout + out.stderr).slice(0, 400));
    return JSON.parse(out.stdout);
  };
  const init = ["init", "--agents", "none", "--non-interactive", "--schema", schema];
  if (provider) init.push("--provider", provider);
  const preview = run([...init, "--dry-run"]);
  assert.ok(!existsSync(join(cwd, ".planstage")));
  run([...init, "--revision", preview.revision]);
  const create = ["create", "--slug", "timer", "--name", "Таймер", "--issue", "TEST-1", "--base", "main"];
  return { cwd, git, run, create };
}

test("Архив содержит руководство и все команды для работы с планом", () => {
  const { run } = project();
  const { help, version } = run(["--help"]);
  assert.equal(version, manifest.version);
  for (const op of "list create status next read write roadmap stage impact validate readiness mr diff review overlaps".split(
    " ",
  ))
    assert.match(help, new RegExp("planstage " + op + "\\b"));
  assert.ok(manifest.files.some((f) => f.path === "README.md"));
  assert.ok(!manifest.files.some((f) => /^(?:tests|src|examples|docs)\//.test(f.path)));
});

test("Изолированный Git-проект без package.json проходит путь от создания до закрытия", () => {
  const { cwd, git, run, create } = project();
  const preview = run([...create, "--dry-run"]);
  assert.deepEqual(run(["list"]).plans, []);
  const { id, revision, path } = run(create);
  assert.equal(preview.id, id);
  assert.equal(run(["list", "--search", "таймер"]).plans[0].id, id);
  assert.equal(run(["read", "timer", "goal"]).revision, revision);
  assert.equal(run(["next", id]).next, null);
  assert.ok(run(["validate", id, "--mode", "review"], 1).errors.length);
  const write = (section, value, stamp, code = 0, ...args) =>
    run(["write", id, section, "--file", "-", "--revision", stamp, ...args], code, value);
  const read = () => readFileSync(join(cwd, path), "utf8");
  const draft = read();
  write("goal", "Пример", revision, 0, "--dry-run");
  assert.equal(read(), draft);
  const goal = write("goal", "Остановить часы", revision);
  const actual = read();
  assert.match(write("goal", "Затереть", revision, 2).errors[0].message, /Редакция/);
  assert.equal(read(), actual);
  const stage = "| ST-01 | Пауза | Нет | 10 | 0 | 10 | - | Pending |";
  const check = "| CHECK-01 | Секунды не меняются | Pending |";
  let stamp = goal.revision;
  for (const [section, text] of Object.entries({
    scope: "Один раунд",
    architecture: "Монотонные часы",
    risks: "Повторная пауза",
    requirements: "| FR-01 | Остановка |",
    stages: stage,
    checks: check,
  }))
    stamp = write(section, text, stamp).revision;
  assert.equal(run(["next", id]).next, "ST-01");
  assert.equal(run(["status", id]).status, "active");
  assert.equal(run(["stage", id, "ST-01"]).id, "ST-01");
  assert.equal(run(["roadmap", id, "--stage", "ST-01"]).status, "Pending");
  assert.deepEqual(run(["validate", id, "--mode", "stage", "--stage", "ST-01"]).errors, []);
  assert.ok(run(["validate", id, "--mode", "final"], 1).errors.length);
  assert.deepEqual(run(["check", "--all"]).errors, []);
  const close = ["complete", id, "--reason", "Проверка пройдена", "--revision"];
  run([...close, stamp], 2);
  assert.ok(existsSync(join(cwd, path)));
  writeFileSync(join(cwd, "timer.txt"), "paused");
  git("add", "timer.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Pause timer");
  stamp = write(
    "stages",
    stage.replace("Pending", "Committed").replace(" - ", " " + git("rev-parse", "HEAD") + " "),
    stamp,
  ).revision;
  const open = run(["validate", id, "--mode", "final"], 1);
  assert.ok(open.pending.some((issue) => issue.entityId === "CHECK-01"));
  stamp = write("checks", "| CHECK-01 | Секунды не меняются |", stamp).revision;
  const legacy = run(["validate", id, "--mode", "final"], 1);
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.pending[0].entityId, "CHECK-01");
  run([...close, stamp], 2);
  stamp = write("checks", check.replace("Pending", "Passed"), stamp).revision;
  run(["verify", id, "--to", "verifying", "--reason", "Проверка", "--revision", stamp]);
  const current = run(["read", id, "checks"]).revision;
  assert.deepEqual(run(["validate", id, "--mode", "final"]).errors, []);
  const log = "Пауза проверена\n";
  const proof = {
    plan: id,
    revision: current,
    stage: "ST-01",
    check: "CHECK-01",
    source: "commit",
    input: git("rev-parse", "HEAD"),
    author: "Test",
    limitations: ["fixture"],
    result: "passed",
    log: "test.log",
    digest: createHash("sha256").update(log).digest("hex"),
  };
  writeFileSync(join(cwd, "proof.json"), JSON.stringify({ records: [proof] }));
  const delivery = ["delivery", id, "--file", "proof.json"];
  assert.equal(run(delivery, 1).status, "BLOCKED");
  writeFileSync(join(cwd, "test.log"), log);
  assert.equal(run(delivery).status, "READY");
  run([...close, current]);
  assert.equal(run(delivery, 1).status, "BLOCKED");
  assert.equal(run(["list", "--status", "completed"]).plans[0].id, id);
  assert.deepEqual(run(["doctor"]).errors, []);
  assert.ok(!existsSync(join(cwd, "package.json")));
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("Ошибочные аргументы и конфликт создания не меняют файлы", () => {
  const { run, create, cwd } = project("lightweight");
  for (const args of [
    [...create, "extra"],
    [...create, "--force"],
    ["stage", "timer"],
    ["write", "timer", "goal"],
  ])
    assert.ok(run(args, 2).errors.length);
  const plan = run(create);
  const path = join(cwd, plan.path);
  const before = readFileSync(path);
  assert.match(run(create, 2).errors[0].message, /Уже существует/);
  assert.deepEqual(readFileSync(path), before);
});

test("Профиль vinteo-v1 сохраняет 24 раздела и диагностику черновика", () => {
  const { run, create } = project("vinteo-v1");
  const { id, revision } = run(create);
  assert.equal(run(["read", id, "24", "--links"]).revision, revision);
  assert.equal(run(["next", id]).revision, revision);
  assert.ok(run(["validate", id, "--mode", "draft"]).pending.length);
  assert.ok(run(["validate", id, "--mode", "review"], 1).errors.length);
  assert.equal(run(["status", id]).id, id);
  assert.deepEqual(run(["impact", id]).mapping, []);
});

test("Правка последнего раздела сохраняет историю переходов и защищает старый журнал", () => {
  const { run, create, cwd } = project("lightweight");
  const { id, revision, path } = run(create);
  run(["block", id, "--reason", "Ожидаем ответ", "--revision", revision]);
  const current = run(["read", id, "checks"]).revision;
  run(["resume", id, "--reason", "Получен ответ", "--revision", current]);
  const file = join(cwd, path);
  const write = (code) =>
    run(
      ["write", id, "checks", "--file", "-", "--revision", run(["read", id, "checks"]).revision],
      code,
      "| CHECK-01 | Пауза | Passed |",
    );
  write(0);
  const text = readFileSync(file, "utf8");
  assert.match(text, /active → blocked — Ожидаем ответ/);
  assert.match(text, /blocked → active — Получен ответ/);
  const old = text.replace(/^## PlanStage .*$/m, "");
  assert.notEqual(old, text);
  writeFileSync(file, old);
  assert.match(write(2).errors[0].message, /истори/);
  assert.equal(readFileSync(file, "utf8"), old);
});

function proofProject(provider) {
  const { run, create, git, cwd } = project("lightweight", provider);
  const { id, path } = run(create);
  const file = join(cwd, path);
  const projectUrl = "https://git.example.test/team/project";
  git("remote", "add", "origin", projectUrl);
  const request = {
    number: 7,
    target: "main",
    base: "a".repeat(40),
    head: "b".repeat(40),
    merged: "c".repeat(40),
  };
  const draft = readFileSync(file, "utf8");
  const save = (status) => {
    const cells = provider === "manual" ? "-" : "!7";
    const sections = [
      "Цель",
      "Раунд",
      "| ST-01 | Пауза | Нет | 1 | 0 | 1 | " + cells + " | " + status + " |",
      "| CHECK-01 | Таймер | Passed |",
    ];
    writeFileSync(
      file,
      draft.replace(/^## .*$/gm, (h) => h + "\n\n" + sections.shift()),
    );
    return run(["read", id, "goal"]).revision;
  };
  writeFileSync(join(cwd, "log.txt"), "OK");
  const record = (revision) => ({
    plan: id,
    revision,
    stage: "ST-01",
    check: "CHECK-01",
    source: provider,
    input: provider === "manual" ? revision : request.merged,
    name: "Пауза",
    reason: "Секунды не меняются",
    log: "log.txt",
    digest: createHash("sha256").update("OK").digest("hex"),
    result: "passed",
    author: "Test",
    limitations: [],
  });
  return { run, id, cwd, request, projectUrl, save, record };
}

test("Ручная приёмка отдельно от слияния", () => {
  const { run, id, cwd, save, record } = proofProject("manual");
  save("Committed");
  run(["validate", id, "--mode", "final"], 1);
  let revision;
  for (const status of ["Merged", "Accepted"]) {
    revision = save(status);
    writeFileSync(join(cwd, "proof.json"), JSON.stringify({ records: [record(revision)] }));
    const proof = run(["delivery", id, "--file", "proof.json"]);
    assert.equal(proof.progress.manual, 1);
    assert.equal(proof.progress.merged, 0);
    assert.deepEqual(run(["validate", id, "--mode", "final"]).errors, []);
  }
  run(["complete", id, "--reason", "Принято", "--revision", revision]);
});

test("Переносимый GitLab требует совпадения MR, проекта, цели и двух ответов провайдера", () => {
  const { id, cwd, save, record, projectUrl, request } = proofProject("gitlab");
  const records = [record(save("Merged"))];
  const check = (mr, project = projectUrl, drift = false) => {
    const input = JSON.stringify({ id, records, project, drift, mergeRequests: { "ST-01": mr } });
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      import { createPlanStage } from "planstage";
      const { id, records, project, drift, mergeRequests } = JSON.parse(process.argv[1]);
      let calls = 0;
      const provider = { type: "gitlab", project, async inspect(request, verify) {
        if (!verify) throw Error();
        ++calls;
        return { ...request, projectId: 1, title: "Test", start: request.base,
          source: "feature", approver: 1, run: drift ? calls : 1 };
      }};
      const api = createPlanStage({ root: process.cwd(), provider });
      const report = await api.delivery(id, { records, mergeRequests });
      console.log(JSON.stringify([report.status, calls]));
    `,
          input,
        ],
        { cwd, encoding: "utf8" },
      ),
    );
  };
  assert.deepEqual(check(request), ["READY", 2]);
  assert.deepEqual(check(request, projectUrl, true), ["BLOCKED", 2]);
  assert.deepEqual(check(request, projectUrl + "2"), ["BLOCKED", 0]);
  for (const mismatch of [{ number: 8 }, { target: "other" }, { merged: request.head }])
    assert.deepEqual(check({ ...request, ...mismatch }), ["BLOCKED", 0]);
});

test("Public package exposes the CLI, API and templates under one name", () => {
  assert.equal(manifest.name, "planstage");
  const { cwd, run } = project();
  assert.ok(existsSync(join(cwd, ".planstage/config.yaml")));
  assert.ok(!existsSync(join(cwd, ".planflow")));
  assert.equal(run(["schema", "create", "local-test"]).path, ".planstage/schemas/local-test/schema.yaml");
  run(["agent", "install", "--agents", "codex"]);
  assert.ok(existsSync(join(cwd, ".agents/skills/planstage-plan/SKILL.md")));
  const result = execFileSync(process.execPath, ["--input-type=module", "-e",
    'import {createPlanStage} from "planstage"; console.log(createPlanStage({root:process.cwd()}).profile.id)'],
    { cwd, encoding: "utf8" });
  assert.equal(result.trim(), "standard");
});

test("Existing PlanFlow projects keep their directory and reject ambiguous configuration", () => {
  const { cwd, run, create } = project();
  const { id } = run(create);
  const old = join(cwd, ".planflow"), current = join(cwd, ".planstage");
  renameSync(current, old);
  const file = join(old, "manifest.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...meta, version: "0.1.0-alpha.24" }));
  const preview = run(["update", "--dry-run"]);
  run(["update", "--revision", preview.revision]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, manifest.version);
  assert.equal(run(["list"]).plans[0].id, id);
  assert.equal(run(["schema", "create", "extra"]).path, ".planflow/schemas/extra/schema.yaml");
  assert.ok(!existsSync(current));
  mkdirSync(current);
  assert.match(run(["config"], 2).errors[0].message, /\.planflow/);
});
