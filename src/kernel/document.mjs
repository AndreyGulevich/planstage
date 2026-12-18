import {validNumber} from "./planning/tracking.mjs";
import {readdirSync} from "node:fs";
import {canonicalPath,rebase,layoutAnchors,relocateLinks} from "./layout.mjs";
import {parseDocument,stringify,isMap,isSeq} from "yaml";
import {read} from "../storage/transactions.mjs";
import {pathParts,safe,stat} from "../config/roots.mjs";
import {digest,intentOf,sha256} from "./hash.mjs";

const base="docs/plans/",archive=base+".archive/";
export function planPaths(id,archived=false) {
  need(validId(id));
  const prefix=(archived?archive:base)+id;
  return [prefix+".md",prefix+"/plan.md"];
}
export const validId=id=>typeof id==="string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/.test(id)
  && !id.endsWith(".") && !Object.hasOwn(Object.prototype,id);
const need=(ok,code="INVALID_PLAN")=>{ if (!ok) throw Error(code); };
const singleLine=s=>typeof s==="string" && s.trim() && !/[\r\n\0]/.test(s);
const statuses=["draft","active","blocked","completed","cancelled","archived"];

export function validatePlan(p) {
  need(p?.version===5 && validId(p.id) && singleLine(p.project) && singleLine(p.title) &&
    Number.isSafeInteger(p.generation) && p.generation>0 && statuses.includes(p.status) &&
    ["file","directory"].includes(p.layout) && typeof p.goal==="string" &&
    Array.isArray(p.units) && Array.isArray(p.requirements) && Array.isArray(p.checks));
  const units=new Map();
  for(const u of p.units) {
    need(validId(u.id) && !units.has(u.id) && ["group","stage","task"].includes(u.kind)
      && singleLine(u.title) && ["pending","in_progress","partial","done"].includes(u.progress)
      && (u.blocked===undefined || typeof u.blocked==="boolean")
      && Array.isArray(u.dependsOn??[]) && Array.isArray(u.paths??[]),"INVALID_UNIT");
    for(const path of u.paths??[]) pathParts(path);
    units.set(u.id,u);
  }
  const visiting=new Set(), visited=new Set();
  function visit(id) {
    if (visited.has(id)) return;
    need(!visiting.has(id),"UNIT_CYCLE");
    visiting.add(id);
    const unit=units.get(id);
    need(unit,"UNKNOWN_UNIT");
    if (unit.parent!==undefined) {
      need(units.has(unit.parent) && units.get(unit.parent).kind!=="task","INVALID_PARENT");
      visit(unit.parent);
    }
    for (const dep of unit.dependsOn??[]) visit(dep.id??dep);
    visiting.delete(id);
    visited.add(id);
  }
  for(const id of units.keys()) visit(id);
  // Группа зависит от результатов своих потомков. Учитываем ожидания предков.
  const leaves=id=>{
    const children=p.units.filter(u=>u.parent===id);
    return children.length ? children.flatMap(u=>leaves(u.id)) : [id];
  };
  const graph=new Map();
  for(const u of p.units) {
    for(const leaf of leaves(u.id)) {
      if(!graph.has(leaf)) graph.set(leaf,new Set());
      for(const dep of u.dependsOn??[]) for(const target of leaves(dep.id??dep)) graph.get(leaf).add(target);
    }
  }
  visited.clear();
  function check(id) {
    if(visited.has(id)) return;
    need(!visiting.has(id),"UNIT_CYCLE");
    visiting.add(id);
    for(const target of graph.get(id)) check(target);
    visiting.delete(id);
    visited.add(id);
  }
  for(const id of graph.keys()) check(id);
  for(const rows of [p.requirements,p.checks]) {
    need(rows.every(row=>validId(row?.id)) && new Set(rows.map(r=>r.id)).size===rows.length,"DUPLICATE_ID");
  }
  for(const c of p.checks) need(!c.unit || units.has(c.unit),"UNKNOWN_UNIT");
  return p;
}

