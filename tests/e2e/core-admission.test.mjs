import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {catalog,call,ready} from "../helpers/core-public.mjs";

const result="a".repeat(64);
const publication={authorize:()=>true,assess:()=>({result})};
const architecture={actions:["activate"],type:"architecture",source:"user",required:true};
const code={type:"code",source:"user",actions:["finish"]};
const facts=()=>({authorsComplete:true,authors:["alice"],reviewsComplete:true,reviews:[]});
const vote=(target,principal="bob",source="user")=>({target,id:principal,principal,source,
  type:"architecture",authorized:true,independent:true,decision:"approved",at:new Date().toISOString()});
const inputs=async(api,req)=>{
  const {operationId,digest,confirmation}=ready(await api.preview(req));
  return {...req,operationId,digest,...confirmation&&{confirmation}};
};
const denied=(r,code,status="BLOCKED")=>{
  assert.equal(r.status,status,JSON.stringify(r.reasons));
  assert.ok(r.reasons.some(row=>row.code===code),JSON.stringify(r.reasons));
  return r.reasons.find(row=>row.code===code);
};
async function activate(api,request,revisionFacts) {
  const {stamp:expected}=await call(api,request);
  const req={action:"activate",id:request.id,expected};
  if(revisionFacts) {
    const {scope}=ready(await api.preview(req));
    denied(scope.admission,"QUORUM_MISSING");
    revisionFacts.reviews.push(vote(scope.target));
  }
  return (await call(api,req)).stamp;
}

test("Н. Несовместимое действие ревью отклоняется с путём до поля",async t=>{
  const {api,request}=await catalog(t);
  for(const action of ["create","activate","revise","begin","deliver"]) {
    request.graph.settings={review:{rules:[{...code,actions:[action]}]}};
    const view=await api.preview(request);
    assert.equal(view.status,"BLOCKED",action);
    assert.match(view.reasons[0].message,/review\.rules\[0\]\.actions/);
  }
});

test("Н. finish сверяет результат, доступность голосов, альтернативу и отзыв перед записью",async t=>{
  const {id,unit,root,path,request,open}=await catalog(t);
  const alt={...structuredClone(code),source:"github",quorum:2};
  request.graph.settings={review:{groups:[{rules:[code,alt]}]}};
  const evidence=[],outcomeFacts={...facts(),result};
  const api=open({outcomeFacts,evidence});
  const active=await activate(api,request);
  const {stamp:expected}=await call(api,{action:"begin",id,unit,expected:active});
  const req={action:"finish",id,unit,expected};
  const {target}=denied(await api.preview(req),"QUORUM_MISSING");
  assert.match(target,/^[a-f0-9]{64}$/);
  const row=principal=>({...vote(target,principal,"github"),kind:"review",type:"code",
    complete:true,revoked:false,subject:{kind:"plan",id},observedAt:new Date().toISOString()});
  evidence.push(row("bob"));
  denied(await api.preview(req),"QUORUM_MISSING");
  outcomeFacts.reviewsComplete=false;
  denied(await api.preview(req),"APPROVAL_INCOMPLETE","UNKNOWN");
  outcomeFacts.reviewsComplete=true;
  evidence.push({...row("carol"),decision:"rejected"});
  denied(await api.preview(req),"APPROVAL_REJECTED");
  evidence[1].decision="approved";
  const input=await inputs(api,req);
  outcomeFacts.result="b".repeat(64);
  denied(await api.apply(input),"QUORUM_MISSING");
  outcomeFacts.result=result;
  evidence[1].revoked=true;
  denied(await api.apply(input),"QUORUM_MISSING");
  assert.match(readFileSync(join(root,path+"tasks.md"),"utf8"),/\[ \]/);
  evidence[1].revoked=false;
  ready(await api.apply(input));
});

