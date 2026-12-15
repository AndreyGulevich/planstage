import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bin, legacyProject } from "../helpers/packed.mjs";
import { parse, stringify } from "yaml";
import { fill } from "../helpers/enterprise-plan.mjs";
import { fixture } from "./accept-fixture.mjs";
import { hash, installed, scenario } from "../helpers/scenario.mjs";
import { setup } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";

test("Навык из архива проверяет план без изменения файлов, HEAD и индекса", async () => {
  const {root, git, run, id, file, api} = await scenario(2);
  run(["agent","install","--agents","codex"]);
  const skill = readFileSync(join(root,".agents/skills/planstage-verify-change/SKILL.md"),"utf8");
  writeFileSync(join(root,"timer.js"),"// FR-010 and NFR-01\n// FR-01\n");
  writeFileSync(join(root,"timer.test.js"),"// CHECK-01\n");
  writeFileSync(join(root,"notes.md"),"FR-02\n");
  git("add","timer.js","timer.test.js","notes.md");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Source");
  writeFileSync(join(root,"timer.js"),"// FR-02\n");
  git("add","timer.js");
  writeFileSync(join(root,"timer.js"),"// FR-03\n");
  const snapshot = () => [readFileSync(file),git("status","--short"),git("diff"),git("diff","--cached"),git("rev-parse","HEAD")];
  const before = snapshot();
  const commands = [...skill.matchAll(/^planstage (.+) --json$/gm)].map(([,line])=>line.split(" ").map(s=>s==="ID"?id:s));
  const results = Object.fromEntries(commands.map(args=>[args[0],run(args,args[0]==="verify-change"?1:0)]));
  const report = results["verify-change"];
  assert.equal(report.id,id);
  assert.equal(report.revision,results.doctor.plans[0].revision);
  assert.equal(report.revision,results.contracts.revision);
  assert.deepEqual(report,await api.verifyChange(id));
  assert.equal(report.status,"BLOCKED");
  assert.deepEqual(report.completeness,{completed:1,total:2});
  assert.ok(report.issues.some(i=>i.severity==="CRITICAL" && i.id==="ST-02"));
  assert.ok(report.issues.some(i=>i.id==="CHECK-02"));
  assert.equal(report.links[0].requirement,"FR-01");
  assert.equal(report.correctness,"NOT_VERIFIED");
  assert.equal(report.coherence,"NOT_VERIFIED");
  assert.equal(report.head,before.at(-1));
  assert.deepEqual(report.references,[
    {id:"FR-01",path:"timer.js",line:2},
    {id:"CHECK-01",path:"timer.test.js",line:1},
  ]);
  assert.deepEqual(snapshot(),before);
});

test("Доказательства поставки проверяются отдельно от смысла кода", async () => {
  const {root, run, id, api, record} = await scenario(1);
  const args=["verify-change",id];
  const report=run(args);
  assert.equal(report.status,"PASS");
  assert.equal(report.delivery,"NOT_VERIFIED");
  assert.equal(report.correctness,"NOT_VERIFIED");
  const text=execFileSync(process.execPath,[bin,...args],{cwd:root,encoding:"utf8"});
  assert.match(text,/1\/1/);
  assert.match(text,/planstage-verify-change/);
  const checked = run([...args,"--file","proof.json"]);
  assert.equal(checked.delivery,"READY");
  assert.equal(checked.correctness,"NOT_VERIFIED");
  assert.deepEqual(checked,await api.verifyChange(id,{records:[record]}));
  assert.ok(!JSON.stringify(checked).includes("PRIVATE_LOG"));
  writeFileSync(join(root,record.log),"Changed");
  assert.equal(run([...args,"--file","proof.json"],1).delivery,"BLOCKED");
  run([...args,"--file","../outside"],2);
  run([...args,"--to","verifying"],2);
  run(["verify-change"],2);
  run(["verify-change","missing"],2);
  assert.match(run(["verify-change","--help"]).help,/verify-change ID/);
});

test("В lightweight нет обязательной матрицы или архитектуры", async () => {
  const {run,id} = await scenario(1,"lightweight");
  const result=run(["verify-change",id]);
  assert.equal(result.coherence,"NOT_APPLICABLE");
  assert.deepEqual(result.issues,[]);
  assert.equal(result.correctness,"NOT_VERIFIED");
});

test("Пропуск связи в strict виден даже при наличии других связей", async () => {
  const {data,save,run,id}=await scenario(2);
  data.traceability="FR-01 → ST-01 → CHECK-01";
  save();
  const result=run(["verify-change",id],1);
  assert.ok(result.issues.some(i=>i.id==="FR-02" && i.severity==="WARNING"));
});

