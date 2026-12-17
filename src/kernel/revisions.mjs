import {caseSensitiveRoot} from "./project.mjs";
import {leaseScope} from "./decision/reservation.mjs";
import {checkRegistry,initialRegistry,registryView,leaseTransition,guardPlan,recordAttempts,policyTransition} from "./decision/registry.mjs";
import {pathParts,safe} from "../config/roots.mjs";
import {localRevisionSource} from "./store.mjs";
import {operationKey,pendingConflict} from "./operations.mjs";
import {digest,operationFingerprint,sha256} from "./hash.mjs";
export {coreEvent} from "./events.mjs";

const ready=value=>({status:"READY",value});
const failure=(code,status="BLOCKED")=>({status,reasons:[{code,message:code}]});
class StateError extends Error {
  constructor(code,status) {super(code);this.result=failure(code,status);}
}
function check(condition,code="INVALID_REQUEST",status) {
  if(!condition) throw new StateError(code,status);
}
const hash=v=>typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
const object=v=>v!==null && typeof v==="object" && [Object.prototype,null].includes(Object.getPrototypeOf(v));
const text=v=>typeof v==="string" && v.trim().length>0;
const opId=v=>typeof v==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/.test(v);
const same=(a,b)=>digest(a)===digest(b);
const change=({project,store,id})=>({project,store,id});
const projectView=({version,policyRevision,policyHash,data})=>({version,policyRevision,policyHash,data});
const closed=plan=>["completed","cancelled","superseded"].includes(plan.status);

function validPath(path) {
  try {
    pathParts(path);
    return !/[\x00-\x1f\x7f]/.test(path);
  } catch {return false;}
}
function encode(files) {
  check(object(files));
  return Object.fromEntries(Object.entries(files).map(([path,value])=>{
    check(validPath(path) && (typeof value==="string" || value instanceof Uint8Array),"INVALID_SNAPSHOT");
    return [path,Buffer.from(value).toString("base64")];
  }));
}
function entries(encoded) {
  return Object.keys(encoded).sort().map(path=>({path,sha256:sha256(Buffer.from(encoded[path],"base64"))}));
}
export function snapshotEntries({before,after}) {
  return {before:entries(encode(before)),after:entries(encode(after))};
}

function snapshot(state,link) {
  check(hash(link?.sha256) && link.ref==="sha256:"+link.sha256,"SNAPSHOT_LINK");
  const saved=state.snapshots[link.sha256];
  check(saved,"SNAPSHOT_MISSING","UNKNOWN");
  check(digest(saved)===link.sha256,"SNAPSHOT_CORRUPT");
  return saved;
}
function verifyFiles(state,{snapshot:link,before,after}) {
  const saved=snapshot(state,link);
  for(const [manifest,files] of [[before,saved.before],[after,saved.after]]) {
    check(Array.isArray(manifest) && manifest.every(e=>validPath(e?.path) && hash(e.sha256)) &&
      same([...manifest].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),entries(files)),"SNAPSHOT_MISMATCH");
  }
}

// Номер можно выделять только при непрерывной цепочке регистраций.
// Следы в любом журнале исключают повторный старт с поколения 1.
function checkedPlan(state,key) {
  const valid=condition=>check(condition,"REGISTRATION_LOST","UNKNOWN");
  const plan=Object.hasOwn(state.changes,key.id)?state.changes[key.id]:undefined;
  const last=plan?.stamp.generation??0;
  if(plan) valid(Number.isSafeInteger(last) && last>0 && same(change(plan.stamp),change(key)));
  const registered=new Set();
  for(const [domain,journal] of [["registration",state.registrations],["plan",state.plan],["lease",state.lease]]) {
    for(const [id,{stamp,request}] of Object.entries(journal)) {
      if(stamp.id!==key.id && request.expected.id!==key.id) continue;
      const generation=stamp.generation;
      valid(same(change(stamp),change(key)) && same(change(request.expected),change(key)) &&
        Number.isSafeInteger(generation) && generation>0 && generation<=last &&
        id===operationKey(stamp,request.operationId,domain));
      if(domain==="registration") {
        valid(!registered.has(generation) && request.expected.lastGeneration===generation-1 &&
          state.plan[operationKey(stamp,request.operationId,"plan")]?.stamp.generation===generation);
        registered.add(generation);
      }
    }
  }
  valid(registered.size===last);
  return plan;
}

