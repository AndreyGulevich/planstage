import test from 'node:test';
import {interrupted} from './core-document-faults.mjs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPlanStageCore,corePlanning,createExtensions,coreDecision} from '../../dist/index.js';

const rule=(seconds,id='R')=>({id,area:'session',text:'Wait '+seconds,scenarios:[{id:'open',when:'Open',then:'Wait'}]});
const delta={id:'D',source:'main',area:'session',rule:'R',operation:'MODIFIED',base:rule(30),proposed:rule(60),
  units:['T'],checks:['C'],reason:'Slow devices'};
const create={action:'create',id:'A',title:'Timer',units:[{id:'T',title:'Wait'}],checks:[{id:'C',type:'manual',required:false}]};
const sync={id:'A',action:'sync',delta:'D'};
const complete={id:'A',action:'complete'};
const ready=value=>{assert.equal(value.status,'READY',JSON.stringify(value));return value;};
async function execute(api,change) {
  const request={id:'A',...change};
  const {digest,operationId}=ready(await api.preview(request));
  return ready(await api.apply({...request,digest,operationId}));
}
const implemented=({plan})=>({planning:{implementations:Object.fromEntries(corePlanning.planningStatus({plan}).sync.map(row=>
  [row.id,{revision:row.revision,scenarios:[{id:'open',check:'C',verified:true,proof:'ci/5'}]}]))}});
