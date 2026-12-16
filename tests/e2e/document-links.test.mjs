import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDocument } from "../../dist/index.js";
import { checkLocalLinks, checkReviewLinks } from "../../scripts/check-document-links.mjs";

test("Ссылки на строки в архивных ревью закреплены за снимком Git", () => {
  checkReviewLinks(process.cwd(), parseDocument);
});

test("Локальные ссылки руководств, навыков и архивных документов ведут к существующим файлам и разделам", () => {
  checkLocalLinks(process.cwd(), parseDocument);
});

test("Описание рисунка о покрытии сохраняет номера сценариев из таблицы ТЗ", () => {
  const page = readFileSync("guide/specification.md", "utf8");
  const alt = page.match(/!\[([^\]]+)\]\(\.\.\/assets\/planstage-coverage\.ru\.svg\)/)?.[1];
  assert.ok(alt);
  for (const [action, description] of [[/тайм-аута/i, /тайм-аута/i], [/дважды/i, /двойн\S* нажат/i]]) {
    const row = page.split("\n").find(line => line.startsWith("| FR-") && action.test(line));
    const sentence = alt.split(".").find(text => description.test(text));
    const check = row?.match(/C-\d+/)?.[0];
    assert.ok(check && sentence?.includes(check), row + " → " + alt);
  }
});