test("v3 и v4 показывают файлы этапов и не создают назначений", async () => {
  for (const version of [3,4]) {
    const {root,api,run}=setup();
    const plan="PLAN-20261214-CLOCK";
    const text=api.render({id:plan,title:"Clock",composition:version===4?{schemaVersion:4}:{},
      sections:sections(2),stageFiles:{"ST-01":["a.ts"],"ST-02":["b.ts"]}});
    writeFileSync(join(root,"docs/plans/active/clock.md"),text);
    const {revision}=api.locate(plan);
    const args=["init","--independent"];
    run([...args,"--revision",run([...args,"--dry-run"]).revision]);
    const result=run(["verify-change",plan],1);
    assert.equal(result.schemaVersion,version);
    assert.equal(result.revision,revision);
    assert.deepEqual(result.stages[0].files,["a.ts"]);
    assert.deepEqual(run(["assignments",plan]).assignments,[]);
  }
});

test("Черновик enterprise возвращает замечания даже без подтверждений GitLab", () => {
  const {run,create}=legacyProject("enterprise");
  const {id}=run(create);
  const result=run(["verify-change",id],1);
  assert.equal(result.schema,"enterprise");
  assert.ok(result.issues.length);
});

test("Без доверенного провайдера доказательства MR остаются UNKNOWN", async t => {
  const {root,api,id} = fixture(t,"gitlab");
  const result = spawnSync(process.execPath,[bin,"verify-change",id,"--file","proof.json","--json"],
    {cwd:root,encoding:"utf8"});
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout).status,"UNKNOWN");
  assert.equal((await api.verifyChange(id,"proof.json")).delivery,"READY");
});

test("Локальная настройка grep.column не искажает пути и номера строк", async () => {
  const {root,git,run,id}=await scenario(1);
  git("config","grep.column","true");
  const path="timer with spaces.ts";
  writeFileSync(join(root,path),"// note\n// FR-01\n");
  git("add",path);
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Source");
  assert.deepEqual(run(["verify-change",id]).references,[{id:"FR-01",path,line:2}]);
});

test("Потерянный материал плана в каталоге не даёт PASS", async () => {
  const {root,api,run,id,data,save}=await scenario(1);
  writeFileSync(join(root,"architecture.md"),"# Solution\n");
  data.architecture="[Solution](../../../architecture.md)";
  save();
  const to="directory";
  api.migrate(id,{to,revision:api.migrate(id,{to,dryRun:true}).revision});
  assert.equal(run(["verify-change",id]).status,"PASS");
  unlinkSync(join(root,"architecture.md"));
  const broken=run(["verify-change",id],1);
  assert.ok(broken.issues.some(i=>i.message.includes("architecture.md")));
});

test("Удалённый во время ответа провайдера материал блокирует текущий отчёт", async t => {
  const {root, api, id, path, body, put, provider, evidence} = fixture(t,"gitlab");
  const text = body.replace(/^goal$/m,"[Goal](../../../extra.md)");
  put(path,text);
  put("extra.md","# Goal");
  evidence.records[0].revision = hash(text);
  const inspect = provider.inspect.bind(provider);
  provider.inspect = async request => {
    unlinkSync(join(root,"extra.md"));
    provider.inspect = inspect;
    return inspect(request);
  };
  const report = await api.verifyChange(id,evidence);
  assert.equal(report.delivery,"READY");
  assert.equal(report.status,"BLOCKED");
  assert.ok(report.issues.some(i => i.severity === "CRITICAL" && i.message.includes("extra.md")));
});

test("runCLI передаёт доверенный провайдер в verify-change", async t => {
  const {root, id, provider} = fixture(t,"gitlab");
  const {runCLI} = await import(bin);
  const cwd = process.cwd(), log = console.log, code = process.exitCode;
  try {
    process.chdir(root);
    let output;
    console.log = text => { output = JSON.parse(text); };
    const args = ["verify-change",id,"--file","proof.json","--json"];
    await runCLI(args);
    assert.equal(process.exitCode,2);
    for (const flags of [[], ["--project","https://other.example.test/team/project"]]) {
      await runCLI([...args,...flags],{provider});
      assert.equal(output.delivery,"READY");
      assert.equal(output.status,"PASS");
      assert.equal(process.exitCode,0);
    }
  } finally {
    process.chdir(cwd);
    console.log = log;
    process.exitCode = code;
  }
});

