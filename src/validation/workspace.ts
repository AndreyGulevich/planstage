import { readHeader, PlanFormatError } from "../core/diagnostics.js";
import { revision } from "../markdown/entities.mjs";
import { catalog, type Issue, type Source, type Storage as CatalogStorage } from "../storage/catalog.js";
import { baseline, linkTarget, live } from "../storage/source.mjs";
import { parseDocument } from "../markdown/parser.mjs";

type Storage = CatalogStorage & Pick<import("../core/lifecycle.js").Project, "portable" | "format" | "profile"> & {
  resolveDocument?: (text: string) => ReturnType<typeof import("../application/document.js").resolveDocument>;
};
export function validDate(value: string) {
  const ms = Date.parse(value);
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
}

type LinkSource = Pick<Source, "read" | "exists">;

// Для подготовки снимка нужны те же цели, что и при проверке ссылок.
export function documentLinks(path: string, text: string | ReturnType<typeof parseDocument>,
  visit: (href: string, location: ReturnType<typeof linkTarget>) => void,
  invalid?: (href: string) => void) {
  const doc = typeof text === "string" ? parseDocument(text, { includeImages: true, includeUnlabeled: true }) : text;
  for (const href of doc.urls as string[]) {
    if (/^(?:[a-z][\w+.-]*:|\/)/i.test(href)) continue;
    let location;
    try { location = linkTarget(path, href); }
    catch { invalid?.(href); continue; }
    visit(href, location);
  }
}

function linkInspector(source: LinkSource, errors: Issue[]) {
  const documents = new Map<string, ReturnType<typeof parseDocument>>();
  function document(path: string, text?: string) {
    if (!documents.has(path)) {
      const body = text ?? source.read(path);
      if (body === null) return;
      documents.set(path, parseDocument(body, { includeImages: true, includeUnlabeled: true }));
    }
    return documents.get(path);
  }

  function links(path: string, doc: ReturnType<typeof parseDocument>) {
    const targets = new Map<string, number>();
    const unsafe = (href: string) => {
      errors.push({ code: "UNSAFE_PATH", path, detail: href, fix: "Проверьте доступ и путь внутри проекта" });
    };
    documentLinks(path, doc, (href, { target, anchor }) => {
      try {
        targets.set(target, 1 + (targets.get(target) ?? 0));
        if (!source.exists(target))
          errors.push({ code: "BROKEN_LINK", path, detail: href, fix: "Восстановите файл или исправьте ссылку" });
        else if (anchor && /\.md$/i.test(target) && !document(target)?.anchors.has(anchor))
          errors.push({ code: "BROKEN_ANCHOR", path, detail: href, fix: "Сверьте якорь с заголовком" });
      } catch {
        unsafe(href);
      }
    }, unsafe);
    return targets;
  }

  return { document, links };
}

export function planLinkIssues(source: LinkSource, path: string, text: string, materials: string[]) {
  const issues: Issue[] = [];
  const { document, links } = linkInspector(source, issues);
  links(path, document(path, text)!);
  for (const file of materials) {
    if (!/\.md$/i.test(file)) continue;
    const doc = document(file);
    if (!doc) issues.push({ code:"BROKEN_LINK", path:file, fix:"Восстановите материал" });
    else links(file, doc);
  }
  return issues;
}

