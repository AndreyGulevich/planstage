import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { devNull, hostname } from "node:os";
import { isDeepStrictEqual as same } from "node:util";
import { gitIdentity, marker as gitRoot } from "./git-files.mjs";
import { safe, stat } from "../config/roots.mjs";
import { migrationBlocksWrites } from "../kernel/migration-guard.mjs";

// В обычном клоне достаточно проверки служебного пути без запуска Git.
// Связанное рабочее дерево должно проверить gitdir и общий каталог.
export function legacyWriteBlocked(root) {
  try {
    const local = realpathSync(root);
    const top = gitRoot(local);
    const dot = top && join(top,".git");
    const common = !dot ? null : stat(dot)?.isDirectory() ? dot : gitIdentity(local).common;
    return migrationBlocksWrites(local,top,common);
  } catch { return true; }
}
export function assertLegacyWritable(root) {
  if (legacyWriteBlocked(root)) throw Error("MIGRATION_REQUIRED");
}

function gitOutput(root, ...args) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (status !== 0 || stderr.trim()) throw Error("Проверьте ветку и полный ref Git. " + stderr);
  return stdout;
}

export function git(root, ...args) {
  return gitOutput(root,...args).trim();
}

export function fingerprint(root, name) {
  const path = safe(root, name);
  return stat(path)?.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : null;
}

export function read(root, name, binary = false) {
  const path = safe(root, name);
  const info = stat(path);
  if (!info) return null;
  if (!info.isFile()) throw Error("Нужен файл " + name);
  if (binary) return readFileSync(path).toString("base64");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

// Только для записей managed. Прежние маркеры с одним PID и чужие хосты
// не дают достаточных сведений для автоматического снятия блокировки.
function releaseStopped(path) {
  const info = stat(path);
  if (!info?.isFile() || info.size > 1024) return false;
  const text = readFileSync(path,"utf8");
  let owner;
  try { owner = JSON.parse(text); } catch { return false; }
  if (owner?.host !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
      !/^[a-f0-9-]{36}$/.test(owner.token)) return false;
  try {
    process.kill(owner.pid,0);
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") return false;
  }
  // Два восстановителя не должны удалить блокировку, которую один из них
  // успел получить после проверки PID. Сравниваем и поколение, и сам файл.
  const claim = path + ".recover-" + owner.token;
  linkSync(path,claim);
  try {
    if (stat(claim)?.ino !== info.ino || stat(path)?.ino !== info.ino || readFileSync(path,"utf8") !== text)
      return false;
    unlinkSync(path);
    return true;
  } finally { unlinkSync(claim); }
}

// Общий протокол с прежним CLI. У каждого связанного рабочего дерева свой Git-каталог.
function acquire(root, managed = false) {
  const marker = join(root, ".git");
  if (stat(marker)?.isSymbolicLink()) throw Error("Нужен корень рабочего дерева Git");
  const [top,gitDir,...extra] = gitOutput(root,"rev-parse","--show-toplevel","--absolute-git-dir")
    .replace(/\n$/,"").split("\n");
  if (extra.length || !top || !gitDir || realpathSync(top) !== root)
    throw Error("Нужен корень рабочего дерева Git");
  const dir = realpathSync(gitDir);
  if (dir !== marker) {
    const back = stat(marker)?.isFile() && read(dir, "gitdir")?.trim();
    if (!back || realpathSync(resolve(dir, back)) !== marker) throw Error("Проверьте привязку рабочего дерева");
  }
  return acquireAt(root, dir, managed);
}

function acquireAt(root, dir, managed) {
  const path = join(dir, "agent-plan.lock");
  let fd;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (!managed || !releaseStopped(path))
      throw Object.assign(Error("Занята блокировка " + path + ". Проверьте PID."),{code:"WORKTREE_BUSY"});
    fd = openSync(path, "wx", 0o600);
  }
  const owner = managed ? JSON.stringify({host:hostname(),pid:process.pid,token:randomUUID()}) : String(process.pid);
  const matches = () => stat(path)?.ino === fstatSync(fd).ino && readFileSync(path, "utf8") === owner;
  const release = () => {
    try { if (matches()) unlinkSync(path); }
    finally { closeSync(fd); }
  };
  const check = () => {
    if (!matches()) throw Error("Изменилась блокировка " + path);
  };
  try {
    writeFileSync(fd, owner);
    return { lock:{ root, journal:join(dir, "agent-plan-create.json"), check }, release };
  } catch (error) {
    release();
    throw error;
  }
}

