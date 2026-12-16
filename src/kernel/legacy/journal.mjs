import { mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { safe, stat } from "../../config/roots.mjs";
import { read, replace } from "../../storage/transactions.mjs";
import { claim, durable, syncDirectory, hash as sha256 } from "../../storage/git-files.mjs";
import { migrationRecord } from "./guard.mjs";
import { hash, opId } from "../../application/enroll.mjs";
import { localArea, unfinished } from "../store.mjs";
import { decide } from "../decision/index.mjs";
import { ready, refused, requireThat } from "./decisions.mjs";

const current = "migration.json";
const areaOf = root=>safe(localArea(root),"migration");
const backupName = operationId=>"backup-"+sha256(operationId)+".json";
export const backupPath = (root,operationId)=>safe(areaOf(root),backupName(operationId));

export function readJournal(root,area=localArea(root)) {
  const row = migrationRecord(safe(area,"migration"));
  if (row) requireThat(row.root===realpathSync(root) && opId(row.operationId),"MIGRATION_JOURNAL_CORRUPT");
  return row;
}

/**
 * @param {string} root
 * @returns {import("./index.mjs").MigrationDecision & {active:boolean,phase?:string}}
 */
export function migrationState(root) {return migrationStateAt(root);}

export function migrationStateAt(root,area=undefined) {
  try {
    const row = readJournal(root,area);
    if (!row || row.phase==="returned") return ready({active:false});
    const {operationId,project,ids,phase} = row;
    if (phase!=="active") return {...refused("MIGRATION_IN_PROGRESS"),operationId,project,ids,phase,active:false};
    return ready({operationId,project,ids,active:true,phase});
  } catch { return {...refused("MIGRATION_JOURNAL_UNAVAILABLE","UNKNOWN"),active:false}; }
}

export function workHistory(root) {
  const folder = safe(localArea(root),"operations");
  return hash(stat(folder)?readdirSync(folder).sort().map(f=>[f,sha256(read(folder,f))]):[]);
}

export async function locked(root,work) {
  const area = areaOf(root);
  mkdirSync(area,{recursive:true,mode:0o700});
  const release = claim(area,{atomicRelease:true});
  try {
    const guard = ()=>{
      requireThat(areaOf(root)===area && !stat(safe(localArea(root),"writing")),"WORKTREE_CHANGED");
    };
    guard();
    let row = readJournal(root);
    const store = next=>{
      guard();
      requireThat(!unfinished(root,next.project).length && hash(readJournal(root))===hash(row),"MIGRATION_CHANGED");
      const name = ".tmp-"+randomUUID();
      const temp = safe(area,name);
      durable(temp,JSON.stringify({...next,checksum:hash(next)}));
      try {
        guard();
        renameSync(temp,safe(area,current));
        syncDirectory(area);
        row = next;
      } finally { if (stat(temp)) unlinkSync(temp); }
    };
    return await work({row,store,guard});
  } finally { release(); }
}

export function backup(root,row,data,create=false) {
  const name = backupName(row.operationId);
  const area = areaOf(root);
  if (create && !stat(safe(area,name))) {
    durable(safe(area,name),JSON.stringify(data));
    syncDirectory(area);
  }
  const info = stat(safe(area,name));
  requireThat(info?.isFile() && info.nlink===1 && !(info.mode&0o077),"BACKUP_UNAVAILABLE");
  const saved = JSON.parse(read(area,name));
  requireThat(hash(saved)===row.backup && hash(data)===row.backup &&
    saved.files.every(f=>sha256(Buffer.from(f.bytes,"base64"))===f.sha256),"BACKUP_MISMATCH");
}

export function verifyCoreInputs(root,data) {
  for(const [path,text] of Object.entries(data.coreInputs??{}))
    requireThat(read(root,path)===text,"MIGRATION_SOURCE_CHANGED");
}

export function verifyModel(root,data,load) {
  for (const original of data.plans) {
    const actual = load(root,original.id)?.plan;
    requireThat(actual && hash(actual)===hash(original),"MIGRATION_MODEL_CHANGED");
    for (const unit of actual.units) {
      if (!unit.blocked && original.legacy.status!=="verifying") continue;
      const policy={...data.corePolicy,coordination:{...data.corePolicy?.coordination,...actual.coordination}};
      const decision = decide({plan:actual,policy,action:"implement",unit:unit.id,
        now:"2000-01-01T00:00:00.000Z",facts:{}});
      requireThat(decision.status==="BLOCKED","EXECUTION_RESTRICTION_LOST");
    }
    if (original.legacy.status==="verifying")
      requireThat(actual.phase==="verifying" && actual.executionRestricted===true,"EXECUTION_RESTRICTION_LOST");
  }
}

export function verifyPaths(root,outputs,phase) {
  for (const [path,body] of Object.entries(outputs)) {
    const info = stat(safe(root,path));
    requireThat(!info || info.isFile() && info.nlink===1,"UNSAFE_FILE");
    const actual = read(root,path);
    if (phase==="absent") requireThat(actual===null,"MIGRATION_TARGET_EXISTS");
    else if (phase==="active") requireThat(actual===body,"MIGRATION_TARGET_CHANGED");
    else requireThat(actual===null || actual===body,"MIGRATION_TARGET_CHANGED");
  }
}

// Участники добавляются только по свободным путям. При аварии между
// записью и отметкой повтор сверяет фактические байты каждого участника.
export function publish(root,data,row,store,guard,rollback=false) {
  const {outputs} = data;
  const paths = Object.keys(outputs).sort();
  if (rollback) paths.reverse();
  const check = ()=>{
    guard();
    if(row.workHistory!==null) verifyCoreInputs(root,data);
    requireThat(row.workHistory===null || workHistory(root)===row.workHistory,"NEW_WORK_AFTER_SWITCH");
    verifyPaths(root,outputs,"partial");
  };
  check();
  for (const path of paths) {
    const [before,after] = rollback?[outputs[path],null]:[null,outputs[path]];
    if (read(root,path)!==after) {
      if (!rollback) mkdirSync(dirname(safe(root,path)),{recursive:true});
      replace(root,path,before,after,check);
      syncDirectory(dirname(safe(root,path)));
    }
    if (!row.done.includes(path)) {
      row = {...row,done:[...row.done,path]};
      store(row);
    }
  }
  verifyPaths(root,outputs,rollback?"absent":"active");
  return row;
}
