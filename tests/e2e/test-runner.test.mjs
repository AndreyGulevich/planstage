import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

test("profile counts actual npm actions including a separate local archive",async t=>{
  const {root,add,profilePath} = project(t);
  add("real",`import {execFileSync} from "node:child_process";
    test("install",()=>{
      execFileSync("npm",["pack","--ignore-scripts","--json"]);
      execFileSync("npm",["install","--offline","--ignore-scripts","--no-audit","--no-fund","./old-1.0.0.tgz"]);
    });`);
  writeFileSync(join(root,"package.json"),'{"name":"old","version":"1.0.0"}');
  const code = await runSuite({root,stdio:"ignore",files:suiteFiles(root),profilePath});
  assert.equal(code,0);
  assert.deepEqual(JSON.parse(readFileSync(profilePath)).packages,{pack:1,install:1,copies:0});
});

import { profiles } from "../../scripts/test-suite.mjs";
import { changedPaths, selectTests } from "../../scripts/affected-tests.mjs";
import { execFileSync } from "node:child_process";

test("profiles cover the complete inventory and changes expand conservatively",()=>{
  const files = suiteFiles(process.cwd());
  const p = profiles(files);
  assert.deepEqual([...new Set([...p.unit,...p.core,...p.package,...p.integration])].sort(),files.toSorted());
  const select = (...changes)=>selectTests({files,changes,complete:true});
  const file = "tests/e2e/core-decision.test.mjs";
  assert.deepEqual(select(file).files,[file]);
  for (const path of ["decision/review.mjs","clients.mjs","project.mjs"]) {
    const selection = select("src/kernel/"+path);
    assert.equal(selection.full,false,selection.reasons.join(", "));
    assert.ok(!selection.files.includes("tests/e2e/bench-metrics.test.mjs"));
    for (const f of [...p.core,...p.package,"tests/e2e/codex-desktop.test.mjs",
      "tests/e2e/acceptance.test.mjs","tests/e2e/builder-cli.test.mjs"])
      assert.ok(selection.files.includes(f),f);
  }
  for (const path of ["scripts/run-tests.mjs","tests/helpers/packed.mjs","unknown","package-lock.json"])
    assert.equal(select(path).full,true);
  assert.ok(select("ui/core.js").browser);
  assert.ok(select().full);
  assert.ok(selectTests({files,changes:[file],complete:false}).full);
  assert.ok(selectTests({files,changes:[file],complete:true,graph:{complete:false}}).full);
});

const specification = "docs/superpowers/specs/design.md";
const developmentPlan = "docs/superpowers/plans/implementation.md";

test("Проект spec-driven используется и в примерах, и в интерактивном согласовании",()=>{
  const files=suiteFiles(process.cwd());
  const changes=["examples/core/spec-driven/attach.json"];
  assert.deepEqual(selectTests({files,changes,complete:true}).files,[
    "tests/e2e/core-recipes.test.mjs","tests/e2e/core-superpowers-example.test.mjs","tests/e2e/document-links.test.mjs"]);
});

test("documentation selects its consumers without expanding an independent code change", () => {
  const files = suiteFiles(process.cwd());
  const select = (...changes) => selectTests({ files, changes, complete: true });
  for (const path of [specification, developmentPlan]) {
    const result = select(path);
    assert.deepEqual(result.files, []);
    assert.equal(result.full, false);
    assert.equal(result.browser, false);
    assert.ok(result.reasons.some(reason => reason.includes(path)));
  }
  const linkCheck = "tests/e2e/document-links.test.mjs";
  const coreDocs = "tests/e2e/core-docs.test.mjs";
  const decision = "tests/e2e/core-decision.test.mjs";
  assert.deepEqual(select("docs/core-decisions.ru.md").files, [coreDocs, linkCheck]);
  assert.deepEqual(select("docs/core-configuration.ru.md").files, [coreDocs, linkCheck]);
  assert.deepEqual(select("docs/core-configuration-target.ru.md").files, [
    "tests/e2e/core-outcomes.test.mjs", "tests/e2e/core-reference.test.mjs", linkCheck,
  ]);
  assert.deepEqual(select("docs/coordination.md").files, [
    "tests/e2e/composition-08.test.mjs", "tests/e2e/delivery-docs.test.mjs",
    linkCheck, "tests/e2e/migration-docs.test.mjs",
  ]);
  assert.deepEqual(select("examples/core/README.md").files, ["tests/e2e/core-recipes.test.mjs", linkCheck]);
  assert.deepEqual(select(specification, "docs/core-decisions.ru.md", decision).files, [decision, coreDocs, linkCheck]);
  const kernel = "src/kernel/decision/review.mjs";
  assert.deepEqual(select(kernel, specification).files, select(kernel).files);
  for (const path of ["docs/unclassified.md", "docs/superpowers/specs/check.mjs", "guide/agents.md", "skills/planning/SKILL.md", "README.md"]) {
    assert.equal(select(specification, path).full, true, path);
  }
});

