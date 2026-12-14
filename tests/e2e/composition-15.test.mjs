import {test} from "node:test";
import assert from "node:assert/strict";
import {checkTransition} from "../../dist/application/managed-transition.mjs";
test("Поставка и завершение без обходов",async()=>{
  for (const delivery of ["commit","manual","mr","pr"]) {
    const plan={id:"P",composition:{review:{stage:"required",independent:true},acceptance:{manual:"required",automated:"required"}},strategy:{delivery}};
    const env={project:"p",binding:{mode:"declared"}};
    const request={plan:"P",actor:"alice",stage:"ST-01"};
    const check=()=>checkTransition(env,request,plan,"register","sha");
    assert.equal((await check()).status,"UNKNOWN");
    env.authority={verify:async r=>({...r,actor:"bob",authors:["alice"],decision:"READY"})};
    assert.equal((await check()).status,"READY");
    env.authority={verify:async r=>({...r,actor:"bob",authors:["alice"],revision:"stale",decision:"READY"})};
    assert.equal((await check()).status,"BLOCKED");
    env.authority={verify:async r=>({...r,actor:"bob",decision:r.action==="manual"?"BLOCKED":"READY"})};
    assert.equal((await checkTransition(env,request,plan,"complete","revision")).status,"BLOCKED");
  }
});

import {execFileSync} from "node:child_process";
import {writeFileSync,readFileSync,unlinkSync,existsSync} from "node:fs";
import {join} from "node:path";
import {setup,connect,draft,request,ready} from "../helpers/managed.mjs";
import {sections} from "../helpers/sections.mjs";
import {MemoryRegistry} from "../helpers/registry.mjs";
import {revision} from "../../dist/index.js";

test("Регистрация коммита, независимое ревью и приёмка по SHA текущего документа",async()=>{
  let reviewer="alice",manual="BLOCKED";
  const registry=new MemoryRegistry();
  const authority={async verify(req) {
    return {...req,actor:req.role==="reviewer"?reviewer:"joe",authors:["alice"],
      decision:req.action==="manual"?manual:"READY"};
  }};
  const {m,api,root,git}=setup({registry,authority});
  await connect(m);
  const feature=sections(1);
  const {limits,evidence:notes,traceability,...standard}=sections(1);
  const bugfix={...standard,reproduction:"Открыть",cause:"Ошибка",regression:"Повтор"};
  const plans=[];
  for (const [slug,initial,schema,type] of [["clock",feature,"strict","feature"],["fix",bugfix,"standard","bugfix"]]) {
    const file=slug+".mjs";
    const doc=await draft(m,{slug,sections:initial,stageFiles:{"ST-01":[file]},
      composition:{schema,type,review:{stage:"required",independent:true},acceptance:{manual:"required"}}});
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
    manual="BLOCKED";
    assert.equal((await m.complete(apply)).status,"BLOCKED");
    assert.notEqual((await api.complete(plan,apply)).status,"READY");
    assert.equal(api.locate(plan).status,"active");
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
      ready(await m.recover(recovery));
      assert.ok(existsSync(receipt));
    }
    const completed=ready(await m.complete(apply));
    assert.equal(api.locate(plan).status,"completed");
    assert.equal(api.receipt(plan).receipt.previewDigest,preview.previewDigest);
    assert.deepEqual(await m.complete(apply),completed);
  }
});
