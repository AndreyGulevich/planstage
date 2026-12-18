import {parse} from 'yaml';
import {sha256} from '../hash.mjs';
import {draftPreparation} from './authoring.mjs';
import {specification,scenarioBlocks,areasInProposal,validId,requireSpec} from './specifications.mjs';

import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {safe} from '../../config/roots.mjs';
import {read,replace} from '../../storage/transactions.mjs';
import {recover,transact} from '../store.mjs';
import {decision,filled,hash,own,same,failure} from './common.mjs';
import {validateDelta,planningStatus} from './preparation.mjs';
import {rootIdentity} from './workspace.mjs';
import {check,inspect,openspec,searchRules} from './sources.mjs';
import {deltaCoverage} from './coverage.mjs';

function unavailable(e) {
  const code=/^[A-Z_]+$/.test(e?.message)?e.message:'SOURCE_UNAVAILABLE';
  return failure(code,'Не удалось подготовить изменение требования.',{...e?.detail,
    unknown:['SOURCE_UNAVAILABLE','OUTCOME_UNKNOWN','BUSY','SOURCE_MISSING'].includes(code)});
}

function capabilities(source,client) {
  if(!source) return null;
  const external=source.type==='external';
  return {type:source.type,version:source.version??1,
    operations:source.type==='markdown'?['ADDED','MODIFIED']:['ADDED','MODIFIED','MOVED','RENAMED','REMOVED'],
    write:source.access!==false && source.access?.write!==false && source.write!==false &&
      (!external || (source.write===true && !!client?.apply && !!client?.lookup)),
    exportOnly:source.type==='openspec',scenarios:source.type!=='markdown'};
}

/**
 * @param {{root:string,project?:string,sources?:Record<string,object>,
 *   clients?:Record<string,object>,authorize?:(input:any)=>boolean|Promise<boolean>}} options
 */