test("Н. Обязательные правила проекта и клиента пересчитываются на активном плане",async t=>{
  const {id,unit,put,request,open}=await catalog(t);
  const revisionFacts=facts();
  let api=open({revisionFacts});
  await activate(api,request);
  const change=async(rule,client)=>{
    const {policy}=ready(await api.read({action:"settings"}));
    const constraints={review:{plan:rule}};
    put(".planstage/core.yaml",JSON.stringify({version:4,project:"store",constraints}));
    api=open({revisionFacts,projectBinding:undefined,acceptedPolicy:{policyHash:policy.policyHash},
      ...client&&{policy:{constraints:{review:{rules:[client]}}}}});
    await call(api,{action:"policy",expectedVersion:policy.version});
    const {stamp:expected,scope}=ready(await api.read({action:"status",id}));
    denied(scope.admission,"QUORUM_MISSING");
    denied(ready(await api.read({action:"compare",id})).scope.admission,"QUORUM_MISSING");
    denied(await api.read({action:"next",id}),"QUORUM_MISSING");
    for(const action of ["begin","finish","complete"])
      denied(await api.preview({action,id,expected,...action!=="complete"&&{unit}}),"QUORUM_MISSING");
    return {expected,target:scope.target};
  };
  const initial=await change(architecture);
  revisionFacts.reviews.push(vote(initial.target));
  ready(await api.read({action:"next",id}));
  const current=await change({...architecture,quorum:2},{...architecture,source:"github"});
  revisionFacts.reviews.push(vote(current.target),vote(current.target,"carol"));
  denied(await api.read({action:"next",id}),"QUORUM_MISSING");
  revisionFacts.reviews.push(vote(current.target,"bob","github"));
  ready(await api.read({action:"next",id}));
  const {target,expected}=await change({...architecture,source:"external"});
  revisionFacts.reviews.push(vote(target,"alice2","external"));
  ready(await call(api,{action:"begin",id,unit,expected}));
});

test("Н П. Отзыв после публикации оставляет один архив и блокирует протокол до нового голоса",async t=>{
  const {id,unit,request,open,root}=await catalog(t);
  request.graph.settings={review:{plan:architecture}};
  const revisionFacts=facts();
  let fail=true,revoke=false,seen=0;
  const api=open({revisionFacts,outcomeFacts:{result},publication:{...publication,assess:(req,b,pub)=>{
    if(pub&&fail) return;
    if(pub&&revoke&&++seen===2) revisionFacts.reviews[0].revoked=true;
    return {result};
  }}});
  const active=await activate(api,request,revisionFacts);
  const {stamp:expected}=await call(api,{action:"finish",id,unit,expected:active});
  const input=await inputs(api,{action:"complete",id,expected});
  denied(await api.apply(input),"PUBLICATION_IMPACT","UNKNOWN");
  assert.equal(existsSync(join(root,"openspec/changes",id)),false);
  const key={expected,operationId:input.operationId,digest:input.digest};
  fail=false;
  revisionFacts.reviews[0].revoked=true;
  denied(await api.recover(key),"QUORUM_MISSING");
  revisionFacts.reviews[0].revoked=false;
  revisionFacts.reviewsComplete=false;
  denied(await api.recover(key),"APPROVAL_INCOMPLETE","UNKNOWN");
  revisionFacts.reviewsComplete=true;
  revoke=true;
  denied(await api.recover(key),"QUORUM_MISSING");
  assert.equal(ready(await api.read({action:"status",id})).receipt,undefined);
  revisionFacts.reviews=[vote(revisionFacts.reviews[0].target,"carol")];
  ready(await api.recover(key));
  assert.equal(readdirSync(join(root,"openspec/changes/archive")).length,1);
  assert.ok(ready(await api.read({action:"status",id})).receipt);
});

test("Н. Изменённое правило плана действует после пересмотра, голос за замысел сохраняет адрес",async t=>{
  const {id,request,open}=await catalog(t);
  const revisionFacts=facts();
  const api=open({revisionFacts});
  const expected=await activate(api,request);
  const graph={settings:{review:{plan:architecture}}};
  const proposed=await inputs(api,{action:"revise",id,expected,graph});
  ready(await api.apply(proposed));
  const {scope}=ready(await api.read({id,action:"status"}));
  denied(scope.admission,"QUORUM_MISSING");
  denied(await api.read({id,action:"next"}),"QUORUM_MISSING");
  revisionFacts.reviews.push(vote(scope.target));
  ready(await api.read({id,action:"next"}));
});

