import {digest,failure} from "../kernel/hash.mjs";
import {identity,observationFailure} from "../kernel/project.mjs";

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

// В запросе уровня проекта нет полей чужого плана. Диагностика недоступного
// источника также не должна возвращать клиенту его исходный ответ.
export async function authorizeCore(options,scope) {
  const {project,actor,action,subject,phase,policy,operationId,unit}=scope;
  const request={project,actor,action,phase,policy,operationId,unit,id:subject?.id,
    plan:subject??{project,units:[],checks:[],requirements:[]},now:new Date().toISOString()};
  try {
    const response=await options.observe?.(structuredClone(request));
    const unavailable=options.observe && observationFailure(response,"ACCESS_UNAVAILABLE");
    if(unavailable) return unavailable;
    const facts=response?.facts??response??{};
    const access=checkAccess({...scope,facts});
    if(access.status!=="READY") return access;
    if(scope.capability==="manageSettings" && (
      options.observe && !facts.permissions ||
      policy?.coordination?.permissions && !Object.hasOwn(policy.coordination.permissions,"manageSettings")))
      return failure("PERMISSION_REQUIRED","UNKNOWN");
    if(options.identify && digest(await identity(options,request))!==digest(actor)) return failure("IDENTITY_CHANGED");
    return ok;
  } catch {return failure("ACCESS_UNAVAILABLE","UNKNOWN");}
}
