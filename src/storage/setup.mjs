import { mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { safe, stat } from "../config/roots.mjs";
import { read, replace } from "./transactions.mjs";

export function missing(root, dirs) {
  if (!stat(root)?.isDirectory()) throw Error("Нужен каталог проекта");
  return dirs.filter((dir) => {
    const info = stat(safe(root, dir));
    if (info && !info.isDirectory()) throw Error("Занят путь " + dir);
    return !info;
  });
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
