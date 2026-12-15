import assert from "node:assert/strict";
import { test } from "node:test";
import { revision } from "../../dist/index.js";
import { fixture } from "./accept-fixture.mjs";

test("Другая успешная проверка не заменяет просмотренный набор", async t => {
  const { api,id,record,get,put,options } = fixture(t);
  const preview = await api.complete(id,options);
  const before = preview.files.map(get);
  const apply = { ...options, dryRun:false, previewDigest:preview.previewDigest };
  assert.equal(preview.status,"READY");
  await assert.rejects(api.complete(id,{ ...apply,previewDigest:undefined }));
  put("test.log","new");
  put("proof.json", JSON.stringify({ records:[{ ...record,digest:revision("new") }] }));
  const second = await api.complete(id,options);
  assert.equal(second.status,"READY");
  assert.notEqual(second.previewDigest,apply.previewDigest);
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(preview.files.map(get),before);
});

import { spawnSync } from "node:child_process";
import { renameSync } from "node:fs";
import { join } from "node:path";

const journal = ".git/agent-plan-create.json";
const lock = ".git/agent-plan.lock";
function crash(f, apply, after, run = 1, method = "complete") {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { join } from "node:path";
    const { root, apply, id, after, run, method } = JSON.parse(process.argv[1]);
    let changes = 0;
    for (const fn of ["linkSync","renameSync","unlinkSync"]) {
      const original = fs[fn];
      fs[fn] = (...args) => {
        original(...args);
        const name = args.at(-1);
        if (!name.includes("/.git/") && !name.includes("/.agent-plan-") && ++changes === after) process.exit(71);
      };
    }
    syncBuiltinESMExports();
    const { createPlanStage } = await import("./dist/index.js");
    const provider = { type:"gitlab", project:"https://git.example.test/team/project", async inspect(request) {
      return { ...request, projectId:1, title:"test", start:request.base, source:"stage", approver:1, run };
    }};
    const api=createPlanStage({root,provider});
    if (method==="transition") await api.transition(id,"cancel",apply);
    else await api[method](id,apply);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module","-e",script,
    JSON.stringify({ root:f.root, id:f.id, apply, after, run, method })], {encoding:"utf8"});
  assert.equal(child.status,71,child.stderr);
  assert.equal(f.get(lock),String(child.pid));
  assert.ok(f.get(journal));
  return () => renameSync(join(f.root,lock),join(f.root,lock + "." + child.pid));
}

test("После каждой замены повтор сохраняет время наблюдения и единственный протокол",async t => {
  for (let n=1;n<=6;n++) {
    const f = fixture(t,"gitlab");
    const { api,id,options,get } = f;
    const { files,previewDigest } = await api.complete(id,options);
    assert.equal(files.length,6);
    const apply = { ...options, dryRun:false,previewDigest };
    const unlock = crash(f,apply,n);
    const saved = get(journal);
    await assert.rejects(api.complete(id,apply),/agent-plan.lock/);
    assert.equal(get(journal),saved);
    unlock();
    await api.complete(id,apply);
    const {path} = api.receipt(id);
    assert.equal(get(path), JSON.parse(saved).files.find(file => file.path === path).after);
    assert.equal(get(journal),null);
    assert.equal(api.locate(id).status,"completed");
    assert.ok(get("link.md").includes("/completed/"));
  }
});

test("Изменение CI, прерывание отката и третья версия не позволяют продолжить перенос",async t => {
  const f = fixture(t,"gitlab");
  const { api,id,options,get,put } = f;
  const { files,previewDigest } = await api.complete(id,options);
  const old = files.map(get);
  const apply = { ...options, dryRun:false,previewDigest };
  crash(f,apply,6)();
  const link = get("link.md");
  put("link.md","user changes");
  const conflict = files.map(get);
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),conflict);
  put("link.md",link);
  crash(f,apply,2,2)();
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),old);
  assert.equal(get(journal),null);
});

