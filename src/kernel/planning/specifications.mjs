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
