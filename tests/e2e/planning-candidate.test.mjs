import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { revision } from "../../dist/markdown/entities.mjs";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { planningBase, planningFixture } from "../helpers/planning.mjs";
import { ready } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";

async function setup(constraints={version:1},options={},before) {
  const f=await planningFixture(options);
  if (before) { await before(f); await f.refreshCli(); }
  const {planning}=f.api;
  const {requestId,digest}=ready(await planning.preview({...f.brief,constraints})).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const row=()=>planningJournal(f.root).read().rows[0];
  const preview=(candidate=f.candidate,other=constraints)=>planning.previewCandidate(requestId,{candidate,constraints:other});
  return {...f,constraints,requestId,row,preview};
}

function permitted(out) {
  const view=ready(out).value;
  assert.equal(view.state,"candidate");
  assert.equal(view.canCreate,true,JSON.stringify(view.restrictions));
  assert.match(view.digest,/^[0-9a-f]{64}$/);
  assert.equal(view.revision,revision(view.text));
  assert.ok(view.files.some(file=>file.path===view.path && file.after===view.text));
  assert.ok(view.files.some(file=>file.path.endsWith("/README.md")));
  return view;
}

function restricted(f,out,reason) {
  const view=ready(out).value;
  assert.equal(view.canCreate,false);
  assert.ok(view.restrictions.includes(reason),JSON.stringify(view.restrictions));
  assert.ok(!("digest" in view));
  assert.equal(f.row().candidateProof,undefined);
}

function example(f,schema) {
  const fields=f.api.builder.sections({schema,type:"feature"});
  const data=Object.fromEntries(fields.filter(x=>x.id!=="passport")
    .map(({id})=>[id,f.candidate.sections[id]??"Описание"]));
  if (schema.startsWith("enterprise")) {
    data.checks="| CHECK-01 | Время | FR-01 | US-01 | ST-01 | Запланировано |\n\n- [ ] CHECK-01: Время\n- Статус — Запланировано";
    data.details="CHECK-01. Протокол ожидается.";
  }
  return {...f.candidate,sections:data,composition:{schema,strategy:{delivery:"commit",target:"main"}}};
}

test("явный выбор сверяется с итоговым документом",async()=>{
  const constraints={version:1,issue:"TEST-1",name:"Таймер",schema:"strict",strategy:{kind:"direct-commit"},
    review:{stage:"required"},acceptance:{manual:"required"}};
  const f=await setup(constraints,{config:{planDelivery:{allowed:["direct-commit","epic-commit"],epicMerge:["git"]},
    composition:{maxParallel:2}}});
  const composition={schema:"strict",review:{stage:"required"},acceptance:{manual:"required"}};
  const valid={...f.candidate,composition};
  permitted(await f.preview(valid));
  assert.equal((await f.preview(valid,{version:1})).status,"BLOCKED");
  assert.equal(f.row().candidateProof,undefined);
  for (const patch of [{issue:"TEST-2"},{name:"Другая цель"},{slug:"../path"},{actor:f.row().actor},
    {actorSource:"worktree"},{operationId:"some"},{project:"repo"},{threadId:f.desktop.thread},{path:"override"},
    {composition:{preset:"quick-fix"}},{sections:{...valid.sections,extra:"Вне схемы"}},
    {composition:{...composition,review:{stage:"optional"}}},{composition:{...composition,acceptance:{manual:"optional"}}},
    {composition:{...composition,strategy:{delivery:"commit",epic:"timers",epicMerge:"git"}}},
    {composition:{...composition,execution:{mode:"parallel",maxParallel:3}},stageFiles:{"ST-01":["a.ts"]}},
    {composition:{...composition,execution:{mode:"parallel",maxParallel:2}}},
    {composition:{schema:"enterprise",type:"bugfix"}}]) {
    const out=await f.preview({...valid,...patch});
    assert.ok(out.status==="BLOCKED" || out.status==="READY" && out.value.canCreate===false,JSON.stringify({patch,out}));
    assert.equal(f.row().candidateProof,undefined);
    assert.ok(!out.value?.digest);
  }
  assert.deepEqual((await f.api.managed.operations()).operations,[]);
});

