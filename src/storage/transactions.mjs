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
import { isDeepStrictEqual as same } from "node:util";
import { safe, stat } from "../config/roots.mjs";

export function git(root, ...args) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (status !== 0 || stderr.trim()) throw Error("Проверьте ветку и полный ref Git. " + stderr);
  return stdout.trim();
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

// Общий протокол с прежним CLI. У каждого связанного рабочего дерева свой Git-каталог.
export function locked(root, work) {
  const marker = join(root, ".git");
  if (stat(marker)?.isSymbolicLink() || realpathSync(git(root, "rev-parse", "--show-toplevel")) !== root)
    throw Error("Нужен корень рабочего дерева Git");
  const dir = realpathSync(git(root, "rev-parse", "--absolute-git-dir"));
  if (dir !== marker) {
    const back = stat(marker)?.isFile() && read(dir, "gitdir")?.trim();
    if (!back || realpathSync(resolve(dir, back)) !== marker) throw Error("Проверьте привязку рабочего дерева");
  }
  const path = join(dir, "agent-plan.lock");
  let fd;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (e) {
    if (e.code === "EEXIST") throw Error("Занята блокировка " + path + ". Проверьте PID.");
    throw e;
  }
  try {
    writeFileSync(fd, String(process.pid));
    const check = () => {
      if (stat(path)?.ino !== fstatSync(fd).ino || readFileSync(path, "utf8") !== String(process.pid))
        throw Error("Изменилась блокировка " + path);
    };
    return work(join(dir, "agent-plan-create.json"), check);
  } finally {
    const ours = stat(path)?.ino === fstatSync(fd).ino && readFileSync(path, "utf8") === String(process.pid);
    closeSync(fd);
    if (ours) unlinkSync(path);
  }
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
  const target = safe(root, path);
  if (after === null) {
    check();
    unlinkSync(target);
  } else if (before !== after) {
    const mode = modeFrom ? (stat(safe(root, modeFrom))?.mode ?? 0o600) & 0o777 : stat(target)?.mode ?? 0o644;
    atomic(target, binary ? Buffer.from(after, "base64") : after, check, before === null, mode, tmp);
  }
}

function position(root) {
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
    if (info)
      for (const f of files) {
        const leftover = read(root, temp(f), f.binary);
        if (leftover === null) continue;
        if (leftover !== f.after && (!op.rollback || leftover !== f.before)) throw Error("Сверьте временный файл " + temp(f));
        ensure();
        unlinkSync(safe(root, temp(f)));
      }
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
      for (const dir of dirs) mkdirSync(safe(root, dir), { recursive: true });
      for (const f of files) {
        if (info && state.get(f.path) === f.after) continue;
        replace(root, f.path, f.before, f.after, ensure, safe(root, temp(f)), f.modeFrom, f.binary);
        state.set(f.path, f.after);
        written.push(f);
      }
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
  if (!stat(join(directory, ".git"))) return prepare(directory);
  return locked(directory, () => {
    assertNoDeliveryMigration(directory);
    return prepare(directory);
  });
}
