import {capabilities as allowed,providerMethods} from "./extension-types.js";
import {digest,failure} from "./hash.mjs";
import {pathParts} from "../config/roots.mjs";
import {validId} from "./document.mjs";

export const kinds=Object.freeze(["schema","workflow","template","requirements","identity","coordination","registry",
  "delivery","evidence","analyzer","checks","review","acceptance","storage","integration","agent","report","ui"]);
export const events=Object.freeze(["beforeCreate","afterCreate","beforeReview","afterApproval","beforeStage","afterStage",
  "beforeVerification","afterDelivery","beforeAcceptance","afterAcceptance","beforeComplete","afterComplete","afterArchive"]);
// Переход доверия принимает только экземпляр реестра от интегратора.
// Декларация из проекта и сериализованный запрос этого признака не имеют.
const registries=new WeakSet();
export const registered=value=>registries.has(value);
const actionEvents={
  create:["beforeCreate","afterCreate"],propose:["beforeCreate","afterCreate"],"follow-up":["beforeCreate","afterCreate"],
  attach:["beforeCreate","afterCreate"],"prepare-graph":["beforeCreate","afterCreate"],
  activate:["beforeCreate"],begin:["beforeStage"],finish:["beforeStage","afterStage"],
  review:["beforeReview","afterApproval"],verify:["beforeVerification"],deliver:["afterDelivery"],
  accept:["beforeAcceptance","afterAcceptance"],complete:["beforeComplete","afterComplete","afterArchive"],archive:["afterArchive"]
};

// В Core v6 нет подтверждения выполнения старых обязательных эффектов.
// Приложение может вести журнал самостоятельно и передавать ограничения
// через bindings. Само наличие модуля не доказывает исход его вызова.
export function unconfirmedHook(extensions,action) {
  const events=actionEvents[action];
  if(events) return extensions.authority().hooks.find(h=>h.mode==="required" && events.includes(h.event));
}
export const planKinds=action=>["schema","workflow",...(["propose","revise"].includes(action)?["template"]:[]),
  "analyzer","checks","delivery","evidence","review","acceptance"];
const ok=()=>({version:1,status:"READY",reasons:[]});
function order(list) {
  const active=new Set(),sorted=new Map();
  function visit(id) {
    if(sorted.has(id)) return;
    if(active.has(id)) throw Error("PLUGIN_CYCLE");
    const item=list.find(row=>row.id===id);
    if(!item) throw Error("MISSING_DEPENDENCY");
    active.add(id);
    for(const dep of item.dependencies??[]) visit(dep);
    active.delete(id);
    sorted.set(id,item);
  }
  for(const id of list.map(row=>row.id).sort()) visit(id);
  if(sorted.size!==list.length) throw Error("PLUGIN_COLLISION");
  return [...sorted.values()];
}

function validRunner(runner) {
  if(!runner||Object.getPrototypeOf(runner)!==Object.prototype) return false;
  const text=value=>typeof value==="string"&&value.trim();
  return Object.entries(runner).every(([name,value])=>{
    switch(name) {
      case "environment": return true;
      case "files":
        try {return Array.isArray(value)&&value.every(path=>text(path)&&pathParts(path));}
        catch {return false;}
      case "resources": return Array.isArray(value)&&value.every(text);
      case "ttl": return Number.isSafeInteger(value)&&value>=0;
      case "fresh": case "revoked": return typeof value==="boolean";
      case "noFilesReason": return text(value);
      default: return false;
    }
  });
}

