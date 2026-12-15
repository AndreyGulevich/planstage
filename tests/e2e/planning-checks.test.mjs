import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ready, request } from "../helpers/managed.mjs";
import { planningFixture } from "../helpers/planning.mjs";
import { hash, installed } from "../helpers/scenario.mjs";
import { sections } from "../helpers/sections.mjs";

// Начинаем без источника подтверждений. Все операции от planning до завершения
// выполняет публичный API из архива, установленного в tests/helpers/packed.mjs.
async function draft(policy,kinds,delivery="commit",count=1) {
  const {createPlanStage}=await installed();
  const config={planDelivery:{allowed:["direct-commit","direct-manual"],epicMerge:[]}};
  const {root,git,options,desktop,brief,candidate,respond}=await planningFixture({config});
  const plain=createPlanStage({root,...options});
  const {planning}=plain;
  respond(ready(await planning.cliCapabilities()));
  const constraints={...brief.constraints,...policy};
  const {requestId,digest}=ready(await planning.preview({...brief,constraints})).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  desktop.match();
  const data=sections(count);
  data.stages=data.stages.replace("| ST-01 | 1","| Нет | 1");
  const stageFiles=Object.fromEntries(Array.from({length:count},(_,i)=>["ST-0"+(i+1),["timer"+i+".js"]]));
  const input={constraints,candidate:{...candidate,stageFiles,sections:data,composition:{
    schema:"strict",strategy:{delivery,target:"main"},...policy}}};
  const view=ready(await planning.previewCandidate(requestId,input)).value;
  assert.equal(view.canCreate,true,JSON.stringify(view.restrictions));
  assert.deepEqual(view.warnings,kinds.map(kind=>({kind,reason:"CHECK_EVIDENCE_REQUIRED"})));
  const {id:plan,revision,linked}=ready(await planning.create(requestId,{...input,digest:view.digest})).value;
  assert.equal(linked,true);
  assert.equal(plain.locate(plan).revision,revision);

  const observed=[];
  let transform=fact=>[fact];
  const hooks={async verifyChecks(req){
    observed.push(req);
    return transform({...req,source:"ci",version:"1",result:"passed",reviewer:"bob",authors:["alice"]});
  }};
  const api=createPlanStage({root,...options,hooks});
  const m=api.managed;
  const doc={plan,revision};
  const records=[];
  const evidence=revision=>({records:records.map(r=>({...r,revision,input:r.input??revision}))});
  const publish=()=>m.publishBasis(request({...doc,evidence:evidence(doc.revision)}));
  const accept=()=>api.acceptance(plan,evidence(doc.revision));

  // У каждой операции новый operationId. Сверяем запрос к источнику независимо
  // от факта, чтобы пропуск этапа или передача неверной редакции не дали READY.
  async function matrix(action,expected,{mutation=false,independent=false}={}) {
    const target={project:"repo",plan,revision:doc.revision,...expected};
    async function run(status,reason,alter=f=>[f]) {
      observed.length=0;
      transform=f=>f.kind===target.kind && f.stage===target.stage ? alter(f) : [f];
      const out=await action();
      assert.equal(out.status,status,JSON.stringify({target,reason,out}));
      if (reason) assert.deepEqual(out.reasons,[reason]);
      assert.deepEqual(observed.find(r=>r.kind===target.kind && r.stage===target.stage),target);
      return out;
    }
    await run("UNKNOWN","CHECK_EVIDENCE_REQUIRED",()=>[]);
    if (independent) {
      await run("UNKNOWN","CHECK_EVIDENCE_REQUIRED",f=>[{...f,authors:undefined}]);
      await run("BLOCKED","SELF_REVIEW",f=>[{...f,reviewer:"alice"}]);
    }
    await run("BLOCKED","CHECK_MISMATCH",f=>[{...f,...(target.resultSha ?
      {resultSha:"0".repeat(40)}:{revision:"0".repeat(64)})}]);
    if (mutation) {
      // Для записи меняем подтверждение между первым чтением и перепроверкой.
      let reads=0;
      await run("BLOCKED","CHECK_DENIED",f=>[++reads===1?f:{...f,result:"revoked"}]);
      assert.equal(reads,2);
    } else {
      await run("READY");
      await run("BLOCKED","CHECK_DENIED",f=>[{...f,result:"revoked"}]);
    }
    return run("READY");
  }

  async function deliver(n,reviewStage=false) {
    const stage="ST-0"+n;
    let owner=ready(await m.claim(request({...doc,stage,evidence:evidence(doc.revision)})));
    const write=(input,proof)=>m.write(request({plan,stage,revision:owner.localRevision,
      assignmentVersion:owner.assignmentVersion,section:"stages",input,...(proof && {evidence:proof})}));
    for (const status of ["In progress","Review"])
      owner=ready(await write(data.stages.replace("Pending",status)));
    const manual=delivery==="manual";
    if (!manual) {
      const file=stageFiles[stage][0];
      writeFileSync(join(root,file),"export const step = "+n+";\n");
      git("add",file);
      git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm",stage);
    }
    const input=manual?undefined:git("rev-parse","HEAD");
    const result=manual?"joe | Accepted":input+" | Committed";
    const future=hash(api.locate(plan).text.replace("- | Review",result));
    const log=stage+".log",check="CHECK-0"+n;
    writeFileSync(join(root,log),check);
    records.push({plan,stage,input,check,log,digest:hash(check),author:"alice",limitations:[],
      result:"passed",source:delivery,...(manual && {name:"joe",reason:"Проверено"})});
    data.stages=data.stages.replace("- | Pending",result);
    const register=()=>write(data.stages,evidence(future));
    const expected={kind:"reviewStage",stage,...(manual?{}:{resultSha:input})};
    const saved=reviewStage?await matrix(register,{...expected,revision:future},{mutation:true}):ready(await register());
    assert.equal(saved.localRevision,future);
    ready(await m.release(request({plan,stage,assignmentVersion:saved.assignmentVersion})));
    doc.revision=future;
    if (reviewStage) await matrix(publish,expected,{mutation:true});
    else ready(await publish());
    return expected;
  }

  async function finishChecks() {
    doc.revision=ready(await m.write(request({...doc,section:"checks",
      input:data.checks.replaceAll("Pending","Passed")}))).localRevision;
    ready(await publish());
  }

  async function complete(expected) {
    const options={...doc,evidence:evidence(doc.revision),reason:"Проверено"};
    const preview=ready(await m.complete(request({...options,dryRun:true})));
    const apply=()=>m.complete(request({...options,dryRun:false,previewDigest:preview.previewDigest}));
    await matrix(apply,expected,{mutation:true});
    assert.equal(api.locate(plan).status,"completed");
  }
  return {api,m,doc,publish,accept,matrix,deliver,finishChecks,complete,plain};
}

