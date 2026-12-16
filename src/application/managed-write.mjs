import { getWorktreeId, lockedAsync, prepareManaged, recoverManaged } from "../storage/managed-files.js";
import { previewUnderLock, read, journalText } from "../storage/transactions.mjs";
import { readHeader, readSelector } from "../core/diagnostics.js";
import { marker } from "../markdown/render.js";
import { blocked, conflict, hash, opId, pending, success, unknown } from "./enroll.mjs";
import { checkOwner } from "./owner.mjs";
import { recheck, reviewValid } from "./check-evidence.js";
import { checkInputs, finish, inputState, planningRefusal, registered, replay } from "./recover.mjs";
export { recover } from "./recover.mjs";

// При восстановлении документ может состоять из частей двух редакций.
// Заранее сохраняем селектор целевого документа, без его текста.
function inputs(env,ready,evidence,kind) {
  const paths = new Set();
  if (typeof evidence === "string") {
    paths.add(evidence);
    evidence = JSON.parse(read(env.root,evidence));
  }
  for (const record of [...(evidence?.records ?? []),...(evidence?.agent?.evidence?.runs ?? [])])
    if (typeof record?.log === "string") paths.add(record.log);
  const {change,plan,result} = ready;
  const path = result?.path ?? change.result?.path ?? env.api?.locate(plan).path;
  const after = name => change.files.find(file => file.path === name)?.after;
  let text = path && after(path);
  if (text?.startsWith(marker)) text = after(path.slice(0,-3)+"/plan.md")?.replace(/^<!-- planflow:part 0 -->\r?\n/,"");
  const selector = text && readSelector(text);
  const context = {paths:[...paths]};
  if (kind==="complete" || result?.stageDigest || ready.ownership && (ready.stage || kind==="transition")) {
    context.delivery={strategy:env.api.locate(plan).strategy,final:kind==="complete"};
  }
  if (selector && selector.schemaVersion !== 2) {
    const header = env.storage.resolveDocument?.(text).header ?? readHeader(text,{},selector.schema);
    context.definition = {schema:selector.schema,type:selector.type,expected:header.definitionsSha256};
  }
  return {...context,digest:inputState(env,context)};
}

