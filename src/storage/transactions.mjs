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

export function read(root, name) {
  const path = safe(root, name);
  const info = stat(path);
  if (!info) return null;
  if (!info.isFile()) throw Error("Нужен файл " + name);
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

export function replace(root, path, before, after, guard, tmp, modeFrom) {
  const check = () => {
    guard();
    if (read(root, path) !== before) throw Error("Файл изменился, перечитайте " + path);
  };
  check();
  const target = safe(root, path);
  if (after === null) {
    check();
    unlinkSync(target);
  } else if (before !== after) {
    const mode = modeFrom ? (stat(safe(root, modeFrom))?.mode ?? 0o600) & 0o777 : stat(target)?.mode ?? 0o644;
    atomic(target, after, check, before === null, mode, tmp);
  }
}

function position(root) {
  return {
    branch: git(root, "symbolic-ref", "HEAD"),
    head: git(root, "rev-parse", "--verify", "HEAD^{commit}"),
  };
}

export function transaction(root, params, dry, prepare, verify) {
  return locked(root, (journal, checkLock) => {
    const info = stat(journal);
    if (info && !info.isFile()) throw Error("Проверьте журнал " + journal);
    const saved = info ? JSON.parse(readFileSync(journal, "utf8")) : undefined;
    if (info && (dry || !same(saved?.params, params)))
      throw Error("Сначала завершите операцию по журналу " + journal);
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
    const expected = legacy ? { params, position: start, plan, files } : op;
    if (info && !same(expected, saved)) throw Error("Проверьте журнал и конфигурацию " + journal);
    for (const dir of dirs) safe(root, dir);
    for (const f of files) {
      const current = read(root, f.path);
      if (current !== f.before && (!info || current !== f.after))
        throw Error("Сохраните ручные правки и сверьте " + f.path + " с " + journal);
    }
    if (dry) return plan;
    if (op.backup) {
      const file = backupPath(plan.backup);
      if (!stat(file)) atomic(file, op.backup, guard, true, 0o600);
      if (load(plan.backup) !== op.backup) throw Error("Проверьте копию " + file);
    }
    if (!info) atomic(journal, JSON.stringify(op), guard, true, 0o600);
    const temp = (f) =>
      f.path.slice(0, f.path.lastIndexOf("/") + 1) + ".agent-plan-" + token + "-" + files.indexOf(f);
    if (info)
      for (const f of files) {
        const leftover = read(root, temp(f));
        if (leftover === null) continue;
        if (leftover !== f.after) throw Error("Сверьте временный файл " + temp(f));
        guard();
        unlinkSync(safe(root, temp(f)));
      }
    const written = [];
    try {
      for (const dir of dirs) mkdirSync(safe(root, dir), { recursive: true });
      for (const f of files) {
        if (info && read(root, f.path) === f.after) continue;
        replace(root, f.path, f.before, f.after, guard, safe(root, temp(f)), f.modeFrom);
        written.push(f);
      }
      verify(plan);
      guard();
      if (
        files.some((f) => read(root, f.path) !== f.after) ||
        !same(JSON.parse(readFileSync(journal, "utf8")), expected)
      )
        throw Error("Сверьте файлы с " + journal);
      unlinkSync(journal);
      return plan;
    } catch (error) {
      for (const f of written.reverse()) {
        guard();
        if (read(root, f.path) !== f.after) continue;
        if (f.before === null) unlinkSync(safe(root, f.path));
        else replace(root, f.path, f.after, f.before, guard, undefined, f.modeFrom);
      }
      throw error;
    }
  });
}
