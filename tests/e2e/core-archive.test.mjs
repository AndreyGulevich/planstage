import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {activeFinish,ready,stage,task} from "../helpers/core-finish.mjs";

import {timer,obsolete,title,block,external} from "../helpers/core-archive.mjs";

const {resolveBinding}=await installedModule("application/core-root");
const {prepareRevision,applyRevision}=await installedModule("kernel/planning/updates");
const {prepareFinish,applyFinish}=await installedModule("application/core-actions");
const {sha256}=await installedModule("kernel/hash");
const load=()=>installedModule("application/core-archive");
const write=(path,data)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,data);
};
const snapshot=(...roots)=>roots.flatMap(root=>readdirSync(root,{recursive:true,withFileTypes:true}).map(e=>{
  const path=join(e.parentPath,e.name);
  return [path,e.isFile()?sha256(readFileSync(path)):null];
})).sort(([a],[b])=>a.localeCompare(b));
const fail=(result,code,status="BLOCKED")=>{
  assert.equal(result.status,status,JSON.stringify(result.reasons));
  assert.ok(result.reasons.some(r=>r.code===code),JSON.stringify(result.reasons));
};
const finish=async(o,expected,unit)=>ready(await applyFinish(o,ready(await prepareFinish(o,{expected,unit})))).stamp;
const binding=async(o,{id})=>ready(await resolveBinding(o,{id}));
test("P20 P26 P33 две области внешнего store, удаление и правка, независимый повтор и коллизия",async t=>{
  const {o,root,store,request}=await external(t);
  const p=ready(await prepareRevision(o,request));
  const active=ready(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}));
  const stamp=await finish(o,active.stamp,"T");
  const b=await binding(o,stamp);
  const originalBefore=snapshot(root,store);
  const {previewArchive,prepareArchive}=await load();
  const bundle=ready(await previewArchive(b,stamp));
  assert.deepEqual(snapshot(root,store),originalBefore);
  assert.deepEqual(bundle.specs,[{area:"api",status:"validated"},{area:"old",status:"removed"}]);
  assert.ok(bundle.deleted.includes(obsolete));
  assert.ok(bundle.added.includes(bundle.archive+"/saved.md"));
  assert.ok(bundle.before.some(e=>e.path===timer && e.sha256===sha256(title+block)));
  assert.equal(bundle.after.some(e=>e.path===obsolete),false);
  const prepared=ready(await prepareArchive(b,stamp,o));
  assert.deepEqual(prepared.bundle,bundle);
  assert.ok(prepared.after[timer].toString().includes("60 seconds"));
  assert.ok(prepared.after[timer].toString().includes("Keep this user text"));
  assert.deepEqual(snapshot(root,store),originalBefore);
  write(join(store,timer),title+block.replace("30","45"));
  fail(await previewArchive(b,stamp),"RULE_CONFLICT");
  write(join(store,timer),title+block);
  mkdirSync(join(store,bundle.archive),{recursive:true});
  const occupied=snapshot(root,store);
  fail(await previewArchive(b,stamp),"ARCHIVE_TARGET_EXISTS");
  assert.deepEqual(snapshot(root,store),occupied);
  write(join(root,"openspec/config.yaml"),"store: wrong\n");
  fail(await previewArchive(b,stamp),"OPENSPEC_BINDING");
});

test("P38 до активации обязательность известна, уведомление об открытых пунктах не заменяет проверку",async t=>{
  const {o,request}=await external(t);
  delete o.archiveFacts;
  fail(await prepareRevision(o,request),"ARCHIVE_POLICY","UNKNOWN");
});

const schema={name:"team",version:1,description:"Work",artifacts:[{
  id:"worklist",description:"Work",generates:"work/*.md",template:"list.md",requires:[]}],
  apply:{tracks:"work/*.md",requires:["worklist"]}};