async function start(env, lock, kind, input, prepare, guards) {
  const {project,registry} = env;
  const {operationId:id,actor,assignmentVersion,revision:sourceRevision,dryRun} = input;
  const inputDigest = hash({kind,input});
  for (let attempt=0;attempt<16;attempt++) {
    const snapshot = await registry.read(project);
    const {state,version,scope} = snapshot;
    const saved = !dryRun && (snapshot.operations[id] ?? state.imported?.[id]);
    if (saved && (guards || saved.operationId!==id)) return unknown("WRITE_UNCERTAIN");
    // Новое ручное создание со свежим UUID не зависит от журнала planning.
    // Явный ID может принадлежать попытке ещё до регистрации в реестре.
    if (!dryRun && !guards && (saved || kind==="builderCreate" && !env.generateOperationId)) {
      const denied=planningRefusal(lock,id);
      if (denied) return denied;
    }
    if (saved?.ownership) {
      const current=await checkOwner(env,saved.ownership);
      if (current.status!=="READY") return current;
    }
    if (saved) return saved.inputDigest === inputDigest && saved.kind === kind ? (saved.changed===false ? saved : replay(env,lock,saved)) : blocked("OPERATION_CONFLICT");
    if (state.phase !== "active") return unknown("FROZEN");
    if (!dryRun && state.open[id])
      return blocked(state.open[id].inputDigest===inputDigest ? "OPERATION_OPEN" : "OPERATION_CONFLICT");
    env.guard();
    const ready = dryRun ? await previewUnderLock(lock,() => prepare(snapshot,lock)) : await prepare(snapshot,lock);
    if (ready.status) return {scope,version,...ready};
    const {plan,stage,change,localRevision,exclusive,effect,result} = ready;
    if (pending(state,plan,exclusive ? undefined : stage)) return blocked("WRITE_IN_PROGRESS");
    const op = {operationId:id,kind,inputDigest,plan,stage,actor,exclusive,localRevision,
      sourceRevision,assignmentVersion,effect,result,worktree:getWorktreeId(lock)};
    if (ready.ownership) {
      const current=await checkOwner(env,ready.ownership);
      if (current.status!=="READY") return current;
      op.ownership=ready.ownership;
    }
    if (stage && !registered(state,op)) return blocked("VERSION");
    op.inputs = inputs(env,ready,input.evidence,kind);
    if (ready.checks) {
      const {requirements,digest}=ready.checks;
      op.checks={requirements,digest};
      result.checksDigest=digest;
      const decision=await recheck(env,op.checks);
      if (decision.status!=="READY") return decision;
    }
    // Проверка исходного документа действует лишь до первой замены.
    // Дальше за согласованность всех частей отвечает журнал.
    const beforeWrite=()=>{
      checkInputs(env,op.inputs);
      for (const check of ready.guards??[]) check();
    };
    beforeWrite();
    const guard = token => { checkInputs(env,op.inputs); change.guard?.(token); };
    const tx = prepareManaged(lock,op,{...change,guard});
    const changed = change.files.some(f => f.before !== f.after);
    if (dryRun)
      return success({...result,operationId:id,scope,version,assignmentVersion,localRevision,changed});
    if (!changed && guards) return unknown("WRITE_UNCERTAIN");
    if (!changed) {
      const receipt={...result,assignmentVersion,localRevision,changed,plan,stage,actor,worktree:op.worktree,applied:false};
      const out=await registry.apply({project,id,kind,inputDigest,expectedVersion:version,payload:{state,result:receipt}},env.guard);
      if (conflict(out)) continue;
      return out;
    }
    op.journalDigest = tx.digest;
    op.before = tx.before;
    state.open[id] = op;
    // У одной команды собственные ID регистрации и закрытия. Даже при
    // совпадении входа две копии не смогут разделить одну регистрацию.
    const registration = {id:"open:"+hash(id),expectedVersion:version};
    const writing = guards && {...guards.attempt,registration};
    const guardClosing = guards && (()=>guards.guardClosing(writing));
    if (guards) await guards.guardWriting(guards.attempt,"beforeRegister");
    const out = await registry.apply({project,...registration,kind:"open",
      inputDigest:hash(op),payload:{state}},()=>{
      env.guard();
      guards?.beforeApply(writing);
    });
    if (guards) env.guard();
    if (conflict(out)) continue;
    if (out.status !== "READY") return out;
    if (guards) {
      const snap = await registry.read(project);
      env.guard();
      const opened = snap.state.open[id];
      if (!opened || hash(opened)!==hash(op)) return unknown("RESERVATION_CHANGED");
    }
    // Во время условной записи источники могли измениться. Снять резерв
    // можно лишь при неизменных исходных файлах и отсутствии журнала.
    if (op.checks || op.ownership) {
      const reviewGuards=[];
      let current=op.checks ? await recheck(env,op.checks,reviewGuards) : success({});
      if (op.ownership && current.status==="READY") current=await checkOwner(env,op.ownership);
      if (current.status==="READY" && !reviewValid(reviewGuards)) current=blocked("CHECK_DENIED");
      if (current.status==="READY") {
        try { beforeWrite(); }
        catch { current=unknown("INPUT_CHANGED"); }
      }
      if (current.status!=="READY") {
        const untouched=recoverManaged(lock,op,tx.digest,()=>{
          if (journalText(lock)!==null) throw Error("JOURNAL_CHANGED");
          env.guard();
        },tx.before);
        return finish(env,op,untouched,false,current,guardClosing);
      }
    }
    if (guards) await guards.guardWriting(writing,"beforeCommit");
    tx.commit();
    return finish(env,op,tx,true,undefined,guardClosing);
  }
  return unknown("BUSY");
}

/** @param {import("./planning-types.js").PlanningWriteGuards} [guards] */
export async function writeManaged(env,kind,input,prepare,guards=undefined) {
  if (!input.dryRun && !opId(input.operationId)) return blocked("OPERATION_ID");
  try {
    return await lockedAsync(env.root,lock => start(env,lock,kind,input,prepare,guards));
  } catch (error) {
    return error.code === "WORKTREE_BUSY" ? blocked("WORKTREE_BUSY") : unknown("WRITE_UNCERTAIN");
  }
}
