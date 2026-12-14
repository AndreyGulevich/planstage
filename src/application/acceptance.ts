import { deliverySnapshot } from "./evidence.js";
import { validate } from "./validate.mjs";
import { allowed, finalIssues } from "../core/lifecycle.js";
import type { DeliveryReport, Status } from "../core/delivery.js";
import { describe, type Source } from "../storage/catalog.js";
import { live } from "../storage/source.mjs";
import { assets } from "../markdown/directory.js";
import { marker } from "../markdown/render.js";
import { planLinkIssues } from "../validation/workspace.js";

type Inputs = Parameters<typeof deliverySnapshot>;
export interface AcceptanceReport {
  id: string;
  revision: string;
  status: Status;
  reasons: string[];
  series?: { decision:string; commits:Record<string,string[]> };
  requiredChecks: string[];
  openChecks: string[];
  checkIssues: Awaited<ReturnType<typeof deliverySnapshot>>["checkIssues"];
  inputDigest: string;
  epic?: import("./epic.js").EpicResult;
  strategy: import("../core/strategy.js").PlanStrategy;
  progress: DeliveryReport["progress"];
}

// Разбор и итоговая проверка используют те же байты, что и доказательства.
export async function acceptanceSnapshot(project: Inputs[0], config: Inputs[1], provider: Inputs[2], doc: Inputs[3],
                                         evidence: Inputs[4], current?: Inputs[5], source: Source = live(project.root),
                                         operation?: Inputs[7]) {
  project = project.forDocument?.(doc.text) ?? project;
  const { portable } = project;
  const state = doc.path.split("/").at(-2)!;
  const { validStatus, record } = describe(doc.path, doc.text, "", state);
  const reasons = new Set<string>();
  const open = new Set<string>();
  const snapshot = await deliverySnapshot(project,config,provider,doc,evidence,current,true,operation);
  // verifyEnterprise уже сверил удаления с Git и обеими выдачами GitLab.
  // Передаём дальше только номера из общего успешного снимка этой редакции.
  const verifiedRemovals = new Set<number>();
  const series = snapshot.seriesDecision && snapshot.report.status === "READY" ?
    {decision:snapshot.seriesDecision, commits:Object.fromEntries(snapshot.report.steps.map(s => [s.id,s.commits!]))} : undefined;
  const seriesStages = new Set(Object.keys(series?.commits ?? {}));
  if (!portable && snapshot.report.status === "READY") {
    for (const fact of snapshot.facts) {
      if (!fact || typeof fact !== "object" || Array.isArray(fact) || !Array.isArray(fact.deletions)) continue;
      for (const row of fact.deletions)
        if (row && typeof row === "object" && !Array.isArray(row) && typeof row.iid === "number")
          verifiedRemovals.add(row.iid);
    }
  }
  if (!validStatus || !allowed(record.status, "completed")) reasons.add("INVALID_STATUS");
  if (portable) {
    const result = portable.parse(doc.text);
    const { pending, errors } = finalIssues(result);
    for (const diagnostic of [...result.diagnostics,...errors,...pending]) {
      reasons.add(diagnostic.code);
      if (diagnostic.entityId?.startsWith("CHECK-")) open.add(diagnostic.entityId);
    }
  } else {
    const { errors, pending } = validate(project, doc, { mode:"final", preview:true },verifiedRemovals,seriesStages);
    for (const issue of [...errors, ...pending]) {
      reasons.add("FINAL_VALIDATION");
      if (issue.id?.startsWith("CHECK-")) open.add(issue.id);
    }
  }
  if (portable) {
    const materials = source.read(doc.path)?.startsWith(marker) ? assets(project.root, source, doc.path) : [];
    for (const issue of planLinkIssues(source, doc.path, doc.text, materials)) reasons.add(issue.code);
  }
  const { report, epic, inputDigest, checkIssues, strategy } = snapshot;
  const { id, revision, steps, unassigned, progress } = report;
  if (!steps.length) reasons.add("NO_STAGES");
  if (unassigned.length) reasons.add("UNASSIGNED_CHECK");
  for (const check of unassigned) open.add(check);
  const blocked = reasons.size || report.status === "BLOCKED" || epic?.status === "BLOCKED";
  if (epic && epic.status !== "READY") reasons.add("EPIC_" + epic.status);
  for (const step of steps) {
    if (step.status === "READY") continue;
    reasons.add("DELIVERY_" + step.status);
    if (snapshot.seriesDecision && step.reason) reasons.add(step.reason);
    const issues = checkIssues.filter(issue => issue.stage === step.id);
    if (snapshot.seriesDecision || !issues.length) for (const check of step.checks) open.add(check);
    for (const issue of issues) {
      open.add(issue.check);
      reasons.add(issue.code);
    }
  }
  const requiredChecks = [...new Set([...steps.flatMap(s => s.checks),...unassigned])];
  const acceptance: AcceptanceReport = { strategy, id, revision, inputDigest, progress, checkIssues,
    ...(epic && {epic}), ...(series && {series}), status:snapshot.seriesDecision && report.status === "UNKNOWN" ? "UNKNOWN" : blocked ? "BLOCKED" : epic?.status ?? report.status, reasons:[...reasons], requiredChecks, openChecks:[...open] };
  return { ...snapshot, acceptance, verifiedRemovals, seriesStages };
}
