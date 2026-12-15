import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scenario, installed, hash } from "../helpers/scenario.mjs";
import { legacyProject } from "../helpers/packed.mjs";

test("Локальная поставка исключает стороннюю ветку и изменённый журнал", async () => {
  const { root, run, git, id, file, data, save, prove, record } = await scenario(1,"lightweight");
  const original = readFileSync(file);
  const args = ["delivery", id, "--file", "proof.json"];
  assert.equal(run(args).status,"READY");
  git("switch","-qc","side");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Side","--allow-empty");
  const other = git("rev-parse","HEAD");
  git("switch","-q","main");
  data.stages = data.stages.replace(record.input, other);
  save();
  writeFileSync(join(root,"proof.json"), JSON.stringify({records:[{...prove(),input:other}]}));
  assert.equal(run(args,1).status,"BLOCKED");
  writeFileSync(file,original);
  prove();
  writeFileSync(join(root,record.log),"Changed");
  assert.equal(run(args,1).status,"BLOCKED");
  prove();
  assert.equal(run(args).status,"READY");
  assert.equal(git("diff","--cached","--name-only"),"");
});

for (const provider of ["github","gitlab"]) test("strict с " + provider + " требует доверенного провайдера", async () => {
  const {root, git, run, file, data, save, id, record, sha} = await scenario(1,"strict",provider);
  const project = "https://git.example.test/team/project";
  git("remote","add","origin",project);
  const github = provider === "github";
  data.stages = data.stages.replace(sha,github ? "#1" : "!1").replace("Committed","Merged");
  save();
  const request = {number:1, target:"main", base:sha, head:"b".repeat(40), merged:"c".repeat(40)};
  const proof = { records:[{...record,source:provider,revision:hash(readFileSync(file)),input:request.merged}],
    [github ? "pullRequests" : "mergeRequests"]: {"ST-01":request} };
  writeFileSync(join(root,"proof.json"),JSON.stringify(proof));
  assert.equal(run(["delivery",id,"--file","proof.json"],2).status,"UNKNOWN");
  const { createPlanStage } = await installed();
  const trusted = {type:provider,project,async inspect(req) {
    return {...req,projectId:1, title:"Test", source:"topic", start:req.base, approver:1,run:1};
  }};
  const api = createPlanStage({root,provider:trusted});
  assert.equal((await api.delivery(id,proof)).status,"READY");
  const wrong = createPlanStage({root,provider:{...trusted, project:project+"/wrong"}});
  assert.equal((await wrong.delivery(id,proof)).status,"BLOCKED");
});

test("standard/manual, несовместимая пара и коды CLI", async () => {
  const {run,create,cwd} = legacyProject("standard","manual");
  const {id,revision} = run(create);
  assert.equal(run(["read",id,"goal"]).revision,revision);
  assert.ok(run(["validate",id,"--mode","review"],1).errors.length);
  assert.ok(run(["write",id,"goal","--file","-","--revision","0".repeat(64)],2,"X").errors.length);
  const {createPlanStage} = await installed();
  assert.throws(() => createPlanStage({root:cwd,config:{schema:"enterprise",provider:{type:"github"}}}).validate(id));
  const {root,api,record} = await scenario(1,"lightweight");
  const mismatched = createPlanStage({root,config:{version:2,provider:{type:"gitlab"}}});
  assert.throws(()=>createPlanStage({root,config:{version:1}}),/version/);
  await assert.rejects(async()=>mismatched.delivery("timer",{records:[record]}),/стратег/);
  assert.equal((await api.delivery("timer",{records:[record]})).status,"READY");
});

test("17 обычных коммитов подтверждают этапы, но не слияния",async()=>{
  const {root,api,id,data,save,git,sha,prove,file}=await scenario(17);
  const commits=[sha];
  while(commits.length<17) {
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Step","--allow-empty");
    commits.push(git("rev-parse","HEAD"));
  }
  let index=1;
  data.stages=data.stages.replaceAll("- | Pending",()=>commits[index++]+" | Committed");
  data.checks=data.checks.replaceAll("Pending","Passed");
  save();
  const record=prove(), before=readFileSync(file);
  const records=commits.map((input,i)=>{
    const n=String(i+1).padStart(2,"0");
    return {...record,input,stage:"ST-"+n,check:"CHECK-"+n};
  });
  const result=await api.delivery(id,{records});
  assert.deepEqual(result.progress,{total:17,completed:17,committed:17,manual:0,merged:0,unconfirmed:0});
  const mr=(await installed()).createPlanStage({root,config:{version:2,provider:{type:"gitlab"},workflow:{delivery:"mr"}}});
  await assert.rejects(async()=>mr.delivery(id,{records}),/стратег/);
  records[0].result="revoked";
  assert.equal((await api.delivery(id,{records})).progress.completed,16);
  assert.deepEqual(readFileSync(file),before);
});