function lookup(state,key) {
  const plan=checkedPlan(state,key);
  const lastGeneration=plan?.stamp.generation??0;
  return {...change(key),policyRevision:state.policyRevision,lastGeneration,
    activeGeneration:plan && !closed(plan)?lastGeneration:null};
}

function current(state,key) {
  const plan=checkedPlan(state,key);
  check(plan,"PLAN_MISSING","UNKNOWN");
  check(key.generation===plan.stamp.generation,"STALE_GENERATION");
  return {...plan.stamp,policyRevision:state.policyRevision};
}

function register(state,req) {
  const {expected,operationId,snapshot,intent}=req;
  const id=operationKey(expected,operationId,"registration");
  const fingerprint=operationFingerprint("registration",req);
  const actual=lookup(state,expected);
  const prior=state.registrations[id];
  if(prior) {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    verifyFiles(state,req);
    return prior.stamp;
  }
  check(!state.registry.pending,"REGISTRY_FROZEN");
  check(same(expected,actual) && actual.activeGeneration===null,"STALE_REGISTRATION");
  check(hash(intent),"INVALID_INTENT");
  verifyFiles(state,req);
  check(!pendingConflict(state,expected),"RECOVERY_REQUIRED","UNKNOWN");
  const stamp={...change(expected),generation:actual.lastGeneration+1,
    revision:1,intent,stateVersion:1,policyRevision:actual.policyRevision};
  state.changes[expected.id]={stamp,status:"preparing",events:[],snapshot};
  state.registrations[id]={fingerprint,request:req,stamp};
  state.plan[operationKey(stamp,operationId,"plan")]={phase:"preparing",stamp,request:req};
  return stamp;
}

const allowed={
  prepare:["preparing"],activate:["draft"],revise:["draft","active"],
  begin:["active"],finish:["active"],lease:["active"],complete:["active"],
  cancel:["draft","active"],supersede:["draft","active"],
  review:["draft","active"],verify:["draft","active"],deliver:["active"],accept:["active"],
  record:["draft","active"]
};

function validateEvents(request,events) {
  check(Array.isArray(events) && events.length>0,"INVALID_EVENTS");
  events.forEach((event,index)=>{
    check(object(event) && typeof event.type==="string","INVALID_EVENT");
    const {digest:fingerprint,...contents}=event;
    check(same(event.expected,request.expected) && event.operationId===request.operationId &&
      event.subject===request.expected.id && text(event.actor) && fingerprint===digest(contents) &&
      Object.hasOwn(allowed,event.type) && (!index || event.type==="record"),"INVALID_EVENT");
  });
  const primary=events[0];
  if(primary.type==="revise" || primary.type==="activate" && primary.intent!==undefined) check(hash(primary.intent),"INVALID_INTENT");
  if(primary.type==="complete") check(text(primary.receipt?.id) && hash(primary.receipt.sha256),"INVALID_RECEIPT");
  return primary;
}

function applyEvents(plan,stamp,events) {
  const {type,intent,receipt}=events[0];
  if(type!=="lease") {
    stamp.stateVersion++;
    if(type==="revise" || type==="activate" && intent!==undefined && intent!==stamp.intent) {
      stamp.revision++;
      stamp.intent=intent;
    }
    const statuses={prepare:"draft",activate:"active",complete:"completed",cancel:"cancelled",supersede:"superseded"};
    plan.status=statuses[type]??plan.status;
    if(type==="complete") plan.receipt=receipt;
    plan.stamp=stamp;
    plan.events.push(...events);
  }
  return stamp;
}