test("черновик не содержит выполненных работ",async()=>{
  const f=await setup(), head=f.git("rev-parse","HEAD");
  const completed={...f.candidate,sections:sections(1,head)};
  assert.equal(ready(await f.api.builder.preview(completed)).canCreate,true);
  const enterprise=example(f,"enterprise");
  const pending=sections(1);
  const positive={...pending,stages:"| ST-00 | Раздел | Нет | 1 | 0 | 1 | - | Group |\n"+pending.stages,
    evidence:"После реализации проверим таймер."};
  permitted(await f.preview({...f.candidate,sections:positive}));
  for (const [source,patch,reason] of [
    [completed,{checks:pending.checks},"STAGE_RESULT"],
    [completed,{stages:completed.sections.stages.replace("Committed","Pending"),checks:pending.checks},"STAGE_RESULT"],
    [f.candidate,{checks:completed.sections.checks},"CHECK_RESULT"],
    [enterprise,{checks:enterprise.sections.checks.replace("[ ]","[x]")},"CHECK_RESULT"],
    [enterprise,{details:"CHECK-01. Пройдено."},"DELIVERY_RESULT"],
  ]) {
    const candidate={...source,sections:{...source.sections,...patch}};
    const regular=await f.api.builder.preview(candidate);
    const out=await f.preview(candidate);
    if (regular.status==="READY") restricted(f,out,reason);
    else {
      assert.equal(out.status,regular.status);
      assert.deepEqual(out.reasons,regular.reasons);
      assert.equal(f.row().candidateProof,undefined);
    }
  }
});

function extend(root,family) {
  const dir=join(root,".planstage/schemas/"+family+"-custom");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"schema.yaml"),"version: 1\nextends: "+family+"\nsections: {}\n");
}

test("связь сохраняется в документе",async()=>{
  const families=["lightweight","standard","strict","enterprise"];
  const f=await setup({version:1},{},({root})=>families.forEach(schema=>extend(root,schema)));
  for (const family of families) for (const schema of [family,family+"-custom"]) {
    const data=example(f,schema);
    const a=permitted(await f.preview(data));
    const b=permitted(await f.preview({...data,issue:"Без внешней задачи"}));
    assert.notEqual(a.text,b.text);
    for (const [view,issue] of [[a,"TEST-1"],[b,"Без внешней задачи"]]) {
      const plan=f.api.resolveDocument(view.text).parsed.plan;
      assert.equal(plan.schema,schema);
      if (family==="enterprise") {
        assert.ok(plan.sections.passport.split("\n").includes("- **Связано:** "+issue));
        assert.equal(plan.sections.goal,"Пауза");
      } else assert.equal(plan.sections.goal,"Связь — "+issue+"\n\nПауза");
    }
  }
  const en=await setup({version:1},{config:{project:{language:"en"}}});
  const goal="Related issue — TEST-1\n\nПауза";
  for (const data of [en.candidate,{...en.candidate,sections:{...en.candidate.sections,goal}}]) {
    const view=permitted(await en.preview(data));
    assert.equal(en.api.resolveDocument(view.text).parsed.plan.sections.goal,goal);
  }
});

test("замену связи, повтор и отсутствие содержательной цели нельзя скрыть в других разделах",async()=>{
  const f=await setup();
  for (const goal of ["","<!-- TODO -->","Связь — TEST-1","Связь — TEST-2\n\nПауза",
    "Связь — TEST-1\n\nСвязь — TEST-1\n\nПауза","Пауза\n\nRelated issue — TEST-1"]) {
    const out=await f.preview({...f.candidate,sections:{...f.candidate.sections,goal,scope:"TEST-1"}});
    assert.equal(out.status,"BLOCKED",goal);
    assert.equal(f.row().candidateProof,undefined);
  }
  const enterprise=example(f,"enterprise");
  restricted(f,await f.preview({...enterprise,sections:{...enterprise.sections,passport:"- **Связано:** TEST-2"}}),"ISSUE_MISMATCH");
  const original=f.api.builder.preview;
  for (const change of [text=>text.replace("Связь — TEST-1","Связь — TEST-2"),
    text=>text.replace("Связь — TEST-1\n\n","").replace("Раунд","TEST-1"),
    text=>text.replace("Связь — TEST-1","Связь — TEST-1\n\nСвязь — TEST-1")]) {
    f.api.builder.preview=async input=>{
      const result=await original(input);
      const text=change(result.text);
      return {...result,text,localRevision:revision(text)};
    };
    restricted(f,await f.preview(),"ISSUE_MISMATCH");
  }
});

