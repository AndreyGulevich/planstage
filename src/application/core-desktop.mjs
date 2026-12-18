import {realpathSync} from "node:fs";
import {isAbsolute} from "node:path";
import {randomUUID} from "node:crypto";
import {read} from "../storage/transactions.mjs";
import {outcome,publicApproval} from "../kernel/decision/common.mjs";
import {quorum} from "../kernel/decision/review.mjs";
import {bindingInputs,changeFiles} from "./core-change-files.mjs";
import {accessFor} from "./core-access.mjs";
import {bind,createPlanStageCore,sessionActor,sessionGuard} from "./core.mjs";
import {connectProviders} from "./core-extension-results.mjs";
import {singleObserver,readBoundProject} from "../kernel/project.mjs";
import {pendingEntries,recover,localArea,withDesktopJournal} from "../kernel/store.mjs";
import * as clients from "../kernel/clients.mjs";
import {checkAccess} from "./core-access.mjs";
import {digest,failure,sha256} from "../kernel/hash.mjs";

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
  const {root,config:{project},mode,adapter}=scope;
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
  const row=preview?{nonce:randomUUID(),profile:slot.value?.profileHash,binding:slot.raw,until:Date.now()+600000}:planningViews.get(key);
  if(preview) planningViews.set(key,row);
  const current=()=>slot.local && row && row.profile===slot.value.profileHash && row.binding===slot.raw && storedText(root,slot.path)===slot.raw &&
    planningViews.get(key)===row && row.until>Date.now() &&
    (preview || present(input.digest)&&row.digest===input.digest);
  if(!id||!present(thread)||!candidate||typeof candidate!=="object"||
    Array.isArray(candidate)||Object.keys(candidate).some(key=>!["title","goal","graph","schema","preset"].includes(key)))
    return failure("DESKTOP_CANDIDATE_REQUIRED");
  const result=await propose({...candidate,action:"propose",id,operationId},current,row?.nonce,row?.profile);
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
    if(!subject.plan||subject.pending?.length) return failure("PLAN_UNAVAILABLE");
    const item=subject.plan.units.find(row=>row.id===unit);
    if(unit&&!item) return failure("UNKNOWN_UNIT");
    const decision=intent==="execute"?await evaluate(subject):ok;
    const access=decision.status==="READY"?await authorize(undefined,subject.stamp):decision;
    const refreshed=await probe();
    if(!sameProfile(refreshed,profileHash,permissions)) return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
    const current=validate();
    if(current.status!=="READY") return current;
    if(access.status!=="READY") return access;
    const text=[intent==="execute"?
      "Выполни только указанный пункт. Создай отдельный сеанс, перечитай context и проверь версию. При необходимости получи свой claim. До успешного begin не редактируй файлы. При отказе или неопределённости остановись.":
      "Обсуди без записи и запуска работы. Поручение не разрешает изменять файлы.",
      "Изменение "+id+", поколение "+subject.stamp.generation+", редакция "+subject.stamp.revision,
      subject.stamp.intent,unit,decision.task,item?.criterion,subject.plan.goal].filter(Boolean).join("\n");
    const binding=digest({thread,project,id,unit,actor,profile:profileHash,permissions,previousTurn:chat.previousTurn,revision:subject.stamp,
      settingsRevision,intent,text,decision:decision.fingerprint});
    return {...ok,binding,profileHash,permissions,previousTurn:chat.previousTurn,capabilities,decision,text,subject};
  }
  const result=await transact(root,request,async()=>{
    const view=await check();
    if(view.status!=="READY") return view;
    const {binding,profileHash,permissions,previousTurn,capabilities,decision,text,subject}=view;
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
      access:{tool:action,action,id,unit,thread,intent,binding,profileHash,permissions,stamp:subject.stamp},
      recheck,validateEffect:async parent=>{
        const latest=await recheck(parent);
        if(latest.status!=="READY") return latest;
        // После последнего чтения ходов обязательно сверяем полномочия.
        for(let pass=0;pass<2;pass++) {
          const chat=await recheckChat();
          if(chat.status!=="READY") return chat;
          const current=validate();
          if(current.status!=="READY") return current;
          const latestDecision=intent==="execute"?await evaluate(subject):decision;
          if(latestDecision.status!=="READY") return latestDecision;
          const access=await authorize(undefined,subject.stamp);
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
    return consent.status==="READY"?authorize(entry):consent;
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

function independentReview(context,design,version,expected) {
  const {desktopFacts:facts,actor}=context;
  const authors=facts.subjectAuthors?.plan??facts.authors;
  if(!Array.isArray(authors)) return failure("AUTHORS_UNKNOWN","UNKNOWN");
  const plan={project:expected.project,id:expected.id,generation:expected.lastGeneration+1,units:[]};
  const input={plan,actor,action:"desktop",policy:context.config,now:new Date().toISOString(),
    facts:{...facts,subjectRevisions:{plan:design},
      subjectAuthors:{plan:[...authors,actor.id,actor.principal??actor.id]}}};
  const decision=outcome(input);
  const review={...decision,revision:design,matchesPolicy:value=>value===version};
  quorum(input,review,{subject:"plan",type:"architecture",independent:true,
    sources:["user","agent","external","gitlab","github"]},facts.reviews);
  if(review.reasons.length) return decision.finish({revision:design,policyDigest:version});
  return {...ok,...publicApproval(review.used.approvals[0])};
}

// Desktop подтверждает точный текст кандидата и политику. Единственный
// путь регистрации изменения — тот же propose, что у остальных клиентов.
function proposeFromChat(scope,input,authorize,api) {
  const {root,project,actor,adapter,mode,config}=scope;
  return desktopPlan(scope,input,async(candidate,current,nonce,profileHash)=>{
    const {operationId}=candidate;
    const {thread,id,intent}=input;
    const request={project,actor,action:"desktop",thread,id,intent,operationId,candidate,
      digest:input.digest,expiresAt:input.expiresAt};
    const consent=result=>desktopConsent(result,intent,input);
    return transact(root,request,async()=>{
      if(!current()) return failure("STALE_PREVIEW");
      const chat=await planningThread(root,adapter,thread);
      if(chat.status!=="READY") return chat;
      if(profileHash!==chat.profileHash) return failure("DESKTOP_PROFILE_CHANGED","UNKNOWN");
      const preview=await api.preview(candidate);
      if(preview.status!=="READY") return preview;
      const {expected,diff,binding}=preview;
      const text=JSON.stringify({input:preview.input,diff},null,2);
      const designDigest=digest({input:preview.input,expected,schema:binding.fingerprint,intent:preview.intent});
      const policyDigest=config.authority;
      const command={...candidate,digest:preview.digest};
      const review=async()=>{
        const context=await authorize();
        if(context.status!=="READY") return context;
        const reviewed=independentReview(context.value,designDigest,policyDigest,expected);
        return reviewed.status==="READY"?reviewed:{...reviewed,designDigest,policyDigest,text,textDigest:sha256(text)};
      };
      const independent=await review();
      if(independent.status!=="READY") return independent;
      const result={text,textDigest:sha256(text),designDigest,policyDigest,independentReview:independent,
        thread,intent,permissions:chat.permissions};
      if(mode==="apply" && consent(result).status!=="READY") return consent(result);
      async function recheck() {
        const check=await review();
        if(check.status!=="READY") return check;
        const latest=await planningThread(root,adapter,thread);
        if(latest.status!=="READY") return latest;
        return current()&&digest(latest)===digest(chat)&&digest(check)===digest(independent)?ok:failure("STALE_PREVIEW");
      }
      const checked=await recheck();
      if(checked.status!=="READY") return checked;
      return {snapshot:{nonce,chat,command},result,recheck,previewCurrent:current,validateEffect:recheck,
        access:{tool:"desktop",thread,intent,id,command,chat,expected,slot:digest(planningSlot(scope,input).raw)},effect:async()=>JSON.parse(JSON.stringify(await api.apply(command)))};
    },mode==="preview",async entry=>{
      const allowed=consent(entry.result);
      return allowed.status==="READY"?authorize():allowed;
    });
  });
}

const invalid=()=>failure("INVALID_REQUEST","BLOCKED","Проверьте параметры клиента.");
const fields=(data,keys)=>Object.keys(data).every(key=>keys.includes(key));
const response=result=>({nextActions:[],...result});
export function clientTools(base,transient=false) {
  const {root,desktop:adapter}=base;
  async function invoke(input,restoring=false) {
    if(!input||typeof input!=="object"||Array.isArray(input)) return invalid();
    const {tool,mode,id,unit,operationId}=input;
    if(operationId!==undefined&&(typeof operationId!=="string"||!(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,160}$/).test(operationId))) return invalid();
    if(id!==undefined&&(typeof id!=="string"||!(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).test(id))||unit!==undefined&&!present(unit)) return invalid();
    if(!restoring&&tool==="desktop"&&mode==="inspect"&&fields(input,["tool","mode"]))
      return desktopTool({root,adapter,mode,input});
    if(restoring) {
      if(!fields(input,["operationId","digest"])||!present(operationId)) return invalid();
    } else if(!["desktop","clients","extensions"].includes(tool)) return invalid();
    if(tool==="desktop" && !fields(input,["tool","mode","id","unit","thread","intent","operationId","digest","expiresAt",
      "candidate","acceptDesktopPermissions","acceptDesign","acceptText"])) return invalid();
    if(transient&&tool==="desktop"&&["preview","apply"].includes(mode))
      return failure("SESSION_REQUIRED","UNKNOWN","Для восстановления Desktop нужен устойчивый сеанс PLANSTAGE_SESSION или удостоверенный сеанс приложения.");
    const connected=base.extensions?connectProviders(singleObserver(base)):base;
    const phase=restoring?"recover":mode==="apply"?"apply":"preview";
    const action=restoring?"desktop":tool;
    const request={action,id,unit,operationId};
    const bound=await bind(connected,request,phase);
    if(bound.status!=="READY") return bound;
    const projectOptions=bound.value;
    const {project,projectHash}=projectOptions.projectBinding;
    const first=await accessFor(projectOptions,input.intent==="plan"?{action}:request,phase);
    if(first.status!=="READY") return first;
    const {actor}=first.value;
    let saved;
    const files=binding=>digest([bindingInputs(binding),changeFiles(binding.changeDir)]);
    const validate=()=>{
      const stop=base[sessionGuard]?.();
      if(stop) return stop;
      const check=readBoundProject(projectOptions);
      if(check.status!=="READY") return check;
      if(saved&&files(saved.binding)!==saved.files) return failure("STALE_REVISION","UNKNOWN");
      return ok;
    };
    const authorize=async(scope=request,stamp)=>{
      const result=await accessFor(projectOptions,scope,phase,stamp);
      if(result.status!=="READY") return result;
      if(digest(result.value.actor)!==digest(actor)) return failure("IDENTITY_CHANGED","UNKNOWN");
      const checked=validate();
      if(checked.status!=="READY") return checked;
      if(["plan","bind-planning"].includes(scope.intent)) {
        const grant=checkAccess({actor,facts:result.value.desktopFacts,action:"write",operation:"desktop"});
        if(grant.status!=="READY") return grant;
      }
      return result;
    };
    if(tool==="clients") {
      const {tool:name,mode:kind,...data}=input;
      if(kind==="list"&&!Object.keys(data).length) return clients.list();
      if(!["preview","apply"].includes(kind)) return invalid();
      const access=await authorize();
      return access.status==="READY"?clients[kind](root,data):access;
    }
    if(tool==="extensions")
      return mode==="validate"&&fields(input,["tool","mode"])?base.extensions?.validate()??ok:invalid();
    const area=localArea(root);
    const config={area,project,raw:read(root,configPath),authority:projectOptions.policyHash,policy:projectOptions.config};
    const scope={root,actor,project,adapter,mode,input,config};
    const permitted=entry=>{
      const {id,unit,intent,stamp}=entry.access;
      return authorize({id,unit,intent,action:"desktop",operationId:entry.operationId},stamp);
    };
    const api=createPlanStageCore({...base,[sessionActor]:actor});
    if(restoring) return recover(root,{...input,project,actor},async(op,phase,entry)=>{
      const access=entry.access;
      if(access.intent==="plan") {
        const row=await projectOptions.state.registration({project,store:projectOptions.projectBinding.storeId??"main",id:access.id},op);
        const {command,thread}=access;
        const unknown=failure("OUTCOME_UNKNOWN","UNKNOWN");
        if(row.status==="READY") {
          if(row.value.request.digest!==command.digest) return failure("OPERATION_CONFLICT");
          const done=await projectOptions.state.outcome(row.value.stamp,op);
          if(done.status==="READY") return {...ok,stamp:done.value.stamp};
          const pending=await projectOptions.state.inspect(row.value.stamp);
          if(pending.status!=="READY"||!pending.value.pending.some(p=>p.request.operationId===op&&
            p.request.digest===command.digest)) return unknown;
        } else if(row.reasons[0]?.code!=="REGISTRATION_MISSING") return unknown;
        // Повторяем только исходный подтверждённый propose, без новой
        // отправки в чат. При сохранённом намерении нельзя списать его
        // как отказ, пока Core не подтвердил точный результат.
        const stale=row.status==="READY"?unknown:failure("STALE_PREVIEW");
        const {designDigest,policyDigest,independentReview:review}=entry.result;
        if(!access.chat||config.authority!==policyDigest) return stale;
        const chat=await planningThread(root,adapter,thread);
        if(chat.status!=="READY") return unknown;
        const allowed=await permitted(entry);
        if(allowed.status!=="READY") return unknown;
        const checked=independentReview(allowed.value,designDigest,policyDigest,access.expected);
        if(digest(chat)!==digest(access.chat)||digest(planningSlot(scope,access).raw)!==access.slot||
          checked.status!=="READY"||digest(checked)!==digest(review)) return stale;
        const repeated=await api.apply(command);
        return repeated.status==="READY"?{...ok,stamp:repeated.stamp}:row.status==="READY"?unknown:repeated;
      }
      return desktopOutcome(root,adapter,access,op);
    },permitted);
    if(mode==="pending") {
      const pending=[];
      for(const row of pendingEntries(area,project)) if(row.actorDigest===digest(actor)&&(await permitted(row)).status==="READY")
        pending.push({operationId:row.operationId,id:row.access.id,phase:row.phase});
      return {...ok,pending};
    }
    if(!["preview","apply"].includes(mode)||!present(input.thread)||mode==="apply"&&(!present(input.digest)||!present(operationId)))
      return invalid();
    if(input.intent==="plan"&&!present(id)) return invalid();
    const grant=(entry,stamp)=>entry?permitted(entry):authorize({...request,intent:input.intent},stamp);
    if(input.intent==="bind-planning") {
      const allowed=await grant();
      return allowed.status==="READY"?bindPlanningSession(scope,input,grant,()=>validate().status==="READY"):allowed;
    }
    if(input.intent==="plan") return proposeFromChat(scope,input,grant,api);
    async function evaluate(subject) {
      const access=await authorize({action:"begin",id,unit,operationId},subject.stamp);
      if(access.status!=="READY") return access;
      const preview=await api.preview({action:"begin",id,unit,expected:subject.stamp,operationId:operationId??"desktop-admission"});
      if(preview.status!=="READY") return preview;
      const {context}=preview;
      if(context.resume.status!=="READY") return context.resume;
      return {...ok,task:context.task.description,stamp:subject.stamp,canEdit:false,
        fingerprint:digest({context,lease:preview.lease,basis:preview.basis,projectVersion:preview.projectVersion})};
    }
    async function readSubject(query) {
      const current=await authorize(query);
      if(current.status!=="READY") return current;
      const subject=await api.read(query);
      if(subject.status==="READY"&&subject.binding) {
        const hash=files(subject.binding);
        if(saved&&saved.files!==hash) return failure("STALE_REVISION","UNKNOWN");
        saved={binding:subject.binding,files:hash};
      }
      return subject;
    }
    return desktopTool({...scope,read:readSubject,authorize:grant,evaluate,validate,settingsRevision:projectHash});
  }
  async function run(input,recovery=false) {
    try {return response(await withDesktopJournal(root,()=>invoke(structuredClone(input),recovery)));}
    catch(error) {return response(error.result??failure("CLIENT_UNAVAILABLE","UNKNOWN"));}
  }
  return {tools:input=>run(input),recover:input=>run(input,true)};
}
