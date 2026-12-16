import {checkConnection} from "../core/registry.js";
import {installation,localInstallation} from "./installation.js";
import {snapshotDigest} from "../core/delivery.js";
import {catalog} from "../storage/catalog.js";
import {roots} from "../config/roots.mjs";
import {gitIdentity, localRegistry, readBinding} from "../storage/git-registry.js";
import {checkedRegistry} from "../storage/registry.js";
import {position} from "../storage/transactions.mjs";
import {revision} from "../markdown/entities.mjs";

/** @param {import("../core/delivery.js").Status} status @param {...string} reasons */
export function verdict(status,...reasons) { return {status,reasons}; }

export const hash = data => snapshotDigest(JSON.parse(JSON.stringify(data)));
export const blocked = reason => verdict("BLOCKED",reason);
export const unknown = reason => verdict("UNKNOWN",reason);
export const conflict = out => out.status==="BLOCKED" && out.reasons?.length===1 && out.reasons[0]==="VERSION_CONFLICT";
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
  const {root,settings,adapter}=base;
  const state=installation(root,adapter);
  if (state.kind!=="connected") throw Error(localInstallation(state) ? "INIT_REQUIRED" : state.reason);
  const {binding}=state;
  const {project,source,external}=binding;
  if (settings.composition?.projectId && settings.composition.projectId!==project)
    throw Error("PROJECT_CHANGED");
  if (external!==!!adapter) throw Error("WRONG_SOURCE");
  const clone=gitIdentity(root).clone;
  const registry=checkedRegistry(adapter??localRegistry(root,project),source,snap=>{
    checkConnection(snap,binding,clone);
    if (snap.protocol!==3) throw Error("LEGACY_REGISTRY");
    if (registry.supportsV3Snapshot!==true) throw Error("REGISTRY_UNAVAILABLE");
    guard();
  });
  function guard() {
    const combined = base.storage?.root===root && base.storage.checkRules===base.check && base.storage.checkBinding;
    const current = combined ? combined() : readBinding(root);
    if (hash(current)!==hash(binding)) throw Error("BINDING_CHANGED");
    if (!combined) base.check();
  }
  guard();
  return {...base,project,binding,registry,guard};
}

export function activeDraft(plan) {
  return plan?.schemaVersion===4 && plan.status==="active" &&
    plan.stages.every(stage=>["Pending","Group"].includes(stage.status));
}

export function inventory({root,settings,api}, allowMissing = false, archived = undefined) {
  const issues=[], legacy={}, documents=[], ids=new Set();
  for(const {record:r,validStatus} of catalog(roots(root,settings),undefined,undefined,issues,undefined,undefined,true)) {
    if (!r.slug) {
      // Шаблоны с незаполненным ID учитываем в редакции импорта, но не регистрируем как планы.
      if (!archived || !/\/active\/_(?:[\w-]+-)?template\.md$/.test(r.path) ||
          !/^PLAN-\{\{YYYYMMDD-SLUG\}\}\.?$/.test(r.id ?? "") || /schemaVersion:\s*[34]/.test(r.text))
        throw Error("EXCLUDED_PLAN");
      archived.push([r.id,r.path,r.scope,revision(r.text)]);
      continue;
    }
    if (!r.feature) {
      if (archived) {
        if (r.id && ids.has(r.id)) throw Error("INVALID_CATALOG");
        if (r.id) ids.add(r.id);
        archived.push([r.id,r.path,r.scope,revision(r.text)]);
      }
      if (/schemaVersion:\s*[234]/.test(r.text)) throw Error("INVALID_PLAN");
      continue;
    }
    const {plan}=api.parse(r.text);
    if (!validStatus || !r.id || !plan || plan.id!==r.id || ids.has(r.id)) throw Error("INVALID_CATALOG");
    ids.add(r.id);
    if (plan.schemaVersion===2) legacy[r.id]={path:r.path,scope:r.scope};
    documents.push([r.id,r.path,revision(r.text),plan.schemaVersion]);
  }
  if (issues.some(issue=>!allowMissing || issue.code!=="MISSING_DIRECTORY")) throw Error("INCOMPLETE_CATALOG");
  return {legacy,documents};
}

export function policyConflicts(settings) {
  const config=settings.composition??{};
  const conflicts=[];
  if(config.allowed?.actors && !config.allowed.actors.includes("mixed")) conflicts.push("allowed.actors");
  if(config.defaults?.actors?.mode) conflicts.push("defaults.actors.mode");
  for(const [name,preset] of Object.entries(config.presets??{}))
    if(preset.actors?.mode) conflicts.push("presets."+name+".actors.mode");
  return conflicts;
}

export async function externalRefusal(env) {
  if (!env.binding.external) return;
  try { await env.registry.read(env.project); }
  catch (error) { return error.message==="LEGACY_REGISTRY"?blocked(error.message):unknown("REGISTRY_UNAVAILABLE"); }
}

// Подтверждённое решение относится только к считанной версии всего проекта.
export async function mutate(env,kind,input,decide) {
  const {project,registry}=env;
  const id=input.operationId,inputDigest=hash({kind,input});
  if (!input.dryRun && !opId(id)) return blocked("OPERATION_ID");
  for(let tries=0;tries<16;tries++) {
    const snap=await registry.read(project);
    const saved=!input.dryRun && (snap.operations[id]??snap.state.imported?.[id]);
    if (saved) return saved.inputDigest===inputDigest && saved.kind===kind ? saved : blocked("OPERATION_CONFLICT");
    const {state,scope,version}=snap;
    if (state.phase!=="active" && !(state.phase==="drain" && kind==="release")) return unknown("FROZEN");
    if (!input.dryRun && state.open[id])
      return blocked(state.open[id].inputDigest===inputDigest ? "OPERATION_OPEN" : "OPERATION_CONFLICT");
    const result=await decide(snap);
    if (result.status!=="READY" || input.dryRun) return {scope,version,...result};
    env.guard();
    const out=await registry.apply({project,id,kind,inputDigest,expectedVersion:version,payload:{state,result}},()=>{
      env.guard();
      if (result.localRevision && env.api.locate(input.plan).revision!==result.localRevision)
        throw Error("STALE_REVISION");
    });
    if (!conflict(out)) return out;
  }
  return unknown("BUSY");
}

export function checkCreateHead(root) {
  try { position(root); }
  catch {
    return {...blocked("HEAD_REQUIRED"),message:"Для создания плана нужен первый коммит (HEAD) и именованная ветка Git."};
  }
}
