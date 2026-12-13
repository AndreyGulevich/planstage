import { posix } from "node:path";
import { legacyConfig } from "../application/delivery-map.mjs";
import { pathParts } from "../config/roots.mjs";
import { folder, marker } from "../markdown/render.js";
import { catalog, planSlug, planStates } from "./catalog.js";
import { documentLinks } from "../validation/workspace.js";

const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const folded=path=>path.normalize("NFC").toUpperCase().normalize("NFC");

export function doctorInputs(root,snap) {
  const paths=new Map(), directories=new Set(), files=new Set(), presence=new Set();
  const states=new Set(), indexes=new Set(), memberDirs=new Set();
  let failure;

  // catalog превращает часть исключений источника в диагностику формата.
  // Ошибка проверки метаданных или чтения Git должна остановить операцию.
  function checked(access) {
    try { return access(); }
    catch (error) {
      failure ??= error;
      throw error;
    }
  }

  function remember(path,content=false) {
    const found=checked(()=>{
      if (process.platform==="win32" && path.split("/").some(part=>
        /[<>|"?*\x00-\x1f]/.test(part) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)/i.test(part)))
        throw Error("Недопустимый путь "+path);
      return snap.inspect(path);
    });
    for (let name=path; name!=="."; name=posix.dirname(name)) {
      paths.set(name,snap.tree.has(name) || snap.directories.has(name));
      if (snap.directories.has(name)) directories.add(name);
    }
    if (found.blockedBy) presence.add(found.blockedBy);
    if (found.entry?.type==="blob") (content ? files : presence).add(path);
    return found;
  }

  function read(path) {
    const {entry,blockedBy}=remember(path,true);
    if (blockedBy || entry?.type==="tree") throw Error("Нужен файл "+path);
    if (!entry) return null;
    const text=decoder.decode(checked(()=>snap.bytes(path)));
    if (text.startsWith(marker) && states.has(posix.dirname(path)) && planSlug(posix.basename(path))) {
      memberDirs.add(folder(path));
      memberDirs.add(folder(path)+"/stages");
    }
    return text;
  }

  const source={
    read,
    exists(path) {
      const {entry,blockedBy}=remember(path);
      if (blockedBy) throw Error("Нужен каталог "+blockedBy);
      return Boolean(entry);
    },
    files(path) {
      const {entry,blockedBy}=remember(path);
      if (blockedBy || entry?.type==="blob") throw Error("Нужен каталог "+path);
      const names=snap.source.files(path);
      // members проверяет даже неожиданные имена. В каталоге состояний
      // catalog сам выбирает планы и указатели, которые ему нужны.
      if (names && memberDirs.has(path)) for (const name of names) remember(path+"/"+name);
      return names;
    },
  };
  const {storage,files:profile}=legacyConfig(root,source,path=>remember(path));
  remember(posix.join(posix.dirname(profile.config),"manifest.json"),true);
  for (const {dir,template} of storage.owners.values()) {
    remember(template,true);
    for (const state of planStates) states.add(dir+"/"+state);
  }
  const plans=catalog(storage,undefined,undefined,[],source,indexes);
  if (failure) throw failure;
  for (const {record:{path}} of plans) indexes.add(posix.join(posix.dirname(path),"README.md"));

  function links(path,text) {
    documentLinks(path,text,(href,{target,anchor})=>{
      // Неверный синтаксис выдаст UNSAFE_PATH в doctor. Ошибки Git на
      // синтаксически допустимом пути передаются вызывающему коду.
      try { pathParts(target); } catch { return; }
      remember(target,Boolean(anchor && /\.md$/i.test(target)));
    });
  }
  for (const path of indexes) {
    let text;
    try { text=read(path); } catch (error) { if (failure) throw error; }
    if (text!=null) links(path,text);
  }
  for (const {record:{path,text}} of plans) {
    const original=read(path);
    if (original!==text) links(path,original);
    links(path,text);
  }

  const spellings=new Map();
  function unique(path) {
    const other=spellings.get(folded(path));
    if (other!==undefined && other!==path) throw Error("Неоднозначный путь "+path+" и "+other);
  }
  for (const path of paths.keys()) {
    unique(path);
    spellings.set(folded(path),path);
  }
  for (const path of snap.tree.keys()) unique(path);
  for (const path of snap.directories.keys()) unique(path);
  for (const path of files) presence.delete(path);
  const missing=[...paths].filter(([,exists])=>!exists).map(([path])=>path);
  return {directories,files,presence,missing};
}
