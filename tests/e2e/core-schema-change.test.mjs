import test from "node:test";
import assert from "node:assert/strict";
import {cpSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {catalog,call,ready} from "../helpers/core-public.mjs";
import {temp} from "../helpers/packed.mjs";

test("Н04. Явный пересмотр смены схемы сверяет источник, версию, привязки и повторное согласование",async t=>{
  const {request,id,unit,path,put,root,open}=await catalog(t);
  request.graph.settings={review:{plan:{type:"architecture",source:"user",required:true,actions:["activate"]}}};
  const revisionFacts={reviews:[],reviewsComplete:true,authorsComplete:true,authors:["alice"]};
  const api=open({revisionFacts});
  const approve=target=>revisionFacts.reviews.push({target,id:"bob",principal:"bob",source:"user",
    authorized:true,decision:"approved",type:"architecture",at:new Date().toISOString()});
  const draft=await call(api,request);
  const activate={id,action:"activate",expected:draft.stamp};
  approve(ready(await api.preview(activate)).scope.target);
  const {stamp:expected}=await call(api,activate);
  const schema="openspec/schemas/team",file=schema+"/schema.yaml";
  cpSync(join(temp,"node_modules/@fission-ai/openspec/schemas/spec-driven"),join(root,schema),{recursive:true});
  const team=readFileSync(join(root,file),"utf8").replace("name: spec-driven","name: team");
  put(file,team);
  put(path+".openspec.yaml","schema: team\nskip_specs: true\n");
  const status=await api.read({action:"status",id});
  assert.equal(status.reasons[0]?.code,"OPENSPEC_CHANGED");
  assert.ok(status.nextActions.includes("revise"));
  assert.equal((await api.preview({action:"begin",id,unit,expected})).reasons[0].code,"OPENSPEC_CHANGED");
  const revise={action:"revise",id,expected,graph:request.graph};
  const preview=ready(await api.preview(revise));
  assert.equal(preview.scope.admission.status,"BLOCKED");
  const {before,after}=preview.schemaChange;
  assert.equal(before.schema,"spec-driven");
  assert.equal(after.schema,"team");
  assert.notEqual(before.source,after.source);
  for(const entry of [before,after]) {
    assert.equal(entry.version,"2.4.1");
    assert.equal(entry.schemaVersion,1);
    assert.equal(entry.tracks,"tasks.md");
    assert.equal(entry.tasks[0].unitId,unit);
  }
  const input={...revise,operationId:preview.operationId,digest:preview.digest};
  assert.equal((await api.apply(input)).reasons[0].code,"QUORUM_MISSING");
  approve(preview.scope.target);
  put(file,team+"\n# другой источник\n");
  assert.equal((await api.apply(input)).status,"BLOCKED");
  put(file,team);
  const updated=ready(await api.apply(input));
  assert.equal(updated.stamp.revision,expected.revision+1);
  assert.equal(ready(await api.read({action:"status",id})).binding.schema,"team");
  await call(api,{action:"begin",id,unit,expected:updated.stamp});
});
