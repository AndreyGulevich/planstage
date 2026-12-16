import {readFileSync} from "node:fs";
import {posix} from "node:path";
import {read} from "../storage/transactions.mjs";
import {pathParts,safe,stat} from "../config/roots.mjs";
import {digest,sha256,failure} from "./hash.mjs";

const anchor=text=>text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,"").replace(/\s+/g,"-");
const local=/(!?\[[^\]\n]*\]\(|^\s*\[([^\]\n]+)\]:\s*)(?:<([^>\n]+)>|([^<>\s)]+)(?=\s|\)|$))/gm;
const external=value=>/^(?:[\w+.-]+:|\/)/.test(value);
export const canonicalPath=id=>"docs/plans/"+id+".md";

function markdown(text,visit) {
  let fence;
  return text.replace(/^.*$/gm,line=>{
    const mark=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if(mark) {
      if(!fence) fence=mark;
      else if(mark.startsWith(fence)) fence=null;
      return line;
    }
    if(fence) return line;
    return line.split(/(`+[^`]*`+)/).map((part,i)=>i%2?part:visit(part)).join("");
  });
}

const label=value=>value.trim().toLowerCase().replace(/\s+/g," ");

function scan(text,visit,images=new Set()) {
  return markdown(text,part=>part.replace(local,(full,prefix,id,angle,plain)=>{
    const value=angle??plain;
    if(external(value)) return full;
    const updated=visit(value,prefix.startsWith("!")||Boolean(id&&images.has(label(id))));
    return prefix+(angle?"<"+updated+">":updated);
  }));
}

// Метки Markdown действуют только внутри одного файла. Сравниваем
// разрешённые ссылки до и после разделения или объединения документов.
function references(text) {
  const definitions=new Set(),uses=[],images=new Set();
  markdown(text,part=>{
    const definition=/^ {0,3}\[([^\]]+)\]:/.exec(part);
    if(definition) definitions.add(label(definition[1]));
    else for(const [,image,title,explicit] of part.matchAll(/(!?)\[([^\]]+)\](?:\[([^\]]*)\])?(?!\()/g)) {
      const key=label(explicit||title);
      uses.push(key);
      if(image) images.add(key);
    }
    return part;
  });
  return {definitions,uses,images};
}

function resolve(path,reference) {
  const [,file,suffix]=/^([^?#]*)(.*)$/.exec(reference);
  const target=file?posix.join(posix.dirname(path),file):path;
  return {target,suffix};
}

export function layoutAnchors(entries,bodies,source) {
  const anchors=new Map();
  function add(text,path) {
    for(const match of text.matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
      const key=anchor(match[1]);
      anchors.set(key,anchors.has(key)&&anchors.get(key)!==path?null:path);
    }
  }
  for(const [role,path] of entries) add(bodies[role],path);
  for(const [old,fragments] of Object.entries(source?.fragments??{})) {
    const role=old===source.main?"goal":fragments.find(f=>f.key)?.key;
    const target=new Map(entries).get(role)??new Map(entries).get("goal");
    for(const f of fragments) if(!f.key) add(f.text,target);
  }
  return anchors;
}

// В модели относительный адрес отсчитывается от компактной формы плана.
// Файлы вложений остаются на месте, меняются только адреса в Markdown.
export function rebase(text,from,to,entries,origins=[],custom=new Map()) {
  if(from===to && !origins.length) return text;
  const roles=new Map(entries);
  const main=roles.get("goal");
  const headings=new Map(entries.map(([role,path])=>[anchor(role==="goal"?"Цель":role==="units"?"Задачи":role.slice(4)),path]));
  return scan(text,value=>{
    let {target,suffix}=resolve(from,value);
    if(origins.includes(target)) {
      if(suffix.startsWith("#")) {
        const key=anchor(decodeURIComponent(suffix.slice(1)));
        if(custom.get(key)===null) throw Error("AMBIGUOUS_ANCHOR");
        target=headings.get(key)??custom.get(key)??(target===from?to:main);
      } else target=main;
    }
    if(target===to && suffix.startsWith("#")) return suffix;
    return posix.relative(posix.dirname(to),target)+suffix;
  });
}

export function previewLayout(plan,source,target,root) {
  const moves=[],links=[],anchors=[],assets=[],conflicts=[];
  const old=source?.files??{};
  const refs=new Map();
  function count(text,direction) {
    const row=references(text);
    for(const id of row.definitions) {
      const record=refs.get(id)??{definitions:0,resolved:0};
      record.definitions+=direction;
      refs.set(id,record);
    }
    for(const id of row.uses) if(row.definitions.has(id)) refs.get(id).resolved+=direction;
    return row.images;
  }
  for(const text of Object.values(old)) count(text,1);
  for(const [from,fragments] of Object.entries(source?.fragments??{})) {
    for(const {key} of fragments) if(key) {
      const to=Object.keys(target).find(p=>target[p]?.includes("<!-- planstage:"+key+" -->"));
      if(to && from!==to) moves.push({key,from,to});
    }
  }
  for(const [path,text] of Object.entries(target)) {
    if(text===null) continue;
    if(root && !Object.hasOwn(old,path) && read(root,path)!==null) conflicts.push({path,code:"LAYOUT_TARGET_EXISTS"});
    for(const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) anchors.push({path,id:anchor(match[1])});
    scan(text,(value,image)=>{
      const {target:destination,suffix}=resolve(path,value);
      links.push({from:path,to:destination,suffix});
      if(Object.hasOwn(old,destination) && !Object.hasOwn(target,destination))
        conflicts.push({path,code:"LAYOUT_LINK_LOST"});
      if(image) {
        try {
          const decoded=decodeURIComponent(destination);
          pathParts(decoded);
          const pathOnDisk=root && safe(root,decoded);
          const info=pathOnDisk && stat(pathOnDisk);
          if(info && (!info.isFile() || info.nlink!==1)) throw Error("UNSAFE_ASSET");
          assets.push({path:decoded,from:path,sha256:info?sha256(readFileSync(pathOnDisk)):null});
        } catch {conflicts.push({path,code:"UNSAFE_ASSET"});}
      }
      return value;
    },count(text,-1));
  }
  for(const [id,row] of refs) if(row.resolved!==0 || row.definitions!==0)
    conflicts.push({id,code:"LAYOUT_LINK_LOST"});
  return {id:plan.id,moves,links,anchors,assets,conflicts};
}

export function inspectImport(root,{path,mapping={}},validId,includeText=false) {
  if(typeof path!=="string" || !path.endsWith(".md") || pathParts(path).some(p=>p.startsWith(".")) ||
      !mapping || typeof mapping!=="object" || Array.isArray(mapping)) return failure("INVALID_IMPORT");
  const text=read(root,path);
  if(text===null) return failure("IMPORT_MISSING");
  if(/<!--\s*\/?planstage:/i.test(text)) return failure("PLAN_ALREADY_MANAGED");
  const proposals=[],conflicts=[],ids=new Set(),titles=new Map();
  let fence;
  for(const [line,raw] of text.split(/\r?\n/).entries()) {
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if(marker) {
      if(!fence) fence=marker;
      else if(marker.startsWith(fence)&&raw.trim()===marker) fence=null;
      continue;
    }
    const task=/^\s*[-*+] \[([ xX])\]\s+(.+?)(?:\s*<!-- unit:([\w.-]+) -->)?\s*$/.exec(raw);
    if(!task || fence) continue;
    const [,progress,title,marked]=task;
    const index=proposals.length;
    const selected=Object.hasOwn(mapping,index)?mapping[index]:undefined;
    const id=marked??selected??"T-"+digest([path,title,index]).slice(0,12);
    if(id==="plan" || !validId(id) || ids.has(id) || Object.hasOwn(mapping,index) && selected!==id)
      conflicts.push({index,code:"IMPORT_ID_CONFLICT"});
    ids.add(id);
    const key=title.trim().toLowerCase();
    if(titles.has(key) && (!selected && !marked || !titles.get(key)))
      conflicts.push({index,code:"AMBIGUOUS_IMPORT"});
    titles.set(key,marked??selected);
    proposals.push({index,line:line+1,id,title,progress:progress===" "?"pending":"done"});
  }
  if(!proposals.length || Object.keys(mapping).some(i=>!/^([1-9]\d*|0)$/.test(i)||!Object.hasOwn(proposals,i))) return failure("INVALID_IMPORT");
  return {version:1,path,proposals,conflicts,source:sha256(text),digest:digest({path,mapping,proposals,text}),
    ...(includeText&&!conflicts.length&&{text}),
    status:conflicts.length?"BLOCKED":"READY",reasons:conflicts.map(c=>({...c,message:c.code}))};
}
