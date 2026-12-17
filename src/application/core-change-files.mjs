import {snapshotEntries} from "../kernel/revisions.mjs";
import {mkdirSync,readFileSync,readdirSync,realpathSync} from "node:fs";
import {join,relative,sep} from "node:path";
import {safe,stat} from "../config/roots.mjs";
import {digest,sha256} from "../kernel/hash.mjs";
import {policyProof,readProjectConfig} from "../kernel/project.mjs";
import {replace} from "../storage/transactions.mjs";

export function requireChange(condition,code,message=code) {
  if(!condition) throw Object.assign(Error(message),{result:{status:"BLOCKED",reasons:[{code,message}]}});
}

export function changeFiles(dir) {
  const files=Object.create(null);
  function visit(base) {
    for(const entry of readdirSync(base,{withFileTypes:true})) {
      const file=join(base,entry.name);
      const path=relative(dir,file).split(sep).join("/");
      requireChange((entry.isFile()||entry.isDirectory()) && file===safe(dir,path),"CHANGE_PATH",path);
      if(entry.isDirectory()) visit(file);
      else files[path]=readFileSync(file);
    }
  }
  visit(dir);
  return files;
}

export function archivePath(options,{id,store}) {
  const now=options.now?.()??new Date();
  const date=[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
  const name=change=>/^\d{4}-\d{2}-\d{2}-/.test(change)?change:date+"-"+change;
  const path=change=>"openspec/changes/archive/"+name(change);
  requireChange(id!=="archive","CHANGE_NAME","Имя archive занято архивом.");
  if(stat(safe(store,path(id)))) {
    let n=2;
    while(stat(safe(store,path(id+"-"+n)))||stat(safe(store,"openspec/changes/"+id+"-"+n))) n++;
    requireChange(false,"ARCHIVE_TARGET_EXISTS",path(id)+" занят. Свободное имя "+id+"-"+n);
  }
  return path(id);
}

// Привязка пути к локальной копии проверяется отдельно. Относительное имя
// схемы проекта сопоставимо между клонами того же доверенного хранилища.
export function bindingProof(binding,schemaHash) {
  const {store,storeId,id,schema,preset,source,fingerprint,taskFormat}=binding;
  const selected=binding.presetInputs?.find(item=>item.name===preset);
  if(selected) return {version:"2.4.1",storeId,id,schema,preset,taskFormat,schemaHash,
    source:{origin:selected.origin,definition:selected.schemaHash===null?"builtin":"collection"}};
  const local=source.startsWith(join(store,"openspec/schemas")+sep);
  return {version:"2.4.1",storeId,id,schema,preset,taskFormat,schemaHash,
    source:local?relative(store,source).split(sep).join("/"):source,
    fingerprint:local?undefined:fingerprint};
}

export {policyProof};

// Проверяем повторно после последнего ожидания общего состояния. В частности,
// смена указателя store в репозитории не меняет ни одного байта в самом store.
export function bindingInputs({root,store,storeId,schema,preset,presetInputs=[]}) {
  const file=(base,path)=>{
    const target=safe(base,path);
    if(!stat(target)) return null;
    requireChange(stat(target).isFile(),"OPENSPEC_CHANGED",path);
    return sha256(readFileSync(target));
  };
  for(const entry of presetInputs) {
    const {source,name,schema,presetHash,schemaHash}=entry;
    requireChange(stat(source)?.isDirectory() && realpathSync(source)===source &&
      file(source,"presets/"+name+".yaml")===presetHash,"OPENSPEC_CHANGED",name);
    const schemas=safe(source,"schemas");
    const exact=stat(schemas)?.isDirectory() && readdirSync(schemas).includes(schema);
    const actual=exact?file(source,"schemas/"+schema+"/schema.yaml"):null;
    requireChange(actual===schemaHash,"OPENSPEC_CHANGED",name);
  }
  const config=base=>["config.yaml","config.yml"].map(path=>file(base,"openspec/"+path));
  const collections=presetInputs.map(({source,...portable})=>portable);
  return digest({config:config(store),collections,pointer:store!==root?config(root):null,
    store:storeId?file(store,".openspec-store/store.yaml"):null,
    schema:preset?null:file(store,"openspec/schemas/"+schema.replace(/\.ya?ml$/,"")+"/schema.yaml")});
}

export function fileDiff(before,after) {
  return Object.keys(after).sort().filter(path=>!before[path]||!after[path].equals(before[path]))
    .map(path=>({path,before:before[path]?.toString("utf8")??null,after:after[path].toString("utf8")}));
}

// Не сбрасывать каталог к исходному снимку. Каждая незавершённая запись
// допускает только исходные или уже подтверждённые байты конкретного файла.
export function verifyCurrent(options,binding,snapshot,phase) {
  const {before,after,choice}=snapshot;
  const {store,changeDir,id}=binding;
  const config=readProjectConfig(binding.root,options.projectBinding,binding);
  if(config.status!=="READY") throw Object.assign(Error(),{result:config});
  if(phase!=="after") requireChange(policyProof(options,config.value)===choice.policy,"POLICY_CHANGED");
  requireChange(bindingInputs(binding)===choice.controls,"OPENSPEC_CHANGED");
  requireChange(realpathSync(binding.source)===binding.source && sha256(readFileSync(binding.source))===choice.proof.schemaHash,
    "OPENSPEC_CHANGED");
  requireChange(safe(store,"openspec/changes/"+id)===changeDir,"CHANGE_PATH");
  const present=stat(changeDir);
  const create=["create","propose"].includes(choice.input.action);
  requireChange((!present && create && phase!=="after") ||
    (present?.isDirectory() && (!create || phase!=="before")),"CHANGE_DIRECTORY");
  const current=present?changeFiles(changeDir):{};
  for(const path of new Set([...Object.keys(current),...Object.keys(after),...Object.keys(before)])) {
    const actual=current[path]?.toString("base64");
    requireChange((phase!=="before" && actual===after[path]) || (phase!=="after" && actual===before[path]),
      "CHANGE_CHANGED",path);
  }
  return current;
}

export function writeChange(options,binding,snapshot,lock) {
  const {before,after,choice}=snapshot;
  const {id,store,changeDir}=binding;
  const check=()=>{
    lock.check();
    // После регистрации дата не является резервом. Для повтора нужен
    // свободный путь на момент записи, включая смену местных суток.
    archivePath(options,binding);
    requireChange(safe(store,"openspec/changes/"+id)===changeDir,"CHANGE_PATH");
  };
  check();
  const current=verifyCurrent(options,binding,snapshot,"partial");
  if(!stat(changeDir)) {
    mkdirSync(safe(store,"openspec/changes"),{recursive:true});
    mkdirSync(changeDir);
  }
  const paths=Object.keys(after).filter(path=>before[path]!==after[path]);
  for(const path of paths) {
    if(current[path]?.toString("base64")===after[path]) continue;
    check();
    requireChange(choice.writes.includes(path),"CHANGE_PATH",path);
    replace(store,"openspec/changes/"+id+"/"+path,before[path]??null,after[path],check,undefined,undefined,true);
  }
  check();
  verifyCurrent(options,binding,snapshot,"after");
}

export function changeIntent(proof,graph,files,tasks) {
  const materials={...files};
  const rows=new Map();
  for(const {sourcePath,line} of tasks) {
    if(!rows.has(sourcePath)) rows.set(sourcePath,files[sourcePath].toString("utf8").split("\n"));
    const lines=rows.get(sourcePath);
    lines[line-1]=lines[line-1].replace(/^(\s*[-+*]\s+\[)[xX]\]/,"$1 ]");
  }
  for(const [path,lines] of rows) materials[path]=Buffer.from(lines.join("\n"));
  return digest({proof,graph,materials:snapshotEntries({before:{},after:materials}).after});
}
