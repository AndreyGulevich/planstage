import { fromMarkdown } from "mdast-util-from-markdown";

function walk(node, visit, previous) {
  visit(node, previous);
  node.children?.forEach((child, index) =>
    walk(child, visit, node.children[index - 1]),
  );
}

function headingText(node) {
  if (node.type === "html") return "";
  return (
    node.value ?? node.alt ?? node.children?.map(headingText).join("") ?? ""
  );
}

function* htmlAnchors(value) {
  const html = value.replace(/[<]!--[\s\S]*?-->/g, "");
  for (const tag of html.matchAll(/<[a-z][\w-]*\b[^>]*>/gi)) {
    for (const attr of tag[0].matchAll(
      /\s(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi,
    )) {
      yield attr[1] ?? attr[2] ?? attr[3];
    }
  }
}

export function parseDocument(text, { includeImages = false, includeUnlabeled = false } = {}) {
  const body = text.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const tree = fromMarkdown(body);
  const sections = [];
  const headings = new Set();
  const anchors = new Set();
  const definitions = new Map();
  const links = [];
  const images = [];
  walk(tree, (node, previous) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if (node.type === "link" || node.type === "linkReference") links.push(node);
    if (
      includeImages &&
      (node.type === "image" || node.type === "imageReference") &&
      (includeUnlabeled || !empty(node.alt))
    )
      images.push(node);
    if (node.type === "text") {
      for (const match of node.value.matchAll(/\{#([^\s{}]+)\}/g))
        anchors.add(match[1]);
    }
    if (node.type === "heading") {
      const title = headingText(node).trim();
      const explicit = title.match(/\s+\{#([^\s{}]+)\}$/);
      if (explicit) anchors.add(explicit[1]);
      const base = (explicit ? title.slice(0, explicit.index) : title)
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-");
      let slug = base;
      for (let suffix = 1; headings.has(slug); suffix += 1)
        slug = `${base}-${suffix}`;
      headings.add(slug);
      const aliases = [slug];
      if (explicit) aliases.push(explicit[1]);
      for (const child of node.children) {
        if (child.type === "html") aliases.push(...htmlAnchors(child.value));
      }
      if (previous?.type === "paragraph") {
        const before = body.slice(
          previous.position.start.offset,
          previous.position.end.offset,
        );
        if (/^<a\s[^>]*>\s*<\/a>$/i.test(before))
          aliases.push(...htmlAnchors(before));
      }
      const { offset, column } = node.position.start;
      const start = text.length - body.length + offset - (column - 1);
      sections.push({ aliases, start, depth: node.depth });
    }
    if (node.type === "html") {
      for (const anchor of htmlAnchors(node.value)) anchors.add(anchor);
    }
  });
  return {
    sections,
    anchors: new Set([...headings, ...anchors]),
    urls: links
      .concat(images)
      .map((node) => node.url ?? definitions.get(node.identifier)),
  };
}

export function empty(value = "") {
  return (
    !/[\p{L}\d]/u.test(value) ||
    /^(?:не\s*применимо(?: без объяснения)?|н\/п|n\/a|нет данных|todo|tbd|заполнить)[.! ]*$/iu.test(
      value.trim(),
    ) ||
    value.includes("{{")
  );
}

// Сырые границы нужны для сравнения редакций. В проверяемом тексте оставляем
// реальные блоки Markdown без примеров кода, HTML и скрытых комментариев.
export function markdown(source) {
  const text = source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  /** @type {{ title: string, body: string, raw: string, images: string[], definitions: string[] }[]} */
  const sections = [
    { title: "", body: "", raw: "", images: [], definitions: [] },
  ];
  let section = sections[0];
  let start = 0;
  function collect(node, hidden) {
    if (node.type === "definition")
      section.definitions.push(
        text.slice(node.position.start.offset, node.position.end.offset),
      );
    if (node.type === "code" || node.type === "html")
      hidden.push(node.position);
    if (node.type === "image" && !empty(node.alt))
      section.images.push(node.url);
    node.children?.forEach((child) => collect(child, hidden));
  }
  for (const node of fromMarkdown(
    text.replace(/^---\n[\s\S]*?\n---\n/, (m) => m.replace(/[^\n]/g, " ")),
  ).children) {
    const {
      start: { offset },
      end,
    } = node.position;
    let block = text.slice(offset, end.offset);
    if (node.type === "heading" && node.depth === 2) {
      section.raw = text.slice(start, offset);
      start = offset;
      section = {
        title: block.replace(/^##\s+|\s+#+$/g, "").trim(),
        body: "",
        raw: "",
        images: [],
        definitions: [],
      };
      sections.push(section);
    } else {
      const hidden = [];
      collect(node, hidden);
      if (["code", "html", "definition"].includes(node.type)) continue;
      for (const range of hidden.reverse())
        block =
          block.slice(0, range.start.offset - offset) +
          block.slice(range.end.offset - offset);
      section.body += block + "\n";
    }
  }
  section.raw = text.slice(start);
  return sections;
}

const aliases = new Map([["Plan type", "Вид плана"], ["Status", "Статус"], ["Priority", "Приоритет"]]);
export function passport(text) {
  const fields = new Map();
  for (const [, name, value] of text.matchAll(
    /^- \*\*([^:\n]+):\*\*[ \t]*(.*)$/gm,
  )) {
    const key = aliases.get(name) ?? name;
    const field = value.replaceAll("`", "").trim();
    const normalized = key === "Вид плана" ? field.replace(/^(["'])([a-z][a-z0-9-]{0,62})\1$/, "$2") : field;
    fields.set(key, fields.has(key) ? "" : normalized);
  }
  return fields;
}

export function planHeading(content) {
  const source = content
    .replace(/^\uFEFF/u, "")
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "");
  // Reference links in a heading can depend on definitions later in the document.
  const firstHeading = /^[\r\n]*#[ \t][^\r\n]*/u.exec(source)?.[0];
  const markdown =
    firstHeading && !firstHeading.includes("[") ? firstHeading : source;
  const heading = fromMarkdown(markdown).children.find(
    (node) => node.type === "heading" && node.depth === 1,
  );
  return heading && headingText(heading).trim();
}

/** @param {string} body */
export function rows(body) {
  return body
    .split("\n")
    .filter((line) => /^\s*\|.*\|\s*$/.test(line) && !/^[-|: \t]+$/.test(line))
    .map((line) =>
      line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim()),
    );
}