// Внутри подготовки уже удерживается блокировка этой копии. Контекст
// ограничен одной командой, включая ожидание её провайдера.
const preparations = new AsyncLocalStorage();

async function prepareUnderLock(lock, work) {
  const context = { lock };
  lock.check();
  try {
    const result = await preparations.run(context, work);
    lock.check();
    return { change:context.change, result };
  } finally { context.done = true; }
}

export async function collectChanges(lock, work) {
  const {change,result} = await prepareUnderLock(lock,work);
  if (!change) throw Error("Команда не подготовила запись");
  return { ...change, result };
}

export async function previewUnderLock(lock, work) {
  return (await prepareUnderLock(lock,work)).result;
}

function preparation(root) {
  const context = preparations.getStore();
  if (!context) return;
  if (context.done || context.lock.root !== root) throw Error("Проверьте контекст подготовки записи");
  context.lock.check();
  return context;
}

function capture(root, change) {
  const context = preparation(root);
  if (!context) return false;
  if (context.change) throw Error("Команда подготовила несколько операций");
  context.change = change;
  return true;
}

export function locked(root, work) {
  const context = preparation(root);
  if (context) return work(context.lock.journal, context.lock.check);
  const { lock, release } = acquire(root);
  try { return work(lock.journal, lock.check); }
  finally { release(); }
}

/** @template T
 * @param {string} root
 * @param {(lock:{root:string,journal:string,check:()=>void})=>Promise<T>} work */
export async function lockedAsync(root, work) {
  const top = gitRoot(root);
  const nested = top && top!==root;
  const identity = nested && gitIdentity(root);
  const { lock, release } = acquire(identity ? identity.top : root,true);
  try {
    if (!identity) return await work(lock);
    if (dirname(lock.journal)!==identity.dir) throw Error("Проверьте привязку рабочего дерева");
    return await work({...lock,root});
  }
  finally { release(); }
}

// Изменение OpenSpec может находиться вне Git. Отдельная блокировка
// рабочей копии не мешает условным записям в журнал local-core.
export async function lockedChange(root, work) {
  if (gitRoot(root)) return lockedAsync(root, work);
  if (realpathSync(root) !== root || !stat(safe(root, ".planstage/core.yaml"))?.isFile())
    throw Error("Проверьте корень проекта");
  const dir = safe(root, ".planstage/local-core");
  mkdirSync(dir, {recursive:true, mode:0o700});
  const { lock, release } = acquireAt(root, dir, true);
  function check() {
    lock.check();
    if (gitRoot(root) || realpathSync(dir) !== dir) throw Error("Изменилась привязка рабочей копии");
  }
  try {
    check();
    return await work({...lock,check});
  } finally { release(); }
}

export function getWorktreeId(lock) {
  lock.check();
  return worktreeId(lock.root, dirname(lock.journal));
}

export function worktreeId(directory, gitDir) {
  const root = stat(directory);
  const dir = stat(gitDir);
  return createHash("sha256").update(JSON.stringify([
    directory, root.dev, root.ino, gitDir, dir.dev, dir.ino,
  ])).digest("hex");
}

function atomic(path, text, check, exclusive, mode, tmp = join(dirname(path), ".agent-plan-" + randomUUID())) {
  const fd = openSync(tmp, "wx", mode);
  try {
    writeFileSync(fd, text);
    check();
    if (exclusive) linkSync(tmp, path);
    else renameSync(tmp, path);
  } finally {
    const ours = stat(tmp)?.ino === fstatSync(fd).ino;
    closeSync(fd);
    if (ours) unlinkSync(tmp);
  }
}

