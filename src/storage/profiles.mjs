import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { read } from "./transactions.mjs";

// Existing installations retain one configuration root. Never merge competing policies.
export function settingsDir(root) {
  if (!root || !stat(safe(root, ".planflow"))) return ".planstage";
  if (stat(safe(root, ".planstage"))) throw Error("Выберите один каталог настроек: .planstage или .planflow");
  return ".planflow";
}
export const configPath = root => settingsDir(root) + "/config.yaml";
const folder = root => settingsDir(root) + "/schemas";
export const schemaPath = (root, id) => folder(root) + "/" + id + "/schema.yaml";
export const bundled = id => readFileSync(new URL("../../schemas/" + id + "/schema.yaml", import.meta.url), "utf8");

export function localIds(root) {
  const dir = safe(root, folder(root));
  return stat(dir) ? readdirSync(dir).filter(id => stat(safe(root, schemaPath(root, id)))) : [];
}

export function projectText(root, file) {
  const info = stat(safe(root, file));
  if (info?.size > 65536) return null;
  return info ? read(root, file) : undefined;
}

export function saveSchema(root, file, text, dryRun) {
  const target = safe(root, file);
  if (stat(target)) throw Error("Схема уже существует");
  if (!dryRun) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(safe(root, file), text, { flag: "wx" });
  }
  return { path: file, changed: true, dryRun };
}
