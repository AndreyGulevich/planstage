import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { attachPlanningChat, links } from "../storage/codex-links.mjs";
import { cancelPlanning, expiredPlanning, planningJournal, planningOwner, reservePlanning, startPlanningCheck,
  takePlanningCheck } from "../storage/planning-journal.mjs";
import { position } from "../storage/transactions.mjs";
import { historyAccess } from "./codex-access.mjs";
import { observation } from "./codex-observe.mjs";
import { blocked, hash, inventory, unknown } from "./enroll.mjs";
import { checkPlanningOwner, checkPlanningProfile, planningAccess, planningCliCapabilities } from "./planning-access.mjs";
import { candidateDigest, inspectCandidate } from "./planning-candidate.mjs";
import { recoverCreation, repeatPlanning } from "./planning-recovery.mjs";
import { checkScope, verifyCreatedPlan, writePlanning } from "./planning-write.mjs";
import { normalizeBrief, renderPrompt } from "./planning-input.mjs";

const uuid = value => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const ready = value => ({status:"READY",value});
const find = (snapshot,id) => snapshot.rows.find(row=>row.requestId === id);
const origin = row => row.lastPhase ?? row.phase;
const delivered = row => ["queued","matched","previewed","writing","created","linked"].includes(row.phase);
const inputErrors = ["INVALID_BRIEF","INVALID_MATERIALS","INVALID_CONSTRAINTS","PROMPT_TOO_LARGE","SENSITIVE_CONTEXT"];

function failure(error) {
  if (inputErrors.includes(error?.message) || ["CONFLICT","REQUEST_EXPIRED","PLANNING_OWNER_CHANGED","PLANNING_SCOPE_CHANGED"].includes(error?.message))
    return blocked(error.message);
  if (error?.message==="REGISTRY_UNAVAILABLE") return unknown(error.message);
  if (error?.message==="CODEX_OBSERVATION") return unknown("CHECK_DESKTOP");
  return unknown("PLANNING_UNCERTAIN");
}

function view(row) {
  const {requestId,phase} = row;
  const value = {requestId,phase};
  if (phase==="created" || phase==="linked") Object.assign(value,{plan:row.attempt.planId,linked:phase==="linked"});
  if (origin(row)==="writing" || phase==="created") value.reason = "RECONCILE_REQUIRED";
  else if (row.reason) value.reason = row.reason;
  return ready(value);
}

// Даже запоздалый ответ enqueue может застать уже созданный план.
async function visible(base,api,row) {
  if (row.phase!=="created" && row.phase!=="linked") return view(row);
  try {
    checkScope(base,row);
    const history=await historyAccess(base,api,row.attempt.planId,row.actor,row.actorSource);
    if (history.status!=="READY") return history;
    checkScope(base,row);
    await checkPlanningProfile(base,row);
    await history.value.guard();
    await checkPlanningProfile(base,row);
    checkScope(base,row);
    return view(row);
  } catch (error) { return failure(error); }
}

function form(root,scope,area,requestId,brief) {
  const {actor,actorSource,actorDigest,branch,head,permissions,planningCommand,
    ownerScopeDigest,desktopDigest,scopeDigest,contextDigest} = scope;
  const normalized = normalizeBrief(root,scope.catalog,brief);
  const text = renderPrompt(normalized,{requestId,planningCommand});
  const {constraints,description,materials} = normalized;
  const constraintsDigest = hash(constraints);
  const intentDigest = hash({area,actor,constraints,description,materials});
  const digest = hash({template:1,requestId,text,scopeDigest,contextDigest,desktopDigest});
  return {
    preview:{requestId,digest,text,branch,head,actor,actorSource,permissions},
    reservation:{requestId,actor,actorSource,actorDigest,ownerScopeDigest,desktopDigest,
      scopeDigest,contextDigest,constraintsDigest,digest,intentDigest},
  };
}

// Короткие изменения по версии строки, без ожидания Desktop под блокировкой.
function changeRow(journal,row,mutate) {
  const {version} = journal.read();
  const result = journal.change(version,draft=>{
    const current = find(draft,row.requestId);
    if (current?.rowVersion!==row.rowVersion) throw Error("CONFLICT");
    mutate(current,draft);
  });
  return find(result,row.requestId);
}

