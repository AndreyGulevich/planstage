import {changeRegistration,connectProviders,providerInputs,projections,searchRules,writeExtension,writeOutcome} from "./core-extension-results.mjs";
import {desktopTool,desktopOutcome,desktopPlan,bindPlanningSession,planningThread,planningReview,bindPlanning,desktopConsent} from "./core-desktop.mjs";
import {doctor,createCoreMigration,visibleJournal} from "./core-migration.mjs";
import {operationCatalog,evaluateAction,assignmentOf,compare} from "./core-actions.mjs";
import {checkTransition,effectivePolicy} from "../kernel/legacy/parity.mjs";
import {archiveInputs} from "../kernel/planning/requirements.mjs";
import {recoverSync} from "../kernel/planning/sync.mjs";
import {decisionTransition,transitionEvents} from "../kernel/events.mjs";
import {authorizeCore,checkAccess} from "./core-access.mjs";
import {realpathSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {read} from "../storage/transactions.mjs";
import {inspectImport,previewLayout} from "../kernel/layout.mjs";
import {catalog,inspectCatalog,load,planPaths,bindArchiveLinks,render,revisions,validId,parseRendered} from "../kernel/document.mjs";
import {digest,sha256,intentOf,failure} from "../kernel/hash.mjs";
import {lookupOperation} from "../kernel/operations.mjs";
import {transact,recover,unfinished,completedAt} from "../kernel/store.mjs";
import {attachWorkspace,rootIdentity} from "../kernel/planning/workspace.mjs";
import {authorizeSyncHistory,syncEligibility,completionSync,prepareSync,ruleNamesCurrent} from "../kernel/planning/sync.mjs";
import {proposal,revisionImpact,explore} from "../kernel/planning/authoring.mjs";
import {migratedPlanning} from "../kernel/planning/preparation.mjs";
import {planningStatus} from "../kernel/planning/index.mjs";
import {decide,registerAssignment,deliveryDecision,transferOwnership} from "../kernel/decision/index.mjs";
import * as clients from "../kernel/clients.mjs";
import {createExtensions} from "../kernel/extensions.mjs";
import {dependencyRows} from "../kernel/decision/execution.mjs";
import {executionCounts,statusAxes} from "../kernel/decision/axes.mjs";
import {automaticAcceptance,partialDecisions} from "../kernel/decision/acceptance.mjs";
import {basisSummary,buildBasis,sameDecisionBasis,receiptPreview,validHistory} from "../kernel/decision/basis.mjs";
import {evidenceStatus} from "../kernel/decision/clients.mjs";
import {deliveryTargets} from "../kernel/decision/delivery.mjs";
import {candidates,selectLink} from "../kernel/decision/links.mjs";
import {checkReviews,localApproval,reviewChange} from "../kernel/decision/review.mjs";
import {resolveCoordination,pendingOwner,prepareOwner,ownerProof,consumedOwner} from "../kernel/decision/authority.mjs";
import {decisionPolicyDigest,acceptanceScope,sameScope,evidenceInputs,outcome,publicApproval,publicEvidence} from "../kernel/decision/common.mjs";
import {agentContext} from "../kernel/context.mjs";
import {workspaceTool} from "../kernel/planning/updates.mjs";
import {runChecks,checkTypes} from "../kernel/checks.mjs";
import {extensionScope,settings,projectPreferences,preparePreferences,context,verificationHistory,resultStatus,readInputsCurrent,identity,observations,singleObserver,configPath,seal,receiptPath,isLocalOwner} from "../kernel/project.mjs";
import {creates,actionFor,advance,actions,reversionDecision,archiveSelection} from "../kernel/lifecycle.mjs";

const ok={version:1,status:"READY",reasons:[]};
const summarize=({plan,revisions})=>({id:plan.id,project:plan.project,generation:plan.generation,title:plan.title,
  goal:plan.goal,status:plan.status,layout:plan.layout,schema:plan.schema,workflow:plan.workflow,revisions,
  ...executionCounts(plan)});
const requiredPreparation=new Set(["begin","finish","claim","assign","resume","activate","accept","complete","deliver"]);
async function safeCall(run) {
  try {return await run();}
  catch(error) {
    const code=/^[A-Z][A-Z_]+$/.test(error?.message)?error.message:"INVALID_INPUT";
    const unknown=["RESULT_UNKNOWN","IDENTITY_REQUIRED","JOURNAL_CORRUPT","BUSY","LOCAL_STATE_INVALID","LOCK_LOST","TRUSTED_POLICY_REQUIRED"];
    return failure(code,unknown.includes(code)?"UNKNOWN":"BLOCKED");
  }
}

const verificationSelection=({mode,selected,excluded})=>({selectionMode:mode,selection:selected,excluded});

function permission(ctx,input) {
  const {plan,planning,policy,facts}=ctx;
  const {action,unit}=input;
  if(ctx.restriction) return ctx.restriction;
  if(ctx.admission && ctx.admission.status!=="READY") return ctx.admission;
  if(facts.owner?.bindingChanged && isLocalOwner(policy) && ["revise","activate","retire","reopen"].includes(action))
    return failure("OWNER_WORKSPACE");
  if(creates(action) && resolveCoordination(policy).mode==="single-owner" &&
    (ctx.actor.kind==="agent"||ctx.actor.principal&&ctx.actor.principal!==ctx.actor.id)) return failure("OWNER_REQUIRED");
  if(requiredPreparation.has(action) && planning.status!=="READY" && (action!=="resume"||unit)) return planning;
  const workspace=ctx.workspaceFor?.(input)??ctx.workspace;
  if(workspace && workspace.status!=="READY" && requiredPreparation.has(action)) return workspace;
  if(action==="revert") {
    const evidence=reversionDecision({...ctx,now:new Date().toISOString()},input.reference);
    if(evidence.status!=="READY") return evidence;
  }
  if(action==="verify" && ctx.checkView.view.status!=="READY")
    return {...ctx.checkView.view,...verificationSelection(ctx.checkView.view)};
  if(["create","activate"].includes(action) && ctx.checkView.view.status==="BLOCKED") return ctx.checkView.view;
  if(action==="accept") for(const row of planning.sync) {
    if(row.mode==="acceptance" && sameScope(acceptanceScope(plan,row.scope),ctx.subject) &&
        ctx.syncIssues.has(row.id)) return ctx.syncIssues.get(row.id);
  }
  if(action==="complete") {
    const ready=completionSync(ctx);
    if(ready.status!=="READY") return ready;
  }
  if(plan.units.find(u=>u.id===unit)?.retired && action!=="release") return failure("UNIT_RETIRED");
  let access=action==="sync"?syncEligibility(ctx,plan.requirements.find(d=>d.id===input.delta),action):
    decide({...ctx,now:new Date().toISOString(),action:actionFor(input),unit,subject:input.subject});
  if(["create","activate"].includes(action)) {
    const approval=outcome({...ctx,action,unit});
    approval.merge(access);
    checkReviews({...ctx,action,unit},approval);
    access=approval.finish({coordination:access.coordination,used:publicEvidence(approval.used)});
  }
  if(access.status==="READY" && (requiredPreparation.has(action)||action==="sync") && workspace?.basis?.length) {
    access.workspaceBasis=workspace.basis;
    access.fingerprint=digest([access.fingerprint,workspace.fingerprint]);
  }
  return access;
}

// Разрешение из observe само по себе не расходует согласие. После
// неопределённого ответа запрашиваем только исход первоначального вызова.
function ownerGate({proof,id},options,recheck) {
  const unknown=()=>failure("OWNER_CONFIRMATION_UNKNOWN","UNKNOWN");
  return {
    check(challenge) {
      const current=ownerProof(proof,challenge,id);
      if(current.status!=="READY") return current;
      return typeof options.confirmOwner==="function"&&typeof options.resolveOutcome==="function"?ok:unknown();
    },
    async confirm(challenge,reconcile) {
      let result;
      if(!reconcile) {
        try {result=await options.confirmOwner(challenge);}
        catch { /* Сверка ниже */ }
        if(result?.status==="BLOCKED") return failure("OWNER_CONFIRMATION");
      }
      const confirmed=value=>value?.version===1 && value.status==="READY" && Array.isArray(value.reasons) &&
        !value.reasons.length && ownerProof(value,challenge,id,true).status==="READY";
      if(!confirmed(result)) {
        try {result=await options.resolveOutcome?.(challenge.operationId,"owner");}
        catch {return unknown();}
        if(result?.version===1 && result.status==="BLOCKED" && result.id===id &&
           result.operationId===challenge.operationId && result.preview===challenge.preview &&
           result.used===false && Array.isArray(result.reasons) &&
           result.reasons.some(reason=>reason?.code==="OWNER_CONFIRMATION")) return failure("OWNER_CONFIRMATION");
        if(!confirmed(result)) return unknown();
      }
      const current=await recheck(challenge);
      if(current.status!=="READY") return current;
      if(!reconcile) {
        const original=ownerProof(proof,challenge,id);
        if(original.status!=="READY") return original;
      }
      const final=ownerProof(result,challenge,id,true);
      if(final.status!=="READY") return final;
      return {...ok,consent:{...challenge,id,expiresAt:result.expiresAt}};
    }
  };
}

function receipt(plan,ctx,input,manifest,decision,steps) {
  const {policy,source,actor,facts}=ctx;
  const files=Object.entries(manifest).filter(([path])=>path.startsWith("docs/plans/")).map(([path,text])=>({
    path,before:Object.hasOwn(source.files,path)?sha256(source.files[path]):null,after:text===null?null:sha256(text)}));
  const evidence=digest(evidenceInputs(facts));
  const syncSteps=steps?.map(({id,operationId,event})=>({id,operationId,event}));
  const basis=buildBasis(ctx,decision,syncSteps);
  const scope={project:plan.project,plan:plan.id,generation:plan.generation,revision:intentOf(plan),
    policyDigest:decisionPolicyDigest(policy),strategy:policy.delivery?.strategy??"none",files,evidence,actor:actor.id,operationId:input.operationId};
  const record={version:1,...scope,decision:"accepted",
    from:source.revisions.files,to:revisions(plan,Object.fromEntries(Object.entries(manifest).filter(([,v])=>v!==null))).files,
    ...(syncSteps&&{syncSteps}),basis,...basisSummary(basis),reason:input.reason??""};
  return {...record,preview:receiptPreview(record)};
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
    if(!options.registry?.apply || !options.registry.lookup && !options.resolveOutcome)
      return failure("REGISTRY_RECONCILIATION_REQUIRED","UNKNOWN");
    const request={...subject,project:plan.project,plan:plan.id,generation:plan.generation,
      assignee:assignee?.id,preview:digest({subject,actor,revision:ctx.source.revisions})};
    return {...ok,registryRequest:request,effect:()=>options.registry.apply(structuredClone(request))};
  }
  return ok;
}

