import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {apply,change,expect,project,sha,snapshot} from './project.mjs'

const prefix='# Session Specification\n\n## Purpose\nThe session timer protects inactive sessions and controls expiry.\n\n## Requirements\n\n'+
  '### Requirement: Retain\nThe system SHALL keep the neighbouring rule.\n\n#### Scenario: Keep\n- **WHEN** a timer changes\n- **THEN** retain this rule\n\n'
const spec=(name,seconds)=>'### Requirement: '+name+'\nThe system SHALL wait '+seconds+' seconds.\n\n#### Scenario: Open\n- **WHEN** open\n- **THEN** wait\n'
const path=area=>'openspec/specs/'+area+'/spec.md'
const web={environment:'production',platform:'chrome'}
const units=[{id:'S',kind:'stage',criterion:'Works',paths:['src/timer']}]
const result=sha('result')

// Данные готовит только имитатор в пустом Git-проекте. Внешний
// клиент вместо этого предоставляет подготовленные изменения.
export function copy(root,type) {
  const {options,put}=project(root)
  const source={type}
  const file=type==='native'?'rules.yaml':'rules.md'
  const edit=value=>put(file,type==='native'?JSON.stringify({rules:[{id:'timer',value}]}):'# Rules\n## Timer\n'+value)
  if(type!=='openspec') {
    edit(30)
    return {root,source,options,snapshot:()=>snapshot(root),compete:edit,restore:edit}
  }
  for(const area of ['session','device']) put(path(area),prefix)
  let original
  return {root,source,snapshot:()=>snapshot(join(root,'openspec')),
    compete(){original=readFileSync(join(root,path('session')),'utf8');put(path('session'),original.replace('30 seconds','90 seconds'))},
    restore(){put(path('session'),original)},
    prepare(operation) {
      const id='timer-'+operation.toLowerCase(),move=operation==='MOVED',removed=operation==='REMOVED'
      const request=change(put,id,units)
      const timeout=removed?null:operation==='ADDED'?30:60
      put('src/timer',JSON.stringify({name:removed?null:move||operation==='RENAMED'?'Idle':'Timer',
        area:removed?null:move?'device':'session',timeout}))
      const name=move||removed?'Idle':'Timer'
      const write=(file,data)=>put('openspec/changes/'+id+'/'+file,data)
      write('.openspec.yaml','schema: spec-driven\n')
      const row={id:'D',area:removed?'device':'session',rule:'timer',name,operation:move?'REMOVED':operation,units:['S'],checks:['C']}
      if(removed) row.absenceCheck='C'
      if(operation==='RENAMED') row.toName='Idle'
      const requirements=[row]
      if(move) requirements.push({...structuredClone(row),id:'E',operation:'ADDED',area:'device'})
      write('proposal.md','# Change: Timer\n\n## Why\nAdjust timeout to meet service requirements.\n\n## What Changes\n- Update timer\n\n## Capabilities\n\n### Modified Capabilities\n'+
        requirements.map(r=>'- `'+r.area+'`: Update session timer\n').join(''))
      for(const r of requirements) {
        const body=r.operation==='RENAMED'?'- FROM: `### Requirement: Timer`\n- TO: `### Requirement: Idle`\n':
          r.operation==='REMOVED'?'### Requirement: Idle\n**Reason**: obsolete\n**Migration**: See device\n':
          spec(name,operation==='ADDED'?30:60)
        write('specs/'+r.area+'/spec.md','## '+r.operation+' Requirements\n\n'+body)
      }
      request.graph={units,requirements,checks:[{id:'C',type:'contract',required:true,unit:'S'}],
        preparation:{areas:requirements.map(({area})=>({area}))}}
      const cases=[{...web,delta:move?'E':'D',scenario:'Open',observed:'Timer',passed:true,
        ...(removed?{behavior:'absent'}:move||row.toName?{behavior:'preserved'}:{})}]
      const runners={C:{version:'v1',targets:[web],run:()=>{
        const actual=JSON.parse(readFileSync(join(root,'src/timer'),'utf8'))
        assert.equal(actual.timeout,timeout)
        assert.equal(actual.name,removed?null:row.toName??name)
        assert.equal(actual.area,removed?null:move?'device':'session')
        return {passed:true,complete:true,observed:'Timer',
        artifact:'timer.log',limitations:'web',performer:'alice',selected:1,executed:1,failed:0,skipped:0,cases}}}}
      return {request,options:{...options,runners,archiveFacts:{required:true},finishFacts:{criteria:{S:true}},
        revisionFacts:move?{moves:[{from:'D',to:'E'}]}:{},outcomeFacts:{result},
        publication:{authorize:()=>true,assess:()=>({result})}}}
    }}
}