function finish(row,phase) {
  Object.assign(row,{phase,updatedAt:Date.now()});
  delete row.lastPhase;
  delete row.reason;
  delete row.ownerHost;
  delete row.ownerPid;
}

function checkThread(root,thread,id) {
  if (!uuid(id) || thread.id!==id || realpathSync(thread.cwd)!==realpathSync(root))
    throw Error("CODEX_THREAD");
}

export function checkedDesktop({root,desktop},scope) {
  async function checked(result) {
    try { return await result; }
    finally { scope.guardActor(); }
  }
  return {
    async read(id) {
      const thread = await checked(desktop.read(id));
      checkThread(root,thread,id);
      return thread;
    },
    turns:(...args)=>checked(desktop.turns(...args)),
    items:(...args)=>checked(desktop.items(...args)),
    queue:(...args)=>checked(desktop.queue(...args)),
  };
}

/**
 * Заполняет только локальный снимок строки после полного обхода. Вызывающий
 * повторяет допуск и сверяет версию перед изменением журнала.
 * @param {import("../storage/planning-journal.mjs").PlanningRow} row
 * @returns {Promise<void>}
 */
export async function requireMatched(row,desktop) {
  if (!row.threadId || row.sentAt===undefined) throw Error("CODEX_OBSERVATION");
  const result = await observation(desktop,{...row,phase:"sending"},{threadId:row.threadId});
  if (!uuid(result.turnId)) throw Error("CODEX_OBSERVATION");
  row.turnId = result.turnId;
  if (result.queueId) row.queueId = result.queueId;
}

function checkExpiry(row) {
  if (expiredPlanning(row,Date.now())) throw Error("REQUEST_EXPIRED");
}

// По истечении резерва ищем подтверждённые ID во всех состояниях каталога.
// Неполная опись не доказывает отсутствие плана и не разрешает отправку.
function priorResult(base,snapshot,reservation) {
  const saved=snapshot.rows.filter(row=>row.intentDigest===reservation.intentDigest &&
    row.actor===reservation.actor && ["created","linked"].includes(row.phase));
  const latest=saved.at(-1);
  if (!latest || !expiredPlanning(latest,Date.now())) return {previous:latest,catalogMatch:false};
  const ids=new Set(inventory(base,true).documents.map(([id])=>id));
  return {previous:saved.findLast(row=>ids.has(row.attempt.planId)),catalogMatch:true};
}

// Повтор перед началом записи проверяет тот же вход, не меняя поколение и журнал.
export async function prepareCandidate(base,api,row,input) {
  try {
    if (!["matched","previewed"].includes(row.phase)) return blocked("NOT_MATCHED");
    checkExpiry(row);
    const snapshot = structuredClone(input);
    const access = await planningAccess(base,api,row);
    if (access.status!=="READY") return access;
    const scope = access.value;
    scope.guardActor();
    await requireMatched({...row},checkedDesktop(base,scope));
    scope.guardActor();
    await scope.guard();
    scope.guardActor();
    const prepared = await inspectCandidate(base,api,row,snapshot,scope);
    scope.guardActor();
    if (prepared.status!=="READY") return prepared;
    await scope.guard();
    scope.guardActor();
    checkExpiry(row);
    return prepared;
  } catch (error) { return failure(error); }
}