function fixture(t,opts={}) {
  const root=mkdtempSync(join(tmpdir(),'planstage-sync-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=join(root,'rules.yaml');
  const before=JSON.stringify({rules:[rule(30)]});
  writeFileSync(path,before);
  const connect=()=>createPlanStageCore({root,observe:implemented,sources:{main:{type:'native',path:'rules.yaml'}},...opts});
  return {api:connect(),connect,path,before,root};
}

test('manual требует права sync даже у редактора черновика',async t=>{
  let id='alice',allow=true;
  const {api,path,before}=fixture(t,{identify:()=>({id}),observe:()=>({permissions:{sync:allow}}),
    policy:{coordination:{mode:'single-owner'},requirements:{manual:true}}});
  await execute(api,{...create,action:'propose',requirements:[{...delta,sync:'manual'}]});
  id='bob';
  assert.notEqual((await api.preview(sync)).status,'READY');
  id='alice';
  const {operationId,digest}=ready(await api.preview(sync));
  allow=false;
  assert.notEqual((await api.apply({...sync,operationId,digest})).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
  allow=true;
  await execute(api,sync);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

test('acceptance ожидает кворум для выбранного предмета',async t=>{
  let id='alice';
  const {api,path,before}=fixture(t,{identify:()=>({id}),
    policy:{acceptance:{mode:'combined',approvals:[{source:'user',quorum:2}]}}});
  await execute(api,{...create,requirements:[{...delta,sync:'acceptance'}]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,{action:'accept'});
  assert.notEqual((await api.preview(sync)).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
  id='bob';
  await execute(api,{action:'accept'});
  await execute(api,sync);
});

test('acceptance принятой задачи не требует отдельного голоса по плану',async t=>{
  const {api}=fixture(t,{policy:{acceptance:{mode:'manual'}}});
  await execute(api,{...create,requirements:[{...delta,sync:'acceptance',scope:'T'}]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,{action:'accept',unit:'T'});
  await execute(api,sync);
});

test('delivery в main не подтверждает release',async t=>{
  const {api,path,before}=fixture(t,{policy:{delivery:{strategy:'manual',provider:'manual',required:true,target:'main',
    targets:[{id:'release',required:true}]}}});
  await execute(api,{...create,requirements:[{...delta,sync:'delivery',target:'release'}]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,{action:'deliver',reference:'main',reason:'released'});
  assert.notEqual((await api.preview(sync)).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
  await execute(api,{action:'deliver',reference:'release',target:'release',reason:'released'});
  await execute(api,sync);
  assert.equal((await api.preview({action:'deliver',id:'A',reference:'other',target:'other',reason:'test'})).status,'BLOCKED');
  await execute(api,complete);
});

const epicDelivery={strategy:'stage',provider:'git',target:'main',stageTarget:'topic',
  epic:'topic',epicMerge:'none',integrationRequired:false};
const onBranch=target=>({plan,policy,now})=>({deliveries:[{project:plan.project,plan:plan.id,id:'delivery',
  target,units:[plan.units[0].id],source:'git',author:'alice',revision:coreDecision.decisionRevision(plan),
  policyDigest:coreDecision.decisionPolicyDigest(policy),authorized:true,input:'in',output:'out',observedAt:now,
  integrated:true,preserved:true,complete:true,revoked:false}]});

for(const target of [undefined,'topic']) test('C13. Синхронизация по цели этапов '+(target??'по умолчанию'),async t=>{
  const {api,path}=fixture(t,{policy:{delivery:epicDelivery},observe:onBranch('topic')});
  await execute(api,{...create,units:[{...create.units[0],kind:'stage'}],
    requirements:[{...delta,sync:'delivery',target}]});
  await execute(api,{action:'finish',unit:'T'});
  const view=ready(await api.read({id:'A',action:'status'}));
  assert.equal(view.delivery.status,'READY');
  assert.equal(view.planning.sync[0].target,'topic');
  await execute(api,sync);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

test('C13. После переноса новая дельта получает событие поставки в topic',async t=>{
  const {fixture:legacy}=await import('./accept-fixture.mjs');
  const {createPlanStage}=await import('../../dist/index.js');
  const {root,put,get}=legacy(t);
  const config='.planstage/config.yaml';
  put(config,get(config)+'planDelivery: {allowed: [direct-commit, epic-commit], epicMerge: [none]}\n');
  const {id,path}=createPlanStage({root}).create({name:'Feature',issue:'PLAN',slug:'feature',delivery:'commit',epic:'topic'});
  const parts=['goal','scope','| ST-01 | A | Нет | 1 | 0 | 1 | '+'1'.repeat(40)+' | Committed |','| CHECK-01 | ST-01 A | Passed |'];
  put(path,get(path).replace(/^## .*$/gm,h=>h+'\n\n'+parts.shift()));
  const before=JSON.stringify({rules:[rule(30)]});
  put('rules.yaml',before);
  let branch='main';
  const api=createPlanStageCore({root,migration:{exclusive:true},legacyAdmission:()=>({status:'READY',reasons:[]}),
    sources:{main:{type:'native',path:'rules.yaml'}},observe:scope=>scope.plan?.units?.length?onBranch(branch)(scope):{}});
  const {digest}=ready(await api.migration.preview());
  ready(await api.migration.apply({operationId:'migrate',digest}));
  const change={...delta,sync:'delivery',units:['ST-01'],checks:['CHECK-01']};
  await execute(api,{id,action:'revise',change:{requirements:[change]},reason:'New requirement'});
  const denied=await api.preview({...sync,id});
  assert.ok(denied.reasons.some(r=>r.code==='DELIVERY_MISSING'),JSON.stringify(denied.reasons));
  assert.equal(get('rules.yaml'),before);
  branch='topic';
  await execute(api,{...sync,id});
  assert.match(get('rules.yaml'),/Wait 60/);
});

test('stage требует завершения связанного этапа',async t=>{
  const {api}=fixture(t);
  await execute(api,{...create,units:[{...create.units[0],kind:'stage'}],requirements:[{...delta,sync:'stage',stage:'T'}]});
  assert.notEqual((await api.preview(sync)).status,'READY');
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,sync);
});

test('complete сверяет запись после потери ответа до выпуска протокола',async t=>{
  let current=rule(30),calls=0,applied;
  const client={read:()=>({current,version:calls}),lookup:({operationId})=>operationId===applied?{status:'applied'}:{status:'absent'},
    apply:({operationId,delta})=>{calls++;current=delta.proposed;applied=operationId;throw Error('lost');}};
  const {api,root,connect}=fixture(t,{sources:{main:{type:'external',write:true}},requirementClients:{main:client}});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  assert.notEqual((await api.preview(sync)).status,'READY');
  const {operationId,digest,syncSteps,expiresAt}=ready(await api.preview(complete));
  assert.equal(syncSteps.length,1);
  const request={...complete,operationId,digest,expiresAt};
  assert.equal((await api.apply(request)).status,'UNKNOWN');
  assert.equal(existsSync(join(root,'.planstage/receipts/A/1.json')),false);
  assert.equal(calls,1);
  assert.equal(applied,syncSteps[0].operationId);
  const result=ready(await connect().apply(request));
  assert.deepEqual(ready(await api.apply(request)).receipt,result.receipt);
  assert.deepEqual(ready(await api.read({action:'receipt',id:'A'})).receipt,result.receipt);
  assert.equal(calls,1);
});

test('complete готовит две правки одного файла вместе с протоколом',async t=>{
  const {api,path}=fixture(t);
  writeFileSync(path,JSON.stringify({rules:[rule(30),rule(5,'B')]}));
  await execute(api,{...create,requirements:[delta,{...delta,id:'D2',rule:'B',base:rule(5,'B'),proposed:rule(15,'B')}]});
  await execute(api,{action:'finish',unit:'T'});
  const view=ready(await api.preview(complete));
  assert.equal(view.syncSteps.length,2);
  assert.doesNotMatch(readFileSync(path,'utf8'),/Wait 60/);
  await execute(api,complete);
  const after=readFileSync(path,'utf8');
  assert.match(after,/Wait 60/);
  assert.match(after,/Wait 15/);
});

const removal={...delta,sync:'manual',operation:'REMOVED',transition:'No callers',absenceCheck:'C',proposed:null};
test('REMOVED требует связь с известной проверкой отсутствия',()=>{
  const plan={...create,goal:'Remove timer',requirements:[{...removal,absenceCheck:'C-missing'}]};
  assert.equal(corePlanning.planningStatus({plan,policy:{requirements:{manual:true}}}).structure.status,'BLOCKED');
});

test('REMOVED ждёт актуального результата обязательной проверки отсутствия',async t=>{
  let passed=true;
  const {api,path,before}=fixture(t,{policy:{requirements:{manual:true}},runners:{
    C:{version:'1',noFilesReason:'Проверяется только правило',fresh:true,run:async()=>({passed,observed:'No timeout',selected:1,executed:1,skipped:0,failed:0})}}});
  await execute(api,{...create,checks:[{id:'C',type:'unit',required:false}],requirements:[removal]});
  await execute(api,{action:'finish',unit:'T'});
  assert.notEqual((await api.preview(sync)).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
  await execute(api,{action:'verify'});
  await execute(api,sync);
  assert.doesNotMatch(readFileSync(path,'utf8'),/Wait 30/);
  passed=false;
  const request={id:'A',action:'verify'};
  const {operationId,digest}=ready(await api.preview(request));
  assert.equal((await api.apply({...request,operationId,digest})).status,'BLOCKED');
  assert.notEqual((await api.preview(complete)).status,'READY');
});

test('закрытие требует подтверждений по каждому сценарию именно для текущей дельты',async t=>{
  let revision='old';
  const {api}=fixture(t,{observe:()=>({planning:{implementations:{D:{revision,
    scenarios:[{id:'open',verified:true,proof:'ci/5',check:'C'}]}}}})});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  const stale=await api.preview(complete);
  assert.equal(stale.status,'UNKNOWN');
  assert.equal(stale.reasons[0].scenario,'open');
  revision=ready(await api.read({id:'A',action:'status'})).planning.sync[0].revision;
  await execute(api,complete);
});

test('добавление и изменение Markdown сохраняют соседний раздел и явную карту ID',async t=>{
  const {root}=fixture(t),path=join(root,'rules.md');
  writeFileSync(path,'# Rules\r\n\r\n## Other\r\nManual\r\n');
  const source=corePlanning.createRequirements({root,sources:{main:{type:'markdown',path:'rules.md',anchors:{R:'Timer'}}},authorize:()=>true});
  const input={actor:'alice',operationId:'add',delta:{...delta,operation:'ADDED',base:null,proposed:'Wait 30'}};
  const add=ready(await source.preview(input));
  assert.equal(add.mapping.R,'Timer');
  ready(await source.apply({...input,digest:add.digest}));
  const modify={...input,operationId:'modify',delta:{...delta,base:'Wait 30',proposed:'Wait 60'}};
  ready(await source.apply({...modify,digest:ready(await source.preview(modify)).digest}));
  assert.equal(readFileSync(path,'utf8'),'# Rules\r\n\r\n## Other\r\nManual\r\n\r\n## Timer\r\nWait 60\r\n');
  assert.equal((await source.preview(input)).status,'BLOCKED');
});

test('enterprise не заменяет структурные проверки текстом',()=>{
  const plan={...create,checks:[],schema:'enterprise',documents:{checks:'ok'}};
  assert.ok(corePlanning.planningStatus({plan}).reasons.some(r=>r.code==='CHECK_REQUIRED'));
});

test('complete не использует допуск complete для отдельного действия sync',async t=>{
  let allow=true;
  const {api,before,path}=fixture(t,{observe:({action,plan})=>{
    if(action==='sync') return {permissions:{sync:allow}};
    const row=corePlanning.planningStatus({plan}).sync[0];
    return {planning:{implementations:{D:{revision:row?.revision,scenarios:[{id:'open',verified:true,proof:'ci/5'}]}}}};
  }});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  const {operationId,digest}=ready(await api.preview(complete));
  allow=false;
  assert.notEqual((await api.apply({...complete,operationId,digest})).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
});

test('принятая задача не подтверждает соседнюю дельту, этап должен покрывать всю дельту',()=>{
  const units=[{id:'T',kind:'stage',title:'Wait',criterion:'Done'},{id:'U',kind:'task',title:'Wait',criterion:'Done'}];
  const status=patch=>corePlanning.planningStatus({plan:{...create,goal:'Wait',units,requirements:[{...delta,units:['T','U'],...patch}]},
    policy:{acceptance:{mode:'manual'}}}).structure.status;
  assert.equal(status({scope:'T',sync:'acceptance'}),'BLOCKED');
  assert.equal(status({stage:'T',sync:'stage'}),'BLOCKED');
});

test('закрытие учитывает действующее обязательное подтверждение и для уже удалённого правила',async t=>{
  const {api,path}=fixture(t,{policy:{requirements:{manual:true}}});
  await execute(api,{...create,requirements:[removal]});
  await execute(api,{action:'finish',unit:'T'});
  writeFileSync(path,'rules: []\n');
  const result=ready(await api.read({id:'A',action:'status'}));
  assert.notEqual(result.planning.sync[0].state,'synchronized');
  assert.notEqual((await api.preview(complete)).status,'READY');
});

test('источник без права чтения не возвращает текст через вложенный результат',async t=>{
  const {api}=fixture(t,{sources:{main:{type:'native',path:'rules.yaml',access:false}}});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  assert.notEqual((await api.preview(complete)).status,'READY');
});

test('подтверждение поставки в обязательную дополнительную цель открывает её дельту',async t=>{
  const {decisionPolicyDigest,decisionRevision}=await import('../../dist/kernel/decision/index.mjs');
  const policy={delivery:{strategy:'manual',provider:'manual',required:true,target:'main',targets:[{id:'release',required:true}]}};
  const {api}=fixture(t,{policy,observe:({plan})=>({deliveries:[{project:plan.project,plan:plan.id,id:'delivery',
    target:'release',units:['plan'],source:'manual',author:'alice',revision:decisionRevision(plan),policyDigest:decisionPolicyDigest(policy),
    authorized:true,input:'in',output:'out',observedAt:'2026-12-01T10:00:00Z',complete:true,revoked:false}]})});
  await execute(api,{...create,requirements:[{...delta,sync:'delivery',target:'release'}]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,sync);
});

test('сверка удалённого правила без результата отсутствия остаётся неизвестной',async t=>{
  const {root,path}=fixture(t);
  writeFileSync(path,'rules: []\n');
  const source=corePlanning.createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}}});
  const result=await source.reconcile({delta:removal});
  assert.equal(result.status,'UNKNOWN');
  assert.equal(result.synchronized,false);
});

test('native, external, OpenSpec и Markdown сравнивают три редакции при ADDED и MODIFIED',async t=>{
  const {root}=fixture(t);
  const {mkdirSync}=await import('node:fs');
  mkdirSync(join(root,'openspec/specs/session'),{recursive:true});
  const block=n=>'### Requirement: Timer\nThe system SHALL wait '+n+' seconds.\n\n#### Scenario: Open\n- **WHEN** open\n- **THEN** wait';
  let current;
  const catalog=corePlanning.createRequirements({root,sources:{
    native:{type:'native',path:'rules.yaml'},markdown:{type:'markdown',path:'rules.md',anchors:{R:'Timer'}},
    openspec:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Timer'}},external:{type:'external'}},
    clients:{external:{read:()=>({version:1,current})}}});
  for(const source of ['native','external','openspec','markdown']) for(const operation of ['ADDED','MODIFIED']) {
    const value=n=>n===null?null:source==='openspec'?block(n):source==='markdown'?'Wait '+n:rule(n);
    const base=operation==='ADDED'?null:30;
    for(const seconds of [base,90,60]) {
      current=value(seconds);
      writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:current?[current]:[]}));
      writeFileSync(join(root,'rules.md'),'# Rules\n'+(current?'## Timer\n'+current+'\n':''));
      writeFileSync(join(root,'openspec/specs/session/spec.md'),'# Rules\n\n## Requirements\n\n'+(current??'')+'\n');
      const result=await catalog.preview({delta:{...delta,source,operation,base:value(base),proposed:value(60)}});
      assert.equal(result.status,seconds===90?'BLOCKED':'READY',JSON.stringify({source,operation,seconds,result}));
      assert.equal(result.synchronized,seconds===60);
      assert.deepEqual(result.current,current);
    }
  }
});

test('неизвестный ответ внешнего источника не закрывает операцию без сверки журнала',async t=>{
  let current=rule(30),calls=0;
  const client={read:()=>({version:calls,current}),lookup:()=>({status:'unknown'}),
    apply:({delta})=>{calls++;current=delta.proposed;return {status:'UNKNOWN'};}};
  const {api,root}=fixture(t,{sources:{main:{type:'external',write:true}},requirementClients:{main:client}});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  const {operationId,digest}=ready(await api.preview(complete));
  for(let i=0;i<2;i++) assert.equal((await api.apply({...complete,operationId,digest})).status,'UNKNOWN');
  assert.equal(calls,1);
  assert.equal(existsSync(join(root,'.planstage/receipts/A/1.json')),false);
});

test('B04. Одноимённые требование и задача имеют отдельные кворумы, события и отзывы',async t=>{
  let id='alice';
  const subject={kind:'requirement',id:'T'};
  const events=[];
  const extensions=createExtensions({modules:[{id:'report',kind:'report',version:'1',apiVersion:1,
    capabilities:['afterAcceptance'],invoke(event,ctx){events.push(ctx.subject.kind);return {status:'READY'};}}],
    hooks:[{id:'report',module:'report',event:'afterAcceptance',mode:'required',executor:'auto'}]});
  const {api,path,before}=fixture(t,{identify:()=>({id}),extensions,policy:{
    coordination:{permissions:{accept:['alice','bob']}},
    acceptance:{mode:'combined',approvals:[{source:'user',quorum:2}]}}});
  const decisions=async()=>ready(await api.read({id:'A',action:'status'})).partialDecisions
    .map(r=>[r.scope.kind,r.status]);
  const change={...delta,id:'T',sync:'acceptance',scope:subject};
  const accept={id:'A',action:'accept',subject},write={...sync,delta:'T'};
  await execute(api,{...create,units:[...create.units,{id:'B',title:'Later'}],requirements:[change]});
  await execute(api,{action:'finish',unit:'T'});
  assert.equal((await api.preview({...accept,unit:'T'})).status,'BLOCKED');
  await execute(api,{action:'accept',unit:'T'});
  id='bob';
  await execute(api,accept);
  assert.deepEqual(events,[]);
  assert.notEqual((await api.preview(write)).status,'READY');
  await execute(api,{action:'accept',unit:'T'});
  assert.deepEqual(events,['task']);
  assert.deepEqual(await decisions(),[['task','READY'],['requirement','BLOCKED']]);
  assert.notEqual((await api.preview(write)).status,'READY');
  id='eve';
  assert.equal((await api.preview(accept)).status,'BLOCKED');
  id='alice';
  const vote=await execute(api,accept);
  assert.deepEqual(events,['task','requirement']);
  assert.deepEqual(ready(await api.preview(write)).syncSteps[0].event.subject,subject);
  await execute(api,{...accept,supersedes:vote.operationId,decision:'rejected'});
  assert.deepEqual(await decisions(),[['task','READY'],['requirement','BLOCKED']]);
  assert.equal((await api.preview(write)).status,'BLOCKED');
  await execute(api,accept);
  assert.deepEqual(events,['task','requirement','requirement']);
  const {operationId,digest}=ready(await api.preview(write));
  await execute(api,{action:'revise',reason:'Change',change:{requirements:[{...change,proposed:rule(90)}]}});
  assert.notEqual((await api.apply({...write,operationId,digest})).status,'READY');
  assert.notEqual((await api.preview(write)).status,'READY');
  assert.equal(readFileSync(path,'utf8'),before);
  await execute(api,accept);
  id='bob';
  await execute(api,accept);
  await execute(api,write);
  assert.match(readFileSync(path,'utf8'),/Wait 90/);
});

test('B04. Приёмка требования зависит от его сценария, работы и проверки',async t=>{
  let verified;
  const {api,path}=fixture(t,{policy:{acceptance:{mode:'manual'}},observe:({plan})=>({planning:{implementations:{
    D:{revision:corePlanning.planningStatus({plan}).sync[0]?.revision,scenarios:[{id:'open',verified,check:'C',proof:'ci/5'}]}
  }}}),runners:{C:{version:'1',noFilesReason:'Проверяется правило',run:()=>({passed:true,observed:'OK',selected:1,executed:1,skipped:0,failed:0})}}});
  const accept={id:'A',action:'accept',subject:{kind:'requirement',id:'D'}};
  await execute(api,{...create,units:[...create.units,{id:'B',title:'Later'}],requirements:[delta],
    checks:[{id:'C',type:'unit',unit:'T'},{id:'other',type:'unit',unit:'B'}]});
  assert.equal((await api.preview(accept)).status,'BLOCKED');
  await execute(api,{action:'finish',unit:'T'});
  assert.equal((await api.preview(accept)).status,'UNKNOWN');
  await execute(api,{action:'verify',mode:'focused',focus:'T'});
  assert.equal((await api.preview(accept)).status,'UNKNOWN');
  verified=false;
  assert.equal((await api.preview(accept)).status,'BLOCKED');
  verified=true;
  await execute(api,accept);
  writeFileSync(path,JSON.stringify({rules:[rule(20)]}));
  assert.equal((await api.preview(accept)).status,'BLOCKED');
});

const requirement={kind:'requirement',id:'D'};
const boundDelta={...delta,sync:'acceptance',scope:requirement};
const acceptDelta={id:'A',action:'accept',subject:requirement};
test('B04. Допуск расширения одинаков для unit, subject и восстановления',async t=>{
  let denied=true,lookups=0;
  const seen=[];
  const extensions=createExtensions({modules:[
    {id:'check',kind:'acceptance',version:'1',apiVersion:1,capabilities:['assess'],invoke(method,ctx){
      seen.push([ctx.unit,ctx.subject]);
      return {status:denied&&ctx.unit==='T'?'BLOCKED':'READY'};
    }},
    {id:'post',kind:'report',version:'1',apiVersion:1,capabilities:['afterAcceptance'],
      invoke(){throw Error('lost');}}],
    bindings:[{id:'check',action:'accept',capability:'assess'}],
    hooks:[{id:'post',module:'post',event:'afterAcceptance',mode:'required',executor:'auto'}]});
  const {api}=fixture(t,{policy:{acceptance:{mode:'manual'}},extensions,
    resolveOutcome(operationId){lookups++;return {operationId,status:'READY'};}});
  await execute(api,create);
  await execute(api,{action:'finish',unit:'T'});
  const subject={kind:'task',id:'T'},input={id:'A',action:'accept',subject};
  assert.equal((await api.preview({id:'A',action:'accept',unit:'T'})).status,'BLOCKED');
  assert.equal((await api.preview(input)).status,'BLOCKED');
  assert.deepEqual(seen,[['T',subject],['T',subject]]);
  denied=false;
  const {digest,operationId}=ready(await api.preview(input));
  assert.equal((await api.apply({...input,digest,operationId})).status,'UNKNOWN');
  const view=ready(await api.recover({operationId}));
  denied=true;
  assert.equal((await api.recover({operationId,digest:view.digest})).status,'BLOCKED');
  assert.equal(lookups,0);
  assert.deepEqual(seen.at(-1),['T',subject]);
  denied=false;
  ready(await api.recover({operationId,digest:view.digest}));
  assert.equal(lookups,1);
});

test('B04. Снимок прежней дельты не подтверждает текущий план',async t=>{
  const policy={acceptance:{mode:'manual'}};
  const {api}=fixture(t,{policy});
  await execute(api,{...create,requirements:[boundDelta]});
  await execute(api,{action:'finish',unit:'T'});
  const {plan,planning}=ready(await api.read({id:'A',action:'status'}));
  const decide=()=>coreDecision.decide({plan,policy,planning,actor:{id:'alice'},...acceptDelta});
  ready(decide());
  plan.requirements[0].proposed=rule(90);
  assert.equal(decide().status,'UNKNOWN');
});

test('B04. Резерв после решения блокирует текущую оценку и синхронизацию',async t=>{
  let entries=[];
  const {api,path,before}=fixture(t,{policy:{acceptance:{mode:'manual'},
    coordination:{mode:'none',registry:'external',identity:'local',exclusivity:'none'}},
    registry:{read:()=>({status:'READY',registry:{version:1,entries}})}});
  await execute(api,{...create,requirements:[boundDelta]});
  const {plan}=await execute(api,{action:'finish',unit:'T'});
  await execute(api,acceptDelta);
  const {digest,operationId}=ready(await api.preview(sync));
  const entry={project:plan.project,plan:plan.id,generation:plan.generation,unit:'T'};
  entries=[entry];
  const blocked=v=>assert.ok(v.reasons.some(r=>r.code==='ACTIVE_RESERVATION'),JSON.stringify(v.reasons));
  blocked(await api.preview(acceptDelta));
  blocked(ready(await api.read({id:'A',action:'status'})).partialDecisions[0]);
  assert.notEqual((await api.apply({...sync,digest,operationId})).status,'READY');
  blocked(await api.preview(sync));
  assert.equal(readFileSync(path,'utf8'),before);
  entries=[{...entry,advisory:true}];
  await execute(api,sync);
});

test('B04. Список авторов задачи не доказывает независимость от авторов требования',async t=>{
  const subject={kind:'requirement',id:'T'};
  const policy={acceptance:{mode:'combined',approvals:[{source:'user',independent:true}]}};
  const {api}=fixture(t,{policy,actor:{id:'alice',independent:true},observe:({plan})=>({
    authors:['alice','bob'],subjectAuthors:{T:['bob']},planning:{implementations:{T:{
      revision:corePlanning.planningStatus({plan,policy}).sync[0]?.revision,
      scenarios:[{id:'open',check:'C',verified:true,proof:'ci/5'}]}}}})});
  await execute(api,{...create,requirements:[{...boundDelta,id:'T',scope:subject}]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,{action:'accept',subject});
  const result=await api.preview({...sync,delta:'T'});
  assert.equal(result.status,'BLOCKED');
  assert.ok(result.reasons.some(r=>r.code==='SELF_APPROVAL'));
});

test('B04. Автоматическое решение сохраняется только после accept для конкретной области',async t=>{
  const {api,connect}=fixture(t,{policy:{acceptance:{mode:'automatic'}}});
  await execute(api,{...create,requirements:[boundDelta]});
  await execute(api,{action:'finish',unit:'T'});
  ready(await api.preview(acceptDelta));
  assert.equal((await api.preview(sync)).status,'BLOCKED');
  await execute(api,{action:'accept',unit:'T'});
  assert.equal((await api.preview(sync)).status,'BLOCKED');
  await execute(api,acceptDelta);
  const restarted=connect();
  const status=async()=>ready(await restarted.read({id:'A',action:'status'}));
  assert.deepEqual((await status()).partialDecisions.map(r=>[r.scope.kind,r.status]),
    [['task','READY'],['requirement','READY']]);
  ready(await restarted.preview(sync));
  await execute(restarted,{action:'revise',reason:'Change',change:{requirements:[{...boundDelta,proposed:rule(90)}]}});
  assert.equal((await restarted.preview(sync)).status,'BLOCKED');
  await execute(restarted,acceptDelta);
  await execute(restarted,sync);
  await execute(restarted,complete);
  assert.equal((await status()).axes.acceptance.current,'READY');
});

test('Отзыв чтения внешнего правила скрывает сохранённый результат повторной записи',async t=>{
  const {root}=fixture(t);
  let current=rule(30),version=1,revoked=false;
  const client={
    read:()=>revoked?{status:'denied'}:{current,version},
    apply:({operationId,fingerprint})=>{
      current=rule(60);
      version++;
      return {status:'applied',operationId,fingerprint};
    },
    lookup:()=>null
  };
  const connect=()=>corePlanning.createRequirements({root,sources:{main:{type:'external',write:true}},
    clients:{main:client},authorize:()=>true});
  const input={delta,operationId:'external',actor:'alice'};
  const {digest}=ready(await connect().preview(input));
  ready(await connect().apply({...input,digest}));
  revoked=true;
  const replay=await connect().apply({...input,digest});
  assert.equal(replay.status,'BLOCKED');
  assert.equal(replay.current,undefined);
  assert.equal(replay.outcome,undefined);
  assert.equal(version,2);
});

test('Повтор pending после восстановления доступа завершает журнал без повторной записи и lookup',async t=>{
  const {root}=fixture(t);
  let current=rule(30),writes=0,lookups=0,readsAfterLookup=0;
  let outcome;
  const client={
    read(){
      if(lookups&&++readsAfterLookup===2) return {status:'denied'};
      return {current,version:writes+1};
    },
    apply({operationId,fingerprint}){
      writes++;
      current=rule(60);
      outcome={status:'applied',operationId,fingerprint};
      throw Error('lost');
    },
    lookup(){lookups++;return outcome;}
  };
  const connect=()=>corePlanning.createRequirements({root,sources:{main:{type:'external',write:true}},
    clients:{main:client},authorize:()=>true});
  const input={delta,operationId:'recover',actor:'alice'};
  const request={...input,digest:ready(await connect().preview(input)).digest};
  assert.equal((await connect().apply(request)).status,'UNKNOWN');
  const denied=await connect().apply(request);
  assert.equal(denied.status,'BLOCKED');
  assert.equal(denied.reasons[0].code,'SOURCE_ACCESS');
  assert.equal(denied.outcome,undefined);
  assert.equal(ready(await connect().apply(request)).synchronized,true);
  ready(await connect().apply(request));
  assert.equal(writes,1);
  assert.equal(lookups,1);
  const next=ready(await connect().preview({...input,operationId:'next',delta:{...delta,base:rule(60),proposed:rule(90)}}));
  assert.ok(next.digest);
});

for(const policy of ['strict','adaptive','provider']) test('Приёмка и sync после focused сохраняют обязательные проверки всей области · '+policy,async t=>{
  const runner={version:'1',noFilesReason:'Проверяется модель',run:()=>({passed:true,observed:'OK'})};
  const extensions=policy==='provider'?createExtensions({
    modules:[{id:'checks',kind:'checks',version:'1',apiVersion:1,capabilities:['select'],
      invoke(method,input){return {status:'READY',scopeDigest:input.scopeDigest,value:{selected:['C','CB']}};}}],
    providers:[{id:'checks',kind:'checks',capability:'select'}]}):undefined;
  const {api,path,before,root}=fixture(t,{extensions,runners:{C:runner,CB:runner},
    policy:{acceptance:{mode:'manual'},checks:{policy:extensions?'explicit':policy}},
    analysis:{paths:['app.js'],rules:[{glob:'app.js',checks:['C','CB']}]}});
  writeFileSync(join(root,'app.js'),'');
  const group={kind:'group',id:'G'};
  await execute(api,{...create,units:[{...group,title:'Timer'},{...create.units[0],parent:'G'},{id:'B',title:'Output',parent:'G'}],
    checks:[{id:'C',unit:'T',type:'lint',required:false},{id:'CB',unit:'B',type:'lint',required:false}],
    requirements:[{...boundDelta,units:['T','B']}]});
  for(const unit of ['T','B']) await execute(api,{action:'finish',unit});
  await execute(api,{action:'verify'});
  await execute(api,acceptDelta);
  ready(await api.preview(sync));
  await execute(api,{action:'verify',mode:'focused',focus:'T'});
  const accept={id:'A',action:'accept'};
  ready(await api.preview({...accept,unit:'T'}));
  for(const request of [accept,{...accept,subject:group},acceptDelta,sync])
    assert.equal((await api.preview(request)).status,'UNKNOWN',JSON.stringify(request));
  assert.equal(readFileSync(path,'utf8'),before);
});

async function contractDelta(t,kind,id,options={}) {
  const from={project:'demo',plan:'P',kind,id};
  const to={project:'sdk',plan:'deliver',kind:'contract',id:'api'};
  const fact={...to,generation:1,revision:'v1',verified:true,published:true,source:'ci',proof:'job1'};
  const link={type:'depends-on',condition:'published',current:true,from,to};
  const snapshot={projects:[{id:'demo'},{id:'sdk'}],evidence:[fact],links:[link]};
  const project=fixture(t,{project:'demo',workspace:()=>snapshot,policy:{acceptance:{mode:'manual'}},...options});
  execFileSync('git',['init','-q'],{cwd:project.root});
  const units=['A','B','D'].map(id=>({id,kind:'task',title:id}));
  await execute(project.api,{...create,id:'P',units,requirements:[{...boundDelta,units:['A']}]});
  await execute(project.api,{action:'finish',id:'P',unit:'A'});
  return {...project,fact,snapshot,link,accept:{...acceptDelta,id:'P'},update:{...sync,id:'P'}};
}

test('C01. Отзыв контракта D, B или A меняет только связанную с ним приёмку и синхронизацию',async t=>{
  const values=[],statuses=[];
  for(const [kind,id] of [['requirement','D'],['task','B'],['task','A']]) {
    const {api,path,fact,accept,update}=await contractDelta(t,kind,id);
    fact.revoked=true;
    const run=async request=>{
      const view=await api.preview(request);
      if(view.status!=='READY') return view;
      return api.apply({...request,digest:view.digest,operationId:view.operationId});
    };
    const accepted=await run(accept),applied=await run(update);
    statuses.push([accepted.status,applied.status]);
    values.push(Number(readFileSync(path,'utf8').match(/Wait (\d+)/)[1]));
  }
  assert.deepEqual(values,[30,60,30]);
  assert.deepEqual(statuses,[['BLOCKED','BLOCKED'],['READY','READY'],['BLOCKED','BLOCKED']]);
});

for(const state of ['revoked','unavailable','mixed','changed']) {
  test('C01. Смена основания D между просмотром и записью оставляет исходные байты — '+state,async t=>{
    const {api,path,before,fact,snapshot,link,accept,update}=await contractDelta(t,'requirement','D');
    await execute(api,accept);
    const {operationId,digest}=ready(await api.preview(update));
    if(state==='changed') Object.assign(fact,{revision:'v2',proof:'job2'});
    if(state==='revoked'||state==='mixed') fact.revoked=true;
    if(state==='unavailable') snapshot.projects[1].access=false;
    if(state==='mixed') snapshot.links.push({...link,to:{...link.to,id:'missing'}});
    const apply=await api.apply({...update,operationId,digest});
    assert.notEqual(apply.status,'READY');
    assert.equal(apply.status,state==='unavailable'?'UNKNOWN':'BLOCKED');
    if(state==='mixed') assert.deepEqual(apply.reasons.map(r=>r.code).sort(),['DEPENDENCY_REVOKED','DEPENDENCY_UNKNOWN']);
    assert.equal(readFileSync(path,'utf8'),before);
  });
}

test('C01. Общая версия D и A учитывается один раз, задача D сохраняет собственную зависимость',async t=>{
  const {api,snapshot,fact,link,accept,update}=await contractDelta(t,'requirement','D');
  snapshot.links.push({...link,from:{...link.from,kind:'task',id:'A'}});
  const basis=[{...link.to,generation:1,revision:'v1',condition:'published',source:'ci',proof:'job1'}];
  const accepted=await execute(api,accept);
  assert.deepEqual(accepted.decision.workspaceBasis,basis);
  assert.deepEqual(ready(await api.preview(update)).decision.workspaceBasis,basis);
  assert.deepEqual(ready(await api.read({id:'P',action:'status'})).workspace.basis,basis);
  snapshot.links.splice(1);
  fact.revoked=true;
  const status=ready(await api.read({id:'P',action:'status'}));
  assert.equal(status.workspace.status,'BLOCKED');
  assert.equal(status.partialDecisions[0].status,'BLOCKED');
  assert.equal(status.completion.reasons[0].code,'DEPENDENCY_REVOKED');
  ready(await api.preview({action:'begin',id:'P',unit:'D'}));
  snapshot.links[0]={...link,from:{...link.from,kind:'task'}};
  assert.equal((await api.preview({action:'begin',id:'P',unit:'D'})).status,'BLOCKED');
  await execute(api,update);
});

test('C01. Отзыв D между просмотром и приёмкой не сохраняет голос',async t=>{
  const {api,fact,accept,path,before}=await contractDelta(t,'requirement','D');
  const {operationId,digest}=ready(await api.preview(accept));
  fact.revoked=true;
  const apply=await api.apply({...accept,operationId,digest});
  assert.notEqual(apply.status,'READY');
  const votes=ready(await api.read({id:'P',action:'status'})).acceptances;
  assert.equal(votes.length,0);
  assert.equal(readFileSync(path,'utf8'),before);
});

test('C01. Смена редакции привязки поставщика B не отменяет просмотр для D',async t=>{
  const {api,snapshot,root,fact,accept,update,path}=await contractDelta(t,'task','B');
  snapshot.bindings=[{project:'sdk',root,revision:'v1'}];
  await execute(api,accept);
  const {operationId,digest}=ready(await api.preview(update));
  snapshot.bindings[0].revision='v2';
  fact.revoked=true;
  ready(await api.apply({...update,operationId,digest}));
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

for(const source of ['native','external']) {
  test('C01. Отзыв D во время повторной проверки права sync предотвращает запись — '+source,async t=>{
    let applying=false,grants=0,writes=0,current=rule(30);
    const client={
      read:()=>({current,version:writes}),
      lookup:()=>({status:'absent'}),
      apply:({delta})=>{writes++;current=delta.proposed;return {status:'applied'};}
    };
    const observe=scope=>{
      if(applying && scope.action==='sync' && scope.subject?.kind==='requirement' &&
          scope.subject.id==='D' && ++grants===2) fact.revoked=true;
      return implemented(scope);
    };
    const {api,path,before,fact,accept,update}=await contractDelta(t,'requirement','D',{observe,
      ...(source==='external'&&{sources:{main:{type:'external',write:true}},requirementClients:{main:client}})});
    await execute(api,accept);
    const {operationId,digest}=ready(await api.preview(update));
    applying=true;
    const result=await api.apply({...update,operationId,digest});
    assert.equal(grants,2);
    assert.equal(result.status,'BLOCKED');
    assert.equal(readFileSync(path,'utf8'),before);
    assert.equal(writes,0);
    assert.deepEqual(current,rule(30));
  });
}

function revisionFixture(t) {
  let revision;
  const project=fixture(t,{observe:()=>({planning:{implementations:{D:{revision,
    scenarios:[{id:'open',check:'C',verified:true,proof:'ci/5'}]}}}})});
  const status=async()=>ready(await project.api.read({action:'status',id:'A'}));
  const row=async()=>(await status()).planning.sync[0];
  const confirm=async()=>{revision=(await row()).revision;};
  return {...project,status,row,confirm};
}

const timer={id:'T',title:'Wait',criterion:'30',paths:['app.js','timer.js']};
for(const [field,value] of [['criterion','90'],['paths',['new.js']]]) {
  test('C02. Прежнее подтверждение D не завершает изменённую T — '+field,async t=>{
    const {api,row,confirm,before,path}=revisionFixture(t);
    await execute(api,{...create,units:[timer],requirements:[delta]});
    await confirm();
    const initial=await row();
    await execute(api,{action:'finish',unit:'T'});
    assert.equal((await row()).revision,initial.revision);
    ready(await api.preview(complete));
    await execute(api,{action:'revise',reason:'Change limit',change:{units:[{...timer,[field]:value}]}});
    await execute(api,{action:'finish',unit:'T'});
    const changed=await row();
    const view=await api.preview(complete);
    if(view.status==='READY') await api.apply({...complete,operationId:view.operationId,digest:view.digest});
    assert.equal(readFileSync(path,'utf8'),before);
    assert.notEqual(changed.revision,initial.revision);
    assert.equal(changed.implementation.revision,changed.revision);
    assert.equal(changed.implementation.status,'UNKNOWN');
    assert.equal(view.status,'UNKNOWN');
    await confirm();
    await execute(api,complete);
    assert.match(readFileSync(path,'utf8'),/Wait 60/);
  });
}

test('C02. Редакция D ограничена связанными работами, проверками и зависимостями',()=>{
  const units=[{...timer,dependsOn:['U','V']},{id:'U',dependsOn:['W']},{id:'V'},{id:'W'},{id:'B'}];
  const checks=[{id:'C',files:['app.js','timer.js']},{id:'CB',unit:'B'},{id:'CV'}];
  const change={...delta,units:['T','V'],checks:['C','CV']};
  const revision=patch=>corePlanning.planningStatus({plan:{...create,units,checks,requirements:[change],...patch}}).sync[0].revision;
  const initial=revision({});
  const modify=(id,fields)=>revision({units:units.map(u=>u.id===id?{...u,...fields}:u)});
  assert.equal(modify('B',{title:'Other'}),initial);
  assert.equal(modify('W',{progress:'done',assignment:'alice'}),initial);
  assert.equal(modify('T',{paths:['timer.js','app.js'],dependsOn:['V','U']}),initial);
  assert.equal(revision({checks:[checks[2],{...checks[0],files:['timer.js','app.js'],result:'passed'},{...checks[1],type:'lint'}],
    requirements:[{...change,units:['V','T'],checks:['CV','C']}]}),initial);
  assert.notEqual(modify('W',{criterion:'90'}),initial);
  assert.notEqual(modify('U',{dependsOn:[]}),initial);
  assert.notEqual(modify('T',{dependsOn:['U','V','B']}),initial);
  assert.notEqual(revision({checks:[{...checks[0],files:['extra']},checks[2]]}),initial);
});

const stagedTimer=criterion=>[{id:'S',kind:'stage',title:'Stage'},{...timer,criterion,parent:'S'}];
async function finishedStage(t) {
  const project=revisionFixture(t);
  const {api,confirm}=project;
  await execute(api,{...create,units:stagedTimer('30'),requirements:[{...delta,sync:'stage',stage:'S'}]});
  for(const unit of ['T','S']) await execute(api,{action:'finish',unit});
  await confirm();
  ready(await api.preview(sync));
  return project;
}

test('C02. Пересмотр T открывает S и требует повторного завершения и подтверждения D',async t=>{
  const {api,confirm,path,before,status}=await finishedStage(t);
  const prior=(await status()).plan.history;
  const {plan}=await execute(api,{action:'revise',reason:'Change limit',change:{units:stagedTimer('90')}});
  assert.equal(plan.units[1].progress,'pending');
  assert.notEqual(plan.units[0].progress,'done');
  assert.equal((await api.preview(sync)).status,'BLOCKED');
  await execute(api,{action:'finish',unit:'T'});
  assert.equal((await api.preview(sync)).status,'BLOCKED');
  await execute(api,{action:'finish',unit:'S'});
  assert.equal((await api.preview(sync)).status,'UNKNOWN');
  assert.equal(readFileSync(path,'utf8'),before);
  await confirm();
  await execute(api,sync);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
  assert.deepEqual((await status()).plan.history.slice(0,prior.length),prior);
});

test('C02. Сохранённое S done при T pending не разрешает запись даже с актуальным подтверждением',async t=>{
  const {root,api,path,before,status}=await finishedStage(t);
  const file=join(root,'docs/plans/A.md');
  const source=readFileSync(file,'utf8');
  writeFileSync(file,source.replace('[x] Wait','[ ] Wait'));
  const {plan,planning}=await status();
  assert.deepEqual(plan.units.map(u=>u.progress),['done','pending']);
  ready(planning.sync[0].implementation);
  const view=await api.preview(sync);
  if(view.status==='READY') await api.apply({...sync,operationId:view.operationId,digest:view.digest});
  assert.equal(readFileSync(path,'utf8'),before);
  assert.equal(view.status,'BLOCKED');
  const event={mode:'stage',subject:'S',generation:1,proof:'finish',confirmed:true,revision:planning.sync[0].revision};
  assert.equal(corePlanning.planningStatus({plan,facts:{events:{D:event}}}).sync[0].state,'pending');
});

test('C02. Снятие и добавление зависимости после приёмки сохраняют историю, прежний голос не разрешает sync',async t=>{
  const {api,path,before}=fixture(t,{policy:{acceptance:{mode:'manual'}}});
  const units=dependsOn=>[{id:'U',title:'Current'},{id:'V',title:'Other'},{...timer,dependsOn}];
  await execute(api,{...create,units:units(['U']),requirements:[boundDelta]});
  for(const unit of ['U','V','T']) await execute(api,{action:'finish',unit});
  const prior=[];
  for(const links of [[],['V']]) {
    const accepted=await execute(api,acceptDelta);
    prior.push(accepted.operationId);
    ready(await api.preview(sync));
    await execute(api,{action:'revise',reason:'Change dependency',change:{units:units(links)}});
    await execute(api,{action:'finish',unit:'T'});
    const {acceptances}=ready(await api.read({id:'A',action:'status'}));
    assert.deepEqual(acceptances.map(a=>a.operationId),prior);
    assert.equal((await api.preview(sync)).status,'BLOCKED');
    assert.equal(readFileSync(path,'utf8'),before);
  }
  await execute(api,acceptDelta);
  await execute(api,sync);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

test('C02. Незавершённая явная работа D препятствует автоматической записи даже при required=false',async t=>{
  const {api,path,before}=fixture(t);
  await execute(api,{...create,units:[{...timer,required:false},{id:'U',title:'Done'}],requirements:[delta]});
  await execute(api,{action:'finish',unit:'U'});
  const view=await api.preview(complete);
  if(view.status==='READY') await api.apply({...complete,operationId:view.operationId,digest:view.digest});
  assert.equal(readFileSync(path,'utf8'),before);
  assert.equal(view.status,'BLOCKED');
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,complete);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

for(const source of ['native','external']) for(const change of ['task','proof','none']) {
  test('C02. Повторная проверка права sync для S — '+source+' / '+change,async t=>{
    let applying=false,grants=0,writes=0,current=rule(30);
    const client={
      read:()=>({current,version:writes}),
      lookup:()=>({status:'absent'}),
      apply:({delta})=>{writes++;current=delta.proposed;return {status:'applied'};}
    };
    const observe=scope=>{
      if(applying && scope.action==='sync' && scope.unit==='S' && ++grants===2 && change==='task') {
        const file=join(root,'docs/plans/A.md');
        writeFileSync(file,readFileSync(file,'utf8').replace('[x] Wait','[ ] Wait'));
      }
      const result=implemented(scope);
      if(grants>=2 && change==='proof') result.planning.implementations.D.revision='obsolete';
      return result;
    };
    const {api,path,root,before}=fixture(t,{observe,...(source==='external'&&
      {sources:{main:{type:'external',write:true}},requirementClients:{main:client}})});
    await execute(api,{...create,units:stagedTimer('30'),requirements:[{...delta,sync:'stage',stage:'S'}]});
    for(const unit of ['T','S']) await execute(api,{action:'finish',unit});
    const {operationId,digest}=ready(await api.preview(sync));
    assert.equal(readFileSync(path,'utf8'),before);
    assert.equal(writes,0);
    applying=true;
    const result=await api.apply({...sync,operationId,digest});
    assert.equal(grants,2);
    const allowed=change==='none';
    assert.equal(writes,Number(allowed&&source==='external'));
    assert.deepEqual(current,rule(writes?60:30));
    if(allowed&&source==='native') assert.match(readFileSync(path,'utf8'),/Wait 60/);
    else assert.equal(readFileSync(path,'utf8'),before);
    if(allowed) ready(result);
    else {
      assert.equal(result.status,change==='task'?'BLOCKED':'UNKNOWN');
      assert.equal(result.reasons[0].code,change==='task'?'STALE_REVISION':'IMPLEMENTATION_UNKNOWN');
      const retry=await api.preview(sync);
      assert.equal(retry.status,result.status);
      assert.equal(retry.reasons[0].code,change==='task'?'SYNC_PENDING':'IMPLEMENTATION_UNKNOWN');
    }
  });
}

test('C02. Устаревший результат во время проверки права complete не оставляет незавершённой операции',async t=>{
  let applying=false,grants=0,stale=true;
  const {api,path,before}=fixture(t,{observe:scope=>{
    const result=implemented(scope);
    if(applying && scope.action==='sync' && scope.delta==='D') grants++;
    if(stale && grants>=2) result.planning.implementations.D.revision='obsolete';
    return result;
  }});
  await execute(api,{...create,requirements:[delta]});
  await execute(api,{action:'finish',unit:'T'});
  const {operationId,digest}=ready(await api.preview(complete));
  applying=true;
  const result=await api.apply({...complete,operationId,digest});
  assert.equal(grants,2);
  assert.equal(readFileSync(path,'utf8'),before);
  assert.equal(result.status,'UNKNOWN');
  assert.equal(result.reasons[0].code,'IMPLEMENTATION_UNKNOWN');
  stale=false;
  await execute(api,complete);
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

test('OpenSpec не экспортирует переименование, если цель заняли при проверке права',async t=>{
  const {root}=fixture(t);
  const {mkdirSync}=await import('node:fs');
  mkdirSync(join(root,'openspec/specs/session'),{recursive:true});
  const path=join(root,'openspec/specs/session/spec.md');
  const base='### Requirement: Timer\nThe system SHALL wait.\n\n#### Scenario: Open\n- **WHEN** open\n- **THEN** wait';
  const proposed=base.replace('Timer','Idle');
  const before='## Requirements\n\n'+base+'\n';
  const after=before+'\n'+proposed+'\n';
  writeFileSync(path,before);
  let grants=0;
  const api=corePlanning.createRequirements({root,sources:{
    main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Timer'}}
  },authorize:()=>{if(++grants===2) writeFileSync(path,after);return true;}});
  const input={actor:'alice',operationId:'rename',delta:{...delta,operation:'RENAMED',base,proposed,toName:'Idle'}};
  const {digest}=ready(await api.preview(input));
  const result=await api.apply({...input,digest});
  assert.equal(result.status,'BLOCKED');
  assert.equal(readFileSync(path,'utf8'),after);
  assert.equal(existsSync(join(root,'openspec/changes')),false);
});

for(const action of ['sync','complete']) test('OpenSpec ядро сохраняет подтверждённое имя при '+action,async t=>{
  const sources={main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Session timeout'}}};
  const {root,api,connect}=fixture(t,{sources,policy:{requirements:{manual:true}}});
  const {mkdirSync}=await import('node:fs');
  const spec=join(root,'openspec/specs/session/spec.md');
  mkdirSync(join(root,'openspec/specs/session'),{recursive:true});
  const base='### Requirement: Session timeout\nThe system SHALL wait.\n\n#### Scenario: open\n- **WHEN** open\n- **THEN** wait';
  const proposed=base.replace('Session timeout','Timer');
  const rule={...delta,operation:'RENAMED',base,proposed,toName:'Timer',sync:action==='sync'?'manual':'complete'};
  const catalog=()=>corePlanning.createRequirements({root,sources});
  writeFileSync(spec,'## Requirements\n\n'+base+'\n');
  if(action==='sync') {
    await execute(api,{...create,action:'propose',requirements:[rule]});
    assert.equal((await execute(api,sync)).outcome.exported,true);
  } else {
    await execute(api,{...create,requirements:[rule]});
    await execute(api,{action:'finish',unit:'T'});
  }
  writeFileSync(spec,'## Requirements\n\n'+proposed+'\n');
  const command=action==='sync'?sync:complete;
  const stale=ready(await connect().preview(command));
  sources.main.names.other='Another';
  const changed=await connect().apply({...command,operationId:stale.operationId,digest:stale.digest});
  assert.equal(changed.status,'BLOCKED');
  assert.equal(ready(await catalog().read(rule)).current,null);
  const {operationId,digest}=ready(await connect().preview(command));
  assert.equal(ready(await catalog().read(rule)).current,null);
  const request={...command,operationId,digest};
  ready(await connect().apply(request));
  assert.equal(ready(await catalog().read(rule)).current?.name,'Timer');
  assert.equal(ready(await catalog().search({source:'main',query:'Timer'})).matches[0].id,'R');
  const move={...rule,id:'move',operation:'MOVED',toArea:'device',toName:undefined,base:proposed};
  assert.equal(ready(await catalog().preview({delta:move})).patches.length,2);
  ready(await connect().apply(request));
});

test('OpenSpec ядро перепроверяет внешний результат перед фиксацией карты',async t=>{
  const sources={main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Session timeout'}}};
  let committing=false,granted=false,observations=0;
  const {root,api}=fixture(t,{sources,policy:{requirements:{manual:true}},observe(scope) {
    if(committing&&scope.action==='sync') {
      if(scope.delta) granted=true;
      else if(granted&&++observations===3) writeFileSync(spec,'## Requirements\n\n'+base+'\n');
    }
    return implemented(scope);
  }});
  const {mkdirSync}=await import('node:fs');
  const spec=join(root,'openspec/specs/session/spec.md');
  mkdirSync(join(root,'openspec/specs/session'),{recursive:true});
  const base='### Requirement: Session timeout\nThe system SHALL wait.\n\n#### Scenario: open\n- **WHEN** open\n- **THEN** wait';
  const proposed=base.replace('Session timeout','Timer');
  const rule={...delta,operation:'RENAMED',base,proposed,toName:'Timer',sync:'manual'};
  writeFileSync(spec,'## Requirements\n\n'+base+'\n');
  await execute(api,{...create,action:'propose',requirements:[rule]});
  writeFileSync(spec,'## Requirements\n\n'+proposed+'\n');
  const {operationId,digest}=ready(await api.preview(sync));
  committing=true;
  const result=await api.apply({...sync,operationId,digest});
  assert.equal(readFileSync(spec,'utf8'),'## Requirements\n\n'+base+'\n');
  assert.notEqual(result.status,'READY');
  assert.equal(ready(await corePlanning.createRequirements({root,sources}).read(rule)).current?.name,'Session timeout');
});

test('OpenSpec complete объединяет две сверки одного источника и сохраняет протокол',async t=>{
  const sources={main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Timeout',S:'Signal'}}};
  const {root,api,connect}=fixture(t,{sources});
  const {mkdirSync}=await import('node:fs');
  const spec=join(root,'openspec/specs/session/spec.md');
  mkdirSync(join(root,'openspec/specs/session'),{recursive:true});
  const block=name=>'### Requirement: '+name+'\nThe system SHALL wait.\n\n#### Scenario: open\n- **WHEN** open\n- **THEN** wait';
  const requirements=['Timer','Pulse'].map((toName,i)=>{
    const rule=i?'S':'R';
    return {...delta,id:'D'+i,rule,operation:'RENAMED',base:block(sources.main.names[rule]),
      proposed:block(toName),toName,sync:'complete'};
  });
  const write=key=>writeFileSync(spec,'## Requirements\n\n'+requirements.map(row=>row[key]).join('\n\n')+'\n');
  write('base');
  await execute(api,{...create,requirements});
  await execute(api,{action:'finish',unit:'T'});
  write('proposed');
  const result=await execute(api,complete);
  assert.deepEqual(ready(await connect().read({action:'receipt',id:'A'})).receipt,result.receipt);
  const catalog=corePlanning.createRequirements({root,sources});
  for(const rule of requirements) assert.equal(ready(await catalog.read(rule)).current.name,rule.toName);
});

test('OpenSpec complete отказывает двум переименованиям в Timer в разных областях одного источника',async t=>{
  const sources={main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Timeout',S:'Signal'}}};
  const {root,api,connect}=fixture(t,{sources});
  const {mkdirSync,readdirSync}=await import('node:fs');
  const block=name=>'### Requirement: '+name+'\nThe system SHALL wait.\n\n#### Scenario: open\n- **WHEN** open\n- **THEN** wait';
  const requirements=['session','device'].map((area,i)=>{
    const rule=i?'S':'R';
    mkdirSync(join(root,'openspec/specs',area),{recursive:true});
    return {...delta,id:'D'+i,area,rule,operation:'RENAMED',base:block(sources.main.names[rule]),
      proposed:block('Timer'),toName:'Timer',sync:'complete'};
  });
  const write=key=>requirements.forEach(row=>writeFileSync(join(root,'openspec/specs',row.area,'spec.md'),
    '## Requirements\n\n'+row[key]+'\n'));
  write('base');
  await execute(api,{...create,requirements});
  await execute(api,{action:'finish',unit:'T'});
  write('proposed');
  const before=ready(await api.read({id:'A',action:'status'})).plan;
  const snapshot=()=>Object.fromEntries(readdirSync(root,{recursive:true,withFileTypes:true})
    .filter(row=>row.isFile()).map(row=>[join(row.parentPath,row.name),readFileSync(join(row.parentPath,row.name))]));
  const files=snapshot();
  const preview=await api.preview(complete);
  assert.equal(preview.status,'BLOCKED');
  assert.equal(preview.reasons[0].code,'RULE_AMBIGUOUS');
  assert.deepEqual(snapshot(),files);
  assert.equal(existsSync(join(root,'.planstage/receipts/A/1.json')),false);
  assert.deepEqual(ready(await connect().read({id:'A',action:'status'})).plan,before);
  write('base');
  const catalog=corePlanning.createRequirements({root,sources});
  for(const row of requirements) assert.equal(ready(await catalog.read(row)).current.name,sources.main.names[row.rule]);
});

test('замкнутая синхронизация через приёмку и итоговые условия запрещена до записи',async t=>{
  const policy={acceptance:{mode:'manual',require:['sync']},requirements:{sync:'complete',manual:true}};
  const {api,path,before}=fixture(t,{policy});
  const cycle=['complete','acceptance','sync','complete'];
  function blocked(result,expected) {
    const issue=result.reasons.find(r=>r.code==='SYNC_UNREACHABLE');
    assert.ok(issue,JSON.stringify(result.reasons));
    assert.equal(result.status,'BLOCKED');
    assert.equal(issue.id,'D');
    assert.deepEqual(issue.path,expected);
  }
  blocked(await api.preview({...create,requirements:[delta]}),cycle);
  assert.deepEqual(ready(await api.read({action:'list'})).plans,[]);
  await execute(api,{...create,action:'propose',requirements:[{...delta,sync:'manual'}]});
  blocked(await api.preview({action:'revise',id:'A',reason:'Change event',change:{requirements:[delta]}}),cycle);
  ready(await api.preview({action:'activate',id:'A'}));
  const other=fixture(t);
  await execute(other.api,{...create,action:'propose',requirements:[delta]});
  const config=join(other.root,'.planstage/core.yaml');
  writeFileSync(config,readFileSync(config,'utf8')+'\ncomplete: {require: [sync]}\n');
  blocked(await other.api.preview({action:'activate',id:'A'}),['complete','sync','complete']);
  assert.equal(readFileSync(path,'utf8'),before);
});

test('doctor отклоняет настройки без доступного события ещё до создания дельты',async t=>{
  const doctor=requirements=>fixture(t,{policy:{acceptance:{mode:'none'},requirements}}).api.read({action:'doctor'});
  for(const settings of [{allowed:['acceptance']},{sync:'acceptance'},{allowed:['manual']},{verify:false}]) {
    const report=await doctor(settings);
    assert.equal(report.status,'BLOCKED');
    assert.ok(report.issues.some(r=>r.code==='SYNC_UNREACHABLE'));
  }
  ready(await doctor({allowed:['acceptance','stage']}));
  ready(await doctor({allowed:['manual'],manual:true}));
});

for(const mode of ['acceptance','complete']) {
  const acceptance={mode:'manual',require:['delivery']};
  const requirements={allowed:[mode],sync:mode};
  const request={...create,requirements:[delta]};
  const enabled={strategy:'manual',provider:'manual',target:'main',required:true};
  test(mode+' недостижимо без обязательной поставки до создания плана',async t=>{
    for(const delivery of [{strategy:'none'},undefined,{...enabled,required:false}]) {
      const {api,path,before}=fixture(t,{policy:{acceptance,requirements,delivery}});
      const report=await api.read({action:'doctor'});
      const view=await api.preview(request);
      assert.deepEqual([report.status,view.status],['BLOCKED','BLOCKED']);
      for(const result of [report,view]) {
        const issue=result.reasons.find(r=>r.code==='SYNC_UNREACHABLE'&&r.mode===mode);
        assert.deepEqual(issue?.path,mode==='complete'?['complete','acceptance','delivery']:['acceptance','delivery']);
      }
      assert.equal(view.reasons.find(r=>r.code==='SYNC_UNREACHABLE').id,'D');
      assert.deepEqual(ready(await api.read({action:'list'})).plans,[]);
      assert.equal(readFileSync(path,'utf8'),before);
    }
  });
  test(mode+' доступно с обязательной поставкой в main, при её отключении остаётся manual',async t=>{
    const {api,path}=fixture(t,{policy:{acceptance,requirements,delivery:enabled}});
    ready(await api.read({action:'doctor'}));
    await execute(api,{...request,sync:mode});
    await execute(api,{action:'finish',unit:'T'});
    await execute(api,{action:'deliver',reference:'main',reason:'released'});
    await execute(api,{action:'accept'});
    if(mode==='acceptance') await execute(api,sync);
    await execute(api,complete);
    assert.match(readFileSync(path,'utf8'),/Wait 60/);
    const alternative=fixture(t,{policy:{acceptance,delivery:{strategy:'none'},
      requirements:{...requirements,allowed:[mode,'manual'],manual:true}}});
    ready(await alternative.api.read({action:'doctor'}));
    ready(await alternative.api.preview({...create,requirements:[{...delta,sync:'manual'}]}));
  });
}

for(const patch of [{authorized:false},{replaced:true},{expiresAt:'2000-01-01T00:00:00Z'},{observedAt:'2100-01-01T00:00:00Z'},{expiresAt:'2100-01-01T00:00:00Z'}])
  test('ARCH-1. Актуальность свидетельства D '+JSON.stringify(patch),async t=>{
    const {api,path,before,fact,accept,update}=await contractDelta(t,'requirement','D');
    await execute(api,accept);
    const {digest,operationId}=ready(await api.preview(update));
    Object.assign(fact,patch);
    ready(await api.preview({action:'begin',id:'P',unit:'B'}));
    const result=await api.apply({...update,digest,operationId});
    const allowed=patch.expiresAt?.startsWith('2100')===true;
    if(allowed) assert.match(readFileSync(path,'utf8'),/Wait 60/);
    else assert.equal(readFileSync(path,'utf8'),before);
    assert.equal(result.status,allowed?'READY':'BLOCKED');
  });

for(const [kind,id] of [['requirement','D'],['task','T']]) test('ARCH-2. Дельта complete включает необязательный предмет '+kind,async t=>{
  const from={project:'demo',plan:'A',kind,id};
  const to={project:'sdk',plan:'deliver',kind:'contract',id:'api'};
  const fact={...to,generation:1,revision:'v1',verified:true,published:true,source:'ci',proof:'job1'};
  const snapshot={projects:[{id:'demo'},{id:'sdk'}],evidence:[fact],links:[{type:'depends-on',condition:'published',current:true,from,to}]};
  const {api,path,root,before}=fixture(t,{project:'demo',workspace:()=>snapshot});
  execFileSync('git',['init','-q'],{cwd:root});
  const units=['T','B'].map(id=>({id,kind:'task',title:id,required:kind!=='task'||id!=='T'}));
  await execute(api,{...create,units,requirements:[{...delta,required:kind!=='requirement'}]});
  for(const unit of ['T','B']) await execute(api,{action:'finish',unit});
  const {digest,operationId}=ready(await api.preview(complete));
  fact.revoked=true;
  const result=await api.apply({...complete,digest,operationId});
  assert.equal(readFileSync(path,'utf8'),before);
  assert.notEqual(result.status,'READY');
  assert.equal(existsSync(join(root,'.planstage/receipts/A/1.json')),false);
  delete fact.revoked;
  assert.equal((await execute(api,complete)).receipt.basis.workspace[0].proof,'job1');
  assert.match(readFileSync(path,'utf8'),/Wait 60/);
});

test('ARCH-3a. Протокол связывает шаг с операцией, дельтой и её событием',async t=>{
  const {receiptPreview,validHistory}=await import('../../dist/kernel/decision/basis.mjs');
  const digest=coreDecision.decisionPolicyDigest;
  for(const previous of [false,true]) {
    const {api,path}=fixture(t);
    if(previous) writeFileSync(path,JSON.stringify({rules:[rule(60)]}));
    await execute(api,{...create,requirements:[delta]});
    await execute(api,{action:'finish',unit:'T'});
    const {plan,receipt}=await execute(api,complete);
    const verify=r=>coreDecision.verifyClosure({plan,receipt:r,checksum:digest(r)});
    ready(verify(receipt));
    assert.equal(receipt.syncSteps.length,previous?0:1);
    if(previous) continue;
    const history=structuredClone(receipt);
    delete history.basis.synchronized;
    const {checksum,...data}=history.basis;
    history.basis.checksum=digest(data);
    history.preview=receiptPreview({...history,syncSteps:undefined});
    assert.ok(validHistory(history));
    const statuses=[];
    for(const change of [r=>r.syncSteps=[],r=>r.syncSteps[0].id='other',r=>r.syncSteps[0].operationId='other',
      ...['subject','revision','generation','target','mode','confirmed','proof'].map(key=>r=>r.syncSteps[0].event[key]='other')]) {
      const copy=structuredClone(receipt);
      change(copy);
      statuses.push(verify(copy).status);
      copy.preview=receiptPreview(copy);
      statuses.push(verify(copy).status);
    }
    assert.deepEqual([...new Set(statuses)],['BLOCKED']);
  }
});

for(const delay of [1,0]) test('ARCH-5. Срок CHECK в момент внешней записи, задержка '+delay,async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  let applying=false,grants=0,observed=0;
  const observe=scope=>{
    if(applying && scope.action==='sync' && scope.subject?.kind==='requirement') grants++;
    return implemented(scope);
  };
  const workspace=()=>{
    if(grants===2&&observed++===0) t.mock.timers.tick(delay);
    return {projects:[{id:'demo'}],links:[]};
  };
  const runner={version:'1',noFilesReason:'Проверяется модель',run:()=>({passed:true,observed:'OK'})};
  const {root,api,path,before}=fixture(t,{project:'demo',observe,workspace,policy:{acceptance:{mode:'manual'}},runners:{C:runner}});
  execFileSync('git',['init','-q'],{cwd:root});
  await execute(api,{...create,checks:[{id:'C',unit:'T',type:'lint',ttl:1}],requirements:[boundDelta]});
  await execute(api,{action:'finish',unit:'T'});
  await execute(api,{action:'verify'});
  await execute(api,acceptDelta);
  const {digest,operationId}=ready(await api.preview(sync));
  applying=true;
  const result=await api.apply({...sync,digest,operationId});
  assert.ok(observed);
  if(delay) {
    assert.equal(readFileSync(path,'utf8'),before);
    assert.ok(result.reasons.some(r=>r.code==='CHECK_NOT_CURRENT'));
  } else {
    ready(result);
    assert.match(readFileSync(path,'utf8'),/Wait 60/);
  }
});

for(const kind of ['direct','module','native']) test('ARCH-7. Право чтения сохранённого sync '+kind,async t=>{
  let current=delta.base,writes=0,allowed=true;
  const {root,path}=fixture(t);
  const client={
    read:()=>allowed?{current,version:writes,references:['linked-source-only']}:{status:'BLOCKED'},
    search:()=>({matches:[]}),
    compare:({expectedVersion,delta})=>({expectedVersion,synchronized:current.text===delta.proposed.text}),
    preview:({expectedVersion})=>({expectedVersion,preview:'a'.repeat(64)}),
    apply({delta,operationId,fingerprint}){writes++;current=delta.proposed;return {status:'applied',operationId,fingerprint};},
    lookup:()=>({status:'absent'})
  };
  const provider={id:'remote',kind:'requirements',capability:'search',source:'main',write:true};
  const mod={id:provider.id,kind:provider.kind,version:'1',apiVersion:1,capabilities:Object.keys(client),
    invoke(method,input){const value=client[method](input);
      return {status:value.status==='BLOCKED'?'BLOCKED':'READY',scopeDigest:input.scopeDigest,value};}};
  const open=(write=true)=>createPlanStageCore({root,policy:{requirements:{manual:true}},...(kind==='module'?
    {extensions:createExtensions({modules:[mod],providers:[provider]})}:kind==='direct'?
      {sources:{main:{type:'external',write}},requirementClients:{main:client}}:
      {sources:{main:{type:'native',path:'rules.yaml',access:{read:allowed,write}}}})});
  await execute(open(),{...create,action:'propose',requirements:[{...delta,sync:'manual'}]});
  const {operationId,digest}=ready(await open().preview(sync)),request={...sync,operationId,digest};
  const first=ready(await open().apply(request));
  const content=readFileSync(path,'utf8');
  for(allowed of [false,true]) {
    const replay=await open(false).apply(request),history=await open(false).recover({operationId});
    assert.equal(writes,Number(kind!=='native'));
    assert.equal(readFileSync(path,'utf8'),content);
    for(const result of [replay,history]) {
      if(allowed) {
        ready(result);
        assert.deepEqual(result.patches,first.patches);
        assert.deepEqual(result.references,first.references);
      } else {
        assert.notEqual(result.status,'READY');
        assert.doesNotMatch(JSON.stringify(result),/linked-source-only|rules.yaml|Wait 60/);
      }
    }
  }
});

for(const mode of ['apply','finish','rollback','unchanged','patch'])
  test('ARCH-8. Архив группы OpenSpec '+mode,t=>archiveOpenSpec(t,mode));
for(const mode of ['apply','finish','rollback']) for(const name of ['Timer','Widget']) for(const empty of [false,true])
  test('ARCH-8r. Новая область '+[mode,name,empty],t=>archiveOpenSpec(t,mode,name,empty));

async function archiveOpenSpec(t,mode,name,empty) {
  const {root}=fixture(t);
  const base='### Requirement: Timer\nThe system SHALL wait 30.\n\n#### Scenario: open\n- **WHEN** open\n- **THEN** wait';
  const write=(dir,text)=>{
    mkdirSync(join(root,dir),{recursive:true});
    writeFileSync(join(root,dir,'spec.md'),text);
  };
  const other='openspec/specs/other';
  if(empty) mkdirSync(join(root,other),{recursive:true});
  const path='openspec/specs/session',patch='openspec/changes/D/specs/session';
  write(path,'## Requirements\n\n'+base+'\n');
  const sources={main:{type:'openspec',path:'openspec',version:'2.4.1',names:{R:'Timer'}}};
  let armed=false,scans=0;
  const resume=['finish','rollback'].includes(mode);
  const api=createPlanStageCore({root,sources,observe:({plan,action})=>{
    if(armed&&action==='archive'&&plan.id==='B'&&++scans===(resume?2:1)) {
      if(name) write(other,'## Requirements\n\n'+base.replace('Timer',name)+'\n');
      else if(mode==='patch') write(patch,'## MODIFIED Requirements\n\n'+base+'\n');
      else write(path,'## Requirements\n\n'+base.replace('30','90')+'\n');
    }
    return {};
  }});
  const ids=['A','B'];
  for(const id of ids) {
    await execute(api,{...create,id,requirements:id==='A'?[{...delta,base,proposed:base.replace('30','60')}]:[]});
    await execute(api,{action:'cancel',id,reason:'x'});
  }
  const action={action:'archive',ids}, {operationId,digest}=ready(await api.preview(action));
  const run=()=>api.apply({...action,operationId,digest});
  const files=()=>ids.flatMap(id=>['','.archive/'].map(dir=>{
    const f=join(root,'docs/plans',dir+id+'.md');
    return existsSync(f)?readFileSync(f,'utf8'):null;
  }));
  const original=files();
  if(resume) await interrupted(root,1,run);
  const before=files();
  const view=resume&&ready(await api.recover({operationId,mode}));
  armed=mode!=='unchanged';
  const result=await (resume?api.recover({operationId,mode,digest:view.digest}):run());
  if(mode==='unchanged'||name==='Widget'&&mode!=='rollback') {
    ready(result);
    assert.deepEqual(files().map(Boolean),[false,true,false,true]);
  } else if(mode==='rollback') {
    ready(result);
    assert.deepEqual(files(),original);
  } else {
    assert.equal(result.reasons[0]?.code,'ARCHIVE_CHANGED');
    assert.deepEqual(files(),before);
    if(!resume) assert.equal((await api.recover({operationId})).reasons[0]?.code,'OPERATION_NOT_FOUND');
  }
  if(name) assert.ok(readFileSync(join(root,other,'spec.md'),'utf8').includes('Requirement: '+name));
  else if(armed) assert.match(readFileSync(join(root,mode==='patch'?patch:path,'spec.md'),'utf8'),mode==='patch'?/30/:/90/);
}

for(const include of [false,true]) test('ARCH-9. Кандидат verifying с явной декларацией '+include,async t=>{
  const {installLegacy}=await import('../helpers/legacy-setup.mjs');
  const {root}=fixture(t);
  execFileSync('git',['init','-q','-b','main',root]);
  installLegacy(root,{schema:'lightweight',provider:'local'});
  const id='PLAN-20261216-TEST',path=join(root,'docs/plans/verifying/2026-12-16-test.md');
  const sections=['goal','scope','| ST-01 | test | Нет | 1 | 0 | 1 | - | Pending |','| CHECK-01 | test | Pending |'];
  const original=readFileSync(join(root,'docs/plans/active/_feature-template.md'),'utf8').replace('{{ID}}',id)
    .replace('** active','** verifying').replace('schemaVersion: 2','schemaVersion: 2\nstrategy: {delivery: commit, target: main}')
    .replace(/^## .*$/gm,h=>h+'\n\n'+sections.shift());
  writeFileSync(path,original);
  const template='templates/intro.md',key='.planstage/'+template,body='Тема {{goal}}';
  mkdirSync(join(root,'.planstage/templates'),{recursive:true});
  writeFileSync(join(root,key),body);
  writeFileSync(join(root,'.planstage/core.yaml'),JSON.stringify({version:3,project:'demo',
    ...(include&&{declarations:{templates:[template]}})}));
  const app=createPlanStageCore({root,migration:{exclusive:true}});
  ready(await app.tools({tool:'extensions',mode:'validate'}));
  ready(await app.migration.inspect());
  const {inventory,digest}=ready(await app.migration.preview());
  assert.deepEqual(inventory.admissions.checks.map(({action,before,after})=>[action,before,after]),
    [['status','READY','READY'],['begin','BLOCKED','BLOCKED']]);
  assert.equal(inventory.files.some(f=>f.path===key),include);
  const request={operationId:'migrate',digest};
  writeFileSync(join(root,key),body+'\n');
  if(include) {
    assert.equal((await app.migration.apply(request)).reasons[0]?.code,'STALE_PREVIEW');
    assert.equal(existsSync(join(root,'docs/plans',id+'.md')),false);
    writeFileSync(join(root,key),body);
  }
  ready(await app.migration.apply(request));
  assert.equal(readFileSync(path,'utf8'),original);
  assert.notEqual((await app.preview({action:'begin',id,unit:'ST-01'})).status,'READY');
});
