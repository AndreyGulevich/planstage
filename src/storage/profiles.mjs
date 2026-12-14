import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { read } from "./transactions.mjs";

// Existing installations retain one configuration root. Never merge competing policies.
export function settingsDir(root, exists = path => stat(safe(root, path))) {
  if (!root || !exists(".planflow")) return ".planstage";
  if (exists(".planstage")) throw Error("Выберите один каталог настроек: .planstage или .planflow");
  return ".planflow";
}
export const configPath = root => profileFiles(root).config;
export const schemaPath = (root, id) => profileFiles(root).schema(id);
export const bundled = id => readFileSync(new URL("../../schemas/" + id + "/schema.yaml", import.meta.url), "utf8");

/** @param {string} root @param {Pick<import("./catalog.js").Source,"exists"|"read">} [source] */
export function profileFiles(root, source) {
  const dir = settingsDir(root, source?.exists);
  const folder = dir + "/schemas";
  return {
    config: dir + "/config.yaml",
    folder,
    schema: id => folder + "/" + id + "/schema.yaml",
    type: id => dir + "/types/" + id + "/type.yaml",
    read(path) {
      if (!source) return projectText(root, path);
      const text = source.read(path);
      if (text === null) return undefined;
      return Buffer.byteLength(text) > 65536 ? null : text;
    },
  };
}

export function localIds(root) {
  const files = profileFiles(root);
  const dir = safe(root, files.folder);
  return stat(dir) ? readdirSync(dir).filter(id => stat(safe(root, files.schema(id)))) : [];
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

export const profileRevision = text => createHash("sha256").update(text).digest("hex");
