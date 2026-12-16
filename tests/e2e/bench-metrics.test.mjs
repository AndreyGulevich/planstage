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

test("comparison rejects dropped cases, skips, duplicate keys and interrupted groups",()=>{
  const files = ["a","b"];
  const summary = tests=>({success:true,counts:{tests,passed:tests,skipped:0,failed:0,cancelled:0,todo:0}});
  const report = {complete:true,files,summary:summary(2),node:"24",git:"2",platform:"darwin",arch:"arm64",
    npm:"11",archives:{},upgrade:false,openspec:false,inputs:{a:"a".repeat(64),b:"b".repeat(64)},durations:{a:1,b:2},
    packages:{pack:1,install:1,copies:2},times:{build:1,prepare:2,cleanup:1,total:10},concurrency:2,
    groups:files.map(file=>({files:[file],order:[file],complete:true,summary:summary(1)})),
    cases:files.map(file=>({key:JSON.stringify([file,["case"],1]),file,outcome:"PASS",ms:1}))};
  assert.ok(compareRuns(report,{...report,cases:report.cases.toReversed()}).comparable);
  assert.ok(compareRuns(report,{...report,inputs:{...report.inputs,a:"c".repeat(64)}}).comparable);
  for (const change of [
    r=>delete r.inputs,r=>delete r.inputs.a,r=>r.inputs.b="bad",r=>delete r.durations,
    r=>r.durations.a=-1,r=>delete r.durations.b,r=>delete r.packages,r=>r.packages.copies=1.5,
    r=>r.packages.install=-1,r=>delete r.times.prepare,r=>r.cases[0].ms=-1,
    r=>r.cases[0].key=JSON.stringify(["b",["case"],3]),r=>r.cases=null,
    r=>r.cases.pop(),r=>r.cases[0].outcome="SKIP",r=>r.cases[1]=r.cases[0],
    r=>r.groups[0].complete=false,r=>delete r.groups[1].summary,r=>r.groups.pop(),
    r=>delete r.summary,r=>r.summary.counts.cancelled++,r=>r.groups[1].files=["a"],
  ]) {
    const changed = structuredClone(report);
    change(changed);
    assert.equal(compareRuns(report,changed).comparable,false,String(change));
  }
});
