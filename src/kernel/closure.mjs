import {randomUUID} from "node:crypto";
import {activeSnapshot,activeWork} from "../application/core-actions.mjs";
import {authorizeOutcome,clientOutcome,outcomeSnapshot} from "../application/core-access.mjs";
import {archiveSource,partialArchive,prepareArchive,savedArchiveSource,specsDigest} from "../application/core-archive.mjs";
import {bindingInputs,changeFiles,requireChange,verifyCurrent} from "../application/core-change-files.mjs";
import {coveragePlan} from "../application/core-extension-results.mjs";
import {archiveIdentities,localFiles,publishLocal} from "../application/core-publication.mjs";
import {finishOrigin} from "../application/core-workspace.mjs";
import {verifiedStore,withVerifiedBinding} from "../application/core-root.mjs";
import {lockedChange} from "../storage/transactions.mjs";
import {observePublication,publicationBinding,publicationEffects,publicationRoute} from "./clients.mjs";
import {revisionAdmission} from "./decision/review.mjs";
import {workIdentity} from "./decision/authority.mjs";
import {preservedDeliveries} from "./decision/basis.mjs";
import {evaluateOutcome} from "./decision/decide.mjs";
import {withdrawalProof} from "./recovery.mjs";
import {cancellationDecision} from "./lifecycle.mjs";
import {coreEvent,latestVerification,publicationKey} from "./events.mjs";
import {digest,failure} from "./hash.mjs";
import {checkArchived} from "./planning/sync.mjs";
import {policyProof,readBoundProject} from "./project.mjs";

const ok=value=>({status:"READY",value});
const same=(a,b)=>digest(a)===digest(b);
const unwrap=result=>{
  if(result?.status!=="READY") throw Object.assign(Error(),{result});
  return result.value;
};
async function attempt(run) {
  try {return await run();}
  catch(error) {return {version:1,...(error.result??failure("CLOSURE_UNKNOWN","UNKNOWN"))};}
}
const guard=run=>()=>{
  try {run();return ok(true);}
  catch(error) {return error.result??failure("CLOSURE_UNKNOWN","UNKNOWN");}
};

function access(options,expected,policy,identity,action="complete") {
  const {root,projectBinding,actor,identitySource,identityServer}=options;
  requireChange(projectBinding?.project===expected.project && (projectBinding.storeId??"main")===expected.store,
    "INVALID_BINDING");
  const config=unwrap(readBoundProject(options));
  requireChange(policyProof(options,config)===policy &&
    (config.coordination?.registry!=="shared" || options.state.shared),"POLICY_CHANGED");
  const who=unwrap(workIdentity(actor,{stamp:expected,identitySource,server:identityServer,
    now:(options.now?.()??new Date()).toISOString()},action));
  requireChange(!identity || same(identity,who),"IDENTITY_CHANGED");
  return who;
}

async function authorize(options,request,route,stopping=false) {
  const {publication}=options;
  if(!publication?.authorize || !stopping && route.mode==="git" && (!publication.publish || !publication.observe))
    unwrap(failure("PUBLICATION_UNAVAILABLE","UNKNOWN"));
  const allowed=await publication.authorize(...structuredClone([request,route,options.actor]));
  if(allowed!==true) unwrap(failure("PUBLICATION_DENIED",allowed===false?"BLOCKED":"UNKNOWN"));
}

// Только переносимые поля. Обработчики, полномочия, текущее время,
// подтверждения и данные о вершинах заново предоставляет вызывающая сторона.
function savedPlan({plan,choice}) {
  const {stamp,effective,status,tasks,progress,results,stale,waits,prepared,deltas,intentTarget,recordedChecks}=plan;
  return {...effective.graph,stamp,effective,status,tasks,progress,results,stale,waits,prepared,deltas,
    recordedChecks,intentTarget,intentScope:plan.intentScope,freshRun:plan.freshRun,blocked:plan.facts.stale,links:choice.links,archiveRequired:choice.archiveRequired};
}

// Разрешение пропустить пункт может исчезнуть без изменения файлов.
// Повторяем ту же проверку, в том числе по снимку после переноса.
function verifyArchivePolicy(options,{plan,bundle}) {
  const result=unwrap(checkArchived(plan,plan,bundle.archived,bundle.archivedAs,options.archiveFacts,bundle.cancellation));
  requireChange(result.required===bundle.required && same(result.skips,bundle.skips),"ARCHIVE_CHANGED");
}

