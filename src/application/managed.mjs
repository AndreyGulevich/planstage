import {operations,runOperation} from "./operations.mjs";
import {actorContext,actorEnvironment} from "./actor.mjs";
import {planning} from "./planning.mjs";
import {codex} from "./codex.mjs";
import {workspace} from "./workspace.mjs";
import {creationRestriction} from "./document.js";
import {builder,buildInput,checkWarnings,misplacedStrategy} from "./builder.mjs";
import {readFileSync} from "node:fs";
import {commandInstallation,installation,localInstallation,localRead} from "./installation.js";
import {captureChanges} from "../storage/managed-files.js";
import {assemble} from "../markdown/directory.js";
import {assertLegacyWritable,legacyWriteBlocked,read} from "../storage/transactions.mjs";
import {orderedEntries,checkBundle} from "./next.js";
import {catalog,verifiedCatalog} from "../storage/catalog.js";
import {marker,folder} from "../markdown/render.js";
import {revision} from "../markdown/entities.mjs";
import {activeDraft,checkCreateHead,externalRefusal,environment,hash,blocked,unknown,success,classifyPlan,pending} from "./enroll.mjs";
import {publishBasis,document,stageDigest,rules,describeBasis} from "./basis.mjs";
import {assign,query,ownedStage,inspect} from "./assignments.mjs";
import {writeManaged} from "./managed-write.mjs";
import {checkTransition,verifiedResult,reviewBasis,managedAcceptance} from "./managed-transition.mjs";
import {complete} from "./complete.js";
import {checkEvidence} from "./check-evidence.js";
import {prepareEdit} from "./stage-edit.js";

import {checkOwner,creationOwner,ownershipOf} from "./owner.mjs";

function afterText(change,path) {
  const file=change.files.find(f=>f.path===path);
  if (!file?.after) throw Error("Нет документа");
  if (!file.after.startsWith(marker)) return file.after;
  return assemble(path,new Map(change.files.filter(f=>f.after!==null).map(f=>[f.path,f.after])));
}
function operation(api,kind,input) {
  const {plan,action}=input;
  if (kind==="transition") return api.transition(plan,action,input);
  if (kind==="createComposed") return api.create({...input,composition:input.composition??{},dryRun:false});
  return api[kind](plan,{...input,dryRun:false});
}

