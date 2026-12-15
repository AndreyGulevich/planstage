import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { read } from "./transactions.mjs";

export const hash = data => createHash("sha256").update(data).digest("hex");
function git(root,...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const {status,stdout,stderr} = spawnSync("git",args,{cwd:root,env,encoding:"utf8"});
  if (status !== 0 || stderr.trim()) throw Error("Проверьте служебные каталоги Git");
  return stdout.replace(/\n$/,"");
}

export function marker(root) {
  let directory = realpathSync(root);
  for (;;) {
    if (stat(join(directory,".git"))) return directory;
    if (directory === dirname(directory)) return null;
    directory = dirname(directory);
  }
}

// Не доверяем commondir или gitdir по отдельности. В связанной копии оба
// указателя должны образовывать пару в пределах одного зарегистрированного Git.
export function gitIdentity(root) {
  const directory = realpathSync(root);
  const [top,dir,common,...extra] = git(directory,"rev-parse","--show-toplevel","--absolute-git-dir",
    "--path-format=absolute","--git-common-dir").split("\n");
  if (extra.length || marker(root) !== top || !common || realpathSync(common) !== common ||
      !dir || realpathSync(dir) !== dir || !stat(common).isDirectory()) throw Error("Проверьте корень Git");
  const file = join(top,".git");
  if (dir === common) {
    if (dir !== file || !stat(file)?.isDirectory()) throw Error("Изменилась привязка .git");
  } else {
    const back = read(dir,"gitdir")?.trim(), base = read(dir,"commondir")?.trim();
    if (!stat(file)?.isFile() || !back || resolve(dir,back) !== file || !base || resolve(dir,base) !== common ||
        dirname(dir) !== join(common,"worktrees") || join(dirname(common),".git") !== common ||
        !git(directory,"worktree","list","--porcelain","-z").split("\0\0")
          .some(line => line.split("\0")[0] === "worktree " + top)) throw Error("Неверная привязка рабочего дерева");
  }
  const location = relative(top,directory) || ".";
  const clone = hash(JSON.stringify([common,location]));
  // Git может повторно выдать тот же worktrees/<имя> после удаления копии.
  // Смена ветки и git worktree move сохраняют сам служебный каталог.
  if (dir !== common) {
    const {dev,ino,birthtimeNs} = lstatSync(dir,{bigint:true});
    const instance = hash([dev,ino,birthtimeNs].join("/"));
    return {top,dir,common,location,clone,instance};
  }
  return {top,dir,common,location,clone};
}

export function slot(identity, key, binding = false) {
  return namedSlot(identity, key, binding ? "binding-" : "", binding ? "binding.json" : "snapshot.json");
}

// Независимый старт нельзя использовать для замены потерянной привязки.
// Учитываем и оставшиеся маркеры, если сам каталог уже недоступен.
export function checkIndependentSlots(identity, project, continuing) {
  const {common,location}=identity;
  const allowed=continuing ? [slot(identity,location,true),slot(identity,project)] : [];
  const directory=safe(common,"planstage");
  if (stat(directory) && readdirSync(directory).some(id=>!allowed.some(entry=>entry.id===id)) ||
      readdirSync(common).some(name=>name.startsWith("planstage-") && name.endsWith(".registered") &&
        !allowed.some(entry=>entry.anchor===name))) throw Error("INIT_REGISTRY_TRACES");
}

// ID локального источника мог быть передан только при установке.
// Ищем его по метке проекта, включая случай утраты самого файла снимка.
// Если исчезла метка, сверяем область снимка с ключом этого клона.
export function hasLocalSnapshot(identity) {
  const {common,clone}=identity;
  const directory=safe(common,"planstage");
  const ids=new Set(stat(directory) ? readdirSync(directory).filter(id=>/^[a-f0-9]{64}$/.test(id)) : []);
  for (const name of readdirSync(common)) {
    const match=/^planstage-([a-f0-9]{64})\.registered$/.exec(name);
    if (match) ids.add(match[1]);
  }
  for (const id of ids) {
    const {file,anchor,seal}=fileSlot(identity,id,"snapshot.json");
    if (load(common,anchor)===seal) return true;
    const raw=load(common,file);
    if (raw===null) continue;
    const {project,scope,state}=JSON.parse(raw);
    if (typeof project!=="string" || hash(project)!==id ||
        scope==="local:"+hash(JSON.stringify([clone,project])) || state?.clones?.includes(clone)) return true;
  }
  return false;
}

export function worktreeKey({dir,location,instance}) {
  return instance ? [dir,location,instance] : [dir,location];
}

export function actorSlot(identity) {
  return namedSlot(identity, JSON.stringify(worktreeKey(identity)), "actor-", "actor.json");
}

// Имена и контрольные суммы намерений привязаны к копии и проекту.
// При переносе реестра проект сохраняет свою историю.
function operationPrefix(identity, project) {
  return "operation-" + hash(JSON.stringify([...worktreeKey(identity),project])) + "-";
}

export function operationSlot(identity, project, operationId) {
  return namedSlot(identity, operationId, operationPrefix(identity,project), "operation.json");
}

export function operationSlots(identity, project) {
  const prefix = operationPrefix(identity,project);
  const ids = new Set(readdirSync(safe(identity.common,"planstage")).filter(id=>id.startsWith(prefix)));
  for (const name of readdirSync(identity.common))
    if (name.startsWith("planstage-"+prefix) && name.endsWith(".registered"))
      ids.add(name.slice("planstage-".length,-".registered".length));
  return [...ids].sort().map(id=>{
    if (!/^[0-9a-f]{64}$/.test(id.slice(prefix.length))) return null;
    return fileSlot(identity,id,"operation.json");
  });
}

