import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, mkdirSync, renameSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import { catalog, call, ready } from "../helpers/core-public.mjs";
import { withoutGlobalOpenSpec } from "../helpers/openspec.mjs";
import { bin, manifest, legacyProject, project } from "../helpers/packed.mjs";

test("Архив содержит руководство и все команды для работы с планом", () => {
  const { run } = project();
  const { help, version } = run(["--help"]);
  assert.equal(version, manifest.version);
  for (const op of "list create status next read write roadmap stage impact validate readiness mr diff review overlaps".split(
    " ",
  ))
    assert.match(help, new RegExp("planstage " + op + "\\b"));
  assert.ok(manifest.files.some((f) => f.path === "README.md"));
  assert.ok(!manifest.files.some((f) => /^(?:tests|src|examples|docs)\//.test(f.path)));
});

test("Изолированный Git-проект без package.json проходит путь от создания до закрытия", () => {
  const { cwd, git, run, create } = legacyProject();
  const preview = run([...create, "--dry-run"]);
  assert.deepEqual(run(["list"]).plans, []);
  const { id, revision, path } = run(create);
  assert.equal(preview.id, id);
  assert.equal(run(["list", "--search", "таймер"]).plans[0].id, id);
  assert.equal(run(["read", "timer", "goal"]).revision, revision);
  assert.equal(run(["next", id]).next, null);
  assert.ok(run(["validate", id, "--mode", "review"], 1).errors.length);
  const write = (section, value, stamp, code = 0, ...args) =>
    run(["write", id, section, "--file", "-", "--revision", stamp, ...args], code, value);
  const read = () => readFileSync(join(cwd, path), "utf8");
  const draft = read();
  write("goal", "Пример", revision, 0, "--dry-run");
  assert.equal(read(), draft);
  const goal = write("goal", "Остановить часы", revision);
  const actual = read();
  assert.match(write("goal", "Затереть", revision, 2).errors[0].message, /Редакция/);
  assert.equal(read(), actual);
  const stage = "| ST-01 | Пауза | Нет | 10 | 0 | 10 | - | Pending |";
  const check = "| CHECK-01 | Секунды не меняются | Pending |";
  let stamp = goal.revision;
  for (const [section, text] of Object.entries({
    scope: "Один раунд",
    architecture: "Монотонные часы",
    risks: "Повторная пауза",
    requirements: "| FR-01 | Остановка |",
    stages: stage,
    checks: check,
  }))
    stamp = write(section, text, stamp).revision;
  assert.equal(run(["next", id]).next, "ST-01");
  assert.equal(run(["status", id]).status, "active");
  assert.equal(run(["stage", id, "ST-01"]).id, "ST-01");
  assert.equal(run(["roadmap", id, "--stage", "ST-01"]).status, "Pending");
  assert.deepEqual(run(["validate", id, "--mode", "stage", "--stage", "ST-01"]).errors, []);
  assert.ok(run(["validate", id, "--mode", "final"], 1).errors.length);
  assert.deepEqual(run(["check", "--all"]).errors, []);
  const close = ["complete", id, "--reason", "Проверка пройдена", "--revision"];
  run([...close, stamp], 2);
  assert.ok(existsSync(join(cwd, path)));
  writeFileSync(join(cwd, "timer.txt"), "paused");
  git("add", "timer.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Pause timer");
  stamp = write(
    "stages",
    stage.replace("Pending", "Committed").replace(" - ", " " + git("rev-parse", "HEAD") + " "),
    stamp,
  ).revision;
  const open = run(["validate", id, "--mode", "final"], 1);
  assert.ok(open.pending.some((issue) => issue.entityId === "CHECK-01"));
  stamp = write("checks", "| CHECK-01 | Секунды не меняются |", stamp).revision;
  const legacy = run(["validate", id, "--mode", "final"], 1);
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.pending[0].entityId, "CHECK-01");
  run([...close, stamp], 2);
  stamp = write("checks", check.replace("Pending", "Passed"), stamp).revision;
  run(["verify", id, "--to", "verifying", "--reason", "Проверка", "--revision", stamp]);
  const current = run(["read", id, "checks"]).revision;
  assert.deepEqual(run(["validate", id, "--mode", "final"]).errors, []);
  const log = "Пауза проверена\n";
  const proof = {
    plan: id,
    revision: current,
    stage: "ST-01",
    check: "CHECK-01",
    source: "commit",
    input: git("rev-parse", "HEAD"),
    author: "Test",
    limitations: ["fixture"],
    result: "passed",
    log: "test.log",
    digest: createHash("sha256").update(log).digest("hex"),
  };
  writeFileSync(join(cwd, "proof.json"), JSON.stringify({ records: [proof] }));
  const delivery = ["delivery", id, "--file", "proof.json"];
  assert.equal(run(delivery, 1).status, "BLOCKED");
  writeFileSync(join(cwd, "test.log"), log);
  assert.equal(run(delivery).status, "READY");
  run([...close, current], 2);
  const accepted = [...close,current,"--file","proof.json"];
  const { previewDigest } = run([...accepted,"--dry-run"]);
  run(accepted, 2);
  run([...accepted,"--preview-digest","0".repeat(64)], 2);
  run([...accepted,"--reason","Другое","--preview-digest",previewDigest], 2);
  const result = run([...accepted,"--preview-digest",previewDigest]);
  const history = run(["receipt",id]);
  assert.equal(history.receipt.sourceRevision,current);
  assert.equal(history.receipt.resultRevision,result.revision);
  assert.equal(run(delivery, 1).status, "BLOCKED");
  assert.equal(run(["list", "--status", "completed"]).plans[0].id, id);
  assert.deepEqual(run(["doctor"]).errors, []);
  assert.ok(!existsSync(join(cwd, "package.json")));
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("Ошибочные аргументы и конфликт создания не меняют файлы", () => {
  const { run, create, cwd } = legacyProject("lightweight");
  for (const args of [
    [...create, "extra"],
    [...create, "--force"],
    ["stage", "timer"],
    ["write", "timer", "goal"],
  ])
    assert.ok(run(args, 2).errors.length);
  const plan = run(create);
  const path = join(cwd, plan.path);
  const before = readFileSync(path);
  assert.match(run(create, 2).errors[0].message, /Уже существует/);
  assert.deepEqual(readFileSync(path), before);
});

test("Профиль enterprise сохраняет 24 раздела и диагностику черновика", () => {
  const { run, create } = legacyProject("enterprise");
  const { id, revision } = run(create);
  assert.equal(run(["read", id, "24", "--links"]).revision, revision);
  assert.equal(run(["next", id]).revision, revision);
  assert.ok(run(["validate", id, "--mode", "draft"]).pending.length);
  assert.ok(run(["validate", id, "--mode", "review"], 1).errors.length);
  assert.equal(run(["status", id]).id, id);
  assert.deepEqual(run(["impact", id]).mapping, []);
});

test("Правка последнего раздела сохраняет историю переходов и защищает старый журнал", () => {
  const { run, create, cwd } = legacyProject("lightweight");
  const { id, revision, path } = run(create);
  run(["block", id, "--reason", "Ожидаем ответ", "--revision", revision]);
  const current = run(["read", id, "checks"]).revision;
  run(["resume", id, "--reason", "Получен ответ", "--revision", current]);
  const file = join(cwd, path);
  const write = (code) =>
    run(
      ["write", id, "checks", "--file", "-", "--revision", run(["read", id, "checks"]).revision],
      code,
      "| CHECK-01 | Пауза | Passed |",
    );
  write(0);
  const text = readFileSync(file, "utf8");
  assert.match(text, /active → blocked — Ожидаем ответ/);
  assert.match(text, /blocked → active — Получен ответ/);
  const old = text.replace(/^## PlanStage .*$/m, "");
  assert.notEqual(old, text);
  writeFileSync(file, old);
  assert.match(write(2).errors[0].message, /истори/);
  assert.equal(readFileSync(file, "utf8"), old);
});

function proofProject(provider) {
  const { run, create, git, cwd } = legacyProject("lightweight", provider);
  const { id, path } = run(create);
  const file = join(cwd, path);
  const projectUrl = "https://git.example.test/team/project";
  git("remote", "add", "origin", projectUrl);
  const request = {
    number: 7,
    target: "main",
    base: "a".repeat(40),
    head: "b".repeat(40),
    merged: "c".repeat(40),
  };
  const draft = readFileSync(file, "utf8");
  const save = (status) => {
    const cells = provider === "manual" ? "-" : "!7";
    const sections = [
      "Цель",
      "Раунд",
      "| ST-01 | Пауза | Нет | 1 | 0 | 1 | " + cells + " | " + status + " |",
      "| CHECK-01 | Таймер | Passed |",
    ];
    writeFileSync(
      file,
      draft.replace(/^## .*$/gm, (h) => h + "\n\n" + sections.shift()),
    );
    return run(["read", id, "goal"]).revision;
  };
  writeFileSync(join(cwd, "log.txt"), "OK");
  const record = (revision) => ({
    plan: id,
    revision,
    stage: "ST-01",
    check: "CHECK-01",
    source: provider,
    input: provider === "manual" ? revision : request.merged,
    name: "Пауза",
    reason: "Секунды не меняются",
    log: "log.txt",
    digest: createHash("sha256").update("OK").digest("hex"),
    result: "passed",
    author: "Test",
    limitations: [],
  });
  return { run, id, cwd, request, projectUrl, save, record };
}

test("Ручная приёмка отдельно от слияния", () => {
  const { run, id, cwd, save, record } = proofProject("manual");
  for (const status of ["Committed","Merged"]) {
    save(status);
    run(["validate", id, "--mode", "final"], 1);
  }
  const revision = save("Accepted");
  writeFileSync(join(cwd, "proof.json"), JSON.stringify({ records: [record(revision)] }));
  const proof = run(["delivery", id, "--file", "proof.json"]);
  assert.equal(proof.progress.manual, 1);
  assert.equal(proof.progress.merged, 0);
  assert.deepEqual(run(["validate", id, "--mode", "final"]).errors, []);
  const close = ["complete",id,"--reason","Принято","--revision",revision,"--file","proof.json"];
  const { previewDigest } = run([...close,"--dry-run"]);
  run([...close,"--preview-digest",previewDigest]);
  assert.equal(run(["receipt",id]).receipt.checks[0].source,"manual");
});

test("Переносимый GitLab требует совпадения MR, проекта, цели и двух ответов провайдера", () => {
  const { id, cwd, save, record, projectUrl, request } = proofProject("gitlab");
  const records = [record(save("Merged"))];
  const check = (mr, project = projectUrl, drift = false) => {
    const input = JSON.stringify({ id, records, project, drift, mergeRequests: { "ST-01": mr } });
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      import { createPlanStage } from "planstage";
      const { id, records, project, drift, mergeRequests } = JSON.parse(process.argv[1]);
      let calls = 0;
      const provider = { type: "gitlab", project, async inspect(request, verify) {
        if (!verify) throw Error();
        ++calls;
        return { ...request, projectId: 1, title: "Test", start: request.base,
          source: "feature", approver: 1, run: drift ? calls : 1 };
      }};
      const api = createPlanStage({ root: process.cwd(), provider });
      const report = await api.delivery(id, { records, mergeRequests });
      console.log(JSON.stringify([report.status, calls]));
    `,
          input,
        ],
        { cwd, encoding: "utf8" },
      ),
    );
  };
  assert.deepEqual(check(request), ["READY", 2]);
  assert.deepEqual(check(request, projectUrl, true), ["UNKNOWN", 2]);
  assert.deepEqual(check(request, projectUrl + "2"), ["BLOCKED", 0]);
  for (const mismatch of [{ number: 8 }, { target: "other" }, { merged: request.head }])
    assert.deepEqual(check({ ...request, ...mismatch }), ["BLOCKED", 0]);
});

test("Public package exposes the CLI, API and templates under one name", () => {
  assert.equal(manifest.name, "planstage");
  const { cwd, run } = legacyProject();
  assert.ok(existsSync(join(cwd, ".planstage/config.yaml")));
  assert.ok(!existsSync(join(cwd, ".planflow")));
  assert.equal(run(["schema", "create", "local-test"]).path, ".planstage/schemas/local-test/schema.yaml");
  run(["agent", "install", "--agents", "codex"]);
  assert.ok(existsSync(join(cwd, ".agents/skills/planstage-plan/SKILL.md")));
  const result = execFileSync(process.execPath, ["--input-type=module", "-e",
    'import {createPlanStage} from "planstage"; console.log(createPlanStage({root:process.cwd()}).profile.id)'],
    { cwd, encoding: "utf8" });
  assert.equal(result.trim(), "standard");
});

test("Existing PlanFlow projects keep their directory and reject ambiguous configuration", () => {
  const { cwd, run, create } = legacyProject();
  const { id } = run(create);
  const old = join(cwd, ".planflow"), current = join(cwd, ".planstage");
  renameSync(current, old);
  const file = join(old, "manifest.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...meta, version: "0.1.0-alpha.24" }));
  const preview = run(["update", "--dry-run"]);
  run(["update", "--revision", preview.revision]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, manifest.version);
  assert.equal(run(["list"]).plans[0].id, id);
  assert.equal(run(["schema", "create", "extra"]).path, ".planflow/schemas/extra/schema.yaml");
  assert.ok(!existsSync(current));
  mkdirSync(current);
  assert.match(run(["config"], 2).errors[0].message, /\.planflow/);
});

test("Установленный CLI перепроверяет MR через явно переданный проект, включая context", () => {
  const { id, cwd, run, save, record, projectUrl, request } = proofProject("gitlab");
  save("Merged");
  const file=join(cwd,run(["list"]).plans[0].path);
  writeFileSync(file,readFileSync(file,"utf8")
    .replace("| Merged |","| Merged |\n| ST-02 | B | ST-01 | 1 | 0 | 1 | - | Pending |")
    .replace("| Таймер | Passed |","| ST-01 | Passed |"));
  const proof={records:[record(run(["read",id,"goal"]).revision)],mergeRequests:{"ST-01":request}};
  writeFileSync(join(cwd,"proof.json"),JSON.stringify(proof));
  const args=["--file","proof.json","--project",projectUrl];
  const response={
    "":{id:1,web_url:projectUrl},
    "/merge_requests/7":{iid:7,project_id:1,source_project_id:1,target_project_id:1,
      web_url:projectUrl+"/-/merge_requests/7",target_branch:"main",source_branch:"feature",
      title:"Example",sha:request.head,diff_refs:{head_sha:request.head,start_sha:request.base,base_sha:request.base},
      state:"merged",draft:false,has_conflicts:false,squash_commit_sha:null,merge_commit_sha:request.merged,
      head_pipeline:{id:5,sha:request.head,status:"success"}},
    "/repository/merge_base":{id:request.merged},
    "/merge_requests/7/approvals":{iid:7,project_id:1,approved:true,approved_by:[{user:{id:2}}]},
    "/pipelines/5":{id:5,project_id:1,source:"merge_request_event",ref:"refs/merge-requests/7/head",sha:request.head,status:"success"},
    "/repository/branches/main":{name:"main",commit:{id:request.base}},
  };
  writeFileSync(join(cwd,"glab"),'#!/usr/bin/env node\n'+
    'const key=process.argv.at(-1).split("?")[0].slice("projects/team%2Fproject".length);\n'+
    'console.log(JSON.stringify('+JSON.stringify(response)+'[key]));\n',{mode:0o755});
  const invoke=(...params)=>JSON.parse(execFileSync(process.execPath,[bin,...params,...args,"--json"],
    {cwd,encoding:"utf8",env:{PATH:cwd+delimiter+process.env.PATH,HOME:cwd,GIT_CONFIG_NOSYSTEM:"1"}}));
  assert.equal(run(["next",id,"--verified","--file","proof.json"],2).status,"UNKNOWN");
  const choice=invoke("next",id,"--verified");
  assert.equal(choice.next,"ST-02");
  const context=invoke("context",id,choice.next,"--revision",choice.revision,"--eligibility-digest",choice.eligibilityDigest);
  assert.equal(context.status,"READY");
});

test("Установленный архив ведёт четыре плана Enterprise через один API до протокола",async()=>{
  const {demonstrate}=await import("../../examples/delivery/enterprise.mjs");
  const {installed}=await import("../helpers/scenario.mjs");
  const {cwd:root,git}=legacyProject("enterprise");
  const completed=await demonstrate({root,git,library:await installed()});
  assert.equal(completed.length,4);
});

test("Установленный архив 0.16.0-alpha.5 содержит автономный конструктор и обе точки входа",()=>{
  assert.equal(manifest.version,"0.16.0-alpha.5");
  for(const path of ["skills/verify-change/SKILL.md","dist/application/verify-change.js","dist/application/verify-change.d.ts","ui/index.html","ui/app.js","ui/workspace.js","dist/application/workspace.mjs","dist/application/commit-series.js","dist/application/commit-series.d.ts","ui/style.css","dist/cli/ui.mjs","dist/cli/stages.mjs","dist/application/builder.mjs"])
    assert.ok(manifest.files.some(f=>f.path===path),path);
  const {run}=legacyProject("lightweight","local");
  assert.ok(run(["catalog"]).schemas.includes("lightweight"));
  assert.match(run(["--help"]).help,/planstage ui/);
});

test("Архив содержит интерфейс, модули и декларации Codex", () => {
  assert.ok(manifest.files.some(f => f.path === "ui/codex.js"), "ui/codex.js");
  const files = new Set(manifest.files.map(f => f.path));
  for (const file of ["ui/planning.js","skills/planning/SKILL.md"]) assert.ok(files.has(file),file);
  for (const stem of [
    "application/planning", "application/planning-input", "application/planning-access",
    "application/planning-write", "application/planning-candidate", "application/planning-recovery",
    "storage/planning-journal", "cli/planning",
    "application/codex", "application/codex-access", "application/codex-observe",
    "providers/codex-desktop", "providers/codex-rpc", "storage/codex-links", "cli/codex",
  ]) {
    for (const ext of ["mjs", "d.mts"]) assert.ok(files.has("dist/" + stem + "." + ext), stem + "." + ext);
  }
  for (const stem of ["codex-types","planning-types","draft-results"])
    for (const ext of ["js", "d.ts"]) assert.ok(files.has("dist/application/" + stem + "." + ext),stem);
});

test("Установленный обычный UI работает без адаптера Codex", async t => {
  const { cwd } = project();
  const adapter = join(bin, "../../dist/providers/codex-desktop.mjs");
  renameSync(adapter, adapter + ".off");
  t.after(() => renameSync(adapter + ".off", adapter));
  const child = spawn(process.execPath, [bin, "ui"], {
    cwd, env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" }, timeout: 15000,
  });
  t.after(() => child.kill());
  const exit = once(child, "exit");
  const line = await Promise.race([once(child.stdout, "data").then(([s]) => String(s)), exit.then(() => "")]);
  const { origin, hash } = new URL(line.match(/http:\/\/\S+/)[0]);
  const post = (action, data, token) => fetch(origin + "/api/" + action, {
    method: "POST", headers: { origin, "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify(data),
  });
  const session = await (await post("session", { key: hash.slice(1) })).json();
  assert.ok(session.token);
  assert.equal(session.codex, undefined);
  const script=await fetch(origin+"/planning.js");
  assert.equal(script.status,200);
  assert.match(script.headers.get("content-type"),/^text\/javascript/);
  assert.equal(await script.text(),readFileSync(join(bin,"../../ui/planning.js"),"utf8"));
  assert.equal((await post("overview", {}, session.token)).status, 200);
  const actors = async () => (await post("actorOptions", {}, session.token)).json();
  const selected = await actors();
  assert.match(selected.actor,/^wt-[0-9a-f]{24}$/);
  assert.deepEqual(selected, { mode: "connected", actors: [], actor: selected.actor, source:"worktree" });
  assert.equal((await post("selectActor", { actor: "alice" }, session.token)).status, 200);
  assert.equal((await actors()).actor, "alice");
  assert.equal((await post("codexCapabilities", {}, session.token)).status, 404);
  child.kill("SIGINT");
  assert.equal((await exit)[0], 0);
});

test("Локальный Core без резервов и глобального OpenSpec сохраняет поколение и единственный архив",async t=>{
  const {root,api,id,request,unit,path,original,put,open}=await catalog(t);
  withoutGlobalOpenSpec(t);
  const attached=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:attached.stamp});
  const started=await call(api,{id,action:"begin",unit,expected:active.stamp});
  put("src/a","catalog");
  const done=await call(api,{id,action:"finish",unit,expected:started.stamp});
  const outcomeFacts={result:createHash("sha256").update(readFileSync(join(root,"src/a"))).digest("hex")};
  const client=open({outcomeFacts,publication:{authorize:(_,route)=>route.mode==="local",assess:()=>outcomeFacts}});
  const accepted=await call(client,{id,action:"accept",expected:done.stamp});
  const closed=await call(client,{id,action:"complete",expected:accepted.stamp});
  const receipt=ready(await open().read({action:"receipt",id}));
  assert.equal(receipt.generation,attached.generation);
  assert.deepEqual(receipt.receipt,closed.receipt);
  assert.ok(!existsSync(join(root,path)));
  const archive=join(root,"openspec/changes/archive");
  const names=readdirSync(archive);
  assert.equal(names.length,1);
  assert.equal(readFileSync(join(archive,names[0],"tasks.md"),"utf8"),
    original.replace("[ ] 1.1 ","[x] 1.1 T-01 "));
  assert.ok(!existsSync(join(root,"openspec/specs")));
});
