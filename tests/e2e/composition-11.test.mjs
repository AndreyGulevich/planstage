import {test} from "node:test";
import assert from "node:assert/strict";
import {connect,setup,draft,request,ready} from "../helpers/managed.mjs";
import {MemoryRegistry} from "../helpers/registry.mjs";
for(const registry of [undefined,new MemoryRegistry()]) test("Захват, передача и освобождение "+(registry?.source??"local"),async()=>{
  const {m}=setup({registry});
  await connect(m);
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const args={...d,stage:"ST-01"};
  const claims=["alice","bob"].map(actor=>request({...args,actor}));
  const outcomes=await Promise.all(claims.map(x=>m.claim(x)));
  assert.equal(outcomes.filter(o=>o.status==="READY").length,1,JSON.stringify(outcomes));
  const i=outcomes.findIndex(o=>o.status==="READY");
  assert.deepEqual(await m.claim(claims[i]),outcomes[i]);
  const actor=claims[i].actor,to=claims[1-i].actor;
  const old={...args,actor,assignmentVersion:outcomes[i].assignmentVersion};
  const moved=ready(await m.handoff(request({...old,to})));
  assert.equal((await m.release(request(old))).status,"BLOCKED");
  assert.equal((await m.release(request({...old,assignmentVersion:moved.assignmentVersion}))).status,"BLOCKED");
  ready(await m.release(request({...args,actor:to,assignmentVersion:moved.assignmentVersion})));
  const two=await Promise.all(["ST-01","ST-02"].map(stage=>m.claim(request({...d,stage}))));
  two.forEach(ready);
  assert.ok(two[0].assignmentVersion>moved.assignmentVersion);
});