function namedSlot(identity, key, prefix, name) {
  return fileSlot(identity,prefix + hash(key),name);
}

function fileSlot(identity,id,name) {
  const file = "planstage/" + id + "/" + name;
  const anchor = "planstage-" + id + ".registered";
  const seal = hash(JSON.stringify([identity.clone,id]));
  return {identity,id,file,anchor,seal};
}

function load(common,name) {
  const path = safe(common,name);
  const info = stat(path);
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 128*1024*1024) throw Error("Проверьте файл реестра");
  return readFileSync(path,"utf8");
}

export function loadSlot({identity:{common},file,anchor,seal}) {
  const marker = load(common,anchor);
  const text = load(common,file);
  if (marker === null && text === null) return null;
  if (marker !== seal || !text) throw Error("Утрачена привязка или состояние реестра");
  const value = JSON.parse(text);
  if (!value || typeof value !== "object") throw Error("Проверьте содержимое реестра");
  return value;
}

export function durable(path, text) {
  const fd = openSync(path,"wx",0o600);
  try { writeFileSync(fd,text); fsyncSync(fd); }
  finally { closeSync(fd); }
}

export function syncDirectory(path) {
  if (process.platform === "win32") return;
  const fd = openSync(path,"r");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

// Публикуем каталог с уникальным именем владельца внутри. После аварии
// удаляется только имя заведомо завершившегося процесса на этой машине.
export function claim(directory, {atomicRelease = false, name = "lock"} = {}) {
  const lock = safe(directory,name), host = hash(hostname());
  const token = host+"-"+process.pid+"-"+randomUUID();
  const temp = join(directory,".lock-"+randomUUID());
  mkdirSync(temp,{mode:0o700});
  const owner = join(temp,token);
  try {
    durable(owner,"");
    try { renameSync(temp,lock); }
    catch (e) {
      if (!stat(lock)?.isDirectory()) throw e;
      const names = readdirSync(lock);
      const match = names.length === 1 && names[0].match(/^([a-f0-9]{64})-(\d+)-([a-f0-9-]{36})$/);
      if (!match || match[1] !== host) throw e;
      try { process.kill(Number(match[2]),0); throw e; }
      catch (reason) { if (reason.code !== "ESRCH") throw e; }
      if (atomicRelease) {
        // После проверки PID повторно сверяем имя. Если второй процесс тоже
        // обнаружил этого владельца, непустой каталог с его именем не даст
        // запоздавшему rename заменить блокировку нового владельца.
        if (!stat(safe(lock,names[0]))?.isFile() || readdirSync(lock).length !== 1) throw e;
        renameSync(lock,safe(directory,".abandoned-"+names[0]));
      } else unlinkSync(safe(lock,names[0]));
      renameSync(temp,lock);
    }
  } finally {
    if (stat(owner)) unlinkSync(owner);
    if (stat(temp)) rmdirSync(temp);
  }
  if (atomicRelease) return () => {
    if (!stat(safe(lock,token))?.isFile() || readdirSync(lock).length !== 1) throw Error("UNKNOWN");
    // Удаляем файл только из собственного каталога, уже вне пути lock.
    renameSync(lock,temp);
    unlinkSync(owner);
    rmdirSync(temp);
  };
  return () => {
    unlinkSync(safe(lock,token));
    try { rmdirSync(lock); } catch (e) { if (e.code !== "ENOTEMPTY") throw e; }
  };
}

// Резерв исходного снимка создаётся под блокировкой самого реестра.
// До атомарной замены основного файла исходник остаётся доступен для повтора.
export function backupSnapshot(entry,snapshot) {
  const {identity:{common},file}=entry;
  const name=file+"."+snapshot.digest+".backup";
  const text=JSON.stringify(snapshot);
  const old=load(common,name);
  if(old!==null) {
    if(old!==text)throw Error("BACKUP_CONFLICT");
    return;
  }
  const path=safe(common,name);
  const temp=path+"."+randomUUID();
  durable(temp,text);
  try {
    renameSync(temp,path);
    syncDirectory(dirname(path));
  } finally { if(stat(temp))unlinkSync(temp); }
}

export function changeSlot(root, entry, change) {
  const {identity:{common,clone,dir,location},file,anchor,seal} = entry;
  const directory = dirname(safe(common,file));
  mkdirSync(directory,{recursive:true,mode:0o700});
  const release = claim(directory);
  try {
    const current = loadSlot(entry);
    const {value,result} = change(current);
    if (value !== current) {
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > 128*1024*1024) throw Error("Слишком большой реестр");
      const tmp = join(directory,".tmp-"+randomUUID());
      durable(tmp,text);
      try {
        const identity = gitIdentity(root);
        if (identity.instance !== entry.identity.instance || identity.clone !== clone || identity.dir !== dir || identity.location !== location ||
            JSON.stringify(loadSlot(entry)) !== JSON.stringify(current))
          throw Error("Изменилась привязка или состояние");
        if (current === null) {
          durable(safe(common,anchor),seal);
          syncDirectory(common);
        }
        renameSync(tmp,safe(common,file));
        syncDirectory(directory);
      } finally { if (stat(tmp)) unlinkSync(tmp); }
    }
    return result;
  } finally { release(); }
}

// Связанные рабочие деревья делят одну привязку. Блокировку самой
// привязки берём лишь на время её условной записи (changeSlot).
export async function withInitClaim(identity, work) {
  const name = "planstage-setup-" + hash(identity.location) + ".lock";
  let release;
  for (let attempt=0; ; attempt++) {
    try { release = claim(identity.common,{atomicRelease:true,name}); break; }
    catch (error) {
      if (attempt===100 || !["EEXIST","ENOTEMPTY"].includes(error.code)) throw error;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  }
  try { return await work(); }
  finally { release(); }
}
