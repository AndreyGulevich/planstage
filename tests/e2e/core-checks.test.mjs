import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {coreChecks,createPlanStageCore} from "../../dist/index.js";
import {createExtensions,events,kinds} from "../../dist/kernel/extensions.mjs";

const {checkTypes,planChecks,runChecks,analyze,verifyImplementation}=coreChecks;
const testReport={selected:1,executed:1,skipped:0,failed:0};
const witness={limitations:"Только локальная копия",artifact:"report.txt"};
const reports={
  unit:{...testReport,observed:"Остаток времени равен 60"},
  integration:{...testReport,observed:"Событие поступило подписчику"},
  e2e:{...testReport,observed:"Окно закрылось после сигнала"},
  lint:{observed:"Нет замечаний"},typecheck:{observed:"Нет ошибок типов"},
  build:{observed:"Собран timer.js"},contract:{observed:"Событие соответствует схеме"},
  documentation:{observed:"Все ссылки разрешены"},
  visual:{observed:"Изображение совпадает с эталоном",artifact:"timer.png"},
  performance:{observed:"12 мс при лимите 16 мс",artifact:"timings.json"},
  security:{observed:"Условия политики выполнены",artifact:"review.txt"},
  accessibility:{observed:"Все поля получили названия",artifact:"labels.json"},
  manual:{...witness,performer:"alice",observed:"Предупреждение видно"},
  agent:{...witness,performer:"reviewer",observed:"Обработаны все ветви"},
  external:{...witness,performer:"local-adapter",observed:"Ответ принят"},
  custom:{...witness,performer:"timer",observed:"Дрейф в пределах допуска"}
};