export function replace(root, path, before, after, guard, tmp, modeFrom, binary = false) {
  const check = () => {
    guard();
    if (read(root, path, binary) !== before) throw Error("Файл изменился, перечитайте " + path);
  };
  check();
  if (capture(root, { files:[{path,before,after,modeFrom,binary}], dirs:[], guard })) return;
  const target = safe(root, path);
  if (after === null) {
    check();
    unlinkSync(target);
  } else if (before !== after) {
    const mode = modeFrom ? (stat(safe(root, modeFrom))?.mode ?? 0o600) & 0o777 : stat(target)?.mode ?? 0o644;
    atomic(target, binary ? Buffer.from(after, "base64") : after, check, before === null, mode, tmp);
  }
}

export function position(root) {
  return {
    branch: git(root, "symbolic-ref", "HEAD"),
    head: git(root, "rev-parse", "--verify", "HEAD^{commit}"),
  };
}

// Короткое чтение перед запросом провайдера. За время ожидания журнал
// мог измениться, поэтому transaction заново сверяет его под блокировкой.
export function temporaryPath(path, token, index) {
  return path.slice(0, path.lastIndexOf("/") + 1) + ".agent-plan-" + token + "-" + index;
}

export function clearTemps(root, files, token, rollback, ensure) {
  for (const [i,f] of files.entries()) {
    const name = temporaryPath(f.path,token,i);
    const leftover = read(root, name, f.binary);
    if (leftover === null) continue;
    if (leftover !== f.after && (!rollback || leftover !== f.before)) throw Error("Сверьте временный файл " + name);
    ensure();
    unlinkSync(safe(root, name));
  }
}

export function applyFiles(root, { files, dirs, token }, state, ensure, written = []) {
  for (const dir of dirs) mkdirSync(safe(root, dir), { recursive: true });
  for (const [i,f] of files.entries()) {
    if (state.get(f.path) === f.after) continue;
    replace(root, f.path, f.before, f.after, ensure, safe(root, temporaryPath(f.path,token,i)), f.modeFrom, f.binary);
    state.set(f.path, f.after);
    written.push(f);
  }
}

export function journalText(lock) {
  lock.check();
  const info = stat(lock.journal);
  if (!info) return null;
  if (!info.isFile() || info.size > 128*1024*1024) throw Error("Проверьте журнал " + lock.journal);
  return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(readFileSync(lock.journal));
}

export function checkBackup(lock, backup) {
  if (backup && read(dirname(lock.journal),"planflow-" + backup.id + ".json") !== backup.text)
    throw Error("Проверьте резервную копию");
}

export function saveJournal(lock, text, check, backup) {
  if (Buffer.byteLength(text) > 128*1024*1024) throw Error("Слишком большой журнал");
  if (backup) {
    const file = safe(dirname(lock.journal), "planflow-" + backup.id + ".json");
    if (!stat(file)) atomic(file, backup.text, check, true, 0o600);
    checkBackup(lock,backup);
  }
  atomic(lock.journal, text, check, true, 0o600);
}

export function removeJournal(lock, text) {
  if (journalText(lock) !== text) throw Error("Изменился журнал " + lock.journal);
  unlinkSync(lock.journal);
}

export function pendingTransaction(root, params) {
  return locked(root, (journal) => {
    const info = stat(journal);
    if (!info) return;
    if (!info.isFile()) throw Error("Проверьте журнал " + journal);
    const saved = JSON.parse(readFileSync(journal, "utf8"));
    if (!same(saved?.params, params) || !saved.baseSha) throw Error("Сначала завершите операцию по журналу " + journal);
    return saved;
  });
}