export async function requirements({api,adapter,scenario,fault,report}) {
  assert.equal(adapter.source.type,scenario)
  if(scenario!=='openspec') {
    const core=api.createPlanStageCore(adapter.options)
    const probe=async()=>{
      const original=await adapter.snapshot()
      const input={action:'sync',id:'timer',source:scenario}
      expect(await core.preview(input),'BLOCKED','INVALID_REQUEST')
      expect(await core.apply({...input,operationId:'old',digest:sha('old')}),'BLOCKED','INVALID_REQUEST')
      assert.deepEqual(await adapter.snapshot(),original)
    }
    const before=await adapter.snapshot()
    await probe()
    await fault('compete',adapter,90)
    try {assert.notDeepEqual(await adapter.snapshot(),before);await probe()}
    finally {await fault('restore',adapter,30)}
    assert.deepEqual(await adapter.snapshot(),before)
    return
  }
  for(const operation of ['ADDED','MODIFIED','RENAMED','MOVED','REMOVED']) {
    const {options,request}=await adapter.prepare(operation)
    const {id}=request
    const core=api.createPlanStageCore(options)
    const draft=await apply(core,request)
    const active=await apply(core,{id,action:'activate',expected:draft.stamp})
    const {observations}=await apply(core,{id,action:'verify',expected:active.stamp})
    const confirmed=api.createPlanStageCore({...options,evidence:observations,finishFacts:{...options.finishFacts,observations}})
    const done=await apply(confirmed,{id,action:'finish',unit:'S',expected:active.stamp})
    const input={id,action:'complete',expected:done.stamp}
    const {digest,operationId}=expect(await confirmed.preview(input))
    const command={...input,digest,operationId}
    if(operation==='MODIFIED') {
      await fault('compete',adapter,90)
      try {
        const before=await adapter.snapshot()
        expect(await confirmed.apply(command),'BLOCKED')
        assert.deepEqual(await adapter.snapshot(),before)
      } finally {await fault('restore',adapter,30)}
    }
    const {receipt}=expect(await confirmed.apply(command))
    report.effects++
    const after=await adapter.snapshot()
    assert.deepEqual(expect(await confirmed.apply(command)).receipt,receipt)
    assert.deepEqual(await adapter.snapshot(),after)
    for(const area of ['session','device']) {
      const bytes=readFileSync(join(adapter.root,path(area)),'utf8')
      assert.ok(bytes.includes('SHALL keep the neighbouring rule.'))
      const present=operation!=='REMOVED' && area===(operation==='MOVED'?'device':'session')
      const name=['RENAMED','MOVED'].includes(operation)?'Idle':'Timer'
      assert.equal(bytes.includes('### Requirement: Timer'),present&&name==='Timer')
      assert.equal(bytes.includes('### Requirement: Idle'),present&&name==='Idle')
      if(present) assert.ok(bytes.includes('SHALL wait '+(operation==='ADDED'?30:60)+' seconds.'))
    }
  }
}

// Локальный имитатор внешней публикации и независимого чтения архива.
export async function publication(root,scenario,api) {
  const {options,put}=project(root)
  const id='publish',base='a'.repeat(40),head='b'.repeat(40)
  const external=scenario==='external'
  const state={data:null,lookups:0,writes:0}
  const source={
    read:()=>structuredClone(state.data),
    time:Date.now,observeTime:(now,floor)=>now>=floor,
    compareAndSwapTimed(expected,prepare){
      if((state.data?.checksum??null)!==expected) return false
      const next=prepare(Date.now())
      if(next) state.data=structuredClone(next)
      return true
    },
    compareAndSwap(expected,next){return source.compareAndSwapTimed(expected,()=>next)}
  }
  const client={authorize:()=>!state.revoked,assess:()=>({result}),
    publish(origin,{before,after},route,files){
      state.writes++
      assert.equal(route.base,base)
      for(const row of after) assert.equal(sha(files[row.path]),row.sha256)
      const paths=[...new Set([...before,...after].map(e=>e.path))].sort()
      const effects=paths.map(path=>({path,before:before.find(e=>e.path===path)?.sha256??null,
        after:after.find(e=>e.path===path)?.sha256??null}))
      state.published={origin,target:route.target,base,merge:head,head,reference:'mr-1',effects,
        integrated:true,reviewed:true,complete:true,activeAbsent:true,diffVerified:true}
      if(state.disconnect) throw Error('LOST_REPLY')
      return {status:'READY',value:{reference:'mr-1'}}
    },
    observe(){
      state.lookups++
      return {status:'READY',value:structuredClone(state.published)}
    }}
  const connect=()=>({...options,publication:client,finishFacts:{criteria:{S:true}},
    ...(external&&{source,projectBinding:{...options.projectBinding,branch:'main'}}),
    archiveFacts:{required:true},outcomeFacts:{result,targetHeads:{main:state.published?head:base}},
    observe:()=>state.revoked?{permissions:{read:false}}:{}})
  put('src/timer','timeout=30')
  const core=api.createPlanStageCore(connect())
  const draft=await apply(core,change(put,id,units))
  const active=await apply(core,{id,action:'activate',expected:draft.stamp})
  const done=await apply(core,{id,action:'finish',unit:'S',expected:active.stamp})
  const input={id,action:'complete',expected:done.stamp}
  return {connect,input,disconnect(){state.disconnect=true},revoke(){state.revoked=true},
    effects:()=>state.writes,lookups:()=>state.lookups,read:path=>readFileSync(join(root,path),'utf8')}
}

export async function external({api,adapter,fault,report}) {
  const {input}=adapter
  const open=()=>api.createPlanStageCore(adapter.connect())
  const {operationId,digest}=expect(await open().preview(input))
  const request={...input,operationId,digest}
  const key={expected:input.expected,operationId,digest}
  await fault('disconnect',adapter)
  expect(await open().apply(request),'UNKNOWN')
  report.effects=await adapter.effects()
  assert.equal(report.effects,1)
  const {receipt}=expect(await open().recover(key))
  assert.match(receipt.sha256,/^[a-f0-9]{64}$/)
  assert.ok(await adapter.lookups()>0)
  assert.deepEqual(expect(await open().apply(request)).receipt,receipt)
  await fault('revoke',adapter)
  for(const reply of [await open().apply(request),await open().recover(key)]) {
    expect(reply,'BLOCKED','PERMISSION_DENIED')
    assert.equal(reply.receipt,undefined)
    assert.equal(reply.bundle,undefined)
  }
  assert.equal(await adapter.effects(),1)
}