// Перенос может переписать входящие ссылки. Резерв исходного ID не даёт
// права править соседний документ, даже если изменится только одна ссылка.
function touchesOther(env,id,paths) {
  const issues=[];
  const entries=catalog(env.storage,undefined,undefined,issues);
  return issues.length>0 || entries.some(({record:r})=>r.id!==id &&
    paths.some(path=>path===r.path || path.startsWith(folder(r.path)+"/")));
}
async function prepare(env,kind,input,snap,lock) {
  const owner = kind==="createComposed" ? await creationOwner(env,input)
    : {ownership:ownershipOf(env,env.api.locate(input.plan))};
  if (owner.status) return owner;
  const {ownership}=owner;
  if (ownership && kind!=="createComposed") {
    const check=await checkOwner(env,ownership);
    if (check.status!=="READY") return check;
    if (input.assignmentVersion!==undefined) return blocked("ASSIGNMENT_NOT_APPLICABLE");
  }
  const result=await prepareOne(env,kind,input,snap,lock,ownership);
  if (ownership && result.change) {
    result.ownership=ownership;
    result.result={...result.result,ownership};
  }
  if (kind==="transition" || kind==="complete") {
    const paths=result.change?.files.filter(f=>f.before!==f.after).map(f=>f.path)??result.files;
    if (paths && touchesOther(env,input.plan,paths)) return blocked("OTHER_PLAN_REFERENCED");
  }
  return result;
}
async function prepareOne(env,kind,input,snap,lock,ownership) {
  const {api}=env,{state}=snap;
  const {plan:id,stage}=input;
  if (kind==="createComposed") {
    if(input.schemaVersion!==undefined && input.composition?.schemaVersion!==undefined &&
        input.schemaVersion!==input.composition.schemaVersion) return blocked("VERSION_CONFLICT");
    const requested=input.schemaVersion??input.composition?.schemaVersion;
    if ((requested!==undefined && requested!==4) || input.composition?.actors?.mode!==undefined)
      return blocked("V4_REQUIRED");
    const invalid=misplacedStrategy(input);
    if (invalid) return invalid;
    input={...input,composition:buildInput(input,snap,env.settings).composition};
    if (ownership) input.composition.ownership=ownership;
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const {id,path,revision:localRevision,slug}=change.result;
    const text=afterText(change,path);
    const resolved=api.resolveDocument(text);
    if (resolved.parsed.plan?.schemaVersion!==4 ||
        resolved.parsed.diagnostics.some(d=>d.code==="INVALID_METADATA"))
      return blocked("INVALID_DOCUMENT");
    if (env.binding.draftsOnly && !activeDraft(resolved.parsed.plan)) return blocked("INVALID_DRAFT");
    const restriction=creationRestriction(resolved);
    if (restriction) return blocked(restriction);
    if (state.tracked.includes(id) || state.legacy[id] || state.migrated.includes(id)) return blocked("DUPLICATE_ID");
    return {change,plan:id,localRevision,exclusive:true,effect:{track:true},result:{id,path,slug,warnings:checkWarnings(env,resolved)}};
  }
  const doc=api.locate(id);
  if (doc.id!==id || (kind!=="migrate" && doc.revision!==input.revision)) return blocked("STALE_REVISION");
  if (doc.schemaVersion===2) {
    if (classifyPlan(snap,id,doc.path)!=="legacy" || state.legacy[id].scope!==doc.scope) return unknown("LEGACY_DENIED");
    if (kind==="migrate" && input.dryRun) {
      const preview=api.migrate(id,input);
      return success({...preview,localRevision:doc.revision});
    }
    const execute=kind==="complete"
      ? ()=>complete(env.storage,env.settings,env.provider,id,input,undefined,env.actorDigest)
      : ()=>operation(api,kind,input);
    let change;
    try {
      if (kind==="complete" && input.dryRun) {
        const preview=await execute();
        env.guard();
        return preview;
      }
      change=await captureChanges(lock,execute);
    } catch (error) {
      if (error.message==="STALE_PREVIEW") return blocked("STALE_PREVIEW");
      throw error;
    }
    const {path,backup,revision:stamp,to,files}=change.result;
    return {change,plan:id,localRevision:kind==="migrate"?doc.revision:stamp,exclusive:true,
      result:kind==="migrate"?{path,backup,revision:stamp,to,files}:{path}};
  }
  const drafts = env.binding.draftsOnly;
  if (drafts && (doc.schemaVersion!==4 || state.legacy[id])) return blocked("INVALID_DRAFT");
  if (!ownership && !drafts && !state.tracked.includes(id) || kind==="migrate") return blocked("MANAGED_ONLY");
  const {plan,diagnostics}=api.parse(doc.text);
  if (diagnostics.some(d=>["DEFINITIONS_CHANGED","INVALID_COMPOSITION"].includes(d.code))) return unknown("RULES_CHANGED");
  if (drafts && !ownership && !activeDraft(plan))
    return blocked("INVALID_DRAFT");
  const basis=state.bases[id];
  const assigned=state.assignments.filter(a=>a.plan===id);
  if (ownership && (basis || assigned.length || state.legacy[id])) return blocked("COORDINATION_CONFLICT");
  if (kind==="write" && stage) {
    const required=[], guards=[];
    const choice=await ownedStage(env,input,snap,guards,undefined,required);
    if (choice.status!=="READY") return {status:choice.status,reasons:choice.reasons};
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const text=afterText(change,doc.path);
    const updated=api.parse(text);
    if (!updated.plan || updated.diagnostics.length || revision(text)!==change.result.revision) return blocked("INVALID_EDIT");
    const before=plan.stages.find(s=>s.id===stage), next=updated.plan.stages.find(s=>s.id===stage);
    let edit;
    try { edit=prepareEdit({before:doc.text,after:text,stage:before,delivery:plan.strategy.delivery,single:!!ownership}); }
    catch { return blocked("OUTSIDE_STAGE"); }
    const result={rowDigest:stageDigest(updated.plan,next)};
    let checks;
    if (edit.deliveryChange) {
      const out=await verifiedResult(env,input,{...doc,text,revision:revision(text)},updated.plan,[next],undefined,required);
      checks=out;
      if (out.status!=="READY") return out;
      const guard=change.guard;
      change.guard=token=>{guard?.(token);out.guard();};
      result.stageDigest=result.rowDigest;
    }
    checks??=await checkEvidence(env,required);
    if (checks.status!=="READY") return checks;
    return {change,plan:id,stage,localRevision:revision(text),exclusive:false,result,checks,guards};
  }
  if (assigned.length || stage) return blocked("ACTIVE_ASSIGNMENTS");
  if (!plan || !plan.composition || (basis && basis.rules!==rules(env,plan))) return blocked("STALE_RULES");
  if (kind==="write") {
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const text=afterText(change,doc.path);
    const updated=api.parse(text).plan;
    if (!updated || updated.id!==id || updated.status!==plan.status ||
        hash(updated.composition)!==hash(plan.composition)) return blocked("STRUCTURE");
    for (const stage of updated.stages) {
      const prev=plan.stages.find(s=>s.id===stage.id);
      if ((!prev && !["Pending","Group"].includes(stage.status)) ||
          (prev && (prev.status!==stage.status || stageDigest(plan,prev)!==stageDigest(updated,stage) &&
           stage.status!=="Pending"))) return blocked("INVALID_TRANSITION");
    }
    if (plan.stages.some(s=>s.status!=="Pending" && !updated.stages.some(t=>t.id===s.id))) return blocked("HISTORY");
    return {change,plan:id,localRevision:revision(text),exclusive:true,...(drafts && {effect:{track:true}})};
  }
  if ((!ownership && (!basis || basis.suspended || basis.revision!==doc.revision)) || diagnostics.length) return blocked("BASIS_REQUIRED");
  let reviewed,change;
  if (kind==="complete") {
    const close=()=>complete(env.storage,env.settings,env.provider,id,input,async snapshot=>{
      reviewed=await reviewBasis(env,input,doc,plan,snapshot);
      if (reviewed.status!=="READY") throw Error("CHECKS_REQUIRED");
      return reviewed.digest;
    },ownership ? hash(ownership) : env.actorDigest);
    try {
      if (input.dryRun) return await close();
      change=await captureChanges(lock,close);
    } catch (error) {
      if (error.message==="CHECKS_REQUIRED") return reviewed;
      if (error.message==="STALE_PREVIEW") return blocked("STALE_PREVIEW");
      throw error;
    }
  } else {
    reviewed=await reviewBasis(env,input,doc,plan);
    if (reviewed.status!=="READY") return reviewed;
    change=await captureChanges(lock,()=>operation(api,kind,input));
  }
  if (reviewed.guard) {
    const guard=change.guard;
    change.guard=token=>{guard?.(token);reviewed.guard();};
  }
  const {path,revision:localRevision}=change.result;
  const status=kind==="complete"?"completed":change.result.status;
  return {change,plan:id,exclusive:true,localRevision,result:{path},checks:reviewed,
    effect:ownership?{track:true}:{basis:{...basis,status,revision:localRevision}}};
}

