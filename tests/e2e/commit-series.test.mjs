import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { bin, legacyProject } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";

const url = "https://gitlab.example.test/group/repo";

async function seriesProject() {
  const { cwd:root, git, run } = legacyProject("enterprise");
  const { createPlanStage, createGitlabProvider, revision, snapshotDigest } = await installed();
  const get = path => readFileSync(join(root,path),"utf8");
  const put = (path,text) => {
    mkdirSync(dirname(join(root,path)),{recursive:true});
    writeFileSync(join(root,path),text);
  };
  const save = title => {
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm",title);
    git("update-ref","refs/remotes/origin/next","HEAD");
    return git("rev-parse","HEAD");
  };
  git("remote","add","origin",url);
  git("switch","-qc","next");
  const config = ".planstage/config.yaml";
  put(config,get(config).replace("analyzer: typescript","analyzer: git"));
  const start = save("Project");
  const state = { approved:true, pipeline:"success", change:()=>{} };
  const provider = createGitlabProvider({ project:url, async get(path,query) {
    if (!path) return { id:7, web_url:url };
    if (path === "/repository/branches/next") return { name:"next", commit:{ id:state.target ?? git("rev-parse","next") } };
    if (path.endsWith("/raw")) return git("show",query.ref+":"+decodeURIComponent(path.split("/")[3]))+"\n";
    if (path === "/repository/merge_base") return { id:git("merge-base",...query["refs[]"]) };
    const iid = 1, project_id = 7;
    if (path.endsWith("/approvals")) return { iid,project_id,approved:state.approved,
      approved_by:[{ user:{id:12}, approved_at:"2026-12-13T10:01:00Z" }] };
    if (path.endsWith("/versions")) return [{ id:iid, head_commit_sha:sha,
      base_commit_sha:start, start_commit_sha:start, created_at:"2026-12-13T10:00:00Z" }];
    if (path === "/pipelines/1") return { id:iid,sha,project_id,source:"merge_request_event",
      ref:"refs/merge-requests/1/head", status:state.pipeline };
    if (path !== "/merge_requests/1") throw Error("Нет MR этапа");
    return { iid,project_id,web_url:url+"/-/merge_requests/1",source_project_id:7,target_project_id:7,
      state:"merged",sha,source_branch:"codex/plan-clock",target_branch:"next",author:{id:5},has_conflicts:false,
      merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:sha,start_sha:start,base_sha:start},
      head_pipeline:{id:iid,sha,status:state.pipeline} };
  }});
  const verifySeries = async request => {
    state.request = structuredClone(request);
    const approval = {
      version:"1", approved:true, protected:true, requestDigest:snapshotDigest(request),
      ci:{ project:url,target:"next",sha:head,passed:true,required:["unit","lint"],passedJobs:["unit","lint"] },
      review:{ base,head,reviewer:"Reviewer",independent:true,approved:true,open:0 },
      results:links.map(({stage,check,testedSha})=>({ stage,check,testedSha,required:["timer"],passed:["timer"],valid:true }))
    };
    state.change(approval);
    return approval;
  };
  const hooks = { verifySeries, closure:()=>state.closure };
  const cli = async args => {
    const { runCLI } = await import(bin);
    const cwd = process.cwd(), original = console.log, code = process.exitCode;
    let output;
    try {
      process.chdir(root);
      console.log = text=>{ output = text; };
      await runCLI([...args,"--json"],{provider,verifySeries});
      assert.equal(process.exitCode,0,output);
      return JSON.parse(output);
    } finally {
      console.log = original;
      process.exitCode = code;
      process.chdir(cwd);
    }
  };
  const api = createPlanStage({ root,provider,hooks });
  const {id,path} = api.create({ name:"Таймер",slug:"clock",issue:"DEMO-1",target:"next",delivery:"mr" });
  const template = get(path);
  put(path,fill(template,{draft:true}).trimEnd()+"\n");
  const description = api.mr(id,{type:"plan",dryRun:true});
  assert.equal(description.errors,undefined,JSON.stringify(description.errors));
  put("docs/feature-assets/clock/mr/plan.md",description.description);
  const sha = save("Plan MR");
  const approved = text => text.replace("codex/plan-clock |","codex/plan-clock !1 "+sha+" |");
  put(path,approved(get(path)));
  const base = save("Record plan approval");
  put("client.js","export const start = 1;\n");
  const first = save("Start");
  put("client.js",get("client.js")+"export const stop = 2;\n");
  const second = save("Stop");
  put("test.js","import './client.js';\n");
  const head = save("Check both commands");
  const body = approved(fill(template,{sha1:first,sha2:head}))
    .replace(/Merged\. MR ![23]\. SHA [a-f0-9]{40}\. CI успешно\./g,"Pending. Прямые коммиты.")
    .replace(/![23] \| Merged/g,"Нет | Pending").replace(/![23] \|/g,"Нет |").trimEnd()+"\n";
  put(path,body);
  const links = [
    {stage:"ST-01",check:"CHECK-01",commits:[first],testedSha:first},
    {stage:"ST-01",check:"CHECK-01",commits:[head],testedSha:head},
    {stage:"ST-02",check:"CHECK-02",commits:[second,head],testedSha:head}
  ];
  const series = {version:1,decision:"exception-1",base,head,commits:[first,second,head],links};
  const records = links.map(({stage,check,testedSha:input},i)=>{
    const log = "result-"+i+".log";
    put(log,[stage,check,input,"timer OK"].join(" "));
    return { plan:id,stage,check,revision:revision(body),source:"commit",input,author:"Tester",limitations:[],
      result:"passed",scenario:"timer",actual:"timer OK",complete:true,log,digest:revision(get(log)) };
  });
  const evidence = { series,records };
  put("proof.json",JSON.stringify(evidence));
  save("Record final assessment");
  const options = {reason:"Пройдено [CI]("+url+")",revision:revision(body),evidence:"proof.json",dryRun:true};
  const snapshot = () => [get(path),git("status","--short","--","docs"),git("diff","--","docs"),git("ls-files","--stage")];
  return {api,id,path,body,evidence,options,state,get,put,run,cli,root,snapshot,snapshotDigest,git};
}