/** @param {{saved?: object, guard: (token?:string) => void, rollback: boolean}} [checks] */
export function transaction(root, params, dry, prepare, verify, checks) {
  return locked(root, (journal, checkLock) => {
    if (!dry && !preparation(root)) assertLegacyWritable(root);
    const info = stat(journal);
    if (info && !info.isFile()) throw Error("Проверьте журнал " + journal);
    const saved = info ? JSON.parse(readFileSync(journal, "utf8")) : undefined;
    if (info && (dry || !same(saved?.params, params)))
      throw Error("Сначала завершите операцию по журналу " + journal);
    if (checks && !same(checks.saved, saved)) throw Error("Изменился журнал " + journal);
    const start = saved?.position ?? position(root);
    const guard = () => {
      checkLock();
      if (!same(position(root), start)) throw Error("Вернитесь к исходной ветке и HEAD " + JSON.stringify(start));
    };
    guard();
    // Прежний журнал содержит только параметры, позицию, план и обе пары байтов.
    // Дату берём из ID, базу вычисляем заново. Сверяем всю восстановленную операцию.
    const legacy = saved && !Object.hasOwn(saved, "baseSha");
    const date = legacy
      ? saved.plan?.id
          ?.match(/^PLAN-(\d{4})(\d\d)(\d\d)-/)
          ?.slice(1)
          .join("-")
      : (saved?.date ?? new Intl.DateTimeFormat("sv-SE").format(new Date()));
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error("Проверьте дату в журнале");
    // Повторно строим операцию, не выполняем инструкции из файла журнала.
    const token = saved?.token ?? randomUUID();
    if (!/^[a-f0-9-]{36}$/.test(token)) throw Error("Проверьте журнал " + journal);
    const backupPath = id => {
      if (!/^[a-f0-9]{64}$/.test(id)) throw Error("Проверьте номер копии");
      return safe(dirname(journal), "planflow-" + id + ".json");
    };
    const load = id => readFileSync(backupPath(id), "utf8");
    const op = { token, params, position: start, date, ...prepare(start, date, saved, load) };
    const { plan, files, dirs } = op;
    if (saved?.rollback === true && checks) op.rollback = true;
    const expected = legacy ? { params, position: start, plan, files } : op;
    if (info && !same(expected, saved)) throw Error("Проверьте журнал и конфигурацию " + journal);
    for (const dir of dirs) safe(root, dir);
    const state = new Map();
    for (const f of files) {
      const current = read(root, f.path, f.binary);
      state.set(f.path, current);
      if (current !== f.before && (!info || current !== f.after))
        throw Error("Сохраните ручные правки и сверьте " + f.path + " с " + journal);
    }
    const verifyBackup = () => {
      if (!op.backup) return;
      const file = backupPath(plan.backup);
      const info = stat(file);
      if (!info?.isFile() || info.size !== Buffer.byteLength(op.backup) ||
          !readFileSync(file).equals(Buffer.from(op.backup)))
        throw Error("Проверьте резервную копию " + file);
    };
    const ensure = () => {
      guard();
      if (!checks) return;
      checks.guard(token);
      verifyBackup();
      if (!stat(journal)?.isFile() || !same(JSON.parse(readFileSync(journal, "utf8")), expected))
        throw Error("Изменился журнал " + journal);
      for (const f of files)
        if (read(root, f.path, f.binary) !== state.get(f.path)) throw Error("Изменился файл " + f.path);
    };
    checks?.guard(saved?.token);
    if (preparation(root)) {
      if (info || checks?.rollback) throw Error("Сначала завершите операцию по журналу " + journal);
      capture(root, { files, dirs, guard:token => { guard(); checks?.guard(token); }, verify:() => verify(plan),
        ...(op.backup && { backup:{id:plan.backup,text:op.backup} }) });
      return plan;
    }
    if (dry) return plan;
    if (op.backup) {
      const file = backupPath(plan.backup);
      if (!stat(file)) atomic(file, op.backup, guard, true, 0o600);
      verifyBackup();
    }
    if (!info) atomic(journal, JSON.stringify(op), () => { guard(); checks?.guard(); }, true, 0o600);
    if (checks?.rollback && !op.rollback) {
      atomic(journal, JSON.stringify({ ...op, rollback: true }), ensure, false, 0o600);
      op.rollback = true;
    }
    const temp = f => temporaryPath(f.path,token,files.indexOf(f));
    if (info) clearTemps(root,files,token,op.rollback,ensure);
    if (op.rollback) {
      for (const f of [...files].reverse()) {
        if (state.get(f.path) === f.before) continue;
        replace(root, f.path, f.after, f.before, ensure, safe(root,temp(f)), f.modeFrom, f.binary);
        state.set(f.path, f.before);
      }
      ensure();
      verifyBackup();
      unlinkSync(journal);
      if (params.operation === "migrate-delivery") return plan;
      throw Error("Приёмка изменилась. Восстановлены исходные файлы, повторите просмотр");
    }
    const written = [];
    try {
      applyFiles(root, op, state, ensure, written);
      verify(plan);
      ensure();
      if (
        files.some((f) => read(root, f.path, f.binary) !== f.after) ||
        !same(JSON.parse(readFileSync(journal, "utf8")), expected)
      )
        throw Error("Сверьте файлы с " + journal);
      verifyBackup();
      unlinkSync(journal);
      return plan;
    } catch (error) {
      // Для защищённого завершения только проверенный повтор может выбрать
      // продолжение или откат. Не меняем чужие файлы на пути обработки ошибки.
      if (checks) throw error;
      for (const f of written.reverse()) {
        guard();
        if (read(root, f.path, f.binary) !== f.after) continue;
        if (f.before === null) unlinkSync(safe(root, f.path));
        else replace(root, f.path, f.after, f.before, guard, undefined, f.modeFrom, f.binary);
      }
      throw error;
    }
  });
}

