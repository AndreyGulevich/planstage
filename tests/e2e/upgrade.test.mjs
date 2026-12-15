import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const {
  PLANFLOW_PILOT: input,
  PLANFLOW_UPGRADE_A: a,
  PLANFLOW_UPGRADE_B: b,
} = process.env;
const read = (file) => readFileSync(file, "utf8");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const name = "@scope/planflow";

function pilot(t) {
  const root = temp(t);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const bundle = join(input, "pilot.bundle");
  assert.equal(
    sha(readFileSync(bundle)),
    "91c4f7d5573f8d256f7f904d61e39ac96287c32a0ddf2c87adf61e4e90480cf5",
  );
  git("clone", "-q", "--branch", "main", bundle, ".");
  git("remote", "remove", "origin");
  const before = git("rev-parse", "HEAD");
  const checks = read(join(input, "pilot.sha256"));
  assert.equal(
    sha(checks),
    "0b34cc897810330ad0bb7f7bac330fbb127e29492fe497e43b4345e1d06c53c2",
  );
  const files = checks
    .trimEnd()
    .split("\n")
    .map((line) => line.split("  "));
  rmSync(join(root, "docs/plans/active/2026-12-13-greeting.md"));
  for (const [hash, file] of files) {
    const source = join(input, "pilot", file);
    assert.equal(sha(readFileSync(source)), hash);
    cpSync(source, join(root, file));
  }
  writeFileSync(join(root, "AGENTS.md"), "# Авторские инструкции\n");
  const config = JSON.parse(read(join(root, ".planflow/config.yaml")));
  const { plan: id, sha: commit } = JSON.parse(
    read(join(root, "docs/plans/checks.json")),
  );
  assert.equal(commit, before);
  return { root, id, config };
}

async function portable(root, pf) {
  const path = join(root, "AGENTS.md");
  const own = "# Авторские инструкции\r\n";
  if (!existsSync(path)) {
    execFileSync("git", ["init", "-qb", "main"], { cwd: root });
    writeFileSync(path, own);
  }
  const options = {
    schema: "standard",
    agents: ["codex"],
    language: "en",
    provider: "local",
  };
  const preview = await pf.initProject(root, { ...options, dryRun: true });
  await pf.initProject(root, { ...options, revision: preview.revision });
  const instructions = read(path);
  assert.ok(instructions.startsWith(own));
  assert.equal(instructions.split("<!-- planflow:start -->").length, 2);
  const update = pf.updateProject(root, { dryRun: true });
  assert.deepEqual(update.files, []);
  assert.deepEqual(
    pf.updateProject(root, { revision: update.revision }).files,
    [],
  );
  const api = pf.createPlanflow({ root });
  const id = "PLAN-20261213-TRIAL";
  const file = join(root, "docs/plans/active/trial.md");
  const text = api.render({
    id,
    title: "Trial",
    sections: {
      goal: "Local",
      scope: "UI",
      requirements: "Readable",
      architecture: "CLI",
      risks: "Conflicts",
      stages: "| ST-01 | Design | Pending |",
      checks: "| CHECK-01 | Read | Pending |",
    },
  });
  if (!existsSync(file)) writeFileSync(file, text);
  assert.equal(read(file), text);
  assert.equal(api.model(id).plan.sections.goal, "Local");
  const previous = api.locate(id);
  previous.text = "External mutation";
  assert.equal(api.locate(id).text, text);
  writeFileSync(file, text.replace("Local", "Amend"));
  assert.equal(api.model(id).plan.sections.goal, "Amend");
  assert.notEqual(api.locate(id).revision, previous.revision);
  const invalid = text.replace("schemaVersion: 1", "schemaVersion: 99");
  writeFileSync(file, invalid);
  const snapshot = tree(root);
  assert.throws(
    () =>
      api.write(id, {
        section: "goal",
        input: "Changed",
        revision: api.locate(id).revision,
      }),
    { code: "UNSUPPORTED_SCHEMA_VERSION" },
  );
  assert.deepEqual(tree(root), snapshot);
  writeFileSync(file, text);
  assert.equal(api.model(id).plan.sections.goal, "Local");
  assert.equal(read(path), instructions);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  test(
    "Независимый проект сохраняет поставку и авторский текст при A → B → B → A → B",
    { skip: !a && !b && !input && "Укажите архивы A, B и PLANFLOW_PILOT" },
    async (t) => {
      const { root, id, config } = pilot(t);
      const pilotTest = join(input, "pilot.test.mjs");
      assert.equal(
        sha(readFileSync(pilotTest)),
        "b9fe83047cccb6af98ec0d3e051e10a03f0f8cde73b49c9f57316fc395c1a6dd",
      );
      const trial = temp(t);
      const locks = new Map();
      await matrix(t, {
        root,
        id,
        install({ tools, key }) {
          const lock = join(tools, "package-lock.json");
          writeFileSync(
            join(tools, "package.json"),
            JSON.stringify({
              private: true,
              devDependencies: { [name]: "file:archive.tgz" },
            }),
          );
          const npm = (command) =>
            execFileSync(
              "npm",
              [
                command,
                "--registry=https://registry.npmjs.org",
                "--offline",
                "--ignore-scripts",
                "--omit=peer",
                "--no-audit",
                "--no-fund",
              ],
              { cwd: tools },
            );
          if (locks.has(key)) writeFileSync(lock, locks.get(key));
          else {
            npm("install");
            locks.set(key, read(lock));
          }
          npm("ci");
          assert.equal(read(lock), locks.get(key));
          assert.ok(!existsSync(join(tools, "node_modules/typescript")));
        },
        async visit({ tools, key, pf }) {
          const api = pf.createPlanflow({ root, config });
          assert.deepEqual(api.validate(id, { mode: "final" }).errors, []);
          assert.equal(api.locate(id).status, "completed");
          assert.equal(api.stage(id, "ST-01").available, false);
          assert.equal(existsSync(join(root, "package.json")), false);
          if (key === "B") await portable(trial, pf);
          cpSync(pilotTest, join(tools, "pilot.test.mjs"));
          const report = runTests(
            tools,
            ["pilot.test.mjs"],
            [
              process.allowedNodeEnvironmentFlags.has("--permission")
                ? "--permission"
                : "--experimental-permission",
              "--allow-child-process",
              "--allow-fs-read=*",
              "--allow-fs-write=*",
              process.allowedNodeEnvironmentFlags.has("--test-isolation")
                ? "--test-isolation=none"
                : "--experimental-test-isolation=none",
            ],
          );
          assert.match(report, /ℹ pass 8\b/);
          return api;
        },
      });
    },
  );

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "PlanFlow тест "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tree(root) {
  function walk(dir) {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== ".git")
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((e) => {
        const path = join(dir, e.name);
        assert.ok(!e.isSymbolicLink(), path);
        return [e.name, e.isDirectory() ? walk(path) : sha(readFileSync(path))];
      });
  }
  return walk(root);
}

