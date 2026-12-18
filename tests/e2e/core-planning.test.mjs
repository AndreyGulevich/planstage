import test from 'node:test';
import {decisionPolicyDigest,decisionRevision} from '../../dist/kernel/decision/index.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planningStatus, createRequirements, evaluateWorkspace } from '../../dist/kernel/planning/index.mjs';

const plan = {
  version: 5, project: 'product', id: 'timeout', generation: 1, title: 'Timer', goal: 'Increase timeout',
  units: [{id: 'task', kind: 'task', title: 'Change timeout', criterion: '60s', progress: 'pending'}],
  checks: [{id:'check',type:'manual'}], documents: {}, requirements: [],
};
const rule = seconds => ({id:'timer', area:'session', text:'Wait ' + seconds,
  scenarios:[{id:'active',when:'User active',then:'Keep session'}]});
const delta = {id:'change',source:'main',area:'session',rule:'timer',operation:'MODIFIED',
  base:rule(30),proposed:rule(60),reason:'Slow devices',units:['task'],checks:['check']};

function temp(t) {
  const root = mkdtempSync(join(tmpdir(),'planstage-planning-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test('planning distinguishes missing documents from graph errors and checks all ancestors', () => {
  assert.equal(planningStatus({plan}).status,'READY');
  const spec = {...plan, workflow:'spec-driven', documents:{requirements:'Timeout',design:'Cache'}};
  const result = planningStatus({plan:spec});
  assert.equal(result.status,'BLOCKED');
  assert.equal(result.structure.status,'READY');
  assert.deepEqual(result.next,['proposal']);
  assert.equal(result.nodes.find(n => n.id==='tasks').ready,false);
  assert.deepEqual(planningStatus({plan:{...spec,documents:{proposal:'Why'}}}).next,['requirements','design']);
  const custom = nodes => planningStatus({plan:{...plan,workflow:'custom'},policy:{workflows:{custom:{nodes}}}});
  for (const nodes of [[{id:'a',dependsOn:['a']}],[{id:'a',dependsOn:['x']}],[{id:'a'},{id:'a'}]]) {
    assert.equal(custom(nodes).structure.status,'BLOCKED');
  }
});

test('unreachable synchronization is rejected while a reachable future event stays pending', () => {
  const status = (sync,policy={},patch={}) => planningStatus({plan:{...plan, requirements:[{...delta,sync,...patch}]},policy});
  for (const mode of ['manual','stage','delivery','acceptance','invalid']) {
    assert.equal(status(mode,{acceptance:{mode:'none'}}).status,'BLOCKED');
  }
  assert.equal(status('complete').status,'READY');
  assert.equal(status('delivery',{delivery:{target:'main',required:true}}).sync[0].state,'pending');
  assert.equal(status('delivery',{delivery:{target:'main',required:false}}).status,'BLOCKED');
  assert.equal(status('acceptance',{acceptance:{mode:'combined',require:['sync']}}).status,'BLOCKED');
  assert.equal(status('manual',{requirements:{manual:true}}).status,'READY');
  assert.equal(status('complete',{}, {checks:['absent']}).structure.status,'BLOCKED');
});

test('native three-way comparison detects 30 → 90 before 30 → 60', async t => {
  const root=temp(t);
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[rule(90)]}));
  const api=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}}});
  const result=await api.preview({delta});
  assert.equal(result.status,'BLOCKED');
  assert.equal(result.current.text,'Wait 90');
  assert.equal(result.base.text,'Wait 30');
  assert.equal(result.proposed.text,'Wait 60');
});

const subject={kind:'task',project:'product',plan:'timeout',id:'task'};
const contract={kind:'contract',project:'backend',plan:'service',id:'api'};
const projects=[{id:'product'},{id:'backend'}];
const link={type:'depends-on',from:subject,to:contract,condition:'published'};
const evidence={...contract, generation:1, revision:'v1', published:true, verified:true, source:'ci', proof:'build/5'};

test('a published contract in an open plan is usable without implicit closure', () => {
  const run = (facts,policy={},edge=link) => evaluateWorkspace({projects,links:[edge],subject,evidence:facts,policy});
  assert.equal(run([evidence]).status,'READY');
  assert.equal(run([]).status,'UNKNOWN');
  assert.equal(run([{...evidence,revoked:true}]).status,'BLOCKED');
  assert.equal(run([{...evidence,id:'other'}]).status,'UNKNOWN');
  assert.equal(run([{...evidence,closed:true,independent:false}],{independentClosure:true}).status,'BLOCKED');
  assert.equal(run([evidence,{...evidence,generation:2,published:false}]).basis[0].generation,1);
  assert.equal(run([evidence],{}, {...link,generation:2}).status,'UNKNOWN');
});

test('выбор редакции предшествует проверке условия и не подменяет закреплённый результат',()=>{
  const second={...evidence,revision:'v2',proof:'job2',current:true};
  const run=(facts,edge)=>evaluateWorkspace({projects,links:[{...link,...edge}],subject,evidence:facts});
  const current={current:true};
  for(const [a,b,edge,status,value] of [
    [evidence,{...second,current:undefined},current,'UNKNOWN','DEPENDENCY_AMBIGUOUS'],
    [evidence,{...second,current:undefined},{},'UNKNOWN','DEPENDENCY_AMBIGUOUS'],
    [evidence,second,current,'READY','v2'],
    [evidence,{...second,revoked:true},{revision:'v1'},'READY','v1'],
    [evidence,second,{...current,revision:'v1'},'BLOCKED','DEPENDENCY_MISMATCH'],
    [evidence,{...second,published:false},current,'BLOCKED','DEPENDENCY_UNVERIFIED'],
    [evidence,{...second,available:false},current,'UNKNOWN','DEPENDENCY_UNKNOWN'],
    [evidence,{...second,integrity:false},current,'BLOCKED','DEPENDENCY_REVOKED'],
    [evidence,{...second,generation:2,revoked:true},current,'BLOCKED','DEPENDENCY_REVOKED'],
    [{...evidence,current:true},second,current,'BLOCKED','DEPENDENCY_CONFLICT'],
    [second,{...second,current:false},current,'BLOCKED','DEPENDENCY_CONFLICT'],
    [second,{...second,observedAt:'2026-12-01T10:00:00Z'},current,'READY','v2'],
    [second,{...second,revoked:true},current,'BLOCKED','DEPENDENCY_REVOKED'],
    [second,{...second,stale:true},current,'UNKNOWN','DEPENDENCY_UNKNOWN'],
    [second,{...second,verified:false},current,'BLOCKED','DEPENDENCY_UNVERIFIED'],
    [second,{...second,proof:'job3'},current,'BLOCKED','DEPENDENCY_CONFLICT']
  ]) {
    const result=run([a,b],edge);
    assert.deepEqual(run([b,a],edge),result);
    assert.equal(result.status,status,JSON.stringify({a,b,edge}));
    if(status==='READY') assert.equal(result.basis[0].revision,value);
    else {
      assert.equal(result.reasons[0].code,value);
      assert.deepEqual(result.basis,[]);
    }
  }
});

