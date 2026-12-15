import {test} from "node:test";
import assert from "node:assert/strict";
import {checkTransition} from "../../dist/application/managed-transition.mjs";
test("Поставка и завершение без обходов",async()=>{
  for (const delivery of ["commit","manual","mr","pr"]) {
    const plan={id:"P",composition:{review:{stage:"required",independent:true},acceptance:{manual:"required",automated:"required"}},strategy:{delivery}};
    const env={project:"p"};
    const request={plan:"P",actor:"alice",stage:"ST-01"};
    const check=()=>checkTransition(env,request,plan,"register","sha");
    assert.equal((await check()).status,"UNKNOWN");
    env.verifyChecks=async r=>[{...r,source:"ci",version:"1",reviewer:"bob",authors:["alice"],result:"passed"}];
    assert.equal((await check()).status,"READY");
    env.verifyChecks=async r=>[{...r,source:"ci",version:"1",reviewer:"bob",authors:["alice"],revision:"stale",result:"passed"}];
    assert.equal((await check()).status,"BLOCKED");
    env.verifyChecks=async r=>[{...r,source:"ci",version:"1",result:r.kind==="manual"?"failed":"passed"}];
    assert.equal((await checkTransition(env,request,plan,"complete","revision")).status,"BLOCKED");
  }
});

import {execFileSync} from "node:child_process";
import {writeFileSync,readFileSync,unlinkSync,existsSync} from "node:fs";
import {join} from "node:path";
import {coordination} from "../helpers/coordination.mjs";
import {draft,request,ready} from "../helpers/managed.mjs";
import {sections} from "../helpers/sections.mjs";
import {MemoryRegistry} from "../helpers/registry.mjs";
import {revision} from "../../dist/index.js";

