import {parseDocument} from "yaml";
import {join} from "node:path";
import {safe,stat} from "../config/roots.mjs";
import {read} from "../storage/transactions.mjs";
import {digest,failure} from "./hash.mjs";
import {cycles} from "./planning/common.mjs";
import {planKinds} from "./extensions.mjs";
import {validId} from "./document.mjs";

export const configPath=".planstage/core.yaml";
const ok={version:1,status:"READY",reasons:[]};
const ids=items=>Array.isArray(items)&&items.every(validId)&&new Set(items).size===items.length;
function matchesRegistration(registration,graph) {
  const pinned=new Map(registration.modules.map(mod=>[mod.id,mod]));
  return graph.modules.every(mod=>pinned.has(mod.id)&&digest(pinned.get(mod.id))===digest(mod));
}

function operationGraph(config,extensions,action,subject={}) {
  const providers=[...planKinds(action)];
  if(["shared","external"].includes(config.policy.coordination?.registry)) providers.push("registry");
  const source=extensions.provider("requirements")?.source;
  if(source && subject.plan?.requirements.some(d=>d.source===source)) providers.push("requirements");
  if(action==="status") providers.push("report","ui");
  if(action==="context") providers.push("agent");
  return extensions.authorityFor(action,{providers,required:config.policy.extensions?.required,...subject});
}

export function extensionScope(config,extensions,action,subject={}) {
  const graph=operationGraph(config,extensions,action,subject);
  if(!matchesRegistration(config.registration,graph)) return failure("EXTENSION_CHANGED","UNKNOWN");
  const active=graph.modules.filter(mod=>extensions.inspect(mod.id).enabled).map(mod=>mod.id);
  return {...ok,graph,active};
}

export function privateRecord(area,path,empty) {
  const raw=read(area,path);
  if(raw===null) return {raw,value:empty};
  const {checksum,value}=JSON.parse(raw);
  if(checksum!==digest(value)) throw Error("LOCAL_STATE_INVALID");
  return {raw,value};
}

export const seal=value=>JSON.stringify({value,checksum:digest(value)});
export const receiptPath=(plan,generation=plan.generation)=>".planstage/receipts/"+plan.id+"/"+generation+".json";

// Проверяем имена в рабочей копии. Общий каталог Git может быть на другом томе.
// lstat не переходит по ссылкам, а для чтения не нужен пробный файл.
export function caseSensitiveRoot(root) {
  for(const name of [".planstage","docs",".git"]) {
    const entry=stat(join(root,name));
    if(!entry) continue;
    const other=stat(join(root,name.toUpperCase()));
    return !other || entry.dev!==other.dev || entry.ino!==other.ino;
  }
}

const record=value=>value!==null && typeof value==="object" &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));

function invalidPermissions(row) {
  const facts=row.facts??row;
  return Object.hasOwn(facts,"permissions") && !record(facts.permissions);
}

export function observationFailure(row,code,{revision,stamp}) {
  if(!record(row)) return failure(code,"UNKNOWN");
  const blocked=row.status==="BLOCKED";
  if(row.facts!==undefined && !record(row.facts)) return failure(code,blocked?"BLOCKED":"UNKNOWN");
  if(invalidPermissions(row)) {
    const invalid=failure("PERMISSIONS_INVALID","UNKNOWN");
    if(!blocked) return invalid;
    const denied=failure(code);
    denied.reasons[0].status="BLOCKED";
    denied.reasons.push({...invalid.reasons[0],status:"UNKNOWN"});
    return denied;
  }
  if(row.status!==undefined && row.status!=="READY") return failure(code,blocked?"BLOCKED":"UNKNOWN");
  if(row.revision!==undefined && row.revision!==revision ||
    row.stamp!==undefined && (!record(row.stamp) || !stamp || digest(row.stamp)!==digest(stamp)))
    return failure("OBSERVATION_STALE","UNKNOWN");
}

