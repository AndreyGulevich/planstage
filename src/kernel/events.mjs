import {creates} from "./lifecycle.mjs";
import {acceptanceScope,sameScope} from "./decision/common.mjs";
import {acceptanceOutcome,acceptanceRules} from "./decision/acceptance.mjs";
import {approvalTarget,reviewOutcome,reviewRules,ruleSources} from "./decision/review.mjs";
import {digest,intentOf} from "./hash.mjs";

const transitions={
  review:["beforeReview","afterApproval"],verify:["beforeVerification"],
  deliver:[null,"afterDelivery"],accept:["beforeAcceptance","afterAcceptance"],
  complete:["beforeComplete","afterComplete"],archive:[null,"afterArchive"]
};

// Передаваемые факты уже содержат проект локального голоса с замещением.
// Для внешнего источника решение только наблюдаем, локальный голос не добавляем.
export function decisionTransition(ctx,request,proposedFacts) {
  const target=approvalTarget(ctx,request);
  const {scope:subject,revision}=target;
  const review=request.action==="review";
  const rules=review?reviewRules(ctx,target):undefined;
  const local=review?rules.local:acceptanceRules(ctx.policy.acceptance).some(rule=>
    (!rule.subject||sameScope(acceptanceScope(ctx.plan,rule.subject),subject)) && ruleSources(rule).includes("user"));
  const evaluate=input=>review?reviewOutcome(input,rules):acceptanceOutcome(input,subject);
  const before=evaluate(ctx);
  const after=local?evaluate({...ctx,facts:proposedFacts}):before;
  const applicable=review||(ctx.policy.acceptance?.mode??"none")!=="none";
  return {subject,revision,before,after,applicable,local,result:ctx.facts.result,groups:rules?.groups};
}

function decisionEvents(plan,action,prior,transition) {
  const [pre,post]=transitions[action];
  const {subject,revision,before,after,applicable,local}=transition;
  if(!applicable) return {};
  // У одного предмета могут быть разные группы согласования. Каждая хранит
  // свой маркер, общий для альтернатив внутри группы.
  const key=digest([action,subject,plan.generation,revision,after.policyDigest,transition.result,transition.groups]);
  const markers={...prior};
  if(after.status!=="READY") {
    delete markers[key];
    return {before:pre,markers};
  }
  // Время ещё не записанного голоса меняется между просмотром и применением.
  const basis=after.used.approvals.map(({at,...vote})=>digest(vote)).sort();
  const marker=digest([key,basis]);
  // Последнее подтверждение могло поступить от доверенного источника между
  // операциями. При первой фиксации такого решения статус уже READY до записи.
  const observed=after.used.approvals.some(vote=>vote.source!=="user");
  const reached=local ? before.status!=="READY" || observed && !prior[key] : prior[key]!==marker;
  if(reached) markers[key]=marker;
  // Журнал операции привязываем к её собственному основанию, даже если
  // событие уже выдавалось для этого предмета и повторять его не требуется.
  return {before:pre,after:reached?post:null,markers,marker};
}

// Маркеры записываются с результатом операции в частное состояние.
// Правка флажка или истории в Markdown не заменяет выполнение обработчика.
export function transitionEvents(before,after,request,history,extensions,transition) {
  const {action,unit,decision}=request;
  if(action==="verify" && request.mode==="plan") return {};
  const prior=history??{};
  if(action==="review"||action==="accept") return decisionEvents(after,action,prior,transition);
  const start=action==="begin"||action==="finish";
  const key=start?"unit:"+unit:"creation";
  const event=start?"beforeStage":"beforeCreate";
  const revision=digest([before.generation,start?intentOf(before):before.id,extensions?.signature(event)]);
  if(creates(action)||action==="activate"||start) {
    const required=creates(action)||prior[key]!==revision;
    const post=creates(action)?"afterCreate":action==="finish"?"afterStage":null;
    return {before:required?event:null,after:post,markers:{...prior,[key]:revision}};
  }
  const [pre,post]=transitions[action]??[];
  return {before:pre,after:decision==="rejected"?null:post};
}

// Событие фиксирует основание перехода и автора, независимо от участника,
// который позже подтвердит исход. Поля привязки не заменяются через details.
/**
 * @param {import("./types.js").Request} request
 * @param {string} type
 * @param {string} actor
 * @param {Record<string,unknown>} [details]
 * @returns {import("./types.js").CoreEvent}
 */
export function coreEvent(request,type,actor,details={}) {
  const {expected,operationId}=request;
  const event={...details,type,actor,subject:expected.id,expected,operationId};
  return {...event,digest:digest(event)};
}

// Сверяем запись успешного начала, включая исходную привязку к сеансу
// и поколению выдачи. Совпадения ID участника или задачи недостаточно.
export function beganWork(events,stamp,unit,identity,lease,id) {
  const event=events.find(e=>e.type==="begin" && e.operationId===id);
  if(!event || event.actor!==identity.actor || event.unit!==unit ||
     event.expected.generation!==stamp.generation || event.expected.revision!==stamp.revision ||
     event.expected.intent!==stamp.intent || event.expected.stateVersion>=stamp.stateVersion) return false;
  const attempt=event.attempt;
  return attempt?.unit===unit && attempt.id===id && attempt.session===identity.session &&
    attempt.workspace===identity.workspace && digest(attempt.lease??null)===digest(lease??null);
}

export function confirmedFinish(events,event,stamp) {
  if(event?.type!=="finish" || event.expected.revision!==stamp.revision ||
     event.expected.intent!==stamp.intent || event.expected.generation!==stamp.generation ||
     event.actor!==event.identity?.actor || !event.mark || !event.origin) return false;
  if(!event.begin) return !event.lease;
  return event.resolvedAttempts?.includes(event.begin) &&
    beganWork(events,event.expected,event.unit,event.identity,event.lease,event.begin);
}

// Проверка свежа только для последнего итогового запуска на этой версии.
// После публикации нужен отдельный запуск именно для подтверждённого комплекта.
export function latestVerification(events,expected,publication) {
  const last=events.findLast(event=>event.type==="verify" && event.freshChecks &&
    digest(event.expected)===digest(expected) && digest([event.publication])===digest([publication]));
  return last?{operationId:last.operationId,checks:last.freshChecks}:null;
}

export function publicationKey({operationId,digest:hash},publication) {
  return {operationId,digest:hash,sha256:digest(publication)};
}
