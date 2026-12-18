import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";
import {interrupted} from "./core-document-faults.mjs";
import {load,render} from "../../dist/kernel/document.mjs";

const sample={action:"create",id:"demo",title:"Время",goal:"Таймер",
  units:[{id:"A",kind:"stage",title:"Сессия",criterion:"60",paths:["a","b"]}]};
test("Повторяющийся массив сценариев не создаёт нечитаемых псевдонимов",async t=>{
  const {root,put}=await catalog(t);
  const scenarios=[{id:"S",title:"Сценарий"}];
  const plan={...sample,version:5,project:"app",generation:1,status:"draft",layout:"file",
    units:[],checks:[],requirements:[{id:"R",base:{scenarios},proposed:{scenarios}}]};
  for(const [path,text] of Object.entries(render(plan))) put(path,text);
  assert.deepEqual(load(root,"demo").plan.requirements,plan.requirements);
});
test("Карта частей разрешает произвольный якорь вместе с ролью",async()=>{
  const {linkTarget}=await import("../../dist/kernel/layout.mjs");
  const entries=[["goal","demo/plan.md"],["units","demo/tasks.md"],["doc.design","demo/specs/design.md"]];
  assert.deepEqual(linkTarget(entries,"demo/plan.md","specs/design.md#overview"),{role:"doc.design",anchor:"overview"});
  assert.deepEqual(linkTarget(entries,"demo/specs/design.md","../tasks.md"),{role:"units"});
  assert.equal(linkTarget(entries,"demo/plan.md","../other.md"),undefined);
});

test("P01 P44. Ручная разметка, BOM, якоря, вложения и все адреса переживают attach, begin и finish",async t=>{
  const {fromMarkdown}=await import("mdast-util-from-markdown");
  const {id,root,put,path,unit,api,request,original}=await catalog(t);
  const bytes=file=>readFileSync(join(root,path,file));
  const links=[
    ["my(tasks.md","my\\(tasks.md","my(tasks.md"],
    ["my)tasks.md","my\\)tasks.md","my)tasks.md"],
    ["100%.md","100%.md","100%.md"],
    ["100%.md","100%25.md","100%25.md"],
    ["my tasks.md","my%20tasks.md","my%20tasks.md"],
    ["my tasks.md","<my tasks.md>","my tasks.md"]
  ];
  const addresses=links.map(([file,source])=>{
    put(path+file,"Вложение");
    return "[go]("+source+")";
  });
  const image=Buffer.from([1,2,3]);
  put(path+"картинка 1.png",image);
  const design=["\uFEFF## Context","<!-- Автор -->","[к цели](#цель)","![Схема](<картинка 1.png>)",
    "## Цель","<a id=\"ручной\"></a>","[см. `файл`](tasks.md#ручной)","[документ][doc]",
    "[doc]: proposal.md","~~~md","[не ссылка](bad.md)","~~~",...addresses,""].join("\r\n\r\n");
  put(path+"design.md",design);
  const tasks=original+"\r\n### Ручной\r\n[к описанию](design.md#ручной)\r\n";
  put(path+"tasks.md",tasks);
  const before=snapshot(root);
  const view=ready(await api.preview(request));
  assert.deepEqual(snapshot(root),before);
  const draft=ready(await api.apply({...request,digest:view.digest,operationId:view.operationId}));
  const registered=tasks.replace("1.1 ","1.1 T-01 ");
  const check=expected=>{
    assert.equal(bytes("tasks.md").toString(),expected);
    assert.equal(bytes("design.md").toString(),design);
    assert.deepEqual(bytes("картинка 1.png"),image);
    const tree=fromMarkdown(bytes("design.md").toString());
    const urls=tree.children.flatMap(n=>n.children??[]).filter(n=>n.type==="link").map(n=>n.url);
    assert.deepEqual(urls,["#цель","tasks.md#ручной",...links.map(l=>l[2])]);
    for(const [file] of links) assert.equal(bytes(file).toString(),"Вложение");
  };
  check(registered);
  const active=await call(api,{action:"activate",id,expected:draft.stamp});
  const graph=bytes("stages.yaml");
  const begun=await call(api,{action:"begin",id,unit,expected:active.stamp});
  check(registered);
  const finished=await call(api,{action:"finish",id,unit,expected:begun.stamp});
  assert.equal(finished.stamp.intent,active.stamp.intent);
  assert.deepEqual(bytes("stages.yaml"),graph);
  check(registered.replace("[ ]","[x]"));
});