function publicationSnapshot(options,work,request,bundle,publication,initial,files) {
  const assessed=options.publication?.assess?.(...structuredClone([request,bundle,publication,files]));
  if(!assessed?.result || typeof assessed.result!=="string") unwrap(failure("PUBLICATION_IMPACT","UNKNOWN"));
  const {result,build}=assessed;
  const snapshot=outcomeSnapshot(work,options);
  snapshot.now=(options.now?.()??new Date()).toISOString();
  if(!snapshot.intentScope) unwrap(failure("REVISION_SNAPSHOT","UNKNOWN"));
  unwrap(revisionAdmission(snapshot.intentScope,options.revisionFacts,snapshot.now,snapshot.stamp.id));
  snapshot.facts={...snapshot.facts,result,build};
  if(publication?.head) {
    const {target,head}=publication;
    const observed=snapshot.facts.targetHeads?.[target];
    requireChange(!observed || observed===head,"PUBLICATION_HEAD");
    snapshot.facts.targetHeads={...snapshot.facts.targetHeads,[target]:head};
  }
  if(initial) snapshot.receipt=initial;
  snapshot.reassessment=assessed.reassessment;
  return snapshot;
}

function decisionInputs(options,work,request,bundle,publication,initial,files) {
  const snapshot=publicationSnapshot(options,work,request,bundle,publication,initial,files);
  return coveragePlan(snapshot,{...options,operationId:request.operationId,mode:"final"});
}

function admitted(result) {
  if(result.status!=="READY") unwrap(result);
  return {basis:result.basis,automatic:result.automatic};
}

async function inspectActive(options,request,proposed,closure,prepared,action="complete") {
  const cancelled=action==="archive";
  const {expected}=request;
  return unwrap(await withVerifiedBinding(options,{id:expected.id},context=>attempt(async()=>{
    const read=cancelled?activeSnapshot:activeWork;
    const work=await read(options,{expected},context,undefined,action,closure);
    const {plan,binding,snapshot}=work;
    if(cancelled) {
      plan.identity=access(options,expected,snapshot.choice.policy,undefined,action);
      unwrap(await authorizeOutcome(options,{stamp:expected},action));
      const view=unwrap(await options.state.registry(plan.identity).read());
      requireChange(!view.pending && !view.entries.some(e=>e.expected.id===expected.id &&
        e.expected.generation===expected.generation),"ACTIVE_RESERVATION");
    }
    const {bundle,after}=prepared??unwrap(await prepareArchive(binding,expected,options,closure,cancelled));
    if(proposed) requireChange(same(bundle,proposed),"STALE_PREVIEW");
    const route=unwrap(publicationRoute(options,plan.settings.delivery));
    const input=()=>decisionInputs(options,work,request,bundle,undefined,undefined,after);
    const initial=cancelled?undefined:admitted(await clientOutcome(options,input(),options.evidence??[],"complete"));
    const policy=snapshot.choice.policy;
    const archivedPlan=cancelled?{...plan.effective.graph,stamp:expected,status:plan.status,
      tasks:plan.tasks,archiveRequired:work.choice.archiveRequired??false}:savedPlan(work);
    const choice={bundle,route,initial,policy,plan:archivedPlan,identity:plan.identity};
    const hash=digest({choice,operationId:request.operationId});
    function verify() {
      access(options,expected,policy,plan.identity,action);
      verifyCurrent(options,binding,snapshot,"before");
      requireChange(same(route,unwrap(publicationRoute(options,plan.settings.delivery))),"PUBLICATION_HEAD");
      if(!cancelled) requireChange(same(initial,admitted(evaluateOutcome(input(),options.evidence??[],"complete"))),"STALE_PREVIEW");
      verifyArchivePolicy(options,choice);
      return archiveSource(options,binding,bundle);
    }
    const before=verify();
    return ok({hash,binding,choice,verify,before,after});
  })));
}

function preview(options,expected,operationId,action) {
  return attempt(async()=>{
    const request={expected:structuredClone(expected),operationId};
    const {choice,hash}=await inspectActive(options,request,undefined,undefined,undefined,action);
    return ok({request:{...request,digest:hash},bundle:choice.bundle,route:choice.route});
  });
}

