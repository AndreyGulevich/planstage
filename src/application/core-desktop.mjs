import {realpathSync} from "node:fs";
import {isAbsolute} from "node:path";
import {randomUUID} from "node:crypto";
import {outcome,publicApproval} from "../kernel/decision/common.mjs";
import {quorum} from "../kernel/decision/review.mjs";
import {checkAccess} from "./core-access.mjs";
import {digest,failure,sha256} from "../kernel/hash.mjs";
import {assignmentText} from "../kernel/context.mjs";
import {checkPlanningChatIdle,checkPlanningQueue} from "./codex-observe.mjs";
import {privateRecord,seal,configPath} from "../kernel/project.mjs";
import {transact,privateKey,storedText} from "../kernel/store.mjs";

const ok={version:1,status:"READY",reasons:[]};
const present=value=>typeof value==="string"&&!!value.trim();
const usesHistory=(profile,adapter)=>profile?.permissions!==undefined||adapter?.queue!=null||adapter?.turns!=null;
export function desktopCapabilities(profile,adapter) {
  function capability(code) {
    return {available:!code,reasons:code?failure(code,"UNKNOWN").reasons:[],
      nextActions:code?["context"]:["preview"]};
  }
  const has=name=>typeof adapter?.[name]==="function";
  const reason=profile?.reasons?.find?.(code=>typeof code==="string"&&/^CODEX_[A-Z_]+$/.test(code));
  const unavailable=!adapter?"DESKTOP_NOT_CONNECTED":
    !present(profile?.profileHash)?reason||"DESKTOP_PROFILE_REQUIRED":
    !has("read")?"DESKTOP_READ_REQUIRED":null;
  const intent=unavailable||(profile.permissions!==undefined&&profile.permissions!=="desktop-current"?
    "DESKTOP_PERMISSIONS_UNKNOWN":!has("confirmIntent")?"DESKTOP_INTENT_REQUIRED":null);
  const history=usesHistory(profile,adapter) && (!has("queue")||!has("turns"))?
    "DESKTOP_HISTORY_REQUIRED":null;
  const send=intent||history||(!has("lookup")?"DESKTOP_LOOKUP_REQUIRED":!has("enqueue")?"DESKTOP_QUEUE_REQUIRED":null);
  const plan=unavailable||(profile.canPlan!==true?reason||"DESKTOP_PLAN_UNAVAILABLE":
    profile.permissions!=="desktop-current"?"DESKTOP_CURRENT_REQUIRED":
    profile.canOpen!==true||profile.canDiscuss!==true||profile.canImplement!==true?"DESKTOP_PLAN_PROFILE":
    history||intent);
  return {open:capability(unavailable||(profile.canOpen!==true||!has("open")?reason||"DESKTOP_OPEN_UNAVAILABLE":history)),
    discuss:capability(send||(profile.canDiscuss!==true?reason||"DESKTOP_DISCUSS_UNAVAILABLE":null)),
    execute:capability(send||(profile.canImplement!==true?reason||"DESKTOP_EXECUTION_UNAVAILABLE":null)),
    plan:{...capability(plan),nextActions:plan?["context","propose"]:["preview"]}};
}

export function desktopConsent({permissions,designDigest,textDigest},intent,input) {
  if(intent!=="open" && permissions==="desktop-current" && input.acceptDesktopPermissions!==true)
    return failure("CODEX_PERMISSIONS_REQUIRED");
  if(intent==="plan" && (!designDigest||input.acceptDesign!==designDigest)) return failure("DESIGN_CONFIRMATION_REQUIRED");
  if(intent==="plan" && (!textDigest||input.acceptText!==textDigest)) return failure("TEXT_CONFIRMATION_REQUIRED");
  return ok;
}

async function boundThread(adapter,root,thread,profile) {
  const chat=await adapter.read(thread);
  if(chat?.id!==thread||!present(chat.cwd)||!isAbsolute(chat.cwd)||realpathSync(chat.cwd)!==root)
    return failure("THREAD_BINDING");
  if(!profile) return ok; // Сверка исхода возможна и в занятом чате.
  if(chat.status?.type!=="idle") return failure("THREAD_NOT_IDLE",chat.status?.type==="active"?"BLOCKED":"UNKNOWN");
  // Облегчённые адаптеры без текущих прав и истории работают с отдельным чатом.
  if(!usesHistory(profile,adapter)) return ok;
  let previousTurn;
  const idle=await checkPlanningChatIdle({
    read:async()=>chat,
    queue:(...args)=>adapter.queue(...args),
    turns:async(...args)=>{
      const page=await adapter.turns(...args);
      previousTurn=page.data[0]?.id;
      return page;
    }
  },thread);
  return idle.status==="READY"?{...ok,previousTurn}:failure(idle.reasons[0],idle.status);
}