for (const service of ["github","gitlab"]) test("Проверка "+service+" с подставными ответами API",async()=>{
  const {createGithubProvider,createGitlabProvider,inspectChange}=await installed();
  const hub=service==="github";
  const project="https://"+service+".com/team/app";
  const repo={id:1,full_name:"team/app",html_url:project,web_url:project};
  const base="a".repeat(40),head="b".repeat(40),merged="c".repeat(40);
  const request={base,head,merged,target:"main",number:3};
  let mode, round;
  async function get(path) {
    if(!path) {
      if(mode==="limit") throw Error("429");
      round++;
      return repo;
    }
    const source=mode==="fork"?2:1, branch=mode==="target"?"other":"main";
    const run={id:mode==="retry"?round:1,status:"success",sha:head};
    const ancestor=mode==="absent"?head:merged;
    const link={number:3,head:{ref:"topic",repo:{...repo,id:source},sha:head},base:{ref:branch,repo,sha:base}};
    if(hub) {
      if(path==="/pulls/3") return {...link,html_url:project+"/pull/3",title:"Test",user:{id:5},
        merged:true,state:"closed",merge_commit_sha:mode==="squash"?head:merged};
      if(path.endsWith("/reviews")) return [{user:{id:4},id:12,state:mode==="revoked"?"DISMISSED":"APPROVED",commit_id:head}];
      if(path.endsWith("/check-runs")) return {total_count:1,check_runs:[{...run,app:{id:7},name:"CI",
        status:"completed",conclusion:"success",head_sha:head,pull_requests:[link]}]};
      if(path.startsWith("/compare/")) return {merge_base_commit:{sha:mode==="squash"?head:ancestor}};
      if(path==="/branches/main") return {name:"main",commit:{sha:base}};
    } else {
      if(path==="/merge_requests/3") return {iid:3,web_url:project+"/-/merge_requests/3",project_id:1,
        target_project_id:1,source_project_id:source,target_branch:branch,source_branch:"topic",sha:head,title:"Test",
        diff_refs:{head_sha:head,start_sha:base,base_sha:base},state:"merged",draft:false,has_conflicts:false,
        merge_commit_sha:merged,squash_commit_sha:mode==="squash"?head:null,head_pipeline:run};
      if(path==="/repository/merge_base") return {id:mode==="squash"?head:ancestor};
      if(path.endsWith("/approvals")) return {iid:3,project_id:1,sha:head,approved:mode!=="revoked",approved_by:[{user:{id:4}}]};
      if(path.startsWith("/pipelines/")) return {...run,project_id:1,source:"merge_request_event",ref:"refs/merge-requests/3/head"};
      if(path==="/repository/branches/main") return {name:"main",commit:{id:base}};
    }
    throw Error(path);
  }
  const provider=hub?createGithubProvider({project,get,reviewer:4,app:7,check:"CI"}):createGitlabProvider({project,get});
  for (const [scenario,expected] of Object.entries({merge:"READY",squash:"READY",target:"BLOCKED",retry:"BLOCKED",
    revoked:"BLOCKED",absent:"BLOCKED",fork:"UNKNOWN",limit:"UNKNOWN"})) {
    mode=scenario;
    round=0;
    const result=await inspectChange(provider,"ci",{...request,merged:mode==="squash"?head:merged});
    assert.equal(result.status,expected,mode);
    assert.equal(result.verified,expected==="READY");
  }
});

test("Коммит вместо MR этапа требует полный SHA и сохраняет согласование плана", async () => {
  const {cwd:root,run,create}=legacyProject("enterprise");
  const {id,path}=run(create);
  const api=await installed();
  const plan=readFileSync(join(root,path),"utf8").replace("delivery: mr","delivery: commit");
  const inspect=text=>api.inspectPlan({plan:text,mode:"stage",stageId:"ST-01"},{format:{version:2,schema:"enterprise"}});
  const result=inspect(plan);
  assert.equal(result.strategy.delivery,"commit");
  assert.ok(result.errors.some(e=>e.includes("MR и SHA слияния плана")));
  assert.throws(()=>inspect(plan.replace("target: next","target: HEAD")));
  const input={title:"Test",files:[{path:"file",added:1,deleted:0}],status:"Committed",mr:"abc",chains:[]};
  assert.throws(()=>api.edit({id,text:plan,slug:"timer"},"ST",undefined,input,undefined,true),/SHA/);
});