test('недоступность не снимает запрет и сохраняется в причинах выбранной редакции',()=>{
  const active={...evidence,current:true},offline={...active,available:false};
  const run=facts=>evaluateWorkspace({projects,links:[{...link,current:true}],subject,evidence:facts});
  for(const [patch,code] of [[{verified:false},'DEPENDENCY_UNVERIFIED'],[{revoked:true},'DEPENDENCY_REVOKED']]) {
    const invalid={...active,...patch};
    assert.equal(run([invalid]).status,'BLOCKED');
    const result=run([invalid,offline]);
    assert.deepEqual(run([offline,invalid]),result);
    assert.equal(result.status,'BLOCKED');
    assert.deepEqual(result.reasons.map(r=>[r.code,r.unknown]),[[code,false],['DEPENDENCY_UNKNOWN',true]]);
    assert.deepEqual(result.basis,[]);
  }
});

test('a registered root cannot be silently replaced', t => {
  const root=temp(t), local=join(root,'local'), other=join(root,'other');
  mkdirSync(local);
  const bindings=[{project:'product',root:local,copy:'work'}];
  const input={projects:[{id:'product',copy:'work'}],bindings};
  const first=evaluateWorkspace(input);
  assert.equal(first.status,'READY');
  renameSync(local,other);
  symlinkSync(other,local);
  assert.equal(evaluateWorkspace({...input,expected:first.revisions}).status,'BLOCKED');
});

test('inheritance, conditional skips and approvals bind the substantive inputs',()=>{
  const workflow='superpowers';
  const documents={research:'why',options:'a b',design:'chosen',implementation:'steps'};
  const result=planningStatus({plan:{...plan,workflow,documents}});
  assert.deepEqual(result.next,['design']);
  const revision=result.nodes.find(n=>n.id==='design').revision;
  const facts={approvals:{design:{revision,approved:true}}};
  assert.equal(planningStatus({plan:{...plan,workflow,documents},facts}).status,'READY');
  assert.equal(planningStatus({plan:{...plan,workflow,documents:{...documents,options:'else'}},facts}).status,'BLOCKED');
  const custom={...plan,schema:'team',workflow:'internal',documents:{note:{sections:{proof:'observed'}}}};
  const policy={schemas:{team:{extends:'lightweight',documents:[{id:'note',sections:['proof']}]}},
    workflows:{internal:{nodes:[{id:'study',skipIf:'alreadyKnown'},{id:'tasks',dependsOn:['study']}]}}};
  const study=planningStatus({plan:custom,policy}).nodes[0];
  const skip={conditions:{alreadyKnown:true},skips:{study:{reason:'Prior work',revision:study.revision}}};
  assert.equal(planningStatus({plan:custom,policy,facts:skip}).status,'READY');
  assert.equal(planningStatus({plan:{...custom,documents:{}},policy,facts:skip}).status,'BLOCKED');
});

test('workspace detects cycles, conflicts, incompatible versions and revoked historical evidence',()=>{
  const parent={project:'product',plan:'timeout',kind:'plan',id:'timeout'};
  const run=(links,options={})=>evaluateWorkspace({projects,links,evidence:[evidence],...options});
  const cycle=run([link,{...link,from:contract,to:subject,condition:'accepted'}]);
  assert.equal(cycle.status,'BLOCKED');
  assert.equal(cycle.reasons.find(r=>r.code==='WORKSPACE_CYCLE').path.length,3);
  assert.equal(run([{...link,type:'conflicts-with'}]).status,'BLOCKED');
  assert.equal(run([{...link,revision:'v0'}]).status,'BLOCKED');
  assert.equal(run([link],{subject:parent,evidence:[]}).status,'READY');
  assert.equal(run([link],{evidence:[evidence,{...evidence,revoked:true}]}).status,'BLOCKED');
  assert.equal(run([link],{policy:{independentClosure:true},evidence:[
    {...evidence,closed:true,independent:true,closureVerified:true,receipt:'accepted-1'}]}).status,'BLOCKED');
});

test('native application checks bytes, preserves neighbours and binds retry to actor', async t=>{
  const root=temp(t), path=join(root,'rules.yaml');
  const other={...rule(5),id:'lock'};
  const write=seconds=>writeFileSync(path,'# Manual text\n'+JSON.stringify({rules:[rule(30),{...other,text:'Wait '+seconds}]}));
  write(5);
  const api=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}},authorize:()=>true});
  const input={delta,operationId:'op-1',actor:'alice'};
  const before=await api.preview(input);
  write(10);
  assert.equal((await api.apply({...input,digest:before.digest})).status,'BLOCKED');
  const fresh=await api.preview(input);
  const params={...input,digest:fresh.digest};
  const result=await api.apply(params);
  assert.equal(result.status,'READY',JSON.stringify(result));
  assert.equal(result.synchronized,true);
  assert.match(readFileSync(path,'utf8'),/# Manual text/);
  assert.match(readFileSync(path,'utf8'),/Wait 10/);
  assert.equal((await api.read(delta)).current.text,'Wait 60');
  assert.equal((await api.apply(params)).status,'READY');
  assert.equal((await api.apply({...params,actor:'bob'})).status,'BLOCKED');
  assert.equal((await api.preview(input)).synchronized,true);
});

