import { validate } from "./validate.mjs";
import { parseDocument } from "../markdown/parser.mjs";
import { changeStatus, destinations, type Action, type Options, type Project } from "../core/lifecycle.js";
import { catalog, type Source } from "../storage/catalog.js";
import { transfer, type Change } from "../storage/journal.js";
import { documents, redirect } from "../storage/links.mjs";
import { revision } from "../markdown/entities.mjs";

function pointer(text: string, file: string) {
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
  const { root } = project;
  const { reason, revision: expected, to, dryRun = false } = options;
  if (!key || !Object.hasOwn(destinations, action) || (action === "verify" ? to !== "verifying" : to !== undefined))
    throw Error("Проверьте команду и укажите для verify --to verifying");
  const status = destinations[action];
  function prepare(source: Source, date: string) {
    const all = catalog(project, undefined, undefined, undefined, source);
    const matches = all.filter(({ record: r }) => r.id === key || r.slug === key);
    const found = matches[0];
    if (!found || matches.length !== 1 || all.filter(e => e.record.id === found.record.id).length !== 1)
      throw Error("Укажите уникальный ID плана");
    const { record, validStatus, fields } = found;
    if (!validStatus) throw Error("Проверьте каталог и статус плана");
    const { path: from, text: original, id } = record;
    if (source.read(from) !== original) throw Error("Сначала выполните migrate --to single");
    if (expected !== revision(original)) throw Error("Редакция изменилась, повторите чтение");
    const file = from.slice(from.lastIndexOf("/") + 1);
    const folder = project.owners.get(record.scope)!.dir + "/" + (status === "blocked" ? "active" : status);
    const path = folder + "/" + file;
    const move = from !== path;
    if (move && source.read(path) !== null) throw Error("Путь занят " + path);
    let text = changeStatus(project, record, action, reason, date);
    if (move) text = redirect(from, text, from, path, project);
    if (!project.portable && action === "complete") {
      const report = validate(project, { ...record, path, text }, { mode: "final", preview: true });
      if (report.errors.length) throw Error(report.errors.map(e => e.message).join("\n"));
    }
    const files: Change[] = [{ path, before: move ? null : original, after: text, ...(move && { modeFrom: from }) }];
    const oldIndex = from.slice(0, -file.length) + "README.md";
    const nextIndex = folder + "/README.md";
    const before = source.read(oldIndex);
    if (before === null) throw Error("Нет указателя " + oldIndex);
    const { row, link, remove } = pointer(before, file);
    const message = reason.trim().replaceAll("|", "\\|");
    if (move) {
      files.push({ path: oldIndex, before, after: redirect(oldIndex, remove, from, path, project) });
      const current = source.read(nextIndex);
      if (current?.includes("](" + file + ")")) throw Error("Повтор указателя " + file);
      const cells = ["completed", "cancelled"].includes(status) ? [date, link, message] :
        [fields.get("Приоритет") || "—", link, message, fields.get("Следующий пересмотр") || "—"];
      const after = addIndex(current ? redirect(nextIndex, current, from, path, project) : "# " + status + "\n\n", link, cells);
      pointer(after, file);
      files.push({ path: nextIndex, before: current, after });
      for (const name of documents(root)) {
        if ([from, path, oldIndex, nextIndex].includes(name)) continue;
        const body = source.read(name);
        if (!body || (!body.includes(file) && !body.includes("%"))) continue;
        const updated = redirect(name, body, from, path, project);
        if (updated !== body) files.push({ path: name, before: body, after: updated });
      }
      files.push({ path: from, before: original, after: null, modeFrom: path });
    } else if (row.startsWith("|")) {
      const updated = row.replace(/(\]\([^)]+\)\s*\|)(?:\\\||[^|\n])*/, (_, prefix) => prefix + " " + message + " ");
      if (updated !== row) files.push({ path: oldIndex, before, after: before.replace(row, () => updated) });
    }
    const plan = { id: id!, path, status, revision: revision(text), files: files.map(f => f.path) };
    return { plan, dirs: [folder], files };
  }
  return transfer(root, { action, key, reason, revision: expected, to: to ?? null }, dryRun, prepare, plan => {
    const hits = catalog(project).filter(e => e.record.id === plan.id);
    if (hits.length !== 1 || hits[0]!.record.path !== plan.path || hits[0]!.record.status !== status)
      throw Error("Проверьте единственность и статус плана");
  });
}
