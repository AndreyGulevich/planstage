import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { classifyGit } from "../bench/git-counts.mjs";
import { compareRuns } from "../bench/compare.mjs";

test("Git options and async wrappers do not hide or duplicate commands", t => {
  assert.equal(classifyGit(["--no-replace-objects","rev-parse","HEAD"]), "rev-parse");
  assert.equal(classifyGit(["-C","a b","show","HEAD"]), "show");
  const cwd = mkdtempSync(join(tmpdir(), "git counts "));
  t.after(() => rmSync(cwd, {force:true,recursive:true}));
  const output = join(cwd,"counts");
  execFileSync(process.execPath, ["--import",resolve("tests/bench/git-counts.mjs"), "-e", `
    const cp = require('node:child_process');
    cp.execFileSync('git',['init','-q']);
    cp.spawnSync('git',['status']);
    cp.execFile('git',['status'],()=>{});
    cp.spawn('git',['--no-replace-objects','status']);
  `], {cwd,env:{...process.env, PLANSTAGE_GIT_COUNTS:output}});
  const report = JSON.parse(readFileSync(output));
  assert.deepEqual(report.commands,{init:1,status:3});
  assert.equal(report.sync,2);
  assert.equal(report.async,2);
});

test("compare requires equivalent scenarios and environments but allows different packages", () => {
  const run = {scenario:"delivery",args:[],node:"24",git:"2",platform:"darwin",arch:"arm64",
    sha256:"a".repeat(64),ms:15,sync:3,async:0,outcome:["READY"]};
  assert.ok(compareRuns([run],[{...run,sha256:"b".repeat(64)}]).comparable);
  for (const change of [{args:["--solo"]},{node:"26"},{outcome:["UNKNOWN"]}])
    assert.equal(compareRuns([run],[{...run,...change}]).comparable,false);
  assert.equal(compareRuns([],[]).comparable,false);
});
