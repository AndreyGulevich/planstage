import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitlabProvider, gitlabDelivery as delivery } from "planstage";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "delivery-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const git = (...args) => execFileSync("git", args, {cwd:root, encoding:"utf8"}).trim();
  git("init","-q","-b","main");
  git("config","user.name","Test");
  git("config","user.email","test@example.org");
  function commit(file, value) {
    writeFileSync(join(root,file), value);
    git("add",file);
    git("commit","-qm",value);
    return git("rev-parse","HEAD");
  }
  const base = commit("a","base");
  const project = "https://gitlab.example.org/group/demo";
  const corrected = '| Планирование | branch, [!1](' + project + '/-/merge_requests/1), SHA ' + base +
    ' |\n| ST-01 | Merged | ' + base + ' |';
  git("switch","-qc","stage");
  commit("a","first");
  const head = commit("a",corrected);
  git("switch","-qc","epic",base);
  const merged = commit("a",corrected);
  const request = {root, projectId:1, iid:2, source:"stage", target:"epic", merged, jobs:["test"]};
  const date = n => new Date(1700000000000 + n * 1000).toISOString();
  const run = {id:3, project_id:1, ref:"refs/merge-requests/2/head", sha:head,
    source:"merge_request_event", status:"success", created_at:date(0)};
  const mr = {id:20, iid:2, project_id:1, source_project_id:1, target_project_id:1,
    source_branch:"stage", target_branch:"epic", author:{id:5}, state:"merged", merged_at:date(5),
    web_url:project + "/-/merge_requests/2", sha:head, diff_refs:{head_sha:head,start_sha:base},
    merge_commit_sha:null, squash_commit_sha:merged, head_pipeline:run};
  const jobs = [{id:10, name:"test", status:"success", allow_failure:false, commit:{id:head}, pipeline:run}];
  const notes = [{id:11, project_id:1, noteable_type:"MergeRequest", noteable_id:20, noteable_iid:2,
    author:{id:6}, system:true, imported:false, created_at:date(1), body:"approved this merge request"}];
  const api = createGitlabProvider({project, jobToken:"fixture", fetch:async (url, opts) => {
    assert.equal(opts.headers["JOB-TOKEN"], "fixture");
    const path = new URL(url).pathname.split("group%2Fdemo")[1];
    const data = {"/merge_requests/2":mr,"/merge_requests/2/notes":notes,"/pipelines/3/jobs":jobs}[path];
    assert.ok(data, path);
    return Response.json(data);
  }});
  const epic = {root, projectId:1, branch:"epic", base, head:merged, targetHead:base, stages:[request]};
  return {api, request, notes, jobs, mr, date, git, commit, base, epic, head};
}

test("CI и системное одобрение подтверждают CHECK после squash без комментария", async t => {
  const {api,request,head} = fixture(t);
  const rows = await delivery.stageEvidence(api, {...request, plan:"P", stage:"ST-01",
    revision:"a".repeat(64), checks:["CHECK-1","CHECK-2"]});
  assert.equal(rows.length,2);
  assert.equal(rows[0].input,request.merged);
  assert.equal(JSON.parse(rows[0].text).head,head);
  assert.notEqual(rows[0].digest,rows[1].digest);
});

test("Не принимаем собственный, устаревший, отозванный или поддельный approve", async t => {
  const {api,request,notes,date} = fixture(t);
  const original = notes[0];
  for (const change of [{author:{id:5}}, {system:false}, {imported:true}, {created_at:date(0)},
    {noteable_id:7}, {created_at:date(6)}]) {
    notes[0] = {...original,...change};
    await assert.rejects(delivery.reviewedMerge(api,request));
  }
  for (const body of ["unapproved this merge request","added 1 commit","approved this merge request"]) {
    notes.splice(0,2,{...original,id:12,created_at:date(body.startsWith("approved")?1:2),body},original);
    await assert.rejects(delivery.reviewedMerge(api,request));
  }
});

test("Нужны все обязательные задания того же MR и неизменное дерево", async t => {
  const {api,request,jobs,mr,commit} = fixture(t);
  const original = jobs[0];
  for (const change of [{allow_failure:true}, {status:"failed"}, {name:"other"}, {pipeline:{id:8}}]) {
    jobs[0] = {...original,...change};
    await assert.rejects(delivery.reviewedMerge(api,request), /задани/);
  }
  jobs[0] = original;
  jobs.push({...original, id:13});
  await assert.rejects(delivery.reviewedMerge(api,request), /задание/);
  jobs.pop();
  mr.squash_commit_sha = request.merged = commit("a","extra");
  await assert.rejects(delivery.reviewedMerge(api,request), /дерево/);
});

test("Эпик принимает чистую синхронизацию с целью, отвергает посторонний коммит", async t => {
  const {api,epic,git,commit} = fixture(t);
  git("switch","-q","main");
  epic.targetHead = commit("b","sync");
  git("switch","-q","epic");
  git("merge","-q","--no-edit","main");
  epic.head = git("rev-parse","HEAD");
  assert.equal((await delivery.verifyEpic(api,epic))[0].mr,2);
  epic.head = commit("c","foreign");
  await assert.rejects(delivery.verifyEpic(api,epic), /Посторонний/);
});

test("После корректировки меняются только обе ссылки, история этапов сохраняется", async t => {
  const {api,request,base} = fixture(t);
  const ref = (n,sha) => '[!' + n + '](' + api.project + '/-/merge_requests/' + n + '), SHA ' + sha;
  const docs = s => ({plan:'| Планирование | branch, ' + s + ' |\n| ST-01 | Merged | ' + base + ' |',
    passport:'- MR плана — ' + s});
  const previous = {iid:1,merged:base};
  const original = {path:"a",...docs(ref(1,base))};
  await assert.rejects(delivery.updatePlanning(api,request,previous,{...original,plan:original.plan + "!"}), /корректировку/);
  assert.deepEqual(await delivery.updatePlanning(api,request,previous,original),docs(ref(2,request.merged)));
  await assert.rejects(delivery.updatePlanning(api,request,previous,{...original,passport:""}));
});
