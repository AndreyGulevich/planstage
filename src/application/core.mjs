import {realpathSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {read} from "../storage/transactions.mjs";
import {catalog,load,render,revisions,validId} from "../kernel/document.mjs";
import {digest,sha256,intentOf,failure} from "../kernel/hash.mjs";
import {transact,recover,unfinished} from "../kernel/store.mjs";
import {planningStatus,evaluateWorkspace} from "../kernel/planning/index.mjs";
import {decide,registerAssignment,deliveryDecision,transferOwnership} from "../kernel/decision/index.mjs";
import * as clients from "../kernel/clients.mjs";
import {createExtensions} from "../kernel/extensions.mjs";
import {evidenceInputs} from "../kernel/decision/common.mjs";
import {agentContext} from "../kernel/context.mjs";
import {createMigration} from "../kernel/legacy/index.mjs";
import {runChecks,checkTypes} from "../kernel/checks.mjs";
import {settings,context,identity,configPath,seal,receiptPath,isLocalOwner} from "../kernel/project.mjs";
import {creates,actionFor,advance,actions} from "../kernel/lifecycle.mjs";

const ok={version:1,status:"READY",reasons:[]};
const summarize=({plan,revisions})=>({id:plan.id,project:plan.project,generation:plan.generation,title:plan.title,
  goal:plan.goal,status:plan.status,layout:plan.layout,schema:plan.schema,workflow:plan.workflow,revisions,
  total:plan.units.length,done:plan.units.filter(u=>u.progress==="done").length});
const requiredPreparation=new Set(["begin","finish","claim","assign","resume","activate","accept","complete","deliver"]);
const hooks={create:["beforeCreate","afterCreate"],begin:["beforeStage"],finish:[null,"afterStage"],
  review:["beforeReview","afterApproval"],verify:["beforeVerification"],deliver:[null,"afterDelivery"],
  accept:["beforeAcceptance","afterAcceptance"],complete:["beforeComplete","afterComplete"],archive:[null,"afterArchive"]};

async function safeCall(run) {
  try {return await run();}
  catch(error) {
    const code=/^[A-Z][A-Z_]+$/.test(error?.message)?error.message:"INVALID_INPUT";
    const unknown=["IDENTITY_REQUIRED","JOURNAL_CORRUPT","BUSY","LOCAL_STATE_INVALID","LOCK_LOST","TRUSTED_POLICY_REQUIRED"];
    return failure(code,unknown.includes(code)?"UNKNOWN":"BLOCKED");
  }
}

async function attachWorkspace(ctx,options) {
  if(!options.workspace) return;
  const {plan,actor,now}=ctx;
  let observed;
  try {observed=await options.workspace(structuredClone({plan,actor}));}
  catch {observed=failure("WORKSPACE_UNKNOWN","UNKNOWN");}
  if(!observed || observed.status && observed.status!=="READY") {
    ctx.workspace=observed??failure("WORKSPACE_UNKNOWN","UNKNOWN");
    return;
  }
  const subject={project:plan.project,plan:plan.id,kind:"plan",id:plan.id};
  const evaluate=target=>evaluateWorkspace({...observed,subject:target,now});
  const base=evaluate(subject);
  const individual=new Map();
  for(const item of plan.units) individual.set(item.id,evaluate({...subject,id:item.id,kind:item.kind}));
  const combine=items=>{
    const verdicts=[base,...items.map(id=>individual.get(id)).filter(Boolean)];
    const failed=verdicts.find(v=>v.status==="BLOCKED")??verdicts.find(v=>v.status!=="READY");
    return {...(failed??base),fingerprint:digest(verdicts.map(v=>v.fingerprint)),
      basis:verdicts.flatMap(v=>v.basis??[]),reasons:verdicts.flatMap(v=>v.reasons)};
  };
  ctx.workspaceFor=unit=>{
    if(!unit) return combine(plan.units.filter(u=>!u.retired&&u.required!==false).map(u=>u.id));
    const subjects=[];
    let id=unit;
    while(id && !subjects.includes(id)) {
      subjects.push(id);
      id=plan.units.find(u=>u.id===id)?.parent;
    }
    return combine(subjects);
  };
  ctx.workspace=ctx.workspaceFor(ctx.unit);
}

function permission(ctx,input) {
  const {plan,planning,policy,facts}=ctx;
  const {action,unit}=input;
  if(ctx.restriction) return ctx.restriction;
  if(ctx.admission && ctx.admission.status!=="READY") return ctx.admission;
  if(creates(action) && policy.coordination?.mode==="single-owner" &&
    (ctx.actor.kind==="agent"||ctx.actor.principal&&ctx.actor.principal!==ctx.actor.id)) return failure("OWNER_REQUIRED");
  if(requiredPreparation.has(action) && planning.status!=="READY" && (action!=="resume"||unit)) return planning;
  const workspace=ctx.workspaceFor?.(unit)??ctx.workspace;
  if(workspace && workspace.status!=="READY" && requiredPreparation.has(action)) return workspace;
  if(policy.checks?.policy==="strict" && ctx.checkView.view.status!=="READY" && ["complete","accept","verify"].includes(action))
    return ctx.checkView.view;
  if(["complete","accept"].includes(action) && ctx.checkView.keys.some(k=>k.required) && facts.checks?.status!=="READY")
    return facts.checks??failure("CHECK_REQUIRED","UNKNOWN");
  if(["complete","accept"].includes(action)) for(const sync of planning.sync) {
    if((action==="complete"||sync.mode==="acceptance") && ctx.syncIssues.has(sync.id)) return ctx.syncIssues.get(sync.id);
  }
  if(action==="complete" && planning.sync.some(row=>row.state!=="synchronized"))
    return {...failure("SYNC_PENDING"),sync:planning.sync};
  if(plan.units.find(u=>u.id===unit)?.retired && action!=="release") return failure("UNIT_RETIRED");
  return decide({...ctx,action:actionFor(input),unit});
}

function approval(ctx,input) {
  const {actor,plan,policy}=ctx;
  return {source:"user",id:actor.id,principal:actor.principal,independent:actor.independent,
    subject:input.unit??"plan",revision:intentOf(plan),result:ctx.facts.result,
    policyDigest:digest(policy),authorized:true,decision:input.decision??"approved",operationId:input.operationId};
}
function receipt(plan,ctx,input,manifest,decision) {
  const {policy,source,actor,facts}=ctx;
  const files=Object.entries(manifest).filter(([path])=>path.startsWith("docs/plans/")).map(([path,text])=>({
    path,before:Object.hasOwn(source.files,path)?sha256(source.files[path]):null,after:text===null?null:sha256(text)}));
  const evidence=digest(evidenceInputs(facts));
  const scope={project:plan.project,plan:plan.id,generation:plan.generation,revision:intentOf(plan),
    policyDigest:digest(policy),strategy:policy.delivery?.strategy??"none",files,evidence,actor:actor.id,operationId:input.operationId};
  return {version:1,...scope,decision:"accepted",preview:digest({scope,decision:decision.fingerprint}),
    from:source.revisions.files,to:revisions(plan,Object.fromEntries(Object.entries(manifest).filter(([,v])=>v!==null))).files,
    approvals:(facts.acceptances??facts.approvals??[]).map(r=>({id:r.id,source:r.source,subject:r.subject})),
    exceptions:(facts.exceptions??[]).map(e=>({id:e.id,condition:e.condition,kind:e.kind})),reason:input.reason??""};
}

async function assignment(ctx,input,options,files,expected) {
  const {policy,registryPath,registryRaw,facts,actor,plan}=ctx;
  const {unit,action,operationId}=input;
  let assignee;
  if(action==="assign") {
    const id=typeof input.assignee==="string"?input.assignee:input.assignee?.id;
    if(typeof id!=="string"||!id.trim() ||
        typeof input.assignee==="object"&&Object.keys(input.assignee).some(k=>k!=="id")) return failure("ASSIGNEE_ID_ONLY");
    const local=(policy.coordination?.identity??"local")==="local";
    assignee=options.resolveAssignee?await options.resolveAssignee({id,project:plan.project,unit,operationId}):
      local?{id,source:"local"}:undefined;
    if(!assignee || assignee.id!==id) return failure("ASSIGNEE_REQUIRED","UNKNOWN");
  }
  const expectedVersion=facts.registry?.version;
  const subject={unit,action,operationId,expectedVersion,assignee};
  const proposed=registerAssignment({...ctx,...subject});
  if(proposed.status!=="READY") return proposed;
  if(policy.coordination.registry==="local") {
    files[registryPath]=seal(proposed.registry);
    expected[registryPath]=registryRaw;
  } else {
    if(!options.registry) return failure("REGISTRY_MISSING","UNKNOWN");
    const request={...subject,project:plan.project,plan:plan.id,generation:plan.generation,
      assignee:assignee?.id,preview:digest({subject,actor,revision:ctx.source.revisions})};
    return {...ok,effect:()=>options.registry.apply(request)};
  }
  return ok;
}

async function prepare(ctx,input,options,root) {
  const {action,unit,operationId}=input;
  const {source,actor,policy,config,plan:before,facts,state}=ctx;
  const decision=permission(ctx,input);
  if(decision.status!=="READY") return decision;
  const next=advance(before,input,actor);
  if(next.status!=="READY") return next;
  const plan=next.plan;
  if(!plan.legacy) {
    const prepared=planningStatus({plan,policy,facts:ctx.planningFacts});
    if(prepared.structure.status!=="READY") return prepared.structure;
    if(["create","activate"].includes(action)&&prepared.status!=="READY") return prepared;
  }
  if(action==="follow-up"||action==="supersede") {
    const linked=load(root,input.previous??input.replacement);
    if(!linked||linked.plan.project!==plan.project) return failure("RELATED_PLAN_MISSING");
  }
  const assignmentAction=["claim","assign","release"].includes(action);
  const updates=!assignmentAction && action!=="verify";
  const files=updates?render(plan,source):{};
  const expected={...source?.files,[configPath]:config.raw};
  if(updates) {
    for(const path of Object.keys(files)) if(!Object.hasOwn(expected,path)) expected[path]=null;
    for(const path of Object.keys(source?.files??{})) if(!Object.hasOwn(files,path)) files[path]=null;
  }
  const result={id:plan.id,action,generation:plan.generation,plan,decision};
  const snapshot={policy,source:source?.revisions,config:config.raw,migration:config.migration,decision:decision.fingerprint,
    checks:ctx.checkView.digest,state:ctx.stateRaw,workspace:ctx.workspace?.fingerprint};
  let effect;
  if(assignmentAction) {
    const registered=await assignment(ctx,input,options,files,expected);
    if(registered.status!=="READY") return registered;
    effect=registered.effect;
  }
  if(config.authority && config.sealRaw===null) {
    expected[config.sealPath]=null;
    files[config.sealPath]=seal(config.authority);
  }
  if(creates(action) && config.raw===null && !config.migration.active) {
    expected[configPath]=null;
    files[configPath]=config.initial;
  }
  if(isLocalOwner(policy)) {
    if(creates(action) || action==="revise" || action==="reopen" || action==="activate" || action==="retire") {
      if(!creates(action) && state.owner?.id!==actor.id) return failure("NOT_OWNER");
      state.owner={id:actor.id,ownershipGeneration:state.owner?.ownershipGeneration??1,generation:plan.generation,revision:intentOf(plan),workspace:actor.workspace};
    }
  }
  if(action==="transfer") {
    const local=isLocalOwner(policy);
    if(actor.kind==="agent" || !validId(input.owner) || (local && actor.id!==state.owner?.id)) return failure("TRANSFER_DENIED");
    const successor=local?{id:input.owner,source:"local",workspace:actor.workspace}:facts.successor;
    if(successor?.id!==input.owner) return failure("SUCCESSOR_REQUIRED","UNKNOWN");
    const transfer=facts.transfer??(local?{authorized:true,from:actor.id,to:input.owner,decision:"approved",
      revision:intentOf(before),ownershipGeneration:state.owner.ownershipGeneration??1,policyDigest:digest(policy)}:undefined);
    const proposed=transferOwnership({...ctx,successor,reason:input.reason,facts:{...facts,transfer}});
    if(proposed.status!=="READY") return proposed;
    result.owner=proposed.owner;
    if(local) state.owner=proposed.owner;
    else if(options.commitTransfer) effect=()=>options.commitTransfer({plan:before,operationId,actor,transfer,owner:proposed.owner});
    else return failure("EXTERNAL_TRANSFER_REQUIRED","UNKNOWN");
  }
  if(action==="deliver") {
    const rule=policy.delivery;
    if(rule.strategy==="manual") {
      if(!input.reference?.trim() || !input.reason?.trim()) return failure("DELIVERY_REFERENCE_REQUIRED");
      const subject=unit??"plan";
      const proof={id:operationId,units:[subject],source:"manual",target:rule.target,project:plan.project,plan:plan.id,
        revision:intentOf(plan),policyDigest:digest(policy),authorized:true,complete:true,revoked:false,
        input:input.reference,output:input.reference,author:actor.id};
      state.deliveries=[...(state.deliveries??[]).filter(r=>!r.units.includes(subject)),proof];
    } else {
      const delivery=deliveryDecision({...ctx,unit});
      if(delivery.status!=="READY") return delivery;
      result.delivery=delivery;
    }
  }
  if(action==="review"||action==="accept") {
    if(actor.kind==="agent") return failure("VERIFIED_REPORT_REQUIRED");
    const key=action==="review"?"reviews":"approvals";
    const row=approval(ctx,input);
    if(!["approved","rejected"].includes(row.decision)) return failure("INVALID_DECISION");
    if(action==="review" || ["manual","automatic","independent","combined"].includes(policy.acceptance?.mode??"automatic")) {
      state[key]=[...(state[key]??[]).filter(s=>s.subject!==row.subject || s.id!==row.id),row];
    }
  }
  if(action==="verify") {
    if(ctx.checkView.view.status!=="READY") return ctx.checkView.view;
    for(const row of ctx.checkView.keys) if(row.required && (!row.key || typeof ctx.checks.runners?.[row.id]?.run!=="function"))
      return failure("RUNNER_MISSING","UNKNOWN",row.id);
    result.selection=ctx.checkView.view.selected;
    state.verification=operationId;
    effect=()=>runChecks(ctx.checks);
  }
  if(action==="complete") {
    const path=receiptPath(plan);
    if(read(root,path)!==null) return failure("RECEIPT_EXISTS");
    const proof=receipt(plan,ctx,input,files,decision);
    result.receipt=proof;
    files[path]=JSON.stringify({receipt:proof,checksum:digest(proof)},null,2)+"\n";
    expected[path]=null;
  }
  if(seal(state)!==ctx.stateRaw && (Object.keys(state).length || ctx.stateRaw!==null)) {
    files[ctx.statePath]=seal(state);
    expected[ctx.statePath]=ctx.stateRaw;
  }
  const [event,after]=hooks[action]??[];
  if(options.extensions && event) {
    const context={project:plan.project,operationId,actor,subject:decision.subject,revision:decision.revision,confirmed:input.confirmed};
    const proposed=await options.extensions.dispatch(event,context,true);
    if(proposed.status!=="READY") return proposed;
    if(proposed.effects.length) {
      result.before=proposed.effects;
      const run=effect;
      effect=async()=>{
        const status=await options.extensions.dispatch(event,context);
        return status.status!=="READY"||!run?status:run();
      };
    }
  }
  let post;
  if(options.extensions && after && input.decision!=="rejected") {
    const context={project:plan.project,operationId,actor,subject:decision.subject,revision:decision.revision,confirmed:input.confirmed};
    const proposed=await options.extensions.dispatch(after,context,true);
    if(proposed.status!=="READY") return proposed;
    if(proposed.effects.length) {
      result.after=proposed.effects;
      post=()=>options.extensions.dispatch(after,context);
    }
  }
  if(options.extensions) snapshot.extensions=options.extensions.list();
  const access={action,unit,plan:before,policyDigest:digest(policy),workspace:ctx.workspace?.fingerprint,
    config:files[configPath]??config.raw,checks:ctx.checkView.digest};
  return {result,files,expected,snapshot,effect,after:post,recordReport:action==="verify",access};
}

async function sync(ctx,input,preview) {
  const {plan,policy,planning,actor,planningFacts,requirements}=ctx;
  const delta=plan.requirements.find(d=>d.id===input.delta);
  const sync=planning.sync.find(d=>d.id===input.delta);
  if(!delta||!sync) return failure("DELTA_MISSING");
  if(!["active","draft"].includes(plan.status)) return failure("PLAN_INACTIVE");
  const check=sync.mode==="complete"?"complete":sync.mode==="delivery"?"deliver":"write";
  const allowed=decide({...ctx,action:check,unit:undefined});
  if(allowed.status!=="READY") return allowed;
  if(planning.status!=="READY") return planning;
  if(ctx.workspace && ctx.workspace.status!=="READY") return ctx.workspace;
  if(ctx.syncIssues.has(delta.id)) return ctx.syncIssues.get(delta.id);
  const accepted=ctx.facts.acceptances?.some(r=>r.subject==="plan" && r.authorized===true && !r.revoked &&
    r.policyDigest===digest(policy) && r.revision===intentOf(plan) && r.decision==="approved") &&
    permission(ctx,{action:"accept"}).status==="READY";
  const delivery=deliveryDecision({...ctx,unit:sync.stage});
  if(sync.mode==="delivery" && delivery.status!=="READY") return delivery;
  const finished=plan.units.some(u=>u.id===sync.stage && u.progress==="done");
  const event=sync.mode==="complete" || sync.mode==="manual" || (sync.mode==="acceptance" && accepted) ||
    (sync.mode==="stage" && finished) || (sync.mode==="delivery" && delivery.applicable && delivery.chosen?.length);
  if(!event && sync.state!=="due" && sync.state!=="synchronized") return failure("SYNC_PENDING");
  if(event) planningFacts.events={...planningFacts.events,[delta.id]:{mode:sync.mode,revision:sync.revision,confirmed:true}};
  const params={plan,policy,facts:planningFacts,actor,delta,operationId:input.operationId,digest:input.digest};
  return preview?requirements.preview(params):requirements.apply(params);
}

function detail(ctx,input) {
  const {plan,planning,source,policy,actor}=ctx;
  const eligible=plan.units.filter(u=>u.kind!=="group"&&!u.retired&&u.progress!=="done").map(u=>{
    const verdict=permission(ctx,{action:"begin",unit:u.id});
    return {id:u.id,title:u.title,status:verdict.status,reasons:verdict.reasons};
  });
  const priorities=new Map(plan.units.map(u=>[u.id,Number.isFinite(u.priority)?u.priority:0]));
  eligible.sort((a,b)=>priorities.get(b.id)-priorities.get(a.id));
  const result={...ok,plan,planning,markdown:source.files,history:plan.history??[],checkTypes,delivery:deliveryDecision(ctx),
    workspace:ctx.workspace,admission:ctx.admission,revisions:source.revisions,actor:actor.id,eligible,
    next:eligible.find(row=>row.status==="READY")??null,checks:ctx.checkView.view,
    completion:permission(ctx,{action:"complete"}),coordination:policy.coordination??{mode:"none"}};
  if(input.action==="next") {
    if(result.next) return {...ok,next:result.next};
    return {...failure("NO_ELIGIBLE_UNIT",eligible.some(e=>e.status==="UNKNOWN")?"UNKNOWN":"BLOCKED"),eligible};
  }
  if(input.action==="context") {
    const unit=plan.units.find(u=>u.id===(input.unit??result.next?.id));
    const admission=unit?permission(ctx,{action:"begin",unit:unit.id}):failure("NO_ELIGIBLE_UNIT");
    return agentContext(ctx,input,unit,admission);
  }
  return result;
}

/** @param {import("../kernel/types.js").CoreOptions} options
 *  @returns {import("../kernel/types.js").PlanStageCore} */
export function createPlanStageCore(options) {
  const root=realpathSync(options.root);
  const migration=Object.freeze(Object.fromEntries(["inspect","preview","apply","verify","rollback"].map(mode=>[
    mode,(input={})=>safeCall(async()=>{
      const actor=await identity(options,{project:options.project,action:"migrate",mode,operationId:input.operationId});
      if(actor.actions && !actor.actions.includes("migrate")) return failure("ACTION_DENIED");
      return createMigration({...options.migration,root,actor,project:options.project})[mode](input);
    })])));
  const extensions=options.extensions??createExtensions();
  async function tools({tool,mode,...input}) {
    if(tool==="migrate"&&["inspect","preview","apply","verify","rollback"].includes(mode))
      return migration[mode](input);
    if(tool==="clients"&&["list","preview","apply"].includes(mode))
      return mode==="list"?clients.list():clients[mode](root,input);
    if(tool==="extensions") {
      if(mode==="list") return {...ok,extensions:extensions.list()};
      if(mode==="validate") {
        const {policy}=settings(root,options);
        const missing=(policy.extensions?.required??[]).filter(id=>!extensions.inspect(id).enabled);
        return missing.length?{...failure("EXTENSION_REQUIRED","UNKNOWN"),missing}:extensions.validate();
      }
      if(["inspect","enable","disable"].includes(mode)) return extensions[mode](input.id,input.digest);
    }
    return failure("INVALID_TOOL");
  }
  const summaries=new Map();
  async function inspect(input={}) {
    const config=settings(root,options);
    const {project,policy}=config;
    const action=input.action??"list";
    if(action==="catalog") return {...ok,actions,policy,project,clients:clients.list().clients,
      extensions:extensions.list(),migrationWrite:Boolean(options.migration?.exclusive),
      capabilities:{desktop:false,registry:Boolean(options.registry),requirements:Object.keys(options.sources??{})}};
    if(action==="list"||action==="explore") {
      const term=(input.query??"").toLowerCase();
      const plans=catalog(root,summaries,summarize).filter(plan=>plan.project===project&&
        (!term||[plan.id,plan.title,plan.goal].some(t=>t.toLowerCase().includes(term))));
      return {...ok,project,plans,pending:unfinished(root,project),migration:config.migration};
    }
    if(action==="receipt") {
      const plan=load(root,input.id)?.plan;
      const generation=input.generation??plan?.generation;
      if(!plan||plan.project!==project||!Number.isSafeInteger(generation)) return failure("RECEIPT_MISSING");
      const data=JSON.parse(read(root,receiptPath(plan,generation))??"null");
      if(!data) return failure("RECEIPT_MISSING");
      const r=data.receipt;
      if(data.checksum!==digest(r)||r.project!==project||r.plan!==plan.id||r.generation!==generation)
        return failure("RECEIPT_MISMATCH");
      return {...ok,...data,historical:true};
    }
    const actor=await identity(options,{project,action,id:input.id});
    const ctx=await context(root,options,{...input,action:"status"},actor,config);
    if(ctx.status!=="READY") return ctx;
    await attachWorkspace(ctx,options);
    if(unfinished(root,project).length) ctx.restriction=failure("RECOVERY_REQUIRED","UNKNOWN");
    else if((policy.extensions?.required??[]).some(id=>!extensions.inspect(id).enabled))
      ctx.restriction=failure("EXTENSION_REQUIRED","UNKNOWN");
    else {
      const validation=extensions.validate();
      if(validation.status!=="READY") ctx.restriction=validation;
    }
    if(action==="evaluate") return actions.includes(input.operation)
      ?permission(ctx,{action:input.operation,unit:input.unit}):failure("INVALID_ACTION");
    if(action==="checks") return ctx.checkView.view;
    if(!["status","context","next","continue","history"].includes(action)) return failure("INVALID_ACTION");
    return detail(ctx,input);
  }
  function authorizeReplay(actor) {
    return async entry=>{
      if(!entry.access) return ok;
      const {plan,unit,action,policyDigest,workspace,config}=entry.access;
      const current=settings(root,options);
      const pending=["external","after","pending"].includes(entry.phase);
      const active=await identity(options,{project:entry.project,id:plan.id,operationId:entry.operationId,
        action:pending?action:"readAssignment"});
      if(digest(active)!==digest(actor)) return failure("IDENTITY_CHANGED");
      const scope={plan,unit,action:pending?action:"readAssignment",policy:current.policy,
        operationId:entry.operationId,id:plan.id,actor,now:new Date().toISOString()};
      if(!pending) {
        const response=await options.observe?.(structuredClone(scope));
        if(response?.status && response.status!=="READY") return response;
        const facts=response?.facts??response??{};
        if(facts.permissions?.readAssignment===false || facts.permissions?.read===false) return failure("PERMISSION_DENIED");
        return ok;
      }
      if(digest(current.policy)!==policyDigest || current.raw!==config && !(creates(action)&&current.raw===null))
        return failure("STALE_POLICY");
      const check=await context(root,options,scope,actor,current,structuredClone(plan));
      if(check.status!=="READY") return check;
      if(check.facts.permissions?.read===false) return failure("PERMISSION_DENIED");
      await attachWorkspace(check,options);
      if(workspace!==check.workspace?.fingerprint) return failure("WORKSPACE_CHANGED");
      if(entry.access.checks!==check.checkView.digest) return failure("CHECK_INPUT_CHANGED");
      if(entry.phase==="after" && action==="complete" && check.facts.permissions?.complete===false)
        return failure("PERMISSION_DENIED");
      // Применённый резерв подтверждает реестр. Повторно захватывать его нельзя.
      if(["claim","release","assign"].includes(action)) return decide({...check,action:"readAssignment",unit:undefined});
      return permission(check,{action,unit});
    };
  }
  async function change(input,preview) {
    if(!actions.includes(input.action) || ["actor","facts","policy","provider","project"].some(k=>Object.hasOwn(input,k)))
      return failure("INVALID_REQUEST");
    const config=settings(root,options);
    const {project}=config;
    if(!preview && (!input.operationId||!input.digest)) return failure("PREVIEW_REQUIRED");
    const operationId=input.operationId??randomUUID();
    const id=input.id??(creates(input.action)?"PLAN-"+digest(operationId).slice(0,12):undefined);
    const actor=await identity(options,{project,id,action:input.action,operationId});
    const request={...input,project,id,actor,operationId};
    async function resolve() {
      const current=settings(root,options);
      if(current.project!==project) return failure("WRONG_PROJECT");
      const ctx=await context(root,options,request,actor,current);
      if(ctx.status!=="READY") return ctx;
      if((current.policy.extensions?.required??[]).some(id=>!extensions?.inspect(id).enabled))
        return failure("EXTENSION_REQUIRED","UNKNOWN");
      if(extensions) {
        const validation=extensions.validate();
        if(validation.status!=="READY") return validation;
      }
      await attachWorkspace(ctx,options);
      return ctx;
    }
    if(input.action==="sync") {
      const ctx=await resolve();
      return ctx.status!=="READY"?ctx:sync(ctx,request,preview);
    }
    const result=await transact(root,request,async()=>{
      const ctx=await resolve();
      return ctx.status!=="READY"?ctx:prepare(ctx,request,options,root);
    },preview,authorizeReplay(actor));
    return result;
  }
  const wrap=fn=>input=>safeCall(()=>fn(input));
  return Object.freeze({read:wrap(inspect),preview:wrap(input=>change(input,true)),apply:wrap(input=>change(input,false)),
    recover:wrap(async input=>{
      const {project}=settings(root,options);
      const actor=await identity(options,{project,action:"recover"});
      return recover(root,{...input,project,actor},options.resolveOutcome,authorizeReplay(actor));
    }),migration,tools:wrap(tools),extensions});
}