test("16 видов CHECK. Просмотр и отказ не запускают команды, пустая выборка не даёт зачёт",async()=>{
  let runs=0;
  assert.equal(checkTypes.length,16);
  for(const type of checkTypes) {
    const input={checks:[{id:"A",type,command:"forbidden"}],inputs:{revision:"v1"},mode:"full"};
    assert.equal(planChecks(input).selected.length,1);
    assert.equal((await runChecks(input)).status,"UNKNOWN");
    const runners={A:{version:"1",run(){runs++;return {passed:true,...reports[type]}}}};
    assert.equal((await runChecks({...input,mode:"plan",runners})).status,"READY");
    const before=runs;
    assert.equal((await runChecks({...input,runners})).status,"READY",type);
    assert.equal(runs,before+1);
    runners.A.run=()=>({passed:true,observed:"",selected:0,executed:0});
    assert.notEqual((await runChecks({...input,runners})).status,"READY");
  }
});
test("Повтор CHECK учитывает байты и окружение. Неполный анализ не даёт строгого допуска",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"code.ts"),"x");
  let runs=0;
  const input={root,checks:[{id:"A",type:"lint",files:["code.ts"]}],inputs:{runtime:"test"},
    runners:{A:{version:"1",run(){runs++;return {passed:true,observed:"green"}}}}};
  const first=await runChecks(input);
  const retry=await runChecks({...input,prior:first.results});
  assert.equal(runs,1);
  assert.equal(retry.results[0].reused,true);
  writeFileSync(join(root,"code.ts"),"y");
  await runChecks({...input,prior:first.results});
  await runChecks({...input,prior:first.results,inputs:{runtime:"different"}});
  assert.equal(runs,3);
  assert.equal(planChecks({...input,policy:"strict",analysis:{complete:false}}).status,"UNKNOWN");
  assert.equal(verifyImplementation([]).status,"UNKNOWN");
});
test("D01. Общий набор отчётов не переносит CHECK между проектами, планами, поколениями и исполнителями",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-scope-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync("git",["init","-q"],{cwd:root});
  const checks=[{id:"C",type:"lint"}];
  const plan={project:"demo",id:"timer",generation:1,units:[],requirements:[],checks};
  const actor={id:"alice",source:"local",workspace:"one"};
  let runs=0;
  const runners={C:{version:"1",noFilesReason:"Проверка внешнего проекта",run({project,actor}) {
    runs++;
    return {passed:project==="demo"&&actor==="alice",observed:project+"/"+actor};
  }}};
  const input={root,plan,checks,actor,runners};
  const {results:prior}=await runChecks(input);
  const same={...input,prior,operationId:"retry",actor:{...actor,expiresAt:"2099-01-01T00:00:00Z"}};
  assert.equal((await runChecks(same)).results[0].reused,true);
  assert.equal(coreChecks.checkCoverage(same,prior).status,"READY");
  assert.equal(runs,1);
  for(const [change,status] of [
    [{plan:{...plan,project:"other"}},"BLOCKED"],
    [{actor:{...actor,id:"bob"}},"BLOCKED"],
    [{plan:{...plan,id:"other"}},"READY"],
    [{plan:{...plan,generation:2}},"READY"],
    [{actor:{...actor,principal:"other"}},"READY"],
    [{actor:{...actor,workspace:"two"}},"READY"],
    [{actor:{...actor,source:"github",server:"elsewhere"}},"READY"]
  ]) {
    const request={...input,...change,prior};
    const before=runs;
    const result=await runChecks(request);
    assert.equal(result.status,status,JSON.stringify(change));
    assert.equal(runs,before+1);
    assert.notEqual(result.results[0].key,prior[0].key);
    assert.equal(coreChecks.checkCoverage(request,prior).status,"UNKNOWN");
  }
});
test("Анализатор следует обратным зависимостям и старому имени при переносе",async()=>{
  const result=await analyze({paths:["src/x.ts"],renames:[["old/name","src/x.ts"]],dependencies:{"app.ts":["src/x.ts"]},
    rules:[{glob:"old/*",checks:["OLD"]},{glob:"app.ts",checks:["APP"]}],analyzers:["paths","dependencies"]});
  assert.deepEqual(result.checks.sort(),["APP","OLD"]);
});
test("Расширения. Доверенная регистрация всех видов, отсутствие побочных эффектов и повтор событий",async()=>{
  let runs=0;
  assert.equal(kinds.length,18);
  assert.equal(events.length,13);
  const modules=kinds.map((kind,i)=>({kind,id:"plugin"+i,version:"1.0",apiVersion:1,capabilities:["inspect"],permissions:[],
    invoke:async()=>({status:"READY",value:kind})}));
  const extensions=createExtensions({modules});
  assert.equal(extensions.list().length,18);
  for(const mod of modules) assert.equal((await extensions.invoke(mod.id,"inspect",{})).value,mod.kind);
  assert.throws(()=>createExtensions({modules:[modules[0],modules[0]]}));
  assert.throws(()=>createExtensions({modules:[{...modules[0],permissions:["exec"]}]}));
  const module={...modules[0],capabilities:events,invoke:async()=>{runs++;return {status:"READY"}}};
  const engine=createExtensions({modules:[module],hooks:events.map(event=>({id:event,event,module:module.id,mode:"auto"}))});
  for(const event of events) {
    const context={project:"p",operationId:"one",actor:{id:"a"}};
    assert.equal((await engine.dispatch(event,context,true)).status,"READY");
    assert.equal((await engine.dispatch(event,context)).status,"READY");
    assert.equal((await engine.dispatch(event,context)).status,"READY");
  }
  assert.equal(runs,13);
});
test("R05. Без описания входов редакция плана не доказывает актуальность проверки",async()=>{
  let runs=0;
  const runner={version:"1",run(){runs++;return {passed:true,observed:"OK"}}};
  const input={checks:[{id:"A",type:"lint"}],inputs:{revision:"v1"},runners:{A:runner}};
  const first=await runChecks(input);
  await runChecks({...input,prior:first.results});
  assert.equal(runs,2);
  runner.noFilesReason="Проверяется только модель плана";
  const allowed=await runChecks(input);
  await runChecks({...input,prior:allowed.results});
  assert.equal(runs,3);
});
test("R04. Анализ не скрывает конфликт, удаление требует проверки отсутствия",()=>{
  const checks=[{id:"A",type:"lint",required:false}];
  const plan={units:[],requirements:[{operation:"REMOVED",absenceCheck:"A"}]};
  assert.equal(planChecks({plan,checks}).selected[0].required,true);
  assert.equal(planChecks({checks,policy:"strict",analysis:{complete:true}}).status,"UNKNOWN");
  assert.equal(planChecks({checks,mode:"focused",focus:"S",rules:[{id:"A",type:"lint",unit:"T"}]}).status,"BLOCKED");
});

