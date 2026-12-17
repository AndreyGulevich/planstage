import {randomUUID} from "node:crypto";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {parse,stringify} from "yaml";
import {safe,stat} from "../config/roots.mjs";
import {proposeBindings} from "../kernel/planning/authoring.mjs";
import {readProjectConfig,readStageGraph} from "../kernel/project.mjs";
import {resolveSettings} from "../kernel/settings.mjs";
import {coreEvent,snapshotEntries} from "../kernel/revisions.mjs";
import {trackVerified,withVerifiedBinding} from "./core-root.mjs";
import {changeIntent,archivePath,bindingInputs,bindingProof,changeFiles,policyProof,fileDiff,requireChange,verifyCurrent,writeChange} from "./core-change-files.mjs";

import { createPlanStageCore } from "./core.mjs";
import { installation } from "./installation.js";
import { digest, failure, sha256 } from "../kernel/hash.mjs";
import { canonicalPath } from "../kernel/layout.mjs";
import { bindTasks, validId } from "../kernel/document.mjs";
import { git, legacyWriteBlocked, lockedAsync } from "../storage/transactions.mjs";

// Обычная команда сохраняет черновик. Активация требует заполненных задач
// и отдельной проверки готовности по правилам проекта.
export async function createCoreDraft(options, input) {
  const { name, slug, issue, base, schema, type, operationId, digest, dryRun } = input;
  if (!validId(slug) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      ![name, issue, base, schema, type].every(value => value === undefined ||
        (value.trim() && !/[\r\n\0]/.test(value)))) throw Error("Проверьте параметры плана");
  // После переноса доступом управляет журнал Core. До него потеря старой
  // конфигурации при наличии привязки или манифеста не означает новый проект.
  if (!legacyWriteBlocked(options.root)) {
    const state = installation(options.root);
    if (state.kind === "uncertain") return failure(state.reason, "UNKNOWN");
  }
  const documents = { issue };
  if (base) {
    const sha = git(options.root, "rev-parse", "--verify", "--end-of-options", base + "^{commit}");
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha)) throw Error("Проверьте SHA базы");
    documents.base = base + " " + sha;
  }
  const api = createPlanStageCore(options);
  const request = { action: "propose", id: slug, title: name, goal: name, documents,
    ...(schema && { schema }), ...(type && { type }), ...(operationId && { operationId }) };
  let result;
  if (digest) {
    result = await api.apply({ ...request, digest });
  } else {
    result = await api.preview(request);
    if (!dryRun && result.status === "READY") {
      result = await api.apply({ ...request, operationId: result.operationId, digest: result.digest });
    } else if (!dryRun && operationId && result.reasons?.[0]?.code === "OPERATION_CONFLICT") {
      // Повтор после потери ответа. Только apply сверяет весь исходный запрос.
      const prior = await api.recover({ operationId });
      if (prior.status === "READY" && prior.action === "propose" && prior.digest)
        result = await api.apply({ ...request, digest: prior.digest });
      else if (prior.status === "UNKNOWN") return prior;
    }
  }
  if (result.reasons?.[0]?.code === "MIGRATION_REQUIRED")
    return failure("MIGRATION_REQUIRED", result.status, "Проверьте перенос проекта через planstage core migrate inspect --json.");
  if (!result.plan) return result;
  const path = result.plan.layout === "directory" ? "docs/plans/" + slug + "/plan.md" : canonicalPath(slug);
  const actor = result.plan.history.at(-1).actor;
  return { ...result, path, slug, actor, schemaVersion: result.plan.version, dryRun: Boolean(dryRun) };
}

const ok=value=>({status:"READY",value});
const same=(a,b)=>digest(a)===digest(b);
function unwrap(result) {
  if(result.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
}
async function attempt(run) {
  try {return await run();}
  catch(error) {return error.result??failure("CHANGE_UNAVAILABLE","UNKNOWN","Не удалось сверить изменение. Проверьте исход операции.");}
}

function changeKey(options,id) {
  requireChange(validId(id)&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)&&id!=="archive","CHANGE_NAME");
  requireChange(options.actor?.id?.trim(),"CHANGE_ACTOR");
  if(!options.state||!options.projectBinding) unwrap(failure("PROJECT_UNCONFIRMED","UNKNOWN"));
  return {project:options.projectBinding.project,store:options.openSpec?.store?.id??"main",id};
}

