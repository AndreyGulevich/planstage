import { safe, stat } from "../config/roots.mjs";
import { live, baseline } from "../storage/source.mjs";
import type { Source } from "../storage/catalog.js";
import { folder, marker, rebase, render } from "./render.js";

export function members(source: Source, path: string) {
  const dir = folder(path);
  const names: string[] = [];
  for (const name of source.files(dir) ?? []) {
    if (name === "stages") {
      for (const stage of source.files(dir + "/stages") ?? []) {
        if (!/^ST-\d+(?:\.\d+)*\.md$/.test(stage)) throw Error("Лишний файл " + stage);
        names.push(dir + "/stages/" + stage);
      }
    } else if (/^(plan|requirements|design|scenarios|acceptance)\.md$/.test(name)) names.push(dir + "/" + name);
    else if (name !== "assets") throw Error("Занят каталог " + dir);
  }
  return names.sort();
}

export function assemble(path: string, files: Map<string,string>) {
  const parts = new Map<number,string>();
  for (const [file, body] of files) {
    if (file === path) continue;
    const chunks = body.split(/<!-- planflow:part (\d+) -->\r?\n/);
    if (chunks[0] || chunks.length === 1) throw Error("Проверьте границы фрагментов " + file);
    for (let i = 1; i < chunks.length; i += 2) {
      const key = Number(chunks[i]);
      if (parts.has(key)) throw Error("Повтор фрагмента " + file);
      parts.set(key, rebase(path, file.slice(folder(path).length + 1), chunks[i+1]!, true));
    }
  }
  const text = [...parts].sort(([a],[b]) => a-b).map(([,s]) => s).join("");
  const expected = render(path, text);
  if (expected.size !== files.size || [...expected].some(([file, body]) => files.get(file) !== body))
    throw Error("Проверьте состав, порядок и ссылки каталога " + path);
  return text;
}

export function readPlan(source: Source, path: string, body: string) {
  if (!body.startsWith(marker)) return body;
  const files = new Map([[path, body]]);
  for (const file of members(source, path)) files.set(file, source.read(file)!);
  return assemble(path, files);
}

export function currentPlan(root: string, path: string) {
  const source = live(root);
  return readPlan(source, path, source.read(path) ?? "");
}

export function historicalPlan(root: string, path: string, sha: string, body: string) {
  return body.startsWith(marker) ? readPlan(baseline(root, sha), path, body) : body;
}

// Удалённый снимок читаем по одному SHA. Имена ограничены форматом каталога,
// адресу из Markdown не доверяем. assemble проверит оглавление целиком.
export async function remotePlan(path: string, body: string, read: (path: string) => Promise<string>) {
  if (!body.startsWith(marker)) return body;
  const files = new Map([[path, body]]);
  const link = /^\[((?:plan|requirements|design|scenarios|acceptance|stages\/ST-\d+(?:\.\d+)*)\.md)\]\(/gm;
  for (const [, name] of body.matchAll(link)) {
    const file = folder(path) + "/" + name;
    if (files.has(file)) throw Error("Повтор " + file);
    files.set(file, await read(file));
  }
  return assemble(path, files);
}

export function assets(root: string, source: Source, name: string) {
  const paths: string[] = [];
  const queue = [folder(name)+"/assets"];
  for (const dir of queue) for (const item of (source.files(dir) ?? []).sort()) {
    const path = dir + "/" + item;
    if (stat(safe(root,path))?.isDirectory()) queue.push(path);
    else paths.push(path);
  }
  return paths;
}