test('R05. TypeScript охватывает транзитивный импорт и отмечает недоступную зависимость', async t => {
  const root=mkdtempSync(join(tmpdir(),'check-imports-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const files=['timer.ts','interval.ts','base.ts']
  writeFileSync(join(root,files[0]),"export * from './interval.js'")
  writeFileSync(join(root,files[1]),"import './base.js'")
  writeFileSync(join(root,files[2]),'export const base = 1')
  const analysis=await analyze({root,files,analyzers:['typescript'],paths:[]})
  assert.equal(analysis.complete,true)
  const input={root,analysis,checks:[{id:'TS',type:'lint',files:[files[0]]}],
    runners:{TS:{version:'1',run:()=>({passed:true,observed:'OK'})}}}
  const first=await runChecks(input)
  writeFileSync(join(root,files[2]),'export const base = 2')
  const next=await runChecks({...input,prior:first.results})
  assert.notEqual(first.results[0].key,next.results[0].key)
  rmSync(join(root,files[2]))
  assert.equal((await analyze({root,files,analyzers:['typescript']})).complete,false)
})

test('R05. Общий ресурс разделяет запуски, независимая проверка выполняется в той же группе', async()=>{
  const active=new Set(),overlaps=[]
  const runner={version:'1',async run({id}) {
    for(const other of active) overlaps.push([other,id])
    active.add(id)
    await new Promise(resolve=>setImmediate(resolve))
    active.delete(id)
    return {passed:true,observed:'OK'}
  }}
  const result=await runChecks({checks:['A','B','C'].map(id=>({id,type:'lint',resources:id==='C'?[]:['db']})),
    runners:{A:runner,B:runner,C:runner}})
  assert.equal(result.status,'READY')
  assert.deepEqual(overlaps,[['A','C']])
})

test('R04. Пустая конфигурация анализатора и отсутствующая карта покрытия не доказывают полноту',async()=>{
  for(const analyzers of [[],['workspace'],['coverage']]) {
    const analysis=await analyze({analyzers,paths:[]})
    assert.equal(planChecks({policy:'strict',analysis}).status,'UNKNOWN')
  }
})

test("Ревью. Отсутствие источника путей для анализа отличается от пустого изменения",async()=>{
  const config={dependencies:{"app.ts":["foo.ts"]},packages:[],coverage:{},rules:[{glob:"app.ts",checks:["X"]}]};
  for(const name of ["dependencies","workspace","coverage"]) {
    const input={...config,analyzers:[name]};
    const analysis=await analyze(input);
    assert.equal(analysis.complete,false,name);
    assert.equal(planChecks({policy:"adaptive",rules:[{id:"X",type:"unit"}],analysis}).status,"UNKNOWN");
    assert.equal((await analyze({...input,paths:[]})).complete,true);
  }
  assert.deepEqual((await analyze({...config,analyzers:["dependencies"],paths:["foo.ts"]})).checks,["X"]);
});

const timer={id:"timer",action:"create",title:"Таймер",tasks:["Запустить"]};
async function applyPreview(api,input) {
  const view=await api.preview(input);
  assert.equal(view.status,"READY",JSON.stringify(view.reasons));
  return api.apply({...input,digest:view.digest,operationId:view.operationId});
}

test("B05. Публичный verify проверяет достаточность отчёта каждого из 16 видов",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-public-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const checks=Object.keys(reports).map(type=>({id:type,type}));
  assert.deepEqual(checks.map(c=>c.type),checkTypes);
  let incomplete=false;
  const runner={version:"1",fresh:true,noFilesReason:"Модель таймера",run({id}) {
    const report={passed:true,...reports[id]};
    if(incomplete) {
      if(report.selected) report.selected=report.executed=0;
      else if(report.performer) delete report.performer;
      else if(report.artifact) delete report.artifact;
      else report.observed="";
    }
    return report;
  }};
  const api=createPlanStageCore({root,runners:Object.fromEntries(checks.map(c=>[c.id,runner]))});
  assert.equal((await applyPreview(api,{...timer,checks})).status,"READY");
  for(const status of ["READY","BLOCKED"]) {
    incomplete=status==="BLOCKED";
    const run=await applyPreview(api,{action:"verify",id:timer.id});
    assert.equal(run.status,status);
    assert.deepEqual(run.outcome.results.map(r=>[r.id,r.status]),checks.map(c=>[c.id,status]));
    if(!incomplete) for(const row of run.outcome.results)
      assert.deepEqual(JSON.parse(JSON.stringify(row.report)),{passed:true,...reports[row.id]});
    const result=await api.read({action:"status",id:timer.id});
    assert.equal(result.axes.verified.state,!incomplete);
  }
});

test("B05. Восемь анализаторов через публичный API различают известный и неполный вход",async t=>{
  const root=mkdtempSync(join(tmpdir(),"analysis-public-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));
  const git=(...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",input:""}).trim();
  git("init","-q");
  const base=git("hash-object","-w","-t","tree","--stdin");
  writeFileSync(join(root,"base.ts"),"export const seconds=60");
  writeFileSync(join(root,"app.ts"),"export * from './base.js'");
  const rules=glob=>[{glob,checks:["C"]}];
  const paths=["base.ts"];
  const external=complete=>()=>({complete,inputDigest:"a".repeat(64),checks:["C"],reason:"Таймер"});
  const cases={
    paths:[{paths,renames:[["old.ts","base.ts"]],rules:rules("old.ts")},{}],
    git:[{base,rules:rules("app.ts")},{base:"missing"}],
    dependencies:[{paths,dependencies:{"app.ts":paths},rules:rules("app.ts")},{paths}],
    workspace:[{paths:["pkg/code.ts"],packages:[{root:"pkg",checks:["C"]}]},{paths}],
    typescript:[{paths,files:["base.ts","app.ts"],rules:rules("app.ts")},{paths,files:["app.ts"]}],
    requirements:[{requirements:[{id:"FR-01",checks:["C"]}]},{}],
    coverage:[{paths,coverage:{"base.ts":["C"]}},{paths,coverage:{}}],
    external:[{external:external(true)},{external:external(false)}]
  };
  const policy={checks:{policy:"adaptive",rules:[{id:"C",type:"lint"}]}};
  const client=analysis=>createPlanStageCore({root,policy,analysis});
  assert.equal((await applyPreview(client({paths:[]}),timer)).status,"READY");
  for(const [name,[known,partial]] of Object.entries(cases)) {
    const input={id:timer.id,action:"verify",mode:"plan",selectionMode:"affected"};
    const api=client({analyzers:[name],...known});
    const view=await api.preview(input);
    assert.equal(view.status,"READY",name);
    assert.deepEqual(view.selection.map(c=>[c.id,c.required]),[["C",true]],name);
    const {analysis}=await api.read({id:timer.id,action:"checks"});
    assert.equal(analysis.complete,true,name);
    assert.match(analysis.inputDigest,/^[a-f0-9]{64}$/,name);
    const bad=client({analyzers:[name],...partial});
    for(const result of [await bad.preview(input),await bad.read({id:timer.id,action:"checks"})]) {
      assert.equal(result.status,"UNKNOWN",name);
      assert.equal(result.reasons[0].code,"COVERAGE_UNKNOWN",name);
    }
  }
});

for(const type of ["unit","integration","e2e"]) test("B05. Точные ID сценариев и числовые счётчики для "+type,async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-scenarios-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let report;
  const runner={version:"1",fresh:true,noFilesReason:"Модель таймера",run:()=>report};
  const api=createPlanStageCore({root,runners:{C:runner}});
  const id=timer.id;
  const checks=[{id:"C",type,scenarios:["S-1"]}];
  assert.equal((await applyPreview(api,{...timer,checks})).status,"READY");
  assert.equal((await applyPreview(api,{id,action:"finish",unit:"T-01"})).status,"READY");
  const base={passed:true,observed:"yes",selected:1,executed:1,scenarios:["S-1"]};
  const valid={...base,failed:0,skipped:0};
  const variants={
    substring:{...valid,scenarios:"S-10"},wrongId:{...valid,scenarios:["S-10"]},
    mixed:{...valid,scenarios:["S-1",1]},absent:base,nulls:{...valid,failed:null,skipped:""},
    skipped:{...valid,skipped:false},failed:{...valid,failed:false},valid
  };
  const actual={};
  for(const [name,value] of Object.entries(variants)) {
    report=value;
    const run=await applyPreview(api,{id,action:"verify",mode:"final"});
    const complete=await api.preview({id,action:"complete"});
    actual[name]=[run.status,complete.status];
  }
  const denied=["BLOCKED","BLOCKED"];
  assert.deepEqual(actual,{substring:denied,wrongId:denied,mixed:denied,absent:denied,nulls:denied,
    skipped:denied,failed:denied,valid:["READY","READY"]});
});

test("C03. Замысел сохраняется, для ревью кода нужны известные входы CHECK",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-review-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const policy={review:{rules:[{type:"implementation",source:"user",actions:["complete"]},
    {type:"code",source:"user"}]}};
  const runners={C:{version:"1",run:()=>({passed:true,...reports.unit})}};
  const api=createPlanStageCore({root,policy,runners});
  const run=async fields=>{
    const result=await applyPreview(api,{id:timer.id,...fields});
    assert.equal(result.status,"READY",JSON.stringify(result.reasons));
    return result;
  };
  await run({...timer,checks:[{id:"C",type:"unit",files:["app.js"]}]});
  const intent=await run({action:"review",type:"implementation"});
  const code={id:timer.id,action:"review",type:"code"};
  const unknown=await api.preview(code);
  assert.equal(unknown.status,"UNKNOWN");
  assert.equal(unknown.reasons[0].code,"RESULT_UNKNOWN");
  await run({action:"finish",unit:"T-01"});
  for(const version of ["v1","v2"]) {
    writeFileSync(join(root,"app.js"),version);
    await run({action:"verify"});
    await run(code);
  }
  const {receipt}=await run({action:"complete"});
  assert.equal(receipt.basis.approvals.find(a=>a.type==="implementation").operationId,intent.operationId);
});

test("D01. Ревью кода и запуск CHECK разными участниками относятся к одному результату",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-reviewer-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync("git",["init","-q"],{cwd:root});
  const policy={review:{rules:[{type:"code",source:"user"}]}};
  const runners={C:{version:"1",noFilesReason:"Только модель",run:()=>({passed:true,...reports.unit})}};
  const [alice,bob]=["alice","bob"].map(id=>createPlanStageCore({root,actor:{id},policy,runners}));
  const {id}=timer;
  for(const [client,input] of [
    [alice,{...timer,checks:[{id:"C",type:"unit"}]}],
    [alice,{id,action:"finish",unit:"T-01"}],
    [alice,{id,action:"verify",mode:"final"}],
    [bob,{id,action:"review",type:"code"}],
    [alice,{id,action:"complete"}]
  ]) {
    const result=await applyPreview(client,input);
    assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  }
});

test("C09. Строгий срок не зависит от порядка, повтор прекращается на границе",async t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  let calls=0;
  const check={id:"C",type:"unit"};
  for(const [ttl,other] of [[1,3600000],[3600000,1],[1,undefined],[undefined,1]]) {
    const input={checks:[{...check,ttl}],rules:[{...check,ttl:other}],
      runners:{C:{version:"1",noFilesReason:"Только модель",run(){calls++;return {passed:true,...reports.unit}}}}};
    const selected=planChecks(input).selected[0];
    assert.equal(selected.ttl,1);
    const count=calls;
    const {results:prior}=await runChecks(input);
    assert.equal((await runChecks({...input,prior})).results[0].reused,true);
    t.mock.timers.tick(1);
    assert.equal(coreChecks.checkCoverage(input,prior).status,"UNKNOWN");
    await runChecks({...input,prior});
    assert.equal(calls,count+2);
  }
  for(const ttl of [-1,"1",Number.NaN]) assert.equal(planChecks({checks:[{...check,ttl}]}).status,"BLOCKED");
});

