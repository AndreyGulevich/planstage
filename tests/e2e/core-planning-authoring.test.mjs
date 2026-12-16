import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readdirSync,rmSync} from 'node:fs';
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
