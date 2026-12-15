import {readdirSync} from "node:fs";
import {parseDocument,stringify} from "yaml";
import {read} from "../storage/transactions.mjs";
import {pathParts,safe,stat} from "../config/roots.mjs";
import {digest,intentOf,sha256} from "./hash.mjs";

const base="docs/plans/";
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

function paths(plan,roles) {
  need(validId(plan.id));
  const folder=base+plan.id+"/";
  const main=plan.layout==="directory"?folder+"plan.md":base+plan.id+".md";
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
  if(!source) return stringify(header,{lineWidth:0}).trimEnd();
  const doc=parseDocument(source.rawHeader);
  const old=doc.toJS({maxAliasCount:0});
  for(const k of Object.keys(old)) if(!Object.hasOwn(header,k)) doc.delete(k);
  for(const [k,v] of Object.entries(header))
    if(!Object.hasOwn(old,k)||digest(old[k])!==digest(v)) doc.set(k,v);
  return doc.toString({lineWidth:0}).trimEnd();
}
const normalized=(text,eol)=>text.replace(/\r?\n/g,eol);
const heading=(key,eol)=>eol+"## "+(key==="units"?"Задачи":key==="goal"?"Цель":key.slice(4))+eol+eol;
const block=(key,text,eol)=>normalized("<!-- planstage:"+key+" -->\n"+text+"\n<!-- /planstage:"+key+" -->",eol);

export function render(plan,source) {
  validatePlan(plan);
  const {bodies,header}=sections(plan);
  const {main,entries}=paths(plan,Object.keys(bodies));
  const eol=source?.eol??"\n";
  const prefix=(source?.bom??"")+"---"+eol+normalized(headerText(header,source),eol)+eol+"---"+eol;
  const out={[main]:prefix};
  const remaining=new Map(entries);
  if (source) {
    // Все участки вне управляемых диапазонов принадлежат автору.
    for(const [old,fragments] of Object.entries(source.fragments)) {
      const target=old===source.main?main:remaining.get(fragments.find(f=>f.key)?.key)??main;
      out[target]??="";
      for(const f of fragments) {
        if(!f.key) { out[target]+=f.text; continue; }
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
function loadDocument(root,id,known) {
  need(validId(id));
  const a=base+id+".md",b=base+id+"/plan.md";
  const file=known?.path===a?known.raw:read(root,a),dir=known?.path===b?known.raw:read(root,b);
  if(file===null && dir===null) return null;
  need(file===null || dir===null,"DUPLICATE_PLAN");
  const main=file===null?b:a;
  const raw=file??dir;
  const match=/^(\uFEFF?)---(\r?\n)([\s\S]*?)\r?\n---\r?\n/.exec(raw);
  need(match,"INVALID_HEADER");
  const [,bom,eol,rawHeader]=match;
  const yaml=parseDocument(rawHeader);
  need(!yaml.errors.length && !yaml.warnings.length,"INVALID_HEADER");
  const plan=yaml.toJS({maxAliasCount:0});
  need(plan?.version===5 && plan.id===id && plan.layout===(file===null?"directory":"file")
    && typeof plan.documents==="object" && plan.documents!==null && !Array.isArray(plan.documents)
    && Array.isArray(plan.units),"INVALID_HEADER");
  const roles=["goal","units",...Object.keys(plan.documents).map(k=>{need(validId(k));return "doc."+k})];
  const {entries}=paths(plan,roles);
  const files={[main]:raw},fragments={},found=new Map();
  for(const path of new Set(entries.map(([,p])=>p))) {
    const body=path===main?raw.slice(match[0].length):(files[path]=read(root,path));
    need(body!==null,"MISSING_PART");
    fragments[path]=parseParts(body,found);
    const keys=fragments[path].filter(f=>f.key).map(f=>f.key);
    need(keys.every(k=>entries.some(([key,p])=>key===k && p===path)),"WRONG_PART");
  }
  need(roles.every(k=>found.has(k)),"MISSING_ROLE");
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
  return {plan,files,fragments,main,bom,eol,rawHeader,revisions:revisions(plan,files)};
}

export function catalog(root,cache=new Map(),project=value=>value) {
  const directory=safe(root,"docs/plans");
  if(!stat(directory)) return [];
  const ids=new Map();
  for(const entry of readdirSync(directory,{withFileTypes:true})) {
    const id=entry.isFile() && entry.name.endsWith(".md") ? entry.name.slice(0,-3) : entry.name;
    if(!validId(id)) continue;
    const path=entry.isFile()?base+entry.name:base+entry.name+"/plan.md";
    if(!path.endsWith(".md")) continue;
    if(entry.isSymbolicLink()) throw Error("UNSAFE_PATH");
    const raw=read(root,path);
    if(!raw || !/^\uFEFF?---\r?\n/.test(raw)) continue;
    const header=raw.split(/\r?\n---\r?\n/,1)[0];
    if(!/^["']?version["']?\s*:\s*5\s*(?:#.*)?$/m.test(header) && !raw.includes("<!-- planstage:goal -->")) continue;
    need(!ids.has(id),"DUPLICATE_PLAN");
    // Повторно используем только представление списка. Перед каждым чтением
    // сверяем все байты. Допуск всегда строится заново через load().
    const key=entry.isFile()?sha256(raw):null;
    const prior=cache.get(id);
    let summary;
    if(key && key===prior?.key && read(root,base+id+"/plan.md")===null) summary=structuredClone(prior.summary);
    else {
      summary=project(loadDocument(root,id,{path,raw}));
      if(key) cache.set(id,{key,summary:structuredClone(summary)});
    }
    ids.set(id,summary);
  }
  for(const id of cache.keys()) if(!ids.has(id)) cache.delete(id);
  return [...ids.keys()].sort().map(id=>ids.get(id));
}