async function migrate(env,input,preview) {
  const {prepareComposition}=await import("./migrate-composition.js");
  async function prepareMigration(snap) {
    const {state}=snap,id=input.plan;
    if (state.phase!=="active" || pending(state,id) || state.assignments.some(a=>a.plan===id))
      return blocked("ACTIVE_ASSIGNMENTS");
    const doc=env.api.locate(id);
    const requested=input.composition?.schemaVersion;
    if (doc.schemaVersion===4 && requested!==undefined && requested!==4)
      return blocked("VERSION_CONFLICT");
    const result=prepareComposition(env,input,snap);
    const {change,migrated,localRevision,text}=result;
    const digest=hash([result.digest,env.actorDigest]);
    if (id!==doc.id || (migrated ? classifyPlan(snap,id,doc.path)!=="legacy" : !state.tracked.includes(id)))
      return unknown("MIGRATION_DENIED");
    const resolved=env.api.resolveDocument(text);
    const {parsed}=resolved;
    if (env.binding.draftsOnly && !activeDraft(resolved.parsed.plan)) return blocked("INVALID_DRAFT");
    const restriction=creationRestriction(resolved);
    if (restriction) return blocked(restriction);
    if (!parsed.plan || parsed.plan.id!==id) return blocked("INVALID_MIGRATION");
    if (parsed.plan.schemaVersion===4 && doc.schemaVersion===2) return blocked("VERSION_CONFLICT");
    const original=state.bases[id];
    const proposed=describeBasis(env,parsed.plan,localRevision,true);
    if (original && (original.status!==proposed.status || original.stages.some(s=>
      ["Committed","Merged","Accepted"].includes(s.status) &&
      !proposed.stages.some(t=>t.id===s.id && t.digest===s.digest)))) return blocked("DELIVERY_HISTORY");
    env.guard();
    if (preview) return success({scope:snap.scope,version:snap.version,digest,localRevision,
      categoryRestrictionRemoved:doc.schemaVersion===3 && parsed.plan.schemaVersion===4,files:change.files.map(f=>f.path),composition:parsed.plan.composition,text});
    if (digest!==input.digest) return blocked("STALE_PREVIEW");
    const review=await checkTransition(env,input,parsed.plan,"publish",localRevision);
    if (review.status!=="READY") return review;
    // Отложить открытие до явной публикации. При пересмотре сохраняем
    // ранее принятые строки, включая доказательства до смены процесса.
    const basis={...proposed,suspended:true,stages:original?.stages??(migrated?proposed.stages:[])};
    return {change,plan:id,localRevision,exclusive:true,checks:review,effect:{migrated,track:true,basis},
      result:{migratedRows:parsed.plan.stages.map(s=>stageDigest(parsed.plan,s))}};
  }
  return preview?prepareMigration(await env.registry.read(env.project)):writeManaged(env,"applyComposition",input,prepareMigration);
}

