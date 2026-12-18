import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreDecision, createGitlabProvider, gitlabDelivery as delivery } from "planstage";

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
  const corrected = "stage content";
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

test("После squash CI исходной ветки не заменяет проверку нового SHA в Core", async t => {
  const {api,request,head} = fixture(t);
  const proof = await delivery.reviewedMerge(api,request);
  assert.equal(proof.input,request.merged);
  assert.equal(proof.reviewer,6);
  assert.equal(proof.approval,11);
  assert.deepEqual(proof.jobs,[{name:"test",id:10,revision:head,passed:true}]);
  const part = {id:"stage",provider:"mr",targets:["epic"],basis:"basis",units:["S"],results:["T"],
    now:"2026-01-02T00:00:00Z",heads:{epic:proof.input},rule:{provider:"gitlab",jobs:["test"]}};
  const row = {kind:"delivery",part:part.id,target:proof.target,basis:part.basis,units:part.units,results:part.results,
    source:"gitlab",server:api.project,author:"5",id:"mr-2",authorVerified:true,authorized:true,revoked:false,
    complete:true,observedAt:"2026-01-01T00:00:00Z",input:proof.head,output:proof.input,integrated:true,
    reachable:true,preserved:true,method:"squash",contentVerified:true,jobsComplete:true,jobs:proof.jobs};
  const result = coreDecision.verifyParts([part],[row]);
  assert.equal(result.status,"BLOCKED");
  assert.equal(coreDecision.verifyParts([part],[{...row,jobs:[{name:"test",revision:proof.input,passed:true}]}]).status,"READY");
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
