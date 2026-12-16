import {actions,creates} from "../kernel/lifecycle.mjs";
import {digest,semanticPlan,failure} from "../kernel/hash.mjs";
import {savedResults} from "../kernel/store.mjs";
import {receiptPath} from "../kernel/project.mjs";
import {validHistory} from "../kernel/decision/basis.mjs";
import {read} from "../storage/transactions.mjs";

const required=(name,when,values)=>({name,required:true,...(when&&{when}),...(values&&{values})});
const optional=(name,values,when)=>({name,required:false,...(when&&{when}),...(values&&{values})});
const plan=required("id"),step=required("unit"),unit=optional("unit"),reason=required("reason");
const mode=(...values)=>optional("mode",values);
const layout=["file","directory"],selection=["focused","affected","stage","full","final"];
const vote=[unit,optional("subject"),optional("decision",["approved","rejected"]),
  optional("supersedes"),optional("remarks"),optional("reason")];
const author=[optional("id"),optional("title"),required("goal","!title"),optional("tasks"),
  optional("schema"),optional("type"),optional("workflow"),optional("layout",layout),optional("parts"),
  optional("requirements"),optional("checks"),optional("documents"),optional("noDeltaReason"),optional("sync")];
const reads={
  list:[optional("query")],status:[plan],catalog:[],context:[plan,unit,mode("minimal","focused","stage","full","adaptive")],
  next:[plan],explore:[optional("query")],history:[plan],evaluate:[required("operation",undefined,actions),
    required("id","existing plan"),unit,optional("params")],
  checks:[plan],continue:[plan],receipt:[plan,optional("generation")],doctor:[],
  inspectImport:[required("path"),optional("mapping")],candidates:[plan,unit],
  compare:[plan,optional("baseKind",["previous","accepted","reviewed","explicit"]),optional("baseRevision"),optional("targetRevision")]
};
const move=[required("id","!ids"),required("ids","!id")];
const changes={
  archive:[optional("when",["manual","after-close","age","release"]),required("ageDays","when=age")],
  propose:[optional("units"),optional("importSource")],create:[required("units","!tasks")],
  rollback:[required("previous"),reason,required("units","!tasks")],
  "follow-up":[optional("units"),required("previous")],
  revise:[required("change"),reason,optional("returnToWork"),optional("expectedRevision")],layout:[required("layout",undefined,layout),optional("parts")],
  begin:[step],finish:[step],claim:[step],release:[step],assign:[step,required("assignee")],
  block:[unit,reason],resume:[unit,reason],cancel:[reason],reopen:[reason],retire:[step,reason],
  revert:[reason,required("reference")],transfer:[reason,required("owner")],supersede:[reason,required("replacement")],
  review:[...vote,optional("type")],accept:vote,complete:[optional("reason")],
  verify:[mode("plan",...selection),optional("selectionMode",selection,"mode=plan"),unit,
    required("focus","focused | stage, !unit")],
  deliver:[unit,optional("target"),required("reference","delivery=manual"),required("reason","delivery=manual")],
  link:[unit,required("source"),required("externalId"),required("target"),optional("key")],sync:[required("delta")]
};
const toolModes=(...values)=>required("mode",undefined,values);
const confirm=when=>[required("operationId",when),required("digest",when)];
const expires=optional("expiresAt",undefined,"apply");
const tools={
  settings:[toolModes("inspect","preview","apply"),required("change","preview | apply"),...confirm("apply"),expires],
  clients:[toolModes("list","preview","apply"),required("clients","preview | apply"),...confirm("apply"),expires],
  extensions:[toolModes("list","validate","inspect","enable","disable","preview","apply"),
    required("id","inspect | enable | disable | preview | apply"),required("target","preview | apply"),
    ...confirm("apply | enable | disable: apply"),expires],
  migrate:[toolModes("inspect","preview","apply","verify","rollback"),required("operationId","apply | verify | rollback"),
    required("digest","apply | rollback: apply")],
  workspace:[toolModes("inspect","preview","apply","recover"),required("steps","preview | apply | recover"),
    ...confirm("apply | recover")],
  desktop:[toolModes("inspect","preview","apply"),required("id","preview | apply except bind-planning"),required("thread","preview | apply"),
    required("intent","preview | apply",["open","discuss","execute","plan","bind-planning"]),required("unit","intent=execute"),
    required("candidate","intent=plan"),required("acceptDesign","apply plan"),required("acceptText","apply plan"),
    required("acceptDesktopPermissions","apply with desktop-current except open"),...confirm("apply"),expires]
};
const recovery=[required("operationId"),mode("finish","rollback"),required("digest","apply")];

