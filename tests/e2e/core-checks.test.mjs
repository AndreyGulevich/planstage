import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {coreChecks,createPlanStageCore} from "../../dist/index.js";
import {catalog,ready,call} from "../helpers/core-public.mjs";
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

async function active(t,checks,policy="explicit",typescript=false) {
  const project=await catalog(t);
  const {request,id}=project;
  // Путь схемы входит в привязку. Регистрация и проверка идут из одной установки.
  const open=typescript?extra=>createPlanStageCore({...project.options,...extra}):project.open;
  const api=open();
  request.graph.checks=checks;
  request.graph.settings={checks:{policy}};
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  return {...project,api,open,expected,verify:{action:"verify",id,expected}};
}

async function applyPreview(api,input) {
  const {digest,operationId}=ready(await api.preview(input));
  return api.apply({...input,digest,operationId});
}

test("B05. Публичный verify проверяет достаточность отчёта каждого из 16 видов",async t=>{
  const checks=Object.keys(reports).map(type=>({id:type,type}));
  assert.deepEqual(checks.map(c=>c.type),checkTypes);
  const {id,open,verify}=await active(t,checks);
  let incomplete=false;
  const logs={"report.txt":"Ответ принят"};
  const runner={version:"1",run({id,key}) {
    const report={passed:true,complete:true,...reports[id]};
    if(id==="external") Object.assign(report,{input:key,runId:"run-1",checksum:createHash("sha256").update(logs[report.artifact]).digest("hex")});
    if(id==="manual") report.procedure="Проверить окно";
    if(id==="agent") report.reportVerified=true;
    if(incomplete) {
      if(report.selected) report.selected=report.executed=0;
      else if(report.performer) delete report.performer;
      else if(report.artifact) delete report.artifact;
      else report.observed="";
    }
    return report;
  }};
  const runners=Object.fromEntries(checks.map(c=>[c.id,runner]));
  const client=observations=>open({runners,outcomeFacts:{logs},finishFacts:{observations}});
  for(const status of ["READY","UNKNOWN"]) {
    incomplete=status==="UNKNOWN";
    const run=await applyPreview(client([]),verify);
    assert.equal(run.status,status,JSON.stringify(run.reasons));
    assert.deepEqual(run.observations.map(r=>r.check).sort(),[...checkTypes].sort());
    for(const row of run.observations)
      assert.deepEqual(row.report,runner.run({id:row.check,key:row.input}));
    const view=ready(await client(run.observations).read({action:"checks",id}));
    assert.equal(view.decision.status,status);
    const rows=incomplete?view.coverage.gaps:view.coverage.confirmed;
    assert.deepEqual(rows.map(row=>row.check).sort(),[...checkTypes].sort());
  }
});

test("B05. Восемь анализаторов через публичный API различают известный и неполный вход",async t=>{
  const {root,put,id,open,verify}=await active(t,[{id:"C",type:"lint",required:false}],"adaptive",true);
  const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""};
  const git=(...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",input:""}).trim();
  const base=git("hash-object","-w","-t","tree","--stdin");
  put("base.ts","export const seconds=60");
  put("app.ts","export * from './base.js'");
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
  for(const [name,[known,partial]] of Object.entries(cases)) {
    for(const config of [known,partial]) {
      const analysis=await analyze({root,analyzers:[name],...config});
      const api=open({analysis});
      const input={...verify,mode:"affected"};
      for(const view of [ready(await api.preview(input)),ready(await api.read({id,action:"checks"}))]) {
        if(config===known) {
          ready(view.selection);
          assert.deepEqual(view.selected.map(c=>[c.id,c.required]),[["C",true]],name);
          assert.equal(view.selection.analysis.complete,true,name);
          assert.match(view.selection.analysis.inputDigest,/^[a-f0-9]{64}$/,name);
        } else {
          assert.equal(view.selection.status,"UNKNOWN",name);
          assert.equal(view.selection.reasons[0].code,"COVERAGE_UNKNOWN",name);
          assert.equal(view.decision.status,"UNKNOWN",name);
        }
      }
    }
  }
});