// Для рабочего каталога, проекта, исполнителя и чата действует ровно
// одна привязка. Секрет экземпляра не покидает процесс. Перенос в другой
// процесс — отдельная подтверждённая операция под блокировкой проекта.
const session=randomUUID();
function planningSlot({root,actor,config},{thread}) {
  const {project,area,authority}=config;
  const {id,source,principal,server}=actor;
  const path=privateKey(project,"desktop-planning",{id,source,principal,server},thread);
  const {value,raw}=privateRecord(area,path,null);
  const owner=({operationId,profileHash})=>digest({root,path,session,authority,operationId,profileHash});
  return {path,raw,value,owner,local:!!value&&value.owner===owner(value)};
}

export async function bindPlanningSession(scope,input,authorize,validate) {
  const {root,config,actor,mode,adapter}=scope;
  const {thread,intent,operationId=randomUUID(),digest:confirmation,expiresAt}=input;
  if(!present(thread)) return failure("DESKTOP_REQUEST");
  const preview=mode==="preview";
  if(!preview && (!input.operationId||!confirmation)) return failure("PREVIEW_REQUIRED");
  const request={project:config.project,actor,action:"desktop",intent,thread,operationId,digest:confirmation,expiresAt};
  const consent=desktopConsent({permissions:"desktop-current"},intent,input);
  if(!preview && consent.status!=="READY") return consent;
  return transact(root,request,async()=>{
    const slot=planningSlot(scope,input);
    const chat=await planningThread(root,adapter,thread);
    if(chat.status!=="READY") return chat;
    const value={operationId,profileHash:chat.profileHash};
    const files={[slot.path]:seal({...value,owner:slot.owner(value)})};
    const expected={[slot.path]:slot.raw,[configPath]:config.raw};
    return {snapshot:{chat,policy:config.policy},files,expected,access:{tool:"desktop",intent,thread},
      result:{intent,thread,permissions:chat.permissions,replacing:slot.raw!==null},
      recheck:async()=>{
        const latest=await planningThread(root,adapter,thread);
        if(latest.status!=="READY") return latest;
        if(digest(chat)!==digest(latest)) return failure("STALE_PREVIEW");
        const access=await authorize();
        if(access.status!=="READY") return access;
        return validate() && storedText(root,slot.path)===slot.raw?ok:failure("STALE_REVISION");
      }};
  },preview,authorize);
}

// Незавершённые просмотры привязаны к процессу, который обслуживает
// связанный чат. После перезапуска нужен новый просмотр. Уже сохранённый
// исход операции проверяется журналом до входа в подготовку записи.
const planningViews=new Map();
export async function desktopPlan(scope,input,propose) {
  const {root,config:{project},actor,mode,adapter}=scope;
  const preview=mode==="preview";
  const {id,thread,candidate,operationId=preview?randomUUID():undefined,expiresAt}=input;
  if(!present(thread)) return failure("DESKTOP_REQUEST");
  const slot=planningSlot(scope,input);
  if(preview && !slot.local) {
    let profile;
    try {profile=await adapter?.probe();} catch {return failure("DESKTOP_PROFILE_REQUIRED","UNKNOWN");}
    const {plan}=desktopCapabilities(profile,adapter);
    return plan.available?failure("PLANNING_BINDING_REQUIRED"):failure(plan.reasons[0].code,"UNKNOWN");
  }
  const key=digest({root,project,slot:slot.path,operationId});
  for(const [key,row] of planningViews) if(row.until<=Date.now()) planningViews.delete(key);
  // Замена до проверки кандидата: даже отказ или опоздавший ответ не
  // возвращает действительность предыдущему подтверждению.
  const row=preview?{nonce:randomUUID(),binding:slot.raw,until:Date.now()+600000}:planningViews.get(key);
  if(preview) planningViews.set(key,row);
  const current=()=>slot.local && row && row.binding===slot.raw && storedText(root,slot.path)===slot.raw &&
    planningViews.get(key)===row && row.until>Date.now() &&
    (preview || present(input.digest)&&row.digest===input.digest);
  if(!id||!present(thread)||!candidate||typeof candidate!=="object"||
    Array.isArray(candidate)||Object.keys(candidate).some(key=>!["title","goal","units","tasks","documents",
      "type","workflow","layout","parts","schema","checks","requirements","noDeltaReason","sync"].includes(key)))
    return failure("DESKTOP_CANDIDATE_REQUIRED");
  const result=await propose({...candidate,action:"propose",id,operationId,digest:input.digest,expiresAt},
    preview,{planning:{input,actor,current,nonce:row?.nonce,slot}});
  if(preview && result.status==="READY") {
    if(!current() || Date.parse(result.expiresAt)<=Date.now()) return failure("STALE_PREVIEW");
    row.digest=result.digest;
    row.until=Date.parse(result.expiresAt);
  }
  return result;
}

