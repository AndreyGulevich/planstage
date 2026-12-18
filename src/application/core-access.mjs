import {evaluateOutcome} from "../kernel/decision/decide.mjs";
import {digest,failure} from "../kernel/hash.mjs";
import {observations,observationFailure} from "../kernel/project.mjs";
import {unconfirmedHook} from "../kernel/extensions.mjs";
import {workIdentity} from "../kernel/decision/authority.mjs";

const ok={version:1,status:"READY",reasons:[]};
export function checkAccess({actor,policy={},facts,action,operation,assignment=false,capability}) {
  // Для изменения действуют ограничения и самой операции, и действия ядра.
  const keys=new Set(["read",...(operation?[operation,action]:[]),...(assignment?["readAssignment"]:[]),...(capability?[capability]:[])]);
  const permissions=facts?.permissions;
  const grants=policy.coordination?.permissions;
  const restricted=actor.actions;
  if(restricted && (!Array.isArray(restricted) || !restricted.includes(capability??action) &&
      (capability || !restricted.includes("read")))) return failure("ACTION_DENIED");
  for(const key of keys) {
    if(grants && Object.hasOwn(grants,key) && (!Array.isArray(grants[key])||!grants[key].includes(actor.id)))
      return failure("PERMISSION_DENIED");
    if(permissions && Object.hasOwn(permissions,key) && permissions[key]!==true)
      return failure("PERMISSION_DENIED",permissions[key]===false?"BLOCKED":"UNKNOWN");
    if(key===capability && permissions && !Object.hasOwn(permissions,key)) return failure("PERMISSION_REQUIRED","UNKNOWN");
  }
  return ok;
}

// Псевдоним "plan" и отсутствующий предмет означают тот же план,
// что и явное имя изменения. Чужой ID оставляем для отказа ядра.
function acceptanceSubject(id,subject) {
  return subject===undefined || subject==="plan" || subject?.kind==="plan" && subject.id==="plan"
    ? {kind:"plan",id} : subject;
}

// Доступ приложения проверяется при каждом вызове, включая повтор перед
// записью. Клиенту передаётся только предмет, без отчётов и чужих голосов.
export async function authorizeOutcome(options,plan,action) {
  if(options.actor?.actions && (!Array.isArray(options.actor.actions)||!options.actor.actions.includes(action)))
    return failure("ACTION_DENIED");
  if(options.authorize) {
    let allowed;
    const subject=acceptanceSubject(plan.stamp.id,action==="accept"?plan.subject:undefined);
    try {
      allowed=await options.authorize(structuredClone({actor:options.actor,stamp:plan.stamp,action,subject}));
    } catch {return failure("ACCESS_UNAVAILABLE","UNKNOWN");}
    if(allowed!==true) return failure("ACTION_DENIED",allowed===false?"BLOCKED":"UNKNOWN");
  }
  return ok;
}

export async function clientOutcome(options,plan,evidence,action) {
  const access=await authorizeOutcome(options,plan,action);
  return access.status==="READY"?evaluateOutcome(plan,evidence,action):access;
}

// Берём прогресс из проверенного состояния, а критерии из того же
// источника, что у finish. Внешние факты не могут убрать известное
// расхождение отметок со снимком или журналом.
export function outcomeSnapshot({plan,events},options,subject,currentAuthor) {
  const {outcomeFacts={},finishFacts={},revisionFacts={}}=options;
  const facts={...plan.facts,...outcomeFacts,criteria:finishFacts.criteria,
    stale:plan.facts.stale};
  const authors=outcomeFacts.authors;
  if(Array.isArray(authors)&&(authors.length||currentAuthor)) {
    const contributors=events.filter(e=>e.type==="finish" && e.result===plan.results[e.unit])
      .map(e=>({actor:e.actor,principal:e.identity?.principal}));
    if(currentAuthor) contributors.push(currentAuthor);
    const externalRequired=options.identitySource && options.identitySource!=="local";
    const known=new Set(authors);
    for(const {actor,principal} of contributors) {
      known.add(actor);
      if(principal===null || principal===undefined && externalRequired) facts.authorsComplete=false;
      else if(principal!==undefined) known.add(principal);
    }
    facts.authors=[...known];
  }
  return {...plan,subject,facts,intentFacts:revisionFacts};
}

// Доверенные сведения о допуске, источниках и результате существуют
// только на стороне клиента. Ключ запроса включает точную версию.
export async function accessFor(options,input,phase,stamp) {
  const {project}=options.projectBinding??{};
  const {id=stamp?.id,action,unit,operationId}=input;
  const now=(options.now?.()??new Date()).toISOString();
  const subject=action==="accept"?acceptanceSubject(id,input.subject):input.subject;
  const scope={project,id,action,unit,subject,operationId,phase,now,stamp};
  let actor;
  try {
    actor=options.identify?await options.identify(structuredClone(scope)):options.actor;
    actor=structuredClone(actor);
    const permission=action==="progress"?"verify":action;
    const who=workIdentity(actor,{stamp:stamp??{project},now,identitySource:options.identitySource,
      server:options.identityServer},actor?.actions?.includes("read")&&phase==="read"?"read":permission);
    if(who.status!=="READY") return who;
    const plan={project,id,generation:stamp?.generation,stamp,units:[],checks:[],requirements:[]};
    const revision=digest({project,id,stamp,policy:options.projectBinding?.projectHash});
    const request={...scope,plan,revision,actor,policy:options.policy??{}};
    const result={status:"READY",value:{...options,actor}};
    const row=options.observe?await options.observe(structuredClone(request)):
      options.observeMany?(await observations(options,project,actor,revision,[request]))[0]:{};
    const refusal=observationFailure(row,"ACCESS_UNAVAILABLE",request);
    if(refusal) return refusal;
    const facts=row.facts??row;
    if(action==="desktop") result.value.desktopFacts=facts;
    const access=checkAccess({actor,facts,action,operation:action,assignment:action==="desktop"});
    if(access.status!=="READY") return access;
    // Привязка — проверка допуска без внешней записи. Вызываем её и
    // при повторной сверке перед записью, уже после проверки права чтения.
    const {extensions,config}=options;
    if(extensions) {
      const hook=unconfirmedHook(extensions,action);
      if(hook) return failure("HOOK_REQUIRED","UNKNOWN",hook.id);
      const decision=await extensions.evaluate(action,request);
      if(decision.status!=="READY") return decision;
      // Последняя проверка могла отключить и ранее вызванный модуль.
      // inspect также проверяет доступность его зависимостей.
      const required=[...extensions.required(),...(config?.extensions?.required??[]),...decision.results.map(row=>row.id)];
      if(required.some(id=>!extensions.inspect(id).enabled)) return failure("EXTENSION_REQUIRED","UNKNOWN");
    }
    for(const key of ["revisionFacts","finishFacts","outcomeFacts","workFacts","evidence","archiveFacts","proofs"])
      if(Object.hasOwn(facts,key)) result.value[key]=facts[key];
    return result;
  } catch {return failure("ACCESS_UNAVAILABLE","UNKNOWN");}
}