function transition(state,request,events,start,proof,now,context) {
  const {expected,operationId,effect,projectChange}=request;
  const event=validateEvents(request,events);
  const domain=event.type==="lease"?"lease":"plan";
  const journal=state[domain];
  const id=operationKey(expected,operationId,domain);
  const prior=journal[id];
  const fingerprint=operationFingerprint(domain,request,events);
  if(prior?.phase==="done") {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    check(!start,"EFFECT_ALREADY_STARTED");
    check(prior.result.status==="READY","EFFECT_REJECTED");
    return prior.stamp;
  }
  const stamp=current(state,expected);
  check(same(stamp,expected),"STALE_REVISION");
  const plan=state.changes[expected.id];
  check(allowed[event.type].includes(plan.status),"INVALID_PLAN_STATUS");
  if(projectChange) check(projectChange.version===state.version && object(projectChange.data),"STALE_PROJECT");
  if(proof?.recoveryLease) check(prior && request.lease && effect && proof.status==="READY","INVALID_RECOVERY");
  if(!prior || proof?.status!=="BLOCKED") guardPlan(state,request,event,now,context,start,prior,proof?.recoveryLease);
  const paths=effect?.paths??event.paths;
  check(paths===undefined || Array.isArray(paths) && paths.every(validPath),"INVALID_SCOPE");
  if(!prior || prior.phase==="preparing") check(!proof,"UNEXPECTED_PROOF");
  if(prior?.phase==="preparing") {
    check(event.type==="prepare" && !start && !effect && request.digest===prior.request.digest,"OPERATION_CONFLICT");
    verifyFiles(state,prior.request);
  } else if(prior) {
    check(prior.fingerprint===fingerprint,"OPERATION_CONFLICT");
    check(!start,"OUTCOME_UNKNOWN","UNKNOWN");
    verifyFiles(state,effect);
    check(proof && proof.status!=="UNKNOWN","OUTCOME_UNKNOWN","UNKNOWN");
    check(proof.operationId===operationId && proof.digest===request.digest &&
      hash(proof.sha256) && ["READY","BLOCKED"].includes(proof.status),"INVALID_PROOF");
  } else {
    check(event.type!=="prepare","OPERATION_CONFLICT");
    check(!pendingConflict(state,expected,paths),"RECOVERY_REQUIRED","UNKNOWN");
    check(start===Boolean(effect),"EFFECT_INTENT_REQUIRED");
    if(start) {
      check(typeof effect.external==="boolean" && !projectChange,"INVALID_EFFECT");
      verifyFiles(state,effect);
      if(paths?.length) for(const {path} of [...effect.before,...effect.after])
        check(paths.some(p=>path===p||path.startsWith(p+"/")),"INVALID_SCOPE");
      journal[id]={phase:effect.external?"external":"pending",stamp,request,events,fingerprint,paths};
      return stamp;
    }
  }
  const status=proof?.status==="BLOCKED"?"BLOCKED":"READY";
  if(status==="READY") {
    if(projectChange) state.data=projectChange.data;
    recordAttempts(state,event,check);
    applyEvents(plan,stamp,events);
  }
  const result={version:1,status,operationId,digest:request.digest,stamp,
    reasons:status==="READY"?[]:failure("EFFECT_REJECTED").reasons,
    ...(event.type==="complete" && status==="READY" && {receipt:event.receipt})};
  journal[id]={phase:"done",stamp,request,events,fingerprint,result,...(proof && {proof})};
  return status==="READY"?stamp:failure("EFFECT_REJECTED");
}

// Единственная точка записи проекта. После проигранной гонки решение
// вычисляется заново на новом снимке, включая проверку версии и статуса.
// Обрыв связи не повторяет запись, исход запрашивается отдельно по ID.
/**
 * @param {import("./types.js").StateClientOptions} options
 * @returns {import("./types.js").StateClient}
 */
