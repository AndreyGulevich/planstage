import { revision } from "../markdown/entities.mjs";
import { safe } from "../config/roots.mjs";
import type { Change } from "./journal.js";
import {
  applyFiles, checkBackup, clearTemps, collectChanges, getWorktreeId, journalText, lockedAsync, position,
  read, removeJournal, saveJournal,
} from "./transactions.mjs";

export { getWorktreeId, lockedAsync };

type Lock = Parameters<Parameters<typeof lockedAsync>[1]>[0];
type Request = { operationId:string; inputDigest:string };
export type Before = { paths:string[]; digest:string };
type Guard = (token?:string) => void;
export type Changes = {
  files:Change[]; dirs:string[]; backup?:{id:string; text:string};
  guard?:Guard; verify?:() => void;
};
type Journal = Request & Pick<Changes, "files" | "dirs" | "backup"> & {
  worktree:string; token:string; position:{branch:string;head:string};
};

export async function captureChanges<T>(lock:Lock, work:()=>T | Promise<T>):Promise<Changes & {result:T}> {
  return collectChanges(lock,work);
}

// Пока реестр уже зарезервировал запись, но локальный журнал ещё не создан,
// подтвердить отсутствие изменений можно только по исходному снимку.
function originals(lock:Lock, paths:string[]): Before {
  const values = paths.map(path => [path,read(lock.root,path,true)]);
  const digest = revision(JSON.stringify([getWorktreeId(lock),position(lock.root),values]));
  return {paths,digest};
}

function guardFiles(lock:Lock, op:Journal, state:Map<string,string|null>, guard?:Guard) {
  guard?.(op.token);
  if (getWorktreeId(lock) !== op.worktree || JSON.stringify(position(lock.root)) !== JSON.stringify(op.position))
    throw Error("Вернитесь в исходную копию, ветку и HEAD");
  for (const f of op.files)
    if (read(lock.root,f.path,f.binary) !== state.get(f.path)) throw Error("Изменился файл " + f.path);
}

function checkJournal(lock:Lock, text:string|null) {
  if (journalText(lock) !== text) throw Error("Изменился журнал " + lock.journal);
}

export function prepareManaged(lock:Lock, request:Request, change:Changes) {
  checkJournal(lock,null);
  const { files, dirs, backup, guard, verify } = change;
  const paths = files.map(f => f.path);
  if (!paths.length || new Set(paths).size !== paths.length) throw Error("Проверьте пути записи");
  if (backup && revision(backup.text) !== backup.id) throw Error("Проверьте резервную копию");
  for (const dir of dirs) safe(lock.root,dir);
  const text = JSON.stringify({ operationId:request.operationId, inputDigest:request.inputDigest,
    worktree:getWorktreeId(lock), position:position(lock.root), token:crypto.randomUUID(), files, dirs, backup });
  // Снимок больше не зависит от возможных изменений аргументов за время await.
  const op:Journal = JSON.parse(text);
  const state = new Map(op.files.map(f => [f.path,f.before]));
  const ensure = () => guardFiles(lock,op,state,guard);
  const recheck = () => { ensure(); checkBackup(lock,op.backup); checkJournal(lock,text); };
  ensure();
  const before = originals(lock,paths);
  let committed = false;
  return {
    digest:revision(text) as string, before,
    check:recheck,
    commit() {
      ensure();
      saveJournal(lock,text,ensure,op.backup);
      recheck();
      applyFiles(lock.root,op,state,recheck);
      verify?.();
      recheck();
      committed = true;
    },
    cleanup() {
      if (!committed) return checkJournal(lock,null);
      recheck();
      removeJournal(lock,text);
    },
  };
}

// Пути и тела разрешено использовать только после сравнения всего журнала
// с хешем, ранее зарегистрированным в доверенном источнике.
function saved(lock:Lock, request:Request, digest:string, text:string):Journal {
  if (revision(text) !== digest) throw Error("Изменился журнал " + lock.journal);
  const op:Journal = JSON.parse(text);
  if (op.operationId !== request.operationId || op.inputDigest !== request.inputDigest)
    throw Error("Чужая операция в журнале " + lock.journal);
  checkBackup(lock,op.backup);
  return op;
}

export function recoverManaged(lock:Lock, request:Request, digest:string, guard?:Guard, before?:Before) {
  const text = journalText(lock);
  if (text === null) {
    const ensure = () => {
      guard?.();
      checkJournal(lock,null);
      if (!before || originals(lock,before.paths).digest !== before.digest)
        throw Error("Не подтверждена исходная редакция");
    };
    ensure();
    return {applied:false,check:ensure,cleanup:ensure};
  }
  const op = saved(lock,request,digest,text);
  const state = new Map<string,string|null>();
  let applied = false, pending = false;
  for (const f of op.files) {
    const current = read(lock.root,f.path,f.binary);
    state.set(f.path,current);
    if (current === f.before) {
      if (f.before !== f.after) pending = true;
    } else if (current === f.after && !pending) applied = true;
    else throw Error("Сверьте последовательность замен и файл " + f.path);
  }
  const check = () => {
    guardFiles(lock,op,state,guard);
    checkBackup(lock,op.backup);
    checkJournal(lock,text);
  };
  check();
  clearTemps(lock.root,op.files,op.token,false,check);
  if (applied && pending) applyFiles(lock.root,op,state,check);
  check();
  return {applied,check,cleanup() { check(); removeJournal(lock,text); }};
}

export function cleanupManaged(lock:Lock, request:Request, digest:string, applied:boolean) {
  const text = journalText(lock);
  if (text === null) return;
  const op = saved(lock,request,digest,text);
  const state = new Map(op.files.map(f => [f.path,applied ? f.after : f.before]));
  guardFiles(lock,op,state);
  removeJournal(lock,text);
}