function normalized(input) {
  const {file,...rest}=input;
  if (file===undefined) return rest;
  if (input.input!==undefined) throw Error("Лишний вход");
  const text=new TextDecoder("utf-8",{fatal:true}).decode(readFileSync(file==="-"?0:file));
  return {...rest,input:input.entity?JSON.parse(text):text};
}

const migrationRequired = () => ({...blocked("MIGRATION_REQUIRED"),
  message:"Запись закрыта прежним журналом переноса. Сверьте его состояние прежним клиентом в отдельной копии."});

export function service(base,guards,selected) {
  async function run(kind,request) {
    let scope, actor;
    try {
      const input=structuredClone(request??{});
      const write=!["available","assignments","operations","previewComposition"].includes(kind);
      if (write && legacyWriteBlocked(base.root)) return migrationRequired();
      const env=environment(write ? {...base,check() {
        assertLegacyWritable(base.root);
        base.check();
      }} : base);
      scope=env.binding.source;
      if (kind==="operations") return operations(env);
      const single = env.settings.coordination?.mode==="single-owner" && input.plan && !["createComposed","recover","assignments"].includes(kind) &&
        ownershipOf(env,base.api.locate(input.plan));
      if (single && !["available","write","transition","complete"].includes(kind))
        return blocked("ASSIGNMENT_NOT_APPLICABLE");
      if (!single && env.binding.draftsOnly && !["createComposed","recover","assignments"].includes(kind) &&
          !(kind==="write" && !input.stage) &&
          !(["transition","complete"].includes(kind) && base.api.locate(input.plan).schemaVersion===2))
        return blocked("SHARED_REGISTRY_REQUIRED");
      if (kind==="createComposed") {
        const denied = checkCreateHead(env.root);
        if (denied) return denied;
      }
      const denied=await externalRefusal(env);
      if (denied) return denied;
      if (input.project && input.project!==env.project) return blocked("WRONG_PROJECT");
      if (kind==="assignments") return await query(env,input,kind,guards);
      const selection=selected??actorContext(base,input.actor);
      actor=selection.actor;
      const context=actorEnvironment(env,selection);
      const data=kind==="write"?normalized(input):input;
      if (!data.dryRun && !["recover","available","previewComposition"].includes(kind))
        return await runOperation(context,kind==="publishBasis"?"publish":kind,data,
          request=>resolved(context,kind,request));
      const result=await resolved(context,kind,{...data,actor});
      return kind==="recover" ? {actor,...result} : {...result,actor};
    } catch (error) {
      if (error.message==="MIGRATION_REQUIRED") return migrationRequired();
      const denied=["LEGACY_REGISTRY","INIT_REQUIRED","ACTOR_REQUIRED"].includes(error.message);
      if (kind==="operations") return {...(denied?blocked(error.message):unknown("OPERATIONS_UNAVAILABLE")),operations:[]};
      if (denied) return blocked(error.message);
      const code=/^[A-Z_]+$/.test(error.message)?error.message:"UNAVAILABLE";
      return {scope,...(actor && {actor}),...unknown(code)};
    }
  }
  async function resolved(env,kind,input) {
    if (kind==="available") return query(env,input,kind,guards);
    if (kind==="publishBasis") return publishBasis(env,input);
    if (["claim","assign","handoff","release"].includes(kind)) return assign(env,kind,input);
    if (kind==="recover") return (await import("./managed-write.mjs")).recover(env,input);
    if (kind==="previewComposition" || kind==="applyComposition") return migrate(env,input,kind==="previewComposition");
    return writeManaged(env,kind,input,(snap,lock)=>prepare(env,kind,input,snap,lock));
  }
  const methods=["operations","assignments","available","publishBasis","claim","assign","handoff","release","write","recover",
    "transition","complete","createComposed","previewComposition","applyComposition","migrate"];
  return Object.fromEntries(methods.map(kind=>[kind,input=>run(kind,input)]));
}

