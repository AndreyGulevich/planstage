import {dirname,relative,sep} from "node:path";
import {safe} from "../config/roots.mjs";
import {withVerifiedBinding,trackVerified} from "./core-root.mjs";
import {runOpenSpec} from "./core-openspec.mjs";
import {bindingProof,changeFiles} from "./core-change-files.mjs";
import {policyProof,readProjectConfig} from "../kernel/project.mjs";
import {prepareMaterials} from "../kernel/planning/preparation.mjs";
import {same} from "../kernel/planning/common.mjs";
import {failure,sha256,digest} from "../kernel/hash.mjs";
import {parse} from "yaml";
import {validateStageGraph} from "../kernel/settings.mjs";

async function savedDraft(options,context,files) {
  const {binding,schemaHash}=context;
  const {state,projectBinding}=options;
  if(!state||!projectBinding) return failure("DRAFT_UNAVAILABLE","UNKNOWN");
  const project=readProjectConfig(options.root,projectBinding,binding);
  if(project.status!=="READY") return project;
  const policy=await state.project();
  if(policy.status!=="READY") return policy;
  if(policy.value.policyHash!==policyProof(options,project.value) ||
    project.value.coordination?.registry==="shared" && !state.shared) return failure("POLICY_CHANGED");
  const key={project:projectBinding.project,store:binding.storeId??"main",id:binding.id};
  const registration=await state.lookup(key);
  if(registration.status!=="READY") return registration;
  if(!registration.value.activeGeneration) return failure("DRAFT_REQUIRED");
  const draft=await state.inspect({...key,generation:registration.value.activeGeneration});
  if(draft.status!=="READY") return draft;
  const {events,status,pending,stamp}=draft.value;
  if(status!=="draft" || pending.length || policy.value.policyRevision!==stamp.policyRevision) return failure("STALE_DRAFT");
  const event=events.findLast(e=>e.type==="prepare"||e.graphHash);
  if(!event?.snapshot) return failure("DRAFT_SNAPSHOT","UNKNOWN");
  const snapshot=await state.snapshot(event.snapshot);
  if(snapshot.status!=="READY") return snapshot;
  const {choice,after}=snapshot.value;
  if(digest(choice.proof)!==digest(bindingProof(binding,schemaHash)) || after[".openspec.yaml"]!==files[".openspec.yaml"]?.toString("base64") ||
    after["stages.yaml"]!==files["stages.yaml"]?.toString("base64")) return failure("DRAFT_CHANGED");
  return {status:"READY",value:choice.effective.graph};
}

export async function readPreparation(options,id,plan) {
  return withVerifiedBinding(options,{id},async context=>{
    if(!plan) {
      const draft=await savedDraft(options,context,changeFiles(context.change));
      if(draft.status!=="READY") return draft;
      plan=draft.value;
    }
    return prepareVerified(context,plan,options.proofs);
  });
}

export async function prepareVerified(context,plan,proofs) {
  const {binding,copy,change,home,flags,status,metadata,schemaFile}=context;
  const {id}=binding;
  const files=changeFiles(change);
  const contents=new Map(),instructions=new Map();
  for(const [path,bytes] of Object.entries(files)) {
    if(path.endsWith(".md") || path==="stages.yaml") contents.set(path,new TextDecoder("utf8",{fatal:true}).decode(bytes));
    else if(path.startsWith("specs/")) contents.set(path,"");
  }
  if(files["stages.yaml"]) {
    try {
      const graph=parse(contents.get("stages.yaml"));
      validateStageGraph(graph);
      if(digest(graph)!==digest(plan)) return failure("GRAPH_MISMATCH");
    } catch {return failure("GRAPH_INVALID");}
  }
  for(const artifact of binding.artifacts) {
    try {
      safe(change,artifact.generates);
      safe(dirname(schemaFile),"templates/"+artifact.template);
    } catch {return failure("MATERIAL_PATH");}
    const reply=await runOpenSpec(copy,["instructions",artifact.id,"--change",id,...flags],id,home);
    if(reply.status!=="READY") return reply;
    const item=reply.value;
    if(item.changeDir!==change || item.schemaName!==binding.schema || item.preset!==binding.preset ||
       item.outputPath!==artifact.generates || !same(item.existingOutputPaths,status.artifactPaths[artifact.id].existingOutputPaths) ||
       !same(item.dependencies.map(d=>d.id),artifact.requires??[])) return failure("MATERIAL_CHANGED");
    const paths=item.existingOutputPaths.map(path=>relative(change,path).split(sep).join("/"));
    if(paths.some(path=>!files[path])) return failure("MATERIAL_PATH");
    for(const path of paths) if(!contents.has(path)) contents.set(path,new TextDecoder("utf8",{fatal:true}).decode(files[path]));
    instructions.set(artifact.id,{paths,template:item.template,instruction:item.instruction});
  }
  const tracking=await trackVerified(context,{draft:true,graphSha256:files["stages.yaml"]&&sha256(files["stages.yaml"])});
  if(tracking.status==="UNKNOWN") return tracking;
  const materials={contents,status,instructions,tracking,metadata,proofs};
  return prepareMaterials({...binding,materials},plan);
}

// Клиент сохраняет один предложенный материал через свой подтверждённый путь записи.
export async function continueMaterials(options,id,save) {
  const seen=new Set();
  for(;;) {
    const result=await readPreparation(options,id);
    if(result.status!=="READY" || !save) return result;
    const view=result.value;
    if(view.missing.length || !view.available.length) return result;
    const key=digest(view);
    if(seen.has(key)) return failure("MATERIAL_UNCHANGED");
    seen.add(key);
    const node=view.nodes.find(row=>row.id===view.available[0]);
    if(await save(node,view)===false) return readPreparation(options,id);
    options={...options,proofs:{...options.proofs,decisions:view.basis}};
  }
}
