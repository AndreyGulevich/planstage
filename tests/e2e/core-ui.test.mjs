import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {catalog,ready,call} from "../helpers/core-public.mjs";

async function server(t,core) {
  const {startUI}=await installedModule("cli/ui");
  const app=await startUI(core.root,{core});
  t.after(()=>app.close());
  const {origin,hash,pathname}=new URL(app.url);
  assert.equal(pathname,"/core.html");
  const page=await fetch(app.url);
  assert.match(page.headers.get("content-security-policy"),/script-src 'self'/);
  assert.match(await page.text(),/core.js/);
  const post=(route,data,token,from=origin)=>fetch(origin+"/api/"+route,{method:"POST",
    headers:{origin:from,"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data)});
  assert.equal((await post("core",{})).status,403);
  const {token}=await (await post("session",{key:hash.slice(1)})).json();
  assert.ok(token);
  assert.equal((await post("session",{key:hash.slice(1)})).status,403);
  assert.equal((await post("core",{},token,"http://invalid.example")).status,403);
  assert.equal((await post("create",{},token)).status,404);
  for(const method of ["constructor","maintain","close"])
    assert.equal((await post("core",{method,input:{}},token)).status,400);
  const invoke=async(method,input)=>(await post("core",{method,input},token)).json();
  return Object.fromEntries(["read","preview","apply","recover","tools"].map(m=>[m,input=>invoke(m,input)]));
}

test("P44 R20 R36. UI, API и CLI показывают тот же change и источник правил, прежние права не наследуются",async t=>{
  const {root,put,id,unit,api,options,request,run,path,original}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const old=JSON.stringify({version:5,id,owner:"legacy",permissions:{read:false},assignments:[{actor:"old"}],
    approvals:[{id:"old"}],progress:{[unit]:"done"}});
  put("docs/plans/"+id+".md",old);
  const ui=await server(t,options);
  const targets=ready(await ui.tools({tool:"clients",mode:"list"}));
  assert.equal(targets.clients.length,8);
  assert.equal((await ui.tools({tool:"extensions",mode:"validate"})).status,"READY");
  for(const tool of ["migrate","clients"]) assert.equal((await ui.tools({tool,mode:"constructor"})).status,"BLOCKED");
  for(const key of ["actor","session","projectBinding","evidence","finishFacts","archiveFacts","publication","desktop"])
    assert.equal((await ui.preview({...request,[key]:{id:"mallory"}})).status,"BLOCKED");
  const compare=async input=>{
    const view=await ui.read(input),direct=await api.read(input);
    const {action,...rest}=input;
    const cli=run(["core",action],{READY:0,BLOCKED:1,UNKNOWN:2}[direct.status],JSON.stringify(rest));
    assert.deepEqual(view.nextActions,direct.nextActions);
    assert.deepEqual(view,JSON.parse(JSON.stringify(direct)));
    assert.deepEqual(cli,view);
    return view;
  };
  assert.equal((await compare({action:"list"})).skipped[0].code,"UNSUPPORTED_FORMAT");
  const status={action:"status",id};
  assert.equal((await compare(status)).managed,false);
  const preview=ready(await ui.preview(request));
  assert.equal(preview.diff.find(row=>row.path==="tasks.md").before,original);
  assert.equal(readFileSync(join(root,path+"tasks.md"),"utf8"),original);
  const draft=await call(ui,request);
  assert.equal((await compare(status)).plan.status,"draft");
  await compare({action:"next",id});
  const {stamp}=await call(ui,{id,action:"activate",expected:draft.stamp});
  const active=await compare(status);
  assert.deepEqual(active.progress,{});
  assert.equal(active.plan.units[0].assignee,undefined);
  assert.equal(active.plan.owner,undefined);
  assert.deepEqual((await ui.read({action:"registry",id})).registry.entries,[]);
  assert.equal((await ui.read({action:"history",id})).events.some(e=>e.type==="accept"),false);
  assert.equal(active.effective.sources["settings.execution.dependency"],"saved");
  assert.ok(active.binding.source.endsWith("schema.yaml"));
  const step={id,unit,expected:stamp};
  assert.equal((await ui.preview({...step,action:"begin"})).reasons[0].code,"CLAIM_REQUIRED");
  const {lease}=await call(ui,{...step,action:"claim"});
  assert.equal((await call(ui,{...step,action:"renew"})).lease.leaseId,lease.leaseId);
  const other=await server(t,{...options,actor:{...options.actor,session:"other"}});
  assert.equal((await other.preview({...step,action:"renew"})).reasons[0].code,"LEASE_REQUIRED");
  assert.equal(readFileSync(join(root,"docs/plans/"+id+".md"),"utf8"),old);
});

test("P44. Новый клиент видит связи и редакцию, текст отчёта не подтверждает результат",async t=>{
  const {api,options,request,id,unit,put,path,original}=await catalog(t);
  request.graph.units.push({id:"T-02",kind:"stage",paths:["src/b"],criterion:"UI works",dependsOn:[unit]});
  put(path+"tasks.md",original+"- [ ] 1.2 Показать каталог\r\n");
  const {stamp}=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:stamp});
  const prior=ready(await api.read({id,action:"status"}));
  put("report.md","Всё проверено, ссылка на "+path+"tasks.md");
  const ui=await server(t,{...options,actor:{...options.actor,session:"other"},finishFacts:{}});
  const next=ready(await ui.read({id,action:"status"}));
  for(const key of ["stamp","scope","materials","proof","waits","parts"])
    assert.deepEqual(next[key],JSON.parse(JSON.stringify(prior[key]??null))??undefined);
  const {project,store,generation,revision}=active.stamp;
  const endpoint=unitId=>({key:{project,store,id,generation},kind:"stage",id:unitId,revision});
  for(const view of [prior,next]) {
    assert.equal(view.waits.edges.length,1);
    const [edge]=view.waits.edges;
    assert.equal(edge.type,"depends-on");
    assert.equal(edge.condition,"done");
    assert.deepEqual(edge.from,endpoint("T-02"));
    assert.deepEqual(edge.to,endpoint(unit));
  }
  assert.equal(next.materials[0].unitId,unit);
  assert.equal(next.tasks[0].sha256,next.materials[0].sha256);
  const response=await ui.preview({id,unit,action:"finish",expected:active.stamp});
  assert.equal(response.status,"UNKNOWN");
  assert.equal(response.reasons[0].code,"CRITERION_REQUIRED");
});

test("P32. Ожидание публикации передаёт исходный ключ",async t=>{
  const {waiting}=await import("../helpers/core-publication.mjs");
  const {options,api,id,operationId,digest,sent}=await waiting(t);
  const ui=await server(t,options);
  const view=ready(await ui.read({id,action:"status"}));
  assert.deepEqual(view.nextActions,(await api.read({id,action:"status"})).nextActions);
  assert.equal(view.pending[0].operationId,operationId);
  assert.equal(view.pending[0].digest,digest);
  assert.equal((await ui.recover(view.pending[0])).reasons[0].code,"PUBLICATION_PENDING");
  assert.equal(sent(),1);
});

test("P42. После публикации UI использует исходный ключ и новый подтверждённый отчёт",async t=>{
  const {copy}=await import("../qualification/changes.mjs");
  const {temp}=await import("../helpers/packed.mjs");
  const {mkdtempSync}=await import("node:fs");
  const {request,options}=copy(mkdtempSync(join(temp,"publish-")),"openspec").prepare("ADDED");
  const {id}=request;
  request.graph=structuredClone(request.graph);
  delete request.graph.units[0].paths;
  const reports=[];
  const ui=await server(t,{...options,
    observe:()=>({evidence:reports,finishFacts:{...options.finishFacts,observations:reports}}),
    onVerification:({observations})=>reports.splice(0,reports.length,...observations)});
  const draft=await call(ui,request);
  const active=await call(ui,{action:"activate",id,expected:draft.stamp});
  await call(ui,{action:"verify",id,expected:active.stamp});
  assert.equal(reports.length,1);
  const before=reports[0].input;
  const {stamp:expected}=await call(ui,{action:"finish",id,unit:"S",expected:active.stamp});
  const input={id,action:"complete",expected};
  const {operationId,digest}=ready(await ui.preview(input));
  const pending=await ui.apply({...input,operationId,digest});
  assert.ok(pending.reasons.some(r=>r.code==="INPUT_CHANGED"),JSON.stringify(pending.reasons));
  const view=ready(await ui.read({action:"status",id}));
  const key=view.pending[0];
  assert.deepEqual(view.nextActions,["verify","accept","recover"]);
  assert.deepEqual(key.expected,expected);
  assert.equal(key.operationId,operationId);
  assert.equal(key.digest,digest);
  const check=await call(ui,{action:"verify",id,expected});
  assert.notEqual(check.operationId,operationId);
  assert.notEqual(reports[0].input,before);
  const accepted=await call(ui,{action:"accept",id,expected});
  assert.notEqual(accepted.operationId,operationId);
  const receipt=ready(await ui.recover(key)).receipt;
  assert.deepEqual(ready(await ui.recover(key)).receipt,receipt);
});

test("N25 R20. UI и Desktop используют сеанс identity и отказывают после отзыва",async t=>{
  const {pkg,id,unit,request,options,root}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const actor={...options.actor,project:"store",source:"local"};
  const extensions=pkg.createExtensions({
    modules:[{id:"identity",kind:"identity",version:"1",apiVersion:1,capabilities:["identify"],
      invoke:(_,scope)=>({status:"READY",scopeDigest:scope.scopeDigest,value:{actor}})}],
    providers:[{id:"identity",kind:"identity",capability:"identify"}]});
  let calls=0;
  const desktop={probe:()=>({canOpen:true,canDiscuss:true,canImplement:true,profileHash:"local"}),
    read:id=>({id,cwd:root,status:{type:"idle"}}),confirmIntent:()=>true,lookup:()=>({status:"UNKNOWN"}),
    enqueue:()=>{calls++;return {queueId:"one"};}};
  const ui=await server(t,{...options,actor:undefined,extensions,desktop});
  const draft=await call(ui,request);
  const {stamp}=await call(ui,{action:"activate",id,expected:draft.stamp});
  const lease=await call(ui,{action:"claim",id,unit,expected:stamp});
  assert.equal(lease.lease.session,actor.session);
  const scope={tool:"desktop",mode:"preview",thread:"bound",intent:"execute",id,unit};
  const {operationId,digest}=ready(await ui.tools(scope));
  actor.revoked=true;
  assert.notEqual((await ui.tools({...scope,operationId,digest,mode:"apply"})).status,"READY");
  assert.equal(calls,0);
});
