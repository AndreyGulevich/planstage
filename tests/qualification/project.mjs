import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,realpathSync,readFileSync,readdirSync,readlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'

export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export function expect(result,status='READY',code) {
  if(result?.status==='UNKNOWN'&&status!=='UNKNOWN') throw Error('SERVICE_UNAVAILABLE '+JSON.stringify(result.reasons))
  assert.equal(result.status,status,JSON.stringify(result.reasons))
  if(code) assert.ok(result.reasons.some(r=>r.code===code),JSON.stringify(result.reasons))
  return result
}
export function snapshot(root) {
  return Object.fromEntries(readdirSync(root,{recursive:true,withFileTypes:true})
    .map(item=>{
      const path=join(item.parentPath,item.name)
      if(item.isDirectory()) return [path,null]
      if(item.isSymbolicLink()) return [path,{link:readlinkSync(path)}]
      if(!item.isFile()) throw Error('UNSUPPORTED_ENTRY')
      return [path,readFileSync(path)]
    }))
}

export async function apply(api,input) {
  const {operationId,digest,confirmation}=expect(await api.preview(input))
  return expect(await api.apply({...input,operationId,digest,...(confirmation&&{confirmation})}))
}

// Только новый временный корень, выделенный одноразовым адаптером.
export function project(root,coordination) {
  root=realpathSync(root)
  const put=(name,data)=>{
    mkdirSync(dirname(join(root,name)),{recursive:true})
    writeFileSync(join(root,name),data)
  }
  execFileSync('git',['init','-q','-b','main'],{cwd:root,env:{
    PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''}})
  const raw=JSON.stringify({version:4,project:'demo',coordination})
  put('.planstage/core.yaml',raw)
  put('openspec/config.yaml','schema: spec-driven\n')
  const options={root,actor:{id:'alice',session:'alice',workspace:'one'},
    projectBinding:{root,store:root,project:'demo',projectHash:sha(raw)}}
  return {options,put}
}

export function change(put,id,units) {
  const write=(file,bytes)=>put('openspec/changes/'+id+'/'+file,bytes)
  write('.openspec.yaml','schema: spec-driven\nskip_specs: true\n')
  write('proposal.md','# Change: Timer\n\n## Why\nAdjust timeout to meet service requirements.\n\n## What Changes\n- Update timer\n')
  write('design.md','## Context\nTimer design\n')
  write('tasks.md','## 1. Update\n'+units.map((u,i)=>'- [ ] 1.'+(i+1)+' Change timer '+u.id+'\n').join(''))
  return {id,action:'attach',graph:{units,noDeltaReason:'Internal change'}}
}

export async function startWork(core,request,unit) {
  const {id}=request
  const draft=await apply(core,request)
  const active=await apply(core,{id,action:'activate',expected:draft.stamp})
  const step={id,unit,expected:active.stamp}
  const claim=await apply(core,{...step,action:'claim'})
  assert.ok(claim.lease?.leaseId)
  return apply(core,{...step,action:'begin'})
}
