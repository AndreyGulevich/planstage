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
