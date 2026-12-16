import {execFileSync,fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs,{mkdirSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';


// Только одноразовые копии, созданные тестом. Вне npm-пакета.
function registry(root,module,scenario) {
  const waiting=new Map();
  let child,ticket=0,revoked=false,disconnect=false;
  function start() {
    child=fork(new URL('./registry-simulation.mjs',import.meta.url),[module,join(root,'state'),scenario],
      {stdio:['ignore','ignore','ignore','ipc'],execArgv:[],timeout:30000});
    child.on('message',({id,response})=>{
      waiting.get(id)(response);
      waiting.delete(id);
    });
    child.on('exit',()=>{
      for(const finish of waiting.values()) finish(null);
      waiting.clear();
    });
  }
  start();
  return {scope:'demo',address:'ipc',auth:{alice:'alice',bob:'bob'},
    effects:()=>JSON.parse(readFileSync(join(root,'state'),'utf8')).operations.length,
    transport({auth,request}) {
      if(!child.connected) return null;
      return new Promise(resolve=>{
        const id=++ticket;
        waiting.set(id,resolve);
        child.send({id,request,auth,revoked,disconnect});
      });
    },
    disconnect(){disconnect=true;},
    revoke(){revoked=true;},
    async restart(){
      if(child.connected) await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
      disconnect=false;
      start();
    },
    close(){if(child.connected) child.kill();}
  };
}

function external(root) {
  let version=0,current=null,disconnect=false,revoked=false,lookups=0;
  const ledger=new Map();
  const edit=value=>{current=value;version++;};
  return {root,source:{type:'external',write:true},restore:edit,compete:edit,
    snapshot:()=>JSON.stringify({current,version}),effects:()=>ledger.size,lookups:()=>lookups,
    revoke(){revoked=true;},disconnect(){disconnect=true;},
    client:{
      read:()=>revoked?{status:'denied'}:{version,current},
      apply({expectedVersion,operationId,fingerprint,delta}) {
        if(revoked||expectedVersion!==version||ledger.has(operationId)) return {status:'conflict'};
        edit(delta.proposed);
        const row={operationId,fingerprint,status:'applied'};
        ledger.set(operationId,row);
        if(disconnect) {disconnect=false;throw Error();}
        return row;
      },
      lookup({operationId}) {lookups++;return ledger.get(operationId);}
    }};
}

function copy(root,type) {
  const cli=process.env.PLANSTAGE_OPENSPEC_CLI;
  if(type==='openspec'&&!cli) return;
  const sources={native:{type,path:'rules.yaml'},markdown:{type,path:'rules.md',anchors:{timer:'Timer'}},
    openspec:{type,path:'openspec',names:{timer:'Timer'},version:'2.4.1'}};
  const source=sources[type];
  const file=join(root,type==='openspec'?'openspec/specs/session/spec.md':source.path);
  const prefix='# Session Specification\n\n## Purpose\nThe session timer protects inactive sessions and controls expiry.\n\n## Requirements\n\n'+
    '### Requirement: Retain\nThe system SHALL keep the neighbouring rule.\n\n#### Scenario: Keep\n- **WHEN** a timer changes\n- **THEN** retain this rule\n\n';
  if(type==='openspec') {
    for(const area of ['session','device']) mkdirSync(join(root,'openspec/specs',area),{recursive:true});
    writeFileSync(join(root,'openspec/specs/device/spec.md'),prefix);
  }
  const edit=value=>writeFileSync(file,type==='native'?JSON.stringify({rules:value?[value]:[]}):
    type==='markdown'?'# Rules\n'+(value?'## Timer\n'+value+'\n':''):
    prefix+(value??'')+'\n');
  edit(null);
  function snapshot() {
    if(type!=='openspec') return readFileSync(file);
    const directory=join(root,'openspec');
    return Object.fromEntries(readdirSync(directory,{recursive:true,withFileTypes:true})
      .filter(item=>item.isFile()).map(item=>{
        const path=join(item.parentPath,item.name);
        return [path,readFileSync(path)];
      }));
  }
  return {root,source,compete:edit,restore:edit,snapshot,
    archive(id) {
      const dir=join(root,'openspec/changes',id);
      writeFileSync(join(dir,'proposal.md'),'# Change: Timer\n\n## Why\nAdjust timeout to meet service requirements.\n\n## What Changes\n- Update timer\n\n## Impact\n- Session\n');
      writeFileSync(join(dir,'tasks.md'),'## 1. Update\n- [x] 1.1 Change timer\n');
      const env={...process.env,HOME:root,DO_NOT_TRACK:'1',OPENSPEC_TELEMETRY:'0',OPENSPEC_NO_UPDATE_CHECK:'1',CI:'1'};
      for(const args of [['validate',id,'--strict'],['archive',id,'--yes']])
        execFileSync(process.execPath,[cli,...args],{cwd:root,env,stdio:'pipe',timeout:15000});
    }};
}

function workspace(root,scenario) {
  const mono=scenario==='mono';
  const git=cwd=>{
    const run=(...args)=>execFileSync('git',args,{cwd,env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''}});
    run('init','-q','-b','main');
    run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial');
  };
  if(mono) git(root);
  const clients={},bindings=[],ledger=new Map(),lookups=[],writes=[];
  let disconnect=false;
  const participants=['backend','sdk','frontend','desktop'].map(id=>{
    const dir=join(root,id);
    mkdirSync(dir);
    if(!mono) git(dir);
    bindings.push({project:id,root:mono?root:dir,source:id,scopes:[id]});
    let revision='old';
    clients[id]={
      observe:()=>({source:id,clean:true,fastForward:true,target:'main',revision,next:'new'}),
      update({operationId,expected,fingerprint}) {
        if(expected!==revision) return {status:'conflict'};
        writes.push(id);
        revision='new';
        const result={operationId,revision,fingerprint,status:'applied'};
        ledger.set(operationId,result);
        if(disconnect) {disconnect=false;throw Error();}
        return result;
      },
      lookup({operationId,fingerprint}) {
        lookups.push(id);
        const row=ledger.get(operationId);
        return !row?{status:'absent'}:row.fingerprint===fingerprint?row:{status:'conflict'};
      }};
    return {id,source:id,scope:mono?id:undefined};
  });
  return {clients,participants,bindings,root,disconnect(){disconnect=true;},writes:()=>writes,lookups:()=>lookups};
}

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function storage(root,scenario,api) {
  const versions=new Map(),heads=new Map();
  return {
    put(id,bytes,expected) {
      if((heads.get(id)??null)!==expected) throw Error();
      versions.set(sha(bytes),bytes);
      heads.set(id,sha(bytes));
    },
    read:(id,version)=>versions.get(version??heads.get(id)),
    reproduce() {
      const receipt=JSON.parse(versions.get(heads.get('receipt')));
      const reproduced=receipt.files.every(row=>row.after===sha(versions.get(heads.get(row.path))));
      return {id:'auditor',checksum:api.snapshotDigest(receipt),independent:true,authorized:true,revoked:false,reproduced};
    }};
}

async function transfer({previous,sets},scenario,api) {
  if(!previous) return;
  const {clones,snapshots}=sets[scenario];
  const files=clones.map(({root})=>{
    const dir=join(root,'.git','planstage');
    const names=readdirSync(dir).filter(name=>name.startsWith('binding-'));
    if(names.length!==1) throw Error('BINDING_REQUIRED');
    return realpathSync(join(dir,names[0],'binding.json'));
  });
  // Только в отдельном процессе локального имитатора и только для файлов
  // двух одноразовых клонов. Ошибка возникает после атомарной замены.
  async function interruptBinding(run) {
    const {renameSync}=fs;
    try {
      fs.renameSync=(from,to)=>{
        renameSync(from,to);
        if(files.includes(to)) throw Error('BINDING_INTERRUPTED');
      };
      syncBuiltinESMExports();
      return await run();
    } finally {
      fs.renameSync=renameSync;
      syncBuiltinESMExports();
    }
  }
  function registry(source,state=api.emptySnapshot('repo',source+':repo')) {
    return {protocol:1,source,supportsV3Snapshot:true,
      async read(){return structuredClone(state);},
      async lookup(project,id){return structuredClone(state.operations[id]??null);},
      async apply(op){
        const {snapshot,outcome}=api.applyOperation(state,op);
        state=snapshot;
        return structuredClone(outcome);
      }};
  }
  const sources=snapshots.map(snapshot=>registry(snapshot.scope.split(':')[0],snapshot));
  const target=registry('to');
  return {interruptBinding,bindings:()=>files.map(file=>JSON.parse(readFileSync(file,'utf8')).binding.source),
    previous:await import(previous),config:{project:'repo',sources,target,restored:registry('restored'),compatible:async()=>true,
    clones,participants:sources.map(s=>s.source),exclusive:true,operationId:'go',returnId:'back'},
    async newWork(){
      const snapshot=await target.read('repo');
      const op={project:'repo',id:'work',expectedVersion:snapshot.version,kind:'claim',inputDigest:sha('work'),
        payload:{result:{assignmentVersion:snapshot.version+1}}};
      op.payload.state={...snapshot.state,counters:{...snapshot.state.counters,sequence:snapshot.state.counters.sequence+1}};
      if((await target.apply(op)).status!=='READY') throw Error();
    }};
}

export function simulation(options) {
  const {candidate,archive,dir}=options;
  const module=pathToFileURL(join(candidate,'dist/index.js')).href;
  const allow=[];
  const provider=(scenarios,effects,open)=>{
    const targets={};
    for(const scenario of scenarios) {
      const root=join(dir,'service-'+scenario);
      const clones=options.sets?.[scenario]?.clones??[];
      targets[scenario]=[root,...clones.map(c=>c.root)];
      if(scenario==='separate') for(const id of ['backend','sdk','frontend','desktop']) targets[scenario].push(join(root,id));
      for(const effect of effects) for(const target of targets[scenario]) allow.push({effect,target,disposable:true});
    }
    return {targets,open:(scenario,[root],api)=>{
      mkdirSync(root);
      return open(root,scenario,api);
    }};
  };
  return {candidate,packageDigest:sha(readFileSync(archive)),environment:'simulation',allow,
    registry:provider(['path','slot','lost-reply','roundtrip','new-work'],
      ['claim','restart','revoke','disconnect','transfer','rollback','work'],
      (root,scenario,api)=>['new-work','roundtrip'].includes(scenario)?transfer(options,scenario,api):registry(root,module,scenario)),
    requirements:provider(['external'],['sync','compete','restore','disconnect','revoke'],external),
    copies:provider(['native','markdown','openspec'],['sync','archive','compete','restore'],copy),
    workspaceClients:provider(['mono','separate'],['update','disconnect'],workspace),
    storage:provider(['closure'],['put','replace'],storage),
    fault:(kind,adapter,value)=>adapter[kind](value)};
}