test("Предпросмотр устаревает при изменении дерева, ветки, HEAD, отдельной цели или правил",async t => {
  const { api,id,options,path,body,git,commit,put,get } = fixture(t);
  git("switch","-qc","work");
  const { files,previewDigest } = await api.complete(id,options);
  const apply = { ...options, dryRun:false, previewDigest };
  const before = files.map(get);
  for (const file of [path,"link.md","docs/plans/active/README.md",".planstage/config.yaml"]) {
    const original = get(file);
    put(file,original + "\n");
    await assert.rejects(api.complete(id,apply));
    assert.equal(get(file),original + "\n");
    put(file,original);
  }
  git("switch","-q","main");
  await assert.rejects(api.complete(id,apply));
  commit();
  git("switch","-q","work");
  await assert.rejects(api.complete(id,apply));
  git("branch","-f","main","HEAD");
  commit();
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),before);
  assert.equal(get(path),body);
});

test("UNKNOWN и отзыв во время восстановления возвращают исходные файлы",async t => {
  for (const mode of ["unknown","revoked"]) {
    const f = fixture(t,"gitlab");
    const { api,id,options,provider,get,record,put } = f;
    const { files,previewDigest } = await api.complete(id,options);
    const before = files.map(get);
    const apply = { ...options, dryRun:false, previewDigest };
    crash(f,apply,4)();
    if (mode === "unknown") provider.inspect = async () => { throw Error("offline"); };
    else put("proof.json",JSON.stringify({ records:[{ ...record,result:"revoked" }] }));
    await assert.rejects(api.complete(id,apply));
    assert.deepEqual(files.map(get),before);
    assert.equal(get(journal),null);
  }
});

test("Подмешанный путь в журнале не исполняется",async t => {
  const f = fixture(t,"gitlab");
  const { api,id,options,get,put } = f;
  const { files,previewDigest } = await api.complete(id,options);
  const apply = { ...options, dryRun:false,previewDigest };
  crash(f,apply,3)();
  const saved = JSON.parse(get(journal));
  saved.files.splice(1,0,{ path:"outside.txt", before:null, after:"unexpected" });
  put(journal,JSON.stringify(saved));
  const before = files.map(get);
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),before);
  assert.equal(get("outside.txt"),null);
  assert.deepEqual(JSON.parse(get(journal)),saved);
});

test("Изменения журнала проверки во время запроса исключают начало переноса",async t => {
  const { api,id,options,provider,put,get } = fixture(t,"github");
  const { files,previewDigest } = await api.complete(id,options);
  const old = files.map(get);
  const inspect = provider.inspect.bind(provider);
  provider.inspect = async request => {
    put("test.log","changed");
    return inspect(request);
  };
  await assert.rejects(api.complete(id,{ ...options,dryRun:false,previewDigest }));
  assert.deepEqual(files.map(get),old);
  assert.equal(get(journal),null);
});

test("Журнал проверки не может одновременно быть изменяемой ссылкой",async t=>{
  const {api,id,options,record,get}=fixture(t);
  const original=get("link.md");
  const evidence={records:[{...record,log:"link.md",digest:revision(original)}]};
  await assert.rejects(api.complete(id,{...options,evidence}),/доказательств/);
  assert.equal(get("link.md"),original);
  assert.equal(get(journal),null);
});

test("Перенос каталога после прерывания проверяет третью версию фрагмента",async t=>{
  const f=fixture(t,"gitlab");
  const {api,id,path,options,get,put}=f;
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  const {previewDigest,files}=await api.complete(id,options);
  const apply={...options,dryRun:false,previewDigest};
  crash(f,apply,files.length-1)();
  const part=path.slice(0,-3)+"/plan.md";
  const prior=get(part);
  put(part,"Ручная правка");
  const before=files.map(get);
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),before);
  if (prior===null) (await import("node:fs")).unlinkSync(join(f.root,part));
  else put(part,prior);
  await api.complete(id,apply);
  assert.equal(api.receipt(id).receipt.previewDigest,previewDigest);
  assert.equal(get(journal),null);
});

