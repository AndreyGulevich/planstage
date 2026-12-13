import { fromMarkdown } from "mdast-util-from-markdown";
import { parseDocument } from "./parser.mjs";
import { redirect } from "../storage/links.mjs";

// Persisted directory format v1 uses the original wire markers.
export const marker = "<!-- planflow:directory:1 -->";
const groups: Record<string, string> = {
  scenarios: "scenarios", requirements: "requirements", quality: "requirements",
  screens: "design", architecture: "design", design: "design",
  checks: "acceptance", acceptance: "acceptance"
};
const legacy: Record<string, string> = {
  6: "scenarios", 7: "screens", 8: "requirements", 9: "quality", 10: "design",
  11: "architecture", 15: "checks", 18: "details", 23: "acceptance"
};
export const folder = (path: string) => path.slice(0, -3);
const slug = (path: string) => encodeURIComponent(folder(path).split("/").pop()!);

// Добавляем и снимаем только префикс. Исходное кодирование, ./, параметры и подписи не нормализуем.
export function rebase(path: string, name: string, text: string, reverse = false): string {
  const stage = name.startsWith("stages/");
  const prefix = stage ? "../../" : "../";
  const local = stage ? "../assets/" : "assets/";
  const assets = slug(path) + "/assets/";
  const self = slug(path) + ".md#";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const current = reverse ? folder(path) + "/" + name : path;
  return bom + redirect(current, text.slice(bom.length), current, current, undefined, (url: string) => {
    if (!reverse) return url.startsWith(assets) ? local + url.slice(assets.length)
      : prefix + (url.startsWith("#") ? self + url.slice(1) : url);
    if (url.startsWith(local)) return assets + url.slice(local.length);
    if (url.startsWith(prefix + self)) return "#" + url.slice(prefix.length + self.length);
    if (!url.startsWith(prefix)) throw Error("Проверьте ссылку " + url + " в " + name);
    return url.slice(prefix.length);
  });
}

export function render(path: string, text: string) {
  if (text.includes("<!-- planflow:")) throw Error("Занят служебный маркер PlanStage");
  const body = text.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const parts = [{ start: 0, name: "plan.md" }];
  let section = "";
  const stages = new Set<string>();
  function stage(start: number, id: string) {
    if (stages.has(id)) throw Error("Повтор " + id);
    stages.add(id);
    parts.push({ start, name: "stages/" + id + ".md" });
  }
  for (const node of fromMarkdown(body).children) {
    const start = node.position!.start.offset! + text.length - body.length;
    const block = body.slice(node.position!.start.offset, node.position!.end.offset);
    if (node.type === "heading" && node.depth === 2) {
      section = /\{#([^}]+)\}\s*$/.exec(block)?.[1] ?? legacy[/^##\s+(\d+)\./.exec(block)?.[1] ?? ""] ?? "";
      const group = Object.hasOwn(groups, section) ? groups[section] : "plan";
      parts.push({ start, name: group + ".md" });
    } else if (section === "details" || section === "stages") {
      const id = /^###\s+(ST-\d+(?:\.\d+)*)(?=\s|$)/.exec(block)?.[1];
      if (node.type === "heading" && id) stage(start, id);
      if (section === "stages" && node.type === "paragraph")
        for (const row of block.matchAll(/^\|\s*(ST-\d+(?:\.\d+)*)\s*\|/gm)) stage(start + row.index, row[1]!);
    }
  }
  const files = new Map<string,string>();
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const inspect = (body: string) => parseDocument(body.replace(/^\uFEFF/, ""), {includeImages:true,includeUnlabeled:true});
  const original = inspect(text);
  let index = marker + nl;
  let links = 0;
  for (const [i, { start, name }] of parts.entries()) {
    const file = folder(path) + "/" + name;
    const chunk = rebase(path, name, text.slice(start, parts[i+1]?.start));
    files.set(file, (files.get(file) ?? "") + "<!-- planflow:part " + i + " -->" + nl + chunk);
  }
  const routed = new Set<string>();
  for (const [file, contents] of files) {
    const name = file.slice(folder(path).length + 1);
    const doc = inspect(contents);
    links += doc.urls.length;
    index += nl;
    for (const id of doc.anchors) {
      if (!original.anchors.has(id) || routed.has(id) || !/^[^<>&"\s]+$/.test(id)) continue;
      routed.add(id);
      index += '<a id="' + id + '"></a>' + nl;
    }
    index += "[" + name + "](" + slug(path) + "/" + name + ")" + nl;
  }
  if (links !== original.urls.length) throw Error("Сохраните ссылку и её определение в одном файле");
  files.set(path, index);
  return files;
}
