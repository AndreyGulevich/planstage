import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {bin,emptyProject,manifest,legacyProject} from "../helpers/packed.mjs";

test("Установленный архив содержит оба API, типы и клиенты и не включает локальные данные",async()=>{
  const api=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  assert.equal(typeof api.createPlanStageCore,"function");
  assert.equal(typeof api.coreDecision.decide,"function");
  assert.equal(typeof api.corePlanning.createRequirements,"function");
  assert.equal(typeof api.coreMigration.createRegistryReturn,"function");
  const files=new Set(manifest.files.map(f=>f.path));
  for (const name of ["dist/kernel/document.d.mts","dist/application/core.d.mts","dist/cli/core.mjs",
    "skills/planstage/SKILL.md","ui/core.html","ui/core.css","ui/core.js"]) assert.ok(files.has(name),name);
  assert.ok(![...files].some(p=>/^(\.git|\.superpowers|\.planstage|docs|tests|src)\//.test(p)));
  const {cwd}=emptyProject();
  const client=api.createPlanStageCore({root:cwd});
  const data={action:"create",goal:"Таймер",tasks:["Проверить"],id:"clock"};
  const preview=await client.preview(data);
  assert.equal(preview.status,"READY",JSON.stringify(preview));
  const result=await client.apply({...data,operationId:preview.operationId,digest:preview.digest});
  assert.equal(result.status,"READY");
  assert.match(readFileSync(join(cwd,"docs/plans/clock.md"),"utf8"),/Проверить/);
  const old=legacyProject();
  const created=old.run(old.create);
  assert.equal(api.createPlanStage({root:old.cwd}).locate(created.id).id,created.id);
});

test("Строгий TypeScript-потребитель видит типы версии 5 и различает просмотр и запись",()=>{
  const {cwd}=emptyProject();
  writeFileSync(join(cwd,"consumer.mts"),`
    import {createPlanStageCore, type CoreOptions, type CoreChange} from "planstage";
    const options:CoreOptions={root:".",actor:{id:"alice",source:"local"}};
    const app=createPlanStageCore(options);
    const input:CoreChange={action:"create",goal:"Сохранить",tasks:["Записать"]};
    const r=await app.preview(input);
    if(r.status==="READY" && r.operationId && r.digest) {
      const result=await app.apply({...input,operationId:r.operationId,digest:r.digest});
      result.plan?.units.map(item=>item.id);
    }
    // @ts-expect-error Запись требует подтверждения
    await app.apply(input);
    // @ts-expect-error Это операция записи
    await app.read({action:"complete"});
  `);
  execFileSync(process.execPath,[join(import.meta.dirname,"../../node_modules/typescript/bin/tsc"),
    "--module","NodeNext","--target","es2022","--strict","--noEmit","consumer.mts"],{cwd,encoding:"utf8"});
});