export function previewClosure(options,expected,operationId=randomUUID()) {
  return preview(options,expected,operationId,"complete");
}

export function previewCancelledArchive(options,expected,operationId=randomUUID()) {
  return preview(options,expected,operationId,"archive");
}

const encode=files=>Object.fromEntries(Object.entries(files).map(([path,data])=>[path,data.toString("base64")]));

async function start(options,request,bundle,action) {
  const {state}=options;
  const {choice,before,after:trial,binding,hash,verify}=await inspectActive(options,request,bundle,undefined,undefined,action);
  requireChange(request.digest===hash,"STALE_PREVIEW");
  const {route,identity,policy}=choice;
  await authorize(options,request,route);
  const original={before,after:encode(trial),choice};
  const checksum=digest(original);
  const external=route.mode==="git";
  const paths=["openspec/changes/"+bundle.id,bundle.archive,...bundle.specs.map(e=>"openspec/specs/"+e.area)];
  const effect={paths,external,before:bundle.before,after:bundle.after,snapshot:{ref:"sha256:"+checksum,sha256:checksum}};
  const event=coreEvent(request,action,identity.actor,{identity,closure:true,...(action==="archive" && {archive:bundle.archive})});
  unwrap(await state.start({...request,effect},[event],guard(verify),original));
  const row=unwrap(await state.operation(request));
  // Только победитель регистрации запускает второй архив. Продолжение
  // после потери ответа ниже использует исключительно сохранённые данные.
  verify();
  const prepared=unwrap(await prepareArchive(binding,request.expected,options,row,action==="archive"));
  const after=encode(prepared.after);
  requireChange(same(bundle,prepared.bundle) && same(original.after,after),"ARCHIVE_CHANGED");
  const active=await inspectActive(options,request,bundle,row,prepared,action);
  requireChange(active.hash===hash,"STALE_PREVIEW");
  await authorize(options,request,route);
  const saved={before,after,choice:{bundle,...(!external && {archiveIds:archiveIdentities(binding.store,bundle),
    origin:finishOrigin(binding,identity.workspace)})}};
  const stage=external?"waiting":"writing";
  const checked=guard(active.verify);
  const progress=unwrap(await state.progressClosure(request,undefined,{stage,prepared:saved},checked));
  if(external) {
    unwrap(checked());
    const sent=unwrap(await options.publication.publish(...structuredClone([request,bundle,route,prepared.after])));
    unwrap(await state.progressClosure(request,progress,{stage,reference:sent.reference},
      guard(()=>access(options,request.expected,policy,identity,action))));
  } else {
    await lockedChange(options.root,async lock=>{
      const publication={origin:request,reference:request.operationId,effects:publicationEffects(bundle),
        complete:true,integrated:true,activeAbsent:true,diffVerified:true};
      const write=()=>publishLocal(binding,bundle,saved,lock,()=>access(options,request.expected,policy,identity,action));
      unwrap(await state.progressClosure(request,progress,{stage:"published",publication},checked,write));
    });
  }
  return unwrap(await state.operation(request));
}

function checkBinding(options,expected,{policy,plan,route},identity,action) {
  access(options,expected,policy,identity,action);
  // Вершина может продвинуться, смена цели требует новой сверки.
  const current=unwrap(publicationBinding(options,plan.settings.delivery));
  requireChange(current.mode===route.mode && current.target===route.target,"PUBLICATION_TARGET");
}

function checkPublished(options,choice,store,publication,checkAccess) {
  checkAccess();
  verifyArchivePolicy(options,choice);
  const {route,bundle}=choice;
  if(route.mode==="local") {
    requireChange(same(publication.identities,localFiles(store,bundle)),"PUBLICATION_CHANGED");
    if(bundle.cancellation) requireChange(specsDigest(store)===bundle.cancellation.specs,"PUBLICATION_CHANGED");
  }
}

