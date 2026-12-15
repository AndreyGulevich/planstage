import { roots } from "../config/roots.mjs";
import { readSelector } from "../core/diagnostics.js";
import type { Plan } from "../core/model.js";
import { revision } from "../markdown/entities.mjs";
import { markdown, rows } from "../markdown/parser.mjs";
import type { Data } from "../schemas/registry.js";
import { catalog, type Issue } from "../storage/catalog.js";
import { live } from "../storage/source.mjs";
import { resolveDocument } from "./document.js";
import { hash, policyConflicts } from "./enroll.mjs";

export type IndependentPlan = {
  id: string | null; path: string; schemaVersion: number | null; revision: string | null; reasons: string[];
};

const pending = (cell?: string) => cell === "Pending" || cell === "Запланировано";
const vacant = (cell?: string) => ["", "-", "—", "Нет", "None"].includes(cell ?? "?");

// Проверяем и строки, которые модель могла пропустить (например, оборванную
// таблицу или карточку без статуса). Поля плана и итогов имеют разные схемы.
function inspectResults(plan: Plan, enterprise: boolean, reasons: Set<string>) {
  const section = (key: string) => markdown(plan.sections[key] ?? "").map(p=>p.body).join("\n");
  const stages = section("stages"), checks = section("checks");
  const stageRows = rows(stages).filter(([id])=>id?.startsWith("ST-"));
  const checkRows = rows(checks).filter(([id])=>id?.startsWith("CHECK-"));
  const groups = stageRows.filter(row=>row.length===5);
  const statusesByStage = new Map(plan.stages.map(stage=>[stage.id,stage.status]));
  if (groups.some(([id,,,added,deleted])=>!enterprise || statusesByStage.get(id!)!=="Group" ||
      !/^\d+$/.test(added!) || !/^\d+$/.test(deleted!)) ||
      stageRows.length - groups.length !== plan.stages.length || stageRows.filter(row=>row.length!==5).some(row=>
      row.length !== 8 || !vacant(row[6]) || !["Pending","Group"].includes(row[7]!)) ||
      (stages.match(/^\s*\|\s*ST-/gm) ?? []).length !== stageRows.length)
    reasons.add("STAGE_RESULT");
  if (checkRows.length !== plan.checks.length || checkRows.some(row=>
      row.length !== (enterprise ? 6 : 3) || !pending(row.at(-1))) ||
      (checks.match(/^\s*\|\s*CHECK-/gm) ?? []).length !== checkRows.length)
    reasons.add("CHECK_RESULT");
  const marks = [...checks.matchAll(/^\s*[-*] \[(.)\] (CHECK-\d+)\b/gm)];
  const statuses = [...checks.matchAll(/^\s*- Статус —[ \t]*(.*)$/gm)];
  if (marks.some(m=>m[1]!==" ") || statuses.some(m=>!pending(m[1])) ||
      enterprise && (statuses.length !== checkRows.length || marks.length !== checkRows.length ||
        marks.some((mark,i)=>mark[2]!==checkRows[i]![0]))) reasons.add("CHECK_RESULT");

  const reference = /(?:\b[a-f\d]{40}(?:[a-f\d]{24})?\b|[!#]\d+|\/(?:merge_requests|pull|commit)\/|\[(?:результат|протокол|result|proof)\]\()/i;
  const outcome = /(?:\b(?:Passed|Committed|Merged|Accepted|Retired|Done)\b|Пройдено|Выполнено|факт\s*\+|\[x\]|(?:результат|протокол|факт|result|status)\s*[:—=]|\b(?:success|failed|pass|fail)\b)/i;
  const proof = (text: string) => reference.test(text) || outcome.test(text);
  // Замечания о результате в карточках учитываем отдельно от названий
  // этапов и формулировок ожидаемых проверок в таблицах.
  const cards = [checks, stages].join("\n").replace(/^[ \t]*\|.*$/gm,"");
  if (proof(section("evidence")) || proof(cards)) reasons.add("DELIVERY_RESULT");
  if (!enterprise) return;
  const evidence = [...checks.matchAll(/^[ \t]*- Факт и доказательства —[ \t]*(.*)$/gm)];
  if (evidence.some(([,value])=>value!.trim() && value!.trim()!=="Ожидается после проверки"))
    reasons.add("CHECK_RESULT");
  // SDK дублирует строки CHECK вне нумерованных разделов схемы.
  const copies = markdown(plan.source).filter(part=>part.title==="Критерии приёмки");
  const criteria = checks.match(/^- \[[ xX]\] CHECK-\d+:[ \t]*.*$/gm) ?? [];
  if (copies.length && (copies.length!==1 || criteria.length!==checkRows.length ||
      copies[0]!.body.trim()!==criteria.join("\n"))) reasons.add("CHECK_RESULT");
  const passport = rows(section("passport"));
  if (passport.some(([name,value])=>name==="Стадия работы" && value!=="Draft" ||
      name==="Планирование" && !/^[^\s!#]+$/.test(value ?? ""))) reasons.add("PLAN_RESULT");
  const matrix = rows(section("traceability")).filter(([id])=>id?.startsWith("IM-"));
  if (matrix.some(row=>row.length !== 7 || !vacant(row[6]))) reasons.add("DELIVERY_RESULT");
  const details = section("details");
  if (proof([details,section("results"),section("acceptance")].join("\n")) ||
      /^CHECK-\d+\. (?!Протокол ожидается\.$)|^Ветка .*?, (?!Pending\.|Group\.)/m.test(details))
    reasons.add("DELIVERY_RESULT");
}

export function inspectIndependent(root: string, settings: Data) {
  const storage = roots(root,settings), source = live(root);
  const issues: Issue[] = [], plans: IndependentPlan[] = [], definitions: unknown[] = [];
  const fields = policyConflicts(settings);
  const ids = new Map<string,IndependentPlan>();
  const entries = catalog(storage,undefined,undefined,issues,source,undefined,true);
  for (const {record,validStatus,fields:passport} of entries) {
    const {id,path,text} = record;
    const reasons = new Set<string>();
    const row: IndependentPlan = {id:id ?? null,path,schemaVersion:null,revision:revision(text),reasons:[]};
    plans.push(row);
    if (!record.slug) reasons.add("EXCLUDED_PLAN");
    if (!validStatus || record.status!=="active" || passport.has("Статус") && passport.has("Состояние работы"))
      reasons.add("INVALID_STATUS");
    if (id) {
      const first = ids.get(id);
      if (first) {
        if (!first.reasons.includes("DUPLICATE_ID")) first.reasons.push("DUPLICATE_ID");
        reasons.add("DUPLICATE_ID");
      } else ids.set(id,row);
    }
    try {
      row.schemaVersion = readSelector(text).schemaVersion;
      if (row.schemaVersion===2) reasons.add("UNSUPPORTED_FORMAT");
      const {profile,parsed,policy,definitionsSha256} = resolveDocument(root,text);
      definitions.push([profile,policy,definitionsSha256]);
      const {plan,diagnostics} = parsed;
      if (!plan || plan.id!==id || !policy) reasons.add("INVALID_PLAN");
      if (plan) {
        const enterprise = profile.family==="enterprise";
        // create создаёт заголовки всех разделов, но их содержимое заполняют позднее.
        const emptyDraft = profile.sections.every(({id})=>Object.hasOwn(plan.sections,id) &&
          (enterprise && id==="passport" || !plan.sections[id]));
        for (const issue of diagnostics)
          if (issue.code!=="MISSING_SECTION" || !emptyDraft) reasons.add(issue.code);
        if (plan.status!=="active") reasons.add("INVALID_STATUS");
        inspectResults(plan,enterprise,reasons);
      }
    } catch { reasons.add("INVALID_PLAN"); }
    row.reasons=[...reasons];
  }
  for (const issue of issues)
    plans.push({id:null,path:issue.path,schemaVersion:null,revision:null,reasons:[issue.code]});
  const reasons = new Set<string>();
  if (issues.length) reasons.add("INCOMPLETE_CATALOG");
  if (!plans.length) reasons.add("NO_PLANS");
  for (const {dir} of storage.owners.values()) {
    const receipts = new Set(source.files(dir+"/receipts"));
    if (!receipts.size) continue;
    reasons.add("CLOSURE_RECEIPT");
    for (const plan of plans) if (plan.id && receipts.has(plan.id)) plan.reasons.push("CLOSURE_RECEIPT");
  }
  if (plans.some(p=>p.reasons.length)) reasons.add("INVALID_CATALOG");
  const digest = hash([settings,plans,definitions,[...reasons]]);
  return {plans,digest,status:fields.length || reasons.size ? "BLOCKED" as const : "READY" as const,
    ...(fields.length ? {reasons:["POLICY_CONFLICT"],fields} : {reasons:[...reasons]})};
}
