import test from "node:test";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {execFileSync,spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {interrupted} from "./core-document-faults.mjs";
import {startUI} from "../../dist/cli/ui.mjs";
import {createPlanStageCore,coreDecision} from "../../dist/index.js";

const cli=fileURLToPath(new URL("../../bin/planstage.mjs",import.meta.url));
const ready=result=>{assert.equal(result.status,"READY",JSON.stringify(result.reasons));return result;};
const id="timer",unit="A",goal="Таймер",reason="Проверка",path="input.md";
const draft={goal,units:[{id:unit,title:"Проверить",kind:"stage"}]};
const original="# Таймер\r\nРучной текст\r\n- [x] Проверить\r\n- [ ] Проверить\r\n";
const mapping={0:"A",1:"B"};
const operationId="missing",digest="0".repeat(64);
function snapshot(root) {
  return readdirSync(root,{recursive:true}).sort().map(p=>[p,statSync(join(root,p)).isFile()?readFileSync(join(root,p),"base64"):null]);
}
async function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-parity-"));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  execFileSync("git",["init","--quiet"],{cwd:root});
  writeFileSync(join(root,path),original);
  const api=createPlanStageCore({root});
  const app=await startUI(root,{core:{}});
  t.after(()=>app.close());
  const {origin,hash}=new URL(app.url);
  async function post(route,body,token) {
    const res=await fetch(origin+"/api/"+route,{method:"POST",body:JSON.stringify(body),
      headers:{origin,"content-type":"application/json",authorization:"Bearer "+token}});
    assert.equal(res.status,200);
    return res.json();
  }
  const {token}=await post("session",{key:hash.slice(1)});
  async function parity(method,input,{unchanged=true}={}) {
    const before=unchanged&&snapshot(root);
    const {action,tool,...params}=input;
    const args=["core",tool??action??"recover","--json"];
    if(tool&&params.mode) {args.push(params.mode);delete params.mode;}
    if(["preview","apply"].includes(method)) args.push("--"+method);
    const label=args.join(" ")+" "+JSON.stringify(params);
    const expected=await api[method](input);
    const subprocess=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:"utf8",input:JSON.stringify(params)});
    assert.equal(subprocess.status,{READY:0,BLOCKED:1,UNKNOWN:2}[expected.status],label+" "+subprocess.stderr);
    const command=JSON.parse(subprocess.stdout);
    const web=await post("core",{method,input},token);
    function summary(result) {
      const row=r=>r&&({status:r.status,done:r.done,total:r.total,codes:r.reasons?.map(reason=>reason.code),subject:r.subject,
        nextActions:r.nextActions,action:r.action,unit:r.unit?.id??r.unit,id:r.id??r.plan?.id});
      return JSON.parse(JSON.stringify({...row(result),execution:row(result.axes?.execution),confirmed:row(result.axes?.confirmed),
        accepted:result.axes?.accepted?.state,decision:row(result.decision),next:row(result.next),
        partial:result.partial,issues:result.issues,documents:result.inventory?.documents,
        eligible:result.eligible?.map(row),plans:result.plans?.map(row),nextNodes:result.nextNodes?.map(row),
        phase:result.phase,rolledBack:result.rolledBack,importSource:result.importSource,completion:row(result.completion),
        selectionMode:result.selectionMode,selection:result.selection?.map(r=>r.id),
        ...(input.action==="context"&&{text:result.text,attempts:result.attempts,omitted:result.omitted,reviews:result.reviews}),
        archive:result.archive,operations:result.operations,capabilities:result.capabilities,settings:result.settings,dependencies:result.dependencies}));
    }
    assert.deepEqual(summary(command),summary(expected),"CLI "+label);
    assert.deepEqual(summary(web),summary(expected),"UI "+label);
    if(unchanged) assert.deepEqual(snapshot(root),before,label);
    return expected;
  }
  async function execute(input) {
    const {operationId,digest}=ready(await api.preview(input));
    return ready(await api.apply({...input,operationId,digest}));
  }
  return {api,root,parity,execute};
}

test("Каталог перечисляет входы переходов, включая обязательные связи",async t=>{
  const {api}=await fixture(t);
  const {operations}=ready(await api.read({action:"catalog"}));
  for(const [action,key] of Object.entries({block:"reason",revert:"reference",supersede:"replacement","follow-up":"previous"})) {
    const op=operations.find(o=>o.id===action);
    assert.ok(op.inputs.includes(key),action+"."+key);
    assert.equal(op.parameters.find(p=>p.name===key).required,true);
  }
});

