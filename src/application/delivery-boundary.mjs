import { spawnSync } from "node:child_process";
import { mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync } from "node:fs";
import { dirname,join,posix } from "node:path";
import { pathToFileURL,fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual as same } from "node:util";
import { comparisonDirectory, git, requireRoot, resolveCommit } from "../git/snapshot.mjs";
import { revision } from "../markdown/entities.mjs";
import { safe,stat } from "../config/roots.mjs";
import { checkArchiveLinks,preview,snapshot } from "../storage/delivery-migration.mjs";
import { legacyConfig } from "./delivery-map.mjs";
import { pointer as indexRow } from "./transition.js";
import { redirect } from "../storage/links.mjs";
import { catalog } from "../storage/catalog.js";

const releases=new Map([
  ["3c00266eb323d22b715be51392a628ca721ba03397818f845de8e4cec59cac6b","0.3.2"],
  ["5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e","0.2.1"]
]);
const sha=value=>typeof value==="string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value);
function requireMatch(ok,detail) {
  if (!ok) throw Error("Проверьте разрешение на переход — "+detail);
}
function put(root,path,body) {
  const name=safe(root,path);
  mkdirSync(dirname(name),{recursive:true});
  writeFileSync(name,body,{flag:"wx",mode:0o600});
}

// Известные tarball npm содержат только обычные файлы. Никаких install-скриптов,
// сетевых запросов, разрешения зависимостей из проекта или распаковки ссылок.
function previous(root,{oldPackage,oldPackageDigest}) {
  const info=stat(oldPackage);
  const version=releases.get(oldPackageDigest);
  requireMatch(version && info?.isFile() && info.size<8*1024*1024,"архив версии 0.2.1 или 0.3.2");
  const bytes=readFileSync(oldPackage);
  requireMatch(revision(bytes)===oldPackageDigest,"контрольная сумма пакета");
  const tar=gunzipSync(bytes,{maxOutputLength:32*1024*1024});
  for (let offset=0;offset<tar.length && tar[offset];) {
    const field=(i,n)=>tar.subarray(offset+i,offset+i+n).toString().split("\0")[0];
    const path=field(0,100),size=parseInt(field(124,12),8);
    requireMatch(path.startsWith("package/") && field(156,1)==="0" &&
      Number.isSafeInteger(size) && size>=0 && offset+512+size<=tar.length,"формат пакета");
    offset+=512;
    put(root,path,tar.subarray(offset,offset+size));
    offset+=Math.ceil(size/512)*512;
  }
  const base=join(root,"package");
  requireMatch(JSON.parse(readFileSync(join(base,"package.json"),"utf8")).version===version,"версия пакета");
  const modules=join(base,"node_modules");
  mkdirSync(modules);
  for (const name of ["mdast-util-from-markdown","yaml"]) {
    let dir=dirname(fileURLToPath(import.meta.resolve(name)));
    while (dir!==dirname(dir) && !stat(join(dir,"package.json"))) dir=dirname(dir);
    requireMatch(JSON.parse(readFileSync(join(dir,"package.json"),"utf8")).name===name,name);
    symlinkSync(dir,join(modules,name),"junction");
  }
  return pathToFileURL(join(base,"dist/index.js")).href;
}

function checkSnapshot(dir,api,tree) {
  mkdirSync(dir);
  for (const path of tree.tree.keys()) put(dir,path,tree.bytes(path));
  const result=spawnSync(process.execPath,["--input-type=module","-e",`
    const {createPlanStage}=await import(process.argv[1]);
    const api=createPlanStage({root:process.cwd()});
    const {errors,plans}=api.doctor();
    process.stdout.write(JSON.stringify({errors,ids:plans.map(p=>p.id)}));
  `,api],{cwd:dir,env:{PATH:process.env.PATH},encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024});
  if (result.error) throw result.error;
  if (result.status!==0) throw Error("Не удалось проверить снимок: "+result.stderr);
  return JSON.parse(result.stdout);
}

const meta=(snap,path)=>snap.tree.has(path) ?
  {mode:snap.tree.get(path).mode,sha256:revision(snap.bytes(path))} : null;
function compare(old,next,changes,companions) {
  const expected=new Map();
  for (const {path,before,after} of [...changes,...companions]) {
    requireMatch(!expected.has(path) && !same(before,after),path);
    expected.set(path,{before,after});
  }
  for (const path of new Set([...old.tree.keys(),...next.tree.keys(),...expected.keys()])) {
    if (!expected.has(path) && same(old.tree.get(path),next.tree.get(path))) continue;
    const before=meta(old,path),after=meta(next,path);
    requireMatch(same(expected.get(path),{before,after}),path);
  }
}

