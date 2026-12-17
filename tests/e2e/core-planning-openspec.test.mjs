import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,writeFileSync,mkdirSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {emptyProject} from '../helpers/packed.mjs';
import {runOpenSpec} from '../../dist/application/core-openspec.mjs';
import {sha256} from '../../dist/kernel/hash.mjs';
import * as requirements from '../../dist/kernel/planning/requirements.mjs';
import {createRequirements} from '../../dist/kernel/planning/index.mjs';

const active='openspec/changes/update-timer/specs/session/spec.md';
const spec='openspec/specs/session/spec.md';
const block='### Requirement: Session timeout\nThe system SHALL wait 30 seconds.\n\n#### Scenario: Active session\n- **WHEN** a heartbeat arrives\n- **THEN** the session remains active\n\n#### Scenario: Expired session\n- **WHEN** the timer expires\n- **THEN** the session ends';
const proposed=block.replace('30','60');
const prefix='# Session Specification\n\n## Purpose\nKeep this user text about the session and its inactivity timer.\n\n## Requirements\n\n';
const variants={valid:proposed,removed:proposed.split('\n\n#### Scenario: Expired')[0],renamed:proposed.replace('Expired session','Idle session')};
const validate=(root,id)=>runOpenSpec(root,['validate',id,'--type','change','--strict','--json'],id,root);
const archiveCLI=(root,id)=>runOpenSpec(root,['archive',id,'--yes','--json'],id,root);