// Список примеров независим от описания API. Для запросов без обязательных
// полей нет отрицательного варианта. У инструментов остаётся обязательный mode.
const reads={list:{query:"таймер"},catalog:{},explore:{query:"таймер"},doctor:{},inspectImport:{path,mapping},
  status:{id},context:{id,unit},next:{id},history:{id},evaluate:{id,operation:"begin",params:{unit}},
  checks:{id},continue:{id},receipt:{id:"closed",generation:1},candidates:{id,unit},compare:{id,baseKind:"previous"}};
const changes={propose:{...draft,id:"draft"},create:{...draft,id:"new"},activate:{id:"pending"},
  revise:{id,change:{goal:"Новая цель"},reason},layout:{id,layout:"directory"},begin:{id,unit},finish:{id,unit},
  block:{id,reason},resume:{id:"paused",reason},claim:{id,unit},release:{id,unit},assign:{id,unit,assignee:"user"},
  review:{id,decision:"approved"},verify:{id},deliver:{id,reference:"proof",reason},link:{id,source:"git",target:"main",externalId:"A"},
  accept:{id,decision:"approved"},complete:{id},archive:{id:"closed"},restore:{id:"archived"},cancel:{id,reason},
  rollback:{...draft,id:"undo",reason,previous:"closed",checks:[{id:"check",type:"unit"}]},
  reopen:{id:"closed",reason},retire:{id,unit,reason},revert:{id:"closed",reference:"pr-1",reason},transfer:{id,owner:"user",reason},
  sync:{id,delta:"D"},supersede:{id,replacement:"closed",reason},"follow-up":{...draft,id:"other",previous:id}};
const install={clients:["codex"]}, extension={id:"module"};
const steps=[{id:"one",project:"other",target:"main",expected:"a",revision:"b"}];
const desktop={id,unit,thread:"local",intent:"execute"};
const settingsChange={language:"en",layout:"directory"};
const tools={settings:{inspect:{},preview:{change:settingsChange},apply:{change:settingsChange,operationId,digest}},
  clients:{list:{},preview:install,apply:{...install,operationId,digest}},
  extensions:{list:{},validate:{},inspect:extension,enable:extension,disable:extension,
    preview:{...extension,target:id},apply:{...extension,target:id,operationId,digest}},
  migrate:{inspect:{},preview:{},apply:{operationId,digest},verify:{operationId},rollback:{operationId}},
  workspace:{inspect:{},preview:{steps},apply:{steps,operationId,digest},recover:{steps,operationId,digest}},
  desktop:{inspect:{},preview:desktop,apply:{...desktop,operationId,digest}}};
const modes={context:["minimal","focused","stage","full","adaptive"],verify:["plan","focused","affected","stage","full","final"],
  recover:["finish","rollback"]};

