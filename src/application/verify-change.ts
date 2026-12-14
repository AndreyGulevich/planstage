import { delivered } from "../core/lifecycle.js";
import type { DeliveryOptions } from "../core/delivery.js";
import type { Plan } from "../core/model.js";
import { grepMatches, requireRoot, resolveCommit } from "../git/snapshot.mjs";
import { assets } from "../markdown/directory.js";
import { marker } from "../markdown/render.js";
import { live } from "../storage/source.mjs";
import { planLinkIssues } from "../validation/workspace.js";
import { readProof, verifiedRemovalIds, type deliverySnapshot } from "./evidence.js";
import type { resolveDocument } from "./document.js";

type Doc = Parameters<typeof deliverySnapshot>[3];
type Diagnostic = { entityId?: string; id?: string; message: string };
type Repository = {
  root: string;
  locate(key: string): Doc;
  resolve(text: string): ReturnType<typeof resolveDocument>;
  delivery(doc: Doc, input: DeliveryOptions | string): ReturnType<typeof deliverySnapshot>;
  validate(doc: Doc, removals?: Set<number>): {
    errors: Diagnostic[]; pending: Diagnostic[]; warnings: Diagnostic[];
  };
};
type Issue = { severity: "CRITICAL" | "WARNING" | "SUGGESTION"; id?: string; message: string };
type Reference = { id: string; path: string; line: number };
export type VerificationReport = Awaited<ReturnType<typeof verifyChange>>;

// Поиск в конкретном коммите не читает пути из плана и не включает местные правки.
async function findReferences(root: string, head: string, plan: Plan) {
  const ids = new Set([...plan.requirements, ...plan.checks, ...plan.scenarios, ...plan.stages].map(e => e.id));
  const references: Reference[] = [];
  let truncated = false;
  if (ids.size) await grepMatches(root, head, [
    "-w", "-E", "(N?FR|ST|US|CHECK)-[0-9]+(\\.[0-9]+)?",
  ], (path, line, id) => {
    if (!ids.has(id)) return true;
    if (references.length === 200) {
      truncated = true;
      return false;
    }
    references.push({ id, path, line });
    return true;
  });
  return { references, truncated };
}

export async function verifyChange(api: Repository, key: string, evidence?: DeliveryOptions | string) {
  const { root } = api;
  requireRoot(root, true);
  const head: string = resolveCommit(root, "HEAD");
  const doc = api.locate(key);
  const { profile, parsed: { plan, diagnostics } } = api.resolve(doc.text);
  if (!plan || plan.id !== doc.id) throw Error(diagnostics[0]?.message ?? "Проверьте ID плана");
  const { id, schema, schemaVersion, strategy, links } = plan;
  const revision: string = doc.revision, path: string = doc.path;
  const issues: Issue[] = [];
  const hints = await findReferences(root, head, plan);
  let snapshot: Awaited<ReturnType<typeof deliverySnapshot>> | undefined;
  if (evidence !== undefined) {
    if (diagnostics.length && (profile.family !== "enterprise" || schemaVersion !== 2)) {
      // Ошибки пути и формата доказательств остаются ошибками вызова.
      readProof(root, evidence);
      issues.push({severity:"WARNING", id:"delivery", message:"Поставка не проверена из-за ошибок формата плана"});
    } else {
      snapshot = await api.delivery(doc, evidence);
    }
  }
  const proof = snapshot?.report;
  // Проверяем локальные материалы после ожидания Git и ответа провайдера.
  const final = api.validate(doc, snapshot && profile.family === "enterprise" ? verifiedRemovalIds(snapshot) : undefined);
  function add(severity: Issue["severity"], item: Diagnostic) {
    const entity = item.entityId ?? item.id;
    issues.push({ severity, ...(entity && {id: entity}), message: item.message });
  }
  for (const item of [...final.errors, ...final.pending]) add("CRITICAL", item);
  for (const item of final.warnings) add("WARNING", item);
  if (profile.family !== "enterprise") {
    const source = live(root);
    const materials = source.read(path)?.startsWith(marker) ? assets(root, source, path) : [];
    for (const issue of planLinkIssues(source, path, doc.text, materials))
      issues.push({severity:"CRITICAL", message:[issue.fix, issue.path, issue.detail].filter(Boolean).join(" · ")});
  }
  const stages = plan.stages.filter(s => !["Group", "Retired"].includes(s.status)).map(s => ({
    id: s.id, status: s.status, completed: delivered(s.status, strategy.delivery),
    files: plan.schemaVersion === 2 ? [] : plan.stageFiles[s.id] ?? [],
  }));
  if (!stages.length) issues.push({severity:"CRITICAL", message:"Нет исполняемых этапов"});
  const completeness = {completed: stages.filter(s => s.completed).length, total: stages.length};
  const has = (key: string) => profile.sections.some(s => s.id === key);
  if (has("traceability")) {
    const mapped = new Set(links.map(link => link.requirement));
    for (const rule of plan.requirements) if (!mapped.has(rule.id))
      issues.push({severity:"WARNING", id:rule.id, message:"Свяжите требование с этапом и проверкой"});
  }

  if (proof) {
    for (const step of proof.steps) if (step.status !== "READY")
      issues.push({severity:step.status === "UNKNOWN" ? "WARNING" : "CRITICAL", id:step.id,
        message:step.reason ?? "Проверьте подтверждения этапа"});
    for (const check of proof.unassigned)
      issues.push({severity:"CRITICAL", id:check, message:"Проверка не привязана к этапу"});
  }
  snapshot?.guard();
  const current = api.locate(id);
  if (current.revision !== revision || current.path !== path ||
      (proof && proof.revision !== revision) || resolveCommit(root,"HEAD") !== head)
    throw Error("Изменился план или HEAD, повторите проверку");

  const status = issues.some(i => i.severity === "CRITICAL") || proof?.status === "BLOCKED"
    ? "BLOCKED" : proof?.status === "UNKNOWN" ? "UNKNOWN" : "PASS";
  return {
    id, revision, path, head, schema, schemaVersion, strategy, status, advisory: true,
    completeness, stages, links, requirements: plan.requirements.map(r => r.id),
    scenarios: plan.scenarios.map(s => s.id), checks: plan.checks.map(c => c.id),
    delivery: proof?.status ?? "NOT_VERIFIED",
    correctness: "NOT_VERIFIED",
    coherence: has("architecture") || has("design") || has("decisions") ? "NOT_VERIFIED" : "NOT_APPLICABLE",
    issues, ...hints,
  } as const;
}
