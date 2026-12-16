import {realpathSync} from "node:fs";
import {isAbsolute} from "node:path";
import {randomUUID} from "node:crypto";
import {digest,failure} from "../kernel/hash.mjs";
import {transact} from "../kernel/store.mjs";

const ok={version:1,status:"READY",reasons:[]};
const present=value=>typeof value==="string"&&!!value.trim();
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
  const send=unavailable||(!has("confirmIntent")?"DESKTOP_INTENT_REQUIRED":
    !has("lookup")?"DESKTOP_LOOKUP_REQUIRED":!has("enqueue")?"DESKTOP_QUEUE_REQUIRED":null);
  return {open:capability(unavailable||(profile.canOpen!==true||!has("open")?reason||"DESKTOP_OPEN_UNAVAILABLE":null)),
    discuss:capability(send||(profile.canDiscuss!==true?reason||"DESKTOP_DISCUSS_UNAVAILABLE":null)),
    execute:capability(send||(profile.canImplement!==true?reason||"DESKTOP_EXECUTION_UNAVAILABLE":null)),
    plan:{...capability("USE_BOUND_PLANNING"),nextActions:["propose"]}};
}

async function boundThread(adapter,root,thread) {
  const chat=await adapter.read(thread);
  if(chat?.id!==thread||!present(chat.cwd)||!isAbsolute(chat.cwd)||realpathSync(chat.cwd)!==root)
    return failure("THREAD_BINDING");
  return {...ok,idle:chat.status?.type==="idle"};
}

export async function desktopOutcome(root,adapter,{thread,profileHash,intent},operationId) {
  const unknown=failure("OUTCOME_UNKNOWN","UNKNOWN");
  if(intent==="open"||!present(profileHash)||typeof adapter?.lookup!=="function") return unknown;
  try {
    const profile=await adapter.probe();
    if(profile.profileHash!==profileHash||(await boundThread(adapter,root,thread)).status!=="READY") return unknown;
    const outcome=await adapter.lookup(thread,operationId);
    if(outcome?.status!=="READY"||present(outcome.queueId)===present(outcome.turnId)) return unknown;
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
  async function check(parent) {
    const profile=await probe();
    const capabilities=desktopCapabilities(profile,adapter);
    if(!capabilities[intent].available) return {version:1,status:"UNKNOWN",reasons:capabilities[intent].reasons,capabilities};
    try {
      const chat=await boundThread(adapter,root,thread);
      if(chat.status!=="READY") return chat;
      if(intent!=="open") {
        if(!chat.idle) return failure("THREAD_NOT_IDLE","UNKNOWN");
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
    const current=validate();
    if(current.status!=="READY") return current;
    if(access.status!=="READY") return access;
    const text=[intent==="execute"?"Выполни этап после повторной проверки допуска через planstage core evaluate. Требуется подтверждение begin.":
      "Обсуди план без записи и запуска работ.",id,unit,subject.plan.goal,item?.title,item?.criterion,subject.revisions.intent].filter(Boolean).join("\n");
    const binding=digest({thread,project,id,unit,actor,profile:profile.profileHash,revision:subject.revisions,
      settingsRevision,intent,text,decision:decision.fingerprint});
    return {...ok,binding,profileHash:profile.profileHash,capabilities,decision,text};
  }
  const result=await transact(root,request,async()=>{
    const view=await check();
    if(view.status!=="READY") return view;
    const {binding,profileHash,capabilities,decision,text}=view;
    async function recheck(parent) {
      const latest=await check(parent);
      if(latest.status!=="READY") return latest;
      return latest.binding===binding?ok:failure("STALE_PREVIEW");
    }
    return {snapshot:{binding},result:{capabilities,decision,text,thread,intent},
      access:{tool:action,action,id,unit,thread,intent,binding,profileHash},
      recheck,validateEffect:async parent=>{
        const latest=await recheck(parent);
        if(latest.status!=="READY") return latest;
        let chat;
        try {chat=await boundThread(adapter,root,thread);}
        catch {return failure("THREAD_UNAVAILABLE","UNKNOWN");}
        if(chat.status!=="READY") return chat;
        return intent!=="open"&&!chat.idle?failure("THREAD_NOT_IDLE","UNKNOWN"):validate();
      },effect:async()=>{
        if(intent==="open") {await adapter.open(thread);return ok;}
        const response=await adapter.enqueue(thread,operationId,text);
        return present(response?.queueId)?{...ok,queueId:response.queueId}:failure("OUTCOME_UNKNOWN","UNKNOWN");
      }};
  },mode==="preview",authorize);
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
