import { mkdirSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { safe, stat } from "../config/roots.mjs";
import { read, replace } from "./transactions.mjs";

/** @param {string} root @param {string[]} dirs */
export function missing(root, dirs) {
  if (!stat(root)?.isDirectory()) throw Error("Нужен каталог проекта");
  return dirs.filter((dir) => {
    const info = stat(safe(root, dir));
    if (info && !info.isDirectory()) throw Error("Занят путь " + dir);
    return !info;
  });
}

function binding(path) {
  const info = stat(path);
  return info ? [info.dev, info.ino] : null;
}

// Идентичность существующих каталогов проверяем и при подтверждении, и во время записи.
export function bindDirectories(directory, folders) {
  if (!stat(directory)?.isDirectory()) throw Error("Нужен каталог проекта");
  const root = realpathSync(directory);
  const dirs = missing(root, folders);
  const bindings = [root, ...folders.map(dir => safe(root, dir))].map(path => [path, binding(path)]);
  function check() {
    for (const [path, original] of bindings) {
      if (!original) continue;
      const current = binding(path);
      if (!current || current[0] !== original[0] || current[1] !== original[1]) throw Error("CLIENT_PATH_CHANGED");
    }
  }
  return { root, dirs, bindings, check };
}

// В новом проекте может ещё не быть Git. Общая атомарная замена проверяет
// байты перед записью. При откате сохраняем конкурентные изменения.
export function apply(root, folders, files, inputs, check = () => {}, temporary = undefined) {
  const written = [],
    made = [];
  function guard() {
    check();
    for (const [path, expected] of inputs) if (read(root, path) !== expected) throw Error("Перечитайте " + path);
  }
  guard();
  try {
    for (const dir of folders) {
      guard();
      mkdirSync(safe(root, dir));
      made.push(dir);
    }
    for (const file of files) {
      replace(root, file.path, file.before, file.after, guard, temporary?.(file));
      written.push(file);
      inputs.set(file.path, file.after);
    }
    guard();
  } catch (error) {
    for (const { path, before, after } of written.reverse())
      if (read(root, path) === after) replace(root, path, after, before, () => {});
    for (const dir of made.reverse()) {
      try {
        rmdirSync(safe(root, dir));
      } catch (e) {
        if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(e.code)) throw e;
      }
    }
    throw error;
  }
}

export const bundledSkill = key => readFileSync(new URL("../../skills/" + key + "/SKILL.md", import.meta.url), "utf8");
