import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";
import {emptyProject} from "../helpers/packed.mjs";

const {prepareChange,applyChange}=await installedModule("application/core-create");
const {createStateClient,coreEvent}=await installedModule("kernel/revisions");
const {localRevisionSource}=await installedModule("kernel/store");
const {policyProof}=await installedModule("kernel/project");
const {sha256,digest}=await installedModule("kernel/hash");
const key={id:"add-catalog",project:"shop",store:"main"};
const id=key.id;
const graph={units:[{id:"S-01",kind:"stage",criterion:"Каталог доступен"},
  {id:"T-01",kind:"task",parent:"S-01",criterion:"200 OK"},
  {id:"T-02",kind:"task",parent:"S-01",criterion:"Список виден"}]};
const attach={action:"attach",id,graph};
const spec="## 1. Каталог\r\n  - [X] 1.1 Реализовать API\r\n- [ ] 1.2 T-02 Интерфейс\r\n";
const schema=(stages=false)=> {
  const common={description:"Work",template:"list.md",requires:[]};
  const tracks=stages?"stages/*/tasks.md":"work/*.md";
  const artifacts=stages?[{...common,id:"stages",generates:"stages.yaml"},
    {...common,id:"tasks",generates:tracks,requires:["stages"]}]:[{...common,id:"worklist",generates:tracks}];
  return {name:stages?"planstage":"team",version:1,description:"Work",artifacts,apply:{tracks,requires:artifacts.map(a=>a.id)}};
};
const ready=r=>{ assert.equal(r.status,"READY",JSON.stringify(r.reasons)); return r.value; };
const confirm=(options,input,{operationId,digest})=>applyChange(options,{...input,operationId,digest});
const preview=async(options,input=attach)=>ready(await prepareChange(options,input));
const files=dir=>Object.fromEntries(readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
  .map(e=>[join(e.parentPath,e.name).slice(dir.length+1),readFileSync(join(e.parentPath,e.name))]));

function optionsFor(root,source) {
  const projectFile=join(root,".planstage/core.yaml");
  const options={root,actor:{id:"alice"},projectBinding:{root,store:root,project:key.project,projectHash:sha256(readFileSync(projectFile))}};
  const policyHash=policyProof(options,JSON.parse(readFileSync(projectFile,"utf8")));
  return {...options,state:createStateClient({...key,root,policyHash,...(source&&{source})})};
}
function setup(t,definition,create=false) {
  const f=temporaryProject(t,definition);
  rmSync(f.changeDir,{recursive:true});
  const dir=join(f.root,"openspec/changes",id);
  const put=(path,text)=>{ mkdirSync(dir,{recursive:true}); writeFileSync(join(dir,path),text); };
  const config=join(f.root,".planstage/core.yaml");
  mkdirSync(join(f.root,".planstage"),{recursive:true});
  const configure=(mode,constraints)=>writeFileSync(config,JSON.stringify({version:4,project:key.project,defaults:{acceptance:{mode}},constraints}));
  configure("manual");
  if(!create) {
    put(".openspec.yaml","schema: "+(definition?.name??"spec-driven")+"\n# ручной текст\n");
    put("manual.bin",Buffer.from([0xff,0,1]));
    if(!definition) put("tasks.md",spec);
  }
  return {...f,dir,put,configure,options:optionsFor(f.root)};
}

for(const variant of ["spec-driven","planstage","team"]) test("P01 P03 N01 attach "+variant+" точная разница и повтор",async t=>{
  const stage=variant==="planstage", standard=variant==="spec-driven";
  const {root,dir,options}=setup(t,standard?undefined:schema(stage));
  const path=standard?"tasks.md":stage?"stages/S-01/tasks.md":"work/api.md";
  const body=standard?spec:"- [x] Реализовать API\n- [ ] "+(stage?"T-02 Интерфейс":"Интерфейс T-02");
  mkdirSync(join(dir,path,".."),{recursive:true});
  writeFileSync(join(dir,path),body);
  const before=files(join(root,"openspec"));
  const p=await preview(options);
  assert.deepEqual(files(join(root,"openspec")),before);
  assert.deepEqual(p.diff.map(d=>d.path).sort(),[path,"stages.yaml"].sort());
  const attached=ready(await confirm(options,attach,p));
  assert.equal(attached.tasks[0].description,standard?"1.1 T-01 Реализовать API":"T-01 Реализовать API");
  assert.equal(attached.tasks[0].done,true);
  const expected=body.replace("Реализовать","T-01 Реализовать");
  assert.equal(p.diff.find(d=>d.path===path).before,body);
  assert.equal(p.diff.find(d=>d.path===path).after,expected);
  const graphText=p.diff.find(d=>d.path==="stages.yaml").after;
  assert.ok(!graphText.includes("Реализовать"));
  const after={...before,["changes/"+id+"/"+path]:Buffer.from(expected),["changes/"+id+"/stages.yaml"]:Buffer.from(graphText)};
  assert.deepEqual(files(join(root,"openspec")),after);
  assert.deepEqual(readdirSync(join(root,"openspec/changes")),[id]);
  const {events,status}=ready(await options.state.inspect(attached.stamp));
  assert.equal(status,"draft");
  assert.deepEqual(events.map(e=>e.type),["prepare"]);
  assert.deepEqual(ready(await confirm(options,attach,p)).stamp,attached.stamp);
  assert.equal((await prepareChange(options,attach)).status,"BLOCKED");
  rmSync(join(dir,"stages.yaml"));
  assert.notEqual((await confirm(options,attach,p)).status,"READY");
  assert.notEqual((await prepareChange(options,attach)).status,"READY");
  assert.ok(!existsSync(join(dir,"stages.yaml")));
});

