import {randomUUID} from "node:crypto";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {parseDocument} from "yaml";
import {safe,stat} from "../config/roots.mjs";
import {lockedChange} from "../storage/transactions.mjs";
import {digest,failure,sha256} from "../kernel/hash.mjs";
import {coreEvent,snapshotEntries} from "../kernel/revisions.mjs";
import {readBoundProject,readStageGraph,policyProof} from "../kernel/project.mjs";
import {resolveSettings} from "../kernel/settings.mjs";
import {bindTasks} from "../kernel/document.mjs";
import {revisionHistory,revisionReadiness} from "../kernel/lifecycle.mjs";
import {reviewRevision,revisionAdmission} from "../kernel/decision/review.mjs";
import {withVerifiedBinding,trackVerified} from "./core-root.mjs";
import {archivePath,materialBasis,bindingInputs,bindingProof,changeFiles,changeIntent,fileDiff,
  requireChange,verifyCurrent,writeChange} from "./core-change-files.mjs";
import {prepareVerified} from "./core-preparation.mjs";
import {revisionSpecEffects} from "./core-archive.mjs";
import {validateDeltas} from "./core-deltas.mjs";

const ok=value=>({status:"READY",value});
const same=(a,b)=>digest(a)===digest(b);
const now=options=>(options.now?.()??new Date()).toISOString();
const unwrap=result=>{
  if(result.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
};
async function attempt(fn) {
  try {return await fn();}
  catch(error) {return error.result??failure("REVISION_UNAVAILABLE","UNKNOWN");}
}

// Замена только изменённых узлов. Полная ручная замена проходит тот же
// путь, но при ней не сериализуем исходный файл заново.
function patchBytes(bytes,before,after) {
  if(same(before,after)) return bytes;
  const doc=parseDocument(bytes.toString("utf8"),{stringKeys:true});
  const map=v=>v && typeof v==="object" && !Array.isArray(v);
  function patch(path,a,b) {
    if(map(a) && map(b)) {
      for(const key of Object.keys(a)) if(!Object.hasOwn(b,key)) doc.deleteIn([...path,key]);
      for(const key of Object.keys(b)) patch([...path,key],a[key],b[key]);
    } else if(a===undefined || !same(a,b)) doc.setIn(path,b);
  }
  patch([],before,after);
  return Buffer.from(doc.toString());
}

function specInputs(store,graph) {
  const entries=[];
  for(const {area} of graph.preparation?.areas??[]) {
    const dir=safe(store,"openspec/specs/"+area);
    const bytes=stat(dir)?changeFiles(dir)["spec.md"]:undefined;
    entries.push({area,sha256:bytes?sha256(bytes):null});
  }
  return entries;
}

async function currentRevision(options,input,binding) {
  const {state,projectBinding}=options,{expected,id}=input;
  if(!state || !projectBinding) unwrap(failure("PROJECT_UNCONFIRMED","UNKNOWN"));
  requireChange(options.actor?.id?.trim() && expected?.id===id && expected.project===projectBinding.project &&
    expected.store===(binding.storeId??"main") && ["activate","revise"].includes(input.action),"REVISION_REQUEST");
  const project=unwrap(readBoundProject(options,binding));
  const policy=policyProof(options,project);
  const control=unwrap(await state.project());
  requireChange(control.policyHash===policy && (project.coordination?.registry!=="shared" || state.shared),"POLICY_CHANGED");
  const {stamp,status,pending,events}=unwrap(await state.inspect(expected));
  requireChange(same(stamp,expected),"STALE_REVISION");
  requireChange(status==="draft" || status==="active" && input.action==="revise","INVALID_PLAN_STATUS");
  if(pending.length) unwrap(failure("RECOVERY_REQUIRED","UNKNOWN"));
  const event=events.findLast(e=>["activate","revise","prepare"].includes(e.type));
  if(!event?.snapshot) unwrap(failure("REVISION_SNAPSHOT","UNKNOWN"));
  const {choice,after}=unwrap(await state.snapshot(event.snapshot));
  const files=Object.fromEntries(Object.entries(after).map(([k,v])=>[k,Buffer.from(v,"base64")]));
  const {proof,effective,tasks}=choice;
  const graph=effective.graph;
  requireChange(files["stages.yaml"],"GRAPH_REQUIRED");
  const intent=changeIntent(proof,graph,files,tasks);
  requireChange(intent===stamp.intent,"SNAPSHOT_MISMATCH");
  const current={...choice,id,stamp,status,intent,graph,materials:materialBasis(files,tasks)};
  return {current,project,policy,prior:event.snapshot};
}

function archivePolicy(options) {
  const value=options.archiveFacts?.required;
  if(typeof value!=="boolean") unwrap(failure("ARCHIVE_POLICY","UNKNOWN"));
  return value;
}

function verifyFacts(options,choice) {
  if(choice.archivePolicy!==undefined)
    requireChange(choice.archivePolicy===archivePolicy(options),"ARCHIVE_POLICY");
  const {reviews,reviewsComplete,...facts}=options.revisionFacts??{};
  requireChange(choice.factHash===digest({facts,proofs:options.proofs,actor:options.actor}),"STALE_PROPOSAL");
  const result=revisionAdmission(choice.scope,options.revisionFacts,now(options),choice.input.id);
  if(result.status!=="READY") unwrap({status:result.status,reasons:result.reasons});
  requireChange(same(choice.scope.admission.votes,result.votes),"APPROVAL_CHANGED");
}

function guard(options,binding,snapshot,phase) {
  try {
    const {choice}=snapshot;
    verifyCurrent(options,binding,snapshot,phase);
    requireChange(choice.policy===policyProof(options,unwrap(readBoundProject(options,binding))),
      "POLICY_CHANGED");
    requireChange(archivePath(options,binding)===choice.archive,"ARCHIVE_CHANGED");
    requireChange(same(specInputs(binding.store,choice.effective.graph),choice.specs),"SPEC_CHANGED");
    verifyFacts(options,choice);
    return ok(true);
  } catch(error) {return error.result??failure("REVISION_UNAVAILABLE","UNKNOWN");}
}

async function propose(options,input,operationId,context) {
  const {binding,change,schemaHash,copy}=context;
  const {current,project,policy,prior}=await currentRevision(options,input,binding);
  const {id,action,expected,mapping={},exclusions={}}=input;
  const proof=bindingProof(binding,schemaHash);
  // Новый источник допускается только как предмет явного revise.
  // Обе привязки входят в предложение и его отпечаток, а действующие
  // правила контролируют полное повторное согласование.
  const changed=!same(current.proof,proof);
  requireChange(!changed || action==="revise","OPENSPEC_CHANGED");
  requireChange(mapping && typeof mapping==="object" && !Array.isArray(mapping),"REVISION_MAP");
  requireChange(exclusions && Object.getPrototypeOf(exclusions)===Object.prototype,"EXCLUSION_INVALID");
  const before=changeFiles(change);
  requireChange(before["stages.yaml"],"GRAPH_REQUIRED");
  const saved=unwrap(readStageGraph(binding,{...options.projectBinding,id,fingerprint:binding.fingerprint,
    graphHash:sha256(before["stages.yaml"])},options.policy?.declarations,{forRevision:true}));
  const effective=unwrap(resolveSettings(project,saved,input.graph,options.policy?.constraints,id));
  const {graph}=effective;
  const bytes=patchBytes(before["stages.yaml"],saved,graph);
  const after={...before,"stages.yaml":bytes};
  if(bytes!==before["stages.yaml"]) writeFileSync(join(change,"stages.yaml"),bytes);
  const tracked=unwrap(await trackVerified(context,{graphSha256:sha256(bytes)}));
  const tasks=unwrap(bindTasks(tracked.tasks,graph));
  const schemaChange=changed?{before:{...current.proof,tasks:current.tasks},after:{...proof,tasks}}:undefined;
  const preparation=unwrap(await prepareVerified(context,graph,options.proofs));
  const editing=action==="revise" && current.status==="draft";
  if(!editing && !preparation.complete)
    unwrap(failure("PREPARATION_INCOMPLETE","BLOCKED",JSON.stringify({
      missing:preparation.missing,available:preparation.available,
      missingPaths:preparation.nodes.flatMap(node=>node.missingPaths??[])
    })));
  const facts=structuredClone(options.revisionFacts??{});
  const {moves,retirements,links=[]}=facts;
  const deltas=editing && !preparation.complete?[]:
    unwrap(await validateDeltas(context,{id,...graph},{moves,retirements}));
  const intent=changeIntent(proof,graph,after,tasks);
  const candidate={id,action,editing,actor:options.actor,stamp:expected,effective,graph,proof,intent,policy,tasks,deltas,links,
    mapping,exclusions,preparation,materials:materialBasis(after,tasks),facts,now:now(options)};
  const readiness=unwrap(revisionReadiness(candidate));
  Object.assign(candidate,readiness);
  const diff=fileDiff(before,after);
  const {reviews,reviewsComplete,...inputs}=facts;
  const archive=archivePath(options,binding);
  const policyInput=editing?undefined:archivePolicy(options);
  const archiveRequired=editing?undefined:current.archiveRequired===true || policyInput;
  // Сохранить основание до archive, пока дельты ещё не применены к копии.
  const specs=specInputs(copy,graph),controls=bindingInputs(binding);
  const specEffects=await revisionSpecEffects(context,archive,deltas);
  if(deltas.length) {
    requireChange(same(specInputs(binding.store,graph),specs),"SPEC_CHANGED");
    requireChange(archivePath(options,binding)===archive,"ARCHIVE_CHANGED");
  }
  candidate.specEffects=specEffects;
  const scope=unwrap(reviewRevision(current,candidate,expected));
  const history=unwrap(revisionHistory(current,candidate,scope));
  const choice={input,actor:options.actor.id,proof,schemaChange,policy,prior,archive,archivePolicy:policyInput,archiveRequired,controls,writes:diff.map(r=>r.path),
    specs,specEffects,effective,tasks,preparation,deltas,links,...readiness,scope,firstApproval:current.firstApproval??"activate",
    factHash:digest({facts:inputs,proofs:options.proofs,actor:options.actor}),...history};
  const entries=snapshotEntries({before,after});
  // Голоса могут поступить после просмотра. Они подтверждают target и
  // сверяются отдельно, в том числе перед каждой попыткой условной записи.
  const fingerprint=digest({choice:{...choice,scope:{...scope,admission:undefined}},entries,intent,operationId});
  const preview={input,operationId,digest:fingerprint,expected,intent,schemaChange,archive,archiveRequired,specEffects,effective,tasks,preparation,deltas,scope,diff,
    ...entries,...readiness,...history};
  return {preview,snapshot:{before,after,choice}};
}

export function prepareRevision(options,input) {
  const {operationId=randomUUID(),...body}=structuredClone(input);
  return withVerifiedBinding(options,{id:body.id},context=>attempt(async()=>
    ok((await propose(options,body,operationId,context)).preview)));
}

const origin=({root,store})=>digest({root,store});

// У локальной правки единственный эффект — предложение в stages.yaml.
// Условная запись отклоняет вступление редакции в силу, не возвращая
// рабочие файлы к прежнему снимку. Сохраняем наблюдавшиеся хеши. При
// неизвестном исходе общей записи или недоступной копии блокировка остаётся.
async function rejectLocal(state,binding,request,events,lock,rejection) {
  const {operationId,digest:fingerprint,effect}=request;
  if(effect.external || effect.origin!==origin(binding)) return failure("RECOVERY_REQUIRED","UNKNOWN");
  const observe=()=>{
    lock.check();
    requireChange(safe(binding.store,"openspec/changes/"+binding.id)===binding.changeDir,"CHANGE_PATH");
    return snapshotEntries({before:{},after:changeFiles(binding.changeDir)}).after;
  };
  const files=observe();
  const sha=files.find(row=>row.path==="stages.yaml")?.sha256;
  const disposition=sha===effect.before.find(row=>row.path==="stages.yaml").sha256?"unchanged":
    sha===effect.after.find(row=>row.path==="stages.yaml").sha256?"proposal":"manual";
  const local={disposition,files,reasons:rejection.reasons};
  const proof={operationId,digest:fingerprint,status:"BLOCKED",sha256:digest(local),local};
  const result=await state.commit(request,events,proof,()=>same(observe(),files)?ok(true):failure("CHANGE_CHANGED","UNKNOWN"));
  if(result.status==="READY") return ok({stamp:result.value,intent:events[0].intent,snapshot:effect.snapshot});
  return result.reasons.some(r=>r.code==="EFFECT_REJECTED")?rejection:result;
}

async function commitRevision(options,binding,request,events,snapshot,starting) {
  const {state}=options,{intent}=events[0];
  const {operationId,digest:fingerprint,effect}=request;
  return lockedChange(binding.root,async lock=>{
    const verify=()=>{lock.check();return guard(options,binding,snapshot,"after");};
    if(effect) {
      if(effect.origin!==origin(binding)) return failure("RECOVERY_REQUIRED","UNKNOWN");
      if(starting) {
        unwrap(guard(options,binding,snapshot,"before"));
        unwrap(await state.start(request,events));
      }
      const current=unwrap(await state.inspect(request.expected));
      requireChange(same(current.stamp,request.expected) &&
        current.pending.some(row=>same(row.request,request)),"STALE_REVISION");
      if(options.recheck) unwrap(await options.recheck());
    }
    const result=await attempt(async()=>{
      let proof;
      if(effect) {
        unwrap(guard(options,binding,snapshot,"partial"));
        writeChange(options,binding,snapshot,lock);
        proof={operationId,digest:fingerprint,status:"READY",sha256:effect.snapshot.sha256};
      }
      unwrap(verify());
      const stamp=unwrap(await state.commit(request,events,proof,verify));
      return ok({stamp,intent,snapshot:events[0].snapshot});
    });
    if(effect && result.status==="BLOCKED")
      return rejectLocal(state,binding,request,events,lock,result);
    return result;
  });
}

export function applyRevision(options,input) {
  return attempt(async()=>{
    const {operationId,digest:fingerprint,...body}=structuredClone(input);
    const {state}=options,{id,action,expected}=body;
    requireChange(operationId && /^[a-f0-9]{64}$/.test(fingerprint) && id===expected?.id,"CONFIRM_CHANGE");
    const plan=unwrap(await state.inspect(expected));
    const prior=plan.events.find(e=>e.operationId===operationId);
    if(prior) {
      const result=unwrap(await state.outcome(expected,operationId));
      requireChange(result.digest===fingerprint && prior.type===action && prior.inputHash===digest(body),"OPERATION_CONFLICT");
      return ok({stamp:result.stamp,intent:prior.intent,snapshot:prior.snapshot});
    }
    return withVerifiedBinding(options,{id},context=>attempt(async()=>{
      const {binding}=context;
      const pending=plan.pending.find(row=>row.request.operationId===operationId);
      if(pending) {
        const {request,events}=pending;
        requireChange(request.digest===fingerprint && events[0].inputHash===digest(body),"OPERATION_CONFLICT");
        const snapshot=unwrap(await state.snapshot(request.effect.snapshot));
        requireChange(same(snapshot.choice.proof,bindingProof(binding,context.schemaHash)),"OPENSPEC_CHANGED");
        return commitRevision(options,binding,request,events,snapshot,false);
      }
      const outcome=await state.outcome(expected,operationId);
      if(outcome.status==="READY") return failure(outcome.value.status==="BLOCKED"?"EFFECT_REJECTED":"OPERATION_CONFLICT");
      if(!outcome.reasons.some(r=>r.code==="OPERATION_NOT_FOUND")) return outcome;
      const {preview,snapshot}=await propose(options,body,operationId,context);
      requireChange(preview.digest===fingerprint,"STALE_PROPOSAL");
      verifyFacts(options,snapshot.choice);
      const ref=unwrap(await state.saveSnapshot(snapshot));
      const saved=unwrap(await state.snapshot(ref));
      const request={operationId,digest:fingerprint,expected};
      if(preview.diff.length)
        request.effect={snapshot:ref,external:false,origin:origin(binding),before:preview.before,after:preview.after};
      const {history,invalidated,scope,intent}=preview;
      const event=coreEvent(request,action,options.actor.id,{intent,snapshot:ref,graphHash:sha256(snapshot.after["stages.yaml"]),
        inputHash:digest(body),mapping:body.mapping??{},exclusions:preview.exclusions,history,invalidated,scope,firstApproval:snapshot.choice.firstApproval});
      return commitRevision(options,binding,request,[event],saved,true);
    }));
  });
}