test('markdown edit pinpoints the section, rejects ambiguous headings and keeps CRLF',async t=>{
  const root=temp(t),path=join(root,'rules.md');
  const source={type:'markdown',path:'rules.md',anchors:{timer:'Timeout'}};
  const api=createRequirements({root,sources:{main:source},authorize:()=>true});
  const input={delta:{...delta,base:'Wait 30',proposed:'Wait 60'},actor:'alice',operationId:'markdown'};
  const original='\uFEFF# Rules\r\n## Timeout\r\nWait 30\r\n\r\n## Untouched\r\nManual\r\n';
  writeFileSync(path,original+'## Timeout\r\nOther');
  assert.equal((await api.preview(input)).status,'BLOCKED');
  writeFileSync(path,original);
  const {digest}=await api.preview(input);
  assert.equal((await api.apply({...input,digest})).status,'READY');
  assert.equal(readFileSync(path,'utf8'),original.replace('30','60'));
});

test('external conditional update recovers lost reply, rechecks permission and does not repeat effect',async t=>{
  const root=temp(t);
  let current=rule(30), version=1, authorized=true;
  const ledger=new Map();
  const client={
    read:()=>({current,version}),
    apply:({expectedVersion,operationId,delta})=>{
      assert.equal(expectedVersion,version);
      version++;
      current=delta.proposed;
      ledger.set(operationId,{status:'applied'});
      throw Error('lost');
    },
    lookup:({operationId})=>ledger.get(operationId)
  };
  const options={root,sources:{main:{type:'external',write:true}},clients:{main:client},authorize:()=>authorized};
  const api=createRequirements(options);
  const input={delta,operationId:'op',actor:'alice'};
  const {digest}=await api.preview(input);
  assert.equal((await api.apply({...input,digest})).status,'UNKNOWN');
  authorized=false;
  assert.equal((await api.apply({...input,digest})).status,'BLOCKED');
  authorized=true;
  const result=await createRequirements(options).apply({...input,digest});
  assert.equal(result.synchronized,true);
  assert.equal(version,2);
});

test('native rule identity survives rename, move and consumer reference rewrite',async t=>{
  const root=temp(t);
  const api=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}},authorize:()=>true});
  async function apply(operation,base,proposed,extra={}) {
    const input={actor:'alice',operationId:operation,delta:{...delta,operation,base,proposed,...extra},
      facts:{checks:{status:'READY',passed:['check']}}};
    const view=await api.preview(input);
    assert.equal(view.status,'READY',JSON.stringify(view));
    assert.equal((await api.apply({...input,digest:view.digest})).synchronized,true);
  }
  await apply('ADDED',null,rule(30));
  const named={...rule(30),name:'timer v2'};
  await apply('RENAMED',rule(30),named,{toName:'timer v2'});
  const consumer={...rule(20),id:'consumer',refs:[{area:'session',id:'timer'}]};
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[named,consumer]}));
  const moved={...named,area:'device'};
  await apply('MOVED',named,moved,{toArea:'device'});
  assert.equal((await api.read({...delta,rule:'consumer'})).current.refs[0].area,'device');
  const removal={...delta,area:'device',operation:'REMOVED',base:moved,proposed:null,transition:'No clients',absenceCheck:'check'};
  assert.equal((await api.preview({delta:removal})).status,'BLOCKED');
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[moved]}));
  assert.deepEqual((await api.search({source:'main',query:'timer'})).matches.map(m=>m.id),['timer']);
  await apply('REMOVED',moved,null,removal);
  assert.equal((await api.read(removal)).current,null);
});

test('a sync event for another revision never authorizes a plan delta',async t=>{
  const root=temp(t);
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[rule(30)]}));
  const api=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}},authorize:()=>true});
  const input={actor:'alice',operationId:'event',plan:{...plan,requirements:[delta]},delta};
  const {revision}=planningStatus(input).sync[0];
  const {digest}=await api.preview(input);
  const event={mode:'complete',confirmed:true,revision:'old',subject:'plan',generation:1,proof:'intent'};
  assert.equal((await api.apply({...input,digest,facts:{events:{change:event}}})).status,'BLOCKED');
  event.revision=revision;
  assert.equal((await api.apply({...input,digest,facts:{events:{change:event}}})).synchronized,true);
});

test('public view of implemented scenarios is unknown without current observations',async t=>{
  const root=temp(t);
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[rule(30)]}));
  const api=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml',write:false}},authorize:()=>true});
  const input={actor:'alice',operationId:'readonly',delta};
  const view=await api.preview(input);
  assert.equal(view.implementation.status,'UNKNOWN');
  assert.equal(view.capability.write,false);
  assert.equal((await api.apply({...input,digest:view.digest})).status,'BLOCKED');
  assert.equal((await api.reconcile(input)).synchronized,false);
  assert.match(view.patches[0].after,/Wait 60/);
  const observed=await api.preview({delta,facts:{implementations:{change:{revision:view.revision,
    scenarios:[{id:'active',verified:true,proof:'build/5'}]}}}});
  assert.equal(observed.implementation.status,'READY');
});

test('invalid protected source paths, missing scenarios and cyclic synchronization are rejected',async t=>{
  const root=temp(t);
  const api=createRequirements({root,sources:{main:{type:'native',path:'../rules.yaml'}}});
  assert.equal((await api.preview({delta})).status,'BLOCKED');
  writeFileSync(join(root,'rules.yaml'),JSON.stringify({rules:[rule(30)]}));
  const local=createRequirements({root,sources:{main:{type:'native',path:'rules.yaml'}}});
  const changed={...delta,proposed:{...rule(60),scenarios:[{id:'idle',when:'Idle',then:'Log out'}]}};
  assert.equal((await local.preview({delta:changed})).status,'BLOCKED');
  const cyclic=planningStatus({plan:{...plan,requirements:[delta]},policy:{requirements:{
    events:{complete:{require:['acceptance']},acceptance:{require:['sync']}}}}});
  assert.equal(cyclic.status,'BLOCKED');
});