test("P04 P09 P10 R01 N32 проверка до регистрации, ручная правка и границы",async t=>{
  const {options,dir,put,root}=setup(t);
  const blocked=async(input=attach)=>{
    const failed=await prepareChange(options,input);
    assert.equal(failed.status,"BLOCKED");
    return failed.reasons[0].code;
  };
  await blocked({...attach,graph:{units:[]}});
  for(const body of [spec.replace("1.1","2.1"),spec+"- [ ]\n",spec.replace("1.1","1.1 T-02"),spec.replace("1.1","1.1 T-99")]) {
    put("tasks.md",body);
    const code=await blocked();
    if(body.includes("2.1")) assert.equal(code,"TASK_NUMBER");
    if(body.endsWith("- [ ]\n")) {
      assert.equal(code,"TASK_PROGRESS");
      const {runOpenSpec}=await installedModule("application/core-openspec");
      const reply=ready(await runOpenSpec(root,["instructions","apply","--change",id,"--json"],id,temporaryProject(t).root));
      assert.equal(reply.tasks.length,2);
      assert.equal(reply.progress.total,3);
    }
    assert.equal(readFileSync(join(dir,"tasks.md"),"utf8"),body);
  }
  put("tasks.md",spec);
  put("stages.yaml","version: 5\n");
  await blocked();
  rmSync(join(dir,"stages.yaml"));
  const p=await preview(options);
  put("manual.bin","change");
  assert.equal((await confirm(options,attach,p)).status,"BLOCKED");
  assert.equal(ready(await options.state.lookup(key)).lastGeneration,0);
  put("manual.bin",Buffer.from([0xff,0,1]));
  const outside=join(root,"untouched");
  writeFileSync(outside,spec);
  const guarded={...options,state:{...options.state,register:async req=>{
    const result=await options.state.register(req);
    rmSync(join(dir,"tasks.md"));
    symlinkSync(outside,join(dir,"tasks.md"));
    return result;
  }}};
  assert.notEqual((await confirm(guarded,attach,p)).status,"READY");
  assert.equal(readFileSync(outside,"utf8"),spec);
  assert.ok(!existsSync(join(dir,"stages.yaml")));
});

test("N06 propose переносит выбор один раз после задач и учитывает новые пределы",async t=>{
  const {options,root,dir,put,configure}=setup(t,undefined,true);
  const input={action:"propose",id,goal:"Каталог"};
  const p=await preview(options,input);
  assert.ok(!existsSync(dir));
  const draft=ready(await confirm(options,input,p));
  assert.deepEqual(readdirSync(dir),[".openspec.yaml"]);
  const {prepareRevision}=await installedModule("kernel/planning/updates");
  const activate=async(o,expected,code)=>{
    const failed=await prepareRevision(o,{action:"activate",id,expected});
    assert.equal(failed.status,"BLOCKED");
    assert.equal(failed.reasons[0].code,code);
    assert.deepEqual(ready(await o.state.read(expected)),expected);
  };
  put("proposal.md","## Why\nНужен каталог\n");
  await activate(options,draft.stamp,"GRAPH_REQUIRED");
  const next={action:"prepare-graph",id,expected:draft.stamp,graph};
  assert.equal((await prepareChange(options,next)).status,"BLOCKED");
  put("tasks.md",spec);
  configure("automatic",{allowedTypes:["research"]});
  assert.equal((await prepareChange(optionsFor(root),next)).status,"BLOCKED");
  configure("automatic");
  const second=optionsFor(root);
  const view=await preview(second,next);
  const result=ready(await confirm(second,next,view));
  assert.equal(result.effective.settings.acceptance.mode,"manual");
  assert.equal(result.stamp.revision,2);
  const list=readFileSync(join(dir,"tasks.md"));
  put("tasks.md",list.toString().split("- [ ]")[0]);
  await activate(second,result.stamp,"TASK_BINDING");
  put("tasks.md",list);
  assert.match(readFileSync(join(dir,"stages.yaml"),"utf8"),/mode: manual/);
  assert.equal((await prepareChange(second,{...next,expected:result.stamp})).status,"BLOCKED");
  const other="new-catalog";
  const path=join(root,"openspec/changes",other);
  mkdirSync(path);
  writeFileSync(join(path,"tasks.md"),spec);
  const input2={...attach,id:other};
  ready(await confirm(second,input2,await preview(second,input2)));
  const {createPlanStageCore}=await installedModule("application/core");
  for(const session of ["a","b"]) {
    const core=createPlanStageCore({root,actor:{id:"alice",session,workspace:session}});
    for(const [name,mode] of [[id,"manual"],[other,"automatic"]]){
      const current=await core.read({action:"status",id:name});
      assert.equal(current.status,"READY",JSON.stringify(current.reasons));
      assert.equal(current.effective.settings.acceptance.mode,mode);
    }
  }
});