test("Подтверждение агента сохраняется после аварийного прерывания переноса",async t=>{
  const f=fixture(t);
  const {cleanInput}=await import("../../dist/providers/local.mjs");
  const {mkdirSync}=await import("node:fs");
  const {git,api,id,path,put,get,root,options,commit}=f;
  put(".gitignore",".cache/\n");
  put(path,get(path).replace(f.record.input,"-").replace("test | Passed |","test | Passed |\n| CHECK-02 | next | Passed |"));
  git("add",".");
  commit();
  mkdirSync(join(root,".cache/agent-cli"),{recursive:true});
  const log=".cache/agent-cli/synthetic.log";
  put(log,"ok");
  const snapshot=cleanInput(root);
  const data={id:"synthetic",plan:id,check:"CHECK-01",log};
  const rev=revision(get(path));
  const evidence={agent:{author:"agent",limitations:[],
    evidence:{invalid:0,missing:[],snapshot,runs:[{...data,schema:1,stable:true,code:0,input:snapshot,status:"current",logDigest:revision("ok")}]},
    finish:{handoff:{plan:id,stage:"ST-01",revision:rev,evidence:[data]},git:{head:snapshot.head,changes:[]},
      ci:{status:"PASS"},diff:{worktree:{code:0},index:{code:0}},problems:[],outsideStage:[],remaining:[],missingChecks:[]}}};
  const input={...options,revision:rev};
  const second={...f.record,check:"CHECK-02",revision:rev,input:snapshot.head};
  const partial=await api.complete(id,{...input,evidence:{...evidence,records:[second]}});
  assert.equal(partial.status,"BLOCKED");
  const extra={...data,id:"additional",check:"CHECK-02",log:".cache/agent-cli/additional.log"};
  put(extra.log,"ok");
  evidence.agent.evidence.runs.push({...evidence.agent.evidence.runs[0],...extra});
  evidence.agent.finish.handoff.evidence.push(extra);
  const preview=await api.complete(id,{...input,evidence});
  assert.equal(preview.status,"READY");
  const apply={...options,evidence,revision:rev,dryRun:false,previewDigest:preview.previewDigest};
  crash(f,apply,2)();
  await api.complete(id,apply);
  assert.equal(api.receipt(id).receipt.sourceRevision,rev);
});

test("После каждой замены составного плана недоступность CI возвращает исходные байты",async t=>{
  let count;
  for (let n=1;count===undefined||n<=count;++n) {
    const f=fixture(t,"gitlab");
    const {api,id,options,get,provider}=f;
    api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
    const {previewDigest,files}=await api.complete(id,options);
    count=files.length;
    const before=files.map(get);
    const apply={...options,dryRun:false,previewDigest};
    crash(f,apply,n)();
    provider.inspect=async()=>{throw Error("Unavailable")};
    await assert.rejects(api.complete(id,apply),/Восстановлены исходные файлы/);
    assert.deepEqual(files.map(get),before);
    assert.equal(get(journal),null);
    assert.equal(api.locate(id).status,"active");
  }
});

test("Утрата внешнего материала во время записи исключает успех и допускает откат", async t => {
  const { api, id, path, body, put, root, record, options, get } = fixture(t);
  const fs = (await import("node:fs")).default;
  const { syncBuiltinESMExports } = await import("node:module");
  const asset = "docs/plans/active/note.png";
  put(asset, "image");
  const text = body.replace("goal\n", "goal ![note](note.png)\n");
  put(path, text);
  const input = { ...options, revision:revision(text), evidence:{ records:[{ ...record, revision:revision(text) }] } };
  const draft = await api.complete(id, input);
  assert.equal(draft.status, "READY");
  const apply = { ...input, dryRun:false, previewDigest:draft.previewDigest };
  const link = fs.linkSync;
  fs.linkSync = (src, dest) => {
    link(src, dest);
    if (dest.endsWith("/" + draft.path)) fs.unlinkSync(join(root, asset));
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(api.complete(id, apply), /ссылк/);
  } finally {
    fs.linkSync = link;
    syncBuiltinESMExports();
  }
  await assert.rejects(api.complete(id, apply), /Восстановлены исходные файлы/);
  assert.equal(get(journal), null);
  assert.equal(get(path), text);
  assert.equal(get(asset), null);
  assert.equal(get(draft.path), null);
});

import { epic } from "./epic-fixture.mjs";

test("Перенос прерван, после движения эпика повтор откатывает только свои изменения",async t=>{
  const f=epic(t);
  const {id,git,merge,api,record,evidence,get}=f;
  merge("--ff-only");
  const options={revision:record.revision,reason:"OK",evidence};
  const {files,previewDigest}=await api.complete(id,{...options,dryRun:true});
  const apply={...options,dryRun:false,previewDigest};
  const before=files.map(get);
  crash(f,apply,3)();
  git("branch","-f","epic/test","HEAD^");
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),before);
  assert.equal(get(journal),null);
});

