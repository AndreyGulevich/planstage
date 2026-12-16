import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,readdirSync,rmSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequirements} from '../../dist/kernel/planning/index.mjs';

const active='openspec/changes/update-timer/specs/session/spec.md';
const spec='openspec/specs/session/spec.md';
const block='### Requirement: Session timeout\nThe system SHALL wait 30 seconds.\n\n#### Scenario: Active session\n- **WHEN** a heartbeat arrives\n- **THEN** the session remains active\n\n#### Scenario: Expired session\n- **WHEN** the timer expires\n- **THEN** the session ends';
const proposed=block.replace('30','60');
const prefix='# Session Specification\n\n## Purpose\nKeep this user text about the session and its inactivity timer.\n\n## Requirements\n\n';
const variants={valid:proposed,removed:proposed.split('\n\n#### Scenario: Expired')[0],renamed:proposed.replace('Expired session','Idle session')};
const cli=process.env.PLANSTAGE_OPENSPEC_CLI;

function fixture(t,variant) {
  const root=mkdtempSync(join(tmpdir(),'planstage-openspec-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const write=(path,text)=>{
    mkdirSync(dirname(join(root,path)),{recursive:true});
    writeFileSync(join(root,path),text);
  };
  write(spec,prefix+block+'\n');
  write('openspec/changes/update-timer/proposal.md','# Change: Update timer\n\n## Why\nUsers with high latency lose their sessions too soon.\n\n## What Changes\n- Raise timeout to 60 seconds.\n\n## Impact\n- Affected specs: session\n');
  write('openspec/changes/update-timer/tasks.md','## 1. Update\n- [x] 1.1 Increase timeout\n');
  const api=createRequirements({root,sources:{main:{type:'openspec',path:'openspec',version:'2.4.1',
    names:{timer:'Session timeout'}}},authorize:()=>true});
  const delta={id:'update-timer',source:'main',area:'session',rule:'timer',operation:'MODIFIED',base:block,
    proposed:variants[variant],reason:'Slow devices',units:['task'],checks:['check'],removedScenarios:['Expired session']};
  const input={delta,actor:'alice',operationId:'op-1'};
  const read=path=>readFileSync(join(root,path),'utf8');
  return {api,input,root,write,read};
}

for(const variant of Object.keys(variants)) {
  test('OpenSpec 2.4.1 preview and exchange — '+variant,async t=>{
    const {api,input,root,read}=fixture(t,variant);
    const preview=await api.preview(input);
    assert.equal(existsSync(join(root,active)),false);
    assert.equal(read(spec),prefix+block+'\n');
    if(variant!=='valid') {
      assert.equal(preview.status,'BLOCKED');
      assert.deepEqual(preview.reasons[0].scenarios,['Expired session']);
      return;
    }
    assert.equal(preview.status,'READY',JSON.stringify(preview));
    const exported=await api.apply({...input,digest:preview.digest});
    assert.equal(exported.status,'READY',JSON.stringify(exported));
    assert.equal(exported.synchronized,false);
    assert.equal(read(active),'## MODIFIED Requirements\n\n'+proposed+'\n');
    assert.equal(read(spec),prefix+block+'\n');
    assert.equal((await api.reconcile(input)).synchronized,false);
  });

  if(cli) test('OpenSpec validate --strict and archive --yes — '+variant,async t=>{
    const {api,input,root,write,read}=fixture(t,variant);
    if(variant==='valid') {
      const {digest}=await api.preview(input);
      assert.equal((await api.apply({...input,digest})).status,'READY');
    } else write(active,'## MODIFIED Requirements\n\n'+variants[variant]+'\n');
    const snapshot=()=>Object.fromEntries(readdirSync(join(root,'openspec'),{recursive:true,withFileTypes:true})
      .filter(f=>f.isFile()).map(f=>[join(f.parentPath,f.name),readFileSync(join(f.parentPath,f.name),'utf8')]));
    const before=snapshot();
    for(const args of [['validate','update-timer','--strict'],['archive','update-timer','--yes']]) {
      const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',
        env:{...process.env,HOME:root,OPENSPEC_TELEMETRY:'0',OPENSPEC_NO_UPDATE_CHECK:'1',DO_NOT_TRACK:'1',CI:'1'}});
      const details=result.stdout+result.stderr;
      if(variant==='valid') assert.equal(result.status,0,details);
      else {
        assert.equal(result.status,1,details);
        assert.match(details,/Expired session/i);
        assert.deepEqual(snapshot(),before);
      }
    }
    if(variant==='valid') {
      assert.ok(read(spec).includes(proposed));
      assert.match(read(spec),/Keep this user text/);
      assert.equal(existsSync(join(root,active)),false);
      assert.ok(readdirSync(join(root,'openspec/changes/archive')).some(name=>name.endsWith('-update-timer')));
      assert.equal((await api.reconcile(input)).synchronized,true);
    }
  });
}