test("C09. Потребитель через paths участвует в adaptive, конфигурация входит в ключ",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-tsconfig-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"lib.ts"),"export const value=1");
  writeFileSync(join(root,"consumer.ts"),"export {value} from '@src/lib'");
  const config=join(root,"tsconfig.json");
  const source=JSON.stringify({compilerOptions:{paths:{"@src/*":["./*"]}}});
  writeFileSync(config,source);
  const analysis={analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  const policy={checks:{policy:"adaptive",rules:[{id:"C",type:"unit"}]}};
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,...reports.unit}}}};
  const api=createPlanStageCore({root,analysis,runners,policy});
  const id=timer.id;
  const result=await analyze({...analysis,root});
  assert.equal(result.complete,true);
  const [consumer]=planChecks({...policy.checks,analysis:result}).selected;
  assert.equal(consumer.required,true);
  assert.equal((await applyPreview(api,timer)).status,"READY");
  await applyPreview(api,{id,action:"finish",unit:"T-01"});
  assert.notEqual((await api.preview({id,action:"complete"})).status,"READY");
  await applyPreview(api,{id,action:"verify",mode:"plan"});
  assert.equal(calls,0);
  await applyPreview(api,{id,action:"verify"});
  assert.equal((await api.preview({id,action:"complete"})).status,"READY");
  writeFileSync(config,source+"\n");
  assert.notEqual((await analyze({...analysis,root})).inputDigest,result.inputDigest);
  assert.notEqual((await api.preview({id,action:"complete"})).status,"READY");
  await applyPreview(api,{id,action:"verify"});
  assert.equal(calls,2);
  writeFileSync(config,'{"compilerOptions":{"paths":{"@src/*":["./missing/*"]}}}');
  assert.equal((await analyze({...analysis,root})).complete,false);
  assert.equal((await api.preview({id,action:"complete"})).status,"UNKNOWN");
  assert.equal(calls,2);
});

