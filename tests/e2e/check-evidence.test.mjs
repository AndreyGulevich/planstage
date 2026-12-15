import {test} from "node:test";
import assert from "node:assert/strict";
import {checkTransition} from "../../dist/application/managed-transition.mjs";
import {coordination} from "../helpers/coordination.mjs";
import {draft,request,ready} from "../helpers/managed.mjs";

const revision="a".repeat(64), resultSha="b".repeat(40);
const fact=(r,patch={})=>({...r,source:"ci",version:"1",result:"passed",reviewer:"bob",authors:["alice"],...patch});

test("Проверки привязаны к проекту, плану, этапу, редакции и результату",async()=>{
  const model={composition:{review:{plan:"required",stage:"required",independent:true},acceptance:{manual:"required",automated:"required"}}};
  const input={plan:"P",stage:"ST-01"};
  const run=(verifyChecks,action="register")=>checkTransition({project:"repo",verifyChecks},input,model,action,revision,resultSha);
  assert.equal((await run()).status,"UNKNOWN");
  const calls=[];
  const verify=async r=>{calls.push(r);return [fact(r)]};
  for(const action of ["publish","register","complete"]) assert.match(ready(await run(verify,action)).digest,/^[a-f0-9]{64}$/);
  assert.deepEqual(calls.map(r=>r.kind),["reviewPlan","reviewStage","automated","manual"]);
  assert.deepEqual(calls[1],{project:"repo",plan:"P",stage:"ST-01",kind:"reviewStage",revision,resultSha});
  for(const patch of [{plan:"Q"},{project:"q"},{stage:"ST-02"},{kind:"manual"},{resultSha:revision},{revision:resultSha},
      {result:"failed"},{result:"revoked"},{authors:["bob"]}])
    assert.equal((await run(async r=>[fact(r),fact(r,patch)])).status,"BLOCKED");
  for(const patch of [{version:" "},{authors:[]},{authors:undefined},{authors:[""]},{reviewer:""},{source:"file"}])
    assert.equal((await run(async r=>[fact(r,patch)])).status,"UNKNOWN");
  for(const kind of ["manual","automated"])
    assert.equal((await run(async r=>r.kind===kind?[fact(r,{result:"failed"})]:[],"complete")).status,"BLOCKED");
  model.composition={review:{},acceptance:{}};
  for(const action of ["publish","register","complete"]) ready(await run(verify,action));
  assert.equal(calls.length,4);
});

test("Локальная запись не заменяет одобрение текущей редакции при публикации и допуске",async()=>{
  const {m,api,root,registry}=await coordination({external:true});
  const doc=await draft(m,{composition:{review:{plan:"required"}}});
  const evidence={facts:[fact({...doc,project:"repo",kind:"reviewPlan"})]};
  assert.equal((await m.publishBasis(request({...doc,evidence}))).status,"UNKNOWN");
  let result="passed";
  const {createPlanStage}=await import("../../dist/index.js");
  const client=createPlanStage({root,registry,hooks:{verifyChecks:async r=>[fact(r,{result})]}});
  ready(await client.managed.publishBasis(request(doc)));
  assert.equal((await api.managed.available(request({...doc,evidence}))).status,"UNKNOWN");
  result="revoked";
  assert.equal((await client.managed.claim(request({...doc,stage:"ST-01"}))).status,"BLOCKED");
});

import {checkEvidence,recheck} from "../../dist/application/check-evidence.js";
import {revision as sha256} from "../../dist/index.js";

for (const type of ["gitlab","github"]) test(type+" связывает проверенный head, результат слияния и CI",async()=>{
  const project="https://example.test/team/repo";
  const head="c".repeat(40);
  const change={number:1,head,target:"main",base:"d".repeat(40),merged:resultSha};
  const source={...change,projectId:42,source:"work",title:"test",start:change.base,approver:2,run:4,
    approvalHead:head,runHead:head};
  const env={project:"repo",provider:{type,project,inspect:async()=>({...source})}};
  const spec=kind=>({request:{project:"repo",plan:"P",stage:"ST-01",kind,revision,resultSha},
    remote:{project,type,projectId:42,change}});
  const required=[spec("reviewStage"),spec("automated")];
  const initial=ready(await checkEvidence(env,required));
  source.run++;
  assert.equal((await recheck(env,initial)).status,"BLOCKED");
  assert.equal((await checkEvidence(env,[{...required[0],independent:true}])).status,"UNKNOWN");
  delete source.approvalHead;
  assert.equal((await checkEvidence(env,required)).status,"UNKNOWN");
  env.verifyChecks=async r=>r.kind==="reviewStage"?[fact(r)]:[];
  ready(await checkEvidence(env,required));
  source.runHead=resultSha;
  assert.equal((await checkEvidence(env,required)).status,"BLOCKED");
  source.runHead=head;
  env.verifyChecks=async r=>[fact(r,{result:"revoked"})];
  assert.equal((await checkEvidence(env,required)).status,"BLOCKED");
});

test("MR плана подтверждает только фактическое содержимое этой редакции",async()=>{
  const project="https://example.test/team/repo", planText="document", source="plan";
  const plan={stage:"plan",source,mergedSha:resultSha,headSha:resultSha,pipeline:{sha:resultSha,id:1,status:"success"},approvers:[77]};
  const data={projectId:42,sources:[plan],planText};
  const env={project:"repo",provider:{type:"gitlab",project,capture:async()=>data}};
  const request={project:"repo",plan:"P",kind:"reviewPlan",revision:sha256(planText)};
  const remote={project,type:"gitlab",capture:{refs:[{sha:resultSha,source}]}};
  ready(await checkEvidence(env,[{request,remote}]));
  data.planText+="changed";
  assert.equal((await checkEvidence(env,[{request,remote}])).status,"UNKNOWN");
});

test("Пропуск в массиве авторов не подтверждает независимость ревью",async()=>{
  const request={project:"repo",plan:"P",kind:"reviewPlan",revision};
  const env={project:"repo",verifyChecks:async r=>[fact(r,{authors:new Array(1)})]};
  assert.equal((await checkEvidence(env,[{request,independent:true}])).status,"UNKNOWN");
});

test("При разных SHA плана одобрение head не распространяется на правки слияния",async()=>{
  const project="https://example.test/team/repo", source="plan", headSha="c".repeat(40);
  const plan={stage:"plan",source,mergedSha:resultSha,headSha,pipeline:{sha:headSha,id:1,status:"success"},approvers:[77]};
  const data={projectId:42,sources:[plan],planText:"merged"};
  const env={project:"repo",provider:{type:"gitlab",project,capture:async()=>data}};
  const request={project:"repo",plan:"P",kind:"reviewPlan",revision:sha256(data.planText)};
  const remote={project,type:"gitlab",capture:{refs:[{sha:resultSha,source}]}};
  const run=()=>checkEvidence(env,[{request,remote}]);
  assert.equal((await run()).status,"UNKNOWN");
  env.verifyChecks=async r=>[fact(r)];
  ready(await run());
  data.headPlanText="approved";
  assert.equal((await run()).status,"BLOCKED");
  delete env.verifyChecks;
  data.headPlanText=data.planText;
  ready(await run());
});