export function createRequirements({root,sources={},clients={},authorize,project}) {
  const identity=rootIdentity(root);
  function guard() { check(rootIdentity(root)===identity,'ROOT_CHANGED'); }
  const clientFor=d=>own(clients,d.source);
  const sourceFor=d=>own(sources,d.source);
  const markdownAnchors=source=>source?.type==='markdown'?Object.values(sources)
    .filter(s=>s?.type==='markdown'&&s.path===source.path)
    .flatMap(s=>Object.values(s.anchors??{})):undefined;
  const markdownRevision=source=>source?.type==='markdown'?hash([source,markdownAnchors(source)]):undefined;

  async function snapshot(input) {
    guard();
    const {delta,plan,policy={},facts={},actor,operationId}=input;
    const invalid=validateDelta(delta,plan);
    if(invalid.length) return decision(invalid);
    let sync;
    if(plan) {
      check(plan.requirements?.some(d=>same(d,delta)) && (!project||plan.project===project),'DELTA_BINDING');
      const planning=planningStatus({plan,policy,facts});
      if(planning.structure.status!=='READY') return planning.structure;
      sync=planning.sync.find(item=>item.id===delta.id);
      if(sync.reasons.length) return decision(sync.reasons);
    }
    const source=sourceFor(delta),client=clientFor(delta);
    const capability=capabilities(source,client);
    const state=await inspect(root,source,client,delta,{project,actor,operationId,anchors:markdownAnchors(source)});
    guard();
    const {current,version,patches,coverage,references}=state;
    const {base,proposed}=delta;
    const synchronized=same(current,proposed)&&!state.moving;
    const result={base,current,proposed,capability,sourceRevision:version,patches:synchronized?[]:patches,
      references:references??[],synchronized,coverage,revision:sync?.revision??hash(delta)};
    if(source.type==='external' && source.provider && client?.compare) {
      const request={project,actor,delta,current,expectedVersion:version};
      const comparison=await client.compare(structuredClone(request));
      guard();
      check(comparison?.status!=='BLOCKED','SOURCE_ACCESS');
      check(comparison?.expectedVersion===version&&comparison.synchronized===synchronized,'SOURCE_UNAVAILABLE');
      if(!synchronized && same(current,base) && capability.write && client.preview) {
        const view=await client.preview(structuredClone(request));
        guard();
        check(view?.status!=='BLOCKED','SOURCE_ACCESS');
        check(view?.expectedVersion===version&&filled(view.preview),'SOURCE_UNAVAILABLE');
        result.sourcePreview=view.preview;
      }
    }
    const mapping=source.names??source.anchors;
    if(mapping) result.mapping={[delta.rule]:state.name??own(mapping,delta.rule)};
    result.implementation=deltaCoverage(delta,plan,{policy,type:capability.type,implementation:own(facts.implementations,delta.id),
      checks:facts.checks,now:new Date().toISOString()});
    if(synchronized && delta.operation==='REMOVED' && result.implementation.status!=='READY')
      return {...result,...result.implementation,synchronized:false};
    if(!synchronized && !same(current,base)) return {...failure('RULE_CONFLICT','Правило изменилось после подготовки.'),...result};
    const view=decision([],result);
    if(state.inputs) Object.defineProperty(view,archiveInputs,{value:state.inputs});
    return view;
  }

  async function reconcile(raw) {
    try {
      const input=structuredClone(raw);
      const result=await snapshot(input);
      if(result.status!=='READY') return result;
      if(!result.synchronized)
        return {...result,...failure('SYNC_PENDING','Действующее правило ещё не совпадает с предложенным.')};
      const {delta,plan,actor}=input;
      if(!result.capability.exportOnly||!['RENAMED','MOVED'].includes(delta.operation)) return result;
      guard();
      const {record,version}=openspec(root,sourceFor(delta),delta);
      check(version===result.sourceRevision,'STALE_PREVIEW');
      if(!record||!actor||!authorize) return result;
      // Подтверждение внешнего результата меняет только локальную карту.
      // Отдельный ID сохраняет исход и возможность точного повтора экспорта.
      const {key,raw:before,after}=record;
      const request={project:project??plan?.project??identity,actor,action:'openspec-reconcile',
        operationId:'openspec:'+hash([key,before,after,actor,version])};
      const prepare=()=>({files:{[key]:after},expected:{[key]:before},snapshot:{version},
        recheck:async()=>{
          check(await authorize(structuredClone(input))===true,'WRITE_DENIED');
          guard();
          check(openspec(root,sourceFor(delta),delta).version===version,'STALE_PREVIEW');
          return decision();
        }});
      const view=await transact(root,request,prepare,true);
      if(view.status!=='READY') return view;
      const saved=await transact(root,{...request,digest:view.digest},prepare);
      if(saved.status!=='READY') return saved;
      guard();
      return await snapshot(input);
    } catch(e) { return unavailable(e); }
  }

  async function execute(raw,preview) {
    const input=structuredClone(raw);
    const {delta,actor,operationId,plan,digest}=input;
    try {
      guard();
      const source=sourceFor(delta),client=clientFor(delta);
      const markdown=markdownRevision(source);
      const request={project:project??plan?.project??identity,actor,operationId,action:'requirements',
        identity,source,delta,plan:plan?{id:plan.id,generation:plan.generation}:null,digest};
      if(preview && (!actor||!operationId)) return await snapshot(input);
      check(actor && filled(operationId),'OPERATION_ID');
      if(!preview) check(await authorize?.(structuredClone(input))===true,'WRITE_DENIED');
      guard();
      const inspected=preview?await snapshot(input):undefined;
      if(inspected && (inspected.status!=='READY'||inspected.synchronized)) return inspected;
      const prepare=async()=>{
        const view=inspected??await snapshot(input);
        if(view.status!=='READY') return view;
        const {status,reasons,version,...result}=view;
        if(!preview && !view.synchronized) {
          check(view.capability.write,'SOURCE_READ_ONLY');
          if(delta.operation==='REMOVED' && view.implementation.status!=='READY') return view.implementation;
          if(plan) {
            const state=planningStatus(input);
            check(state.status==='READY' && state.sync.find(s=>s.id===delta.id)?.state==='due','SYNC_PENDING');
          }
        }
        return {result,snapshot:{identity,policy:input.policy,plan,markdown},
          effect:view.synchronized?undefined:async()=>{
            if(await authorize?.(structuredClone(input))!==true) return failure('WRITE_DENIED','Нет права изменить правило.');
            if(view.capability.exportOnly) {
              try {
                guard();
                const current=openspec(root,sourceFor(delta),delta);
                check(current.version===view.sourceRevision&&same(current.patches,view.patches),'STALE_PREVIEW');
              } catch(e) {return unavailable(e);}
            }
            if(markdown) {
              guard();
              if(markdownRevision(sourceFor(delta))!==markdown ||
                  view.patches.some(p=>read(root,p.path)!==p.before))
                return failure('STALE_PREVIEW','Изменились документ или карта якорей.');
            }
            return applyStep({root,client,guard,reconcile},input,view,request);
          }};
      };
      // В журнале остаётся прежний текст правила. Перед его выдачей сам
      // источник должен подтвердить доступ, даже если локальная запись разрешена.
      const readAccess=source?.type==='external'?async()=>{
        await inspect(root,source,client,delta,{project,actor,operationId});
        guard();
        return decision();
      }:undefined;
      let result=await transact(root,request,prepare,preview,readAccess);
      // transact проверил совпадение исходного запроса. Для незавершённого
      // эффекта разрешена только проверка, без повторного вызова apply.
      if(!preview && result.reasons?.[0]?.code==='RECOVERY_REQUIRED') {
        const recovery={project:request.project,actor,operationId,original:request};
        const pending=await recover(root,recovery,undefined,readAccess);
        if(pending.status!=='READY') return pending;
        // После подтверждения эффекта доступ мог исчезнуть на последней
        // проверке. Для pending журналу достаточно завершить фиксацию.
        if(!pending.digest || !['external','pending'].includes(pending.phase)) return result;
        result=await recover(root,{...recovery,digest:pending.digest},async()=>{
          if(source?.type==='external') {
            const outcome=await client?.lookup?.({project:request.project,actor,operationId,fingerprint:hash(request)});
            if(!confirmed(outcome,operationId,hash(request))) return failure('OUTCOME_UNKNOWN','Нет подтверждения записи.',{unknown:true});
          }
          const view=await snapshot(input);
          if(view.status==='READY'&&view.synchronized) return decision([],{synchronized:true,sourceRevision:view.sourceRevision});
          if(view.capability?.exportOnly && view.patches.length && view.patches.every(p=>p.before===p.after))
            return decision([],{synchronized:false,exported:true});
          return failure('OUTCOME_UNKNOWN','Нужна сверка результата.',{unknown:true});
        },readAccess);
      }
      return result.outcome?{...result,synchronized:result.outcome.synchronized}:result;
    } catch(e) { return unavailable(e); }
  }

  /** @param {{source:string,area:string,rule:string,actor?:unknown}} key */
  async function readRule({source,area,rule,actor}) {
    try {
      guard();
      const d={source,area,rule};
      const {current,version,references,coverage}=await inspect(root,sourceFor(d),clientFor(d),d,{project,actor});
      guard();
      return decision([],{current,sourceRevision:version,references:references??[],coverage});
    } catch(e) { return unavailable(e); }
  }

  async function search(input) {
    try {
      guard();
      const matches=await searchRules(root,sourceFor(input),clientFor(input),input);
      guard();
      return decision([],{matches});
    } catch(e) { return unavailable(e); }
  }

  return {search,preview:input=>execute(input,true),apply:input=>execute(input,false),reconcile,
    read:readRule,resolve:readRule,capabilities:id=>capabilities(own(sources,id),own(clients,id))};
}

