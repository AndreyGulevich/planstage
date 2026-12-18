import {operationKey,lookupOperation,reserveOperation,confirmation as confirmView} from "./operations.mjs";
import {ownerChallenge} from "./decision/authority.mjs";
import {uniqueSpecName} from "./planning/specifications.mjs";
import {migrationRecord} from "./migration-guard.mjs";
import {mkdirSync,writeFileSync,unlinkSync,realpathSync,linkSync,readdirSync,renameSync} from "node:fs";
import {hostname} from "node:os";
import {dirname,relative} from "node:path";
import {randomUUID} from "node:crypto";
import {safe,stat,pathParts} from "../config/roots.mjs";
import {read,replace} from "../storage/transactions.mjs";
import {gitIdentity,marker,claim,durable,syncDirectory} from "../storage/git-files.mjs";
import {sha256,digest,failure,operationFingerprint} from "./hash.mjs";

// Клиент Desktop использует проверенные операции этого журнала, но
// никогда не читает записи прежних версий. Область привязана к вызову
// (включая его асинхронные проверки), а не к глобальному флагу процесса.
import {AsyncLocalStorage} from "node:async_hooks";
const desktopRoot=new AsyncLocalStorage();
export const withDesktopJournal=(root,run)=>desktopRoot.run(root,run);

export function localArea(root) {
  const local=realpathSync(root);
  const desktop=desktopRoot.getStore()===root;
  if(!marker(local)) return safe(local,desktop?".planstage/local-desktop":".planstage/local-v5");
  const {top,common}=gitIdentity(local);
  return safe(common,(desktop?"planstage-desktop/":"planstage-v5/")+digest(relative(top,local)));
}

function binding(root) {
  const identity=path=>{const {dev,ino,birthtimeMs}=stat(path);return [realpathSync(path),dev,ino,birthtimeMs];};
  const git=marker(root)?gitIdentity(root):null;
  return digest([identity(root),git,git&&identity(git.common),git&&identity(git.dir)]);
}