for(const required of [true,false]) test("P38 несколько файлов, пропуск, старые архивы и пропавшая схема, required="+required,async t=>{
  const units=[{...stage,sourcePath:"work/api.md"},task("T-01",{sourcePath:"work/ui.md",required:false})];
  const {client,root,stamp}=await activeFinish(t,{units,rows:units,schema,archiveRequired:required});
  const o=client("a");
  const initial=await finish(o,stamp,"S");
  const b=await binding(o,initial);
  const {previewArchive}=await load();
  o.archiveFacts={required:false,skips:{"T-01":"Future change"},obligations:[]};
  const old=join(root,"openspec/changes/archive/2024-01-02-other/tasks.md");
  write(old,"- [ ] Previous task\n");
  const original=snapshot(root);
  const result=await previewArchive(b,initial);
  assert.deepEqual(snapshot(root),original);
  if(required) {
    fail(result,"ARCHIVE_OPEN_TASK");
    fail(result,"ARCHIVE_PREVIOUS");
  } else {
    const bundle=ready(result);
    assert.deepEqual(bundle.skips,{"T-01":"Future change"});
    assert.equal(bundle.archived.filter(v=>!v.valid).length,2);
    assert.equal(bundle.skipSpecs,true);
    o.archiveFacts.obligations=["T-01"];
    fail(await previewArchive(b,initial),"ARCHIVE_OBLIGATION");
    o.archiveFacts.skips={};
    o.archiveFacts.obligations=[];
    fail(await previewArchive(b,initial),"ARCHIVE_OPEN_TASK");
  }
  rmSync(join(root,"openspec/schemas/team/schema.yaml"));
  const missing=snapshot(root);
  fail(await previewArchive(b,initial),"OPENSPEC_BINDING");
  assert.deepEqual(snapshot(root),missing);
  assert.deepEqual(ready(await o.state.read(initial)),initial);
  assert.equal(ready(await o.state.snapshot(ready(await o.state.inspect(initial)).events.find(e=>e.type==="activate").snapshot)).choice.proof.schema,"team");
});

test("Смена местной даты, ссылка, обязательная задача, иной снимок и прежний архив",async t=>{
  const {client,stamp,root}=await activeFinish(t,{units:[stage],rows:[stage]});
  const o=client("a");
  const b=await binding(o,stamp);
  const {previewArchive}=await load();
  fail(await previewArchive(b,stamp),"ARCHIVE_OPEN_TASK");
  const done=await finish(o,stamp,"S");
  fail(await previewArchive(b,stamp),"STALE_REVISION");
  const date=new Date();
  date.setDate(date.getDate()+1);
  o.now=()=>date;
  fail(await previewArchive(b,done),"ARCHIVE_CHANGED");
  delete o.now;
  const lock=join(root,"openspec/changes/archive/.openspec-archive.lock");
  write(lock,"in use");
  const inUse=snapshot(root);
  fail(await previewArchive(b,done),"ARCHIVE_TARGET_EXISTS");
  assert.deepEqual(snapshot(root),inUse);
  rmSync(lock);
  write(join(root,"openspec/changes/archive/2020-03-04-old/tasks.md"),"- [ ] old\n");
  fail(await previewArchive(b,done),"ARCHIVE_PREVIOUS");
  symlinkSync(root,join(root,"openspec/changes/archive/outside"),"dir");
  fail(await previewArchive(b,done),"OPENSPEC_BINDING");
});

test("P25 заглушка Purpose блокирует активацию до изменения файлов",async t=>{
  const {o,root,store,request}=await external(t,"## Purpose\n<!-- draft -->");
  const original=snapshot(root,store);
  const {withVerifiedBinding}=await installedModule("application/core-root");
  const {runOpenSpec}=await installedModule("application/core-openspec");
  const {id}=request;
  const trial=ready(await withVerifiedBinding(o,{id},async({copy,home,flags})=>{
    const cli=(subject,...args)=>runOpenSpec(copy,[...args,...flags],subject,home);
    const change=await cli(id,"validate",id,"--type","change","--strict");
    const archive=await cli(id,"archive",id,"--yes");
    const result=await cli("api","validate","api","--type","spec","--strict");
    return {status:"READY",value:{change,archive,result}};
  }));
  assert.equal(ready(trial.change).items[0].valid,true);
  ready(trial.archive);
  fail(trial.result,"OPENSPEC_INVALID");
  assert.match(trial.result.reasons[0].message,/purpose/i);
  fail(await prepareRevision(o,request),"OPENSPEC_INVALID");
  assert.deepEqual(snapshot(root,store),original);
  assert.deepEqual(ready(await o.state.read(request.expected)),request.expected);
});

