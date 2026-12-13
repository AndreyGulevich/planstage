import { blocks } from "../markdown/entities.mjs";
import { rebuild } from "../markdown/derived.mjs";
import { fromMarkdown } from "mdast-util-from-markdown";
import { posix } from "node:path";
import { linkTarget } from "./source.mjs";
import { git } from "../git/snapshot.mjs";

export function documents(root) {
  const names = new TextDecoder("utf-8", { fatal: true }).decode(
    git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]));
  return [...new Set(names.split("\0").filter(n => /\.md$/i.test(n)))].sort();
}

// Меняем только адреса узлов Markdown. Ссылки на SHA, примеры кода,
// видимые подписи, параметры запроса, определения и якоря сохраняются.
/** @param {object} [config]
 * @param {(url:string)=>string} [mapUrl]
 * @param {boolean} [parts] */
export function redirect(path, text, from, to, config = undefined, mapUrl = undefined, parts = false) {
  const edits = [];
  const destination = name => name === from ? to :
    parts && name.startsWith(from.slice(0,-3) + "/") ? to.slice(0,-3) + name.slice(from.length-3) : name;
  const output = destination(path);
  function visit(node) {
    if (["link", "image", "definition"].includes(node.type) && !(mapUrl ? /^(?:[a-z][\w+.-]*:|\/|$)/i : /^(?:[a-z][\w+.-]*:|\/|#|$)/i).test(node.url)) {
      let target;
      try { ({ target } = linkTarget(path, node.url)); } catch { return; }
      const moved = destination(target);
      if (!mapUrl && output === path && moved === target) return;
      const folder = posix.dirname(output);
      if (!mapUrl && linkTarget(output, node.url).target === moved) return;
      const url = mapUrl ? node.url : node.url.split(/[?#]/)[0];
      if (!url) return;
      const { start, end } = node.position;
      const content = text.slice(start.offset, end.offset);
      const close = node.type === "definition" ? content.indexOf("]:") : node.children?.length ? node.children.at(-1).position.end.offset - start.offset : content.indexOf("](");
      const match = /^\](?:\(|:)\s*<?/.exec(content.slice(close));
      if (!match || !content.startsWith(url, close + match[0].length)) throw Error("Проверьте ссылку в " + path);
      const offset = start.offset + close + match[0].length;
      const next = mapUrl ? mapUrl(url) : posix.relative(folder, moved).split("/").map(encodeURIComponent).join("/");
      edits.push({ offset, size: url.length, next });
    }
    node.children?.forEach(visit);
  }
  visit(fromMarkdown(text.startsWith("\uFEFF") ? " " + text.slice(1) : text));
  if (!edits.length) return text;
  const derived = !mapUrl && text.includes("<!-- plan:") ? [...blocks(text).values()].filter(b => b.kind === "plan") : [];
  const original = text;
  for (const { offset, size, next } of edits.sort((a,b) => b.offset - a.offset)) {
    if (derived.some(b => b.from <= offset && offset < b.to)) continue;
    text = text.slice(0, offset) + next + text.slice(offset + size);
  }
  if (derived.length) {
    if (rebuild(original, false, config) !== original) throw Error("Сверьте вычисляемые блоки " + path);
    text = rebuild(text, false, config);
  }
  return text;
}