test("С --file сохраняются ошибки плана и причина пропуска поставки", async () => {
  const {id,run,data,save,prove} = await scenario(1,"lightweight");
  data.goal = "";
  save();
  prove();
  const args = ["verify-change",id,"--file","proof.json"];
  const report = run(args,1);
  assert.equal(report.status,"BLOCKED");
  assert.equal(report.delivery,"NOT_VERIFIED");
  assert.ok(report.issues.some(i => i.severity === "CRITICAL" && i.id === "goal"));
  assert.ok(report.issues.some(i => i.id === "delivery" && i.message));
  run(["verify-change",id,"--file","../outside"],2);
});

test("Поиск останавливается после 200 упоминаний даже при выводе Git свыше 128 МиБ", async () => {
  const {root,git,api,id} = await scenario(1);
  const file = "x".repeat(100)+".ts";
  const save = n => {
    writeFileSync(join(root,file),"ST-99\n".repeat(500)+"FR-01\n".repeat(n));
    git("add",file);
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","References");
  };
  save(200);
  assert.equal((await api.verifyChange(id)).truncated,false);
  save(1_000_000);
  const report = await api.verifyChange(id);
  assert.equal(report.status,"PASS");
  assert.equal(report.truncated,true);
  assert.equal(report.references.length,200);
  assert.deepEqual(report.references.at(-1),{id:"FR-01",path:file,line:700});
});

test("Enterprise учитывает только подтверждённое Git и провайдером удаление через MR", async () => {
  const {cwd:root,git} = legacyProject("enterprise");
  const {createPlanStage} = await installed();
  const remote = "https://gitlab.example.test/group/repo";
  const put = (path,text) => writeFileSync(join(root,path),text);
  const save = () => {
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Step");
    git("update-ref","refs/remotes/origin/next","HEAD");
    return git("rev-parse","HEAD");
  };
  git("remote","add","origin",remote);
  git("switch","-qc","next");
  const config = ".planstage/config.yaml";
  const settings = parse(readFileSync(join(root,config),"utf8"));
  delete settings.workflow.requireStageMerge;
  delete settings.workflow.requireSuccessfulCI;
  settings.planDelivery.allowed = ["direct-commit"];
  settings.size.analyzer = "git";
  put(config,stringify(settings));
  put("old.js","old\n");
  const start = save();
  const provider = {type:"gitlab",project:remote,async capture({refs,removals}) {
    return {projectId:7,targetSha:head,planTargetSha:head,planText:draft,
      sources:refs.map(ref => ({...ref,target:"next",headSha:sha,mergedSha:sha,start,baseSha:start,
        approvers:[12],pipeline:{id:1,sha,status:"success"}})),
      deletions:removals.map(iid => ({iid,mergedSha:removal,baseSha:second}))};
  }};
  const api = createPlanStage({root,provider});
  const delivery = "commit";
  const {id,path} = api.create({name:"Таймер",slug:"clock",issue:"TEST-1",target:"next",delivery});
  const template = readFileSync(join(root,path),"utf8");
  const draft = fill(template,{draft:true,delivery});
  put(path,draft);
  mkdirSync(join(root,"docs/feature-assets/clock/mr"),{recursive:true});
  put("docs/feature-assets/clock/mr/plan.md",api.mr(id,{type:"plan",dryRun:true}).description);
  const sha = save();
  const approved = text => text.replace("codex/plan-clock |","codex/plan-clock !1 "+sha+" |");
  put(path,approved(draft));
  save();
  put("client.js","export const start = 1;\n");
  const first = save();
  put("client.js","export const start = 1;\nexport const stop = 2;\n");
  const second = save();
  git("rm","old.js");
  const head = save();
  let removal = head;
  const text = approved(fill(template,{delivery,sha1:first,sha2:second}))
    .replace(/^- Контракт FR-01 .+$/m,"- Удаление FR-01 — [Удаление]("+remote+"/-/merge_requests/9)");
  put(path,text);
  put("test.log","Passed");
  const records = [first,second].map((input,i) => ({plan:id,stage:"ST-0"+(i+1),check:"CHECK-0"+(i+1),
    revision:hash(text),source:"commit",input,author:"Test",limitations:[],result:"passed",log:"test.log",digest:hash("Passed")}));
  assert.equal((await api.verifyChange(id)).status,"BLOCKED");
  assert.equal((await api.acceptance(id,{records})).status,"READY");
  const report = await api.verifyChange(id,{records});
  assert.equal(report.delivery,"READY");
  assert.equal(report.status,"PASS",JSON.stringify(report.issues));
  removal = second;
  assert.notEqual((await api.verifyChange(id,{records})).status,"PASS");
});