// В фазе after голос уже виден в локальной истории. Подставляем его ровно
// один раз в том же виде, в котором он участвовал в предварительном решении.
function projectedDecision(ctx,input,row,at=ctx.now) {
  const {facts,state}=ctx;
  if(!row) return decisionTransition(ctx,input,facts);
  const review=input.action==="review";
  const key=review?"reviews":"approvals",field=review?"reviews":"acceptances";
  const records=facts[field]??facts[key]??[];
  // ID внешнего источника может совпасть с ID локального голоса.
  const localStart=records.length-(state[key]?.length??0);
  const proposed=records.filter((record,index)=>index<localStart || record.operationId!==row.operationId)
    .map((record,index)=>index>=localStart && row.supersedes && row.supersedes===record.operationId
      ?{...record,superseded:true}:record);
  proposed.push({...row,at});
  return decisionTransition(ctx,input,{...facts,[field]:proposed});
}

async function prepare(ctx,input,options,root) {
  const {action,unit,operationId}=input;
  const {source,actor,policy,config,plan:before,facts,state}=ctx;
  const decision=permission(ctx,input);
  if(decision.status!=="READY") return decision;
  if(action==="revise" && input.expectedRevision!==undefined && input.expectedRevision!==source.revisions.files)
    return failure("STALE_REVISION");
  if(action==="accept") input={...input,subject:ctx.subject,unit:ctx.unit};
  const next=advance(before,input,actor,policy);
  if(next.status!=="READY") return next;
  let plan=next.plan;
  const restricted=checkTransition(before,plan,input);
  if(restricted) return restricted;
  let providerData=ctx.providerData;
  if(plan.legacy) {
    const {structure}=migratedPlanning(plan,policy,ctx.planningFacts);
    if(structure.status!=="READY") return structure;
  } else {
    let facts=ctx.planningFacts;
    if(options.planResults&&intentOf(before)!==intentOf(plan)) {
      const ids=[...plan.checks,...(policy.checks?.rules??[])].map(row=>row.id);
      const refreshed=await options.planResults({...ctx,plan},ids);
      if(refreshed.status!=="READY") return refreshed;
      providerData=refreshed.data;
      facts={...facts,extensionDocuments:providerData.schema?.documents,extensionNodes:providerData.workflow?.nodes};
    }
    const prepared=planningStatus({plan,policy,facts});
    if(prepared.structure.status!=="READY") return prepared.structure;
    if(["create","activate"].includes(action)&&prepared.status!=="READY") return prepared;
  }
  if(action==="follow-up"||action==="supersede") {
    const linked=load(root,input.previous??input.replacement);
    if(!linked||linked.plan.project!==plan.project) return failure("RELATED_PLAN_MISSING");
    if(action==="follow-up") {
      const access=await authorizeCore(options,{project:plan.project,actor,policy,subject:linked.plan,
        action:"explore",operation:"explore",phase:"read"});
      if(access.status!=="READY") return failure("RELATED_PLAN_MISSING");
    }
  }
  const assignmentAction=["claim","assign","release"].includes(action);
  const updates=!assignmentAction && action!=="verify";
  const files=updates?render(plan,source):{};
  let layout;
  if(updates) {
    if(action==="layout") {
      layout=previewLayout(plan,source,files,root);
      if(layout.conflicts.length) return {...failure(layout.conflicts[0].code),layout};
    }
    const reread=parseRendered(files,plan.id), requested=revisions(plan,files);
    if(requested.intent!==reread.revisions.intent || requested.progress!==reread.revisions.progress ||
        digest(plan.history??[])!==digest(reread.plan.history??[])) return failure("RENDER_MISMATCH");
    plan=reread.plan;
  }
  const expected={...source?.files,[configPath]:config.raw};
  if(updates) {
    for(const path of Object.keys(files)) if(!Object.hasOwn(expected,path)) expected[path]=null;
    for(const path of Object.keys(source?.files??{})) if(!Object.hasOwn(files,path)) files[path]=null;
  }
  const result={id:plan.id,action,generation:plan.generation,plan,decision,...(layout&&{layout})};
  if(["propose","revise"].includes(action)) {
    result.proposal=proposal(plan);
    result.proposal.scope??=providerData?.template?.text;
  }
  if(action==="revise") {
    const impact=reviewChange(before,plan,policy,facts);
    if(impact.status!=="READY") return impact;
    result.impact=revisionImpact(before,plan,impact,facts);
    if(state.reviews?.length) state.reviewTransitions=[...(state.reviewTransitions??[]),{...impact,operationId}];
  }
  const snapshot={policy,providers:providerInputs(providerData),bindings:ctx.bindings,source:source?.revisions,config:config.raw,migration:config.migration,decision:decision.fingerprint,
    checks:ctx.checkView.digest,state:ctx.stateRaw,workspace:ctx.workspace?.fingerprint};
  let effect,validateEffect;
  if(assignmentAction) {
    const registered=await assignment(ctx,input,options,files,expected);
    if(registered.status!=="READY") return registered;
    effect=registered.effect;
    if(registered.registryRequest) snapshot.registryRequest=registered.registryRequest;
  }
  if(config.authority && config.sealRaw===null) {
    expected[config.sealPath]=null;
    files[config.sealPath]=seal(config.registration??config.authority);
  }
  if(creates(action) && config.raw===null && !config.migration.active) {
    expected[configPath]=null;
    files[configPath]=config.initial;
  }
  if(isLocalOwner(policy)) {
    if(creates(action) || action==="revise" || action==="reopen" || action==="activate" || action==="retire") {
      if(!creates(action) && state.owner?.id!==actor.id) return failure("NOT_OWNER");
      state.owner={id:actor.id,binding:rootIdentity(root),ownershipGeneration:state.owner?.ownershipGeneration??1,generation:plan.generation,revision:intentOf(plan),workspace:actor.workspace};
    }
  }
  if(action==="transfer") {
    const local=isLocalOwner(policy);
    if(actor.kind==="agent" || !validId(input.owner) || (local && actor.id!==state.owner?.id)) return failure("TRANSFER_DENIED");
    const successor=local?{id:input.owner,source:"local",workspace:actor.workspace}:facts.successor;
    if(successor?.id!==input.owner) return failure("SUCCESSOR_REQUIRED","UNKNOWN");
    const transfer=facts.transfer??(local?{authorized:true,from:actor.id,to:input.owner,decision:"approved",
      revision:intentOf(before),ownershipGeneration:state.owner.ownershipGeneration??1,policyDigest:decisionPolicyDigest(policy)}:undefined);
    const proposed=transferOwnership({...ctx,successor,reason:input.reason,facts:{...facts,transfer}});
    if(proposed.status!=="READY") return proposed;
    result.owner=proposed.owner;
    if(local) state.owner={...proposed.owner,binding:rootIdentity(root)};
    else if(options.commitTransfer) effect=()=>options.commitTransfer({plan:before,operationId,actor,transfer,owner:proposed.owner});
    else return failure("EXTERNAL_TRANSFER_REQUIRED","UNKNOWN");
  }
  if(action==="link") {
    const selected=selectLink(ctx,input);
    if(selected.status!=="READY") return selected;
    result.link=selected.link;
    state.links=[...(state.links??[]),selected.link];
  }
  if(action==="deliver") {
    const rule=policy.delivery;
    if(rule.strategy==="manual") {
      if(!input.reference?.trim() || !input.reason?.trim()) return failure("DELIVERY_REFERENCE_REQUIRED");
      const subject=unit??"plan";
      const target=input.target??rule.target;
      if(!deliveryTargets(rule).includes(target)) return failure("DELIVERY_TARGET");
      const proof={id:operationId,units:[subject],source:"manual",target,project:plan.project,plan:plan.id,
        revision:intentOf(plan),policyDigest:decisionPolicyDigest(policy),authorized:true,complete:true,revoked:false,
        input:input.reference,output:input.reference,author:actor.id};
      if(ctx.extensionGraph) proof.extensionDigest=ctx.extensionGraph.digest;
      state.deliveries=[...(state.deliveries??[]).filter(r=>r.target!==target||!r.units.includes(subject)),proof];
    } else {
      const delivery=deliveryDecision({...ctx,unit});
      if(delivery.status!=="READY") return delivery;
      result.delivery=delivery;
    }
  }
  if(["accept","complete"].includes(action) && policy.acceptance?.mode==="automatic") {
    const scope=action==="accept"?ctx.subject:{kind:"plan",id:plan.id};
    const accepted=automaticAcceptance(ctx,scope,decision.revision);
    state.automaticAcceptances=[...(state.automaticAcceptances??[]),{...accepted,operationId}];
  }
  let transition;
  if(action==="review"||action==="accept") {
    if(actor.kind==="agent") return failure("VERIFIED_REPORT_REQUIRED");
    const key=action==="review"?"reviews":"approvals";
    const row=localApproval(ctx,input);
    if(ctx.extensionGraph) row.extensionDigest=ctx.extensionGraph.digest;
    if(!["approved","rejected"].includes(row.decision)) return failure("INVALID_DECISION");
    transition=projectedDecision(ctx,input,row);
    if(!transition.local && transition.applicable) {
      if(input.decision || input.supersedes || input.remarks) return failure("LOCAL_DECISION_DENIED");
      if(transition.after.status!=="READY") return transition.after;
    }
    if(transition.local) {
      state[key]=[...(state[key]??[]),row];
      result.approval=row;
    }
  }
  if(action==="verify") {
    Object.assign(result,verificationSelection(ctx.checkView.view));
    if(!ctx.checks.explain) {
      for(const row of ctx.checkView.keys) {
        if(!row.required) continue;
        if(typeof ctx.checks.runners?.[row.id]?.run!=="function") return failure("RUNNER_MISSING","UNKNOWN",row.id);
        if(!row.key) return failure("CHECK_INPUT_UNKNOWN","UNKNOWN",row.id);
      }
      state.verification=operationId;
      effect=()=>runChecks(ctx.checks);
    }
  }
  if(action==="complete") {
    const path=receiptPath(plan);
    if(read(root,path)!==null) return failure("RECEIPT_EXISTS");
    let mapping;
    if(plan.requirements.length) {
      const prepared=await prepareSync(ctx,input,options,root);
      if(prepared.status!=="READY") return prepared;
      result.syncSteps=prepared.steps;
      mapping=prepared.mapping;
      snapshot.sync=prepared.access;
      effect=prepared.effect;
      validateEffect=prepared.validateEffect;
    }
    const proof=receipt(plan,ctx,input,files,decision,result.syncSteps);
    if(mapping) {
      Object.assign(files,mapping.files);
      Object.assign(expected,mapping.expected);
    }
    result.receipt=proof;
    files[path]=JSON.stringify({receipt:proof,checksum:digest(proof)},null,2)+"\n";
    expected[path]=null;
  }
  const events=transitionEvents(before,plan,input,state.events,options.extensions,transition);
  if(options.extensions && events.markers) state.events=events.markers;
  if(seal(state)!==ctx.stateRaw && (Object.keys(state).length || ctx.stateRaw!==null)) {
    files[ctx.statePath]=seal(state);
    expected[ctx.statePath]=ctx.stateRaw;
  }
  const {before:event,after}=events;
  const context={project:plan.project,operationId,actor,generation:plan.generation,
    subject:{...decision.subject,...transition?.subject},revision:transition?.revision??decision.revision,confirmed:input.confirmed};
  let pre;
  if(options.extensions && event) {
    const proposed=await options.extensions.dispatch(event,context,true);
    if(proposed.status!=="READY") return proposed;
    if(proposed.effects.length) {
      result.before=proposed.effects;
      pre=progress=>options.extensions.dispatch(event,context,false,progress);
    }
  }
  let post;
  if(options.extensions && after && input.decision!=="rejected") {
    const proposed=await options.extensions.dispatch(after,context,true);
    if(proposed.status!=="READY") return proposed;
    if(proposed.effects.length) {
      result.after=proposed.effects;
      post=progress=>options.extensions.dispatch(after,context,false,progress);
    }
  }
  const access={action,unit:input.unit,subject:input.subject,mode:input.mode,selectionMode:input.selectionMode,
    focus:input.focus,plan:before,policyDigest:digest(policy),workspace:ctx.workspace?.fingerprint,
    config:files[configPath]??config.raw,checks:ctx.checkView.digest};
  if(action==="revert") access.reference=input.reference;
  if(input.importSource) {
    const {path}=input.importSource;
    if(Object.hasOwn(files,path)) return failure("IMPORT_TARGET_CONFLICT");
    access.importSource={path,source:plan.documents.imported.source};
  }
  if(ctx.providerData) access.providerDigest=digest(providerInputs(ctx.providerData));
  if(events.marker) {
    access.decisionMarker=events.marker;
    access.type=input.type;
  }
  if(pre) access.beforeEvent={event,context,signature:options.extensions.signature(event)};
  if(post) access.decisionEvent={event:after,context,signature:options.extensions.signature(after)};
  if(snapshot.sync) Object.assign(access,snapshot.sync);
  if(snapshot.registryRequest) access.registryRequest=snapshot.registryRequest;
  let recheck;
  if(action==="revert") recheck=()=>reversionDecision({...ctx,now:new Date().toISOString()},input.reference);
  if(["accept","review","complete"].includes(action)) {
    // Последнее ожидание dispatch находится после исходного решения.
    // Сверяем локальные основания повторно, не вызывая обработчики.
    recheck=()=>{
      const current=resultStatus(ctx);
      if(current.status!=="READY") return current;
      if(current.used && digest(current.used)!==digest(decision.used)) return failure("DECISION_CHANGED");
      return ok;
    };
    const current=recheck();
    if(current.status!=="READY") return current;
    access.resultDigest=digest(facts.resultInputs);
  }
  return {result,files,expected,snapshot,effect,validateEffect,recheck,before:pre,after:post,recordReport:action==="verify"&&!ctx.checks.explain,access};
}

