import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { devNull } from "node:os";

export function checkReviewLinks(root, parseDocument) {
  const reviews = join(root, "docs/superpowers/reviews");
  for (const name of readdirSync(reviews).filter(file => file.endsWith(".md"))) {
    const { urls } = parseDocument(readFileSync(join(reviews, name), "utf8"));
    for (const url of urls.filter(link => /#L\d/.test(link))) {
      assert.match(url, /^https:\/\/github\.com\/Krivega\/planstage\/blob\/[0-9a-f]{40}\/.+#L[1-9]\d*(-L[1-9]\d*)?$/,
        name + " → " + url);
    }
  }
}

export function checkLocalLinks(root, parseDocument) {
  const files = ["AGENTS.md", "CHANGELOG.md", "README.md", "README.ru.md"];
  for (const dir of ["docs", "examples", "guide", "skills"]) {
    for (const path of readdirSync(join(root, dir), {recursive:true})) {
      if (path.endsWith(".md")) files.push(join(dir, path));
    }
  }
  const docs = new Map(files.map(file => {
    const absolute = resolve(root, file);
    return [absolute, parseDocument(readFileSync(absolute, "utf8"), {includeImages:true})];
  }));
  for (const [file, doc] of docs) {
    for (const url of doc.urls) {
      const [path, anchor] = url.split("#");
      const local = path.match(/^https:\/\/github\.com\/Krivega\/planstage\/(?:blob|tree)\/main\/(.+)$/);
      if (!local && /^[a-z]+:/i.test(path)) continue;
      const target = local ? resolve(root, decodeURIComponent(local[1])) :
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
}

export async function checkDocuments(root, documents, {mergeBase, untracked}) {
  const options = {cwd:root, stdio:"inherit"};
  const diff = ["--literal-pathspecs", "diff", "--check", "--no-ext-diff", "--no-textconv"];
  for (const range of [[mergeBase, "HEAD"], ["--cached", "HEAD"], []]) {
    execFileSync("git", [...diff, ...range, "--", ...documents], options);
  }
  for (const path of untracked) {
    if (!documents.includes(path)) continue;
    const result = spawnSync("git", [...diff, "--no-index", "--", devNull, path], options);
    if (result.error) throw result.error;
    // У --no-index код 1 означает различие файлов, а ошибка проверки даёт другой код.
    if (![0, 1].includes(result.status)) throw Error("Ошибка git diff --check: " + path);
  }
  console.log("git diff --check для документов пройден");
  try {
    import.meta.resolve("mdast-util-from-markdown");
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    console.log("Markdown и ссылки требуют ручной проверки: модуль разбора Markdown отсутствует");
    return;
  }
  // Читаем исходники: при удалении или переносе важны также входящие ссылки.
  const {parseDocument} = await import("../src/markdown/parser.mjs");
  checkLocalLinks(root, parseDocument);
  if (documents.some(path => path.startsWith("docs/superpowers/reviews/"))) checkReviewLinks(root, parseDocument);
  console.log("Markdown и локальные ссылки проверены");
}
