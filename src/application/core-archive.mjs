import {cpSync,readdirSync,readFileSync} from "node:fs";
import {basename,join} from "node:path";
import {safe,stat} from "../config/roots.mjs";
import {digest,failure,sha256} from "../kernel/hash.mjs";
import {bindTasks} from "../kernel/document.mjs";
import {localDisposition} from "../kernel/recovery.mjs";
import {snapshotEntries} from "../kernel/revisions.mjs";
import {checkArchived,specFile,verifySpecs} from "../kernel/planning/sync.mjs";
import {activeSnapshot} from "./core-actions.mjs";
import {archivePath,bindingInputs,changeFiles,requireChange,verifyCurrent} from "./core-change-files.mjs";
import {validateDeltas} from "./core-deltas.mjs";
import {runOpenSpec} from "./core-openspec.mjs";
import {bindingOptions,trackVerified,verifiedStore,withVerifiedBinding} from "./core-root.mjs";

const ok=value=>({status:"READY",value});
const same=(a,b)=>digest(a)===digest(b);
const unwrap=result=>{
  if(result.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
};

function archives(root) {
  const path=safe(root,"openspec/changes/archive");
  if(!stat(path)) return [];
  return readdirSync(path,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.name.startsWith(".")).map(e=>e.name).sort();
}

// Конфигурация копии может содержать пути временных коллекций. Контроль
// исходных конфигураций и пресетов выполняется отдельно через bindingInputs.
function configuration(root) {
  return ["openspec/config.yaml","openspec/config.yml",".openspec-store/store.yaml"].map(path=>{
    const file=safe(root,path);
    return stat(file)?sha256(readFileSync(file)):null;
  });
}
function tree(root) {
  return Object.fromEntries(Object.entries(changeFiles(safe(root,"openspec")))
    .filter(([path])=>!["config.yaml","config.yml"].includes(path))
    .map(([path,data])=>["openspec/"+path,data]));
}
const inputs=files=>digest(snapshotEntries({before:files,after:{}}).before);

function checkEffects(id,archive,deltas,source,result) {
  const before={},after={},added=[],deleted=[],modified=[];
  const prefix="openspec/changes/"+id+"/";
  const allowed=new Set(deltas.map(d=>specFile(d.area)));
  for(const path of Object.keys(source)) {
    if(path.startsWith(prefix)) {
      const target=archive+"/"+path.slice(prefix.length);
      requireChange(!source[target] && result[target] && source[path].equals(result[target]),
        "ARCHIVE_MATERIAL",target);
    }
  }
  for(const path of [...new Set([...Object.keys(source),...Object.keys(result)])].sort()) {
    const initial=source[path],final=result[path];
    if(!allowed.has(path)) {
      if(path.startsWith(prefix)) requireChange(!final,"ARCHIVE_ACTIVE",path);
      else if(path.startsWith(archive+"/"))
        requireChange(!initial && source[prefix+path.slice(archive.length+1)]?.equals(final),"ARCHIVE_MATERIAL",path);
      else {
        requireChange(initial && final && initial.equals(final),"ARCHIVE_UNEXPECTED",path);
        continue;
      }
    }
    if(initial) before[path]=initial;
    if(final) after[path]=final;
    if(!initial) added.push(path);
    else if(!final) deleted.push(path);
    else if(!initial.equals(final)) modified.push(path);
  }
  return {before,after,effects:{added,deleted,modified,...snapshotEntries({before,after})}};
}

function assertRoot(reply,{copy,binding}) {
  requireChange(reply.root?.path===copy && reply.root.store_id===binding.storeId,"ARCHIVE_ROOT");
}

async function validateArchives(context,ids) {
  const {copy,flags,home}=context;
  const response=await runOpenSpec(copy,["validate","--archived",...flags],undefined,home);
  const report=response.report??unwrap(response);
  assertRoot(report,context);
  if(!same(report.items.map(r=>r.id).sort(),ids) ||
      !report.items.every(r=>r.type==="change" && Array.isArray(r.issues) &&
        r.issues.every(i=>i.level==="ERROR" && typeof i.message==="string" && typeof i.path==="string") &&
        r.valid===(r.issues.length===0))) unwrap(failure("ARCHIVE_REPORT","UNKNOWN"));
  return report.items.map(({id,valid,issues})=>({id,valid,issues:issues.map(({message,path})=>({message,path}))}));
}

// Вызывается последней проверкой материалов в изолированной копии.
// При согласовании задачи ещё могут быть открыты. Их готовность и
// старые архивы проверяются отдельно перед переносом.
async function trialArchive(context,archive,deltas,forceSkip=false) {
  const {binding,copy,change,home,flags,metadata}=context;
  const {id}=binding;
  const source=tree(copy),existing=archives(copy),config=configuration(copy);
  const target=safe(copy,archive);
  requireChange(!stat(target),"ARCHIVE_TARGET_EXISTS",archive);
  const skipSpecs=forceSkip || metadata.skip_specs===true;
  const args=["archive",id,"--yes",...flags,...(skipSpecs?["--skip-specs"]:[])];
  const reply=unwrap(await runOpenSpec(copy,args,id,home));
  assertRoot(reply,context);
  const {archivedAs}=reply.archive;
  requireChange(reply.archive.change===id && archivedAs===basename(archive) && reply.archive.path===target,
    "ARCHIVE_CHANGED",archive);
  requireChange(!stat(change) && stat(target)?.isDirectory(),"ARCHIVE_ACTIVE");
  const result=tree(copy);
  const {before,after,effects}=checkEffects(id,archive,deltas,source,result);
  for(const area of new Set(deltas.map(d=>d.area))) {
    if(!after[specFile(area)]) continue;
    const valid=unwrap(await runOpenSpec(copy,["validate",area,"--type","spec","--strict",...flags],area,home));
    assertRoot(valid,context);
  }
  const specs=verifySpecs(id,deltas,before,after);
  requireChange(same(config,configuration(copy)) && same(archives(copy),[...existing,archivedAs].sort()),
    "ARCHIVE_UNEXPECTED");
  return {source,existing,target,archivedAs,before,after,effects,skipSpecs,specs};
}

export async function revisionSpecEffects(context,archive,deltas) {
  if(!deltas.length) return [];
  const {before,after,specs}=await trialArchive(context,archive,deltas);
  return specs.map(({area,status})=>{
    const path=specFile(area);
    return {area,status,path,before:before[path]?sha256(before[path]):null,after:after[path]?sha256(after[path]):null};
  });
}

// Перенос отменённого изменения использует тот же журнал, но не
// разрешает CLI изменить ни один файл действующих спецификаций.
export function specsDigest(store) {
  const dir=safe(store,"openspec/specs");
  return inputs(stat(dir)?changeFiles(dir):{});
}

async function archiveCopy(context,expected,options,closure,cancelled) {
  const {binding,change}=context;
  const {id,store}=binding;
  const purpose=cancelled?"archive":"complete";
  const {plan,choice,snapshot,events}=await activeSnapshot(options,{expected},context,undefined,purpose,closure);
  requireChange(!plan.stale.length,"TASK_CHANGED",plan.stale.join(", "));
  let cancellation;
  if(cancelled) {
    const event=events.findLast(e=>e.type==="cancel" || e.type==="supersede");
    requireChange(event?.reason && event.managed,"CANCELLATION_MISSING");
    cancellation={reason:event.reason,replacement:event.replacement,specs:specsDigest(store)};
    choice.archiveRequired??=false;
  }
  const facts=structuredClone(options.archiveFacts);
  const {moves,retirements}=structuredClone(options.revisionFacts??{});
  const proof={accepted:choice.deltas,moves,retirements};
  requireChange(cancelled || Array.isArray(choice.deltas),"DELTA_BASIS");
  const controls=bindingInputs(binding);
  const archive=archivePath(options,binding);
  const deltas=cancelled?[]:unwrap(await validateDeltas(context,{...plan,id},proof));
  const {source,existing,target,archivedAs,before,after,effects,skipSpecs,specs}=await trialArchive(context,archive,deltas,cancelled);
  const archived=await validateArchives(context,[...existing,archivedAs].sort());
  // instructions apply принимает только активное имя. После сверки эффектов
  // перечитываем именно байты архива под этим именем в изолированной копии.
  cpSync(target,change,{recursive:true,errorOnExist:true,force:false});
  const graph=before["openspec/changes/"+id+"/stages.yaml"];
  const tracking=unwrap(await trackVerified(context,{graphSha256:graph && sha256(graph),draft:!graph}));
  const tasks=graph?unwrap(bindTasks(tracking.tasks,plan)):tracking.tasks;
  requireChange(same(tasks,plan.tasks),"ARCHIVE_TASKS");
  const policy=unwrap(checkArchived(plan,choice,archived,archivedAs,facts,cancellation));
  const selected=await verifiedStore(options);
  requireChange(selected.root===binding.root && selected.store===store && selected.storeId===binding.storeId,"ARCHIVE_ROOT");
  const current=unwrap(await options.state.inspect(expected));
  requireChange(same(current.stamp,expected) && same(current.pending,closure?[closure]:[]),"STALE_REVISION");
  verifyCurrent(options,binding,snapshot,"before");
  requireChange(archivePath(options,binding)===archive,"ARCHIVE_CHANGED");
  requireChange(controls===bindingInputs(binding) && same(facts,options.archiveFacts) &&
    same({moves,retirements},{moves:options.revisionFacts?.moves,retirements:options.revisionFacts?.retirements}),
    "ARCHIVE_CHANGED");
  const fingerprint=inputs(source);
  requireChange(fingerprint===inputs(tree(store)) && same(existing,archives(store)),"ARCHIVE_CHANGED");
  const bundle={id,expected,archive,archivedAs,archives:existing,controls,inputs:fingerprint,
    ...effects,...policy,skipSpecs,tasks,deltas,specs,archived,...(cancelled && {cancellation})};
  return ok({bundle,before,after});
}

// Для публикации всегда вызывается заново. Байты временного просмотра
// недоступны клиенту и копия удаляется в finally сессии OpenSpec.
export function prepareArchive(binding,expected,options=bindingOptions(binding),closure,cancelled=false) {
  if(!options) return Promise.resolve(failure("PROJECT_UNCONFIRMED","UNKNOWN"));
  const request=structuredClone(expected);
  const trusted={...options,openSpec:{...options.openSpec,expected:structuredClone(binding)}};
  return withVerifiedBinding(trusted,{id:binding.id},async context=>{
    try {return await archiveCopy(context,request,options,closure,cancelled);}
    catch(error) {return error.result??failure("ARCHIVE_UNAVAILABLE","UNKNOWN");}
  });
}

/**
 * @param {import("../kernel/types.js").Binding} binding
 * @param {import("../kernel/types.js").Stamp} expected
 * @param {import("../kernel/types.js").CoreOptions} [options]
 * @returns {Promise<import("../kernel/types.js").CoreOperationResult<import("../kernel/types.js").ArchiveBundle>>}
 */
export async function previewArchive(binding,expected,options) {
  const result=await prepareArchive(binding,expected,options);
  return result.status==="READY"?ok(result.value.bundle):result;
}


// До регистрации и перед публикацией перепроверяем и файлы, которых
// в комплекте нет. Иначе просмотр может скрыть добавленный материал.
export function archiveSource(options,binding,bundle) {
  requireChange(archivePath(options,binding)===bundle.archive,"ARCHIVE_CHANGED");
  return savedArchiveSource(binding,bundle);
}

// Для отзыва проверяется исходный путь из журнала. После полуночи
// OpenSpec предложит другое имя, которое не относится к этой попытке.
export function savedArchiveSource(binding,bundle) {
  const {store}=binding;
  requireChange(!stat(safe(store,bundle.archive)) && bindingInputs(binding)===bundle.controls &&
    same(archives(store),bundle.archives),"ARCHIVE_CHANGED");
  const source=tree(store);
  requireChange(inputs(source)===bundle.inputs,"ARCHIVE_CHANGED");
  const before=Object.fromEntries(bundle.before.map(({path,sha256:hash})=>{
    requireChange(source[path] && sha256(source[path])===hash,"ARCHIVE_CHANGED",path);
    return [path,source[path].toString("base64")];
  }));
  for(const path of bundle.added) requireChange(!stat(safe(store,path)),"ARCHIVE_CHANGED",path);
  return before;
}

// Сбой возможен между заменами спецификаций. До записи остатка допускаем
// только префикс исходной последовательности. Проверяем и все остальные
// входы, подставляя прежние байты уже записанных правил только в памяти.
export function partialArchive(binding,bundle,saved) {
  const {store}=binding;
  requireChange(!stat(safe(store,bundle.archive)) && bindingInputs(binding)===bundle.controls &&
    same(archives(store),bundle.archives),"ARCHIVE_CHANGED");
  const source=tree(store);
  const paths=new Set([...Object.keys(saved.before),...Object.keys(saved.after)]);
  const actual=Object.fromEntries(Object.entries(source).filter(([path])=>paths.has(path)));
  if(unwrap(localDisposition(saved,actual))!=="partial") unwrap(failure("PUBLICATION_UNKNOWN","UNKNOWN"));
  const written=new Set();
  let pending=false;
  for(const path of paths) {
    if(!path.startsWith("openspec/specs/") || saved.before[path]===saved.after[path]) continue;
    if(actual[path]?.toString("base64")===saved.before[path]) {
      pending=true;
      continue;
    }
    requireChange(!pending,"PUBLICATION_CHANGED");
    written.add(path);
    if(saved.before[path]===undefined) delete source[path];
    else source[path]=Buffer.from(saved.before[path],"base64");
  }
  requireChange(written.size && inputs(source)===bundle.inputs,"PUBLICATION_CHANGED");
  return written;
}