// Восстановление, повторная проверка и приёмка оценивают один и тот же
// опубликованный результат. Сведения клиента не подменяют замысел и прогресс.
async function publishedOutcome(options,request,identity,choice,current,publication) {
  const {plan,bundle,initial}=choice;
  const {expected}=request;
  const view=unwrap(await options.state.registry(identity).read());
  // Новая проверка не меняет stamp и строку complete. Для приёмки
  // события и версия условной записи должны относиться к одному снимку.
  requireChange(view.projectVersion===current.projectVersion,"STALE_PROJECT");
  const leases=view.entries.filter(e=>e.expected.id===expected.id && e.expected.generation===expected.generation);
  const freshRun=latestVerification(current.events,expected,publicationKey(request,publication));
  const work={events:current.events,plan:{...plan,freshRun,cancelled:current.cancelled,leases,pending:view.pending,
    contracts:options.revisionFacts?.contracts,facts:{...options.workFacts,stale:plan.blocked}}};
  const outcome=()=>publicationSnapshot(options,work,request,bundle,publication,initial);
  return {view,outcome};
}

// Единственное исключение из чтения активного change. Само наличие архива
// ничего не разрешает. Для Git дополнительно нужна актуальная сверка цели.
export async function publishedWork(options,expected,action) {
  const {state}=options;
  const current=unwrap(await state.inspect(expected));
  const pending=current.pending.find(row=>row.events?.[0]?.type==="complete" && row.events[0].closure &&
    row.closure?.stage==="published");
  if(!pending) return;
  requireChange(current.pending.length===1 && current.status==="active" && same(current.stamp,expected),"STALE_REVISION");
  const {operationId,digest:hash}=pending.request;
  const request={expected,operationId,digest:hash};
  const row=unwrap(await state.operation(request));
  requireChange(same(row,pending),"STALE_OPERATION");
  const choice=await confirmedChoice(state,row,request);
  const identity=access(options,expected,choice.policy,undefined,action);
  const checkAccess=()=>checkBinding(options,expected,choice,identity,action);
  const {store}=await verifiedStore(options);
  requireChange(store===options.projectBinding.store,"INVALID_BINDING");
  const {publication}=row.closure;
  const check=()=>checkPublished(options,choice,store,publication,checkAccess);
  const refresh=async()=>{
    if(choice.route.mode==="git") {
      if(!options.publication?.observe) unwrap(failure("PUBLICATION_UNAVAILABLE","UNKNOWN"));
      const actual=unwrap(await observePublication(options.publication,request,choice.bundle,choice.route,row.closure.reference));
      requireChange(same(publication,actual),"PUBLICATION_HEAD");
    }
    requireChange(same(row,unwrap(await state.operation(request))),"STALE_OPERATION");
    check();
  };
  const binding=publicationKey(request,publication);
  const work=await publishedOutcome(options,request,identity,choice,current,publication);
  await refresh();
  return {...work,publication:binding,check,refresh};
}

async function confirmedChoice(state,row,{expected,operationId,digest:hash}) {
  const {choice}=unwrap(await state.snapshot(row.request.effect.snapshot));
  requireChange(digest({choice,operationId})===hash && same(choice.plan.stamp,expected),"SNAPSHOT_MISMATCH");
  return choice;
}

