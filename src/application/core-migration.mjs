import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {safe} from "../config/roots.mjs";
import {read} from "../storage/transactions.mjs";
import {pendingEntries} from "../kernel/store.mjs";
import {load} from "../kernel/document.mjs";
import {configPath,identity,settings} from "../kernel/project.mjs";
import {digest,failure} from "../kernel/hash.mjs";
import {syncPolicyIssues} from "../kernel/planning/preparation.mjs";
import {createMigration} from "../kernel/legacy/index.mjs";
import {compareAdmissions,originalConstraints} from "../kernel/legacy/parity.mjs";
import {authorizeCore} from "./core-access.mjs";

const ok={version:1,status:"READY",reasons:[]};
const denied=failure("LEGACY_DENIED");

// Кандидат получает собственный локальный журнал. Из рабочей копии не
// переносим полномочия, Git, секреты, настройки окружения или рабочие логи.
function stage(root,{project,plans,outputs,coreInputs}) {
  function put(path,text) {
    const target=safe(root,path);
    mkdirSync(dirname(target),{recursive:true,mode:0o700});
    writeFileSync(target,text,{flag:"wx",mode:0o600});
  }
  for(const [path,text] of Object.entries(outputs)) put(path,text);
  for(const [path,text] of Object.entries(coreInputs)) if(text!==null) put(path,text);
  const row={version:1,root,project,operationId:"candidate",ids:plans.map(p=>p.id),
    constraints:originalConstraints(plans),phase:"active"};
  put(".planstage/local-v5/migration/migration.json",JSON.stringify({...row,checksum:digest(row)}));
}

function subjects(plan,actor,inventory,comparisonActor) {
  const cases=[{id:plan.id,actor,action:"status"}];
  const c=plan.coordination;
  const people=new Map([[actor.id,actor]]);
  if(c.mode==="single-owner") {
    // Явно пустой ID исключает выбор текущего пользователя или рабочей копии.
    // Контрольный другой ID не удостоверяет реального второго пользователя.
    const id=String(c.owner)==="1"?"2":"1";
    const other=comparisonActor??{id,kind:"human",source:"gitlab",project:plan.project,server:actor.server,authorized:true};
    if(other.id!==actor.id) people.set(other.id,other);
    people.set("",{id:"",authorized:false});
    for(const person of people.values()) cases.push({id:plan.id,actor:person,action:"owner"});
  }
  if(plan.legacy.draftsOnly) cases.push({id:plan.id,actor,action:"activate"});
  if(plan.status!=="active" && !plan.legacy.draftsOnly) return cases;
  const assigned=["self","planned","coordinator"].includes(c.mode);
  if(assigned && !plan.legacy.draftsOnly) {
    for(const id of Object.keys(inventory.configuration.composition?.actors??{}))
      people.set(id,{id,source:"local"});
  }
  for(const unit of plan.units) {
    if(unit.retired || unit.kind==="group" || unit.progress==="done") continue;
    const action=assigned?"claim":"begin";
    for(const person of people.values()) cases.push({id:plan.id,actor:person,unit:unit.id,action});
  }
  return cases;
}