test("N04 просмотр смены схемы сравнивает фактические списки OpenSpec без записи",async t=>{
  const {root,dir}=setup(t,schema());
  const {createPlanStageCore}=await installedModule("application/core");
  const config=join(root,"openspec/config.yaml");
  const presets=[{path:join(root,"openspec"),use:["team"]}];
  mkdirSync(join(root,"openspec/presets"));
  writeFileSync(join(root,"openspec/presets/team.yaml"),"schema: team\n");
  writeFileSync(config,JSON.stringify({schema:"spec-driven",presets}));
  const loose=join(root,"openspec/changes","loose");
  for(const path of [dir,loose]) {
    mkdirSync(join(path,"work"),{recursive:true});
    writeFileSync(join(path,"tasks.md"),spec);
    writeFileSync(join(path,"work/api.md"),"- [ ] API\n");
  }
  const opts={root,openSpec:{collections:[{path:join(root,"openspec")}]}};
  const before=files(root);
  const input={action:"settings",proposedOpenSpec:JSON.stringify({schema:"team",presets})};
  const view=await createPlanStageCore(opts).read(input);
  assert.equal(view.status,"READY",JSON.stringify(view.reasons));
  assert.deepEqual(view.affected.map(item=>item.id),["loose"]);
  const [row]=view.affected;
  assert.equal(row.before.schema,"spec-driven");
  assert.equal(row.after.schema,"team");
  assert.deepEqual(row.before.tasks.map(t=>t.sourcePath),["tasks.md","tasks.md"]);
  assert.deepEqual(row.after.tasks.map(t=>t.sourcePath),["work/api.md"]);
  assert.equal((await createPlanStageCore(opts).read({...input,proposedOpenSpec:"schema: missing"})).status,"BLOCKED");
  const denied=await createPlanStageCore({...opts,observe:({id})=>({permissions:{read:id!=="loose"}})}).read(input);
  assert.equal(denied.status,"BLOCKED");
  assert.equal(denied.affected,undefined);
  assert.deepEqual(files(root),before);
  // Смена коллекции с тем же именем пресета.
  const path=join(root,"other");
  mkdirSync(join(path,"presets"),{recursive:true});
  writeFileSync(join(path,"presets/team.yaml"),"schema: spec-driven\n");
  writeFileSync(join(dir,".openspec.yaml"),"schema: team\npreset: team\n");
  opts.openSpec.collections.push({path});
  const pinned=files(root);
  const proposedOpenSpec=JSON.stringify({schema:"spec-driven",presets:[{path,use:["team"]}]});
  const moved=await createPlanStageCore(opts).read({action:"settings",proposedOpenSpec});
  assert.equal(moved.status,"READY",JSON.stringify(moved.reasons));
  assert.deepEqual(moved.affected.map(item=>item.id),[id]);
  assert.equal(moved.affected[0].before.tracks,"work/*.md");
  assert.equal(moved.affected[0].after.tracks,"tasks.md");
  assert.deepEqual(files(root),pinned);
});

test("N04 ручная правка при сравнении не меняет исходный список задач",async t=>{
  const {root,put,dir}=setup(t);
  const {createPlanStageCore}=await installedModule("application/core");
  const repo="https://example.invalid/team.git",sha="b".repeat(40);
  const path=join(root,"local");
  mkdirSync(join(path,"presets"),{recursive:true});
  writeFileSync(join(path,"presets/team.yaml"),"schema: spec-driven\n");
  const proposedOpenSpec=JSON.stringify({schema:"spec-driven",presets:[{repo,sha,use:["team"]}]});
  writeFileSync(join(root,"openspec/config.yaml"),proposedOpenSpec);
  const changed=spec.replace("Интерфейс","Ручная правка");
  let calls=0;
  const core=createPlanStageCore({root,openSpec:{collections:[{path:join(root,"missing"),repo,sha}],
    fetchCollection() {
      if(!calls++) {
        put("tasks.md",changed);
        mkdirSync(join(root,"openspec/changes/added"));
        writeFileSync(join(root,"openspec/changes/added/tasks.md"),spec);
      }
      return path;
    }}});
  const result=await core.read({action:"settings",proposedOpenSpec});
  assert.ok(calls>0);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  assert.deepEqual(result.affected,[]);
  assert.equal(readFileSync(join(dir,"tasks.md"),"utf8"),changed);
});

test("N04 просмотр настроек сверяет граф с зарегистрированной редакцией",async t=>{
  const {root,dir,options}=setup(t);
  ready(await confirm(options,attach,await preview(options)));
  const {createPlanStageCore}=await installedModule("application/core");
  const core=createPlanStageCore({root});
  const input={action:"settings",proposedOpenSpec:"schema: spec-driven\n"};
  assert.deepEqual((await core.read(input)).affected,[]);
  const path=join(dir,"stages.yaml");
  writeFileSync(path,"manual");
  const blocked=await core.read(input);
  assert.equal(blocked.status,"BLOCKED");
  assert.equal(blocked.reasons[0].code,"TASK_GRAPH");
  assert.equal(readFileSync(path,"utf8"),"manual");
});

test("create planstage готовит граф перед задачами",async t=>{
  const {dir,options}=setup(t,schema(true),true);
  const input={action:"create",id};
  const draft=ready(await confirm(options,input,await preview(options,input)));
  const next={action:"prepare-graph",id,expected:draft.stamp,graph};
  ready(await confirm(options,next,await preview(options,next)));
  assert.deepEqual(readdirSync(dir).sort(),[".openspec.yaml","stages.yaml"]);
});

test("регистрация двух клонов, потеря ответа, поколение и повтор исторического ID",async t=>{
  const {root,git,env,dir}=setup(t);
  git("add","openspec",".planstage/core.yaml");
  git("commit","-qm","fixture");
  const clone=join(root,"second");
  execFileSync("git",["clone","-q","--no-local",root,clone],{cwd:root,env:{...env,GIT_ALLOW_PROTOCOL:"file"}});
  const source=localRevisionSource(realpathSync(emptyProject().cwd));
  const pair=[root,clone].map(path=>optionsFor(path,source));
  const gate=Promise.withResolvers();
  let arrived=0;
  const registrations=[];
  const views=await Promise.all(pair.map(o=>preview(o)));
  const before=files(dir);
  const results=await Promise.all(pair.map((o,i)=>confirm({...o,state:{...o.state,register:async req=>{
    if(++arrived===2) gate.resolve();
    await gate.promise;
    const r=await o.state.register(req);
    if(r.status!=="READY") return r;
    registrations.push(i);
    return {status:"UNKNOWN",reasons:[{code:"LOST"}]};
  }}},attach,views[i])));
  assert.equal(registrations.length,1);
  assert.deepEqual(results.map(r=>r.status).sort(),["BLOCKED","UNKNOWN"]);
  for(const {root} of pair) assert.deepEqual(files(join(root,"openspec/changes",id)),before);
  const [winner]=registrations, o=pair[1-winner], p=views[winner];
  assert.equal((await confirm(o,attach,{...p,digest:digest("wrong")})).status,"BLOCKED");
  const first=ready(await confirm(o,attach,p));
  assert.equal(first.stamp.generation,1);
  assert.equal(first.effective.settings.acceptance.mode,"manual");
  const req={expected:first.stamp,operationId:"cancel",digest:digest("cancel")};
  ready(await o.state.commit(req,[coreEvent(req,"cancel","alice")]));
  const original=pair[winner];
  assert.equal((await confirm(original,attach,views[1-winner])).status,"BLOCKED");
  const second=ready(await confirm(original,attach,await preview(original)));
  assert.equal(second.stamp.generation,2);
  const after=files(join(original.root,"openspec/changes",id));
  await confirm(original,attach,p);
  assert.deepEqual(files(join(original.root,"openspec/changes",id)),after);
  assert.deepEqual(ready(await o.state.read(second.stamp)),second.stamp);
});

