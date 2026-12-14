import {readSelector} from "../core/diagnostics.js";
import { verifiedCatalog } from "../storage/catalog.js";
import { revision } from "../markdown/entities.mjs";
import { cards, decisionsFor, review } from "./graph.js";
import { relatedStage } from "./context.mjs";
import type { Entity } from "../core/model.js";
import { read } from "../storage/transactions.mjs";
import { record } from "../schemas/registry.js";
import type { CatalogEvidence, DeliveryOptions } from "../core/delivery.js";

type Args = Parameters<typeof decisionsFor>;
type Evidence = DeliveryOptions | string;
type Entry = ReturnType<typeof verifiedCatalog>["entries"][number];
type Result = Awaited<ReturnType<typeof decisionsFor>>;
type Choice = ReturnType<Result["verified"]["get"]> & {};
export type ContextRequest = {revision:string; eligibilityDigest:string; evidence?: Evidence};

function parseEvidence(raw: string): DeliveryOptions | CatalogEvidence {
  const parsed: unknown = JSON.parse(raw);
  if (!record(parsed)) throw Error();
  return parsed;
}

function document({record}: Entry) {
  if (!record.feature || !record.id) throw Error("Нужен паспорт плана функции");
  if (readSelector(record.text).schemaVersion!==2) throw Error("Выберите исполнителя в подключённом проекте");
  return {...record,id:record.id,revision:revision(record.text) as string};
}

export function checkBundle(input:DeliveryOptions | CatalogEvidence | undefined,key?:string) {
    if (input && "byPlan" in input && (key || Object.keys(input).length !== 1 || !record(input.byPlan) ||
        Object.entries(input.byPlan).some(([id,value]) =>
          !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id) || !record(value) || "byPlan" in value)))
      throw Error("Для общего выбора укажите только byPlan с полными ID");
}

export function orderedEntries(entries:Entry[]) {
    const order=(entry:Entry)=>{
      const priority=entry.fields.get("Приоритет") ?? "";
      const date=review({...entry.record,id:entry.record.id??"",revision:""},entry.record.status)?.date;
      return [/^P[0-3]$/.test(priority)?priority:"P9",date??"9999-99-99",entry.record.id].join("/");
    };
    return entries.map(entry=>({entry,sort:order(entry)})).sort((a,b)=>a.sort<b.sort?-1:a.sort>b.sort?1:0);
}