test("B05. Точные ID сценариев и числовые счётчики для unit, integration и e2e",async t=>{
  const checks=["unit","integration","e2e"].map(type=>({id:type,type,unit:"T-01",scenarios:["S-1"]}));
  const {id,unit,expected,open,options,verify}=await active(t,checks);
  let report;
  const runners=Object.fromEntries(checks.map(({id})=>[id,{version:"1",run:()=>report}]));
  const api=open({runners});
  const item={environment:"local",platform:process.platform+"/"+process.arch,passed:true,observed:"yes",scenario:"S-1"};
  const base={passed:true,observed:"yes",complete:true,selected:1,executed:1,cases:[item]};
  const valid={...base,failed:0,skipped:0};
  const variants={
    substring:{...valid,cases:"S-10"},wrongId:{...valid,cases:[{...item,scenario:"S-10"}]},
    mixed:{...valid,cases:[item,1]},absent:base,nulls:{...valid,failed:null,skipped:""},
    skipped:{...valid,skipped:false},failed:{...valid,failed:false},valid
  };
  for(const [name,value] of Object.entries(variants)) {
    report=value;
    const run=await applyPreview(api,verify);
    const wanted=name==="valid"?"READY":"UNKNOWN";
    assert.equal(run.status,wanted,name);
    assert.equal(run.coverage.covered,wanted==="READY"?3:0,name);
    assert.equal(run.coverage.total,3);
    const client=open({runners,finishFacts:{...options.finishFacts,observations:run.observations}});
    assert.equal((await client.preview({id,unit,expected,action:"finish"})).status,wanted,name);
  }
});

test("C03 D01. Смена входов и участника не переносит свидетельство CHECK на другой результат",async t=>{
  const {id,unit,expected,open,options,put,verify}=await active(t,[{id:"C",unit:"T-01",type:"unit",files:["app.js"]}]);
  const runners={C:{version:"1",run:()=>({passed:true,complete:true,...reports.unit})}};
  const api=open({runners});
  const finish={id,unit,expected,action:"finish"};
  assert.equal((await applyPreview(api,verify)).status,"UNKNOWN");
  assert.equal((await api.preview(finish)).status,"UNKNOWN");
  put("app.js","v1");
  const {observations}=await call(api,verify);
  const finishFacts={...options.finishFacts,observations};
  const bob=open({actor:{...options.actor,id:"bob",session:"b"},runners,finishFacts});
  assert.equal((await bob.preview(finish)).status,"UNKNOWN");
  const alice=open({runners,finishFacts});
  ready(await alice.preview(finish));
  put("app.js","v2");
  assert.equal((await alice.preview(finish)).status,"UNKNOWN");
  const fresh=await call(api,verify);
  assert.notEqual(observations[0].input,fresh.observations[0].input);
  assert.deepEqual(observations[0].subject,fresh.observations[0].subject);
  await call(open({runners,finishFacts:{...finishFacts,observations:fresh.observations}}),finish);
});