test("коллизия архива по местной дате и имя с датой",async t=>{
  const {options,root}=setup(t,undefined,true);
  const archive=join(root,"openspec/changes/archive");
  for(const name of ["2026-12-17-"+id,"2026-12-17-fix"]) mkdirSync(join(archive,name),{recursive:true});
  for(const name of readdirSync(archive)) writeFileSync(join(archive,name,"manual.md"),"Сохранить "+name);
  const old=files(archive);
  const create=(id,day)=>prepareChange({...options,now:()=>new Date(2026,11,day,0,30)},{action:"create",id});
  assert.equal((await create(id,17)).reasons[0].code,"ARCHIVE_TARGET_EXISTS");
  assert.equal((await create("2026-12-17-fix",18)).reasons[0].code,"ARCHIVE_TARGET_EXISTS");
  ready(await create(id,18));
  assert.deepEqual(files(archive),old);
});

test("подтверждение совместимого графа сохраняет комментарии и не создаёт лишний список",async t=>{
  const {options,put,dir}=setup(t);
  const p=await preview(options);
  const text="# решение автора\n"+p.diff.find(d=>d.path==="stages.yaml").after;
  put("stages.yaml",text);
  const input={action:"attach",id};
  const view=await preview(options,input);
  assert.deepEqual(view.diff.map(d=>d.path),["tasks.md"]);
  ready(await confirm(options,input,view));
  assert.equal(readFileSync(join(dir,"stages.yaml"),"utf8"),text);
});

test("обрыв после части файлов, смена defaults, сверка каждого байта и потеря ответа commit",async t=>{
  const {options,root,configure,put,dir}=setup(t);
  const {state}=options;
  const p=await preview(options);
  const edited=p.diff.find(d=>d.path==="tasks.md").after;
  const interrupted={...options,state:{...state,register:async req=>{
    ready(await state.register(req));
    put("tasks.md",edited);
    throw Error("lost");
  }}};
  assert.equal((await confirm(interrupted,attach,p)).status,"UNKNOWN");
  put("tasks.md",edited+"пользователь");
  assert.notEqual((await confirm(options,attach,p)).status,"READY");
  assert.equal(readFileSync(join(dir,"tasks.md"),"utf8"),edited+"пользователь");
  assert.ok(!existsSync(join(dir,"stages.yaml")));
  put("tasks.md",edited);
  configure("automatic");
  const second=optionsFor(root);
  const lost={...second,state:{...state,commit:async(...args)=>{
    ready(await state.commit(...args));
    throw Error("lost");
  }}};
  assert.equal((await confirm(lost,attach,p)).status,"UNKNOWN");
  const after=files(dir);
  const recovered=ready(await confirm(second,attach,p));
  assert.deepEqual(files(dir),after);
  assert.equal(recovered.effective.settings.acceptance.mode,"manual");
  assert.equal(ready(await state.inspect(recovered.stamp)).events.length,1);
});

test("смена обязательных правил клиента после регистрации прерывает запись",async t=>{
  const {options,dir}=setup(t);
  const p=await preview(options);
  const before=files(dir);
  const lost={...options,state:{...options.state,register:async request=>{
    ready(await options.state.register(request));
    throw Error("lost");
  }}};
  assert.equal((await confirm(lost,attach,p)).status,"UNKNOWN");
  const blocked={...options,policy:{constraints:{allowedTypes:["research"]}}};
  assert.equal((await confirm(blocked,attach,p)).status,"BLOCKED");
  assert.deepEqual(files(dir),before);
});

test("создание с пресетом сохраняет выбор автора и запись OpenSpec",async t=>{
  const {options,root,dir}=setup(t,undefined,true);
  const path=join(root,"collection");
  mkdirSync(join(path,"presets"),{recursive:true});
  writeFileSync(join(path,"presets/example.yaml"),"schema: spec-driven\n");
  writeFileSync(join(root,"openspec/config.yaml"),JSON.stringify({presets:[{path,use:["example"]}]}));
  const o={...options,openSpec:{collections:[{path}]}};
  const input={action:"create",id,type:"research",settings:{acceptance:{mode:"automatic"}}};
  const view=await preview(o,input);
  assert.equal(view.binding.preset,"example");
  assert.equal(view.effective.type,"research");
  assert.equal(view.effective.settings.acceptance.mode,"automatic");
  ready(await confirm(o,input,view));
  assert.equal(readFileSync(join(dir,".openspec.yaml"),"utf8"),view.diff[0].after);
});