function fixture(t,variant) {
  const root=realpathSync(emptyProject().cwd);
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

  test('OpenSpec validate --strict and archive --yes — '+variant,async t=>{
    const {api,input,root,write,read}=fixture(t,variant);
    if(variant==='valid') {
      const {digest}=await api.preview(input);
      assert.equal((await api.apply({...input,digest})).status,'READY');
    } else write(active,'## MODIFIED Requirements\n\n'+variants[variant]+'\n');
    const snapshot=()=>Object.fromEntries(readdirSync(join(root,'openspec'),{recursive:true,withFileTypes:true})
      .filter(f=>f.isFile()).map(f=>[join(f.parentPath,f.name),readFileSync(join(f.parentPath,f.name),'utf8')]));
    const before=snapshot();
    for(const action of [validate,archiveCLI]) {
      const result=await action(root,'update-timer');
      if(variant==='valid') assert.equal(result.status,'READY',JSON.stringify(result));
      else {
        if(action===validate) {
          assert.equal(result.status,'BLOCKED');
          assert.match(result.reasons[0].message,/Expired session/i);
        } else assert.equal(result.reasons[0].code,'OPENSPEC_RECONCILE');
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

for(const via of ['simulation','CLI']) {
  test('OpenSpec RENAMED → restart → MOVED with unchanged ID via '+via,async t=>{
    const {connect,input,root,write,read}=renameFixture(t);
    const request=await exportChange(connect(),input);
    assert.equal((await connect().reconcile(input)).synchronized,false);
    const device=spec.replace('/session/','/device/');
    write(device,prefix);
    async function archive(id,refused=false) {
      const snapshot=()=>readdirSync(join(root,'openspec'),{recursive:true,withFileTypes:true})
        .filter(row=>row.isFile()).map(row=>[join(row.parentPath,row.name),readFileSync(join(row.parentPath,row.name))]);
      const before=snapshot();
      const result=await validate(root,id);
      assert.equal(result.status,'READY',JSON.stringify(result));
      const archived=await archiveCLI(root,id);
      if(refused) {
        assert.equal(archived.reasons[0].code,'OPENSPEC_RECONCILE');
        assert.deepEqual(snapshot(),before);
      } else assert.equal(archived.status,'READY',JSON.stringify(archived));
    }
    if(via==='CLI') await archive('update-timer');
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
      await archive('move-timer',true);
      assert.equal((await connect().reconcile(move)).synchronized,false);
      const neighbor=timer.replaceAll(/timer/gi,'Retain');
      write(spec,read(spec)+'\n\n'+neighbor+'\n');
      await archive('move-timer');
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

const area='identity/user-auth',other='device';
const live=a=>'openspec/specs/'+a+'/spec.md';
const change='openspec/changes/update-timer/';
const file=a=>change+'specs/'+a+'/spec.md';
const purpose=prefix.split('## Requirements')[0];
const neighbor=block.replace('Session timeout','Neighbor');
const modified='## MODIFIED Requirements\n\n'+proposed;
const removed='## REMOVED Requirements\n\n### Requirement: Session timeout\n**Reason**: obsolete\n**Migration**: See device';
const added=purpose+'## ADDED Requirements\n\n'+block;
const proposal=areas=>'## Capabilities\n\n### Modified Capabilities\n'+areas.map(a=>'- `'+a+'`: change').join('\n');
function comparison(areas=[area]) {
  const contents=new Map([[live(area),prefix+block+'\n\n'+neighbor],[live(other),prefix+block],
    [change+'proposal.md',proposal(areas)],[file(area),modified]]);
  const row={id:'D',area,name:'Session timeout',rule:'timer',operation:'MODIFIED',units:['T'],checks:['C']};
  const plan={id:'update-timer',preparation:{areas:areas.map(area=>({area}))},requirements:[row],checks:[{id:'C'}]};
  const run=proof=>requirements.compareDeltas(plan,[...contents].map(([path,text])=>({path,sha256:sha256(text)})),contents,proof);
  return {contents,plan,row,run};
}
function ready(result) {
  assert.equal(result.status,'READY',JSON.stringify(result));
  return result.value;
}
test('P19 P20 full area, sibling edits, conflict and strict CLI',async t=>{
  const {contents,run}=comparison();
  const {root,write}=fixture(t,'valid');
  for(const [path,text] of contents) write(path,path===change+'proposal.md'?'# Change: Update timer\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n\n'+text:text);
  ready(await validate(root,'update-timer'));
  const [delta]=ready(run());
  assert.equal(delta.area,"identity/user-auth");
  assert.equal(delta.current,sha256(block));
  contents.set('openspec/changes/other/specs/'+area+'/spec.md',modified.replace('60','70'));
  contents.set(live(area),prefix+block+'\n\n'+neighbor.replace('30','45'));
  assert.equal(ready(run({accepted:[delta]}))[0].overlaps[0].change,'other');
  contents.set(live(area),prefix+block.replace('session ends','session continues'));
  const conflict=run({accepted:[delta]});
  assert.equal(conflict.status,'BLOCKED');
  assert.equal(conflict.reasons[0].code,'RULE_CONFLICT');
});
test('P06 P15 bidirectional areas, skip and stray notes',()=>{
  const {contents,plan,run}=comparison([area,other,'third']);
  assert.deepEqual(run().reasons[0].missing,[other,'third']);
  contents.delete(file(area));
  contents.set(change+'proposal.md','No changes');
  plan.requirements=[]; plan.preparation.areas=[]; plan.noDeltaReason='docs';
  assert.equal(run().status,'BLOCKED');
  contents.set(change+'.openspec.yaml','schema: spec-driven\nskip_specs: true');
  assert.deepEqual(ready(run()),[]);
  contents.set(change+'specs/notes.md','manual');
  assert.match(run().reasons[0].message,/specs\/notes.md/);
});
test('P08 P22 missing scenarios and exact rename',()=>{
  const {contents,plan,row,run}=comparison();
  contents.set(file(area),modified.split('\n\n#### Scenario: Expired')[0].replace('Active session','Other'));
  assert.deepEqual(run().reasons[0].scenarios,['Active session','Expired session']);
  contents.set(file(area),'## RENAMED Requirements\n\n- FROM: `### Requirement: Session timeout`\n- TO: `### Requirement: Timer`');
  Object.assign(row,{operation:'RENAMED',toName:'Timer'});
  assert.equal(ready(run())[0].proposed,sha256(timer));
  row.toName='Other'; assert.equal(run().status,'BLOCKED');
  row.toName='Timer'; plan.preparation.areas=[]; assert.equal(run().status,'BLOCKED');
});
test('P24 P25 P26 confirmed move, new purpose and explicit retirement',()=>{
  const {contents,plan,row,run}=comparison([area,other]);
  row.operation='REMOVED';
  contents.set(file(area),removed);
  contents.delete(live(other));
  contents.set(file(other),added);
  plan.requirements.push({...row,id:'E',area:other,operation:'ADDED'});
  const proof={moves:[{from:'D',to:'E'}]};
  assert.equal(run().status,'BLOCKED');
  assert.equal(ready(run(proof))[0].move,'E');
  contents.set(file(other),added.replace(purpose,''));
  assert.equal(run(proof).status,'BLOCKED');
  contents.set(file(other),added);
  contents.set(live(area),prefix+block);
  assert.equal(run(proof).status,'BLOCKED');
  contents.set(change+'.openspec.yaml','schema: spec-driven\nretire_capabilities: true');
  assert.equal(run(proof).status,'BLOCKED');
  const saved=change+'preserved.md';
  contents.set(saved,prefix+block);
  proof.retirements=[{path:live(area),sha256:sha256(prefix+block),consent:true,saved}];
  ready(run(proof));
  contents.set(saved,'lost'); assert.equal(run(proof).status,'BLOCKED');
});
test('P22 removal needs a bound absence check',()=>{
  const {contents,row,run}=comparison();
  contents.set(file(area),removed);
  row.operation='REMOVED';
  assert.equal(run().status,'BLOCKED');
  row.absenceCheck='C';
  ready(run());
});

test('P19 verified snapshot, full address search and strict CLI reject invalid SHALL',async t=>{
  const {withVerifiedBinding}=await import('../../dist/application/core-root.mjs');
  const {validateDeltas}=await import('../../dist/application/core-deltas.mjs');
  const {contents,plan}=comparison();
  const {root,write}=fixture(t,'valid');
  for(const [path,text] of contents) write(path,path===change+'proposal.md'?'# Change: Update timer\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n\n'+text:text);
  const check=()=>withVerifiedBinding({root},{id:plan.id,action:'status'},context=>validateDeltas(context,plan));
  assert.equal(ready(await check())[0].area,area);
  const found=ready(requirements.findSpecRules(contents,{name:'Session timeout'}));
  assert.deepEqual(found.map(r=>r.area),[area,other]);
  assert.equal(ready(requirements.findSpecRules(contents,{name:'Session timeout',area}))[0].block,block);
  write(file(area),modified.replace('SHALL','may'));
  const invalid=await check(); assert.equal(invalid.status,'BLOCKED',JSON.stringify(invalid));
});

test('missing input, ambiguous path, orphan bindings and same-area remove/add fail closed',()=>{
  const {contents,plan,run}=comparison();
  assert.equal(requirements.compareDeltas(plan,[{path:file(area),sha256:'bad'}],new Map()).status,'UNKNOWN');
  contents.set(live('Identity/other'),prefix+neighbor);
  assert.equal(run().status,'BLOCKED');
  contents.delete(live('Identity/other'));
  plan.requirements.push({...plan.requirements[0],id:'D2',name:'other'});
  assert.equal(run().status,'BLOCKED');
  plan.requirements.pop();
  contents.set(file(area),removed+'\n\n'+added);
  assert.equal(run().status,'BLOCKED');
  contents.set(file(area),modified);
  plan.requirements=[];
  assert.equal(run().status,'BLOCKED');
});

test('P19 literal formatted names and several operations in one file',()=>{
  const {contents,plan,run}=comparison();
  const extra=block.replace('Session timeout','Use `session`');
  contents.set(file(area),modified+'\n\n## ADDED Requirements\n\n'+extra);
  plan.requirements.push({...plan.requirements[0],id:'E',name:'Use `session`',rule:'extra',operation:'ADDED'});
  assert.equal(ready(run()).length,2);
  contents.set(live(area),prefix+block+'\n\n'+extra);
  assert.equal(run().status,'BLOCKED');
});

test('P06 verified skip including binary files and strict metadata',async t=>{
  const {withVerifiedBinding}=await import('../../dist/application/core-root.mjs');
  const {validateDeltas}=await import('../../dist/application/core-deltas.mjs');
  const {root,write}=fixture(t,'valid');
  const plan={id:'update-timer',requirements:[],noDeltaReason:'internal'};
  write(change+'.openspec.yaml','schema: spec-driven\nskip_specs: true\n');
  write(change+'proposal.md','# Change: Update timer\n\n## Why\nLong sessions expire.\n\n## What Changes\nRaise timeout.\n');
  const check=()=>withVerifiedBinding({root},{id:plan.id,action:'status'},context=>validateDeltas(context,plan));
  assert.deepEqual(ready(await check()),[]);
  write(change+'specs/memo/file.bin',Buffer.from([255]));
  assert.equal((await check()).status,'BLOCKED');
});

test('P22 P26 mixed REMOVED and RENAMED syntax cannot bypass binding',()=>{
  const {contents,row,run}=comparison();
  for(const marker of ['-','*','+','']) {
    Object.assign(row,{operation:'REMOVED',absenceCheck:'C',toName:undefined});
    contents.set(file(area),removed+'\n'+marker+' `### Requirement: Neighbor`');
    if(marker) assert.equal(run().status,'BLOCKED',marker);
    Object.assign(row,{operation:'RENAMED',toName:'Timer'});
    contents.set(file(area),'## RENAMED Requirements\n\n- FROM: `### Requirement: Session timeout`\n- TO: `### Requirement: Timer`\n'+
      marker+' FROM: ### Requirement: Neighbor\n'+marker+' TO: ### Requirement: Renamed');
    assert.equal(run().status,'BLOCKED',marker);
  }
});

test('P20 bad optional draft limits overview, bad required spec still blocks',async t=>{
  const {withVerifiedBinding}=await import('../../dist/application/core-root.mjs');
  const {validateDeltas}=await import('../../dist/application/core-deltas.mjs');
  const {contents,plan,run}=comparison();
  const {root,write}=fixture(t,'valid');
  for(const [path,text] of contents) write(path,text);
  const check=()=>withVerifiedBinding({root},{id:plan.id,action:'status'},context=>validateDeltas(context,plan));
  contents.set('openspec/changes/other/specs/bad name/spec.md',modified);
  assert.equal(ready(run())[0].partial,true);
  write('openspec/changes/other/specs/other/spec.md',Buffer.from([255]));
  write('openspec/changes/next/specs/'+area+'/spec.md',modified);
  const [view]=ready(await check());
  assert.equal(view.partial,true);
  assert.equal(view.overlaps[0].change,'next');
  write(file(area),Buffer.from([255]));
  assert.notEqual((await check()).status,'READY');
});

test('P22 P26 mixed line endings cannot hide another removal',()=>{
  const {contents,row,run}=comparison();
  Object.assign(row,{operation:'REMOVED',absenceCheck:'C'});
  for(const newline of ['\r','\n','\r\n']) {
    contents.set(file(area),removed.replace('\n','\r\n')+newline+'- `### Requirement: Neighbor`');
    const result=run();
    assert.equal(result.status,'BLOCKED',JSON.stringify(newline));
    assert.equal(result.reasons[0].code,'DELTA_AMBIGUOUS');
  }
});
