import { dirname, join, posix } from "node:path";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { parseDocument } from "../markdown/parser.mjs";
import { contractProject } from "../validation/contracts.mjs";
import { linkTarget } from "./source.mjs";
import { revision } from "../markdown/entities.mjs";
import { comparisonDirectory, git, requireRoot, resolveCommit, treeOid } from "../git/snapshot.mjs";
import { pathParts, safe, stat } from "../config/roots.mjs";
import { prepareMap, legacyConfig } from "../application/delivery-map.mjs";
import { transfer } from "./journal.js";
import { locked, read, temporaryPath } from "./transactions.mjs";

const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const max=128*1024*1024, maxFile=16*1024*1024;
const hash=data=>revision(JSON.stringify(data));
const text=(root,args)=>decoder.decode(git(root,args));
const valid=id=>typeof id==="string" && /^[a-f0-9]{64}$/.test(id);

// ls-tree нормализует режимы и выводит тип по режиму записи, даже если
// фактический объект другого типа. Проверяем записи дерева и заголовки blob.
function validateObjects(root,oid,directories,files,fail) {
  const trees=new Map([[oid,""]]), blobs=new Map();
  for (const [path,entry] of directories) if (!trees.has(entry.oid)) trees.set(entry.oid,path);
  for (const [path,entry] of files) if (!blobs.has(entry.oid)) blobs.set(entry.oid,path);
  const batch=(flag,objects)=>git(root,["cat-file",flag],{}, {input:[...objects.keys()].join("\n")+"\n"});
  if (blobs.size) {
    const rows=decoder.decode(batch("--batch-check",blobs)).split("\n");
    let i=0;
    for (const [id,path] of blobs)
      if (rows[i++]!==id+" blob "+files.get(path).size) throw fail("Проверьте тип объекта Git",path);
  }

  const raw=batch("--batch",trees);
  const oidSize=oid.length/2;
  let offset=0;
  for (const [id,path] of trees) {
    const line=raw.indexOf(10,offset);
    const [actual,type,size]=raw.toString("latin1",offset,line).split(" ");
    const end=line+1+Number(size);
    if (line<0 || actual!==id || type!=="tree" || !/^\d+$/.test(size) || raw[end]!==10)
      throw fail("Повреждено дерево Git",path || ".");
    offset=line+1;
    let previous;
    while (offset<end) {
      const sep=raw.indexOf(32,offset), zero=raw.indexOf(0,offset);
      if (sep<offset || zero<=sep || zero+1+oidSize>end) throw fail("Повреждено дерево Git",path || ".");
      const mode=raw.toString("latin1",offset,sep);
      const name=raw.subarray(sep+1,zero);
      const full=(path ? path+"/" : "")+decoder.decode(name);
      const key=mode==="40000" ? Buffer.concat([name,Buffer.from("/")]) : name;
      if (!/^(?:40000|100644|100755|120000)$/.test(mode) || !name.length || name.includes(47) ||
          previous && previous.compare(key)>=0)
        throw fail("Проверьте запись дерева Git",full);
      previous=key;
      offset=zero+1+oidSize;
    }
    offset=end+1;
  }
}

// Чтение снимка без checkout, фильтров Git и исполнения кода из проверяемой ветки.
export function snapshot(root,head,spill) {
  const tree=new Map(), directories=new Map(), folders=new Map(), cache=new Map();
  const oid=treeOid(root,head);
  let total=0, readFailure;
  for (const row of text(root,["ls-tree","-rtlz",oid]).split("\0")) {
    if (!row) continue;
    const i=row.indexOf("\t"),path=row.slice(i+1);
    const [mode,type,oid,size]=row.slice(0,i).split(/\s+/);
    const folder=mode==="040000" && type==="tree";
    if (i<0 || !path || tree.has(path) || directories.has(path) ||
        (!folder && (type!=="blob" || !/^(?:100644|100755|120000)$/.test(mode) ||
          !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)))))
      throw Error("Проверьте тип или размер объекта Git "+path+" ("+head+")");
    if (folder) {
      directories.set(path,{mode,type,oid});
      folders.set(path,[]);
    } else tree.set(path,{mode,type,oid,size:Number(size)});
    folders.get(posix.dirname(path))?.push(posix.basename(path));
  }
  const error=(message,path)=>Error(message+" "+path+" ("+head+")");
  validateObjects(root,oid,directories,tree,error);
  function inspect(path) {
    let name="";
    const parts=pathParts(path);
    for (const [i,part] of parts.entries()) {
      name+=i ? "/"+part : part;
      const file=tree.get(name);
      if (file?.mode==="120000") throw error("Символическая ссылка",name);
      if (file && i<parts.length-1) return {blockedBy:name};
    }
    return {entry:tree.get(path) ?? directories.get(path)};
  }
  function entry(path) {
    const {entry,blockedBy}=inspect(path);
    if (blockedBy) throw error("Нужен каталог",blockedBy);
    return entry;
  }
  function file(path) {
    if (entry(path)?.type!=="blob") throw error("Нужен обычный файл",path);
    return tree.get(path);
  }
  function absent(path) {
    if (inspect(path).entry) throw error("Путь архива должен отсутствовать",path);
  }
  function assertReads() {
    if (readFailure) throw readFailure;
  }
  function bytes(path) {
    assertReads();
    const info=entry(path);
    if (!info) return null;
    if (info.type!=="blob") throw error("Нужен обычный файл",path);
    if (cache.has(path)) return cache.get(path);
    try {
      if (spill?.has(path)) return readFileSync(spill.get(path));
      if (info.size>maxFile || total+info.size>max)
        throw error("Проверьте тип или размер файла",path);
      const data=git(root,["cat-file","blob",info.oid]);
      if (data.length!==info.size) throw error("Изменился размер объекта Git",path);
      if (spill) spill.set(path,data);
      else cache.set(path,data);
      total+=info.size;
      return data;
    } catch (error) {
      readFailure=error;
      throw error;
    }
  }
  const source={
    files:path=>{
      if (entry(path)?.type==="blob") throw error("Нужен каталог",path);
      return folders.get(path)?.slice();
    },
    read:path=>{
      const data=bytes(path);
      return data===null ? null : decoder.decode(data);
    },
    exists:path=>Boolean(entry(path)),
  };
  return {tree,directories,oid,bytes,source,inspect,entry,file,absent,assertReads,
    get retainedBytes() { return spill ? 0 : total; }};
}

