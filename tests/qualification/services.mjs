import assert from 'node:assert/strict';
import {fork,execFileSync} from 'node:child_process';
import {requirements,external} from './changes.mjs';
import {sha,expect,snapshot} from './project.mjs';
import {once} from 'node:events';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {caseResult,permitted} from './run.mjs';

async function race({adapter,scenario,fault,report}) {
  const {auth,transport}=adapter;
  const workers=['alice','bob'].map(()=>fork(new URL('./registry-client.mjs',import.meta.url),[],
    {stdio:['ignore','ignore','ignore','ipc'],execArgv:[],timeout:30000}));
  try {
    const clients=workers.map(child=>async(method,{actor,input})=>{
      // Ровно один запрос за раз в каждом процессе.
      const exchange=async()=>{
        child.send({method,input,actor});
        const [{request,auth:key}]=await once(child,'message');
        let response;
        try { response=await transport({request,address:adapter.address,auth:auth[key]}); }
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
    const actors=['alice','bob'];
    const both=(method,items)=>Promise.all(clients.map((call,i)=>call(method,items[i])));
    const reads=action=>actors.map(actor=>({actor,input:{id:'timer',action}}));
    const registry=reads('registry');
    for(const result of await both('read',registry)) assert.equal(expect(result).registry.version,0);
    const stamps=(await both('read',reads('status'))).map(r=>expect(r).stamp);
    assert.deepEqual(stamps[0],stamps[1]);
    const inputs=actors.map((actor,i)=>({actor,input:{id:'timer',action:'claim',unit:i?'B':'A',expected:stamps[i]}}));
    const previews=await both('preview',inputs);
    const commands=inputs.map(({actor,input},i)=>{
      const {operationId,digest}=expect(previews[i]);
      return {actor,input:{...input,operationId,digest}};
    });
    const crash=scenario==='lost-reply';
    let index=0;
    if(crash) {
      await fault('disconnect',adapter);
      expect(await clients[0]('apply',commands[0]),'UNKNOWN');
      expect(await clients[1]('read',registry[1]),'UNKNOWN');
    } else {
      const results=await both('apply',commands);
      if(results.some(r=>r.status==='UNKNOWN')) throw Error('SERVICE_UNAVAILABLE');
      assert.deepEqual(results.map(r=>r.status).sort(),['BLOCKED','READY']);
      index=results.findIndex(r=>r.status==='READY');
      const loser=expect(results[1-index],'BLOCKED');
      assert.ok(loser.reasons.some(r=>['REGISTRY_CONFLICT','STALE_PROJECT','STALE_PREVIEW',
        scenario==='path'?'PATH_BUSY':'SLOT_LIMIT'].includes(r.code)),JSON.stringify(loser.reasons));
    }
    await fault('restart',adapter);
    const winner=commands[index];
    // До повтора доказываем, что потеряли ответ уже состоявшейся выдачи.
    const view=expect(await clients[0]('read',registry[0])).registry;
    report.effects=await adapter.effects();
    assert.equal(report.effects,1);
    assert.equal(view.version,1);
    assert.equal(view.entries.length,1);
    const [saved]=view.entries;
    assert.equal(saved.actor,winner.actor);
    assert.equal(saved.unit,winner.input.unit);
    assert.equal(saved.operationId,winner.input.operationId);
    assert.match(saved.leaseId,/^[a-f0-9]{64}$/);
    const [a,b]=await both('apply',[winner,winner]);
    assert.deepEqual(a,b);
    for(const result of [a,b]) {
      const lease=expect(result).lease;
      assert.equal(lease.operationId,winner.input.operationId);
      assert.equal(lease.leaseId,saved.leaseId);
    }
    expect(await clients[0]('apply',{...winner,input:{...winner.input,digest:'a'.repeat(64)}}),'BLOCKED','OPERATION_CONFLICT');
    if(!crash) {
      const loser=1-index;
      const {actor,input}=inputs[loser];
      const {stamp}=expect(await clients[loser]('read',reads('status')[loser]));
      expect(await clients[loser]('preview',{actor,input:{...input,expected:stamp}}),
        'BLOCKED',scenario==='path'?'PATH_BUSY':'SLOT_LIMIT');
    }
    assert.equal(expect(await clients[1]('read',registry[1])).registry.version,1);
    assert.equal(await adapter.effects(),1);
    await fault('revoke',adapter);
    const hidden=expect(await clients[0]('apply',winner),'BLOCKED','PERMISSION_DENIED');
    for(const key of ['registry','lease','operationId','stamp']) assert.equal(hidden[key],undefined);
  } finally {for(const child of workers) child.kill();}
}

const projects=['backend','sdk','frontend','desktop'];
async function workspace({api,adapter,scenario}) {
  const {root,participants,bindings}=adapter;
  const files=snapshot(root);
  const roots=new Set(bindings.map(b=>b.root));
  assert.equal(roots.size,scenario==='mono'?1:4);
  const git=()=>[...roots].map(cwd=>['status --porcelain=v1','symbolic-ref HEAD','show-ref','stash list'].map(
    args=>execFileSync('git',['--no-optional-locks',...args.split(' ')],{cwd,encoding:'utf8',
      env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''}})));
  const before=git();
  const key=project=>({project,store:'main',id:'change',generation:1});
  const units=[{id:'CHECK',kind:'stage',criterion:'Works'}];
  const change=project=>({...key(project),revision:1,units,contracts:[{id:'api',units:['CHECK']}]});
  const suppliers=participants.map(({id,source})=>{
    assert.equal(bindings.filter(b=>b.project===id&&b.source===source&&b.scopes.includes(id)).length,1);
    return change(id);
  });
  assert.deepEqual(suppliers.map(s=>s.project),projects);
  const plan={...change('product'),workspacePlans:suppliers};
  const subject={key:key('product'),kind:'stage',id:'CHECK',revision:1};
  const refs=projects.map(p=>({key:key(p),kind:'contract',id:'api',revision:1}));
  const edge=(from,to)=>({type:'depends-on',from,to,source:to.key.project,condition:'published'});
  const dependencies=[null,0,1,1];
  const links=refs.map(to=>edge(subject,to));
  const edges=refs.slice(1).map((from,i)=>edge(from,refs[dependencies[i+1]]));
  const check=(p,links)=>api.corePlanning.workspaceWaits(p,links);
  const accepted=expect(check(plan,[...links,...edges])).value;
  assert.equal(accepted.blocks.length,7);
  for(const [i,link] of [...links,...edges].entries()) {
    assert.deepEqual(accepted.blocks[i],{...link,type:'blocks',from:link.to,to:link.from});
  }
  expect(check({...plan,workspacePlans:suppliers.slice(1)},links),'UNKNOWN','WORKSPACE_BINDING');
  expect(check({...plan,workspacePlans:[...suppliers,suppliers[1]]},links),'BLOCKED','WORKSPACE_DUPLICATE');
  expect(check({...plan,workspacePlans:suppliers.map(p=>({...p,contracts:[]}))},links),'BLOCKED','WORKSPACE_LINK');
  for(const rows of [suppliers,suppliers.toReversed()]) {
    expect(check({...plan,workspacePlans:rows.map(p=>p.project==='sdk'?{...p,status:'cancelled'}:p)},links),'BLOCKED');
    const changed={...plan,workspacePlans:rows.map(p=>p.project==='sdk'?{...p,revision:2}:p)};
    expect(check(changed,links),'UNKNOWN');
    expect(check(changed,links.map(l=>l.source==='sdk'?edge(subject,{...l.to,revision:2}):l)));
  }
  const effective=expect(api.corePlanning.resolveSettings({version:4,project:'product'},undefined,{units})).value;
  const stamp={...key('product'),policyRevision:1,revision:1,stateVersion:4,intent:sha('intent')};
  const decide=rows=>api.coreDecision.evaluateOutcome({effective,stamp,waits:accepted,status:'active',
    now:'2026-12-17T10:00:00Z',progress:{CHECK:'done'},results:{CHECK:sha('result')},
    facts:{result:sha('result'),criteria:{CHECK:true},satisfies:link=>{
      const matches=rows.filter(r=>r.project===link.source&&r.revision===link.to.revision);
      if(matches.length!==1) return undefined;
      const row=matches[0];
      if(row.revoked===true||row.published===false||row.verified===false) return false;
      if(row.revoked!==false||row.published!==true||row.verified!==true||!Array.isArray(row.inputs)) return undefined;
      const required=edges.filter(e=>e.from.key.project===row.project);
      return row.inputs.length===required.length &&
        required.every(e=>row.inputs.some(i=>i.project===e.source&&i.revision===e.to.revision));
    }}},[],'complete');
  const rows=await adapter.evidence();
  expect(decide(rows));
  expect(decide(rows.slice(1)),'UNKNOWN');
  expect(decide([...rows,rows[0]]),'UNKNOWN');
  for(const bad of [{project:'sdk',revoked:true},{project:'desktop',inputs:[]}])
    expect(decide(rows.map(row=>row.project===bad.project?{...row,...bad}:row)),'BLOCKED','DEPENDENCY_CONDITION');
  const client=api.createPlanStageCore({root});
  const command={action:'updateWorkspace',id:'change',operationId:'update'};
  expect(await client.preview(command),'BLOCKED','INVALID_REQUEST');
  expect(await client.apply({...command,digest:sha('old')}),'BLOCKED','INVALID_REQUEST');
  assert.deepEqual(git(),before);
  assert.deepEqual(snapshot(root),files);
  return accepted.blocks;
}

async function storage({api,adapter,report}) {
  const {fixture}=adapter;
  const {input}=fixture;
  const open=()=>api.createPlanStageCore(fixture.connect());
  const {digest,operationId,bundle}=expect(await open().preview(input));
  const command={...input,digest,operationId};
  const {receipt}=expect(await open().apply(command));
  assert.match(receipt.sha256,/^[a-f0-9]{64}$/);
  const path=bundle.archive+'/tasks.md';
  const bytes=await fixture.read(path);
  const expected=bundle.after.find(row=>row.path===path).sha256;
  assert.equal(sha(bytes),expected);
  const original=JSON.stringify({receipt,files:[{path:'report',after:expected}]});
  await adapter.put('receipt',original,null);
  report.effects++;
  await adapter.put('report',bytes,null);
  report.effects++;
  const reproduce=async()=>{
    const saved=await adapter.read('receipt');
    assert.equal(saved,original);
    const current=expect(await open().read({action:'receipt',id:input.id}));
    assert.deepEqual(current.receipt,JSON.parse(saved).receipt);
    const proof=await adapter.reproduce();
    assert.ok(proof.id&&proof.id!=='alice'&&proof.authorized===true&&proof.independent===true&&proof.revoked===false);
    assert.equal(proof.checksum,sha(saved));
    assert.equal(proof.reproduced,expected===sha(await adapter.read('report')));
    return proof.reproduced;
  };
  assert.equal(await reproduce(),true);
  await adapter.put('report','report v2\n',expected);
  report.effects++;
  assert.equal(await adapter.read('report'),'report v2\n');
  assert.equal(await reproduce(),false);
  assert.equal(await adapter.read('report',expected),bytes);
}

async function transfer({api,adapter,scenario,report}) {
  const {config,previous}=adapter;
  const {sources,project,target,restored,clones}=config;
  assert.equal(clones.length,2);
  assert.equal(sources.length,2);
  assert.equal(new Set(clones.map(c=>c.source)).size,2);
  if(previous?.version!=='0.15.0') throw Error();
  const readAll=()=>Promise.all([...sources,target,restored].map(r=>r.read(project)));
  const initial=await readAll(),files=clones.map(c=>snapshot(c.root));
  const bindings=clones.map(c=>c.source);
  assert.deepEqual(await adapter.bindings(),bindings);
  const probe=async()=>{
    for(const {root,source} of clones) {
      const registry=sources.find(s=>s.source===source);
      const old=previous.createPlanStage({root,registry}).builder;
      expect(await old.previewPreset({actor:'alice',operationId:'probe',key:'mine',
        composition:{actors:{count:'single',assignment:'self'}}}));
      const core=api.createPlanStageCore({root,registry,migration:config});
      assert.equal(core.migration,undefined);
      expect(await core.read({action:'registry',id:'clock'}),'BLOCKED','UNSUPPORTED_FORMAT');
      for(const action of ['transfer','freeze','return','rollback']) {
        const input={action,id:'clock',operationId:action==='transfer'?'go':'back'};
        expect(await core.preview(input),'BLOCKED','INVALID_REQUEST');
        expect(await core.apply({...input,digest:sha('legacy')}),'BLOCKED','INVALID_REQUEST');
      }
    }
    assert.deepEqual(await adapter.bindings(),bindings);
    assert.deepEqual(clones.map(c=>snapshot(c.root)),files);
  };
  await probe();
  assert.deepEqual(await readAll(),initial);
  if(scenario==='new-work') {
    await adapter.newWork();
    report.effects++;
    const changed=await readAll();
    assert.equal(changed[0].version,initial[0].version+1);
    assert.deepEqual(changed.slice(1),initial.slice(1));
    await probe();
    assert.deepEqual(await readAll(),changed);
  }
}

const suites=[
  ['registry','registry-v6','worker',['path','slot','lost-reply'],['claim','restart','revoke'],race],
  ['requirements','publication-v6','editor',['external'],['complete','disconnect','revoke'],external],
  ['copies','legacy-native','editor',['native'],['probe.sync','compete'],requirements],
  ['copies','legacy-markdown','editor',['markdown'],['probe.sync','compete'],requirements],
  ['copies','openspec-2.4.1','editor',['openspec'],['complete','compete'],requirements],
  ['storage','receipt-v6','reviewer',['closure'],['put','replace','complete'],storage],
  ['registry','legacy-registry','coordinator',['roundtrip','new-work'],['probe.transfer','probe.rollback'],transfer],
  ['workspaceClients','workspace-v6','coordinator',['mono','separate'],['probe.update'],workspace]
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
          const outcome=await run({api,adapter,scenario,fault:trial.fault,report});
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
