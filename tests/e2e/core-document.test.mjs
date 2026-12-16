import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {createPlanStageCore} from "../../dist/index.js";
import {load,render,revisions} from "../../dist/kernel/document.mjs";

const sample={action:"create",id:"demo",title:"Время",goal:"Таймер",
  units:[{id:"A",kind:"stage",title:"Сессия",criterion:"60",paths:["a","b"]}]};
const ready=r=>{assert.equal(r.status,"READY",JSON.stringify(r));return r};
function fixture(t,options={}) {
  const root=mkdtempSync(join(tmpdir(),"planstage-document-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const api=createPlanStageCore({root,...options});
  return {root,api,get:name=>readFileSync(join(root,name),"utf8"),
    put:(name,text)=>writeFileSync(join(root,name),text),
    async execute(input) {
      const request={id:"demo",...input};
      const {digest,operationId}=ready(await api.preview(request));
      return ready(await api.apply({...request,digest,operationId}));
    }};
}

test("Ручные комментарии под units и history, кавычки и CRLF сохраняются при начале",async t=>{
  const {execute,get,put}=fixture(t);
  await execute(sample);
  const path="docs/plans/demo.md";
  put(path,"\uFEFF"+get(path).replace("units:","units:\n  # Этапы").replace("history:","history:\n  # События")
    .replace("title: Время","title:      'Время'").replaceAll("\n","\r\n"));
  await execute({action:"begin",unit:"A"});
  const text=get(path);
  assert.match(text,/units:\r\n  # Этапы\r\n/);
  assert.match(text,/history:\r\n  # События\r\n/);
  assert.ok(text.includes("title:      'Время'"));
  assert.ok(!text.match(/(?<!\r)\n/));
});

test("Владелец начинает сразу после записи документа с CRLF",async t=>{
  const {execute,root}=fixture(t,{policy:{coordination:{mode:"single-owner",identity:"local"}}});
  const result=await execute({...sample,documents:{design:"one\r\ntwo"}});
  const source=load(root,"demo");
  assert.equal(revisions(result.plan).intent,source.revisions.intent);
  await execute({action:"begin",unit:"A"});
  const other=structuredClone(source.plan);
  other.units[0].paths.reverse();
  assert.equal(revisions(other).intent,source.revisions.intent);
});

test("Повторяющийся массив сценариев не создаёт нечитаемых псевдонимов",t=>{
  const {root,put}=fixture(t);
  const scenarios=[{id:"S",title:"Сценарий"}];
  const plan={...sample,version:5,project:"app",generation:1,status:"draft",layout:"file",
    units:[],checks:[],requirements:[{id:"R",base:{scenarios},proposed:{scenarios}}]};
  mkdirSync(join(root,"docs/plans"),{recursive:true});
  for(const [path,text] of Object.entries(render(plan))) put(path,text);
  assert.deepEqual(load(root,"demo").plan.requirements,plan.requirements);
});

test("Полный круг раскладки сохраняет адрес изображения, якорь, BOM и ручные участки",async t=>{
  const {root,execute,get,put,api}=fixture(t);
  await execute({...sample,documents:{design:"![Схема](pic.png)\n[к цели](#цель)"}});
  const file="docs/plans/demo.md",design="docs/plans/demo/design.md";
  put(file,"\uFEFF"+get(file)+"\nСм. [схему](pic.png)\n");
  put("docs/plans/pic.png",Buffer.from([1,2,3]));
  const before=load(root,"demo");
  const input={id:"demo",action:"layout",layout:"directory"};
  const view=ready(await api.preview(input));
  assert.ok(view.layout?.assets?.some(a=>a.path==="docs/plans/pic.png"));
  await execute(input);
  assert.match(get(design),/\(\.\.\/pic.png\)/);
  assert.match(get(design),/\(plan.md#цель\)/);
  assert.match(get("docs/plans/demo/plan.md"),/См. \[схему\]\(\.\.\/pic.png\)/);
  put(design,"\uFEFF"+get(design)+"\n<!-- Примечание -->\n");
  await execute({action:"begin",unit:"A"});
  assert.ok(get(design).startsWith("\uFEFF"));
  await execute({action:"layout",layout:"file"});
  assert.match(get(file),/<!-- Примечание -->/);
  assert.match(get(file),/\(pic.png\)/);
  assert.equal(load(root,"demo").revisions.intent,before.revisions.intent);
  assert.deepEqual(readFileSync(join(root,"docs/plans/pic.png")),Buffer.from([1,2,3]));
});

test("Импорт без ID виден до подтверждения неоднозначного соответствия",async t=>{
  const {put,api,get}=fixture(t);
  const text="# Проект\n- [ ] Проверить\n- [x] Проверить\n";
  put("source.md",text);
  const input={action:"inspectImport",path:"source.md"};
  const result=await api.read(input);
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.proposals?.length,2);
  assert.equal(new Set(result.proposals.map(p=>p.id)).size,2);
  const view=ready(await api.read({...input,mapping:{0:"A",1:"B"}}));
  assert.deepEqual(view.proposals.map(p=>p.id),["A","B"]);
  assert.equal(get("source.md"),text);
  assert.notEqual((await api.read({...input,path:"../source.md"})).status,"READY");
});

test("Нельзя занять путь, принадлежащий двум разделам",async t=>{
  const {api}=fixture(t);
  const bad={...sample,layout:"directory",documents:{design:"..."},parts:{"doc.design":"Tasks.md"}};
  assert.equal((await api.preview(bad)).status,"BLOCKED");
});

test("Просмотр раскладки учитывает байты вложений и якоря соседних разделов",async t=>{
  const {root,put,get,execute,api}=fixture(t);
  await execute({...sample,goal:"[к диаграмме](#схема)",
    documents:{design:"### Схема\n\n![Иллюстрация](image.png)\n\n[к описанию](#описание)"}});
  const file="docs/plans/demo.md", image="docs/plans/image.png";
  put(file,get(file)+"\n### Описание\n\nРучной текст\n");
  put(image,Buffer.from([1,2,3]));
  const input={id:"demo",action:"layout",layout:"directory"};
  const {operationId,digest}=ready(await api.preview(input));
  put(image,Buffer.from([4,5,6]));
  assert.equal((await api.apply({...input,operationId,digest})).status,"BLOCKED");
  await execute(input);
  assert.match(get("docs/plans/demo/plan.md"),/\(design.md#схема\)/);
  assert.match(get("docs/plans/demo/design.md"),/\(plan.md#описание\)/);
  assert.equal(load(root,"demo").plan.goal,"[к диаграмме](#схема)");
});

import {interrupted} from "./core-document-faults.mjs";

test("Смена раскладки возобновляется или откатывается после каждой записи",async t=>{
  for(const mode of ["finish","rollback"]) for(let step=1;step<=4;step++) {
    const {root,put,get,execute,api}=fixture(t);
    await execute({...sample,documents:{design:"Макет"}});
    const file="docs/plans/demo.md",original=get(file)+"\n<!-- Мои заметки -->\n";
    put(file,original);
    const input={id:"demo",action:"layout",layout:"directory"};
    const {operationId,digest,changes}=ready(await api.preview(input));
    assert.equal(changes.filter(item=>item.path.startsWith("docs/plans/")).length,4);
    await interrupted(root,step,()=>api.apply({...input,operationId,digest}));
    const reopened=createPlanStageCore({root});
    const recovery={operationId,mode};
    const view=ready(await reopened.recover(recovery));
    put(file,"Чужая правка");
    assert.notEqual((await reopened.recover({...recovery,digest:view.digest})).status,"READY");
    assert.equal(get(file),"Чужая правка");
    rmSync(join(root,file));
    ready(await reopened.recover({...recovery,digest:view.digest}));
    if(mode==="rollback") assert.equal(get(file),original);
    else assert.match(get("docs/plans/demo/plan.md"),/Мои заметки/);
    assert.equal(load(root,"demo").plan.documents.design,"Макет");
  }
});

test("Ревью. Раскладка не разрывает ссылку по метке",async t=>{
  const {execute,api}=fixture(t);
  await execute({...sample,goal:"![diagram][pic]",documents:{design:"[pic]: image.png"}});
  const result=await api.preview({id:"demo",action:"layout",layout:"directory"});
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.reasons[0].code,"LAYOUT_LINK_LOST");
});

test("Ревью. Путь вложения в угловых скобках учитывает пробелы",async t=>{
  const {execute,api,put}=fixture(t);
  await execute({...sample,goal:"![Сигнал](<green button.png>)"});
  put("docs/plans/green button.png","image");
  const input={id:"demo",action:"layout",layout:"directory"};
  const asset=ready(await api.preview(input)).layout.assets[0];
  assert.equal(asset.path,"docs/plans/green button.png");
  assert.ok(asset.sha256);
  await execute(input);
});
