import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseDocument } from "../../dist/index.js";

test("Ссылки на строки в архивных ревью закреплены за снимком Git", () => {
  const reviews = "docs/superpowers/reviews";
  for (const name of readdirSync(reviews).filter(file => file.endsWith(".md"))) {
    const { urls } = parseDocument(readFileSync(join(reviews, name), "utf8"));
    for (const url of urls.filter(link => /#L\d/.test(link))) {
      assert.match(url, /^https:\/\/github\.com\/Krivega\/planstage\/blob\/[0-9a-f]{40}\/.+#L[1-9]\d*(-L[1-9]\d*)?$/,
        name + " → " + url);
    }
  }
});

test("Локальные ссылки руководств, навыков и архивных документов ведут к существующим файлам и разделам", () => {
  const files = ["AGENTS.md", "CHANGELOG.md", "README.md", "README.ru.md"];
  for (const dir of ["docs", "examples", "guide", "skills"]) {
    for (const path of readdirSync(dir, {recursive:true})) {
      if (path.endsWith(".md")) files.push(join(dir, path));
    }
  }
  const docs = new Map(files.map(file => [resolve(file),
    parseDocument(readFileSync(file, "utf8"), {includeImages:true})]));
  for (const [file, doc] of docs) {
    for (const url of doc.urls) {
      const [path, anchor] = url.split("#");
      const local = path.match(/^https:\/\/github\.com\/Krivega\/planstage\/(?:blob|tree)\/main\/(.+)$/);
      if (!local && /^[a-z]+:/i.test(path)) continue;
      const target = local ? resolve(decodeURIComponent(local[1])) :
        path ? resolve(dirname(file), decodeURIComponent(path)) : file;
      const reference = file + " → " + url;
      assert.ok(existsSync(target), reference);
      if (!anchor) continue;
      if (/^L\d+(-L\d+)?$/.test(anchor)) {
        const [start, end = start] = anchor.slice(1).split("-L").map(Number);
        assert.ok(start > 0 && start <= end && end <= readFileSync(target, "utf8").trimEnd().split("\n").length, reference);
      } else {
        assert.ok(docs.get(target)?.anchors.has(decodeURIComponent(anchor)), reference);
      }
    }
  }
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
