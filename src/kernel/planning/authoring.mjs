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