test('workspace blocks duplicate roots and unavailable sources only where required',t=>{
  const root=temp(t);
  const backend={id:'backend',source:'gitlab/backend',copy:'one'};
  const binding={project:'backend',root,copy:'one',source:'github/backend'};
  const input={projects:[projects[0],backend],links:[link],bindings:[binding],evidence:[evidence]};
  assert.equal(evaluateWorkspace(input).status,'BLOCKED');
  assert.equal(evaluateWorkspace({...input,subject:{...subject,id:'separate'}}).status,'READY');
  binding.source=backend.source;
  assert.equal(evaluateWorkspace({...input,bindings:[binding,binding]}).status,'BLOCKED');
  assert.equal(evaluateWorkspace({...input,bindings:[]}).status,'UNKNOWN');
  assert.equal(evaluateWorkspace({...input,policy:{allowedSources:['gitlab']}}).status,'BLOCKED');
});

test('managed workspace update blocks unsafe branches and resumes only unconfirmed steps',async t=>{
  const {createWorkspaceUpdates}=await import('../../dist/kernel/planning/index.mjs');
  const root=temp(t);
  const bindings=projects.map(p=>({project:p.id,root:temp(t),source:p.id,copy:'work'}));
  const counts={},ledger=new Map(),heads={product:'old',backend:'old'};
  let dirty=true,unavailable=true;
  const clients=Object.fromEntries(projects.map(({id})=>[id,{
    observe:()=>({revision:heads[id],target:'main',next:'new',source:id,clean:!dirty,fastForward:true}),
    lookup:({operationId})=>ledger.get(operationId)??{status:'absent'},
    update:({operationId,expected,revision})=>{
      if(id==='backend'&&unavailable) throw Error('unavailable');
      assert.equal(heads[id],expected);
      heads[id]=revision;
      counts[id]=(counts[id]??0)+1;
      const outcome={status:'applied',revision,operationId};
      ledger.set(operationId,outcome);
      return outcome;
    }
  }]));
  const api=createWorkspaceUpdates({root,project:'workspace',bindings,clients,authorize:()=>true});
  const input={operationId:'update',actor:'alice',projects:projects.map(p=>({...p,source:p.id})),
    steps:projects.map(p=>({id:'pull',project:p.id,target:'main',expected:'old',revision:'new'}))};
  assert.equal((await api.preview(input)).status,'BLOCKED');
  dirty=false;
  const preview=await api.preview(input);
  assert.equal(preview.status,'READY');
  assert.equal(preview.steps.length,2);
  assert.notEqual(preview.steps[0].operationId,preview.steps[1].operationId);
  assert.deepEqual(counts,{});
  const request={...input,digest:preview.digest};
  const partial=await api.apply(request);
  assert.equal(partial.status,'UNKNOWN');
  assert.deepEqual(counts,{product:1});
  assert.equal((await api.apply({...request,actor:'bob'})).status,'BLOCKED');
  unavailable=false;
  const resumed=await api.apply(request);
  assert.equal(resumed.status,'READY',JSON.stringify(resumed));
  assert.deepEqual(counts,{product:1,backend:1});
  assert.equal((await api.apply(request)).status,'READY');
  assert.deepEqual(counts,{product:1,backend:1});
});

test('closure proof must match its project, plan, generation, checksum and actual receipt',()=>{
  const producer={...plan,project:'backend',id:'service'};
  const receipt={version:1,project:'backend',plan:'service',generation:1,revision:decisionRevision(producer),
    policyDigest:decisionPolicyDigest({}),preview:'a'.repeat(64),strategy:'plan',
    files:[{path:'report',before:null,after:'b'.repeat(64)}],from:'before',to:'after',decision:'accepted'};
  const checksum=decisionPolicyDigest(receipt);
  const proof={checksum,id:'reviewer',authorized:true,independent:true,revoked:false,reproduced:true};
  const closure={plan:producer,receipt,checksum,proof};
  const run=patch=>evaluateWorkspace({projects,links:[link],policy:{acceptance:{independentClosure:true}},
    evidence:[{...evidence,closed:true,closure:{...closure,...patch}}]});
  assert.equal(run({}).status,'READY');
  assert.equal(run({proof:undefined}).status,'UNKNOWN');
  assert.equal(run({proof:null}).status,'BLOCKED');
  assert.equal(run({proof:{...proof,revoked:true}}).status,'BLOCKED');
  assert.equal(run({proof:{...proof,files:[{...receipt.files[0],after:'c'.repeat(64)}]}}).status,'BLOCKED');
  assert.equal(run({proof:{...proof,preview:'c'.repeat(64)}}).status,'BLOCKED');
  assert.equal(run({receipt:{...receipt,generation:2}}).status,'BLOCKED');
  assert.equal(run({plan:{...producer,id:'other'}}).status,'BLOCKED');
  const to={...contract,kind:'plan',id:producer.id};
  const closed=revision=>evaluateWorkspace({projects,links:[{...link,to,condition:'closed'}],
    policy:{independentClosure:true},evidence:[{...evidence,...to,revision,closed:true,closure}]});
  assert.equal(closed(receipt.revision).status,'READY');
  assert.equal(closed('other').status,'BLOCKED');
});

test('same documents in a different plan do not inherit approval and invalid schema cannot be selected',()=>{
  const prepared={...plan,workflow:'superpowers',documents:{research:'why',options:'a b',design:'chosen',implementation:'steps'}};
  const revision=planningStatus({plan:prepared}).nodes.find(n=>n.id==='design').revision;
  const facts={approvals:{design:{revision,approved:true}}};
  assert.equal(planningStatus({plan:{...prepared,id:'other'},facts}).status,'BLOCKED');
  assert.equal(planningStatus({plan:{...plan,schema:''}}).structure.status,'BLOCKED');
  assert.equal(planningStatus({plan:{...plan,schema:'cyclic'},policy:{schemas:{cyclic:{extends:'cyclic'}}}}).structure.status,'BLOCKED');
  assert.equal(planningStatus({plan:{...plan,schema:'empty'},policy:{schemas:{empty:{documents:[null]}}}}).structure.status,'BLOCKED');
});