test("C09. Не разрешённый TypeScript импорт и ошибочная конфигурация дают неполный граф",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-tsconfig-incomplete-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const files=["app.ts"];
  const inspect=()=>analyze({root,files,analyzers:["typescript"],paths:files});
  writeFileSync(join(root,"app.ts"),"import type {Timer} from '@src/lib'");
  assert.equal((await inspect()).complete,false);
  writeFileSync(join(root,"app.ts"),"export const value=1");
  writeFileSync(join(root,"tsconfig.json"),"{");
  assert.equal((await inspect()).complete,false);
});

test("C09. Удалённый файл имеет свой ключ с редакцией Git. Ошибка чтения не доказывает удаление",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-deletion-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));
  const git=(input,...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",input}).trim();
  git("","init","-q");
  writeFileSync(join(root,".git/info/exclude"),"docs/\n.planstage/\n");
  const tree=value=>git("100644 blob "+git(value,"hash-object","-w","--stdin")+"\told.ts\n","mktree");
  const base=tree("v1"),next=tree("v2");
  const file=join(root,"old.ts");
  const check={id:"C",type:"unit",files:["old.ts"]};
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,...reports.unit}}}};
  const input={root,analyzers:["git"],base};
  const analysis=await analyze(input);
  const key=analysis=>coreChecks.checkInputs({root,runners,analysis},check).digest;
  const removed=key(analysis);
  assert.match(removed,/^[a-f0-9]{64}$/);
  assert.notEqual(key(await analyze({...input,base:next})),removed);
  assert.equal(key(await analyze({root,paths:["old.ts"]})),undefined);
  const fake={...analysis,git:{...analysis.git,deleted:["old.ts","fake.ts"]},paths:["old.ts","fake.ts"]};
  assert.equal(key(fake),undefined);
  git("","update-ref","refs/tags/baseline",base);
  const byName=await analyze({...input,base:"baseline"});
  assert.ok(key(byName));
  git("","update-ref","refs/tags/baseline",next);
  assert.equal(key(byName),undefined);
  const api=createPlanStageCore({root,runners,analysis:{analyzers:["git"],base}});
  const id=timer.id;
  await applyPreview(api,{...timer,checks:[check]});
  await applyPreview(api,{id,action:"finish",unit:"T-01"});
  assert.equal((await applyPreview(api,{id,action:"verify"})).status,"READY");
  assert.equal((await api.preview({id,action:"complete"})).status,"READY");
  writeFileSync(file,"v1");
  assert.notEqual(key(await analyze(input)),removed);
  assert.notEqual((await api.preview({id,action:"complete"})).status,"READY");
  rmSync(file);
  for(const unreadable of [()=>mkdirSync(file),()=>symlinkSync("missing.ts",file)]) {
    unreadable();
    assert.equal(key(analysis),undefined);
    assert.equal((await api.preview({id,action:"verify"})).status,"UNKNOWN");
    rmSync(file,{recursive:true});
  }
  assert.equal(calls,1);
});