export function connectApi(base) {
  const {root,api}=base;
  const managed=service(base);
  function bound() {
    return !localInstallation(installation(root,base.adapter));
  }
  function mutation(kind,key,options,execute) {
    const command=kind==="transition" ? options.action : kind;
    const state=commandInstallation(root,command,base.adapter);
    if (state.reason==="MIGRATION_REQUIRED") return migrationRequired();
    if (!localInstallation(state)) return managed[kind]({...options,plan:key});
    if (options?.composition || kind==="createComposed" && options?.schemaVersion!==undefined) return Promise.resolve(blocked("INIT_REQUIRED"));
    return execute();
  }
  async function legacyRead(doc,read) {
    try {
      const env=environment(base), snap=await env.registry.read(env.project);
      const {state}=snap;
      if (state.phase!=="active" || classifyPlan(snap,doc.id,doc.path)!=="legacy" || state.legacy[doc.id].scope!==doc.scope)
        return {next:null,...unknown("LEGACY_DENIED")};
      const value=await read();
      env.guard();
      if ((await env.registry.read(env.project)).digest!==snap.digest || api.locate(doc.id).revision!==doc.revision)
        return {next:null,...unknown("STALE_SNAPSHOT")};
      return value;
    } catch { return {next:null,...unknown("REGISTRY_UNAVAILABLE")}; }
  }
  async function selection(key,opts={},verified=false,retainGuards) {
    if (verified && localRead(root,base.adapter)) return api.verifiedNext(key,opts.evidence,retainGuards);
    if (!key && verified) {
      const failed=(reason,message)=>({next:null,partial:true,candidates:[],unavailable:[],...unknown(reason),
        ...(message && {message})});
      try {
        const selected=actorContext(base,opts.actor);
        const env=actorEnvironment(environment(base),selected), snap=await env.registry.read(env.project);
        const catalogNow=()=>{
          const {entries,partial}=verifiedCatalog(base.storage);
          if (partial) throw Error("INCOMPLETE_CATALOG");
          return {entries,digest:hash(entries.map(({record:r})=>[r.path,r.text]))};
        };
        const before=catalogNow(), guards=[], candidates=[], unavailable=[];
        const file=typeof opts.evidence==="string";
        const raw=file?read(root,opts.evidence):undefined;
        const input=file?JSON.parse(raw):structuredClone(opts.evidence);
        checkBundle(input);
        let first;
        for (const {entry:{record:{id}}} of orderedEntries(before.entries)) {
          const evidence=input?.byPlan?input.byPlan[id]??{}:input;
          const doc=api.locate(id);
          const choice=doc.schemaVersion !== 2
            ? await inspect(env,{...opts,actor:selected.actor,plan:id,evidence,action:"claim"},snap,{guards})
            : await legacyRead(doc,()=>api.verifiedNext(id,evidence));
          if ((await env.registry.read(env.project)).digest!==snap.digest) return failed("STALE_SNAPSHOT");
          if (choice.status==="UNKNOWN") return failed(choice.reasons?.[0]??choice.reason??"INPUT_CHANGED",choice.message);
          for (const stage of choice.stages??[choice]) (stage.status==="READY"?candidates:unavailable).push(stage);
          if (choice.next) first??=choice;
        }
        for (const guard of guards) guard();
        env.guard();
        if (before.digest!==catalogNow().digest || (file && raw!==read(root,opts.evidence)))
          return failed("INPUT_CHANGED");
        return {...(first??{next:null,...blocked("NO_ELIGIBLE_STAGE")}),actor:selected.actor,partial:false,candidates,unavailable};
      } catch (error) {
        if (error.message==="ACTOR_REQUIRED") return {next:null,...blocked(error.message)};
        return failed(["ACTOR_SELECTION_INVALID","ACTOR_CHANGED"].includes(error.message)?error.message:"INCOMPLETE_CATALOG");
      }
    }
    const doc=key && api.locate(key);
    if (doc && doc.schemaVersion !== 2) return {next:null,...await managed.available({...opts,plan:doc.id})};
    const read=()=>verified?api.verifiedNext(key,opts.evidence,retainGuards):api.next(key);
    return bound() && doc?legacyRead(doc,read):read();
  }
  async function choice(key,stage,options) {
    const doc=api.locate(key);
    if (doc.schemaVersion===2) return legacyRead(doc,()=>api.eligibility(key,stage,options?.evidence));
    const report=await selection(key,options,true);
    return report.stages?.find(s=>s.stage===stage)??(report.stages?blocked("STAGE_UNKNOWN"):report);
  }
  function context(key,stage,options,verified) {
    if (verified ? localRead(root,base.adapter) : !bound())
      return verified?api.verifiedContext(key,stage,options):api.context(key,stage,options);
    return (async()=>{
      const doc=api.locate(key);
      if (doc.schemaVersion===2) return legacyRead(doc,()=>verified?
        api.verifiedContext(key,stage,options):api.context(key,stage,options));
      const result=await choice(key,stage,options);
      if (result.status!=="READY") return result;
      if (options?.revision!==result.revision || options?.eligibilityDigest!==result.eligibilityDigest)
        return unknown("STALE_CONTEXT");
      const model=document(base,doc.id);
      if (model.doc.revision!==result.revision) return unknown("INPUT_CHANGED");
      const {plan}=model;
      const links=plan.links.filter(l=>l.stage===stage);
      return {...result,goal:plan.sections.goal,scope:plan.sections.scope,step:plan.stages.find(s=>s.id===stage),links,
        checks:plan.checks.filter(c=>links.some(l=>l.check===c.id)),
        requirements:plan.requirements.filter(c=>links.some(l=>l.requirement===c.id))};
    })();
  }
  async function acceptance(key,evidence) {
    const doc=api.locate(key);
    if (doc.schemaVersion===2) return bound()?legacyRead(doc,()=>api.acceptance(key,evidence)):api.acceptance(key,evidence);
    try {
      const env=environment(base), model=document(env,doc.id);
      return await managedAcceptance(env,model.doc,model.plan,evidence);
    } catch { return unknown("ACCEPTANCE_UNAVAILABLE"); }
  }
  function protectedWrites(client,methods) {
    for (const key of methods) {
      const invoke=client[key];
      client[key]=async (...args)=>legacyWriteBlocked(root)?migrationRequired():invoke(...args);
    }
    return client;
  }
  const connected = {...api,relatedStage:api.context,builder:protectedWrites(builder(base),["create","savePreset"]),managed,acceptance,
    next:(key,options)=>selection(key,options),
    verifiedNext:(key,evidence,options)=>selection(key,{...options,evidence},true),
    eligibility:(key,stage,evidence,options)=>bound()
      ?choice(key,stage,{...options,evidence}):api.eligibility(key,stage,evidence),
    context:(key,stage,options)=>context(key,stage,options,false),
    verifiedContext:(key,stage,options)=>context(key,stage,options,true),
    writeAssigned:(key,a,o)=>{
      const state=commandInstallation(root,"writeAssigned",base.adapter);
      if (state.reason==="MIGRATION_REQUIRED") return migrationRequired();
      return localInstallation(state)?api.writeAssigned(key,a,o):blocked("ASSIGNMENT_REQUIRED");
    },
    create:o=>mutation("createComposed",undefined,o,()=>api.create(o)),
    write:(key,o)=>mutation("write",key,o,()=>api.write(key,o)),
    migrate:(key,o)=>mutation("migrate",key,o,()=>api.migrate(key,o)),
    transition:(key,action,o)=>mutation("transition",key,{...o,action},()=>api.transition(key,action,o)),
    complete:(key,o)=>mutation("complete",key,o,()=>api.complete(key,o)),
  };
  const project=workspace(base,connected,(guards,selected)=>({
    available:service(base,guards,selected).available,
    legacy:plan=>selection(plan,{},true,guards),
  }));
  return {...connected,
    planning:protectedWrites(planning(base,connected),["send","create","cancel","previewCandidate","reconcile","reconcileCreation"]),
    codex:protectedWrites(codex(base,connected),["send","open","dismiss","reconcile","check","refresh"]),
    workspace:{...project,async selectActor(actor) { assertLegacyWritable(root); return project.selectActor(actor); }}};
}