test("Н. Предмет документа проверяется перед finish без пропуска общей части замысла",async t=>{
  const {id,unit,request,open}=await catalog(t);
  request.graph.settings={review:{rules:[{...code,subject:{kind:"document",id:"design"}}]}};
  const api=open({outcomeFacts:{...facts(),result},evidence:[]});
  const expected=await activate(api,request);
  denied(await api.preview({action:"finish",id,unit,expected}),"QUORUM_MISSING");
});

test("Н. Предмет файла сохраняется после revise и при добавлении обязательного правила проекта",async t=>{
  const {id,unit,request,open,put}=await catalog(t);
  const subject={kind:"file",id:"design.md"};
  request.graph.settings={review:{rules:[{...code,required:true,subject}]}};
  const revisionFacts=facts(),extra={revisionFacts,outcomeFacts:{...facts(),result},evidence:[]};
  const api=open(extra);
  const active=await activate(api,request);
  ready(await api.read({id,action:"next"}));
  denied(await api.preview({action:"finish",id,unit,expected:active}),"QUORUM_MISSING");
  const graph={units:[{...request.graph.units[0],criterion:"Updated"}]};
  const {stamp:expected}=await call(api,{id,action:"revise",expected:active,graph});
  ready(ready(await api.read({id,action:"status"})).scope.admission);
  ready(await api.read({id,action:"next"}));
  denied(await api.preview({action:"finish",id,unit,expected}),"QUORUM_MISSING");
  const {policy}=ready(await api.read({action:"settings"}));
  const constraints={review:{rules:[{...architecture,actions:["activate","begin"],subject}]}};
  put(".planstage/core.yaml",JSON.stringify({version:4,project:"store",constraints}));
  const fresh=open({...extra,projectBinding:undefined,acceptedPolicy:{policyHash:policy.policyHash}});
  await call(fresh,{action:"policy",expectedVersion:policy.version});
  const {scope,stamp}=ready(await fresh.read({id,action:"status"}));
  denied(scope.admission,"QUORUM_MISSING");
  revisionFacts.reviews.push({...vote(scope.target),subject});
  ready(await fresh.read({id,action:"next"}));
  const begin=await call(fresh,{id,unit,expected:stamp,action:"begin"});
  denied(await fresh.preview({id,unit,expected:begin.stamp,action:"finish"}),"QUORUM_MISSING");
});

const codeVote=(id,target,person)=>({...vote(target,person),kind:"review",type:"code",complete:true,revoked:false,
  independent:true,subject:{kind:"plan",id},observedAt:new Date().toISOString()});

test("Н. Файл вне списка материалов OpenSpec тоже требует указанного ревью",async t=>{
  const {id,unit,request,path,put,open}=await catalog(t);
  put(path+"notes.md","Shared notes");
  const subject={kind:"file",id:"notes.md"},evidence=[];
  request.graph.settings={review:{rules:[{...code,required:true,subject}]}};
  const api=open({outcomeFacts:{...facts(),result},evidence});
  const expected=await activate(api,request);
  const input={action:"finish",id,unit,expected};
  const {target}=denied(await api.preview(input),"QUORUM_MISSING");
  evidence.push({...codeVote(id,target,"bob"),subject});
  await call(api,input);
});