test("C09. Каждый режим различает полный и неполный анализ. plan не запускает исполнителя",async()=>{
  const plan={units:[{id:"S",kind:"stage"}],requirements:[]};
  const analysis=await analyze({paths:[]});
  let calls=0;
  for(const mode of ["focused","stage","affected","full","final"]) {
    const focus=["focused","stage"].includes(mode)?"S":undefined;
    const input={plan,focus,policy:"adaptive",checks:[{id:"C",unit:"S",type:"unit"}],
      runners:{C:{version:"1",noFilesReason:"Только модель",run(){calls++;return {passed:true,...reports.unit}}}}};
    const count=calls;
    for(const complete of [false,true]) {
      const current={...input,analysis:{...analysis,complete}};
      const expected=complete?"READY":"UNKNOWN";
      assert.equal((await runChecks({...current,mode:"plan",selectionMode:mode})).status,expected,mode);
      assert.equal(calls,count);
      assert.equal((await runChecks({...current,mode})).status,expected,mode);
      assert.equal(calls,count+Number(complete));
    }
  }
});

test("C09. Границы графа TypeScript включают файлы из include и настройки из extends",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-tsconfig-include-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"lib.ts"),"export const value=1");
  writeFileSync(join(root,"consumer.ts"),"export {value} from '@src/lib'");
  writeFileSync(join(root,"tsconfig.json"),'{"include":["*.ts"],"extends":"./base.json"}');
  const config=join(root,"base.json");
  const source='{"compilerOptions":{"paths":{"@src/*":["./*"]}}}';
  writeFileSync(config,source);
  const files=["lib.ts","consumer.ts"];
  const inspect=files=>analyze({root,files,analyzers:["typescript"],paths:["lib.ts"]});
  assert.equal((await inspect(["lib.ts"])).complete,false);
  const first=await inspect(files);
  assert.equal(first.complete,true);
  writeFileSync(config,source+"\n");
  assert.notEqual((await inspect(files)).inputDigest,first.inputDigest);
  writeFileSync(join(root,"consumer.ts"),"import {");
  assert.equal((await inspect(files)).complete,false);
});

