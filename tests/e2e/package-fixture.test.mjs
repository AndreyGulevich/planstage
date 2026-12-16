import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyPackage, preparePackage } from "../helpers/package-fixture.mjs";
import { runSuite } from "../../scripts/run-tests.mjs";

const root = resolve(import.meta.dirname,"../..");
const digest = file=>createHash("sha256").update(readFileSync(file)).digest("hex");
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(),"package test "));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("children can edit and delete installed files without changing the source or archive",t=>{
  const dir = temporary(t);
  const source = preparePackage(root,dir);
  const archive = join(dir,source.manifest.filename);
  const bin = "node_modules/planstage/bin/planstage.mjs";
  const expected = digest(join(dir,bin));
  for (const edit of [true,false]) {
    const temp = temporary(t);
    const script = `
      import {copyPackage} from "./tests/helpers/package-fixture.mjs";
      import {writeFileSync,unlinkSync,realpathSync,existsSync} from "node:fs";
      import {join} from "node:path";
      import assert from "node:assert/strict";
      const [dir,sha256,temp] = process.argv.slice(1);
      copyPackage({dir,sha256},temp);
      const bin = join(temp,"${bin}");
      assert.ok(!existsSync(join(temp,"node_modules/typescript")));
      assert.equal(realpathSync(join(temp,"node_modules/.bin/planstage")),realpathSync(bin));
      if (${edit}) {
        writeFileSync(bin,"modified");
        unlinkSync(join(temp,"node_modules/planstage/dist/index.js"));
      }
    `;
    execFileSync(process.execPath,["--input-type=module","-e",script,dir,source.sha256,temp],{cwd:root});
    if (!edit) {
      assert.equal(digest(join(temp,bin)),expected);
      assert.ok(existsSync(join(temp,"node_modules/planstage/dist/index.js")));
    }
    assert.equal(digest(join(dir,bin)),expected);
    assert.equal(digest(archive),source.sha256);
  }
  writeFileSync(archive,"broken");
  const dest = temporary(t);
  assert.throws(()=>copyPackage(source,dest),/SHA-256/);
  assert.ok(!existsSync(join(dest,bin)));
});

test("runner owns cleanup after preparation and test failures", async t=>{
  const dir = temporary(t);
  const marker = join(dir,"record");
  writeFileSync(join(dir,"fail.test.mjs"),`
    import {writeFileSync} from 'node:fs';
    writeFileSync('record',process.env.PLANSTAGE_TEST_PACKAGE);
    throw Error('failed');
  `);
  const options = {root:dir,files:["fail.test.mjs"],prepare:true,stdio:"ignore",tempRoot:dir};
  await assert.rejects(runSuite(options));
  assert.equal(existsSync(marker),false);
  const {readdirSync} = await import("node:fs");
  assert.deepEqual(readdirSync(dir),["fail.test.mjs"]);
  assert.notEqual(await runSuite({...options,packageRoot:root}),0);
  assert.equal(existsSync(readFileSync(marker,"utf8")),false);
});

test("SIGTERM stops the suite and cleans only its own directories", {timeout:30000}, async t=>{
  const {spawn} = await import("node:child_process");
  const {once} = await import("node:events");
  const {setTimeout:pause} = await import("node:timers/promises");
  const dir = temporary(t), marker = join(dir,"ready");
  writeFileSync(join(dir,"wait.test.mjs"),`
    import {writeFileSync} from "node:fs";
    writeFileSync("ready",process.env.PLANSTAGE_TEST_TMP);
    setInterval(()=>{},100);
  `);
  const child = spawn(process.execPath,["--input-type=module","-e",`
    import {runSuite} from "./scripts/run-tests.mjs";
    process.exitCode = await runSuite({root:process.argv[1],files:["wait.test.mjs"],stdio:"ignore"});
  `,dir],{cwd:root,stdio:"ignore"});
  t.after(()=>child.kill());
  const exit = once(child,"exit");
  while (!existsSync(marker) && child.exitCode===null) await pause(20);
  assert.ok(existsSync(marker));
  const owned = readFileSync(marker,"utf8");
  assert.ok(existsSync(owned));
  child.kill("SIGTERM");
  assert.deepEqual(await exit,[143,null]);
  assert.ok(!existsSync(owned));
  assert.ok(existsSync(marker));
});

test("build и тесты удаляют прежние модули и декларации до упаковки",async t=>{
  const dir=temporary(t);
  const npm=(...args)=>execFileSync("npm",args,{cwd:dir,encoding:"utf8"});
  execFileSync("git",["init","-q"],{cwd:dir});
  for (const path of ["scripts","tests/bench","tests/helpers","tsconfig.json","package.json"])
    cpSync(join(root,path),join(dir,path),{recursive:true});
  symlinkSync(join(root,"node_modules"),join(dir,"node_modules"),"dir");
  mkdirSync(join(dir,"src/kernel"),{recursive:true});
  const sample=join(dir,"src/kernel/removed.mjs");
  writeFileSync(sample,"export const old = 1;");
  writeFileSync(join(dir,"src/kernel/current.mjs"),"export const current = 1;");
  writeFileSync(join(dir,"sample.test.mjs"),"import test from 'node:test';test('ok',()=>{});");
  const files=()=>JSON.parse(npm("pack","--ignore-scripts","--dry-run","--json"))[0].files
    .map(row=>row.path).filter(path=>path.startsWith("dist/kernel/"));
  npm("run","build");
  assert.ok(files().includes("dist/kernel/removed.mjs"));
  rmSync(sample);
  assert.equal(await runSuite({root:dir,files:["sample.test.mjs"],build:true,stdio:"ignore"}),0);
  assert.deepEqual(files().sort(),["dist/kernel/current.d.mts","dist/kernel/current.mjs"]);
  writeFileSync(join(dir,"dist/kernel/orphan.mjs"),"");
  npm("run","build");
  assert.deepEqual(files().sort(),["dist/kernel/current.d.mts","dist/kernel/current.mjs"]);
});

test("проба Desktop привязана к установленным байтам даже при совпадающем номере версии",t=>{
  const dir=temporary(t);
  const {manifest,sha256}=preparePackage(root,dir);
  const pkg=join(dir,"node_modules/planstage");
  const run=()=>spawnSync(process.execPath,["--import","./tests/bench/npm-counts.mjs","tests/bench/core-desktop.mjs",pkg],{cwd:root,encoding:"utf8",
    env:{...process.env,PLANSTAGE_ARCHIVE:join(dir,manifest.filename)}});
  const result=run();
  assert.equal(result.status,0,result.stderr);
  const {cases}=JSON.parse(result.stdout);
  assert.ok(cases.length && cases.every(row=>row.packageDigest===sha256));
  writeFileSync(join(pkg,"ui/core.js"),"// changed");
  const changed=run();
  assert.notEqual(changed.status,0);
  assert.equal(changed.stdout,"");
  assert.match(changed.stderr,/ui[/\\]core.js/);
});