function location(root,req) {
  if(typeof req.project!=="string" || !req.project || typeof req.operationId!=="string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/.test(req.operationId)) throw Error("OPERATION_ID");
  const area=localArea(root);
  return {area,path:"operations/"+digest([req.project,req.operationId])+".json"};
}

function checked(raw) {
  if(raw===null) return null;
  const {checksum,...entry}=JSON.parse(raw);
  if(checksum!==digest(entry) || entry.version!==1) throw Error("JOURNAL_CORRUPT");
  return entry;
}

export function completedAt(root,project,operationId) {
  const {area,path}=location(root,{project,operationId});
  const entry=checked(read(area,path));
  if(entry?.phase==="done" && entry.project===project && entry.operationId===operationId) return entry.committedAt;
}

function acquire(area) {
  mkdirSync(area,{recursive:true,mode:0o700});
  const path=safe(area,"writing");
  const content=JSON.stringify({pid:process.pid,host:hostname(),token:randomUUID()});
  try { writeFileSync(path,content,{flag:"wx",mode:0o600}); }
  catch(e) {
    if(e.code!=="EEXIST") throw e;
    const raw=read(area,"writing");
    const {pid,host}=JSON.parse(raw);
    if(host!==hostname() || !Number.isSafeInteger(pid) || pid<=0) throw Error("BUSY");
    try { process.kill(pid,0); throw Error("BUSY"); }
    catch(error) { if(error.code!=="ESRCH") throw Error("BUSY"); }
    const claim=path+"-"+sha256(raw);
    linkSync(path,claim);
    try {
      if(read(area,"writing")!==raw || stat(path).ino!==stat(claim).ino) throw Error("BUSY");
      unlinkSync(path);
    } finally {unlinkSync(claim);}
    writeFileSync(path,content,{flag:"wx",mode:0o600});
  }
  function guard() {
    if(read(area,"writing")!==content) throw Error("LOCK_LOST");
  }
  return {guard,release(){guard();unlinkSync(path);}};
}

function target(root,path) {
  pathParts(path);
  if(/^@local\/[a-f0-9]{64}\.json$/.test(path)) return safe(localArea(root),path);
  if(!/^(?:docs\/plans\/.+\.md|\.planstage\/(?:core\.yaml|receipts\/.+\.json))$/.test(path))
    throw Error("INVALID_TARGET");
  return safe(root,path);
}
export function privateKey(...key) { return "@local/"+digest(key)+".json"; }
export function storedText(root,path) {
  target(root,path);
  return read(path.startsWith("@local/")?localArea(root):root,path);
}

function store(area,path,previous,entry,guard) {
  const raw=JSON.stringify({...entry,checksum:digest(entry)});
  mkdirSync(dirname(safe(area,path)),{recursive:true,mode:0o700});
  replace(area,path,previous,raw,guard);
  return raw;
}
function importDigest(root,path) {
  // После прерывания исходник может оказаться в другой кодировке.
  const bytes=read(root,path,true);
  return bytes===null?null:sha256(Buffer.from(bytes,"base64"));
}
function validateInputs(root,entry,source=entry.access?.importSource,rollback=false) {
  // Источник импорта доступен только на чтение, в том числе при восстановлении.
  if(source && importDigest(root,source.path)!==source.source) throw Error("STALE_IMPORT");
  if(!rollback && entry.access?.ruleInputs) for(const row of [entry.access,...(entry.access.group??[])]) {
    for(const rule of row.ruleInputs) {
      if(rule.uniqueness) {
        if(!uniqueSpecName(root,rule.uniqueness)) throw Error("ARCHIVE_CHANGED");
        continue;
      }
      const current=rule.local?storedText(root,rule.path):read(root,rule.path);
      if((current===null?digest(null):sha256(current))!==rule.digest) throw Error("ARCHIVE_CHANGED");
    }
  }
  for(const [key,expected] of Object.entries(entry.inputs??{})) {
    // Декларации — входы просмотра. В список разрешённых целей записи они не входят.
    const declaration=/^\.planstage\/(?:templates\/.+\.md|(?:schemas|workflows|rules|checks|presets)\/.+\.ya?ml)$/.test(key);
    const value=declaration?read(root,key):storedText(root,key);
    if((value===null?null:sha256(value))!==expected) throw Error("STALE_REVISION");
  }
}
function rawState(root,changes) {
  for(const {path,before,after} of changes) {
    target(root,path);
    const current=storedText(root,path);
    if(current!==before && current!==after) throw Error("MANUAL_CONFLICT");
  }
}

function persist(root,area,path,entry,previous,guard,rollback=false,rollbackSource) {
  const changes=rollback?[...entry.changes].reverse():entry.changes;
  const verify=()=>{
    guard();
    if(localArea(root)!==area || entry.root!==binding(root)) throw Error("BINDING_CHANGED");
    validateInputs(root,entry,rollbackSource,rollback);
    rawState(root,changes);
  };
  verify();
  for(const step of changes) {
    const {path}=step;
    const [before,after]=rollback?[step.after,step.before]:[step.before,step.after];
    if(storedText(root,path)===after) continue;
    if(after!==null) mkdirSync(dirname(target(root,path)),{recursive:true});
    replace(path.startsWith("@local/")?area:root,path,before,after,verify);
  }
  verify();
  if(changes.some(s=>storedText(root,s.path)!==(rollback?s.before:s.after))) throw Error("MANUAL_CONFLICT");
  const result=rollback?{version:1,status:"READY",reasons:[],rolledBack:true,operationId:entry.operationId}:entry.result;
  const {changes:removed,...log}=entry;
  const phase=rollback?"rolledBack":entry.after?"after":"done";
  store(area,path,previous,{...log,phase,committedAt:new Date().toISOString(),result,...(phase==="after"&&{changes:[]})},guard);
  return result;
}

// Для каждого события сначала сохраняется намерение по дочернему ID.
// Отсутствие отметки в новом журнале означает, что вызов ещё не начинался.
function hookProgress(root,area,path,guard,authorize,side="after") {
  const phase=side==="before"?"external":"after";
  const steps=side+"Steps";
  function save(raw,entry,id,status) {
    guard();
    store(area,path,raw,{...entry,[steps]:{...entry[steps],[id]:status}},guard);
  }
  return {
    async begin(row,resolve,available) {
      const raw=read(area,path),entry=checked(raw);
      const id=row.operationId;
      if(entry.phase!==phase || !entry.result[side].some(step=>step.operationId===id))
        return failure("STALE_PREVIEW");
      const prior=entry[steps]?.[id];
      const settled=status=>status==="READY" || status==="BLOCKED" && (side==="before"||row.mode!=="required");
      if(settled(prior)) return {recorded:prior};
      if(prior) {
        let proof;
        try {proof=await resolve?.(id,side);} catch {return failure("HOOK_RECONCILE","UNKNOWN");}
        // Старый клиент мог подтвердить один обработчик только статусом.
        // При явном ID и для цепочки всегда требуется точное совпадение.
        const legacy=entry.result[side].length===1&&!entry.access.decisionMarker&&proof?.operationId===undefined;
        if(!proof||!legacy&&proof.operationId!==id) return failure("HOOK_RECONCILE","UNKNOWN");
        if(!settled(proof.status)) return failure("HOOK_RECONCILE",proof.status==="BLOCKED"?"BLOCKED":"UNKNOWN");
        save(raw,entry,id,proof.status);
        return {recorded:proof.status};
      }
      if(!available) return;
      const access=await authorize(entry);
      if(access.status!=="READY") return access;
      if(entry.root!==binding(root)) return failure("WORKTREE_CHANGED");
      validateInputs(root,entry);
      for(const file of entry.result.changes) {
        const value=storedText(root,file.path);
        if((value===null?null:sha256(value))!==file[side]) return failure("STALE_REVISION");
      }
      save(raw,entry,id,"UNKNOWN");
    },
    finish(row,status) {
      const raw=read(area,path),entry=checked(raw);
      if(entry.phase!==phase || entry[steps]?.[row.operationId]!=="UNKNOWN") throw Error("STALE_PREVIEW");
      if(status!=="UNKNOWN") save(raw,entry,row.operationId,status);
    }
  };
}

function recordAfter(area,path,guard,outcome) {
  const raw=read(area,path);
  const entry=checked(raw);
  if(entry.phase!=="after") throw Error("STALE_PREVIEW");
  if(outcome?.status!=="READY") {
    return {...failure("HOOK_INCOMPLETE",outcome?.status==="BLOCKED"?"BLOCKED":"UNKNOWN"),
      committed:true,operationId:entry.operationId,after:outcome};
  }
  const result={...entry.result,after:outcome,committed:true,status:outcome.status,reasons:outcome.reasons};
  store(area,path,raw,{...entry,phase:"done",result},guard);
  return result;
}

const conflict=()=>failure("OPERATION_CONFLICT");
function requestFingerprint({expiresAt,...request}) {return digest(request);}
function lookup(entry,request,fingerprint) {
  if(entry.project!==request.project || entry.operationId!==request.operationId ||
    entry.actorDigest!==digest(request.actor??null) || (fingerprint && entry.fingerprint!==fingerprint)) return conflict();
  if(entry.phase==="after") return {...failure("RECOVERY_REQUIRED","UNKNOWN"),committed:true,operationId:entry.operationId};
  if(["pending","external"].includes(entry.phase)) return failure("RECOVERY_REQUIRED","UNKNOWN");
  return entry.result;
}
async function permitted(root,entry,request,fingerprint,authorize) {
  const result=lookup(entry,request,fingerprint);
  if(result.reasons?.[0]?.code==="OPERATION_CONFLICT") return result;
  if(entry.root!==binding(root)) return failure("WORKTREE_CHANGED");
  if(authorize) {
    const verdict=await authorize(entry);
    if(verdict.status!=="READY") return verdict;
  }
  return result;
}
function outline(changes) {
  return changes.map(({path,before,after})=>({path,before:before===null?null:sha256(before),after:after===null?null:sha256(after)}));
}
export function unfinished(root,project,area=localArea(root)) {
  return pendingEntries(area,project).map(row=>row.operationId);
}

function journalEntries(area,project,include) {
  const folder=safe(area,"operations");
  if(!stat(folder)) return [];
  return readdirSync(folder).filter(n=>n.endsWith(".json")).flatMap(name=>{
    const row=checked(read(area,"operations/"+name));
    return row.project===project && include(row,name)?[row]:[];
  });
}

export function pendingEntries(area,project) {
  return journalEntries(area,project,row=>["pending","external","after"].includes(row.phase));
}

// Список кандидатов для recover. Не выдаём содержимое чужих операций.
export function verificationIds(area,plan,actor) {
  const author=digest(actor);
  return journalEntries(area,plan.project,(row,name)=>row.phase==="done" && row.actorDigest===author &&
    row.access?.action==="verify" && row.access.plan?.id===plan.id && row.access.plan.generation===plan.generation &&
    row.result?.outcome?.results && name===digest([plan.project,row.operationId])+".json")
    .sort((a,b)=>a.committedAt.localeCompare(b.committedAt))
    .map(row=>row.operationId);
}

// Подготовка повторяется под блокировкой. Все удалённые эффекты начинаются
// только после регистрации намерения и получают исходный ID.
export async function transact(root,request,prepare,preview=false,authorize,parent) {
  const {area,path}=location(root,request);
  const {digest:confirmation,expiresAt:requestedExpiry,...input}=request;
  const prior=lookupOperation(area,request);
  if(prior && (preview||prior.kind!=="core")) return conflict();
  if(!prior) {
    const migration=migrationRecord(safe(area,"migration"));
    if(migration?.project===request.project && migration.operationId===request.operationId) return conflict();
  }
  const fingerprint=requestFingerprint(request),origin=binding(root);
  if(!preview) {
    const entry=checked(read(area,path));
    if(entry) return permitted(root,entry,request,fingerprint,authorize);
    if(!confirmation) return failure("PREVIEW_REQUIRED");
  }
  const lock=preview?null:acquire(area);
  try {
    const saved=checked(read(area,path));
    if(saved) return preview?conflict():permitted(root,saved,request,fingerprint,authorize);
    const pending=pendingEntries(area,request.project);
    // Вложенный просмотр begin разрешён только из своего эффекта Desktop под блокировкой.
    // parent передаётся по внутренней цепочке вызовов, отдельно от полей запроса.
    if(parent) {
      const row=pending[0];
      if(!preview || request.action!=="begin" || pending.length!==1 || row.phase!=="external" ||
        row.operationId!==parent.operationId || row.actorDigest!==digest(request.actor) || row.root!==origin ||
        row.access?.tool!=="desktop" || row.access.intent!=="execute" ||
        row.access.id!==request.id || row.access.unit!==request.unit)
        return failure("RECOVERY_REQUIRED","UNKNOWN");
    } else if(pending.length) return failure("RECOVERY_REQUIRED","UNKNOWN");
    const prepared=await prepare();
    if(prepared.status && prepared.status!=="READY") return prepared;
    const {files={},result={},snapshot={},effect,before}=prepared;
    const changes=Object.keys(files).sort().map(path=>{
      target(root,path);
      const before=storedText(root,path),after=files[path];
      if(after!==null && typeof after!=="string") throw Error("INVALID_CONTENT");
      if(prepared.expected && Object.hasOwn(prepared.expected,path) && prepared.expected[path]!==before)
        throw Error("STALE_REVISION");
      return {path,before,after};
    });
    // Обе стороны переноса входят в журнал. Сначала создаём все новые
    // части, затем удаляем старые. Обратный проход сохраняет тот же порядок.
    if(result.archive) changes.sort((a,b)=>Number(a.after===null)-Number(b.after===null));
    const inputs=Object.fromEntries(Object.entries(prepared.expected??{}).filter(([key])=>!Object.hasOwn(files,key))
      .map(([key,value])=>[key,value===null?null:sha256(value)]));
    validateInputs(root,{inputs,access:prepared.access});
    const manifest=outline(changes);
    const {digest:view,expiresAt}=confirmView({input,manifest,snapshot,result,origin,inputs},confirmation);
    const response=JSON.parse(JSON.stringify({...result,version:1,status:"READY",reasons:[],operationId:request.operationId,digest:view,expiresAt,changes:manifest}));
    const owner=prepared.owner;
    const challenge=owner&&ownerChallenge(response);
    const intent=owner&&lookupOperation(area,request);
    if(challenge) {
      response.ownerChallenge=challenge;
      if(intent && (preview||intent.ownerPreview!==view||intent.fingerprint!==fingerprint)) return conflict();
      if(!intent) {
        const access=owner.check(challenge);
        if(access.status!=="READY") {
          if(!preview) return access;
          // Не выдаём промежуточный допуск, квитанцию или решение до согласия.
          return {...access,operationId:request.operationId,digest:view,expiresAt,changes:manifest,ownerChallenge:challenge};
        }
      }
    }
    if(preview) return response;
    if(view!==confirmation || requestedExpiry!==undefined && requestedExpiry!==expiresAt || localArea(root)!==area || binding(root)!==origin) return failure("STALE_PREVIEW");
    const entry={version:1,project:request.project,operationId:request.operationId,actorDigest:digest(request.actor??null),
      root:origin,inputs,access:prepared.access,fingerprint,...(before&&{beforePending:true,runEffect:Boolean(effect)}),phase:effect||before?"external":"pending",changes,result:response,after:Boolean(prepared.after)};
    if(prepared.recheck) {
      const current=await prepared.recheck();
      if(current.status!=="READY") return current;
    }
    // После последнего await новый просмотр ещё может отозвать старый.
    if(Date.parse(expiresAt)<=Date.now() || prepared.previewCurrent && !prepared.previewCurrent())
      return failure("STALE_PREVIEW");
    const conditional=result.archive||request.action==="revert"||request.action==="rollback";
    if(entry.access?.importSource||conditional) validateInputs(root,entry);
    if(conditional&&changes.some(step=>storedText(root,step.path)!==step.before)) return failure("STALE_REVISION");
    if(!reserveOperation(area,{...request,kind:"core",fingerprint},challenge?.preview)) return conflict();
    if(owner) {
      const current=await owner.confirm(challenge,Boolean(intent));
      lock.guard();
      if(current.status!=="READY") {
        if(current.status==="BLOCKED" && localArea(root)===area && binding(root)===origin)
          store(area,path,null,{...entry,phase:"denied",result:current,changes:[]},lock.guard);
        return current;
      }
      if(current.consent) entry.access.ownerConsent=current.consent;
      if(localArea(root)!==area || binding(root)!==origin || Date.parse(expiresAt)<=Date.now())
        return failure("STALE_PREVIEW");
      validateInputs(root,entry);
      if(changes.some(step=>storedText(root,step.path)!==step.before)) return failure("STALE_REVISION");
    }
    let raw=store(area,path,null,entry,lock.guard);
    if(before||effect) {
      let outcome;
      if(before) {
        try {outcome=await before(hookProgress(root,area,path,lock.guard,authorize,"before"));}
        catch {return failure("OUTCOME_UNKNOWN","UNKNOWN");}
        raw=read(area,path);
        Object.assign(entry,checked(raw));
        if(outcome.status==="READY"&&effect) {
          const access=await authorize(entry);
          if(access.status!=="READY") return access;
          validateInputs(root,entry);
          entry.beforePending=false;
          raw=store(area,path,raw,entry,lock.guard);
        }
      }
      if(effect&&(!before||outcome.status==="READY")) {
        if(prepared.validateEffect) {
          let current;
          try {current=await prepared.validateEffect({operationId:entry.operationId,ownerConsent:entry.access?.ownerConsent});}
          catch {current=failure("ACCESS_UNAVAILABLE","UNKNOWN");}
          if(current.status==="READY" && Date.parse(expiresAt)<=Date.now()) current=failure("STALE_PREVIEW");
          // Клиент ещё не вызван. Даже UNKNOWN при такой проверке не требует поиска эффекта.
          if(current.status!=="READY") {
            store(area,path,raw,{...entry,phase:"denied",result:current,changes:[]},lock.guard);
            return current;
          }
        }
        try {outcome=await effect();} catch {return failure("OUTCOME_UNKNOWN","UNKNOWN");}
      }
      // Завершённый запуск CHECK фиксирует и отрицательный результат, отменяя прежний успех.
      const checkedReport=prepared.recordReport && Array.isArray(outcome?.results);
      if(!outcome || (!checkedReport && outcome.status==="UNKNOWN")) return failure("OUTCOME_UNKNOWN","UNKNOWN");
      if(!checkedReport && outcome.status!=="READY") {
        store(area,path,raw,{...entry,phase:"denied",result:outcome,changes:[]},lock.guard);
        return outcome;
      }
      entry.result={...response,outcome,...(checkedReport&&{status:outcome.status,reasons:outcome.reasons})};
      entry.phase="pending";
      raw=store(area,path,raw,entry,lock.guard);
    }
    if((before||effect) && authorize && entry.access) {
      const current=await authorize(entry);
      if(current.status!=="READY") return current;
    }
    const committed=persist(root,area,path,entry,raw,lock.guard);
    if(!prepared.after) return committed;
    const progress=entry.access?.decisionEvent?hookProgress(root,area,path,lock.guard,authorize):undefined;
    return recordAfter(area,path,lock.guard,await prepared.after(progress));
  } finally {lock?.release();}
}

export async function recover(root,request,resolve,authorize) {
  const {area,path}=location(root,request);
  const entry=checked(read(area,path));
  if(!entry) return failure("OPERATION_NOT_FOUND","UNKNOWN");
  const found=await permitted(root,entry,request,request.original===undefined?undefined:requestFingerprint(request.original),authorize);
  if(found.reasons?.[0]?.code!=="RECOVERY_REQUIRED") return found;
  const rollback=request.mode==="rollback";
  if(rollback && (["external","after"].includes(entry.phase) || entry.result.outcome)) return failure("EXTERNAL_EFFECT");
  // Для продолжения нужен исходный файл. Откат не переносит его содержимое,
  // поэтому привязываем новый просмотр к текущим байтам или отсутствию файла.
  const source=entry.access?.importSource;
  const rollbackSource=rollback&&source?{path:source.path,source:importDigest(root,source.path)}:undefined;
  const {digest:view,expiresAt}=confirmView({entry,direction:rollback?"rollback":"finish",rollbackSource},request.digest);
  validateInputs(root,entry,rollbackSource,rollback);
  rawState(root,entry.changes);
  if(!request.digest) return {version:1,status:"READY",reasons:[],digest:view,expiresAt,phase:entry.phase,sync:Boolean(entry.access?.syncSteps),
    ...(rollbackSource&&{importSource:rollbackSource}),changes:outline(entry.changes),operationId:entry.operationId};
  if(request.digest!==view) return failure(rollbackSource&&rollbackSource.source!==source.source?"STALE_IMPORT":"STALE_PREVIEW");
  const {guard,release}=acquire(area);
  try {
    let raw=read(area,path);
    if(digest(checked(raw))!==digest(entry)) return failure("STALE_PREVIEW");
    const check=async()=>entry.root!==binding(root)?failure("WORKTREE_CHANGED"):authorize?authorize(entry):{status:"READY"};
    if(entry.phase==="after") {
      const progress=entry.access?.decisionEvent?hookProgress(root,area,path,guard,authorize):undefined;
      const outcome=await resolve?.(entry.operationId,entry.phase,entry,progress);
      const access=await check();
      return access.status==="READY"?recordAfter(area,path,guard,outcome):access;
    }
    if(entry.phase==="external") {
      let outcome;
      if(entry.beforePending) {
        const progress=hookProgress(root,area,path,guard,authorize,"before");
        outcome=await resolve?.(entry.operationId,"before",entry,progress);
        // Отказ обязательного шага или его предшественника завершает операцию до записи.
        if(outcome?.status==="BLOCKED"&&["HOOK_INCOMPLETE","HOOK_REQUIRED"].includes(outcome.reasons?.[0]?.code)) {
          raw=read(area,path);
          store(area,path,raw,{...checked(raw),phase:"denied",result:outcome,changes:[]},guard);
          return outcome;
        }
        if(outcome?.status!=="READY") return outcome??failure("OUTCOME_UNKNOWN","UNKNOWN");
        raw=read(area,path);
        Object.assign(entry,checked(raw));
        if(entry.runEffect) {
          const access=await check();
          if(access.status!=="READY") return access;
          validateInputs(root,entry);
          entry.beforePending=false;
          raw=store(area,path,raw,entry,guard);
          outcome=await resolve?.(entry.operationId,"resume",entry);
        }
      } else outcome=await resolve?.(entry.operationId,entry.phase,entry);
      // Открытие окна не ставит поручение в очередь. После подтверждённой сверки
      // закрываем запись с явным UNKNOWN без повторного открытия и без доказательства доставки.
      if(entry.access?.tool==="desktop" && entry.access.intent==="open" && outcome?.status==="UNKNOWN") {
        const access=await check();
        if(access.status!=="READY") return access;
        const result=failure("DESKTOP_OPEN_UNCONFIRMED","UNKNOWN");
        store(area,path,raw,{...entry,phase:"denied",result,changes:[]},guard);
        return result;
      }
      const report=entry.access?.action==="verify"&&entry.runEffect&&Array.isArray(outcome?.results);
      if(!outcome || !report&&outcome.status==="UNKNOWN") return failure("OUTCOME_UNKNOWN","UNKNOWN");
      if(report) Object.assign(entry.result,{status:outcome.status,reasons:outcome.reasons});
      else if(outcome.status!=="READY") {
        store(area,path,raw,{...entry,phase:"denied",result:outcome,changes:[]},guard);
        return outcome;
      }
      entry.phase="pending";
      entry.result.outcome=outcome;
      raw=store(area,path,raw,entry,guard);
    }
    const access=await check();
    if(access.status!=="READY") return access;
    const result=persist(root,area,path,entry,raw,guard,rollback,rollbackSource);
    return entry.after&&!rollback?{...failure("HOOK_RECONCILE","UNKNOWN"),committed:true,operationId:entry.operationId}:result;
  } finally {release();}
}

// Историю ограничиваем совершёнными операциями этого плана. Чужой ID,
// вписанный вручную в Markdown, не даёт прочитать другой журнал.
export function savedResults(root,plan,{skipUnreadable=false}={}) {
  const result=[];
  for(const {operationId} of plan.history??[]) {
    if(!operationId) continue;
    const {area,path}=location(root,{project:plan.project,operationId});
    let entry;
    try {entry=checked(read(area,path));}
    catch(error) {
      if(skipUnreadable) continue;
      throw error;
    }
    const prior=entry?.result?.plan;
    if(entry?.phase==="done" && entry.operationId===operationId && entry.project===plan.project &&
       prior?.id===plan.id && prior.project===plan.project) result.push(entry.result);
  }
  return result;
}

export function savedPlans(root,plan) {
  return savedResults(root,plan).map(result=>result.plan);
}

// Источник новой модели отделён от local-v5. Одна замена публикует и
// состояние, и оба журнала. Потеря одного из двух файлов требует сверки.
export function localRevisionSource(root) {
  function locate() {
    if(realpathSync(root)!==root) throw Error("ROOT_CHANGED");
    if(!marker(root)) return {base:root,name:".planstage/local-core",identity:binding(root)};
    const {common,location,clone}=gitIdentity(root);
    const {dev,ino,birthtimeMs}=stat(common);
    return {base:common,name:"planstage-core-"+digest(location),identity:digest([clone,dev,ino,birthtimeMs])};
  }
  const origin=locate();
  const {base,name,identity}=origin;
  const anchor=name+".registered",file=name+"/project.json";
  function guard() {
    if(digest(locate())!==digest(origin)) throw Error("ROOT_CHANGED");
  }
  function load() {
    const seal=read(base,anchor),raw=read(base,file);
    if(seal===null && raw===null) return null;
    if(seal!==identity || !raw) throw Error("JOURNAL_LOST");
    const envelope=JSON.parse(raw);
    if(!envelope?.state || !envelope.checksum) throw Error("JOURNAL_CORRUPT");
    return envelope;
  }
  // Отдельные служебные данные часов не входят в проект или в его
  // версию. Общее наблюдение переживает отказ операции и перезапуск CLI.
  function observeTime(now,floor) {
    guard();
    const directory=safe(base,name);
    mkdirSync(directory,{recursive:true,mode:0o700});
    const release=claim(directory,{atomicRelease:true,name:"clock-lock"});
    const temp=safe(directory,".clock-"+randomUUID());
    try {
      const raw=read(directory,"clock");
      if(raw===null && floor>0) throw Error("CLOCK_MISSING");
      if(raw!==null) {
        const {time,checksum}=JSON.parse(raw);
        if(!Number.isSafeInteger(time)||time<floor||checksum!==digest([identity,time])) throw Error("CLOCK_CORRUPT");
        if(now<=time) return now===time;
      }
      durable(temp,JSON.stringify({time:now,checksum:digest([identity,now])}));
      guard();
      renameSync(temp,safe(directory,"clock"));
      syncDirectory(directory);
      return true;
    } finally {
      try {if(stat(temp)) unlinkSync(temp);} finally {release();}
    }
  }
  function compareAndSwapTimed(expected,prepare) {
    guard();
    const directory=safe(base,name);
    mkdirSync(directory,{recursive:true,mode:0o700});
    const release=claim(directory,{atomicRelease:true});
    const temp=safe(directory,".pending-"+randomUUID());
    try {
      const previous=load();
      if((previous?.checksum??null)!==expected) return false;
      if(previous && digest(previous.state)!==expected) throw Error("JOURNAL_CORRUPT");
      // Часы считываются после получения блокировки и проверки версии.
      const next=prepare(Date.now());
      if(next===null) return true;
      durable(temp,JSON.stringify(next));
      guard();
      if(digest(load())!==digest(previous)) throw Error("JOURNAL_CHANGED");
      if(previous===null) {
        durable(safe(base,anchor),identity);
        syncDirectory(dirname(safe(base,anchor)));
      }
      renameSync(temp,safe(base,file));
      syncDirectory(directory);
      return true;
    } finally {
      try {if(stat(temp)) unlinkSync(temp);} finally {release();}
    }
  }
  return {
    file:safe(base,file),
    read(){ guard();return load(); },
    time:()=>Date.now(),observeTime,
    compareAndSwap(expected,next) {return compareAndSwapTimed(expected,()=>next);},
    compareAndSwapTimed
  };
}

// Внутреннее чтение под проверенной привязкой источника. Преемник
// передаёт только основание. Эффект, автор и события берутся из журнала.
export function journalOperation(state,input,check) {
  const {expected,operationId}=input;
  const row=state.plan[operationKey(expected,operationId,"plan")];
  check(row,"OPERATION_NOT_FOUND","UNKNOWN");
  const {request,events,phase,result}=row;
  check(request.digest===input.digest && digest(request.confirmedExpected??request.expected)===digest(expected),"OPERATION_CONFLICT");
  check(["pending","external","checking","done"].includes(phase) && events?.length &&
    operationFingerprint("plan",request,events)===row.fingerprint,"JOURNAL_CORRUPT","UNKNOWN");
  if(phase==="done") {
    check(result?.operationId===operationId && result.digest===request.digest &&
      (request.verification?["BLOCKED","READY","UNKNOWN"]:["BLOCKED","READY"]).includes(result.status) &&
      digest(result.stamp)===digest(row.stamp),"JOURNAL_CORRUPT","UNKNOWN");
  } else if(phase==="checking") check(events[0].type==="verify" && request.verification?.caller &&
    !request.verification.result && !result,"JOURNAL_CORRUPT","UNKNOWN");
  else check(request.effect?.external===(phase==="external"),"JOURNAL_CORRUPT","UNKNOWN");
  return row;
}
