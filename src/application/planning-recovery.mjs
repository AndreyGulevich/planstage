import { validOutcome } from "../core/registry.js";
import { revision } from "../markdown/entities.mjs";
import { getWorktreeId, lockedAsync } from "../storage/managed-files.js";
import { planningJournal } from "../storage/planning-journal.mjs";
import { journalText } from "../storage/transactions.mjs";
import { actorContext, actorEnvironment } from "./actor.mjs";
import { blocked, environment, hash, unknown } from "./enroll.mjs";
import { operationFacts, operationIntent, resolveOperation } from "./operations.mjs";
import { normalizeCandidate } from "./planning-candidate.mjs";
import { normalizeConstraints } from "./planning-input.mjs";
import { checkScope, confirmsCreation, createdPlan } from "./planning-write.mjs";
import { checkOwner } from "./owner.mjs";
import { recoverLocked } from "./recover.mjs";

/** @typedef {{state:"created",plan:import("./planning-types.js").CreatedPlan}|{state:"notApplied"}} CreationRecovery */
const uncertain=()=>unknown("WRITE_UNCERTAIN");
function requireFact(condition) {
  if (!condition) throw Error("UNCERTAIN_OPERATION");
}

function attemptEnvironment(base,row,journal,lock) {
  const env=actorEnvironment(environment(base),actorContext(base));
  const guard=()=>{
    lock.check();
    env.guard();
    checkScope(base,row);
    const current=journal.read().rows.find(r=>r.requestId===row.requestId);
    requireFact(current && hash(current)===hash(row));
  };
  guard();
  return {...env,guard};
}

// Общая сверка операций отличает pending от open и finished. Для planning
// дополнительно обязательны точная регистрация, область и исполнитель.
async function inspectAttempt(env,row,lock) {
  const {project,registry}=env;
  const {operationId:id,registration,inputDigest,planId,revision:expected}=row.attempt;
  const entry={operationId:id,kind:"builderCreate",inputDigest,actor:row.actor};
  const intent=operationIntent(env,id);
  if (intent) requireFact(hash(intent)===hash(entry));
  const snapshot=await registry.read(project);
  env.guard();
  const {state}=await resolveOperation(env,snapshot,entry);
  const key="open:"+hash(id);
  const {op:registered,open}=await operationFacts(env,snapshot,key);
  const current=await registry.read(project);
  env.guard();
  requireFact(current.digest===snapshot.digest && hash(operationIntent(env,id))===hash(intent) && !open);
  if (state==="pending") {
    requireFact(!registered && (!registration || intent && snapshot.version>=registration.expectedVersion));
    return {snapshot,state};
  }
  requireFact(intent && registration?.id===key && registered && validOutcome(registered,key,true) &&
    registered.kind==="open" && registered.status==="READY" && registered.version===registration.expectedVersion+1);
  const op=snapshot.operations[id] ?? snapshot.state.imported?.[id] ?? snapshot.state.open[id];
  requireFact(op.actor===row.actor && op.plan===planId && op.worktree===getWorktreeId(lock) &&
    op.stage===undefined && typeof op.journalDigest==="string" && /^[a-f0-9]{64}$/.test(op.journalDigest));
  if (state==="open") {
    requireFact(hash(op)===registered.inputDigest && op.exclusive===true && op.localRevision===expected &&
      op.result?.id===planId && typeof op.result.path==="string" && op.result.path && op.effect?.track===true);
  } else {
    // Закрытая операция без локальной транзакции не проходит через recoverLocked.
    if (op.ownership) {
      requireFact((await checkOwner(env,op.ownership)).status==="READY");
      env.guard();
    }
    // У builderCreate с привязанным просмотром нет успешной записи без изменений.
    const refused=op.applied===false && op.status!=="READY";
    requireFact(validOutcome(op,id,true) && op.version>registered.version && op.scope===registered.scope &&
      (refused || confirmsCreation(env.root,row,op)));
  }
  return {snapshot,state,op};
}

function settle(journal,row,env,created) {
  const {version}=journal.read();
  journal.change(version,draft=>{
    env.guard();
    const current=draft.rows.find(r=>r.requestId===row.requestId);
    requireFact(current?.rowVersion===row.rowVersion);
    current.phase=created?"created":"matched";
    current.updatedAt=Date.now();
    delete current.lastPhase;
    delete current.reason;
    if (!created) {
      (current.previousOperationIds??=[]).push(current.attempt.operationId);
      delete current.attempt;
      delete current.candidateProof;
    }
  });
}