// Для согласованного в связанном чате кандидата единственный эффект —
// штатный propose. Чат и завершённый ход проверяем при каждом просмотре.
export async function planningThread(root,adapter,thread) {
  try {
    const profile=await adapter?.probe();
    const capabilities=desktopCapabilities(profile,adapter);
    if(!capabilities.plan.available) return {...failure(capabilities.plan.reasons[0].code,"UNKNOWN"),capabilities};
    const {profileHash,permissions}=profile;
    if(await adapter.confirmIntent(thread,"implement")!==true) return failure("THREAD_INTENT");
    const chat=await boundThread(adapter,root,thread,profile);
    if(chat.status!=="READY") return chat;
    const fresh=await adapter.probe();
    if(fresh.profileHash!==profileHash || !desktopCapabilities(fresh,adapter).plan.available)
      return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
    return {...ok,thread,profileHash,permissions,previousTurn:chat.previousTurn};
  } catch {return failure("THREAD_UNAVAILABLE","UNKNOWN");}
}

export function planningReview(ctx) {
  const access=checkAccess({...ctx,operation:"desktop",assignment:true});
  if(access.status!=="READY") return access;
  const {actor,facts}=ctx;
  const authors=facts.subjectAuthors?.plan??facts.authors;
  if(!Array.isArray(authors)) return failure("AUTHORS_UNKNOWN","UNKNOWN");
  const input={...ctx,now:new Date().toISOString(),facts:{...facts,
    subjectAuthors:{...facts.subjectAuthors,plan:[...authors,actor.id,actor.principal??actor.id]}}};
  const out=outcome(input);
  quorum(input,out,{subject:"plan",type:"architecture",independent:true,
    sources:["user","agent","external","gitlab","github"]},facts.reviews);
  if(out.reasons.length) return out.finish();
  const review=publicApproval(out.used.approvals[0]);
  if(review.revision!==out.revision) return failure("APPROVAL_STALE");
  return {...ok,review};
}

export function bindPlanning(ctx,prepared,chat,input,preview) {
  const decision=planningReview(ctx);
  if(decision.status!=="READY") return decision;
  const parts=Object.entries(prepared.files).filter(([path])=>path.startsWith("docs/plans/"));
  const text=parts.length===1?parts[0][1]:parts.map(([path,body])=>path+"\n"+body).join("\n");
  const result={intent:"plan",thread:chat.thread,permissions:chat.permissions,independentReview:decision.review,
    designDigest:prepared.result.decision.revision,text,textDigest:sha256(text)};
  if(!preview) {
    const consent=desktopConsent(result,"plan",input);
    if(consent.status!=="READY") return consent;
  }
  prepared.access.planning=chat;
  prepared.snapshot.planning=chat;
  Object.assign(prepared.result,result);
  return prepared;
}

export async function desktopOutcome(root,adapter,{thread,profileHash,permissions,intent},operationId) {
  const unknown=failure("OUTCOME_UNKNOWN","UNKNOWN");
  if(intent==="open"||!present(profileHash)||typeof adapter?.lookup!=="function") return unknown;
  try {
    const profile=await adapter.probe();
    if(profile.profileHash!==profileHash||profile.permissions!==permissions||(await boundThread(adapter,root,thread)).status!=="READY") return unknown;
    const outcome=await adapter.lookup(thread,operationId);
    if(outcome?.status!=="READY"||present(outcome.queueId)===present(outcome.turnId)) return unknown;
    if((await boundThread(adapter,root,thread)).status!=="READY") return unknown;
    const latest=await adapter.probe();
    if(latest.profileHash!==profileHash || latest.permissions!==permissions) return unknown;
    return present(outcome.queueId)?{...ok,queueId:outcome.queueId}:{...ok,turnId:outcome.turnId};
  } catch {return unknown;}
}

