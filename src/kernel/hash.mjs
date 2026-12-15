import {createHash} from "node:crypto";

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function digest(value) {
  const serialized=JSON.stringify(value,(_,v)=>{
    if (typeof v==="number" && !Number.isFinite(v)) throw Error("INVALID_NUMBER");
    if (v && typeof v==="object" && !Array.isArray(v))
      return Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]]));
    return v;
  });
  return sha256(serialized);
}

// Отбрасываем только известные факты исполнения. Новые поля остаются существенными.
export function intentOf(plan) {
  const {status,phase,executionRestricted,layout,parts,history,evidence,reviews,approvals,receipts,
    createdAt,updatedAt,blockReason,archivedStatus,assignments,acceptanceRecord,units=[],checks=[],...semantic}=plan;
  return digest({parser:1,...semantic,
    units:units.map(({progress,blocked,blockReason,blockedBy,assignment,result,...unit})=>unit),
    checks:checks.map(({result,observedAt,...check})=>check)});
}

export function failure(code,status="BLOCKED",message=code) {
  return {version:1,status,reasons:[{code,message}]};
}
