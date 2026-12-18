import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fromMarkdown} from "mdast-util-from-markdown";
import {parse} from "yaml";

export const reference=readFileSync(new URL("../../docs/core-configuration-target.ru.md",import.meta.url),"utf8");
// Нумерация в порядке справочника, включая два списка задач Markdown.
const fragments=fromMarkdown(reference).children.filter(node=>node.type==="code").map(node=>{
  assert.ok(["yaml","markdown"].includes(node.lang));
  return node.lang==="yaml"?parse(node.value+"\n"):node.value+"\n";
});
assert.equal(fragments.length,17);
export const example=number=>structuredClone(fragments[number-1]);