test("C09. Строгий срок не зависит от порядка, повтор прекращается на границе",async t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  let calls=0;
  const check={id:"C",type:"unit"};
  for(const [ttl,other] of [[1,3600000],[3600000,1],[1,undefined],[undefined,1]]) {
    const input={checks:[{...check,ttl}],rules:[{...check,ttl:other}],
      runners:{C:{version:"1",noFilesReason:"Только модель",run(){calls++;return {passed:true,complete:true,...reports.unit}}}}};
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
  const {root,id,verify,open}=await adaptive(t);
  writeFileSync(join(root,"lib.ts"),"export const value=1");
  writeFileSync(join(root,"consumer.ts"),"export {value} from '@src/lib'");
  const config=join(root,"tsconfig.json");
  const source=JSON.stringify({compilerOptions:{paths:{"@src/*":["./*"]}}});
  writeFileSync(config,source);
  const analysis={analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  const policy={checks:{policy:"adaptive",rules:[{id:"C",type:"unit"}]}};
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,complete:true,...reports.unit}}}};
  const result=await analyze({...analysis,root});
  assert.equal(result.complete,true);
  const [consumer]=planChecks({...policy.checks,analysis:result}).selected;
  assert.equal(consumer.required,true);
  const isolated=await adaptive(t,false);
  isolated.put("lib.ts","export const value=1");
  isolated.put("consumer.ts","export {value} from '@src/lib'");
  isolated.put("tsconfig.json",source);
  const known=await analyze({...analysis,root:isolated.root});
  assert.equal(known.complete,true);
  const missingPeer=ready(await isolated.open({analysis:known,runners}).read({id,action:"checks"}));
  assert.equal(missingPeer.selection.status,"UNKNOWN");
  assert.equal(missingPeer.selection.reasons[0].code,"COVERAGE_UNKNOWN");
  const api=open({analysis:result,runners});
  ready(await api.preview(verify));
  assert.equal(calls,0);
  const first=await call(api,verify);
  const saved=open({analysis:result,runners,evidence:first.observations});
  const checks={id,action:"checks"};
  ready(ready(await saved.read(checks)).decision);
  writeFileSync(config,source+"\n");
  const changed=await analyze({...analysis,root});
  assert.notEqual(changed.inputDigest,result.inputDigest);
  assert.equal(ready(await saved.read(checks)).decision.status,"UNKNOWN");
  const fresh=await call(open({analysis:changed,runners}),verify);
  assert.notEqual(first.observations[0].input,fresh.observations[0].input);
  assert.equal(calls,2);
  writeFileSync(config,'{"compilerOptions":{"paths":{"@src/*":["./missing/*"]}}}');
  assert.equal((await analyze({...analysis,root})).complete,false);
  assert.equal((await applyPreview(api,verify)).status,"UNKNOWN");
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
  const check={id:"C",type:"unit",files:["old.ts"]};
  const {root,verify,open,id}=await active(t,[check],"adaptive");
  const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""};
  const git=(input,...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",input}).trim();
  writeFileSync(join(root,".git/info/exclude"),"openspec/\n.planstage/\n");
  const tree=value=>git("100644 blob "+git(value,"hash-object","-w","--stdin")+"\told.ts\n","mktree");
  const base=tree("v1"),next=tree("v2");
  const file=join(root,"old.ts");
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,complete:true,...reports.unit}}}};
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
  const api=open({runners,analysis});
  const {observations}=await call(api,verify);
  const saved=open({runners,analysis,evidence:observations});
  const checks={action:"checks",id};
  ready(ready(await saved.read(checks)).decision);
  writeFileSync(file,"v1");
  assert.notEqual(key(await analyze(input)),removed);
  assert.equal(ready(await saved.read(checks)).decision.status,"UNKNOWN");
  rmSync(file);
  for(const unreadable of [()=>mkdirSync(file),()=>symlinkSync("missing.ts",file)]) {
    unreadable();
    assert.equal(key(analysis),undefined);
    assert.equal((await applyPreview(api,verify)).status,"UNKNOWN");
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
      runners:{C:{version:"1",noFilesReason:"Только модель",run(){calls++;return {passed:true,complete:true,...reports.unit}}}}};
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

const adaptive=(t,typescript=true)=>active(t,[{id:"C",type:"unit",required:false}],"adaptive",typescript);

test("C09. Динамический импорт оставляет охват неполным, явный включает потребителя",async t=>{
  const {root,put,open,verify}=await adaptive(t);
  put("lib.ts","export const value=1");
  put("tsconfig.json",JSON.stringify({include:["*.ts"],compilerOptions:{paths:{"@src/*":["./*"]}}}));
  const input={root,analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  let calls=0;
  const runners={C:{version:"1",run(){calls++;return {passed:true,complete:true,...reports.unit}}}};
  for(const load of ["import(mod)","require(mod)","import(`@src/${mod}`)"]) {
    put("consumer.ts","const mod='@src/lib';void "+load);
    const analysis=await analyze(input);
    assert.equal(analysis.complete,false);
    const result=await applyPreview(open({runners,analysis}),verify);
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.reasons[0].code,"COVERAGE_UNKNOWN");
  }
  assert.equal(calls,0);
  put("consumer.ts","void import('@src/lib')");
  const analysis=await analyze(input);
  assert.deepEqual(analysis.checks,["C"]);
  ready(await applyPreview(open({runners,analysis}),verify));
  assert.equal(calls,1);
});