test("P24 P25 перенос в новую область при открытой задаче и повтор проверки при revise",async t=>{
  const {o,root,store,request}=await external(t,"## Purpose");
  const p=ready(await prepareRevision(o,request));
  assert.deepEqual(p.specEffects.map(({path,status})=>[path,status]),[[timer,"validated"],[obsolete,"removed"]]);
  assert.equal(p.specEffects[0].before,null);
  assert.equal(p.specEffects[1].after,null);
  assert.equal(p.specEffects[1].before,sha256(title+block));
  const active=ready(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}));
  const delta=join(store,"openspec/changes/catalog/specs/api/spec.md");
  const text=readFileSync(delta,"utf8");
  write(delta,text.replace("## Purpose","## Purpose\n<!-- draft -->"));
  const edited=snapshot(root,store);
  fail(await prepareRevision(o,{id:request.id,expected:active.stamp,action:"revise"}),"OPENSPEC_INVALID");
  assert.deepEqual(snapshot(root,store),edited);
  assert.deepEqual(ready(await o.state.read(active.stamp)),active.stamp);
  write(delta,text);
  const stamp=await finish(o,active.stamp,"T");
  const b=await binding(o,stamp);
  const original=snapshot(root,store);
  const {previewArchive}=await load();
  const bundle=ready(await previewArchive(b,stamp));
  assert.ok(bundle.deleted.includes(obsolete));
  assert.ok(bundle.added.includes(timer));
  assert.equal(bundle.deltas.find(d=>d.id==="D2").move,"D1");
  assert.deepEqual(snapshot(root,store),original);
});

test("P25 после просмотра меняется Purpose действующей области, повтор при подтверждении",async t=>{
  const {o,root,store,request}=await external(t);
  const p=ready(await prepareRevision(o,request));
  write(join(store,timer),title.replace("Keep this","TBD: Keep this")+block);
  const original=snapshot(root,store);
  fail(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}),"OPENSPEC_INVALID");
  assert.deepEqual(snapshot(root,store),original);
});

test("N18 пропуск A запрещён при сохранённой зависимости выполненной B или обязательстве",async()=>{
  const {checkArchived}=await installedModule("kernel/planning/sync");
  const plan={tasks:[{unitId:"A",done:false},{unitId:"B",done:true}],
    units:[stage,task("A",{required:false}),task("B",{required:false,dependsOn:["A"]})],
    effective:{obligations:{checks:[]}},archiveRequired:false};
  const facts={required:false,skips:{A:"optional",B:"optional"},obligations:[]};
  const check=()=>checkArchived(plan,plan,[],"history",facts);
  fail(check(),"ARCHIVE_OBLIGATION");
  plan.tasks[1].done=false;
  facts.obligations=["B"];
  fail(check(),"ARCHIVE_OBLIGATION");
  facts.obligations=[];
  plan.effective.obligations.checks.push({unit:"A",required:true});
  fail(check(),"ARCHIVE_OBLIGATION");
});

test("P38 успех validate --archived не скрывает пропущенный CLI пункт",async()=>{
  const {checkArchived}=await installedModule("kernel/planning/sync");
  const plan={tasks:[{unitId:"T",done:false}],units:[task("T",{required:false})]};
  const result=checkArchived(plan,{archiveRequired:true},[{id:"history",valid:true,issues:[]}],"history",
    {required:true,skips:{T:"Future"},obligations:[]});
  fail(result,"ARCHIVE_OPEN_TASK");
});

async function prepared(t) {
  const {previewClosure,advanceClosure}=await installedModule("kernel/closure");
  const {runCoverage}=await installedModule("application/core-extension-results");
  const {o,store,request}=await external(t);
  const p=ready(await prepareRevision(o,request));
  const {stamp}=ready(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}));
  const {choice}=ready(await o.state.snapshot(ready(await o.state.inspect(stamp)).events.at(-1).snapshot));
  const facts={result:sha256("shop"),build:"catalog"};
  const target={environment:"local",platform:"host"};
  const cases=["D1","D2"].map(delta=>({...target,delta,scenario:"reset",observed:"timer",passed:true,
    build:"catalog",...(delta==="D2"&&{behavior:"absent"})}));
  o.outcomeFacts=facts;
  o.finishFacts.criteria.S=true;
  o.runners={C:{version:"v1",targets:[target],run:()=>({passed:true,complete:true,observed:"timer",artifact:"run.log",
    limitations:"host",performer:"alice",selected:2,executed:2,failed:0,skipped:0,cases})}};
  const {decision,observations}=await runCoverage({...choice,stamp,facts},{...o,operationId:"test"});
  o.finishFacts.checks=ready(decision).checks;
  o.finishFacts.observations=o.evidence=observations;
  const expected=await finish(o,stamp,"T");
  o.publication={authorize:()=>true,assess:()=>facts};
  const {bundle,request:key}=ready(await previewClosure(o,expected));
  assert.equal(readFileSync(join(store,timer),"utf8"),title+block);
  assert.equal(readFileSync(join(store,obsolete),"utf8"),title+block);
  return {o,store,key,bundle,advanceClosure,choice,runCoverage};
}

