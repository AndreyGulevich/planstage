import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { loadSchema, version } from "planstage";

// Манифест приходит по доверенному каналу, а не из проверяемого файла.
const root = process.cwd();
const bundled = new Set(["lightweight", "standard", "strict", "enterprise"]);
function verify({ id, source, version: release, planstage, sha256 }) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(id) || bundled.has(id) ||
      source !== ".planstage/schemas/" + id + "/schema.yaml" || planstage !== version ||
      typeof release !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(release)) throw Error();
  let path = root;
  for (const part of source.split("/")) {
    path = join(path, part);
    if (lstatSync(path).isSymbolicLink()) throw Error();
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 65536) throw Error();
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error();
  const doc = parseDocument(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const parent = doc.get("extends");
  if (doc.errors.length || doc.warnings.length || doc.get("version") !== 1 || typeof parent !== "string")
    throw Error();
  return { id, version: release, planstage, source, sha256, schemaVersion: 1, parent };
}

function catalog(manifest) {
  if (!Array.isArray(manifest) || !manifest.length) throw Error();
  const entries = manifest.map(verify);
  const local = new Set(entries.map(entry => entry.id));
  if (local.size !== entries.length) throw Error();
  for (const { parent } of entries) if (!local.has(parent) && !bundled.has(parent)) throw Error();
  // Проверка обязательных разделов, циклов, разрешённых полей и запрета ослабления правил.
  for (const { id } of entries) loadSchema(root, id);
  entries.forEach(verify);
  return { status: "compatible", writable: false, entries };
}
try {
  console.log(JSON.stringify(catalog(JSON.parse(readFileSync(0, "utf8")))));
} catch {
  console.log(JSON.stringify({ status: "rejected", writable: false,
    message: "Проверьте источник, версию, SHA-256 и цепочку наследования схем." }));
  process.exitCode = 2;
}
