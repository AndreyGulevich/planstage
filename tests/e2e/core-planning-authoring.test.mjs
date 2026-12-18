import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {catalog,ready,snapshot,call} from '../helpers/core-public.mjs';
import * as corePlanning from '../../dist/kernel/planning/index.mjs';

// Расчёты на прежних снимках отдельно от публичных команд.
const propose={id:'A',action:'propose',title:'Timer',units:[{id:'T',title:'Wait',criterion:'Done'}]};
test('Доказательство материала привязано к его входам',()=>{
  const custom={nodes:[{id:'note',role:'design',criterion:'reviewed',template:'proposal'}]};
  const plan={...propose,goal:'Wait',workflow:'custom',documents:{design:'Wait'}};
  const policy={workflows:{custom},templates:{proposal:'Write proposal'}};
  const view=corePlanning.planningStatus({plan,policy});
  assert.equal(view.status,'BLOCKED');
  const revision=view.nodes[0].revision;
  const facts={criteria:{reviewed:{revision,passed:true,proof:'review/1'}}};
  assert.equal(corePlanning.planningStatus({plan,policy,facts}).status,'READY');
  assert.equal(corePlanning.planningStatus({plan:{...plan,goal:'New'},policy,facts}).status,'BLOCKED');
});

const ref=(project,plan,id)=>({project,plan,id:id??plan,kind:id?'task':'plan'});
const task=ref('product','A','T'),peer=ref('backend','B','U');
const projects=[{id:'product'},{id:'backend'}];
const plans=[{project:'product',id:'A',units:[{kind:'task',id:'T'}]},{project:'backend',id:'B',units:[{kind:'task',id:'U'}]}];
const waits=(from,to)=>({from,to,type:'depends-on',condition:'closed'});
test('workspace распознаёт ожидание собственного закрытия и цикл через другой проект',()=>{
  const run=links=>corePlanning.evaluateWorkspace({projects,plans,links,subject:task});
  const local=waits(task,ref('product','A'));
  assert.ok(run([local]).reasons.some(r=>r.code==='WORKSPACE_CYCLE'&&r.path.length===3));
  assert.ok(run([waits(task,ref('backend','B')),waits(peer,ref('product','A'))]).reasons.some(r=>r.code==='WORKSPACE_CYCLE'));
  const optional=[{...plans[0],units:[{kind:'task',id:'T',required:false}]}];
  assert.ok(!corePlanning.evaluateWorkspace({projects,plans:optional,links:[local]}).reasons.some(r=>r.code==='WORKSPACE_CYCLE'));
});

test('workspace скрывает недоступные проекты, обратные связи и путь цикла',()=>{
  const privateProject={id:'backend',access:false,observation:{state:'secret'}};
  const result=corePlanning.evaluateWorkspace({projects:[projects[0],privateProject],plans,links:[
    {...waits(task,peer),note:'secret'},waits(peer,task)],subject:task});
  assert.notEqual(result.status,'READY');
  assert.doesNotMatch(JSON.stringify(result),/backend|secret/);
  assert.equal(result.total,2);
});

test('четыре схемы и пять типов сохраняют разделы при наследовании',()=>{
  const base={...propose,goal:'Wait',checks:[{id:'C',type:'manual'}]};
  for(const [schema,section] of [['lightweight',null],['standard','architecture'],['strict','evidence'],['enterprise','passport']]) {
    const status=corePlanning.planningStatus({plan:{...base,schema:'team'},policy:{schemas:{team:{extends:schema,documents:['team']}}}});
    assert.ok(status.next.includes('team'));
    if(section) assert.ok(status.next.includes(section));
  }
  for(const [type,section] of [['feature',null],['bugfix','reproduction'],['migration','rollback'],
    ['refactoring','invariants'],['research','questions']]) {
    const status=corePlanning.planningStatus({plan:{...base,type:'team'},policy:{types:{team:{extends:type,documents:['team']}}}});
    assert.ok(status.next.includes('team'));
    if(section) assert.ok(status.next.includes(section));
  }
});

