import {sha256,digest} from "../hash.mjs";
import {headings,normalize,requireSpec,specification} from "./specifications.mjs";
import {excludedDependency} from "../lifecycle.mjs";

// После разбора дельт сравниваем эффект, не строим текст действующего правила.
// Вне изменяемых блоков сохраняются и пользовательские разделы, и комментарии.
function manual(text) {
  const sections=headings(text);
  let start=0;
  const parts=[];
  for(const h of sections) {
    if(h.depth!==3 || !/^Requirement:/i.test(h.title)) continue;
    if(!sections.some(r=>r.depth===2 && /^Requirements$/i.test(r.title) && r.from<h.from && r.end>=h.end)) continue;
    parts.push(normalize(text.slice(start,h.from)));
    start=h.end;
  }
  parts.push(normalize(text.slice(start)));
  return parts.filter(Boolean);
}

const decode=bytes=>new TextDecoder("utf8",{fatal:true,ignoreBOM:true}).decode(bytes);
export const specFile=area=>"openspec/specs/"+area+"/spec.md";

export function verifySpecs(id,deltas,before,after) {
  const specs=[];
  for(const area of [...new Set(deltas.map(d=>d.area))].sort()) {
    const path=specFile(area);
    const original=before[path]?decode(before[path]):"";
    const current=specification(original,area,false);
    const expected=new Map([...current.rules].map(([name,row])=>[name,sha256(row.block)]));
    for(const delta of deltas.filter(d=>d.area===area)) {
      expected.delete(delta.name);
      if(delta.proposed) expected.set(delta.toName??delta.name,delta.proposed);
    }
    if(!expected.size) {
      // Согласие и сохранённый оригинал проверены compareDeltas.
      requireSpec(!after[path],"ARCHIVE_RETIREMENT",{path});
      specs.push({area,status:"removed"});
      continue;
    }
    requireSpec(after[path],"ARCHIVE_SPEC_MISSING",{path});
    const result=decode(after[path]);
    const {rules,purpose}=specification(result,area,false);
    const proposed=original?current:specification(decode(before["openspec/changes/"+id+"/specs/"+area+"/spec.md"]),area,true);
    requireSpec(purpose===proposed.purpose && (!original || digest(manual(original))===digest(manual(result))),
      "ARCHIVE_MANUAL",{path});
    requireSpec(expected.size===rules.size && [...rules].every(([name,row])=>expected.get(name)===sha256(row.block)),
      "ARCHIVE_SPEC_CHANGED",{path});
    specs.push({area,status:"validated"});
  }
  return specs;
}

export function checkArchived(plan,choice,archived,archivedAs,facts,cancellation) {
  requireSpec(typeof choice.archiveRequired==="boolean" && typeof facts?.required==="boolean","ARCHIVE_POLICY",{},"UNKNOWN");
  const required=choice.archiveRequired || facts.required;
  const skips={},reasons=[];
  for(const row of archived) {
    if(row.valid) continue;
    const previous=row.id!==archivedAs;
    if(required || row.issues.some(i=>!/^\d+ incomplete tasks? \(\d+\/\d+ completed\)$/.test(i.message)))
      reasons.push({code:previous?"ARCHIVE_PREVIOUS":"ARCHIVE_INVALID",message:row.id+" — "+row.issues.map(i=>i.message).join(", ")});
  }
  const open=plan.tasks.filter(t=>!t.done);
  // Связь между двумя пропущенными пунктами не требует выполнения
  // предшественника. Допустимость каждого пропуска проверяется отдельно.
  const skipping=Object.fromEntries(open.map(({unitId})=>[unitId,true]));
  for(const {unitId:id} of open) {
    if(!required && cancellation?.reason) {
      skips[id]=cancellation.reason;
      continue;
    }
    const reason=facts.skips?.[id];
    if(required || plan.units.find(u=>u.id===id)?.required!==false || typeof reason!=="string" || !reason.trim())
      reasons.push({code:"ARCHIVE_OPEN_TASK",message:id});
    else if(excludedDependency({...choice,graph:plan,stamp:plan.stamp,effective:plan.effective},id,skipping) ||
        facts.obligations?.includes(id))
      reasons.push({code:"ARCHIVE_OBLIGATION",message:id});
    else skips[id]=reason;
  }
  if(reasons.length) return {status:"BLOCKED",reasons};
  if(!cancellation && open.length && (!Array.isArray(facts.obligations) || !facts.obligations.every(id=>typeof id==="string" && id.trim())))
    return {status:"UNKNOWN",reasons:[{code:"ARCHIVE_OBLIGATIONS",message:"Не подтверждено отсутствие обязательств."}]};
  return {status:"READY",value:{required,skips}};
}