test("P05 разные маски запрещают создание и подключение до регистрации",async t=>{
  const bad=schema();
  bad.apply.tracks="work/**/*.md";
  const {options,dir}=setup(t,bad,true);
  assert.equal((await prepareChange(options,{action:"create",id})).reasons[0].code,"TASK_PATTERN");
  mkdirSync(join(dir,"work"),{recursive:true});
  writeFileSync(join(dir,"work/api.md"),"- [ ] T-01 Сделать API\n- [ ] T-02 Показать API");
  assert.equal((await prepareChange(options,attach)).reasons[0].code,"TASK_PATTERN");
  assert.equal(ready(await options.state.lookup(key)).lastGeneration,0);
});

test("N03 привязка store меняется перед записью после проверки CLI",async t=>{
  const {root,options}=setup(t,undefined,true);
  const external=setup(t);
  const pointer=join(root,"openspec/config.yaml");
  writeFileSync(pointer,"store: team\n");
  mkdirSync(join(external.root,".openspec-store"));
  writeFileSync(join(external.root,".openspec-store/store.yaml"),"version: 1\nid: team\n");
  const o={...options,openSpec:{store:{id:"team",path:external.root}},
    projectBinding:{...options.projectBinding,store:external.root,storeId:"team"}};
  const policyHash=policyProof(o,JSON.parse(readFileSync(join(root,".planstage/core.yaml"),"utf8")));
  const state=o.state=createStateClient({...key,root,store:"team",policyHash});
  const p=await preview(o), before=files(external.dir);
  let inspections=0;
  const race={...o,state:{...state,inspect:async stamp=>{
    const current=await state.inspect(stamp);
    if(++inspections===2) writeFileSync(pointer,"store: wrong\n");
    return current;
  }}};
  const rejected=await confirm(race,attach,p);
  assert.equal(rejected.status,"BLOCKED");
  assert.equal(rejected.reasons[0].code,"OPENSPEC_CHANGED");
  assert.deepEqual(files(external.dir),before);
  writeFileSync(pointer,"store: team\n");
  ready(await confirm(o,attach,p));
  assert.ok(existsSync(join(external.dir,"stages.yaml")));
  assert.ok(!existsSync(join(root,"openspec/changes",id)));
});

for(const action of ["attach","create"]) test(action+" после смены даты восстанавливает подтверждённые байты",async t=>{
  const {options,root,dir}=setup(t,undefined,action==="create");
  const input=action==="create"?{action,id}:attach;
  const {state}=options;
  let day=17;
  const o={...options,now:()=>new Date(2026,11,day,day===17?23:0,30)};
  const view=await preview(o,input);
  const lost={...o,state:{...state,register:async req=>{
    ready(await state.register(req));
    throw Error("lost");
  }}};
  assert.equal((await confirm(lost,input,view)).status,"UNKNOWN");
  day++;
  const today=join(root,"openspec/changes/archive/2026-12-18-"+id);
  mkdirSync(today,{recursive:true});
  assert.equal((await confirm(o,input,view)).reasons[0].code,"ARCHIVE_TARGET_EXISTS");
  rmSync(today,{recursive:true});
  mkdirSync(join(root,view.archive));
  const result=ready(await confirm(o,input,view));
  assert.equal(result.stamp.generation,1);
  for(const entry of view.diff) assert.equal(readFileSync(join(dir,entry.path),"utf8"),entry.after);
});

test("create после mkdir без метаданных использует явный выбор из снимка",async t=>{
  const {options,root,dir}=setup(t,schema(),true);
  writeFileSync(join(root,"openspec/config.yaml"),"schema: spec-driven\n");
  const input={action:"create",id,schema:"team"};
  const view=await preview(options,input);
  const lost={...options,state:{...options.state,register:async req=>{
    ready(await options.state.register(req));
    mkdirSync(dir);
    throw Error("interrupted");
  }}};
  assert.equal((await confirm(lost,input,view)).status,"UNKNOWN");
  writeFileSync(join(dir,"manual.md"),"ручной текст");
  assert.notEqual((await confirm(options,input,view)).status,"READY");
  assert.deepEqual(readdirSync(dir),["manual.md"]);
  rmSync(join(dir,"manual.md"));
  const draft=ready(await confirm(options,input,view));
  assert.equal(draft.binding.schema,"team");
  const path=join(dir,"work/api.md");
  mkdirSync(join(dir,"work"));
  const body="- [ ] T-01 Сделать API\n- [ ] T-02 Показать API\n";
  writeFileSync(path,body);
  const next={action:"prepare-graph",id,expected:draft.stamp,graph};
  const saved=ready(await confirm(options,next,await preview(options,next)));
  assert.deepEqual(saved.tasks.map(t=>t.sourcePath),["work/api.md","work/api.md"]);
  assert.equal(readFileSync(path,"utf8"),body);
  assert.ok(!existsSync(join(dir,"tasks.md")));
  assert.equal(readFileSync(join(root,"openspec/config.yaml"),"utf8"),"schema: spec-driven\n");
  assert.equal(readFileSync(join(dir,".openspec.yaml"),"utf8"),view.diff[0].after);
});

for(const race of ["selected","other","shadow"]) test("N03 N05 пресеты перед записью "+race,async t=>{
  const {options,root,dir,put}=setup(t);
  const path=join(root,"collection");
  mkdirSync(join(path,"presets"),{recursive:true});
  const first=join(path,"presets/example.yaml"),second=join(path,"presets/second.yaml");
  for(const target of [first,second]) writeFileSync(target,"schema: spec-driven\n");
  writeFileSync(join(root,"openspec/config.yaml"),JSON.stringify({presets:[{path,use:["example","second"]}]}));
  put(".openspec.yaml","preset: example\n");
  const o={...options,openSpec:{collections:[{path}]}};
  const p=await preview(o), before=files(dir);
  let inspections=0;
  const racing={...o,state:{...o.state,inspect:async stamp=>{
    const current=await o.state.inspect(stamp);
    if(++inspections===2) {
      if(race==="selected") writeFileSync(first,"schema: custom\n");
      if(race==="other") rmSync(second);
      if(race==="shadow") {
        mkdirSync(join(path,"schemas/spec-driven"),{recursive:true});
        writeFileSync(join(path,"schemas/spec-driven/schema.yaml"),"name: spec-driven\n");
      }
    }
    return current;
  }}};
  assert.equal((await confirm(racing,attach,p)).status,"BLOCKED");
  assert.deepEqual(files(dir),before);
});