test('C02. Узлы учитывают структурные входы и транзитивных предшественников',()=>{
  const plan={...propose,goal:'Wait',workflow:'custom',documents:{design:'Timer',note:'OK',checks:'See checks'},
    checks:[{id:'C',files:['b','a'],type:'unit'}],units:[{...propose.units[0],paths:['b','a']}]};
  const policy={workflows:{custom:{nodes:[{id:'check',role:'checks'},{id:'study',role:'note',dependsOn:['check']},
    {id:'approval',role:'design',inputs:['tasks'],dependsOn:['study'],approval:true}]}}};
  const revision=patch=>corePlanning.planningStatus({plan:{...plan,...patch},policy}).nodes.at(-1).revision;
  const before=revision({});
  assert.equal(revision({units:[{...plan.units[0],paths:['a','b'],blocked:true,blockReason:'pause',blockedBy:'me'}]}),before);
  assert.equal(revision({checks:[{...plan.checks[0],files:['a','b'],result:'ok',observedAt:'now'}]}),before);
  assert.notEqual(revision({checks:[{...plan.checks[0],files:['c']}]}),before);
  assert.notEqual(revision({documents:{...plan.documents,note:'Changed'}}),before);
  assert.notEqual(revision({units:[...plan.units,{id:'U',title:'Second',criterion:'done'}]}),before);
});

test('C20. Дубликат предупреждает без запрета и скрывается вместе с недоступным участником',()=>{
  const inspect=access=>corePlanning.evaluateWorkspace({projects,access,links:[{from:task,to:peer,type:'duplicates'}]});
  const visible=ready(inspect());
  assert.equal(visible.warnings?.[0].code,'WORKSPACE_DUPLICATE');
  assert.deepEqual(visible.warnings[0].from,task);
  const hidden=ready(inspect({backend:false}));
  assert.deepEqual(hidden.warnings,[]);
  assert.doesNotMatch(JSON.stringify(hidden),/backend/);
});

test('P19 C20. Поиск до подключения и после него, права на материалы и одинаковый обзор CLI и API',async t=>{
  const {root,put,id,open,pkg,request,run}=await catalog(t);
  const marker='timeout';
  put('openspec/specs/clock/spec.md','### Requirement: Timeout\nСекретные детали');
  put('openspec/changes/archive/2026-01-02-other/design.md','## Timeout\nПрежняя версия');
  const query={action:'explore',query:marker};
  const config=join(root,'.planstage/core.yaml');
  rmSync(config);
  const local=pkg.createPlanStageCore({root});
  const found=ready(await local.read(query));
  assert.deepEqual(found.items.map(row=>row.kind),['rule','change','history']);
  assert.ok(found.items.every(row=>/^[a-f0-9]{64}$/.test(row.revision)));
  assert.doesNotMatch(JSON.stringify(found),/Секретные детали|Прежняя версия/);
  put('.planstage/core.yaml',JSON.stringify({version:4,project:'store'}));
  await call(open(),request);
  assert.deepEqual(run(['core','explore'],0,JSON.stringify({query:marker})),JSON.parse(JSON.stringify(ready(await open().read(query)))));
  const hidden=ready(await open({observe:r=>({permissions:{read:!r.id||r.id===id}})}).read(query));
  assert.deepEqual(hidden.items.map(row=>row.kind),['rule','change']);
  assert.doesNotMatch(JSON.stringify(hidden),/other/);
  assert.equal(hidden.partial,false);
});

test('P02 P15. Continue показывает только доступные материалы, сохраняет готовое предложение',async t=>{
  const {id,api,root,put,path,request}=await catalog(t);
  rmSync(join(root,path),{recursive:true});
  const {stamp}=await call(api,{action:'propose',id});
  put(path+'proposal.md','## Why\nLong sessions expire.\n## What Changes\nRaise timeout.\n');
  const before=snapshot(join(root,path));
  const {preparation}=ready(await api.read({id,action:'continue'}));
  assert.deepEqual(preparation.available,['specs','design']);
  const design=preparation.nodes.find(row=>row.id==='design');
  assert.match(design.template,/Context/);
  assert.notEqual((await api.preview({action:'activate',id,expected:stamp,graph:request.graph})).status,'READY');
  assert.deepEqual(snapshot(join(root,path)),before);
  put(path+'design.md','## Context\nCatalog');
  const next=ready(await api.read({id,action:'continue'}));
  assert.deepEqual(next.preparation.available,['specs']);
  assert.deepEqual(snapshot(join(root,path)).filter(([file])=>file!=='design.md'),before);
});

