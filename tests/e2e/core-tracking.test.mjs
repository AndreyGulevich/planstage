import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {chmodSync,readFileSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const schema=(generates="work/*.md",tracks=generates,name="custom")=>({
  name,version:1,description:"Work",artifacts:[
    {id:"worklist",description:"Work",generates,template:"list.md",requires:[]}
  ],apply:{requires:["worklist"],tracks}
});
const stageSchema=()=>{
  const definition=schema("stages/*/tasks.md",undefined,"planstage");
  const [list]=definition.artifacts;
  definition.artifacts=[{...list,id:"stages",generates:"stages.yaml"},{...list,id:"tasks",requires:["stages"]}];
  definition.apply.requires=["stages","tasks"];
  return definition;
};
const ready=result=>{
  assert.equal(result.status,"READY",JSON.stringify(result));
  return result.value;
};
const stage=id=>({id,kind:"stage"});
const bind=async(tasks,schema,units)=>(await installedModule("kernel/document")).bindTasks(tasks,{schema,units});

test("spec-driven сохраняет исходные строки и связывает по ID",async t=>{
  const {put,read,changeDir}=temporaryProject(t);
  const body="## 1. Каталог\r\n  - [X] 1.1 B Первый\r\n    пункт\r\n- [ ] 1.2 A Второй\r\n";
  put("tasks.md",body);
  const {tasks}=ready(await read());
  assert.equal(tasks[0].description,"1.1 B Первый пункт");
  assert.equal(tasks[0].line,2);
  assert.equal(tasks[0].done,true);
  assert.equal(tasks[0].sha256,createHash("sha256").update(body).digest("hex"));
  const units=["A","B"].map(stage);
  assert.deepEqual(ready(await bind(tasks,"spec-driven",units)).map(t=>t.unitId),["B","A"]);
  assert.equal((await bind(tasks,"spec-driven",[stage("B")])).status,"BLOCKED");
  for(const description of ["1.2 B Дубль","1.1 A Номер","A Без номера"])
    assert.equal((await bind([tasks[0],{...tasks[1],description}],"spec-driven",units)).status,"BLOCKED");
  assert.equal(readFileSync(join(changeDir,"tasks.md"),"utf8"),body);
});

test("неверная группа и пустой пункт запрещают подключение",async t=>{
  const {put,read}=temporaryProject(t);
  put("tasks.md","## 1. Work\n- [ ] 2.1 text\n");
  assert.equal((await read()).reasons[0].code,"TASK_NUMBER");
  put("tasks.md","## 1. Work\n- [ ] 1.1 text\n- [ ]\n");
  assert.equal((await read()).reasons[0].code,"TASK_PROGRESS");
});

test("worklist без contextFiles.tasks, черновик, проверка полного ответа",async t=>{
  const {put,read}=temporaryProject(t,schema());
  assert.deepEqual(ready(await read({draft:true})).tasks,[]);
  assert.equal((await read()).status,"BLOCKED");
  put("work/a.md","- [ ] do A now");
  put("work/b.md","- [x] do B now");
  const {tasks,files,binding,reply}=ready(await read());
  assert.equal(reply.contextFiles.tasks,undefined);
  assert.deepEqual(tasks.map(t=>t.sourcePath).sort(),["work/a.md","work/b.md"]);
  const units=["A","B"].map(stage);
  ready(await bind(tasks,"custom",units));
  assert.equal((await bind([{...tasks[0],description:"A B now"},tasks[1]],"custom",units)).status,"BLOCKED");
  const {track}=await installedModule("kernel/planning/tracking");
  for(const key of ["total","complete","remaining"])
    assert.equal(track(binding,{...reply,progress:{...reply.progress,[key]:9}},files).status,"BLOCKED");
  assert.equal(track(binding,{...reply,taskTrackingConfigured:false},files).status,"BLOCKED");
  assert.equal(track(binding,{...reply,unavailableTrackingFiles:[{path:"work/a.md"}]},files).status,"UNKNOWN");
  assert.equal(track(binding,reply,files.slice(1)).status,"BLOCKED");
  put("work/c.md","# no tasks");
  assert.equal((await read()).status,"BLOCKED");
});

test("разные маски при одном файле, отсутствие tracking и чужой stages.yaml",async t=>{
  for(const custom of [schema("work/**/*.md","work/*.md"),{...schema(),apply:undefined},schema()]) {
    const {put,read}=temporaryProject(t,custom);
    put("work/api.md","- [ ] A Work");
    if(custom.apply?.tracks===custom.artifacts[0].generates) put("stages.yaml","foreign: true");
    const result=await read();
    assert.equal(result.status,"BLOCKED",JSON.stringify(result));
    if(custom.artifacts[0].generates.includes("**"))
      for(const mask of ["work/**/*.md","work/*.md"]) assert.ok(result.reasons[0].message.includes(mask));
  }
});

test("planstage проверяет ближайший этап и пропавший четвёртый файл",async t=>{
  const {put,read,changeDir}=temporaryProject(t,stageSchema());
  const units=["A","B","C","D"].map(stage);
  for(const {id} of units) put("stages/"+id+"/tasks.md","- [ ] "+id+" Work");
  const {tasks}=ready(await read());
  ready(await bind(tasks,"planstage",units));
  assert.equal((await bind([{...tasks[0],sourcePath:"stages/root/tasks.md"},...tasks.slice(1)],"planstage",units)).status,"BLOCKED");
  unlinkSync(join(changeDir,"stages/D/tasks.md"));
  const missing=await bind(ready(await read()).tasks,"planstage",units);
  assert.equal(missing.status,"BLOCKED");
  assert.match(missing.reasons[0].message,/D/);
});

test("нечитаемый файл исключает работу с неполным списком",async t=>{
  const {put,read,changeDir}=temporaryProject(t,schema());
  put("work/a.md","- [ ] A Ready");
  put("work/b.md","- [ ] B Hidden");
  const path=join(changeDir,"work/b.md");
  // root и Windows могут прочитать файл даже после chmod 000.
  if(process.platform==="win32" || process.getuid?.()===0) {
    const {binding,reply,files}=ready(await read());
    const {track}=await installedModule("kernel/planning/tracking");
    const unavailableTrackingFiles=[{path,reason:"EACCES"}];
    assert.equal(track(binding,{...reply,unavailableTrackingFiles},files).status,"UNKNOWN");
    return;
  }
  chmodSync(path,0);
  try { assert.equal((await read()).status,"UNKNOWN"); }
  finally { chmodSync(path,0o600); }
});

test("planstage различает составной этап, самостоятельный этап и задачу вне этапов",async t=>{
  const {put,read}=temporaryProject(t,stageSchema());
  put("stages/S/tasks.md","- [ ] T Work");
  put("stages/root/tasks.md","- [x] A Done");
  const {tasks}=ready(await read());
  const units=[stage("S"),{id:"T",kind:"task",parent:"S"},{id:"A",kind:"task"}];
  ready(await bind(tasks,"planstage",units));
  units[1].required=false;
  assert.equal((await bind(tasks,"planstage",units)).status,"BLOCKED");
  put("stages/S/tasks.md","- [ ] S Deliver\n- [ ] T Work");
  ready(await bind(ready(await read()).tasks,"planstage",units));
});

test("пользовательские одноимённые схемы сохраняют свой формат списка",async t=>{
  for(const name of ["spec-driven","planstage"]) {
    const {put,read}=temporaryProject(t,schema("work/*.md",undefined,name));
    put("work/api.md","- [ ] implement S now");
    const {tasks}=ready(await read());
    assert.equal(ready(await bind(tasks,name,[stage("S")]))[0].unitId,"S");
  }
});

test("маска задач не может занимать stages.yaml даже в пустом черновике",async t=>{
  for(const mask of ["stages.yaml","*.yaml","**/stages.yaml"]) {
    const {read}=temporaryProject(t,schema(mask));
    const result=await read({draft:true});
    assert.equal(result.status,"BLOCKED",mask);
    assert.match(result.reasons[0].message,/stages\.yaml/);
  }
});

test("структура stages → tasks не резервирует root в другой схеме",async t=>{
  const {put,read}=temporaryProject(t,{...stageSchema(),name:"custom"});
  put("stages/root/tasks.md","- [ ] Work root now");
  const {tasks}=ready(await read());
  assert.equal(ready(await bind(tasks,"custom",[stage("root")]))[0].unitId,"root");
});
