import {safe} from '../../config/roots.mjs';
import {parseDocument} from 'yaml';
import {headings,normalize,requirementsIn,directories,validId,uniqueSpecName} from './specifications.mjs';
export {requirementsIn} from './specifications.mjs';
import {privateKey,storedText} from '../store.mjs';
import {read} from '../../storage/transactions.mjs';
import {filled,own,hash,same} from './common.mjs';

export function check(value,code,detail={}) {
  if(!value) throw Object.assign(Error(code),{detail});
}
function item(path,before,after) { return {path,before,after}; }
const unique=values=>new Set(values).size===values.length;
function validRule(rule) {
  check(rule && [rule.id,rule.area,rule.text].every(filled)&&Array.isArray(rule.scenarios)&&rule.scenarios.length
    && rule.scenarios.every(s=>[s.id,s.when,s.then].every(filled)) && unique(rule.scenarios.map(s=>s.id)),'INVALID_RULE');
}

function validateRuleChange(delta) {
  const {base,proposed,operation,area,rule,toArea,toName}=delta;
  for(const [value,scope] of [[base,area],[proposed,toArea??area]]) if(value!=null) {
    validRule(value);
    check(value.area===scope&&value.id===rule,'RULE_KEY');
  }
  if(operation==='MOVED') check(same({...base,area:toArea},proposed),'MOVE_BEHAVIOR');
  if(operation==='RENAMED') check(same({...base,name:toName},proposed)&&toName!==base.name,'RENAME_BEHAVIOR');
  if(operation==='MODIFIED') {
    check(!toArea && base.name===proposed.name,'RULE_KEY');
    const missing=base.scenarios.filter(s=>!proposed.scenarios.some(p=>p.id===s.id)).map(s=>s.id);
    check(missing.every(id=>delta.removedScenarios?.includes(id)),'SCENARIO_LOSS',{scenarios:missing});
  }
}

function native(root,source,d,overlay) {
  const {path}=source;
  const before=overlay?.get(path)??read(root,path);
  check(before!==null || d.operation==='ADDED','SOURCE_MISSING');
  const doc=parseDocument(before??'rules: []\n');
  check(!doc.errors.length,'INVALID_RULE_DOCUMENT');
  const {rules}=doc.toJS({maxAliasCount:0})??{};
  check(Array.isArray(rules),'INVALID_RULE_DOCUMENT');
  for(const rule of rules) validRule(rule);
  check(unique(rules.map(r=>hash([r.area,r.id]))),'RULE_AMBIGUOUS');
  const index=area=>rules.findIndex(r=>r.id===d.rule&&r.area===area);
  const old=index(d.area),target=d.operation==='MOVED'?index(d.toArea):-1;
  check(old<0||target<0,'RULE_OCCUPIED');
  const current=rules[old]??rules[target]??null;
  const references=rules.filter(r=>r.refs?.some(ref=>ref.area===d.area && ref.id===d.rule));
  const result={current,version:hash(before),references:references.map(r=>({id:r.id,area:r.area})),rules,patches:[]};
  if(!d.operation) return result;
  validateRuleChange(d);
  if(d.operation==='REMOVED') check(!references.length,'RULE_REFERENCED');
  if(!same(current,d.base)||same(current,d.proposed)) return result;
  if(d.operation==='REMOVED') {
    doc.deleteIn(['rules',old]);
  } else {
    if(d.operation==='MOVED') {
      rules.forEach((rule,n)=>rule.refs?.forEach((ref,i)=>{
        if(ref.area===d.area && ref.id===d.rule) doc.setIn(['rules',n,'refs',i,'area'],d.toArea);
      }));
    }
    if(old<0) doc.addIn(['rules'],d.proposed);
    else {
      for(const field of Object.keys(current)) if(!Object.hasOwn(d.proposed,field)) doc.deleteIn(['rules',old,field]);
      for(const [field,value] of Object.entries(d.proposed)) if(!same(current[field],value)) doc.setIn(['rules',old,field],value);
    }
  }
  const text=doc.toString({lineWidth:0});
  const after=(before?.startsWith('\uFEFF')?'\uFEFF':'')+text.replace(/\n/g,before?.includes('\r\n')?'\r\n':'\n');
  return {...result,patches:[item(path,before,after)]};
}