export function operationCatalog(options) {
  function describe(id,kind,fields) {
    const unavailable=id==="workspace"&&!options.workspace || id==="desktop"&&!options.desktop;
    const alternatives=unavailable?(id==="desktop"?["context","propose"]:["list"]):[];
    const parameters=structuredClone(fields);
    return {id,kind,inputs:parameters.map(p=>p.name),parameters,modes:parameters.find(p=>p.name==="mode")?.values??[],
      capabilities:kind==="tool"?[id]:[],available:!unavailable,alternatives,
      reasons:unavailable?failure("ADAPTER_REQUIRED","UNKNOWN",id).reasons:[],
      nextActions:unavailable?alternatives:kind==="change"?["evaluate"]:[]};
  }
  function fieldsFor(id) {
    if(id==="archive"||id==="restore") return move;
    if(id==="rollback") return author.map(p=>p.name==="checks"?required("checks"):p);
    return creates(id)?author:[plan];
  }
  return [...Object.entries(reads).map(([id,fields])=>describe(id,"read",fields)),
    ...actions.map(id=>describe(id,"change",[...fieldsFor(id),...(changes[id]??[]),
      optional("confirmed"),...confirm("apply"),expires])),
    ...Object.entries(tools).map(([id,fields])=>describe(id,"tool",fields)),describe("recover","recovery",recovery)];
}

export async function evaluateAction(preview,input) {
  const view=await preview(input);
  const {status,reasons,expiresAt,decision}=view;
  return {version:1,...decision,action:input.action,unit:input.unit,status,reasons,expiresAt,
    nextActions:status==="READY"?[{action:input.action,mode:"preview"}]:[{action:"status",mode:"read"}]};
}

export function assignmentOf(ctx,id) {
  const {plan,facts,actor}=ctx;
  let unit=plan.units.find(u=>u.id===id);
  while(unit) {
    const entry=facts.registry?.entries?.find(e=>e.project===plan.project&&e.plan===plan.id&&
      e.unit===unit.id&&e.generation===plan.generation);
    const owner=entry?.actor??ctx.policy.coordination?.planned?.[unit.id];
    if(owner) return owner===actor.id&&(!entry||entry.workspace===actor.workspace)?"mine":"other";
    unit=plan.units.find(u=>u.id===unit.parent);
  }
  return facts.owner?facts.owner.id===actor.id?"mine":"other":"free";
}

function accepted(root,{plan,receipt,operationId,decision}) {
  if(receipt?.version!==1||receipt.decision!=="accepted"||receipt.operationId!==operationId||
    receipt.plan!==plan.id||receipt.project!==plan.project||receipt.generation!==plan.generation||
    receipt.revision!==plan.history.at(-1).revision||!validHistory(receipt)||
    receipt.basis?.fingerprint!==undefined&&receipt.basis.fingerprint!==decision?.fingerprint) return false;
  try {
    const data=JSON.parse(read(root,receiptPath(plan)));
    return data?.checksum===digest(receipt)&&digest(data.receipt)===data.checksum;
  } catch {return false;}
}