test("N10 новый просмотр в отставшем клоне не получает чужую обязательную политику",async t=>{
  const {root,dir,git,env}=setup(t);
  git("add","openspec",".planstage/core.yaml");
  git("commit","-qm","fixture");
  const clone=join(root,"old");
  execFileSync("git",["clone","-q","--no-local",root,clone],{cwd:root,env:{...env,GIT_ALLOW_PROTOCOL:"file"}});
  const source=localRevisionSource(realpathSync(emptyProject().cwd));
  const a=optionsFor(root,source), b=optionsFor(clone,source);
  const old=ready(await a.state.project());
  const before=files(dir);
  const view=await preview(b);
  const policy={version:4,project:key.project,constraints:{allowedTypes:["research"]}};
  const policyHash=policyProof(a,policy);
  ready(await a.state.setPolicy(old.version,policyHash));
  const forged={...b,state:createStateClient({...key,root:clone,source,policyHash})};
  for(const o of [b,forged]) {
    assert.equal((await prepareChange(o,attach)).status,"BLOCKED");
    assert.equal((await confirm(o,attach,view)).status,"BLOCKED");
  }
  assert.deepEqual(files(join(clone,"openspec/changes",id)),before);
  writeFileSync(join(clone,".planstage/core.yaml"),JSON.stringify(policy));
  const current=optionsFor(clone,source);
  const input={...attach,type:"research"};
  assert.equal(ready(await confirm(current,input,await preview(current,input))).effective.type,"research");
});

test("N10 локальный клиент не заменяет обязательный общий источник",async t=>{
  const {root,dir}=setup(t);
  const project={version:4,project:key.project,coordination:{registry:"shared"}};
  writeFileSync(join(root,".planstage/core.yaml"),JSON.stringify(project));
  const before=files(dir);
  const options=optionsFor(root);
  assert.equal((await prepareChange(options,attach)).status,"UNKNOWN");
  assert.deepEqual(files(dir),before);
  await preview(optionsFor(root,localRevisionSource(realpathSync(emptyProject().cwd))));
});

for(const variant of ["local-unused","local-builtin","local-schema","absolute-schema","remote-unused","remote-schema"]) {
  test("восстановление регистрации в другом клоне с пресетом "+variant,async t=>{
    const {root,dir,git,env,put}=setup(t);
    const chosen=!variant.endsWith("unused"), custom=variant.endsWith("schema");
    const pin=variant.startsWith("remote")?{repo:"https://example.invalid/team.git",sha:"a".repeat(40)}:undefined;
    const collection=join(root,"collection");
    mkdirSync(join(collection,"presets"),{recursive:true});
    writeFileSync(join(collection,"presets/example.yaml"),"schema: "+(custom?"team":"spec-driven")+"\n");
    if(custom) {
      mkdirSync(join(collection,"schemas/team/templates"),{recursive:true});
      writeFileSync(join(collection,"schemas/team/schema.yaml"),JSON.stringify(schema()));
      writeFileSync(join(collection,"schemas/team/templates/list.md"),"## Work\n");
      rmSync(join(dir,"tasks.md"));
      mkdirSync(join(dir,"work"));
      put("work/api.md","- [x] Реализовать API\n- [ ] T-02 Интерфейс");
    }
    if(chosen) put(".openspec.yaml","preset: example\n");
    const absolute=variant==="absolute-schema";
    const link=pin??{path:absolute?collection:"../collection"};
    writeFileSync(join(root,"openspec/config.yaml"),JSON.stringify({presets:[{...link,use:["example"]}]}));
    git("add","openspec","collection",".planstage/core.yaml");
    git("commit","-qm","fixture");
    const clone=join(root,"second");
    execFileSync("git",["clone","-q","--no-local",root,clone],{cwd:root,env:{...env,GIT_ALLOW_PROTOCOL:"file"}});
    const source=localRevisionSource(realpathSync(emptyProject().cwd));
    const [a,b]=[root,clone].map(path=>({...optionsFor(path,source),
      openSpec:{collections:[{...pin,path:absolute?collection:join(path,"collection")}]}}));
    const p=await preview(a),before=files(dir);
    assert.equal(p.binding.preset,chosen?"example":undefined);
    const lost={...a,state:{...a.state,register:async req=>{
      ready(await a.state.register(req));
      throw Error("lost");
    }}};
    assert.equal((await confirm(lost,attach,p)).status,"UNKNOWN");
    const target=join(clone,"openspec/changes",id);
    const local=join(absolute?root:clone,"collection/presets/example.yaml");
    const original=readFileSync(local);
    writeFileSync(local,Buffer.concat([original,Buffer.from("# changed\n")]));
    assert.equal((await confirm(b,attach,p)).status,"BLOCKED");
    assert.deepEqual(files(target),before);
    writeFileSync(local,original);
    const recovered=ready(await confirm(b,attach,p));
    assert.equal(recovered.stamp.generation,1);
    assert.equal(recovered.binding.preset,chosen?"example":undefined);
    for(const entry of p.diff) assert.equal(readFileSync(join(target,entry.path),"utf8"),entry.after);
    assert.deepEqual(files(dir),before);
  });
}

