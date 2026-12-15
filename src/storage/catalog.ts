import { readSelector } from "../core/diagnostics.js";
import { markdown, passport, planHeading } from "../markdown/parser.mjs";
import { marker } from "../markdown/render.js";
import { readPlan } from "../markdown/directory.js";
import { live, prefix } from "./source.mjs";

export const planStates = ["active", "verifying", "completed", "cancelled"];
const folderOf = (status: string) => status === "blocked" ? "active" : status;
export function planSlug(file: string) {
  return /^(?!README\.md$|_)(?:\d{4}-\d\d-\d\d-)?([^/]+)\.md$/.exec(file)?.[1];
}

// В строгой описи служебное имя не должно скрывать документ.
// Обычный индекс со ссылками на планы и примеры в блоках кода пропускаем.
function excludedPlan(text: string, id?: string) {
  if (id?.startsWith("PLAN-")) return true;
  const header = text.replace(/^\uFEFF/, "").split(/^---[ \t]*\r?$/m, 3);
  return header[0]==="" && /^schemaVersion:[ \t]*[34][ \t]*(?:#.*)?$/m.test(header[1] ?? "");
}

function passportSource(text: string) {
  const body = text.replace(/^\uFEFF/, "");
  const header = body.split(/^## (?!1\. )/m, 1)[0]!;
  // Внутри примера границу раздела определяет только Markdown.
  return /~~~|\x60{3}|<!--/.test(header) ? body : header;
}

export function describe(path: string, text: string, scope: string, state: string) {
  const sections = markdown(passportSource(text));
  const fields: Map<string, string> = passport(sections[0]!.body + "\n" +
    (sections.find(s => s.title.startsWith("1. "))?.body ?? ""));
  const value = fields.get("Статус") ?? fields.get("Состояние работы") ?? "";
  const current = value.split(/\s+/)[0]!.replace(/[.,;:]+$/, "");
  const validStatus = folderOf(current) === state;
  const status = planStates.includes(folderOf(current)) ? current : state;
  const slug = planSlug(path.slice(path.lastIndexOf("/") + 1)) ?? "";
  const type = fields.get("Вид плана") || undefined;
  let composed = false;
  if (type !== "feature") {
    try { composed = readSelector(text).schemaVersion !== 2; }
    catch {
      const header = text.replace(/^\uFEFF/, "").split(/^---[ \t]*\r?$/m, 3);
      composed = header[0] === "" && /^schemaVersion:[ \t]*[34][ \t]*(?:#.*)?$/m.test(header[1] ?? "");
    }
  }
  const supported = type === "feature" || composed;
  const record = {
    id: fields.get("ID") || undefined, slug, path, scope, status,
    feature: supported, supported, type, text, title: planHeading(text) || "",
  };
  return { record, fields, validStatus };
}

export function planRecord(path: string, text: string, scope: string, state: string) {
  return describe(path, text, scope, state).record;
}

export type Storage = { root: string; owners: Map<string, { dir: string }> };
export type Source = {
  files(path: string): string[] | undefined;
  read(path: string, binary?: boolean): string | null;
  exists(path: string): boolean;
};
export type Issue = { code: string; path: string; fix: string; detail?: string; paths?: string[] };
type Document = [path: string, text: string, owner: string, state: string];
function visitPlans({ root, owners }: Storage, visit: (document: Document) => void, scope?: string, status?: string,
                        issues?: Issue[], source: Source = live(root), indexes?: Set<string>, strictParts = false) {
  if ((scope && !owners.has(scope)) || (status && !planStates.includes(folderOf(status))))
    throw Error("Проверьте --scope и --status");
  for (const [owner, { dir }] of owners) {
    if (scope && scope !== owner) continue;
    let available = false;
    for (const state of planStates) {
      const folder = dir + "/" + state;
      let files;
      try {
        files = source.files(folder);
      } catch (error) {
        if (!issues) throw error;
        issues.push({ code: "UNREADABLE_DIRECTORY", path: folder, fix: "Проверьте тип каталога и права доступа" });
        available = true;
        continue;
      }
      if (!files) continue;
      available = true;
      if (files.includes("README.md")) indexes?.add(folder + "/README.md");
      for (const file of files.sort()) {
        const path = folder + "/" + file;
        const excluded = !planSlug(file);
        if (excluded && !(strictParts && file.endsWith(".md"))) {
          if (strictParts && !file.endsWith(".md")) {
            try {
              const parts = source.files(path) ?? [];
              // После переноса или восстановления v2 могут остаться пустые каталоги.
              const hasParts = parts.some(part=>/^(?:plan|acceptance|requirements|design|scenarios)\.md$/.test(part)) ||
                (parts.includes("stages") && !!source.files(path+"/stages")?.length);
              if (hasParts &&
                  !(planSlug(file+".md") && files.includes(file+".md") && source.read(path+".md")?.startsWith(marker)))
                issues?.push({code:"ORPHAN_PARTS",path,fix:"Восстановите оглавление составного плана"});
            } catch (error) {
              if (error instanceof Error && "code" in error && error.code==="ENOTDIR") continue;
              issues?.push({code:"UNREADABLE_FILE",path,fix:"Проверьте доступность каталога"});
            }
          }
          continue;
        }
        try {
          const text = source.read(path);
          if (text === null) throw Error("Нет файла " + path);
          visit([path, readPlan(source, path, text), owner, state]);
        } catch (error) {
          if (!issues) throw error;
          issues.push({ code: "UNREADABLE_FILE", path, fix: "Проверьте путь, права и кодировку UTF-8" });
        }
      }
    }
    if (!available) issues?.push({ code: "MISSING_DIRECTORY", path: dir, fix: "Проверьте корень и создайте каталог active" });
  }
}

export function catalog(storage: Storage, scope?: string, status?: string, issues?: Issue[],
                        source?: Source, indexes?: Set<string>, strictParts = false) {
  const entries: ReturnType<typeof describe>[] = [];
  visitPlans(storage, doc => {
    const entry = describe(...doc);
    if (strictParts && !entry.record.slug && !excludedPlan(entry.record.text,entry.record.id)) return;
    if (!status || entry.record.status === status) entries.push(entry);
  }, scope, status, issues, source, indexes, strictParts);
  return entries;
}

// Читаем каждый файл один раз. Предварительный отбор может лишь добавить
// кандидата. Имя, ID и дубли всегда подтверждает обычный разбор Markdown.
type RecordOfPlan = ReturnType<typeof planRecord>;
export function candidates(storage: Storage, key: string, previous?: RecordOfPlan) {
  const documents: Document[] = [];
  visitPlans(storage, doc => documents.push(doc));
  const parsed = new Map<Document, RecordOfPlan>();
  function find(id: string) {
    for (const doc of documents) {
      if (parsed.has(doc)) continue;
      const [path, text, scope] = doc;
      // Один результат на экземпляр API. При каждом обращении перечитываем
      // весь каталог и сверяем текст, включая собранные части и ручные правки.
      if (previous?.path === path && previous.scope === scope && previous.text === text) {
        parsed.set(doc, previous);
        continue;
      }
      const header = passportSource(text);
      // Скрытый HTML может разделять части значения. passport убирает обратные кавычки.
      if (planSlug(path.slice(path.lastIndexOf("/") + 1)) === id ||
          header.includes("<") || header.replaceAll("`", "").includes(id))
        parsed.set(doc, planRecord(...doc));
    }
  }
  find(key);
  const first = [...parsed.values()].find(record => record.id === key || record.slug === key);
  if (first?.id && first.id !== key) find(first.id);
  return documents.filter(doc => parsed.has(doc)).map(doc => parsed.get(doc)!);
}

// Только для проверенных запросов чтения. Запись и doctor по-прежнему обходят все документы.
export function verifiedCatalog(storage: Storage, key?: string) {
  const disk = live(storage.root);
  const issues: Issue[] = [];
  const source = {
    ...disk,
    read(path: string) {
      if (!/\/(?:completed|cancelled)\/[^/]+\.md$/.test(path)) return disk.read(path);
      const {text,whole} = prefix(storage.root,path);
      if (whole) return text;
      const header = passportSource(text);
      if (header.length >= text.replace(/^\uFEFF/,"").length || /<|~~~|\x60{3}/.test(header)) return disk.read(path);
      const slug = planSlug(path.split("/").at(-1)!);
      if (key && (key === slug || passport(header).get("ID") === key)) return disk.read(path);
      return header;
    }
  };
  const entries = catalog(storage,undefined,undefined,issues,source);
  const ids = new Set<string>();
  for (const {record,validStatus} of entries) {
    const {id,path} = record;
    if (!validStatus || !id || !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id) || ids.has(id))
      issues.push({code: id && ids.has(id) ? "DUPLICATE_ID" : "INVALID_PASSPORT",path,fix:"Проверьте ID и статус"});
    if (id) ids.add(id);
  }
  const matches = entries.filter(({record:r}) => key ? r.id === key || r.slug === key : r.status === "active");
  if (key !== undefined && matches.length !== 1) throw Error("Укажите один ID плана");
  return { entries:matches,partial:issues.length>0,issues };
}