async function finalize(options,request,row,identity) {
  const {state}=options;
  const {expected}=request;
  const choice=await confirmedChoice(state,row,request);
  const {bundle,plan,initial,route,policy}=choice;
  const action=row.events[0].type;
  let progress=row.closure;
  if(!progress) return failure("PUBLICATION_UNKNOWN","UNKNOWN");
  const local=route.mode==="local";
  const checkAccess=()=>checkBinding(options,expected,choice,identity,action);
  checkAccess();
  const savePending=async reference=>{
    unwrap(await state.progressClosure(request,progress,{stage:"waiting",reference},guard(checkAccess)));
  };
  const observe=()=>observePublication(options.publication,request,bundle,route,progress.reference,savePending);
  const {store}=await verifiedStore(options);
  requireChange(store===options.projectBinding.store,"INVALID_BINDING");
  if(progress.stage==="writing") {
    const saved=unwrap(await state.snapshot(progress.prepared));
    const publication={origin:request,reference:request.operationId,effects:publicationEffects(bundle),
      complete:true,integrated:true,activeAbsent:true,diffVerified:true};
    const publish=(verify,write)=>state.progressClosure(request,progress,{stage:"published",publication},guard(verify),write);
    const origin=()=>{
      checkAccess();
      requireChange(saved.choice.origin &&
        saved.choice.origin===finishOrigin({root:options.root,store},choice.identity.workspace),"WORKSPACE_CHANGED");
    };
    // После rename подтверждаем происхождение каталога без повторной записи.
    const recover=()=>{
      origin();
      const ids=localFiles(store,bundle);
      requireChange(same(saved.choice.archiveIds,archiveIdentities(store,bundle,true)),"ARCHIVE_CHANGED");
      return ids;
    };
    if(guard(recover)().status==="READY") progress=unwrap(await publish(recover,recover));
    else {
      origin();
      // Не запускаем OpenSpec archive повторно. Только уже начатая замена
      // правил в исходном каталоге допускает дописывание по журналу.
      progress=unwrap(await withVerifiedBinding(options,{id:expected.id},context=>attempt(async()=>{
        const {binding}=context;
        const inspect=()=>{
          origin();
          verifyArchivePolicy(options,choice);
          requireChange(same(saved.choice.archiveIds,archiveIdentities(store,bundle)),"ARCHIVE_CHANGED");
          return partialArchive(binding,bundle,saved);
        };
        inspect();
        // Записана только часть спецификаций. Допуск заново вычисляется
        // по полному сохранённому результату, а не по смешанному дереву.
        requireChange(action==="complete","INVALID_ACTION");
        const work=await activeWork(options,{expected},context,undefined,action,row);
        const files=Object.fromEntries(Object.entries(saved.after).map(([path,data])=>[path,Buffer.from(data,"base64")]));
        const input=()=>decisionInputs(options,work,request,bundle,undefined,undefined,files);
        // Проверка могла быть отозвана и пройдена заново. Свежий допуск
        // обязан подтверждать тот же предмет, результат и исходные поставки.
        const current=admitted(await clientOutcome(options,input(),options.evidence??[],action));
        requireChange(initial.basis.target===current.basis.target &&
          same(initial.basis.subject,current.basis.subject),"PUBLICATION_RESULT");
        requireChange(preservedDeliveries(initial.basis,current.basis,route,publication,plan.settings.delivery),
          "DELIVERY_ORIGIN");
        await authorize(options,request,route);
        const verify=()=>{
          requireChange(same(current,admitted(evaluateOutcome(input(),options.evidence??[],action))),"STALE_PREVIEW");
          return inspect();
        };
        return lockedChange(options.root,async lock=>publish(verify,()=>
          publishLocal(binding,bundle,saved,lock,origin,verify())));
      })));
    }
  }
  if(!local) {
    if(!options.publication?.observe) return failure("PUBLICATION_UNAVAILABLE","UNKNOWN");
    const publication=unwrap(await observe());
    progress=unwrap(await state.progressClosure(request,progress,{stage:"published",publication},guard(checkAccess)));
  }
  const {publication}=progress;
  const checkFiles=()=>checkPublished(options,choice,store,publication,checkAccess);
  checkFiles();
  const current=unwrap(await state.inspect(expected));
  requireChange(same(current.stamp,expected) && current.status===plan.status,"STALE_REVISION");
  if(action==="archive") {
    if(!local) requireChange(same(publication,unwrap(await observe())),"PUBLICATION_HEAD");
    unwrap(await authorizeOutcome(options,{stamp:expected},action));
    const proof={operationId:request.operationId,digest:request.digest,status:"READY",
      sha256:digest(publication),reconciledBy:identity};
    unwrap(await state.commit(row.request,row.events,proof,guard(checkFiles)));
    return unwrap(await state.outcome(expected,request.operationId));
  }
  const {outcome}=await publishedOutcome(options,request,identity,choice,current,publication);
  const input=()=>coveragePlan(outcome(),{...options,operationId:request.operationId,mode:"final"});
  const snapshot=input();
  const final=admitted(await clientOutcome(options,snapshot,options.evidence??[],"complete"));
  const changed=initial.basis.target!==final.basis.target;
  const reassessment=changed?snapshot.reassessment:undefined;
  if(changed) requireChange(reassessment?.target===final.basis.target && reassessment.verified===true &&
    /^[0-9a-f]{64}$/.test(reassessment.sha256),"PUBLICATION_RESULT");
  requireChange(preservedDeliveries(initial.basis,final.basis,route,publication,plan.settings.delivery),
    "DELIVERY_ORIGIN");
  if(!local) requireChange(same(publication,unwrap(await observe())),"PUBLICATION_HEAD");
  const protocol={...request,route,publication,initial,final,reassessment,bundle,policy,actor:choice.identity,
    freshRun:snapshot.freshRun,confirmedBy:identity};
  const proof={operationId:request.operationId,digest:request.digest,status:"READY",protocol,
    sha256:digest(protocol),reconciledBy:identity};
  unwrap(await state.commit(row.request,row.events,proof,guard(()=>{
    const latest=input();
    requireChange((!changed || same(reassessment,latest.reassessment)) &&
      same(final,admitted(evaluateOutcome(latest,options.evidence??[],"complete"))),"STALE_PREVIEW");
    checkFiles();
  })));
  return unwrap(await state.outcome(expected,request.operationId));
}

