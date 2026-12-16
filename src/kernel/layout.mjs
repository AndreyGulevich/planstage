import {readFileSync} from "node:fs";
import {fromMarkdown} from "mdast-util-from-markdown";
import {posix} from "node:path";
import {read} from "../storage/transactions.mjs";
import {pathParts,safe,stat} from "../config/roots.mjs";
import {digest,sha256,failure} from "./hash.mjs";

const anchor=text=>text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,"").replace(/\s+/g,"-");
const external=value=>/^(?:[\w+.-]+:|\/)/.test(value);
export const canonicalPath=id=>"docs/plans/"+id+".md";

// Разборщик различает подпись, код, ссылку и определение. Меняем только
// диапазон адреса, сохраняя исходные байты подписи, заголовка и скобок.
function markdownLinks(text) {
  const links=[],definitions=new Set(),uses=[],images=new Set();
  if(text.includes("[")) {
    const bom=text.startsWith("\uFEFF")?1:0;
    function destination(token) {
      const node=this.stack.at(-1);
      const start=bom+token.start.offset,end=bom+token.end.offset;
      const angle=text[start]==="<";
      if(node.url && !external(node.url))
        links.push({start:start+Number(angle),end:end-Number(angle),node});
    }
    const exit={resourceDestination:destination,definitionDestination:destination};
    const tree=fromMarkdown(text.slice(bom),{mdastExtensions:[{exit}]});
    function visit(node) {
      if(node.type==="definition") definitions.add(node.identifier);
      if(node.type==="imageReference"||node.type==="linkReference") {
        uses.push(node.identifier);
        if(node.type==="imageReference") images.add(node.identifier);
      }
      node.children?.forEach(visit);
    }
    visit(tree);
  }
  return {links,definitions,uses,images};
}

// При смене каталога оставляем исходное экранирование общей части URL.
// В node.url разборщик уже снял обратные косые черты и раскрыл сущности.
function markdownAddress(raw,url,next) {
  const prior=url.split("/"),original=raw.split("/"),updated=next.split("/");
  let keep=0;
  if(prior.length===original.length)
    while(keep<Math.min(prior.length,updated.length)&&prior.at(-1-keep)===updated.at(-1-keep)) keep++;
  const changed=updated.slice(0,updated.length-keep).map(part=>part.replace(/[\\()<>]/g,"\\$&"));
  return changed.concat(original.slice(original.length-keep)).join("/");
}

function scan(text,visit,{links,images}=markdownLinks(text)) {
  let out="",offset=0;
  for(const {start,end,node} of links) {
    const value=visit(node.url,node.type==="image" || node.type==="definition"&&images.has(node.identifier));
    if(value===node.url) continue;
    out+=text.slice(offset,start)+markdownAddress(text.slice(start,end),node.url,value);
    offset=end;
  }
  return out+text.slice(offset);
}

// Одиночный % в имени файла не задаёт байт URL.
const decode=value=>decodeURIComponent(value.replace(/%(?![0-9a-f]{2})/gi,"%25"));

