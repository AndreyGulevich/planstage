import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,renameSync,writeFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPlanStageCore,corePlanning} from '../../dist/index.js';

function temp(t) {
  const root=mkdtempSync(join(tmpdir(),'planstage-authoring-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const ready=value=>{assert.equal(value.status,'READY',JSON.stringify(value));return value;};
const propose={id:'A',action:'propose',title:'Timer',units:[{id:'T',title:'Wait',criterion:'Done'}]};
async function execute(api,change) {
  const input={id:'A',...change};
  const {digest,operationId}=ready(await api.preview(input));
  return ready(await api.apply({...input,digest,operationId}));
}

test('explore находит действующее правило до инициализации и решения после неё',async t=>{
  const root=temp(t);
  const api=createPlanStageCore({root,sources:{catalog:{type:'native',path:'rules.yaml'}}});
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[{id:'session',area:'api',text:'Wait 30',
    scenarios:[{id:'open',when:'Open',then:'OK'}]}]}));
  const query={action:'explore',query:'Wait'};
  const initial=ready(await api.read(query));
  assert.equal(initial.rules[0].id,'session');
  assert.equal(initial.rules[0].source,'catalog');
  assert.deepEqual(readdirSync(root),['rules.yaml']);
  await execute(api,{...propose,documents:{decisions:'Wait up to 60',options:'Wait locally',questions:'Wait for what?'}});
  const result=ready(await api.read(query));
  assert.equal(result.decisions[0].text,'Wait up to 60');
  assert.equal(result.alternatives[0].text,'Wait locally');
  assert.equal(result.questions[0].text,'Wait for what?');
});