export function revisions(plan,files={}) {
  return {intent:intentOf(plan),progress:digest({status:plan.status,phase:plan.phase,
    units:plan.units.map(u=>[u.id,u.progress,u.blocked??false])}),
    files:digest(Object.entries(files).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,v===null?null:sha256(v)]))};
}

function paths(plan,roles,archived=plan.status==="archived") {
  const [file,directory]=planPaths(plan.id,archived);
  const folder=directory.slice(0,-"plan.md".length);
  const main=plan.layout==="directory"?directory:file;
  const used=new Set([main.toLowerCase()]);
  const entries=roles.map(role=>{
    if (plan.layout==="file" || role==="goal") return [role,main];
    const part=plan.parts?.[role]??(role==="units"?"tasks":role.slice(4))+".md";
    pathParts(part);
    need(part.endsWith(".md") && !used.has((folder+part).toLowerCase()),"PART_COLLISION");
    used.add((folder+part).toLowerCase());
    return [role,folder+part];
  });
  return {main,entries};
}

const unitLine=u=>"- ["+(u.progress==="done"?"x":" ")+"] "+u.title+" <!-- unit:"+u.id+" -->";
function sections(plan) {
  const {goal,documents={},units,...data}=plan;
  const bodies={goal,units:units.map(unitLine).join("\n")};
  const docs={};
  for(const [key,val] of Object.entries(documents)) {
    need(validId(key),"DOCUMENT_ID");
    const text=typeof val==="string"?val:val?.text;
    need(typeof text==="string","DOCUMENT_TEXT");
    bodies["doc."+key]=text;
    if (typeof val==="string") docs[key]=null;
    else {const {text:_,...metadata}=val; docs[key]=metadata;}
  }
  for(const body of Object.values(bodies)) need(!/<!--\s*\/?planstage:/i.test(body),"RESERVED_MARKER");
  return {bodies,header:{...data,documents:docs,units:units.map(({title,progress,...u})=>
    progress==="done"||progress==="pending"?u:{...u,progress})}};
}