function resolve(path,reference) {
  const [,file,suffix]=/^([^?#]*)(.*)$/.exec(reference);
  const decoded=file.split("/").map(segment=>{
    const value=decode(segment);
    if(value.includes("/")||value!==segment&&[".",".."].includes(value)) throw Error("LAYOUT_LINK_LOST");
    return value;
  }).join("/");
  const relative=value=>value?posix.join(posix.dirname(path),value):path;
  return {target:relative(decoded),raw:relative(file),suffix};
}

const sectionId=role=>anchor(role==="goal"?"Цель":role==="units"?"Задачи":role.slice(4));

function headingIds(text) {
  if(!/^ {0,3}(?:#|(?:-+|=+)[ \t]*$)/m.test(text)) return [];
  const title=node=>node.value??node.children?.map(title).join("")??"";
  return fromMarkdown(text).children.filter(node=>node.type==="heading").map(node=>anchor(title(node)));
}

export function layoutAnchors(entries,bodies,source) {
  const anchors=new Map();
  function add(key,role) {
    if(key) anchors.set(key,anchors.has(key)?null:role);
  }
  const fragments=Object.values(source?.fragments??{}).flat();
  for(const [role] of entries) {
    const section=fragments.find(f=>f.key===role);
    if(!section||section.heading) add(sectionId(role),role);
    for(const id of headingIds(bodies[role])) add(id,role);
  }
  for(const [old,parts] of Object.entries(source?.fragments??{})) {
    // Вне управляемых диапазонов единый файл не хранит владельца
    // фрагмента. Его нельзя восстановить по одному заголовку.
    const role=old===source.main?"goal":null;
    for(const f of parts) if(!f.key) for(const id of headingIds(f.text)) add(id,role);
  }
  return anchors;
}

// В едином файле явное имя плана перед якорем раздела обозначает
// ссылку на часть целиком. Обычный #якорь обозначает сам заголовок.
export function linkTarget(entries,from,href,anchors) {
  const {target,suffix}=resolve(from,href);
  const roles=entries.filter(([,path])=>target===path).map(([role])=>role);
  if(!roles.length) return;
  if(!suffix) return {role:roles[0]};
  if(!suffix.startsWith("#")) return;
  const id=anchor(decode(suffix.slice(1)));
  const role=anchors?anchors.get(id):roles.length===1?roles[0]:roles.find(key=>sectionId(key)===id);
  if(!role||!roles.includes(role)) return;
  if(roles.length>1&&!href.startsWith("#")&&sectionId(role)===id) return {role};
  return {role,anchor:suffix.slice(1)};
}

// Относительные адреса модели отсчитываются от компактной формы.
// Если якорь неоднозначен, при чтении оставляем полный адрес части:
// обычная запись обратима, а объединение с удалением адресата запрещено.
export function rebase(text,from,to,origins,entries,anchors,reading=false) {
  const paths=new Map(entries);
  const single=new Set(paths.values()).size===1;
  return scan(text,value=>{
    let {target,raw,suffix}=resolve(from,value);
    if(origins.some(([,path])=>path===target)) {
      const link=linkTarget(origins,from,value,anchors);
      if(link && (!single || link.anchor!=null || anchors.get(sectionId(link.role))===link.role)) {
        target=paths.get(link.role);
        if(!target) throw Error("LAYOUT_LINK_LOST");
        if(link.anchor!=null) suffix="#"+link.anchor;
        else if(single) return posix.basename(target)+"#"+sectionId(link.role);
        else suffix="";
        raw=target.split("/").map(part=>encodeURIComponent(part).replaceAll("(","%28").replaceAll(")","%29")).join("/");
      } else if(!reading) throw Error("AMBIGUOUS_ANCHOR");
    }
    if(target===to && suffix.startsWith("#")) return suffix;
    return posix.relative(posix.dirname(to),raw)+suffix;
  });
}

// Меняем адреса только при точном совпадении с файлом в том же переносе.
export function relocateLinks(body,path,moves,used) {
  return scan(body,href=>{
    const {target,suffix}=resolve(path,href);
    if(!moves.has(target)) return href;
    used?.add(target);
    const relative=posix.relative(posix.dirname(path),moves.get(target));
    return relative.split("/").map(encodeURIComponent).join("/")+suffix;
  });
}

export function previewLayout(plan,source,target,root) {
  const moves=[],links=[],anchors=[],assets=[],conflicts=[];
  const old=source?.files??{};
  const refs=new Map();
  function count(text,direction) {
    const row=markdownLinks(text);
    for(const id of row.definitions) {
      const record=refs.get(id)??{definitions:0,resolved:0};
      record.definitions+=direction;
      refs.set(id,record);
    }
    for(const id of row.uses) if(row.definitions.has(id)) refs.get(id).resolved+=direction;
    return row;
  }
  const body=text=>text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/,"");
  const headings=text=>headingIds(body(text));
  for(const text of Object.values(old)) count(body(text),1);
  for(const [from,fragments] of Object.entries(source?.fragments??{})) {
    for(const {key} of fragments) if(key) {
      const to=Object.keys(target).find(p=>target[p]?.includes("<!-- planstage:"+key+" -->"));
      if(to && from!==to) moves.push({key,from,to});
    }
  }
  for(const [path,text] of Object.entries(target)) {
    if(text===null) continue;
    if(root && !Object.hasOwn(old,path) && read(root,path)!==null) conflicts.push({path,code:"LAYOUT_TARGET_EXISTS"});
    for(const id of headings(text)) anchors.push({path,id});
    const content=body(text);
    scan(content,(value,image)=>{
      const {target:destination,suffix}=resolve(path,value);
      links.push({from:path,to:destination,suffix});
      if(Object.hasOwn(old,destination) && !Object.hasOwn(target,destination))
        conflicts.push({path,code:"LAYOUT_LINK_LOST"});
      if(image) {
        try {
          pathParts(destination);
          const pathOnDisk=root && safe(root,destination);
          const info=pathOnDisk && stat(pathOnDisk);
          if(info && (!info.isFile() || info.nlink!==1)) throw Error("UNSAFE_ASSET");
          assets.push({path:destination,from:path,sha256:info?sha256(readFileSync(pathOnDisk)):null});
        } catch {conflicts.push({path,code:"UNSAFE_ASSET"});}
      }
      return value;
    },count(content,-1));
  }
  // При сборке один незакрытый блок может скрыть разделы следующей части.
  // Сверяем заголовки целых файлов, включая ручные участки и адреса ссылок.
  const before=Object.values(old).flatMap(headings).sort();
  if(digest(before)!==digest(anchors.map(a=>a.id).sort())) conflicts.push({code:"LAYOUT_ANCHOR_LOST"});
  for(const {to,suffix} of links) if(suffix.startsWith("#")&&Object.hasOwn(target,to)) {
    const id=anchor(decode(suffix.slice(1)));
    if(anchors.filter(a=>a.path===to&&a.id===id).length!==1) conflicts.push({path:to,id,code:"AMBIGUOUS_ANCHOR"});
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