test("P35 P41 P42 локальное закрытие в отдельном store, проверка поведения, удаление и правка",async t=>{
  const {o,store,key,bundle,advanceClosure}=await prepared(t);
  const closed=await advanceClosure(key,bundle,o);
  assert.equal(closed.status,"READY",JSON.stringify(closed.reasons));
  assert.match(readFileSync(join(store,timer),"utf8"),/60 seconds/);
  assert.throws(()=>readFileSync(join(store,obsolete)),{code:"ENOENT"});
  assert.equal(readFileSync(join(store,bundle.archive,"saved.md"),"utf8"),title+block);
});

test("IV-7 P33 R29 прерывание между двумя спецификациями, сверка исходной копии и остаток записи",async t=>{
  const {o,store,key,bundle,advanceClosure,choice,runCoverage}=await prepared(t);
  const {withdrawClosure}=await installedModule("kernel/closure");
  const {reconcile}=await installedModule("application/core");
  const first=join(store,timer),last=join(store,obsolete);
  const active=join(store,"openspec/changes/catalog/tasks.md");
  o.now=()=>{
    if(readFileSync(first,"utf8").includes("60 seconds")) throw Error("interrupt");
    return new Date();
  };
  fail(await advanceClosure(key,bundle,o),"STATE_UNAVAILABLE","UNKNOWN");
  delete o.now;
  assert.match(readFileSync(first,"utf8"),/60 seconds/);
  assert.equal(readFileSync(last,"utf8"),title+block);
  assert.equal(ready(await o.state.operation(key)).closure.stage,"writing");
  const original=readFileSync(active);
  write(active,"manual");
  assert.notEqual((await withdrawClosure(key,o)).status,"READY");
  assert.notEqual((await reconcile(key,o)).status,"READY");
  assert.equal(readFileSync(active,"utf8"),"manual");
  assert.equal(readFileSync(last,"utf8"),title+block);
  write(active,original);
  o.finishFacts.criteria.S=false;
  fail(await reconcile(key,o),"CRITERION_REQUIRED");
  assert.equal(ready(await o.state.operation(key)).closure.stage,"writing");
  assert.equal(readFileSync(last,"utf8"),title+block);
  assert.deepEqual(readFileSync(active),original);
  o.finishFacts.criteria.S=true;
  const previous=o.evidence[0].attempt;
  o.outcomeFacts.revoked=[previous];
  fail(await reconcile(key,o),"EVIDENCE_REVOKED");
  assert.equal(ready(await o.state.operation(key)).closure.stage,"writing");
  const repeat=await runCoverage({...choice,stamp:key.expected,facts:o.outcomeFacts},
    {...o,operationId:"repeat",after:o.evidence});
  o.finishFacts.checks=ready(repeat.decision).checks;
  o.finishFacts.observations=o.evidence=[...o.evidence,...repeat.observations];
  assert.notEqual(repeat.observations[0].attempt,previous);
  const changedFacts={...o.outcomeFacts,result:sha256("another shop")};
  const changed=await runCoverage({...choice,stamp:key.expected,facts:changedFacts},{...o,operationId:"changed"});
  const other={...o,publication:{...o.publication,assess:()=>changedFacts},outcomeFacts:changedFacts,
    evidence:changed.observations,finishFacts:{...o.finishFacts,checks:ready(changed.decision).checks,observations:changed.observations}};
  fail(await reconcile(key,other),"PUBLICATION_RESULT");
  assert.equal(ready(await o.state.operation(key)).closure.stage,"writing");
  assert.equal(readFileSync(last,"utf8"),title+block);
  assert.deepEqual(readFileSync(active),original);
  const result=ready(await reconcile(key,o));
  assert.equal(result.status,"READY");
  assert.ok(result.receipt);
  const {initial,final}=ready(await o.state.operation(key)).proof.protocol;
  assert.equal(initial.basis.target,final.basis.target);
  assert.equal(initial.basis.checks[0].attempt,previous);
  assert.equal(final.basis.checks[0].attempt,repeat.observations[0].attempt);
  assert.equal(readFileSync(join(store,bundle.archive,"tasks.md"),"utf8"),original.toString());
  assert.throws(()=>readFileSync(last),{code:"ENOENT"});
});

