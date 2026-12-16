import {randomUUID} from "node:crypto";
import {existsSync,lstatSync,readdirSync,realpathSync} from "node:fs";
import {isAbsolute,join,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {isDeepStrictEqual} from "node:util";
import {caseResult,permitted,trialExitCode} from "./run.mjs";

const roles=["owner","other"];
const actions=["migrate.apply","migrate.rollback"];

// Принимаем только самостоятельные клоны с собственным каталогом Git.
// Внешний реестр не подключаем даже для просмотра.
function isolated(copies) {
  if(!Array.isArray(copies) || copies.length!==2) return false;
  const roots=copies.map(({root})=>realpathSync(root));
  return copies.every(({root,registry,disposable},i)=>{
    const git=join(roots[i],".git"), linked=join(git,"worktrees");
    return isAbsolute(root) && disposable===true && registry===undefined &&
      !roots[i].startsWith(roots[1-i]+sep) && roots[i]!==roots[1-i] &&
      lstatSync(git).isDirectory() && !existsSync(join(git,"commondir")) &&
      (!existsSync(linked) || !readdirSync(linked).length);
  });
}

async function actorsMatch(copy,actors) {
  const {owner,other}=actors;
  if(owner.id===other.id || owner.project!==other.project || owner.server!==other.server) return false;
  for(const role of roles) {
    const actor=actors[role],provider=copy.providers[role];
    if(actor.kind!=="human" || actor.source!=="gitlab" || !actor.authorized || actor.revoked ||
        provider.type!=="gitlab" || provider.project!==copy.providers.owner.project ||
        String((await provider.currentUser()).id)!==actor.id) return false;
  }
  return true;
}

// Контроль исходных ссылок дополняет побайтовую сверку описи и журнала.
function shaReferences(previous,documents) {
  return documents.map(({id})=>previous.locate(id).text.match(/\b(?:[a-f0-9]{64}|[a-f0-9]{40})\b/gi)??[]);
}

async function admissions(clients,plan) {
  const rows=[];
  for(const role of roles) {
    const {previous,actor}=clients[role];
    if(previous.locate(plan.id)?.revision!==plan.legacy.revision) return [];
    const result=await previous.eligibility(plan.id,"ST-01",undefined,{actor:actor.id});
    rows.push(result.status);
  }
  return rows;
}

export async function runConsumerTrial(trial={}) {
  const {copies,previous,candidate,actors,observe,legacyAdmission}=trial;
  const cases=[],differences=[],rollback=[],prepared=[];
  const report={cases,differences,rollback};
  function record(scenario,actual,reason,{expected="READY",actorRole="owner",effects=0,manualShaEdits=0,limitations}={}) {
    const reasons=Array.isArray(reason)?reason:reason?[reason]:[];
    const row=caseResult(trial,{scenario,actual,expected,actorRole,client:"migration",policy:"single-owner",
      reasons,effects,manualShaEdits,limitations:limitations??(actual==="UNKNOWN"?reasons:[])});
    cases.push(row);
    if(actual!==expected && actual!=="UNKNOWN") differences.push(scenario);
    return actual===expected;
  }
  function stop(reason,actual="UNKNOWN") {
    record("consumer",actual,reason);
    return report;
  }
  try {
    if(!Array.isArray(copies) || copies.length<2 || copies.some(copy=>!copy?.root)) return stop("COPIES_REQUIRED");
    if(!isolated(copies) || trial.registry!==undefined) return stop("UNSAFE_COPIES","BLOCKED");
    if(typeof legacyAdmission!=="function") return stop("ADMISSION_UNPROVEN");
    if(typeof observe!=="function" || typeof previous!=="string" || typeof candidate!=="string" ||
       !isAbsolute(previous) || !isAbsolute(candidate) ||
       realpathSync(previous)===realpathSync(candidate)) return stop("CLIENT_REQUIRED");
    const load=root=>import(pathToFileURL(join(root,"dist/index.js")));
    const old=await load(previous),next=await load(candidate);
    if(old.version!=="0.15.0" || !next.createPlanStageCore) return stop("CLIENT_REQUIRED");

    for(const [index,copy] of copies.entries()) {
      if(typeof copy.verifyOwner!=="function" || roles.some(role=>!actors?.[role] ||
          typeof copy.providers?.[role]?.currentUser!=="function")) return stop("CLIENT_REQUIRED");
      if(!await actorsMatch(copy,actors)) return stop("IDENTITY_MISMATCH","BLOCKED");
      const {root,providers,verifyOwner}=copy;
      const name="copy-"+(index+1)+".";
      const clients=Object.fromEntries(roles.map(role=>[role,{actor:actors[role],
        previous:old.createPlanStage({root,provider:providers[role]})}]));
      const exclusive=async({action})=>isolated(copies) && permitted(trial,"migrate."+action,root) &&
        await actorsMatch(copy,actors);
      const core=next.createPlanStageCore({root,actor:actors.owner,
        policy:{coordination:{server:actors.owner.server}},
        observe:scope=>observe({...scope,root}),
        legacyAdmission:scope=>legacyAdmission({...scope,root,
          previous:scope.actor.id===actors.owner.id?clients.owner.previous:clients.other.previous}),
        migration:{provider:providers.owner,verifyOwner,comparisonActor:actors.other,exclusive}});
      const migration=core.migration;
      const before=await migration.inspect();
      if(!record(name+"inspect",before.status,before.status!=="READY"?"INVENTORY_UNAVAILABLE":null)) return report;
      if(before.project!==actors.owner.project || !before.inventory.registry?.source.startsWith("local:"))
        return stop("BINDING_MISMATCH","BLOCKED");
      const view=await migration.preview();
      const reasons=["ADMISSION_CHANGED","ADMISSION_UNPROVEN"].filter(code=>view.reasons.some(r=>r.code===code));
      if(!record(name+"preview",view.status,view.status==="READY"?null:
        reasons.length?reasons:"PREVIEW_FAILED")) return report;
      const checks=view.inventory.admissions.checks;
      const plan=view.plans.find(p=>p.coordination.mode==="single-owner" &&
        checks.some(c=>c.id===p.id && c.actor.id===actors.owner.id && c.unit==="ST-01" && c.before==="READY"));
      if(!plan) return stop("STAGE_REQUIRED");
      const original=await admissions(clients,plan);
      for(const [i,role] of roles.entries()) {
        const expected=i===0?"READY":"BLOCKED";
        const check=checks.find(c=>c.id===plan.id && c.action==="begin" && c.unit==="ST-01" &&
          c.actor.id===actors[role].id);
        if(original[i]!==expected || check?.before!==original[i])
          return stop("LEGACY_ADMISSION_MISMATCH",!original[i]||original[i]==="UNKNOWN"?"UNKNOWN":"BLOCKED");
        record(name+"begin."+role,check.after,null,{expected,actorRole:role});
      }
      const references=shaReferences(clients.owner.previous,before.inventory.documents);
      prepared.push({name,copy,clients,plan,migration,before,view,original,references,operationId:randomUUID()});
    }
    if(trialExitCode(cases)!==0) return report;
    if(!copies.every(({root})=>actions.every(effect=>permitted(trial,effect,root)))) {
      for(const {name} of prepared) for(const action of actions)
        record(name+action,"UNKNOWN","WRITE_NOT_AUTHORIZED",{limitations:["WRITE_NOT_AUTHORIZED"]});
      return report;
    }
    for(const item of prepared) {
      const {name,view,migration,operationId,copy}=item;
      // UNKNOWN может прийти уже после публикации. Подтверждённая запись в
      // журнале считается эффектом, даже когда ответ применения потерян.
      item.attempted=true;
      let applied;
      try { applied=await migration.apply({operationId,digest:view.digest}); }
      catch { applied={status:"UNKNOWN"}; }
      if(applied.status!=="READY") {
        const state=next.coreMigration.migrationState(copy.root);
        const written=state.operationId===operationId;
        item.attempted=written || state.status==="UNKNOWN";
        record(name+"apply",applied.status,"APPLY_FAILED",{effects:written?1:0});
        break;
      }
      record(name+"apply","READY",null,{effects:1});
      let verified;
      try { verified=await migration.verify({operationId}); }
      catch { verified={status:"UNKNOWN"}; }
      if(!record(name+"verify",verified.status,verified.status!=="READY"?"VERIFY_FAILED":null)) break;
    }
    for(const {name,copy,attempted,original,references,clients,plan,migration,before,operationId} of prepared) {
      if(!attempted) continue;
      let result;
      try {
        const preview=await migration.rollback({operationId});
        result=preview.status==="READY"?await migration.rollback({operationId,digest:preview.digest}):preview;
      } catch { result={status:"UNKNOWN"}; }
      rollback.push(result.status);
      if(result.status!=="READY") {
        record(name+"rollback",result.status,"ROLLBACK_FAILED",{limitations:["RESTORE_UNPROVEN"]});
        continue;
      }
      record(name+"rollback","READY",null,{effects:1});
      try {
        const after=await migration.inspect();
        if(after.status!=="READY") {
          record(name+"restore",after.status,"RESTORE_UNPROVEN",{limitations:["RESTORE_UNPROVEN"]});
          continue;
        }
        const restored=shaReferences(clients.owner.previous,before.inventory.documents);
        const manualShaEdits=references.filter((values,i)=>!isDeepStrictEqual(values,restored[i])).length;
        const same=isDeepStrictEqual(before,after) && await actorsMatch(copy,actors) &&
          isDeepStrictEqual(original,await admissions(clients,plan));
        record(name+"restore",same?"READY":"BLOCKED",same?null:"RESTORE_MISMATCH",{manualShaEdits});
      } catch {
        record(name+"restore","UNKNOWN","RESTORE_UNPROVEN");
      }
    }
    return report;
  } catch {
    return stop("TRIAL_UNAVAILABLE");
  }
}