// Проверяем тот же документ, который прочитает следующий шаг. Разбор одной
// вставки не видит поглощённого заголовка или нового дубликата у соседа.
function validateMarkdownChange(before,after,{nodes,anchor,anchors,proposed,start,end}) {
  const shift=after.length-before.length;
  check(before.slice(0,start)===after.slice(0,start)&&before.slice(end)===after.slice(end+shift),'MARKDOWN_RANGE');
  const next=headings(after);
  const matches=next.filter(n=>n.title===anchor);
  check(matches.length===1,'ANCHOR_AMBIGUOUS');
  const [target]=matches;
  check(normalize(after.slice(target.body,target.end))===proposed,'MARKDOWN_OPERATION');
  const previous=nodes.find(n=>n.title===anchor);
  if(previous) check(target.from===previous.from && target.end===previous.end+shift,'MARKDOWN_RANGE');
  else check(target.from>=start && target.depth===2,'ANCHOR_MISSING');

  const mapped=new Set(anchors);
  const counts=rows=>{
    const totals=new Map();
    for(const n of rows) totals.set(n.title,(totals.get(n.title)??0)+1);
    return totals;
  };
  const old=counts(nodes),updated=counts(next);
  for(const title of mapped) if(title!==anchor)
    check(old.get(title)===updated.get(title),'ANCHOR_CHANGED');
  const positions=new Map(next.map(n=>[n.from,n]));
  for(const n of nodes) {
    if(n.title===anchor) continue;
    if(old.get(n.title)===1) check((updated.get(n.title)??0)<=1,'ANCHOR_AMBIGUOUS');
    // Свободные подзаголовки внутри заменяемого тела принадлежат ему.
    if(n.from>=start && n.from<end && !mapped.has(n.title)) continue;
    const neighbor=positions.get(n.from+(n.from>=end?shift:0));
    check(neighbor?.title===n.title&&neighbor.depth===n.depth,'ANCHOR_MISSING');
    if(mapped.has(n.title)) {
      check(updated.get(n.title)===1,'ANCHOR_AMBIGUOUS');
      check(normalize(before.slice(n.body,n.end))===normalize(after.slice(neighbor.body,neighbor.end)),'MARKDOWN_RANGE');
    }
  }
}

function markdown(root,source,d,overlay,anchors=Object.values(source.anchors??{})) {
  const path=source.path,before=overlay?.get(path)??read(root,path),anchor=own(source.anchors,d.rule);
  check(before!==null && filled(anchor) && !/[\r\n]/.test(anchor),'ANCHOR_MISSING');
  check(unique(Object.values(source.anchors)),'ANCHOR_AMBIGUOUS');
  const nodes=headings(before),matches=nodes.filter(h=>h.title===anchor);
  function patch(after,start,end) {
    validateMarkdownChange(before,after,{nodes,anchor,anchors,proposed:d.proposed,start,end});
    return item(path,before,after);
  }
  if(d.operation==='ADDED' && !matches.length) {
    check(filled(d.proposed)&&normalize(d.proposed)===d.proposed&&!headings(d.proposed).some(n=>n.depth<=2),'MARKDOWN_OPERATION');
    const nl=before.includes('\r\n')?'\r\n':'\n';
    const gap=!before||before.endsWith(nl+nl)?'':before.endsWith(nl)?nl:nl+nl;
    const after=before+gap+'## '+anchor+nl+d.proposed.replaceAll('\n',nl)+nl;
    return {current:null,version:hash(before),patches:[patch(after,before.length,before.length)],coverage:'unstructured'};
  }
  check(matches.length===1,'ANCHOR_AMBIGUOUS');
  const {body,end,depth}=matches[0];
  const raw=before.slice(body,end),current=raw.trim().replaceAll('\r\n','\n');
  const result={current,version:hash(before),patches:[],coverage:'unstructured'};
  if(!d.operation || d.operation==='ADDED') return result;
  check(d.operation==='MODIFIED'&&filled(current)&&filled(d.proposed)&&normalize(d.proposed)===d.proposed&&!headings(d.proposed).some(n=>n.depth<=depth),'MARKDOWN_OPERATION');
  const replacement=d.proposed.replace(/\r?\n/g,before.includes('\r\n')?'\r\n':'\n');
  const start=body+raw.indexOf(raw.trim());
  const stop=start+raw.trim().length;
  return {...result,patches:[patch(before.slice(0,start)+replacement+before.slice(stop),start,stop)]};
}