async function deliver(base,api,scope,journal,initial,brief) {
  const {desktop,root} = base, reader = checkedDesktop(base,scope);
  let row = initial, threadId;
  function start(phase,data) {
    scope.guardActor();
    // Относительный путь мог стать симлинком во время ожидания Desktop.
    const {preview} = form(root,scope,journal.scope,row.requestId,brief);
    if (preview.digest!==row.digest) throw Error("STALE_PREVIEW");
    row = changeRow(journal,row,current=>{
      const updatedAt = Date.now();
      Object.assign(current,planningOwner(),data,{phase,updatedAt});
      if (phase==="sending") current.sentAt = updatedAt;
    });
    scope.guardActor();
    return preview.text;
  }
  try {
    start("creating");
    const created = await desktop.create("PlanStage","implement");
    scope.guardActor();
    checkThread(root,created,created.id);
    threadId = created.id;
    await reader.read(threadId);
    await scope.guard();
    start("opening",{threadId});
    await desktop.open(threadId);
    scope.guardActor();
    await reader.read(threadId);
    const {data,nextCursor} = await reader.turns(threadId);
    if (!Array.isArray(data) || data.length>50 || (data.length ? !uuid(data[0]?.id) : nextCursor!==null))
      throw Error("CODEX_OBSERVATION");
    await scope.guard();
    const text = start("sending",{previousTurnId:data[0]?.id ?? null});
    const {queueId} = await desktop.enqueue(threadId,row.clientUserMessageId,text);
    scope.guardActor();
    if (typeof queueId!=="string" || !/^[^\s\x00-\x1f]{1,512}$/u.test(queueId)) throw Error("CODEX_QUEUE");
    const current = find(journal.read(),row.requestId);
    if (current.rowVersion!==row.rowVersion) {
      // CLI уже мог подтвердить ход или отозвать запрос.
      checkPlanningOwner(base,current);
      return visible(base,api,current);
    }
    const queued = changeRow(journal,row,current=>{
      finish(current,"queued");
      current.queueId = queueId;
    });
    return view(queued);
  } catch {
    // Ответ мог потеряться после эффекта. Нельзя повторно открывать или отправлять.
    try {
      scope.guardActor();
      const current = find(journal.read(),row.requestId);
      if (current.rowVersion!==row.rowVersion) {
        checkPlanningOwner(base,current);
        if (delivered(current) || current.phase==="cancelled") return visible(base,api,current);
      } else {
        changeRow(journal,row,draft=>{
          finish(draft,"unknown");
          draft.lastPhase = row.phase;
          draft.reason = "CHECK_DESKTOP";
          if (threadId) draft.threadId = threadId;
        });
      }
    } catch { /* Сохранённое перед эффектом намерение остаётся для сверки. */ }
    return unknown("CHECK_DESKTOP");
  }
}

