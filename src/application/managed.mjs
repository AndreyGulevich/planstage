import {workspace} from "./workspace.mjs";
import {creationRestriction} from "./document.js";
import {readSelector} from "../core/diagnostics.js";
import {builder,buildInput} from "./builder.mjs";
import {readFileSync} from "node:fs";
import {readBinding} from "../storage/git-registry.js";
import {captureChanges} from "../storage/managed-files.js";
import {assemble} from "../markdown/directory.js";
import {read} from "../storage/transactions.mjs";
import {orderedEntries,checkBundle} from "./next.js";
import {catalog,verifiedCatalog} from "../storage/catalog.js";
import {marker,folder} from "../markdown/render.js";
import {revision} from "../markdown/entities.mjs";
import {upgrade,enroll,environment,hash,blocked,unknown,success,permission,classifyPlan,pending} from "./enroll.mjs";
import {publishBasis,document,stageDigest,rules,describeBasis} from "./basis.mjs";
import {assign,query,assignment,owns,stale,inspect} from "./assignments.mjs";
import {writeManaged} from "./managed-write.mjs";
import {checkTransition,verifiedResult,reviewBasis,managedAcceptance} from "./managed-transition.mjs";
import {prepareEdit} from "./stage-edit.js";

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
  const result=await prepareOne(env,kind,input,snap,lock);
  if (kind==="transition" || kind==="complete") {
    const paths=result.change?.files.filter(f=>f.before!==f.after).map(f=>f.path)??result.files;
    if (paths && touchesOther(env,input.plan,paths)) return blocked("OTHER_PLAN_REFERENCED");
  }
  return result;
}
async function prepareOne(env,kind,input,snap,lock) {
  const {api}=env,{state}=snap;
  const {plan:id,stage}=input;
  if (kind==="createComposed") {
    if(input.schemaVersion!==undefined && input.composition?.schemaVersion!==undefined &&
        input.schemaVersion!==input.composition.schemaVersion) return blocked("VERSION_CONFLICT");
    const requested=input.schemaVersion??input.composition?.schemaVersion;
    if (snap.protocol===2) {
      if ((requested!==undefined && requested!==4) || input.composition?.actors?.mode!==undefined)
        return blocked("V4_REQUIRED");
      input={...input,composition:buildInput(input,snap,env.settings).composition};
    } else if (requested!==undefined && requested!==3) return blocked("UPGRADE_REQUIRED");
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const {id,path,revision:localRevision,slug}=change.result;
    const text=afterText(change,path);
    if (snap.protocol===1) {
      // Готовая композиция хранит версию только в заголовке документа.
      if (readSelector(text).schemaVersion!==3) return blocked("UPGRADE_REQUIRED");
    } else {
      const resolved=api.resolveDocument(text);
      if (resolved.parsed.plan?.schemaVersion!==4 ||
          resolved.parsed.diagnostics.some(d=>d.code==="INVALID_METADATA"))
        return blocked("INVALID_DOCUMENT");
      const restriction=creationRestriction(resolved);
      if (restriction) return blocked(restriction);
    }
    if (state.tracked.includes(id) || state.legacy[id] || state.migrated.includes(id)) return blocked("DUPLICATE_ID");
    const allowed=await permission(env,{actor:input.actor,plan:id},"coordinator","create",localRevision);
    if (allowed.status!=="READY") return allowed;
    return {change,plan:id,localRevision,exclusive:true,effect:{track:true},result:{id,path,slug}};
  }
  const doc=api.locate(id);
  if (doc.id!==id || (kind!=="migrate" && doc.revision!==input.revision)) return blocked("STALE_REVISION");
  if(doc.schemaVersion===4 && snap.protocol!==2)return blocked("UPGRADE_REQUIRED");
  if (doc.schemaVersion===2) {
    if (classifyPlan(snap,id,doc.path)!=="legacy" || state.legacy[id].scope!==doc.scope) return unknown("LEGACY_DENIED");
    if (kind==="complete" && input.dryRun) return api.complete(id,input);
    if (kind==="migrate" && input.dryRun) {
      const preview=api.migrate(id,input);
      return success({...preview,localRevision:doc.revision});
    }
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const {path,backup,revision:stamp,to,files}=change.result;
    return {change,plan:id,localRevision:kind==="migrate"?doc.revision:stamp,exclusive:true,
      result:kind==="migrate"?{path,backup,revision:stamp,to,files}:{path}};
  }
  if (!state.tracked.includes(id) || kind==="migrate") return blocked("MANAGED_ONLY");
  const {plan,diagnostics}=api.parse(doc.text);
  if (diagnostics.some(d=>["DEFINITIONS_CHANGED","INVALID_COMPOSITION"].includes(d.code))) return unknown("RULES_CHANGED");
  const basis=state.bases[id];
  const assigned=state.assignments.filter(a=>a.plan===id);
  if (kind==="write" && stage) {
    const owner=assignment(state,input);
    if (!owns(owner,input) || stale(state,owner) || owner.localRevision!==doc.revision) return blocked("NOT_OWNER");
    const eligibility=await inspect(env,{...input,action:"write"},snap,{replace:true,target:stage,coordinated:true});
    const choice=eligibility.stages?.find(s=>s.stage===stage);
    if (choice?.status!=="READY") return choice?{status:choice.status,reasons:choice.reasons}:eligibility;
    const change=await captureChanges(lock,()=>operation(api,kind,input));
    const text=afterText(change,doc.path);
    const updated=api.parse(text);
    if (!updated.plan || updated.diagnostics.length || revision(text)!==change.result.revision) return blocked("INVALID_EDIT");
    const before=plan.stages.find(s=>s.id===stage), next=updated.plan.stages.find(s=>s.id===stage);
    let edit;
    try { edit=prepareEdit({before:doc.text,after:text,stage:before,delivery:plan.strategy.delivery}); }
    catch { return blocked("OUTSIDE_STAGE"); }
    const result={rowDigest:stageDigest(updated.plan,next)};
    if (edit.deliveryChange) {
      const out=await verifiedResult(env,input,{...doc,text,revision:revision(text)},updated.plan,[next]);
      if (out.status!=="READY") return out;
      const guard=change.guard;
      change.guard=token=>{guard?.(token);out.guard();};
      result.stageDigest=result.rowDigest;
    }
    return {change,plan:id,stage,localRevision:revision(text),exclusive:false,result};
  }
  const allowed=await permission(env,input,"coordinator",kind,doc.revision);
  if (allowed.status!=="READY") return allowed;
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
    return {change,plan:id,localRevision:revision(text),exclusive:true};
  }
  if (!basis || basis.suspended || basis.revision!==doc.revision || diagnostics.length) return blocked("BASIS_REQUIRED");
  const reviewed=await reviewBasis(env,input,doc,plan);
  if (reviewed.status!=="READY") return reviewed;
  if (kind==="complete") {
    const accepted=await checkTransition(env,input,plan,"complete",doc.revision);
    if (accepted.status!=="READY") return accepted;
    if (input.dryRun) return api.complete(id,input);
  }
  const change=await captureChanges(lock,()=>operation(api,kind,input));
  if (reviewed.guard) {
    const guard=change.guard;
    change.guard=token=>{guard?.(token);reviewed.guard();};
  }
  const {path,revision:localRevision}=change.result;
  const status=kind==="complete"?"completed":change.result.status;
  return {change,plan:id,exclusive:true,localRevision,result:{path},
    effect:{basis:{...basis,status,revision:localRevision}}};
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
    const {change,digest,migrated,localRevision,text}=result;
    if (id!==doc.id || (migrated ? classifyPlan(snap,id,doc.path)!=="legacy" : !state.tracked.includes(id)))
      return unknown("MIGRATION_DENIED");
    const allowed=await permission(env,input,"coordinator","migrate",digest);
    if (allowed.status!=="READY") return allowed;
    const resolved=env.api.resolveDocument(text);
    const {parsed}=resolved;
    const restriction=creationRestriction(resolved);
    if (restriction) return blocked(restriction);
    if (!parsed.plan || parsed.plan.id!==id) return blocked("INVALID_MIGRATION");
    if (parsed.plan.schemaVersion===4 && (snap.protocol!==2 || doc.schemaVersion===2)) return blocked("UPGRADE_REQUIRED");
    const original=state.bases[id];
    const proposed=describeBasis(env,parsed.plan,localRevision,true);
    if (original && (original.status!==proposed.status || original.stages.some(s=>
      ["Committed","Merged","Accepted"].includes(s.status) &&
      !proposed.stages.some(t=>t.id===s.id && t.digest===s.digest)))) return blocked("DELIVERY_HISTORY");
    if (preview) return success({scope:snap.scope,version:snap.version,digest,localRevision,
      categoryRestrictionRemoved:doc.schemaVersion===3 && parsed.plan.schemaVersion===4,files:change.files.map(f=>f.path),composition:parsed.plan.composition,text});
    if (digest!==input.digest) return blocked("STALE_PREVIEW");
    const review=await checkTransition(env,input,parsed.plan,"publish",localRevision);
    if (review.status!=="READY") return review;
    // Отложить открытие до явной публикации. При пересмотре сохраняем
    // ранее принятые строки, включая доказательства до смены процесса.
    const basis={...proposed,suspended:true,stages:original?.stages??(migrated?proposed.stages:[])};
    return {change,plan:id,localRevision,exclusive:true,effect:{migrated,track:true,basis},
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

export function service(base,guards) {
  async function run(kind,request) {
    let scope;
    try {
      const input=structuredClone(request);
      if (kind==="enroll") return await enroll(base,input);
      const env=environment(base);
      scope=env.binding.source;
      if (input.project && input.project!==env.project) return blocked("WRONG_PROJECT");
      if (kind==="upgrade") return await upgrade(env,input);
      if (kind==="available" || kind==="assignments") return await query(env,input,kind,guards);
      if (kind==="publishBasis") return await publishBasis(env,input);
      if (["claim","assign","handoff","release"].includes(kind)) return await assign(env,kind,input);
      if (kind==="recover") return await (await import("./managed-write.mjs")).recover(env,input);
      if (kind==="previewComposition" || kind==="applyComposition") return await migrate(env,input,kind==="previewComposition");
      const data=kind==="write"?normalized(input):input;
      return await writeManaged(env,kind,data,(snap,lock)=>prepare(env,kind,data,snap,lock));
    } catch (error) {
      const code=/^[A-Z_]+$/.test(error.message)?error.message:"UNAVAILABLE";
      return {scope,...unknown(code)};
    }
  }
  const methods=["upgrade","enroll","assignments","available","publishBasis","claim","assign","handoff","release","write","recover",
    "transition","complete","createComposed","previewComposition","applyComposition","migrate"];
  return Object.fromEntries(methods.map(kind=>[kind,input=>run(kind,input)]));
}

export function connectApi(base) {
  const {root,api}=base;
  const managed=service(base);
  function bound() {
    try { return !!readBinding(root); }
    catch { return true; }
  }
  function mutation(kind,key,options,execute) {
    if (bound()) return managed[kind]({...options,plan:key});
    if (options?.composition || kind==="createComposed" && options?.schemaVersion!==undefined) return blocked("ENROLL_REQUIRED");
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
    if (verified && !bound()) return api.verifiedNext(key,opts.evidence,retainGuards);
    if (!key && verified) {
      const failed=reason=>({next:null,partial:true,candidates:[],unavailable:[],...unknown(reason)});
      try {
        const env=environment(base), snap=await env.registry.read(env.project);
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
            ? await inspect(env,{...opts,plan:id,evidence,action:"claim"},snap,{guards})
            : await legacyRead(doc,()=>api.verifiedNext(id,evidence));
          if ((await env.registry.read(env.project)).digest!==snap.digest) return failed("STALE_SNAPSHOT");
          if (choice.status==="UNKNOWN") return failed(choice.reasons?.[0]??choice.reason??"INPUT_CHANGED");
          for (const stage of choice.stages??[choice]) (stage.status==="READY"?candidates:unavailable).push(stage);
          if (choice.next) first??=choice;
        }
        for (const guard of guards) guard();
        env.guard();
        if (before.digest!==catalogNow().digest || (file && raw!==read(root,opts.evidence)))
          return failed("INPUT_CHANGED");
        return {...(first??{next:null,...blocked("NO_ELIGIBLE_STAGE")}),partial:false,candidates,unavailable};
      } catch { return failed("INCOMPLETE_CATALOG"); }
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
    if (!bound())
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
  const connected = {...api,builder:builder(base),managed,acceptance,
    next:(key,options)=>selection(key,options),
    verifiedNext:(key,evidence,options)=>selection(key,{...options,evidence},true),
    eligibility:(key,stage,evidence,options)=>bound()
      ?choice(key,stage,{...options,evidence}):api.eligibility(key,stage,evidence),
    context:(key,stage,options)=>context(key,stage,options,false),
    verifiedContext:(key,stage,options)=>context(key,stage,options,true),
    writeAssigned:(key,a,o)=>bound()?blocked("ASSIGNMENT_REQUIRED"):api.writeAssigned(key,a,o),
    create:o=>mutation("createComposed",undefined,o,()=>api.create(o)),
    write:(key,o)=>mutation("write",key,o,()=>api.write(key,o)),
    migrate:(key,o)=>mutation("migrate",key,o,()=>api.migrate(key,o)),
    transition:(key,action,o)=>mutation("transition",key,{...o,action},()=>api.transition(key,action,o)),
    complete:(key,o)=>mutation("complete",key,o,()=>api.complete(key,o)),
  };
  return {...connected,workspace:workspace(base,connected,guards=>({
    available:service(base,guards).available,
    legacy:plan=>selection(plan,{},true,guards),
  }))};
}
