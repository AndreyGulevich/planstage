import {mkdirSync,writeFileSync,unlinkSync,realpathSync,linkSync,readdirSync} from "node:fs";
import {hostname} from "node:os";
import {dirname,relative} from "node:path";
import {randomUUID} from "node:crypto";
import {safe,stat,pathParts} from "../config/roots.mjs";
import {read,replace} from "../storage/transactions.mjs";
import {gitIdentity,marker} from "../storage/git-files.mjs";
import {sha256,digest,failure} from "./hash.mjs";

export function localArea(root) {
  const local=realpathSync(root);
  if(!marker(local)) return safe(local,".planstage/local-v5");
  const {top,common}=gitIdentity(local);
  return safe(common,"planstage-v5/"+digest(relative(top,local)));
}

function binding(root) {
  const identity=path=>{const {dev,ino,birthtimeMs}=stat(path);return [realpathSync(path),dev,ino,birthtimeMs];};
  const git=marker(root)?gitIdentity(root):null;
  return digest([identity(root),git,git&&identity(git.common),git&&identity(git.dir)]);
}

function location(root,req) {
  if(typeof req.project!=="string" || !req.project || typeof req.operationId!=="string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/.test(req.operationId)) throw Error("OPERATION_ID");
  const area=localArea(root);
  return {area,path:"operations/"+digest([req.project,req.operationId])+".json"};
}

function checked(raw) {
  if(raw===null) return null;
  const {checksum,...entry}=JSON.parse(raw);
  if(checksum!==digest(entry) || entry.version!==1) throw Error("JOURNAL_CORRUPT");
  return entry;
}

export function completedAt(root,project,operationId) {
  const {area,path}=location(root,{project,operationId});
  const entry=checked(read(area,path));
  if(entry?.phase==="done" && entry.project===project && entry.operationId===operationId) return entry.committedAt;
}

function acquire(area) {
  mkdirSync(area,{recursive:true,mode:0o700});
  const path=safe(area,"writing");
  const content=JSON.stringify({pid:process.pid,host:hostname(),token:randomUUID()});
  try { writeFileSync(path,content,{flag:"wx",mode:0o600}); }
  catch(e) {
    if(e.code!=="EEXIST") throw e;
    const raw=read(area,"writing");
    const {pid,host}=JSON.parse(raw);
    if(host!==hostname() || !Number.isSafeInteger(pid) || pid<=0) throw Error("BUSY");
    try { process.kill(pid,0); throw Error("BUSY"); }
    catch(error) { if(error.code!=="ESRCH") throw Error("BUSY"); }
    const claim=path+"-"+sha256(raw);
    linkSync(path,claim);
    try {
      if(read(area,"writing")!==raw || stat(path).ino!==stat(claim).ino) throw Error("BUSY");
      unlinkSync(path);
    } finally {unlinkSync(claim);}
    writeFileSync(path,content,{flag:"wx",mode:0o600});
  }
  function guard() {
    if(read(area,"writing")!==content) throw Error("LOCK_LOST");
  }
  return {guard,release(){guard();unlinkSync(path);}};
}

function target(root,path) {
  pathParts(path);
  if(/^@local\/[a-f0-9]{64}\.json$/.test(path)) return safe(localArea(root),path);
  if(!/^(?:docs\/plans\/.+\.md|\.planstage\/(?:core\.yaml|receipts\/.+\.json))$/.test(path))
    throw Error("INVALID_TARGET");
  return safe(root,path);
}
export function privateKey(...key) { return "@local/"+digest(key)+".json"; }
export function storedText(root,path) {
  target(root,path);
  return read(path.startsWith("@local/")?localArea(root):root,path);
}

function store(area,path,previous,entry,guard) {
  const raw=JSON.stringify({...entry,checksum:digest(entry)});
  mkdirSync(dirname(safe(area,path)),{recursive:true,mode:0o700});
  replace(area,path,previous,raw,guard);
  return raw;
}
function validateInputs(root,entry) {
  for(const [key,expected] of Object.entries(entry.inputs??{})) {
    const value=storedText(root,key);
    if((value===null?null:sha256(value))!==expected) throw Error("STALE_REVISION");
  }
}
function rawState(root,changes) {
  for(const {path,before,after} of changes) {
    target(root,path);
    const current=storedText(root,path);
    if(current!==before && current!==after) throw Error("MANUAL_CONFLICT");
  }
}

function persist(root,area,path,entry,previous,guard,rollback=false) {
  const changes=rollback?[...entry.changes].reverse():entry.changes;
  const verify=()=>{
    guard();
    if(localArea(root)!==area || entry.root!==binding(root)) throw Error("BINDING_CHANGED");
    validateInputs(root,entry);
    rawState(root,changes);
  };
  verify();
  for(const step of changes) {
    const {path}=step;
    const [before,after]=rollback?[step.after,step.before]:[step.before,step.after];
    if(storedText(root,path)===after) continue;
    if(after!==null) mkdirSync(dirname(target(root,path)),{recursive:true});
    replace(path.startsWith("@local/")?area:root,path,before,after,verify);
  }
  verify();
  if(changes.some(s=>storedText(root,s.path)!==(rollback?s.before:s.after))) throw Error("MANUAL_CONFLICT");
  const result=rollback?{version:1,status:"READY",reasons:[],rolledBack:true,operationId:entry.operationId}:entry.result;
  const {changes:removed,...log}=entry;
  const phase=rollback?"rolledBack":entry.after?"after":"done";
  store(area,path,previous,{...log,phase,committedAt:new Date().toISOString(),result,...(phase==="after"&&{changes:[]})},guard);
  return result;
}

function recordAfter(area,path,guard,outcome) {
  const raw=read(area,path);
  const entry=checked(raw);
  if(entry.phase!=="after") throw Error("STALE_PREVIEW");
  if(outcome?.status!=="READY") return {...failure("HOOK_INCOMPLETE",outcome?.status==="BLOCKED"?"BLOCKED":"UNKNOWN"),
    committed:true,operationId:entry.operationId,after:outcome};
  const result={...entry.result,after:outcome,committed:true,status:outcome.status,reasons:outcome.reasons};
  store(area,path,raw,{...entry,phase:"done",result},guard);
  return result;
}

const conflict=()=>failure("OPERATION_CONFLICT");
function lookup(entry,request,fingerprint) {
  if(entry.project!==request.project || entry.operationId!==request.operationId ||
    entry.actorDigest!==digest(request.actor??null) || (fingerprint && entry.fingerprint!==fingerprint)) return conflict();
  if(["pending","external","after"].includes(entry.phase)) return failure("RECOVERY_REQUIRED","UNKNOWN");
  return entry.result;
}
async function permitted(root,entry,request,fingerprint,authorize) {
  const result=lookup(entry,request,fingerprint);
  if(result.reasons?.[0]?.code==="OPERATION_CONFLICT") return result;
  if(entry.root!==binding(root)) return failure("WORKTREE_CHANGED");
  if(authorize) {
    const verdict=await authorize(entry);
    if(verdict.status!=="READY") return verdict;
  }
  return result;
}
function outline(changes) {
  return changes.map(({path,before,after})=>({path,before:before===null?null:sha256(before),after:after===null?null:sha256(after)}));
}
export function unfinished(root,project) {
  const area=localArea(root),folder=safe(area,"operations");
  if(!stat(folder)) return [];
  return readdirSync(folder).filter(n=>n.endsWith(".json")).flatMap(name=>{
    const row=checked(read(area,"operations/"+name));
    return row.project===project && ["pending","external","after"].includes(row.phase)?[row.operationId]:[];
  });
}

// Подготовка повторяется под блокировкой. Все удалённые эффекты начинаются
// только после регистрации намерения и получают исходный ID.
export async function transact(root,request,prepare,preview=false,authorize) {
  const {area,path}=location(root,request);
  const {digest:confirmation,...input}=request;
  const fingerprint=digest(request),origin=binding(root);
  if(!preview) {
    const entry=checked(read(area,path));
    if(entry) return permitted(root,entry,request,fingerprint,authorize);
    if(!confirmation) return failure("PREVIEW_REQUIRED");
  }
  const lock=preview?null:acquire(area);
  try {
    const saved=checked(read(area,path));
    if(saved) return preview?conflict():permitted(root,saved,request,fingerprint,authorize);
    if(unfinished(root,request.project).length) return failure("RECOVERY_REQUIRED","UNKNOWN");
    const prepared=await prepare();
    if(prepared.status && prepared.status!=="READY") return prepared;
    const {files={},result={},snapshot={},effect}=prepared;
    const changes=Object.keys(files).sort().map(path=>{
      target(root,path);
      const before=storedText(root,path),after=files[path];
      if(after!==null && typeof after!=="string") throw Error("INVALID_CONTENT");
      if(prepared.expected && Object.hasOwn(prepared.expected,path) && prepared.expected[path]!==before)
        throw Error("STALE_REVISION");
      return {path,before,after};
    });
    const inputs=Object.fromEntries(Object.entries(prepared.expected??{}).filter(([key])=>!Object.hasOwn(files,key))
      .map(([key,value])=>[key,value===null?null:sha256(value)]));
    validateInputs(root,{inputs});
    const manifest=outline(changes);
    const view=digest({input,manifest,snapshot,result,origin,inputs});
    const response=JSON.parse(JSON.stringify({...result,version:1,status:"READY",reasons:[],operationId:request.operationId,digest:view,changes:manifest}));
    if(preview) return response;
    if(view!==confirmation || localArea(root)!==area || binding(root)!==origin) return failure("STALE_PREVIEW");
    const entry={version:1,project:request.project,operationId:request.operationId,actorDigest:digest(request.actor??null),
      root:origin,inputs,access:prepared.access,fingerprint,phase:effect?"external":"pending",changes,result:response,after:Boolean(prepared.after)};
    let raw=store(area,path,null,entry,lock.guard);
    if(effect) {
      const outcome=await effect();
      // Завершённый запуск CHECK фиксирует и отрицательный результат, отменяя прежний успех.
      const checkedReport=prepared.recordReport && Array.isArray(outcome?.results);
      if(!outcome || (!checkedReport && outcome.status==="UNKNOWN")) return failure("OUTCOME_UNKNOWN","UNKNOWN");
      if(!checkedReport && outcome.status!=="READY") {
        store(area,path,raw,{...entry,phase:"denied",result:outcome,changes:[]},lock.guard);
        return outcome;
      }
      entry.result={...response,outcome,...(checkedReport&&{status:outcome.status,reasons:outcome.reasons})};
      entry.phase="pending";
      raw=store(area,path,raw,entry,lock.guard);
    }
    if(effect && authorize && entry.access) {
      const current=await authorize(entry);
      if(current.status!=="READY") return current;
    }
    const committed=persist(root,area,path,entry,raw,lock.guard);
    if(!prepared.after) return committed;
    return recordAfter(area,path,lock.guard,await prepared.after());
  } finally {lock?.release();}
}

export async function recover(root,request,resolve,authorize) {
  const {area,path}=location(root,request);
  const entry=checked(read(area,path));
  if(!entry) return failure("OPERATION_NOT_FOUND","UNKNOWN");
  const found=await permitted(root,entry,request,request.original===undefined?undefined:digest(request.original),authorize);
  if(found.reasons?.[0]?.code!=="RECOVERY_REQUIRED") return found;
  const rollback=request.mode==="rollback";
  if(rollback && (["external","after"].includes(entry.phase) || entry.result.outcome)) return failure("EXTERNAL_EFFECT");
  const view=digest({entry,direction:rollback?"rollback":"finish"});
  validateInputs(root,entry);
  rawState(root,entry.changes);
  if(!request.digest) return {version:1,status:"READY",reasons:[],digest:view,phase:entry.phase,
    changes:outline(entry.changes),operationId:entry.operationId};
  if(request.digest!==view) return failure("STALE_PREVIEW");
  const {guard,release}=acquire(area);
  try {
    let raw=read(area,path);
    if(digest(checked(raw))!==digest(entry)) return failure("STALE_PREVIEW");
    const check=async()=>entry.root!==binding(root)?failure("WORKTREE_CHANGED"):authorize?authorize(entry):{status:"READY"};
    if(entry.phase==="after") {
      const outcome=await resolve?.(entry.operationId,entry.phase);
      const access=await check();
      return access.status==="READY"?recordAfter(area,path,guard,outcome):access;
    }
    if(entry.phase==="external") {
      const outcome=await resolve?.(entry.operationId);
      if(!outcome || outcome.status==="UNKNOWN") return failure("OUTCOME_UNKNOWN","UNKNOWN");
      if(outcome.status!=="READY") {
        store(area,path,raw,{...entry,phase:"denied",result:outcome,changes:[]},guard);
        return outcome;
      }
      entry.phase="pending";
      entry.result.outcome=outcome;
      raw=store(area,path,raw,entry,guard);
    }
    const access=await check();
    if(access.status!=="READY") return access;
    const result=persist(root,area,path,entry,raw,guard,rollback);
    return entry.after&&!rollback?{...failure("HOOK_RECONCILE","UNKNOWN"),committed:true,operationId:entry.operationId}:result;
  } finally {release();}
}
