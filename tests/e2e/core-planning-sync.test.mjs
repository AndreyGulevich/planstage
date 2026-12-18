import test from "node:test";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {existsSync,readFileSync,mkdirSync,mkdtempSync,renameSync,rmdirSync,statSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin,temp} from "../helpers/packed.mjs";
import {installedModule} from "../helpers/openspec.mjs";
import {copy} from "../qualification/changes.mjs";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";
import {external,timer,obsolete,title,block} from "../helpers/core-archive.mjs";

const result="a".repeat(64);
const report=cases=>({passed:true,complete:true,observed:"Timer",artifact:"timer.log",limitations:"web",
  performer:"alice",selected:cases.length,executed:cases.length,failed:0,skipped:0,cases});
const web={environment:"production",platform:"chrome"};
const modified={...web,delta:"D1",scenario:"reset",observed:"60 seconds",passed:true};
const removed={...modified,delta:"D2",observed:"Handler absent",behavior:"absent"};

test("N26. Никакое событие до complete не разрешает запись правил или назначение отдельной синхронизации",async t=>{
  const {request,api,pkg,root}=await catalog(t);
  const before=snapshot(root);
  for(const event of ["manual","acceptance","delivery","stage","complete"]) await t.test(event,async()=>{
    for(const override of [{sync:event},{settings:{sync:event}},{settings:{complete:{require:["sync"]}}}]) {
      const graph={...request.graph,...override};
      const response=await api.preview({...request,graph});
      assert.equal(response.status,"BLOCKED",JSON.stringify(response));
      assert.equal(response.digest,undefined);
    }
    const command={action:"sync",id:request.id,event};
    assert.equal((await api.preview(command)).reasons[0].code,"INVALID_REQUEST");
    assert.equal((await api.apply({...command,operationId:"old",digest:result})).reasons[0].code,"INVALID_REQUEST");
    assert.deepEqual(snapshot(root),before);
  });
  assert.equal(pkg.corePlanning.applyStep,undefined);
  assert.equal(pkg.corePlanning.createRequirements,undefined);
});