export function selectionApi(project: Args[0], config: Args[1], provider: Args[2]) {
  // За время обращения к провайдеру могут появиться дубли либо измениться
  // приоритет и содержимое уже рассмотренного плана.
  function unchanged(entries: Entry[], key?: string) {
    try {
      const current = verifiedCatalog(project, key);
      return !current.partial && current.entries.length === entries.length && entries.every(({record}, i) => {
        const now = current.entries[i]!.record;
        return record.path === now.path && record.text === now.text;
      });
    } catch {
      return false;
    }
  }

  async function inspect(key:string,stage:string,evidence?:Evidence) {
    if (!key || !stage) throw Error("Укажите план и этап");
    const {entries,partial}=verifiedCatalog(project,key);
    if (partial) throw Error("Неполный каталог, проверьте уникальность ID");
    const doc=document(entries[0]!);
    const result=await decisionsFor(project,config,provider,doc,evidence,stage);
    if (!unchanged(entries, key)) throw Error("Изменился каталог, повторите next --verified");
    const choice=result.verified.get(stage);
    if (!choice) throw Error("Неизвестный этап");
    return {doc,choice,...result};
  }

  async function verifiedNext(key?:string,evidence?:Evidence | CatalogEvidence,retainGuards?:Array<() => void>) {
    // Общий файл читается один раз, иначе запросы к провайдеру могут разделить его редакции.
    const {entries,partial,issues}=verifiedCatalog(project,key);
    let raw: string | undefined;
    let input: DeliveryOptions | CatalogEvidence | undefined;
    if (typeof evidence === "string") {
      raw = read(project.root,evidence);
      if (typeof raw !== "string") throw Error("Не найден файл подтверждений");
      try {
        input = parseEvidence(raw);
      } catch {
        // Сообщение JSON.parse может содержать фрагмент файла доказательств.
        return { next:null, partial:true, status:"UNKNOWN", reason:"INCOMPLETE_CATALOG",
          candidates:[], unavailable:[], failed:entries.map(({record})=>record.id??record.slug),
          issues:issues.map(i=>i.code) };
      }
    } else input = structuredClone(evidence);
    checkBundle(input,key);
    const candidates:Choice[]=[];
    const unavailable:Choice[]=[];
    const failed:string[]=[];
    const guards: Array<() => void> = [];
    const sorted=orderedEntries(entries);
    for(const {entry} of sorted) {
      try {
        const doc=document(entry);
        const bundle = input && "byPlan" in input ? input.byPlan[doc.id] ?? {} : input;
        const {plan,verified,guard}=await decisionsFor(project,config,provider,doc,bundle);
        guards.push(guard);
        for(const s of plan.stages) {
          const choice=verified.get(s.id)!;
          if(choice.status==="READY") candidates.push(choice);
          else if(!["Group","Retired","Committed","Merged","Accepted"].includes(s.status)) unavailable.push(choice);
        }
      } catch {
        failed.push(entry.record.id??entry.record.slug);
      }
    }
    if (!partial && (!unchanged(entries, key) || (typeof evidence === "string" && read(project.root,evidence) !== raw))) {
      return { next:null, partial:true, status:"UNKNOWN", reason:"CATALOG_CHANGED",
        candidates:[], unavailable:[], failed, issues:["CATALOG_CHANGED"] };
    }
    try {
      // Проверка следующего плана могла ждать сеть, пока менялась цель предыдущего.
      for (const guard of guards.slice(0,-1)) guard();
    } catch {
      return { next:null, partial:true, status:"UNKNOWN", reason:"INPUT_CHANGED",
        candidates:[], unavailable:[], failed, issues:["INPUT_CHANGED"] };
    }
    const incomplete=partial||!!failed.length;
    const first=candidates[0];
    if (!incomplete && first) {
      retainGuards?.push(...guards);
      return {...first,next:first.stage,partial:false,...(!key && {candidates,unavailable})};
    }
    const unknown=incomplete||unavailable.some(s=>s.status==="UNKNOWN");
    return {next:null,partial:incomplete,status:unknown?"UNKNOWN":"BLOCKED",
      reason:incomplete?"INCOMPLETE_CATALOG":unknown?"INSUFFICIENT_EVIDENCE":
        !entries.length?"NO_ACTIVE_PLANS":unavailable.length?"NO_ELIGIBLE_STAGE":"ALL_CLOSED",
      candidates,unavailable,failed,issues:issues.map(i=>i.code)};
  }

  async function verifiedContext(key:string,stage:string,options:ContextRequest) {
    const {doc,choice,plan,report}=await inspect(key,stage,options.evidence);
    if(choice.revision!==options.revision || choice.eligibilityDigest!==options.eligibilityDigest)
      throw Error("Изменились условия допуска, повторите next --verified");
    if(choice.status!=="READY") return choice;
    const links=plan.links.filter(l=>l.stage===stage);
    const checks=report.steps.find(s=>s.id===stage)?.checks??[];
    const requirements=plan.requirements.filter(r=>links.some(l=>l.requirement===r.id));
    const selected = project.forDocument?.(doc.text) ?? project;
    const card = selected.portable && cards(doc.text, true);
    function detail(entity: Entity) {
      const { start, end } = card ? card(entity) : entity;
      const body = doc.text.slice(start, end).trimEnd();
      const row = start === entity.start ? "" : doc.text.slice(entity.start, entity.end) + "\n\n";
      return { ...entity, text: row + body };
    }
    const details=selected.portable ? {
      requirements:requirements.map(detail),checks:plan.checks.filter(c=>checks.includes(c.id)).map(detail),links,
      missing:[...(!requirements.length?["requirements"]:[]),...(!checks.length?["checks"]:[])],
    } : relatedStage(selected,doc,stage,{revision:choice.revision});
    return {...details,...choice,goal:plan.sections.goal,scope:plan.sections.scope??plan.sections.summary,
      step:plan.stages.find(s=>s.id===stage)};
  }
  return { verifiedNext, verifiedContext,
    eligibility: async (key:string,stage:string,evidence?:Evidence)=>(await inspect(key,stage,evidence)).choice };
}
