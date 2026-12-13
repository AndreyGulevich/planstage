import { readdirSync, openSync, readSync, fstatSync, closeSync } from "node:fs";
import { posix } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { git, requireRoot, resolveCommit } from "../git/snapshot.mjs";
import { read } from "./transactions.mjs";

export function live(root) {
  return {
    files: dir => stat(safe(root, dir)) && readdirSync(safe(root, dir)),
    read: (file, binary = false) => read(root, file, binary),
    exists: path => !!stat(safe(root, path)),
  };
}

export function baseline(root, ref) {
  requireRoot(root);
  const sha = resolveCommit(root, ref);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const tree = new Map(), folders = new Map();
  for (const item of decoder.decode(git(root, ["ls-tree", "-rtz", sha])).split("\0")) {
    if (!item) continue;
    const split = item.indexOf("\t"), path = item.slice(split + 1);
    const [mode, , oid] = item.slice(0, split).split(" ");
    tree.set(path, { mode, oid });
    if (mode === "040000") folders.set(path, []);
    folders.get(posix.dirname(path))?.push(posix.basename(path));
  }
  return {
    sha,
    files(dir) {
      if (tree.has(dir) && !folders.has(dir)) throw Error(dir);
      return folders.get(dir);
    },
    read(path) {
      const file = tree.get(path);
      if (!file) return null;
      if (!file.mode.startsWith("100")) throw Error(path);
      return decoder.decode(git(root, ["cat-file", "blob", file.oid]));
    },
    exists: path => tree.has(path) && tree.get(path).mode !== "120000",
  };
}

export function linkTarget(path, href) {
  const [url, anchor = ""] = href.split("#", 2);
  const name = decodeURIComponent(url.split("?")[0]);
  const target = name ? posix.join(posix.dirname(path), name).replace(/\/$/, "") : path;
  if (name.startsWith("/") || /[\\:\0]|(^|\/)(?:\.git|\.\.)(\/|$)/i.test(target)) throw Error(path);
  return { target, anchor: decodeURIComponent(anchor) };
}

// Возвращаем целые строки паспорта. Последний символ может попасть на границу UTF-8.
export function prefix(root, file) {
  const path = safe(root,file);
  if (!stat(path)?.isFile()) throw Error("Недоступен паспорт");
  const fd = openSync(path,"r");
  try {
    const bytes = Buffer.alloc(4096);
    const length = readSync(fd,bytes,0,bytes.length,0);
    const whole = fstatSync(fd).size === length;
    const end = whole ? length : bytes.subarray(0,length).lastIndexOf(10)+1;
    const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,end));
    return {text,whole};
  } finally { closeSync(fd); }
}
