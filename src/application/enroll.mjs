import {snapshotDigest} from "../core/delivery.js";
import {catalog} from "../storage/catalog.js";
import {roots} from "../config/roots.mjs";
import {gitIdentity, localRegistry, readBinding, writeBinding} from "../storage/git-registry.js";
import {checkedRegistry} from "../storage/registry.js";
import {authorize, verdict} from "./authority.js";
import {revision} from "../markdown/entities.mjs";

export const hash = data => snapshotDigest(JSON.parse(JSON.stringify(data)));
export const blocked = reason => verdict("BLOCKED",reason);
export const unknown = reason => verdict("UNKNOWN",reason);
export const conflict = out => out.reasons?.includes("VERSION_CONFLICT");
export const success = data => ({...data,status:"READY",reasons:[]});
export const pending = (state,plan,stage) => Object.values(state.open).some(o=>
  o.plan===plan && (!stage || o.exclusive || stage===o.stage));
export const opId = id => typeof id==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id) && !(id in Object.prototype);
export function classifyPlan({state},id,path) {
  if (pending(state,id)) return "unknown";
  if (state.migrated.includes(id) || state.tracked.includes(id)) return "managed";
  const old=Object.hasOwn(state.legacy,id) && state.legacy[id];
  const canonical=p=>p.replace(/\/(active|verifying|completed|cancelled)\/([^/]+\.md)$/,"/$2");
  return old && canonical(old.path)===canonical(path) ? "legacy" : "unknown";
}

export function environment(base) {
  const {root,settings,adapter}=base, binding=readBinding(root);
  if (!binding?.active) throw Error("NOT_ENROLLED");
  const {project,source,external}=binding;
  if (settings.composition?.projectId && settings.composition.projectId!==project)
    throw Error("PROJECT_CHANGED");
  if (external!==!!adapter) throw Error("WRONG_SOURCE");
  const registry=checkedRegistry(adapter??localRegistry(root,project),source);
  function guard() {
    if (hash(readBinding(root))!==hash(binding)) throw Error("BINDING_CHANGED");
    base.check();
  }
  guard();
  return {...base,project,binding,registry,guard};
}

export async function permission(env,input,role,action,object,options={}) {
  return authorize({project:env.project,mode:env.binding.mode,plan:input.plan??"",stage:input.stage,
    actor:input.actor,role,action,revision:object,...options},env.authority);
}

function inventory({root,settings,api}) {
  const issues=[], legacy={}, documents=[];
  for(const {record:r,validStatus} of catalog(roots(root,settings),undefined,undefined,issues)) {
    if (!r.feature) {
      if (/schemaVersion:\s*[234]/.test(r.text)) throw Error("INVALID_PLAN");
      continue;
    }
    const {plan}=api.parse(r.text);
    if (!validStatus || !r.id || !plan || plan.id!==r.id || Object.hasOwn(legacy,r.id)) throw Error("INVALID_CATALOG");
    if (plan.schemaVersion===2) legacy[r.id]={path:r.path,scope:r.scope};
    documents.push([r.id,r.path,revision(r.text),plan.schemaVersion]);
  }
  if (issues.length) throw Error("INCOMPLETE_CATALOG");
  return {legacy,documents};
}

export async function upgrade(env,input) {
  if(!env.registry.supportsV4) return unknown("UNSUPPORTED_PROTOCOL");
  return mutate(env,"upgrade",input.dryRun?{...input,operationId:"preview-"+hash(input)}:input,async snap=>{
    if(snap.protocol!==1) return blocked("ALREADY_UPGRADED");
    if(snap.state.assignments.length || Object.keys(snap.state.open).length) return blocked("ACTIVE_ASSIGNMENTS");
    const config=env.settings.composition??{};
    const conflicts=[];
    if(config.allowed?.actors && !config.allowed.actors.includes("mixed")) conflicts.push("allowed.actors");
    if(config.defaults?.actors?.mode) conflicts.push("defaults.actors.mode");
    for(const [name,preset] of Object.entries(config.presets??{}))
      if(preset.actors?.mode) conflicts.push("presets."+name+".actors.mode");
    if(conflicts.length) return {...blocked("POLICY_CONFLICT"),fields:conflicts};
    const digest=hash([snap.digest,env.settings,env.trusted,input.actor]);
    const decision=await permission(env,{actor:input.actor},"coordinator","upgrade",digest);
    if(decision.status!=="READY") return decision;
    if(!input.dryRun && digest!==input.digest) return blocked("STALE_PREVIEW");
    return success({digest,previousDigest:snap.digest,protocol:2,plans:snap.state.tracked.length});
  });
}