async function verifyCandidate(data,options,open) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"planstage-candidate-")));
  const {inventory,project,plans}=data;
  try {
    stage(root,data);
    const {createPlanStage}=await import("../index.js");
    const {registry,provider,trusted}=options.migration??{};
    const previous=createPlanStage({root:options.root,registry,provider,trusted});
    const comparison=options.migration?.comparisonActor;
    const other=comparison && await identity({actor:comparison},{project});
    if(other && (other.id===options.actor.id || other.project!==project || other.server!==options.actor.server ||
        other.source!=="gitlab" || !other.authorized || other.kind!=="human"))
      return {...failure("ADMISSION_UNPROVEN","UNKNOWN"),checks:[],differences:[]};
    const rows=plans.flatMap(plan=>subjects(plan,options.actor,inventory,other));
    const current=open({...options,root,project});
    const result=await compareAdmissions({inventory,candidate:plans,subjects:rows,
      legacy:async({subject:{action,id,actor,unit}})=>{
        const plan=plans.find(p=>p.id===id);
        // До запуска сравнения equivalence уже проверила currentUser и
        // применимость согласованной редакции на стороне прежнего клиента.
        if(action==="owner") return actor.id===options.actor.id?ok:denied;
        if(action==="status") return previous.locate(id)?.revision===plan.legacy.revision?ok:denied;
        if(plan.legacy.draftsOnly || plan.legacy.status==="verifying" ||
            plan.units.find(u=>u.id===unit)?.legacyStatus==="Blocked" && action==="begin") return denied;
        if(plan.coordination.mode==="single-owner" && actor.id!==options.actor.id) {
          const isolated=createPlanStage({root:options.root,registry,trusted,provider:{type:"gitlab",project:provider.project,
            ...(actor.id && {currentUser:async()=>({id:Number(actor.id)})})}});
          return isolated.eligibility(id,unit,undefined,{actor:actor.id});
        }
        return previous.eligibility(id,unit,undefined,{actor:actor.id});
      },
      core:async({subject:{action,id,actor,unit}})=>{
        if(action==="owner") {
          const owner=plans.find(p=>p.id===id).coordination.owner;
          if(actor.authorized===false) return denied;
          if(actor.source!=="gitlab" || !actor.authorized || !actor.server || !actor.project)
            return failure("IDENTITY_REQUIRED","UNKNOWN");
          return actor.project===project && actor.id===String(owner) && actor.kind==="human"?ok:denied;
        }
        if(action==="status") {
          const result=await current.read({id,action});
          if(result.status!=="READY") return result;
          return digest(result.plan)===digest(plans.find(p=>p.id===id))?ok:failure("MIGRATION_MODEL_CHANGED");
        }
        const probe=actor.id===options.actor.id?current:open({...options,root,project,actor,
          ...(options.identify && {identify:()=>actor})});
        return probe.preview({id,action,unit,operationId:"candidate-check"});
      }});
    return result;
  } finally {rmSync(root,{recursive:true,force:true});}
}

async function authorizeInventory(options,{inventory,plans,project},action) {
  if(!inventory.core) {
    const issue=inventory.issues.find(i=>i.path===configPath);
    return failure(issue?.code??"CONFIG_INVALID",issue?.status);
  }
  const {policy}=settings(options.root,{...options,project});
  for(const row of inventory.documents) {
    const subject=plans.find(p=>p.id===row.id)??{id:row.id,project,units:[],checks:[],requirements:[]};
    const access=await authorizeCore(options,{project,policy,actor:options.actor,action,subject,phase:"read"});
    if(access.status!=="READY") return access;
  }
  return ok;
}

async function authorizeMigrated(root,options,scope,id) {
  let subject;
  try {subject=load(root,id)?.plan;} catch {return failure("INVENTORY_UNAVAILABLE","UNKNOWN");}
  if(!subject || subject.project!==scope.project) return failure("INVENTORY_UNAVAILABLE","UNKNOWN");
  return authorizeCore(options,{...scope,subject});
}

export function createCoreMigration(options,open) {
  const {root,project,actor}=options;
  return createMigration({...options.migration,root,project,actor,coreOptions:options,
    authorizeInventory:data=>authorizeInventory(options,data,"migrate"),
    authorizeResult:async ({ids,project,operationId})=>{
      const {policy}=settings(root,{...options,project});
      for(const id of ids) {
        const access=await authorizeMigrated(root,options,{project,policy,actor,action:"migrate",phase:"read",operationId},id);
        if(access.status!=="READY") return access;
      }
      return ok;
    },
    verifyCandidate:data=>verifyCandidate(data,options,open)});
}