// Порядок проверяем среди общих ID. Вставка в начало не переставляет остальные задачи.
function compareRows(diff,kind,left,right) {
  const index=rows=>new Map(rows.filter(r=>kind!=="units"||!r.retired).map((row,i)=>[row.id,{row,i}]));
  const a=index(left),b=index(right);
  const common=[...b.keys()].filter(id=>a.has(id));
  let position=0;
  for(const [id,{row:before,i}] of a) {
    const next=b.get(id);
    const reordered=next&&common[position++]!==id;
    const after=next?.row;
    if(!after) diff.removed.push({kind,id,before});
    else if(reordered||digest(before)!==digest(after)) diff.changed.push({kind,id,before,after,
      ...(reordered&&{beforeIndex:i,afterIndex:next.i})});
  }
  for(const [id,{row:after}] of b) if(!a.has(id)) diff.added.push({kind,id,after});
}

function differences(before,after) {
  const diff={added:[],removed:[],changed:[]};
  const fields=new Set([...Object.keys(before),...Object.keys(after)]);
  for(const id of fields) {
    if(["units","checks","requirements"].includes(id)) compareRows(diff,id,before[id],after[id]);
    else if(id==="documents") {
      const rows=docs=>Object.keys(docs).sort().map(key=>({id:key,value:docs[key]}));
      compareRows(diff,id,rows(before[id]),rows(after[id]));
    } else {
      const row=p=>({id,value:Object.hasOwn(p,id)?p[id]:undefined});
      const a=row(before),b=row(after);
      if(digest(a)!==digest(b)) diff.changed.push({kind:id==="goal"?"goal":"plan",id,before:a,after:b});
    }
  }
  return diff;
}

export function compare(root,plan,{baseRevision,targetRevision,baseKind}) {
  const history=plan.history??[];
  const snapshots=new Map(),saved=new Map();
  for(const result of savedResults(root,plan,{skipUnreadable:true})) {
    const event=result.plan.history?.at(-1);
    if(event?.operationId!==result.operationId||!event?.revision) continue;
    snapshots.set(event.revision,result.plan);
    saved.set(result.operationId,result);
  }
  const current=digest(semanticPlan(plan));
  snapshots.set(current,plan);
  if(targetRevision===undefined) targetRevision=current;
  if(baseKind===undefined) baseKind=baseRevision===undefined?"previous":"explicit";
  let event;
  if(baseKind==="previous") {
    const end=targetRevision===current?history.length:history.findLastIndex(e=>e.revision===targetRevision);
    if(end>0) event=history.slice(0,end).findLast(e=>e.revision!==targetRevision);
  } else if(baseKind==="accepted"||baseKind==="reviewed") {
    event=history.findLast(e=>e.action===(baseKind==="accepted"?"complete":"review"));
  }
  // Нельзя пропускать недоступную последнюю операцию в пользу более ранней.
  const source=event&&saved.get(event.operationId);
  const available=source&&(baseRevision===undefined||baseRevision===event.revision)&&
    digest(source.plan.history.at(-1))===digest(event)&&
    (baseKind!=="accepted"||accepted(root,source));
  if(baseKind!=="explicit") baseRevision=available?event.revision:undefined;
  const meta={baseKind,baseRevision,targetRevision,revisions:[...snapshots.keys()],
    ...(available&&{baseOperationId:event.operationId})};
  if(!snapshots.has(baseRevision)||!snapshots.has(targetRevision))
    return {...failure("REVISION_UNAVAILABLE","UNKNOWN"),...meta};
  // Используем сохранённые редакции журнала. Проверяем только два выбранных снимка.
  const before=semanticPlan(source?.plan??snapshots.get(baseRevision));
  const after=semanticPlan(snapshots.get(targetRevision));
  if(digest(before)!==baseRevision||digest(after)!==targetRevision)
    return {...failure("REVISION_UNAVAILABLE","UNKNOWN"),...meta};
  const diff=differences(before,after);
  if(baseRevision!==targetRevision&&!diff.added.length&&!diff.removed.length&&!diff.changed.length)
    return {...failure("REVISION_UNEXPLAINED","UNKNOWN"),...meta};
  return {version:1,status:"READY",reasons:[],...diff,...meta};
}
