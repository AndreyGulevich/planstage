import {assertWriteMode} from "../storage/transactions.mjs";
import { validate } from "./validate.mjs";
import { parseDocument } from "../markdown/parser.mjs";
import { changeStatus, destinations, type Action, type Options, type Project } from "../core/lifecycle.js";
import { catalog, type Source } from "../storage/catalog.js";
import { transfer, type Change } from "../storage/journal.js";
import { documents, redirect, protectedArchive } from "../storage/links.mjs";
import { revision } from "../markdown/entities.mjs";

import { assemble, assets, members } from "../markdown/directory.js";
import { folder as directory, marker, render } from "../markdown/render.js";
import { planLinkIssues } from "../validation/workspace.js";
import { live } from "../storage/source.mjs";

function assertLinks(source: Pick<Source, "read" | "exists">, path: string, text: string, materials: string[]) {
  const [issue] = planLinkIssues(source, path, text, materials);
  if (issue) throw Error("Проверьте ссылку в " + issue.path + " — " + (issue.detail ?? issue.code));
}

export function pointer(text: string, file: string) {
  const pattern = "](" + file + ")";
  const lines = text.split(/(?<=\n)/);
  const hits = lines.filter(line => line.includes(pattern));
  const row = hits[0];
  if (!parseDocument(text).urls.includes(file) || !row || hits.length !== 1 || row.split(pattern).length !== 2 || !/^(?:\||[-*] |\[)/.test(row))
    throw Error("Нужен один указатель на " + file);
  const link = row.match(/\[[^\]\r\n]+\]\([^)]+\)/g)?.filter(l => l.endsWith(pattern));
  if (!link || link.length !== 1) throw Error("Неоднозначная строка " + file);
  const cell = row.startsWith("|") ? row.split(/(?<!\\)\|/)[2]?.trim() : row.trim().replace(/^[-*] /, "");
  if (cell !== link[0]) throw Error("Сохраните соседние записи отдельно от " + file);
  return { link: link[0]!, row, remove: lines.filter(line => line !== row).join("") };
}

function addIndex(text: string, link: string, cells: string[]) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const table = /^\|[^\n]*\r?\n\|[ :|-]+(?:\r?\n|$)/m.exec(text);
  if (table) {
    const count = table[0].split("\n")[0]!.trim().split("|").length - 2;
    if (count !== cells.length) throw Error("Проверьте столбцы указателя");
    const i = table.index + table[0].length;
    const inserted = text.slice(0, i) + (table[0].endsWith("\n") ? "" : nl) + "| " + cells.join(" | ") + " |" + nl + text.slice(i);
    if (parseDocument(inserted).urls.includes(parseDocument(link).urls[0])) return inserted;
  }
  return text + (text && !text.endsWith("\n") ? nl : "") + "- " + link + nl;
}

export function transition(project: Project, key: string, action: Action, options: Options) {
  if (typeof action !== "string" || action === "complete") throw Error("Используйте api.complete с evidence, dryRun и previewDigest");
  const { prepare, verify } = transitionSteps(project, key, action, options);
  const { reason, revision, to, dryRun = false } = options;
  return transfer(project.root, { action, key, reason, revision, to: to ?? null }, dryRun, (view, date) => prepare(view, date), verify);
}