test('an active OpenSpec change can be searched and compared without replacing user text',async t=>{
  const {root,api,input,write,read}=fixture(t,'valid');
  const manual='## MODIFIED Requirements\n\n'+proposed.replace('60','90')+'\n';
  write(active,manual);
  const search=await api.search({source:'main',area:'session',query:'timeout',active:true});
  assert.equal(search.matches.length,2);
  assert.equal(search.matches.find(m=>m.change==='update-timer').block,proposed.replace('60','90'));
  const preview=await api.preview(input);
  assert.equal(preview.status,'BLOCKED');
  assert.equal(read(active),manual);
  assert.ok(existsSync(join(root,spec)));
});

test('a cross-area move exports a coordinated pair with no MOVED section',async t=>{
  const {api,input,read}=fixture(t,'valid');
  input.delta={...input.delta,operation:'MOVED',proposed:block,toArea:'device'};
  const view=await api.preview(input);
  assert.equal(view.status,'READY',JSON.stringify(view));
  assert.equal(view.synchronized,false);
  assert.equal(view.patches.length,2);
  assert.equal((await api.apply({...input,digest:view.digest})).status,'READY');
  assert.match(read(active),/^## REMOVED Requirements/);
  assert.match(read(active.replace('/session/','/device/')),/^## ADDED Requirements/);
  assert.equal(read(spec),prefix+block+'\n');
});

test('unsupported OpenSpec versions and a second block in a single-rule delta fail closed',async t=>{
  const {root,api,input}=fixture(t,'valid');
  const wrongVersion=createRequirements({root,sources:{main:{type:'openspec',path:'openspec',version:'future',names:{timer:'Session timeout'}}}});
  assert.equal((await wrongVersion.preview(input)).status,'BLOCKED');
  input.delta.proposed+='\n\n'+proposed.replace('Session timeout','Other');
  assert.equal((await api.preview(input)).status,'BLOCKED');
});

const timer=block.replace('Session timeout','Timer');
function renameFixture(t) {
  const data=fixture(t,'valid');
  const connect=(names={R:'Session timeout'})=>createRequirements({root:data.root,
    sources:{main:{type:'openspec',path:'openspec',version:'2.4.1',names}},authorize:()=>true});
  const input={...data.input,delta:{...data.input.delta,rule:'R',operation:'RENAMED',toName:'Timer',proposed:timer}};
  return {...data,connect,input};
}

async function exportChange(api,input) {
  const view=await api.preview(input);
  assert.equal(view.status,'READY',JSON.stringify(view));
  const request={...input,digest:view.digest};
  const result=await api.apply(request);
  assert.equal(result.status,'READY',JSON.stringify(result));
  assert.equal(result.synchronized,false);
  return request;
}

test('OpenSpec active search follows both ends of a RENAMED pair',async t=>{
  const {connect,input,read}=renameFixture(t);
  await exportChange(connect(),input);
  for(const query of ['Session timeout','Timer']) {
    const search=await connect().search({source:'main',query,active:true});
    const active=search.matches?.find(m=>m.change==='update-timer');
    assert.equal(active?.operation,'RENAMED');
    assert.equal(active.id,'R');
    assert.equal(active.name,'Timer');
    assert.equal(active.from,'Session timeout');
  }
  assert.equal(read(spec),prefix+block+'\n');
});

for(const via of cli?['simulation','CLI']:['simulation']) {
  test('OpenSpec RENAMED → restart → MOVED with unchanged ID via '+via,async t=>{
    const {connect,input,root,write,read}=renameFixture(t);
    const request=await exportChange(connect(),input);
    assert.equal((await connect().reconcile(input)).synchronized,false);
    const device=spec.replace('/session/','/device/');
    write(device,prefix);
    function archive(id,refused=false) {
      const snapshot=()=>readdirSync(join(root,'openspec'),{recursive:true,withFileTypes:true})
        .filter(row=>row.isFile()).map(row=>[join(row.parentPath,row.name),readFileSync(join(row.parentPath,row.name))]);
      for(const args of [['validate',id,'--strict'],['archive',id,'--yes']]) {
        const before=snapshot();
        const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',
          env:{...process.env,HOME:root,OPENSPEC_TELEMETRY:'0',OPENSPEC_NO_UPDATE_CHECK:'1',DO_NOT_TRACK:'1',CI:'1'}});
        if(result.status!==0) assert.deepEqual(snapshot(),before);
        if(refused&&args[0]==='archive') {
          assert.equal(result.status,1);
          assert.match(result.stdout+result.stderr,/at least one requirement/);
        } else assert.equal(result.status,0,result.stdout+result.stderr);
      }
    }
    if(via==='CLI') archive('update-timer');
    else write(spec,prefix+timer+'\n');
    const confirmed=await connect().reconcile(input);
    assert.equal(confirmed.synchronized,true,JSON.stringify(confirmed));
    const replay=await connect().apply(request);
    assert.equal(replay.status,'READY');
    assert.equal(replay.synchronized,false);
    if(via==='CLI') assert.equal(existsSync(join(root,active)),false);
    const found=(await connect().search({source:'main',query:'Timer'})).matches[0];
    assert.equal(found.id,'R');
    const current=(await connect().read(input.delta)).current;
    assert.equal(current?.name,'Timer');
    assert.equal(current.block,timer);
    assert.equal((await connect().reconcile(input)).synchronized,true);
    const move={...input,operationId:'op-2',delta:{...input.delta,id:'move-timer',operation:'MOVED',
      toName:undefined,toArea:'device',base:timer}};
    await exportChange(connect(),move);
    if(via==='CLI') {
      write('openspec/changes/move-timer/proposal.md','# Change: Move timer\n\n## Why\nMove timer to the area responsible for the device timeout.\n\n## What Changes\n- Move timer\n\n## Impact\n- Session and device\n');
      write('openspec/changes/move-timer/tasks.md','## 1. Move\n- [x] 1.1 Move timer\n');
      archive('move-timer',true);
      assert.equal((await connect().reconcile(move)).synchronized,false);
      const neighbor=timer.replaceAll(/timer/gi,'Retain');
      write(spec,read(spec)+'\n\n'+neighbor+'\n');
      archive('move-timer');
      assert.ok(read(spec).includes(neighbor));
    } else {
      write(spec,prefix);
      write(device,prefix+timer+'\n');
    }
    assert.equal((await connect().reconcile(move)).synchronized,true);
    const repeated=await connect().reconcile(move);
    assert.equal(repeated.synchronized,true);
    assert.equal((await connect().read(input.delta)).current.area,'device');
    assert.deepEqual((await connect().search({source:'main',query:'Timer'})).matches.map(m=>[m.area,m.id]),[['device','R']]);
    assert.ok(read(spec).includes('Keep this user text'));
    assert.ok(read(device).includes('Keep this user text'));
  });
}