test("Git selects document checks for committed, staged, unstaged, added, deleted and moved internal Markdown", t => {
  const { root, add } = project(t);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const write = (path, body = "# Markdown\n") => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
  git("init", "-qb", "main");
  add("fixture");
  write(specification);
  write(developmentPlan);
  git("add", ".");
  commit();
  git("switch", "-qc", "feature");
  const select = (expected, base = "HEAD") => {
    const result = changedPaths(root, base);
    assert.deepEqual(result.changes.toSorted(), expected.toSorted());
    const selection = selectTests({ ...result, root, files: suiteFiles(root) });
    assert.deepEqual(selection.files, []);
    assert.equal(selection.full, false);
    assert.equal(selection.browser, false);
  };
  write(specification, "# Unstaged\n");
  select([specification]);
  git("add", specification);
  select([specification]);
  commit();
  select([specification], "main");
  const added = "docs/superpowers/specs/new design.md";
  write(added);
  select([added]);
  git("add", added);
  select([added]);
  commit();
  const moved = developmentPlan.replace("implementation", "new implementation");
  git("mv", developmentPlan, moved);
  rmSync(join(root, specification));
  select([developmentPlan, moved, specification]);
  assert.ok(selectTests({ ...changedPaths(root, "missing"), root, files: suiteFiles(root) }).full);
  git("mv", moved, "unknown.md");
  assert.ok(selectTests({ ...changedPaths(root, "HEAD"), root, files: suiteFiles(root) }).full);
});

