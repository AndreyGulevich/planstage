import {join} from 'node:path';
import {sha256} from '../kernel/hash.mjs';
import {compareDeltas} from '../kernel/planning/requirements.mjs';
import {changeFiles} from './core-change-files.mjs';
import {runOpenSpec} from './core-openspec.mjs';

// Только внутри withVerifiedBinding. CLI и сравнение читают одну копию.
export async function validateDeltas({copy,home,flags,binding,metadata},plan,proofs) {
  const {id}=binding;
  if(plan.id!==id) return {status:'BLOCKED',reasons:[{code:'CHANGE_NAME',message:'Изменение не соответствует плану.'}]};
  const contents=new Map(),files=[];
  const decoder=new TextDecoder('utf8',{fatal:true,ignoreBOM:true});
  for(const [relative,bytes] of Object.entries(changeFiles(join(copy,'openspec')))) {
    if(!relative.startsWith('changes/'+id+'/') &&
       !/^(?:changes\/(?!archive\/)[^/]+\/)?specs\/.+\/spec\.md$/.test(relative)) continue;
    const path='openspec/'+relative;
    if(!relative.endsWith('.md') && relative!=='changes/'+id+'/.openspec.yaml' &&
       !relative.startsWith('changes/'+id+'/specs/')) continue;
    if(metadata?.skip_specs===true && relative.startsWith('changes/'+id+'/specs/'))
      return {status:'BLOCKED',reasons:[{code:'SKIP_SPECS',message:'При skip_specs запрещён файл '+path,path}]};
    files.push({path,sha256:sha256(bytes)});
    try {
      contents.set(path,decoder.decode(bytes));
    } catch(error) {
      // Отсутствующий текст в манифесте даёт UNKNOWN для обязательного
      // файла и partial для чужого черновика.
      if(error.code!=='ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    }
  }
  const compared=compareDeltas(plan,files,contents,proofs);
  if(compared.status!=='READY') return compared;
  const result=await runOpenSpec(copy,['validate',id,'--type','change','--strict',...flags],id,home);
  return result.status==='READY'?compared:result;
}
