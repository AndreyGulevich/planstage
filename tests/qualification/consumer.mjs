import {snapshot} from "./project.mjs";
import {existsSync,lstatSync,readdirSync,realpathSync} from "node:fs";
import {isAbsolute,join,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {isDeepStrictEqual} from "node:util";
import {caseResult,permitted} from "./run.mjs";

const roles=["owner","other"];
const actions=["probe.attach","probe.migrate","probe.rollback"];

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
    if(actor.kind!=="human" || actor.source!=="gitlab" || actor.authorized!==true || actor.revoked!==false ||
        provider.type!=="gitlab" || provider.project!==copy.providers.owner.project ||
        String((await provider.currentUser()).id)!==actor.id) return false;
  }
  return true;
}

// Проверяет прежний допуск только прежним клиентом. Оба участника
// получают отказ нового Core, никакие роли или права не импортируются.
export async function runConsumerTrial(trial={}) {
  const {copies,previous,candidate,actors}=trial;
  const cases=[],differences=[];
  const report={cases,differences};
  function record(scenario,actual,reason,{expected="READY",actorRole="owner",manualShaEdits=0}={}) {
    const reasons=reason?[reason]:[];
    cases.push(caseResult(trial,{scenario,actual,expected,actorRole,client:"core-v6",policy:"legacy-refusal",
      reasons,manualShaEdits,limitations:actual==="UNKNOWN"?reasons:[]}));
    if(actual!==expected && actual!=="UNKNOWN") differences.push(scenario);
    return report;
  }
  const stop=(reason,actual="UNKNOWN")=>record("consumer",actual,reason);
  try {
    if(!Array.isArray(copies) || copies.length<2 || copies.some(copy=>!copy?.root)) return stop("COPIES_REQUIRED");
    if(!isolated(copies) || trial.registry!==undefined) return stop("UNSAFE_COPIES","BLOCKED");
    if(![previous,candidate].every(p=>typeof p==="string"&&isAbsolute(p)) ||
       realpathSync(previous)===realpathSync(candidate)) return stop("CLIENT_REQUIRED");
    const load=root=>import(pathToFileURL(join(root,"dist/index.js")));
    const old=await load(previous),next=await load(candidate);
    if(old.version!=="0.15.0" || !next.createPlanStageCore) return stop("CLIENT_REQUIRED");
    if(!/^[a-f0-9]{64}$/.test(trial.packageDigest)) return stop("PACKAGE_UNPROVEN");
    if(!copies.every(copy=>actions.every(effect=>permitted(trial,effect,copy.root)))) return stop("WRITE_NOT_AUTHORIZED");
    if(!copies.every(copy=>copy.plan && copy.change && roles.every(role=>actors?.[role] &&
        typeof copy.providers?.[role]?.currentUser==="function"))) return stop("CLIENT_REQUIRED");
    const prepared=[];
    async function inspect(copy) {
      const {root,plan,providers}=copy;
      if(!await actorsMatch(copy,actors) || providers.owner.project!==actors.owner.project ||
        new URL(providers.owner.project).host!==actors.owner.server) return {error:"IDENTITY_MISMATCH"};
      const baseline={};
      for(const role of roles) {
        const previous=old.createPlanStage({root,provider:providers[role]});
        const document=previous.locate(plan);
        const decision=await previous.eligibility(plan,"ST-01",undefined,{actor:actors[role].id});
        baseline[role]={status:decision.status,reasons:decision.reasons,revision:document.revision,
          references:document.text.match(/\b(?:[a-f0-9]{64}|[a-f0-9]{40})\b/gi)??[]};
      }
      return baseline;
    }
    for(const [index,copy] of copies.entries()) {
      const name="copy-"+(index+1)+".";
      const before=snapshot(copy.root);
      const baseline=await inspect(copy);
      if(baseline.error) return stop(baseline.error,"BLOCKED");
      for(const role of roles) {
        const expected=role==="owner"?"READY":"BLOCKED";
        const {status,reasons}=baseline[role];
        const actual=role==="other" && status==="BLOCKED" && !isDeepStrictEqual(reasons,["NOT_PLAN_OWNER"])
          ?"MISMATCH":status;
        record(name+"baseline."+role,actual,actual!==expected?"ADMISSION_UNPROVEN":
          actual==="BLOCKED"?"NOT_PLAN_OWNER":null,{expected,actorRole:role});
      }
      prepared.push({name,before,baseline,copy});
    }
    if(cases.some(r=>r.actual!==r.expected)) return report;
    for(const {name,before,baseline,copy} of prepared) {
      const {root,change:id}=copy;
      try {
        for(const actorRole of roles) {
          const core=next.createPlanStageCore({root,actor:{...actors[actorRole],session:actorRole,workspace:name}});
          if(core.migration!==undefined) record(name+"migration","BLOCKED","LEGACY_API");
          for(const effect of actions) {
            const action=effect.slice(6),code=action==="attach"?"UNSUPPORTED_FORMAT":"INVALID_REQUEST";
            for(const method of ["preview","apply"]) {
              if(!await actorsMatch(copy,actors)||!isolated(copies)||!permitted(trial,effect,root)) {
                record(name+effect,"UNKNOWN","WRITE_NOT_AUTHORIZED");
                break;
              }
              const reply=await core[method]({id,action,...(method==="apply"&&{digest:"a".repeat(64),operationId:"old"})});
              const valid=reply.status==="BLOCKED"&&reply.reasons.some(r=>r.code===code)&&!reply.stamp&&!reply.digest;
              record(name+effect+"."+method+"."+actorRole,valid?"BLOCKED":reply.status==="BLOCKED"?"MISMATCH":reply.status,
                valid?code:"REFUSAL_UNPROVEN",{actorRole,expected:"BLOCKED"});
            }
          }
        }
      } catch {record(name+"probe","UNKNOWN","TRIAL_UNAVAILABLE");}
      try {
        const after=await inspect(copy);
        const same=isDeepStrictEqual(before,snapshot(root))&&isDeepStrictEqual(baseline,after);
        const manualShaEdits=roles.filter(r=>!isDeepStrictEqual(baseline[r].references,after[r]?.references)).length;
        record(name+"preservation",same?"READY":"BLOCKED",same?null:"RESTORE_MISMATCH",{manualShaEdits});
      } catch {record(name+"preservation","UNKNOWN","RESTORE_UNPROVEN");}
    }
    return report;
  } catch {return stop("TRIAL_UNAVAILABLE");}
}