test("P20 P23 P33. Во внешнем store только complete меняет обе спецификации, сохраняет соседний текст и протокол",async t=>{
  const {o,store,request,root}=await external(t);
  const {createPlanStageCore}=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  const {id}=request;
  const verifyFiles=()=>{
    assert.equal(readFileSync(join(store,timer),"utf8"),title+block);
    assert.equal(readFileSync(join(store,obsolete),"utf8"),title+block);
    assert.equal(existsSync(join(root,timer)),false);
  };
  let cases=[],runs=0;
  const runners={C:{version:"v1",targets:[web],run:()=>{runs++;return report(cases);}}};
  const open=(observations=[],patch={})=>createPlanStageCore({...o,runners,
    finishFacts:{criteria:{T:true,S:true},observations},outcomeFacts:{result},evidence:observations,
    publication:{authorize:()=>true,assess:()=>({result})},...patch});
  const api=open();
  const active=await call(api,request);
  verifyFiles();
  const step={id,action:"verify",expected:active.stamp};
  const verify=async rows=>{
    cases=rows;
    const before=runs;
    const {operationId,digest}=ready(await api.preview(step));
    assert.equal(runs,before);
    const response=await api.apply({...step,digest,operationId});
    assert.equal(runs,before+1);
    verifyFiles();
    return response;
  };
  for(const [name,rows,status] of [
    ["одинаковое имя у разных областей",[modified],"UNKNOWN"],
    ["нет прежнего сценария",[modified,{...removed,scenario:"new"}],"UNKNOWN"],
    ["сохранение вместо отсутствия",[modified,{...removed,behavior:"preserved"}],"BLOCKED"]
  ]) await t.test(name,async()=>{
    const check=await verify(rows);
    assert.equal(check.status,status,JSON.stringify(check));
    assert.equal(check.observations.length,1);
    assert.notEqual((await open(check.observations).preview({...step,action:"accept"})).status,"READY");
  });
  const {observations}=ready(await verify([modified,removed]));
  const confirmed=open(observations);
  const finished=await call(confirmed,{...step,action:"finish",unit:"T"});
  verifyFiles();
  const accept={id,expected:finished.stamp,action:"accept"};
  for(const subject of [{kind:"requirement",id:"D1"},{kind:"requirement",id:"D2"},{kind:"task",id:"T"}]) {
    const preview=ready(await confirmed.preview({...accept,subject}));
    assert.deepEqual(preview.decision.basis.subject,subject);
    assert.equal(preview.decision.basis.checks.length,subject.kind==="task"?0:2,subject.id);
  }
  const accepted=await call(confirmed,accept);
  verifyFiles();
  const complete={action:"complete",id,expected:accepted.stamp};
  const {digest,operationId,bundle}=ready(await confirmed.preview(complete));
  const command={...complete,digest,operationId};
  assert.deepEqual(bundle.specs,[{area:"api",status:"validated"},{area:"old",status:"removed"}]);
  assert.ok(bundle.deleted.includes(obsolete));
  verifyFiles();
  const corrupt=structuredClone(observations);
  corrupt[0].report.cases[0].observed="edited";
  const before=snapshot(store);
  for(const [name,client] of [
    ["отозвано чтение",open(observations,{observe:()=>({permissions:{read:false}})})],
    ["запрещено закрытие",open(observations,{authorize:()=>false})],
    ["неизвестен статус",open(observations,{authorize:()=>undefined})],
    ["нет проверки",api],["изменён отчёт",open(corrupt)],
    ["другая редакция результата",open(observations,{outcomeFacts:{result:"e".repeat(64)},
      publication:{authorize:()=>true,assess:()=>({result:"e".repeat(64)})}})]
  ]) await t.test(name,async()=>{
    const response=await client.apply(command);
    assert.notEqual(response.status,"READY");
    assert.equal(response.receipt,undefined);
    assert.deepEqual(snapshot(store),before);
  });
  writeFileSync(join(store,timer),title+block.replace("30","90"));
  const conflict=snapshot(store);
  assert.equal((await confirmed.apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(store),conflict);
  writeFileSync(join(store,timer),title+block);
  assert.deepEqual(ready(await api.read({id,action:"history"})).pending,[]);
  const closed=ready(await confirmed.apply(command));
  assert.equal(readFileSync(join(store,timer),"utf8"),title+block.replace("30","60"));
  assert.equal(existsSync(join(store,obsolete)),false);
  assert.equal(existsSync(join(root,timer)),false);
  assert.equal(existsSync(join(store,"openspec/changes",id)),false);
  assert.equal(readFileSync(join(store,bundle.archive,"saved.md"),"utf8"),title+block);
  const published=snapshot(store);
  const recover={expected:command.expected,digest,operationId};
  const denied=open(observations,{observe:()=>({permissions:{read:false}})});
  for(const reply of [await denied.apply(command),await denied.recover(recover),await denied.read({id,action:"receipt"})]) {
    assert.equal(reply.status,"BLOCKED");
    assert.doesNotMatch(JSON.stringify(reply),/Query|seconds|\.md|sha256/);
  }
  assert.deepEqual(ready(await open().recover(recover)).receipt,closed.receipt);
  assert.deepEqual(ready(await open().apply(command)).receipt,closed.receipt);
  assert.deepEqual(ready(await open().read({id,action:"receipt"})).receipt,closed.receipt);
  assert.deepEqual(snapshot(store),published);
  assert.equal(runs,4);
});

test("P32 P35 R29. Потеря ответа публикации. Другой сеанс проверяет внешнюю запись и не повторяет эффект",async t=>{
  const {activeFinish,stage,task}=await import("../helpers/core-finish.mjs");
  const {createPlanStageCore}=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  const {client,clone,stamp,root}=await activeFinish(t,{units:[stage,task("T")]});
  const base="a".repeat(40),merge="b".repeat(40),head="c".repeat(40),id=stamp.id;
  let calls=0,published,patch;
  const publication={
    authorize:()=>true,assess:()=>({result}),
    publish(origin,{before,after},route) {
      calls++;
      const paths=[...new Set([...before,...after].map(e=>e.path))].sort();
      const effects=paths.map(path=>({path,before:before.find(e=>e.path===path)?.sha256??null,
        after:after.find(e=>e.path===path)?.sha256??null}));
      published={origin,target:route.target,base:route.base,reference:"mr-71",merge,head,effects,
        integrated:true,reviewed:true,complete:true,diffVerified:true,activeAbsent:true};
      throw Error("Ответ утрачен");
    },
    observe:()=>({status:"READY",value:{...published,...patch}})
  };
  const open=(o,revision,extra={})=>createPlanStageCore({...o,projectBinding:{...o.projectBinding,branch:"main"},
    outcomeFacts:{result,targetHeads:{main:revision}},publication,...extra});
  const first=open(client("first"),base);
  const {stamp:expected}=await call(first,{id,action:"finish",expected:stamp,unit:"T"});
  const next=clone("second"),other=open(next,head);
  const input={action:"complete",id,expected};
  const {operationId,digest,bundle}=ready(await first.preview(input));
  const command={...input,operationId,digest};
  const key={expected,operationId,digest};
  const files=()=>snapshot(join(root,"openspec"));
  const before=files();
  assert.equal((await first.apply(command)).status,"UNKNOWN");
  assert.equal(calls,1);
  assert.deepEqual(published.origin,key);
  assert.equal(published.target,"main");
  assert.equal(published.base,base);
  assert.ok(published.effects.some(e=>e.path===bundle.archive+"/tasks.md"&&e.after));
  const pending=ready(await other.read({action:"history",id})).pending;
  assert.equal(pending.length,1);
  assert.equal(pending[0].operationId,operationId);
  assert.equal(pending[0].digest,digest);
  for(const [name,fields,status] of [
    ["другая операция",{origin:{...key,operationId:"different"}},"BLOCKED"],
    ["другое основание",{origin:{...key,digest:"f".repeat(64)}},"BLOCKED"],
    ["другая цель",{target:"topic"},"BLOCKED"],["другая база",{base:head},"BLOCKED"],
    ["нет архива",{effects:published.effects.filter(e=>!e.path.startsWith(bundle.archive))},"UNKNOWN"],
    ["нет удаления",{effects:published.effects.filter(e=>e.after!==null)},"UNKNOWN"],
    ["сохранена активная копия",{activeAbsent:false},"UNKNOWN"],
    ["нет подтверждения",{complete:false},"UNKNOWN"],["другая разница",{diffVerified:false},"BLOCKED"],
    ["ревью отклонено",{reviewed:false},"BLOCKED"],["неизвестно ревью",{reviewed:undefined},"UNKNOWN"]
  ]) await t.test(name,async()=>{
    patch=fields;
    const recovery=await other.recover(key);
    assert.equal(recovery.status,status,JSON.stringify(recovery.reasons));
    assert.equal(recovery.receipt,undefined);
    assert.equal((await other.read({action:"receipt",id})).status,"UNKNOWN");
    assert.equal(calls,1);
  });
  patch={};
  const denied=open(next,head,{observe:()=>({permissions:{recover:false}})});
  assert.equal((await denied.recover(key)).status,"BLOCKED");
  // Уже опубликованное изменение доступно для повторной проверки
  // только при совпадении текущего наблюдения с журналом.
  const changed=open(next,head,{publication:{...publication,assess:()=>({result,build:"changed"})}});
  assert.equal((await changed.recover(key)).reasons[0].code,"PUBLICATION_RESULT");
  const verify={action:"verify",id,expected};
  const retry=ready(await changed.preview(verify));
  patch={head:"d".repeat(40)};
  assert.equal((await changed.apply({...verify,operationId:retry.operationId,digest:retry.digest})).reasons[0].code,
    "PUBLICATION_HEAD");
  patch={};
  const recovered=ready(await other.recover(key));
  assert.deepEqual(ready(await other.recover(key)).receipt,recovered.receipt);
  assert.deepEqual(ready(await other.apply(command)).receipt,recovered.receipt);
  const history=ready(await other.read({action:"history",id}));
  assert.deepEqual(history.pending,[]);
  assert.equal(history.events.filter(e=>e.type==="complete").length,1);
  assert.equal(history.events.at(-1).receipt.sha256,recovered.receipt.sha256);
  assert.deepEqual(files(),before);
  assert.equal(calls,1);
});

test("P42. TypeScript-потребитель передаёт ключ публикации из status в recover",()=>{
  const cwd=mkdtempSync(join(temp,"p42-types-"));
  writeFileSync(join(cwd,"consumer.mts"),`
    import {createPlanStageCore, type CoreRecovery, type RegistrationState} from "planstage";
    const api=createPlanStageCore({root:"."});
    const id="timer";
    const status=await api.read({id,action:"status"});
    const item=status.pending?.[0];
    if(item?.phase==="preparing") {
      const expected:RegistrationState=item.expected;
      const action:undefined=item.action;
      // @ts-expect-error До окончания регистрации ещё нет Stamp.
      await api.recover(item);
    }
    if(item?.stage==="published") {
      const key:CoreRecovery=item;
      await api.recover(item);
      const event=(await api.read({id,action:"history"})).events?.find(e=>e.type==="accept");
      if(event?.publication) {
        const sha:string=event.publication.sha256;
        const same:boolean=event.publication.operationId===key.operationId && event.publication.digest===key.digest;
      }
    }
  `);
  execFileSync(process.execPath,[join(import.meta.dirname,"../../node_modules/typescript/bin/tsc"),
    "--module","NodeNext","--target","es2022","--strict","--noEmit","consumer.mts"],{cwd,encoding:"utf8"});
});

for(const [manual,requireFresh] of [[false,false],[true,false],[true,true]]) test("P42. После публикации "+(requireFresh?
  "fresh требует нового запуска и ручной приёмки":manual?
  "новая сборка требует новой приёмки":"изменившиеся входы требуют повторной проверки"),async()=>{
  const {createPlanStageCore}=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  const cwd=mkdtempSync(join(temp,"p42-"));
  const {request,options}=copy(cwd,"openspec").prepare("ADDED");
  const {id}=request;
  // Область без paths охватывает всё дерево, в том числе изменившуюся спецификацию.
  request.graph=structuredClone(request.graph);
  delete request.graph.units[0].paths;
  if(requireFresh) request.graph.checks[0].fresh=true;
  request.graph.settings={checks:{exactBuild:true},acceptance:{mode:manual?"manual":"none"}};
  const spec=join(cwd,"openspec/specs/session/spec.md");
  const builds=[];
  let fail=false;
  const run=options.runners.C.run;
  options.runners.C.run=input=>{
    const build=input.inputs.build;
    builds.push(build);
    return {...run(input),build,...(fail && {passed:false,failed:1})};
  };
  const initial={...options.outcomeFacts,build:"A"};
  options.outcomeFacts={...initial,acceptancesComplete:true};
  let reassessment;
  options.publication.assess=(_req,_bundle,published)=>manual&&published?
    {...initial,build:"B",reassessment}:initial;
  const open=(observations=[],votes=[],extra={})=>createPlanStageCore({...options,
    evidence:[...observations,...votes],finishFacts:{...options.finishFacts,observations},...extra});
  const api=open();
  const draft=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:draft.stamp});
  let {observations}=await call(api,{id,action:"verify",expected:active.stamp});
  const {stamp:expected}=await call(open(observations),{id,action:"finish",unit:"S",expected:active.stamp});
  const accept={id,action:"accept",expected},verify={id,action:"verify",expected};
  const vote=target=>({kind:"acceptance",type:"acceptance",subject:{kind:"plan",id},target,
    decision:"approved",principal:"bob",source:"user",id:"bob",authorized:true,revoked:false,
    complete:true,observedAt:new Date().toISOString()});
  const dir=join(cwd,"openspec/changes",id);
  if(!manual) {
    const archives=join(cwd,"openspec/changes/archive"),direct=join(archives,id);
    mkdirSync(archives);
    renameSync(dir,direct);
    for(const input of [verify,accept]) assert.equal((await api.preview(input)).reasons[0].code,"DIRECT_ARCHIVE");
    renameSync(direct,dir);
    rmdirSync(archives);
  }
  if(requireFresh) {
    const prior=await open(observations).preview(accept);
    assert.ok(prior.reasons.some(r=>r.code==="FRESH_REQUIRED"));
    observations=(await call(api,verify)).observations;
  }
  const votes=manual?[vote((await open(observations).preview(accept)).target)]:[];
  const confirmed=open(observations,votes);
  const complete={action:"complete",id,expected};
  const {operationId,digest,bundle}=ready(await confirmed.preview(complete));
  const key={expected,operationId,digest};
  const command={...complete,...key};
  assert.doesNotMatch(readFileSync(spec,"utf8"),/SHALL wait 30/);
  const pending=await confirmed.apply(command);
  assert.ok(pending.reasons.some(r=>r.code==="INPUT_CHANGED"),JSON.stringify(pending.reasons));
  if(!manual) assert.equal(pending.status,"UNKNOWN");
  assert.match(readFileSync(spec,"utf8"),/SHALL wait 30/);
  const files=()=>bundle.after.map(({path})=>statSync(join(cwd,path),{bigint:true}).ctimeNs);
  const identities=files(),published=snapshot(join(cwd,"openspec"));
  assert.equal((await confirmed.recover(key)).receipt,undefined);
  assert.equal((await api.read({id,action:"receipt"})).status,"UNKNOWN");
  const firstBuilds=requireFresh?["A","A"]:["A"];
  assert.deepEqual(builds,firstBuilds);
  const checks=ready(await confirmed.read({id,action:"checks"}));
  assert.equal(checks.decision.status,"UNKNOWN");
  assert.ok(checks.decision.reasons.some(r=>r.code==="INPUT_CHANGED"));
  const preview=ready(await api.preview(verify));
  const status=ready(await api.read({id,action:"status"}));
  assert.ok(status.nextActions.includes("verify"));
  assert.equal(status.pending[0].operationId,operationId);
  const retry={...verify,operationId:preview.operationId,digest:preview.digest};
  mkdirSync(dir);
  assert.equal((await api.apply(retry)).status,"BLOCKED");
  rmdirSync(dir);
  assert.equal((await open([],[],{observe:()=>({permissions:{verify:false}})}).apply(retry)).status,"BLOCKED");
  let fresh=ready(await api.apply(retry)).observations;
  assert.notEqual(fresh[0].input,observations[0].input);
  assert.deepEqual(builds,[...firstBuilds,manual?"B":"A"]);
  if(requireFresh) {
    // Даже при прежнем stamp и тех же входах нельзя выбрать удобный
    // успех, если уже есть новый запуск с отказом.
    const other=open([],[],{actor:{...options.actor,session:"other"}});
    const rejected=ready(await other.preview(verify));
    const failedKey={expected,operationId:rejected.operationId,digest:rejected.digest};
    const {policyProof}=await import(pathToFileURL(join(bin,"../../dist/index.js")));
    const {createStateClient}=await installedModule("kernel/revisions");
    const state=createStateClient({root:options.root,project:expected.project,store:expected.store,
      policyHash:policyProof(options,{version:4,project:expected.project})});
    const votes=[vote((await open(fresh).preview(accept)).target)];
    const approval=ready(await open(fresh,votes).preview(accept));
    // Между чтением истории и версией реестра другой сеанс уже
    // зарегистрировал отрицательный итог проверки той же публикации.
    let failure;
    const racing=open(fresh,votes,{state:{...state,inspect:async stamp=>{
      const current=await state.inspect(stamp);
      if(!failure) {
        fail=true;
        failure=await other.apply({...verify,...failedKey});
        fail=false;
      }
      return current;
    }}});
    const staleApproval=await racing.apply({...accept,operationId:approval.operationId,digest:approval.digest});
    assert.equal(failure.status,"BLOCKED");
    assert.equal(staleApproval.status,"BLOCKED");
    assert.equal(staleApproval.reasons[0].code,"STALE_PROJECT");
    assert.ok(!ready(await api.read({id,action:"history"})).events.some(e=>e.type==="accept"));
    const runs=builds.length;
    assert.deepEqual(await other.apply({...verify,...failedKey}),failure);
    assert.equal((await api.recover(failedKey)).status,"BLOCKED");
    assert.equal(builds.length,runs);
    const old=await open(fresh).preview(accept);
    assert.ok(old.reasons.some(r=>r.code==="FRESH_REQUIRED"));
    const stale=await open(fresh).recover(key);
    assert.ok(stale.reasons.some(r=>r.code==="FRESH_REQUIRED"));
    const latest=await call(open(failure.observations),verify);
    assert.equal(latest.observations[0].input,fresh[0].input);
    assert.notEqual(latest.observations[0].operationId,fresh[0].operationId);
    fresh=latest.observations;
  }
  const corrupt=structuredClone(fresh);
  corrupt[0].report.cases[0].observed="edited";
  assert.notEqual((await open(corrupt,votes).recover(key)).status,"READY");
  let next=open(fresh),replay;
  if(manual) {
    const refused=await open(fresh,votes).preview(accept);
    assert.ok(refused.reasons.some(r=>r.code==="QUORUM_MISSING"),JSON.stringify(refused.reasons));
    assert.notEqual(refused.target,votes[0].target);
    next=open(fresh,[vote(refused.target)]);
    const preview=ready(await next.preview(accept));
    const keyAccept={expected,operationId:preview.operationId,digest:preview.digest};
    const denied=open(fresh,[vote(refused.target)],{authorize:()=>false});
    assert.equal((await denied.apply({...accept,...keyAccept})).status,"BLOCKED");
    const accepted=ready(await next.apply({...accept,...keyAccept}));
    replay=async()=>{
      const repeat={...accept,...keyAccept};
      assert.deepEqual(ready(await next.apply(repeat)),accepted);
      assert.deepEqual(ready(await api.apply(repeat)),accepted);
      assert.equal((await api.apply({...repeat,subject:{kind:"stage",id:"S"}})).reasons[0].code,"OPERATION_CONFLICT");
      assert.equal((await api.apply({...repeat,digest:"e".repeat(64)})).reasons[0].code,"OPERATION_CONFLICT");
      assert.equal((await open([],[],{actor:{...options.actor,id:"bob"}}).apply(repeat)).reasons[0].code,"OPERATION_CONFLICT");
      assert.equal((await open([],[],{observe:()=>({permissions:{read:false}})}).apply(repeat)).status,"BLOCKED");
    };
    await replay();
    assert.deepEqual(ready(await api.recover(keyAccept)).stamp,expected);
    assert.deepEqual(accepted.stamp,expected);
    assert.equal(accepted.decision.basis.target,refused.target);
    assert.equal((await next.recover(key)).reasons[0].code,"PUBLICATION_RESULT");
    reassessment={verified:true,target:refused.target,sha256:result};
    assert.equal((await open(fresh,votes).recover(key)).status,"BLOCKED");
  }
  const {receipt}=ready(await next.recover(status.pending[0]));
  if(replay) await replay();
  assert.match(receipt.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(ready(await api.recover(key)).receipt,receipt);
  assert.deepEqual(ready(await api.apply(command)).receipt,receipt);
  const history=ready(await api.read({id,action:"history"}));
  assert.deepEqual(history.pending,[]);
  assert.equal(history.events.filter(e=>e.type==="accept").length,Number(manual));
  if(manual) assert.equal(history.events.at(-2).publication.operationId,operationId);
  assert.equal(history.events.filter(e=>e.type==="complete").length,1);
  assert.deepEqual(files(),identities);
  assert.deepEqual(snapshot(join(cwd,"openspec")),published);
});