/** @param {import("./extension-types.js").ExtensionOptions} [options] */
export function createExtensions({modules=[],hooks=[],bindings=[],providers=[],permissions={},disabled=[],required=[],journal=new Map()}={}) {
  bindings=structuredClone(bindings);
  providers=structuredClone(providers);
  hooks=structuredClone(hooks);
  required=[...required];
  const entries=new Map(),off=new Set(disabled);
  for(const mod of order(modules)) {
    if(!validId(mod.id)||!kinds.includes(mod.kind)||typeof mod.version!=="string"||!mod.version.trim()||![1,"1","^1"].includes(mod.apiVersion)
      ||!Array.isArray(mod.capabilities)||typeof mod.invoke!=="function" || mod.id.startsWith("builtin."))
      throw Error("INVALID_EXTENSION");
    if((mod.permissions??[]).some(name=>!permissions[mod.id]?.includes(name))) throw Error("PERMISSION_DENIED");
    const {id,kind,version,apiVersion,capabilities,dependencies=[],permissions:grants=[]}=mod;
    const manifest=structuredClone({id,kind,version,apiVersion,capabilities,dependencies,permissions:grants,
      ...(mod.settings&&{settingsDigest:digest(mod.settings)})});
    entries.set(id,{manifest,run:mod.invoke.bind(mod)});
  }
  for(const {id,action,capability} of bindings) {
    const mod=entries.get(id)?.manifest;
    if(!validId(id)||!validId(action)||mod && (["apply","lookup","run","parse"].includes(capability) || !allowed[mod.kind].includes(capability) ||
        !mod.capabilities.includes(capability))) throw Error("INVALID_BINDING");
  }
  const byKind=new Map();
  const incomplete=new Set();
  for(const provider of providers) {
    const {id,kind,capability,source,write}=provider;
    const mod=entries.get(id)?.manifest;
    const methods=kind==="storage"?["snapshot","preview","apply","lookup"]:
      kind==="integration"?["preview","apply","lookup"]:kind==="registry"?["read","apply","lookup"]:[];
    if(!validId(id)||!kinds.includes(kind)||byKind.has(kind)||providerMethods[kind]!==capability||
       mod && (mod.kind!==kind||
       ![capability,...methods].every(method=>mod.capabilities.includes(method)))) throw Error("INVALID_PROVIDER");
    if(source!==undefined||write!==undefined) {
      if(kind!=="requirements"||!validId(source)||write!==undefined&&typeof write!=="boolean") throw Error("INVALID_PROVIDER");
      const required=write?["read","compare","preview","apply","lookup"]:["read","compare"];
      if(!required.every(method=>mod?.capabilities.includes(method))) incomplete.add(id);
    }
    if(provider.runners!==undefined) {
      const runners=provider.runners;
      if(kind!=="checks"||!runners||typeof runners!=="object"||Array.isArray(runners)||
         !Object.keys(runners).length||!Object.keys(runners).every(validId)||
         !Object.values(runners).every(validRunner)) throw Error("INVALID_PROVIDER");
      if(!["run","parse"].every(method=>mod?.capabilities.includes(method))) incomplete.add(id);
    }
    byKind.set(kind,{...provider,version:mod?.version});
  }
  const chain=order(hooks);
  for(const hook of chain) {
    if(!events.includes(hook.event)||!validId(hook.id)||!["suggest","manual","auto","required"].includes(hook.mode)
      || (hook.mode==="required"&&!["manual","auto"].includes(hook.executor))
      || (hook.dependencies??[]).some(dep=>hooks.find(h=>h.id===dep).event!==hook.event)) throw Error("INVALID_HOOK");
  }
  function enabled(id) {
    const mod=entries.get(id);
    return Boolean(mod && !incomplete.has(id) && !off.has(id) && mod.manifest.dependencies.every(enabled));
  }
  function inspect(id) {
    const value=entries.get(id);
    if(!value) return failure("EXTENSION_MISSING","UNKNOWN");
    return {...ok(),...structuredClone(value.manifest),enabled:enabled(id),required:required.includes(id),
      affected:[...hooks.filter(h=>h.module===id).map(h=>h.id),
        ...bindings.filter(b=>b.id===id).map(b=>b.action),...providers.filter(p=>p.id===id).map(p=>p.capability)]};
  }
  function validate() {
    const missing=[...new Set([...required,...providers.map(p=>p.id),...bindings.map(b=>b.id),...hooks.filter(h=>h.mode==="required").map(h=>h.module)])]
      .filter(id=>!enabled(id));
    return missing.length?{...failure("EXTENSION_REQUIRED","UNKNOWN"),missing}:ok();
  }
  async function invoke(id,capability,input) {
    const mod=entries.get(id);
    if(!enabled(id)) return failure("EXTENSION_UNAVAILABLE","UNKNOWN");
    if(!mod.manifest.capabilities.includes(capability)) return failure("UNSUPPORTED_CAPABILITY");
    try {
      const result=await mod.run(capability,structuredClone(input));
      if(!["READY","BLOCKED","UNKNOWN"].includes(result?.status)) return failure("EXTENSION_CONTRACT","UNKNOWN");
      return structuredClone(result);
    } catch {return failure("EXTENSION_ERROR","UNKNOWN");}
  }
  // Декларация проекта не назначает код. Только доверенная регистрация
  // связывает запрос с доступной для чтения предметной проверкой.
  async function evaluate(action,scope) {
    const results=[];
    for(const {id,capability} of bindings.filter(row=>row.action===action)) {
      const result=await invoke(id,capability,{...scope,action,invocation:"binding"});
      if(result.status!=="READY") return failure("EXTENSION_DECISION",result.status,id);
      results.push({id,capability,version:entries.get(id).manifest.version,digest:digest(result)});
    }
    return {...ok(),results};
  }
  function graph(roots,pinned) {
    const saved=pinned && new Map(pinned.map(mod=>[mod.id,mod]));
    const manifest=id=>saved?saved.get(id):entries.get(id)?.manifest;
    const ids=new Set(),dependencies=new Set();
    function include(id) {
      if(ids.has(id)) return;
      ids.add(id);
      for(const dependency of manifest(id)?.dependencies??[]) {
        dependencies.add(dependency);
        include(dependency);
      }
    }
    for(const id of roots) include(id);
    const modules=structuredClone([...ids].sort().map(id=>manifest(id)??{id}));
    return {modules,dependencies:[...dependencies].sort(),digest:digest(modules)};
  }
  function authority(extra=[]) {
    const roots=[...required,...extra,...hooks.map(h=>h.module),...bindings.map(b=>b.id),...providers.map(p=>p.id)];
    return structuredClone({hooks,bindings,required,...(providers.length&&{providers}),modules:graph(roots).modules});
  }
  function authorityFor(action,subject={}) {
    const kinds=subject.providers??[...planKinds(action),...({status:["ui","report"],context:["agent"],
      explore:["requirements"]}[action]??[])];
    const events=subject.events??(action==="verify"&&subject.mode==="plan"?[]:actionEvents[action]??[]);
    const roots=[...required,...(subject.required??[]),
      ...bindings.filter(b=>b.action===action).map(b=>b.id),
      ...hooks.filter(h=>events.includes(h.event)).map(h=>h.module),
      ...providers.filter(p=>["identity","coordination",...kinds].includes(p.kind)).map(p=>p.id)];
    return graph(roots,subject.pinned);
  }
  function affected(changed,policyRequired=[]) {
    const uses=id=>graph([id]).modules.some(row=>changed.includes(row.id));
    return [...new Set([...bindings.filter(b=>uses(b.id)).map(b=>b.action),
      ...hooks.filter(h=>uses(h.module)).map(h=>h.event),
      ...providers.filter(p=>uses(p.id)).map(p=>p.kind),...[...required,...policyRequired].filter(uses)])].sort();
  }
  function configure(id,enable,confirmation) {
    const current=inspect(id);
    if(current.status!=="READY") return current;
    const affected=[...current.affected];
    const depends=k=>entries.get(k).manifest.dependencies.some(dep=>dep===id||depends(dep));
    for(const k of entries.keys()) if(depends(k)) affected.push(k,...inspect(k).affected);
    if(enable && current.dependencies.some(dep=>!enabled(dep))) return failure("MISSING_DEPENDENCY","UNKNOWN");
    const key=digest([current,enable,affected]);
    if(!confirmation) return {...current,affected,scope:"instance",digest:key};
    if(key!==confirmation) return failure("STALE_PREVIEW");
    if(enable) off.delete(id);
    else off.add(id);
    return {...inspect(id),scope:"instance",validation:validate()};
  }
  async function dispatch(event,context,preview=false,progress=undefined) {
    if(!events.includes(event)) return failure("UNKNOWN_EVENT");
    const effects=[],completed=new Set();
    for(const hook of chain.filter(h=>h.event===event)) {
      const key=digest([context.project,context.operationId,event,context.subject,context.generation,hook.module,hook.id]);
      const row={id:hook.id,mode:hook.mode,event,operationId:key};
      const mode=hook.mode==="required"?hook.executor:hook.mode;
      const ready=(hook.dependencies??[]).every(dep=>completed.has(dep));
      if(!ready||mode==="suggest"||(mode==="manual"&&!context.confirmed?.includes(hook.id))) {
        effects.push({...row,status:"pending"});
        if(hook.mode==="required") return {...failure("HOOK_REQUIRED"),effects};
        continue;
      }
      const available=enabled(hook.module);
      // Отключение запрещает новый вызов. Сначала сверяем уже начатый шаг.
      const saved=!preview&&await progress?.begin(row,progress.resolve,available);
      if(saved) {
        if(!saved.recorded) return {...saved,effects};
        effects.push({...row,status:saved.recorded});
        if(saved.recorded==="READY") completed.add(hook.id);
        else if(hook.mode==="required") return {...failure("HOOK_INCOMPLETE",saved.recorded),effects};
        continue;
      }
      if(!available) {
        effects.push({...row,status:"UNKNOWN"});
        if(hook.mode==="required") return {...failure("HOOK_UNAVAILABLE","UNKNOWN"),effects};
        continue;
      }
      if(preview) {effects.push(row); completed.add(hook.id);continue;}
      if(!context.operationId||!context.project) return failure("OPERATION_ID");
      const fingerprint=digest([context,hook,graph([hook.module]).digest]);
      const prior=await journal.get(key);
      if(prior && prior.fingerprint!==fingerprint) return failure("OPERATION_CONFLICT");
      if(!prior) {
        const pending={fingerprint,status:"UNKNOWN"};
        if(journal instanceof Map) {
          if(journal.has(key)) return failure("HOOK_PENDING","UNKNOWN");
          journal.set(key,pending);
        } else if(!await journal.reserve(key,pending)) return failure("HOOK_PENDING","UNKNOWN");
        const response=await invoke(hook.module,event,{...context,operationId:key,invocation:"event"});
        const status=response.operationId===undefined||response.operationId===key?response.status:"UNKNOWN";
        await journal.set(key,{fingerprint,status});
      }
      const {status}=await journal.get(key);
      progress?.finish(row,status);
      effects.push({...row,status});
      if(status==="READY") completed.add(hook.id);
      else if(hook.mode==="required"||status==="UNKNOWN") return {...failure("HOOK_INCOMPLETE",status),effects};
    }
    return {...ok(),effects};
  }
  function signature(event) {
    return digest(chain.filter(h=>!event||h.event===event).map(h=>{
      const mod=entries.get(h.module)?.manifest;
      return [h,mod?.dependencies.length?graph([h.module]).modules:mod];
    }));
  }
  const registry=Object.freeze({signature,authority,authorityFor,affected,evaluate,provider:kind=>structuredClone(byKind.get(kind)),required:()=>[...required],list:()=>[...entries.keys()].map(inspect),inspect,validate,invoke,dispatch,
    enable:(id,confirmation)=>configure(id,true,confirmation),disable:(id,confirmation)=>configure(id,false,confirmation)});
  registries.add(registry);
  return registry;
}
