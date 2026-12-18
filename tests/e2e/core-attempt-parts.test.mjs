import test from "node:test";
import assert from "node:assert/strict";
import {catalog,call,ready} from "../helpers/core-public.mjs";

const proof="a".repeat(64);
const stage={id:"S",kind:"stage",criterion:"Shop works"};
const task=(id,paths,required=true)=>({id,kind:"task",parent:"S",criterion:"Works",required,...paths&&{paths}});
const inspectAttempt=()=>({status:"READY",value:{mode:"transfer",proof,complete:true}});
const coordination={registry:"local",exclusivity:"task"};
async function split(t,protect=true,optional=false) {
  const {request,id,unit,path,put,open,options}=await catalog(t,protect?{coordination}:{});
  const tasks=units=>put(path+"tasks.md","## 1. Каталог\n"+units.map((u,i)=>"- [ ] 1."+(i+1)+" "+u.id+" API\n").join(""));
  request.graph.units=[stage,task(unit)];
  tasks(request.graph.units.slice(1));
  Object.assign(options.finishFacts.criteria,{S:true,"T-02":true,"T-03":true,"T-04":true});
  const api=open({inspectAttempt,outcomeFacts:{result:proof},publication:{authorize:()=>true,assess:()=>({result:proof})}});
  const attached=await call(api,request);
  const {stamp:active}=await call(api,{action:"activate",id,expected:attached.stamp});
  if(protect) await call(api,{action:"claim",id,unit,expected:active});
  const {stamp,attempt}=await call(api,{action:"begin",id,unit,expected:active});
  put("src/new","changed");
  if(protect) await call(api,{action:"release",id,unit,expected:stamp});
  async function revise(expected,units,extra) {
    tasks(units);
    return (await call(api,{action:"revise",id,expected,graph:{units:[stage,...units]},...extra})).stamp;
  }
  const units=[task("T-02",["src/api"]),task("T-03",["src/ui"],!optional)];
  const expected=await revise(stamp,units,{mapping:{[unit]:units.map(row=>row.id)}});
  async function finish(expected,unit,full) {
    const step={id,unit,expected};
    await call(api,{...step,action:"claim"});
    const begun=await call(api,{...step,action:"begin"});
    const prior=begun.attempt.previous.find(row=>row.id===attempt.id);
    assert.equal(prior.full,full);
    assert.deepEqual(prior.expected,active);
    return (await call(api,{action:"finish",unit,id,expected:begun.stamp})).stamp;
  }
  async function disable(confirmAttemptAbsent) {
    const {policy}=ready(await api.read({action:"settings"}));
    put(".planstage/core.yaml",JSON.stringify({version:4,project:"store"}));
    const client=open({projectBinding:undefined,acceptedPolicy:{coordination,policyHash:policy.policyHash},confirmAttemptAbsent});
    const answer=await client.apply(await preview(client,{action:"policy",expectedVersion:policy.version}));
    if(answer.status!=="READY") put(".planstage/core.yaml",JSON.stringify({version:4,project:"store",coordination}));
    return answer;
  }
  return {expected,finish,disable,attempt,units,revise,api,id,open};
}

async function preview(api,req) {
  const {operationId,digest}=ready(await api.preview(req));
  return {...req,operationId,digest};
}

test("Р25 Р35 Р37. Обе переданные части закрывают исходную попытку до отключения защиты",async t=>{
  const {api,id,expected,finish,disable,attempt}=await split(t);
  const next=await finish(expected,"T-02",false);
  const done=await finish(next,"T-03",true);
  await call(api,{action:"complete",expected:done,id});
  const {events}=ready(await api.read({action:"history",id}));
  assert.equal(events.filter(e=>e.attempt?.previous.some(row=>row.id===attempt.id)).length,2);
  ready(await disable());
});
test("Р25. После объединения частичная передача относится только к оставшейся работе",async t=>{
  const {api,id,expected,finish,disable,revise}=await split(t);
  const next=await finish(expected,"T-02",false);
  const merged=await revise(next,[task("T-04",["src/api","src/ui"])],{mapping:{"T-02":["T-04"],"T-03":["T-04"]}});
  const done=await finish(merged,"T-04",true);
  await call(api,{id,action:"cancel",expected:done,reason:"Stop"});
  ready(await disable());
});
test("Р25. Удаление и отмена не доказывают отсутствия эффектов оставшейся части",async t=>{
  const {api,id,expected,finish,disable,revise,units,attempt}=await split(t,true,true);
  const next=await finish(expected,"T-02",false);
  const removed=await revise(next,[units[0]],{exclusions:{"T-03":"Out of scope"}});
  await call(api,{id,action:"cancel",expected:removed,reason:"Stop"});
  let available=false;
  const confirm=row=>{
    assert.equal(row.id,attempt.id);
    assert.deepEqual(row.remaining.units,["T-03"]);
    return available?{status:"READY",value:{absent:true,operationsConfirmed:true,proof}}:{status:"UNKNOWN"};
  };
  const failed=await disable(confirm);
  assert.equal(failed.reasons[0].code,"ATTEMPTS_UNRESOLVED");
  available=true;
  ready(await disable(confirm));
});
test("Р25. Прямой finish без резервов учитывает прежние ID только своего поколения",async t=>{
  const {open,expected,id}=await split(t,false);
  const other=open({actor:{id:"bob",session:"b",workspace:"two"}});
  for(const unit of ["T-02","T-03"]) {
    const req={id,expected,unit};
    assert.equal(ready(await other.preview({...req,action:"begin"})).context.resume.status,"UNKNOWN");
    const result=await other.preview({...req,action:"finish"});
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.reasons[0].code,"ATTEMPT_REVIEW");
  }
});