test("Серия из установленного архива сохраняет стратегию и учитывает каждый этап и CHECK один раз",async()=>{
  const {api,id,evidence,options,state,snapshot,snapshotDigest,run,cli} = await seriesProject();
  const before = snapshot();
  const report = await api.acceptance(id,evidence);
  assert.equal(report.status,"READY",JSON.stringify(report));
  assert.equal(report.strategy.delivery,"mr");
  const [first,second,head] = evidence.series.commits;
  assert.deepEqual(report.series,{decision:evidence.series.decision,commits:{"ST-01":[first,head],"ST-02":[second,head]}});
  assert.deepEqual(await cli(["acceptance",id,"--file",options.evidence]),report);
  assert.deepEqual(report.progress,{total:2,completed:2,committed:2,merged:0,manual:0,unconfirmed:0});
  assert.deepEqual(report.requiredChecks,["CHECK-01","CHECK-02"]);
  assert.deepEqual(report.openChecks,[]);
  assert.equal(state.request.mapDigest,snapshotDigest(evidence.series.links));
  assert.equal(state.request.files,2);
  assert.deepEqual(state.request.commits,evidence.series.commits);
  assert.equal(state.request.revision,options.revision);
  const preview = await api.complete(id,options);
  assert.equal(preview.status,"READY",JSON.stringify(preview.acceptance));
  assert.equal(preview.acceptance.inputDigest,report.inputDigest);
  const close = ["complete",id,"--file",options.evidence,"--reason",options.reason,"--revision",options.revision];
  assert.deepEqual(await cli([...close,"--dry-run"]),preview);
  assert.equal((await api.complete(id,options)).previewDigest,preview.previewDigest);
  assert.deepEqual(snapshot(),before);
  const closed = await cli([...close,"--preview-digest",preview.previewDigest]);
  assert.equal(closed.status,"READY");
  assert.equal(api.locate(id).status,"completed");
  const receipt = api.receipt(id).receipt;
  assert.equal(receipt.sourceRevision,options.revision);
  assert.equal(receipt.previewDigest,preview.previewDigest);
  assert.deepEqual(run(["receipt",id]).receipt,receipt);
  assert.doesNotMatch(api.locate(id).text,/\bMerged\b|![23]\b/);
  const mr = {type:"plan",dryRun:true};
  assert.ok(api.mr(id,mr).errors.length);
  assert.ok(api.validate(id,{mode:"final"}).errors.length);
  state.closure = preview.previewDigest;
  const final = api.validate(id,{mode:"final"});
  assert.deepEqual([...final.errors,...final.pending],[]);
  const approved = api.mr(id,mr);
  assert.equal(approved.errors,undefined,JSON.stringify(approved.errors));
});

