import assert from "node:assert/strict";
import { test } from "node:test";
import * as pkg from "../../dist/index.js";
import { fixture } from "./accept-fixture.mjs";

test("Отметки Committed и Passed не позволяют закрыть план с фиктивным SHA", async t => {
  const { api, id, body, path, put, record, stage, options } = fixture(t);
  const input = "f".repeat(40);
  put(path, body.replace(record.input,input));
  const { revision } = api.locate(id);
  const evidence = { records:[{ ...record, revision, input }] };
  const final = api.validate(id,{ mode:"final" });
  assert.deepEqual([final.errors, final.pending],[[],[]]);
  assert.equal((await api.delivery(id,evidence)).status,"BLOCKED");
  assert.throws(() => api.transition(id,"complete",{ ...options, revision }), /complete/);
  const refused = await api.complete(id, { ...options, revision, evidence });
  assert.equal(refused.status,"BLOCKED");
  assert.ok(!refused.previewDigest);
  for (const text of [body.replace(stage,""), body.replace(stage, stage + "\n" + stage.replace("01","02"))]) {
    put(path,text);
    assert.equal((await api.acceptance(id,evidence)).status,"BLOCKED");
  }
});

test("Компоненты доказательства обязательны, чтение не изменяет дерево", async t => {
  const { api, id, git, record, evidence } = fixture(t,"manual");
  const before = git("status","--short");
  const ok = await api.acceptance(id,"proof.json");
  assert.equal(ok.status,"READY");
  assert.deepEqual([ok.progress.manual,ok.progress.merged],[1,0]);
  assert.doesNotMatch(JSON.stringify(ok), /LOG_SECRET|test\.log/);
  assert.deepEqual(ok.requiredChecks,["CHECK-01"]);
  assert.deepEqual(ok.openChecks,[]);
  for (const patch of [{ result:"failed" },{ result:"revoked" },{ plan:"other" },{ revision:"other" },
    {digest:"bad"},{author:""},{name:""},{reason:""},{limitations:undefined}]) {
    const bad = await api.acceptance(id,{ records:[{ ...record,...patch }] });
    assert.equal(bad.status,"BLOCKED");
    assert.deepEqual(bad.openChecks,["CHECK-01"]);
  }
  assert.equal((await api.acceptance(id,{ records:[record,record] })).status,"BLOCKED");
  assert.equal((await api.acceptance(id,evidence)).inputDigest,ok.inputDigest);
  assert.equal(git("status","--short"),before);
});

for (const type of ["gitlab","github"]) test(type + " сверяет проект и учитывает замену CI",async t => {
  const { api, root, id, provider, evidence } = fixture(t,type);
  const first = await api.acceptance(id,evidence);
  assert.equal(first.status,"READY");
  provider.run++;
  const second = await api.acceptance(id,evidence);
  assert.equal(second.status,"READY");
  assert.notEqual(first.inputDigest,second.inputDigest);
  provider.project += "2";
  assert.equal((await api.acceptance(id,evidence)).status,"BLOCKED");
  assert.equal((await pkg.createPlanStage({ root }).acceptance(id,evidence)).status,"UNKNOWN");
});

test("Порядок ключей не меняет SHA-256, порядок массива меняет", () => {
  assert.equal(pkg.snapshotDigest({z:1,a:[{"2":1,"10":2}]}),pkg.revision('{"a":[{"10":2,"2":1}],"z":1}'));
  assert.notEqual(pkg.snapshotDigest([1,2]),pkg.snapshotDigest([2,1]));
});

test("delivery сохраняет чтение в detached HEAD и ошибку отсутствующего proof", async t => {
  const { api,id,git } = fixture(t);
  await assert.rejects(api.delivery(id,"missing-proof.json"));
  git("switch","--detach","-q");
  assert.equal((await api.delivery(id,"proof.json")).status,"READY");
});

