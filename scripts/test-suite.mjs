import { readdirSync } from "node:fs";
import { join } from "node:path";

export function suiteFiles(root) {
  return readdirSync(join(root,"tests/e2e"),{withFileTypes:true})
    .filter(entry=>entry.isFile() && entry.name.endsWith(".test.mjs") && entry.name!=="upgrade.test.mjs")
    .map(entry=>"tests/e2e/"+entry.name).sort();
}