async function sync(ctx,input,options,root) {
  if(input.unit!=null) return failure("UNEXPECTED_UNIT");
  const decision=permission(ctx,input);
  if(decision.status!=="READY") return decision;
  const prepared=await prepareSync(ctx,input,options,root);
  if(prepared.status!=="READY") return prepared;
  const {version,status,reasons,...view}=ctx.syncViews.get(input.delta);
  return {result:{...view,decision,syncSteps:prepared.steps},snapshot:prepared.access,access:prepared.access,
    files:prepared.mapping.files,
    expected:{...ctx.source.files,[configPath]:ctx.config.raw,[ctx.statePath]:ctx.stateRaw,...prepared.mapping.expected},
    effect:prepared.effect,validateEffect:prepared.validateEffect};
}

async function observeDecisions(ctx,options,requests) {
  const {plan,policy,source}=ctx;
  const {project,id}=plan;
  const groups=new Map(),snapshots=new Map();
  for(const request of requests) {
    const operationId=randomUUID();
    const {action,unit}=request;
    const identified=await safeCall(()=>identity(options,{project,id,action,operationId}));
    if(!identified.id) {
      snapshots.set(request,{failure:identified});
      continue;
    }
    const actor=identified;
    const key=digest(actor);
    if(!groups.has(key)) groups.set(key,{actor,rows:[]});
    groups.get(key).rows.push({request,scope:{action,unit,actor,plan,policy,operationId,now:new Date().toISOString()}});
  }
  for(const {actor,rows} of groups.values()) {
    const results=await observations(options,project,actor,source.revisions.files,rows.map(row=>row.scope));
    rows.forEach(({request,scope},i)=>{
      request.operationId=scope.operationId;
      snapshots.set(request,{actor,observe:()=>results[i]});
    });
  }
  return snapshots;
}

async function detail(ctx,input,evaluate,options,validate) {
  if(input.action==="candidates") return candidates(ctx,input.unit);
  const {plan,planning,source,policy,actor}=ctx;
  const eligible=[];
  const dependencies=input.action==="status"?{}:undefined;
  const compact=["next","context"].includes(input.action);
  const units=[];
  for(const u of plan.units) {
    if(u.kind==="group"||u.retired||u.progress==="done") {
      if(dependencies) dependencies[u.id]=dependencyRows(ctx,u);
      continue;
    }
    const request=action=>({action,id:plan.id,unit:u.id});
    units.push({u,begin:request("begin"),...(!compact&&{finish:request("finish"),
      resume:u.blocked?{...request("resume"),reason:"resume"}:undefined})});
  }
  const complete=compact?undefined:{action:"complete",id:plan.id,unit:undefined};
  const snapshots=options.observeMany&&!ctx.restriction?await observeDecisions(ctx,options,
    [...units.flatMap(row=>[row.begin,row.finish,row.resume]),complete].filter(Boolean)):undefined;
  const assess=(request,capture)=>evaluate(request,capture,snapshots?.get(request));
  const priority=u=>Number.isFinite(u.priority)?u.priority:0;
  const local=compact&&!options.observe&&!options.identify&&!options.extensions&&!plan.legacy;
  if(local) units.sort((a,b)=>priority(b.u)-priority(a.u));
  for(const {u,begin:request,finish,resume} of units) {
    if(local&&input.action==="context"&&input.unit!=null&&u.id!==input.unit) continue;
    // У наблюдателя могут различаться снимки status и begin даже для одного шага.
    // Если begin остановился до получения фактов, внешнее условие неизвестно.
    const capture=dependencies&&u.dependsOn?.length?snapshot=>{
      if(snapshot.source.revisions.files!==source.revisions.files) throw Error("STALE_REVISION");
      dependencies[u.id]=dependencyRows(snapshot,u);
    }:undefined;
    const begin=await assess(request,capture);
    if(dependencies) dependencies[u.id]??=dependencyRows({...ctx,facts:{}},u);
    const decisions={begin};
    if(!compact) {
      decisions.finish=await assess(finish);
      if(resume) decisions.resume=await assess(resume);
    }
    eligible.push({id:u.id,title:u.title,status:begin.status,reasons:begin.reasons,decisions,
      assignment:assignmentOf(ctx,u.id),blocked:begin.status!=="READY"});
    if(local&&begin.status==="READY") break;
  }
  if(!local) {
    const priorities=new Map(units.map(({u})=>[u.id,priority(u)]));
    eligible.sort((a,b)=>priorities.get(b.id)-priorities.get(a.id));
  }
  const next=eligible.find(row=>row.status==="READY")??null;
  if(input.action==="next") {
    if(next) return {...ok,next};
    return {...failure("NO_ELIGIBLE_UNIT",eligible.some(e=>e.status==="UNKNOWN")?"UNKNOWN":"BLOCKED"),eligible};
  }
  // Сводка относится ко всему плану даже в контексте отдельного шага.
  const whole={...ctx,unit:undefined};
  const delivery=deliveryDecision(whole);
  const acceptances=(ctx.facts.acceptances??ctx.facts.approvals??[]).map(publicApproval);
  const partial=partialDecisions(whole,acceptances);
  const vote=plan.status==="active" && (policy.acceptance?.mode??"none")!=="none"
    ?await assess({action:"accept",id:plan.id,subject:{kind:"plan",id:plan.id}}):undefined;
  const axes=statusAxes({...whole,partial,readiness:vote?.status},delivery);
  if(input.action==="context") {
    const unit=plan.units.find(u=>u.id===(input.unit??next?.id));
    const admission=eligible.find(row=>row.id===unit?.id)?.decisions.begin??failure("NO_ELIGIBLE_UNIT");
    const current=validate(ctx);
    if(current.status!=="READY") return current;
    const context=agentContext(ctx,input,unit,admission);
    if(!context.mode) return context;
    if(context.mode!=="full") delete axes.blocked.units;
    return {...context,axes};
  }
  const result={...ok,plan,planning,markdown:source.files,history:plan.history??[],checkTypes,delivery,axes,acceptances,
    partialDecisions:partial,
    workspace:ctx.workspace,admission:ctx.admission,revisions:source.revisions,actor:actor.id,eligible,
    next,checks:ctx.checkView.view,
    completion:await assess(complete),coordination:policy.coordination??{mode:"none"}};
  if(dependencies) result.dependencies=dependencies;
  result.coordination=resolveCoordination(policy);
  result.reviews=(ctx.facts.reviews??[]).map(publicApproval);
  result.links=ctx.state.links??[];
  if(input.action==="continue") result.nextNodes=planning.nextNodes??[];
  return result;
}