for(const replace of [false,true]) test("Н. Восстановление finish повторно сверяет кворум и сохраняет исходные голоса · замена "+replace,async t=>{
  const {id,unit,request,open,path,root}=await catalog(t);
  request.graph.settings={review:{rules:[{...code,independent:true}]}};
  const evidence=[];
  const file=join(root,path+"tasks.md");
  let lost=true;
  const api=open({actor:{id:"alice",principal:"person-1",session:"a",workspace:"one"},evidence,outcomeFacts:{...facts(),result},observe:({action})=>{
    if(lost && action==="finish" && readFileSync(file,"utf8").includes("[x]")) throw Error("offline");
    return {};
  }});
  const expected=await activate(api,request);
  const input={action:"finish",id,unit,expected};
  const {target}=denied(await api.preview(input),"QUORUM_MISSING");
  evidence.push(codeVote(id,target,"bob"));
  const req=await inputs(api,input);
  const lostResponse=await api.apply(req);
  assert.equal(lostResponse.status,"UNKNOWN");
  assert.match(readFileSync(file,"utf8"),/\[x\]/);
  lost=false;
  const key={expected,operationId:req.operationId,digest:req.digest};
  evidence[0].revoked=true;
  denied(await api.recover(key),"QUORUM_MISSING");
  const recovery=open({actor:{id:"dave",session:"b",workspace:"one"},evidence,outcomeFacts:{...facts(),result}});
  evidence.push({...codeVote(id,target,"alias"),principal:"person-1"});
  denied(await recovery.recover(key),"QUORUM_MISSING");
  evidence[0].revoked=replace;
  evidence.push(codeVote(id,target,"carol"));
  ready(await recovery.recover(key));
  const history=ready(await api.read({id,action:"history"}));
  const events=history.events.filter(row=>row.type==="finish");
  assert.equal(events.length,1);
  assert.deepEqual(events[0].reviews.map(row=>row.id),["bob"]);
  assert.deepEqual(events[0].reconciledReviews.map(row=>row.id).sort(),replace?["carol"]:["bob","carol"]);
  ready(await api.recover(key));
});

test("Н. Голос автора уже завершённого этапа не является независимым для результата плана",async t=>{
  const {id,unit,request,open,options,put,path}=await catalog(t);
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n- [ ] 1.2 T-02 UI\n");
  request.graph.units.push({...request.graph.units[0],id:"T-02",paths:["src/b"]});
  request.graph.settings={review:{rules:[{...code,independent:true}]}};
  options.finishFacts.criteria["T-02"]=true;
  const evidence=[],outcomeFacts={...facts(),result};
  const alice=open({actor:{...options.actor,principal:"person-1"},evidence,outcomeFacts});
  const active=await activate(alice,request);
  const first={action:"finish",id,unit,expected:active};
  const one=denied(await alice.preview(first),"QUORUM_MISSING");
  evidence.push({...codeVote(id,one.target,"alias"),principal:"person-1"});
  denied(await alice.preview(first),"QUORUM_MISSING");
  evidence[0]=codeVote(id,one.target,"carol");
  const external=open({actor:{...options.actor,source:"gitlab",project:"store",server:"git.example.invalid",
    authorized:true},evidence,outcomeFacts});
  denied(await external.preview(first),"AUTHORS_UNKNOWN","UNKNOWN");
  const input=await inputs(alice,first);
  evidence[0].principal="person-1";
  denied(await alice.apply(input),"QUORUM_MISSING");
  evidence[0].principal="carol";
  const {stamp:expected}=await call(alice,first);
  outcomeFacts.authors=["bob"];
  const bob=open({evidence,outcomeFacts,actor:{id:"bob",session:"b",workspace:"one"}});
  const second={...first,unit:"T-02",expected};
  const two=denied(await bob.preview(second),"QUORUM_MISSING");
  evidence.push(codeVote(id,two.target,"alice"));
  denied(await bob.preview(second),"QUORUM_MISSING");
  evidence.push({...codeVote(id,two.target,"alias"),principal:"person-1"});
  denied(await bob.preview(second),"QUORUM_MISSING");
  evidence.push(codeVote(id,two.target,"carol"));
  await call(bob,second);
});

