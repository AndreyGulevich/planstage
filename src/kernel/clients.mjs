import {stat} from "../config/roots.mjs";
import {apply as install,bindDirectories,bundledSkill} from "../storage/setup.mjs";
import {read} from "../storage/transactions.mjs";
import {digest,sha256,failure} from "./hash.mjs";

const directories={
  codex:".agents/skills","codex-desktop":".agents/skills",claude:".claude/skills",
  cursor:".cursor/skills",copilot:".github/skills",gemini:".gemini/skills",
  opencode:".opencode/skills",universal:"skills"
};
const ready=()=>({version:1,status:"READY",reasons:[]});
export function list() {
  const clients=Object.entries(directories).map(([id,dir])=>({
    id,path:dir+"/planstage/SKILL.md",discovery:"UNKNOWN",execution:"UNKNOWN"
  }));
  return {...ready(),clients};
}
const migration={plan:["propose","continue"],planning:["planstage-planning"],implement:["next","context","begin","finish"],
  review:["review"],revise:["revise"],complete:["complete","receipt"],"verify-change":["checks","verify"]};

function exportSkill(directory,input,write) {
  const ids=input?.clients;
  const clients=Array.isArray(ids)?list().clients.filter(c=>ids.includes(c.id)):[];
  if(!clients.length||clients.length!==ids.length||
    Object.keys(input).some(k=>k!=="clients"&&k!=="digest"))
    return failure("CLIENT_SELECTION","BLOCKED","Укажите клиентов из списка без повторов.");
  if(write&&!input.digest) return failure("PREVIEW_REQUIRED");
  try {
    if(!stat(directory)?.isDirectory()) return failure("CLIENT_ROOT");
    const paths=[...new Set(clients.map(c=>c.path))];
    const parents=new Set();
    for(const path of paths) {
      const parts=path.split("/");
      for(let i=1;i<parts.length;i++) parents.add(parts.slice(0,i).join("/"));
    }
    const {root,dirs,bindings,check}=bindDirectories(directory,[...parents]);
    const text=bundledSkill("planstage");
    const inputs=new Map();
    const files=paths.map(path=>{
      const before=read(root,path);
      inputs.set(path,before);
      const action=before===null?"create":before===text?"unchanged":"conflict";
      return {path,action,before:before===null?null:sha256(before),after:sha256(text)};
    });
    if(files.some(file=>file.action==="conflict"))
      return {...failure("CLIENT_CONFLICT","BLOCKED","Сохраните отличающийся файл и сверьте его с пакетом."),clients,files};
    const mappings=Object.entries(migration).map(([from,actions])=>({from,actions,separate:from==="planning"}));
    const conflicts=[];
    for(const target of paths) for(const {from} of mappings) {
      const path=target.replace(/planstage\/SKILL.md$/,"planstage-"+from+"/SKILL.md");
      const prior=read(root,path);
      if(prior!==null && prior!==bundledSkill(from)) conflicts.push({path,action:"preserve",before:sha256(prior)});
    }
    const view=digest({bindings,clients,dirs,files,mappings,conflicts});
    if(write) {
      if(input.digest!==view) return failure("STALE_PREVIEW");
      const changes=files.filter(f=>f.action==="create").map(({path})=>({path,before:null,after:text}));
      install(root,dirs,changes,inputs,check);
    }
    return {...ready(),clients,dirs,files,mappings,conflicts,digest:view,applied:write};
  } catch {
    return failure("CLIENT_PATH","BLOCKED","Проверьте пути и доступ к файлам, затем повторите просмотр.");
  }
}

export const preview=(root,input)=>exportSkill(root,input,false);
export const apply=(root,input)=>exportSkill(root,input,true);

// Сеанс удостоверяет клиент приложения. Часы и поколение принадлежат
// источнику состояния, фоновый таймер между вызовами CLI не нужен.
/**
 * @param {import("./types.js").StateClient} state
 * @param {import("./types.js").LeaseIdentity} identity
 * @returns {import("./types.js").RegistryClient}
 */
