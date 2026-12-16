import { readFileSync } from "node:fs";
import { fromMarkdown } from "mdast-util-from-markdown";

// Читаем примеры верхнего уровня, исключая фрагменты в тексте и цитатах.
export function codeBlocks(path, language) {
  return fromMarkdown(readFileSync(path, "utf8")).children
    .filter(node => node.type === "code" && node.lang === language)
    .map(node => node.value);
}