// Источник операции — принятый результат конкретного поколения.
// Путь документа и ручные участки могли законно измениться после закрытия.
function acceptedProduct(root,plan) {
  const close=plan.history?.findLast(event=>event.generation===plan.generation &&
    ["complete","cancel","supersede"].includes(event.action));
  const path=receiptPath(plan);
  const raw=read(root,path);
  if(!raw) return failure("RECEIPT_MISSING");
  const {receipt,checksum}=JSON.parse(raw);
  if(close?.action!=="complete" || !close.operationId || close.revision!==intentOf(plan) ||
     !validHistory(receipt) || checksum!==digest(receipt) || receipt.decision!=="accepted" ||
     receipt.project!==plan.project || receipt.plan!==plan.id || receipt.generation!==plan.generation ||
     receipt.operationId!==close.operationId || receipt.revision!==close.revision) return failure("RECEIPT_MISMATCH");
  return {...ok,path,raw};
}

function archiveFacts(ctx) {
  return digest({dependencies:ctx.facts.openDependencies,incoming:ctx.workspace?.incoming,
    unavailable:ctx.workspace?.incomingUnavailable,workspace:ctx.workspace?.fingerprint,
    rules:ctx.plan.requirements.filter(d=>!d.retired).map(d=>[d.id,ctx.syncViews.get(d.id)?.sourceRevision,
      ...(ctx.syncViews.get(d.id)?.[archiveInputs]??[]),
      ctx.syncIssues.get(d.id)?.reasons?.map(r=>r.code)])});
}

async function archiveEvents(events,progress) {
  const effects=[];
  for(const dispatch of events) {
    const result=await dispatch(progress);
    effects.push(...(result.effects??[]));
    if(result.status!=="READY") return {...result,effects};
  }
  return {...ok,effects};
}

function prepareArchive(root,rows,input,options) {
  const {action,when="manual",ageDays}=input;
  for(const row of rows) {
    const {ctx,prepared,id}=row;
    if(prepared.status) continue;
    const {source,plan}=ctx;
    const end=plan.history?.findLast(event=>event.generation===plan.generation &&
      ["complete","cancel","supersede"].includes(event.action));
    if(end?.operationId && ["age","after-close"].includes(when)) row.closedAt=completedAt(root,plan.project,end.operationId);
    prepared.access.archiveFacts=prepared.snapshot.archiveFacts=archiveFacts(ctx);
    prepared.access.when=when;
    if(action==="archive") prepared.access.ruleInputs=plan.requirements.flatMap(delta=>{
      const source=options.sources?.[delta.source];
      const view=ctx.syncViews.get(delta.id);
      if(!view||delta.retired) return [];
      if(view[archiveInputs]) return view[archiveInputs];
      if(!["native","markdown"].includes(source?.type)) return [];
      return [{path:source.path,digest:view.sourceRevision}];
    });
    const targets=[...planPaths(id),...planPaths(id,true),...Object.keys(prepared.files)];
    row.conflicts=[];
    for(const path of new Set(targets)) {
      if(!path.startsWith("docs/plans/")||Object.hasOwn(source.files,path)) continue;
      prepared.expected[path]=null;
      try {if(read(root,path)!==null) row.conflicts.push(path);}
      catch {row.conflicts.push(path);}
    }
  }
  const archive=archiveSelection(rows,{action,when,ageDays},new Date().toISOString());
  const reasons=archive.flatMap(row=>row.reasons.map(reason=>({status:row.status,...reason,target:row.id})));
  if(reasons.length) return {prepared:{version:1,status:archive.some(r=>r.status==="BLOCKED")?"BLOCKED":"UNKNOWN",reasons,archive}};
  if(action==="archive"&&rows.length>1) {
    const moves=new Map(archive.flatMap(item=>item.paths.map(({from,to})=>[from,to])));
    bindArchiveLinks(rows.map(({prepared,ctx})=>({
      source:ctx.source,plan:prepared.result.plan,files:prepared.files
    })),moves);
  }
  const parts=rows.map(row=>row.prepared);
  const owners=rows.map(row=>row.owner).filter(Boolean);
  if(owners.some(owner=>digest(owner)!==digest(owners[0]))) return {prepared:failure("OWNER_CONFIRMATION","UNKNOWN")};
  const first=parts[0],rest=parts.slice(1);
  const events=parts.filter(p=>p.after);
  const files={},expected={};
  for(const part of parts) {
    for(const [path,value] of Object.entries(part.files)) {
      if(Object.hasOwn(files,path) && (path.startsWith("docs/plans/")||value!==files[path]))
        return {prepared:failure("ARCHIVE_CONFLICT")};
      files[path]=value;
    }
    Object.assign(expected,part.expected);
  }
  const access={...first.access,...(rest.length&&{group:rest.map(p=>p.access)})};
  const result={...first.result,archive,...(events.length&&{after:events.flatMap(p=>p.result.after)})};
  const prepared={result,access,files,expected,snapshot:parts.map(p=>p.snapshot),
    after:events.length?progress=>archiveEvents(events.map(p=>p.after),progress):undefined,
    recheck:()=>{
      for(const row of rows) {
        const current=row.prepared.recheck?.();
        if(current&&current.status!=="READY") return current;
        if(when==="release") {
          const current=evidenceStatus({...row.ctx,now:new Date().toISOString()},"release",row.ctx.facts.release);
          if(current.status!=="READY") return current;
        }
      }
      return ok;
    }};
  return {prepared,owner:owners[0]};
}

/** @param {import("../kernel/types.js").CoreOptions} options
 *  @returns {import("../kernel/types.js").PlanStageCore} */
