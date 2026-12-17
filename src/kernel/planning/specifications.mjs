import {readdirSync} from 'node:fs';
import {fromMarkdown} from 'mdast-util-from-markdown';
import {safe,stat} from '../../config/roots.mjs';
import {read} from '../../storage/transactions.mjs';
import {filled} from './common.mjs';

export const validId=value=>filled(value)&&/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);

export function headings(text) {
  const offset=text.startsWith('\uFEFF')?1:0;
  const nodes=fromMarkdown(text.slice(offset)).children.filter(n=>n.type==='heading');
  return nodes.map((node,i)=>{
    const from=node.position.start.offset+offset,body=node.position.end.offset+offset;
    const end=nodes.slice(i+1).find(n=>n.depth<=node.depth)?.position.start.offset;
    return {from,body,end:end==null?text.length:end+offset,depth:node.depth,
      title:node.children.map(n=>n.value??'').join('').trim()};
  });
}

export const normalize=text=>text.trim().replaceAll('\r\n','\n');
export function requirementsIn(text) {
  if(!text) return [];
  return headings(text).filter(h=>h.depth===3&&h.title.startsWith('Requirement: ')).map(h=>({
    ...h,name:h.title.slice(13).trim(),block:normalize(text.slice(h.from,h.end))
  }));
}

export function directories(root,path) {
  const dir=safe(root,path);
  return !stat(dir)?[]:readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()&&validId(d.name)).map(d=>d.name).sort();
}

// Без привязки ID к области однозначность зависит и от ещё не
// существующих файлов. Соседние требования с другими именами не мешают.
export function uniqueSpecName(root,{path,name,areas}) {
  for(const scope of directories(root,path)) {
    if(areas.includes(scope)) continue;
    const other=requirementsIn(read(root,path+'/'+scope+'/spec.md'));
    if(other.some(r=>r.name===name)) return false;
  }
  return true;
}

// Эти функции читают снимок. Фактическое преобразование принадлежит OpenSpec.
export function requireSpec(ok,code,detail={},status='BLOCKED') {
  if(!ok) throw Object.assign(Error(code),{result:{status,reasons:[{code,
    message:[code,detail.path,detail.area,detail.name].filter(Boolean).join(' '),...detail}]}});
}

export function areasInProposal(text) {
  const regions=headings(text).filter(h=>h.depth===3 && /^(New|Modified) Capabilities$/i.test(h.title));
  const result=[];
  for(const h of regions) {
    for(const node of fromMarkdown(text.slice(h.body,h.end)).children) {
      if(node.type!=='list') continue;
      for(const item of node.children) {
        const first=item.children[0]?.children?.[0];
        const area=first?.type==='inlineCode'?first.value:first?.value?.split(':')[0].trim();
        if(area && !/^(?:none|n\/a)$/i.test(area)) result.push(area);
      }
    }
  }
  return result;
}

// mdast задаёт границы и исключает кодовые блоки. В самом адресе
// OpenSpec сохраняет Markdown, включая обратные кавычки и выделение.
function literalTitle(text,h) {
  return text.slice(h.from,h.body).trim().replace(/^#{1,6}\s+/,'').replace(/\s+#+$/,'').trim();
}

export function scenarioBlocks(block) {
  if(!block) return [];
  const rows=headings(block).filter(h=>h.depth===4).map(h=>({
    name:literalTitle(block,h).replace(/^Scenario:\s*/i,''),text:normalize(block.slice(h.body,h.end))
  }));
  requireSpec(rows.every(s=>filled(s.name)&&filled(s.text)) &&
    new Set(rows.map(s=>s.name)).size===rows.length,'SCENARIO_AMBIGUOUS');
  return rows;
}

export function specification(text,area,delta) {
  // Те же границы строк, что у OpenSpec 2.4.1, для заголовков и списков.
  text=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const sections=headings(text).filter(h=>h.depth===2);
  const purposes=sections.filter(h=>/^Purpose$/i.test(h.title));
  requireSpec(purposes.length<=1,'PURPOSE_AMBIGUOUS',{area});
  const purpose=purposes.length?text.slice(purposes[0].body,purposes[0].end).replace(/<!--[\s\S]*?-->/g,'').trim():'';
  const rules=new Map(),targets=new Set();
  function add(name,operation,block,toName) {
    const detail={area,name};
    requireSpec(filled(name)&&!rules.has(name)&&!targets.has(name),'RULE_AMBIGUOUS',detail);
    if(toName) {
      requireSpec(name!==toName&&!targets.has(toName)&&!rules.has(toName),'RULE_OCCUPIED',detail);
      targets.add(toName);
    }
    rules.set(name,{area,name,operation,block,toName});
  }
  for(const h of sections) {
    const operation=/^(ADDED|MODIFIED|REMOVED|RENAMED) Requirements$/i.exec(h.title)?.[1].toUpperCase();
    if(delta ? !operation : !/^Requirements$/i.test(h.title)) {
      requireSpec(!delta || !/Requirements$/i.test(h.title),'DELTA_SECTION',{area});
      continue;
    }
    const body=text.slice(h.body,h.end);
    if(operation==='RENAMED') {
      const pairs=[...body.matchAll(/^[ \t]*-[ \t]+FROM: *`### Requirement: ([^`\r\n]+)`[ \t]*\r?\n[ \t]*-[ \t]+TO: *`### Requirement: ([^`\r\n]+)`[ \t]*$/gm)];
      requireSpec(pairs.length && pairs.length*2===(body.match(/^\s*-\s+(FROM|TO):/gm)??[]).length,'RENAME_INVALID',{area});
      for(const [,from,to] of pairs) add(from,operation,null,to);
    } else {
      const rows=headings(body).filter(h=>h.depth===3).flatMap(h=>{
        const match=/^Requirement:\s+(.+)$/i.exec(literalTitle(body,h));
        return match?[{name:match[1],block:normalize(body.slice(h.from,h.end))}]:[];
      });
      requireSpec(!delta || rows.length,'DELTA_EMPTY',{area});
      for(const {name,block} of rows) add(name,operation,block);
    }
  }
  if(delta) {
    // OpenSpec также читает удаления из списков и пары с произвольным
    // маркером. Если не можем однозначно связать каждую строку с разобранным
    // блоком, не допускаем частичную сверку (даже при успешном validate).
    const lines=text.split('\n');
    const candidates=lines.filter(line=>/^\s*(?:[-*+]\s*)?(?:(?:FROM|TO):\s*)?`?###\s*Requirement:/i.test(line));
    const expected=[...rules.values()].reduce((n,r)=>n+(r.operation==='RENAMED'?2:1),0);
    requireSpec(candidates.length===expected,'DELTA_AMBIGUOUS',{area});
  }
  requireSpec(!delta || rules.size,'DELTA_EMPTY',{area});
  return {purpose,rules};
}
