import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import pins from "../fixtures/upgrade-archives.json" with {type:"json"};
import {tmpdir} from "node:os";
import {join} from "node:path";

// Тестовая оболочка никогда не вызывает npm publish. Упаковка и установка настоящие.
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-release-test-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync("git",["init","-q"],{cwd:root});
  for (const dir of ["scripts","tests/bench","tests/helpers"]) cpSync(dir,join(root,dir),{recursive:true});
  const pkg={name:"planstage",version:"1.0.0",bin:{planstage:"bin/planstage.mjs"},files:["bin","ui"]};
  const save=(path,text)=>writeFileSync(join(root,path),text);
  for(const path of ["bin","ui","tests/e2e","tests/fixtures"]) mkdirSync(join(root,path),{recursive:true});
  save("package.json",JSON.stringify(pkg));
  save("package-lock.json",JSON.stringify({version:pkg.version,packages:{"":pkg}}));
  save("bin/planstage.mjs","#!/usr/bin/env node\n");
  save("ui/core.js","// original");
  save("tests/e2e/public-upgrade.test.mjs",`
    import test from "node:test";
    import assert from "node:assert/strict";
    import {archives,upgradeTitle} from "../helpers/upgrade-archives.mjs";
    for (const row of archives) {
      if(process.env.PROBE==="unregistered" && row.version==="0.16.0-alpha.2") continue;
      test(upgradeTitle(row,"1.0.0"),{skip:process.env.PROBE==="skip"},()=>{
        assert.equal(process.env.PLANSTAGE_ACCEPT_UPGRADE,"1");
        assert.ok(process.env.PLANSTAGE_TEST_SHA);
      });
    }
  `);
  save("npm.mjs",`
    import "./tests/bench/npm-counts.mjs";
    import {runSuite} from "./scripts/run-tests.mjs";
    import {execFileSync} from "node:child_process";
    import {writeFileSync,copyFileSync} from "node:fs";
    const [command,...args]=process.argv.slice(2);
    if(command==="test") {
      const index=args.indexOf("--output");
      process.exitCode=await runSuite({files:["tests/e2e/public-upgrade.test.mjs"],prepare:true,
        profilePath:index<0?undefined:args[index+1]});
      if(process.env.PROBE==="edit") writeFileSync("ui/core.js","// changed after tests");
    } else if(command==="pack") execFileSync("npm",[command,...args]);
    else if(command==="publish") copyFileSync(args[0],"sent.tgz");
    else if(command!=="ci") throw Error(command);
  `);
  const env={...process.env,npm_execpath:join(root,"npm.mjs")};
  delete env.NODE_TEST_CONTEXT;
  delete env.PLANSTAGE_ACCEPT_UPGRADE;
  const fixtures=structuredClone(pins);
  for (const row of Object.values(fixtures)) {
    env[row.key]=join(root,"package.json");
    row.sha256=createHash("sha256").update(readFileSync(env[row.key])).digest("hex");
  }
  save("tests/fixtures/upgrade-archives.json",JSON.stringify(fixtures));
  const run=probe=>spawnSync(process.execPath,["scripts/release.mjs","--publish"],
    {cwd:root,env:{...env,PROBE:probe},encoding:"utf8"});
  return {run,env,archive:join(root,"planstage-1.0.0.tgz"),sent:join(root,"sent.tgz")};
}

test("публикация требует предыдущую alpha ещё до сборки",t=>{
  const {run,env,sent}=fixture(t);
  env.PLANSTAGE_0160_ALPHA2_ARCHIVE=join(env.npm_execpath,"../ui/core.js");
  const wrong=run("wrong");
  assert.notEqual(wrong.status,0);
  assert.match(wrong.stderr,/SHA-256.*PLANSTAGE_0160_ALPHA2_ARCHIVE/);
  delete env.PLANSTAGE_0160_ALPHA2_ARCHIVE;
  const result=run("missing");
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/PLANSTAGE_0160_ALPHA2_ARCHIVE/);
  assert.ok(!existsSync(sent));
});

test("пропуск проверки перехода и правка UI после тестов исключают публикацию",t=>{
  const {run,archive,sent}=fixture(t);
  for(const [probe,reason] of [["unregistered",/пропуск/i],["skip",/пропуск/i],["edit",/SHA-256/]]) {
    const result=run(probe);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,reason);
    assert.ok(!existsSync(sent) && !existsSync(archive));
  }
  const ok=run("same");
  assert.equal(ok.status,0,ok.stdout+ok.stderr);
  assert.deepEqual(readFileSync(archive),readFileSync(sent));
});
