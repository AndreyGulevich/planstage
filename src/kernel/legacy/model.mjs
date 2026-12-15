import { hash } from "../../application/enroll.mjs";
import { rows } from "../../markdown/parser.mjs";
import { revision } from "../../markdown/entities.mjs";
import { ids, inspectPlan } from "../../validation/plan.mjs";
import { checkOwner } from "../../application/owner.mjs";
import { verifyEnterprise } from "../../application/readiness.mjs";
import { Blocked } from "../../providers/gitlab.mjs";
import { requireThat } from "./decisions.mjs";

const plain = value => JSON.parse(JSON.stringify(value));
const normalize = text => text.replace(/\r\n/g,"\n");

function delivery(plan,policy,enterprise) {
  const {delivery:method,target,epic,epicMerge} = plan.strategy;
  const provider = {commit:"git",pr:"github",mr:"gitlab",manual:"manual"}[method];
  return {strategy:method==="manual"?"manual":"stage",provider,method,target,
    stageTarget:epic??target,epic,epicMerge,distinctPerStage:true,
    integrationRequired:!!epic && epicMerge!=="none",enterpriseGitlab:enterprise,
    workflow:policy.workflow,size:policy.size};
}

function checksOf(plan,stage) {
  const leaves = plan.stages.filter(s=>!["Group","Retired"].includes(s.status));
  return plan.checks.filter(c=>{
    const explicit = ids(plan.source.slice(c.start,c.end),"ST");
    return leaves.length===1 && !explicit.length || explicit.includes(stage) ||
      plan.links.some(l=>l.stage===stage && l.check===c.id);
  });
}

function unit(plan,stage) {
  const {id,title,status,dependencies} = stage;
  const checks = checksOf(plan,id);
  const group = id.split(".")[0];
  const parent = group!==id && plan.stages.some(s=>s.id===group && s.status==="Group") ? group : undefined;
  const done = ["Accepted","Committed","Merged","Retired"].includes(status);
  return {id,title,kind:status==="Group"?"group":"stage",parent,
    criterion:checks.map(c=>c.id+" "+c.title).join("\n"),
    dependsOn:status==="Retired"?[]:dependencies,paths:plan.stageFiles?.[id]??[],
    progress:done?"done":["In progress","InProgress","Review"].includes(status)?"in_progress":"pending",
    ...(status==="Blocked" && {blocked:true,blockReason:null,previousProgress:null}),
    ...(status==="Retired" && {retired:true,blocked:true}),
    owner:plan.composition?.actors.owners?.[id],legacyStatus:status};
}

function distinct(plan) {
  const evidence = new Set();
  for (const stage of plan.stages) {
    if (!["Committed","Merged"].includes(stage.status)) continue;
    const value = rows(plan.source.slice(stage.start,stage.end))[0]?.[6];
    if (!value || value==="-") continue;
    requireThat(!evidence.has(value),"SHARED_STAGE_DELIVERY");
    evidence.add(value);
  }
}

