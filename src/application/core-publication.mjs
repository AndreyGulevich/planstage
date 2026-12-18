import {mkdirSync,readFileSync,renameSync} from "node:fs";
import {dirname} from "node:path";
import {safe,stat} from "../config/roots.mjs";
import {digest,sha256} from "../kernel/hash.mjs";
import {replace} from "../storage/transactions.mjs";
import {bindingInputs,changeFiles,fileIdentities,requireChange} from "./core-change-files.mjs";

const active=bundle=>"openspec/changes/"+bundle.id;
const files=(store,path)=>Object.fromEntries(Object.entries(changeFiles(safe(store,path)))
  .map(([name,data])=>[path+"/"+name,sha256(data)]));
const under=(list,path)=>Object.fromEntries(list.filter(e=>e.path.startsWith(path+"/")).map(e=>[e.path,e.sha256]));
const same=(left,right)=>digest(left)===digest(right);

export function localFiles(store,bundle) {
  const {archive,after}=bundle;
  requireChange(!stat(safe(store,active(bundle))) && stat(safe(store,archive))?.isDirectory() &&
    same(files(store,archive),under(after,archive)),"ARCHIVE_CHANGED");
  for(const path of new Set([...bundle.before,...after].map(e=>e.path))) {
    const file=safe(store,path);
    const expected=after.find(e=>e.path===path);
    requireChange(expected?stat(file)?.isFile() && sha256(readFileSync(file))===expected.sha256:!stat(file),
      "PUBLICATION_CHANGED",path);
  }
  return fileIdentities({changeDir:store},after.map(e=>e.path));
}

// Выполняется под защитой хранилища и локальной блокировкой. Не удаляем
// каталог рекурсивно, в том числе в случае появления чужих файлов.
export function publishLocal(binding,bundle,saved,lock,verify,written=new Set()) {
  const {store}=binding;
  const {archive,controls}=bundle;
  const source=active(bundle);
  const target=safe(store,archive);
  function check() {
    lock.check();
    verify();
    requireChange(!stat(safe(store,archive)) && bindingInputs(binding)===controls,"ARCHIVE_CHANGED");
  }
  check();
  mkdirSync(dirname(target),{recursive:true});
  for(const path of new Set([...Object.keys(saved.before),...Object.keys(saved.after)])) {
    if(!path.startsWith("openspec/specs/") || written.has(path)) continue;
    check();
    if(saved.after[path]) mkdirSync(dirname(safe(store,path)),{recursive:true});
    replace(store,path,saved.before[path]??null,saved.after[path]??null,check,undefined,undefined,true);
  }
  check();
  for(const path of new Set([...Object.keys(saved.before),...Object.keys(saved.after)])) {
    if(!path.startsWith("openspec/specs/")) continue;
    const file=safe(store,path);
    requireChange(saved.after[path]===undefined?!stat(file):
      stat(file)?.isFile() && readFileSync(file).toString("base64")===saved.after[path],"PUBLICATION_CHANGED");
  }
  requireChange(same(files(store,source),under(bundle.before,source)),"CHANGE_CHANGED");
  renameSync(safe(store,source),target);
  lock.check();
  return localFiles(store,bundle);
}

// rename сохраняет файловые объекты исходного каталога. Одного совпадения
// содержимого с копией недостаточно при потере записи о результате.
export function archiveIdentities(store,bundle,after=false) {
  const prefix=after?bundle.archive:active(bundle);
  const names=Object.keys(under(bundle.before,active(bundle))).map(path=>path.slice(active(bundle).length+1));
  return fileIdentities({changeDir:safe(store,prefix)},names,true);
}