export function scenarios(text) {
  if(!text) return [];
  const nodes=headings(text);
  check(nodes[0]?.from===0 && nodes[0]?.depth===3 && !nodes.slice(1).some(n=>n.depth<=3),'OPENSPEC_STRUCTURE');
  const list=nodes.filter(h=>h.depth===4&&h.title.startsWith('Scenario: '));
  const names=list.map(h=>h.title.slice(10).trim());
  check(names.length && unique(names) && names.every(filled) && list.every(h=>{
    const body=text.slice(h.body,h.end);
    return /\b(WHEN|GIVEN)\b/.test(body) && /\bTHEN\b/.test(body);
  }),'OPENSPEC_SCENARIOS');
  return names;
}

function activeRenames(text) {
  const pairs=[];
  const used=new Set();
  if(!text) return pairs;
  for(const section of headings(text).filter(h=>h.depth===2&&h.title==='RENAMED Requirements')) {
    let from;
    for(const line of text.slice(section.body,section.end).split('\n')) {
      const match=line.match(/^\s*[-*+]?\s*(FROM|TO):\s*`?###\s*Requirement:\s*(.+?)`?\s*$/);
      if(!match) continue;
      const [,kind,name]=match;
      check(filled(name)&&((kind==='FROM')===!from),'OPENSPEC_STRUCTURE');
      if(kind==='FROM') from=name;
      else {
        check(from!==name&&!used.has(from)&&!used.has(name),'RULE_AMBIGUOUS');
        used.add(from);
        used.add(name);
        pairs.push({operation:'RENAMED',from,name});
        from=undefined;
      }
    }
    check(!from,'OPENSPEC_STRUCTURE');
  }
  return pairs;
}

// Одна локальная карта на источник, независимо от редакции names в настройках.
// Изменения попадают сюда только при сверке с действующими спецификациями.
function ruleNames(root,source,id) {
  check(source.version==='2.4.1','OPENSPEC_VERSION');
  const binding={id,path:source.path,version:source.version};
  const key=privateKey('openspec',binding),raw=storedText(root,key);
  const {checksum,...history}=raw===null?{version:1,binding,entries:[]}:JSON.parse(raw);
  check(history.version===1&&same(history.binding,binding)&&Array.isArray(history.entries)&&
    (raw===null||checksum===hash(history)),'OPENSPEC_HISTORY');
  return {key,raw,history,names:resolvedNames(source,history.entries)};
}

function resolvedNames(source,entries) {
  const names=new Map();
  for(const [rule,name] of Object.entries(source.names??{})) {
    check(filled(name)&&!/[\r\n]/.test(name),'OPENSPEC_KEY');
    const address=resolveRuleName(source,rule,entries);
    check(!names.has(address.name),'RULE_AMBIGUOUS');
    names.set(address.name,{...address,id:rule});
  }
  check(unique(Object.values(source.names??{})),'RULE_AMBIGUOUS');
  return names;
}

function resolveRuleName(source,rule,history) {
  const name=own(source.names,rule);
  const entries=history.filter(entry=>entry.rule===rule);
  const previous=entries.map(entry=>entry.from);
  const current=entries.at(-1)?.to??{name};
  check(current.name===name||previous.some(p=>p.name===name),'OPENSPEC_KEY');
  return {...current,previous};
}

