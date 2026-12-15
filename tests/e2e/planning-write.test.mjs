import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hash } from "../../dist/application/enroll.mjs";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { planningFixture } from "../helpers/planning.mjs";
import { ready } from "../helpers/managed.mjs";

async function setup({external=false,selected=false,schema="strict",strategy,epic=false}={}) {
  const config=strategy && {planDelivery:{allowed:["direct-commit","epic-commit"],epicMerge:["git"]}};
  const f=await planningFixture({external,config});
  if (selected) {
    await f.api.workspace.selectActor("alice");
    await f.refreshCli();
  }
  if (schema.endsWith("-custom")) {
    const dir=join(f.root,".planstage/schemas",schema);
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,"schema.yaml"),"version: 1\nextends: "+schema.split("-")[0]+"\nsections: {}\n");
  }
  const planning=f.api.planning;
  const constraints={...f.brief.constraints,...(strategy && {strategy})};
  const consent=ready(await planning.preview({...f.brief,constraints})).value;
  const {requestId}=consent;
  ready(await planning.send({requestId,digest:consent.digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const sections=Object.fromEntries(f.api.builder.sections({schema,type:"feature"})
    .filter(x=>x.id!=="passport").map(({id})=>[id,f.candidate.sections[id]??"Описание"]));
  if (schema.startsWith("enterprise")) {
    sections.checks="| CHECK-01 | Время | FR-01 | US-01 | ST-01 | Запланировано |\n\n- [ ] CHECK-01: Время\n- Статус — Запланировано";
    sections.details="CHECK-01. Протокол ожидается.";
  }
  const composition={schema,strategy:{delivery:"commit",target:"main",...(epic&&{epic:"timers",epicMerge:"git"})}};
  const candidate={...f.candidate,composition,sections};
  const row=()=>planningJournal(f.root).read().rows[0];
  const preview=(data=candidate)=>planning.previewCandidate(requestId,{candidate:data,constraints});
  const view=ready(await preview()).value;
  assert.equal(view.canCreate,true,JSON.stringify(view.restrictions));
  const input={constraints,candidate,digest:view.digest};
  const create=(data=input)=>planning.create(requestId,data);
  const index=view.files.find(file=>file.path.endsWith("/README.md"));
  const file=path=>join(f.root,path);
  return {...f,planning,requestId,row,preview,view,input,create,index,file};
}

function untouched(f) {
  assert.equal(existsSync(f.file(f.view.path)),false);
  assert.equal(existsSync(f.file(f.index.path))?readFileSync(f.file(f.index.path),"utf8"):null,f.index.before);
}

async function oneOperation(f,state) {
  const {attempt,actor}=f.row();
  const entries=ready(await f.m.operations()).operations;
  assert.equal(entries.length,1);
  const [entry]=entries;
  assert.equal(entry.kind,"builderCreate");
  assert.equal(entry.actor,actor);
  assert.equal(entry.operationId,attempt.operationId);
  assert.equal(entry.inputDigest,attempt.inputDigest);
  assert.equal(entry.state,state);
  return entry;
}

test("потерянный ответ builderCreate",async()=>{
  const f=await setup();
  const child=spawnSync(process.execPath,[join(import.meta.dirname,"../helpers/planning-interrupt.mjs")],{
    input:JSON.stringify({root:f.root,requestId:f.requestId,input:f.input,desktop:f.desktop}),
    encoding:"utf8",timeout:30000,
  });
  assert.equal(child.status,77,child.stderr);
  const row=f.row(), createdIds=f.api.list().map(item=>item.id);
  assert.equal(createdIds.length,1);
  assert.equal(createdIds[0],f.view.id);
  assert.equal(readFileSync(f.file(f.index.path),"utf8"),f.index.after);
  assert.equal(row.phase,"writing");
  const entry=await oneOperation(f,"finished");
  assert.equal((await f.registry.lookup("repo",entry.operationId)).applied,true);
  assert.equal((await f.create()).status,"UNKNOWN");
  assert.equal(ready(await f.planning.status(f.requestId)).value.phase,"writing");
  assert.deepEqual(f.row(),row);
  await oneOperation(f,"finished");
});

test("одна запись согласованной редакции всех схем и наследников",async()=>{
  for (const family of ["standard","strict","lightweight","enterprise"]) for (const custom of [false,true]) {
    const schema=family+(custom?"-custom":"");
    const strategy=family==="standard"?{delivery:"commit"}:"project";
    const f=await setup({schema,selected:custom,strategy,epic:family==="standard"&&custom});
    const {id,path,revision}=f.view;
    assert.equal(f.row().actorSource,custom?"selected":"worktree");
    const repeated=ready(await f.preview()).value;
    assert.equal(repeated.text,f.view.text);
    assert.equal((await f.create()).status,"BLOCKED");
    f.input.digest=repeated.digest;
    const created=ready(await f.create()).value;
    assert.deepEqual(created,{id,path,revision,linked:true});
    assert.equal(f.row().phase,"linked");
    const doc=f.api.locate(id);
    assert.equal(doc.text,repeated.text);
    assert.equal(doc.revision,revision);
    const plan=f.api.resolveDocument(doc.text).parsed.plan;
    assert.equal(plan.schema,schema);
    assert.equal(plan.composition.strategy.delivery,"commit");
    assert.equal(plan.composition.strategy.epic,family==="standard"&&custom?"timers":undefined);
    assert.equal((doc.text.match(/Связь — TEST-1|\*\*Связано:\*\* TEST-1/g)??[]).length,1);
    assert.deepEqual(ready(await f.create()).value,created);
    const entry=await oneOperation(f,"finished");
    const {attempt,candidateProof}=f.row();
    const candidate=structuredClone(f.input.candidate);
    if (family!=="enterprise") candidate.sections.goal="Связь — TEST-1\n\n"+candidate.sections.goal;
    const {operationId,actor}=entry;
    assert.equal(entry.inputDigest,hash({kind:"builderCreate",input:{...candidate,actor,operationId,digest:candidateProof.builderDigest}}));
    assert.equal(attempt.issueDigest,hash([family==="enterprise"?"passport":"goal","TEST-1"]));
  }
});

function pause(target,key,when=()=>true,before=false) {
  const original=target[key], entered=Promise.withResolvers(), resume=Promise.withResolvers();
  target[key]=async function(...args) {
    const result=before?undefined:await original.apply(this,args);
    if (when(...args)) {
      target[key]=original;
      entered.resolve();
      await resume.promise;
    }
    return before?original.apply(this,args):result;
  };
  return {entered:entered.promise,resume:resume.resolve};
}

test("повторная регистрация при конфликте версий использует исходный ID",async()=>{
  const f=await setup({external:true});
  const apply=f.registry.apply.bind(f.registry), ids=[];
  f.registry.apply=op=>{
    if (op.kind==="open") {
      ids.push(op.id);
      if (ids.length===1) return apply({...op,expectedVersion:0});
    }
    return apply(op);
  };
  ready(await f.create());
  const entry=await oneOperation(f,"finished");
  const registration=f.row().attempt.registration;
  assert.equal(registration.id,"open:"+hash(entry.operationId));
  assert.deepEqual(ids,[registration.id,registration.id]);
  assert.equal((await f.registry.lookup("repo",registration.id)).version,registration.expectedVersion+1);
});

test("допуск меняется внутри builderCreate",async()=>{
  for (const before of [true,false]) for (const what of ["actor","source","profile","command"]) {
    const f=await setup({external:true,selected:what==="actor"});
    const applied=[], apply=f.registry.apply.bind(f.registry);
    f.registry.apply=op=>{ applied.push(op.kind); return apply(op); };
    const stop=before ? pause(f.desktop,"probe",()=>f.row().phase==="writing",true)
      : pause(f.registry,"apply",op=>op.kind==="open");
    const creating=f.create();
    await stop.entered;
    const row=f.row();
    if (what==="profile") f.desktop.capabilities.profileHash="a".repeat(64);
    else if (what==="command") f.desktop.planningCommand="missing-"+f.desktop.thread;
    else await f.api.workspace.selectActor(what==="actor"?"bob":row.actor);
    stop.resume();
    assert.equal((await creating).status,"UNKNOWN");
    untouched(f);
    assert.deepEqual(applied,before?[]:["open"]);
    const snap=await f.registry.read("repo");
    assert.equal(!!snap.state.open[row.attempt.operationId],!before);
    assert.equal(!!f.row().attempt.registration,!before);
    assert.equal(f.row().phase,"writing");
    await oneOperation(f,before?"pending":"open");
  }
});

test("после записи файлов закрытие разрешено в drain и за пределами срока",async t=>{
  const now=new Date(2026,11,15,12).getTime();
  t.mock.timers.enable({apis:["Date"],now});
  const f=await setup({external:true});
  const read=f.registry.read.bind(f.registry);
  f.registry.read=async project=>{
    if (existsSync(f.file(".git/agent-plan-create.json"))) {
      f.registry.read=read;
      t.mock.timers.setTime(now+86400001);
      const {state,version}=await read(project);
      state.phase="drain";
      ready(await f.registry.apply({project,id:"drain",kind:"transfer:drain",expectedVersion:version,
        inputDigest:hash("drain"),payload:{state}}));
    }
    return read(project);
  };
  ready(await f.create());
  assert.equal((await read("repo")).state.phase,"drain");
  await oneOperation(f,"finished");
});

test("победитель записи исключает параллельный create, отмену и просмотр",async()=>{
  const f=await setup({external:true});
  const stop=pause(f.registry,"apply",op=>op.kind==="open");
  const creating=f.create();
  await stop.entered;
  const row=f.row();
  assert.equal(row.phase,"writing");
  assert.equal((await f.create()).status,"UNKNOWN");
  assert.equal((await f.create({...f.input,candidate:{...f.input.candidate,slug:"other"}})).status,"BLOCKED");
  assert.deepEqual(ready(await f.preview()).value,{state:"writing",requestId:f.requestId});
  assert.equal(ready(await f.planning.cancel(f.requestId)).value.phase,"writing");
  assert.deepEqual(f.row(),row);
  stop.resume();
  ready(await creating);
  await oneOperation(f,"finished");
});

test("новый просмотр или отмена во время подготовки отзывают прежнюю запись",async()=>{
  const f=await setup();
  for (const rejected of [true,false]) {
    const stop=pause(f.desktop,"turns");
    const viewing=f.preview(rejected?{...f.input.candidate,issue:"TEST-2"}:f.input.candidate);
    await stop.entered;
    assert.equal((await f.create()).status,"BLOCKED");
    stop.resume();
    const result=ready(await viewing).value;
    assert.equal(result.canCreate,!rejected);
    assert.equal((await f.create()).status,"BLOCKED");
    if (rejected) assert.equal(result.digest,undefined);
    else {
      assert.equal(result.text,f.view.text);
      f.input.digest=result.digest;
    }
  }
  for (const cancel of [false,true]) {
    const stop=pause(f.api.builder,"preview");
    const creating=f.create();
    await stop.entered;
    if (cancel) assert.equal(ready(await f.planning.cancel(f.requestId)).value.phase,"cancelled");
    else f.input.digest=ready(await f.preview()).value.digest;
    stop.resume();
    assert.notEqual((await creating).status,"READY");
  }
  untouched(f);
  assert.deepEqual(ready(await f.m.operations()).operations,[]);
});

test("чужой вход и устаревший индекс не дают начать запись",async()=>{
  const f=await setup();
  for (const patch of [{operationId:"override"},{actor:f.row().actor},{digest:"a".repeat(64)},
    {candidate:{...f.input.candidate,slug:"other"}},{constraints:{version:1}}])
    assert.equal((await f.create({...f.input,...patch})).status,"BLOCKED");
  appendFileSync(f.file(f.index.path),"\nЧужая правка\n");
  assert.notEqual((await f.create()).status,"READY");
  assert.equal(f.row().phase,"previewed");
  assert.deepEqual(ready(await f.m.operations()).operations,[]);
  assert.equal(existsSync(f.file(f.view.path)),false);
});

test("после изменения созданной редакции факт записи сохраняется",async()=>{
  const f=await setup();
  const created=ready(await f.create()).value;
  writeFileSync(f.file(created.path),f.view.text.replace("Связь — TEST-1","Связь — TEST-2"));
  const changed=ready(await f.create()).value;
  assert.equal(changed.id,created.id);
  assert.equal(changed.linked,true);
  assert.ok(changed.reason);
  assert.equal(f.row().phase,"linked");
  await oneOperation(f,"finished");
});

test("смена выбора внутри checkedRegistry.apply и при закрытии оставляет исходную попытку",async()=>{
  for (const point of ["beforeRegister","beforeClose","afterClose"]) {
    const f=await setup({external:true,selected:true});
    const journal=f.file(".git/agent-plan-create.json");
    let inspect=false, reads=0;
    const probe=f.desktop.probe.bind(f.desktop);
    f.desktop.probe=async()=>{
      if (f.row().phase==="writing"&&!f.row().attempt.registration) inspect=true;
      return probe();
    };
    // После последнего снимка допуска или первого чтения finish идёт
    // дополнительное чтение checkedRegistry.apply перед вызовом адаптера.
    const stop=point==="afterClose"?pause(f.registry,"apply",op=>op.kind==="builderCreate")
      : pause(f.registry,"read",()=>(point==="beforeRegister"?inspect:existsSync(journal))&&++reads===2);
    const creating=f.create();
    await stop.entered;
    const row=f.row();
    await f.api.workspace.selectActor("bob");
    stop.resume();
    assert.equal((await creating).status,"UNKNOWN");
    await f.api.workspace.selectActor("alice");
    assert.deepEqual(f.row(),row);
    assert.equal((await f.create()).status,"UNKNOWN");
    assert.equal(existsSync(journal),point!=="beforeRegister");
    if (point==="beforeRegister") untouched(f);
    else assert.equal(readFileSync(f.file(f.view.path),"utf8"),f.view.text);
    await oneOperation(f,point==="beforeRegister"?"pending":point==="beforeClose"?"open":"finished");
  }
});

test("подмена полей квитанции до очистки оставляет writing и транзакцию",async()=>{
  for (const patch of [{actor:"bob"},{actor:undefined},{localRevision:hash("other")},{path:"other.md"}]) {
    const f=await setup({external:true,selected:true});
    const apply=f.registry.apply.bind(f.registry);
    f.registry.apply=async op=>{
      const receipt=await apply(op);
      if (op.kind!=="builderCreate") return receipt;
      if ("actor" in patch && patch.actor===undefined) delete receipt.actor;
      else Object.assign(receipt,patch);
      return receipt;
    };
    assert.equal((await f.create()).status,"UNKNOWN",JSON.stringify(patch));
    const {phase,attempt}=f.row();
    assert.equal(phase,"writing");
    const journal=JSON.parse(readFileSync(f.file(".git/agent-plan-create.json"),"utf8"));
    assert.equal(journal.operationId,attempt.operationId);
    assert.equal(journal.inputDigest,attempt.inputDigest);
    const stored=await f.registry.lookup("repo",attempt.operationId);
    assert.equal(stored.applied,true);
    assert.equal(stored.actor,"alice");
    assert.equal(stored.localRevision,f.view.revision);
    assert.equal(stored.path,f.view.path);
  }
});