test("Встроенный capture Enterprise возвращает проект, согласование плана и CI обоих MR", async () => {
  const project = "https://git.example.test/team/project";
  const targetSha = "f".repeat(40);
  const refs = ["plan","ST-01"].map((stage,i) => ({
    stage, iid:i + 1, source:"codex/" + stage, sha:String(i + 1).repeat(40)
  }));
  let approved = true;
  const provider = pkg.createGitlabProvider({ project, async get(path,query) {
    if (!path) return { id:7, web_url:project };
    if (path === "/repository/branches/main") return { name:"main", commit:{ id:targetSha } };
    if (path === "/repository/merge_base") return { id:query["refs[]"][0] };
    if (path.endsWith("/raw")) return "# Plan";
    if (path.endsWith("/approvals")) return { project_id:7, iid:1, approved, approved_by:[{ user:{ id:12 } }] };
    const number = Number(path.split("/").at(-1));
    const { iid,sha,source } = refs[number - 1];
    if (path.startsWith("/pipelines/")) return { id:iid, sha, project_id:7, status:"success" };
    return { iid,sha,source_branch:source,target_branch:"main",has_conflicts:false,project_id:7,
      source_project_id:7,target_project_id:7,web_url:project+"/-/merge_requests/"+iid,state:"merged",
      diff_refs:{base_sha:targetSha,head_sha:sha},merge_commit_sha:null,squash_commit_sha:null,
      head_pipeline:{ id:iid,sha,status:"success" } };
  }});
  const args = { target:"main",refs,planPath:"active/test.md",removals:[] };
  const capture = await provider.capture(args);
  assert.equal(capture.projectId,7);
  assert.equal(capture.targetSha,targetSha);
  assert.deepEqual(capture.sources[0].approvers,[12]);
  assert.deepEqual(capture.sources.map(s=>s.pipeline.id),[1,2]);
  approved = false;
  await assert.rejects(provider.capture(args),/отозвано/);
});

test("Порядок полей доказательства и секреты вне контракта не определяют приёмку", async t => {
  const { api,id,record } = fixture(t);
  const one = await api.acceptance(id,{ records:[record] });
  const reordered = Object.fromEntries(Object.entries(record).reverse());
  assert.equal((await api.acceptance(id,{ records:[reordered] })).inputDigest,one.inputDigest);
  assert.equal((await api.acceptance(id,{ records:[reordered],token:"secret" })).inputDigest,one.inputDigest);
});

test("Провайдер может вернуть те же факты с другим порядком ключей",async t => {
  const { api,id,provider,evidence } = fixture(t,"github");
  const inspect = provider.inspect.bind(provider);
  let first = true;
  provider.inspect = async request => {
    const response = await inspect(request);
    first = !first;
    return first ? Object.fromEntries(Object.entries(response).reverse()) : response;
  };
  assert.equal((await api.acceptance(id,evidence)).status,"READY");
});

test("Отказ по документу не теряет UNKNOWN обязательного внешнего условия",async t => {
  const { id,root,body,path,put,evidence } = fixture(t,"gitlab");
  const text = body.replace("Passed","Pending");
  put(path,text);
  evidence.records[0].revision = pkg.revision(text);
  const api = pkg.createPlanStage({ root });
  const result = await api.acceptance(id,evidence);
  assert.equal(result.status,"BLOCKED");
  assert.ok(result.reasons.includes("INVALID_STATUS"));
  assert.ok(result.reasons.includes("DELIVERY_UNKNOWN"));
  assert.deepEqual(result.openChecks,["CHECK-01"]);
});

test("Снимок допуска устаревает при изменении плана после подтверждения поставки",async t => {
  const { root,api,id,path,put,body,evidence } = fixture(t);
  const { deliverySnapshot } = await import("../../dist/application/evidence.js");
  const config = pkg.resolveConfig(root);
  const storage = { root, format:config, policy:()=>config, portable:{ profile:api.profile, parse:api.parse } };
  const snapshot = await deliverySnapshot(storage,config,undefined,api.locate(id),evidence);
  put(path,body+"\n");
  assert.throws(snapshot.guard);
});