export async function desktopTool({root,actor,project,adapter,mode,input,read,authorize,evaluate,validate,settingsRevision}) {
  const {thread,id,unit,intent,operationId=randomUUID(),digest:confirmation,expiresAt}=input;
  const probe=async()=>{try{return await adapter?.probe();}catch{return null;}};
  if(mode==="inspect") return {...ok,capabilities:desktopCapabilities(await probe(),adapter)};
  if(!["preview","apply"].includes(mode)||!["open","discuss","execute"].includes(intent)||!present(thread)||!id||
    intent==="execute"&&!unit) return failure("DESKTOP_REQUEST");
  if(mode==="apply" && (!input.operationId||!confirmation)) return failure("PREVIEW_REQUIRED");
  const action="desktop";
  const request={project,actor,action,thread,id,unit,intent,operationId,digest:confirmation,expiresAt};
  const sameProfile=(profile,hash,permissions)=>profile?.profileHash===hash && profile.permissions===permissions &&
    desktopCapabilities(profile,adapter)[intent].available;
  async function check(parent) {
    const profile=await probe();
    const capabilities=desktopCapabilities(profile,adapter);
    if(!capabilities[intent].available) return {version:1,status:"UNKNOWN",reasons:capabilities[intent].reasons,capabilities};
    const {profileHash,permissions}=profile;
    const consent=desktopConsent(profile,intent,input);
    if(mode==="apply" && consent.status!=="READY") return consent;
    let chat;
    try {
      chat=await boundThread(adapter,root,thread,profile);
      if(chat.status!=="READY") return chat;
      if(intent!=="open") {
        if(await adapter.confirmIntent(thread,intent==="execute"?"implement":"discuss")!==true)
          return failure("THREAD_INTENT");
      }
    } catch {return failure("THREAD_UNAVAILABLE","UNKNOWN");}
    const subject=await read({action:"status",id});
    if(subject.status!=="READY") return subject;
    const item=subject.plan.units.find(row=>row.id===unit);
    if(unit&&!item) return failure("UNKNOWN_UNIT");
    const decision=intent==="execute"?await evaluate(parent):ok;
    const access=decision.status==="READY"?await authorize():decision;
    const refreshed=await probe();
    if(!sameProfile(refreshed,profileHash,permissions)) return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
    const current=validate();
    if(current.status!=="READY") return current;
    if(access.status!=="READY") return access;
    const text=assignmentText(subject.plan,item,subject.revisions.intent,intent);
    const binding=digest({thread,project,id,unit,actor,profile:profileHash,permissions,previousTurn:chat.previousTurn,revision:subject.revisions,
      settingsRevision,intent,text,decision:decision.fingerprint});
    return {...ok,binding,profileHash,permissions,previousTurn:chat.previousTurn,capabilities,decision,text};
  }
  const result=await transact(root,request,async()=>{
    const view=await check();
    if(view.status!=="READY") return view;
    const {binding,profileHash,permissions,previousTurn,capabilities,decision,text}=view;
    async function recheck(parent) {
      const latest=await check(parent);
      if(latest.status!=="READY") return latest;
      return latest.binding===binding?ok:failure("STALE_PREVIEW");
    }
    async function recheckChat() {
      let chat;
      try {chat=await boundThread(adapter,root,thread,{permissions});}
      catch {return failure("THREAD_UNAVAILABLE","UNKNOWN");}
      if(chat.status!=="READY") return chat;
      if(chat.previousTurn!==previousTurn) return failure("STALE_PREVIEW");
      if(!sameProfile(await probe(),profileHash,permissions)) return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
      return ok;
    }
    return {snapshot:{binding},result:{capabilities,decision,text,thread,intent,permissions},
      access:{tool:action,action,id,unit,thread,intent,binding,profileHash,permissions},
      recheck,validateEffect:async parent=>{
        const latest=await recheck(parent);
        if(latest.status!=="READY") return latest;
        // После последнего чтения ходов обязательно сверяем полномочия.
        for(let pass=0;pass<2;pass++) {
          const chat=await recheckChat();
          if(chat.status!=="READY") return chat;
          const current=validate();
          if(current.status!=="READY") return current;
          const latestDecision=intent==="execute"?await evaluate(parent):decision;
          if(latestDecision.status!=="READY") return latestDecision;
          const access=await authorize();
          if(access.status!=="READY") return access;
          if(latestDecision.fingerprint!==decision.fingerprint) return failure("STALE_PREVIEW");
        }
        // За время авторизации очередь и профиль могли измениться.
        // Здесь ходов уже не читаем и повторного решения не запрашиваем.
        if(usesHistory({permissions},adapter)) {
          const queue=await checkPlanningQueue(adapter,thread);
          if(queue.status!=="READY") return failure(queue.reasons[0],queue.status);
        }
        if(!sameProfile(await probe(),profileHash,permissions)) return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
        return validate();
      },effect:async()=>{
        if(intent==="open") {await adapter.open(thread);return ok;}
        const response=await adapter.enqueue(thread,operationId,text);
        return present(response?.queueId)?{...ok,queueId:response.queueId}:failure("OUTCOME_UNKNOWN","UNKNOWN");
      }};
  },mode==="preview",entry=>{
    const consent=desktopConsent(entry.access,entry.access.intent,input);
    return consent.status==="READY"?authorize():consent;
  });
  if(result.status==="READY") {
    if(mode==="preview") {
      const current=validate();
      if(current.status!=="READY") return current;
    }
    return result;
  }
  if(result.reasons.some(r=>r.code==="RECOVERY_REQUIRED"))
    return {...result,nextActions:["list"]};
  if(result.reasons.some(r=>r.code==="OUTCOME_UNKNOWN"))
    return {...result,operationId,nextActions:["recover"]};
  return {...result,nextActions:[...new Set([...(result.nextActions??[]),"context"])]};
}
