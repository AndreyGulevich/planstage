import {assertWriteMode} from "../storage/transactions.mjs";
import { documents } from "../storage/links.mjs";
import { roots } from "../config/roots.mjs";
import type { ParseResult } from "../core/model.js";
import { parseDocument } from "../markdown/parser.mjs";
import { revision } from "../markdown/entities.mjs";
import { marker, render } from "../markdown/render.js";
import { assemble, members } from "../markdown/directory.js";
import { catalog, type Source } from "../storage/catalog.js";
import { linkTarget, live } from "../storage/source.mjs";
import { transfer } from "../storage/journal.js";
import { fingerprint } from "../storage/transactions.mjs";

export interface MigrationOptions {
  to?: "single" | "directory";
  restore?: string;
  revision?: string;
  dryRun?: boolean;
}

export function references(root: string, path: string, text: string, before: Map<string,string>) {
  const doc = parseDocument(text.replace(/^\uFEFF/, ""), {includeImages:true, includeUnlabeled:true});
  const hashes = new Map<string,string>();
  for (const url of doc.urls as string[]) {
    if (/^(?:[a-z][\w+.-]*:|\/)/i.test(url)) continue;
    const { target, anchor } = linkTarget(path, url);
    if (target === path) {
      if (anchor && !doc.anchors.has(anchor)) throw Error("Проверьте ссылку " + url);
      continue;
    }
    if (before.has(target)) throw Error("Ссылка ведёт на удаляемый файл " + target);
    const hash = fingerprint(root, target);
    if (!hash || (anchor && /\.md$/i.test(target) && !parseDocument(live(root).read(target)!).anchors.has(anchor)))
      throw Error("Проверьте ссылку " + url);
    hashes.set(target,hash);
  }
  return [...hashes];
}

export function incoming(root: string, source: Source, path: string, before: Map<string,string>) {
  for (const file of documents(root)) {
    if (before.has(file)) continue;
    const body = source.read(file);
    if (!body) continue;
    for (const url of parseDocument(body, {includeImages:true,includeUnlabeled:true}).urls as string[]) {
      if (/^(?:[a-z][\w+.-]*:|\/)/i.test(url)) continue;
      let target;
      try { ({target} = linkTarget(file,url)); } catch { continue; }
      if (target !== path && before.has(target)) throw Error("Обновите ссылку в " + file + " на " + target);
    }
  }
}

export function snapshot(source: Source, path: string) {
  const entry = source.read(path)!;
  const files = new Map([[path,entry]]);
  const directory = entry.startsWith(marker);
  for (const name of members(source, path)) {
    if (!directory) throw Error("Занят каталог " + name);
    files.set(name,source.read(name)!);
  }
  return {files, directory, text: directory ? assemble(path,files) : entry};
}

export function migrate(directory: string, config: object, key: string, options: MigrationOptions, parse: (text: string) => ParseResult) {
  const project = roots(directory,config);
  const {root} = project;
  const {to,restore,revision: expected,dryRun = false} = options;
  if (restore !== undefined ? to !== undefined || !/^[a-f0-9]{64}$/.test(restore) : to !== "single" && to !== "directory")
    throw Error("Укажите --to single|directory или --restore SHA256");
  if (typeof dryRun !== "boolean" || (!dryRun && !expected)) throw Error("Получите --revision через --dry-run");
  const params = {command:"migrate", key, destination:to ?? restore, revision:expected ?? null};
  let verify: () => void;
  return transfer(root, params, dryRun, (source, _date, load) => {
    const all = catalog(project, undefined, undefined, undefined, source);
    const matches = all.filter(({record:r}) => r.id === key || r.slug === key);
    const record = matches[0]?.record;
    if (matches.length !== 1 || !record?.id || !record.feature || all.filter(e => e.record.id === record.id).length !== 1)
      throw Error("Укажите единственный план функции");
    const { id, path, status } = record;
    const { files: before, directory: split, text } = snapshot(source, path);
    if (text !== record.text) throw Error("Редакция изменилась");
    const model = parse(text);
    assertWriteMode(root,model.plan?.schemaVersion);
    const duplicate = model.diagnostics.find(d => d.code === "DUPLICATE_ID");
    if (duplicate) throw Error(duplicate.message + " " + duplicate.entityId);
    if (!model.plan) throw Error("Проверьте формат плана");
    const destination = split ? "single" : "directory";
    if (to && to !== destination) throw Error("План уже в формате " + to);
    if (split) incoming(root,source,path,before);
    const refs = references(root, path, text, before);
    const ordered = (files: Map<string,string>) => [...files].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
    const digest = (files: Map<string,string>) => revision(JSON.stringify([id, ordered(files), refs]));
    const stamp = digest(before);
    const after = split ? new Map([[path,text]]) : render(path,text);
    if (!split && assemble(path,after) !== text) throw Error("Невозможно сохранить исходные байты");
    // Не исполняем пути из резервной копии. Сверяем её с независимо вычисленным обратным преобразованием.
    const save = (input: Map<string,string>, output: Map<string,string>) =>
      JSON.stringify({version:1,id,path,originals:ordered(input),after:digest(output)});
    if (restore) {
      const raw = load(restore);
      if (revision(raw) !== restore || raw !== save(after,before)) throw Error("Копия повреждена или файлы изменились");
      for (const [file,body] of JSON.parse(raw).originals) after.set(file,body);
    }
    const backup = save(before,after);
    const token = revision(backup);
    if (expected !== undefined && expected !== stamp) throw Error("Редакция изменилась, повторите --dry-run");
    const files = [...new Set([...before.keys(),...after.keys()])].map(file =>
      ({path:file,before:before.get(file) ?? null,after:after.get(file) ?? null}));
    const dirs = [...new Set([...after.keys()].filter(f => f !== path).map(f => f.slice(0,f.lastIndexOf("/"))))];
    verify = () => {
      if (split) incoming(root,live(root),path,before);
      const actual = snapshot(live(root),path);
      if (digest(actual.files) !== digest(after) || actual.text !== text ||
          JSON.stringify(references(root, path, text, before)) !== JSON.stringify(refs)) throw Error("Редакция изменилась при записи");
    };
    const plan = { id, path, status, revision: stamp, backup: token, to: destination, files: files.map(f => f.path) };
    return { files, dirs, backup, plan };
  }, () => verify());
}