test("P04 P05 отсутствие отслеживания, занятый граф и разные маски при полном ответе apply",async t=>{
  const {runOpenSpec}=await installedModule("application/core-openspec");
  for(const kind of ["missing","occupied","patterns"]) {
    const definition=schema();
    if(kind==="missing") delete definition.apply;
    if(kind==="patterns") definition.artifacts[0].generates="work/**/*.md";
    const {options,dir,root,put}=setup(t,definition);
    mkdirSync(join(dir,"work"));
    put("work/api.md","- [ ] T-01 Сделать API\n- [ ] T-02 Показать API");
    if(kind==="occupied") put("stages.yaml","foreign: true\n");
    const tree=()=>files(join(root,"openspec"));
    const before=tree();
    const commands=[attach];
    if(kind==="patterns") {
      const home=temporaryProject(t).root;
      const apply=ready(await runOpenSpec(root,["instructions","apply","--change",id,"--json"],id,home));
      assert.equal(apply.progress.total,2);
      assert.equal(apply.tasks.length,2);
      assert.deepEqual(apply.tasks.map(task=>task.description),["T-01 Сделать API","T-02 Показать API"]);
      commands.push({action:"create",id:"fresh"});
    }
    for(const input of commands) {
      const result=await prepareChange(options,input);
      assert.equal(result.status,"BLOCKED");
      assert.equal(result.reasons[0].code,kind==="occupied"?"INVALID_SETTINGS":"TASK_PATTERN",JSON.stringify(result.reasons));
      if(kind==="occupied") assert.match(result.reasons[0].message,/stages\.yaml/);
      if(kind==="patterns") for(const mask of ["work/*.md","work/**/*.md"]) assert.ok(result.reasons[0].message.includes(mask));
      assert.equal(ready(await options.state.lookup({...key,id:input.id})).lastGeneration,0);
      assert.deepEqual(tree(),before);
    }
  }
});

async function remoteProject(t,changeSha,cache="separate") {
  const {root,dir}=setup(t);
  const {createPlanStageCore}=await installedModule("application/core");
  const repo="https://example.invalid/team.git",first="a".repeat(40),next="b".repeat(40);
  const config=sha=>JSON.stringify({presets:[{repo,sha,use:["team"]}]});
  writeFileSync(join(root,"openspec/config.yaml"),config(first));
  for(const path of [dir,join(root,"openspec/changes/second")]) {
    mkdirSync(path,{recursive:true});
    writeFileSync(join(path,".openspec.yaml"),"schema: team\npreset: team\n");
    writeFileSync(join(path,"tasks.md"),"- [ ] Original\n");
    writeFileSync(join(path,"other.md"),"- [ ] Replacement\n");
  }
  const calls=[];
  const collections=[first,next].map(sha=>({repo,sha,
    path:join(root,cache==="shared" || cache==="dynamic" && sha===first?"shared":"missing-"+sha)}));
  const openSpec={collections,fetchCollection({sha}) {
    calls.push(sha);
    const path=join(root,changeSha?"shared":"cache-"+calls.length);
    const tracks=sha===first?"tasks.md":"other.md";
    const definition=schema();
    definition.apply.tracks=definition.artifacts[0].generates=tracks;
    mkdirSync(join(path,"presets"),{recursive:true});
    for(const preset of ["team","extra","backup"])
      writeFileSync(join(path,"presets",preset+".yaml"),"schema: team\n");
    mkdirSync(join(path,"schemas/team/templates"),{recursive:true});
    writeFileSync(join(path,"schemas/team/schema.yaml"),JSON.stringify(definition));
    writeFileSync(join(path,"schemas/team/templates/list.md"),"## Work\n");
    return path;
  }};
  if(cache==="dynamic") {
    openSpec.fetchCollection({sha:first});
    calls.length=0;
  }
  const core=createPlanStageCore({root,openSpec});
  const offline=createPlanStageCore({root,openSpec:{collections}});
  const settings={action:"settings",proposedOpenSpec:config(changeSha?next:first)};
  const unavailable=createPlanStageCore({root,openSpec:{collections,fetchCollection(){throw Error("offline");}}});
  return {root,core,offline,unavailable,calls,repo,first,next,settings};
}

async function remoteSelection(t,changeSha,cache) {
  const {core,calls,first,next,settings}=await remoteProject(t,changeSha,cache);
  const result=await core.read(settings);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  return {affected:result.affected,calls,first,next};
}

test("N04 одна версия удалённой коллекции в разных каталогах не меняет выбор",async t=>{
  const {affected,calls,first}=await remoteSelection(t,false);
  assert.deepEqual(affected,[]);
  assert.deepEqual(calls,[first]);
});

test("N04 две версии удалённой коллекции в одном каталоге дают разные списки для каждого изменения",async t=>{
  for(const cache of ["separate","shared"]) {
    const {affected,calls,first,next}=await remoteSelection(t,true,cache);
    assert.deepEqual(affected.map(row=>row.id).sort(),[id,"second"]);
    for(const {before,after} of affected) {
      assert.deepEqual(before.tasks.map(task=>task.sourcePath),["tasks.md"]);
      assert.deepEqual(after.tasks.map(task=>task.sourcePath),["other.md"]);
    }
    assert.deepEqual(calls,[first,next]);
  }
});

test("N04 status после просмотра другой версии в общем кеше читает действующий SHA",async t=>{
  const {core,settings,calls,first,next}=await remoteProject(t,true,"shared");
  async function current() {
    const view=await core.read({action:"status",id});
    assert.equal(view.status,"READY",JSON.stringify(view.reasons));
    assert.deepEqual(view.tasks.map(task=>task.sourcePath),["tasks.md"]);
  }
  await current();
  assert.equal((await core.read(settings)).status,"READY");
  await current();
  assert.deepEqual(calls,[first,first,next,first]);
});

test("N04 общий кеш без подтверждения версии недоступен при сравнении и чтении",async t=>{
  const {core,offline,unavailable,settings}=await remoteProject(t,true,"shared");
  const status={action:"status",id};
  assert.equal((await core.read(status)).status,"READY");
  for(const client of [unavailable,offline]) for(const input of [settings,status]) {
    const result=await client.read(input);
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.reasons[0].code,"OPENSPEC_COLLECTION");
  }
});

