import test from "node:test";
import assert from "node:assert/strict";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";

test("R36 прежний клиент и тот же ID не меняют новый резерв, историю и индекс",async t=>{
  const {id,unit,root,api,request,pkg,put,git,run}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  put("docs/plans/"+id+".md","---\nversion: 5\nowner: other\n---\n- [x] old\n");
  put("docs/plans/archive/old.md","# Old\n");
  git("add","docs");
  const draft=await call(api,request);
  const {stamp}=await call(api,{action:"activate",id,expected:draft.stamp});
  const lease=await call(api,{action:"claim",id,unit,expected:stamp});
  assert.ok(lease.lease.leaseId);
  const before=snapshot(root);
  const list=ready(await api.read());
  assert.equal(list.plans.length,1);
  assert.equal(list.skipped.length,2);
  assert.equal((await api.read({action:"status",id:"old"})).reasons[0].code,"UNSUPPORTED_FORMAT");
  assert.ok(!("coreMigration" in pkg));
  assert.ok(!("migration" in api));
  for(const name of ["transferOwnership","registerAssignment","registryRequest","createSharedRegistryClient"])
    assert.equal(pkg.coreDecision[name],undefined,name);
  assert.equal(pkg.corePlanning.applyStep,undefined);
  for(const action of ["transfer","sync","assign","layout","release","finish","begin","claim","accept","archive","complete"]) {
    const old={id,unit,action,operationId:lease.operationId,digest:lease.digest};
    assert.equal((await api.apply(old)).status,"BLOCKED",action);
  }
  assert.equal((await api.recover({operationId:lease.operationId,digest:lease.digest})).status,"BLOCKED");
  const old={id,unit,operationId:lease.operationId,digest:lease.digest};
  for(const action of ["begin","finish","release","accept","complete"]) {
    const cli=run(["core",action,"--apply"],1,JSON.stringify(old));
    assert.deepEqual(cli.reasons,(await api.apply({...old,action})).reasons);
  }
  assert.deepEqual(run(["core","list"]).skipped,list.skipped);
  assert.equal(run(["core","status"],1,'{"id":"old"}').reasons[0].code,"UNSUPPORTED_FORMAT");
  assert.deepEqual(snapshot(root),before);
});

test("N33 одноимённый прежний план не передаёт резерв, прогресс и одобрение",async t=>{
  const {id,unit,open,request,put,root}=await catalog(t,{coordination:{registry:"local"}});
  const old="docs/plans/"+id+".md";
  const header={version:5,id,project:"store",generation:1,title:"Old",layout:"file",status:"active",owner:"old",
    schema:"standard",workflow:"standard",type:"feature",documents:{},checks:[],requirements:[],
    permissions:{begin:["old"]},assignments:[{unit,actor:"old"}],
    units:[{id:unit,kind:"stage",criterion:"Old",assignee:"old"}],reservations:[{unit,actor:"old",expiresAt:"2099-01-01T00:00:00Z"}],
    approvals:[{principal:"bob",decision:"approved",authorized:true}]};
  put(old,"---\n"+JSON.stringify(header)+"\n---\n# Old\n\n<!-- planstage:goal -->\nOld\n<!-- /planstage:goal -->\n"+
    "<!-- planstage:units -->\n- [x] Done <!-- unit:"+unit+" -->\n<!-- /planstage:units -->\n");
  const prior=snapshot(root+"/docs");
  request.graph.settings={acceptance:{mode:"manual"}};
  const api=open({outcomeFacts:{result:"a".repeat(64),acceptancesComplete:true}});
  const draft=await call(api,request);
  const active=await call(api,{action:"activate",id,expected:draft.stamp});
  assert.equal(ready(await api.read({id,action:"registry"})).registry.entries.length,0);
  assert.equal(ready(await api.read({id,action:"next"})).choice.id,unit);
  const {plan,progress}=ready(await api.read({id,action:"status"}));
  assert.equal(plan.units.find(row=>row.id===unit).assignee,undefined);
  assert.equal(plan.permissions,undefined);
  assert.equal(plan.owner,undefined);
  assert.notEqual(progress[unit],"done");
  const current={expected:active.stamp,id,unit};
  await call(api,{...current,action:"claim"});
  const begin=await call(api,{...current,action:"begin"});
  const {stamp}=await call(api,{id,unit,action:"finish",expected:begin.stamp});
  const accept=await api.preview({action:"accept",id,expected:stamp});
  assert.equal(accept.status,"BLOCKED");
  assert.equal(accept.reasons[0].code,"QUORUM_MISSING");
  assert.deepEqual(snapshot(root+"/docs"),prior);
});

test("Предыдущая конфигурация не считается отсутствующей",async t=>{
  const {root,api,request,put,run}=await catalog(t);
  put(".planstage/core.yaml","version: 3\nproject: store\n");
  const before=snapshot(root);
  assert.equal((await api.preview(request)).reasons[0].code,"UNSUPPORTED_FORMAT");
  const input={expectedVersion:1},policy={action:"policy",...input};
  const refusal=await api.preview(policy);
  assert.equal(refusal.reasons[0].code,"UNSUPPORTED_FORMAT");
  for(const [args,body] of [
    [["policy","--preview"],input],
    [["policy","--apply"],{...input,operationId:"old",digest:"a".repeat(64)}],
    [["evaluate"],{request:policy}],
  ]) {
    const cli=run(["core",...args],1,JSON.stringify(body));
    assert.deepEqual(cli.reasons,refusal.reasons);
  }
  assert.deepEqual(snapshot(root),before);
});
