import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreDecision, snapshotDigest, createGitlabProvider, gitlabDelivery as delivery } from "planstage";

function fixture(t, respond) {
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
    return respond?.(new URL(url), data) ?? Response.json(data);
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

test("Переименование и внешняя ссылка не создают и не отменяют голос", async t => {
  const {api,request,notes,date} = fixture(t);
  const title = '<p>changed title from <code class="idiff">docs: <span class="idiff left right deletion">old</span></code>' +
    ' to <code class="idiff">docs: <span class="idiff left right addition">new</span></code></p>';
  const mention = "mentioned in merge request example-sdk!166";
  const vote = notes[0];
  const event = body => ({...vote, id:12, created_at:date(2), body});
  for (const body of [title,mention]) {
    notes.splice(0,notes.length,event(body),vote);
    assert.equal((await delivery.reviewedMerge(api,request)).approval,vote.id);
    notes.unshift({...vote,id:13,created_at:date(3),body:"unapproved this merge request"});
    await assert.rejects(delivery.reviewedMerge(api,request),/Нет независимого/);
    notes.splice(0,notes.length,event(body));
    await assert.rejects(delivery.reviewedMerge(api,request),/Нет независимого/);
  }
  for (const body of [title.replace("title","target branch"),title+" added 1 commit",mention+" added 1 commit",
      title.replace("new","<b>new</b>"),"mentioned in merge request example-sdk!"]) {
    notes.splice(0,notes.length,event(body),vote);
    await assert.rejects(delivery.reviewedMerge(api,request),/неизменность/);
  }
});

test("Разрешение конфликта привязано к родителям, файлу и проверенному содержимому", async t => {
  const {api,epic,git,commit,request} = fixture(t);
  git("switch","-q","main");
  epic.targetHead = commit("a","new plan");
  git("switch","-q","epic");
  assert.throws(()=>git("merge","--no-edit","main"));
  epic.head = commit("a","approved resolution");
  const rule = {parent:request.merged,incoming:epic.targetHead,path:"a",blob:git("rev-parse","HEAD:a")};
  await assert.rejects(delivery.verifyEpic(api,epic));
  const verify = (...resolutions) => delivery.verifyEpic(api,{...epic,resolutions});
  assert.equal((await verify(rule))[0].input,request.merged);
  for (const change of [{parent:epic.base},{incoming:epic.base},{path:"b"},{blob:git("rev-parse","main:a")}])
    await assert.rejects(verify({...rule,...change}));
  await assert.rejects(verify(rule,rule));
  writeFileSync(join(epic.root,"code"),"unexpected");
  git("add","code");
  git("commit","--amend","--no-edit","-q");
  epic.head = git("rev-parse","HEAD");
  await assert.rejects(verify(rule));
});

test("Новая редакция следующего этапа сохраняет историю только неизменного этапа", async t => {
  const {api,epic,git,commit,request} = fixture(t);
  git("switch","-q","main");
  epic.targetHead = commit("plan","new second stage");
  git("switch","-q","epic");
  git("merge","-q","--no-edit","main");
  epic.head = git("rev-parse","HEAD");
  const first = {plan:"P",stage:"ST-01",definition:snapshotDigest({goal:"publish",checks:["unit"]}),
    result:snapshotDigest(git("show",request.merged+":a"))};
  const verify = current => delivery.verifyEpic(api,{...epic,stageAt:(sha,iid)=>{
    assert.equal(iid,request.iid);
    assert.ok([request.merged,epic.head].includes(sha));
    return sha===request.merged ? first : current;
  }});
  const [proof] = await verify({...first,result:snapshotDigest(git("show",epic.head+":a"))});
  assert.equal(proof.input,request.merged);
  assert.equal(proof.approval,11);
  for (const change of [{plan:"Q"},{stage:"ST-02"},{definition:"c".repeat(64)},{result:"d".repeat(64)},
      {result:undefined}]) await assert.rejects(verify({...first,...change}),/этапа/);
  await assert.rejects(verify(undefined),/этапа/);
});

test("Замена задания при чтении событий не меняет свидетельство fast-forward", async t => {
  const {api,request,mr} = fixture(t);
  mr.squash_commit_sha = null;
  request.merged = mr.sha;
  const get = api.get;
  api.get = async (path,query) => {
    if (path.endsWith("/notes")) request.jobs[0] = "deploy";
    return get(path,query);
  };
  const proof = await delivery.reviewedMerge(api,request);
  assert.deepEqual(proof.jobs,[{name:"test",id:10,revision:mr.sha,passed:true}]);
  await assert.rejects(delivery.reviewedMerge(api,request),/Нет обязательных заданий/);
});

test("Удаление отсутствующего задания после начала проверки не снимает требование", async t => {
  const {api,request} = fixture(t);
  request.jobs.push("deploy");
  const pending = delivery.reviewedMerge(api,request);
  request.jobs.pop();
  await assert.rejects(pending,error => {
    assert.equal(error.constructor.name,"Blocked");
    assert.match(error.message,/Нет обязательных заданий/);
    return true;
  });
});

test("Эпик проверяет параметры всех этапов до первого запроса", async t => {
  const {api,epic,request} = fixture(t);
  epic.stages.unshift({...request,iid:1,jobs:["test","test"]});
  api.get = async () => assert.fail("Преждевременный запрос");
  await assert.rejects(delivery.verifyEpic(api,epic),/параметры MR/);
});

test("Эпик сохраняет параметры и задания ещё не прочитанного этапа", async t => {
  const {api,epic,request,mr,jobs} = fixture(t);
  const earlier = {...request,iid:1,jobs:["test","deploy"]};
  epic.stages.unshift(earlier);
  const run = {...mr.head_pipeline,ref:"refs/merge-requests/1/head"};
  const get = api.get;
  let first = false;
  api.get = async (path,query) => {
    if (path === "/merge_requests/1") {
      first = true;
      return {...mr,iid:1,web_url:api.project+"/-/merge_requests/1",head_pipeline:run};
    }
    if (first && path.endsWith("/jobs")) return [{...jobs[0],pipeline:run}];
    return get(path,query);
  };
  const pending = delivery.verifyEpic(api,epic);
  earlier.source = "other";
  earlier.jobs.pop();
  await assert.rejects(pending,/Нет обязательных заданий/);
});

test("Обновление ответа MR не переносит свидетельство CI на SHA после squash", async t => {
  const {api,request,mr,head,base} = fixture(t);
  const get = api.get;
  let response;
  api.get = async (path,query) => {
    if (path === "/merge_requests/2") return response = await get(path,query);
    if (path.endsWith("/jobs")) response.head_pipeline.sha = request.merged;
    if (path.endsWith("/notes")) {
      response.sha = request.merged;
      response.diff_refs.start_sha = head;
      response.head_pipeline.id = 42;
    }
    return get(path,query);
  };
  const proof = await delivery.reviewedMerge(api,request);
  assert.deepEqual(proof.jobs,[{name:"test",id:10,revision:head,passed:true}]);
  assert.equal(proof.head,head);
  assert.equal(proof.start,base);
  assert.equal(proof.pipeline,mr.head_pipeline.id);
});

for (const stream of ["jobs","notes"]) {
  test("Короткая страница с продолжением истории " + stream, async t => {
    let scenario;
    const pages = [];
    const {api,request} = fixture(t,(url,data)=>{
      if (!url.pathname.endsWith("/"+stream)) return;
      const page = Number(url.searchParams.get("page"));
      pages.push(page);
      const headers = {"X-Next-Page":String(page+1)};
      if (page === 1) return Response.json(data,{headers});
      if (scenario === "repeat") return Response.json(data);
      const row = {...data[0],id:100+page,name:"extra",system:false};
      if (scenario === "limit") return Response.json([row],{headers});
      return Response.json([stream === "jobs" ? {...row,name:"test",status:"failed"} :
        {...row,system:true,body:"added 1 commit"}]);
    });
    const verify = () => delivery.reviewedMerge(api,request);
    await assert.rejects(verify,stream === "jobs" ? /задание CI/ : /неизменность/);
    assert.deepEqual(pages,[1,2]);
    scenario = "repeat";
    await assert.rejects(verify,/Неоднозначная история/);
    scenario = "limit";
    pages.length = 0;
    await assert.rejects(verify,/получена не полностью/);
    assert.deepEqual(pages,Array.from({length:100},(_,i)=>i+1));
  });
}

test("Не переходим по Link и не пропускаем страницы GitLab",async t=>{
  let headers;
  const {api,request} = fixture(t,(url,data)=>{
    if (url.pathname.endsWith("/jobs")) return Response.json(data,{headers});
  });
  for (headers of [{Link:'<https://other.invalid/>; rel="next"'},{"X-Next-Page":"3"},{"X-Total-Pages":"2"}])
    await assert.rejects(delivery.reviewedMerge(api,request),/GitLab API/);
});

test("glab передаёт продолжение в заголовках и сохраняет формат get",async t=>{
  const {api,request,jobs,mr,notes} = fixture(t);
  const proof = JSON.parse(execFileSync(process.execPath,["--input-type=module","-e",`
    import child from "node:child_process";
    import {syncBuiltinESMExports} from "node:module";
    import {promisify} from "node:util";
    const [project,request,jobs,mr,notes] = JSON.parse(process.argv[1]);
    child.execFile = ()=>{throw Error()};
    child.execFile[promisify.custom] = async (file,args)=>{
      if (file !== "glab") throw Error();
      const url = new URL(args.at(-1),"https://example.test");
      if (url.pathname.endsWith("/merge_requests/2")) return {stdout:JSON.stringify(mr)};
      if (!args.includes("--include")) throw Error();
      const first = url.pathname.endsWith("/jobs") && url.searchParams.get("page")==="1";
      const rows = first ? [{id:15,name:"extra"}] : url.pathname.endsWith("/jobs") ? jobs : notes;
      return {stdout:"HTTP/2.0 200 OK\\r\\nX-Next-Page: "+(first ? "2" : "")+"\\r\\n\\r\\n"+JSON.stringify(rows)};
    };
    syncBuiltinESMExports();
    const {createGitlabProvider,gitlabDelivery} = await import("planstage");
    console.log(JSON.stringify(await gitlabDelivery.reviewedMerge(createGitlabProvider({project}),request)));
  `,JSON.stringify([api.project,request,jobs,mr,notes])],{encoding:"utf8"}));
  assert.equal(proof.jobs[0].id,jobs[0].id);
});

for (const stream of ["jobs","notes"]) {
  for (const header of ["X-Page","X-Total"]) {
    test(header + " противоречит ответу " + stream,async t=>{
      const {api,request} = fixture(t,(url,data)=>{
        if (url.pathname.endsWith("/"+stream)) return Response.json(data,{headers:{[header]:"2"}});
      });
      await assert.rejects(delivery.reviewedMerge(api,request),/GitLab/);
    });
  }

  test("X-Total исчерпан до обещанного продолжения " + stream,async t=>{
    const {api,request} = fixture(t,(url,data)=>{
      if (!url.pathname.endsWith("/"+stream)) return;
      if (url.searchParams.get("page") === "1")
        return Response.json(data,{headers:{"X-Total":"1","X-Next-Page":"2"}});
      return Response.json([]);
    });
    await assert.rejects(delivery.reviewedMerge(api,request),/GitLab/);
  });

  test("X-Total сохраняется между страницами " + stream,async t=>{
    let first = "3", second;
    const {api,request} = fixture(t,(url,data)=>{
      if (!url.pathname.endsWith("/"+stream)) return;
      if (url.searchParams.get("page") === "1")
        return Response.json(data,{headers:{"X-Page":"1","X-Total":first,"X-Next-Page":"2"}});
      const headers = {"X-Page":"2"};
      if (second !== undefined) headers["X-Total"] = second;
      return Response.json([{...data[0],id:99,name:"extra",system:false}],{headers});
    });
    const verify = () => delivery.reviewedMerge(api,request);
    await assert.rejects(verify,/GitLab/);
    second = "2";
    await assert.rejects(verify,/GitLab/);
    first = "0";
    await assert.rejects(verify,/GitLab/);
    first = "2";
    await verify();
  });

  test("Не теряем ранее объявленное число страниц " + stream,async t=>{
    const {api,request} = fixture(t,(url,data)=>{
      if (!url.pathname.endsWith("/"+stream)) return;
      if (url.searchParams.get("page") === "1")
        return Response.json(data,{headers:{"X-Total-Pages":"3","X-Next-Page":"2"}});
      return Response.json([]);
    });
    await assert.rejects(delivery.reviewedMerge(api,request),/получена не полностью/);
  });

  test("HTTP 206 не подтверждает историю " + stream,async t=>{
    const {api,request} = fixture(t,(url,data)=>{
      if (url.pathname.endsWith("/"+stream)) return Response.json(data,{status:206});
    });
    await assert.rejects(delivery.reviewedMerge(api,request),/GitLab API/);
  });
}

test("CI, голос и слияние требуют существующего календарного дня и часового пояса", async t => {
  const {api,request,mr,notes} = fixture(t);
  const review = (start, vote, end) => {
    mr.head_pipeline.created_at = start;
    notes[0].created_at = vote;
    mr.merged_at = end;
    return delivery.reviewedMerge(api,request);
  };
  const start = "2025-03-02T00:00:00Z", vote = "2025-03-02T00:00:01Z", end = "2025-03-02T00:00:05Z";
  await assert.rejects(review(start,"2025-02-30T00:00:01Z",end), /история событий/);
  await assert.rejects(review("2025-02-29T04:00:00+04:00",vote,end), /успешного CI/);
  await assert.rejects(review(start,vote,"2025-02-30T00:00:05Z"), /успешного CI/);
  await assert.rejects(review(start,"2025-03-02T00:00:01",end), /история событий/);
  await assert.rejects(review(start,"2025-03-02T00:00:01+24:00",end), /история событий/);
  const proof = await review("2024-02-29T23:59:59.999Z","2024-02-29T19:00:00-05:00","2024-03-01T03:00:01+03:00");
  assert.equal(proof.approval,11);
});

test("GitLab CE: ответы не задают порядок голосов и не меняют принадлежность MR", async t => {
  const {api,request,notes,date}=fixture(t);
  const comment={...notes[0],id:15,system:false,created_at:date(2)};
  notes.push(comment);
  assert.equal((await delivery.reviewedMerge(api,request)).reviewer,6);
  comment.system=true;
  await assert.rejects(delivery.reviewedMerge(api,request));
  comment.system=false;
  comment.noteable_id=77;
  await assert.rejects(delivery.reviewedMerge(api,request));
});

test("Служебное изменение требует точного родителя, файла и содержимого", async t => {
  const {api,epic,git,commit}=fixture(t);
  const parent=epic.head;
  epic.head=commit("plan.md","ready");
  const rule={parent,commit:epic.head,path:"plan.md",blob:git("rev-parse","HEAD:plan.md")};
  const run=(...records)=>delivery.verifyEpic(api,{...epic,records});
  assert.equal((await run(rule)).length,1);
  await assert.rejects(run(rule,rule));
  await assert.rejects(run({...rule,blob:git("rev-parse","HEAD:a")}));
  await assert.rejects(run({...rule,parent:epic.base}));
  writeFileSync(join(epic.root,"a"),"unexpected");
  git("commit","-qam","extra","--amend");
  epic.head=git("rev-parse","HEAD");
  await assert.rejects(run({...rule,commit:epic.head}));
});

test("Два конфликта требуют точного набора решений независимо от порядка", async t => {
  const {api,epic,git,commit}=fixture(t);
  const parent=commit("plan.md","done");
  const record={parent:epic.head,commit:parent,path:"plan.md",blob:git("rev-parse","HEAD:plan.md")};
  git("switch","-q","main");
  commit("plan.md","new");
  epic.targetHead=commit("a","base update");
  git("switch","-q","epic");
  assert.throws(()=>git("merge","--no-edit","main"));
  writeFileSync(join(epic.root,"plan.md"),"both");
  git("add","plan.md");
  epic.head=commit("a","resolved");
  const rules=["plan.md","a"].map(path=>({path,parent,incoming:epic.targetHead,blob:git("rev-parse","HEAD:"+path)}));
  const run=(...resolutions)=>delivery.verifyEpic(api,{...epic,records:[record],resolutions});
  assert.equal((await run(...rules)).length,1);
  await assert.rejects(run(rules[0]));
  await assert.rejects(run(rules[0],rules[0]));
  await assert.rejects(run(...rules,{...rules[0],path:"other"}));
});

test("Токен задания проверяет только объявленный MR без approvals и versions", async t=>{
  const {api,request,base,head,notes}=fixture(t);
  const calls=[];
  const get=delivery.jobReader({project:api.project,async get(path,query) {
    calls.push(path);
    if(path==="/repository/branches") {
      assert.equal(query.regex,"^release\\.1$");
      return [{name:"release.1",commit:{id:base},protected:true}];
    }
    if(path.endsWith("approvals")) throw Error("Нет доступа");
    return api.get(path,query);
  }},{root:request.root,projectId:1,merges:[request]});
  assert.equal((await get("/repository/branches/release.1")).protected,true);
  assert.deepEqual(await get("/repository/merge_base",{"refs[]":[base,head]}),{id:base});
  assert.equal((await get("/merge_requests/2/approvals")).sha,head);
  assert.ok(!calls.some(path=>/approvals|versions/.test(path)));
  await assert.rejects(get("/merge_requests/3/approvals"),/Нет доступа/);
  notes.length=0;
  await assert.rejects(get("/merge_requests/2/approvals"));
});

test("Отдельное ревью подтверждает только указанную редакцию после слияния",async t=>{
  const {api,request,mr,notes,jobs,date,commit,git}=fixture(t);
  notes.length=0;
  const path="review.json", start=request.merged;
  const marker=JSON.stringify({projectId:1,iid:2,head:mr.sha,merged:start})+"\n";
  const head=commit(path,marker);
  const run={...mr.head_pipeline,id:7,ref:"refs/merge-requests/4/head",sha:head,created_at:date(6)};
  const second={...mr,id:40,iid:4,web_url:api.project+"/-/merge_requests/4",source_branch:"review",
    author:{id:9},sha:head,merged_at:date(9),head_pipeline:run,squash_commit_sha:null,
    diff_refs:{head_sha:head,start_sha:start}};
  const vote={id:77,noteable_type:"MergeRequest",noteable_id:40,noteable_iid:4,project_id:1,
    created_at:date(7),system:true,imported:false,body:"approved this merge request",author:{id:8}};
  const events=[vote];
  const reader={project:api.project,async get(endpoint,query) {
    if(endpoint==="/merge_requests/4") return second;
    if(endpoint==="/merge_requests/4/notes") return events;
    if(endpoint==="/pipelines/7/jobs") return [{...jobs[0],id:99,pipeline:run,commit:{id:run.sha}}];
    return api.get(endpoint,query);
  }};
  const repeatReview={iid:4,source:"review",target:"epic",path,merged:head,jobs:["test"]};
  const verify=()=>delivery.reviewedMerge(reader,{...request,repeatReview});
  await assert.rejects(delivery.reviewedMerge(reader,request));
  const proof=await verify();
  assert.equal(proof.reviewMR,4);
  assert.equal(proof.input,start);
  assert.equal(proof.approval,77);
  for(const id of [5,9]) {
    vote.author.id=id;
    await assert.rejects(verify());
  }
  vote.author.id=8;
  events.unshift({...vote,id:78,created_at:date(8),body:"unapproved this merge request"});
  await assert.rejects(verify());
  events.shift();
  const wrong=commit(path,marker.replace('"iid":2','"iid":3'));
  second.sha=run.sha=second.diff_refs.head_sha=repeatReview.merged=wrong;
  await assert.rejects(verify());
  assert.equal(git("rev-parse","HEAD"),wrong);
});

test("GitLab CE дополняет пару идентификаторов только для действующего голоса",async t=>{
  const {api,notes,date}=fixture(t);
  const path="/merge_requests/2/approvals";
  const data={approved:true,approved_by:[{user:{id:6},approved_at:date(1)}]};
  const reader=delivery.communityReader({project:api.project,async get(p,q) {
    return p===path ? data : api.get(p,q);
  }},1);
  assert.deepEqual(await reader(path),{...data,iid:2,project_id:1});
  notes.unshift({...notes[0],id:33,created_at:date(3),body:"unapproved this merge request"});
  await assert.rejects(reader(path));
  notes.shift();
  notes[0].noteable_iid=3;
  await assert.rejects(reader(path));
});