test("P26 последнее правило требует флаг, отдельное согласие и сверку сохранённого текста",async t=>{
  for(const retire of [false,true]) {
    const {o,root,store,request}=await external(t,"## Purpose",retire);
    const reject=async()=>{
      const before=snapshot(root,store);
      const reply=await prepareRevision(o,request);
      fail(reply,"RETIRE_CONSENT");
      assert.deepEqual(snapshot(root,store),before);
      assert.deepEqual(ready(await o.state.read(request.expected)),request.expected);
    };
    if(!retire) { await reject(); continue; }
    const [consent]=o.revisionFacts.retirements;
    consent.consent=false;
    await reject();
    consent.consent=true;
    const saved=join(store,consent.saved);
    write(saved,title.replace("user","changed")+block);
    await reject();
    write(saved,title+block);
    delete consent.saved;
    await reject();
  }
});

test("P24 P26 complete переносит последнее правило вместе с ID и проверенным поведением",async t=>{
  const {previewClosure,advanceClosure}=await installedModule("kernel/closure");
  const {runCoverage}=await installedModule("application/core-extension-results");
  const {o,store,request}=await external(t,"## Purpose");
  const p=ready(await prepareRevision(o,request));
  const {stamp}=ready(await applyRevision(o,{...request,operationId:p.operationId,digest:p.digest}));
  const {choice}=ready(await o.state.snapshot(ready(await o.state.inspect(stamp)).events.at(-1).snapshot));
  const facts=o.outcomeFacts={result:sha256("shop"),build:"catalog"};
  const target={environment:"local",platform:"host"};
  const item={...target,delta:"D1",scenario:"reset",observed:"reset in 30 seconds",passed:true,build:"catalog"};
  o.finishFacts.criteria.S=true;
  o.runners={C:{version:"v1",targets:[target],run:()=>({passed:true,complete:true,observed:"timer",artifact:"run.log",
    limitations:"host",performer:"alice",selected:1,executed:1,failed:0,skipped:0,cases:[item]})}};
  const run=operationId=>runCoverage({...choice,stamp,facts},{...o,operationId});
  item.behavior="absent";
  const bad=await run("removed");
  fail(bad.decision,"SCENARIO_FAILED");
  item.behavior="preserved";
  const {decision,observations}=await run("preserved");
  const result=ready(decision);
  assert.ok(result.confirmed.some(r=>r.delta==="D1" && r.scenario==="reset" && r.behavior==="preserved"));
  o.finishFacts.checks=result.checks;
  o.finishFacts.observations=o.evidence=observations;
  const expected=await finish(o,stamp,"T");
  o.publication={authorize:()=>true,assess:()=>facts};
  const {bundle,request:key}=ready(await previewClosure(o,expected));
  const closed=await advanceClosure(key,bundle,o);
  assert.equal(closed.status,"READY",JSON.stringify(closed.reasons));
  assert.throws(()=>readFileSync(join(store,obsolete)),{code:"ENOENT"});
  assert.equal(readFileSync(join(store,bundle.archive,"saved.md"),"utf8"),title+block);
  assert.ok(readFileSync(join(store,timer),"utf8").includes(block.trim()));
  const saved=ready(await o.state.snapshot(ready(await o.state.operation(key)).closure.prepared)).choice.bundle;
  assert.deepEqual(saved.deltas.map(d=>[d.id,d.rule,d.move,d.area]),[["D1","query","D2","api"],["D2","query","D1","old"]]);
});

test("P06 заметка при skip_specs после активации исключает перенос и сохраняется побайтно",async t=>{
  const {client,stamp,root,changeDir,put}=await activeFinish(t,{units:[stage],rows:[stage]});
  const o=client("a");
  const expected=await finish(o,stamp,"S");
  const bytes=Buffer.from("## Notes\r\nАвторский текст  \r\n");
  put("specs/notes.md",bytes);
  const before=snapshot(root);
  const {previewArchive}=await load();
  fail(await previewArchive(await binding(o,expected),expected),"CHANGE_CHANGED");
  assert.deepEqual(readFileSync(join(changeDir,"specs/notes.md")),bytes);
  assert.deepEqual(snapshot(root),before);
  assert.equal(ready(await o.state.closureReceipt(expected)),null);
});