for(const [alternative,title] of [
  [false,"Н25 Р29. Сверка finish отклоняет другую сборку и результат, но допускает замену голоса"],
  [true,"Н25 Р29. Замена голоса за замысел на голос за результат сохраняет исходную цель finish"]
]) test(title,async t=>{
  const {id,unit,request,open,path,root}=await catalog(t);
  const revisionFacts=facts();
  request.graph.settings={review:alternative?{groups:[{rules:[code,{...structuredClone(code),type:"architecture"}]}]}:{rules:[code]}};
  const evidence=[],outcomeFacts={...facts(),result,build:"build-1"};
  const file=join(root,path+"tasks.md");
  const api=open({revisionFacts,evidence,outcomeFacts,observe:({action})=>{
    if(action==="finish" && readFileSync(file,"utf8").includes("[x]")) throw Error("offline");
    return {};
  }});
  const expected=await activate(api,request);
  const input={action:"finish",id,unit,expected};
  const target=async()=>denied(await api.preview(input),"QUORUM_MISSING").target;
  const old=await target();
  outcomeFacts.result="b".repeat(64);
  const other=await target();
  outcomeFacts.result=result;
  outcomeFacts.build="build-2";
  const build=await target();
  assert.equal(new Set([old,other,build]).size,3);
  outcomeFacts.build="build-1";
  const initial=alternative?ready(await api.read({id,action:"status"})).scope.target:old;
  const votes=alternative?revisionFacts.reviews:evidence;
  votes.push(alternative?vote(initial):codeVote(id,initial,"bob"));
  const lost=await api.apply(await inputs(api,input));
  assert.equal(lost.status,"UNKNOWN");
  assert.match(readFileSync(file,"utf8"),/\[x\]/);
  votes[0].revoked=true;
  const retry=open({revisionFacts,evidence,outcomeFacts});
  for(const [newResult,newBuild,address] of [["b".repeat(64),"build-1",other],[result,"build-2",build]]) {
    Object.assign(outcomeFacts,{result:newResult,build:newBuild});
    evidence.push(codeVote(id,address,"carol"));
    denied(await retry.recover(lost.recovery),"RESULT_CHANGED");
  }
  outcomeFacts.build="build-1";
  evidence.push(codeVote(id,old,"dave"));
  ready(await retry.recover(lost.recovery));
  const events=ready(await retry.read({id,action:"history"})).events.filter(row=>row.type==="finish");
  assert.equal(events.length,1);
  assert.deepEqual(events[0].reviews.map(v=>[v.id,v.target]),[["bob",initial]]);
  assert.deepEqual(events[0].reconciledReviews.map(v=>[v.id,v.target]),[["dave",old]]);
});

test("Обязательный внешний источник требует principal прежнего автора при восстановлении и чтении журнала",async t=>{
  const {id,unit,request,open,options,put,path,root}=await catalog(t);
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n- [ ] 1.2 T-02 UI\n");
  request.graph.units.push({...request.graph.units[0],id:"T-02",paths:["src/b"]});
  request.graph.settings={review:{rules:[{...code,independent:true}]}};
  options.finishFacts.criteria["T-02"]=true;
  const evidence=[],outcomeFacts={...facts(),result};
  // Локальная запись без principal воспроизводит формат прежнего журнала.
  const local=open({evidence,outcomeFacts,observe:({action})=>{
    if(action==="finish" && readFileSync(join(root,path+"tasks.md"),"utf8").includes("[x]")) throw Error("offline");
    return {};
  }});
  const expected=await activate(local,request);
  const first={action:"finish",id,unit,expected};
  const {target}=denied(await local.preview(first),"QUORUM_MISSING");
  evidence.push(codeVote(id,target,"carol"));
  const input=await inputs(local,first);
  assert.equal((await local.apply(input)).status,"UNKNOWN");
  const key={expected,operationId:input.operationId,digest:input.digest};
  const external=open({identitySource:"gitlab",actor:{...options.actor,id:"bob",principal:"person-2",source:"gitlab",
    project:"store",server:"git.example.invalid",authorized:true},evidence,outcomeFacts});
  denied(await external.recover(key),"AUTHORS_UNKNOWN","UNKNOWN");
  const compatible=open({evidence,outcomeFacts});
  const recovered=ready(await compatible.recover(key));
  const second={...first,unit:"T-02",expected:recovered.stamp};
  const next=denied(await compatible.preview(second),"QUORUM_MISSING");
  evidence.push(codeVote(id,next.target,"carol"));
  ready(await compatible.preview(second));
  denied(await external.preview(second),"AUTHORS_UNKNOWN","UNKNOWN");
});
