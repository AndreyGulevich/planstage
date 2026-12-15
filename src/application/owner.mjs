import {contractProject} from "../validation/contracts.mjs";
import {blocked,success,unknown} from "./enroll.mjs";

// ID рабочей копии отвечает за журнал. Право работы подтверждает GitLab.
export async function checkOwner({root,provider}, ownership) {
  const missing = () => ({...unknown("GITLAB_USER_UNAVAILABLE"),
    message:"Проверьте вход в GitLab для origin через glab auth status."});
  if (provider?.type!=="gitlab" || !provider.currentUser) return missing();
  const project=contractProject(root);
  if (!project) return missing();
  if (provider.project!==project) return blocked("WRONG_PROJECT");
  try {
    const {id}=await provider.currentUser();
    if (!Number.isSafeInteger(id) || id<1 || contractProject(root)!==project) return missing();
    if (ownership && (ownership.mode!=="single" || ownership.owner!==id))
      return blocked("NOT_PLAN_OWNER");
    return success({owner:id});
  } catch { return missing(); }
}

export async function creationOwner(env,input) {
  if (input.composition && Object.hasOwn(input.composition,"ownership") || Object.hasOwn(input,"ownership"))
    return blocked("OWNER_IS_AUTOMATIC");
  if (env.settings.coordination?.mode!=="single-owner") return {};
  const user=await checkOwner(env);
  if (user.status!=="READY") return user;
  return {ownership:{mode:"single",owner:user.owner}};
}

export function ownershipOf(env,doc) {
  if (doc.schemaVersion!==4) return;
  return env.api.parse(doc.text).plan?.composition?.ownership;
}