// Внутренние пути сверки не входят в публичный результат preview.
export const archiveInputs=Symbol('archiveInputs');

export function confirmed(response,operationId,fingerprint) {
  return response?.status==='applied' && (response.operationId==null||response.operationId===operationId) &&
    (response.fingerprint==null||response.fingerprint===fingerprint);
}

export async function applyStep({root,client,guard,reconcile},input,view,request) {
  const {delta,actor,operationId}=input;
  try {
    guard();
    if(view.capability.type==='external') {
      const response=await client.apply({project:request.project,actor,operationId,delta,
        expectedVersion:view.sourceRevision,...(view.sourcePreview&&{preview:view.sourcePreview}),fingerprint:hash(request)});
      if(['conflict','denied','BLOCKED'].includes(response?.status)) return failure('SOURCE_CONFLICT','Источник отклонил изменение.');
      if(!confirmed(response,operationId,hash(request))) return failure('OUTCOME_UNKNOWN','Нет подтверждения записи.',{unknown:true});
    } else {
      const checkFiles=()=>{
        guard();
        for(const {path,before,after} of view.patches) {
          const current=read(root,path);
          check(current===before||current===after,'MANUAL_CONFLICT');
        }
      };
      checkFiles();
      for(const {path,before,after} of view.patches) {
        if(before===after) continue;
        mkdirSync(dirname(safe(root,path)),{recursive:true});
        replace(root,path,before,after,checkFiles);
      }
      checkFiles();
      check(view.patches.every(p=>read(root,p.path)===p.after),'OUTCOME_UNKNOWN');
      if(view.capability.exportOnly) return decision([],{synchronized:false,exported:true});
    }
    const result=await reconcile(input);
    if(result.status!=='READY'||!result.synchronized) return failure('OUTCOME_UNKNOWN','Нужна повторная сверка.',{unknown:true});
    return decision([],{synchronized:true,sourceRevision:result.sourceRevision});
  } catch {
    return failure('OUTCOME_UNKNOWN','Ответ не получен. Нужна повторная сверка.',{unknown:true});
  }
}

