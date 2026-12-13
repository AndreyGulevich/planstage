import { test } from "node:test";
import assert from "node:assert/strict";
import { epic } from "./epic-fixture.mjs";
import { createPlanStage, createGitlabProvider } from "../../dist/index.js";

function remote(t,delivery="commit") {
  const f=epic(t,"mr",delivery);
  const { root, head, evidence, id, provider:{project} }=f;
  const merged="e".repeat(40), base="a".repeat(40);
  evidence.epicRequest={number:42,head,base,target:"main",merged};
  const state={head,source:"epic/test",approved:true,run:101,ci:head,target:"main",status:"merged",projectId:1,sourceId:1,
    start:base,diffBase:base,branchReads:0};
  const get=async (path,query)=>{
    if(!path) return {id:1,web_url:project};
    if(path==="/repository/branches/main") return {name:"main",commit:{id:base}};
    if(path==="/repository/branches/epic%2Ftest") {
      state.branchReads++;
      return {name:"epic/test",commit:{id:state.head}};
    }
    if(path==="/repository/merge_base") return {id:query["refs[]"][0]};
    const n=Number(path.split("/")[2]);
    const iid=path.startsWith("/pipelines/")&&n===state.run ? 42 : n;
    if(path.endsWith("/approvals")) return {project_id:1,iid,approved:state.approved,approved_by:[{user:{id:2}}]};
    if(path.startsWith("/pipelines/")) return {project_id:1,id:n,sha:state.ci,status:"success",source:"merge_request_event",
      ref:"refs/merge-requests/"+iid+"/head"};
    const final=iid===42;
    return {iid,project_id:state.projectId,web_url:project+"/-/merge_requests/"+iid,target_project_id:1,source_project_id:state.sourceId,
      source_branch:final?state.source:"stage-1",target_branch:final?state.target:"epic/test",sha:head,
      diff_refs:{head_sha:head,start_sha:state.start,base_sha:state.diffBase},state:state.status,title:"Change",
      draft:false,has_conflicts:false,merge_commit_sha:null,squash_commit_sha:final?merged:null,
      head_pipeline:{id:final?state.run:iid,sha:head,status:"success"}};
  };
  const api=createPlanStage({root,provider:createGitlabProvider({project,get})});
  return {...f,state,api,check:()=>api.acceptance(id,evidence)};
}

for(const delivery of ["commit","mr"]) test("Итоговый squash в GitLab после "+delivery,async t=>{
  const {api,git,check,record,evidence,id,head,state}=remote(t,delivery);
  if(delivery==="mr") git("branch","-D","epic/test");
  const report=await check();
  assert.equal(report.status,"READY",JSON.stringify(report));
  assert.equal(report.epic.head,head);
  assert.equal(report.progress.completed,1);
  const options={reason:"OK",revision:record.revision,evidence};
  const {previewDigest}=await api.complete(id,{...options,dryRun:true});
  assert.ok(previewDigest);
  state.run++;
  await assert.rejects(api.complete(id,{...options,previewDigest,dryRun:false}));
  state.run--;
  await api.complete(id,{...options,previewDigest,dryRun:false});
  assert.ok(api.receipt(id).receipt.facts.some(f=>f.role==="epic" && f.number===42 &&
    f.start===state.start && f.diffBase===state.diffBase));
});

for (const key of ["start","diffBase"]) test("Замена "+key+" итогового MR требует повторного просмотра", async t=>{
  const {api,id,state,evidence,record}=remote(t);
  const options={reason:"OK",revision:record.revision,evidence};
  const {previewDigest}=await api.complete(id,{...options,dryRun:true});
  assert.ok(previewDigest);
  state[key]="b".repeat(40);
  await assert.rejects(api.complete(id,{...options,dryRun:false,previewDigest}),/previewDigest/);
  assert.equal(api.status(id).status,"active");
});

test("Неполное свидетельство итогового MR блокирует приёмку до обращения к GitLab",async t=>{
  const {check,state,evidence}=remote(t);
  const request=evidence.epicRequest;
  for (const patch of [{number:undefined},{base:undefined},{number:0},{merged:"bad"},{head:undefined},{target:undefined}]) {
    evidence.epicRequest={...request,...patch};
    assert.equal((await check()).epic.status,"BLOCKED");
  }
  assert.equal(state.branchReads,0);
});

for (const mode of ["mr","none"]) test("Смена запуска CI между чтениями MR даёт UNKNOWN, финал "+mode,async t=>{
  const {head,provider,check,evidence}=epic(t,mode,mode==="mr"?"commit":"mr");
  provider.branchHead=async()=>head;
  if(mode==="mr") evidence.epicRequest={number:42,head,base:"a".repeat(40),target:"main",merged:"b".repeat(40)};
  const inspect=provider.inspect.bind(provider);
  provider.inspect=async req=>({...await inspect(req),source:"epic/test",run:provider.run++});
  assert.equal((await check()).status,"UNKNOWN");
});

test("Коммиты в эпик не заменяют подтверждение его MR",async t=>{
  const {check,api,state,root,evidence,id}=remote(t);
  assert.equal((await api.delivery(id,evidence)).status,"READY");
  for(const [key,value] of Object.entries({approved:false,source:"epic/wrong",head:"b".repeat(40),
      ci:"b".repeat(40),target:"elsewhere",status:"opened",projectId:2,sourceId:2})) {
    const saved=state[key];
    state[key]=value;
    assert.equal((await check()).status,"BLOCKED",key);
    state[key]=saved;
  }
  state.head=undefined;
  assert.equal((await check()).status,"UNKNOWN");
  assert.equal((await createPlanStage({root}).acceptance(id,evidence)).status,"UNKNOWN");
  delete evidence.epicRequest;
  assert.equal((await check()).status,"BLOCKED");
});

test("Итоговый MR не даёт приёмку после параллельной правки документа",async t=>{
  const {check,state,head,put,text,path}=remote(t);
  Object.defineProperty(state,"head",{get(){ put(path,text+"\nИзменение\n"); return head; }});
  await assert.rejects(check(),/измени/);
});
