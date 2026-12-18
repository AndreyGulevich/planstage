import {execFileSync,fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {copy,publication} from './changes.mjs';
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
    effects:()=>JSON.parse(readFileSync(join(root,'state'),'utf8')).state.registry.version,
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

function workspace(root,scenario) {
  const mono=scenario==='mono';
  const git=cwd=>{
    const run=(...args)=>execFileSync('git',args,{cwd,env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''}});
    run('init','-q','-b','main');
    run('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial');
  };
  if(mono) git(root);
  const bindings=[];
  const participants=['backend','sdk','frontend','desktop'].map(id=>{
    const dir=join(root,id);
    mkdirSync(dir);
    if(!mono) git(dir);
    bindings.push({project:id,root:mono?root:dir,source:id,scopes:[id]});
    return {id,source:id,scope:mono?id:undefined};
  });
  return {participants,bindings,root,evidence:()=>participants.map(({id:project})=>({
    project,revision:1,published:true,verified:true,revoked:false,
    inputs:project==='backend'?[]:[{project:project==='sdk'?'backend':'sdk',revision:1}]}))};
}

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function storage(root,scenario,api) {
  const versions=new Map(),heads=new Map();
  return {
    fixture:await publication(root,scenario,api),
    put(id,bytes,expected) {
      if((heads.get(id)??null)!==expected) throw Error();
      versions.set(sha(bytes),bytes);
      heads.set(id,sha(bytes));
    },
    read:(id,version)=>versions.get(version??heads.get(id)),
    reproduce() {
      const receipt=JSON.parse(versions.get(heads.get('receipt')));
      const reproduced=receipt.files.every(row=>row.after===sha(versions.get(heads.get(row.path))));
      return {id:'auditor',checksum:sha(versions.get(heads.get('receipt'))),independent:true,authorized:true,revoked:false,reproduced};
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
  return {bindings:()=>files.map(file=>JSON.parse(readFileSync(file,'utf8')).binding.source),
    previous:await import(previous),config:{project:'repo',sources,target,restored:registry('restored'),compatible:async()=>true,
    clones,participants:sources.map(s=>s.source),exclusive:true,operationId:'go',returnId:'back'},
    async newWork(){
      const snapshot=await sources[0].read('repo');
      const op={project:'repo',id:'work',expectedVersion:snapshot.version,kind:'claim',inputDigest:sha('work'),
        payload:{result:{assignmentVersion:snapshot.version+1}}};
      op.payload.state={...snapshot.state,counters:{...snapshot.state.counters,sequence:snapshot.state.counters.sequence+1}};
      if((await sources[0].apply(op)).status!=='READY') throw Error();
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
      ['claim','restart','revoke','disconnect','probe.transfer','probe.rollback','work'],
      (root,scenario,api)=>['new-work','roundtrip'].includes(scenario)?transfer(options,scenario,api):registry(root,module,scenario)),
    requirements:provider(['external'],['complete','disconnect','revoke'],publication),
    copies:provider(['native','markdown','openspec'],['probe.sync','complete','compete','restore'],copy),
    workspaceClients:provider(['mono','separate'],['probe.update'],workspace),
    storage:provider(['closure'],['put','replace','complete'],storage),
    fault:(kind,adapter,value)=>adapter[kind](value)};
}