const fingerprint=block=>block==null?null:sha256(block);
const scenarios=block=>scenarioBlocks(block).map(({name,text})=>({name,sha256:sha256(text)}));
const specPath=area=>'openspec/specs/'+area+'/spec.md';

function checkAddress(area,areas) {
  let prefix='';
  for(const segment of area.split('/')) {
    prefix+=segment+'/';
    const folded=prefix.toLowerCase();
    requireSpec(validId(segment) && !segment.endsWith('.') && (areas.get(folded)??prefix)===prefix,'SPEC_ALIAS',{area});
    areas.set(folded,prefix);
  }
}

// Как поиск, так и чтение по полному адресу используют разбор из сравнения.
/** @param {Iterable<[string,string]>} contents
 * @param {{area?:string,name?:string}} [query] */
export function findSpecRules(contents,query={}) {
  const {area,name}=query;
  const matches=[],areas=new Map();
  try {
    if(area!==undefined) checkAddress(area,areas);
    for(const [path,text] of contents) {
      const current=/^openspec\/specs\/(.+)\/spec\.md$/.exec(path)?.[1];
      if(!current) continue;
      checkAddress(current,areas);
      if(area!==undefined && area!==current) continue;
      for(const row of specification(text,current,false).rules.values())
        if(name===undefined || name===row.name) matches.push(row);
    }
    return {status:'READY',value:matches};
  } catch(error) {
    return error.result??{status:'UNKNOWN',reasons:[{code:'SPEC_UNAVAILABLE',message:'Не удалось прочитать спецификации.'}]};
  }
}

function readSnapshot(id,files,contents) {
  requireSpec(validId(id)&&id!=='archive','CHANGE_NAME');
  const root='openspec/changes/'+id+'/',local=new Map(),deltas=new Map(),paths=new Map();
  const areas=new Map(),optional=[],manifest=new Set();
  for(const {path,sha256:expected} of files) {
    manifest.add(path);
    const draft=/^openspec\/changes\/([^/]+)\/specs\/(.+)\/spec\.md$/.exec(path);
    if(draft && draft[1].toLowerCase()!==id.toLowerCase()) {
      if(draft[1]!=='archive') optional.push({path,expected,area:draft[2],change:draft[1]});
      continue;
    }
    const address=/^openspec\/(?:changes\/[^/]+\/)?specs\/(.+)\/spec\.md$/.exec(path)?.[1];
    if(address) checkAddress(address,areas);
    requireSpec(path.normalize('NFC')===path && !/[\\\x00-\x1f:]/.test(path) &&
      path.split('/').every(part=>part && part!=='.' && part!=='..'),'SPEC_PATH',{path});
    requireSpec(!paths.has(path.toLowerCase()),'SPEC_ALIAS',{path});
    paths.set(path.toLowerCase(),path);
    const text=contents.get(path);
    requireSpec(typeof text==='string','SPEC_UNAVAILABLE',{path},'UNKNOWN');
    requireSpec(sha256(text)===expected,'SPEC_CHANGED',{path});
    if(path.startsWith(root)) local.set(path.slice(root.length),text);
  }
  requireSpec([...contents.keys()].every(path=>manifest.has(path)),'SPEC_MANIFEST');
  const meta=parse(local.get('.openspec.yaml')??'{}')??{};
  requireSpec(typeof meta==='object' && !Array.isArray(meta) &&
    ['skip_specs','retire_capabilities'].every(k=>!(k in meta)||typeof meta[k]==='boolean') &&
    (!meta.skip_specs && !meta.retire_capabilities || filled(meta.schema)||filled(meta.preset)),'CHANGE_METADATA');
  for(const [path,text] of local) {
    if(!path.startsWith('specs/')) continue;
    requireSpec(meta.skip_specs!==true,'SKIP_SPECS',{path});
    if(!path.endsWith('/spec.md')) continue;
    const area=path.slice(6,-8);
    requireSpec(area && area.split('/').every(validId),'SPEC_PATH',{path});
    deltas.set(area,specification(text,area,true));
  }
  const overview={drafts:[],partial:false};
  for(const {path,expected,area,change} of optional) {
    try {
      const text=contents.get(path);
      requireSpec(validId(change) && typeof text==='string' && sha256(text)===expected,'DRAFT_UNAVAILABLE');
      checkAddress(area,new Map(areas));
      if(!deltas.has(area)) continue;
      const {rules}=specification(text,area,true);
      overview.drafts.push({area,change,rules,sha256:expected});
    } catch {overview.partial=true;}
  }
  return {local,deltas,meta,paths,root,overview};
}