export function createRegistryClient(state,identity) {
  const registry=state.registry(identity);
  return Object.freeze({...registry,
    async maintain(command,activity) {
      const current=await registry.read();
      if(current.status!=="READY") return current;
      const {entries,now}=current.value;
      const held=entries.find(e=>e.leaseId===command.leaseId&&e.leaseGeneration===command.leaseGeneration&&
        e.session===identity.session&&e.actor===identity.actor&&e.workspace===identity.workspace);
      if(!held) return failure("LEASE_REQUIRED");
      if(now<held.renewAt||!(activity?.working===true||activity?.checking===true))
        return {status:"READY",value:held};
      return registry.transition({...command,action:"renew"});
    }
  });
}

// Проверяется и удаление. Пустая строка и отсутствие поля не означают
// подтверждённое отсутствие файла.
export function publicationEffects({before,after}) {
  const left=new Map(before.map(e=>[e.path,e.sha256]));
  const right=new Map(after.map(e=>[e.path,e.sha256]));
  return [...new Set([...left.keys(),...right.keys()])].sort()
    .map(path=>({path,before:left.get(path)??null,after:right.get(path)??null}));
}

const gitHash=v=>typeof v==="string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
const text=v=>typeof v==="string" && v.trim().length>0;
export function publicationBinding(options,rule) {
  if(!options.state.shared) {
    if(options.projectBinding.branch || options.openSpec?.store?.checkout==="shared")
      return failure("STATE_UNAVAILABLE","UNKNOWN");
    return {status:"READY",value:{mode:"local"}};
  }
  const target=(rule.epicMerge==="none"?rule.stageTarget:rule.target)??options.projectBinding.branch;
  if(!text(target)) return failure("PUBLICATION_TARGET","UNKNOWN");
  return {status:"READY",value:{mode:"git",target}};
}

export function publicationRoute(options,rule) {
  const binding=publicationBinding(options,rule);
  if(binding.status!=="READY" || binding.value.mode==="local") return binding;
  const {target}=binding.value;
  const base=options.outcomeFacts?.targetHeads?.[target]??options.workFacts?.targetHeads?.[target];
  if(!gitHash(base)) return failure("PUBLICATION_TARGET","UNKNOWN");
  return {status:"READY",value:{mode:"git",target,base}};
}

/**
 * @param {import("./types.js").PublicationClient} client
 * @param {import("./types.js").Request} request
 * @param {import("./types.js").ArchiveBundle} bundle
 * @param {import("./types.js").PublicationRoute} route
 * @param {string} [prior]
 * @param {(reference:string)=>Promise<void>} [savePending]
 * @returns {Promise<import("./types.js").CoreOperationResult<import("./types.js").Publication>>}
 */
export async function observePublication(client,request,bundle,route,prior,savePending) {
  const unknown=()=>failure("PUBLICATION_UNKNOWN","UNKNOWN");
  const response=await client.observe(structuredClone(request),structuredClone(bundle));
  if(response?.status!=="READY") return response?.reasons?response:unknown();
  const {reference,integrated,origin,target,base,head,merge,effects,reviewed,complete,activeAbsent,diffVerified}=response.value;
  if(!text(reference)||!origin||!text(target)||!gitHash(base)) return unknown();
  if(prior && reference!==prior || digest(request)!==digest(origin) || target!==route.target || base!==route.base)
    return failure("PUBLICATION_MISMATCH");
  if(integrated!==true) {
    if(integrated===false && !prior) await savePending?.(reference);
    return failure("PUBLICATION_PENDING","UNKNOWN");
  }
  if(!gitHash(head)||!gitHash(merge)||complete!==true||activeAbsent!==true||
    !Array.isArray(effects)||digest(effects)!==digest(publicationEffects(bundle))) return unknown();
  if(bundle.cancellation && response.value.unchangedSpecs!==bundle.cancellation.specs)
    return response.value.unchangedSpecs?failure("PUBLICATION_CHANGED"):unknown();
  if(reviewed!==true||diffVerified!==true)
    return failure("PUBLICATION_REVIEW",reviewed===false||diffVerified===false?"BLOCKED":"UNKNOWN");
  return {status:"READY",value:structuredClone({reference,integrated,origin,target,base,head,merge,
    effects,reviewed,complete,activeAbsent,diffVerified,...(bundle.cancellation && {unchangedSpecs:response.value.unchangedSpecs})})};
}
