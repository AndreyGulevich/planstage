import { checkOwner } from "./owner.mjs";
import { isDeepStrictEqual } from "node:util";
import { recheck } from "./check-evidence.js";
import { deliveryPosition } from "./evidence.js";
import { cleanupManaged, getWorktreeId, lockedAsync, recoverManaged } from "../storage/managed-files.js";
import { hasPlanningOperation } from "../storage/planning-journal.mjs";
import { blocked, conflict, hash, opId, unknown } from "./enroll.mjs";
import { assignment, owns } from "./assignments.mjs";
import { fingerprint, journalText } from "../storage/transactions.mjs";
import { profileFiles } from "../storage/profiles.mjs";
import { loadSchema } from "../schemas/registry.js";
import { resolveType } from "../schemas/types.js";

export function inputState(env,{paths,definition,delivery}) {
  const {root,settings,trusted,storage} = env;
  let portable = !!storage?.portable;
  if (definition) {
    const {schema,type,expected} = definition;
    const profile = loadSchema(root,schema);
    portable = profile.family !== "enterprise";
    if (resolveType(profile,type,profileFiles(root)).definitionsSha256 !== expected)
      throw Error("DEFINITIONS_CHANGED");
  }
  const position = delivery && deliveryPosition({root,portable},delivery.strategy,delivery.final);
  return hash({settings,trusted,position,config:storage?.configRevision,profile:storage?.profile,
    proof:paths.map(path=>[path,fingerprint(root,path)])});
}

export function checkInputs(env,inputs) {
  env.guard();
  if (inputState(env,inputs) !== inputs.digest) throw Error("INPUT_CHANGED");
}


export function registered(state, op) {
  if (op.ownership) return op.ownership.mode==="single" && !assignment(state,op) &&
    !state.bases[op.plan] && !state.legacy[op.plan] && op.assignmentVersion===undefined;
  const current = assignment(state,op);
  return owns(current,op) && current.localRevision === op.sourceRevision &&
    current.assignmentVersion === state.counters[op.plan+"/"+op.stage];
}

function update(state, op, version) {
  const {plan,stage,localRevision,effect = {}} = op;
  const result = {...op.result, localRevision};
  if (stage && !op.ownership) {
    const current = assignment(state,op);
    const key = plan+"/"+stage;
    result.assignmentVersion = ++state.counters[key];
    current.assignmentVersion = result.assignmentVersion;
    current.localRevision = localRevision;
  }
  if (effect.basis) {
    state.bases[plan] = {...effect.basis,version};
    result.basis = version;
  }
  if (effect.clearBasis) delete state.bases[plan];
  if (effect.migrated) {
    if (!state.migrated.includes(plan)) state.migrated.push(plan);
    if (op.result?.migratedRows) (state.migratedRows ??= {})[plan] = op.result.migratedRows;
    delete state.legacy[plan];
  }
  if (effect.track && !state.tracked.includes(plan)) state.tracked.push(plan);
  return result;
}

// Между регистрацией и закрытием другие назначения могут продвинуться.
// Обновляем только свою запись поверх свежего снимка, даже при повторе CAS.
/** @param {()=>void} [guardClosing] */
export async function finish(env, op, tx, applied, decision = blocked("NOT_APPLIED"), guardClosing=undefined) {
  const {project,registry} = env;
  const {operationId:id,kind,inputDigest,plan,stage,actor,worktree,journalDigest} = op;
  for (let attempt=0;attempt<16;attempt++) {
    const {state,version,scope} = await registry.read(project);
    if (!["active","drain"].includes(state.phase) || !state.open[id] || hash(state.open[id]) !== hash(op) ||
        (stage && !registered(state,op))) return unknown("RESERVATION_CHANGED");
    delete state.open[id];
    const fields = applied ? update(state,op,version+1) : {
      status:decision.status, reasons:decision.reasons, assignmentVersion:op.assignmentVersion, localRevision:op.sourceRevision,
    };
    const result = {...fields,plan,stage,actor,worktree,journalDigest,applied};
    tx.check();
    guardClosing?.();
    const out = await registry.apply({project,id,kind,inputDigest,expectedVersion:version,payload:{state,result}},guardClosing);
    guardClosing?.();
    if (conflict(out)) continue;
    if (out.status === "UNKNOWN" && out.applied !== false) return out;
    if (out.applied !== applied || out.worktree !== worktree || out.journalDigest !== journalDigest ||
        out.inputDigest !== inputDigest || out.kind !== kind || out.status !== (applied?"READY":decision.status) ||
        !applied && hash(out.reasons)!==hash(decision.reasons))
      return unknown("UNCERTAIN_CLOSE");
    // runOperation добавляет исполнителя и ID команды к возвращаемому решению.
    // До очистки проверяем именно ответ адаптера по всем полям закрытия planning.
    if (guardClosing) {
      const expected = {status:"READY",reasons:[],...result,scope,operationId:id,version:version+1,kind,inputDigest};
      if (Object.entries(expected).some(([key,value])=>!isDeepStrictEqual(out[key],value)))
        return unknown("UNCERTAIN_CLOSE");
    }
    tx.cleanup();
    return out;
  }
  return unknown("BUSY");
}

