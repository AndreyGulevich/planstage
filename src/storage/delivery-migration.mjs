import { dirname, posix } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { parseDocument } from "../markdown/parser.mjs";
import { contractProject } from "../validation/contracts.mjs";
import { linkTarget } from "./source.mjs";
import { revision } from "../markdown/entities.mjs";
import { git, requireRoot, resolveCommit } from "../git/snapshot.mjs";
import { safe, stat } from "../config/roots.mjs";
import { prepareMap, legacyConfig } from "../application/delivery-map.mjs";
import { transfer } from "./journal.js";
import { locked, read, temporaryPath } from "./transactions.mjs";

const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const max=128*1024*1024;
const hash=data=>revision(JSON.stringify(data));
const text=(root,args)=>decoder.decode(git(root,args));
const valid=id=>typeof id==="string" && /^[a-f0-9]{64}$/.test(id);

// Чтение снимка без checkout, фильтров Git и исполнения кода из проверяемой ветки.
export function snapshot(root,head) {
  const tree=new Map(),folders=new Map(),cache=new Map();
  let total=0;
  for (const row of text(root,["ls-tree","-rlz",head]).split("\0")) {
    if (!row) continue;
    const i=row.indexOf("\t"),path=row.slice(i+1);
    const [mode,type,oid,size]=row.slice(0,i).split(/\s+/);
    tree.set(path,{mode,type,oid,size:Number(size)});
    let file=path;
    while (file.includes("/")) {
      const parent=posix.dirname(file);
      if (!folders.has(parent)) folders.set(parent,new Set());
      folders.get(parent).add(posix.basename(file));
      file=parent;
    }
  }
  function bytes(path) {
    const file=tree.get(path);
    if (!file) return null;
    if (cache.has(path)) return cache.get(path);
    if (file.type!=="blob" || !/^100(?:644|755)$/.test(file.mode) ||
        file.size>16*1024*1024 || (total+=file.size)>max)
      throw Error("Проверьте тип или размер файла "+path);
    const data=git(root,["cat-file","blob",file.oid]);
    cache.set(path,data);
    return data;
  }
  const source={
    files:path=>{
      if (tree.has(path)) throw Error(path);
      return folders.has(path) ? [...folders.get(path)] : undefined;
    },
    read:path=>tree.has(path) ? decoder.decode(bytes(path)) : null,
    exists:path=>folders.has(path) || tree.get(path)?.type==="blob" && tree.get(path)?.mode!=="120000",
  };
  return {tree,bytes,source};
}

