import { getWorktreeId, lockedAsync, prepareManaged } from "../storage/managed-files.js";
import { previewUnderLock, read } from "../storage/transactions.mjs";
import { readHeader, readSelector } from "../core/diagnostics.js";
import { marker } from "../markdown/render.js";
import { blocked, conflict, hash, opId, pending, success, unknown } from "./enroll.mjs";
import { checkInputs, finish, inputState, registered, replay } from "./recover.mjs";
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
  if (kind==="complete" || result?.stageDigest) {
    context.delivery={strategy:env.api.locate(plan).strategy,final:kind==="complete"};
  }
  if (selector && selector.schemaVersion !== 2) {
    const header = readHeader(text,{},selector.schema);
    context.definition = {schema:selector.schema,type:selector.type,expected:header.definitionsSha256};
  }
  return {...context,digest:inputState(env,context)};
}

async function start(env, lock, kind, input, prepare) {
  const {project,registry} = env;
  const {operationId:id,actor,assignmentVersion,revision:sourceRevision,dryRun} = input;
  const inputDigest = hash({kind,input});
  for (let attempt=0;attempt<16;attempt++) {
    const snapshot = await registry.read(project);
    const {state,version,scope} = snapshot;
    const saved = snapshot.operations[id] ?? state.imported?.[id];
    if (saved) return saved.inputDigest === inputDigest && saved.kind === kind ? (saved.changed===false ? saved : replay(env,lock,saved)) : blocked("OPERATION_CONFLICT");
    if (state.phase !== "active") return unknown("FROZEN");
    if (state.open[id]) return blocked("OPERATION_OPEN");
    env.guard();
    const ready = dryRun ? await previewUnderLock(lock,() => prepare(snapshot,lock)) : await prepare(snapshot,lock);
    if (ready.status) return {scope,version,...ready};
    const {plan,stage,change,localRevision,exclusive,effect,result} = ready;
    if (pending(state,plan,exclusive ? undefined : stage)) return blocked("WRITE_IN_PROGRESS");
    const op = {operationId:id,kind,inputDigest,plan,stage,actor,exclusive,localRevision,
      sourceRevision,assignmentVersion,effect,result,worktree:getWorktreeId(lock)};
    if (stage && !registered(state,op)) return blocked("VERSION");
    op.inputs = inputs(env,ready,input.evidence,kind);
    const guard = token => { checkInputs(env,op.inputs); change.guard?.(token); };
    const tx = prepareManaged(lock,op,{...change,guard});
    const changed = change.files.some(f => f.before !== f.after);
    if (dryRun)
      return success({...result,operationId:id,scope,version,assignmentVersion,localRevision,changed});
    if (!changed) {
      const receipt={...result,assignmentVersion,localRevision,changed,plan,stage,actor,worktree:op.worktree,applied:false};
      const out=await registry.apply({project,id,kind,inputDigest,expectedVersion:version,payload:{state,result:receipt}});
      if (conflict(out)) continue;
      return out;
    }
    op.journalDigest = tx.digest;
    op.before = tx.before;
    state.open[id] = op;
    // У одной команды собственные ID регистрации и закрытия. Даже при
    // совпадении входа две копии не смогут разделить одну регистрацию.
    const out = await registry.apply({project,id:"open:"+hash(id),kind:"open",
      inputDigest:hash(op),expectedVersion:version,payload:{state}});
    if (conflict(out)) continue;
    if (out.status !== "READY") return out;
    tx.commit();
    return finish(env,op,tx,true);
  }
  return unknown("BUSY");
}

export async function writeManaged(env,kind,input,prepare) {
  if (!input.dryRun && !opId(input.operationId)) return blocked("OPERATION_ID");
  try {
    return await lockedAsync(env.root,lock => start(env,lock,kind,input,prepare));
  } catch (error) {
    return error.code === "WORKTREE_BUSY" ? blocked("WORKTREE_BUSY") : unknown("WRITE_UNCERTAIN");
  }
}