test("P01 P04. Старые import и layout, совпадающий путь и изменённый адресат запрещены до записи",async t=>{
  const {id,root,put,api,request,path,original}=await catalog(t);
  put("source.md","# Проект\n- [ ] Проверить\n- [x] Проверить\n");
  put(path+"image.png",Buffer.from([1,2,3]));
  const before=snapshot(root);
  for(const name of ["source.md","../source.md"])
    assert.equal((await api.read({action:"inspectImport",path:name})).reasons[0].code,"INVALID_REQUEST");
  for(const layout of ["directory","file"]) {
    const input={id,action:"layout",layout,parts:{"doc.design":"Tasks.md"}};
    assert.equal((await api.preview(input)).reasons[0].code,"INVALID_REQUEST");
  }
  assert.deepEqual(snapshot(root),before);
  const {operationId,digest}=ready(await api.preview(request));
  for(const [file,change,restore] of [
    ["image.png",Buffer.from([4,5,6]),Buffer.from([1,2,3])],
    ["tasks.md",original.replace("design.md","proposal.md"),original]
  ]) {
    put(path+file,change);
    const edited=snapshot(root);
    assert.equal((await api.apply({...request,operationId,digest})).status,"BLOCKED");
    assert.deepEqual(snapshot(root),edited);
    put(path+file,restore);
  }
  put(path+"stages.yaml","version: 5\n");
  const invalid=snapshot(root);
  assert.equal((await api.preview(request)).status,"BLOCKED");
  assert.deepEqual(snapshot(root),invalid);
});

for(const step of [1,2]) test("P01. Обрыв подключения после записи "+step+" и повтор через новый клиент",async t=>{
  const {api,root,open,id,path,original,request}=await catalog(t);
  const {operationId,digest,diff}=ready(await api.preview(request));
  const input={...request,operationId,digest};
  await interrupted(root,step,()=>api.apply(input));
  const recovered=ready(await open().apply(input));
  const complete=snapshot(join(root,path));
  assert.deepEqual(ready(await open().apply(input)).stamp,recovered.stamp);
  assert.deepEqual(snapshot(join(root,path)),complete);
  for(const {path:file,after} of diff)
    assert.equal(readFileSync(join(root,path,file),"utf8"),after);
  assert.equal(readFileSync(join(root,path,"tasks.md"),"utf8"),original.replace("1.1 ","1.1 T-01 "));
  assert.equal(ready(await api.read({id,action:"history"})).events.length,1);
});

test("P01 P44. Готовый stages.yaml сохраняет комментарии, кавычки и CRLF",async t=>{
  const {request,path,root,api,id,unit,put}=await catalog(t);
  const draft=ready(await api.preview(request));
  const graph=draft.diff.find(row=>row.path==="stages.yaml").after;
  const manual=graph.replace("units:","units:\n  # Этапы").replace("criterion: Works","criterion:   'Works'").replaceAll("\n","\r\n");
  assert.match(manual,/# Этапы\r\n/);
  assert.match(manual,/criterion:   'Works'/);
  put(path+"stages.yaml",manual);
  const attached=await call(api,{action:"attach",id});
  const active=await call(api,{action:"activate",id,expected:attached.stamp});
  const begin=await call(api,{action:"begin",id,unit,expected:active.stamp});
  await call(api,{action:"finish",id,unit,expected:begin.stamp});
  assert.equal(readFileSync(join(root,path+"stages.yaml"),"utf8"),manual);
});
