import { installLegacy } from "./legacy-setup.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before } from "node:test";

export let bin, manifest, temp;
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
    "--fetch-retries=1",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--omit=peer",
    "./" + manifest.filename,
  );
  assert.ok(!existsSync(join(temp, "node_modules/typescript")));
  bin = join(temp, "node_modules/planstage/bin/planstage.mjs");
});

export function emptyProject() {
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
  return { cwd, git, run };
}

export function project(schema = "standard", provider) {
  const { cwd, git, run } = emptyProject();
  const init = ["init", "--schema-version", "4", "--agents", "none", "--non-interactive", "--schema", schema];
  if (provider) init.push("--provider", provider);
  const preview = run([...init, "--dry-run"]);
  assert.ok(!existsSync(join(cwd, ".planstage")));
  run([...init, "--revision", preview.revision]);
  return commands({cwd,git,run},schema,"4");
}

export function legacyProject(schema = "standard", provider) {
  const f = emptyProject();
  installLegacy(f.cwd,{schema,provider});
  return commands(f,schema,"2");
}

function commands({cwd,git,run},schema,version) {
  const create = ["create", "--schema-version", version, "--slug", "timer", "--name", "Таймер", "--issue", "TEST-1", "--base", "main"];
  if (schema === "enterprise") {
    git("update-ref","refs/remotes/origin/next","HEAD");
    create.splice(-2,2,"--delivery","mr","--target","next");
  }
  return { cwd, git, run, create };
}