// Клиент сам выбирает operationId. Даже без содержимого операции этот ID
// может выдавать название закрытого плана или чужой задачи.
export async function visibleJournal(root,options,config,actor,action) {
  const {project,policy,area}=config;
  const migration={...config.migration};
  const scope={project,policy,actor,action,phase:"read"};
  const pending=[];
  const entries=pendingEntries(area,project);
  for(const entry of entries) {
    if(entry.actorDigest!==digest(actor)) continue;
    const {plan,id,unit}=entry.access??{};
    let subject=plan;
    if(id&&!subject) {
      try {subject=load(root,id)?.plan;} catch {continue;}
    }
    if(id&&!subject) continue;
    const access=await authorizeCore(options,{...scope,subject,unit,assignment:true,operationId:entry.operationId});
    if(access.status!=="READY") continue;
    const subjects=[...(entry.access?.group??[]).map(row=>row.plan),entry.access?.rollbackSource].filter(Boolean);
    let allowed=true;
    for(const subject of subjects) {
      const current=await authorizeCore(options,{...scope,subject,assignment:true,operationId:entry.operationId});
      if(current.status!=="READY") {allowed=false;break;}
    }
    if(allowed) pending.push(entry.operationId);
  }
  let restricted=false;
  if(options.observe && migration.ids) {
    const ids=[];
    for(const id of migration.ids) {
      const access=await authorizeMigrated(root,options,scope,id);
      if(access.status==="READY") ids.push(id);
      else restricted=true;
    }
    migration.ids=ids;
    if(restricted) delete migration.operationId;
  }
  return {migration,pending,restricted,needsRecovery:entries.length>0};
}

export async function doctor(root,options,config,actor,inspectPlans) {
  const {project,policy}=config;
  const {migration,pending,restricted,needsRecovery}=await visibleJournal(root,options,config,actor,"doctor");
  const legacy=read(root,".planstage/config.yaml")!==null || read(root,".planflow/config.yaml")!==null;
  const result=restricted?failure("INVENTORY_UNAVAILABLE","UNKNOWN"):legacy?
    await createMigration({...options.migration,root,project:options.project,actor,
      coreOptions:options,authorizeInventory:data=>authorizeInventory({...options,root,actor},data,"doctor")}).inspect():ok;
  const view=await inspectPlans();
  if(view.status!=="READY") return view;
  const inventory=result.inventory??{core:{version:3,policyDigest:digest(policy)},documents:[],issues:[]};
  for(const {id,status,revisions} of view.plans)
    inventory.documents.push({id,status,version:5,path:view.paths.get(id),revision:revisions.files});
  inventory.issues=[...inventory.issues,...view.issues];
  const syncIssues=syncPolicyIssues(policy);
  const issues=[...result.reasons,...view.issues,...migration.reasons,...syncIssues];
  for(const id of inventory.registry?.open??[]) if(!pending.includes(id)) pending.push(id);
  for(const operation of inventory.registry?.operations??[]) if(operation.state!=="finished" && operation.operationId)
    pending.push(operation.operationId);
  if(migration.phase && !migration.active && migration.operationId) pending.push(migration.operationId);
  if(needsRecovery||pending.length) issues.push({code:"RECOVERY_REQUIRED",message:"Сверьте незавершённые операции.",status:"UNKNOWN"});
  const blocked=syncIssues.length>0 || [result,migration,...view.issues].some(r=>r.status==="BLOCKED");
  const nextActions=pending.length?["recover","migrate inspect"]:view.partial&&!legacy?["doctor","list"]:issues.length?["migrate inspect","doctor"]:
    migration.active?["migrate verify"]:legacy?["migrate preview"]:["list"];
  return {version:1,status:blocked?"BLOCKED":issues.length?"UNKNOWN":"READY",project:result.project??project,
    inventory,issues,partial:view.partial||restricted||legacy&&!result.inventory,reasons:issues,pending,nextActions,migration};
}