// Ключи принадлежат конкретной области чтения. Порядок ответа не значим.
export async function observations(options,project,actor,revision,scopes) {
  const actorDigest=digest(actor);
  const requests=scopes.map(scope=>{
    const {plan,phase,action,unit,subject,operationId}=scope;
    const key=digest({project,actorDigest,revision,plan:plan.id,generation:plan.generation,phase,action,unit,subject,operationId});
    return {...scope,key};
  });
  try {
    const reply=await options.observeMany(structuredClone({project,actor,revision,requests}));
    if(reply?.revision!==revision || !record(reply.results)) return [];
    return requests.map(({key})=>{
      if(!Object.hasOwn(reply.results,key)) return;
      const row=reply.results[key];
      if(!record(row) || row.key!==undefined && row.key!==key ||
        Object.hasOwn(row,"status") && !["READY","BLOCKED","UNKNOWN"].includes(row.status) ||
        row.revision!==undefined && row.revision!==revision ||
        row.facts!==undefined && !record(row.facts)) return;
      const {key:responseKey,revision:responseRevision,...observation}=row;
      // Расширение координации объединяет только подтверждённые карты прав.
      if(row.status!=="BLOCKED" && invalidPermissions(row)) observation.status="UNKNOWN";
      return structuredClone(observation);
    });
  } catch {return [];}
}

export function singleObserver(options) {
  if(!options.observeMany || options.observe) return options;
  return {...options,observe:async scope=>{
    const project=scope.project??scope.plan.project;
    const [result]=await observations(options,project,scope.actor,scope.revision??digest(scope.plan),[scope]);
    return result;
  }};
}

// Форматы OpenSpec. Авторитетная привязка и хеши приходят из подтверждённого снимка.
import {realpathSync} from "node:fs";
import {sha256} from "./hash.mjs";
import {validateProjectConfig,validateSavedGraph,validateStageGraph,registerDeclarations} from "./settings.mjs";

function strictYaml(raw,path) {
  const doc=parseDocument(raw,{stringKeys:true,uniqueKeys:true});
  if(doc.errors.length||doc.warnings.length) throw Error(path+" "+(doc.errors[0]??doc.warnings[0]).message);
  return doc.toJS({maxAliasCount:0});
}
function configError(path,error){
  return failure(error.code??"CONFIG_INVALID",["EACCES","EIO","EPERM"].includes(error.code)?"UNKNOWN":"BLOCKED",
    path+" — "+error.message);
}

export function parseProjectConfig(root,raw,inputs=new Map(),client){
  const project=strictYaml(raw,configPath);
  validateProjectConfig(project);
  if(!project.declarations && client===undefined) return project;
  const checks=new Map(),edges=new Map();
  function add(kind,row,path) {
    if(!record(row)||!validId(row.id)) throw Error(path);
    const {id,...fields}=row;
    if(edges.has(id)) throw Object.assign(Error(path+" — "+id),{code:"DECLARATION_CONFLICT"});
    if(kind==="checks"){
      edges.set(id,[]);
      for(const file of fields.files??[]) safe(root,file);
      checks.set(id,{id,...fields});
    }else{
      if(Object.keys(fields).length!==1||!ids(fields.checks)||!fields.checks.length) throw Error(path);
      edges.set(id,fields.checks);
    }
  }
  for(const [kind,paths] of Object.entries(project.declarations??{})) for(const file of paths){
    const path=".planstage/"+file;
    if(!file.startsWith(kind+"/")||!/[.]ya?ml$/.test(file)) throw Error(path);
    const bytes=read(root,path);
    if(bytes===null) throw Error(path);
    inputs.set(path,bytes);
    const {version,...row}=strictYaml(bytes,path);
    if(version!==1) throw Error(path);
    add(kind,row,path);
  }
  // Определения клиента уже прочитаны доверенным приложением. Они
  // дополняют тот же граф, не могут заменять ID и менять пути проекта.
  if(client!==undefined) {
    if(!record(client)) throw Error("policy.declarations");
    for(const [kind,rows] of Object.entries(client)) {
      if(!["checks","rules"].includes(kind)||!Array.isArray(rows)) throw Error("policy.declarations."+kind);
      for(const row of rows) add(kind,row,"policy.declarations."+kind);
    }
  }
  if(cycles(edges).length) throw Object.assign(Error("declarations.rules"),{code:"DECLARATION_CYCLE"});
  for(const refs of edges.values()) for(const id of refs){
    if(!checks.has(id)) throw Object.assign(Error(id),{code:"DECLARATION_DEPENDENCY"});
    checks.get(id).required=true;
  }
  registerDeclarations(project,[...checks.values()]);
  return project;
}