for(const file of ["consumer.ts","new.ts"]) test("C09. Новый потребитель после просмотра — "+file,async t=>{
  const {root,put,open,verify,id,unit}=await adaptive(t);
  put("lib.ts","export const value=1");
  put("consumer.ts","export const local=1");
  put("tsconfig.json",JSON.stringify({include:["*.ts"],compilerOptions:{paths:{"@src/*":["./*"]}}}));
  const input={root,analyzers:["typescript"],paths:["lib.ts"],files:["lib.ts","consumer.ts"],
    rules:[{glob:"consumer.ts",checks:["C"]}]};
  const analysis=await analyze(input);
  const api=open({analysis});
  const affected={...verify,mode:"affected"};
  const {digest,operationId,selected}=ready(await api.preview(affected));
  assert.deepEqual(selected,[]);
  const changed=open({analysis,observe:()=>{
    put(file,"export {value} from '@src/lib'");
    return {};
  }});
  const result=await changed.apply({...affected,digest,operationId});
  assert.equal(result.status,"UNKNOWN",JSON.stringify(result.reasons));
  assert.equal(result.reasons[0].code,"COVERAGE_UNKNOWN");
  assert.equal((await api.read({id,action:"receipt"})).reasons[0].code,"RECEIPT_MISSING");
  const current=await analyze(input);
  if(file==="consumer.ts") {
    assert.deepEqual(current.checks,["C"]);
    put(file,"export const local=1");
  } else {
    assert.equal(current.complete,false);
    rmSync(join(root,file));
  }
  assert.deepEqual(ready(await api.apply({...affected,digest,operationId})).observations,[]);
  const {stamp:expected}=await call(api,{id,action:"finish",unit,expected:verify.expected});
  const close={action:"complete",id,expected};
  const subject="a".repeat(64);
  const local={analysis,outcomeFacts:{result:subject},publication:{authorize:()=>true,assess:()=>({result:subject})}};
  const trusted=open(local);
  const view=ready(await trusted.preview(close));
  const command={...close,digest:view.digest,operationId:view.operationId};
  let changedOnApply=false;
  const concurrent=open({...local,observe:()=>{
    if(!changedOnApply) put(file,"export {value} from '@src/lib'");
    changedOnApply=true;
    return {};
  }});
  const blocked=await concurrent.apply(command);
  assert.equal(changedOnApply,true);
  assert.equal(blocked.status,"UNKNOWN",JSON.stringify(blocked.reasons));
  assert.ok(blocked.reasons.some(r=>r.code==="COVERAGE_UNKNOWN"));
  assert.equal((await api.read({id,action:"receipt"})).reasons[0].code,"RECEIPT_MISSING");
  if(file==="consumer.ts") put(file,"export const local=1");
  else rmSync(join(root,file));
  assert.match(ready(await trusted.apply(command)).receipt.sha256,/^[a-f0-9]{64}$/);
});