test('nested stage events require executable units and matching scope',()=>{
  const stage={id:'S',kind:'stage',title:'S',criterion:'Delivered'};
  const child={...plan.units[0],parent:'group'};
  const units=[stage,{id:'group',title:'Group',kind:'group',parent:'S'},child];
  const requirements=[{...delta,sync:'stage',stage:'S'}];
  assert.equal(planningStatus({plan:{...plan,units,requirements}}).status,'READY');
  assert.equal(planningStatus({plan:{...plan,units:[{...stage,retired:true},...units.slice(1)],requirements}}).status,'BLOCKED');
  assert.equal(planningStatus({plan:{...plan,requirements:[{...delta,sync:'acceptance'}]},policy:{acceptance:{mode:'none'}}}).status,'BLOCKED');
});

test('independent source API rechecks versions and access across a restart',async t=>{
  const root=temp(t),store=temp(t),file=join(store,'source.json');
  const put=record=>writeFileSync(file,JSON.stringify(record));
  const get=()=>JSON.parse(readFileSync(file,'utf8'));
  put({version:1,current:rule(30)});
  const connect=()=>{
    const source={
      read:()=>get(),
      apply:({expectedVersion,delta,operationId,fingerprint})=>{
        const state=get();
        if(state.version!==expectedVersion) return {status:'conflict'};
        put({version:state.version+1,current:delta.proposed,operationId,fingerprint});
        return {status:'applied'};
      },
      lookup:({operationId,fingerprint})=>{
        const state=get();
        return state.operationId===operationId && state.fingerprint===fingerprint ? {status:'applied'}:{status:'absent'};
      }
    };
    return createRequirements({root,sources:{main:{type:'external',write:true}},clients:{main:source},
      authorize:()=>get().denied!==true});
  };
  const input={actor:'alice',operationId:'external-1',delta};
  const {digest}=await connect().preview(input);
  put({version:2,current:rule(30)});
  assert.equal((await connect().apply({...input,digest})).status,'BLOCKED');
  assert.equal(get().version,2);
  const fresh=await connect().preview(input);
  assert.equal((await connect().apply({...input,digest:fresh.digest})).synchronized,true);
  put({...get(),denied:true});
  assert.equal((await connect().apply({...input,digest:fresh.digest})).status,'BLOCKED');
  assert.equal(get().version,3);
});

test('read-only external client cannot turn unknown or denied observations into success',async t=>{
  const root=temp(t);
  const api=createRequirements({root,sources:{main:{type:'external'}},clients:{main:{
    read:()=>({status:'denied',version:2,current:rule(60)})}}});
  assert.equal((await api.reconcile({delta})).status,'BLOCKED');
});

test('a malicious markdown proposal cannot erase adjacent text through an empty anchor',async t=>{
  const root=temp(t),path=join(root,'rules.md');
  const api=createRequirements({root,sources:{main:{type:'markdown',path:'rules.md',anchors:{timer:'Timeout'}}},authorize:()=>true});
  writeFileSync(path,'# Timeout\n\n# Next\nText\n');
  const view=await api.preview({delta:{...delta,base:'',proposed:'value'}});
  assert.equal(view.status,'BLOCKED');
  assert.equal(readFileSync(path,'utf8'),'# Timeout\n\n# Next\nText\n');
});

test('returned planning and workspace inputs bind the exact event and evidence for the application',()=>{
  const units=[{...plan.units[0],parent:'S'},{id:'S',kind:'stage',title:'S',criterion:'Delivered'}];
  const requirements=[{...delta,sync:'stage',stage:'S'}];
  assert.equal(planningStatus({plan:{...plan,units,requirements}}).sync[0].stage,'S');
  const delivery={...delta,sync:'delivery'};
  const policy={delivery:{required:true,target:'production'}};
  assert.equal(planningStatus({plan:{...plan,requirements:[delivery]},policy}).sync[0].target,'production');
  const run=proof=>evaluateWorkspace({projects,links:[link],evidence:[{...evidence,proof}]});
  const first=run('ci/1');
  assert.match(first.fingerprint,/^[a-f0-9]{64}$/);
  assert.notEqual(first.fingerprint,run('ci/2').fingerprint);
  assert.equal(first.fingerprint,run('ci/1').fingerprint);
});

test('plan cannot bypass a project prohibition on schemas or workflows',()=>{
  const policy={allowedSchemas:['strict'],allowedWorkflows:['guided']};
  const result=planningStatus({plan:{...plan,schema:'lightweight',workflow:'quick'},policy});
  assert.equal(result.structure.status,'BLOCKED');
});

test('workspace no longer accepts incompatible generation under current-version condition',()=>{
  const run=(condition,record)=>evaluateWorkspace({projects,links:[{...link,...condition}],
    evidence:[evidence,{...evidence,generation:2,revision:'v2',...record}]});
  assert.equal(run({current:true},{compatible:false}).status,'BLOCKED');
  assert.equal(run({generation:1},{compatible:false}).basis[0].generation,1);
  assert.equal(run({current:true,generation:1},{}).status,'BLOCKED');
});

test('Markdown не допускает исчезновения или подмены соседнего якоря до записи',async t=>{
  const {localArea,pendingEntries}=await import('../../dist/kernel/store.mjs');
  const root=temp(t),path=join(root,'rules.md');
  const source={type:'markdown',path:'rules.md',anchors:{timer:'Active',other:'Neighbor'}};
  const api=createRequirements({root,project:'product',sources:{main:source},authorize:()=>true});
  const before=Buffer.from('\uFEFF# Rules\r\n## Active\r\n30\r\n\r\n## Neighbor\r\nManual  \r\n');
  writeFileSync(path,before);
  for(const proposed of ['60\n```','60\n<!--','60\n### Neighbor\nFake']) {
    const input={delta:{...delta,base:'30',proposed},actor:'alice',operationId:'markdown-unsafe'};
    const preview=await api.preview(input);
    assert.equal(preview.status,'BLOCKED',proposed);
    assert.equal((await api.apply({...input,digest:preview.digest})).status,'BLOCKED');
    assert.deepEqual(readFileSync(path),before);
    assert.deepEqual(pendingEntries(localArea(root),'product'),[]);
  }
  const proposed='60\n```\n## Neighbor\n```';
  const input={delta:{...delta,base:'30',proposed},actor:'alice',operationId:'markdown-valid'};
  const preview=await api.preview(input);
  assert.equal(preview.status,'READY');
  assert.equal((await api.apply({...input,digest:preview.digest})).status,'READY');
  assert.deepEqual(readFileSync(path),Buffer.from(before.toString().replace('30',proposed.replaceAll('\n','\r\n'))));
  assert.equal((await api.read({...delta,rule:'other'})).current,'Manual');
});

