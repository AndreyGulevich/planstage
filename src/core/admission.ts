import type { Composition } from "./composition.js";
import type { Status } from "./delivery.js";
export interface Reservation {
  actor:string; plan:string; stage:string; files:string[];
}
export interface AdmissionInput extends Reservation {
  category:"human"|"agent";
  basis:{mode:string;maxParallel:number;actors:string | Extract<Composition["actors"],{count:string}>;stages:{id:string;status:string}[]};
  replace?:boolean; coordinated?:boolean;
}
export function normalizePaths(paths:string[]) {
  if (!Array.isArray(paths)) throw Error("stageFiles");
  return [...new Set(paths.map(raw => {
    const path = raw.replace(/^(\.\/)+/,"");
    if (path.split("/").some(part=>!part || /^(?:\.{1,2}|\.git)$|[\\:\x00-\x1f*?]|[. ]$/i.test(part)))
      throw Error("Недопустимый путь stageFiles");
    return path.normalize("NFC");
  }))].sort();
}

export function admit(input: AdmissionInput, snapshot:{state:{assignments:Reservation[]}}) {
  const {plan,stage,actor,category,basis,replace} = input;
  const peers = snapshot.state.assignments.filter(a=>!(replace && a.plan===plan && a.stage===stage));
  const own = peers.filter(a=>a.plan===plan);
  const remaining = Math.max(0,basis.maxParallel-own.length);
  const result = (status: Status,...reasons:string[])=>({status,reasons,remaining});
  if (typeof basis.actors==="object") {
    const {count,assignment,owners}=basis.actors;
    if (assignment==="coordinator" && !input.coordinated) return result("BLOCKED","COORDINATOR_REQUIRED");
    if (assignment==="planned" && owners?.[stage]!==actor) return result("BLOCKED","PLANNED_OWNER");
    if (count==="single" && own.some(a=>a.actor!==actor)) return result("BLOCKED","SINGLE_ACTOR");
  } else {
    if (!["human","agent"].includes(category)) return result("UNKNOWN","ACTOR_UNKNOWN");
    if (basis.actors!=="mixed" && category !== (basis.actors==="multi-agent"?"agent":basis.actors))
      return result("BLOCKED","ACTOR_CATEGORY");
    if (["human","agent"].includes(basis.actors) && own.some(a=>a.actor!==actor))
      return result("BLOCKED","SINGLE_ACTOR");
  }
  if (own.some(a=>a.stage===stage)) return result("BLOCKED","OCCUPIED");
  if (!remaining) return result("BLOCKED","LIMIT");
  if (basis.mode==="sequential" &&
      basis.stages.find(s=>!["Committed","Merged","Accepted","Group","Retired"].includes(s.status))?.id!==stage)
    return result("BLOCKED","ORDER");
  const files = normalizePaths(input.files);
  if (!files.length && (basis.mode==="parallel" || peers.length)) return result("UNKNOWN","STAGE_FILES");
  for (const peer of peers) {
    if (!peer.files.length) return result("UNKNOWN","PEER_FILES");
    if (normalizePaths(peer.files).some(p=>files.some(f=>f===p||p.startsWith(f+"/")||f.startsWith(p+"/"))))
      return result("BLOCKED","FILE_CONFLICT");
  }
  return result("READY");
}