test("C21. Исполнитель CHECK доступен только при явной регистрации и разбирает результат своего запуска",async t=>{
  const {root,id,open:client,request:attach,pkg}=await catalog(t);
  attach.graph.checks=[{id:"C",type:"unit"}];
  writeFileSync(join(root,"code.ts"),"one");
  const provider={id:"test",kind:"checks",capability:"select",runners:{C:{files:["code.ts"]}}};
  const journal=new Map(),calls=[];
  let runs=0,parses=0,old,stale=false;
  const open=(capabilities=["select","run","parse"],runners,evidence)=>{
    const mod={id:provider.id,kind:provider.kind,version:"1",apiVersion:1,capabilities,invoke(method,input) {
      const {operationId,id,key,scopeDigest}=input;
      const ready=value=>({status:"READY",value,scopeDigest});
      if(method==="select") return ready({selected:["C"]});
      if(!operationId||id!=="C"||!key) return {status:"UNKNOWN"};
      calls.push([method,operationId,id,key,scopeDigest]);
      // Журнал исполнителя сохраняется при переподключении клиента Core.
      const entry=method+":"+operationId;
      const saved=journal.get(entry);
      if(saved) return saved.scopeDigest===scopeDigest&&saved.value.id===id&&saved.value.key===key?
        saved:{status:"UNKNOWN"};
      if(method==="run") {
        runs++;
        const result=ready({output:"verified",operationId,id,key});
        journal.set(entry,result);
        return result;
      }
      if(method==="parse") {
        parses++;
        if(input.output!=="verified") return {status:"UNKNOWN"};
        if(stale) return old;
        old=ready({report:{passed:true,complete:true,...reports.unit},id,key,operationId});
        journal.set(entry,old);
        throw Error("Ответ потерян после разбора");
      }
    }};
    return client({runners,evidence,extensions:pkg.createExtensions({modules:[mod],providers:[provider]})});
  };
  const app=open();
  const draft=await call(app,attach);
  const {stamp:expected}=await call(app,{action:"activate",id,expected:draft.stamp});
  const input={id,action:"verify",expected};
  ready(await app.read({action:"checks",id}));
  const {status,operationId,digest}=await app.preview(input);
  assert.equal(runs,0);
  assert.equal(status,"READY");
  const request={...input,operationId,digest};
  const lost=await app.apply(request);
  assert.equal(lost.status,"UNKNOWN");
  assert.deepEqual(lost.pendingChecks,["C"]);
  assert.deepEqual([runs,parses],[1,1]);
  assert.deepEqual(calls.map(([method])=>method),["run","parse"]);
  assert.equal(calls[0][1],calls[1][1]);
  const result=ready(await open().apply(request));
  assert.deepEqual(calls.slice(2),calls.slice(0,2));
  assert.deepEqual([runs,parses],[1,1]);
  assert.equal(result.observations[0].report.observed,reports.unit.observed);
  const replay=ready(await open().apply(request));
  assert.deepEqual(replay.observations[0].report,result.observations[0].report);
  // Успешный исход хранится в Core. Даже повторного чтения внешнего журнала уже не требуется.
  assert.deepEqual(calls.slice(4),[]);
  assert.equal(journal.size,2);
  assert.deepEqual(replay.observations,result.observations);
  const repeated=ready(await open(undefined,undefined,result.observations).read({id,action:"checks"}));
  ready(repeated.decision);
  assert.deepEqual([runs,parses],[1,1]);
  writeFileSync(join(root,"code.ts"),"two");
  stale=true;
  assert.equal((await applyPreview(app,input)).status,"UNKNOWN");
  assert.deepEqual([runs,parses],[2,2]);
  assert.equal((await open(undefined,{C:{}}).preview(input)).status,"UNKNOWN");
  assert.throws(()=>createExtensions({modules:[{...provider,version:"1",apiVersion:1,capabilities:["run"],invoke(){runs++;}}],
    bindings:[{id:"test",action:"verify",capability:"run"}]}),/INVALID_BINDING/);
  assert.equal((await open(["select","run"]).preview(input)).reasons[0].code,"POLICY_CHANGED");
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

test("C03 D01. CHECK исполнителя и независимое ревью кода подтверждают одну версию до закрытия",async t=>{
  const {id,unit,api,open,request,options,put}=await catalog(t);
  request.graph.settings={review:{rules:[{type:"code",independent:true,source:"user",actions:["accept","complete"]}]}};
  request.graph.checks=[{id:"C",unit,type:"unit",files:["app.js"]}];
  const draft=await call(api,request);
  const active=await call(api,{action:"activate",id,expected:draft.stamp});
  const facts={authors:["alice"],authorsComplete:true,reviewsComplete:true,result:"a".repeat(64)};
  let calls=0;
  put("app.js","v1");
  const runners={C:{version:"1",run(){calls++;return {passed:true,complete:true,...reports.unit};}}};
  const client=(evidence=[],observations=evidence)=>open({runners,evidence,
    finishFacts:{...options.finishFacts,observations},outcomeFacts:facts,
    publication:{authorize:()=>true,assess:()=>({result:facts.result})}});
  const {observations}=await call(client(),{action:"verify",id,expected:active.stamp});
  const finish=await call(client(observations),{action:"finish",id,unit,expected:active.stamp});
  const accept={id,action:"accept",expected:finish.stamp};
  const missing=await client(observations).preview(accept);
  assert.equal(missing.status,"BLOCKED");
  assert.match(missing.target,/^[a-f0-9]{64}$/);
  const vote={kind:"review",type:"code",source:"user",subject:{kind:"plan",id},target:missing.target,
    id:"bob",principal:"bob",authorized:true,independent:true,revoked:false,complete:true,decision:"approved",
    observedAt:"2026-01-01T10:00:00Z"};
  const reviewer=client([...observations,vote],observations);
  const {stamp:expected}=await call(reviewer,accept);
  const close={action:"complete",id,expected};
  const view=ready(await reviewer.preview(close));
  put("app.js","v2");
  const stale=await reviewer.apply({...close,operationId:view.operationId,digest:view.digest});
  assert.equal(stale.status,"UNKNOWN",JSON.stringify(stale.reasons));
  assert.ok(stale.reasons.some(r=>r.code==="INPUT_CHANGED"));
  put("app.js","v1");
  const decision=ready(await reviewer.apply({...close,operationId:view.operationId,digest:view.digest}));
  assert.match(decision.receipt.sha256,/^[a-f0-9]{64}$/);
  assert.equal(calls,1);
});

for(const [began,title] of [
  [true,"C21 Р29. Потерянный ответ verify удерживает попытку до сверки после продвижения соседа"],
  [false,"C21 Р29. Проверка между claim и begin сохраняет блокировку при отказе в чтении журнала"]
]) test(title,async t=>{
  const {id,unit,open,request,pkg,put,path}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  put(path+"tasks.md","## 1. Каталог\n- [ ] 1.1 T-01 API\n- [ ] 1.2 T-02 UI\n");
  request.graph.units.push({...request.graph.units[0],id:"T-02",paths:["src/b"]});
  request.graph.checks=[{id:"C",unit,type:"unit",required:true}];
  put("code.ts","1");
  const provider={id:"test",kind:"checks",capability:"select",runners:{C:{files:["code.ts"]}}};
  const journal=new Map(),reads=[];
  let calls=0;
  const mod={id:provider.id,kind:provider.kind,version:"1",apiVersion:1,
    capabilities:["select","run","parse"],invoke(method,input) {
      const {operationId,id,key,scopeDigest}=input;
      const result=value=>({status:"READY",value,scopeDigest});
      if(method==="select") return result({selected:["C"]});
      if(method==="run") {
        reads.push([operationId,scopeDigest]);
        if(journal.has(operationId))
          return reads.length===2?{status:"BLOCKED",scopeDigest}:journal.get(operationId);
        calls++;
        journal.set(operationId,result({output:"verified",operationId,id,key}));
        throw Error("lost");
      }
      if(method==="parse" && input.output==="verified")
        return result({operationId,id,key,report:{passed:true,complete:true,...reports.unit}});
      return {status:"UNKNOWN"};
    }};
  const extensions=pkg.createExtensions({modules:[mod],providers:[provider]});
  const api=open({extensions}),bob=open({extensions,actor:{id:"bob",session:"b",workspace:"one"}});
  const draft=await call(api,request);
  const {stamp}=await call(api,{action:"activate",id,expected:draft.stamp});
  await call(api,{action:"claim",id,unit,expected:stamp});
  const expected=began?(await call(api,{action:"begin",id,unit,expected:stamp})).stamp:stamp;
  const input={action:"verify",id,expected};
  const {operationId,digest}=ready(await api.preview(input));
  const command={...input,operationId,digest};
  const lost=await api.apply(command);
  assert.equal(lost.status,"UNKNOWN");
  assert.deepEqual(lost.pendingChecks,["C"]);
  const context=ready(await api.read({action:"context",id,unit})).context;
  if(began) assert.deepEqual(context.attempts[0].operations,[operationId]);
  else {
    assert.equal(context.attempts.length,0);
    assert.deepEqual(context.recoveries,[{operationId,digest,expected}]);
    assert.equal(context.resume.status,"UNKNOWN");
    const resume={action:"begin",id,unit,expected};
    const view=ready(await api.preview(resume));
    const blocked=await api.apply({...resume,operationId:view.operationId,digest:view.digest,confirmation:view.confirmation});
    assert.notEqual(blocked.canEdit,true);
  }
  assert.equal((await api.preview({action:"release",id,unit,expected})).reasons[0]?.code,"WORK_IN_PROGRESS");
  const neighbor={id,unit:"T-02",expected};
  await call(bob,{...neighbor,action:"claim"});
  const next=await call(bob,{...neighbor,action:"begin"});
  put("code.ts","2");
  assert.equal((await api.apply(command)).reasons[0]?.code,"STALE_PREVIEW");
  assert.equal(reads.length,1);
  put("code.ts","1");
  const denied=await api.apply(command);
  assert.equal(denied.status,"UNKNOWN");
  assert.deepEqual(denied.pendingChecks,["C"]);
  assert.equal((await api.preview({action:"release",id,unit,expected:next.stamp})).reasons[0]?.code,"WORK_IN_PROGRESS");
  const verified=ready(await open({extensions}).apply(command));
  assert.equal(verified.observations[0].operationId,operationId);
  assert.deepEqual(reads,[reads[0],reads[0],reads[0]]);
  assert.equal(calls,1);
  const step={id,unit,expected:next.stamp};
  await call(api,{...step,action:"release"});
  await call(bob,{...step,action:"claim"});
  assert.equal((await call(bob,{...step,action:"begin"})).canEdit,true);
  ready(await api.apply(command));
  assert.equal(reads.length,3);
});