// Несколько сверок в одном complete могут пополнять одну карту.
export function stageRuleName({files,expected},{key,raw,after},source) {
  if(Object.hasOwn(files,key)) {
    check(expected[key]===raw,'STALE_PREVIEW');
    const {checksum,...updated}=JSON.parse(files[key]);
    const entry=JSON.parse(after).entries.at(-1);
    check(!updated.entries.slice(raw?JSON.parse(raw).entries.length:0)
      .some(previous=>previous.rule===entry.rule),'RULE_AMBIGUOUS');
    updated.entries.push(entry);
    // Проверяем всю новую карту так же, как при последующем чтении.
    resolvedNames(source,updated.entries);
    after=JSON.stringify({...updated,checksum:hash(updated)});
  }
  expected[key]=raw;
  files[key]=after;
}

export function openspec(root,source,d) {
  validatePath(root,source);
  const {key,raw,history,names}=ruleNames(root,source,d.source);
  const address=resolveRuleName(source,d.rule,history.entries);
  check(filled(address.name)&&validId(d.area)&&(!d.toArea||validId(d.toArea)),'OPENSPEC_KEY');
  const moved=d.operation==='MOVED',renamed=d.operation==='RENAMED';
  const area=d.operation?d.area:address.area??d.area;
  if(!d.operation&&area!==d.area) check(address.previous.some(p=>p.area===d.area),'OPENSPEC_KEY');
  const name=renamed?requirementsIn(d.base)[0]?.name:address.name;
  const from={area,name},to={area:moved?d.toArea:area,name:renamed?d.toName:name};
  const atOrigin=address.name===name&&(!address.area||address.area===area);
  const atTarget=address.name===to.name&&(!address.area||address.area===to.area);
  // При первой сверке настройки могли уже перейти на новое имя. После
  // фиксации истории сверяем оба конца последнего перехода.
  check(filled(name)&&(atOrigin||atTarget&&(!address.area||same(address.previous.at(-1),from))),'OPENSPEC_KEY');
  if(renamed) {
    check(name!==to.name&&!/[\r\n`]/.test(name+to.name),'OPENSPEC_KEY');
    check([name,to.name].every(n=>!names.has(n)||names.get(n).id===d.rule),'RULE_OCCUPIED');
  }
  const paths=area=>source.path+'/specs/'+area+'/spec.md';
  const base=read(root,paths(area));
  const dest=moved?read(root,paths(d.toArea)):base;
  function find(text,id) {
    if(text===null) return null;
    const areas=headings(text).filter(n=>n.depth===2&&n.title==='Requirements');
    check(areas.length===1,'OPENSPEC_STRUCTURE');
    const found=requirementsIn(text).filter(n=>n.name===id && n.from>areas[0].from&&n.from<areas[0].end);
    check(found.length<=1,'RULE_AMBIGUOUS');
    return found[0]?.block??null;
  }
  const old=find(base,name),target=moved||renamed?find(dest,renamed?d.toName:name):null;
  check(!old||!target,'RULE_OCCUPIED');
  const uniqueness=!address.area&&{path:source.path+'/specs',name:address.name,areas:moved?[area,d.toArea]:[area]};
  if(uniqueness) check(uniqueSpecName(root,uniqueness),'RULE_AMBIGUOUS');
  const current=old??target;
  const specification=hash([source,base,dest]);
  const inputs=[{path:key,local:true,digest:hash(raw)},{path:paths(area),digest:hash(base)}];
  if(uniqueness) inputs.push({uniqueness});
  if(moved) inputs.push({path:paths(d.toArea),digest:hash(dest)});
  const result={current,version:hash([specification,raw]),specification,inputs,patches:[],exportOnly:true,name:address.name};
  if(!d.operation) return {...result,current:current===null?null:{id:d.rule,area,name,block:current}};
  if(moved||renamed) {
    check(!old||atOrigin,'OPENSPEC_KEY');
    if(!old&&target===d.proposed&&(!address.area||!atTarget)) {
      const updated={...history,entries:[...history.entries,{rule:d.rule,from,to}]};
      result.record={key,raw,after:JSON.stringify({...updated,checksum:hash(updated)})};
      result.name=to.name;
    }
  }
  check(validId(d.id)&&d.id!=='archive','OPENSPEC_CHANGE');
  const previous=scenarios(d.base),after=scenarios(d.proposed);
  if(d.operation==='MODIFIED') {
    const missing=previous.filter(s=>!after.includes(s));
    check(!missing.length,'OPENSPEC_SCENARIO_LOSS',{rule:d.rule,scenarios:missing});
  }
  if(d.proposed) {
    check(requirementsIn(d.proposed)[0]?.name===(renamed?d.toName:name)&&/\b(SHALL|MUST)\b/.test(d.proposed),'OPENSPEC_REQUIREMENT');
  }
  if(moved) check(d.base===d.proposed,'MOVE_BEHAVIOR');
  if(renamed) check(d.base.replace('### Requirement: '+name,'### Requirement: '+d.toName)===d.proposed,'RENAME_BEHAVIOR');
  if(!old && (moved||renamed) && !target) check(false,'RULE_MISSING');
  if(!moved && same(current,d.proposed) || moved && !old && target===d.proposed) return result;
  const patch=(area,operation,body)=>{
    const path=source.path+'/changes/'+d.id+'/specs/'+area+'/spec.md';
    const before=read(root,path),after='## '+operation+' Requirements\n\n'+body+'\n';
    check(before===null||before===after,'OPENSPEC_ACTIVE_CONFLICT',{path});
    inputs.push({path,digest:hash(before)});
    result.patches.push(item(path,before,after));
  };
  if(moved||d.operation==='REMOVED') {
    check(!/[\r\n]/.test(d.reason+(d.transition??'')),'OPENSPEC_STRUCTURE');
    patch(d.area,'REMOVED','### Requirement: '+name+'\n**Reason**: '+d.reason+'\n**Migration**: '+(moved?'See '+d.toArea:d.transition));
    if(moved) patch(d.toArea,'ADDED',d.proposed);
  } else if(renamed) patch(d.area,'RENAMED','- FROM: `### Requirement: '+name+'`\n- TO: `### Requirement: '+d.toName+'`');
  else patch(d.area,d.operation,d.proposed);
  return {...result,moving:moved && !!old};
}

function validatePath(root,source) {
  check(source?.access!==false&&source?.access?.read!==false,'SOURCE_ACCESS');
  if(!source || source.type==='external') return;
  try {
    safe(root,source.path);
    check(!/^\.planstage(?:\/|$)/i.test(source.path),'SOURCE_PATH');
  } catch { check(false,'SOURCE_PATH'); }
}

async function readExternal(client,d,context) {
  check(client?.read,'SOURCE_UNAVAILABLE');
  const value=await client.read({...context,source:d.source,area:d.area,rule:d.rule,operation:d.operation,toArea:d.toArea});
  check(!['BLOCKED','denied'].includes(value?.status),'SOURCE_ACCESS');
  check(value?.status==null || value.status==='READY','SOURCE_UNAVAILABLE');
  check(value?.version!=null && value.current!==undefined,'SOURCE_UNAVAILABLE');
  if(value.current!==null) {
    validRule(value.current);
    check(value.current.id===d.rule && (value.current.area===d.area ||
      (d.operation==='MOVED' && value.current.area===d.toArea)),'RULE_KEY');
  }
  return value;
}

// Для выдачи истории нужна актуальная видимость источника, но не
// совпадение текущего текста с редакцией завершённого действия.
export async function authorizeSourceRead(root,source,client,d,context) {
  validatePath(root,source);
  if(source.type==='external') await readExternal(client,d,context);
}

export async function inspect(root,source,client,d,context) {
  validatePath(root,source);
  switch(source?.type) {
    case 'native': return native(root,source,d,context?.overlay);
    case 'markdown': return markdown(root,source,d,context?.overlay,context?.anchors);
    case 'openspec': return openspec(root,source,d);
    case 'external': {
      const value=await readExternal(client,d,context);
      if(d.operation) validateRuleChange(d);
      if(d.operation==='REMOVED') check(!value.references?.length,'RULE_REFERENCED');
      return {current:value.current,version:value.version,patches:[],references:value.references??[]};
    }
    default: check(false,'SOURCE_UNKNOWN');
  }
}

export async function searchRules(root,source,client,input) {
  validatePath(root,source);
  const {query='',area,active=false}=input;
  const matches=[];
  if(source?.type==='external') {
    check(client?.search,'SOURCE_UNAVAILABLE');
    return await client.search(input);
  }
  if(source?.type==='native') {
    matches.push(...native(root,source,{}).rules);
  } else if(source?.type==='markdown') {
    for(const [id,anchor] of Object.entries(source.anchors??{})) {
      matches.push({id,area,anchor,text:markdown(root,source,{rule:id}).current});
    }
  } else if(source?.type==='openspec') {
    const {names}=ruleNames(root,source,input.source);
    const byName=(scope,name)=>{
      const row=names.get(name);
      return !row?.area||row.area===scope?row?.id:undefined;
    };
    const physical=new Map();
    function scan(path,change) {
      const removed=[],added=[];
      for(const scope of directories(root,path+'/specs')) {
        const text=read(root,path+'/specs/'+scope+'/spec.md');
        const blocks=requirementsIn(text);
        check(unique(blocks.map(row=>row.name)),'RULE_AMBIGUOUS');
        const sections=change&&text?headings(text).filter(h=>h.depth===2):[];
        for(const {name,block,from} of blocks) {
          const row={id:byName(scope,name)??null,area:scope,name,block,change};
          matches.push(row);
          if(!change) {
            physical.set(hash([scope,name]),block);
            const address=names.get(name);
            if(address&&!address.previous.length) {
              check(!address.area,'RULE_AMBIGUOUS');
              address.area=scope;
            }
          } else {
            const section=sections.find(h=>h.from<from&&h.end>from)?.title;
            if(section==='REMOVED Requirements') removed.push(row);
            if(section==='ADDED Requirements') added.push(row);
          }
        }
        if(change) for(const pair of activeRenames(text)) {
          const before=byName(scope,pair.from),after=byName(scope,pair.name);
          check(!before||!after||before===after,'RULE_OCCUPIED');
          check(!physical.has(hash([scope,pair.from]))||!physical.has(hash([scope,pair.name])),'RULE_OCCUPIED');
          matches.push({id:before??after??null,area:scope,...pair,change});
        }
      }
      // Перенос в OpenSpec — только парные REMOVED и ADDED в одном
      // изменении с точным указанием области и сохранённым поведением.
      for(const old of removed) {
        const destination=old.block.match(/^\*\*Migration\*\*: See ([A-Za-z0-9._-]+)$/m)?.[1];
        const target=added.find(row=>row.area===destination&&row.name===old.name);
        if(!target||target.area===old.area) continue;
        const original=physical.get(hash([old.area,old.name]));
        const current=physical.get(hash([target.area,target.name]));
        check(!original||!current,'RULE_OCCUPIED');
        check(target.block===(original??current),'MOVE_BEHAVIOR');
        check(!old.id||!target.id||old.id===target.id,'RULE_AMBIGUOUS');
        target.id=old.id=old.id??target.id;
      }
    }
    scan(source.path);
    if(active) for(const change of directories(root,source.path+'/changes')) {
      if(change!=='archive') scan(source.path+'/changes/'+change,change);
    }
  } else check(false,'SOURCE_UNKNOWN');
  return matches.filter(r=>(!area||r.area===area)&&JSON.stringify(r).toLowerCase().includes(query.toLowerCase()));
}

export function materialContent(text,template="") {
  const body=value=>value.replace(/<!--[\s\S]*?-->/g,"").replace(/^`{3}yaml planstage[\s\S]*?^`{3}\s*$/gm,"")
    .replace(/^\s*#+.*$/gm,"").replace(/<[^>]*>|\{\{[^}]*\}\}|\b(?:todo|tbd)\b/gi,"")
    .replace(/[^\p{L}]+/gu,"");
  return filled(text) && !!body(text) && body(text)!==body(template);
}

export function anchoredText(contents,section) {
  if(!filled(section)) return;
  const [path,title,...extra]=section.split("#");
  const raw=contents.get(path);
  if(extra.length || !path.endsWith(".md") || !raw || !title) return;
  const hits=headings(raw).filter(h=>h.title===title);
  if(hits.length!==1) return;
  const text=raw.slice(hits[0].body,hits[0].end);
  if(materialContent(text)) return text.trim();
}