async function prepareGraph(context,before,graph,attach) {
  const {binding,change,status}=context;
  requireChange(graph.units.some(u=>u.kind==="stage"),"STAGE_REQUIRED");
  const artifact=binding.artifacts.find(a=>a.generates==="stages.yaml");
  if(!before["stages.yaml"] && artifact) {
    const node=status.artifacts.find(a=>a.id===artifact.id);
    requireChange(node?.status==="ready","STAGE_ORDER","Не готовы материалы для stages.yaml.");
  }
  const graphBytes=before["stages.yaml"]??Buffer.from(stringify(graph));
  const graphSha256=sha256(graphBytes);
  const allowEmpty=!attach && !!artifact;
  if(allowEmpty) requireChange(!graph.units.some(u=>binding.taskFormat==="planstage"&&u.kind==="stage"&&u.id==="root"),
    "STAGE_RESERVED");
  const tracked=unwrap(await trackVerified(context,{draft:allowEmpty,
    graphSha256:before["stages.yaml"]?graphSha256:undefined}));
  const proposed=tracked.tasks.length?unwrap(proposeBindings(graph,tracked.tasks,before)):{tasks:[],edits:{}};
  for(const [path,bytes] of Object.entries(proposed.edits)) writeFileSync(safe(change,path),bytes);
  if(!before["stages.yaml"]) writeFileSync(join(change,"stages.yaml"),graphBytes,{flag:"wx"});
  const checked=unwrap(await trackVerified(context,{draft:allowEmpty,graphSha256}));
  const tasks=checked.tasks.length?unwrap(bindTasks(checked.tasks,graph)):[];
  const comparable=items=>items.map(({sha256,...item})=>item);
  requireChange(same(comparable(tasks),comparable(proposed.tasks)),"TASK_CHANGED");
  return {tasks,after:{...before,...proposed.edits,"stages.yaml":graphBytes}};
}

function graphPatch(input) {
  requireChange(input.graph===undefined||input.graph&&typeof input.graph==="object"&&!Array.isArray(input.graph),"INVALID_GRAPH");
  const patch=structuredClone(input.graph??{});
  for(const name of ["type","settings","units","checks","requirements"]) if(Object.hasOwn(input,name)) {
    requireChange(!Object.hasOwn(patch,name),"DUPLICATE_GRAPH_FIELD",name);
    patch[name]=input[name];
  }
  return patch;
}

