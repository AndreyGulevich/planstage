import {createHash} from "node:crypto";
import {installedModule,withoutGlobalOpenSpec} from "../helpers/openspec.mjs";
import {catalog,ready,call,snapshot} from "../helpers/core-public.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {delimiter,join,dirname} from "node:path";
import {execFileSync} from "node:child_process";
import {symlinkSync,cpSync,existsSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {bin,emptyProject,manifest,legacyProject} from "../helpers/packed.mjs";

test("Изоляция OpenSpec сохраняет единственный Git из того же каталога",async t=>{
  const prior=process.env.PATH;
  const {cwd}=emptyProject();
  const gitName=process.platform==="win32"?"git.exe":"git";
  const git=prior.split(delimiter).map(dir=>join(dir,gitName)).find(file=>existsSync(file));
  symlinkSync(realpathSync(git),join(cwd,gitName));
  symlinkSync(process.execPath,join(cwd,process.platform==="win32"?"openspec.exe":"openspec"));
  try {
    process.env.PATH=cwd;
    assert.equal(execFileSync("openspec",["--version"],{encoding:"utf8"}).trim(),process.version);
    await t.test("Git доступен, глобальный openspec исключён",async inner=>{
      withoutGlobalOpenSpec(inner);
      assert.throws(()=>execFileSync("openspec",["--version"]),{code:"ENOENT"});
      assert.equal(emptyProject().git("branch","--show-current"),"main");
    });
    assert.equal(process.env.PATH,cwd);
  } finally {process.env.PATH=prior;}
});

test("Установленный архив содержит оба API, типы и клиенты и не включает локальные данные",async t=>{
  withoutGlobalOpenSpec(t);
  const api=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  assert.equal(typeof api.createPlanStageCore,"function");
  assert.equal(typeof api.coreDecision.evaluateOutcome,"function");
  assert.equal(typeof api.corePlanning.compareDeltas,"function");
  assert.equal(typeof api.createCoreClient,"function");
  assert.equal(api.coreMigration,undefined);
  const files=new Set(manifest.files.map(f=>f.path));
  for (const name of ["dist/kernel/document.d.mts","dist/application/core.d.mts","dist/cli/core.mjs",
    "dist/kernel/extension-types.js","dist/kernel/extension-types.d.ts","dist/kernel/decision/axes.mjs",
    "dist/kernel/planning/authoring.mjs","dist/kernel/planning/sync.mjs","dist/kernel/planning/tracking.mjs",
    "dist/kernel/operations.mjs","dist/kernel/events.mjs","dist/kernel/layout.mjs","dist/application/core-access.mjs",
    "dist/application/core-extension-results.mjs","dist/application/core-desktop.mjs","dist/application/core-actions.mjs","dist/application/core-client.mjs",
    "skills/planstage/SKILL.md","ui/core.html","ui/core.css","ui/core.js"]) assert.ok(files.has(name),name);
  assert.ok(![...files].some(p=>/^dist\/(kernel\/legacy\/|application\/core-migration)/.test(p)));
  assert.ok(![...files].some(p=>/^(\.git|\.superpowers|\.planstage|docs|tests|src)\//.test(p)));
  for(const path of files) if(/^dist\/.+\.m?js$/.test(path)) {
    assert.ok(files.has(path.replace(/\.(m?)js$/,".d.$1ts")),path);
    await import(pathToFileURL(join(bin,"../..",path)));
  }
  const {cwd}=emptyProject();
  const copy=join(cwd,"package");
  cpSync(join(bin,"../.."),copy,{recursive:true});
  const missing=()=>[...files].filter(path=>!existsSync(join(copy,path)));
  assert.deepEqual(missing(),[]);
  const path="dist/kernel/extension-types.js";
  unlinkSync(join(copy,path));
  assert.deepEqual(missing(),[path]);
  await assert.rejects(import(pathToFileURL(join(copy,"dist/index.js"))),error=>
    error.code==="ERR_MODULE_NOT_FOUND"&&error.message.includes("extension-types.js"));
  const config=emptyProject();
  mkdirSync(join(config.cwd,"openspec/changes"),{recursive:true});
  writeFileSync(join(config.cwd,"openspec/config.yaml"),"schema: spec-driven\n");
  config.run(["init","--revision",config.run(["init","--dry-run"]).revision]);
  const client=api.createPlanStageCore({root:realpathSync(config.cwd)});
  const data={action:"create",goal:"Таймер",id:"clock"};
  const result=await call(client,data);
  assert.equal(result.generation,1);
  assert.match(readFileSync(join(config.cwd,"openspec/changes/clock/.openspec.yaml"),"utf8"),/spec-driven/);
  const old=legacyProject();
  const created=old.run(old.create);
  assert.equal(api.createPlanStage({root:old.cwd}).locate(created.id).id,created.id);
});

test("Строгий TypeScript-потребитель видит типы версии 6 и различает просмотр и запись",()=>{
  const {cwd}=emptyProject();
  writeFileSync(join(cwd,"consumer.mts"),`
    import {coreRecoveryKey, type CoreApplication, createPlanStageCore, createCoreClient, type CoreClient, createExtensions, type ExtensionByKind, type ExtensionInput, type CoreOptions, type CoreChange} from "planstage";
    const compare=(input:Extract<ExtensionInput<"requirements">,{capability:"compare"|"preview"}>)=>input.delta.rule;
    const source:ExtensionByKind["requirements"]={id:"src",kind:"requirements",version:"1",apiVersion:1,
      capabilities:["read","search","compare","preview","apply","lookup"],invoke(method,input) {
        if(input.invocation!=="provider") return {status:"UNKNOWN"};
        if(input.capability==="apply") {
          input.preview.toUpperCase();
          return {status:"READY",scopeDigest:input.scopeDigest,
            value:{status:"applied",operationId:input.operationId,fingerprint:input.fingerprint}};
        }
        if(input.capability==="read") input.rule.toUpperCase();
        if(input.capability==="compare") compare(input).toUpperCase();
        if(input.capability==="lookup") return {status:"READY",scopeDigest:input.scopeDigest,
          value:{status:"absent",operationId:input.operationId,fingerprint:input.fingerprint}};
        if(input.capability==="search") input.query.toUpperCase();
        return {status:"UNKNOWN"};
      }};
    createExtensions({modules:[source],providers:[{id:"src",kind:"requirements",capability:"search",source:"main",write:true}]});
    const checks:ExtensionByKind["checks"]={id:"tests",kind:"checks",version:"1",apiVersion:1,
      capabilities:["select","run","parse"],invoke(method,input) {
        if(input.invocation!=="provider") return {status:"UNKNOWN"};
        if(input.capability==="select") return {status:"READY",scopeDigest:input.scopeDigest,value:{selected:input.checkIds}};
        const {id,key,operationId}=input;
        if(input.capability==="run") return {status:"READY",scopeDigest:input.scopeDigest,value:{id,key,operationId,output:"ok"}};
        return {status:"READY",scopeDigest:input.scopeDigest,value:{id,key,operationId,report:{passed:true,observed:input.output}}};
      }};
    createExtensions({modules:[checks],providers:[{id:"tests",kind:"checks",capability:"select",runners:{C:{files:["code.ts"]}}}]});
    // @ts-expect-error Запуск не может быть привязкой чтения
    createExtensions({bindings:[{id:"tests",action:"status",capability:"run"}]});
    const report:ExtensionByKind["report"]={id:"report",kind:"report",version:"1",apiVersion:1,
      capabilities:["summarize","afterCreate"],permissions:[],dependencies:[],settings:{},
      invoke:async(method,input)=>{
        if(method==="afterCreate") {
          // @ts-expect-error Событие не обещает план поставщика
          input.plan.goal;
        }
        // @ts-expect-error Привязка не обещает список файлов поставщика
        input.files.map(String);
        if(input.invocation==="event") input.operationId.toUpperCase();
        if(input.invocation==="binding") input.plan.goal?.toUpperCase();
        if(input.invocation==="provider") input.files.map(String);
        return {status:"READY"};
      }};
    const template:ExtensionByKind["template"]={id:"text",kind:"template",version:"1",apiVersion:1,
      capabilities:["render"],invoke:async(method,input)=>input.invocation==="provider"?
        {status:"READY",scopeDigest:input.scopeDigest,value:{text:input.plan.goal??"Draft"}}:{status:"UNKNOWN"}};
    // @ts-expect-error Результат анализатора не является шаблоном
    const invalidTemplate:ExtensionByKind["template"]={...template,invoke:()=>({status:"READY",value:{checks:["a"]}})};
    createExtensions({modules:[template],providers:[{id:"text",kind:"template",capability:"render"}]});
    const extensions=createExtensions({modules:[report],required:["report"],
      hooks:[{id:"report-created",event:"afterCreate",module:"report",mode:"auto"}]});
    // @ts-expect-error Неизвестный вид расширения
    createExtensions({modules:[{...report,kind:"unknown"}]});
    // @ts-expect-error Модуль отчёта не подтверждает личность
    const invalid:ExtensionByKind["report"]={...report,capabilities:["identify"]};
    const options:CoreOptions={root:".",actor:{id:"alice",source:"local",session:"a",workspace:"clone"}};
    options.revisionFacts={deliveryCapabilities:{main:{preservation:true,jobs:{tests:true},allJobs:true}}};
    const app=createPlanStageCore(options);
    (await app.read({action:"doctor"})).setup?.reasons[0].message.toUpperCase();
    const settings=await app.read({action:"settings",proposedOpenSpec:"schema: spec-driven"});
    settings.affected?.map(({id,after})=>[id,after.schema,after.tasks.map(t=>t.sourcePath)]);
    const input:CoreChange={action:"create",id:"catalog",goal:"Сохранить"};
    // @ts-expect-error Список задач принадлежит OpenSpec
    const legacy:CoreChange={...input,tasks:["Записать"]};
    const client:CoreClient=createCoreClient(options);
    const history=await client.read({action:"history",id:"catalog"});
    history.continuations?.[0]?.remaining;
    declare const saved:CoreApplication;
    const restored=coreRecoveryKey(saved,history);
    if(restored) await client.recover(restored);
    for(const {expected,operationId,digest} of history.events??[]) {
      // @ts-expect-error Отпечаток события не подтверждает запрос
      await client.recover({expected,operationId,digest});
    }
    const context=(await client.read({action:"context",id:"catalog"})).context;
    const recovery=context?.recoveries?.[0]??context?.attempts?.[0]?.recoveries?.[0];
    if(recovery) await client.recover(recovery);
    // @ts-expect-error Ключ восстановления не содержит ожидаемую редакцию
    await client.recover({operationId:"one"});
    client.close();
    const r=await app.preview(input);
    if(r.status==="READY" && r.operationId && r.digest) {
      const result=await app.apply({...input,operationId:r.operationId,digest:r.digest});
      result.plan?.units.map(item=>item.id);
    }
    // @ts-expect-error Запись требует подтверждения
    await app.apply(input);
    // @ts-expect-error Это операция записи
    await app.read({action:"complete"});
  `);
  const declarations=manifest.files.filter(f=>/^dist\/.+\.d\.m?ts$/.test(f.path));
  try {
    execFileSync(process.execPath,[join(import.meta.dirname,"../../node_modules/typescript/bin/tsc"),
      "--module","NodeNext","--target","es2022","--strict","--noEmit","consumer.mts",
      ...declarations.map(f=>join(bin,"../..",f.path))],{cwd,encoding:"utf8"});
  } catch (error) {assert.fail(error.stdout||error.message);}
});

const title="# Catalog Specification\n\n## Purpose\nThe session timer protects the catalog from inactive sessions.\n\n## Requirements\n\n";
const before="### Requirement: Timer\nThe system SHALL wait 30 seconds.\n\n#### Scenario: Open\n- **WHEN** open\n- **THEN** wait\n";

const target="feature/catalog";
const spec="openspec/specs/catalog/spec.md";
const after=before.replace("30","60");

const sha=data=>createHash("sha256").update(data).digest("hex");
const host={environment:"local",platform:"host"};
const report=proof=>({passed:true,complete:true,observed:proof.observed,artifact:proof.basis,
  limitations:"local",performer:"alice",selected:1,executed:1,failed:0,skipped:0,
  procedure:proof.method,cases:[{...host,...proof,passed:true}]});

test("P17 Исследование без дельт проходит от вопроса до архива и сохраняет действующую спецификацию",async t=>{
  withoutGlobalOpenSpec(t);
  const {request,open,id,unit,root,put,path}=await catalog(t);
  put(spec,title+before);
  put(path+"proposal.md","# Change: Inspect catalog\n\n## Why\nDoes the timeout exceed 30 seconds?\n\n## What Changes\nInspect the current specification.\n");
  put(path+"tasks.md","## 1. Research\n- [ ] 1.1 Record the timeout\n");
  request.graph.noDeltaReason="Read-only study of the current rule";
  request.graph.units[0].criterion="Record timeout";
  request.graph.type="research";
  request.graph.preparation={questions:[{id:"Q",section:"proposal.md#Why",method:"Measure",
    criterion:"Record timeout",units:[unit]}]};
  const facts={result:sha("30 seconds")};
  const runners={"question:Q":{version:"1",targets:[host],run:()=>{
    const observed=readFileSync(join(root,spec),"utf8").match(/\d+ seconds/)[0];
    assert.equal(observed,"30 seconds");
    return report({question:"Q",basis:spec,method:"Measure",observed,conclusion:"Negative, timeout is "+observed+". Decline implementation."});
  }}};
  const api=open({outcomeFacts:facts,runners});
  const attached=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:attached.stamp});
  const finish={id,action:"finish",unit,expected};
  assert.equal((await api.preview(finish)).status,"UNKNOWN");
  assert.notEqual((await api.preview({action:"complete",id,expected})).status,"READY");
  const {observations}=await call(api,{id,action:"verify",expected});
  assert.match(observations[0].report.cases[0].conclusion,/Decline implementation/);
  const confirmed=open({runners,outcomeFacts:facts,evidence:observations,finishFacts:{criteria:{[unit]:true},observations},
    publication:{authorize:()=>true,assess:()=>facts}});
  const done=await call(confirmed,finish);
  const accepted=await call(confirmed,{id,action:"accept",expected:done.stamp});
  const input={id,action:"complete",expected:accepted.stamp};
  const missing=open({runners,outcomeFacts:facts,finishFacts:{criteria:{[unit]:true}},evidence:[],
    publication:{authorize:()=>true,assess:()=>facts}});
  const refused=await missing.preview(input);
  assert.equal(refused.status,"UNKNOWN",JSON.stringify(refused.reasons));
  assert.equal(refused.receipt,undefined);
  assert.equal(readFileSync(join(root,spec),"utf8"),title+before);
  const {operationId,digest,bundle}=ready(await confirmed.preview(input));
  assert.equal(bundle.skipSpecs,true);
  ready(await confirmed.apply({...input,operationId,digest}));
  assert.equal(readFileSync(join(root,spec),"utf8"),title+before);
  assert.equal(ready(await api.read({id,action:"receipt"})).generation,attached.generation);
});

function checkout(root,home) {
  function git(...args) {
    return execFileSync("git",args,{cwd:root,encoding:"utf8",
      env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file"}});
  }
  function commit(message) {
    git("add","-A");
    git("-c","user.name=Tester","-c","user.email=test@example.invalid","commit","-qm",message);
    return git("rev-parse","HEAD").trim();
  }
  function put(path,data) {
    const file=join(root,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,data);
  }
  const read=path=>readFileSync(join(root,path),"utf8");
  return {root,put,read,git,commit};
}

test("A2 A3 A5 add-catalog в двух клонах, сверка попытки, done и delivered, приёмка и потеря ответа",async t=>{
  withoutGlobalOpenSpec(t);
  const config={coordination:{registry:"shared",exclusivity:"task",limit:2},constraints:{
    review:{plan:{required:true,type:"architecture",source:"user",independent:true,quorum:1,actions:["activate"]}}}};
  const {request,id,path,root,put,options,pkg}=await catalog(t,config);
  const {localRevisionSource}=await installedModule("kernel/store");
  const {localGitEvidence}=await installedModule("kernel/decision/git");
  const {runOpenSpec}=await installedModule("application/core-openspec");
  const home=realpathSync(emptyProject().cwd);
  const base=localRevisionSource(realpathSync(emptyProject().cwd));
  let now=1_000_000;
  const source={...base,time:()=>now,compareAndSwapTimed:(version,prepare)=>base.compareAndSwapTimed(version,()=>prepare(now))};
  const repo=checkout(root,home);
  repo.git("switch","-qc",target);
  put(spec,title+before);
  put(path+".openspec.yaml","schema: spec-driven\n");
  put(path+"proposal.md","# Change: Catalog\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n"+
    "\n## Capabilities\n\n### Modified Capabilities\n- `catalog`: Update API\n");
  put(path+"specs/catalog/spec.md","## MODIFIED Requirements\n\n"+after);
  put(path+"tasks.md","## 1. Catalog\n- [ ] 1.1 API Raise timeout\n- [ ] 1.2 UI Show timeout\n- [ ] 1.3 Docs Explain timeout\n");
  const unit=(id,condition)=>({id,kind:"task",parent:"Client",criterion:"Shows timeout",paths:["src/"+id],dependsOn:[{id:"API",condition}]});
  request.graph={units:[{id:"API",kind:"stage",criterion:"Returns timeout",paths:["src/API"]},
    {id:"Client",kind:"stage",criterion:"Catalog shown"},unit("UI","delivered"),unit("Docs","done")],
    settings:{delivery:{strategy:"stage",provider:"git",target},acceptance:{mode:"manual"}},
    requirements:[{id:"D",area:"catalog",name:"Timer",operation:"MODIFIED",rule:"timer",units:["API"],checks:["C"]}],
    checks:[{id:"C",unit:"API",required:true,type:"contract"}],preparation:{areas:[{area:"catalog"}],
      decisions:[{id:"D-timeout",choice:"60 seconds",reason:"Session duration",basis:[{section:"proposal.md#Why"}],
        affects:[{kind:"delta",id:"D"}]}]}};
  const revisionFacts={authors:["alice"],authorsComplete:true,reviews:[],reviewsComplete:true};
  const api=pkg.createPlanStageCore({...options,source,revisionFacts});
  const attached=await call(api,request);
  const activation={id,action:"activate",expected:attached.stamp};
  const view=ready(await api.preview(activation));
  const activate=()=>api.apply({...activation,operationId:view.operationId,digest:view.digest});
  assert.equal((await activate()).reasons[0].code,"QUORUM_MISSING");
  revisionFacts.reviews.push({target:view.scope.target,id:"carol",principal:"carol",source:"user",type:"architecture",
    decision:"approved",authorized:true,independent:true,at:new Date().toISOString()});
  const active=ready(await activate());
  repo.commit("Catalog plan");
  const targetHeads={[target]:repo.git("rev-parse","HEAD").trim()};
  const outcomeFacts={result:sha("60"),targetHeads,acceptancesComplete:true};
  const criteria={API:true,Client:true,UI:true,Docs:true};
  function clone(session) {
    const dir=join(home,session);
    repo.git("clone","-q","--no-local",root,dir);
    const copy=checkout(dir,home);
    const actor={id:"alice",session,workspace:session};
    const runners={C:{version:"1",targets:[host],run:()=>{
      const observed=copy.read("src/API");
      assert.equal(observed,"60");
      return report({delta:"D",scenario:"Open",observed,basis:"src/API",method:"Read timeout"});
    }}};
    const client={...options,root:dir,source,actor,runners,revisionFacts,outcomeFacts,
      finishFacts:{criteria},workFacts:{targetHeads},projectBinding:{...options.projectBinding,root:dir,store:dir,branch:target}};
    const open=()=>pkg.createPlanStageCore(client);
    return {...copy,open,client};
  }
  const clones=[clone("first"),clone("second")];
  const claim={id,action:"claim",unit:"API",expected:active.stamp};
  const commands=await Promise.all(clones.map(async copy=>{
    const {operationId,digest}=ready(await copy.open().preview(claim));
    return {...claim,operationId,digest};
  }));
  const replies=await Promise.all(clones.map((copy,i)=>copy.open().apply(commands[i])));
  assert.equal(replies.filter(r=>r.status==="READY").length,1,JSON.stringify(replies));
  const winner=replies.findIndex(r=>r.status==="READY");
  const first=clones[winner],second=clones[1-winner];
  const registry=ready(await second.open().read({id,action:"registry"})).registry;
  assert.equal(registry.entries.length,1);
  assert.equal(registry.entries[0].leaseId,replies[winner].lease.leaseId);
  const act=(action,expected,unit)=>({id,action,expected,...(unit&&{unit})});
  const run=(action,expected,unit)=>call(second.open(),act(action,expected,unit));
  const started=await call(first.open(),act("begin",active.stamp,"API"));
  first.put("src/API","60");
  now=replies[winner].lease.expiresAt;
  second.client.actor.id="bob";
  const lease=await run("claim",started.stamp,"API");
  assert.notEqual(lease.lease.leaseId,replies[winner].lease.leaseId);
  const resume=act("begin",started.stamp,"API");
  const unknown=ready(await second.open().preview(resume));
  assert.equal(unknown.context.resume.status,"UNKNOWN");
  assert.equal(unknown.context.canEdit,false);
  assert.equal(unknown.context.attempts[0].id,started.attempt.id);
  assert.deepEqual(unknown.context.decisions,request.graph.preparation.decisions);
  assert.ok(unknown.context.checks.some(c=>c.id==="C" && c.required));
  assert.equal(unknown.context.verify.actor,"bob");
  const blocked=await second.open().apply({...resume,operationId:unknown.operationId,digest:unknown.digest});
  assert.equal(blocked.status,"UNKNOWN",JSON.stringify(blocked.reasons));
  assert.equal(blocked.reasons[0].code,"ATTEMPT_UNAVAILABLE");
  assert.equal(ready(await second.open().read({id,action:"history"})).events.filter(row=>row.type==="begin").length,1);
  assert.equal(existsSync(join(second.root,"src/API")),false);
  second.put("src/API",first.read("src/API"));
  second.client.inspectAttempt=row=>{
    assert.equal(row.id,started.attempt.id);
    assert.equal(second.read("src/API"),first.read("src/API"));
    return {status:"READY",value:{mode:"continue",proof:sha(first.read("src/API")),complete:true}};
  };
  await run("claim",started.stamp,"API");
  const resumed=await call(second.open(),resume);
  assert.equal(resumed.attempt.previous[0].id,started.attempt.id);
  delete second.client.inspectAttempt;
  assert.equal((await first.open().preview(act("finish",started.stamp,"API"))).status,"BLOCKED");
  const {observations}=await run("verify",resumed.stamp);
  second.client.finishFacts.observations=second.client.evidence=observations;
  const done=await run("finish",resumed.stamp,"API");
  const apiCommit=second.commit("API");
  const missing=await second.open().preview(act("claim",done.stamp,"UI"));
  assert.equal(missing.reasons[0].code,"DELIVERY_MISSING",JSON.stringify(missing.reasons));
  await run("claim",done.stamp,"Docs");
  const docs=await run("begin",done.stamp,"Docs");
  second.put("src/Docs","Timeout 60 seconds");
  const documented=await run("finish",docs.stamp,"Docs");
  const parts=(await second.open().read({id,action:"delivery"})).parts;
  assert.equal(parts.length,2);
  function integrate(commit) {
    repo.git("fetch","-q",second.root,target);
    repo.git("merge","-q","--ff-only",commit);
    targetHeads[target]=commit;
  }
  async function evidence(part,commit) {
    const git=(...args)=>repo.git(...args).trimEnd();
    const link={kind:"delivery",id:commit,part:part.id,target,author:"alice",revoked:false,authorized:true,
      basis:part.basis,units:part.units,results:part.results,paths:part.results.map(unit=>"src/"+unit)};
    const row=await localGitEvidence({git,link,now:new Date().toISOString()});
    assert.ok(row.integrated && row.preserved && row.output===targetHeads[target]);
    return row;
  }
  integrate(apiCommit);
  const apiPart=parts.find(part=>part.id==="API");
  second.client.workFacts.evidence=[await evidence(apiPart,apiCommit)];
  await run("claim",documented.stamp,"UI");
  const ui=await run("begin",documented.stamp,"UI");
  second.put("src/UI","60 seconds");
  const finished=await run("finish",ui.stamp,"UI");
  const clientCommit=second.commit("UI and docs");
  integrate(clientCommit);
  const clientPart=(await second.open().read({id,action:"delivery"})).parts.find(part=>part.id==="Client");
  const votes=[];
  async function refresh() {
    targetHeads[target]=repo.git("rev-parse",target).trim();
    const deliveries=[await evidence(apiPart,apiCommit),await evidence(clientPart,clientCommit)];
    second.client.workFacts.evidence=deliveries;
    second.client.evidence=[...observations,...deliveries,...votes];
  }
  await refresh();
  assert.equal(ready(await second.open().read({id,action:"delivery"})).proof.length,2);
  const unchangedSpec=()=>{
    assert.equal(repo.read(spec),title+before);
    for(const copy of clones) assert.equal(copy.read(spec),title+before);
  };
  unchangedSpec();
  const openspec=async args=>ready(await runOpenSpec(second.root,[...args,"--json"],id,home)).value;
  const apply=await openspec(["instructions","apply","--change",id]);
  assert.equal(apply.state,"all_done");
  assert.equal(apply.progress.complete,3);
  assert.equal((await openspec(["validate",id,"--type","change","--strict"])).items[0].valid,true);

  let published,calls=0;
  second.client.publication={
    authorize:(_,route)=>route.mode==="git" && route.target===target,
    assess:()=>outcomeFacts,
    publish(origin,bundle,route,files) {
      calls++;
      assert.equal(route.base,clientCommit);
      assert.equal(repo.read(spec),title+before);
      for(const row of bundle.before) assert.equal(sha(repo.read(row.path)),row.sha256);
      rmSync(join(root,path),{recursive:true});
      for(const row of bundle.after) repo.put(row.path,files[row.path]);
      const merge=repo.commit("Archive catalog");
      published={origin,base:route.base,target,merge,reference:merge};
      throw Error("Lost publication response");
    },
    observe() {
      const {merge,base}=published;
      const head=repo.git("rev-parse",target).trim();
      const names=repo.git("diff","--name-only","--no-renames",base,merge).trim().split("\n").sort();
      const hash=(ref,name)=>repo.git("ls-tree",ref,"--",name)?sha(repo.git("show",ref+":"+name)):null;
      const effects=names.map(path=>({path,before:hash(base,path),after:hash(head,path)}));
      return {status:"READY",value:{...published,head,effects,complete:true,reviewed:true,
        integrated:repo.git("merge-base",merge,head).trim()===merge,
        activeAbsent:!repo.git("ls-tree",head,"--",path),diffVerified:repo.git("rev-parse",merge+"^").trim()===base}};
    }
  };
  const refused=await second.open().preview(act("complete",finished.stamp));
  assert.equal(refused.status,"BLOCKED",JSON.stringify(refused.reasons));
  assert.equal(refused.reasons[0].code,"QUORUM_MISSING");
  const noReceipt=async()=>assert.equal((await second.open().read({id,action:"receipt"})).reasons[0].code,"RECEIPT_MISSING");
  await noReceipt();
  const accept=act("accept",finished.stamp);
  const pending=await second.open().preview(accept);
  votes.push({kind:"acceptance",type:"acceptance",subject:{kind:"plan",id},target:pending.target,
    decision:"approved",principal:"carol",source:"user",id:"carol",authorized:true,revoked:false,
    complete:true,observedAt:new Date().toISOString()});
  await refresh();
  ready(await second.open().preview(accept));
  unchangedSpec();
  const {stamp:expected}=await call(second.open(),accept);
  unchangedSpec();
  const close=act("complete",expected);
  const {operationId,digest,bundle}=ready(await second.open().preview(close));
  const key={operationId,digest,expected};
  assert.equal((await second.open().apply({...close,...key})).status,"UNKNOWN");
  assert.ok(published);
  assert.equal(calls,1);
  repo.put("extra","Independent update");
  repo.commit("Advance branch");
  const stale=await second.open().recover(key);
  assert.equal(stale.reasons[0].code,"PUBLICATION_HEAD",JSON.stringify(stale.reasons));
  await noReceipt();
  await refresh();
  const recovered=ready(await second.open().recover(key));
  const receipt=ready(await second.open().read({id,action:"receipt"}));
  assert.equal(receipt.generation,attached.generation);
  assert.deepEqual(recovered.receipt,receipt.receipt);
  assert.deepEqual(ready(await second.open().recover(key)).receipt,receipt.receipt);
  const events=ready(await second.open().read({id,action:"history"})).events;
  assert.deepEqual(events.filter(e=>e.type==="complete").map(e=>e.receipt),[receipt.receipt]);
  const {createStateClient}=await installedModule("kernel/revisions");
  const policy=JSON.parse(repo.read(".planstage/core.yaml"));
  const state=createStateClient({root,source,project:policy.project,store:"main",coordination:config.coordination,
    policyHash:pkg.policyProof(options,policy)});
  const {protocol}=ready(await state.operation(key)).value.proof;
  assert.equal(protocol.publication.head,targetHeads[target]);
  assert.equal(protocol.publication.merge,published.merge);
  assert.notEqual(protocol.publication.head,published.merge);
  assert.deepEqual(protocol.final.basis.deliveries.map(row=>row.head),[targetHeads[target],targetHeads[target]]);
  assert.equal(calls,1);
  assert.equal(existsSync(join(root,path)),false);
  assert.deepEqual(readdirSync(join(root,"openspec/changes/archive")),[bundle.archivedAs]);
  assert.equal(repo.read(spec),title+after);
});

test("UX-02. doctor и list отличают доступный каталог от готовности к созданию",async()=>{
  const {cwd,run}=emptyProject();
  const {createPlanStageCore}=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  const api=createPlanStageCore({root:realpathSync(cwd)});
  async function check(nextActions,missing,existing=false) {
    const before=snapshot(cwd);
    for(const action of ["doctor","list"]) {
      const result=ready(await api.read({action}));
      assert.deepEqual(run(["core",action]),result);
      if(action==="doctor"&&missing) {
        const plain=execFileSync(process.execPath,[bin,"core","doctor"],{cwd,encoding:"utf8",input:""});
        assert.match(plain,missing==="openspec"?/Настройте OpenSpec/:/planstage init --json/);
      }
      assert.deepEqual(result.nextActions,nextActions);
      assert.deepEqual(result.changes,existing?[{id:"search",managed:false}]:[]);
      assert.deepEqual(result.skipped.map(row=>row.id),existing?["old"]:[]);
      if(missing) {
        assert.equal(result.setup.status,"UNKNOWN");
        const [reason]=result.setup.reasons;
        assert.equal(reason.code,missing==="openspec"?"OPENSPEC_ROOT_MISSING":"PROJECT_MISSING");
        if(missing==="openspec") assert.doesNotMatch(reason.message,/planstage init/);
        else assert.match(reason.message,/\.planstage\/core\.yaml.*planstage init --json/);
        assert.equal(reason.message.includes("openspec/changes"),missing!=="planstage");
        if(missing!=="planstage") assert.match(reason.message,/openspec\/config\.yaml.*schema: spec-driven/);
      } else assert.equal(result.setup,undefined);
    }
    assert.deepEqual(snapshot(cwd),before);
  }
  await check([],"both");
  mkdirSync(join(cwd,"openspec"));
  await check([],"both");
  mkdirSync(join(cwd,"openspec/changes"));
  await check([],"planstage");
  writeFileSync(join(cwd,"openspec/config.yaml"),"schema: spec-driven\n");
  await check([],"planstage");
  mkdirSync(join(cwd,"openspec/changes/search"));
  mkdirSync(join(cwd,"docs/plans"),{recursive:true});
  writeFileSync(join(cwd,"docs/plans/old.md"),"# Old\n");
  await check(["status"],"planstage",true);
  rmSync(join(cwd,"openspec/changes/search"),{recursive:true});
  unlinkSync(join(cwd,"docs/plans/old.md"));
  run(["init"]);
  await check(["create"]);
  rmSync(join(cwd,"openspec/changes"),{recursive:true});
  renameSync(join(cwd,"openspec/config.yaml"),join(cwd,"openspec/config.yml"));
  await check(["create"]);
  unlinkSync(join(cwd,"openspec/config.yml"));
  await check([],"openspec");
  mkdirSync(join(cwd,"openspec/specs"));
  await check(["create"]);
});

test("UX-02. Для привязанного хранилища нужны настройки OpenSpec в самом хранилище",async t=>{
  const {root,put,open,options}=await catalog(t);
  const store=realpathSync(emptyProject().cwd);
  put("openspec/config.yaml","store: team\n");
  mkdirSync(join(store,".openspec-store"));
  writeFileSync(join(store,".openspec-store/store.yaml"),"version: 1\nid: team\n");
  mkdirSync(join(store,"openspec"));
  const api=open({openSpec:{store:{id:"team",path:store}},
    projectBinding:{...options.projectBinding,store,storeId:"team"}});
  async function check(configured) {
    const before=[snapshot(root),snapshot(store)];
    for(const action of ["doctor","list"]) {
      const result=ready(await api.read({action}));
      assert.deepEqual(result.nextActions,configured?["create"]:[]);
      if(configured) assert.equal(result.setup,undefined);
      else {
        const [reason]=result.setup.reasons;
        assert.equal(reason.code,"OPENSPEC_ROOT_MISSING");
        assert.match(reason.message,/привязанном хранилище.*openspec\/config\.yaml/);
        assert.doesNotMatch(reason.message,/planstage init/);
      }
    }
    assert.deepEqual([snapshot(root),snapshot(store)],before);
  }
  await check(false);
  mkdirSync(join(store,"openspec/changes"));
  mkdirSync(join(store,"openspec/specs"));
  await check(false);
  writeFileSync(join(store,"openspec/config.yaml"),"schema: spec-driven\n");
  await check(true);
});