test("API, CLI и обработчик UI согласны для каждого чтения, просмотра, режима инструмента и восстановления",async t=>{
  const {api,parity,execute}=await fixture(t);
  for(const name of [id,"pending","closed","paused","archived"])
    await execute({...draft,id:name,action:name==="pending"?"propose":"create"});
  await execute({action:"block",id:"paused",reason});
  await execute({action:"cancel",id:"archived",reason});
  await execute({action:"archive",id:"archived"});
  await execute({action:"finish",id:"closed",unit});
  await execute({action:"complete",id:"closed"});
  const {operations}=ready(await parity("read",{action:"catalog"}));
  assert.deepEqual(operations.map(o=>o.id).sort(),[...Object.keys(reads),...Object.keys(changes),...Object.keys(tools),"recover"].sort());
  for(const op of operations) {
    assert.deepEqual(op.inputs,op.parameters.map(p=>p.name),op.id);
    assert.ok(Array.isArray(op.alternatives));
    if(!op.available) assert.ok(op.reasons.length&&op.alternatives.some(a=>operations.find(o=>o.id===a)?.available));
    const {id:action,kind}=op;
    const method={tool:"tools",change:"preview",read:"read",recovery:"recover"}[kind];
    const expectedModes=tools[action]?Object.keys(tools[action]):modes[action]??[];
    assert.deepEqual(op.modes.toSorted(),expectedModes.toSorted(),action);
    for(const mode of op.modes.length?op.modes:[undefined]) {
      const params=kind==="tool"?tools[action][mode]:kind==="recovery"?{operationId}:(reads[action]??changes[action]);
      const input={...params,...(kind==="tool"?{tool:action}:kind==="recovery"?{}:{action}),...(mode&&{mode})};
      if(action==="verify"&&["focused","stage"].includes(mode)) input.focus=unit;
      if(action==="verify"&&mode==="plan") Object.assign(input,{selectionMode:"focused",focus:unit});
      for(const field of Object.keys(input)) if(!["action","tool"].includes(field))
        assert.ok(op.inputs.includes(field),action+"."+field);
      const result=await parity(method,input);
      assert.ok(["READY","BLOCKED","UNKNOWN"].includes(result.status));
      if(action==="revert") {
        assert.equal(result.status,"UNKNOWN");
        assert.equal(result.reasons[0].code,"REVERSION_REQUIRED");
      } else if(action==="verify"&&mode==="affected") {
        assert.equal(result.status,"UNKNOWN");
        assert.equal(result.reasons[0].code,"COVERAGE_UNKNOWN");
      } else if(kind==="read"&&!["candidates","compare"].includes(action) ||
          kind==="change"&&!["claim","release","assign","deliver","link","accept","complete","transfer","sync"].includes(action)) {
        ready(result);
      }
      if(action==="extensions"&&["preview","apply"].includes(mode)) {
        assert.equal(result.status,"UNKNOWN");
        assert.equal(result.reasons[0].code,"EXTENSION_RESULT");
      } else if(kind==="tool"&&["clients","extensions"].includes(action)&&["validate","list","preview"].includes(mode)) ready(result);
      if(action==="status") {ready(result);assert.equal(result.completion.status,"BLOCKED");}
      if(action==="recover") assert.equal(result.reasons[0].code,"OPERATION_NOT_FOUND");
      const required=op.parameters.filter(p=>p.required&&Object.hasOwn(input,p.name));
      if(!required.length) {assert.equal(kind,"read");continue;}
      const missing=required.at(-1).name;
      const invalid={...input};
      delete invalid[missing];
      assert.notEqual((await parity(method,invalid)).status,"READY",action+" without "+missing);
    }
  }
  const input={action:"block",...changes.block};
  const view=ready(await api.preview(input));
  const confirm={...input,operationId:view.operationId,digest:view.digest};
  const {reason:omitted,...incomplete}=confirm;
  assert.notEqual((await parity("apply",incomplete)).status,"READY");
  ready(await parity("apply",confirm,{unchanged:false}));
  ready(await parity("recover",{operationId:view.operationId,mode:"finish"}));
  const preview=ready(await api.tools({tool:"clients",mode:"preview",...install}));
  const request={tool:"clients",mode:"apply",...install,digest:preview.digest,operationId:preview.operationId};
  assert.notEqual((await parity("tools",{...request,clients:undefined})).status,"READY");
  ready(await parity("tools",request,{unchanged:false}));
  assert.equal(ready(await parity("read",{action:"status",id})).plan.status,"blocked");
});

test("Импорт сверяет байты и выбранную карту, создаёт только отдельный черновик",async t=>{
  const {root,api,parity}=await fixture(t);
  const inspect={action:"inspectImport",path};
  const ambiguous=await parity("read",inspect);
  assert.equal(ambiguous.reasons[0].code,"AMBIGUOUS_IMPORT");
  const source=ready(await parity("read",{...inspect,mapping}));
  const importSource={path,mapping,digest:source.digest};
  const input={action:"propose",id,goal,importSource};
  const view=ready(await parity("preview",input));
  assert.deepEqual(view.plan.units.map(u=>[u.id,u.progress]),[["A","pending"],["B","pending"]]);
  assert.match(view.plan.documents.imported.text,/Ручной текст/);
  const apply={...input,operationId:view.operationId,digest:view.digest};
  for(const invalid of [{...importSource,mapping:{}},{...importSource,mapping:{0:"B",1:"A"}},
    {...importSource,digest:undefined}])
    assert.notEqual((await parity("apply",{...apply,importSource:invalid})).status,"READY");
  assert.notEqual((await api.preview({...input,action:"create"})).status,"READY");
  assert.notEqual((await api.preview({...input,units:draft.units})).status,"READY");
  writeFileSync(join(root,path),original.replaceAll("\r\n","\n"));
  assert.notEqual((await parity("apply",apply)).status,"READY");
  assert.equal(ready(await api.read()).plans.length,0);
  writeFileSync(join(root,path),original);
  const next=ready(await api.preview(input));
  const result=ready(await parity("apply",{...input,operationId:next.operationId,digest:next.digest},{unchanged:false}));
  assert.equal(result.plan.status,"draft");
  assert.equal(readFileSync(join(root,path),"utf8"),original);
  assert.equal(ready(await api.read({action:"status",id})).plan.units[0].progress,"pending");
});