async function buildPreview(options,input,operationId) {
  const {state,projectBinding}=options;
  const {id,action}=input;
  const create=["create","propose"].includes(action),attach=action==="attach";
  const key=changeKey(options,id);
  requireChange(create||attach||action==="prepare-graph","CHANGE_ACTION");
  const registration=unwrap(await state.lookup(key));
  let saved,original;
  if(create||attach) {
    requireChange(registration.activeGeneration===null,"CHANGE_REGISTERED","Изменение зарегистрировано. Проверьте его состояние.");
  } else {
    requireChange(registration.activeGeneration!==null,"DRAFT_REQUIRED");
    const plan=unwrap(await state.inspect({...key,generation:registration.activeGeneration}));
    requireChange(plan.status==="draft"&&input.expected&&same(plan.stamp,input.expected)&&!plan.pending.length,"STALE_DRAFT");
    const start=plan.events.find(e=>e.type==="prepare");
    requireChange(start && !plan.events.some(e=>e.graphHash),"GRAPH_REGISTERED");
    original=unwrap(await state.snapshot(start.snapshot));
    saved=original.choice.effective.graph;
  }
  return withVerifiedBinding(options,input,context=>attempt(async()=>{
    const {binding,change,schemaHash}=context;
    const project=unwrap(readProjectConfig(options.root,projectBinding,binding));
    if(project.coordination?.registry==="shared" && !state.shared) unwrap(failure("STATE_UNAVAILABLE","UNKNOWN"));
    const policy=policyProof(options,project);
    const current=unwrap(await state.project());
    requireChange(current.policyHash===policy && current.policyRevision===registration.policyRevision,"POLICY_CHANGED");
    const proof=bindingProof(binding,schemaHash);
    const archive=archivePath(options,binding);
    const files=changeFiles(change);
    const patch=graphPatch(input);
    if(original) {
      requireChange(same(proof,original.choice.proof) &&
        files[".openspec.yaml"]?.toString("base64")===original.after[".openspec.yaml"],"OPENSPEC_CHANGED");
      requireChange(!files["stages.yaml"],"GRAPH_EXISTS");
      requireChange(!Object.hasOwn(patch,"type")&&!Object.hasOwn(patch,"settings"),"SAVED_CHOICE");
    }
    const before=create?{}:files;
    if(before["stages.yaml"]) saved=unwrap(readStageGraph(binding,{...projectBinding,id,
      fingerprint:binding.fingerprint,graphHash:sha256(before["stages.yaml"])}));
    const effective=unwrap(resolveSettings(project,saved,patch,options.policy?.constraints));
    if(before["stages.yaml"]) requireChange(same(saved,effective.graph),"GRAPH_MISMATCH");
    let tasks=[],after=files;
    if(create) {
      const metadata=parse(files[".openspec.yaml"].toString("utf8"));
      requireChange(Object.keys(files).length===1 && metadata.schema===(binding.preset?undefined:binding.schema) &&
        metadata.preset===binding.preset,"CHANGE_METADATA");
      unwrap(await trackVerified(context,{draft:true}));
    } else ({tasks,after}=await prepareGraph(context,before,effective.graph,attach));
    const diff=fileDiff(before,after);
    const choice={input,proof,policy,archive,effective,tasks,writes:diff.map(d=>d.path),actor:options.actor.id,
      controls:bindingInputs(binding),projectHash:projectBinding.projectHash};
    const intent=changeIntent(proof,effective.graph,after,tasks);
    const entries=snapshotEntries({before,after});
    const expected=original?input.expected:registration;
    const preview={input,binding,registration,expected,operationId,diff,effective,tasks,archive,intent,...entries};
    const fingerprint=digest({choice,preview});
    return ok({preview:{...preview,digest:fingerprint},snapshot:{before,after,choice}});
  }));
}

/**
 * @param {import("../kernel/types.js").CoreOptions} options
 * @param {import("../kernel/types.js").CoreChange} input
 * @returns {Promise<import("../kernel/types.js").CoreOperationResult<import("../kernel/types.js").ChangePreview>>}
 */
export function prepareChange(options,input) {
  return attempt(async()=>{
    const {operationId=randomUUID(),...request}=structuredClone(input);
    requireChange(typeof operationId==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/.test(operationId),"OPERATION_ID");
    return ok(unwrap(await buildPreview(options,request,operationId)).preview);
  });
}

async function reserve(options,input,operationId,fingerprint) {
  const {state}=options;
  const key=changeKey(options,input.id);
  const graph=input.action==="prepare-graph";
  if(graph) {
    requireChange(input.expected?.id===key.id && input.expected.project===key.project &&
      input.expected.store===key.store,"STALE_DRAFT");
    const plan=unwrap(await state.inspect(input.expected));
    const prior=plan.pending.find(row=>row.request.operationId===operationId);
    if(prior) {
      requireChange(prior.phase==="pending" && prior.events[0].action==="prepare-graph","OPERATION_CONFLICT");
      return {request:prior.request,events:prior.events,stamp:prior.stamp};
    }
    const event=plan.events.find(e=>e.operationId===operationId);
    if(event) {
      requireChange(event.action==="prepare-graph"&&event.operationDigest===fingerprint,"OPERATION_CONFLICT");
      return {stamp:unwrap(await state.outcome(input.expected,operationId)).stamp,done:true,snapshot:event.snapshot};
    }
  } else {
    const result=await state.registration(key,operationId);
    if(result.status==="READY") return result.value;
    if(result.reasons[0]?.code!=="REGISTRATION_MISSING") unwrap(result);
  }
  const {preview,snapshot}=unwrap(await buildPreview(options,input,operationId));
  requireChange(preview.digest===fingerprint,"STALE_CHANGE");
  const {expected,binding,intent,before,after}=preview;
  const ref=unwrap(await state.saveSnapshot(snapshot));
  verifyCurrent(options,binding,unwrap(await state.snapshot(ref)),"before");
  requireChange(archivePath(options,binding)===preview.archive,"ARCHIVE_CHANGED");
  const request={expected,operationId,digest:fingerprint};
  if(!graph) {
    Object.assign(request,{intent,snapshot:ref,before,after});
    return {request,stamp:unwrap(await state.register(request))};
  }
  request.effect={external:false,before,after,snapshot:ref};
  const details={action:input.action,intent,snapshot:ref,operationDigest:fingerprint,graphHash:sha256(snapshot.after["stages.yaml"])};
  const events=[coreEvent(request,"revise",snapshot.choice.actor,details)];
  return {request,events,stamp:unwrap(await state.start(request,events))};
}