function checkAreas(plan,{local,deltas,meta}) {
  const claimed=(plan.preparation?.areas??[]).map(r=>r.area);
  const declared=draftPreparation(local).areas.map(r=>r.area);
  const named=areasInProposal(local.get('proposal.md')??'');
  const promised=named.length?named:declared;
  const missing=[...new Set([...promised,...claimed,...declared])].filter(a=>!deltas.has(a));
  const extra=[...deltas.keys()].filter(a=>!claimed.includes(a)||!promised.includes(a));
  requireSpec(!missing.length&&!extra.length&&[named,claimed,declared].every(list=>new Set(list).size===list.length),
    'SPEC_AREAS',{missing,extra});
  requireSpec(deltas.size || meta.skip_specs===true && filled(plan.noDeltaReason),'SKIP_SPECS');
}

function overlapsFor(view,{drafts,partial}) {
  const overlaps=[];
  for(const {change,area,rules,sha256} of drafts) {
    if(area!==view.area) continue;
    try {
      for(const row of rules.values()) {
        const common=scenarios(row.block).map(s=>s.name).filter(name=>view.scenarios.some(s=>s.name===name));
        overlaps.push({change,name:row.name,scenarios:common,sha256,
          sameRule:[row.name,row.toName].some(n=>n && (n===view.name||n===view.toName))});
      }
    } catch {partial=true;}
  }
  return {overlaps,partial};
}

function compareRule(row,operation,current,accepted) {
  const {id,area,rule,name,toName}=row;
  const detail={id,area,rule,name};
  requireSpec(operation && operation.operation===row.operation && operation.toName===toName,'DELTA_BINDING',detail);
  const prior=current.get(name)?.block??null;
  const before=fingerprint(prior);
  if(accepted) requireSpec(['id','area','rule','name','operation','toName'].every(k=>row[k]===accepted[k]),
    'DELTA_BINDING',detail);
  if(row.operation==='ADDED') requireSpec(!prior,'RULE_OCCUPIED',detail);
  else requireSpec(prior,'RULE_MISSING',detail);
  let result=operation.block;
  if(row.operation==='RENAMED') {
    requireSpec(!current.has(toName),'RULE_OCCUPIED',detail);
    requireSpec(prior.includes('\n'),'RULE_INCOMPLETE',detail);
    result='### Requirement: '+toName+prior.slice(prior.indexOf('\n'));
  }
  if(row.operation==='REMOVED') {
    for(const label of ['Reason','Migration']) requireSpec(
      new RegExp('^\\*\\*'+label+'\\*\\*:[ \\t]*\\S','mi').test(result),'REMOVAL_DETAILS',detail);
    result=null;
  }
  const proposed=fingerprint(result);
  const base=accepted?accepted.base:before;
  const previous=scenarios(prior),next=scenarios(result);
  const view={...detail,operation:row.operation,toName,base,current:before,proposed,
    baseScenarios:accepted?.baseScenarios??previous,scenarios:next,conflict:before!==base&&before!==proposed};
  requireSpec(!view.conflict,'RULE_CONFLICT',{...view,currentScenarios:previous});
  requireSpec(!accepted || accepted.proposed===proposed,'DELTA_CHANGED',detail);
  if(row.operation==='MODIFIED') {
    const lost=previous.filter(s=>!next.some(n=>n.name===s.name)).map(s=>s.name);
    requireSpec(!lost.length,'SCENARIO_LOST',{...detail,scenarios:lost});
  }
  requireSpec(!result || next.length,'SCENARIO_REQUIRED',detail);
  return view;
}

