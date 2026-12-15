import {digest,failure} from "./hash.mjs";
import {validId} from "./document.mjs";

export const kinds=Object.freeze(["schema","workflow","template","requirements","identity","coordination","registry",
  "delivery","evidence","analyzer","checks","review","acceptance","storage","integration","agent","report","ui"]);
export const events=Object.freeze(["beforeCreate","afterCreate","beforeReview","afterApproval","beforeStage","afterStage",
  "beforeVerification","afterDelivery","beforeAcceptance","afterAcceptance","beforeComplete","afterComplete","afterArchive"]);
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

export function createExtensions({modules=[],hooks=[],permissions={},disabled=[],required=[],journal=new Map()}={}) {
  const entries=new Map(),off=new Set(disabled);
  for(const mod of order(modules)) {
    if(!validId(mod.id)||!kinds.includes(mod.kind)||!mod.version||![1,"1","^1"].includes(mod.apiVersion)
      ||!Array.isArray(mod.capabilities)||typeof mod.invoke!=="function" || mod.id.startsWith("builtin."))
      throw Error("INVALID_EXTENSION");
    if((mod.permissions??[]).some(name=>!permissions[mod.id]?.includes(name))) throw Error("PERMISSION_DENIED");
    const {id,kind,version,apiVersion,capabilities,dependencies=[],permissions:grants=[]}=mod;
    const manifest=structuredClone({id,kind,version,apiVersion,capabilities,dependencies,permissions:grants});
    entries.set(id,{manifest,run:mod.invoke.bind(mod)});
  }
  const chain=order(hooks);
  for(const hook of chain) {
    if(!events.includes(hook.event)||!validId(hook.id)||!["suggest","manual","auto","required"].includes(hook.mode)
      || (hook.mode==="required"&&!["manual","auto"].includes(hook.executor))
      || (hook.dependencies??[]).some(dep=>hooks.find(h=>h.id===dep).event!==hook.event)) throw Error("INVALID_HOOK");
  }
  function enabled(id) {
    const mod=entries.get(id);
    return Boolean(mod && !off.has(id) && mod.manifest.dependencies.every(enabled));
  }
  function inspect(id) {
    const value=entries.get(id);
    if(!value) return failure("EXTENSION_MISSING","UNKNOWN");
    return {...ok(),...structuredClone(value.manifest),enabled:enabled(id),required:required.includes(id),
      affected:hooks.filter(h=>h.module===id).map(h=>h.id)};
  }
  function validate() {
    const missing=required.filter(id=>!enabled(id));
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
  function configure(id,enable,confirmation) {
    const current=inspect(id);
    if(current.status!=="READY") return current;
    const affected=[...entries.keys()].filter(k=>entries.get(k).manifest.dependencies.includes(id));
    const key=digest([current,enable,affected]);
    if(!confirmation) return {...current,affected,digest:key};
    if(key!==confirmation) return failure("STALE_PREVIEW");
    if(enable) off.delete(id);
    else off.add(id);
    return {...inspect(id),validation:validate()};
  }
  async function dispatch(event,context,preview=false) {
    if(!events.includes(event)) return failure("UNKNOWN_EVENT");
    const effects=[],completed=new Set();
    for(const hook of chain.filter(h=>h.event===event)) {
      const key=digest([context.project,context.operationId,event,context.subject,hook.id]);
      const row={id:hook.id,mode:hook.mode,event,operationId:key};
      const mode=hook.mode==="required"?hook.executor:hook.mode;
      const ready=(hook.dependencies??[]).every(dep=>completed.has(dep));
      if(!ready||mode==="suggest"||(mode==="manual"&&!context.confirmed?.includes(hook.id))) {
        effects.push({...row,status:"pending"});
        if(hook.mode==="required") return {...failure("HOOK_REQUIRED"),effects};
        continue;
      }
      if(!enabled(hook.module)) {
        effects.push({...row,status:"UNKNOWN"});
        if(hook.mode==="required") return {...failure("HOOK_UNAVAILABLE","UNKNOWN"),effects};
        continue;
      }
      if(preview) {effects.push(row); completed.add(hook.id);continue;}
      if(!context.operationId||!context.project) return failure("OPERATION_ID");
      const fingerprint=digest([context,hook,entries.get(hook.module).manifest.version]);
      const prior=await journal.get(key);
      if(prior && prior.fingerprint!==fingerprint) return failure("OPERATION_CONFLICT");
      if(!prior) {
        const pending={fingerprint,status:"UNKNOWN"};
        if(journal instanceof Map) {
          if(journal.has(key)) return failure("HOOK_PENDING","UNKNOWN");
          journal.set(key,pending);
        } else if(!await journal.reserve(key,pending)) return failure("HOOK_PENDING","UNKNOWN");
        const response=await invoke(hook.module,event,{...context,operationId:key});
        await journal.set(key,{fingerprint,status:response.status});
      }
      const {status}=await journal.get(key);
      effects.push({...row,status});
      if(status==="READY") completed.add(hook.id);
      else if(hook.mode==="required"||status==="UNKNOWN") return {...failure("HOOK_INCOMPLETE",status),effects};
    }
    return {...ok(),effects};
  }
  return {list:()=>[...entries.keys()].map(inspect),inspect,validate,invoke,dispatch,
    enable:(id,confirmation)=>configure(id,true,confirmation),disable:(id,confirmation)=>configure(id,false,confirmation)};
}