// ID регистрации живёт дольше поколения. Даже подтверждённая регистрация
// не разрешает запись без текущей версии, снимка и незавершённой операции.
export function applyChange(options,input) {
  return attempt(async()=>{
    const {operationId,digest:fingerprint,...body}=structuredClone(input);
    requireChange(operationId && typeof fingerprint==="string"&&/^[a-f0-9]{64}$/.test(fingerprint),"CONFIRM_CHANGE");
    const {state}=options;
    const row=await reserve(options,body,operationId,fingerprint);
    const ref=row.snapshot??row.request.effect?.snapshot??row.request.snapshot;
    const snapshot=unwrap(await state.snapshot(ref));
    const {choice}=snapshot;
    requireChange(same(choice.input,body) && (row.done||row.request.digest===fingerprint),"OPERATION_CONFLICT");
    const {id}=body;
    const plan=unwrap(await state.inspect(row.stamp));
    const completed=row.done||plan.events.some(e=>e.operationId===operationId);
    const present=stat(safe(options.projectBinding.store,"openspec/changes/"+id));
    requireChange(!completed||present,"CHANGE_DIRECTORY");
    const recoveryMetadata=!completed && ["create","propose"].includes(body.action)
      ?Buffer.from(snapshot.after[".openspec.yaml"],"base64"):undefined;
    const verify={action:"attach",id};
    return withVerifiedBinding(options,verify,({binding,schemaHash,change})=>attempt(async()=>{
      requireChange(same(bindingProof(binding,schemaHash),choice.proof),"OPENSPEC_CHANGED");
      if(recoveryMetadata) requireChange(same(snapshotEntries({before:{},after:changeFiles(change)}).after,row.request.after),"CHANGE_METADATA");
      if(completed) {
        verifyCurrent(options,binding,snapshot,"after");
        const result=unwrap(await state.outcome(row.stamp,operationId));
        return ok({binding,stamp:result.stamp,effective:choice.effective,tasks:choice.tasks});
      }

      const graph=!!row.events;
      const request=graph?row.request:{expected:row.stamp,operationId,digest:fingerprint};
      const events=row.events??[coreEvent(request,"prepare",choice.actor,{action:body.action,snapshot:ref,
        ...(snapshot.after["stages.yaml"]&&{graphHash:sha256(Buffer.from(snapshot.after["stages.yaml"],"base64"))})})];
      return lockedAsync(binding.root,async lock=>{
        const current=unwrap(await state.inspect(row.stamp));
        requireChange(same(current.stamp,row.stamp)&&current.status===(graph?"draft":"preparing")&&
          current.pending.some(p=>same(p.request,row.request)),"STALE_REGISTRATION");
        writeChange(options,binding,snapshot,lock);
        const proof=graph?{operationId,digest:fingerprint,status:"READY",sha256:ref.sha256}:undefined;
        const stamp=unwrap(await state.commit(request,events,proof));
        return ok({binding,stamp,effective:choice.effective,tasks:choice.tasks});
      });
    }),recoveryMetadata);
  });
}