export function createPlanStageCore(options) {
  const providers=singleObserver(options);
  options=connectProviders(providers);
  const root=realpathSync(options.root);
  const migration=Object.freeze(Object.fromEntries(["inspect","preview","apply","verify","rollback"].map(mode=>[
    mode,(input={})=>safeCall(async()=>{
      const actor=await identity(options,{project:options.project,action:"migrate",mode,operationId:input.operationId});
      const access=await authorizeCore(options,{project:options.project,actor,policy:options.policy,action:"migrate",phase:mode,
        capability:mode==="apply"||mode==="rollback"?"migrate":undefined,operationId:input.operationId});
      if(access.status!=="READY") return access;
      return createCoreMigration({...options,root,actor},createPlanStageCore)[mode](input);
    })])));
  const extensions=options.extensions??createExtensions();
  function desktopAccess({id,unit},scope) {
    const subject=load(root,id)?.plan;
    if(!subject || subject.project!==scope.project) return failure("PLAN_MISSING");
    return authorizeCore(options,{...scope,subject,unit,assignment:true,operation:"desktop"});
  }
  async function settingsTool(mode,input) {
    const preview=mode==="preview";
    if(!preview && mode!=="apply" && mode!=="inspect") return failure("INVALID_TOOL");
    const {change,operationId=randomUUID(),digest:confirmation,expiresAt,...extra}=input;
    if(Object.keys(extra).length || mode==="inspect" && Object.keys(input).length) return failure("INVALID_REQUEST");
    const config=settings(root,options);
    const {project,policy}=config;
    const action="manageSettings";
    const actor=await identity(options,{project,action:mode==="inspect"?"read":action,operationId:input.operationId});
    const authorize=current=>authorizeCore(options,{actor,project,policy:current.policy,
      action,capability:action,phase:mode,operationId});
    if(mode==="inspect") {
      const read=await authorizeCore(options,{actor,project,policy,action:"read",phase:mode});
      if(read.status!=="READY") return read;
      return {...ok,settings:projectPreferences(config,options,await authorize(config))};
    }
    if(!preview && (!input.operationId || !confirmation)) return failure("PREVIEW_REQUIRED");
    const access=await authorize(config);
    if(access.status!=="READY") return access;
    const request={project,actor,operationId,digest:confirmation,expiresAt,action,tool:"settings",change};
    return transact(root,request,async()=>{
      const current=settings(root,options);
      if(current.project!==project) return failure("WRONG_PROJECT");
      if(current.raw!==config.raw || current.authority!==config.authority) return failure("STALE_REVISION");
      const prepared=preparePreferences(root,current,options,change);
      if(prepared.status) return prepared;
      return {...prepared,recheck:async()=>{
        const access=await authorize(current);
        if(access.status!=="READY") return access;
        return read(root,configPath)===current.raw?ok:failure("STALE_REVISION");
      }};
    },preview,authorizeReplay(actor));
  }
  async function tools({tool,mode,...input}) {
    if(tool==="settings") return settingsTool(mode,input);
    if(tool==="migrate"&&["inspect","preview","apply","verify","rollback"].includes(mode))
      return migration[mode](input);
    const config=settings(root,options);
    const {project,policy}=config;
    const install=tool==="clients" && ["preview","apply"].includes(mode);
    const write=tool==="extensions"&&["preview","apply"].includes(mode);
    if(write&&mode==="preview") input.operationId??=randomUUID();
    const manage=tool==="extensions" && (write||["disable","enable"].includes(mode));
    const bind=tool==="desktop" && input.intent==="bind-planning" && ["preview","apply"].includes(mode);
    const capability=bind?"write":install?"installClient":manage?"manageExtension":tool==="workspace"&&mode!=="inspect"?"updateWorkspace":undefined;
    const action=capability??"read";
    const actor=await identity(options,{project,action,operationId:input.operationId});
    const scope={project,policy,actor,action,capability,phase:mode,operationId:input.operationId};
    const planning=tool==="desktop" && input.intent==="plan" && ["preview","apply"].includes(mode);
    const authorize=()=>bind?authorizeCore(options,{...scope,operation:"desktop",assignment:true}):
      tool==="desktop"&&!planning&&mode!=="inspect"&&input.id?
      desktopAccess(input,scope):authorizeCore(options,scope);
    const access=await authorize();
    if(access.status!=="READY") return access;
    const desktopScope={root,actor,mode,config,adapter:options.desktop};
    if(bind) return bindPlanningSession(desktopScope,input,authorize,()=>settingsCurrent(config));
    if(planning) {
      const result=await desktopPlan(desktopScope,input,change);
      return result.status==="READY"?result:{...result,nextActions:result.reasons.some(r=>r.code==="PLANNING_BINDING_REQUIRED")?
        ["bind-planning","propose"]:["propose"]};
    }
    if(tool==="desktop") {
      let subject;
      return desktopTool({root,project,actor,adapter:options.desktop,mode,input,authorize,settingsRevision:digest(config),
        read:request=>inspect(request,false,ctx=>{subject=ctx;}),
        validate:()=>validateReadView(subject,config),
        evaluate:parent=>digest(subject.actor)===digest(actor)
          ?evaluateRead({action:"begin",id:input.id,unit:input.unit},{ctx:subject,parent})
          :failure("IDENTITY_CHANGED")});
    }
    if(tool==="workspace") return workspaceTool({root,project,options,actor,mode,input,authorize,
      validate:()=>settingsCurrent(config)});
    if(tool==="clients" && mode==="list") return clients.list();
    if(write && Object.hasOwn(input,"candidate"))
      return changeRegistration(root,extensions,config,scope,input,authorize,()=>settingsCurrent(config));
    if(write) return writeExtension(root,extensions,scope,input,authorize,config);
    if(install||manage) {
      const preview=install?mode==="preview":!input.digest;
      if(!preview && (!input.operationId || !input.digest)) return failure("PREVIEW_REQUIRED");
      const {operationId=randomUUID(),digest:confirmation,expiresAt,...params}=input;
      const request={project,actor,operationId,digest:confirmation,expiresAt,action,tool,params,mode:install?"install":mode};
      return transact(root,request,async()=>{
        const view=install?clients.preview(root,params):extensions[mode](params.id);
        if(view.status!=="READY") return view;
        const {digest:key,...result}=view;
        return {result,snapshot:{key,policy},access:{tool,action},effect:async()=>{
          const current=await authorize();
          if(current.status!=="READY") return current;
          return install?clients.apply(root,{...params,digest:key}):extensions[mode](params.id,key);
        }};
      },preview,authorize);
    }
    if(tool==="extensions") {
      if(mode==="list") return {...ok,extensions:[...extensions.list(),...config.declarations??[]]};
      if(mode==="validate") {
        const missing=(policy.extensions?.required??[]).filter(id=>!extensions.inspect(id).enabled);
        return missing.length?{...failure("EXTENSION_REQUIRED","UNKNOWN"),missing}:extensions.validate();
      }
      if(mode==="inspect") {
        const declaration=config.declarations?.find(row=>row.id===input.id);
        return declaration?{...ok,...declaration}:extensions.inspect(input.id);
      }
    }
    return failure("INVALID_TOOL");
  }
  const summaries=new Map();
  async function searchPlans(config,actor,action,term,strict=false) {
    const {project,policy}=config;
    const plans=[],documents=[],paths=new Map();
    const full=options.observe||action==="explore";
    const cache=full?null:summaries;
    const projectRow=source=>({row:summarize(source),path:source.main,source:full?source:undefined});
    const view=strict?{plans:catalog(root,cache,projectRow),issues:[]}:inspectCatalog(root,cache,projectRow);
    const {issues}=view;
    const visible=[];
    for(const entry of view.plans) {
      if(entry.row.project!==project) continue;
      if(options.observe) {
        const access=await authorizeCore(options,{project,policy,actor,action,subject:entry.source.plan,phase:"read",
          ...(action==="explore"&&{operation:action})});
        if(access.status==="UNKNOWN") issues.push({code:"ACCESS_UNAVAILABLE",message:"ACCESS_UNAVAILABLE",status:"UNKNOWN"});
        if(access.status!=="READY") continue;
      }
      visible.push(entry);
    }
    const findings={};
    if(action==="explore") {
      // Для подсказок к создаваемому плану запрос остаётся локальным.
      if(!strict&&options.extensions) {
        const trust=extensionScope(config,extensions,null,{providers:["requirements"]});
        if(trust.status!=="READY") return trust;
      }
      Object.assign(findings,await explore({root,actor,project,options:strict?{}:options,query:term,
        plans:visible.map(entry=>entry.source.plan)}));
      if(!strict&&!extensions.provider("requirements")?.source) {
        const supplied=await searchRules(extensions,{query:term,project,actor});
        if(supplied.status!=="READY") return supplied;
        findings.rules.push(...supplied.value.matches);
      }
    }
    const current=await authorizeCore(options,{project,policy,actor,action,phase:"read",
      ...(strict&&{operation:"explore"})});
    if(current.status!=="READY") return current;
    // Локальный список не вызывает внешних клиентов. Настройки перечитываем
    // в пределах уже найденного для этого чтения хранилища Git.
    const localList=action==="list"&&!options.observe&&!options.identify;
    if(!settingsCurrent(config,localList?config.area:undefined)) return failure("STALE_REVISION","UNKNOWN");
    // Последняя проверка прав или поиск по источникам могли изменить и первую строку.
    for(const {row,path,source} of visible) {
      if(full||options.identify) {
        let current;
        try {current=load(root,row.id);} catch { /* Изменён после описи. */ }
        if(current?.revisions.files!==row.revisions.files) {
          issues.push({code:"STALE_REVISION",message:"STALE_REVISION",status:"UNKNOWN"});
          continue;
        }
      }
      if(action==="explore") documents.push(source.plan);
      paths.set(row.id,path);
      if(!term||[row.id,row.title,row.goal].some(t=>t.toLowerCase().includes(term))) plans.push(row);
    }
    if(action==="explore") for(const key of ["decisions","alternatives","questions"])
      findings[key]=findings[key].filter(item=>paths.has(item.plan));
    return {...ok,plans,documents,paths,issues,findings,partial:issues.length>0||Boolean(findings.unavailable?.length)};
  }

  function settingsCurrent(config,knownArea) {
    try {return digest(settings(root,options,knownArea))===digest(config);}
    catch {return false;}
  }

  async function relatedPlans(config,actor,candidate) {
    const {project,policy}=config;
    const query=(candidate.goal.trim()||candidate.title).toLowerCase();
    const scope={project,policy,actor,action:"explore"};
    const access=await authorizeCore(options,{...scope,operation:"explore",phase:"read"});
    if(access.status!=="READY") return [];
    const view=await searchPlans(config,actor,"explore",query,true);
    if(view.status!=="READY") return [];
    const {plans,documents,paths,findings:{decisions}}=view;
    const ids=new Set([...plans.map(p=>p.id),...decisions.map(d=>d.plan)]);
    return documents.filter(p=>ids.has(p.id) && p.id!==candidate.id && p.status!=="cancelled" &&
      p.archivedStatus!=="cancelled").map(({id,status})=>({id,status,path:paths.get(id)}));
  }

  function operationAccess(ctx,input) {
    return checkAccess({...ctx,action:actionFor(input),operation:input.action,assignment:true});
  }
  // Решения одного чтения используют общий документ и настройки. После
  // ожидания сверяем также локальные факты, которые меняются без правки Markdown.
  function validateReadView(ctx,config=ctx.config) {
    try {
      if((config===ctx.config || digest(config)===digest(ctx.config)) &&
         settingsCurrent(config) &&
         load(root,ctx.plan.id)?.revisions.files===ctx.source?.revisions.files &&
         (!ctx.statePath || read(config.area,ctx.statePath)===ctx.stateRaw) &&
         (!ctx.registryPath || read(config.area,ctx.registryPath)===ctx.registryRaw) &&
         (!ctx.checkView || readInputsCurrent(ctx))) return ok;
    } catch { /* Удалённый или повреждённый вход не подтверждает прежнее решение. */ }
    return failure("STALE_REVISION","UNKNOWN");
  }
  async function evaluateRead(request,{ctx,view,parent,capture}={}) {
    let snapshot;
    const remember=row=>{snapshot=row;capture?.(row);};
    const result=await safeCall(()=>evaluateAction(req=>change(req,true,{capture:remember,parent,view,readContext:ctx}),request));
    // Сводка проверяется целиком после всех строк.
    if(!ctx && snapshot) {
      const current=validateReadView(snapshot);
      if(current.status!=="READY") return current;
    }
    return result;
  }
  async function readDecision(ctx,request,view,capture) {
    if(ctx.restriction) return ctx.restriction;
    if(view?.failure) return view.failure;
    if(options.observe||options.identify||options.extensions||ctx.plan.legacy||request.action==="complete")
      return evaluateRead(request,{ctx,view,capture});
    const access=operationAccess(ctx,request);
    if(access.status!=="READY") return access;
    capture?.(ctx);
    const decision=permission(ctx,request);
    if(decision.status!=="READY"||request.action==="begin"&&ctx.plan.status==="active") return decision;
    const next=advance(ctx.plan,request,ctx.actor,ctx.policy);
    return next.status==="READY"?decision:next;
  }

  async function inspect(input={},includeText=false,capture) {
    let config;
    try {config=settings(root,options);}
    catch(error) {
      if(input.action!=="doctor") throw error;
      const actor=await identity(options,{project:options.project,action:"doctor"});
      const access=await authorizeCore(options,{project:options.project,policy:options.policy,actor,action:"doctor",phase:"read"});
      if(access.status!=="READY") return access;
      const unknown=["TRUSTED_POLICY_REQUIRED","LOCAL_STATE_INVALID"].includes(error.message);
      const problem=failure(unknown?error.message:"CONFIG_INVALID",unknown?"UNKNOWN":"BLOCKED");
      return {...problem,inventory:{},issues:problem.reasons,pending:[],nextActions:["doctor"]};
    }
    const {project,policy}=config;
    const actor=await identity(options,{project,action:input.action??"list",id:input.id});
    const action=input.action??"list";
    const collection=["catalog","list","explore","doctor","inspectImport"].includes(action);
    if(action==="evaluate") {
      if(!actions.includes(input.operation)) return failure("INVALID_ACTION");
      return evaluateRead({...input.params,action:input.operation,
        id:input.id,unit:input.unit??input.params?.unit});
    }
    const authorizedSource=collection||!options.observe && !["receipt","compare"].includes(action)?undefined:load(root,input.id);
    const subject=authorizedSource?.plan;
    const access=await authorizeCore(options,{project,policy,actor,action,subject,phase:"read",unit:input.unit,
      assignment:!collection});
    if(access.status!=="READY") return access;
    if(!collection && options.observe) {
      const current=validateReadView({config,source:authorizedSource,plan:{id:input.id}});
      if(current.status!=="READY") return current;
    }
    if(action==="doctor") return doctor(root,options,config,actor,()=>searchPlans(config,actor,action));
    if(action==="inspectImport") return inspectImport(root,input,validId,includeText);
    if(action==="catalog") return {...ok,actions,operations:operationCatalog(options),policy,project,clients:clients.list().clients,
      extensions:[...extensions.list(),...config.declarations??[]],migrationWrite:Boolean(options.migration?.exclusive),
      capabilities:{desktop:Boolean(options.desktop),registry:Boolean(options.registry),requirements:Object.keys(options.sources??{})}};
    if(action==="list"||action==="explore") {
      const term=(input.query??"").toLowerCase();
      const {pending,migration}=await visibleJournal(root,options,config,actor,action);
      const view=await searchPlans(config,actor,action,term);
      if(view.status!=="READY") return view;
      const {plans,partial,issues,findings}=view;
      return {...ok,project,plans,partial,issues,...findings,pending,migration};
    }
    if(action==="compare") return subject?.project===project?compare(root,subject,input):failure("PLAN_MISSING");
    if(action==="receipt") {
      const plan=subject;
      const generation=input.generation??plan?.generation;
      if(!plan||plan.project!==project||!Number.isSafeInteger(generation)) return failure("RECEIPT_MISSING");
      const data=JSON.parse(read(root,receiptPath(plan,generation))??"null");
      if(!data) return failure("RECEIPT_MISSING");
      const r=data.receipt;
      if(data.checksum!==digest(r)||!validHistory(r)||r.project!==project||r.plan!==plan.id||r.generation!==generation)
        return failure("RECEIPT_MISMATCH");
      return {...ok,...data,historical:true};
    }

    const ctx=await context(root,options,{...input,action:"status"},actor,config,undefined,authorizedSource,action);
    if(ctx.status!=="READY") return ctx;
    const allowed=checkAccess({...ctx,action,assignment:true});
    if(allowed.status!=="READY") return allowed;
    await attachWorkspace(ctx,options);
    if(unfinished(root,project,config.area).length) ctx.restriction=failure("RECOVERY_REQUIRED","UNKNOWN");
    else if((policy.extensions?.required??[]).some(id=>!extensions.inspect(id).enabled))
      ctx.restriction=failure("EXTENSION_REQUIRED","UNKNOWN");
    else {
      if(extensions.required().some(id=>!extensions.inspect(id).enabled)) ctx.restriction=failure("EXTENSION_REQUIRED","UNKNOWN");
    }

    const bound=await extensions.evaluate(action,{project,actor,plan:ctx.plan,unit:input.unit,revision:intentOf(ctx.plan)});
    if(bound.status!=="READY") return bound;
    if(action==="checks") {
      const current=validateReadView(ctx);
      return current.status==="READY"?ctx.checkView.view:current;
    }
    if(!["status","context","next","continue","history","candidates"].includes(action)) return failure("INVALID_ACTION");
    if(action==="context") ctx.attempts=await verificationHistory(root,ctx,authorizeReplay(actor));
    const result=await detail(ctx,input,(request,record,view)=>readDecision(ctx,request,view,record),options,validateReadView);
    const response=await projections(extensions,ctx,action,result);
    const current=validateReadView(ctx);
    if(current.status!=="READY") return current;
    capture?.(ctx);
    return response;
  }
  function evaluateBindings({action,actor,plan,unit,subject}) {
    return extensions.evaluate(action,{project:plan.project,actor,plan,unit,subject,revision:intentOf(plan)});
  }
  function authorizeReplay(actor,rollback=false) {
    return async entry=>{
      if(entry.access?.group) {
        const {group,...first}=entry.access;
        const authorize=authorizeReplay(actor,rollback);
        for(const access of [first,...group]) {
          const current=await authorize({...entry,access:{...access,ownerConsent:first.ownerConsent}});
          if(current.status!=="READY") return current;
        }
        return ok;
      }
      if(!entry.access || entry.access.tool) {
        const current=settings(root,options);
        const {project,policy}=current;
        if(entry.access?.registration) return authorizeCore(options,{actor,project,policy,action:"manageExtension",
          capability:"manageExtension",phase:entry.phase,operationId:entry.operationId});
        if(entry.access?.write && entry.phase==="external") {
          const trust=extensionScope(current,extensions,null,{providers:[entry.access.write.kind]});
          if(trust.status!=="READY") return trust;
          if(entry.access.write.authority && entry.access.write.authority!==trust.graph.digest)
            return failure("EXTENSION_CHANGED","UNKNOWN");
        }
        if(entry.access?.tool==="settings") return authorizeCore(options,{actor,project,policy,action:"manageSettings",
          capability:"manageSettings",phase:entry.phase,operationId:entry.operationId});
        if(entry.access?.tool==="desktop" && entry.access.intent==="bind-planning")
          return authorizeCore(options,{actor,project,policy,action:"write",capability:"write",operation:"desktop",
            assignment:true,phase:entry.phase,operationId:entry.operationId});
        if(entry.access?.tool==="desktop") return desktopAccess(entry.access,
          {actor,project,policy,action:"recover",phase:entry.phase,operationId:entry.operationId});
        return authorizeCore(options,{actor,project,policy,action:"recover",phase:entry.phase,
          capability:entry.phase==="external"?entry.access?.action:undefined});
      }
      const {plan,unit,action,policyDigest,workspace,config}=entry.access;
      if(entry.access.rollbackSource) {
        const {policy}=settings(root,options);
        const access=await authorizeCore(options,{actor,project:entry.project,policy,subject:entry.access.rollbackSource,
          action:"read",operation:"rollback",phase:entry.phase});
        if(access.status!=="READY") return access;
      }
      const current=settings(root,options);
      const pending=["external","after","pending"].includes(entry.phase);
      const active=await identity(options,{project:entry.project,id:plan.id,operationId:entry.operationId,
        action:pending?action:"readAssignment"});
      if(digest(active)!==digest(actor)) return failure("IDENTITY_CHANGED");
      const scope={plan,unit,subject:entry.access.subject,mode:entry.access.mode,selectionMode:entry.access.selectionMode,
        focus:entry.access.focus,delta:entry.access.delta,action:pending?action:"readAssignment",policy:current.policy,
        operationId:entry.operationId,id:plan.id,actor,now:new Date().toISOString()};
      const dependencies=entry.result?.archive?.find(item=>item.id===plan.id)?.dependencies??[];
      const visibleArchive=view=>dependencies.every(row=>view?.projects?.some(p=>p.id===row.project&&p.status==="READY"));
      if(!pending) {
        const access=await authorizeCore(options,{...scope,project:entry.project,assignment:true,subject:plan,phase:"read"});
        if(access.status!=="READY") return access;
        if(entry.access.syncSteps?.length) {
          const visible=await authorizeSyncHistory(root,options,actor,entry);
          if(visible.status!=="READY") return visible;
        }
        const basis=entry.result?.decision?.workspaceBasis;
        if(!basis?.length&&!dependencies.length) return access;
        // Повтор возвращает прежний исход, но право видеть проекты проверяется заново.
        await attachWorkspace(scope,options);
        const visible=scope.workspace?.projects;
        if(!visibleArchive(scope.workspace)||basis?.some(row=>!visible?.some(project=>project.id===row.project)))
          return failure("DEPENDENCY_UNKNOWN","UNKNOWN");
        return access;
      }
      if(digest(effectivePolicy(current.policy,plan))!==policyDigest || current.raw!==config && !(creates(action)&&current.raw===null))
        return failure("STALE_POLICY");
      const check=await context(root,options,scope,actor,current,structuredClone(plan));
      if(check.status!=="READY") return check;
      if(entry.access.extensionDigest && check.extensionGraph?.digest!==entry.access.extensionDigest)
        return failure("EXTENSION_CHANGED","UNKNOWN");
      if(entry.access.planning && entry.phase!=="after") {
        const chat=await planningThread(root,options.desktop,entry.access.planning.thread);
        if(chat.status!=="READY") return chat;
        if(digest(chat)!==digest(entry.access.planning)) return failure("STALE_PREVIEW");
        const decision=planningReview(check);
        if(decision.status!=="READY") return decision;
        if(digest(decision.review)!==digest(entry.result.independentReview)) return failure("APPROVAL_STALE");
      }
      if(entry.access.ownerDigest) {
        const owner=prepareOwner(check,actionFor({action,unit}));
        if(check[pendingOwner]!==entry.access.ownerDigest) return failure("OWNER_CHANGED");
        const valid=consumedOwner(entry.access.ownerConsent,owner.proof,owner.id);
        if(valid.status!=="READY") return valid;
      }
      const access=checkAccess({...check,assignment:true,operation:action,action:actionFor({action,unit})});
      if(access.status!=="READY") return access;
      if(entry.access.providerDigest&&(!check.providerData||digest(providerInputs(check.providerData))!==entry.access.providerDigest))
        return failure("EXTENSION_CHANGED","UNKNOWN");
      if(action==="accept"||entry.access.beforeEvent||entry.access.decisionEvent) {
        const bound=await evaluateBindings(check);
        if(bound.status!=="READY") return bound;
      }
      // Возврат исходных байтов не переносит результат и не публикует
      // основания прежнего решения. Право записи каждого плана остаётся обязательным.
      if(rollback && entry.phase==="pending" && entry.access.archiveFacts && ["archive","restore"].includes(action))
        return permission(check,{action});
      await attachWorkspace(check,options,{...scope,syncSteps:entry.access.syncSteps});
      if(!visibleArchive(check.workspace)) return failure("DEPENDENCY_UNKNOWN","UNKNOWN");
      if(entry.access.archiveFacts && action==="archive" && entry.phase!=="after") {
        if(archiveFacts(check)!==entry.access.archiveFacts) return failure("ARCHIVE_CHANGED");
        if(entry.access.when==="release") {
          const release=evidenceStatus({...check,now:new Date().toISOString()},"release",check.facts.release);
          if(release.status!=="READY") return release;
        }
      }
      if(entry.access.resultDigest) {
        if(digest(check.facts.resultInputs)!==entry.access.resultDigest) return failure("RESULT_CHANGED");
        const current=resultStatus(check);
        if(current.status!=="READY") return current;
      }
      if(workspace!==check.workspace?.fingerprint) return failure("WORKSPACE_CHANGED");
      // Смена входа исключает зачёт этой проверки и при необязательном CHECK.
      const failedRun=action==="verify" && entry.phase==="pending" &&
        entry.result.outcome?.results?.some(r=>r.code==="INPUT_CHANGED");
      if(entry.access.checks!==check.checkView.digest && !failedRun) return failure("CHECK_INPUT_CHANGED");
      if(entry.phase==="after" && action==="complete" && check.facts.permissions?.complete===false)
        return failure("PERMISSION_DENIED");
      // Применённый резерв подтверждает реестр. Повторно захватывать его нельзя.
      if(["claim","release","assign"].includes(action)) return decide({...check,action:"readAssignment",unit:undefined});
      const decision=permission(check,{action,unit,reference:entry.access.reference,subject:entry.access.subject,delta:entry.access.delta});
      if(decision.status==="READY" && entry.access.decisionMarker) {
        const {approval}=entry.result;
        const request={action,unit,subject:entry.access.subject,type:entry.access.type??approval?.type};
        if(action==="accept" && check.policy.acceptance?.mode==="automatic" && entry.phase!=="after") {
          const proposed=automaticAcceptance(check,check.subject,decision.revision);
          check.state.automaticAcceptances=[...(check.state.automaticAcceptances??[]),proposed];
        }
        const transition=projectedDecision(check,request,approval,entry.committedAt);
        if(transition.after.status!=="READY") return transition.after;
        const {marker}=transitionEvents(plan,plan,request,check.state.events,extensions,transition);
        if(marker!==entry.access.decisionMarker) return failure("DECISION_CHANGED");
      }
      if(decision.status==="READY" && action==="complete" && entry.phase!=="after" &&
         !sameDecisionBasis(check,decision,entry.result.receipt)) return failure("DECISION_CHANGED");
      if(decision.status==="READY" && action==="complete" && entry.phase==="pending" && entry.access.syncSteps &&
         check.planning.sync.some(row=>row.state!=="synchronized")) return failure("SYNC_PENDING","UNKNOWN");
      if(decision.status==="READY" && entry.phase==="pending" && entry.access.syncSteps &&
         !ruleNamesCurrent(root,options,entry.access)) return failure("STALE_PREVIEW");
      return decision;
    };
  }
  async function change(input,preview,{capture,parent,view,readContext,planning}={}) {
    if(!actions.includes(input.action) || ["actor","facts","policy","provider","project","desktopThread"].some(k=>Object.hasOwn(input,k)))
      return failure("INVALID_REQUEST");
    input=structuredClone(input);
    const config=readContext?.config??settings(root,options);
    const {project}=config;
    if(!preview && (!input.operationId||!input.digest)) return failure("PREVIEW_REQUIRED");
    const operationId=input.operationId??randomUUID();
    const moving=["archive","restore"].includes(input.action);
    const ids=input.ids??[input.id];
    if(input.ids!==undefined&&(!moving||input.id!==undefined||!Array.isArray(input.ids)) ||
       moving&&(!ids.length||!ids.every(validId)||new Set(ids.map(id=>id.toLowerCase())).size!==ids.length||
         input.action==="restore"&&input.when!==undefined || input.ageDays!==undefined&&input.when!=="age")) return failure("ARCHIVE_SELECTION");
    const id=ids[0]??(creates(input.action)?"PLAN-"+digest(operationId).slice(0,12):undefined);
    const actor=await identity(options,{project,id,action:input.action,operationId});
    // Только begin становится разрешением продолжить от лица читателя.
    // Остальные строки сводки оцениваются для исполнителей своих операций.
    if(readContext && input.action==="begin" && digest(actor)!==digest(readContext.actor))
      return failure("IDENTITY_CHANGED");
    if(view && digest(actor)!==digest(view.actor)) return failure("IDENTITY_CHANGED");
    if(planning && digest(actor)!==digest(planning.actor)) return failure("IDENTITY_CHANGED");
    const request={...input,project,id,actor,operationId,...(planning&&{desktopThread:planning.input.thread})};
    let params=request;
    // Повтор завершённой операции читает журнал даже после перемещения источника.
    if(Object.hasOwn(input,"importSource") && !lookupOperation(config.area,request)) {
      const ref=input.importSource;
      if(input.action!=="propose" || !ref?.mapping || !ref.digest || input.units!==undefined ||
         input.tasks!==undefined || input.documents?.imported!==undefined) return failure("INVALID_IMPORT");
      const view=await inspect({action:"inspectImport",path:ref.path,mapping:ref.mapping},true);
      if(view.status!=="READY") return view;
      if(view.digest!==ref.digest) return failure("STALE_IMPORT");
      const units=view.proposals.map(({id,title})=>({id,title}));
      const imported={text:view.text,path:view.path,source:view.source,
        mapping:Object.fromEntries(view.proposals.map(({index,id})=>[index,id]))};
      params={...request,units,documents:{...request.documents,imported}};
    }
    async function resolve(id) {
      const current=readContext?.config??settings(root,options);
      if(current.project!==project) return failure("WRONG_PROJECT");
      const scopeOptions=view?connectProviders({...providers,observe:view.observe}):options;
      let rollbackSource;
      if(input.action==="rollback") {
        if(!validId(input.previous)) return failure("PREVIOUS_PLAN_REQUIRED");
        rollbackSource=load(root,input.previous);
        const from=rollbackSource?.plan;
        if(from?.project!==project) return failure("RELATED_PLAN_MISSING");
        const access=await authorizeCore(options,{project,actor,policy:current.policy,subject:from,
          action:"read",operation:"rollback",phase:"read"});
        if(access.status!=="READY") return access;
        if((from.status==="archived"?from.archivedStatus:from.status)!=="completed") return failure("INVALID_TRANSITION");
        params={...request,rollbackOf:{id:from.id,generation:from.generation,revision:intentOf(from)}};
      }
      const ctx=await context(root,scopeOptions,{...params,id},actor,current,undefined,readContext?.source);
      if(rollbackSource) ctx.rollbackSource=rollbackSource;
      if(ctx.status!=="READY") return ctx;
      const access=operationAccess(ctx,input);
      if(access.status!=="READY") return access;
      if((current.policy.extensions?.required??[]).some(id=>!extensions?.inspect(id).enabled))
        return failure("EXTENSION_REQUIRED","UNKNOWN");
      if(extensions.required().some(id=>!extensions.inspect(id).enabled)) return failure("EXTENSION_REQUIRED","UNKNOWN");
      const bound=await evaluateBindings(ctx);
      if(bound.status!=="READY") return bound;
      ctx.bindings=bound.results;
      if(readContext?.workspaceFor && digest(actor)===digest(readContext.actor)) {
        if(ctx.source.revisions.files!==readContext.source.revisions.files) return failure("STALE_REVISION","UNKNOWN");
        ctx.workspaceFor=readContext.workspaceFor;
        if(readContext.refreshWorkspace) ctx.refreshWorkspace=time=>readContext.refreshWorkspace(time,params);
        ctx.workspace=ctx.workspaceFor(params);
      } else await attachWorkspace(ctx,options,params);
      if(options.identify && digest(actor)!==digest(await identity(options,{project,id,action:input.action,operationId})))
        return failure("IDENTITY_CHANGED");
      return ctx;
    }
    async function buildOne(id) {
      if(planning && !planning.current()) return {prepared:failure("STALE_PREVIEW")};
      const ctx=await resolve(id);
      if(ctx.status!=="READY") return {prepared:ctx};
      capture?.(ctx);
      const owner=prepareOwner(ctx,actionFor(input));
      const prepared=await (input.action==="sync"?sync(ctx,request,options,root):prepare(ctx,{...request,id},options,root));
      if(!prepared.status && (input.action==="revert"||ctx.rollbackSource)) {
        const product=acceptedProduct(root,ctx.rollbackSource?.plan??ctx.plan);
        if(product.status!=="READY") return {prepared:product};
        prepared.expected[product.path]=product.raw;
      }
      if(ctx.rollbackSource && !prepared.status) {
        Object.assign(prepared.expected,ctx.rollbackSource.files);
        prepared.access.rollbackSource=ctx.rollbackSource.plan;
      }
      if(ctx.config.declarationFiles && !prepared.status)
        Object.assign(prepared.expected,ctx.config.declarationFiles);
      if(ctx.extensionGraph && !prepared.status) {
        const graph=ctx.extensionGraph;
        prepared.access.extensionDigest=prepared.snapshot.extensions=graph.digest;
        const recheck=prepared.recheck;
        prepared.recheck=()=>{
          if(!settingsCurrent(ctx.config)) return failure("STALE_PREVIEW");
          if(ctx.activeModules.some(id=>!extensions.inspect(id).enabled))
            return failure("EXTENSION_REQUIRED","UNKNOWN");
          return recheck?.()??ok;
        };
      }
      if(owner && !prepared.status) prepared.access.ownerDigest=ctx[pendingOwner];
      if(planning && !prepared.status) {
        // resolve и prepare ждут наблюдателей. Покой чата и профиль нужно
        // проверять после них, перед синхронной сверкой решения и текста.
        const chat=await planningThread(root,options.desktop,planning.input.thread);
        if(chat.status!=="READY") return {prepared:chat};
        if(chat.profileHash!==planning.slot.value.profileHash) return {prepared:failure("DESKTOP_PROFILE_CHANGED","UNKNOWN")};
        prepared.expected[planning.slot.path]=planning.slot.raw;
        prepared.snapshot.planningView=planning.nonce;
        prepared.previewCurrent=planning.current;
        return {prepared:bindPlanning(ctx,prepared,chat,planning.input,preview),owner};
      }
      return {prepared,owner,ctx};
    }
    async function buildChange() {
      if(!moving) return buildOne(id);
      const rows=[];
      for(const key of ids) {
        const row=await safeCall(()=>buildOne(key));
        rows.push({id:key,...(row.status?{prepared:row}:row)});
      }
      return prepareArchive(root,rows,input,options);
    }
    async function prepareChange() {
      const {prepared,owner}=await buildChange();
      if(planning && !prepared.status) {
        const expected=digest(prepared);
        prepared.recheck=async()=>{
          const {prepared:latest}=await buildChange();
          if(latest.status) return latest;
          return settingsCurrent(config)&&digest(latest)===expected?ok:failure("STALE_PREVIEW");
        };
      }
      if(!owner || prepared.status) return prepared;
      const snapshot=digest(prepared);
      prepared.owner=ownerGate(owner,options,async challenge=>{
        // При ожидании могли смениться и инициатор, и состав вложенных эффектов.
        const current=await buildChange();
        if(current.prepared.status) return current.prepared;
        if(!current.owner || digest(current.prepared)!==snapshot) return failure("STALE_PREVIEW");
        if(digest(actor)!==digest(await identity(options,{project,id,action:input.action,operationId})))
          return failure("IDENTITY_CHANGED");
        const checked=current.prepared.recheck?.();
        if(checked && checked.status!=="READY") return checked;
        const {proof}=current.owner;
        return proof===undefined?ok:ownerProof(proof,challenge,owner.id,proof?.used===true);
      });
      return prepared;
    }
    const replay=authorizeReplay(actor);
    let result=await transact(root,request,prepareChange,preview,entry=>{
      if(planning) {
        const consent=desktopConsent(entry.result,"plan",planning.input);
        if(consent.status!=="READY") return consent;
      }
      return replay(entry);
    },parent);
    // Подсказка не меняет намерение и не хранится в журнале. Повтор чужих ID
    // после отзыва прав не должен раскрывать прежние результаты поиска.
    if(preview && result.plan && ["create","propose"].includes(input.action)) {
      const matches=await safeCall(()=>relatedPlans(config,actor,result.plan));
      result.related=Array.isArray(matches)?matches:[];
    }
    if(!preview && ["sync","complete"].includes(input.action) && result.reasons?.[0]?.code==="RECOVERY_REQUIRED") {
      const probe={project,actor,operationId,original:request};
      const found=await recover(root,probe,undefined,authorizeReplay(actor));
      if(found.digest && found.phase && found.sync) {
        result=await recover(root,{...probe,digest:found.digest},resolveOutcome(actor),authorizeReplay(actor));
      }
    }
    if(input.action==="sync" && result.outcome) return {...result,synchronized:result.outcome.synchronized===true};
    return result;
  }
  function resolveOutcome(actor) {
    return async (id,phase,entry,progress)=>{
      if(phase==="resume") {
        const access=entry.access;
        const request={...access,id:access.plan.id,operationId:id};
        const ctx=await context(root,options,request,actor,settings(root,options),structuredClone(access.plan));
        if(ctx.status!=="READY") return ctx;
        if(access.checks!==ctx.checkView.digest) return failure("CHECK_INPUT_CHANGED");
        if(access.action==="verify"&&!ctx.checks.explain) return runChecks(ctx.checks);
        if(access.syncSteps) return recoverSync(root,options,actor,entry);
        return failure("OUTCOME_UNKNOWN","UNKNOWN");
      }
      if(phase==="after"&&entry.access?.group) {
        const events=[entry.access,...entry.access.group].map(a=>a.decisionEvent).filter(Boolean);
        if(!progress || events.some(e=>options.extensions?.signature(e.event)!==e.signature))
          return failure("HOOK_RECONCILE","UNKNOWN");
        return archiveEvents(events.map(e=>step=>options.extensions.dispatch(e.event,e.context,false,step)),
          {...progress,resolve:options.resolveOutcome});
      }
      const savedEvent=phase==="before"?entry.access?.beforeEvent:phase==="after"?entry.access?.decisionEvent:undefined;
      if(savedEvent) {
        const {event,context,signature}=savedEvent;
        if(!progress || options.extensions?.signature(event)!==signature) return failure("HOOK_RECONCILE","UNKNOWN");
        return options.extensions.dispatch(event,context,false,{...progress,resolve:options.resolveOutcome});
      }
      // Старый журнал не различал начатые шаги. Для него разрешена только сверка.
      if(phase==="after" && ["review","accept"].includes(entry.access?.action)) {
        const effects=[];
        for(const row of entry.result.after) {
          if(["pending","READY"].includes(row.status)) {effects.push(row);continue;}
          let proof;
          try {proof=await options.resolveOutcome?.(row.operationId,phase);}
          catch {return failure("HOOK_RECONCILE","UNKNOWN");}
          if(proof?.operationId!==row.operationId) return failure("HOOK_RECONCILE","UNKNOWN");
          if(proof.status!=="READY") return failure("HOOK_RECONCILE",proof.status==="BLOCKED"?"BLOCKED":"UNKNOWN");
          effects.push({...row,status:"READY"});
        }
        return {...ok,effects};
      }
      if(phase==="external"&&entry.access?.write)
        return writeOutcome(extensions,entry.access.write,"lookup");
      if(phase==="external" && entry.access?.registryRequest && options.registry?.lookup) {
        const request=entry.access.registryRequest;
        const found=await options.registry.lookup(structuredClone(request));
        if(found?.status!=="READY" || found.operationId!==id || found.registryVersion!==request.expectedVersion+1)
          return failure("OUTCOME_UNKNOWN","UNKNOWN");
        return found;
      }
      if(phase==="external" && entry.access?.tool==="desktop") {
        return desktopOutcome(root,options.desktop,entry.access,id);
      }
      if(phase==="external" && entry.access?.tool==="workspace")
        return failure("WORKSPACE_RECOVERY_REQUIRED","UNKNOWN","Повторите tools workspace recover с исходным запросом.");
      if(phase==="external" && entry.access?.syncSteps) {
        if(entry.result.before?.length&&!entry.access.beforeEvent) {
          const prior=await options.resolveOutcome?.(id,"before");
          if(prior?.status!=="READY") return failure("HOOK_RECONCILE","UNKNOWN");
        }
        return recoverSync(root,options,actor,entry);
      }
      return options.resolveOutcome?.(id,phase);
    };
  }
  const wrap=fn=>input=>safeCall(()=>fn(input));
  return Object.freeze({read:wrap(inspect),preview:wrap(input=>change(input,true)),apply:wrap(input=>change(input,false)),
    recover:wrap(async input=>{
      input=structuredClone(input);
      if(input.mode!==undefined&&!["finish","rollback"].includes(input.mode)) return failure("INVALID_RECOVERY_MODE");
      const {project}=settings(root,options);
      const actor=await identity(options,{project,action:"recover"});
      const access=await authorizeCore(options,{project,policy:settings(root,options).policy,actor,action:"recover",phase:"read",assignment:true});
      if(access.status!=="READY") return access;
      return recover(root,{...input,project,actor},resolveOutcome(actor),authorizeReplay(actor,input.mode==="rollback"));
    }),migration,tools:wrap(tools),extensions});
}