export function binaryDigest(encoded) {
  return createHash("sha256").update(encoded,"base64").digest("hex");
}

// Открытие рабочего API не должно показывать смешанный каталог между
// записями миграции. Даже оборванный журнал не является разрешением на чтение.
export function assertNoDeliveryMigration(root) {
  if (!stat(join(root,".git"))) return;
  const dir=realpathSync(git(root,"rev-parse","--absolute-git-dir"));
  checkDeliveryJournal(dir);
}

// gitIdentity исключает переменные Git. Если каталог или настройки Git могут
// отличаться, оставляем исходный запрос в окружении вызывающей стороны.
export function identityWithoutMigration(root) {
  const identity = gitIdentity(root);
  const custom = Object.keys(process.env).some(k => /^GIT_/i.test(k) &&
    !(k==="GIT_CONFIG_GLOBAL" && process.env[k]===devNull) &&
    !["GIT_ALLOW_PROTOCOL","GIT_CONFIG_NOSYSTEM","GIT_PAGER"].includes(k));
  if (custom || identity.top !== root) assertNoDeliveryMigration(root);
  else checkDeliveryJournal(identity.dir);
  return identity;
}

function checkDeliveryJournal(dir) {
  const file=safe(dir,"agent-plan-create.json");
  const info=stat(file);
  if (!info) return;
  if (!info.isFile() || info.size>128*1024*1024) throw Error("Проверьте журнал "+file);
  const saved=JSON.parse(readFileSync(file,"utf8"));
  if (saved?.params?.operation==="migrate-delivery")
    throw Error("Сначала восстановите migrate-delivery --resume "+saved.params.report);
}

/** @template T
 * @param {string} root
 * @param {(directory:string)=>T} prepare
 * @returns {T} */
export function withSetupLock(root, prepare) {
  const directory = realpathSync(root);
  const top = gitRoot(directory);
  if (!top) return prepare(directory);
  return locked(top, () => {
    assertNoDeliveryMigration(top);
    return prepare(directory);
  });
}

// При вызове из управляемой операции подготовка идёт под блокировкой копии.
// Проверяем версию по реальному документу, включая восстановленный из журнала.
export function assertWriteMode(root, schemaVersion) {
  if (!preparation(root)) assertLegacyWritable(root);
  if ((schemaVersion===3 || schemaVersion===4) && !preparation(root)) throw Error("Нужен управляемый режим");
}

export async function withInitLock(root, prepare) {
  const directory = realpathSync(root);
  assertLegacyWritable(directory);
  const top = gitRoot(directory);
  if (!top) return prepare(directory);
  const run = async lock => {
    assertNoDeliveryMigration(top);
    if (journalText(lock) !== null) throw Error("Сначала завершите операцию по журналу " + lock.journal);
    return prepare(directory, () => {
      if (journalText(lock) !== null) throw Error("Изменился журнал рабочей копии");
    });
  };
  for (let attempt=0; ; attempt++) {
    try { return await lockedAsync(top,run); }
    catch (error) {
      if (error.code!=="WORKTREE_BUSY" || attempt===100) throw error;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  }
}