export function runTests(tools, files, flags = []) {
  const output = execFileSync(
    process.execPath,
    [...flags, "--test", "--test-reporter=spec", ...files],
    {
      cwd: tools,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        HOME: tools,
        TMPDIR: tmpdir(),
        GIT_ALLOW_PROTOCOL: "",
        GIT_NO_LAZY_FETCH: "1",
      },
    },
  );
  assert.match(output, /ℹ pass [1-9]/);
  assert.match(output, /ℹ skipped 0/);
  return output;
}

const releases = {
  A: [
    "0.1.0-alpha.10",
    "20be4262cc02ef89b9c22c4b2e06a00b656aa3167d1ff4df852c264cd41460ea",
  ],
  B: [
    "0.1.0-alpha.21",
    "8476bb10078dc5504ca0b23161a98102bb2a4b73466d82f8e3a960ca672af5c4",
  ],
};

function check(key, bytes) {
  assert.equal(sha(bytes), releases[key][1], "SHA-256 " + key);
}

// Оба экземпляра работают в одном процессе на тех же файлах. Чередуем порядок
// измерений, не включаем загрузку Node, распаковку и проверку контрольных сумм.
function compare(t, instances, id) {
  const operations = {
    status: (api) => api.status(id),
    read: (api) => api.read(id, "8"),
    roadmap: (api) => api.roadmap(id),
  };
  const regressions = [];
  for (const [command, run] of Object.entries(operations)) {
    const expected = run(instances.A);
    for (const api of Object.values(instances))
      assert.deepEqual(run(api), expected);
    const samples = { A: [], B: [] };
    for (let i = 0; i < 10; i++) {
      for (const key of i % 2 ? ["A", "B"] : ["B", "A"]) {
        const start = performance.now();
        // Серия из пяти вызовов сглаживает шум на небольших документах.
        for (let repeat = 0; repeat < 5; repeat++) run(instances[key]);
        if (i >= 3) samples[key].push((performance.now() - start) / 5);
      }
    }
    const median = (list) => [...list].sort((a, b) => a - b)[3];
    const before = median(samples.A),
      after = median(samples.B);
    const growth = 100 * (after / before - 1);
    t.diagnostic(JSON.stringify({ command, before, after, growth, samples }));
    if (growth > 20) regressions.push(command);
  }
  assert.deepEqual(
    regressions,
    [],
    "Рост более 20% требует разбора до выпуска",
  );
}

export async function matrix(t, { root, id, install, visit }) {
  assert.ok(a && b, "Укажите PLANFLOW_UPGRADE_A и PLANFLOW_UPGRADE_B");
  const bytes = { A: readFileSync(a), B: readFileSync(b) };
  for (const key of ["A", "B"]) {
    check(key, bytes[key]);
    assert.throws(
      () => check(key, Buffer.concat([bytes[key], Buffer.from([1])])),
      /SHA-256/,
    );
  }
  const saved = tree(root);
  const instances = {};
  let reference;
  for (const key of ["A", "B", "B", "A", "B"]) {
    const tools = temp(t);
    const [version, digest] = releases[key];
    const target = join(tools, "archive.tgz");
    writeFileSync(target, bytes[key]);
    check(key, readFileSync(target));
    const args = { tools, key, version, archive: target };
    await install(args);
    const entry = join(tools, "node_modules", name, "package.json");
    const manifest = JSON.parse(read(entry));
    const client = join(tools, "consumer.mjs");
    writeFileSync(client, "export * from '@scope/planflow';\n");
    const pf = await import(pathToFileURL(client));
    assert.equal(pf.version, version);
    assert.equal(manifest.version, version);
    const cli = execFileSync(
      "npx",
      [
        "--offline",
        "--no",
        "--package=" + name + "@" + version,
        "--",
        "planflow",
        "--version",
        "--json",
      ],
      { cwd: tools, encoding: "utf8" },
    );
    assert.deepEqual(JSON.parse(cli), { version });
    const api = await visit({ ...args, pf });
    const result = [api.status(id), api.read(id, "8"), api.roadmap(id)];
    reference ??= result;
    assert.deepEqual(result, reference);
    assert.deepEqual(tree(root), saved);
    instances[key] = api;
    t.diagnostic(key + " " + version + " " + digest);
  }
  compare(t, instances, id);
  assert.deepEqual(tree(root), saved);
}