test('P16 N28 C02. Изменение критерия затрагивает зависимый этап и его CHECK, изменение документа расширяет охват',async t=>{
  const {id,path,request,api,unit,root,put}=await catalog(t);
  put(path+'tasks.md','## 1. Каталог\n- [ ] 1.1 T-01 Сделать API\n- [ ] 1.2 T-02 Проверить API\n');
  request.graph.units.push({id:'T-02',kind:'stage',criterion:'Checked',dependsOn:[unit]});
  request.graph.checks=[{id:'C',unit:'T-02',type:'manual',required:false}];
  request.graph.settings={review:{mode:'impact'}};
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{action:'activate',id,expected:draft.stamp});
  const units=structuredClone(request.graph.units);
  units[0].criterion='Returns 200';
  const input={id,action:'revise',expected,graph:{units}};
  const first=ready(await api.preview(input));
  assert.deepEqual(first.scope.changed,['stage:T-01']);
  for(const name of ['stage:T-01','stage:T-02','check:C']) assert.ok(first.scope.subjects.includes(name));
  put(path+'design.md','## Context\nNew proposal');
  const current=snapshot(join(root,path));
  assert.equal((await api.apply({...input,operationId:first.operationId,digest:first.digest})).status,'BLOCKED');
  const revised=ready(await api.preview(input));
  assert.ok(revised.scope.changed.includes('file:design.md'));
  assert.ok(revised.scope.reasons.includes('IMPACT_UNKNOWN'));
  assert.notEqual(first.scope.target,revised.scope.target);
  assert.deepEqual(snapshot(join(root,path)),current);
});

for(const after of ['backend','product']) for(const revoke of ['read','identity','settings'])
  test('C20 N25. Сверка после '+after+' обнаруживает отзыв '+revoke,async t=>{
    const {open,put,options}=await catalog(t);
    for(const name of ['backend','product']) put('openspec/changes/'+name+'/design.md','## Private\nSecret');
    let revoked=false;
    const client=open({
      identify:()=>revoked&&revoke==='identity'?{...options.actor,id:'bob'}:options.actor,
      observe:({id})=>{
        if(id===after) {
          revoked=true;
          if(revoke==='settings') put('.planstage/core.yaml','version: 4\nproject: changed\n');
        }
        return {permissions:{read:!(revoked&&revoke==='read')}};
      }
    });
    const view=await client.read({action:'explore',query:'Private'});
    assert.equal(revoked,true);
    assert.equal(view.status,revoke==='identity'?'UNKNOWN':'BLOCKED');
    assert.equal(view.items,undefined);
    assert.doesNotMatch(JSON.stringify(view),/backend|product|Secret/);
  });

test('C20 R36. Устаревший workspace не запускает клиент и не выдаёт подтверждения',async t=>{
  const {root,open,pkg}=await catalog(t);
  let calls=0;
  const observe=()=>{calls++;return {};};
  const api=open({workspace:observe,workspaceClients:{product:{observe,update:observe}}});
  const before=snapshot(root);
  assert.equal(api.tools,undefined);
  for(const mode of ['manual','managed','observe']) {
    const input={action:'workspace',mode};
    for(const r of [await api.read(input),await api.preview(input),await api.apply(input)]) {
      assert.equal(r.status,'BLOCKED');
      assert.equal(r.digest,undefined);
    }
  }
  assert.equal(pkg.corePlanning.createWorkspaceUpdates,undefined);
  assert.equal(calls,0);
  assert.deepEqual(snapshot(root),before);
});