// Только рабочие стороны хранят тела в памяти. Исторический путь получает
// закрытую копию после первого чтения; бюджет остаётся у снимка.
export function withSnapshots(root,active,use) {
  const snapshots=new Map();
  let dir, sequence=0;
  try {
    function get(sha) {
      if (!snapshots.has(sha)) {
        const paths=new Map();
        const spill=active.includes(sha) ? undefined : {
          has:path=>paths.has(path),
          get:path=>paths.get(path),
          set(path,data) {
            dir ??= comparisonDirectory();
            const file=join(dir,String(sequence++));
            writeFileSync(file,data,{flag:"wx",mode:0o600});
            paths.set(path,file);
          },
        };
        snapshots.set(sha,snapshot(root,sha,spill));
      }
      return snapshots.get(sha);
    }
    return use({get,alias:(sha,snap)=>snapshots.set(sha,snap)});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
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

function archiveInputs(root,head,archives,current,snapshots) {
  if (!Array.isArray(archives)) throw Error("Проверьте карту архивов");
  const ids=new Set();
  return archives.map(item=>{
    const {id,path,index,base,head:archived,files}=item;
    const fail=p=>{ throw Error("Проверьте архив "+p); };
    if (!id || !item.project || ids.has(id) || !Array.isArray(files) || !files.some(f=>f.from===path) ||
        ![base,archived].every(v=>typeof v==="string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(v))) fail(id);
    ids.add(id);
    git(root,["merge-base","--is-ancestor",base,archived]);
    git(root,["merge-base","--is-ancestor",archived,head]);
    const original=snapshots.get(base),moved=snapshots.get(archived);
    for (const {from,to} of files) {
      original.file(from);
      for (const snap of [moved,current]) {
        snap.absent(from);
        snap.file(to);
      }
    }
    moved.file(index);
    current.file(index);
    return {item,original,moved};
  });
}

function verifyArchives(root,archives,current,dirs) {
  for (const {item,original,moved} of archives) {
    const {id,index,indexDigest,base,files,obligations}=item;
    const fail=p=>{ throw Error("Проверьте архив "+p); };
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
          [[original,from],[moved,to],[current,to]].some(([snap,path])=>revision(snap.bytes(path))!==sha256)) fail(to);
      dirs.push(to);
    }
  }
}

export function preview(root,head,map,trusted,snapshots,gitRoots=false) {
  const current=snapshots.get(head);
  const checkRoot=gitRoots ? current.entry : undefined;
  const {tree,bytes,source}=current;
  const {storage,files,old,portable}=legacyConfig(root,source,checkRoot);
  const dirs=[posix.dirname(files.config),storage.integrations,...storage.related];
  for (const {dir,template,assets} of storage.owners.values()) dirs.push(dir,template,assets);
  for (const dir of dirs) current.entry(dir);
  const verifyPrior=!portable && old.version===1 && map;
  const archives=verifyPrior ? archiveInputs(root,head,map.archives ?? [],current,snapshots) : [];
  const indexes=portable ? [] : [...tree.keys()].filter(path=>/(?:^|\/)README\.md$/.test(path) &&
    source.read(path)?.startsWith("<!-- planstage:archive -->"));
  if (verifyPrior) {
    for (const index of indexes) if (!map.archives?.some(item=>item.index===index))
      throw Error("Нет записи архива в карте "+index);
    verifyArchives(root,archives,current,dirs);
  }
  const paths=[...tree.keys()].filter(p=>dirs.some(dir=>p===dir || p.startsWith(dir+"/")));
  const inventory=paths.map(path=>({path,mode:tree.get(path).mode,sha256:revision(bytes(path))}));
  let op;
  try { op=prepareMap(root,head,source,inventory,map,trusted,checkRoot); }
  finally { current.assertReads(); }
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
  const op=withSnapshots(root,[head],snapshots=>preview(root,head,map,trusted,snapshots));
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