import {writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {createPlanStage} from "../../dist/index.js";

test("Повторный захват не откатывает локальную редакцию, передача требует синхронизации",async()=>{
  const {m,api,root,git}=setup();
  await connect(m);
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const doc=api.locate(d.plan), file=join(root,doc.path);
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Basis");
  const sibling=root+"-second";
  git("worktree","add","-q","-b","other",sibling);
  const peer=createPlanStage({root:sibling}).managed;
  const a={plan:d.plan,stage:"ST-01"};
  const first=ready(await m.claim(request(a)));
  const colleague=ready(await peer.claim(request({...a,stage:"ST-02",actor:"bob"})));
  const stages=api.model(d.plan).plan.sections.stages;
  const edit={...a,assignmentVersion:first.assignmentVersion,section:"stages",revision:d.revision};
  const next=ready(await m.write(request({...edit,input:stages.replace("Pending","In progress")})));
  const change={...a,assignmentVersion:next.assignmentVersion};
  assert.notEqual((await peer.claim(request(change))).status,"READY");
  const transferred=ready(await m.handoff(request({...change,to:"bob"})));
  const second=request({...edit,actor:"bob",assignmentVersion:transferred.assignmentVersion,
    revision:next.localRevision,input:stages.replace("Pending","Review")});
  assert.notEqual((await peer.write(second)).status,"READY");
  writeFileSync(join(sibling,doc.path),readFileSync(file));
  const result=ready(await peer.write(second));
  assert.equal(result.assignmentVersion,transferred.assignmentVersion+1);
  const records=ready(await m.assignments({plan:d.plan})).assignments;
  assert.equal(records.find(s=>s.stage==="ST-02").assignmentVersion,colleague.assignmentVersion);
  writeFileSync(file,doc.text);
  ready(await m.publishBasis(request(d)));
  assert.ok(ready(await m.assignments({plan:d.plan})).assignments.every(a=>a.stale));
  assert.equal((await m.claim(request(a))).status,"BLOCKED");
  ready(await m.claim(request({...a,actor:"bob",assignmentVersion:result.assignmentVersion})));
});

import {localRegistry} from "../../dist/index.js";
for (const adapter of ["local","external"]) test("Одновременный допуск на последнем месте и при общем пути — "+adapter,async()=>{
  const {root,git}=setup();
  const registry=adapter==="local"?localRegistry(root,"repo"):new MemoryRegistry();
  const m=createPlanStage({root,registry}).managed;
  await connect(m);
  const read=registry.read.bind(registry);
  async function race(a,b,expected) {
    const gate=Promise.withResolvers();
    let count=0;
    registry.read=async project=>{
      const snapshot=await read(project);
      if (++count===2) gate.resolve();
      await gate.promise;
      return snapshot;
    };
    const pair=[request({...a,stage:"ST-01"}),request({...b,actor:"bob",stage:"ST-02"})];
    const outcomes=await Promise.all(pair.map((input,i)=>(i?peer:m).claim(input)));
    registry.read=read;
    assert.equal(outcomes.filter(o=>o.status==="READY").length,expected,JSON.stringify(outcomes));
    assert.equal(outcomes.filter(o=>o.status==="BLOCKED").length,2-expected);
    for (const [i,o] of outcomes.entries()) if (o.status==="READY")
      ready(await m.release(request({plan:pair[i].plan,stage:pair[i].stage,actor:pair[i].actor,assignmentVersion:o.assignmentVersion})));
  }
  const plan=async (slug,limit,stageFiles)=>{
    const d=await draft(m,{slug,composition:{execution:{mode:"parallel",maxParallel:limit}},stageFiles});
    ready(await m.publishBasis(request(d)));
    return d;
  };
  const one=await plan("one",1,{"ST-01":["a"],"ST-02":["b"]});
  const two=await plan("two",2,{"ST-01":["c"],"ST-02":["a"]});
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Published plans");
  const sibling=root+"-peer";
  git("worktree","add","-q","-b","peer",sibling);
  const peer=createPlanStage({root:sibling,registry}).managed;
  await race(one,one,1);
  await race(one,two,1);
  await race(two,two,2);
});

test("После конфликта подключения клон получает новый просмотр в том же реестре",async()=>{
  const registry=new MemoryRegistry();
  const a=setup({registry}), b=setup({registry});
  const args=request({mode:"declared",project:"repo"});
  const preview=ready(await a.m.enroll({...args,dryRun:true}));
  const apply=registry.apply.bind(registry);
  registry.apply=async op=>{
    registry.apply=apply;
    await connect(b.m);
    return apply(op);
  };
  const stale={...args,digest:preview.digest};
  assert.deepEqual((await a.m.enroll(stale)).reasons,["VERSION_CONFLICT"]);
  assert.notEqual((await a.m.enroll(stale)).status,"READY");
  assert.notEqual((await a.m.enroll({...args,mode:"verified",dryRun:true})).status,"READY");
  await connect(a.m);
  assert.equal((await registry.read("repo")).state.clones.length,2);
});

test("Проверка полномочий при выборе и назначении учитывает конкретный этап",async()=>{
  const authority={async verify(req) {
    return {...req,decision:req.stage==="ST-01"?"BLOCKED":"READY"};
  }};
  const {api,m}=setup({authority});
  await connect(m,"verified");
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const actor="alice";
  assert.equal((await api.next(d.plan,{actor})).next,"ST-02");
  assert.equal((await api.eligibility(d.plan,"ST-01",undefined,{actor})).status,"BLOCKED");
  assert.equal((await m.claim(request({...d,stage:"ST-01"}))).status,"BLOCKED");
  ready(await m.claim(request({...d,stage:"ST-02"})));
});

test("Явный claim позволяет возобновить освобождённый Blocked без автоматического выбора",async()=>{
  const {api,m}=setup();
  await connect(m);
  const d=await draft(m);
  ready(await m.publishBasis(request(d)));
  const stage="ST-01",plan=d.plan;
  const c=ready(await m.claim(request({...d,stage})));
  const input=api.model(plan).plan.sections.stages.replace("Pending","Blocked");
  const w=ready(await m.write(request({...d,stage,assignmentVersion:c.assignmentVersion,section:"stages",input})));
  ready(await m.release(request({plan,stage,assignmentVersion:w.assignmentVersion})));
  ready(await m.publishBasis(request({plan,revision:w.localRevision})));
  assert.equal((await api.next(plan,{actor:"bob"})).next,"ST-02");
  const resumed=ready(await m.claim(request({plan,stage,actor:"bob"})));
  ready(await m.write(request({plan,stage,actor:"bob",assignmentVersion:resumed.assignmentVersion,
    revision:w.localRevision,section:"stages",input:input.replace("Blocked","In progress")})));
});