test('OpenSpec repeated reconciliation with the updated name still compares the old address',async t=>{
  const {connect,input,write}=renameFixture(t);
  await exportChange(connect(),input);
  write(spec,prefix+timer+'\n');
  const repeated=await connect({R:'Timer'}).reconcile(input);
  assert.equal(repeated.synchronized,true,JSON.stringify(repeated.reasons));
  write(spec,prefix+block+'\n\n'+timer+'\n');
  assert.equal((await connect({R:'Timer'}).reconcile(input)).reasons[0].code,'RULE_OCCUPIED');
});

test('OpenSpec rejects a reserved target and duplicate names without exporting',async t=>{
  const {connect,input,root}=renameFixture(t);
  const names={R:'Session timeout',other:'Timer'};
  const view=await connect(names).preview(input);
  assert.equal(view.reasons[0]?.code,'RULE_OCCUPIED');
  assert.equal(existsSync(join(root,active)),false);
  names.other='Session timeout';
  assert.equal((await connect(names).search({source:'main'})).status,'BLOCKED');
});

test('OpenSpec refuses an ambiguous active rename and keeps manual text',async t=>{
  const {connect,write,read}=renameFixture(t);
  const pair=(from,to)=>'- FROM: `### Requirement: '+from+'`\n- TO: `### Requirement: '+to+'`\n';
  const conflicting='## RENAMED Requirements\n\n'+pair('Session timeout','Timer')+pair('Timer','Idle');
  write(active,conflicting);
  const search=await connect().search({source:'main',query:'Timer',active:true});
  assert.equal(search.status,'BLOCKED');
  assert.equal(read(active),conflicting);
});