function archiveCheck(root,old,next,{archive,companions,base,head,project,mr}) {
  const {id,scope,path,status,revision:stamp,index,files,obligations}=archive;
  const {storage}=legacyConfig(root,old.source);
  const plans=catalog(storage,undefined,undefined,undefined,old.source);
  const candidates=plans.filter(e=>e.record.id===id);
  const p=candidates[0]?.record;
  requireMatch(candidates.length===1 && p.feature && p.scope===scope && p.path===path &&
    status===p.status && revision(p.text)===stamp && !next.tree.has(path),path);
  const dir=storage.owners.get(scope).assets+"/"+p.slug+"/";
  const member=file=>file===path || file.startsWith(path.slice(0,-3)+"/") || file.startsWith(dir);
  const members=[...old.tree.keys()].filter(member);
  requireMatch(files.length===members.length && members.every(file=>files.some(f=>f.from===file)),path);
  const changes=[];
  for (const {from,to,sha256} of files) {
    requireMatch(![...storage.owners.values()].some(o=>to.startsWith(o.dir+"/")) &&
      !old.tree.has(to) && !next.tree.has(from),to);
    const before=meta(old,from);
    requireMatch(before.sha256===sha256,from);
    changes.push({path:from,before,after:null},{path:to,before:null,after:before});
  }
  const pointer=next.source.read(index);
  checkArchiveLinks(root,next,{index,files,project,base,path});
  requireMatch(posix.basename(index)==="README.md" && pointer?.startsWith("<!-- planstage:archive -->") && pointer.includes(id),index);
  requireMatch(Array.isArray(obligations) && obligations.length &&
    obligations.every(s=>typeof s==="string" && s.trim() && pointer.includes(s)),"обязательства");
  requireMatch(!old.tree.has(index) && ![...storage.owners.values()].some(o=>index.startsWith(o.dir+"/")),index);
  const previousIndex=posix.join(posix.dirname(path),"README.md");
  for (const {path:name} of companions) {
    if (name===index) continue;
    const before=old.source.read(name);
    requireMatch(name.endsWith(".md") && before!=null && next.tree.has(name) &&
      old.tree.get(name).mode===next.tree.get(name).mode,name);
    let expected=before;
    if (name===previousIndex) {
      expected=indexRow(before,posix.basename(path)).remove;
      // Некоторые указатели состоят только из строки последнего плана.
      const state=posix.basename(posix.dirname(path));
      const heading=next.source.read(name);
      if (!expected && heading.trimEnd().toLowerCase()==="# "+state) expected=heading;
    }
    for (const {from,to} of files) expected=redirect(name,expected,from,to,storage);
    requireMatch(expected!==before && next.source.read(name)===expected,name);
  }
  compare(old,next,changes,companions);
  return {...archive,base,head,project,mr,indexDigest:revision(pointer)};
}

export function boundary(root,options) {
  const {base,head,project,mr,approval:a,trusted={}}=options;
  requireRoot(root);
  requireMatch(a && a.project===project && typeof project==="string" && project.trim() &&
    a.mr===mr && Number.isSafeInteger(mr) && mr>0 && a.base===base && a.head===head &&
    sha(base) && sha(head) && base!==head && resolveCommit(root,base)===base && resolveCommit(root,head)===head &&
    ["archive","forward","reverse"].includes(a.mode) && Array.isArray(a.companions),"проект, MR и SHA");
  git(root,["merge-base","--is-ancestor",base,head]);
  const old=snapshot(root,base),next=snapshot(root,head);
  const reverse=a.mode==="reverse",archive=a.mode==="archive";
  const transitions=[];
  let archived;
  if (archive) archived=archiveCheck(root,old,next,a);
  else {
    const origin=reverse ? a.forward?.base : base;
    requireMatch(sha(origin) && (!reverse || sha(a.forward?.head) &&
      same(snapshot(root,a.forward.head).tree,old.tree) && same(snapshot(root,origin).tree,next.tree)),"снимок возврата");
    const {summary,dirs}=preview(root,origin,a.map,trusted);
    for (const {path} of a.companions)
      requireMatch(!dirs.some(dir=>path===dir || path.startsWith(dir+"/")),path);
    requireMatch(summary.report && a.report===summary.report,"журнал переноса");
    const changes=summary.changes.map(({path,before,after})=>{
      const mode=before===null ? "100644" : old.tree.get(path)?.mode;
      const previous=before===null ? null : {mode,sha256:before},converted={mode,sha256:after};
      return {path,before:reverse?converted:previous,after:reverse?previous:converted};
    });
    for (const archive of a.map.archives ?? []) {
      requireMatch(archive.project===project,archive.index);
      checkArchiveLinks(root,reverse?old:next,archive);
      const paths=[archive.index,...archive.files.map(f=>f.to)];
      for (const path of paths) requireMatch(same(meta(old,path),meta(next,path)),path);
    }
    compare(old,next,changes,a.companions);
    if (!reverse) for (const p of summary.plans) {
      if (!p.feature || ["completed","cancelled"].includes(p.status)) continue;
      transitions.push({id:p.id,scope:p.scope,path:p.path,revision:p.nextRevision,
        sourceRevision:p.revision,firstApproval:p.draft,history:p.history ?? {}});
    }
  }
  const tmp=comparisonDirectory();
  try {
    const prev=previous(tmp,options),current=new URL("../index.js",import.meta.url).href;
    const before=checkSnapshot(join(tmp,"base"),reverse?current:prev,old);
    const after=checkSnapshot(join(tmp,"head"),reverse || archive ? prev : current,next);
    const expected=before.ids.filter(id=>!archived || id!==archived.id);
    requireMatch(same(expected.sort(),after.ids.sort()),"состав каталога");
    const prior=before.errors.map(e=>JSON.stringify(e));
    for (const error of after.errors) {
      const i=prior.indexOf(JSON.stringify(error));
      requireMatch(i>=0,"новая диагностика "+error.code+" "+error.path);
      prior.splice(i,1);
    }
    return {project,mr,base,head,mode:a.mode,transitions,archived,diagnostics:after.errors};
  } finally { rmSync(tmp,{recursive:true,force:true}); }
}
