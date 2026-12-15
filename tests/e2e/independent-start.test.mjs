import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { createPlanStage, initProject, localRegistry } from "../../dist/index.js";
import { render } from "../../dist/markdown/render.js";
import { readBinding } from "../../dist/storage/git-registry.js";
import { bin, emptyProject, legacyProject, project } from "../helpers/packed.mjs";
import { sections } from "../helpers/sections.mjs";
import { setup, request, ready } from "../helpers/managed.mjs";
import { MemoryRegistry } from "../helpers/registry.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";
import { parse, stringify } from "yaml";

const preview = {independent:true,dryRun:true};
const manifest = ".planstage/manifest.json";
const get = (root,path)=>readFileSync(join(root,path),"utf8");
const put = (root,path,text)=>{
  mkdirSync(dirname(join(root,path)),{recursive:true});
  writeFileSync(join(root,path),text);
};
function plan({root,api},name="old",composition={actors:{mode:"agent"}},directory=false) {
  const id="PLAN-20261214-"+name.toUpperCase(), path="docs/plans/active/"+name+".md";
  const text=api.render({id,title:name,composition,sections:sections(1),stageFiles:{"ST-01":["a.ts"]}});
  if(directory) for(const [member,body] of render(path,text)) put(root,member,body);
  else put(root,path,text);
  return {id,path,text,revision:api.locate(id).revision};
}
test("Отдельный старт сохраняет v3, составной v4 и владельцев, требует публикации",async()=>{
  const f=setup(), {root,run,m,api}=f;
  const old=plan(f), next=plan(f,"new",{schemaVersion:4,actors:{assignment:"planned",owners:{"ST-01":"joe"}}},true);
  const before=get(root,manifest), config=get(root,".planstage/config.yaml");
  const args=["init","--independent"];
  const view=run([...args,"--dry-run"]);
  ready(view.registry);
  assert.match(view.registry.message,/назначения.*других клонов/i);
  assert.deepEqual(view.registry.plans,[next,old].map(({id,path,revision},i)=>({id,path,revision,schemaVersion:4-i,reasons:[]})));
  assert.equal(view.registry.action,"independent");
  run(args,1);
  run(["init","--revision",view.revision],1);
  assert.equal(get(root,manifest),before);
  assert.equal(readBinding(root),null);
  ready(run([...args,"--revision",view.revision]).registry);
  assert.equal(JSON.parse(get(root,manifest)).registryFormat,3);
  assert.equal(get(root,".planstage/config.yaml"),config);
  assert.equal(api.locate(old.id).text,old.text);
  assert.equal(api.locate(next.id).text,next.text);
  const {state}=await localRegistry(root,"repo").read("repo");
  assert.deepEqual(state.tracked,[next.id,old.id]);
  assert.deepEqual([state.bases,state.assignments,state.history],[{},[],[]]);
  for (const {id,revision} of [old,next]) {
    const input={plan:id,stage:"ST-01",actor:id===old.id?"alice":"joe"};
    assert.notEqual((await m.claim(request(input))).status,"READY");
    ready(await m.publishBasis(request({plan:id,revision})));
    assert.notEqual((await m.claim(request({...input,actor:id===old.id?"joe":"alice"}))).status,"READY");
    const a=ready(await m.claim(request(input)));
    ready(await m.release(request({...input,assignmentVersion:a.assignmentVersion})));
  }
  assert.notEqual((await initProject(root,preview)).registry.status,"READY");
});