function checkRemovals(plan,views,{moves=[],retirements=[]},retired,snapshot,contents) {
  for(const {from,to} of moves) {
    const old=views.find(v=>v.id===from),target=views.find(v=>v.id===to);
    requireSpec(old?.operation==='REMOVED' && target?.operation==='ADDED' && old.area!==target.area &&
      old.rule===target.rule && !old.move && !target.move && old.current===target.proposed,'MOVE_INVALID',{from,to});
    old.move=to;
    target.move=from;
  }
  for(const view of views.filter(v=>v.operation==='REMOVED')) {
    const row=plan.requirements.find(r=>r.id===view.id);
    requireSpec(view.move ? !row.absenceCheck : validId(row.absenceCheck)&&row.checks?.includes(row.absenceCheck)&&
      plan.checks?.some(c=>c.id===row.absenceCheck),'ABSENCE_CHECK',{id:view.id});
  }
  requireSpec(retired.length===retirements.length && (!retired.length || snapshot.meta.retire_capabilities===true) &&
    retired.every(({path,sha256})=>retirements.some(r=>r?.path===path && r.sha256===sha256 && r.consent===true && filled(r.saved) &&
      r.saved.startsWith(snapshot.root) && !r.saved.startsWith(snapshot.root+'specs/') &&
      contents.get(r.saved)?.includes(contents.get(path)))),'RETIRE_CONSENT',{retired});
}

/**
 * Вход — полный проверенный снимок файлов относительно хранилища. Основания
 * из согласованной редакции и согласия передаются клиентом вне stages.yaml.
 * @param {import('../types.js').CorePlan} plan
 * @param {import('../types.js').Entry[]} files
 * @param {ReadonlyMap<string,string>} contents
 * @param {import('../types.js').DeltaProofs} [proofs]
 * @returns {import('../types.js').CoreOperationResult<import('../types.js').DeltaView[]>}
 */
export function compareDeltas(plan,files,contents,proofs={}) {
  try {
    const snapshot=readSnapshot(plan.id,files,contents);
    checkAreas(plan,snapshot);
    const rows=plan.requirements??[],views=[],retired=[];
    requireSpec(rows.every(r=>validId(r.id)&&validId(r.rule)) && new Set(rows.map(r=>r.id)).size===rows.length,
      'DELTA_BINDING');
    if(proofs.accepted) requireSpec(proofs.accepted.length===rows.length &&
      rows.every(row=>proofs.accepted.some(v=>v.id===row.id)),'DELTA_BASIS',{},'UNKNOWN');
    for(const [area,delta] of snapshot.deltas) {
      const path=specPath(area),text=contents.get(path);
      requireSpec((snapshot.paths.get(path.toLowerCase())??path)===path,'SPEC_ALIAS',{path});
      const {rules,purpose}=specification(text??'',area,false);
      if(text===undefined) requireSpec(delta.purpose.length>=50 && !/^(?:TBD|TODO)\b/i.test(delta.purpose),'PURPOSE',{area});
      const ids=new Set();
      let count=rules.size;
      for(const operation of delta.rules.values()) {
        const matches=rows.filter(r=>r.area===area&&r.name===operation.name);
        requireSpec(matches.length===1 && !ids.has(matches[0].rule),'DELTA_BINDING',{area,name:operation.name});
        const [row]=matches;
        ids.add(row.rule);
        const view=compareRule(row,operation,rules,proofs.accepted?.find(v=>v.id===row.id));
        views.push({...view,...overlapsFor(view,snapshot.overview)});
        count+=row.operation==='ADDED'?1:row.operation==='REMOVED'?-1:0;
      }
      if(!count) retired.push({path,purpose,sha256:sha256(text),text});
    }
    requireSpec(views.length===rows.length,'DELTA_BINDING');
    checkRemovals(plan,views,proofs,retired,snapshot,contents);
    return {status:'READY',value:views};
  } catch(error) {
    return error.result??{status:'BLOCKED',reasons:[{code:'DELTA_INVALID',message:'Проверьте структуру дельт и метаданные OpenSpec.'}]};
  }
}