// Из прежнего паспорта получаем требования и происхождение сведений.
// Назначения, полномочия и действующие решения никогда не читаем из плана.
export function convert({record,resolved,project,snapshot,binding,receipts}) {
  const {parsed:{plan,diagnostics},profile,policy} = resolved;
  const {schemaVersion:version,composition,source,id,status} = plan;
  const {state} = snapshot??{};
  const enterprise = profile.family==="enterprise";
  const ownership = composition?.ownership;
  const mode = ownership?"single-owner":composition?.actors.assignment??(composition?"self":"none");
  const checks = plan.checks.map(({id,title})=>{
    const units = plan.stages.filter(s=>!["Group","Retired"].includes(s.status) &&
      checksOf(plan,s.id).some(c=>c.id===id)).map(s=>s.id);
    return {id,title,type:"manual",required:true,unit:units.length===1?units[0]:undefined,units};
  });
  const series = receipts.some(r=>r.series);
  if (!series) distinct(plan);
  const draft = status==="active" && (diagnostics.length || !plan.stages.length ||
    composition && !state?.bases[id] && !ownership || ownership && !/!\d+/.test(plan.sections.passport??""));
  return plain({version:5,project,id,generation:1,title:plan.title,goal:normalize(plan.sections.goal??""),
    status:status==="verifying"?"active":draft?"draft":status,
    ...(status==="verifying" && {phase:"verifying",executionRestricted:true}),
    layout:"file",schema:plan.schema,type:plan.type??"feature",workflow:"guided",
    coordination:{mode,owner:ownership?.owner,identity:ownership?"gitlab":undefined,
      planned:composition?.actors.owners,category:composition?.actors.mode,
      limit:ownership?undefined:composition?.execution.maxParallel,
      exclusivity:composition && !ownership?(composition.execution.mode==="parallel"?"files":"stage"):"none",
      registry:state&&!ownership&&composition?(binding.external?"shared":"local"):"none"},
    delivery:delivery(plan,policy,enterprise),units:plan.stages.map(s=>unit(plan,s)),checks,
    requirements:[],
    documents:{legacy:normalize(source)},
    legacy:{version,status,enterprise,requirements:plan.requirements.map(({id,title})=>({id,title})),path:record.path,scope:record.scope,revision:revision(source),
      managed:version!==2,registered:!!state,registryDraftsOnly:!!state?.draftsOnly,
      draftsOnly:!!state?.draftsOnly && version!==2 && !ownership,
      source:snapshot?.scope,priority:plan.priority,links:plan.links,decisions:plan.decisions,
      strategy:plan.strategy,composition,definitionsSha256:plan.definitionsSha256,
      policyDigest:hash(policy),basis:state?.bases[id],receipts,seriesHistoryOnly:series,
      diagnostics:diagnostics.map(d=>d.code)}});
}

// Прежний проверяющий проходит все редакции MR и обе цели эпика.
// Режим проверки только согласования не подтверждает поставку этапов.
export async function equivalence(context,record,candidate,storage,output) {
  const {provider,verifyOwner,root} = context;
  const ownership = candidate.legacy.composition?.ownership;
  if (!ownership) return;
  const identity = await checkOwner({root,provider},ownership);
  requireThat(identity.status==="READY",identity.reasons[0],identity.status);
  if (candidate.status==="draft") return;
  requireThat(typeof verifyOwner==="function","OWNER_APPROVAL_REQUIRED");
  const info = inspectPlan({plan:record.text,mode:"draft",checkContracts:true},storage);
  requireThat(info.ownership?.owner===ownership.owner && !info.errors.length,"INVALID_OWNER_PLAN");
  let proof;
  try {
    proof = await verifyEnterprise(storage,{...record,revision:candidate.legacy.revision},info,provider,
      {delivered:true,final:true,seriesOnly:true,stages:[],evidence:{records:[]}});
  } catch (error) {
    requireThat(false,"OWNER_APPROVAL_UNVERIFIED",error instanceof Blocked?"BLOCKED":"UNKNOWN");
  }
  const {project,projectId,target,stageTarget,targetSha,planTargetSha,approvedRevision,sources,history} = proof;
  const targets = {[target]:planTargetSha,[stageTarget]:targetSha};
  requireThat(target===candidate.delivery.target && stageTarget===candidate.delivery.stageTarget &&
    [targetSha,planTargetSha].every(s=>/^[a-f0-9]{40,64}$/.test(s)),"OWNER_TARGET_CHANGED");
  const mr = sources[0];
  const receipt = plain({project:candidate.project,gitlab:project,projectId,id:candidate.id,scope:record.scope,
    owner:ownership.owner,mr:mr.mr,head:mr.headSha,merged:mr.mergedSha,approvedRevision,
    source:candidate.legacy.revision,targets,history:hash(history),parser:[4,5],conversion:1,
    model:hash(candidate),result:hash(output)});
  const decision = await verifyOwner(structuredClone(receipt));
  requireThat(decision?.status==="READY" && decision.digest===hash(receipt),"OWNER_EQUIVALENCE_REQUIRED",
    decision?.status==="UNKNOWN"?"UNKNOWN":"BLOCKED");
  return receipt;
}
