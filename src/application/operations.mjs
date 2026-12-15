import { randomUUID } from "node:crypto";
import { actorId } from "../core/composition.js";
import { changeSlot, gitIdentity, loadSlot, operationSlot, operationSlots } from "../storage/git-files.mjs";
import { blocked, hash, opId, success, unknown } from "./enroll.mjs";
import { actorContext } from "./actor.mjs";

const planId = plan => typeof plan==="string" && /^PLAN-\d{8}-[A-Z0-9-]+$/.test(plan);
function decode(slot, project, value) {
  const { operationId, actor, kind, inputDigest, plan, checksum } = value;
  const entry = { operationId, actor, kind, inputDigest, ...(plan!==undefined && {plan}) };
  if (!opId(operationId) || !actorId(actor) || !opId(kind) || !/^[0-9a-f]{64}$/.test(inputDigest) ||
      typeof inputDigest!=="string" || plan!==undefined && !planId(plan) ||
      slot.id!==operationSlot(slot.identity,project,operationId).id || checksum!==hash([slot.seal,entry]))
    throw Error("INVALID_OPERATION");
  return entry;
}

function remember(env, entry) {
  const {root,project} = env;
  const slot = operationSlot(gitIdentity(root),project,entry.operationId);
  return changeSlot(root,slot,current=>{
    env.guard();
    if (current!==null) {
      const prior = decode(slot,project,current);
      return {value:current,result:hash(prior)===hash(entry)};
    }
    return {value:{...entry,checksum:hash([slot.seal,entry])},result:true};
  });
}

export async function runOperation(base, kind, input, execute) {
  const {actor} = base.actor ? base : actorContext(base,input.actor);
  const operationId = input.operationId===undefined ? randomUUID() : input.operationId;
  if (!opId(operationId)) return {...blocked("OPERATION_ID"),actor};
  const normalized = {...input,actor,operationId};
  const result = decision => ({...decision,actor,operationId});
  try {
    const entry = {operationId,actor,kind,inputDigest:hash({kind,input:normalized}),
      ...(planId(input.plan) && {plan:input.plan})};
    if (!remember(base,entry)) return result(blocked("OPERATION_CONFLICT"));
  } catch {
    return result(unknown("OPERATION_UNAVAILABLE"));
  }
  try {
    return result(await execute(normalized));
  } catch (error) {
    return result(unknown(/^[A-Z_]+$/.test(error.message)?error.message:"WRITE_UNCERTAIN"));
  }
}

async function resolve(env, snapshot, entry) {
  const {operationId:id,kind,inputDigest} = entry;
  const {state,operations} = snapshot;
  const saved = operations[id], imported = state.imported?.[id], open = state.open[id];
  const found = await env.registry.lookup(env.project,id);
  if (saved && hash(saved)!==hash(found) || found && !saved || open && (saved || imported) ||
      saved && imported && hash(saved)!==hash(imported)) throw Error("INCONSISTENT_OPERATION");
  const op = saved ?? imported ?? open;
  if (!op) return {...entry,state:"pending"};
  if (op.operationId!==id || op.kind!==kind || op.inputDigest!==inputDigest ||
      op.actor!==undefined && op.actor!==entry.actor || op.status==="UNKNOWN" && op.applied!==false)
    throw Error("INCONSISTENT_OPERATION");
  return {...entry,...(planId(op.plan) && {plan:op.plan}),state:open?"open":"finished"};
}

export async function operations(env) {
  let operations = [];
  try {
    const slots = operationSlots(gitIdentity(env.root),env.project);
    let incomplete = false;
    for (const slot of slots) {
      try {
        if (!slot) throw Error("INVALID_OPERATION");
        const entry = decode(slot,env.project,loadSlot(slot));
        operations.push({...entry,state:"unknown"});
      } catch {
        // Не доверяем повреждённой записи, но сохраняем остальные ID.
        incomplete = true;
      }
    }
    const snapshot = await env.registry.read(env.project);
    for (const [i,entry] of operations.entries()) {
      try { operations[i] = await resolve(env,snapshot,entry); }
      catch { /* Сохраняем ID даже при недоступности отдельного результата. */ }
    }
    if ((await env.registry.read(env.project)).digest!==snapshot.digest) throw Error("STALE_SNAPSHOT");
    env.guard();
    if (!incomplete && operations.every(o=>o.state!=="unknown")) return success({operations});
  } catch {
    operations = operations.map(entry=>({...entry,state:"unknown"}));
  }
  return {...unknown("OPERATIONS_UNAVAILABLE"),operations};
}
