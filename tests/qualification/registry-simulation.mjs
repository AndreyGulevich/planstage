import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';

const [module,file,scenario]=process.argv.slice(2);
const {coreDecision}=await import(module);
const task=(id,path)=>({id,paths:[path],kind:'task',title:id,criterion:'passes',progress:'pending'});
const plan={version:5,id:'P',project:'demo',generation:1,status:'active',title:'Trial',goal:'Test',
  units:[task('A','src/a'),task('B',scenario==='path'?'src/a/file':'src/b')],checks:[],documents:{},requirements:[]};
const policy={coordination:{mode:'self',identity:'local',registry:'shared',exclusivity:'files',
  limit:scenario==='slot'?1:2}};
process.on('message',({id,auth,request,revoked,disconnect})=>{
  const registry=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{version:0,entries:[]};
  const context={plan,policy,actor:{id:auth,source:'local'},facts:{permissions:{readAssignment:!revoked}}};
  const result=coreDecision.registryRequest({request,registry,scope:'demo',context});
  if(result.registry?.version>registry.version) {
    writeFileSync(file+'.new',JSON.stringify(result.registry),{flush:true});
    renameSync(file+'.new',file);
    if(disconnect) process.exit(0);
  }
  process.send({id,response:result.response});
});