/**
 * @param {import("./types.js").Request} input
 * @param {import("./types.js").ArchiveBundle|undefined} proposed
 * @param {import("./types.js").CoreOptions} options
 * @returns {Promise<import("./types.js").CoreResult>}
 */
export function advanceClosure(input,proposed,options) {
  return advance(input,proposed,options,"complete");
}

export function advanceCancelledArchive(input,proposed,options) {
  return advance(input,proposed,options,"archive");
}

function advance(input,proposed,options,action) {
  return attempt(async()=>{
    const {state}=options;
    const {expected,operationId,digest:fingerprint}=structuredClone(input);
    const request={expected,operationId,digest:fingerprint};
    const bundle=structuredClone(proposed);
    const {policyHash}=unwrap(await state.project());
    const identity=access(options,expected,policyHash,undefined,action);
    unwrap(await authorizeOutcome(options,{stamp:expected},action));
    const found=await state.operation(request);
    let row;
    if(found.status==="READY") {
      row=found.value;
      requireChange(row.events[0].type===action && row.events[0].closure,"OPERATION_CONFLICT");
      if(bundle) requireChange(same(bundle,unwrap(await state.snapshot(row.request.effect.snapshot)).choice.bundle),
        "OPERATION_CONFLICT");
    } else {
      if(found.reasons[0].code!=="OPERATION_NOT_FOUND") return found;
      const receipt=unwrap(await state.closureReceipt(expected));
      if(receipt) {
        access(options,expected,policyHash,identity,action);
        return {...failure("ALREADY_COMPLETED"),receipt};
      }
      if(!bundle) return found;
      requireChange(same(bundle.expected,expected),"STALE_PREVIEW");
      row=await start(options,request,bundle,action);
    }
    if(row.phase==="done") {
      access(options,expected,policyHash,identity,action);
      return row.result;
    }
    return finalize(options,request,row,identity);
  });
}

async function cancellation(options,input,operationId,confirmed) {
  const {state}=options;
  const {expected,action,reason,replacement}=structuredClone(input);
  const body={expected,action,reason,replacement};
  requireChange(["cancel","supersede"].includes(action),"INVALID_CANCELLATION");
  const {policyHash}=unwrap(await state.project());
  const identity=access(options,expected,policyHash,undefined,action);
  unwrap(await authorizeOutcome(options,{stamp:expected},action));
  if(confirmed) {
    const found=await state.operation({expected,operationId,digest:confirmed});
    if(found.status==="READY") {
      const row=found.value;
      requireChange(row.phase==="done" && row.events[0].managed && row.events[0].type===action &&
        row.events[0].reason===reason && row.events[0].replacement?.id===replacement,"OPERATION_CONFLICT");
      access(options,expected,policyHash,identity,action);
      return row.result;
    }
    if(found.reasons[0].code!=="OPERATION_NOT_FOUND") return found;
  }
  return withVerifiedBinding(options,{id:expected.id},context=>attempt(async()=>{
    const {binding,snapshot}=await activeSnapshot(options,{expected},context,undefined,action);
    const view=unwrap(await state.registry(identity).read());
    let target;
    if(action==="supersede") {
      const key={project:expected.project,store:expected.store,id:replacement};
      const {activeGeneration:generation}=unwrap(await state.lookup(key));
      requireChange(generation,"INVALID_REPLACEMENT");
      target=unwrap(await state.inspect({...key,generation}));
    }
    const decision=unwrap(cancellationDecision(body,target,view));
    const hash=digest({body,operationId,identity,snapshot,decision,target:target?.stamp});
    const verify=()=>{
      access(options,expected,policyHash,identity,action);
      verifyCurrent(options,binding,snapshot,"before");
    };
    verify();
    if(!confirmed) return ok({...body,operationId,digest:hash});
    requireChange(hash===confirmed,"STALE_PREVIEW");
    const request={expected,operationId,digest:hash,replacement:target?.stamp,projectVersion:view.projectVersion};
    const event=coreEvent(request,action,identity.actor,{...decision,identity,managed:true});
    unwrap(await state.commit(request,[event],undefined,guard(verify)));
    return unwrap(await state.outcome(expected,operationId));
  }));
}