// Под блокировкой копии проверяем в том числе старые попытки. Сам номер
// поручения доступен только через planning в исходной области исполнителя.
export function planningRefusal(lock,id) {
  if (hasPlanningOperation(lock,id))
    return {...blocked("PLANNING_RECONCILE_REQUIRED"),
      message:"Выполните planstage planning reconcile REQUEST_ID --json с номером поручения."};
}

export function replay(env,lock,saved) {
  env.guard();
  if (saved.worktree !== getWorktreeId(lock) || typeof saved.applied !== "boolean")
    return unknown("WRONG_WORKTREE");
  cleanupManaged(lock,saved,saved.journalDigest,saved.applied);
  return saved;
}

export async function recover(env,input) {
  const {operationId:id} = input;
  if (!opId(id)) return blocked("OPERATION_ID");
  try {
    return await lockedAsync(env.root,async lock => {
      env.guard();
      const snapshot = await env.registry.read(env.project);
      return recoverLocked(env,input,lock,snapshot);
    });
  } catch {
    return unknown("RECOVERY_UNCERTAIN");
  }
}

// Вызывающий уже владеет блокировкой рабочей копии. Для planning снимок
// дополнительно сверен с намерением, регистрацией и исходной попыткой.
/** @param {()=>void} [guardClosing] */
export async function recoverLocked(env,input,lock,{state,operations},guardClosing=undefined) {
  const {operationId:id} = input;
  guardClosing?.();
  const saved = operations[id] ?? state.imported?.[id];
  const op = saved ?? state.open[id];
  if (op && op.operationId!==id) return unknown("RECOVERY_UNCERTAIN");
  if (!guardClosing) {
    const denied=planningRefusal(lock,id);
    if (denied) return denied;
  }
  if (!op?.journalDigest || op.worktree !== getWorktreeId(lock)) return unknown("WRONG_WORKTREE");
  const {plan,stage} = op;
  if (input.plan !== undefined && input.plan !== plan) return blocked("WRONG_PLAN");
  if (op.ownership) {
    const owner=await checkOwner(env,op.ownership);
    if (owner.status!=="READY") return owner;
    guardClosing?.();
  }
  if (saved) return replay(env,lock,saved);
  if (!["active","drain"].includes(state.phase) || (stage && !registered(state,op)))
    return unknown("RESERVATION_CHANGED");
  // В старых незавершённых записях нет данных для повторной сверки цели.
  if ((op.kind==="complete" || op.result?.stageDigest) && !op.inputs?.delivery?.strategy)
    return unknown("DELIVERY_SNAPSHOT_REQUIRED");
  const hasJournal=journalText(lock)!==null;
  if (hasJournal && (op.checks || op.result?.checksDigest)) {
    if (!op.checks || op.checks.digest!==op.result.checksDigest) return unknown("CHECK_SNAPSHOT_REQUIRED");
    const verified=await recheck(env,op.checks);
    if (verified.status!=="READY") return verified;
  }
  const tx = recoverManaged(lock,op,op.journalDigest,() => {
    if (!hasJournal && journalText(lock)!==null) throw Error("JOURNAL_CHANGED");
    guardClosing?.();
    checkInputs(env,op.inputs);
  },op.before);
  return finish(env,op,tx,tx.applied,undefined,guardClosing);
}