export async function enroll(base,input) {
  const {root,settings,adapter}=base;
  const {mode,operationId}=input;
  const project=input.project??settings.composition?.projectId;
  if (!project || typeof project!=="string" || !["declared","verified"].includes(mode) ||
      (settings.composition?.projectId && settings.composition.projectId!==project)) return blocked("ENROLLMENT");
  const clone=gitIdentity(root).clone;
  const original=readBinding(root);
  const registry=checkedRegistry(adapter??localRegistry(root,project));
  const binding={mode,project,source:registry.source,external:!!adapter,active:false};

  const snap=await registry.read(project);
  const digestInput=hash({kind:"enroll",input,clone});
  const pendingBinding={...binding,pendingDigest:digestInput,pendingVersion:snap.version,pendingId:operationId};
  // При продвижении версии прежняя условная запись уже невозможна.
  // Потерянный успешный ответ требует повтора именно исходной команды.
  const retry=original && !original.active && original.pendingVersion<snap.version &&
    !snap.operations[original.pendingId] && !snap.state.clones?.includes(clone);
  if (original) {
    const {pendingDigest,pendingVersion,pendingId,...bound}=original;
    if (hash(bound)!==hash({...binding,active:original.active}) ||
        (!original.active && !retry && pendingDigest!==digestInput)) return unknown("BINDING_CHANGED");
  }
  const saved=snap.operations[operationId];
  if (saved && original && saved.inputDigest===digestInput) {
    if (!original.active) writeBinding(root,{...binding,active:true},original);
    return saved;
  }
  if (saved) return blocked("OPERATION_CONFLICT");
  if (original?.active || (snap.version && (snap.state.mode!==mode || snap.state.phase!=="active")))
    return unknown("ALREADY_BOUND");
  const current=inventory(base);
  if (!snap.version && current.documents.some(d=>d[3]!==2)) return unknown("UNREGISTERED_V3");
  const digest=hash({binding,clone,current,settings,version:snap.version});
  const allowed=await permission({...base,binding,project},input,"coordinator","enroll",digest);
  if (allowed.status!=="READY") return allowed;
  if (input.dryRun) return success({digest,scope:snap.scope,version:snap.version,plans:current.documents.length});
  if (digest!==input.digest || !opId(operationId)) return blocked("STALE_PREVIEW");
  base.check();
  if (hash(inventory(base))!==hash(current)) return unknown("CATALOG_CHANGED");
  const state=snap.version?snap.state:{mode,project,phase:"active",legacy:current.legacy,migrated:[],
    bases:{},assignments:[],counters:{},open:{},history:[],tracked:[],clones:[]};
  if (!state.clones.includes(clone)) state.clones.push(clone);
  const pending=(!original || retry)?pendingBinding:original;
  if (pending!==original) writeBinding(root,pending,original);
  const out=await registry.apply({project,id:operationId,kind:"enroll",expectedVersion:snap.version,
    inputDigest:digestInput,payload:{state}});
  if (out.status==="READY") writeBinding(root,{...binding,active:true},pending);
  return out;
}

// Подтверждённое решение относится только к считанной версии всего проекта.
export async function mutate(env,kind,input,decide) {
  const {project,registry}=env;
  const id=input.operationId,inputDigest=hash({kind,input});
  if (!opId(id)) return blocked("OPERATION_ID");
  for(let tries=0;tries<16;tries++) {
    const snap=await registry.read(project);
    const saved=snap.operations[id]??snap.state.imported?.[id];
    if (saved) return saved.inputDigest===inputDigest && saved.kind===kind ? saved : blocked("OPERATION_CONFLICT");
    const {state,scope,version}=snap;
    if (state.phase!=="active" && !(state.phase==="drain" && kind==="release")) return unknown("FROZEN");
    if (state.open[id]) return blocked("OPERATION_OPEN");
    const result=await decide(snap);
    if (result.status!=="READY" || input.dryRun) return {scope,version,...result};
    env.guard();
    const out=await registry.apply({project,id,kind,inputDigest,expectedVersion:version,payload:{state,result}});
    if (!conflict(out)) return out;
  }
  return unknown("BUSY");
}
