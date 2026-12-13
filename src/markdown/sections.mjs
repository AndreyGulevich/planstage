import { createHash } from "node:crypto";
import { rows, empty, markdown, parseDocument, passport } from "./parser.mjs";

import { loadSchema } from "../schemas/registry.js";

export const legacyProfile = loadSchema("", "enterprise");
const legacy = legacyProfile.sections;
export const planTitles = Object.freeze(legacy.map((s, i) => i + 1 + ". " + s.ru));
const translated = legacy.map((s, i) => i + 1 + ". " + s.en + " {#" + s.id + "}");

export function sectionsOf(
  parts,
  titles = planTitles,
  errors = [],
  missing = [],
) {
  const values = [""];
  let last = 0;
  for (const [index, title] of titles.entries()) {
    const label = "Раздел " + title;
    const matches = parts.filter((p) => p.title === title || (titles === planTitles && p.title === translated[index]));
    const part = matches[0];
    const body = part?.body ?? "";
    if (matches.length !== 1)
      errors.push(label + " — нужен ровно один заголовок");
    else if (parts.indexOf(part) < last)
      errors.push(label + " — нарушен порядок");
    else last = parts.indexOf(part);
    const content = body.replace(/^#{1,6} .*/gm, "").trim();
    if (
      /^нет[.! ]*$/i.test(content) ||
      empty(content) ||
      /^[-*] [^|\n]+?(?:—|:\*\*)[ \t]*$/m.test(content)
    )
      missing.push(
        label + " — заполните содержание или объясните неприменимость",
      );
    if (
      /^(?:ожида[ею]тся|после (?:слияния|сборки))[^\n]*$/i.test(content) &&
      !(titles === planTitles && [2, 23].includes(index + 1))
    )
      missing.push(label + " — нельзя отложить весь раздел");
    for (const row of rows(body)) {
      const header =
        ["Файл", "ID", "Путь", "Путь в учебном SDK"].includes(row[0]) ||
        row.includes("Этап") ||
        row.includes("Учёт");
      if (
        row.some(
          (cell) => empty(cell) && !(header && ["+", "−", "-"].includes(cell)),
        )
      )
        missing.push(label + " — пустое поле " + row[0]);
    }
    values.push(body);
  }
  return values;
}

export { rows };

export function range(text, key) {
  const { sections } = parseDocument(text);
  const hits = sections.filter(
    (s) =>
      s.aliases.includes(key) ||
      text.slice(s.start).match(/^#+\s+(\d+(?:\.\d+)*)\.\s/)?.[1] === key,
  );
  if (hits.length !== 1)
    throw Error("Нужен однозначный номер или якорь раздела " + key);
  const h = hits[0],
    end =
      sections.find((s) => s.start > h.start && s.depth <= h.depth)?.start ??
      text.length;
  const body = Math.min(
    text.indexOf("\n", h.start) < 0 ? end : text.indexOf("\n", h.start) + 1,
    end,
  );
  return { ...h, body, end };
}

export function readSection(text, key) {
  const { start, end } = range(text, key);
  return text.slice(start, end);
}

// Текст, паспорт, связи и хеш относятся к одному неизменяемому снимку.
// Корни каталогов, разрешение путей и чтение графа остаются у потребителя.
export function selection(source, key, { links = false } = {}) {
  const text = readSection(source, key);
  const fields = passport(source.split(/^## (?!1\. )/m, 1)[0]);
  const body = markdown(text)
    .map((part) => part.body)
    .join("\n");
  const ids = [
    ...new Set(
      body.match(/\b(?:IM|US|N?FR|UI|ST|CHECK|Q|R|ERR|EL)-\d+(?:\.\d+)?\b/g),
    ),
  ];
  const result = {
    ...(fields.has("ID") ? { id: fields.get("ID") } : {}),
    revision: createHash("sha256").update(source).digest("hex"),
    text,
    ids,
  };
  if (links) {
    const matrix = markdown(source).find(
      (part) => part.title === planTitles[18] || part.title === translated[18],
    );
    result.links = rows(matrix?.body ?? "").filter((row) =>
      row.some((cell) => ids.includes(cell)),
    );
  }
  return result;
}