test('Markdown проверяет добавление и вложенный соседний якорь на итоговом документе',async t=>{
  const root=temp(t),path=join(root,'rules.md');
  const source={type:'markdown',path:'rules.md',anchors:{timer:'Active',other:'Neighbor',extra:'Extra'}};
  const api=createRequirements({root,sources:{main:source},authorize:()=>true});
  const before='## Active\n30\n### Neighbor\nManual\n';
  writeFileSync(path,before);
  const replace={...delta,base:'30\n### Neighbor\nManual',proposed:'60'};
  const add={...delta,operation:'ADDED',rule:'extra',base:null,proposed:'60\n### Neighbor\nFake'};
  for(const change of [replace,add]) {
    const preview=await api.preview({delta:change});
    assert.equal(preview.status,'BLOCKED',JSON.stringify(change));
    assert.equal(readFileSync(path,'utf8'),before);
  }
});

test('Вторая дельта того же Markdown учитывает новые якоря первой до записи',async t=>{
  const {inspect}=await import('../../dist/kernel/planning/sources.mjs');
  const root=temp(t),path=join(root,'rules.md');
  const source={type:'markdown',path:'rules.md',anchors:{timer:'Active',other:'Neighbor'}};
  const before='## Active\n30\n## Neighbor\nManual\n';
  writeFileSync(path,before);
  const first={...delta,base:'30',proposed:'60\n### Example\ntext'};
  const second={...delta,id:'second',rule:'other',base:'Manual',proposed:'New\n### Example\nnote'};
  const prepare=(change,overlay)=>inspect(root,source,null,change,{overlay});
  const patch=(await prepare(first)).patches[0];
  assert.equal((await prepare(second)).patches.length,1);
  const overlay=new Map([[source.path,patch.after]]);
  await assert.rejects(prepare(second,overlay),/ANCHOR_AMBIGUOUS/);
  const valid=await prepare({...second,proposed:'New'},overlay);
  assert.equal(valid.patches[0].after,patch.after.replace('Manual','New'));
  assert.equal(readFileSync(path,'utf8'),before);
});

test('Markdown учитывает якоря соседнего источника того же файла и смену карты при проверке права',async t=>{
  const {localArea,pendingEntries}=await import('../../dist/kernel/store.mjs');
  const root=temp(t),path=join(root,'rules.md');
  const main={type:'markdown',path:'rules.md',anchors:{timer:'Active'}};
  const sibling={...main,anchors:{other:'Neighbor'}};
  let calls=0;
  const api=createRequirements({root,project:'product',sources:{main,sibling},authorize:async()=>{
    if(++calls===2) main.anchors.timer='Neighbor';
    return true;
  }});
  const before='## Active\n30\n### Neighbor\nManual\n';
  writeFileSync(path,before);
  const input={delta:{...delta,base:'30\n### Neighbor\nManual',proposed:'60'},actor:'alice',operationId:'markdown-shared'};
  assert.equal((await api.preview(input)).status,'BLOCKED');
  assert.equal(readFileSync(path,'utf8'),before);
  const separate=before.replace('###','##');
  writeFileSync(path,separate);
  input.delta.base='30';
  const preview=await api.preview(input);
  assert.equal(preview.status,'READY');
  assert.equal((await api.apply({...input,digest:preview.digest})).status,'BLOCKED');
  assert.equal(calls,2);
  assert.equal(readFileSync(path,'utf8'),separate);
  assert.deepEqual(pendingEntries(localArea(root),'product'),[]);
});

test('Отсутствующее правило нельзя создать внутри правки соседа, а собственное ADDED разрешено',async t=>{
  const root=temp(t),path=join(root,'rules.md');
  const main={type:'markdown',path:'rules.md',anchors:{timer:'Active',other:'Neighbor'}};
  const sibling={...main,anchors:{third:'Pending'}};
  const api=createRequirements({root,sources:{main,sibling},authorize:()=>true});
  const original='## Active\n30\n';
  writeFileSync(path,original);
  for(const title of ['Neighbor','Pending']) {
    const input={actor:'alice',operationId:'forge-'+title,delta:{...delta,base:'30',proposed:'60\n### '+title+'\nFake'}};
    const view=await api.preview(input);
    assert.equal(view.status,'BLOCKED');
    assert.equal((await api.apply({...input,digest:view.digest})).status,'BLOCKED');
    assert.equal(readFileSync(path,'utf8'),original);
  }
  const input={actor:'alice',operationId:'add-neighbor',delta:{...delta,operation:'ADDED',rule:'other',base:null,proposed:'Own'}};
  const view=await api.preview(input);
  assert.equal(view.status,'READY');
  assert.equal((await api.apply({...input,digest:view.digest})).status,'READY');
  assert.equal((await api.read({...delta,rule:'other'})).current,'Own');
  const {inspect}=await import('../../dist/kernel/planning/sources.mjs');
  const source={...main,anchors:{...main.anchors,...sibling.anchors}};
  const first=await inspect(root,source,null,{...delta,base:'30',proposed:'60'});
  const overlay=new Map([[main.path,first.patches[0].after]]);
  await assert.rejects(inspect(root,source,null,{...delta,rule:'other',base:'Own',proposed:'New\n### Pending\nFake'},{overlay}),/ANCHOR/);
  assert.equal(readFileSync(path,'utf8'),original+'\n## Neighbor\nOwn\n');
});