export function createStateClient({root,project,store,source,shared=false,coordination,policyHash}) {
  const required=shared || coordination?.registry==="shared" || source!==undefined;
  let backend=source;
  const context={
    check,current,shared:source!=null,
    caseSensitive:()=>caseSensitiveRoot(root)===true && (coordination?.registry==="local"||source?.caseSensitive===true),
    settings:(state,link)=>snapshot(state,link).choice.effective?.coordination,
    completePaths:paths=>Array.isArray(paths)&&paths.length&&paths.every(path=>{
      try {return validPath(path)&&Boolean(safe(root,path));} catch {return false;}
    }),
    scope(state,plan,unit,event) {
      const current=event??plan.events.findLast(e=>e.type==="activate"||e.type==="revise");
      check(current?.snapshot,"REVISION_SNAPSHOT","UNKNOWN");
      const graph=snapshot(state,current.snapshot).choice.effective?.graph;
      return leaseScope(graph,unit,state.registry.coordination.exclusivity,check,path=>safe(root,path));
    }
  };
  async function access(key,write,run,verify,timed=false) {
    try {
      check(policyHash!==undefined,"POLICY_UNCONFIRMED","UNKNOWN");
      check(text(project) && text(store) && hash(policyHash),"INVALID_BINDING");
      if(key!==null) check(key?.project===project && key.store===store && typeof key.id==="string" &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key.id),"INVALID_BINDING");
      if(!required) backend??=localRevisionSource(root);
      check(backend,"STATE_UNAVAILABLE","UNKNOWN");
      for(let attempt=0;attempt<4;attempt++) {
        const raw=await backend.read();
        if(raw!==null) check(object(raw?.state) && raw.checksum===digest(raw.state),"JOURNAL_CORRUPT","UNKNOWN");
        const state=raw===null?{format:1,project,store,version:0,policyRevision:1,policyHash,
          registry:initialRegistry(coordination,check),data:{},snapshots:{},changes:{},registrations:{},plan:{},lease:{}}:structuredClone(raw.state);
        check(state.format===1 && project===state.project && store===state.store,"INVALID_BINDING");
        check(state.policyHash===policyHash,"POLICY_CHANGED");
        checkRegistry(state,coordination,check);
        let value,prepared=false;
        // Общее наблюдение сохраняется отдельно от проекта. Даже отказ
        // или исключение при проверке входов не должны откатить границу.
        function observe(now,floor) {
          check(Number.isSafeInteger(now)&&now>=0,"CLOCK_UNKNOWN","UNKNOWN");
          check(now>=floor,"CLOCK_ROLLBACK","UNKNOWN");
          const observed=backend.observeTime(now,floor);
          check(observed!==false,"CLOCK_ROLLBACK","UNKNOWN");
          check(observed===true,"CLOCK_UNKNOWN","UNKNOWN");
          return now;
        }
        function prepare(now) {
          check(!prepared,"STATE_UNAVAILABLE","UNKNOWN");
          prepared=true;
          if(timed) {
            observe(now,state.registry.observed);
            if(verify) {
              let guard;
              try {guard=verify();}
              finally {now=observe(backend.time(),now);}
              if(guard?.status!=="READY") {
                value=guard?.reasons?guard:failure("INPUT_UNAVAILABLE","UNKNOWN");
                return null;
              }
            }
          }
          value=run(state,raw===null,now);
          if(!write || raw!==null && raw.checksum===digest(state)) return null;
          state.version++;
          state.registryDigest=digest(state.registry);
          const next=JSON.parse(JSON.stringify(state));
          return {checksum:digest(next),state:next};
        }
        const expected=raw?.checksum??null;
        let saved;
        if(timed) {
          check(typeof backend.time==="function"&&typeof backend.observeTime==="function"&&typeof backend.compareAndSwapTimed==="function",
            "CONDITIONAL_TIME_REQUIRED","UNKNOWN");
          if(!write) {
            prepare(await backend.time());
            return ready(value);
          }
          saved=await backend.compareAndSwapTimed(expected,prepare);
        } else {
          const next=prepare();
          if(!next) return ready(value);
          const guard=verify?.();
          if(verify && guard?.status!=="READY") return guard?.reasons?guard:failure("INPUT_UNAVAILABLE","UNKNOWN");
          saved=await backend.compareAndSwap(expected,next);
        }
        if(saved===true && prepared) return ["BLOCKED","UNKNOWN"].includes(value?.status)?value:ready(value);
        check(saved===false,"STATE_UNAVAILABLE","UNKNOWN");
      }
      return failure("STATE_BUSY","UNKNOWN");
    } catch(error) {
      return error instanceof StateError?error.result:failure("STATE_UNAVAILABLE","UNKNOWN");
    }
  }
  function operation(input,run,events,proof,verify) {
    let req,records,evidence;
    try {[req,records,evidence]=structuredClone([input,events,proof]);}
    catch {return Promise.resolve(failure("INVALID_REQUEST"));}
    const timed=Boolean(coordination && (req?.lease ||
      ["begin","finish","revise","accept","complete","cancel","supersede"].includes(records?.[0]?.type)));
    return access(req?.expected,true,(state,fresh,now)=>{
      check(opId(req?.operationId) && hash(req.digest));
      return run(state,req,records,evidence,now,context);
    },verify,timed);
  }
  return {
    shared:source!=null,
    registry(identity) {
      const owner=structuredClone(identity);
      return {
        read:()=>access(null,false,(state,fresh,now)=>registryView(state,now,check),undefined,true),
        transition(input) {
          const cmd=structuredClone(input);
          return access(cmd?.expected,true,(state,fresh,now)=>{
            check(opId(cmd?.operationId));
            return leaseTransition(state,now,cmd,owner,context);
          },undefined,true);
        },
        outcome:(key,id)=>access(key,false,state=>{
          check(opId(id));
          const lease=state.lease[operationKey(key,id,"lease")]?.result?.lease;
          check(lease,"OPERATION_NOT_FOUND","UNKNOWN");
          return lease;
        }),
        async switchPolicy(input) {
          const request=structuredClone(input);
          const step=freeze=>access(null,true,(state,fresh,now)=>{
            check(opId(request?.operationId)&&hash(request.policyHash),"INVALID_POLICY");
            return policyTransition(state,now,request,context,freeze);
          },undefined,true);
          const result=await step(true);
          return result.status==="READY"&&result.value.draining?step(false):result;
        }
      };
    },
    project:()=>access(null,false,projectView),
    setPolicy:(version,nextHash,data)=>access(null,true,(state,fresh)=>{
      check(!state.registry.pending,"REGISTRY_FROZEN");
      check(version===state.version,"STALE_PROJECT");
      check(hash(nextHash) && (data===undefined || object(data)),"INVALID_POLICY");
      check(!pendingConflict(state,{}),"RECOVERY_REQUIRED","UNKNOWN");
      if(!fresh && nextHash===state.policyHash && (data===undefined || same(data,state.data))) return projectView(state);
      if(data!==undefined) state.data=data;
      if(nextHash!==state.policyHash) {
        state.policyHash=nextHash;
        state.policyRevision++;
      }
      return {...projectView(state),version:state.version+1};
    }),
    saveSnapshot:({before,after,choice})=>access(null,true,state=>{
      check(object(choice),"INVALID_SNAPSHOT");
      const saved={before:encode(before),after:encode(after),choice};
      const checksum=digest(saved);
      state.snapshots[checksum]=saved;
      return {ref:"sha256:"+checksum,sha256:checksum};
    }),
    snapshot:link=>access(null,false,state=>snapshot(state,link)),
    lookup:key=>access(key,false,state=>lookup(state,key)),
    register:req=>operation(req,register),
    registration:(key,id)=>access(key,false,state=>{
      const row=state.registrations[operationKey(key,id,"registration")];
      check(row,"REGISTRATION_MISSING","UNKNOWN");
      verifyFiles(state,row.request);
      return {request:row.request,stamp:row.stamp};
    }),
    read:key=>access(key,false,state=>current(state,key)),
    inspect:key=>access(key,false,state=>{
      const stamp=current(state,key);
      const pending=[...Object.values(state.plan),...Object.values(state.lease)]
        .filter(row=>row.stamp.id===key.id && row.phase!=="done");
      return {...state.changes[key.id],stamp,pending};
    }),
    start:(req,events)=>operation(req,(state,request,records,proof,now,ctx)=>transition(state,request,records,true,proof,now,ctx),events),
    commit:(req,events,proof,verify)=>operation(req,(state,request,records,evidence,now,ctx)=>transition(state,request,records,false,evidence,now,ctx),events,proof,verify),
    outcome:(key,id,domain="plan")=>access(key,false,state=>{
      check(["plan","lease"].includes(domain) && opId(id));
      const row=state[domain][operationKey(key,id,domain)];
      check(row?.phase==="done",row?"OUTCOME_UNKNOWN":"OPERATION_NOT_FOUND","UNKNOWN");
      return row.result;
    })
  };
}