test('OpenSpec verified address rejects a different origin and is isolated by source',async t=>{
  const {connect,root,input,write}=renameFixture(t);
  await exportChange(connect(),input);
  write(spec,prefix+timer+'\n');
  assert.equal((await connect().reconcile(input)).synchronized,true);
  const other=createRequirements({root,sources:{other:{type:'openspec',path:'openspec',version:'2.4.1',
    names:{R:'Session timeout'}}}});
  assert.equal((await other.search({source:'other',query:'Timer'})).matches[0].id,null);
  const base=block.replace('Session timeout','Wrong');
  const forged=await connect().reconcile({...input,delta:{...input.delta,base}});
  assert.equal(forged.status,'BLOCKED');
  assert.equal((await connect().read(input.delta)).current.name,'Timer');
});

test('OpenSpec unqualified name in two areas is ambiguous even for a filtered search',async t=>{
  const {connect,write,input}=renameFixture(t);
  write(spec.replace('/session/','/device/'),prefix+block+'\n');
  for(const area of [undefined,'session']) {
    const found=await connect().search({source:'main',area});
    assert.equal(found.reasons[0]?.code,'RULE_AMBIGUOUS');
  }
  assert.equal((await connect().read(input.delta)).reasons[0]?.code,'RULE_AMBIGUOUS');
  assert.equal((await connect().preview(input)).reasons[0]?.code,'RULE_AMBIGUOUS');
});

test('OpenSpec active move binds both halves after a rename',async t=>{
  const {connect,input,write}=renameFixture(t);
  await exportChange(connect(),input);
  write(spec,prefix+timer+'\n');
  assert.equal((await connect().reconcile(input)).synchronized,true);
  const move={...input,operationId:'op-2',delta:{...input.delta,id:'move',operation:'MOVED',
    toName:undefined,toArea:'device',base:timer}};
  await exportChange(connect(),move);
  const search=await connect().search({source:'main',query:'Timer',active:true});
  assert.deepEqual(search.matches.filter(m=>m.change==='move').map(m=>[m.area,m.id]),[['device','R'],['session','R']]);
  const filtered=await connect().search({source:'main',query:'Timer',active:true,area:'device'});
  assert.equal(filtered.matches[0]?.id,'R');
});

test('OpenSpec active rename rejects an occupied name until its original is absent',async t=>{
  const {connect,input,write}=renameFixture(t);
  await exportChange(connect(),input);
  write(spec,prefix+block+'\n\n'+timer+'\n');
  const search=()=>connect().search({source:'main',query:'Timer',active:true});
  assert.equal((await search()).reasons[0]?.code,'RULE_OCCUPIED');
  write(spec,prefix+timer+'\n');
  assert.equal((await search()).matches.find(row=>row.operation==='RENAMED').id,'R');
});
