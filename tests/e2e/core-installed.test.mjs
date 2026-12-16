import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {cpSync,existsSync,readFileSync,unlinkSync,writeFileSync} from "node:fs";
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
    "dist/kernel/extension-types.js","dist/kernel/extension-types.d.ts","dist/kernel/decision/axes.mjs",
    "dist/kernel/planning/authoring.mjs","dist/kernel/planning/sync.mjs","dist/kernel/legacy/parity.mjs",
    "dist/kernel/operations.mjs","dist/kernel/events.mjs","dist/kernel/layout.mjs","dist/application/core-access.mjs",
    "dist/application/core-extension-results.mjs","dist/application/core-desktop.mjs","dist/application/core-actions.mjs","dist/application/core-migration-public.mjs",
    "skills/planstage/SKILL.md","ui/core.html","ui/core.css","ui/core.js"]) assert.ok(files.has(name),name);
  assert.ok(![...files].some(p=>/^(\.git|\.superpowers|\.planstage|docs|tests|src)\//.test(p)));
  const {cwd}=emptyProject();
  const copy=join(cwd,"package");
  cpSync(join(bin,"../.."),copy,{recursive:true});
  const missing=()=>[...files].filter(path=>!existsSync(join(copy,path)));
  assert.deepEqual(missing(),[]);
  const path="dist/kernel/extension-types.js";
  unlinkSync(join(copy,path));
  assert.deepEqual(missing(),[path]);
  await assert.rejects(import(pathToFileURL(join(copy,"dist/index.js"))),error=>
    error.code==="ERR_MODULE_NOT_FOUND"&&error.message.includes("extension-types.js"));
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
    import {createPlanStageCore, createExtensions, type ExtensionByKind, type ExtensionInput, type CoreOptions, type CoreChange} from "planstage";
    const compare=(input:Extract<ExtensionInput<"requirements">,{capability:"compare"|"preview"}>)=>input.delta.rule;
    const source:ExtensionByKind["requirements"]={id:"src",kind:"requirements",version:"1",apiVersion:1,
      capabilities:["read","search","compare","preview","apply","lookup"],invoke(method,input) {
        if(input.invocation!=="provider") return {status:"UNKNOWN"};
        if(input.capability==="apply") {
          input.preview.toUpperCase();
          return {status:"READY",scopeDigest:input.scopeDigest,
            value:{status:"applied",operationId:input.operationId,fingerprint:input.fingerprint}};
        }
        if(input.capability==="read") input.rule.toUpperCase();
        if(input.capability==="compare") compare(input).toUpperCase();
        if(input.capability==="lookup") return {status:"READY",scopeDigest:input.scopeDigest,
          value:{status:"absent",operationId:input.operationId,fingerprint:input.fingerprint}};
        if(input.capability==="search") input.query.toUpperCase();
        return {status:"UNKNOWN"};
      }};
    createExtensions({modules:[source],providers:[{id:"src",kind:"requirements",capability:"search",source:"main",write:true}]});
    const checks:ExtensionByKind["checks"]={id:"tests",kind:"checks",version:"1",apiVersion:1,
      capabilities:["select","run","parse"],invoke(method,input) {
        if(input.invocation!=="provider") return {status:"UNKNOWN"};
        if(input.capability==="select") return {status:"READY",scopeDigest:input.scopeDigest,value:{selected:input.checkIds}};
        const {id,key,operationId}=input;
        if(input.capability==="run") return {status:"READY",scopeDigest:input.scopeDigest,value:{id,key,operationId,output:"ok"}};
        return {status:"READY",scopeDigest:input.scopeDigest,value:{id,key,operationId,report:{passed:true,observed:input.output}}};
      }};
    createExtensions({modules:[checks],providers:[{id:"tests",kind:"checks",capability:"select",runners:{C:{files:["code.ts"]}}}]});
    // @ts-expect-error Запуск не может быть привязкой чтения
    createExtensions({bindings:[{id:"tests",action:"status",capability:"run"}]});
    const report:ExtensionByKind["report"]={id:"report",kind:"report",version:"1",apiVersion:1,
      capabilities:["summarize","afterCreate"],permissions:[],dependencies:[],settings:{},
      invoke:async(method,input)=>{
        if(method==="afterCreate") {
          // @ts-expect-error Событие не обещает план поставщика
          input.plan.goal;
        }
        // @ts-expect-error Привязка не обещает список файлов поставщика
        input.files.map(String);
        if(input.invocation==="event") input.operationId.toUpperCase();
        if(input.invocation==="binding") input.plan.goal.toUpperCase();
        if(input.invocation==="provider") input.files.map(String);
        return {status:"READY"};
      }};
    const template:ExtensionByKind["template"]={id:"text",kind:"template",version:"1",apiVersion:1,
      capabilities:["render"],invoke:async(method,input)=>input.invocation==="provider"?
        {status:"READY",scopeDigest:input.scopeDigest,value:{text:input.plan.goal}}:{status:"UNKNOWN"}};
    // @ts-expect-error Результат анализатора не является шаблоном
    const invalidTemplate:ExtensionByKind["template"]={...template,invoke:()=>({status:"READY",value:{checks:["a"]}})};
    createExtensions({modules:[template],providers:[{id:"text",kind:"template",capability:"render"}]});
    const extensions=createExtensions({modules:[report],required:["report"],
      hooks:[{id:"report-created",event:"afterCreate",module:"report",mode:"auto"}]});
    // @ts-expect-error Неизвестный вид расширения
    createExtensions({modules:[{...report,kind:"unknown"}]});
    // @ts-expect-error Модуль отчёта не подтверждает личность
    const invalid:ExtensionByKind["report"]={...report,capabilities:["identify"]};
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