export function previewCancellation(options,input,operationId=randomUUID()) {
  return attempt(()=>cancellation(options,input,operationId));
}

export function applyCancellation(input,options) {
  return attempt(()=>{
    requireChange(input.operationId && input.digest,"CONFIRM_CHANGE");
    return cancellation(options,input,input.operationId,input.digest);
  });
}

/**
 * @param {import("./types.js").Request} input
 * @param {import("./types.js").CoreOptions} options
 * @returns {Promise<import("./types.js").CoreResult>}
 */
export function withdrawClosure(input,options) {
  return attempt(async()=>{
    const {state}=options;
    const {expected,operationId,digest:fingerprint}=structuredClone(input);
    const request={expected,operationId,digest:fingerprint};
    const {policyHash}=unwrap(await state.project());
    const row=unwrap(await state.operation(request));
    const action=row.events[0].type;
    requireChange(["complete","archive"].includes(action) && row.events[0].closure,"OPERATION_CONFLICT");
    const identity=access(options,expected,policyHash,undefined,action);
    unwrap(await authorizeOutcome(options,{stamp:expected},action));
    if(row.phase==="done") {
      access(options,expected,policyHash,identity,action);
      return row.result;
    }
    const {choice,before}=unwrap(await state.snapshot(row.request.effect.snapshot));
    const {route,bundle,plan}=choice;
    const check=()=>{
      access(options,expected,policyHash,identity,action);
      const current=unwrap(publicationBinding(options,plan.settings.delivery));
      requireChange(current.mode===route.mode && current.target===route.target,"PUBLICATION_TARGET");
    };
    check();
    if(row.closure?.stage==="published") return finalize(options,request,row,identity);
    const prepared=row.closure && unwrap(await state.snapshot(row.closure.prepared));
    if(row.closure?.stage==="writing") {
      // Даже потеря ответа после последнего rename не означает отказа.
      // При наличии эффекта завершаем сверку по тому же ключу.
      const {store}=await verifiedStore(options);
      requireChange(store===options.projectBinding.store,"INVALID_BINDING");
      if(guard(()=>localFiles(store,bundle))().status==="READY") return finalize(options,request,row,identity);
      const partial=await withVerifiedBinding(options,{id:expected.id},({binding})=>
        guard(()=>partialArchive(binding,bundle,prepared))());
      if(partial.status==="READY") return finalize(options,request,row,identity);
    }
    await authorize(options,request,route,true);
    check();
    const evidence=unwrap(await withdrawalProof(options,request,choice,row.closure,identity));
    if(evidence.published) return finalize(options,request,row,identity);
    return withVerifiedBinding(options,{id:expected.id},context=>attempt(async()=>{
      const {binding}=context;
      const prefix="openspec/changes/"+expected.id+"/";
      const source=Object.fromEntries(Object.entries(before).filter(([path])=>path.startsWith(prefix))
        .map(([path,data])=>[path.slice(prefix.length),data]));
      unwrap(await authorizeOutcome(options,{stamp:expected},action));
      const verify=guard(()=>{
        check();
        requireChange(bindingInputs(binding)===bundle.controls &&
          same(encode(changeFiles(binding.changeDir)),source),"CHANGE_CHANGED");
        if(route.mode==="local") {
          savedArchiveSource(binding,bundle);
          if(row.closure) {
            requireChange(prepared.choice.origin &&
              prepared.choice.origin===finishOrigin(binding,choice.identity.workspace) &&
              same(archiveIdentities(binding.store,bundle),prepared.choice.archiveIds),"CHANGE_CHANGED");
          }
        }
      });
      const {result}=unwrap(await state.withdraw(request,row.closure,evidence,verify));
      return result;
    }));
  });
}
