import assert from 'node:assert/strict';
import {fork,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {caseResult,permitted} from './run.mjs';

function expect(result,status='READY',code) {
  if(result?.status==='UNKNOWN'&&status!=='UNKNOWN') throw Error('SERVICE_UNAVAILABLE');
  assert.equal(result.status,status);
  if(code) assert.ok(result.reasons.some(r=>r.code===code));
  return result;
}

async function race({module,adapter,scenario,fault,report}) {
  const {scope,address,auth,transport}=adapter;
  const workers=['alice','bob'].map(()=>fork(new URL('./registry-client.mjs',import.meta.url),[module],
    {stdio:['ignore','ignore','ignore','ipc'],execArgv:[],timeout:30000}));
  try {
    const clients=workers.map(child=>async(method,input)=>{
      // Ровно один запрос за раз в каждом процессе.
      const exchange=async()=>{
        child.send({method,input,scope});
        const [{request,auth:key}]=await once(child,'message');
        let response;
        try { response=await transport({request,address,auth:auth[key]}); }
        catch { response=null; }
        child.send(response);
        const [{result}]=await once(child,'message');
        return result;
      };
      const controller=new AbortController();
      try {
        return await Promise.race([exchange(),once(child,'exit',{signal:controller.signal}).then(()=>{throw Error();})]);
      } finally {controller.abort();}
    });
    const inputs=['alice','bob'].map((actor,i)=>({actor,project:'demo',plan:'P',generation:1,
      unit:i?'B':'A',action:'claim',expectedVersion:0,operationId:'take-'+actor}));
    const both=(method,items)=>Promise.all(clients.map((call,i)=>call(method,items[i])));
    for(const result of await both('read',inputs)) assert.equal(expect(result).registry.version,0);
    const crash=scenario==='lost-reply';
    let index=0;
    if(crash) {
      await fault('disconnect',adapter);
      expect(await clients[0]('apply',inputs[0]),'UNKNOWN');
      expect(await clients[1]('read',inputs[1]),'UNKNOWN');
    } else {
      const results=await both('apply',inputs);
      if(results.some(r=>r.status==='UNKNOWN')) throw Error('SERVICE_UNAVAILABLE');
      assert.deepEqual(results.map(r=>r.status).sort(),['BLOCKED','READY']);
      index=results.findIndex(r=>r.status==='READY');
      expect(results[1-index],'BLOCKED','REGISTRY_CONFLICT');
    }
    await fault('restart',adapter);
    const winner=inputs[index];
    const [a,b]=await both('lookup',[winner,winner]);
    assert.deepEqual(a,b);
    assert.equal(expect(a).replayed,true);
    const snapshot=expect(await clients[0]('read',winner)).registry;
    report.effects=await adapter.effects();
    assert.equal(report.effects,1);
    assert.equal(snapshot.version,1);
    assert.equal(snapshot.entries.length,1);
    assert.equal(snapshot.entries[0].actor,winner.actor);
    expect(await clients[0]('apply',{...winner,preview:'different'}),'BLOCKED','OPERATION_CONFLICT');
    if(!crash) expect(await clients[1-index]('apply',{...inputs[1-index],expectedVersion:1,operationId:'retry'}),
      'BLOCKED',scenario==='path'?'PATH_BUSY':'SLOT_LIMIT');
    assert.equal(expect(await clients[1]('read',winner)).registry.version,1);
    assert.equal(await adapter.effects(),1);
    await fault('revoke',adapter);
    const hidden=expect(await clients[0]('lookup',winner),'BLOCKED','PERMISSION_DENIED');
    for(const key of ['registry','registryVersion','operationId','replayed']) assert.equal(hidden[key],undefined);
  } finally {for(const child of workers) child.kill();}
}

const rule=seconds=>({id:'timer',area:'session',text:'Wait '+seconds,
  scenarios:[{id:'open',when:'Open',then:'Wait'}]});
const spec=seconds=>'### Requirement: Timer\nThe system SHALL wait '+seconds+' seconds.\n\n#### Scenario: Open\n- **WHEN** open\n- **THEN** wait';

async function requirements({api,adapter,scenario:type,fault,report}) {
  const {root,client}=adapter;
  const source=structuredClone(adapter.source);
  assert.equal(source.type,type);
  const connect=()=>api.corePlanning.createRequirements({root,project:'demo',sources:{main:source},
    clients:{main:client},authorize:()=>true});
  const external=type==='external',openspec=type==='openspec',markdown=type==='markdown';
  const value=n=>openspec?spec(n):markdown?'Wait '+n:rule(n);
  const input=(operation,base,proposed,extra={})=>({
    actor:'alice',operationId:operation.toLowerCase(),facts:{checks:{status:'READY',passed:['absence']}},
    delta:{source:'main',area:'session',rule:'timer',id:'change-'+operation.toLowerCase(),
      reason:'Timeout',checks:['absence'],units:['task'],operation,base,proposed,...extra}
  });
  async function change(data,lost=false) {
    const {digest,sourceRevision}=expect(await connect().preview(data));
    const request={...data,digest};
    if(lost) {
      await fault('disconnect',adapter);
      expect(await connect().apply(request),'UNKNOWN');
      assert.equal(await adapter.effects(),report.effects+1);
    }
    const result=expect(await connect().apply(request));
    if(openspec) {
      assert.equal(result.synchronized,false);
      await adapter.archive(data.delta.id);
    }
    const view=expect(await connect().reconcile(data));
    assert.equal(view.synchronized,true);
    assert.notDeepEqual(view.sourceRevision,sourceRevision);
    report.effects++;
    if(external) assert.equal(await adapter.effects(),report.effects);
    return request;
  }
  await change(input('ADDED',null,value(30)));
  const modify=input('MODIFIED',value(30),value(60));
  const preview=expect(await connect().preview(modify));
  await fault('compete',adapter,value(90));
  const original=await adapter.snapshot();
  expect(await connect().apply({...modify,digest:preview.digest}),'BLOCKED','RULE_CONFLICT');
  assert.deepEqual(await adapter.snapshot(),original);
  await fault('restore',adapter,value(30));
  if(external) expect(await connect().apply({...modify,digest:preview.digest}),'BLOCKED','STALE_PREVIEW');
  const saved=await change({...modify,operationId:'fresh'},external);
  if(markdown) return;
  const named=openspec?value(60).replace('Requirement: Timer','Requirement: Idle'):{...value(60),name:'Idle'};
  await change(input('RENAMED',value(60),named,{toName:'Idle'}));
  if(openspec) {
    const key={source:'main',rule:'timer',area:'session'};
    assert.equal(expect(await connect().read(key)).current.name,'Idle');
    assert.equal(expect(await connect().search({...key,query:'Idle'})).matches[0].id,'timer');
  }
  const moved=openspec?named:{...named,area:'device'};
  await change(input('MOVED',named,moved,{toArea:'device'}));
  await change(input('REMOVED',moved,null,{area:'device',transition:'No consumers',absenceCheck:'absence'}));
  if(external) {
    assert.ok(await adapter.lookups()>0);
    await fault('revoke',adapter);
    const hidden=expect(await connect().apply(saved),'BLOCKED','SOURCE_ACCESS');
    assert.equal(hidden.current,undefined);
    assert.equal(hidden.outcome,undefined);
    assert.equal(await adapter.effects(),5);
  }
}

const projects=['backend','sdk','frontend','desktop'];
function graph(api,{bindings,participants}) {
  const subject={project:'product',kind:'task',plan:'P',id:'CHECK'};
  const refs=projects.map(project=>({kind:'contract',project,plan:'P',id:'api'}));
  const dependencies=[null,0,1,1];
  const evidence=refs.map((ref,i)=>({...ref,generation:1,revision:'v1',published:true,verified:true,
    target:'main',source:'ci',proof:ref.project,inputs:i?[{...refs[dependencies[i]],revision:'v1'}]:[]}));
  const participantsForCheck=refs.map((ref,i)=>({...ref,target:'main',condition:'published',contract:'v1',
    inputs:i?[refs[dependencies[i]]]:[]}));
  const checked=evidence.map(row=>({...row,accepted:true,compatible:true,contract:'v1',
    inputs:row.inputs.map(input=>({...input,generation:1,target:'main',contract:'v1'}))}));
  const check=(evidence,access)=>api.corePlanning.evaluateWorkspace({projects:participants,bindings,
    plans:[{project:'backend',id:'P',status:'active',generation:1}],
    scenarios:[{id:'CHECK',participants:participantsForCheck}],evidence,access});
  const overview=expect(check(checked));
  assert.equal(overview.total,4);
  assert.equal(overview.scenarios?.[0].basis.length,4);
  assert.equal(overview.acceptance.accepted,true);
  assert.equal(expect(check(checked,{backend:false}),'UNKNOWN').total,4);
  expect(check(checked.map(row=>row.project==='desktop'?{...row,inputs:[]}:row)),'BLOCKED');
  expect(check(checked.map(row=>row.project==='backend'?{...row,revoked:true}:row)),'BLOCKED');
  expect(check(checked.filter(row=>row.project!=='frontend')),'UNKNOWN');
  const links=refs.map((to,i)=>({from:subject,to,inputs:evidence[i].inputs,type:'consumes',target:'main',current:true}));
  const edges=refs.slice(1).map((from,i)=>({from,to:refs[dependencies[i+1]],type:'consumes',target:'main',current:true}));
  const evaluate=rows=>api.corePlanning.evaluateWorkspace({projects:[{id:'product'},...participants],
    bindings,links:[...links,...edges],evidence:rows});
  const accepted=expect(evaluate(evidence));
  assert.equal(accepted.basis.length,7);
  const old=evidence[1],current={...old,revision:'v2',current:true,revoked:true};
  const rows=[...evidence,current];
  const rejected=expect(evaluate(rows),'BLOCKED','DEPENDENCY_REVOKED');
  assert.deepEqual(evaluate(rows.toReversed()),rejected);
  const shared=evidence=>api.corePlanning.evaluateWorkspace({projects:[{id:'product'},...participants],
    bindings,links,evidence,subject});
  const revoked=expect(shared(rows),'BLOCKED','DEPENDENCY_REVOKED');
  assert.deepEqual(shared(rows.toReversed()),revoked);
  assert.equal(revoked.basis.length,3);
  const pinned=links.map(e=>({...e,current:false,revision:'v1'}));
  const previous=expect(api.corePlanning.evaluateWorkspace({projects:[{id:'product'},...participants],
    bindings,subject,links:pinned,evidence:rows}));
  assert.equal(previous.basis.length,4);
  expect(evaluate([...evidence,{...current,current:undefined,revoked:false}]),'UNKNOWN','DEPENDENCY_AMBIGUOUS');
  expect(evaluate(evidence.map(e=>e.project==='desktop'?{...e,inputs:[]}:e)),'BLOCKED','DEPENDENCY_MISMATCH');
  return {basis:accepted.basis,reasons:rejected.reasons,scenarios:overview.scenarios};
}

async function workspace({api,adapter,report,fault}) {
  const {root,participants,bindings,clients}=adapter;
  const roots=new Set(bindings.map(b=>b.root));
  const snapshot=()=>[...roots].map(cwd=>['status --porcelain=v1','symbolic-ref HEAD','show-ref','stash list'].map(
    args=>execFileSync('git',['--no-optional-locks',...args.split(' ')],{cwd,encoding:'utf8'})));
  const before=snapshot();
  const result=graph(api,adapter);
  const connect=()=>api.corePlanning.createWorkspaceUpdates({root,project:'product',clients,bindings,authorize:()=>true});
  const steps=projects.map(project=>({project,id:'pull',target:'main',expected:'old',revision:'new'}));
  const input={actor:'alice',operationId:'update',steps,projects:participants};
  const {digest}=expect(await connect().preview(input));
  const request={...input,digest};
  await fault('disconnect',adapter);
  expect(await connect().apply(request),'UNKNOWN');
  assert.deepEqual(await adapter.writes(),['backend']);
  expect(await connect().recover(request));
  expect(await connect().apply(request));
  const writes=await adapter.writes();
  report.effects=writes.length;
  assert.deepEqual(writes,projects);
  assert.deepEqual(await adapter.lookups(),projects);
  assert.deepEqual(snapshot(),before);
  return result;
}

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function storage({api,adapter,report}) {
  const {decisionPolicyDigest,decisionRevision,verifyClosure}=api.coreDecision;
  const plan={version:5,id:'P',project:'demo',generation:1,title:'Report',goal:'Publish',units:[]};
  const bytes='report v1\n';
  const receipt={version:1,project:plan.project,plan:plan.id,generation:1,revision:decisionRevision(plan),
    policyDigest:decisionPolicyDigest({}),preview:sha('preview'),strategy:'plan',decision:'accepted',
    from:'before',to:'after',files:[{path:'report',before:null,after:sha(bytes)}]};
  const checksum=api.snapshotDigest(receipt);
  const original=JSON.stringify(receipt);
  await adapter.put('receipt',original,null);
  await adapter.put('report',bytes,null);
  const reproduce=async()=>{
    const saved=await adapter.read('receipt');
    assert.equal(saved,original);
    const proof=await adapter.reproduce();
    return verifyClosure({plan,receipt:JSON.parse(saved),checksum,proof,requireIndependent:true});
  };
  expect(await reproduce());
  await adapter.put('report','report v2\n',sha(bytes));
  assert.equal(await adapter.read('report'),'report v2\n');
  expect(await reproduce(),'BLOCKED','CLOSURE_PROOF');
  assert.equal(await adapter.read('report',sha(bytes)),bytes);
  report.effects=3;
}

// Обрываем только первый ответ каждой состоявшейся записи. Новый экземпляр
// операции должен дочитать её по ID и продолжить с очередного шага.
async function transfer({api,adapter,scenario,report}) {
  const {config,previous}=adapter;
  const {sources,project,target,restored,clones}=config;
  if(previous?.version!=='0.15.0') throw Error();
  const initial=await Promise.all(sources.map(registry=>registry.read(project)));
  const history=initial.flatMap(row=>row.state.history);
  const seen=new Set();
  let interrupted=false;
  const wrap=registry=>({...registry,read:registry.read.bind(registry),lookup:registry.lookup.bind(registry),
    async apply(op) {
      // Оба drain приходят параллельно. Останавливаем стенд после первой записи.
      if(interrupted) throw Error('offline');
      interrupted=true;
      const result=await registry.apply(op);
      if(result.status==='READY'&&!seen.has(op.id)) {
        seen.add(op.id);
        report.effects++;
        throw Error('lost');
      }
      return result;
    }});
  const probe=async (root,registry)=>{
    const builder=previous.createPlanStage({root,registry}).builder;
    const before=await registry.read(project);
    expect(await builder.previewPreset({actor:'alice',operationId:'probe',key:'mine',
      composition:{actors:{count:'single',assignment:'self'}}}));
    assert.deepEqual(await registry.read(project),before);
  };
  for(const {root,source} of clones) await probe(root,sources.find(s=>s.source===source));
  const options={...config,sources:sources.map(wrap),target:wrap(target),restored:wrap(restored)};
  const connect=()=>api.coreMigration.createRegistryReturn(options);
  const {digest,rollbackDigest}=expect(await connect().preview());
  async function resume(action,view,n) {
    const destination=action==='forward'?target:restored;
    const bindings=clones.map(c=>action==='forward'?c.source:target.source);
    for(let i=0;i<n;i++) {
      interrupted=false;
      if(i===n-1) {
        // Импорт уже записан, но перед activate каждая привязка
        // переключается отдельно. Обрываем и восстанавливаем каждую.
        assert.deepEqual(await adapter.bindings(),bindings);
        for(const [index] of clones.entries()) {
          expect(await adapter.interruptBinding(()=>connect()[action]({digest:view})),'UNKNOWN');
          bindings[index]=destination.source;
          assert.deepEqual(await adapter.bindings(),bindings);
          const row=await destination.read(project);
          assert.equal(row.state.phase,'import');
          assert.deepEqual(row.state.history,history);
          report.effects++;
        }
      }
      const before=seen.size;
      expect(await connect()[action]({digest:view}),'UNKNOWN');
      assert.equal(seen.size,before+1);
    }
    interrupted=false;
    expect(await connect()[action]({digest:view}));
    assert.deepEqual(await adapter.bindings(),bindings);
    const active=await destination.read(project);
    assert.equal(active.state.phase,'active');
    assert.deepEqual(active.state.history,history);
  }
  await resume('forward',digest,3+2*sources.length);
  if(scenario==='new-work') {
    await adapter.newWork();
    const before=await target.read(project);
    expect(await connect().rollback({digest:rollbackDigest}),'BLOCKED','NEW_WORK_AFTER_SWITCH');
    assert.deepEqual(await target.read(project),before);
    report.effects++;
    return;
  }
  await resume('rollback',rollbackDigest,4);
  const snapshot=await restored.read(project);
  assert.equal(snapshot.state.phase,'active');
  for(const old of [...sources,target]) {
    const row=await old.read(project);
    assert.equal(row.state.phase,'freeze');
    for(const [id,value] of Object.entries(row.operations)) assert.deepEqual(snapshot.state.imported[id],value);
  }
  for(const {root} of clones) await probe(root,restored);
}

const suites=[
  ['registry','registry-v1','assignee',['path','slot','lost-reply'],['claim','restart','revoke'],race],
  ['requirements','external-v1','editor',['external'],['sync','compete','disconnect','revoke'],requirements],
  ['copies','native-v1','editor',['native'],['sync','compete'],requirements],
  ['copies','markdown-v1','editor',['markdown'],['sync','compete'],requirements],
  ['copies','openspec-2.4.1','editor',['openspec'],['sync','compete','archive'],requirements],
  ['storage','receipt-v1','reviewer',['closure'],['put','replace'],storage],
  ['registry','registry-v3','coordinator',['roundtrip','new-work'],['transfer','rollback','disconnect'],transfer],
  ['workspaceClients','workspace-v1','coordinator',['mono','separate'],['update','disconnect'],workspace]
];

function allowed(trial,targets,required) {
  if(!Array.isArray(targets)||!targets.length) return false;
  for(let i=0;i<targets.length;i++) {
    if(!Object.hasOwn(targets,i)||!required.every(effect=>permitted(trial,effect,targets[i]))) return false;
  }
  return true;
}

export async function runServiceTrial(trial={}) {
  const cases=[];
  let mono;
  for(const [key,client,actorRole,scenarios,effects,run] of suites) for(const scenario of scenarios) {
    const policy=key+'-'+(run===race?'2':'1')+'-clients';
    const report={scenario,client,actorRole,policy,expected:'READY',actual:'UNKNOWN',effects:0};
    const provider=trial[key];
    const required=[...effects];
    if(run===requirements) required.push('restore');
    if(scenario==='new-work') required.push('work');
    if(scenario==='lost-reply') required.push('disconnect');
    const targets=provider?.targets?provider.targets[scenario]:[provider?.target];
    const unavailable=code=>{report.actual='UNKNOWN';report.limitations=[code];};
    if(!provider?.open) unavailable('CLIENT_UNAVAILABLE');
    else if(!allowed(trial,targets,required)) unavailable('WRITE_NOT_AUTHORIZED');
    else if(typeof trial.candidate!=='string'||!isAbsolute(trial.candidate)||!/^[a-f0-9]{64}$/.test(trial.packageDigest))
      unavailable('CANDIDATE_REQUIRED');
    else {
      try {
        const module=pathToFileURL(join(trial.candidate,'dist/index.js')).href;
        const api=await import(module);
        const adapter=await provider.open(scenario,targets,api);
        if(!adapter) unavailable('CASE_UNAVAILABLE');
        else try {
          const outcome=await run({module,api,adapter,scenario,fault:trial.fault,report});
          if(scenario==='mono') mono=outcome;
          if(scenario==='separate'&&mono) assert.deepEqual(outcome,mono);
          report.actual='READY';
        } finally {await adapter.close?.();}
      } catch(error) {
        if(error?.code==='ERR_ASSERTION') {
          report.actual='MISMATCH';
          report.reasons=['SERVICE_MISMATCH'];
        } else unavailable('SERVICE_UNAVAILABLE');
      }
    }
    cases.push(caseResult(trial,report));
  }
  return cases;
}
