import { roots } from "../config/roots.mjs";
import { readSelector } from "../core/diagnostics.js";
import { inspectResults } from "./draft-results.js";
import { revision } from "../markdown/entities.mjs";
import type { Data } from "../schemas/registry.js";
import { catalog, type Issue } from "../storage/catalog.js";
import { live } from "../storage/source.mjs";
import { resolveDocument } from "./document.js";
import { hash, policyConflicts } from "./enroll.mjs";

export type IndependentPlan = {
  id: string | null; path: string; schemaVersion: number | null; revision: string | null; reasons: string[];
};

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
