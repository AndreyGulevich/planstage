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
  requiredChecks: string[];
  openChecks: string[];
  checkIssues: Awaited<ReturnType<typeof deliverySnapshot>>["checkIssues"];
  inputDigest: string;
  epic?: import("./epic.js").EpicResult;
  progress: DeliveryReport["progress"];
}

// Разбор и итоговая проверка используют те же байты, что и доказательства.
export async function acceptanceSnapshot(project: Inputs[0], config: Inputs[1], provider: Inputs[2], doc: Inputs[3],
                                         evidence: Inputs[4], current?: Inputs[5], source: Source = live(project.root),
                                         operation?: Inputs[7]) {
  const { portable } = project;
  const state = doc.path.split("/").at(-2)!;
  const { validStatus, record } = describe(doc.path, doc.text, "", state);
  const reasons = new Set<string>();
  const open = new Set<string>();
  if (!validStatus || !allowed(record.status, "completed")) reasons.add("INVALID_STATUS");
  if (portable) {
    const result = portable.parse(doc.text);
    const { pending, errors } = finalIssues(result, portable.delivery);
    for (const diagnostic of [...result.diagnostics,...errors,...pending]) {
      reasons.add(diagnostic.code);
      if (diagnostic.entityId?.startsWith("CHECK-")) open.add(diagnostic.entityId);
    }
  } else {
    const { errors, pending } = validate(project, doc, { mode:"final", preview:true });
    for (const issue of [...errors, ...pending]) {
      reasons.add("FINAL_VALIDATION");
      if (issue.id?.startsWith("CHECK-")) open.add(issue.id);
    }
  }
  const snapshot = await deliverySnapshot(project,config,provider,doc,evidence,current,true,operation);
  if (portable) {
    const materials = source.read(doc.path)?.startsWith(marker) ? assets(project.root, source, doc.path) : [];
    for (const issue of planLinkIssues(source, doc.path, doc.text, materials)) reasons.add(issue.code);
  }
  const { report, epic, inputDigest, checkIssues } = snapshot;
  const { id, revision, steps, unassigned, progress } = report;
  if (!steps.length) reasons.add("NO_STAGES");
  if (unassigned.length) reasons.add("UNASSIGNED_CHECK");
  for (const check of unassigned) open.add(check);
  const blocked = reasons.size || report.status === "BLOCKED" || epic?.status === "BLOCKED";
  if (epic && epic.status !== "READY") reasons.add("EPIC_" + epic.status);
  for (const step of steps) {
    if (step.status === "READY") continue;
    reasons.add("DELIVERY_" + step.status);
    const issues = checkIssues.filter(issue => issue.stage === step.id);
    if (!issues.length) for (const check of step.checks) open.add(check);
    for (const issue of issues) {
      open.add(issue.check);
      reasons.add(issue.code);
    }
  }
  const requiredChecks = [...new Set([...steps.flatMap(s => s.checks),...unassigned])];
  const acceptance: AcceptanceReport = { id, revision, inputDigest, progress, checkIssues,
    ...(epic && {epic}), status:blocked ? "BLOCKED" : epic?.status ?? report.status, reasons:[...reasons], requiredChecks, openChecks:[...open] };
  return { ...snapshot, acceptance };
}