test('continue возвращает только доступные незавершённые узлы с шаблоном и проверкой результата',async t=>{
  const api=createPlanStageCore({root:temp(t),policy:{templates:{design:'Решение для {{goal}}'}}});
  await execute(api,{...propose,workflow:'spec-driven',documents:{proposal:'Why',requirements:'Must wait'}});
  const result=ready(await api.read({action:'continue',id:'A'}));
  assert.deepEqual(result.nextNodes.map(node=>node.id),['design']);
  assert.equal(result.nextNodes[0].template,'Решение для Timer');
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

test('revise показывает последствия для документов, зависимостей, проверок и прежних решений',async t=>{
  const api=createPlanStageCore({root:temp(t)});
  const units=[...propose.units,{id:'B',title:'Second',dependsOn:['T']}];
  await execute(api,{...propose,units,documents:{design:'Old'},checks:[{id:'C',unit:'B',type:'manual',required:false}]});
  const {impact}=ready(await api.preview({action:'revise',id:'A',reason:'Change',
    change:{goal:'Other',documents:{design:'New'},units:[{id:'T',title:'First'},units[1]]}}));
  assert.deepEqual(impact.documents,['design']);
  assert.ok(impact.dependencies.includes('B'));
  assert.ok(impact.checks.includes('C'));
  assert.ok(Array.isArray(impact.decisions));
  assert.deepEqual(impact.suggestion,{action:'follow-up',previous:'A'});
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

test('workspace через tools возобновляет частичное обновление и проверяет доступ повторно',async t=>{
  const bindings=projects.map(p=>({project:p.id,root:temp(t),source:p.id,copy:'work'}));
  const heads={product:'old',backend:'old'},effects=[],ledger=new Map();
  let outage=true,allow=true;
  const clients=Object.fromEntries(projects.map(({id})=>[id,{
    observe:()=>({revision:heads[id],target:'main',next:'new',source:id,clean:true,fastForward:true}),
    lookup:({operationId})=>ledger.get(operationId)??{status:'absent'},
    update:({operationId,revision})=>{
      if(id==='backend'&&outage) throw Error('offline');
      heads[id]=revision;
      effects.push(id);
      const result={status:'applied',operationId,revision};
      ledger.set(operationId,result);
      return result;
    }
  }]));
  const root=temp(t);
  let mode='manual';
  const api=createPlanStageCore({root,workspaceClients:clients,workspace:()=>({mode,bindings,
    projects:projects.map(p=>({...p,source:p.id,copy:'work',target:'main'}))}),
    observe:()=>({permissions:{read:true,updateWorkspace:allow}})});
  const steps=projects.map(p=>({id:'pull',project:p.id,target:'main',expected:'old',revision:'new'}));
  const input={tool:'workspace',mode:'preview',steps};
  for(mode of ['manual','observe']) {
    ready(await api.tools({tool:'workspace',mode:'inspect'}));
    assert.notEqual((await api.tools(input)).status,'READY');
  }
  mode='managed';
  const {operationId,digest}=ready(await api.tools(input));
  const request={...input,mode:'apply',operationId,digest};
  allow=false;
  assert.notEqual((await api.tools(request)).status,'READY');
  assert.deepEqual(effects,[]);
  allow=true;
  assert.equal((await api.tools(request)).status,'UNKNOWN');
  assert.deepEqual(effects,['product']);
  outage=false;
  ready(await api.tools({...request,mode:'recover'}));
  ready(await api.tools(request));
  assert.deepEqual(effects,['product','backend']);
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

test('приложение учитывает состав своего плана для цикла и скрывает сведения при отказе источника',async t=>{
  let denied=false;
  const api=createPlanStageCore({root:temp(t),project:'product',workspace:()=>denied?
    {status:'UNKNOWN',reasons:[{code:'OFFLINE',message:'private'}],project:'private'}:
    {projects,links:[waits(task,ref('product','A'))]}});
  await execute(api,{...propose,action:'create'});
  const request={id:'A',action:'begin',unit:'T'};
  assert.ok((await api.preview(request)).reasons.some(r=>r.code==='WORKSPACE_CYCLE'));
  denied=true;
  const result=await api.preview(request);
  assert.equal(result.status,'UNKNOWN');
  assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('подмена подтверждённой политики обновления не меняет проект без нового просмотра',async t=>{
  const root=temp(t),binding={project:'product',root:temp(t),source:'local',copy:'work'};
  let changed=false,calls=0;
  const api=createPlanStageCore({root,workspace:()=>({mode:'managed',policy:{allowedTargets:changed?['main']:['main','release']},
    projects:[{id:'product',source:'local',copy:'work'}],bindings:[binding]}),workspaceClients:{product:{
    observe:()=>({revision:calls?'new':'old',target:'main',source:'local',next:'new',fastForward:true,clean:true}),
    lookup:()=>({status:'absent'}),update:({operationId,revision})=>{calls++;return {operationId,revision,status:'applied'};}}}});
  const steps=[{id:'pull',project:'product',target:'main',expected:'old',revision:'new'}];
  const {operationId,digest}=ready(await api.tools({tool:'workspace',mode:'preview',steps}));
  changed=true;
  assert.notEqual((await api.tools({tool:'workspace',mode:'apply',steps,operationId,digest})).status,'READY');
  assert.equal(calls,0);
});

test('C02. Одобрение дизайна учитывает задачи и сохраняется при смене флажка',async t=>{
  const approvals={};
  const policy={workflows:{custom:{nodes:[{id:'approval',role:'design',inputs:['tasks'],approval:true}]}}};
  const api=createPlanStageCore({root:temp(t),policy,observe:()=>({planning:{approvals}})});
  const units=[{id:'T',title:'Wait',criterion:'30',paths:['a','b']}];
  await execute(api,{...propose,workflow:'custom',documents:{design:'Timer'},units});
  const node=async()=>ready(await api.read({id:'A',action:'status'})).planning.nodes[0];
  const before=await node();
  approvals.approval={revision:before.revision,approved:true};
  await execute(api,{action:'activate'});
  await execute(api,{action:'finish',unit:'T'});
  assert.equal((await node()).revision,before.revision);
  await execute(api,{action:'revise',reason:'Change limit',change:{units:[{...units[0],criterion:'90'}]}});
  const after=await node();
  assert.notEqual(after.revision,before.revision);
  assert.equal(after.approved,false);
  const begin={id:'A',action:'begin',unit:'T'};
  assert.equal((await api.preview(begin)).status,'BLOCKED');
  approvals.approval={revision:after.revision,approved:true};
  ready(await api.preview(begin));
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

test('перед созданием и предложением видны доступные совпадения, независимый план разрешён',async t=>{
  const root=temp(t);
  let privateId,denySearch=false;
  const api=createPlanStageCore({root,observe:({action,plan})=>({permissions:{
    read:(!privateId||plan.id!==privateId)&&!(denySearch&&action==='explore')}})});
  const candidate={...propose,id:'Q',action:'create',goal:'Wait for session'};
  await execute(api,{...candidate,id:'P',title:'Previously',documents:{decisions:'Wait for session up to 60'}});
  await execute(api,{id:'P',action:'finish',unit:'T'});
  await execute(api,{id:'P',action:'complete'});
  await execute(api,{...candidate,id:'PRIVATE',title:'Secret',layout:'directory'});
  privateId='PRIVATE';
  assert.deepEqual(ready(await api.read({action:'explore',query:candidate.goal})).plans.map(p=>p.id),['P']);
  const view=ready(await api.preview(candidate));
  assert.deepEqual(view.related?.map(p=>p.id),['P']);
  assert.equal(view.related[0].status,'completed');
  assert.equal(view.related[0].path,'docs/plans/P.md');
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|Secret/);
  const draft={...candidate,action:'propose'};
  assert.deepEqual(ready(await api.preview(draft)).related,view.related);
  denySearch=true;
  assert.deepEqual(ready(await api.preview(candidate)).related,[]);
  denySearch=false;
  const saved=ready(await api.apply({...candidate,operationId:view.operationId,digest:view.digest}));
  assert.equal(saved.plan.previous,undefined);
  assert.equal(saved.plan.goal,candidate.goal);
  privateId='P';
  const next=ready(await api.preview({...draft,id:'R'}));
  assert.deepEqual(next.related.map(p=>p.id),['PRIVATE','Q']);
  assert.equal(next.related[0].path,'docs/plans/PRIVATE/plan.md');
  assert.deepEqual(ready(await api.preview({...draft,id:'R',goal:'Another request'})).related,[]);
});

test('C20. Ручной режим не обращается к клиенту, показывает время источника и предупреждает о дубликате',async t=>{
  const root=temp(t);
  let clientCalls=0;
  const observedAt='2026-12-12T10:20:30Z';
  const snapshot={mode:'manual',projects:[{id:'product',source:'local',observation:{observedAt,source:'local'}},projects[1]],
    bindings:[{project:'product',root,source:'local'}],links:[{from:task,to:peer,type:'duplicates'}]};
  const api=createPlanStageCore({root,workspace:()=>snapshot,workspaceClients:{product:{observe(){clientCalls++;}}}});
  const view=ready(await api.tools({tool:'workspace',mode:'inspect'}));
  assert.equal(clientCalls,0);
  assert.deepEqual(view.projects[0].freshness,{source:'local',observedAt,known:true});
  assert.deepEqual(view.projects[1].freshness,{source:null,observedAt:null,known:false});
  assert.deepEqual(view.warnings.map(r=>r.code),['WORKSPACE_DUPLICATE']);
  assert.deepEqual(readdirSync(root),[]);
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

test('C20. observe сверяет право после ожидания до следующего клиента и выдачи данных',async t=>{
  const root=temp(t),calls=[];
  let revoked=false;
  const snapshot=()=>({projects:projects.map(({id})=>({id,source:id,target:'main'})),
    access:{backend:!revoked},bindings:projects.map(({id})=>({project:id,root,source:id}))});
  const clients=Object.fromEntries(projects.map(({id})=>[id,{observe:async()=>{
    calls.push(id);
    revoked=true;
    return {source:id,target:'main',revision:'a',next:'b'};
  },update:()=>calls.push('write')}]));
  const api=createPlanStageCore({root,workspace:snapshot,workspaceClients:clients});
  const view=await api.tools({tool:'workspace',mode:'inspect'});
  assert.deepEqual(calls,['product']);
  assert.doesNotMatch(JSON.stringify(view),/backend/);
  assert.deepEqual(readdirSync(root),[]);
});

test('C20. CLI с подключённым источником показывает тот же обзор, что и API',async t=>{
  const {spawnSync}=await import('node:child_process');
  const root=temp(t);
  const component={project:'product',plan:'A',kind:'contract',id:'api',inputs:[],target:'main',contract:'v1'};
  const snapshot={projects,scenarios:[{id:'CHECK',participants:[{...component,condition:'published'}]}]};
  const api=createPlanStageCore({root,workspace:()=>snapshot});
  const cli=new URL('../../dist/cli/core.mjs',import.meta.url);
  for(const [expected,evidence] of [[2,[]],[0,[{...component,revision:'r',generation:1,published:true,verified:true,
    compatible:true,source:'ci',proof:'job'}]]]) {
    snapshot.evidence=evidence;
    const run=spawnSync(process.execPath,['--input-type=module','-e',
      'import {runCore} from '+JSON.stringify(cli.href)+'; await runCore(process.cwd(),["workspace","inspect"],true,{workspace:()=>('+
      JSON.stringify(snapshot)+')});'],{cwd:root,input:'{}',encoding:'utf8'});
    assert.equal(run.status,expected,run.stderr);
    const view=await api.tools({tool:'workspace',mode:'inspect'});
    assert.equal(view.scenarios[0].status,expected?'UNKNOWN':'READY');
    assert.deepEqual(JSON.parse(run.stdout),view);
  }
  assert.deepEqual(readdirSync(root),[]);
});

test('C20. Смена настроек проекта во время чтения закрывает просмотр',async t=>{
  const root=temp(t);
  const api=createPlanStageCore({root,workspace:()=>{
    mkdirSync(join(root,'.planstage'),{recursive:true});
    writeFileSync(join(root,'.planstage/core.yaml'),'version: 3\nproject: changed\n');
    return {projects:[{id:'secret'}]};
  }});
  const view=await api.tools({tool:'workspace',mode:'inspect'});
  assert.notEqual(view.status,'READY');
  assert.doesNotMatch(JSON.stringify(view),/secret/);
});

test('C20. observe использует время от клиента, смена времени чтения не меняет снимок',async t=>{
  const root=temp(t),observedAt='2026-12-10T00:00:00Z';
  let reads=0;
  const calls=[];
  const api=createPlanStageCore({root,workspace:()=>({now:new Date(++reads*1000).toISOString(),
    projects:[{id:'sdk',source:'git',target:'main'}],bindings:[{project:'sdk',root,source:'git'}]}),
    workspaceClients:{sdk:{
      observe:()=>{calls.push('observe');return {source:'git',target:'main',observedAt,revision:'r1',next:'r2',fastForward:true};},
      update:()=>calls.push('write')}}});
  const result=ready(await api.tools({tool:'workspace',mode:'inspect'}));
  assert.deepEqual(result.projects[0],{id:'sdk',status:'READY',update:'behind',freshness:{source:'git',observedAt,known:true}});
  assert.deepEqual(calls,['observe']);
  assert.deepEqual(readdirSync(root),[]);
});

test('C20. Управляемый просмотр не возвращает подтверждение после отзыва доступа в observe',async t=>{
  const root=temp(t);
  let read=true;
  const api=createPlanStageCore({root,workspace:()=>({mode:'managed',projects:[{id:'secret',source:'git',access:{read}}],
    bindings:[{project:'secret',source:'git',root}]}),workspaceClients:{secret:{
      observe:()=>{read=false;return {target:'main',source:'git',revision:'a',next:'b',clean:true,fastForward:true};},
      lookup:()=>({status:'absent'}),update:()=>assert.fail()}}});
  const result=await api.tools({tool:'workspace',mode:'preview',steps:[{id:'pull',project:'secret',target:'main',expected:'a',revision:'b'}]});
  assert.notEqual(result.status,'READY');
  assert.equal(result.digest,undefined);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});

function observeCopies(t,{snapshot=()=>{},inspect=()=>{},...options}) {
  const calls=[];
  const bindings=projects.map(({id})=>({project:id,root:temp(t),source:id}));
  const state={projects:projects.map(({id})=>({id,source:id,target:'main'})),bindings};
  const workspaceClients=Object.fromEntries(projects.map(({id})=>[id,{observe:async()=>{
    calls.push(id);
    inspect(id,bindings);
    return {source:id,target:'main',revision:'a',next:'a'};
  },update:()=>calls.push('write')}]));
  const api=createPlanStageCore({root:temp(t),workspaceClients,...options,workspace:async()=>{
    snapshot(calls.at(-1));
    return state;
  }});
  return {calls,state,read:()=>api.tools({tool:'workspace',mode:'inspect'})};
}

for(const after of ['product','backend']) for(const revoke of ['read','identity'])
  test('C20 R1.1. Отзыв '+revoke+' при сверке снимка после '+after,async t=>{
    let revoked=false;
    const {calls,read}=observeCopies(t,{
      snapshot:last=>{if(last===after) revoked=true;},
      identify:()=>({id:revoked&&revoke==='identity'?'bob':'alice'}),
      observe:()=>({permissions:{read:!(revoked&&revoke==='read')}})
    });
    const view=await read();
    assert.deepEqual(calls,after==='product'?['product']:['product','backend']);
    assert.equal(view.status,'BLOCKED');
    assert.doesNotMatch(JSON.stringify(view),/backend|product/);
  });

for(const [during,replace] of [['backend',0],['product',1],['snapshot',0],[null,null]])
  test('C20 R1.2. Согласованность привязок при наблюдении '+(during??'без подмены'),async t=>{
    const change=()=>{
      const root=state.bindings[replace].root;
      renameSync(root,join(temp(t),'old'));
      mkdirSync(root);
    };
    const {calls,read,state}=observeCopies(t,{
      inspect:id=>{if(id===during) change();},
      snapshot:last=>{if(during==='snapshot'&&last==='backend') change();}
    });
    const before=ready(corePlanning.evaluateWorkspace(state));
    const view=await read();
    assert.deepEqual(calls,during==='product'?['product']:['product','backend']);
    if(during) {
      assert.equal(view.status,'UNKNOWN');
      assert.equal(view.projects,undefined);
    } else {
      assert.deepEqual(ready(view).revisions,before.revisions);
      assert.deepEqual(view.projects.map(p=>p.update),['current','current']);
      for(const binding of state.bindings) assert.deepEqual(readdirSync(binding.root),[]);
    }
  });