test("Повреждённые доказательства при повторе прерванного закрытия ведут к откату",async t=>{
  const f=epic(t);
  const {id,merge,api,record,evidence,get,put}=f;
  merge("--ff-only");
  put("proof.json",JSON.stringify(evidence));
  const options={revision:record.revision,reason:"OK",evidence:"proof.json"};
  const {files,previewDigest}=await api.complete(id,{...options,dryRun:true});
  const apply={...options,dryRun:false,previewDigest};
  const before=files.map(get);
  crash(f,apply,3)();
  put("proof.json","{");
  await assert.rejects(api.complete(id,apply));
  assert.deepEqual(files.map(get),before);
  assert.equal(get(journal),null);
  assert.equal(get("proof.json"),"{");
});

test("После запрета стратегии повтор сохраняет журнал до восстановления совместимых настроек",async t=>{
  const {createPlanStage}=await import("../../dist/index.js");
  const f=epic(t);
  const {root,id,merge,api,record,evidence,get,put}=f;
  merge("--ff-only");
  const options={revision:record.revision,reason:"OK",evidence};
  const {files,previewDigest}=await api.complete(id,{...options,dryRun:true});
  const apply={...options,dryRun:false,previewDigest};
  crash(f,apply,3)();
  const config=".planstage/config.yaml";
  const original=get(config);
  const partial=files.map(get);
  const saved=get(journal);
  put(config,original.replace(", epic-commit",""));
  await assert.rejects(createPlanStage({root}).complete(id,apply));
  assert.equal(get(journal),saved);
  assert.deepEqual(files.map(get),partial);
  put(config,original);
  const restored=createPlanStage({root});
  await restored.complete(id,apply);
  assert.equal(restored.receipt(id).receipt.previewDigest,previewDigest);
  assert.equal(get(journal),null);
});

for (const method of ["migrate","complete","transition","write"]) test("Повтор v2 по исходной описи составного плана — "+method,async t=>{
  const f=fixture(t);
  const {root,api,id,options,get,path,git}=f;
  const migration={to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision};
  if (method!=="migrate") api.migrate(id,migration);
  const args=method==="migrate" ? migration :
    method==="complete" ? {...options,dryRun:false,previewDigest:(await api.complete(id,options)).previewDigest} :
    method==="transition" ? {reason:"Отмена",revision:options.revision} :
    {section:"goal",input:"Цель\n\n### Дополнение\n\nТекст",revision:options.revision};
  const index=git("ls-files","--stage");
  crash(f,args,1,1,method)();
  const saved=get(journal), files=JSON.parse(saved).files;
  if (method==="complete" || method==="transition") {
    // Оборвать перенос после удаления первой части, пока старое оглавление ещё существует.
    const deleted=files.findIndex(file=>file.before!==null && file.after===null);
    assert.ok(deleted>0 && files[deleted].path!==path);
    crash(f,args,deleted,1,method)();
  }
  const before=files.map(file=>get(file.path));
  const command=method==="transition"?"cancel":method;
  const flags=method==="complete"?["--reason",args.reason,"--file",args.evidence,"--preview-digest",args.previewDigest]:
    method==="transition"?["--reason",args.reason]:method==="migrate"?["--to",args.to]:[args.section,"--file","-"];
  const retry=revision=>spawnSync(process.execPath,[join(process.cwd(),"bin/planstage.mjs"),command,id,
    ...flags,"--revision",revision,"--json"],{cwd:root,input:args.input,encoding:"utf8"});
  assert.equal(retry("0".repeat(64)).status,2);
  assert.deepEqual(files.map(file=>get(file.path)),before);
  assert.equal(get(journal),saved);
  if (method==="migrate") {
    const result=await api.migrate(id,args);
    assert.equal(result.to,"directory",JSON.stringify(result));
    assert.equal(api.locate(id).text,f.body);
  } else {
    const result=retry(args.revision);
    assert.equal(result.status,0,result.stderr+result.stdout);
    if (method==="write") assert.match(api.locate(id).text,/Дополнение/);
    else assert.equal(api.locate(id).status,method==="complete"?"completed":"cancelled");
  }
  assert.equal(get(journal),null);
  assert.equal(git("ls-files","--stage"),index);
});