function components() {
  const refs=['backend','sdk','frontend','desktop'].map(project=>({...contract,project}));
  const versions=refs.map((ref,i)=>({...ref,generation:i+1,revision:'r'+i,target:'main',contract:'v'+i}));
  const upstream=[[],[0],[1],[1]];
  return {projects:refs.map(({project:id})=>({id})),now:'2026-12-16T00:00:00Z',
    plans:[{project:'backend',id:'service',status:'active',generation:1}],
    scenarios:[{id:'CHECK',participants:refs.map((ref,i)=>({...ref,condition:'published',target:'main',contract:'v'+i,
      inputs:upstream[i].map(index=>refs[index])}))}],
    evidence:versions.map((row,i)=>({...row,verified:true,published:true,compatible:true,source:'ci',proof:'job/'+i,
      observedAt:'2026-12-15T00:00:00Z',inputs:upstream[i].map(index=>versions[index])}))};
}

test('C20. Четыре компонента дают один CHECK с подтверждёнными входами в открытом плане',()=>{
  const input=components();
  const view=evaluateWorkspace(input);
  assert.equal(view.total,4);
  assert.equal(view.scenarios?.[0].status,'READY');
  assert.equal(view.acceptance.status,'READY');
  assert.equal(view.acceptance.accepted,false);
  assert.deepEqual(view.plans,input.plans);
  const {basis}=view.scenarios[0];
  assert.deepEqual(basis.map(r=>[r.project,r.target,r.generation,r.revision,r.contract,r.proof]),[
    ['backend','main',1,'r0','v0','job/0'],['sdk','main',2,'r1','v1','job/1'],
    ['frontend','main',3,'r2','v2','job/2'],['desktop','main',4,'r3','v3','job/3']]);
  assert.deepEqual(basis[2].inputs,input.evidence[2].inputs);
  assert.equal(basis[2].observedAt,'2026-12-15T00:00:00Z');
  assert.equal(evaluateWorkspace({...input,evidence:input.evidence.map(e=>({...e,accepted:true}))}).acceptance.accepted,true);
});

for(const [name,mutate,status] of [
  ['нет результата',s=>s.evidence.pop(),'UNKNOWN'],
  ['отзыв',s=>s.evidence[0].revoked=true,'BLOCKED'],
  ['истёк срок',s=>s.evidence[0].expiresAt=s.now,'BLOCKED'],
  ['чужая цель',s=>s.evidence[1].target='release','BLOCKED'],
  ['изменилась версия',s=>s.evidence[1].contract='v3','BLOCKED'],
  ['другое поколение поставщика',s=>s.evidence[0].generation++,'BLOCKED'],
  ['нет входа',s=>s.evidence[1].inputs=[],'BLOCKED'],
  ['нет подтверждения',s=>s.evidence[1].proof='','BLOCKED'],
  ['несовместимость',s=>s.evidence[3].compatible=false,'BLOCKED'],
  ['условие неизвестно',s=>s.evidence[2].available=false,'UNKNOWN'],
  ['конфликт свидетельств',s=>s.evidence.push({...s.evidence[1],inputs:[]}),'BLOCKED'],
  ['пустой CHECK',s=>s.scenarios[0].participants=[],'BLOCKED'],
  ['повтор компонента',s=>s.scenarios[0].participants.push(s.scenarios[0].participants[0]),'BLOCKED'],
  ['цикл',s=>s.scenarios[0].participants[0].inputs=[s.scenarios[0].participants[1]],'BLOCKED'],
  ...['project','plan','kind','id','target','generation','revision','contract'].map(field=>
    ['чужой вход '+field,s=>s.evidence[2].inputs[0][field]='other','BLOCKED'])
]) test('C20. Четыре компонента, '+name,()=>{
  const input=components();
  mutate(input);
  const view=evaluateWorkspace(input);
  assert.equal(view.status,status);
  assert.equal(view.scenarios[0].status,status);
  assert.equal(view.acceptance.status,status);
  assert.equal(view.acceptance.accepted,false);
});

test('C20. Скрытый участник остаётся в знаменателе, запрет и неизвестность сохраняются вместе',()=>{
  const input=components();
  input.access={backend:false};
  input.evidence[0].proof='secret';
  const inspect=()=>evaluateWorkspace(input);
  const view=inspect();
  assert.equal(view.total,4);
  assert.equal(view.status,'UNKNOWN');
  assert.equal(view.scenarios[0].status,'UNKNOWN');
  assert.doesNotMatch(JSON.stringify(view),/backend|secret/);
  input.evidence[3].revoked=true;
  const blocked=inspect();
  assert.equal(blocked.status,'BLOCKED');
  assert.equal(blocked.scenarios[0].status,'BLOCKED');
  assert.ok(blocked.reasons.some(r=>r.unknown));
  assert.doesNotMatch(JSON.stringify(blocked),/backend|secret/);
});

test('C20. Противоречие требований препятствует общей приёмке, обычный допуск остаётся местным',()=>{
  const input=components();
  input.links=[{type:'conflicts-with',from:{...contract,kind:'requirement'},to:{...contract,kind:'requirement',project:'sdk'}}];
  const view=evaluateWorkspace(input);
  assert.equal(view.status,'BLOCKED');
  assert.deepEqual(view.conflicts,[{from:input.links[0].from,to:input.links[0].to}]);
  assert.equal(view.acceptance.status,'BLOCKED');
  input.evidence[1].revoked=true;
  assert.equal(evaluateWorkspace({...input,subject:{...contract,project:'frontend'}}).status,'READY');
});

test('C20. Проверка учитывает политику потребителя контракта',()=>{
  const input=components();
  input.projects[1].policy={allowedSources:['release']};
  input.evidence[1].source='release';
  assert.equal(evaluateWorkspace(input).status,'BLOCKED');
});

test('C20. Совпадающие доказательства с разным временем не зависят от порядка',()=>{
  const input=components();
  input.evidence.push({...input.evidence[0],observedAt:'2026-12-15T01:00:00Z'});
  const view=evaluateWorkspace(input);
  assert.deepEqual(evaluateWorkspace({...input,evidence:input.evidence.toReversed()}),view);
  assert.equal(view.scenarios[0].basis[0].observedAt,'2026-12-15T01:00:00Z');
});