for(const together of [true,false]) test(together?
  "P41 MR и приёмка первого этапа сохраняют требования до завершения второго":
  "P41 два изменения публикуются отдельно",async t=>{
  const {id,root,put,open}=await catalog(t);
  const api="openspec/specs/api/spec.md",ui="openspec/specs/ui/spec.md";
  const before=title+block,after=title+block.replace("30","60");
  const read=path=>readFileSync(join(root,path),"utf8");
  const setup=(name,area)=>{
    const dir="openspec/changes/"+name+"/";
    put(dir+".openspec.yaml","schema: spec-driven\n");
    put(dir+"design.md","## Context\nCatalog API design\n");
    put(dir+"proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n"+
      "\n## Capabilities\n\n### Modified Capabilities\n- `"+area+"`: Update timer\n");
    put(dir+"tasks.md","## 1. Work\n- [ ] 1.1 A Extend timeout\n"+(together?"- [ ] 1.2 B Integrate UI\n":""));
    put(dir+"specs/"+area+"/spec.md","## MODIFIED Requirements\n\n"+block.replace("30","60"));
    const units=(together?["A","B"]:["A"]).map(id=>({id,kind:"stage",criterion:"Updated",paths:["src/"+id]}));
    const delivery={strategy:"stage",provider:"gitlab",server:"git.example.invalid",target:"main"};
    const graph={units,preparation:{areas:[{area}]},checks:[{id:"C",unit:"A",type:"contract",required:true}],
      requirements:[{id:"D1",area,name:"Query",rule:"query",operation:"MODIFIED",units:["A"],checks:["C"]}],
      ...(together&&{settings:{delivery}})};
    return {action:"attach",id:name,graph};
  };
  const head="b".repeat(40);
  async function accept(input) {
    const {id,graph}=input;
    const facts={result,targetHeads:{main:head}};
    const client=(observations=[],extra=[])=>open({runners:{C:{version:"1",targets:[web],run:()=>report([modified])}},
      outcomeFacts:facts,finishFacts:{criteria:{A:true},observations},evidence:[...observations,...extra],
      publication:{authorize:()=>true,assess:()=>facts}});
    const core=client();
    const draft=await call(core,input);
    const active=await call(core,{id,action:"activate",expected:draft.stamp});
    const {observations}=await call(core,{id,action:"verify",expected:active.stamp});
    const done=await call(client(observations),{id,action:"finish",unit:"A",expected:active.stamp});
    const first={id,action:"accept",subject:{kind:"stage",id:"A"},expected:done.stamp};
    const evidence=[];
    if(graph.settings) {
      const current=client(observations);
      const {parts,status}=await current.read({id,action:"delivery"});
      assert.equal(status,"UNKNOWN");
      const part=parts.find(row=>row.id==="A");
      evidence.push({kind:"delivery",id:"mr-71",source:"gitlab",server:"git.example.invalid",part:"A",target:"main",
        basis:part.basis,units:part.units,results:part.results,author:"alice",authorVerified:true,input:"a".repeat(40),
        output:head,authorized:true,complete:true,revoked:false,observedAt:new Date().toISOString(),
        preserved:true,integrated:true,reachable:true});
      const pending=await client(observations,evidence).read({id,action:"delivery"});
      assert.deepEqual(pending.reasons.map(row=>row.target),["B"]);
    }
    const confirmed=client(observations,evidence);
    const accepted=await call(confirmed,first);
    assert.deepEqual(accepted.decision.basis.subject,first.subject);
    if(together) assert.deepEqual(accepted.decision.basis.deliveries.map(r=>r.id),["mr-71"]);
    return {confirmed,complete:{id,action:"complete",expected:accepted.stamp}};
  }
  put(api,before);
  put(ui,before);
  if(together) {
    const combined=await accept(setup(id,"api"));
    assert.notEqual((await combined.confirmed.preview(combined.complete)).status,"READY");
    assert.equal(read(api),before);
    assert.equal(read(ui),before);
    return;
  }
  // Два самостоятельных изменения того же проекта имеют разные графы и протоколы.
  const receipts=[];
  for(const area of ["api","ui"]) {
    const single=await accept(setup(area==="api"?id:"update-ui",area));
    const closed=await call(single.confirmed,single.complete);
    receipts.push(closed.receipt.id);
    assert.equal(read(api),after);
    assert.equal(read(ui),area==="api"?before:after);
  }
  assert.equal(new Set(receipts).size,2);
});