// Проверяем фактические ссылки Markdown, включая определения и изображения.
// У перенесённых побайтно документов ссылки относятся к исходному дереву.
export function checkArchiveLinks(root,snap,{index,files,project,base,path}) {
  const pointer=snap.source.read(index);
  const links=parseDocument(pointer,{includeUnlabeled:true}).urls;
  const destination=files.find(f=>f.from===path)?.to;
  const origin=contractProject(root);
  // Домен берём из доверенного project либо origin, а не из проверяемой ссылки.
  const expected=project.startsWith("https://") ? project :
    origin && new URL(origin).origin+"/"+project;
  const source=links.some(link=>{
    if (!URL.canParse(link)) return false;
    const url=new URL(link);
    if (url.protocol!=="https:" || url.username || url.password || url.search || url.hash) return false;
    return expected && (!origin || origin===expected) && link===expected+"/-/tree/"+base;
  });
  if (!source || !destination || !links.includes(posix.relative(posix.dirname(index),destination)))
    throw Error("Проверьте ссылки архива "+index);
  const removed=new Set(files.map(f=>f.from)), preserved=new Set(files.map(f=>f.to));
  for (const name of snap.tree.keys()) {
    if (!/\.md$/i.test(name) || preserved.has(name)) continue;
    const body=snap.source.read(name);
    const urls=parseDocument(body,{includeImages:true,includeUnlabeled:true}).urls;
    for (const url of urls) {
      if (!url || /^(?:[a-z][\w+.-]*:|\/|#)/i.test(url)) continue;
      let target;
      try { target=linkTarget(name,url).target; } catch { continue; }
      if (removed.has(target)) throw Error("Осталась ссылка на прежний путь архива в "+name);
    }
  }
}

function verifyArchives(root,head,archives,current,dirs) {
  if (!Array.isArray(archives)) throw Error("Проверьте карту архивов");
  const ids=new Set();
  for (const item of archives) {
    const {id,path,index,indexDigest,base,head:archived,files,obligations}=item;
    const fail=p=>{ throw Error("Проверьте архив "+p); };
    if (!id || !item.project || ids.has(id) || !Array.isArray(files) || !files.some(f=>f.from===path) ||
        ![base,archived].every(v=>typeof v==="string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(v))) fail(id);
    ids.add(id);
    git(root,["merge-base","--is-ancestor",base,archived]);
    git(root,["merge-base","--is-ancestor",archived,head]);
    const original=snapshot(root,base),moved=snapshot(root,archived);
    if (current.source.exists(path) || moved.source.exists(path)) fail(path);
    const pointer=current.source.read(index);
    if (!pointer?.includes("<!-- planstage:archive -->") || !pointer.includes(id) ||
        !pointer.includes("/-/tree/"+base+")") || !obligations?.length ||
        !obligations.every(note=>note && pointer.includes(note)) ||
        revision(pointer)!==indexDigest || pointer!==moved.source.read(index)) fail(index);
    checkArchiveLinks(root,current,item);
    dirs.push(index);
    for (const {from,to,sha256} of files) {
      if (!valid(sha256) || original.tree.get(from)?.mode!==current.tree.get(to)?.mode ||
          moved.tree.get(to)?.mode!==current.tree.get(to)?.mode ||
          [original.bytes(from),moved.bytes(to),current.bytes(to)].some(body=>!body || revision(body)!==sha256)) fail(to);
      dirs.push(to);
    }
  }
}

export function preview(root,head,map,trusted) {
  const current=snapshot(root,head);
  const {tree,bytes,source}=current;
  const {storage,files,old,portable}=legacyConfig(root,source);
  const dirs=[posix.dirname(files.config),storage.integrations,...storage.related];
  for (const {dir,template,assets} of storage.owners.values()) dirs.push(dir,template,assets);
  const indexes=portable ? [] : [...tree.keys()].filter(path=>/(?:^|\/)README\.md$/.test(path) &&
    source.read(path)?.startsWith("<!-- planstage:archive -->"));
  if (!portable && old.version===1 && map) {
    for (const index of indexes) if (!map.archives?.some(item=>item.index===index))
      throw Error("Нет записи архива в карте "+index);
    verifyArchives(root,head,map.archives ?? [],current,dirs);
  }
  const paths=[...tree.keys()].filter(p=>dirs.some(dir=>p===dir || p.startsWith(dir+"/")));
  const inventory=paths.map(path=>({path,mode:tree.get(path).mode,sha256:revision(bytes(path))}));
  const op=prepareMap(root,head,source,inventory,map,trusted);
  op.summary.archiveIndexes=indexes;
  if (op.files) {
    for (const {path,after} of op.files)
      if (after!==null && Buffer.byteLength(after)>16*1024*1024)
        throw Error("После переноса файл превысит 16 МиБ — "+path);
    const backup=JSON.stringify({head,map,trusted,files:op.files,previewDigest:op.summary.previewDigest});
    if (Buffer.byteLength(backup)>max/3) throw Error("Слишком большой объём переноса");
    op.summary.report=revision(backup);
    op.backup=backup;
  }
  return {...op,dirs};
}

function journalData(root,id) {
  return locked(root,(file)=>{
    const info=stat(file);
    if (info && (!info.isFile() || info.size>max)) throw Error("Проверьте журнал "+file);
    const saved=info && JSON.parse(readFileSync(file,"utf8"));
    if (saved && (!valid(id) || saved.params?.operation!=="migrate-delivery" || saved.params.report!==id))
      throw Error("Сначала завершите операцию по журналу "+file+" "+(saved.params?.report ?? ""));
    if (!id) return {};
    if (!valid(id)) throw Error("Проверьте идентификатор копии");
    const path=safe(dirname(file),"planflow-"+id+".json");
    const copy=stat(path);
    if (!copy?.isFile() || copy.size>max/3 || revision(readFileSync(path))!==id)
      throw Error("Проверьте резервную копию "+id);
    return {saved,backup:JSON.parse(readFileSync(path,"utf8")),path};
  });
}

function clean(root,head,allowed,dirs) {
  const invalid=new Set();
  for (const args of [
    ["diff","--cached","--name-only","--no-renames","-z",head],
    ["diff","--name-only","--no-renames","-z",head],
    ["ls-files","--others","--exclude-standard","-z"],
    ["ls-files","--others","--ignored","--exclude-standard","-z","--",...dirs.map(d=>":(literal)"+d)]
  ]) {
    for (const path of text(root,args).split("\0"))
      if (path && (args.includes("--cached") || !allowed.has(path))) invalid.add(path);
  }
  if (invalid.size) throw Error("Изменения вне переноса — "+[...invalid].join(", "));
}

export function migrate(directory,options={}) {
  if (!stat(directory)?.isDirectory()) throw Error("Нужен каталог проекта");
  const root=realpathSync(directory);
  requireRoot(root,true);
  const {restore,resume,inventory,apply,dryRun,previewDigest}=options;
  const id=restore ?? resume;
  if ([restore,resume,inventory,apply].filter(Boolean).length>1 || (id && options.map) ||
      (inventory && options.map) || (dryRun && (apply || resume)) || (apply && !options.map) ||
      (previewDigest!==undefined && (!apply && !restore || dryRun)) || (restore && !dryRun && !previewDigest))
    throw Error("Проверьте режим migrate-delivery");
  const {saved,backup,path}=journalData(root,id);
  if (resume && !saved) throw Error("Нет прерванного переноса");
  const head=resolveCommit(root,"HEAD");
  if (backup && head!==backup.head) throw Error("Изменился HEAD, проверьте журнал");
  const map=backup?.map ?? options.map, trusted=options.trusted ?? backup?.trusted ?? {};
  const op=preview(root,head,map,trusted);
  const {summary,dirs}=op;
  if (id && summary.report!==id) throw Error("Не совпадают копия и повторный просмотр");
  const files=op.files ?? [];
  const changed=new Set(files.map(f=>f.path));
  const immutable=summary.inventory.filter(f=>!changed.has(f.path));
  const guard=token=>{
    if (head!==resolveCommit(root,"HEAD")) throw Error("Изменился HEAD, повторите просмотр");
    for (const f of files) {
      const info=stat(safe(root,f.path));
      if (info && (!info.isFile() || info.size>16*1024*1024)) throw Error("Проверьте тип и размер "+f.path);
    }
    const allowed=new Set(changed);
    if (token) files.forEach((f,i)=>allowed.add(temporaryPath(f.path,token,i)));
    if (path && revision(readFileSync(path))!==id) throw Error("Изменилась резервная копия");
    clean(root,head,allowed,dirs);
    for (const f of immutable) {
      const file=safe(root,f.path);
      const info=stat(file);
      if (!info?.isFile() || info.size>16*1024*1024 || revision(readFileSync(file))!==f.sha256)
        throw Error("Изменился файл "+f.path);
    }
  };
  guard(saved?.token);
  const state=files.map(f=>read(root,f.path));
  const completed=files.length && files.every((f,i)=>state[i]===f.after);
  if (!id && completed && !apply) return {...summary,changes:[],previewDigest:undefined};
  const reverse=Boolean(saved?.params.reverse ?? restore);
  const conflicts=files.filter((f,i)=>state[i]!==f[reverse?"after":"before"] &&
    (!saved || state[i]!==f[reverse?"before":"after"]));
  if (conflicts.length) throw Error("Сверьте файлы "+conflicts.map(f=>f.path).join(", "));
  if (!id && !apply) return summary;
  if (!op.files?.length) throw Error("Нет изменений для применения");
  const restoreDigest=hash([id,head,state.map(body=>body===null ? null : revision(body)),saved?.token,summary.previewDigest]);
  if (restore && dryRun) return {...summary,previewDigest:restoreDigest,changes:summary.changes.map(
    ({path,before,after})=>({path,before:after,after:before}))};
  if (!resume && (!valid(previewDigest) || previewDigest!==(restore ? restoreDigest : summary.previewDigest)))
    throw Error("Повторите просмотр переноса");
  const params={operation:"migrate-delivery",report:summary.report,reverse};
  const rollback=Boolean(saved && restore && !reverse || saved?.rollback);
  const plan={backup:summary.report,head};
  const build=()=>({plan,dirs:[],backup:op.backup,files:reverse ? files.map(
    ({path,before,after})=>({path,before:after,after:before})) : files});
  transfer(root,params,false,build,()=>guard(),{saved,guard,rollback});
  return {...summary,restored:reverse || rollback};
}