export function transitionSteps(project: Project, key: string, action: Action, options: Options, verifiedRemovals = new Set<number>(), series = new Set<string>()) {
  const { root } = project;
  const { reason, revision: expected, to } = options;
  if (!key || !Object.hasOwn(destinations, action) || (action === "verify" ? to !== "verifying" : to !== undefined))
    throw Error("Проверьте команду и укажите для verify --to verifying");
  const status = destinations[action];
  function prepare(source: Source, date: string, rollback = false) {
    const all = catalog(project, undefined, undefined, undefined, source);
    const matches = all.filter(({ record: r }) => r.id === key || r.slug === key);
    const found = matches[0];
    if (!found || matches.length !== 1 || all.filter(e => e.record.id === found.record.id).length !== 1)
      throw Error("Укажите уникальный ID плана");
    const { record, validStatus, fields } = found;
    if (!validStatus) throw Error("Проверьте каталог и статус плана");
    const { path: from, text: original, id } = record;
    project = project.forDocument?.(original) ?? project;
    const archive = project.portable ? new Set<string>() : protectedArchive(root);
    assertWriteMode(root,project.parse?.(original).plan?.schemaVersion);
    const split = source.read(from)?.startsWith(marker) ?? false;
    const beforeParts = split ? render(from,original) : new Map([[from,original]]);
    if ([...beforeParts].some(([file,body])=>source.read(file)!==body)) throw Error("План изменился");
    if (expected !== revision(original)) throw Error("Редакция изменилась, повторите чтение");
    const file = from.slice(from.lastIndexOf("/") + 1);
    const folder = project.owners.get(record.scope)!.dir + "/" + (status === "blocked" ? "active" : status);
    const path = folder + "/" + file;
    const move = from !== path;
    if (move && source.read(path) !== null) throw Error("Путь занят " + path);
    if (split && move && (members(source,path).length || assets(root,source,path).length))
      throw Error("Занят каталог " + directory(path));
    const reroute = (name:string,body:string) => redirect(name,body,from,path,project,undefined,split);
    let text = changeStatus(project, record, action, reason, date);
    if (move) text = reroute(from,text);
    if (!project.portable && action === "complete" && !rollback) {
      const report = validate(project, { ...record, path, text }, { mode: "final", preview: true }, verifiedRemovals, series);
      if (report.errors.length) throw Error(report.errors.map(e => e.message).join("\n"));
    }
    const afterParts = split ? render(path,text) : new Map([[path,text]]);
    if (split && assemble(path,afterParts)!==text) throw Error("Нарушена сборка плана");
    const dirs = new Set([folder]);
    const files: Change[] = [];
    const removeParts: Change[] = [];
    for (const [name,after] of afterParts) {
      const prior = name===path ? from : directory(from)+name.slice(directory(path).length);
      dirs.add(name.slice(0,name.lastIndexOf("/")));
      if (move && source.read(name)!==null) throw Error("Занят путь " + name);
      files.push({path:name,before:beforeParts.get(name)??null,after,...(move && {modeFrom:prior})});
    }
    for (const [name,before] of beforeParts) if (!afterParts.has(name)) {
      const dest = name===from ? path : directory(path)+name.slice(directory(from).length);
      removeParts.push({path:name,before,after:null,modeFrom:dest});
    }
    const materials: string[] = [];
    if (split && move) for (const name of assets(root,source,from)) {
      const dest = directory(path)+name.slice(directory(from).length);
      const binary = !/\.md$/i.test(name);
      const bytes = source.read(name, binary);
      if (bytes===null || source.exists(dest)) throw Error("Проверьте материал " + name);
      dirs.add(dest.slice(0,dest.lastIndexOf("/")));
      materials.push(dest);
      const after = binary ? bytes : reroute(name, bytes);
      files.push({path:dest,before:null,after,binary,modeFrom:name});
      removeParts.push({path:name,before:bytes,after:null,binary,modeFrom:dest});
    }
    const oldIndex = from.slice(0, -file.length) + "README.md";
    const nextIndex = folder + "/README.md";
    const before = source.read(oldIndex);
    if (before === null) throw Error("Нет указателя " + oldIndex);
    const { row, link, remove } = pointer(before, file);
    const message = reason.trim().replaceAll("|", "\\|");
    if (move) {
      files.push({ path: oldIndex, before, after: reroute(oldIndex,remove) });
      const current = source.read(nextIndex);
      if (current?.includes("](" + file + ")")) throw Error("Повтор указателя " + file);
      const cells = ["completed", "cancelled"].includes(status) ? [date, link, message] :
        [fields.get("Приоритет") || "—", link, message, fields.get("Следующий пересмотр") || "—"];
      const after = addIndex(current ? reroute(nextIndex,current) : "# " + status + "\n\n", link, cells);
      pointer(after, file);
      files.push({ path: nextIndex, before: current, after });
      for (const name of documents(root)) {
        if (archive.has(name)) continue;
        if ([from, path, oldIndex, nextIndex].includes(name)) continue;
        if (split && [from,path].some(p=>name.startsWith(directory(p)+"/"))) continue;
        const body = source.read(name);
        if (!body || (!body.includes(file.slice(0,-3)) && !body.includes("%"))) continue;
        const updated = reroute(name,body);
        if (updated !== body) files.push({ path: name, before: body, after: updated });
      }
      files.push(...removeParts);
    } else if (row.startsWith("|")) {
      const updated = row.replace(/(\]\([^)]+\)\s*\|)(?:\\\||[^|\n])*/, (_, prefix) => prefix + " " + message + " ");
      if (updated !== row) files.push({ path: oldIndex, before, after: before.replace(row, () => updated) });
    }
    if (project.portable && action === "complete" && !rollback) {
      // Проверяем будущее дерево до первой записи, в том числе при повторе по журналу.
      const after = new Map(files.map(f => [f.path, f.after]));
      const projected = {
        exists: (file: string) => after.has(file) ? after.get(file) !== null : source.exists(file),
        read: (file: string) => after.has(file) ? after.get(file)! : source.read(file),
      };
      assertLinks(projected, path, text, materials);
    }
    for (const file of files) if (archive.has(file.path)) throw Error("Запись в архив запрещена " + file.path);
    const plan = { id: id!, path, status, revision: revision(text), files: files.filter(f=>f.before!==f.after).map(f => f.path) };
    return { plan, dirs: [...dirs], files };
  }
  function verify(plan: ReturnType<typeof prepare>["plan"]) {
    const hits = catalog(project).filter(e => e.record.id === plan.id);
    if (hits.length !== 1 || hits[0]!.record.path !== plan.path || hits[0]!.record.status !== status)
      throw Error("Проверьте единственность и статус плана");
    if (project.portable && action === "complete") {
      const source = live(root);
      const materials = source.read(plan.path)?.startsWith(marker) ? assets(root, source, plan.path) : [];
      assertLinks(source, plan.path, hits[0]!.record.text, materials);
    }
  }
  return { prepare, verify };
}