test("предупреждение не блокирует черновик",async()=>{
  const f=await setup();
  const view=permitted(await f.preview({...f.candidate,composition:{schema:"strict",review:{stage:"required"}}}));
  assert.ok(view.warnings.some(w=>w.kind==="reviewStage" && w.reason==="CHECK_EVIDENCE_REQUIRED"));
  assert.equal(view.composition.review.stage,"required");
  const limited=await setup({version:1},{config:{workflow:{requirePlanApproval:true}}});
  restricted(limited,await limited.preview(),"PLAN_APPROVAL_UNKNOWN");
});

function pause(target,key) {
  const original=target[key], entered=Promise.withResolvers(), resume=Promise.withResolvers();
  target[key]=async function(...args) {
    target[key]=original;
    entered.resolve();
    await resume.promise;
    return original.apply(this,args);
  };
  return {entered:entered.promise,resume:resume.resolve};
}

test("новый просмотр отзывает прежний digest до builder.preview",async()=>{
  const f=await setup();
  const a=permitted(await f.preview()), initial=f.row();
  const history=pause(f.desktop,"turns");
  const invalid=f.preview(f.candidate,{version:2});
  assert.equal(f.row().candidateProof,undefined);
  await history.entered;
  assert.equal(f.row().candidateGeneration,initial.candidateGeneration+1);
  assert.equal(f.row().candidateProof,undefined);
  history.resume();
  assert.equal((await invalid).status,"BLOCKED");
  assert.equal(f.row().candidateProof,undefined);
  permitted(await f.preview());
  const rejected=pause(f.api.builder,"preview");
  const failed=f.preview({...f.candidate,composition:{execution:{mode:"parallel",maxParallel:2}}});
  await rejected.entered;
  assert.equal(f.row().candidateProof,undefined);
  rejected.resume();
  assert.equal((await failed).status,"BLOCKED");
  assert.equal(f.row().candidateProof,undefined);
  const b=permitted(await f.preview());
  assert.equal(a.text,b.text);
  assert.deepEqual(initial.candidateProof,f.row().candidateProof);
  assert.notEqual(a.digest,b.digest);
  const builder=pause(f.api.builder,"preview");
  const late=f.preview();
  await builder.entered;
  assert.equal(f.row().candidateProof,undefined);
  permitted(await f.preview({...f.candidate,slug:"other"}));
  const current=f.row();
  builder.resume();
  assert.notEqual((await late).status,"READY");
  assert.deepEqual(f.row(),current);
  f.desktop.history=[];
  assert.equal((await f.preview()).status,"UNKNOWN");
  assert.equal(f.row().candidateProof,undefined);
});

test("новый контекст требует пересмотра, смена ветки останавливает запрос",async()=>{
  const f=await setup();
  const first=permitted(await f.preview());
  assert.equal(first.contextChanged,false);
  f.git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","--allow-empty","-m","New HEAD");
  assert.equal(permitted(await f.preview()).contextChanged,true);
  const catalog=await setup();
  extend(catalog.root,"standard");
  assert.equal(permitted(await catalog.preview()).contextChanged,true);
  const rules=await setup();
  const changed=planningBase(rules.root,{...rules.options,config:{composition:{maxParallel:2}}});
  const {planningCliCapabilities}=await import("../../dist/application/planning-access.mjs");
  rules.respond(ready(await planningCliCapabilities(changed.base)));
  assert.equal(permitted(await changed.api.planning.previewCandidate(rules.requestId,
    {candidate:rules.candidate,constraints:rules.constraints})).contextChanged,true);
  f.git("switch","-c","another");
  assert.equal((await f.preview()).status,"BLOCKED");
});