test("Настоящий клон с пустым черновиком create требует просмотра и согласия",async()=>{
  const source=project(), {id}=source.run(source.create);
  source.git("add",".");
  source.git("-c","user.name=t","-c","user.email=t@example.org","commit","-qm","draft");
  const root=join(emptyProject().cwd,"clone");
  execFileSync("git",["clone","-q",source.cwd,root],{env:{PATH:process.env.PATH,HOME:source.cwd,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file"}});
  const invoke=(args,input="")=>spawnSync(process.execPath,[bin,"init","--independent",...args],{cwd:root,input,encoding:"utf8"});
  const view=invoke(["--dry-run"]);
  assert.equal(view.status,0,view.stdout);
  assert.ok(view.stdout.includes(id));
  assert.match(view.stdout,/других клонов/);
  const cancel=invoke(["--interactive"],"n\n");
  assert.match(cancel.stderr,/других клонов/);
  assert.ok(cancel.stderr.includes(id));
  assert.equal(readBinding(root),null);
  const agreed=invoke(["--interactive"],"y\n");
  assert.equal(agreed.status,0,agreed.stderr);
  assert.equal(readBinding(root).active,true);
});

test("Один результат в части среди 30 документов останавливает всю регистрацию",async()=>{
  const f=setup(), {root}=f;
  const {text,path}=plan(f);
  for(let i=1;i<29;i++) put(root,path.replace("old","old"+i),text.replace("-OLD","-OLD"+i));
  const split="docs/plans/active/split.md";
  for(const [file,body] of render(split,text.replace("-OLD","-SPLIT").replace("Время | Pending","Время | Passed"))) put(root,file,body);
  const view=await initProject(root,preview);
  assert.equal(view.registry.status,"BLOCKED");
  assert.equal(view.registry.plans.length,30);
  assert.deepEqual(view.registry.plans.filter(p=>p.reasons.length).map(p=>p.path),[split]);
  assert.notEqual((await initProject(root,{independent:true,revision:view.revision})).registry.status,"READY");
  assert.ok(!existsSync(join(root,".git/planstage")));
});

test("Изменение части после просмотра отменяет отдельный старт",async()=>{
  const f=setup(),{root}=f;
  plan(f,"one",{},true);
  const view=await initProject(root,preview);
  ready(view.registry);
  const file="docs/plans/active/one/stages/ST-01.md";
  put(root,file,get(root,file).replace("Этап","Реализация"));
  await assert.rejects(initProject(root,{independent:true,revision:view.revision}),/Редакция/);
  assert.equal(readBinding(root),null);
});

test("Опись отвергает неполные, начатые, завершённые и неоднозначные планы",async()=>{
  const f=setup(), {root}=f;
  const {text,path,id}=plan(f);
  for (const [from,to] of [["Pending",""],["Pending","InProgress"],["Pending","Retired"],["- | Pending","!123 | Pending"],
    ["Время | Pending","Время | "],["Время | Pending","Время | Passed"],["Статус:** active","Статус:** "],["schemaVersion: 3","schemaVersion: 8"]]) {
    assert.ok(text.includes(from));
    put(root,path,text.replace(from,to));
    assert.notEqual((await initProject(root,preview)).registry.status,"READY",to);
  }
  put(root,path,text);
  put(root,"docs/plans/active/other.md",text);
  const dup=await initProject(root,preview);
  assert.ok(dup.registry.plans.every(p=>p.reasons.includes("DUPLICATE_ID")));
  put(root,"docs/plans/active/other.md","<!-- planflow:directory:1 -->\n");
  assert.notEqual((await initProject(root,preview)).registry.status,"READY");
  put(root,"docs/plans/active/other.md",text.replace("-OLD","-ALT"));
  renameSync(join(root,path),join(root,path.replace("active","cancelled")));
  const wrong=await initProject(root,preview);
  assert.equal(wrong.registry.plans.length,2);
  assert.equal(wrong.registry.status,"BLOCKED");
  renameSync(join(root,path.replace("active","cancelled")),join(root,path));
  put(root,"docs/plans/receipts/"+id+"/receipt.json","{}");
  assert.equal((await initProject(root,preview)).registry.status,"BLOCKED");
  assert.equal(readBinding(root),null);
});

test("Проверка правил v3 возвращает все несовместимые поля",async()=>{
  const f=setup(), {root}=f;
  plan(f);
  const file=".planstage/config.yaml", config=parse(get(root,file));
  config.composition.allowed={actors:["agent"]};
  config.composition.defaults={actors:{mode:"agent"}};
  config.composition.presets.batch.actors={mode:"human"};
  put(root,file,stringify(config));
  const {registry}=await initProject(root,preview);
  assert.deepEqual(registry.reasons,["POLICY_CONFLICT"]);
  assert.deepEqual(registry.fields,["allowed.actors","defaults.actors.mode","presets.batch.actors.mode"]);
  assert.equal(readBinding(root),null);
});

test("Внешний источник, журнал или следы прежних операций исключают отдельный старт",async()=>{
  const f=setup(), {root}=f;
  plan(f);
  const registry=new MemoryRegistry();
  assert.equal((await initProject(root,{...preview,registry,projectId:"repo"})).registry.status,"BLOCKED");
  assert.equal(registry.snapshots.size,0);
  put(root,".git/planstage/operation-stale/operation.json","{}");
  assert.notEqual((await initProject(root,preview)).registry.status,"READY");
});

function enterpriseDraft(){
  const {cwd:root,run,create}=legacyProject("enterprise");
  const {id,path}=run(create);
  const api=createPlanStage({root});
  const header=api.render({id,title:"Таймер",composition:{schemaVersion:4,strategy:{delivery:"mr",target:"next"}}}).split("\n---\n")[0];
  const text=header+"\n---\n"+fill(get(root,path),{draft:true}).split("\n---\n").slice(1).join("\n---\n");
  put(root,path,text);
  return {root,path,text};
}

test("Enterprise различает планы, результаты MR, протоколы и CHECK",async()=>{
  const {root,path,text}=enterpriseDraft();
  ready((await initProject(root,preview)).registry);
  for(const [from,to] of [["codex/plan-timer |","codex/plan-timer !1 |"],["Запланировано","Пройдено"],
    ["[ ] CHECK-01","[x] CHECK-01"],["Протокол ожидается.","Пройдено, тест."],["CHECK-01 | Нет |","CHECK-01 | !9 |"]]) {
    assert.ok(text.includes(from),from);
    put(root,path,text.replace(from,to));
    assert.equal((await initProject(root,preview)).registry.status,"BLOCKED",to);
  }
});

test("Прежняя привязка без источника и незаконченная операция блокируют отдельный старт",async()=>{
  const {changeSlot,gitIdentity,slot}=await import("../../dist/storage/git-files.mjs");
  const {snapshotDigest}=await import("../../dist/index.js");
  const f=setup(), {root}=f;
  plan(f);
  const identity=gitIdentity(root);
  const binding={project:"repo",mode:"verified",source:"old",active:true,external:false};
  changeSlot(root,slot(identity,identity.location,true),()=>({value:{binding,checksum:snapshotDigest([identity.clone,binding])}}));
  assert.equal((await initProject(root,preview)).registry.status,"UNKNOWN");
  assert.deepEqual(readBinding(root),binding);
  const other=setup();
  plan(other);
  put(other.root,".git/agent-plan-create.json","{}");
  await assert.rejects(initProject(other.root,preview),/журнал/);
  assert.equal(readBinding(other.root),null);
});

test("Повтор с той же редакцией продолжает прерванный отдельный старт",async()=>{
  const fs=(await import("node:fs")).default;
  const {syncBuiltinESMExports}=await import("node:module");
  const f=setup(), {root}=f;
  const {id}=plan(f);
  const {revision}=await initProject(root,preview);
  const apply={independent:true,revision};
  const rename=fs.renameSync;
  try {
    fs.renameSync=(from,to)=>{
      if(to.endsWith("binding.json") && JSON.parse(readFileSync(from,"utf8")).binding.active) throw Error("offline");
      rename(from,to);
    };
    syncBuiltinESMExports();
    assert.equal((await initProject(root,apply)).registry.status,"UNKNOWN");
  } finally {
    fs.renameSync=rename;
    syncBuiltinESMExports();
  }
  assert.equal(readBinding(root).active,false);
  assert.notEqual((await initProject(root)).registry.status,"READY");
  ready((await initProject(root,apply)).registry);
  const snap=await localRegistry(root,"repo").read("repo");
  assert.equal(snap.version,1);
  assert.deepEqual(snap.state.tracked,[id]);
  assert.equal(readBinding(root).active,true);
});

test("Опись не пропускает отдельные части и скрытую выдачу результата",async()=>{
  const f=setup(), {root}=f;
  const {path,text}=plan(f);
  for(const [from,to] of [["Локальный прогон","CHECK-01. Пройдено, тест."],["Локальный прогон","Результат — успешно."],
      ["Время | Pending","Время | Pending |\n- [x] CHECK-01 Выполнено"],["Статус:** active","Статус:** active\n- **Состояние работы:** completed"]]){
    put(root,path,text.replace(from,to));
    const {registry}=await initProject(root,preview);
    assert.equal(registry.status,"BLOCKED",to);
  }
  put(root,path,text);
  put(root,"docs/plans/active/detached/acceptance.md","<!-- planflow:part 2 -->\n");
  assert.notEqual((await initProject(root,preview)).registry.status,"READY");
});

test("Черновик enterprise из действующего API можно зарегистрировать в клоне",async()=>{
  const {cwd,git}=project("enterprise");
  const api=createPlanStage({root:cwd});
  ready(await api.create({name:"Clock",slug:"clock",issue:"TEST-1",
    composition:{strategy:{delivery:"mr",target:"next"}}}));
  git("add",".");
  git("-c","user.name=t","-c","user.email=t@example.org","commit","-qm","draft");
  const root=join(emptyProject().cwd,"clone");
  execFileSync("git",["clone","-q",cwd,root],{env:{PATH:process.env.PATH,HOME:cwd,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file"}});
  const result=await initProject(root,preview);
  ready(result.registry);
  assert.equal(result.registry.plans[0].schemaVersion,4);
});

test("Служебные файлы каталога не скрывают черновик или оформленный результат",async()=>{
  const f=setup(), {root}=f;
  const {path,text}=plan(f);
  put(root,"docs/plans/completed/.gitkeep","");
  ready((await initProject(root,preview)).registry);
  for(const changed of [
    text.replace("Время | Pending","Время | Pending |\nCHECK-01. Пройдено, [результат](test.log)"),
    text.replace("Локальный прогон","[Результат](test.log)"),
    text.replace("1 | - | Pending |","1 | - | Pending |\n### ST-01 — Этап\n\nФакт +1/−0 = 1."),
  ]) {
    put(root,path,changed);
    assert.equal((await initProject(root,preview)).registry.status,"BLOCKED");
  }
});

test("Поле доказательств CHECK допускает только ожидание или пустое значение",async()=>{
  const {root,path,text}=enterpriseDraft();
  const status="- Статус — Запланировано";
  const set=value=>put(root,path,text.replace(status,status+"\n- Факт и доказательства — "+value));
  for (const value of ["","Ожидается после проверки"]) {
    set(value);
    ready((await initProject(root,preview)).registry);
  }
  set("Получен отчёт [лог](test.log)");
  const {registry}=await initProject(root,preview);
  assert.equal(registry.status,"BLOCKED");
  assert.ok(registry.plans[0].reasons.includes("CHECK_RESULT"));
  assert.equal(readBinding(root),null);
});

test("Опись проверяет план в исключённом Markdown и пропускает служебные файлы",async()=>{
  const f=setup(), {root,api,git}=f;
  plan(f);
  put(root,"docs/plans/active/_notes.md","# Пример\n\n```yaml\nschemaVersion: 4\n```\n");
  ready((await initProject(root,preview)).registry);
  const path="docs/plans/completed/_old.md",id="PLAN-20261214-HIDDEN";
  put(root,path,api.render({id,title:"Старый",composition:{schemaVersion:4},sections:sections(1,git("rev-parse","HEAD"))})
    .replace("Статус:** active","Статус:** completed"));
  const {registry}=await initProject(root,preview);
  assert.equal(registry.status,"BLOCKED");
  assert.ok(registry.plans.some(p=>p.path===path && p.reasons.length));
  assert.equal(readBinding(root),null);
});

test("Критерии SDK должны повторять ожидающие CHECK раздела 15",async()=>{
  const {root,path,text}=enterpriseDraft();
  const criteria=text.match(/^- \[ \] CHECK-\d+: .+$/gm).join("\n");
  const save=body=>put(root,path,text+"\n## Критерии приёмки\n\n"+body+"\n");
  save(criteria);
  ready((await initProject(root,preview)).registry);
  for (const body of [criteria.replace("[ ]","[x]"),criteria.replace("CHECK-01","CHECK-99"),criteria+"\n\n## Критерии приёмки\n\n"+criteria]) {
    save(body);
    const {registry}=await initProject(root,preview);
    assert.equal(registry.status,"BLOCKED");
    assert.ok(registry.plans[0].reasons.includes("CHECK_RESULT"));
  }
  assert.equal(readBinding(root),null);
});