test("review.plan — основа, повторный допуск, независимость и завершение",async()=>{
  const f=await draft({review:{plan:"required",independent:true}},["reviewPlan"]);
  const expected={kind:"reviewPlan"};
  await f.matrix(f.publish,expected,{mutation:true,independent:true});
  await f.matrix(()=>f.api.verifiedNext(f.doc.plan,undefined,{actor:"alice"}),expected);
  await f.deliver(1);
  await f.finishChecks();
  await f.complete(expected);
});

test("review.stage — основа без результата, регистрация, повторная публикация и завершение",async()=>{
  for (const delivery of ["manual","commit"]) {
    const f=await draft({review:{stage:"required"}},["reviewStage"],delivery);
    ready(await f.plain.managed.publishBasis(request(f.doc)));
    const expected=await f.deliver(1,true);
    await f.finishChecks();
    await f.complete(expected);
  }
});

test("acceptance.automated — каждый SHA либо редакция ручной поставки",async()=>{
  for (const delivery of ["manual","commit"]) {
    const f=await draft({acceptance:{automated:"required"}},["automated"],delivery,2);
    ready(await f.publish());
    const results=[await f.deliver(1),await f.deliver(2)];
    await f.finishChecks();
    if (delivery==="manual") await f.matrix(f.accept,{kind:"automated"});
    else for (const {stage,resultSha} of results)
      await f.matrix(f.accept,{kind:"automated",stage,resultSha});
  }
});

test("acceptance.manual — подтверждение редакции и оба обязательных вида по отдельности",async()=>{
  for (const both of [false,true]) {
    const acceptance={manual:"required",...(both && {automated:"required"})};
    const f=await draft({acceptance},both?["automated","manual"]:["manual"]);
    ready(await f.publish());
    const {stage,resultSha}=await f.deliver(1);
    await f.finishChecks();
    await f.matrix(f.accept,{kind:"manual"});
    if (both) await f.matrix(f.accept,{kind:"automated",stage,resultSha});
  }
});