test("смена дня меняет ID и требует повторного ревью в пределах срока поручения",async t=>{
  const now=new Date(2026,11,15,23,55).getTime();
  t.mock.timers.enable({apis:["Date"],now});
  const f=await setup();
  const first=permitted(await f.preview());
  t.mock.timers.setTime(now+600000);
  const next=permitted(await f.preview());
  assert.notEqual(first.id,next.id);
  assert.equal(next.contextChanged,true);
  const before=f.row();
  t.mock.timers.setTime(now+86400000);
  assert.equal((await f.preview()).status,"BLOCKED");
  assert.deepEqual(f.row(),before);
});

test("исполнитель и способ выбора сохраняются до возврата из конструктора",async()=>{
  const f=await setup();
  const automatic=ready(await f.api.builder.preview(f.candidate));
  const explicit=ready(await f.api.builder.preview({...f.candidate,actor:f.row().actor}));
  assert.equal(automatic.id,explicit.id);
  assert.deepEqual(automatic.files,explicit.files);
  assert.notEqual(automatic.digest,explicit.digest);
  const selected=await setup({version:1},{},({api})=>api.workspace.selectActor("alice"));
  for (const current of [f,selected]) {
    const original=current.api.builder.preview;
    let input;
    current.api.builder.preview=async data=>{
      input=data;
      const out=await original(data);
      await current.api.workspace.selectActor(current===f ? f.row().actor : "bob");
      return out;
    };
    assert.notEqual((await current.preview()).status,"READY");
    assert.ok(input && !Object.hasOwn(input,"actor"));
    assert.deepEqual((await current.api.managed.operations()).operations,[]);
    assert.equal(current.row().candidateProof,undefined);
  }
});

test("повторная подготовка сохраняет поколение, начатую запись просмотр не трогает",async()=>{
  const f=await setup();
  const view=permitted(await f.preview());
  const before=f.row();
  const {prepareCandidate}=await import("../../dist/application/planning.mjs");
  const checked=ready(await prepareCandidate(f.base,f.api,before,
    {candidate:f.candidate,constraints:f.constraints})).value;
  assert.equal(checked.builderDigest,before.candidateProof.builderDigest);
  assert.equal(checked.builderInput.sections.goal,"Связь — TEST-1\n\nПауза");
  assert.deepEqual(f.row(),before);
  const journal=planningJournal(f.root);
  journal.change(journal.read().version,draft=>{
    const row=draft.rows[0];
    row.phase="writing";
    row.updatedAt=Date.now();
    row.attempt={operationId:randomUUID(),inputDigest:"b".repeat(64),planId:view.id,revision:view.revision,
      issueSection:"goal",issueDigest:checked.issueDigest};
  });
  const writing=f.row();
  assert.deepEqual(ready(await f.preview()).value,{state:"writing",requestId:f.requestId});
  assert.deepEqual(f.row(),writing);
});

test("оформленная связь с CRLF сохраняет текст цели, отсутствие раздела исключает подтверждение",async()=>{
  const f=await setup();
  const goal="Связь — TEST-1\r\n\r\nСохранить\r\nточный текст.";
  const view=permitted(await f.preview({...f.candidate,sections:{...f.candidate.sections,goal}}));
  assert.ok(view.text.includes(goal));
  const {goal:removed,...other}=f.candidate.sections;
  assert.equal((await f.preview({...f.candidate,sections:other})).status,"BLOCKED");
  assert.equal(f.row().candidateProof,undefined);
});

test("отказ нового допуска и другой actor ответа не восстанавливают подтверждение",async()=>{
  const f=await setup();
  permitted(await f.preview());
  const pending=pause(f.desktop,"probe");
  const check=f.preview();
  await pending.entered;
  assert.equal(f.row().candidateProof,undefined);
  f.desktop.capabilities.canPlan=false;
  pending.resume();
  assert.equal((await check).status,"BLOCKED");
  assert.equal(f.row().candidateProof,undefined);
  f.desktop.capabilities.canPlan=true;
  const original=f.api.builder.preview;
  f.api.builder.preview=async data=>({...await original(data),actor:"other"});
  assert.equal((await f.preview()).status,"UNKNOWN");
  assert.equal(f.row().candidateProof,undefined);
});
