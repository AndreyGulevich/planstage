import {lstatSync,readFileSync,readdirSync,realpathSync} from "node:fs";
import {hostname} from "node:os";
import {join} from "node:path";
import {git,requireRoot} from "../git/snapshot.mjs";
import {safe,stat} from "../config/roots.mjs";
import {digest,sha256} from "../kernel/hash.mjs";
import {requireChange} from "./core-change-files.mjs";

const decoder=new TextDecoder("utf8",{fatal:true,ignoreBOM:true});
const privatePath=path=>/^\.planstage\/local-core(?:\.registered|\/|$)/.test(path);

export function workspaceOrigin(root,workspace) {
  const identity=path=>{
    const row=stat(path);
    return row?[row.dev,row.ino]:null;
  };
  return digest([root,workspace,identity(root),identity(join(root,".git"))]);
}

// Workspace удостоверяет клиент. Дополнительно отличаем пересоздание
// клона на том же месте. Один адрес или номера inode без workspace
// не дают права пропускать сверку результата другой рабочей копии.
export function finishOrigin({root,store},workspace) {
  if(!workspace) return null;
  const marker=join(root,".git");
  const paths=[root,marker];
  if(store!==root) paths.push(store);
  const files=[];
  for(const path of paths) {
    const row=lstatSync(path,{bigint:true,throwIfNoEntry:false});
    if(!row && path===marker) {
      files.push([path,null]);
      continue;
    }
    if(!row || row.isSymbolicLink() || !row.ino) return null;
    files.push([path,String(row.dev),String(row.ino),String(row.birthtimeNs)]);
  }
  return digest({workspace,host:hostname(),files});
}

// Храним отпечатки, а не содержимое файлов. Читаем индекс напрямую
// через plumbing Git, без git add, фильтров содержимого и обновления индекса.
export function workSnapshot(root,paths=[],pathsComplete=true) {
  return snapshot(root,paths,pathsComplete);
}

// Сверять полученный результат нужно и после переноса между клонами,
// когда путь уже попал в индекс или коммит. Не учитывать в результате
// служебные отметки, сеанс, ветку и стадию индекса.
export function resultFingerprint(root,paths,progress) {
  return snapshot(root,paths??[],Boolean(paths?.length),new Set(progress));
}

function snapshot(root,paths,pathsComplete,progress) {
  requireChange(root===realpathSync(root),"WORKSPACE_CHANGED");
  const index=[],working=[],untracked=[],deleted=[];
  const files=new Set(),tracked=new Set();
  const wholeTree=!pathsComplete || !paths.length;
  const includes=path=>!privatePath(path)&&(wholeTree||paths.some(p=>path===p||path.startsWith(p+"/")));
  let head=null,branch=null;
  const marker=stat(join(root,".git"));
  if(marker) {
    requireChange(!marker.isSymbolicLink(),"GIT_ROOT");
    requireRoot(root,true);
    const read=(...args)=>decoder.decode(git(root,["-c","core.fsmonitor=false",...args],{},{strict:true}));
    const ref=(...args)=>{
      try {return read(...args).trim();}
      catch(error) {if(error.status!==1) throw error;return null;}
    };
    branch=ref("symbolic-ref","-q","HEAD");
    head=ref("rev-parse","--verify","--quiet","HEAD^{commit}");
    requireChange(head||branch,"GIT_HEAD");
    for(const entry of read("ls-files","--stage","-z").split("\0")) {
      if(!entry) continue;
      const at=entry.indexOf("\t"),path=entry.slice(at+1);
      if(!includes(path)) continue;
      requireChange(at>0 && entry.slice(0,at).endsWith(" 0"),"INDEX_CONFLICT",
        "Разрешите конфликт в индексе и повторите сверку: "+path);
      index.push(entry);
      tracked.add(path);
      files.add(path);
    }
    for(const path of read("ls-files","--others","--exclude-standard","-z").split("\0"))
      if(path && includes(path)) files.add(path);
  }
  function visit(path) {
    if(privatePath(path) || path===".git") return;
    const target=safe(root,path),info=stat(target);
    if(info?.isDirectory()) for(const child of readdirSync(target)) visit(path+"/"+child);
    else if(info) files.add(path);
  }
  // Git не перечисляет игнорируемые файлы. Явно заявленные пути
  // обходим и при расширении проверки до всего дерева.
  const explicit=!marker && wholeTree?readdirSync(root):paths;
  for(const path of explicit) visit(path);
  for(const path of [...files].sort()) {
    const file=safe(root,path),info=stat(file);
    if(!info) deleted.push(path);
    else {
      requireChange(info.isFile(),"WORKSPACE_FILE",path);
      (tracked.has(path)?working:untracked).push([path,info.mode,sha256(readFileSync(file))]);
    }
  }
  if(progress) {
    const rows=[...working,...untracked].filter(([path])=>!progress.has(path))
      .map(([path,mode,hash])=>[path,mode&0o111,hash]).sort(([a],[b])=>a<b?-1:1);
    return digest(rows);
  }
  return {head,branch,index:digest(index),working:digest(working),untracked:digest(untracked),deleted:digest(deleted)};
}

// Неполная область включает всю копию. Ошибка чтения участвует в том же
// просмотре, что и успешный снимок, чтобы можно было освободить резерв.
export function inspectWorkspace(root,scope) {
  try {
    return {status:"READY",value:workSnapshot(root,scope.paths,scope.pathsComplete===true)};
  } catch(error) {
    return error.result??{status:"UNKNOWN",reasons:[{code:"WORKSPACE_UNAVAILABLE",
      message:"Восстановите доступ к рабочей копии и повторите сверку"}]};
  }
}