async function consumerProject(t,consumer,workspace) {
  const root=mkdtempSync(join(tmpdir(),"checks-consumers-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"lib.ts"),"export const value=1");
  writeFileSync(join(root,"consumer.ts"),consumer);
  writeFileSync(join(root,"tsconfig.json"),JSON.stringify({include:["*.ts"],compilerOptions:{paths:{"@src/*":["./*"]}}}));
  const analysis={analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  const policy={checks:{policy:"adaptive",rules:[{id:"C",type:"unit"}]}};
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,...reports.unit}}}};
  const api=createPlanStageCore({root,project:"demo",analysis,policy,runners,workspace});
  const id=timer.id;
  assert.equal((await applyPreview(api,timer)).status,"READY");
  assert.equal((await applyPreview(api,{id,action:"finish",unit:"T-01"})).status,"READY");
  return {api,root,analysis,calls:()=>calls,close:{id,action:"complete"}};
}

test("C09. Динамический импорт с неизвестным именем оставляет охват неполным",async t=>{
  const {root,analysis,api,calls,close}=await consumerProject(t,"const mod='@src/lib';void import(mod)");
  const check=()=>analyze({...analysis,root});
  assert.equal((await check()).complete,false);
  for(const load of ["import(mod)","require(mod)","import(`@src/${mod}`)"]) {
    writeFileSync(join(root,"consumer.ts"),"const mod='@src/lib';void "+load);
    assert.equal((await api.preview(close)).status,"UNKNOWN");
    assert.equal((await api.read({id:timer.id,action:"receipt"})).status,"BLOCKED");
  }
  writeFileSync(join(root,"consumer.ts"),"void import('@src/lib')");
  assert.deepEqual((await check()).checks,["C"]);
  assert.equal((await api.preview(close)).status,"UNKNOWN");
  assert.equal(calls(),0);
  assert.equal((await applyPreview(api,{id:timer.id,action:"verify"})).status,"READY");
  assert.equal((await applyPreview(api,close)).status,"READY");
  assert.equal(calls(),1);
});