export function readProjectConfig(root,expected,binding={root,store:root},client){
  try{
    if(!expected?.projectHash||!expected.project||!expected.store) return failure("PROJECT_UNCONFIRMED","UNKNOWN",configPath);
    if(root!==realpathSync(root)||binding.root!==root||expected.root!==root||binding.store!==expected.store||
      binding.storeId!==expected.storeId||realpathSync(binding.store)!==binding.store)
      return failure("PROJECT_BINDING","BLOCKED",configPath);
    const raw=read(root,configPath);
    if(raw===null) return failure("PROJECT_MISSING","UNKNOWN",configPath);
    if(sha256(raw)!==expected.projectHash) return failure("PROJECT_CHANGED","BLOCKED",configPath);
    const inputs=new Map();
    const value=parseProjectConfig(root,raw,inputs,client);
    if(value.project!==expected.project) return failure("PROJECT_BINDING","BLOCKED",configPath);
    for(const [path,bytes] of inputs){
      if(!expected.files?.[path]) return failure("DECLARATION_UNCONFIRMED","UNKNOWN",path);
      if(sha256(bytes)!==expected.files[path]) return failure("DECLARATION_CHANGED","BLOCKED",path);
    }
    if(value.trustedPolicy&&value.trustedPolicy!==expected.trustedPolicy)
      return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN",configPath);
    for(const id of value.extensions?.required??[]) if(!Array.isArray(expected.extensions)||!expected.extensions.includes(id))
      return failure("EXTENSION_REQUIRED","UNKNOWN",id);
    return {status:"READY",value};
  }catch(error){ return configError(configPath,error); }
}

// Все границы записи и повторные чтения используют те же определения,
// что и просмотр. YAML не содержит полномочий или параметров клиента.
export function readBoundProject(options,binding=options.projectBinding) {
  return readProjectConfig(options.root,options.projectBinding,binding,options.policy?.declarations);
}

export function readStageGraph(binding,expected,client,{forRevision=false}={}){
  const path="openspec/changes/"+binding.id+"/stages.yaml";
  try{
    if(!expected?.graphHash||!expected.project||!expected.fingerprint) return failure("GRAPH_UNCONFIRMED","UNKNOWN",path);
    if(!validId(binding.id)||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(binding.id)||["root","store","storeId","id","fingerprint"].some(k=>binding[k]!==expected[k])||
      realpathSync(binding.store)!==binding.store||binding.changeDir!==join(binding.store,"openspec/changes",binding.id))
      return failure("GRAPH_BINDING","BLOCKED",path);
    const project=readProjectConfig(binding.root,expected,binding,client);
    if(project.status!=="READY") return project;
    const raw=read(binding.store,path);
    if(raw===null) return failure("GRAPH_MISSING","UNKNOWN",path);
    if(sha256(raw)!==expected.graphHash) return failure("GRAPH_CHANGED","BLOCKED",path);
    const value=strictYaml(raw,path);
    if(forRevision) validateSavedGraph(value);
    else validateStageGraph(value,binding.id);
    return {status:"READY",value};
  }catch(error){ return configError(path,error); }
}

// Единый отпечаток обязательных условий для доверенного StateClient и
// проверки локальных входов. Общие ID не зависят от пути рабочей копии.
/**
 * @param {import("./types.js").CoreOptions} options
 * @param {import("./types.js").ProjectConfig} project
 */
export function policyProof(options,project) {
  const {defaults,language,...policy}=project;
  // Учитываем не только ID, но и фактические версии доверенных
  // привязок и их зависимостей. Незадействованные модули сюда не входят.
  const authority=options.extensions?.authority(project.extensions?.required);
  return digest({policy,store:options.openSpec?.store?.id??"main",
    authority:authority?.modules.length?authority:undefined,
    definitions:options.projectBinding?.files,client:options.projectBinding?.trustedPolicy,
    constraints:options.policy?.constraints,declarations:options.policy?.declarations});
}