/** @returns {import("./planning-types.js").Planning} */
export function planning(base,api) {
  const {root} = base, previews = new Map();

  async function preview(input) {
    try {
      const brief = structuredClone(input);
      const access = await planningAccess(base,api);
      if (access.status!=="READY") return access;
      const scope = access.value;
      scope.guardActor();
      const {preview,reservation} = form(root,scope,planningJournal(root).scope,randomUUID(),brief);
      if (previews.size>=128) previews.delete(previews.keys().next().value);
      previews.set(preview.requestId,{brief,reservation,expires:Date.now()+300000});
      return ready(preview);
    } catch (error) { return failure(error); }
  }

  function revokeCheck(journal,snapshot,requestId) {
    const pending = snapshot.checking?.find(entry=>entry.requestId===requestId);
    if (!pending) return false;
    checkPlanningOwner(base,pending);
    journal.change(snapshot.version,draft=>takePlanningCheck(draft,requestId));
    return true;
  }

  async function send(input) {
    try {
      if (!input || input.acceptDesktopPermissions!==true ||
          Object.keys(input).some(key=>!["requestId","digest","acceptDesktopPermissions"].includes(key)))
        return blocked("CONFIRM_REQUIRED");
      const {requestId,digest} = input;
      if (!uuid(requestId) || typeof digest!=="string" || !/^[a-f0-9]{64}$/.test(digest))
        return blocked("INVALID_CONFIRMATION");
      const journal = planningJournal(root), initial = journal.read(), existing = find(initial,requestId);
      if (existing) {
        checkPlanningOwner(base,existing);
        if (existing.digest!==digest) return blocked("CONFLICT");
        if (existing.phase==="cancelled") return blocked("CANCELLED");
        return delivered(existing) ? visible(base,api,existing) : unknown("CHECK_DESKTOP");
      }
      const cached = previews.get(requestId);
      if (!cached || cached.checking || cached.expires<=Date.now() || cached.reservation.digest!==digest)
        return blocked("STALE_PREVIEW");
      checkPlanningOwner(base,cached.reservation);
      journal.change(initial.version,draft=>startPlanningCheck(draft,cached.reservation,cached.expires,Date.now()));
      cached.checking = true;
      let reserved;
      try {
        const access = await planningAccess(base,api);
        if (access.status!=="READY") return access;
        const scope = access.value;
        scope.guardActor();
        const prepared = form(root,scope,journal.scope,requestId,cached.brief);
        const snapshot=journal.read();
        const {previous,catalogMatch}=priorResult(base,snapshot,cached.reservation);
        if (previous) {
          // Запись первого окна уже изменила каталог. Совпадение намерения
          // позволяет вернуть только результат, без нового эффекта.
          if (prepared.reservation.intentDigest!==previous.intentDigest ||
              scope.scopeDigest!==cached.reservation.scopeDigest) return blocked("STALE_PREVIEW");
          const result=await visible(base,api,previous);
          scope.guardActor();
          const pending=journal.read().checking?.find(entry=>entry.requestId===requestId);
          if (pending?.digest!==digest || previews.get(requestId)!==cached || Date.now()>=cached.expires ||
              !catalogMatch && expiredPlanning(previous,Date.now())) return blocked("STALE_PREVIEW");
          if (catalogMatch && result.status==="READY") return ready({...result.value,catalogMatch:true});
          return result;
        }
        if (prepared.preview.digest!==digest || previews.get(requestId)!==cached) return blocked("STALE_PREVIEW");
        // Сверка и резерв атомарно потребляют одну и ту же отметку проверки.
        reserved = journal.change(snapshot.version,draft=>{
          const pending = takePlanningCheck(draft,requestId), now = Date.now();
          if (pending.digest!==digest || pending.expires!==cached.expires || now>=pending.expires)
            throw Error("CONFLICT");
          reservePlanning(draft,prepared.reservation,now);
        });
        return deliver(base,api,scope,journal,find(reserved,requestId),cached.brief);
      } finally {
        previews.delete(requestId);
        if (!reserved) revokeCheck(journal,journal.read(),requestId);
      }
    } catch (error) { return failure(error); }
  }

  async function inspect(requestId,action) {
    try {
      if (!uuid(requestId)) return blocked("INVALID_REQUEST");
      const cached = previews.get(requestId);
      const journal = planningJournal(root), snapshot = journal.read(), row = find(snapshot,requestId);
      if (!row && action!=="status") {
        if (cached) checkPlanningOwner(base,cached.reservation);
        const revoked = revokeCheck(journal,snapshot,requestId);
        if (!cached && !revoked) return blocked("REQUEST_NOT_FOUND");
        previews.delete(requestId);
        return action==="cancel" ? ready({requestId,phase:"cancelled"}) : blocked("NOT_SENT");
      }
      if (!row) return blocked("REQUEST_NOT_FOUND");
      checkPlanningOwner(base,row);
      if (action==="status" || row.phase==="cancelled" || ["writing","created","linked"].includes(origin(row)))
        return visible(base,api,row);
      if (action==="cancel")
        return view(changeRow(journal,row,(_,draft)=>cancelPlanning(draft,requestId,Date.now())));
      if (row.sentAt===undefined) return unknown("CHECK_DESKTOP");
      const access = await planningAccess(base,api,row);
      if (access.status!=="READY") return access;
      const scope = access.value;
      scope.guardActor();
      await requireMatched(row,checkedDesktop(base,scope));
      await scope.guard();
      scope.guardActor();
      return view(changeRow(journal,row,current=>{
        if (current.phase==="matched" || current.phase==="previewed") return;
        finish(current,"matched");
        current.turnId = row.turnId;
        if (row.queueId) current.queueId = row.queueId;
      }));
    } catch (error) { return failure(error); }
  }

  async function previewCandidate(requestId,input) {
    try {
      if (!uuid(requestId)) return blocked("INVALID_REQUEST");
      const journal = planningJournal(root);
      let row = find(journal.read(),requestId);
      // Нечитаемый stdin отзывает просмотр (в том числе незавершённый),
      // но не начинает сверку доставки и не затрагивает начатую запись.
      const invalid = !input || typeof input !== "object" || Array.isArray(input);
      if (invalid && !["matched","previewed"].includes(row?.phase)) return blocked("INVALID_INPUT");
      if (!row) return blocked("REQUEST_NOT_FOUND");
      checkPlanningOwner(base,row);
      if (origin(row)==="writing") return ready({state:"writing",requestId});
      if (!["sending","queued","matched","previewed"].includes(origin(row))) return blocked("NOT_MATCHED");
      checkExpiry(row);
      // Первый переход из очереди требует истории. В этих фазах доказательства ещё нет.
      if (!row.turnId) {
        input = structuredClone(input);
        const matched = await inspect(requestId,"reconcile");
        if (matched.status!=="READY") return matched;
        if (matched.value.phase!=="matched") return blocked("NOT_MATCHED");
        row = find(journal.read(),requestId);
        checkPlanningOwner(base,row);
        if (origin(row)==="writing") return ready({state:"writing",requestId});
        if (row.phase!=="matched") return blocked("CONFLICT");
      }
      if (row.scopeDigest!==hash([row.ownerScopeDigest,position(root).branch,row.desktopDigest]))
        return blocked("PLANNING_SCOPE_CHANGED");
      // До первого ожидания для уже подтверждённого хода отзываем даже тот же текст.
      row = changeRow(journal,row,current=>{
        checkExpiry(current);
        finish(current,"matched");
        current.candidateGeneration++;
        delete current.candidateProof;
      });
      if (invalid) return blocked("INVALID_INPUT");
      const prepared = await prepareCandidate(base,api,row,input);
      if (prepared.status!=="READY") return prepared;
      const {scope,view,inputHash,contextDigest,builderDigest} = prepared.value;
      scope.guardActor();
      changeRow(journal,row,current=>{
        checkExpiry(current);
        if (!view.canCreate) return;
        finish(current,"previewed");
        current.candidateProof = {inputHash,contextDigest,builderDigest};
      });
      return ready(view);
    } catch (error) { return failure(error); }
  }

  // Сохранённое создание не откатывается при сбое связи. Оба журнала
  // меняются короткими отдельными шагами, без ожидания под блокировкой.
  async function attach(journal,requestId,plan) {
    let row=find(journal.read(),requestId);
    checkScope(base,row);
    if (row.attempt.planId!==plan.id || row.attempt.revision!==plan.revision ||
        !["created","linked"].includes(row.phase)) return unknown("WRITE_UNCERTAIN");
    await checkPlanningProfile(base,row);
    checkScope(base,row);
    if (plan.reason || row.phase==="linked") return ready({...plan,linked:row.phase==="linked"});
    async function deferred() {
      checkScope(base,row);
      await checkPlanningProfile(base,row);
      checkScope(base,row);
      return ready({...plan,linked:false,reason:"RECONCILE_REQUIRED"});
    }
    const history=()=>historyAccess(base,api,plan.id,row.actor,row.actorSource);
    const before=await history();
    checkScope(base,row);
    if (before.status!=="READY") return deferred();
    const access=await planningAccess(base,api,row);
    checkScope(base,row);
    if (access.status!=="READY") {
      if (access.reasons.some(reason=>["ACTOR_CHANGED","PLANNING_SCOPE_CHANGED"].includes(reason))) return access;
      return deferred();
    }
    const scope=access.value;
    function guard() {
      scope.guardRegistration();
      checkScope(base,row);
      if (find(journal.read(),requestId)?.rowVersion!==row.rowVersion) throw Error("CONFLICT");
      if (verifyCreatedPlan(api,row,plan).reason) throw Error("REVISION_CHANGED");
    }
    try {
      await checkedDesktop(base,scope).read(row.threadId);
      await scope.guard();
      guard();
      const after=await history();
      if (after.status!=="READY") throw Error("HISTORY_UNAVAILABLE");
      guard();
      await before.value.guard();
      // Пока читали реестр, Desktop мог сменить профиль. Дальше до
      // фиксации связи остаются только синхронные проверки и записи.
      await checkPlanningProfile(base,row);
      guard();
      const store=links(root,scope.profileHash,after.value.binding);
      if (!row.groupId) row=changeRow(journal,row,current=>{
        scope.guardActor();
        Object.assign(current,{groupId:randomUUID(),linkId:randomUUID(),updatedAt:Date.now()});
      });
      const {actor,threadId,groupId,linkId}=row;
      store.change(store.read().version,draft=>{
        guard();
        attachPlanningChat(draft,store.scope,{plan:plan.id,actor,threadId,groupId,linkId});
      });
      guard();
      changeRow(journal,row,current=>{
        scope.guardActor();
        finish(current,"linked");
      });
      return ready({...plan,linked:true});
    } catch (error) {
      scope.guardActor();
      if (error?.message==="PLANNING_SCOPE_CHANGED") throw error;
      return deferred();
    }
  }

  async function reconcileCreation(requestId) {
    try {
      if (!uuid(requestId)) return blocked("INVALID_REQUEST");
      const journal=planningJournal(root), row=find(journal.read(),requestId);
      if (row?.phase==="matched" && row.previousOperationIds?.length) {
        checkScope(base,row);
        return ready({requestId,phase:"matched",reason:"NOT_APPLIED"});
      }
      if (!row?.attempt) return inspect(requestId,"reconcile");
      checkScope(base,row);
      const recovered=await recoverCreation(base,api,row);
      if (recovered.status!=="READY") return recovered;
      checkScope(base,row);
      if (recovered.value.state==="notApplied") return ready({requestId,phase:"matched",reason:"NOT_APPLIED"});
      const result=await attach(journal,requestId,recovered.value.plan);
      if (result.status!=="READY") return result;
      checkScope(base,row);
      const {id:plan,linked,reason}=result.value;
      return ready({requestId,phase:linked?"linked":"created",plan,linked,...(reason&&{reason})});
    } catch (error) { return failure(error); }
  }

  async function create(requestId,input) {
    try {
      if (!uuid(requestId) || !input || Object.keys(input).some(k=>!["digest","constraints","candidate"].includes(k)))
        return blocked("INVALID_REQUEST");
      const journal=planningJournal(root), row=find(journal.read(),requestId);
      if (!row) return blocked("REQUEST_NOT_FOUND");
      checkPlanningOwner(base,row);
      const {digest,...data}=structuredClone(input);
      const proof=row.candidateProof;
      if (!proof || digest!==candidateDigest(row,proof)) return blocked("STALE_PREVIEW");
      if (row.attempt) {
        const result=await repeatPlanning(base,api,row,data);
        return result.status==="READY" ? await attach(journal,requestId,result.value) : result;
      }
      if (row.phase!=="previewed") return blocked("STALE_PREVIEW");
      const prepared=await prepareCandidate(base,api,row,data);
      if (prepared.status!=="READY") return prepared;
      const {view,inputHash,contextDigest,builderDigest}=prepared.value;
      if (!view.canCreate || view.digest!==digest || proof.inputHash!==inputHash ||
          proof.contextDigest!==contextDigest || proof.builderDigest!==builderDigest)
        return blocked("STALE_PREVIEW");
      const result=await writePlanning(base,api,journal,row,prepared.value,changeRow);
      return result.status==="READY" ? await attach(journal,requestId,result.value) : result;
    } catch (error) { return failure(error); }
  }

  return {
    cliCapabilities:()=>planningCliCapabilities(base),
    preview,send,previewCandidate,create,reconcileCreation,
    status:id=>inspect(id,"status"),
    cancel:id=>inspect(id,"cancel"),
    reconcile:input=>input && Object.keys(input).length===1 && Object.hasOwn(input,"requestId")
      ? inspect(input.requestId,"reconcile") : Promise.resolve(blocked("INVALID_REQUEST")),
  };
}