test("Регистрация коммита, независимое ревью и приёмка по SHA текущего документа",async()=>{
  let reviewer="alice",manual="BLOCKED";
  const registry=new MemoryRegistry();
  let version="1",revokeAfter=Infinity;
  const hooks={async verifyChecks(req) {
    if (req.kind==="manual" && manual==="UNKNOWN") throw Error("offline");
    if (req.kind==="manual" && --revokeAfter===0) manual="BLOCKED";
    return [{...req,source:"ci",version,reviewer,authors:["alice"],
      result:req.kind==="manual" && manual==="BLOCKED"?"revoked":"passed"}];
  }};
  const {m,api,root,git}=await coordination({registry,hooks});
  const feature=sections(1);
  const {limits,evidence:notes,traceability,...standard}=sections(1);
  const bugfix={...standard,reproduction:"Открыть",cause:"Ошибка",regression:"Повтор"};
  const plans=[];
  for (const [slug,initial,schema,type] of [["clock",feature,"strict","feature"],["fix",bugfix,"standard","bugfix"]]) {
    const file=slug+".mjs";
    const doc=await draft(m,{slug,sections:initial,stageFiles:{"ST-01":[file]},
      composition:{schema,type,review:{stage:"required",independent:true},acceptance:{manual:"required",automated:"required"}}});
    plans.push({doc,initial,file});
  }
  for (const {doc,initial,file} of plans) {
    reviewer="alice";
    manual="BLOCKED";
    const {plan}=doc,stage="ST-01";
    ready(await m.publishBasis(request(doc)));
    const claim=ready(await m.claim(request({...doc,stage})));
    const write=(prior,status,extra={})=>m.write(request({plan,stage,assignmentVersion:prior.assignmentVersion,
      revision:prior.localRevision,section:"stages",input:initial.stages.replace("Pending",status),...extra}));
    const progress=ready(await write(claim,"In progress"));
    const review=ready(await write(progress,"Review"));
    assert.match(review.rowDigest,/^[a-f0-9]{64}$/);
    assert.equal(review.stageDigest,undefined);

    writeFileSync(join(root,file),'import assert from "node:assert/strict";\nassert.equal(1+1,2);\nconsole.log("CHECK-01 passed");\n');
    git("add",file);
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Check timer");
    const input=git("rev-parse","HEAD");
    const output=execFileSync(process.execPath,[file],{cwd:root});
    const log=file+".log";
    writeFileSync(join(root,log),output);
    const evidence=rev=>({records:[{plan,stage,input,revision:rev,log,digest:revision(output),
      source:"commit",check:"CHECK-01",author:"alice",limitations:[],result:"passed"}]});
    const status=input+" | Committed";
    const stages=initial.stages.replace("- | Pending",status);
    const future=revision(api.locate(plan).text.replace("- | Review",status));
    const delivered={input:stages,evidence:evidence(future)};
    const direct=request({section:"stages",revision:review.localRevision,...delivered});
    assert.notEqual((await api.write(plan,direct)).status,"READY");
    assert.notEqual((await write(review,"Committed",{input:stages})).status,"READY");
    assert.notEqual((await write(review,"Committed",{...delivered,evidence:evidence(doc.revision)})).status,"READY");
    assert.equal((await write(review,"Committed",delivered)).status,"BLOCKED");
    assert.equal(api.locate(plan).revision,review.localRevision);
    reviewer="bob";
    const committed=ready(await write(review,"Committed",delivered));
    assert.equal(committed.localRevision,future);
    assert.match(committed.stageDigest,/^[a-f0-9]{64}$/);
    assert.equal(committed.stageDigest,committed.rowDigest);
    const saved=(await registry.read("repo")).operations[committed.operationId];
    assert.equal(saved.stageDigest,committed.stageDigest);
    assert.equal(saved.applied,true);

    const close=(rev,options={})=>request({plan,revision:rev,reason:"Проверено",dryRun:true,
      evidence:evidence(rev),...options});
    assert.notEqual((await m.complete(close(future))).status,"READY");
    ready(await m.release(request({plan,stage,assignmentVersion:committed.assignmentVersion})));
    assert.notEqual((await m.publishBasis(request({plan,revision:future}))).status,"READY");
    ready(await m.publishBasis(request({plan,revision:future,evidence:evidence(future)})));
    const checked=ready(await m.write(request({plan,section:"checks",input:initial.checks.replace("Pending","Passed"),
      revision:future})));
    const current=checked.localRevision;
    assert.notEqual(current,future);
    ready(await m.publishBasis(request({plan,revision:current,evidence:evidence(current)})));
    assert.equal((await api.acceptance(plan,evidence(current))).status,"BLOCKED");
    assert.equal((await m.complete(close(current))).status,"BLOCKED");
    manual="READY";
    assert.notEqual((await m.complete(close(current,{evidence:evidence(future)}))).status,"READY");
    reviewer="alice";
    assert.equal((await m.complete(close(current))).status,"BLOCKED");
    reviewer="bob";
    ready(await api.acceptance(plan,evidence(current)));
    if (file==="fix.mjs") git("switch","-qc","review-branch");
    const preview=ready(await m.complete(close(current)));
    assert.match(preview.previewDigest,/^[a-f0-9]{64}$/);
    const apply=close(current,{dryRun:false,previewDigest:preview.previewDigest});
    const index=git("ls-files","--stage");
    version="2";
    assert.equal((await m.complete(apply)).status,"BLOCKED");
    assert.notEqual(ready(await m.complete(close(current))).previewDigest,preview.previewDigest);
    version="1";
    revokeAfter=2;
    assert.equal((await m.complete(apply)).status,"BLOCKED");
    assert.equal(revokeAfter,0);
    assert.equal(api.locate(plan).revision,current);
    assert.equal((await registry.read("repo")).operations[apply.operationId],undefined);
    assert.equal(git("ls-files","--stage"),index);
    assert.equal(existsSync(join(root,preview.files.at(-1))),false);
    manual="BLOCKED";
    assert.equal((await m.complete(apply)).status,"BLOCKED");
    assert.notEqual((await api.complete(plan,apply)).status,"READY");
    assert.equal(api.locate(plan).status,"active");
    manual="READY";
    const originalApply=registry.apply.bind(registry);
    const failure=file==="fix.mjs"?"UNKNOWN":"BLOCKED";
    registry.apply=async op=>{
      const response=await originalApply(op);
      if (op.kind==="open") manual=failure;
      return response;
    };
    const delayed=close(current,{dryRun:false,previewDigest:preview.previewDigest});
    const denied=await m.complete(delayed);
    assert.equal(denied.status,failure);
    assert.equal(denied.applied,false);
    assert.deepEqual(denied.reasons,[failure==="BLOCKED"?"CHECK_DENIED":"CHECK_EVIDENCE_REQUIRED"]);
    assert.deepEqual(await m.complete(delayed),denied);
    assert.deepEqual((await registry.read("repo")).operations[delayed.operationId],denied);
    assert.equal((await m.operations()).operations.find(o=>o.operationId===delayed.operationId).state,"finished");
    assert.equal(api.locate(plan).revision,current);
    assert.equal(existsSync(join(root,preview.files.at(-1))),false);
    assert.equal((await registry.read("repo")).state.open[delayed.operationId],undefined);
    registry.apply=originalApply;
    manual="READY";
    if (file==="fix.mjs") {
      const save=registry.apply.bind(registry);
      registry.apply=async op=>{
        if (op.kind==="complete") throw Error("offline");
        return save(op);
      };
      assert.equal((await m.complete(apply)).status,"UNKNOWN");
      registry.apply=save;
      // Воспроизводим остановку перед записью последнего файла — протокола.
      const journal=JSON.parse(readFileSync(join(root,".git/agent-plan-create.json")));
      const receipt=join(root,journal.files.at(-1).path);
      unlinkSync(receipt);
      git("update-ref","refs/heads/main","HEAD~1");
      const recovery={plan,actor:"alice",operationId:apply.operationId};
      assert.equal((await m.recover(recovery)).status,"UNKNOWN");
      assert.equal(existsSync(receipt),false);
      assert.ok((await registry.read("repo")).state.open[apply.operationId]);
      git("update-ref","refs/heads/main",input);
      manual="BLOCKED";
      assert.equal((await m.recover(recovery)).status,"BLOCKED");
      assert.equal(existsSync(receipt),false);
      manual="READY";
      version="3";
      assert.equal((await m.recover(recovery)).status,"BLOCKED");
      assert.equal(existsSync(receipt),false);
      version="1";
      ready(await m.recover(recovery));
      assert.ok(existsSync(receipt));
    }
    const completed=ready(await m.complete(apply));
    assert.equal(api.locate(plan).status,"completed");
    assert.equal(api.receipt(plan).receipt.previewDigest,preview.previewDigest);
    assert.equal(api.receipt(plan).receipt.facts.find(f=>f.role==="checks").digest,completed.checksDigest);
    assert.deepEqual(await m.complete(apply),completed);
  }
});
