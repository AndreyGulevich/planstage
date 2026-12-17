import {lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join, resolve, relative, sep} from "node:path";
import {fileURLToPath} from "node:url";
import {parse,stringify} from "yaml";
import {digest,sha256} from "../kernel/hash.mjs";
import {track,trackingArtifact} from "../kernel/planning/tracking.mjs";
import {runOpenSpec} from "./core-openspec.mjs";

const failure=(status,code,message)=>({status,reasons:[{code,message}]});
class BindingError extends Error {
  constructor(code,message,status="BLOCKED") {
    super(message);
    this.result=failure(status,code,message);
  }
}
function check(ok,message,code="OPENSPEC_BINDING") {
  if(!ok) throw new BindingError(code,message);
}
const name=s=>typeof s==="string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
const schemaName=s=>typeof s==="string" && s.trim() && s!=="." && !/^-|[\\/:\x00-\x1f\x7f]/.test(s) && s!=="..";

// Исходная ссылка должна быть допустима для OpenSpec 2.4.1 ещё до замены локальной копией.
function validRepo(repo) {
  if(typeof repo!=="string" || /^-|[\s\\\x00-\x1f\x7f]/.test(repo)) return false;
  const url=/^([a-z]+):\/\/([^/?#]*)/i.exec(repo);
  if(!url) {
    const scp=/^(?:[\w.-]+@)?([\w.-]{2,}):(?!:|\/\/)(.+)$/.exec(repo);
    return scp && !scp[1].startsWith("-") && !/^[^/]*@/.test(scp[2]);
  }
  const [,scheme,authority]=url;
  const at=authority.lastIndexOf("@");
  const host=authority.slice(at+1);
  if(!host || host.startsWith("-")) return false;
  if(scheme==="https") return at===-1;
  return scheme==="ssh" && (at===-1 || !/^-|:/.test(authority.slice(0,at)));
}

function validPointer(pointer,store) {
  const declaration=typeof pointer==="string"?{id:pointer}:pointer;
  return declaration?.id===store.id && Object.keys(declaration).every(k=>["id","checkout"].includes(k)) &&
    (declaration.checkout===undefined || ["shared","dedicated"].includes(declaration.checkout)) &&
    (declaration.checkout??"shared")===(store.checkout??"shared");
}

async function exists(path) {
  try { await lstat(path); return true; }
  catch(e) { if(e.code==="ENOENT") return false; throw e; }
}
async function directory(path) {
  const resolved=resolve(path);
  check(await realpath(path)===resolved && (await lstat(path)).isDirectory(),"Каталог не совпадает с доверенным путём.");
  return resolved;
}
async function yaml(path) {
  const data=parse(await readFile(path,"utf8"));
  check(data && typeof data==="object" && !Array.isArray(data),"Ожидался объект в "+path);
  return data;
}

// Копируем только обычные файлы. Ссылки и устройства не попадают в окружение CLI.
async function copyTree(from,to) {
  const info=await lstat(from);
  if(info.isDirectory()) {
    await mkdir(to,{recursive:true});
    for(const entry of await readdir(from)) await copyTree(join(from,entry),join(to,entry));
  } else {
    check(info.isFile(),"Недопустимый тип файла "+from);
    await writeFile(to,await readFile(from),{flag:"wx"});
  }
}
async function configAt(dir) {
  for(const file of ["config.yaml","config.yml"]) {
    const path=join(dir,file);
    if(await exists(path)) {
      check((await lstat(path)).isFile(),"Недопустимый файл конфигурации.");
      return {path,data:await yaml(path)};
    }
  }
  return {data:{}};
}

async function preparePresets(config,store,trust,temp) {
  const presets=new Map();
  if(config.data.presets===undefined) return presets;
  check(Array.isArray(config.data.presets),"Некорректный список пресетов.");
  const links=[];
  for(const link of config.data.presets) {
    check(link && Array.isArray(link.use) && link.use.length && link.use.every(name),"Некорректные имена пресетов.");
    const label=link.use.join(", ");
    const remote=link.repo!==undefined;
    const keys=remote?["repo","sha","use"]:["path","use"];
    check(Object.keys(link).every(key=>keys.includes(key)),"Некорректная привязка пресета "+label);
    if(remote) {
      check(validRepo(link.repo),"Недопустимый адрес коллекции "+label);
      check(typeof link.sha==="string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(link.sha),"Нужна точная версия "+label);
    }
    else check(typeof link.path==="string" && link.path.trim() && !/^~|^[A-Za-z]:(?![\\/])/.test(link.path),"Недопустимый путь "+label);
    const allowed=trust.collections?.find(c=>remote ? c.repo===link.repo && c.sha===link.sha :
      !c.repo && resolve(c.path)===resolve(store,"openspec",link.path.replace(/\\/g,"/")));
    check(allowed,"Не подтверждён источник пресета "+label,"OPENSPEC_SOURCE");
    let path=allowed.path;
    if(remote && !await exists(path) && trust.fetchCollection)
      path=await trust.fetchCollection({repo:link.repo,sha:link.sha});
    if(!path || !await exists(path))
      throw new BindingError("OPENSPEC_COLLECTION","Недоступна коллекция пресета "+label,"UNKNOWN");
    const source=await directory(path);
    // Реальный путь нужен для проверки файлов этой копии. В журнале
    // сравнивается источник, заданный конфигурацией, без пути кеша.
    const origin=remote?{repo:link.repo,sha:link.sha}:{path:link.path.replace(/\\/g,"/")};
    const target=join(temp,"collections",String(links.length));
    for(const part of ["presets","schemas"]) {
      if(await exists(join(source,part))) await copyTree(join(source,part),join(target,part));
    }
    for(const key of link.use) {
      const file=join(target,"presets",key+".yaml");
      check(!presets.has(key) && await exists(file),"Пресет повторяется или отсутствует "+key);
      const {schema}=await yaml(file);
      check(schemaName(schema),"Некорректная схема пресета "+key);
      const schemas=join(target,"schemas");
      const candidate=join(schemas,schema,"schema.yaml");
      const exact=await exists(schemas) && (await readdir(schemas)).includes(schema);
      const input={source,origin,name:key,schema,presetHash:sha256(await readFile(file)),
        schemaHash:exact && await exists(candidate)?sha256(await readFile(candidate)):null};
      presets.set(key,{schema,target,source,pin:remote?[link.repo,link.sha]:source,input});
    }
    // Исключаем ветвь скачивания даже при промахе собственного кеша OpenSpec.
    links.push({path:target,use:link.use});
  }
  await writeFile(config.path,stringify({...config.data,presets:links}));
  return presets;
}

export async function verifiedStore(options) {
  const trust=options.openSpec??{};
  const root=await directory(options.root);
  const store=trust.store?await directory(trust.store.path):root;
  const storeId=trust.store?.id;
  if(trust.store) {
    check(name(storeId),"Неверное имя хранилища.");
    const metadata=await directory(join(store,".openspec-store"));
    const file=join(metadata,"store.yaml");
    check((await lstat(file)).isFile(),"Не подтверждено хранилище.");
    check((await yaml(file)).id===storeId,"Хранилище изменилось.");
    if(root!==store && await exists(join(root,"openspec"))) {
      const pointer=(await configAt(await directory(join(root,"openspec")))).data;
      if(pointer.store!==undefined) check(validPointer(pointer.store,trust.store) && pointer.presets===undefined,"Конфликт привязки хранилища.");
    }
  } else check(!await exists(join(root,".openspec-store")),"Не подтверждено хранилище.");
  await directory(join(store,"openspec"));
  return {root,store,storeId};
}

async function inspect(options,input,temp,consume,recoveryMetadata) {
  const trust=options.openSpec??{};
  const {id,schema,preset}=input;
  const create=["create","propose"].includes(input.action);
  check(name(id),"Недопустимое имя изменения.");
  check((schema===undefined || create && schemaName(schema)) && (preset===undefined || create && name(preset)) &&
    !(schema && preset),"Недопустимый выбор схемы или пресета.");
  const {root,store,storeId}=await verifiedStore(options);
  const copy=join(temp,"project"),home=join(temp,"home"),dir=join(copy,"openspec");
  await mkdir(home);
  if(storeId) {
    await mkdir(join(copy,".openspec-store"),{recursive:true});
    const file=join(copy,".openspec-store/store.yaml");
    await copyTree(join(store,".openspec-store/store.yaml"),file);
    check((await yaml(file)).id===storeId,"Хранилище изменилось.");
  }
  await copyTree(await directory(join(store,"openspec")),dir);
  const config=await configAt(dir);
  check(config.data.store===undefined,"Нужна явная привязка хранилища.");
  check(config.path || !storeId && (await exists(join(dir,"changes")) || await exists(join(dir,"specs"))),"Нет корня OpenSpec.");
  const change=join(dir,"changes",id);
  // Только в изолированной копии уже зарегистрированного создания.
  // Не запускаем new повторно: дата и выбор взяты из одобренных байтов.
  if(recoveryMetadata!==undefined) {
    check(!create && Buffer.isBuffer(recoveryMetadata),"Некорректный снимок создания.");
    if(!await exists(change)) await mkdir(change,{recursive:true});
    const names=await readdir(change);
    const path=join(change,".openspec.yaml");
    if(!names.length) await writeFile(path,recoveryMetadata,{flag:"wx"});
    else check(names.length===1 && names[0]===".openspec.yaml" && (await readFile(path)).equals(recoveryMetadata),
      "При восстановлении создания обнаружены другие файлы.");
  }
  check(create!==await exists(change),"Неверное состояние каталога изменения.");
  const presets=await preparePresets(config,store,trust,temp);
  const meta=join(change,".openspec.yaml");
  const metadata=await exists(meta)?await yaml(meta):{};
  const selected=create?(schema?undefined:preset??presets.keys().next().value):metadata.preset;
  const collection=presets.get(selected);
  check(selected===undefined || collection,"Неизвестный пресет.");
  const chosen=collection?.schema??schema??metadata.schema??config.data.schema??"spec-driven";
  check(schemaName(chosen),"Недопустимое имя схемы.");
  // OpenSpec сохраняет имя в status, но вне пресета ищет каталог без суффикса YAML.
  const folder=collection?chosen:chosen.replace(/\.ya?ml$/,"");
  check(schemaName(folder),"Недопустимый каталог схемы.");
  const relative=join("schemas",folder,"schema.yaml");
  const candidate=join(collection?.target??dir,relative);
  const builtin=join(dirname(dirname(fileURLToPath(import.meta.resolve("@fission-ai/openspec")))),relative);
  let source=builtin,file=builtin;
  const schemas=join(collection?.target??dir,"schemas");
  const exact=!collection || await exists(schemas) && (await readdir(schemas)).includes(chosen);
  if(exact && await exists(candidate)) {
    source=join(collection?.source??join(store,"openspec"),relative);
    file=candidate;
  } else if(!collection && trust.userSchemas) {
    const user=await directory(trust.userSchemas);
    const target=join(home,"openspec/schemas");
    await copyTree(user,target);
    if(await exists(join(target,folder,"schema.yaml"))) {
      source=join(user,folder,"schema.yaml");
      file=join(target,folder,"schema.yaml");
    }
  }
  check(await exists(file) && await realpath(file)===file,"Схема недоступна или подменена.");
  const definition=await yaml(file);
  check(Array.isArray(definition.artifacts) && definition.artifacts.length,"У схемы нет материалов.");
  const fingerprint=digest({version:"2.4.1",source,chosen,selected,pin:collection?.pin,sha256:sha256(await readFile(file))});
  // У штатной схемы проверяем источник. У необязательной — связь графа со списками этапов.
  const stageLists=folder==="planstage" && definition.apply?.tracks==="stages/*/tasks.md" &&
    definition.artifacts.some(a=>a.id==="stages" && a.generates==="stages.yaml") &&
    definition.artifacts.some(a=>a.id==="tasks" && a.generates===definition.apply.tracks && a.requires?.includes("stages"));
  const taskFormat=file===builtin && folder==="spec-driven"?"spec-driven":stageLists?"planstage":"custom";
  const binding={root,store,storeId,id,taskFormat,changeDir:join(store,"openspec/changes",id),schema:chosen,preset:selected,
    source,fingerprint,presetInputs:[...presets.values()].map(item=>item.input),artifacts:definition.artifacts,apply:definition.apply};
  if(trust.expected) check(["root","store","storeId","id","fingerprint"].every(k=>binding[k]===trust.expected[k]),
    "Изменились привязка или схема. Требуется пересмотр.","OPENSPEC_CHANGED");
  const flags=storeId?["--store",storeId,"--json"]:["--json"];
  const matches=response=>response.root?.path===copy && response.root.store_id===storeId;
  if(create) {
    const choice=schema?["--schema",schema]:preset?["--preset",preset]:[];
    const result=await runOpenSpec(copy,["new","change",id,...choice,...flags],id,home);
    if(result.status!=="READY") return result;
    const created=result.value.change;
    check(matches(result.value) && created.path===change && created.metadataPath===meta &&
      created.schema===chosen && created.preset===selected,"OpenSpec создал другое изменение.");
  }
  const reply=await runOpenSpec(copy,["status","--change",id,...flags],id,home);
  if(reply.status!=="READY") return reply;
  check(matches(reply.value) && reply.value.changeRoot===change && reply.value.schemaName===chosen &&
    reply.value.preset===selected &&
    digest(reply.value.applyRequires)===digest(binding.apply?.requires??binding.artifacts.map(a=>a.id)) &&
    binding.artifacts.length===reply.value.artifacts.length &&
    binding.artifacts.every(a=>reply.value.artifactPaths[a.id]?.outputPath===a.generates &&
      digest(reply.value.artifacts.find(row=>row.id===a.id)?.requires??null)===digest(a.requires??[])),
    "Схема или материалы OpenSpec не совпали с ожидаемыми.");
  return consume({binding,copy,change,home,flags,metadata,schemaFile:file,status:reply.value,schemaHash:sha256(await readFile(file))});
}

/**
 * @param {import("../kernel/types.js").CoreOptions} options
 * @param {import("../kernel/types.js").CoreRead | import("../kernel/types.js").CoreChange} input
 * @returns {Promise<import("../kernel/types.js").CoreOperationResult<import("../kernel/types.js").Binding>>}
 */
export async function resolveBinding(options,input) {
  return withVerifiedBinding(options,input,({binding})=>({status:"READY",value:binding}));
}

export async function withVerifiedBinding(options,input,consume,recoveryMetadata) {
  let temp;
  try {
    temp=await mkdtemp(join(await realpath(tmpdir()),"planstage-binding-"));
    return await inspect(options,input,temp,consume,recoveryMetadata);
  } catch(error) {
    if(error instanceof BindingError) return error.result;
    if(error.name==="YAMLParseError") return failure("BLOCKED","OPENSPEC_YAML","Некорректный YAML OpenSpec.");
    return failure("UNKNOWN","OPENSPEC_READ","Не удалось проверить материалы OpenSpec.");
  } finally {
    if(temp) await rm(temp,{recursive:true,force:true});
  }
}

// graphSha256 передаётся только после проверки существующего графа вызывающей стороной.
export async function readTracking(options,input,{draft=false,graphSha256}={}) {
  return withVerifiedBinding(options,input,context=>trackVerified(context,{draft,graphSha256}));
}

// Повторяем instructions apply после вставки ID в те же файлы изолированной копии.
export async function trackVerified({binding,copy,change,home,flags,status},{draft=false,graphSha256}={}) {
  const artifact=trackingArtifact(binding);
  if(artifact.status!=="READY") return artifact;
  const graph=join(change,"stages.yaml");
  if(await exists(graph)) {
    check(graphSha256 && (await lstat(graph)).isFile() && sha256(await readFile(graph))===graphSha256,
      "Путь stages.yaml занят непроверенным графом.","TASK_GRAPH");
  } else check(graphSha256===undefined,"Отсутствует ожидаемый stages.yaml.","TASK_GRAPH");
  const result=await runOpenSpec(copy,["instructions","apply","--change",binding.id,...flags],binding.id,home);
  if(result.status!=="READY") return result;
  const raw=result.value;
  check(raw.changeDir===change && raw.schemaName===binding.schema && raw.preset===binding.preset,
    "Привязка списка задач изменилась.");
  const files=[],locations=new Map();
  for(const file of status.artifactPaths[artifact.value.id].existingOutputPaths) {
    const path=relative(change,file).split(sep).join("/");
    check(file===join(change,path) && path && !path.split("/").includes("..") &&
      path!=="stages.yaml" && (await lstat(file)).isFile(),"Недопустимый файл задач "+path);
    const bytes=await readFile(file);
    const content=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
    files.push({path,sha256:sha256(bytes)});
    let group;
    const groups=content.split("\n").map(line=>{
      if(/^ {0,3}##(?:\s|$)/.test(line)) group=/^ {0,3}##[ \t]+(\d+)\.(?:\s|$)/.exec(line)?.[1];
      return group;
    });
    locations.set(file,{path,groups});
  }
  const tasks=raw.tasks.map(item=>{
    const location=locations.get(item?.sourcePath);
    check(location && item.line<=location.groups.length,"Пункт отсутствует в файлах изменения.");
    return {...item,sourcePath:location.path,group:location.groups[item.line-1]};
  });
  const reply={...raw,tasks};
  const tracked=track(binding,reply,files,{draft});
  if(tracked.status!=="READY") return tracked;
  return {status:"READY",value:{binding,files,reply,tasks:tracked.value}};
}
