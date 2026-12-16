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

test("Адресат ссылки входит в замысел и сохраняется при записи и смене раскладки",async t=>{
  const {root,execute,get,put}=fixture(t);
  await execute({...sample,layout:"directory",documents:{design:"### Схема\nОписание"}});
  const main="docs/plans/demo/plan.md";
  const text="См. [tasks](tasks.md) и [схему](design.md#схема)\n\n```md\n[x](tasks.md)\n### Схема\n```";
  const original="\uFEFF"+get(main).replace("Таймер",text).replaceAll("\n","\r\n");
  put(main,original);
  const tasks=load(root,"demo").revisions;
  put(main,original.replace("tasks.md","design.md"));
  const design=load(root,"demo").revisions;
  assert.notEqual(tasks.intent,design.intent);
  put(main,original);
  await execute({action:"begin",unit:"A"});
  for(const layout of [null,"file","directory"]) {
    if(layout) await execute({action:"layout",layout});
    const plan=load(root,"demo");
    assert.equal(plan.revisions.intent,tasks.intent);
    const goal=get(plan.main);
    assert.ok(goal.startsWith("\uFEFF"));
    assert.match(goal,/\[x\]\(tasks.md\)\r\n/);
    if(layout==="file") {
      assert.match(goal,/\[tasks\]\([^)]*#задачи\)/);
      assert.match(goal,/\[схему\]\(#схема\)/);
    } else {
      assert.match(goal,/\[tasks\]\(tasks\.md\)/);
      assert.match(goal,/\[схему\]\(design\.md#схема\)/);
    }
  }
});

test("Настроенные пути частей сохраняют адресата, неоднозначный перенос блокируется",async t=>{
  const {root,execute,get,put,api}=fixture(t);
  await execute({...sample,layout:"directory",parts:{units:"details/todo.md","doc.design":"specs/theme.md"},
    documents:{design:"### Текст\nОписание"}});
  const main="docs/plans/demo/plan.md",doc="docs/plans/demo/specs/theme.md";
  put(doc,get(doc).replace("Описание","[задачи](../details/todo.md)"));
  put(main,get(main).replace("Таймер","[описание](specs/theme.md#текст)"));
  const before=load(root,"demo").revisions.intent;
  await execute({action:"layout",layout:"file"});
  await execute({action:"layout",layout:"directory"});
  assert.equal(load(root,"demo").revisions.intent,before);
  assert.match(get(doc),/\(\.\.\/details\/todo\.md\)/);
  assert.match(get(main),/\(specs\/theme\.md#текст\)/);
  put(main,get(main)+"\n### Текст\nПримечание\n");
  const original=load(root,"demo").files;
  const preview=await api.preview({action:"layout",id:"demo",layout:"file"});
  assert.equal(preview.status,"BLOCKED");
  assert.deepEqual(load(root,"demo").files,original);
});

test("Карта частей разрешает произвольный якорь вместе с ролью",async()=>{
  const {linkTarget}=await import("../../dist/kernel/layout.mjs");
  const entries=[["goal","demo/plan.md"],["units","demo/tasks.md"],["doc.design","demo/specs/design.md"]];
  assert.deepEqual(linkTarget(entries,"demo/plan.md","specs/design.md#overview"),{role:"doc.design",anchor:"overview"});
  assert.deepEqual(linkTarget(entries,"demo/specs/design.md","../tasks.md"),{role:"units"});
  assert.equal(linkTarget(entries,"demo/plan.md","../other.md"),undefined);
});

test("Отсутствующий заголовок части исключает слияние, обычная запись не меняет адрес",async t=>{
  const {root,execute,get,put,api}=fixture(t);
  await execute({...sample,layout:"directory"});
  const main="docs/plans/demo/plan.md",tasks="docs/plans/demo/tasks.md";
  put(tasks,get(tasks).replace("## Задачи","Мои задачи"));
  put(main,get(main).replace("Таймер","[работа](tasks.md)"));
  await execute({action:"begin",unit:"A"});
  assert.match(get(main),/\[работа\]\(tasks\.md\)/);
  const old=load(root,"demo").files;
  assert.equal((await api.preview({action:"layout",id:"demo",layout:"file"})).status,"BLOCKED");
  assert.deepEqual(load(root,"demo").files,old);
});

test("Объединение частей проверяет якорь на полном Markdown после переноса",async t=>{
  const {root,execute,get,put,api}=fixture(t);
  await execute({...sample,layout:"directory",documents:{design:"Описание"}});
  const main="docs/plans/demo/plan.md";
  put(main,get(main).replace("Таймер","[дизайн](design.md)\n\n```"));
  const old=load(root,"demo").files;
  const preview=await api.preview({action:"layout",id:"demo",layout:"file"});
  assert.equal(preview.status,"BLOCKED");
  assert.deepEqual(load(root,"demo").files,old);
});

test("У ручного якоря есть владелец, объединение без его сохранения блокируется",async t=>{
  const {root,execute,get,put,api}=fixture(t);
  await execute({...sample,layout:"directory",documents:{design:"Описание"}});
  const main="docs/plans/demo/plan.md",tasks="docs/plans/demo/tasks.md",design="docs/plans/demo/design.md";
  const original=get(tasks);
  put(main,get(main).replace("Таймер","[go](tasks.md#extra)"));
  put(tasks,original+"\n### Extra\nО задачах\n");
  const before=load(root,"demo");
  put(tasks,original);
  put(main,get(main).replace("tasks.md#extra","design.md#extra"));
  put(design,get(design)+"\n### Extra\nО проектировании\n");
  const after=load(root,"demo");
  assert.notEqual(before.revisions.intent,after.revisions.intent);
  for(const [path,text] of Object.entries(before.files)) put(path,text);
  await execute({action:"begin",unit:"A"});
  assert.match(get(main),/\(tasks\.md#extra\)/);
  const old=load(root,"demo").files;
  assert.equal((await api.preview({action:"layout",id:"demo",layout:"file"})).status,"BLOCKED");
  assert.deepEqual(load(root,"demo").files,old);
});

test("Markdown переносит ссылку с кодом в подписи и сохраняет примеры кода",async t=>{
  const {root,execute,get,put}=fixture(t);
  await execute({...sample,layout:"directory"});
  const main="docs/plans/demo/plan.md";
  const code="    [go](tasks.md)\n\n> ```\n> [go](tasks.md)\n> ```";
  const body="[go `x`](tasks.md)\n\n[ref]: tasks.md\n\n"+code;
  put(main,get(main).replace("Таймер",body));
  const before=load(root,"demo").revisions.intent;
  await execute({action:"layout",layout:"file"});
  const text=get("docs/plans/demo.md");
  assert.match(text,/\[go `x`\]\(demo\.md#задачи\)/);
  assert.match(text,/\[ref\]: demo\.md#задачи/);
  assert.ok(text.includes(code));
  await execute({action:"layout",layout:"directory"});
  assert.ok(get(main).includes(body));
  assert.equal(load(root,"demo").revisions.intent,before);
});

test("Кодированный адрес части с пробелами разрешается при смене раскладки",async t=>{
  const {root,execute,get,put}=fixture(t);
  await execute({...sample,layout:"directory",parts:{units:"my tasks.md"}});
  const main="docs/plans/demo/plan.md";
  put(main,get(main).replace("Таймер","[go](my%20tasks.md)"));
  const before=load(root,"demo").revisions.intent;
  await execute({action:"layout",layout:"file"});
  assert.match(get("docs/plans/demo.md"),/\[go\]\(demo\.md#задачи\)/);
  await execute({action:"layout",layout:"directory"});
  assert.match(get(main),/\[go\]\(my%20tasks\.md\)/);
  assert.equal(load(root,"demo").revisions.intent,before);
});

for(const [file,source,url] of [
  ["my(tasks.md","my\\(tasks.md","my(tasks.md"],
  ["my)tasks.md","my\\)tasks.md","my)tasks.md"],
  ["100%.md","100%.md","100%.md"],
  ["100%.md","100%25.md","100%25.md"]
]) test("begin и смена раскладки сохраняют адрес "+source,async t=>{
  const {fromMarkdown}=await import("mdast-util-from-markdown");
  const {root,execute,get,put}=fixture(t);
  await execute({...sample,layout:"directory"});
  const main="docs/plans/demo/plan.md";
  put("docs/plans/demo/"+file,"Вложение");
  put(main,get(main).replace("Таймер","[go]("+source+")"));
  const link=path=>fromMarkdown(get(path).split("<!-- planstage:goal -->")[1]).children[0]?.children?.[0];
  assert.equal(link(main)?.url,url);
  await execute({action:"begin",unit:"A"});
  assert.equal(link(main)?.type,"link");
  assert.equal(link(main)?.url,url);
  const intent=load(root,"demo").revisions.intent;
  await execute({action:"layout",layout:"file"});
  assert.equal(link("docs/plans/demo.md")?.url,"demo/"+url);
  await execute({action:"layout",layout:"directory"});
  assert.equal(link(main)?.url,url);
  assert.equal(load(root,"demo").revisions.intent,intent);
  assert.equal(get("docs/plans/demo/"+file),"Вложение");
});