for(const file of ["consumer.ts","new.ts"]) test("C09. Новый потребитель во время workspace перед закрытием — "+file,async t=>{
  let change;
  const {root,analysis,api,calls,close}=await consumerProject(t,"export const local=1",()=>{
    change?.();
    return {projects:[{id:"demo"}],links:[]};
  });
  const {status,digest,operationId}=await api.preview(close);
  assert.equal(status,"READY");
  change=()=>writeFileSync(join(root,file),"export {value} from '@src/lib'");
  const result=await api.apply({...close,digest,operationId});
  change=undefined;
  assert.notEqual(result.status,"READY");
  assert.equal((await api.read({id:timer.id,action:"receipt"})).status,"BLOCKED");
  const current=await analyze({...analysis,root});
  if(file==="consumer.ts") {
    assert.deepEqual(current.checks,["C"]);
    writeFileSync(join(root,file),"export const local=1");
  } else {
    assert.equal(current.complete,false);
    rmSync(join(root,file));
  }
  assert.equal((await applyPreview(api,close)).status,"READY");
  assert.equal(calls(),0);
});

test("C21. Исполнитель CHECK доступен только при явной регистрации и разбирает результат своего запуска",async t=>{
  const root=mkdtempSync(join(tmpdir(),"checks-extension-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"code.ts"),"one");
  const provider={id:"test",kind:"checks",capability:"select",runners:{C:{files:["code.ts"]}}};
  let runs=0,parses=0,old,stale=false;
  const open=(capabilities=["select","run","parse"],runners)=>{
    const mod={id:provider.id,kind:provider.kind,version:"1",apiVersion:1,capabilities,invoke(method,input) {
      const ready=value=>({status:"READY",value,scopeDigest:input.scopeDigest});
      if(method==="select") return ready({selected:["C"]});
      if(method==="run") {
        runs++;
        if(!input.operationId||input.id!=="C"||!input.key) return {status:"UNKNOWN"};
        return ready({output:"verified",operationId:input.operationId,id:input.id,key:input.key});
      }
      if(method==="parse") {
        parses++;
        if(stale) return old;
        return old=ready({report:{passed:true,observed:input.output,...reports.unit},id:input.id,key:input.key,operationId:input.operationId});
      }
    }};
    return createPlanStageCore({root,runners,extensions:createExtensions({modules:[mod],providers:[provider]})});
  };
  const app=open();
  assert.equal((await applyPreview(app,{...timer,checks:[{id:"C",type:"unit"}]})).status,"READY");
  const input={id:timer.id,action:"verify"};
  assert.equal((await applyPreview(app,{...input,mode:"plan"})).status,"READY");
  const {status,operationId,digest}=await app.preview(input);
  assert.equal(runs,0);
  assert.equal(status,"READY");
  const request={...input,operationId,digest};
  const result=await app.apply(request);
  assert.equal(result.status,"READY",JSON.stringify(result.reasons));
  assert.equal(result.outcome.results[0].report.observed,reports.unit.observed);
  assert.equal((await open().apply(request)).status,"READY");
  assert.deepEqual([runs,parses],[1,1]);
  writeFileSync(join(root,"code.ts"),"two");
  stale=true;
  assert.equal((await applyPreview(app,input)).status,"UNKNOWN");
  assert.deepEqual([runs,parses],[2,2]);
  assert.throws(()=>open(undefined,{C:{}}),/RUNNER_CONFLICT/);
  assert.throws(()=>createExtensions({modules:[{...provider,version:"1",apiVersion:1,capabilities:["run"],invoke(){runs++;}}],
    bindings:[{id:"test",action:"verify",capability:"run"}]}),/INVALID_BINDING/);
  assert.equal((await open(["select","run"]).preview(input)).status,"UNKNOWN");
  assert.deepEqual([runs,parses],[2,2]);
});

test("C21.11. Параметры исполнителя и версия проверяются до регистрации запуска",()=>{
  const mod={id:"tests",kind:"checks",apiVersion:1,version:"1",capabilities:["select","run","parse"],invoke:()=>({status:"UNKNOWN"})};
  const register=(runner,version="1")=>createExtensions({modules:[{...mod,version}],
    providers:[{id:"tests",kind:"checks",capability:"select",runners:{C:runner}}]});
  assert.throws(()=>register({files:["code.ts"]},1),/INVALID_/);
  for(const runner of [null,{files:"code.ts"},{files:["../code.ts"]},{ttl:-1},{command:"exec"},{revoked:0}])
    assert.throws(()=>register(runner),/INVALID_PROVIDER/);
});
