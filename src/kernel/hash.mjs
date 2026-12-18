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

// Текст в Markdown читается с LF. Канонизация не меняет байтовые хеши файлов.
function semanticValue(value,key) {
  if(typeof value==="string") return value.replace(/\r\n/g,"\n");
  if(Array.isArray(value)) {
    const rows=value.map(v=>semanticValue(v));
    if(["dependsOn","paths","checks","witnesses"].includes(key)) {
      const id=row=>String(row?.id??row);
      rows.sort((a,b)=>id(a)<id(b)?-1:id(a)>id(b)?1:0);
    }
    return rows;
  }
  if(value && typeof value==="object")
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,semanticValue(v,k)]));
  return value;
}

// Отбрасываем только известные факты исполнения. Новые поля остаются существенными.
export function semanticPlan(plan) {
  const {status,phase,executionRestricted,layout,parts,history,evidence,reviews,approvals,receipts,
    createdAt,updatedAt,blockReason,archivedStatus,assignments,acceptanceRecord,units=[],checks=[],...semantic}=plan;
  return semanticValue({parser:1,...semantic,
    units:units.map(({progress,blocked,blockReason,blockedBy,assignment,result,...unit})=>unit),
    checks:checks.map(({result,observedAt,...check})=>check)});
}

export function intentOf(plan) {
  return digest(semanticPlan(plan));
}

export function failure(code,status="BLOCKED",message=code) {
  return {version:1,status,reasons:[{code,message}]};
}

// В отличие от семантического отпечатка плана здесь существенны порядок,
// байты и весь запрос, включая ожидаемую версию, снимок и оба перечня.
export function operationFingerprint(domain,request,events=[]) {
  return digest({domain,request,events});
}
