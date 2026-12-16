import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { suiteFiles } from "../../scripts/test-suite.mjs";
import { runSuite } from "../../scripts/run-tests.mjs";
import { compareRuns } from "../bench/compare.mjs";

function project(t) {
  const root = mkdtempSync(join(tmpdir(),"suite "));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"tests/e2e"),{recursive:true});
  const add = (name,body="test('same',()=>{});") =>
    writeFileSync(join(root,"tests/e2e",name+".test.mjs"),"import test from 'node:test';"+body);
  return {root,add,profilePath:join(root,"report.json")};
}

test("suite includes all e2e files except the standalone PlanFlow upgrade", t => {
  const root = resolve(import.meta.dirname,"../..");
  const expected = readdirSync(join(root,"tests/e2e")).filter(p=>p.endsWith(".test.mjs") && p!=="upgrade.test.mjs")
    .map(p=>"tests/e2e/"+p).sort();
  assert.deepEqual(suiteFiles(root).sort(),expected);
  const fixture = project(t);
  fixture.add("upgrade");
  fixture.add("new test");
  assert.deepEqual(suiteFiles(fixture.root),["tests/e2e/new test.test.mjs"]);
});

test("profile distinguishes nested names, repeated names and files", async t => {
  const {root,add,profilePath} = project(t);
  add("a","test('parent',async t=>{await t.test('same',()=>{});await t.test('same',()=>{})})");
  add("b","test('parent',async t=>{await t.test('same',()=>{})});test.skip('later',()=>{})");
  assert.equal(await runSuite({root,stdio:"ignore",files:suiteFiles(root),concurrency:2,profilePath}),0);
  const report = JSON.parse(readFileSync(profilePath));
  assert.equal(report.cases.length,6);
  assert.equal(new Set(report.cases.map(c=>c.key)).size,6);
  assert.equal(report.cases.filter(c=>c.outcome==="SKIP").length,1);
  assert.ok(report.cases.some(c=>c.key===JSON.stringify(["tests/e2e/a.test.mjs",["parent","same"],2])));
  assert.ok(compareRuns(report,report).comparable);
  assert.ok(!compareRuns(report,{...report,summary:undefined}).comparable);
});

test("empty, failed, cancelled and killed runs cannot confirm completion", async t => {
  const {root,add,profilePath} = project(t);
  const execute = () => runSuite({root,stdio:"ignore",files:suiteFiles(root),concurrency:1,profilePath});
  await assert.rejects(execute);
  for (const body of ["throw Error('fail')","return new Promise(resolve=>setTimeout(resolve,80))","process.kill(process.pid,'SIGTERM')"]) {
    add("a","test('failure',{timeout:20},t=>{"+body+"})");
    assert.notEqual(await execute(),0);
    const report = JSON.parse(readFileSync(profilePath));
    if (body.startsWith("return")) assert.ok(report.cases.some(c=>c.outcome==="CANCEL"));
    assert.ok(!compareRuns(report,report).comparable);
  }
});