// Конкурируем с отправленным open за одну версию. Даже при потере
// ответа исход устанавливает следующая полная сверка попытки.
async function fenceRegistration(env,row,attempt) {
  const {project,registry,guard}=env;
  const {operationId,registration:{expectedVersion}}=row.attempt;
  const {version,state}=attempt.snapshot;
  requireFact(version===expectedVersion && state.phase==="active");
  const kind="planningFence", id="planning-fence:"+hash(operationId);
  const inputDigest=hash({kind,operationId,project,expectedVersion});
  guard();
  await registry.apply({project,id,kind,inputDigest,expectedVersion,payload:{state}},guard);
  guard();
}

async function reconcile(env,row,journal,lock,facts) {
  const {operationId,planId:plan,registration}=row.attempt;
  if (facts.state==="pending" && env.binding.external && registration) {
    requireFact(journalText(lock)===null);
    if (facts.snapshot.version===registration.expectedVersion) {
      const {scope}=facts.snapshot;
      await fenceRegistration(env,row,facts);
      facts=await inspectAttempt(env,row,lock);
      requireFact(facts.snapshot.scope===scope);
    }
    requireFact(facts.snapshot.version>registration.expectedVersion);
  }
  const {snapshot,state,op}=facts;
  const text=journalText(lock);
  if (state==="pending") {
    requireFact(text===null);
    settle(journal,row,env,false);
    return null;
  }
  if (text!==null || state==="open") {
    if (text!==null && (state==="open" || op.applied)) {
      requireFact(revision(text)===op.journalDigest);
      const path=state==="open"?op.result.path:op.path;
      requireFact(JSON.parse(text).files.some(f=>f.path===path && revision(f.after)===row.attempt.revision));
    }
    const result=await recoverLocked(env,{operationId,plan},lock,snapshot,env.guard);
    env.guard();
    requireFact(typeof result.applied==="boolean" && journalText(lock)===null);
    facts=await inspectAttempt(env,row,lock);
    requireFact(facts.state==="finished" && hash(facts.op)===hash(result));
  }
  settle(journal,row,env,facts.op.applied);
  return facts.op.applied ? facts.op : null;
}

/**
 * Только сверка CLI может завершить запись или удалить журнал. Для уже
 * подтверждённой строки тот же путь читает результат без эффектов.
 * @param {import("../storage/planning-journal.mjs").PlanningRow} row
 * @returns {Promise<import("./codex-types.js").Result<CreationRecovery>>}
 */
export async function recoverCreation(base,api,row) {
  try {
    row=structuredClone(row);
    checkScope(base,row);
    const journal=planningJournal(base.root);
    const receipt=await lockedAsync(base.root,async lock=>{
      const env=attemptEnvironment(base,row,journal,lock);
      const facts=await inspectAttempt(env,row,lock);
      if ((row.lastPhase??row.phase)==="writing") return reconcile(env,row,journal,lock,facts);
      requireFact(["created","linked"].includes(row.phase) && facts.state==="finished" && facts.op.applied===true);
      return facts.op;
    });
    checkScope(base,row);
    return {status:"READY",value:receipt?{state:"created",plan:createdPlan(api,row,receipt)}:{state:"notApplied"}};
  } catch { return uncertain(); }
}

// Повтор create не запускает preview и не восстанавливает транзакцию.
export async function repeatPlanning(base,api,row,input) {
  const catalog=await api.builder.catalog();
  checkScope(base,row);
  const constraints=normalizeConstraints(catalog,input.constraints);
  const candidate=normalizeCandidate(input.candidate);
  if (!candidate || hash(constraints)!==row.constraintsDigest ||
      hash({constraints,candidate})!==row.candidateProof.inputHash) return blocked("CONFLICT");
  if (row.phase!=="created" && row.phase!=="linked") return uncertain();
  const result=await recoverCreation(base,api,row);
  return result.status==="READY" && result.value.state==="created" ? {status:"READY",value:result.value.plan} : uncertain();
}
