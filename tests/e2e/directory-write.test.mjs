import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFileSync,readFileSync,writeFileSync,statSync,unlinkSync } from "node:fs";
import { join } from "node:path";
import { scenario } from "../helpers/scenario.mjs";

test("Составной план сохраняет байты, якоря, соседние части и назначенные изменения",async()=>{
  const {api,id,file}=await scenario();
  const text="\uFEFF"+readFileSync(file,"utf8").replace("Раунд","Раунд <!-- вручную -->").replaceAll("\n","\r\n");
  writeFileSync(file,text);
  const migrate=to=>api.migrate(id,{to,revision:api.migrate(id,{to,dryRun:true}).revision});
  const change={section:"goal",input:"Время [раунда](#scope)",revision:api.locate(id).revision};
  const single=api.write(id,{...change,dryRun:true});
  migrate("directory");
  const dir=file.slice(0,-3);
  const part=join(dir,"acceptance.md");
  const stamp=statSync(part).ino;
  assert.equal(api.write(id,change).revision,single.revision);
  assert.equal(statSync(part).ino,stamp);
  const {assignment}=api.coordinate(id,{agent:"alice",stage:"ST-02"});
  api.writeAssigned(id,assignment,{section:"risks",input:"Уход"});
  const result=api.locate(id);
  assert.ok(result.text.startsWith("\uFEFF"));
  assert.match(result.text,/раунда\]\(#scope\)\r\n/);
  assert.match(result.text,/<!-- вручную -->/);
  assert.match(result.text,/Уход/);
  assert.ok(readFileSync(file,"utf8").startsWith("<!-- planflow:directory:1 -->"));
  migrate("single");
  assert.equal(readFileSync(file,"utf8"),result.text);
});

test("Повреждение части, лишний файл и небезопасные ссылки исключают запись",async()=>{
  const {api,id,file}=await scenario();
  const revision=api.locate(id).revision;
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  const dir=file.slice(0,-3);
  const write=input=>api.write(id,{section:"goal",input,revision});
  for (const url of ["../../../../escape","missing.md","#no-such-anchor"]) assert.throws(()=>write("[x]("+url+")"));
  const extra=join(dir,"extra.md");
  writeFileSync(extra,"Manual");
  assert.equal((await write("Test")).status,"UNKNOWN");
  unlinkSync(extra);
  const part=join(dir,"acceptance.md");
  appendFileSync(part,"Manual");
  assert.equal((await write("Test")).status,"UNKNOWN");
  assert.match(readFileSync(part,"utf8"),/Manual$/);
  unlinkSync(part);
  assert.equal((await write("Test")).status,"UNKNOWN");
});

test("Прерванную назначенную запись нельзя продолжить обычным write",async()=>{
  const {root,api,id,file,git}=await scenario();
  git("switch","-qc","work");
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  const {assignment}=api.coordinate(id,{agent:"alice",stage:"ST-02"});
  const change={section:"goal",input:"После сбоя"};
  const {spawnSync}=await import("node:child_process");
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    const rename=fs.renameSync;
    fs.renameSync=(a,b)=>{rename(a,b);if(b.endsWith("/plan.md"))process.exit(71)};
    syncBuiltinESMExports();
    const {createPlanStage}=await import("planstage");
    const [id,assignment,change]=JSON.parse(process.argv[1]);
    createPlanStage({root:"."}).writeAssigned(id,assignment,change);
  `,JSON.stringify([id,assignment,change])],{cwd:root,encoding:"utf8"});
  assert.equal(child.status,71,child.stderr);
  const lock=join(root,".git/agent-plan.lock");
  assert.equal(readFileSync(lock,"utf8"),String(child.pid));
  (await import("node:fs")).renameSync(lock,lock+".saved");
  git("branch","-f","main","HEAD~");
  assert.throws(()=>api.writeAssigned(id,assignment,change));
  assert.throws(()=>api.write(id,{...change,revision:assignment.revision}));
  git("branch","-f","main","HEAD");
  api.writeAssigned(id,assignment,change);
  assert.match(api.locate(id).text,/После сбоя/);
});

test("Карточка Enterprise сохраняет вычисляемые области в обоих форматах",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {installed}=await import("../helpers/scenario.mjs");
  const {cwd,run,create}=legacyProject("enterprise");
  const {id,revision}=run(create);
  const api=(await installed()).createPlanStage({root:cwd});
  const edit={revision,entity:"FR",input:{title:"Таймер",priority:"P1",criterion:"Раунд остановлен",links:[]}};
  const single=api.write(id,{...edit,dryRun:true});
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  const actual=api.write(id,edit);
  assert.equal(actual.revision,single.revision);
  assert.equal(actual.entityId,"FR-01");
  assert.match(api.locate(id).text,/Раунд остановлен/);
});

test("Снимок MR собирает документ из неизменённых и новых частей",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {installed}=await import("../helpers/scenario.mjs");
  const {cwd,git,run,create}=legacyProject("enterprise");
  const {id,path}=run(create);
  const api=(await installed()).createPlanStage({root:cwd});
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Split");
  const before=api.locate(id);
  api.write(id,{revision:before.revision,section:"3",input:"Ручной текст"});
  const changes=api.readChanges({base:"HEAD"});
  assert.equal(api.inventory(changes.before).get(path)?.text,before.text);
  assert.equal(api.inventory(changes.after).get(path)?.text,api.locate(id).text);
});