type HeaderCheck = ((text: string) => void) & { owners?:Storage["owners"] };
function audit(storage: Storage, source: Source, today: string, checkHeader?: HeaderCheck) {
  const errors: Issue[] = [], warnings: Issue[] = [];
  const found = new Set<string>();
  const entries = catalog(storage, undefined, undefined, errors, source, found);
  const { document, links } = linkInspector(source, errors);
  const indexes = new Map<string, Map<string, number> | undefined>();
  function checkIndex(index: string) {
    if (!indexes.has(index)) {
      try {
        const doc = document(index);
        if (!doc) errors.push({ code: "MISSING_INDEX", path: index, fix: "Создайте README.md со ссылками на планы" });
        indexes.set(index, doc && links(index, doc));
      } catch {
        errors.push({ code: "UNREADABLE_FILE", path: index, fix: "Проверьте доступ и кодировку указателя" });
        indexes.set(index, undefined);
      }
    }
  }
  found.forEach(checkIndex);
  const plans = entries.map(({ record, fields, validStatus }) => {
    const { text, ...meta } = record;
    const { path, id, status } = meta;
    const report = (code: string, fix: string, detail?: string) => errors.push({ code, path, fix, detail });
    if (checkHeader && meta.supported) {
      try {
        checkHeader(text);
      } catch (error) {
        if (!(error instanceof PlanFormatError)) throw error;
        report(error.code, error.message);
      }
    }
    if (!meta.title) report("MISSING_TITLE", "Добавьте заголовок первого уровня");
    if (!id) report("MISSING_ID", "Добавьте уникальный ID в паспорт");
    else if (!/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) report("INVALID_ID", "Укажите ID вида PLAN-YYYYMMDD-NAME", id);
    if (!validStatus) report("INVALID_STATUS", "Сверьте статус и каталог плана", fields.get("Статус") ?? fields.get("Состояние работы"));
    const type = fields.get("Вид плана");
    if (type !== undefined && !meta.supported && type !== "legacy") report("INVALID_TYPE", "Уточните вид плана", type);
    for (const field of ["Начат / обновлён", "Следующий пересмотр"]) {
      const value = fields.get(field);
      if (value === undefined) continue;
      const dates = value.replace(/\.$/, "").split(/\s*\/\s*/);
      const review = field === "Следующий пересмотр";
      if (!dates.every(validDate) || dates.length > (review ? 1 : 2) || (dates[1] && dates[1] < dates[0]!))
        report("INVALID_DATE", "Проверьте календарную дату и порядок дат YYYY-MM-DD", field + " " + value);
      else if (review && !["completed", "cancelled"].includes(status) && dates[0]! < today)
        report("OVERDUE_REVIEW", "Пересмотрите план и назначьте новую дату", value);
    }
    links(path, document(path, text)!);
    const index = path.slice(0, path.lastIndexOf("/") + 1) + "README.md";
    checkIndex(index);
    const pointers = indexes.get(index);
    if (pointers && !pointers.has(path)) report("MISSING_POINTER", "Добавьте ссылку на план в " + index);
    if ((pointers?.get(path) ?? 0) > 1) report("DUPLICATE_INDEX", "Оставьте одну ссылку на план в " + index);
    return { ...meta, revision: revision(text) };
  });

  for (const field of ["id", "slug"] as const) {
    const groups = new Map<string, string[]>();
    for (const plan of plans) {
      const key = plan[field];
      if (key) groups.set(key, [...(groups.get(key) ?? []), plan.path]);
    }
    for (const [detail, paths] of groups) {
      if (paths.length < 2) continue;
      const issue = { path: paths[0]!, paths, detail };
      if (field === "id") errors.push({ ...issue, code: "DUPLICATE_ID", fix: "Назначьте уникальные ID" });
      else warnings.push({ ...issue, code: "AMBIGUOUS_SLUG", fix: "Укажите полный ID вместо короткого имени" });
    }
  }
  return { errors, warnings, plans };
}

export function workspace(storage: Storage, { base }: { base?: string } = {},
                          baselineHeader?: (source: Source) => HeaderCheck | undefined) {
  const today = new Date().toISOString().slice(0, 10);
  const prior = base === undefined ? undefined : baseline(storage.root, base);
  const profile = storage.profile ?? storage.portable?.profile;
  const current = profile && ((text: string) => {
    const doc = storage.resolveDocument?.(text);
    if (!doc) return readHeader(text, storage.format, profile.id);
    if (doc.header.schemaVersion !== 3) return;
    const invalid = doc.parsed.diagnostics.find(d =>
      ["INVALID_COMPOSITION", "DEFINITIONS_CHANGED", "INVALID_METADATA"].includes(d.code));
    if (invalid) throw new PlanFormatError(invalid.code);
  });
  const result = audit(storage, live(storage.root), today, current);
  const legacy: Issue[] = [];
  if (prior) {
    const keys = new Map<string, number>();
    // Новые правила проекта нельзя применять задним числом при поиске прежних ошибок.
    const previous = baselineHeader?.(prior);
    for (const issue of audit(previous?.owners ? {...storage,owners:previous.owners} : storage, prior, today, previous).errors) {
      const key = JSON.stringify(issue);
      keys.set(key, 1 + (keys.get(key) ?? 0));
    }
    result.errors = result.errors.filter(issue => {
      const key = JSON.stringify(issue), count = keys.get(key);
      if (!count || issue.code === "DUPLICATE_ID" ||
          ["DEFINITIONS_CHANGED","INVALID_COMPOSITION","MIGRATION_REQUIRED","INVALID_STRATEGY","INVALID_METADATA","UNSUPPORTED_SCHEMA",
           "UNSUPPORTED_SCHEMA_VERSION","UNREADABLE_FILE","UNREADABLE_DIRECTORY"].includes(issue.code)) return true;
      keys.set(key, count - 1);
      legacy.push(issue);
      return false;
    });
  }
  return { ...result, legacy, base: prior?.sha };
}
