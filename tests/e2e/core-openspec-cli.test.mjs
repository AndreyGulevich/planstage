import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from "node:fs";
import {delimiter, join} from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {bin, emptyProject, temp} from "../helpers/packed.mjs";

test("Установленный PlanStage вызывает закреплённый OpenSpec и проверяет результат процесса", async t => {
  const {cwd,git,run}=emptyProject();
  const id="add-catalog";
  const args=["status","--change",id,"--json"];
  const module=join(bin,"../../dist/application/core-openspec.mjs");
  assert.ok(existsSync(module),"В поставке отсутствует адаптер OpenSpec");
  const {runOpenSpec}=await import(pathToFileURL(module));
  const pkg=join(temp,"node_modules/@fission-ai/openspec");
  const manifest=join(pkg,"package.json");
  const original=JSON.parse(readFileSync(manifest));
  const cli=join(pkg,original.bin.openspec);
  assert.equal(original.version,"2.4.1");
  const home=join(temp,"isolated home");
  mkdirSync(home);
  writeFileSync(join(home,"openspec"),"#!/bin/sh\nexit 91\n",{mode:0o755});
  const env={HOME:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,
    PATH:home+delimiter+process.env.PATH,OPENSPEC_TELEMETRY:"0",CI:"1"};
  for (const [key,value] of Object.entries(env)) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
  mkdirSync(join(cwd,"openspec/changes"),{recursive:true});
  const mismatch=await runOpenSpec(cwd,["new","change","unexpected","--json"],id);
  assert.equal(mismatch.status,"BLOCKED");
  assert.ok(!existsSync(join(cwd,"openspec/changes/unexpected")));
  const created=await runOpenSpec(cwd,["new","change",id,"--json"],id);
  assert.equal(created.status,"READY",JSON.stringify(created));
  const reply=await runOpenSpec(cwd,args,id);
  assert.equal(reply.status,"READY",JSON.stringify(reply));
  assert.equal(reply.value.changeName,"add-catalog");
  assert.notEqual((await runOpenSpec(cwd,args,"other")).status,"READY");

  const instructions=["instructions","tasks","--change",id,"--json"];
  const material=await runOpenSpec(cwd,instructions,id);
  assert.equal(material.status,"READY",JSON.stringify(material));
  assert.equal(material.value.artifactId,"tasks");
  const print=value=>"console.log("+JSON.stringify(JSON.stringify(value))+");";
  for (const [name,command,original,modify] of [
    ["без applyRequires",args,reply.value,v=>delete v.applyRequires],
    ["без requires",args,reply.value,v=>delete v.artifacts[0].requires],
    ["неизвестный статус",args,reply.value,v=>v.artifacts[0].status="maybe"],
    ["без путей",args,reply.value,v=>delete v.artifactPaths.tasks.existingOutputPaths],
    ["без ID материала",instructions,material.value,v=>delete v.artifactId],
    ["другой материал",instructions,material.value,v=>v.artifactId="proposal"],
    ["без зависимостей",instructions,material.value,v=>delete v.dependencies],
    ["без пути зависимости",instructions,material.value,v=>delete v.dependencies[0].path],
  ]) {
    await t.test(name,async()=>{
      const damaged=structuredClone(original);
      modify(damaged);
      writeFileSync(cli,print(damaged));
      assert.notEqual((await runOpenSpec(cwd,command,id)).status,"READY");
    });
  }
  for (const [name,source] of [
    ["повреждённый JSON","console.log('{')"],
    ["неполный ответ",print({changeName:id})],
    ["ошибка жизненного цикла",print({...reply.value,lifecycleError:"failed"})],
    ["диагностика",print(reply.value)+"console.error('failure')"],
    ["ненулевой код",print(reply.value)+"process.exitCode=1;"],
    ["обрыв",print(reply.value)+"process.kill(process.pid,'SIGTERM');"],
  ]) {
    writeFileSync(cli,source);
    assert.notEqual((await runOpenSpec(cwd,args,id)).status,"READY",name);
  }
  const apply=["instructions","apply","--change",id,"--json"];
  writeFileSync(cli,print({changeName:id,schemaName:"spec-driven",changeDir:reply.value.changeRoot,
    progress:{total:1,complete:1,remaining:0},tasks:[],state:"all_done",unavailableTrackingFiles:[{path:"tasks.md"}]}));
  assert.equal((await runOpenSpec(cwd,apply,id)).status,"UNKNOWN");
  const write=["new","change","second","--json"];
  writeFileSync(cli,"process.kill(process.pid,'SIGTERM');");
  const lost=await runOpenSpec(cwd,write,"second");
  assert.equal(lost.status,"UNKNOWN");
  assert.equal(lost.reasons[0].code,"OPENSPEC_RECONCILE");
  writeFileSync(cli,print(reply.value));
  for (const patch of [{version:"2.4.0"},{name:"other"},{bin:{openspec:"../bin/openspec.js"}}]) {
    writeFileSync(manifest,JSON.stringify({...original,...patch}));
    assert.equal((await runOpenSpec(cwd,args,id)).status,"BLOCKED");
  }
  renameSync(pkg,pkg+"-missing");
  const before=git("status","--porcelain","-uall");
  const missing=await runOpenSpec(cwd,write,"second");
  assert.equal(missing.reasons[0].code,"OPENSPEC_UNAVAILABLE");
  assert.match(execFileSync(process.execPath,[bin,"--help"],{cwd,env,encoding:"utf8"}),/planstage/);
  assert.ok(run(["core","doctor"],0,"{}").status);
  assert.equal(git("status","--porcelain","-uall"),before);
});