test("N04 три пресета в общем кеше разрешаются по двум версиям за одно чтение",async t=>{
  const {root,core,calls,repo,first,next}=await remoteProject(t,true,"shared");
  const presets=[{repo,sha:first,use:["extra"]},{repo,sha:next,use:["backup"]},{repo,sha:first,use:["team"]}];
  writeFileSync(join(root,"openspec/config.yaml"),JSON.stringify({presets}));
  const view=await core.read({action:"status",id});
  assert.equal(view.status,"READY",JSON.stringify(view.reasons));
  assert.deepEqual(view.tasks.map(task=>task.sourcePath),["tasks.md"]);
  assert.deepEqual(calls,[first,next]);
});

test("N04 загрузчик записал другую версию в кеш действующего SHA при разных объявленных путях",async t=>{
  const {core,offline,unavailable,settings,calls,first,next}=await remoteProject(t,true,"dynamic");
  const status={action:"status",id};
  async function current(client) {
    const view=await client.read(status);
    assert.equal(view.status,"READY",JSON.stringify(view.reasons));
    assert.deepEqual(view.tasks.map(task=>task.sourcePath),["tasks.md"]);
  }
  await current(offline);
  await current(core);
  const review=await core.read(settings);
  assert.equal(review.status,"READY",JSON.stringify(review.reasons));
  assert.deepEqual(review.affected.map(item=>item.after.tracks),["other.md","other.md"]);
  await current(core);
  assert.deepEqual(calls,[first,first,next,first]);
  const missing=await unavailable.read(status);
  assert.equal(missing.status,"UNKNOWN");
  assert.equal(missing.reasons[0].code,"OPENSPEC_COLLECTION");
});

test("N04 две готовые копии кеша требуют подтверждения каждой пары при наличии загрузчика",async t=>{
  const {root,core,offline,unavailable,calls,settings,first,next}=await remoteProject(t,true);
  for(const sha of [first,next]) {
    const path=join(root,"missing-"+sha);
    const definition=schema();
    definition.apply.tracks=definition.artifacts[0].generates=sha===first?"tasks.md":"other.md";
    mkdirSync(join(path,"presets"),{recursive:true});
    writeFileSync(join(path,"presets/team.yaml"),"schema: team\n");
    mkdirSync(join(path,"schemas/team/templates"),{recursive:true});
    writeFileSync(join(path,"schemas/team/schema.yaml"),JSON.stringify(definition));
    writeFileSync(join(path,"schemas/team/templates/list.md"),"## Work\n");
  }
  for(const client of [offline,core]) {
    const result=await client.read(settings);
    assert.equal(result.status,"READY",JSON.stringify(result.reasons));
    assert.deepEqual(result.affected.map(({before,after})=>[before.tracks,after.tracks]),
      Array(2).fill(["tasks.md","other.md"]));
  }
  assert.deepEqual(calls,[first,next]);
  const missing=await unavailable.read(settings);
  assert.equal(missing.status,"UNKNOWN");
  assert.equal(missing.reasons[0].code,"OPENSPEC_COLLECTION");
});

test("F2 attach сохраняет прежний снимок и не регистрирует неверную область",async t=>{
  const {dir,options}=setup(t);
  const before=files(dir);
  const input=scope=>({...attach,graph:{...graph,settings:{acceptance:{mode:"manual",scope}}}});
  await preview(options,input({kind:"plan",id}));
  for(const scope of [{kind:"task",id:"missing"},{kind:"plan",id:"other"}]){
    const result=await prepareChange(options,input(scope));
    assert.equal(result.status,"BLOCKED");
    assert.deepEqual(result.reasons,[{code:"INVALID_SETTINGS",message:"settings.acceptance.scope"}]);
    assert.deepEqual(files(dir),before);
    assert.equal(ready(await options.state.lookup(key)).lastGeneration,0);
  }
});

for(const scope of [{kind:"plan",id:"other"},{kind:"task",id:"missing"}])
  test("F2 prepare-graph исправляет только неверную ссылку старого черновика "+scope.kind,async t=>{
    const {options,put}=setup(t,undefined,true);
    const input={action:"propose",id,goal:"Каталог"};
    const {stamp}=ready(await confirm(options,input,await preview(options,input)));
    const {state}=options;
    const initial=ready(await state.inspect(stamp)).events[0].snapshot;
    // Имитируем чтение сохранённого до исправления выбора через StateClient.
    const legacy={...options,state:{...state,snapshot:async ref=>{
      const result=await state.snapshot(ref);
      if(ref.sha256===initial.sha256){
        const {effective}=ready(result).choice;
        effective.settings.acceptance.scope=effective.graph.settings.acceptance.scope=scope;
      }
      return result;
    }}};
    put("tasks.md",spec);
    const next={action:"prepare-graph",id,expected:stamp,graph};
    const settings={acceptance:{scope:{kind:scope.kind,id:scope.kind==="plan"?id:"T-01"}}};
    const fixed={...next,settings};
    assert.equal((await prepareChange(legacy,next)).reasons[0].code,"INVALID_SETTINGS");
    assert.equal((await prepareChange(options,fixed)).reasons[0].code,"SAVED_CHOICE");
    const changed={...next,settings:{acceptance:{...settings.acceptance,mode:"none"}}};
    assert.equal((await prepareChange(legacy,changed)).reasons[0].code,"SAVED_CHOICE");
    const result=ready(await confirm(legacy,fixed,await preview(legacy,fixed)));
    assert.deepEqual(result.effective.settings.acceptance,{mode:"manual",scope:settings.acceptance.scope});
    assert.equal(result.stamp.revision,2);
  });