test("Серия не открывает readiness, обычный final или закрытие без доверенного решения",async()=>{
  const {api,id,evidence,options,snapshot,run,state} = await seriesProject();
  const before = snapshot();
  const final = api.validate(id,{mode:"final"});
  assert.deepEqual(final.errors.map(e=>e.id),["ST-01","ST-02"]);
  assert.notEqual((await api.readiness(id,{stage:"ST-02",evidence})).readiness,"READY");
  assert.notEqual((await api.delivery(id,evidence)).status,"READY");
  assert.notEqual((await api.acceptance(id,{records:evidence.records})).status,"READY");
  assert.equal(state.request,undefined);
  const cli = run(["acceptance",id,"--file","proof.json"],2);
  assert.equal(cli.status,"UNKNOWN",JSON.stringify(cli));
  const preview = run(["complete",id,"--file","proof.json","--dry-run","--reason",options.reason,
    "--revision",options.revision],2);
  assert.deepEqual(preview.acceptance,cli);
  assert.deepEqual(snapshot(),before);
});

test("Подмена списка, карты и результатов не даёт разрешения на запись",async t=>{
  const {api,id,evidence,options,snapshot,put,get,root} = await seriesProject();
  const [first,second,head] = evidence.series.commits;
  for (const [label,reason,edit] of [
    ["версия",/версию/,e=>e.series.version=2],
    ["неизвестное поле",/версию/,e=>e.series.approved=true],
    ["смешанный пакет",/без MR этапов/,e=>e.mergeRequests={"ST-01":{number:2}}],
    ["короткий SHA",/полные SHA/,e=>e.series.commits[0]=first.slice(0,8)],
    ["другая база",/цепочка родителей/,e=>e.series.base="f".repeat(40)],
    ["порядок",/цепочка родителей/,e=>e.series.commits=[second,first,head]],
    ["пропущен CHECK",/отсутствуют ST-02 CHECK-02/,e=>e.series.links.pop()],
    ["дублирование",/повторная связь/,e=>e.series.links.push(e.series.links[0])],
    ["чужая пара",/Лишняя/,e=>e.series.links[0].check="CHECK-02"],
    ["ранний снимок",/не покрывает/,e=>e.series.links[0].commits=[first,head]],
    ["коммит вне карты",/отсутствует /,e=>e.series.links[2].commits=[head]],
    ["нет результата общего SHA",/Нет успешного результата/,e=>e.records.pop()],
    ["чужая редакция",/поля результата/,e=>e.records[0].revision="f".repeat(64)],
    ["частичное покрытие",/Неполный/,e=>e.records[0].complete=false],
    ["отзыв результата",/REVOKED_EVIDENCE/,e=>e.records[0].result="revoked"],
    ["подмена журнала",/LOG_DIGEST_MISMATCH/,e=>e.records[0].digest="0".repeat(64)]
  ]) await t.test(label,async()=>{
    const changed = structuredClone(evidence);
    edit(changed);
    const before = snapshot();
    const result = await api.complete(id,{...options,evidence:changed});
    assert.equal(result.status,"BLOCKED",JSON.stringify(result.acceptance));
    assert.match(result.acceptance.reasons.join(" "),reason);
    assert.deepEqual(result.files,[]);
    assert.deepEqual(snapshot(),before);
  });
  const log = evidence.records[0].log, text = get(log);
  unlinkSync(join(root,log));
  const missing = await api.complete(id,options);
  assert.equal(missing.status,"UNKNOWN",JSON.stringify(missing.acceptance));
  assert.ok(missing.acceptance.openChecks.includes("CHECK-01"));
  put(log,text);
});

test("Провайдер независимо проверяет MR плана, границы решения, ревью, задания и сценарии",async t=>{
  const {api,id,options,state,snapshot} = await seriesProject();
  for (const [label,reason,edit] of [
    ["отказ владельца",/Решение владельца/,a=>a.approved=false],
    ["незащищённая ветка",/Решение владельца/,a=>a.protected=false],
    ["чужая карта",/Решение владельца/,a=>a.requestDigest="0".repeat(64)],
    ["чужой CI",/задания CI/,a=>a.ci.project=url+"-external"],
    ["неполный CI",/задания CI/,a=>a.ci.passedJobs.pop()],
    ["CI другой вершины",/задания CI/,a=>a.ci.sha=a.review.base],
    ["саморевью",/ревью/,a=>a.review.independent=false],
    ["замечание",/ревью/,a=>a.review.open=1],
    ["пропущенный сценарий",/обязательные сценарии/,a=>a.results[0].required.push("retry")],
    ["отозванный протокол",/обязательные сценарии/,a=>a.results[0].valid=false]
  ]) await t.test(label,async()=>{
    const before = snapshot();
    state.change = edit;
    const result = await api.complete(id,options);
    assert.equal(result.status,"BLOCKED",JSON.stringify(result.acceptance));
    assert.match(result.acceptance.reasons.join(" "),reason);
    assert.deepEqual(snapshot(),before);
  });
  state.change = ()=>{ throw Error("offline"); };
  assert.equal((await api.complete(id,options)).status,"UNKNOWN");
  state.change = ()=>{};
  state.approved = false;
  assert.equal((await api.complete(id,options)).status,"BLOCKED");
  state.approved = true;
  state.pipeline = "failed";
  assert.equal((await api.complete(id,options)).status,"BLOCKED");
});

