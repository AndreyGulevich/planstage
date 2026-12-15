import { randomUUID } from "node:crypto";
import { gitIdentity } from "../storage/git-files.mjs";
import { expiredPlanning } from "../storage/planning-journal.mjs";
import { position, worktreeId } from "../storage/transactions.mjs";
import { createPlanningDraft } from "./builder.mjs";
import { blocked, hash, unknown } from "./enroll.mjs";
import { operationEntry } from "./operations.mjs";
import { checkPlanningOwner } from "./planning-access.mjs";
import { documentIssue } from "./planning-candidate.mjs";

export function checkScope(base,row) {
  checkPlanningOwner(base,row);
  if (row.scopeDigest!==hash([row.ownerScopeDigest,position(base.root).branch,row.desktopDigest]))
    throw Error("PLANNING_SCOPE_CHANGED");
}

// Квитанция подтверждает запись даже при последующей правке или удалении файла.
export function createdPlan(api,row,receipt) {
  const {id,path,localRevision:revision}=receipt;
  return verifyCreatedPlan(api,row,{id,path,revision,linked:row.phase==="linked"});
}

export function verifyCreatedPlan(api,row,value) {
  const {id,path,revision}=value;
  const {issueSection,issueDigest}=row.attempt;
  try {
    const doc=api.locate(id);
    const {plan,diagnostics}=api.resolveDocument(doc.text).parsed;
    if (doc.path!==path || doc.revision!==revision || diagnostics.length || plan?.id!==id || plan.schemaVersion!==4)
      return {...value,reason:"REVISION_CHANGED"};
    const issue=documentIssue(plan,issueSection);
    if (!issue || hash([issueSection,issue])!==issueDigest) return {...value,reason:"ISSUE_MISMATCH"};
    return value;
  } catch { return {...value,reason:"DOCUMENT_UNAVAILABLE"}; }
}

export function confirmsCreation(root,row,receipt) {
  const {operationId,inputDigest,planId,revision,registration}=row.attempt;
  return !!registration && receipt?.status==="READY" && receipt.applied===true &&
    receipt.kind==="builderCreate" && receipt.operationId===operationId && receipt.actor===row.actor &&
    receipt.inputDigest===inputDigest && receipt.id===planId && receipt.plan===planId &&
    receipt.localRevision===revision && typeof receipt.path==="string" && !!receipt.path &&
    receipt.worktree===worktreeId(root,gitIdentity(root).dir);
}

export async function writePlanning(base,api,journal,preview,prepared,changeRow) {
  const {scope,builderInput,builderDigest,id:planId,revision,issueSection,issueDigest}=prepared;
  const {actor,actorSource,actorDigest,guardActor}=scope;
  const selected={actor,actorSource,actorDigest,guardActor};
  const command={...builderInput,digest:builderDigest,operationId:randomUUID()};
  const {operationId,inputDigest}=operationEntry("builderCreate",command,actor,command.operationId);
  const attempt={operationId,inputDigest,planId,revision,issueSection,issueDigest};
  let row=changeRow(journal,preview,current=>{
    guardActor();
    checkScope(base,current);
    const updatedAt=Date.now();
    if (expiredPlanning(current,updatedAt)) throw Error("REQUEST_EXPIRED");
    Object.assign(current,{phase:"writing",attempt,updatedAt});
  });

  function guardClosing(expected) {
    guardActor();
    checkScope(base,row);
    const current=journal.read().rows.find(r=>r.requestId===row.requestId);
    if (current?.phase!=="writing" || current.rowVersion!==row.rowVersion || hash(current.attempt)!==hash(expected))
      throw Error("ATTEMPT_CHANGED");
  }

  function guardNew(expected) {
    guardClosing(expected);
    if (expiredPlanning(row,Date.now())) throw Error("REQUEST_EXPIRED");
  }

  const guards={
    get attempt() { return row.attempt; },
    guardClosing,
    async guardWriting(expected,phase) {
      guardNew(expected);
      await scope.guardWriting(expected,phase);
      guardNew(expected);
    },
    beforeApply(expected) {
      scope.guardRegistration();
      row=changeRow(journal,row,current=>{
        guardActor();
        const updatedAt=Date.now();
        if (expiredPlanning(current,updatedAt)) throw Error("REQUEST_EXPIRED");
        current.attempt.registration=expected.registration;
        current.updatedAt=updatedAt;
      });
      guardNew(expected);
      scope.guardRegistration();
    },
  };
  try {
    const receipt=await createPlanningDraft(base,command,selected,guards);
    guardClosing(row.attempt);
    if (!row.attempt.registration && receipt.status==="BLOCKED" && receipt.reasons?.includes("STALE_PREVIEW"))
      return blocked("STALE_PREVIEW");
    if (!confirmsCreation(base.root,row,receipt) || receipt.path!==prepared.view.path)
      return unknown("WRITE_UNCERTAIN");
    row=changeRow(journal,row,current=>{
      guardActor();
      Object.assign(current,{phase:"created",updatedAt:Date.now()});
    });
    return {status:"READY",value:createdPlan(api,row,receipt)};
  } catch { return unknown("WRITE_UNCERTAIN"); }
}