test("Успешные этапы на разных снимках цели или проекта не образуют общую приёмку",async t=>{
  const {api,id,stage,body,put,path,evidence,record,provider}=fixture(t,"github");
  const second=stage.replace("ST-01","ST-02").replace("#7","#8");
  const text=body.replace(stage,stage+"\n"+second).replace("| CHECK-01 | test | Passed |",
    "| CHECK-01 | ST-01 | Passed |\n| CHECK-02 | ST-02 | Passed |");
  put(path,text);
  const revision=pkg.revision(text);
  evidence.records=[{...record,revision},{...record,revision,stage:"ST-02",check:"CHECK-02"}];
  const request={...evidence.pullRequests["ST-01"],number:8};
  evidence.pullRequests["ST-02"]=request;
  assert.equal((await api.acceptance(id,evidence)).status,"READY");
  request.base="e".repeat(40);
  assert.notEqual((await api.acceptance(id,evidence)).status,"READY");
  request.base=evidence.pullRequests["ST-01"].base;
  const inspect=provider.inspect.bind(provider);
  provider.inspect=async req=>({...await inspect(req),projectId:req.number});
  assert.notEqual((await api.acceptance(id,evidence)).status,"READY");
});

test("Приёмка различает ошибки отдельных CHECK одного этапа", async t => {
  const { api, id, put, path, body, record } = fixture(t);
  const text = body.replace("test | Passed |", "test | Passed |\n| CHECK-02 | next | Passed |");
  put(path, text);
  const first = { ...record, revision:pkg.revision(text) };
  const second = { ...first, check:"CHECK-02" };
  for (const [extra,code] of [
    [[], "MISSING_EVIDENCE"],
    [[{ ...second, result:"revoked" }], "REVOKED_EVIDENCE"],
    [[{ ...second, digest:"0".repeat(64) }], "LOG_DIGEST_MISMATCH"],
    [[second,second], "DUPLICATE_EVIDENCE"],
  ]) {
    const report = await api.acceptance(id, { records:[first,...extra] });
    assert.equal(report.status, "BLOCKED");
    assert.deepEqual(report.openChecks, ["CHECK-02"]);
    assert.deepEqual(report.checkIssues, [{ stage:"ST-01", check:"CHECK-02", code }]);
    assert.doesNotMatch(JSON.stringify(report), /test\.log|LOG_SECRET/);
  }
  const both = await api.acceptance(id, { records:[{ ...second, result:"failed" }] });
  assert.deepEqual(both.checkIssues.map(i => i.code), ["MISSING_EVIDENCE","FAILED_EVIDENCE"]);
});

for (const [type,delivery] of Object.entries({local:"commit", manual:"manual", github:"pr", gitlab:"mr"})) {
  test("Стратегия прямой поставки и статус этапа для " + type, async t => {
    const {api,id,body,path,put,evidence,options} = fixture(t,type);
    const strategy = {delivery,target:"main"};
    const report = await api.acceptance(id,evidence);
    assert.deepEqual(report.strategy,strategy);
    assert.equal(report.status,"READY");
    const preview = await api.complete(id,options);
    assert.deepEqual(preview.acceptance.strategy,strategy);
    const text = body.replace(/\| (Committed|Accepted|Merged) \|/, delivery === "manual" ? "| Merged |" : "| Accepted |");
    put(path,text);
    const revision = pkg.revision(text);
    Object.assign(evidence.records[0], {revision,...(delivery === "manual" && {input:revision})});
    assert.equal((await api.delivery(id,evidence)).status,"BLOCKED");
    assert.equal((await api.acceptance(id,evidence)).status,"BLOCKED");
    assert.ok(api.validate(id,{mode:"final"}).errors.length);
    put(path,body);
    await api.complete(id,{...options,dryRun:false,previewDigest:preview.previewDigest});
    assert.deepEqual(api.receipt(id).receipt.strategy,strategy);
  });
}

test("Неполная история не подтверждает прямой коммит", async t => {
  const {api,id,put,record,evidence} = fixture(t);
  put(".git/shallow", record.input + "\n");
  assert.equal((await api.delivery(id,evidence)).status,"UNKNOWN");
});