test("После просмотра сверяются редакция, цель, журнал и версия внешнего подтверждения",async()=>{
  const {api,id,path,body,evidence,options,state,snapshot,put,get,snapshotDigest} = await seriesProject();
  const preview = await api.complete(id,options);
  assert.equal(preview.status,"READY",JSON.stringify(preview.acceptance));
  const apply = {...options,dryRun:false,previewDigest:preview.previewDigest};
  const rejects = async()=>{
    const before = snapshot();
    await assert.rejects(api.complete(id,apply));
    assert.deepEqual(snapshot(),before);
  };
  const originalDigest = snapshotDigest(state.request);
  state.change = a=>a.requestDigest=originalDigest;
  const changed = structuredClone(evidence);
  changed.records[0].actual = "other run";
  const replay = await api.complete(id,{...options,evidence:changed});
  assert.equal(replay.status,"BLOCKED");
  assert.notEqual(snapshotDigest(state.request),originalDigest);
  assert.equal(state.request.recordsDigest,snapshotDigest(changed.records));
  state.change = a=>a.version="2";
  const next = await api.complete(id,options);
  assert.equal(next.status,"READY");
  assert.notEqual(next.acceptance.inputDigest,preview.acceptance.inputDigest);
  await rejects();
  state.change = a=>a.approved=false;
  await rejects();
  state.change = ()=>{};
  state.target = evidence.series.head;
  await rejects();
  delete state.target;
  const log = evidence.records[0].log, content = get(log);
  put(log,"changed");
  await rejects();
  put(log,content);
  put(path,body+"\n");
  await rejects();
});

test("Даже подтверждённая серия не заменяет проверку заключения и контракта",async()=>{
  const {api,id,path,body,evidence,options,put,snapshot} = await seriesProject();
  const { revision } = await installed();
  for (const text of [
    body.replace("final пройден.","final не пройден."),
    body.replace(/^- Контракт FR-01 — .*$/m,""),
    body.replace("Факт +1/−0 = 1.","Факт ожидается.")
  ]) {
    assert.notEqual(text,body);
    put(path,text);
    const before = snapshot();
    const changed = structuredClone(evidence);
    for (const row of changed.records) row.revision = revision(text);
    const result = await api.complete(id,{...options,revision:revision(text),evidence:changed});
    assert.equal(result.status,"BLOCKED",JSON.stringify(result.acceptance));
    assert.ok(result.acceptance.reasons.includes("FINAL_VALIDATION"));
    assert.deepEqual(snapshot(),before);
  }
});

test("Отзыв решения между двумя запросами одного просмотра останавливает закрытие",async()=>{
  const {api,id,state,options,snapshot} = await seriesProject();
  let requests = 0;
  state.change = approval=>{ approval.approved = ++requests === 1; };
  const before = snapshot();
  const result = await api.complete(id,options);
  assert.equal(requests,2);
  assert.equal(result.status,"BLOCKED",JSON.stringify(result.acceptance));
  assert.match(result.acceptance.reasons.join(" "),/решени|подтверждени/i);
  assert.equal(result.previewDigest,undefined);
  assert.deepEqual(result.files,[]);
  assert.deepEqual(snapshot(),before);
});

test("Изменение индекса после просмотра серии требует нового подтверждения",async()=>{
  const {api,id,options,git,put,snapshot} = await seriesProject();
  const preview = await api.complete(id,options);
  assert.equal(preview.status,"READY");
  put("other.txt","another task");
  git("add","other.txt");
  const staged = snapshot();
  const next = await api.complete(id,options);
  assert.equal(next.status,"READY");
  assert.notEqual(next.previewDigest,preview.previewDigest);
  await assert.rejects(api.complete(id,{...options,dryRun:false,previewDigest:preview.previewDigest}));
  assert.deepEqual(snapshot(),staged);
});