test("affected CLI handles an empty program selection without build or installed dependencies", t => {
  const { root, add, profilePath } = project(t);
  const source = resolve(import.meta.dirname, "../..");
  for (const path of ["scripts", "src/markdown/parser.mjs", "tests/bench/compare.mjs", "tests/helpers/package-fixture.mjs"]) {
    cpSync(join(source, path), join(root, path), { recursive: true });
  }
  writeFileSync(join(root, "scripts/build.mjs"), 'throw Error("unexpected build");');
  add("unexpected", 'test("unexpected",()=>{throw Error("unexpected program test");});');
  const path = join(root, specification);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "# Design\n");
  writeFileSync(join(root, ".gitignore"), "/node_modules\n");
  writeFileSync(join(root, "README.md"), `[Design](${specification}#design)\n`);
  for (const file of ["AGENTS.md", "CHANGELOG.md", "README.ru.md"]) writeFileSync(join(root, file), "");
  for (const dir of ["examples", "guide", "skills"]) mkdirSync(join(root, dir));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-qb", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
  writeFileSync(path, "# Design\n\nRevised description.\n");
  const affected = (...args) => execFileSync(process.execPath,
    ["scripts/run-tests.mjs", "--affected", "--base", "HEAD", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
  assert.deepEqual(JSON.parse(affected("--list")).files, []);
  const output = affected("--output", profilePath);
  assert.match(output, /Программные тесты не требуются/);
  assert.match(output, /Markdown и ссылки требуют ручной проверки/);
  assert.equal(JSON.parse(readFileSync(profilePath)).complete, false);
  rmSync(profilePath);
  const untracked = join(path, "../untracked.md");
  writeFileSync(untracked, "# Design \n");
  assert.throws(() => affected(), { status: 1 });
  rmSync(untracked);
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "junction");
  assert.match(affected(), /Markdown и локальные ссылки проверены/);
  writeFileSync(path, "# Revised design\n");
  assert.throws(() => affected(), { status: 1, stderr: /README\.md → .*#design/ });
});

test("missing base retains local paths and requires Chrome even when only committed UI changes are possible",t=>{
  const {root,add} = project(t);
  const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"});
  git("init","-qb","main");
  add("first");
  mkdirSync(join(root,"ui"));
  const ui = join(root,"ui/core.js");
  writeFileSync(ui,"export const a=1");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","fixture");
  const select = ref=>selectTests({root,files:suiteFiles(root),...changedPaths(root,ref)});
  assert.equal(select("HEAD").browser,false);
  assert.equal(select("missing").browser,true);
  add("staged");
  git("add",".");
  add("untracked");
  writeFileSync(ui,"export const a=2");
  const result = changedPaths(root,"missing");
  assert.equal(result.complete,false);
  assert.deepEqual(result.changes.toSorted(),["tests/e2e/staged.test.mjs","tests/e2e/untracked.test.mjs","ui/core.js"]);
  assert.equal(select("HEAD").browser,true);
  assert.equal(select("missing").full,true);
  assert.equal(select("missing").browser,true);
});

test("merge base, staged, unstaged, untracked, deleted and renamed paths survive Git parsing", t=>{
  const {root,add} = project(t);
  const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"});
  git("init","-qb","main");
  for (const name of ["old name","staged","unstaged","deleted","branch"]) add(name);
  git("add",".");
  const commit = ()=>git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","fixture");
  commit();
  git("switch","-qc","feature");
  add("branch","test('branch',()=>{})");
  git("add",".");
  commit();
  add("staged","test('staged',()=>{})");
  git("add",".");
  add("unstaged","test('unstaged',()=>{})");
  add("untracked");
  git("mv","tests/e2e/old name.test.mjs","tests/e2e/new name.test.mjs");
  git("rm","-q","tests/e2e/deleted.test.mjs");
  const result = changedPaths(root,"main");
  assert.deepEqual(result.changes.toSorted(),["branch","deleted","new name","old name","staged","unstaged","untracked"]
    .map(name=>"tests/e2e/"+name+".test.mjs"));
  const selection = selectTests({files:suiteFiles(root),...result,root});
  assert.ok(selection.full);
  assert.equal(selection.browser,false);
  assert.equal(changedPaths(root,"missing").complete,false);
});

import { schedule } from "../../scripts/test-suite.mjs";

test("worker groups balance loads, preserve inventory and break ties by path",()=>{
  const files = ["a","b","c","d"], durations = {a:9,b:8,c:3,d:2};
  const groups = schedule(files,durations,2);
  assert.deepEqual(groups.map(g=>g.reduce((n,f)=>n+durations[f],0)),[11,11]);
  assert.deepEqual(schedule(files,{},2).flat(),files);
  assert.deepEqual(schedule([...files,"e"],durations,2).flat().sort(),[...files,"e"]);
  assert.deepEqual(schedule(["d","a","b"],{d:5,a:5,b:5},2),[["a","d"],["b"]]);
  assert.throws(()=>schedule(files,durations,0));
  assert.throws(()=>schedule(["a","a"],durations,2));
});

test("profile records actual group membership and rejects a failed worker",async t=>{
  const {root,add,profilePath} = project(t);
  for (const name of ["a","b","c","d"]) add(name);
  const files = suiteFiles(root);
  const durations = Object.fromEntries(files.map((file,i)=>[file,[9,8,3,2][i]]));
  const run = ()=>runSuite({root,files,profilePath,concurrency:2,durations,stdio:"ignore"});
  assert.equal(await run(),0);
  const report = JSON.parse(readFileSync(profilePath));
  assert.deepEqual(report.groups.map(g=>g.order),schedule(files,durations,2));
  assert.equal(report.cases.length,4);
  add("c","test('fail',()=>{throw Error()})");
  assert.notEqual(await run(),0);
  assert.equal(JSON.parse(readFileSync(profilePath)).complete,false);
});

test("cases registered by one helper belong to the separate entry files",async t=>{
  const {root,add,profilePath} = project(t);
  writeFileSync(join(root,"tests/helper.mjs"),"import test from 'node:test';test('shared',()=>{});");
  add("a","import '../helper.mjs'");
  add("b","import '../helper.mjs'");
  const files = suiteFiles(root);
  assert.equal(await runSuite({root,files,profilePath,concurrency:2,stdio:"ignore"}),0);
  const report = JSON.parse(readFileSync(profilePath));
  assert.deepEqual(report.cases.map(c=>JSON.parse(c.key)),files.map(file=>[file,["shared"],1]));
});

test("early exit with code zero cannot replace a missing file summary",async t=>{
  const {root,add,profilePath} = project(t);
  add("a","test('a',()=>{});test('b',()=>process.exit(0))");
  for (const output of [profilePath,undefined]) {
    const code = await runSuite({root,files:suiteFiles(root),profilePath:output,stdio:"ignore"});
    assert.notEqual(code,0);
    if (output) assert.equal(JSON.parse(readFileSync(output)).complete,false);
  }
});

test("suite nodes qualify names without counting as extra tests",async t=>{
  const {root,add,profilePath} = project(t);
  add("a","import {describe,it} from 'node:test';describe('s',()=>it('child',()=>{}))");
  const files = suiteFiles(root);
  assert.equal(await runSuite({root,files,profilePath,stdio:"ignore"}),0);
  const report = JSON.parse(readFileSync(profilePath));
  assert.deepEqual(report.cases.map(c=>JSON.parse(c.key)),[[files[0],["s","child"],1]]);
  assert.ok(compareRuns(report,report).comparable);
});

test("kernel selection follows installed and re-exported modules and widens for uncertain imports",t=>{
  const {root,add} = project(t);
  mkdirSync(join(root,"src/kernel"),{recursive:true});
  const path = "src/kernel/change.mjs";
  writeFileSync(join(root,path),"export const value = 1;");
  writeFileSync(join(root,"src/index.ts"),"export * from './kernel/change.mjs';");
  writeFileSync(join(root,"tests/consumer.mjs"),"export * from '../dist/index.js';");
  add("api","import '../consumer.mjs';");
  add("core-example");
  add("other");
  add("codex-ui",'await import(join(temp, "node_modules/planstage/dist/index.js"));');
  const select = (...changes)=>selectTests({root,files:suiteFiles(root),changes:[path,...changes],complete:true});
  assert.deepEqual(select().files,["tests/e2e/api.test.mjs","tests/e2e/codex-ui.test.mjs","tests/e2e/core-example.test.mjs"]);
  assert.ok(select("tests/e2e/codex-ui.test.mjs").full);
  add("codex-ui","await import(process.env.OTHER)");
  assert.ok(select().full);
  add("codex-ui",'await import(join(temp, "node_modules/planstage/dist/unknown.mjs"));');
  assert.ok(select().full);
});

test("dynamic imports in unchanged consumers cannot hide dependent tests",t=>{
  const {root,add} = project(t);
  add("a","export const value = 1;");
  add("b","const dep='./a.test.mjs';const {value}=await import(dep);");
  const select = ()=>selectTests({root,files:suiteFiles(root),changes:["tests/e2e/a.test.mjs"],complete:true});
  assert.equal(select().full,true);
  add("b","await import(process.env.OTHER)");
  assert.equal(select().full,true);
  add("b","import './a.test.mjs'");
  add("c");
  assert.deepEqual(select().files,["tests/e2e/a.test.mjs","tests/e2e/b.test.mjs"]);
});

test("внешний профиль учитывает npm вложенных прогонов с профилем и без него",async t=>{
  const {root,add,profilePath}=project(t);
  writeFileSync(join(root,"package.json"),'{"name":"old","version":"1.0.0","files":["index.js"]}');
  writeFileSync(join(root,"index.js"),"");
  add("inner",`import {execFileSync} from "node:child_process";
    test("install",()=>{
      execFileSync("npm",["pack","--ignore-scripts","--json"]);
      execFileSync("npm",["install","--offline","--ignore-scripts","--no-audit","--no-fund","./old-1.0.0.tgz"]);
    });`);
  add("outer",`import {runSuite} from "${new URL("../../scripts/run-tests.mjs",import.meta.url)}";
    import assert from "node:assert/strict";
    test("nested",async ()=>{
      for(const path of ["nested.json",undefined])
        assert.equal(await runSuite({files:["tests/e2e/inner.test.mjs"],stdio:"ignore",profilePath:path}),0);
    });`);
  assert.equal(await runSuite({root,stdio:"ignore",files:["tests/e2e/outer.test.mjs"],profilePath}),0);
  assert.deepEqual(JSON.parse(readFileSync(join(root,"nested.json"))).packages,{pack:1,install:1,copies:0});
  assert.deepEqual(JSON.parse(readFileSync(profilePath)).packages,{pack:2,install:2,copies:0});
});

test("Общие помощники Core требуют полного набора и Chrome, включая косвенные вызовы",()=>{
  const files=suiteFiles(process.cwd());
  const select=path=>selectTests({files,changes:[path],complete:true});
  for(const name of ["openspec","core-public","core-publication","core-finish"]) {
    const result=select("tests/helpers/"+name+".mjs");
    assert.equal(result.full,true,name);
    assert.equal(result.browser,true,name);
  }
  for(const path of ["application/core-client.mjs","application/core-publication.mjs","kernel/planning/tracking.mjs"]) {
    const result=select("src/"+path);
    for(const name of ["core-services","core-installed","core-ui","core-extension-results","standalone","guide-examples"])
      assert.ok(result.files.includes("tests/e2e/"+name+".test.mjs"),name);
  }
});