test("Подтверждённое восстановление импорта повторно сверяет исходник и направление",async t=>{
  for(const mode of modes.recover) {
    const {api,root,parity}=await fixture(t);
    const {digest:source}=ready(await api.read({action:"inspectImport",path,mapping}));
    const input={action:"propose",id,goal,layout:"directory",importSource:{path,mapping,digest:source}};
    const {operationId,digest}=ready(await api.preview(input));
    await interrupted(root,1,()=>api.apply({...input,operationId,digest}));
    const request={operationId,mode};
    const view=ready(await parity("recover",request));
    assert.equal(view.phase,"pending");
    const apply={...request,digest:view.digest};
    assert.notEqual((await parity("recover",{...apply,mode:mode==="finish"?"rollback":"finish"})).status,"READY");
    assert.notEqual((await parity("recover",{...apply,operationId:undefined})).status,"READY");
    writeFileSync(join(root,path),original+"Правка");
    assert.equal((await parity("recover",apply)).reasons[0].code,"STALE_IMPORT");
    writeFileSync(join(root,path),original);
    const latest=ready(await parity("recover",request));
    ready(await parity("recover",{...request,digest:latest.digest},{unchanged:false}));
    assert.equal(ready(await api.read()).plans.length,mode==="finish"?1:0);
  }
});

test("B06. Новый просмотр отката после удаления или изменения исходника не блокирует проект",async t=>{
  const utf16=Buffer.from("\uFEFF"+original,"utf16le");
  for(const bytes of [utf16,null,Buffer.from(original+"Новое требование")]) {
    const {api,root,parity,execute}=await fixture(t);
    const {digest:source}=ready(await api.read({action:"inspectImport",path,mapping}));
    const input={action:"propose",id,goal,layout:"directory",importSource:{path,mapping,digest:source}};
    const {operationId,digest}=ready(await api.preview(input));
    await interrupted(root,1,()=>api.apply({...input,operationId,digest}));
    const request={operationId,mode:"rollback"};
    const previous=ready(await parity("recover",request));
    if(bytes===null) rmSync(join(root,path));
    else writeFileSync(join(root,path),bytes);
    const fresh=ready(await parity("recover",request));
    assert.equal((await parity("recover",{operationId,mode:"finish"})).reasons[0].code,"STALE_IMPORT");
    assert.notEqual((await parity("recover",{...request,digest:previous.digest})).status,"READY");
    assert.notEqual(fresh.digest,previous.digest);
    assert.equal(fresh.importSource.source,bytes===null?null:createHash("sha256").update(bytes).digest("hex"));
    const result=ready(await parity("recover",{...request,digest:fresh.digest},{unchanged:false}));
    assert.equal(result.rolledBack,true);
    if(bytes===null) assert.ok(!readdirSync(root).includes(path));
    else assert.deepEqual(readFileSync(join(root,path)),bytes);
    await execute({...draft,id:"another",action:"create"});
  }
});

test("B06. Вложенный маркер в примере Markdown не открывает список задач",async t=>{
  const {api,root}=await fixture(t);
  const ticks=String.fromCharCode(96);
  for(const [open,inner] of [[ticks.repeat(4),ticks.repeat(3)],["~~~",ticks.repeat(3)],["~~~","~~~example"]]) {
    writeFileSync(join(root,path),[open,inner,"- [x] Пример",inner,open,"- [ ] Задача"].join("\n"));
    const result=ready(await api.read({action:"inspectImport",path}));
    assert.deepEqual(result.proposals.map(p=>p.title),["Задача"]);
    const preview=ready(await api.preview({action:"propose",id,goal,importSource:{path,mapping:{},digest:result.digest}}));
    assert.deepEqual(preview.plan.units.map(u=>u.title),["Задача"]);
    assert.match(preview.plan.documents.imported.text,/Пример/);
  }
});

test("B06. Связи используют те же основания, что и допуск",async t=>{
  const {root,execute,parity}=await fixture(t);
  await execute({action:"create",id,goal,units:[{id:"A",title:"A"},{id:"B",title:"B",dependsOn:["A"]},
    {id:"C",title:"C",dependsOn:[{id:"A",condition:"verified"}]}]});
  const result=ready(await parity("read",{action:"status",id}));
  for(const [key,condition,status] of [["B","done","BLOCKED"],["C","verified","UNKNOWN"]]) {
    const [row]=result.dependencies[key];
    assert.deepEqual(row,{id:"A",condition,status,reasons:result.eligible.find(r=>r.id===key).reasons});
  }
  await execute({action:"finish",unit:"A",id});
  for(const verified of [false,true]) {
    const api=createPlanStageCore({root,observe:()=>({dependencies:{A:{verified}}})});
    const {dependencies,eligible}=ready(await api.read({action:"status",id}));
    assert.equal(dependencies.B[0].status,"READY");
    assert.equal(dependencies.C[0].status,verified?"READY":"BLOCKED");
    assert.equal(eligible.find(r=>r.id==="C").status,dependencies.C[0].status);
    assert.deepEqual(dependencies.A,[]);
  }
});

