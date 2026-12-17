import {bindTasks,executableUnits} from "../document.mjs";
import {sha256} from "../hash.mjs";

import {own,filled,same} from './common.mjs';

export function templateFor(node,plan,policy) {
  const role=node.role??node.id;
  const text=own(policy.templates,node.template??role);
  if(!filled(text)) return undefined;
  const fields={title:plan.title,goal:plan.goal,role,id:plan.id,project:plan.project};
  return text.replace(/{{(goal|title|role|id|project)}}/g,(_,name)=>fields[name]??'');
}

export function proposal(plan) {
  const text=id=>{
    const value=own(plan.documents,id);
    return typeof value==='string'?value:value?.text;
  };
  return {goal:plan.goal,scope:text('scope'),alternatives:text('options')??text('alternatives'),
    questions:text('questions'),risks:text('risks'),deltas:plan.requirements};
}

export async function explore({root,actor,project,options,query,plans}) {
  const {createRequirements}=await import('./requirements.mjs');
  const sources=options.sources??{};
  const catalog=createRequirements({root,project,sources,clients:options.requirementClients});
  const result={rules:[],decisions:[],alternatives:[],questions:[],unavailable:[]};
  for(const [id,source] of Object.entries(sources)) {
    if(source.access===false||source.access?.read===false) continue;
    const search=await catalog.search({source:id,actor,project,query});
    if(search.status!=='READY'||!Array.isArray(search.matches)) {
      result.unavailable.push(id);
      continue;
    }
    for(const {id:rule,area,text,name,block,anchor} of search.matches)
      result.rules.push({source:id,id:rule,area,text:text??block,name,anchor});
  }
  for(const plan of plans) {
    for(const [section,key] of [['decisions','decisions'],['design','decisions'],['options','alternatives'],
      ['alternatives','alternatives'],['questions','questions']]) {
      const doc=own(plan.documents,section);
      const text=typeof doc==='string'?doc:[doc?.text,...Object.values(doc?.sections??{})].filter(filled).join('\n');
      if(text&&(!query||text.toLowerCase().includes(query)||plan.title.toLowerCase().includes(query)))
        result[key].push({plan:plan.id,status:plan.status,section,text});
    }
  }
  return result;
}

export function revisionImpact(before,after,impact,facts) {
  const documents=[...new Set([...Object.keys(before.documents),...Object.keys(after.documents)])]
    .filter(id=>!same(own(before.documents,id),own(after.documents,id)));
  const affected=new Set([...impact.changed,...impact.subjects]);
  const all=affected.has('plan');
  const units=[...before.units,...after.units];
  for(const delta of [...before.requirements,...after.requirements]) {
    if(all||affected.has(delta.id)) for(const id of [...delta.units,...delta.checks]) affected.add(id);
  }
  const dependencies=new Set();
  for(const id of affected) for(const unit of units) {
    if(!unit.dependsOn?.some(d=>all||(d.id??d)===id)&&!(unit.parent&&(all||unit.parent===id))) continue;
    dependencies.add(unit.id);
    affected.add(unit.id);
  }
  const checks=[...new Set([...before.checks,...after.checks].filter(c=>all||affected.has(c.id)||affected.has(c.unit)||
    (!c.unit&&affected.size>0)).map(c=>c.id))];
  const decisions=[...(facts.reviews??[]),...(facts.acceptances??facts.approvals??[])]
    .filter(r=>!r.superseded&&(all||r.subject==='plan'||affected.has(r.subject?.id??r.subject)))
    .map(({subject,id,type,decision})=>({subject,id,type,decision}));
  return {...impact,documents,dependencies:[...dependencies],checks,decisions,
    ...(before.goal!==after.goal&&{suggestion:{action:'follow-up',previous:before.id}})};
}

// Ранее указанные ID имеют приоритет над порядком новых пунктов.
// Вставляем ID только в первую строку, не собирая Markdown из descriptions.
export function proposeBindings(graph,tasks,files) {
  const fail=message=>({status:"BLOCKED",reasons:[{code:"TASK_BINDING",message}]});
  const format=tasks[0]?.taskFormat;
  const layout=executableUnits(graph,format);
  if(layout.status!=="READY") return layout;
  const {units,executable,stages}=layout.value;
  const available=new Set(executable),planned=[],lines=new Map();
  for(const task of tasks) {
    const words=task.description.split(/\s+/);
    const candidates=format==="custom"?words:[words[format==="spec-driven"?1:0]];
    const ids=candidates.filter(word=>units.has(word)||/^[A-Z]+-\d+$/.test(word));
    if(ids.length>1 || ids.length && !available.delete(ids[0]))
      return fail("Неоднозначный, лишний или повторный ID "+ids.join(", "));
    planned.push({...task,unitId:ids[0]});
  }
  for(const task of planned) {
    if(task.unitId) continue;
    const {sourcePath,line}=task;
    const id=[...available].find(id=>{
      const path=format==="planstage"?"stages/"+(stages.get(id)??"root")+"/tasks.md":units.get(id).sourcePath;
      return !path||path===sourcePath;
    });
    if(!id) return fail("Нет привязки для "+sourcePath+"#"+line);
    available.delete(id);
    task.unitId=id;
    const bytes=files[sourcePath];
    if(sha256(bytes)!==task.sha256) return fail("Изменился файл "+sourcePath);
    if(!lines.has(sourcePath)) lines.set(sourcePath,bytes.toString("utf8").split("\n"));
    const rows=lines.get(sourcePath);
    const prefix=format==="spec-driven"?/^(\s*[-*+]\s+\[[ xX]\]\s+\d+\.\d+[^\S\r\n]+)/:
      /^(\s*[-*+]\s+\[[ xX]\][^\S\r\n]+)/;
    if(!prefix.test(rows[line-1])) return fail("Нельзя вставить ID в "+sourcePath+"#"+line);
    rows[line-1]=rows[line-1].replace(prefix,"$1"+id+" ");
    task.description=task.description.replace(format==="spec-driven"?/^(\d+\.\d+\s+)/:/^/,"$&"+id+" ");
  }
  const bound=bindTasks(planned,graph);
  if(bound.status!=="READY") return bound;
  const edits=Object.fromEntries([...lines].map(([path,rows])=>[path,Buffer.from(rows.join("\n"))]));
  return {status:"READY",value:{tasks:bound.value,edits}};
}

import {fromMarkdown} from "mdast-util-from-markdown";
import {parse} from "yaml";

export function draftPreparation(contents) {
  const rows={questions:[],decisions:[],areas:[]};
  for(const [path,text] of contents) {
    if(!path.endsWith(".md") || path.startsWith("specs/")) continue;
    for(const node of fromMarkdown(text).children) {
      if(node.type!=="code" || node.lang!=="yaml" || node.meta!=="planstage") continue;
      const {preparation}=parse(node.value);
      for(const key of Object.keys(rows)) rows[key].push(...(preparation[key]??[]));
    }
  }
  return rows;
}

export function taskDestinations(binding,plan) {
  const layout=executableUnits(plan,binding.taskFormat);
  if(layout.status!=="READY") return layout;
  const {executable,stages,units}=layout.value;
  return {status:"READY",value:Object.fromEntries([...executable].map(id=>[id,
    binding.taskFormat==="planstage"?"stages/"+(stages.get(id)??"root")+"/tasks.md":
      units.get(id).sourcePath??binding.apply.tracks]))};
}