function headerText(header,source) {
  const format=value=>stringify(value,{lineWidth:0,aliasDuplicateObjects:false}).trimEnd();
  if(!source) return format(header);
  const raw=source.rawHeader, eol=source.eol;
  const doc=parseDocument(raw);
  const edits=[];
  const column=i=>i-raw.lastIndexOf("\n",i-1)-1;
  function append(node,value) {
    const end=node.range[1];
    const indent=" ".repeat(column(node.range[0]));
    const lines=format(value).split("\n").map(line=>indent+line).join(eol);
    edits.push({from:end,to:end,text:(raw[end-1]==="\n"?"":eol)+lines+(end===raw.length?"":eol)});
  }
  function patch(node,old,next) {
    if(digest(old)===digest(next)) return;
    if(isMap(node) && !node.flow && next && typeof next==="object" && !Array.isArray(next)) {
      for(const {key,value} of node.items) {
        const name=key.value;
        if(Object.hasOwn(next,name)) patch(value,old[name],next[name]);
        else {
          const from=key.range[0]-column(key.range[0]);
          const to=value.range[2];
          // Удаление поля не должно поглотить комментарий или элемент списка.
          need(!raw.slice(from,key.range[0]).trim(),"UNSAFE_HEADER_EDIT");
          const notes=raw.slice(from,to).match(/^[ \t]*#.*$/gm)??[];
          if(value.comment && !notes.length) notes.push(" ".repeat(column(key.range[0]))+"#"+value.comment);
          edits.push({from,to,text:notes.map(line=>line+eol).join("")});
        }
      }
      const additions=Object.entries(next).filter(([k])=>!Object.hasOwn(old,k));
      if(additions.length) append(node,Object.fromEntries(additions));
      return;
    }
    if(isSeq(node) && !node.flow && Array.isArray(next) && next.length>=old.length) {
      node.items.forEach((v,i)=>patch(v,old[i],next[i]));
      if(next.length>old.length) append(node,next.slice(old.length));
      return;
    }
    const [from,to]=node.range;
    const before=raw.slice(from,to);
    need(!node.items || !/(?:^|\s)#/.test(before),"UNSAFE_HEADER_EDIT");
    const text=JSON.stringify(next)+(before.endsWith("\n")?eol:"");
    edits.push({from,to,text});
  }
  patch(doc.contents,doc.toJS({maxAliasCount:0}),JSON.parse(JSON.stringify(header)));
  let updated=raw;
  // Несколько списков могут заканчиваться в одной точке. Внутренние
  // дополнения должны оказаться перед дополнениями родительского узла.
  for(const {from,to,text} of edits.reverse().sort((a,b)=>b.from-a.from))
    updated=updated.slice(0,from)+text+updated.slice(to);
  return updated;
}
const normalized=(text,eol)=>text.replace(/\r?\n/g,eol);
const heading=(key,eol)=>eol+"## "+(key==="units"?"Задачи":key==="goal"?"Цель":key.slice(4))+eol+eol;
const block=(key,text,eol)=>normalized("<!-- planstage:"+key+" -->\n"+text+"\n<!-- /planstage:"+key+" -->",eol);

function archiveLinks(plan,reverse=false) {
  if(plan.status!=="archived") return;
  const paths=plan.history?.findLast(row=>row.action==="archive")?.linkedParts;
  if(paths?.length) return new Map(paths.map(path=>{
    need(path.startsWith(base)&&!path.startsWith(archive),"INVALID_ARCHIVE_LINK");
    pathParts(path);
    const moved=archive+path.slice(base.length);
    return reverse?[moved,path]:[path,moved];
  }));
}

// В историю входят только адреса, уже упомянутые в самом документе.
// При чтении возвращаем их в систему координат исходной редакции.
function referencedParts(source,moves) {
  const used=new Set();
  for(const [path,text] of Object.entries(source.files)) {
    const body=path===source.main?text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/,""):text;
    relocateLinks(body,path,moves,used);
  }
  return [...used].filter(path=>!Object.hasOwn(source.files,path));
}

// У обеих сторон есть условие совместного восстановления. В принимающий
// документ не добавляем имена планов, которые на него ссылаются.
export function bindArchiveLinks(parts,moves) {
  const sources=new Map(),edges=new Map();
  for(const part of parts) {
    for(const path of Object.keys(part.source.files)) sources.set(path,part);
    edges.set(part,new Set());
  }
  for(const part of parts) {
    const linked=referencedParts(part.source,moves);
    if(!linked.length) continue;
    part.plan.history.at(-1).linkedParts=linked;
    for(const path of linked) {
      const peer=sources.get(path);
      edges.get(part).add(peer.plan.id);
      edges.get(peer).add(part.plan.id);
    }
  }
  for(const [{plan,source,files},peers] of edges) {
    if(!peers.size) continue;
    const event=plan.history.at(-1);
    event.restoreWith=[...peers].map(id=>digest([event.operationId,id])).sort();
    const target=render(plan,source);
    need(digest(parseRendered(target,plan.id).plan)===digest(plan),"RENDER_MISMATCH");
    Object.assign(files,target);
  }
}

export function render(plan,source) {
  validatePlan(plan);
  const {bodies,header}=sections(plan);
  const {main,entries}=paths(plan,Object.keys(bodies));
  const single=canonicalPath(plan.id);
  const compact=entries.map(([key])=>[key,single]);
  const moving=source && digest(source.entries)!==digest(entries);
  const anchors=(main!==single||moving)&&layoutAnchors(entries,bodies,source);
  if(main!==single) for(const [role,path] of entries)
    if(role!=="doc.legacy") bodies[role]=rebase(bodies[role],single,path,compact,entries,anchors);
  const eol=source?.eol??"\n";
  const prefix=(source?.bom??"")+"---"+eol+normalized(headerText(header,source),eol)+eol+"---"+eol;
  const out={[main]:prefix};
  const remaining=new Map(entries);
  if (source) {
    // Все участки вне управляемых диапазонов принадлежат автору.
    for(const [old,fragments] of Object.entries(source.fragments)) {
      const target=old===source.main?main:remaining.get(fragments.find(f=>f.key)?.key)??main;
      out[target]??=source.files[old]?.startsWith("\uFEFF")?"\uFEFF":"";
      for(const f of fragments) {
        if(!f.key) {
          out[target]+=moving?rebase(f.text,old,target,source.entries,entries,anchors):f.text;
          continue;
        }
        if(remaining.get(f.key)!==target) continue;
        out[target]+=f.heading+block(f.key,bodies[f.key],f.eol)+f.tail;
        remaining.delete(f.key);
      }
    }
  }
  for(const [key,path] of remaining) {
    out[path]??="";
    out[path]+=heading(key,eol)+block(key,bodies[key],eol)+eol;
  }
  const moves=archiveLinks(plan);
  if(moves) for(const [path,text] of Object.entries(out)) {
    const offset=path===main?prefix.length:0;
    out[path]=text.slice(0,offset)+relocateLinks(text.slice(offset),path,moves);
  }
  return out;
}

function parseParts(text,found) {
  const fragments=[];
  const match=/^<!-- planstage:([\w.-]+) -->(\r?\n)([\s\S]*?)\r?\n<!-- \/planstage:\1 -->(?=\r?$)/gm;
  let start=0;
  function manual(end) {
    const raw=text.slice(start,end);
    need(!/<!--\s*\/?planstage:/i.test(raw),"UNPAIRED_MARKER");
    if(raw) fragments.push({text:raw});
  }
  for(const part of text.matchAll(match)) {
    const [,key,eol,body]=part;
    const prefix=heading(key,eol);
    const generated=text.slice(start,part.index).endsWith(prefix)?prefix:"";
    manual(part.index-generated.length);
    const tail=generated && text.startsWith(eol,part.index+part[0].length)?eol:"";
    need(!found.has(key) && !/<!--\s*\/?planstage:/i.test(body),"DUPLICATE_ROLE");
    fragments.push({key,eol,heading:generated,tail});
    found.set(key,normalized(body,"\n"));
    start=part.index+part[0].length+tail.length;
  }
  manual(text.length);
  return fragments;
}

export function load(root,id) {
  return loadDocument(root,id);
}
export function parseRendered(files,id) {
  const result=loadDocument(null,id,null,path=>Object.hasOwn(files,path)?files[path]:null);
  need(result,"MISSING_RENDERED_PLAN");
  return result;
}
function loadDocument(root,id,known,readPath=path=>read(root,path)) {
  need(validId(id));
  const pathsToCheck=[...planPaths(id),...planPaths(id,true)];
  const foundFiles=pathsToCheck.map(path=>[path,known?.path===path?known.raw:readPath(path)]).filter(([,raw])=>raw!==null);
  if(!foundFiles.length) return null;
  need(foundFiles.length===1,"DUPLICATE_PLAN");
  const [[main,raw]]=foundFiles;
  const archived=main.startsWith(archive);
  const match=/^(\uFEFF?)---(\r?\n)([\s\S]*?)\r?\n---\r?\n/.exec(raw);
  need(match,"INVALID_HEADER");
  const [,bom,eol,rawHeader]=match;
  const yaml=parseDocument(rawHeader);
  need(!yaml.errors.length && !yaml.warnings.length,"INVALID_HEADER");
  const plan=yaml.toJS({maxAliasCount:0});
  need(plan?.version===5 && plan.id===id && plan.layout===(main.endsWith("/plan.md")?"directory":"file")
    && (!archived||plan.status==="archived")
    && typeof plan.documents==="object" && plan.documents!==null && !Array.isArray(plan.documents)
    && Array.isArray(plan.units),"INVALID_HEADER");
  const roles=["goal","units",...Object.keys(plan.documents).map(k=>{need(validId(k));return "doc."+k})];
  const {entries}=paths(plan,roles,archived);
  const files={[main]:raw},fragments={},found=new Map(),moves=archiveLinks(plan,true);
  for(const path of new Set(entries.map(([,p])=>p))) {
    const body=path===main?raw.slice(match[0].length):(files[path]=readPath(path));
    need(body!==null,"MISSING_PART");
    const original=moves?relocateLinks(body,path,moves):body;
    fragments[path]=parseParts(path===main?original:original.replace(/^\uFEFF/,""),found);
    const keys=fragments[path].filter(f=>f.key).map(f=>f.key);
    need(keys.every(k=>entries.some(([key,p])=>key===k && p===path)),"WRONG_PART");
  }
  need(roles.every(k=>found.has(k)),"MISSING_ROLE");
  if(plan.layout==="directory"||archived) {
    const single=canonicalPath(id);
    const compact=entries.map(([key])=>[key,single]);
    const anchors=layoutAnchors(entries,Object.fromEntries(found),{fragments,main});
    for(const [key,path] of entries) if(key!=="doc.legacy")
      found.set(key,rebase(found.get(key),path,single,entries,compact,anchors,true));
  }
  plan.goal=found.get("goal");
  for(const [key,meta] of Object.entries(plan.documents)) {
    const text=found.get("doc."+key);
    plan.documents[key]=meta===null?text:{...meta,text};
  }
  const lines=found.get("units")?found.get("units").split("\n"):[];
  need(lines.length===plan.units.length,"INVALID_CHECKLIST");
  for(const [i,u] of plan.units.entries()) {
    const line=/^- \[([ xX])\] (.*) <!-- unit:([\w.-]+) -->$/.exec(lines[i]);
    need(line && line[3]===u.id,"INVALID_CHECKLIST");
    u.title=line[2];
    u.progress=line[1]===" "?(u.progress??"pending"):"done";
  }
  validatePlan(plan);
  return {plan,files,fragments,entries,main,bom,eol,rawHeader,revisions:revisions(plan,files)};
}

export function catalog(root,cache=new Map(),project=value=>value) {
  const view=inspectCatalog(root,cache,project);
  if(view.partial) throw Error(view.issues[0].code);
  return view.plans;
}

// Повреждённому документу нельзя доверить даже его ID и правила доступа.
// В открытые причины не попадают пути и сообщения файловой системы или YAML.
export function inspectCatalog(root,cache=new Map(),project=source=>source.plan) {
  const ids=new Map(),invalid=new Set(),issues=[];
  let entries;
  try {
    entries=[base,archive].flatMap(prefix=>{
      const directory=safe(root,prefix.slice(0,-1));
      return stat(directory)?readdirSync(directory,{withFileTypes:true}).map(entry=>({prefix,entry})):[];
    });
  } catch {
    cache?.clear();
    return {plans:[],issues:[{code:"CATALOG_UNAVAILABLE",message:"Каталог недоступен.",status:"UNKNOWN"}],partial:true};
  }
  for(const {prefix,entry} of entries) {
    const id=entry.isFile() && entry.name.endsWith(".md") ? entry.name.slice(0,-3) : entry.name;
    if(!validId(id) || invalid.has(id)) continue;
    const path=entry.isFile()?prefix+entry.name:prefix+entry.name+"/plan.md";
    if(!path.endsWith(".md")) continue;
    try {
      if(entry.isSymbolicLink()) throw Error("UNSAFE_PATH");
      const raw=read(root,path);
      if(!raw) continue;
      const header=/^\uFEFF?---\r?\n/.test(raw)?raw.split(/\r?\n---\r?\n/,1)[0]:"";
      if(!/^["']?version["']?\s*:\s*5\s*(?:#.*)?$/m.test(header) && !raw.includes("<!-- planstage:goal -->")) continue;
      need(!ids.has(id),"DUPLICATE_PLAN");
      // Повторно используем только представление списка. Перед каждым чтением
      // сверяем все байты. Допуск всегда строится заново через load().
      const key=cache && entry.isFile()?path+sha256(raw):null;
      const prior=cache?.get(id);
      let summary;
      if(key && key===prior?.key && read(root,prefix+id+"/plan.md")===null) summary=structuredClone(prior.summary);
      else {
        summary=project(loadDocument(root,id,{path,raw}));
        if(key) cache.set(id,{key,summary:structuredClone(summary)});
      }
      ids.set(id,summary);
    } catch(error) {
      ids.delete(id);
      invalid.add(id);
      const code=/^[A-Z][A-Z_]+$/.test(error?.message)?error.message:"INVALID_DOCUMENT";
      issues.push({code,message:code,status:"BLOCKED"});
    }
  }
  for(const id of cache?.keys()??[]) if(!ids.has(id)) cache.delete(id);
  return {plans:[...ids.keys()].sort().map(id=>ids.get(id)),issues,partial:issues.length>0};
}

/**
 * @param {import("./types.js").TrackedTask[]} tasks
 * @param {import("./types.js").CorePlan} plan
 * @returns {import("./types.js").CoreOperationResult<import("./types.js").TrackedTask[]>}
 */
export function bindTasks(tasks,plan) {
  const fail=message=>({status:"BLOCKED",reasons:[{code:"TASK_BINDING",message}]});
  const format=tasks[0]?.taskFormat;
  if(!["spec-driven","planstage","custom"].includes(format) || tasks.some(task=>task.taskFormat!==format))
    return fail("Нужен единый проверенный формат списка задач.");
  const layout=executableUnits(plan,format);
  if(layout.status!=="READY") return layout;
  const {units,stages,executable}=layout.value;
  const pending=new Set(executable),numbers=new Set(),value=[];
  for(const task of tasks) {
    const words=task.description.split(/\s+/);
    let index=0;
    if(format==="spec-driven") {
      if(!validNumber(task,numbers) || task.sourcePath!=="tasks.md") return fail("Проверьте номер и группу "+task.line);
      index=1;
    } else if(format!=="planstage") {
      const positions=words.flatMap((word,i)=>executable.has(word)?[i]:[]);
      if(positions.length!==1) return fail("Неоднозначная позиция ID в "+task.sourcePath+"#"+task.line);
      index=positions[0];
    }
    const id=words[index];
    if(!pending.delete(id) || task.unitId!==undefined && task.unitId!==id ||
      words.length<=(format==="spec-driven"?2:1))
      return fail("Лишний, повторный или пустой пункт "+id);
    const expected=format==="planstage"?"stages/"+(stages.get(id)??"root")+"/tasks.md":units.get(id).sourcePath;
    if(expected!==undefined && task.sourcePath!==expected) return fail("Ожидался файл "+expected+" для "+id);
    value.push({...task,unitId:id});
  }
  if(pending.size) return fail("Отсутствуют пункты "+[...pending].join(", "));
  return {status:"READY",value};
}

export function executableUnits(plan,format) {
  const fail=message=>({status:"BLOCKED",reasons:[{code:"TASK_BINDING",message}]});
  const units=new Map(),parents=new Set(),stages=new Map();
  for(const unit of plan.units) {
    if(unit.retired) continue;
    if(!validId(unit.id) || units.has(unit.id) ||
        format==="planstage" && unit.kind==="stage" && unit.id==="root")
      return fail("Недопустимый или повторный ID "+unit.id);
    units.set(unit.id,unit);
  }
  for(const unit of units.values()) {
    let current=unit;
    const visited=new Set();
    while(current) {
      if(visited.has(current)) return fail("Цикл в графе "+unit.id);
      visited.add(current);
      if(current.kind==="stage" && !stages.has(unit.id)) stages.set(unit.id,current.id);
      if(!current.parent) break;
      current=units.get(current.parent);
      if(!current) return fail("Нет родителя "+unit.id);
      if(unit.required!==false && unit.kind!=="group") parents.add(current.id);
    }
  }
  const executable=new Set([...units.values()].filter(unit=>unit.kind==="task" ||
    unit.kind==="stage" && !parents.has(unit.id)).map(unit=>unit.id));
  return {status:"READY",value:{units,stages,executable}};
}