test('C20. Скрытый вход не позволяет выбрать менее строгий результат из дублирующих свидетельств',()=>{
  const input=components();
  input.projects.push({id:'secret',access:false});
  input.evidence.push({...input.evidence[1],inputs:[{...contract,project:'secret'}]});
  const result=evaluateWorkspace(input);
  assert.notEqual(result.status,'READY');
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});

test('C20. Управляемое обновление повторно сверяет привязку после последнего ожидания',async t=>{
  const {createWorkspaceUpdates}=await import('../../dist/kernel/planning/index.mjs');
  const root=temp(t),copy=join(root,'copy');
  mkdirSync(copy);
  const bindings=[{project:'sdk',root:copy,source:'sdk'}];
  let observations=0,writes=0,applying=false;
  const clients={sdk:{
    observe:()=>{observations++;return {target:'main',source:'sdk',revision:'a',next:'b',clean:true,fastForward:true};},
    lookup:()=>({status:'absent'}),update:()=>{writes++;}}};
  const api=createWorkspaceUpdates({root,project:'product',bindings,clients,authorize:async()=>{
    if(applying&&observations===3) {
      renameSync(copy,join(root,'old'));
      mkdirSync(copy);
    }
    return true;
  }});
  const input={operationId:'update',actor:'alice',projects:[{id:'sdk',source:'sdk'}],
    steps:[{id:'pull',project:'sdk',target:'main',expected:'a',revision:'b'}]};
  const preview=await api.preview(input);
  assert.equal(preview.status,'READY');
  applying=true;
  observations=0;
  assert.notEqual((await api.apply({...input,digest:preview.digest})).status,'READY');
  assert.equal(writes,0);
});

for(const [name,mutate] of [
  ['условие входа',s=>s.scenarios[0].participants[1].inputs=[{...contract,contract:'unsupported'}]],
  ['запрещённая цель',s=>s.policy={allowedTargets:['other']}],
  ['недействительный источник',s=>s.evidence[0].authorized=false],
  ['заменённый результат',s=>s.evidence[0].replaced=true]
]) test('C20. Связка учитывает ограничения, '+name,()=>{
  const input=components();
  mutate(input);
  assert.equal(evaluateWorkspace(input).status,'BLOCKED');
});

test('C20. Скрыты сведения при запрете доступа к незарегистрированному проекту',()=>{
  const input=components();
  input.projects.shift();
  input.access={backend:false};
  const view=evaluateWorkspace(input);
  assert.equal(view.status,'UNKNOWN');
  assert.doesNotMatch(JSON.stringify(view),/backend/);
});

for(const [name,patch] of [
  ['нет права',{authorized:false,available:false}],
  ['просрочено',{expiresAt:'2026-12-15T12:00:00Z',available:false}],
  ['замена',{replaced:true,available:false}],
  ['отзыв',{revoked:true,unavailable:true}],
  ['несовместимость',{compatible:false,unavailable:true}]
]) test('C20 R1.3. Независимые причины на одной редакции, '+name,()=>{
  const input=components();
  input.evidence=input.evidence.map(row=>({...row,accepted:true}));
  const first=input.evidence[0];
  const changed={...first,...patch};
  for(const rows of [[changed],[changed,first],[first,changed]]) {
    const view=evaluateWorkspace({...input,evidence:[...rows,...input.evidence.slice(1)]});
    for(const result of [view.scenarios[0],view]) {
      assert.equal(result.status,'BLOCKED');
      assert.ok(result.reasons.some(r=>r.unknown));
      assert.ok(result.reasons.some(r=>!r.unknown));
    }
    assert.equal(view.acceptance.accepted,false);
  }
});

test('C20 R1.3. Скрытый дополнительный вход не создаёт ложного запрета на той же редакции',()=>{
  const input=components();
  input.projects.push({id:'secret',access:false});
  const sdk=input.evidence[1];
  const hidden={...sdk,inputs:[...sdk.inputs,{...contract,project:'secret'}]};
  const run=evidence=>evaluateWorkspace({...input,evidence,links:[{type:'consumes',from:contract,to:{...contract,project:'sdk'},
    inputs:sdk.inputs}]});
  const results=[run([...input.evidence,hidden]),run([hidden,...input.evidence])];
  for(const view of results) {
    assert.equal(view.status,'UNKNOWN');
    assert.equal(view.scenarios[0].status,'UNKNOWN');
    assert.ok(view.reasons.every(r=>r.unknown));
    assert.doesNotMatch(JSON.stringify(view),/secret/);
  }
});

// Предыдущие испытания используют отдельные внутренние функции.
// Из публичной библиотеки нельзя запустить старую запись или импорт.
test('P14 C20. Общедоступные связи сверяют обе редакции, источник и поколение до выдачи обратной связи',async()=>{
  const {corePlanning}=await import('../../dist/index.js');
  for(const method of ['createRequirements','createWorkspaceUpdates','applyStep','planningStatus','evaluateWorkspace'])
    assert.equal(corePlanning[method],undefined);
  const snapshot=(project,id)=>({project,id,store:'main',generation:1,revision:2,
    units:[{kind:'task',id:'T-01'}]});
  const a=snapshot('product','catalog'),b=snapshot('backend','api');
  const ref=({revision,units,...key})=>({key,revision,kind:'task',id:units[0].id});
  const link={from:ref(a),to:ref(b),type:'depends-on',condition:'done',source:'registry'};
  const run=(peers,input=link)=>corePlanning.workspaceWaits({...a,workspacePlans:peers},[input]);
  assert.deepEqual(run([b]).value.blocks,[{...link,type:'blocks',from:link.to,to:link.from}]);
  for(const other of [[],[{...b,revision:3}],[{...b,generation:2}],[{...b,store:'other'}],[{...b,project:'other'}]]) {
    const view=run(other);
    assert.equal(view.status,'UNKNOWN');
    assert.equal(view.value,undefined);
  }
  assert.equal(run([b],{...link,source:null}).status,'UNKNOWN');
  assert.equal(run([b],{...link,from:{...link.from,revision:1}}).status,'UNKNOWN');
  assert.equal(run([b,b]).status,'BLOCKED');
  assert.equal(run([{...b,status:'cancelled'}]).status,'BLOCKED');
  assert.deepEqual(run([b],{...link,type:'related-to'}).value.blocks,[]);
});