test("B06. Настройки проверяют исходные байты, сохраняют ручной текст и влияют только на новые планы",async t=>{
  const {root,execute,parity}=await fixture(t);
  await execute({...draft,id,action:"create"});
  const file=join(root,".planstage/core.yaml");
  const original=readFileSync(join(root,"docs/plans/timer.md"));
  const body="\uFEFF"+readFileSync(file,"utf8").replaceAll("\n","\r\n")+"# Заметка\r\nschema: lightweight\r\n";
  writeFileSync(file,body);
  const preview={tool:"settings",mode:"preview",change:settingsChange};
  for(const change of [{sources:{}},{actor:{}},{trustedPolicy:"a"},{coordination:{}},{execution:{}},{storage:{}},
    {layout:"outside"},{language:"xx"},{...settingsChange,identity:"bob"}])
    assert.equal((await parity("tools",{...preview,change})).status,"BLOCKED");
  const confirm=async()=>{
    const {digest,operationId}=ready(await parity("tools",preview));
    return {...preview,mode:"apply",digest,operationId};
  };
  const stale=await confirm();
  writeFileSync(file,body.replaceAll("\r\n","\n"));
  assert.equal((await parity("tools",stale)).reasons[0].code,"STALE_PREVIEW");
  writeFileSync(file,body+"# Ещё одна правка\r\n");
  const request=await confirm();
  ready(await parity("tools",request,{unchanged:false}));
  ready(await parity("tools",request));
  const saved=readFileSync(file,"utf8");
  assert.ok(saved.startsWith("\uFEFF")&&!/(?<!\r)\n/.test(saved));
  assert.match(saved,/# Заметка\r\nschema: lightweight/);
  assert.match(saved,/# Ещё одна правка/);
  const inspect=ready(await parity("tools",{tool:"settings",mode:"inspect"}));
  assert.equal(inspect.settings.language.value,"en");
  assert.equal(inspect.settings.layout.source,"local");
  assert.deepEqual(readFileSync(join(root,"docs/plans/timer.md")),original);
  assert.equal((await execute({...draft,id:"next",action:"create"})).plan.layout,"directory");
});

test("B06. Для записи настроек нужно отдельное действующее право",async t=>{
  const {root}=await fixture(t);
  const input={tool:"settings",mode:"preview",change:{language:"en"}};
  const policy={storage:{layout:"file"}};
  let permissions={read:true,manageSettings:true};
  const options={root,policy,observe:()=>({permissions})};
  const api=createPlanStageCore(options);
  const inspect=()=>api.tools({tool:"settings",mode:"inspect"});
  const {settings}=ready(await inspect());
  assert.equal(settings.layout.source,"policy");
  assert.equal(settings.layout.status,"BLOCKED");
  assert.equal((await api.tools({...input,change:settingsChange})).status,"BLOCKED");
  const {digest,operationId}=ready(await api.tools(input));
  const request={...input,mode:"apply",digest,operationId};
  const before=snapshot(root);
  for(const [value,status] of [[false,"BLOCKED"],[undefined,"UNKNOWN"]]) {
    permissions={read:true,...(value!==undefined&&{manageSettings:value})};
    assert.equal(ready(await inspect()).settings.language.status,status);
    assert.equal((await api.tools(request)).status,status);
    assert.deepEqual(snapshot(root),before);
  }
  permissions={read:true,manageSettings:true};
  ready(await api.tools(request));
  assert.equal(ready(await createPlanStageCore(options).tools({tool:"settings",mode:"inspect"})).settings.language.value,"en");
});

test("B06. Повторная проверка права непосредственно перед записью настроек",async t=>{
  const {root}=await fixture(t);
  const input={tool:"settings",mode:"preview",change:{layout:"directory"}};
  let calls=0;
  const observe=({action,phase})=>({permissions:{manageSettings:action==="manageSettings"&&
    (phase!=="apply"||++calls===1)}});
  const api=createPlanStageCore({root,observe});
  const {digest,operationId}=ready(await api.tools(input));
  const request={...input,mode:"apply",digest,operationId};
  assert.equal((await api.tools(request)).reasons[0].code,"PERMISSION_DENIED");
  assert.equal(calls,2);
  assert.ok(!readdirSync(root).includes(".planstage"));
  assert.equal((await api.recover({operationId})).reasons[0].code,"OPERATION_NOT_FOUND");
  const actor={id:"user",actions:["read"]};
  assert.equal((await createPlanStageCore({root,actor}).tools(input)).reasons[0].code,"ACTION_DENIED");
});

test("B06. Состояние связи берётся из наблюдения begin для конкретного шага",async t=>{
  const {root,execute}=await fixture(t);
  await execute({action:"create",id,goal,units:[{id:"A",title:"A"},
    {id:"C",title:"C",dependsOn:[{id:"A",condition:"verified"}]}]});
  for(const [check,status] of [[({action})=>action==="status","BLOCKED"],[({unit})=>unit==="C","READY"],
    [({action})=>action==="status"?true:undefined,"UNKNOWN"]]) {
    let calls=0;
    const observe=scope=>{
      if(scope.action==="begin"&&scope.unit==="C") calls++;
      return {dependencies:{A:{verified:check(scope)}}};
    };
    const api=createPlanStageCore({root,observe});
    const result=ready(await api.read({action:"status",id}));
    const begin=result.eligible.find(r=>r.id==="C").decisions.begin;
    assert.equal(begin.status,status);
    assert.deepEqual(result.dependencies.C,[{id:"A",condition:"verified",status,reasons:begin.reasons}]);
    assert.equal(calls,1);
  }
  const verified=createPlanStageCore({root,observe:()=>({dependencies:{A:{verified:true}}})});
  const input={id,action:"finish",unit:"C"};
  const {digest,operationId}=ready(await verified.preview(input));
  ready(await verified.apply({...input,digest,operationId}));
  const completed=ready(await verified.read({action:"status",id}));
  assert.equal(completed.dependencies.C[0].status,"READY");
  assert.ok(!completed.eligible.some(r=>r.id==="C"));
});

for(const kind of ["claim","review"]) test("B06. Локальные настройки не отменяют "+kind,async t=>{
  const {root}=await fixture(t);
  const policy=kind==="claim"?{coordination:{mode:"self",registry:"local",identity:"local"}}:
    {review:{plan:{required:true,sources:["user"]}}};
  const api=createPlanStageCore({root,policy});
  const apply=async change=>{
    const input={id,...change};
    const {digest,operationId}=ready(await api.preview(input));
    return ready(await api.apply({...input,digest,operationId}));
  };
  if(kind==="claim") {
    await apply({...draft,action:"create"});
    await apply({action:"claim",unit});
  } else {
    await apply({...draft,action:"propose"});
    await apply({action:"review",decision:"approved"});
    await apply({action:"activate"});
  }
  const input={id,action:"finish",unit};
  const {operationId,digest}=ready(await api.preview(input));
  for(const change of [kind==="claim"?{layout:"directory"}:{language:"en"},{language:"ru",layout:"file"}]) {
    const preview={tool:"settings",mode:"preview",change};
    const result=ready(await api.tools(preview));
    ready(await api.tools({...preview,mode:"apply",digest:result.digest,operationId:result.operationId}));
    assert.equal((await api.apply({...input,operationId,digest})).reasons[0].code,"STALE_PREVIEW");
    ready(await createPlanStageCore({root,policy}).preview(input));
  }
  const file=join(root,".planstage/core.yaml");
  writeFileSync(file,readFileSync(file,"utf8")+"execution:\n  order: sequential\n");
  const denied=await api.preview(input);
  assert.equal(denied.status,"BLOCKED");
  assert.ok(denied.reasons.some(r=>r.code===(kind==="claim"?"STALE_ASSIGNMENT":"APPROVAL_STALE")));
});

test("B06. Прежние отпечатки назначений и ревью с явными настройками сохраняют значимые ограничения",()=>{
  const plan={project:"demo",id,generation:1,status:"active",units:[{id:unit,kind:"task",progress:"pending"}]};
  const actor={id:"alice"};
  const policy={coordination:{mode:"self",registry:"local"},review:{plan:{required:true,sources:["user"]}},
    storage:{root:"docs"}};
  // Форма прежнего полного SHA-256 в каноническом порядке ключей.
  const legacy={coordination:policy.coordination,language:"ru",review:policy.review,storage:{layout:"file",root:"docs"}};
  const policyDigest=createHash("sha256").update(JSON.stringify(legacy)).digest("hex");
  const record={policyDigest,generation:1,revision:coreDecision.decisionRevision(plan)};
  const facts={registry:{version:1,entries:[{...record,project:"demo",plan:id,unit,actor:actor.id}]},
    reviews:[{...record,id:"bob",subject:"plan",source:"user",authorized:true,decision:"approved"}]};
  const inspect=policy=>coreDecision.decide({plan,policy,actor,facts,action:"implement",unit});
  ready(inspect(policy));
  const next={...policy,language:"en",storage:{...policy.storage,layout:"directory"}};
  ready(inspect(next));
  assert.equal(coreDecision.decisionPolicyDigest(next),coreDecision.decisionPolicyDigest(policy));
  const changed=inspect({...next,storage:{...next.storage,root:"other"}});
  for(const code of ["STALE_ASSIGNMENT","APPROVAL_STALE"]) assert.ok(changed.reasons.some(r=>r.code===code));
});

test("C06. Редакция формы защищает просмотр и запись в API, CLI и UI",async t=>{
  const {parity,api,execute}=await fixture(t);
  await execute({action:"create",...draft,id,goal:"60"});
  const status=async()=>ready(await api.read({action:"status",id}));
  const expectedRevision=(await status()).revisions.files;
  const input={action:"revise",id,expectedRevision,change:{title:"Сеанс",goal:"60"},reason:"Меняю только название"};
  const {digest,operationId}=ready(await parity("preview",input));
  await execute({action:"revise",id,change:{goal:"90"},reason});
  for(const result of [await parity("preview",input),await parity("apply",{...input,digest,operationId})]) {
    assert.equal(result.reasons[0].code,"STALE_REVISION");
    assert.equal(result.status,"BLOCKED");
  }
  const current=await status();
  assert.equal(current.plan.goal,"90");
  const refreshed={...input,expectedRevision:current.revisions.files,change:{title:"Сеанс"}};
  ready(await parity("preview",refreshed));
  await execute(refreshed);
  const saved=(await status()).plan;
  assert.equal(saved.goal,"90");
  assert.equal(saved.title,"Сеанс");
});

for(const code of ["INVALID_HEADER","PLAN_MISSING","DUPLICATE_PLAN"])
test("C06. Отказ после просмотра без записи и выдачи данных при "+code,async t=>{
  const {root,parity,api,execute}=await fixture(t);
  await execute({action:"create",...draft,id});
  const expectedRevision=ready(await api.read({action:"status",id})).revisions.files;
  const input={action:"revise",id,expectedRevision,change:{title:"Сеанс"},reason};
  const {digest,operationId}=ready(await api.preview(input));
  const file=join(root,"docs/plans/timer.md");
  if(code==="INVALID_HEADER") writeFileSync(file,"---\ntitle: [\n---\nПосторонние данные");
  if(code==="PLAN_MISSING") renameSync(file,file+".bak");
  if(code==="DUPLICATE_PLAN") {
    mkdirSync(join(root,"docs/plans/timer"));
    writeFileSync(join(root,"docs/plans/timer/plan.md"),"Посторонние данные");
  }
  const rejected=await parity("apply",{...input,digest,operationId});
  assert.equal(rejected.reasons[0].code,code);
  assert.equal(rejected.plan,undefined);
  assert.doesNotMatch(JSON.stringify(rejected),/Посторонние данные/);
});

test("C14. Раздельные права begin и finish совпадают с оценкой операции и выбором этапа",async t=>{
  const {root}=await fixture(t);
  const policy={coordination:{permissions:{begin:["alice"]}}};
  const api=createPlanStageCore({root,policy});
  const input={action:"create",id,...draft};
  const view=ready(await api.preview(input));
  ready(await api.apply({...input,operationId:view.operationId,digest:view.digest}));
  const before=snapshot(root);
  for(const [client,expected] of [[api,"BLOCKED"],[createPlanStageCore({root,policy,actor:{id:"alice"}}),"READY"]]) {
    const status=ready(await client.read({action:"status",id}));
    const {begin,finish}=status.eligible[0].decisions;
    assert.equal(begin.status,expected);
    assert.equal(finish.status,"READY");
    for(const [operation,row] of Object.entries({begin,finish})) {
      const evaluation=await client.read({action:"evaluate",operation,id,params:{unit}});
      assert.equal(row.status,evaluation.status);
      assert.deepEqual(row.reasons,evaluation.reasons);
    }
    assert.equal(status.next?.id,expected==="READY"?unit:undefined);
    assert.equal((await client.read({action:"next",id})).status,expected);
    assert.equal((await client.read({action:"context",id,unit})).status,expected);
  }
  assert.deepEqual(snapshot(root),before);
});

for(const code of ["INVALID_CHECKLIST","DUPLICATE_PLAN"])
test("C15. CLI и HTTP сохраняют исправный план и показывают в doctor "+code,async t=>{
  const {root,execute,parity}=await fixture(t);
  await execute({action:"create",...draft,id});
  await execute({action:"create",id:"broken",goal,units:[{id:"ST-01",kind:"stage",title:"Шаг"}]});
  const path=join(root,"docs/plans/broken.md");
  const text=readFileSync(path,"utf8");
  if(code==="INVALID_CHECKLIST") writeFileSync(path,text.replace("<!-- unit:ST-01 -->",""));
  else {
    mkdirSync(join(root,"docs/plans/broken"));
    writeFileSync(join(root,"docs/plans/broken/plan.md"),text);
  }
  const rejected=await parity("preview",{action:"begin",id:"broken",unit:"ST-01"});
  assert.equal(rejected.reasons[0].code,code);
  ready(await parity("read",{action:"status",id}));
  const doctor=await parity("read",{action:"doctor"});
  assert.equal(doctor.status,"BLOCKED");
  assert.deepEqual(doctor.inventory.documents.map(p=>[p.id,p.version]),[[id,5]]);
  const list=ready(await parity("read",{action:"list"}));
  assert.deepEqual(list.plans.map(p=>p.id),[id]);
  for(const result of [list,doctor]) {
    assert.equal(result.partial,true);
    assert.deepEqual(result.issues.map(i=>i.code),[code]);
  }
});

test("C16. Без Desktop каталог и причина отказа ведут к ручному конструктору",async t=>{
  const {parity}=await fixture(t);
  const {operations}=await parity("read",{action:"catalog"});
  const desktop=operations.find(item=>item.id==="desktop");
  const intents=desktop.parameters.find(item=>item.name==="intent").values;
  assert.ok(intents.includes("plan"));
  assert.ok(intents.includes("bind-planning"));
  const binding=await parity("tools",{tool:"desktop",mode:"preview",thread:"bound",intent:"bind-planning"});
  assert.equal(binding.status,"UNKNOWN");
  assert.equal(binding.reasons[0].code,"DESKTOP_NOT_CONNECTED");
  for(const name of ["candidate","acceptDesktopPermissions","acceptDesign","acceptText"])
    assert.ok(desktop.inputs.includes(name));
  const result=await parity("tools",{tool:"desktop",mode:"preview",thread:"bound",intent:"plan",id,candidate:draft});
  assert.equal(result.status,"UNKNOWN");
  assert.equal(result.reasons[0].code,"DESKTOP_NOT_CONNECTED");
  assert.ok(result.nextActions.includes("propose"));
  ready(await parity("preview",{action:"propose",id,...draft,operationId:"manual"}));
});

test("C18. Групповое перемещение и откат продукта одинаковы в API, CLI и HTTP",async t=>{
  const {execute,parity}=await fixture(t);
  await execute({...draft,action:"create",id});
  await execute({action:"finish",id,unit});
  await execute({action:"complete",id});
  await execute({...draft,action:"create",id:"other"});
  await execute({action:"cancel",id:"other",reason});
  for(const input of [{action:"archive",ids:[id,"other"],when:"after-close"},
      {action:"restore",ids:[id,"other"]},{...changes.rollback,action:"rollback",previous:id}]) {
    const {operationId,digest}=ready(await parity("preview",input));
    const result=ready(await parity("apply",{...input,operationId,digest},{unchanged:false}));
    if(input.ids) assert.deepEqual(result.archive.map(p=>p.id),[id,"other"]);
    else assert.equal(result.plan.previous,id);
  }
});

for(const extra of [false,true]) test("C19. Один обязательный лист в списке, карточке и контексте · "+extra,async t=>{
  const {execute,parity}=await fixture(t);
  const units=[{id:"G",kind:"group",title:"Группа"},{id:"ST-01",parent:"G",kind:"stage",title:"Этап"},
    {id:unit,parent:"ST-01",title:"Работа"}];
  if(extra) units.push({id:"B",title:"Необязательно",required:false},{id:"C",title:"Снять"});
  await execute({action:"create",goal,id,units});
  if(extra) await execute({action:"retire",id,unit:"C",reason});
  await execute({action:"finish",id,unit});
  await execute({action:"complete",id});
  const list=ready(await parity("read",{action:"list"}));
  const card=ready(await parity("read",{action:"status",id}));
  const context=await parity("read",{action:"context",id,mode:"full"});
  const counts=[list.plans[0],card.axes.execution,context.axes?.execution].map(r=>r&&r.done+"/"+r.total);
  assert.deepEqual(counts,["1/1","1/1","1/1"]);
  assert.equal(card.axes.confirmed.done,1);
  assert.equal(card.axes.confirmed.total,1);
  assert.equal(context.axes.accepted.state,true);
});
