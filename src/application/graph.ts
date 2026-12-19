import type { Project } from "../core/lifecycle.js";
import { parsePlan, type Entity, type Span, type Stage } from "../core/model.js";
import { parseDocument } from "../markdown/parser.mjs";
import { legacyProfile } from "../markdown/sections.mjs";
import { describe } from "../storage/catalog.js";
import { ids, inspectPlan } from "../validation/plan.mjs";
import { validDate } from "../validation/workspace.js";
import { deliverySnapshot as delivery } from "./evidence.js";
import { deliveryPolicy } from "../core/strategy.js";
import { decision, evaluateEligibility } from "../core/eligibility.js";
import { snapshotDigest, type JsonValue } from "../core/delivery.js";
import { startPolicy } from "../config/resolve.js";
import { readiness } from "./readiness.mjs";
import { dependencies, progress } from "./progress.js";
import { availability } from "./views.mjs";

type Input = Parameters<typeof delivery>;
export type PlanGraph = Awaited<ReturnType<typeof graph>>;

export function cards(text: string, portable = false) {
  const targets = new Map<string, Span>();
  const { sections } = parseDocument(text);
  let role: string | undefined;
  for (const [i, { start, depth }] of sections.entries()) {
    const newline = text.indexOf("\n", start);
    const line = text.slice(start, newline < 0 ? text.length : newline).trimEnd();
    if (depth <= 2) {
      if (portable) role = /\{#(checks|requirements|quality)\}$/.exec(line)?.[1];
      else if (/^##\s+18\./.test(line)) role = "stages";
      else if (/^##\s+15\./.test(line)) role = "checks";
      else role = undefined;
      continue;
    }
    const id = /^#{3,4}\s+(?:[\d.]+\s+)?(ST-\d+(?:\.\d+)?|CHECK-\d+|N?FR-\d+)(?=\s|$)/.exec(line)?.[1];
    if (!id || !role) continue;
    if (role === "stages" && !id.startsWith("ST-")) continue;
    if (role === "checks" && !id.startsWith("CHECK-")) continue;
    if (role === "requirements" && !id.startsWith("FR-")) continue;
    if (role === "quality" && !id.startsWith("NFR-")) continue;
    let j = i + 1;
    while (sections[j] && sections[j]!.depth > depth) j++;
    if (targets.has(id)) throw Error("Повтор карточки");
    targets.set(id, { start, end: sections[j]?.start ?? text.length });
  }
  return ({ id, start, end }: Entity) => targets.get(id) ?? { start, end };
}

export function review(doc: Input[3], status: string) {
  const { fields } = describe(doc.path, doc.text, "", status);
  return reviewDate(fields,status);
}

export function reviewDate(fields: Map<string,string>, status:string) {
  const date = fields.get("Следующий пересмотр")?.replace(/\.$/, "");
  if (!date || !validDate(date)) return null;
  const overdue = !["completed", "cancelled"].includes(status) && date < new Date().toISOString().slice(0, 10);
  return { date, overdue };
}

export function graphModel(project: Project, doc: Input[3]) {
  project = project.forDocument?.(doc.text) ?? project;
  const { text } = doc;
  const { plan, diagnostics } = project.parse?.(text) ?? project.portable?.parse(text) ?? parsePlan(text, project.format, legacyProfile);
  if (!plan || plan.id !== doc.id || diagnostics.length || !plan.stages.length)
    throw Error("Проверьте структуру плана и зависимости этапов");
  const { id, status, stages } = plan;
  const info = project.portable ? undefined : inspectPlan({ plan: text, mode: "draft" }, project);
  // Доступность и поставка используют разбор Enterprise. Не смешиваем разные наборы этапов.
  if (info && (info.errors.length || info.planId !== id || info.status !== status ||
      info.steps.size !== stages.length || stages.some(s => {
        const step = info.steps.get(s.id);
        return step?.status !== s.status || step.deps.join(",") !== s.dependencies.join(",");
      }))) throw Error("Проверьте паспорт и таблицу этапов плана");
  return { plan, info };
}

export async function decisionsFor(project: Project, config: Input[1], provider: Input[2], doc: Input[3],
                                   options?: Input[4], only?: string) {
  project = project.forDocument?.(doc.text) ?? project;
  const { plan, info } = graphModel(project, doc);
  const { report, inputDigest, guard } = await delivery(project, config, provider, doc, options).catch(() => {
    throw Error("Проверьте доказательства и перечитайте редакцию плана");
  });
  config = project.policy(plan);
  const verifiedMerges=new Set<string>();
  if (info && plan.strategy.epic && provider && "mergeCompletesStage" in provider && provider.mergeCompletesStage===true) {
    for (const step of report.steps) {
      if (step.status!=="READY" || step.stageStatus!=="Merged") continue;
      const stage=plan.stages.find(s=>s.id===step.id);
      if (stage && stage.status!=="Merged") {
        verifiedMerges.add(step.id);
        stage.status="Merged";
        info.steps.get(step.id).status="Merged";
      }
    }
  }
  const results = evaluateEligibility(plan,doc.revision,report);
  const policy = startPolicy(config, !!project.portable);
  const verified = new Map<string,ReturnType<typeof finish>>();
  function finish(stage: string, facts: unknown) {
    const result = results.get(stage)!;
    result.status = decision(result.reasons);
    const data: JsonValue = JSON.parse(JSON.stringify({id:plan.id,inputDigest,result,facts}));
    return {id:plan.id,...result,strategy:plan.strategy,deliveryPolicy:deliveryPolicy(plan.strategy),eligibilityDigest:snapshotDigest(data)};
  }
  for (const [stage, result] of results) {
    if (only && stage !== only) continue;
    let facts;
    if (policy) result.reasons.push({code:policy,status:"UNKNOWN",path:[stage]});
    if (info && result.action !== "closed") {
      const response =
        await readiness(project,doc,{stage,evidence:options},provider);
      facts = response;
      if (response.readiness !== "READY")
        result.reasons.push({code:"READINESS",status:response.readiness==="BLOCKED"?"BLOCKED":"UNKNOWN",path:[stage]});
    }
    verified.set(stage, finish(stage,facts));
  }
  if (info) guard();
  return {plan,info,report,verified,guard,verifiedMerges};
}

export async function graph(project: Project, config: Input[1], provider: Input[2], doc: Input[3], options?: Input[4]) {
  const { text, revision } = doc;
  const { plan, info, report, verified, verifiedMerges } = await decisionsFor(project,config,provider,doc,options);
  const { id, status, stages, decisions } = plan;
  const card = cards(text);
  const result = progress(report);
  const groups = new Set(stages.filter(s => s.status === "Group").map(s => s.id));
  const active = stages.filter(s => s.status !== "Retired");
  function entry(s: Stage) {
    const parent = s.id.split(".")[0]!;
    return { id: s.id, status: s.status, parent: parent !== s.id && groups.has(parent) ? parent : null, card: card(s) };
  }
  const nodes = active.map(s => {
    const proof = result.stage(s);
    const blocked: string[] = info ? availability(info, info.steps.get(s.id), project, verifiedMerges).blocked : [
      ...proof.unverifiedDependencies,
      ...(status === "active" ? [] : [status]),
      ...(["Blocked", "Group", "Merged", "Committed", "Accepted"].includes(s.status) ? [s.status] : []),
    ];
    return { ...entry(s), ...proof, blocked, eligibility: verified.get(s.id)! };
  });
  const checks = plan.checks.map(c => ({ id: c.id, card: card(c), ...result.check(c.id) }));
  const unverifiedChecks = checks.filter(c => !c.verified).map(c => c.id);
  const openChecks: string[] = info ? [...new Set<string>(info.openChecks.filter(c => c !== undefined))] : unverifiedChecks;
  return {
    id, status, revision, strategy:plan.strategy,deliveryPolicy:deliveryPolicy(plan.strategy), review: review(doc, status), nodes, edges: dependencies(active),
    checks, openChecks, unverifiedChecks, progress: report.progress, delivery: report.status,
    history: {
      retired: stages.filter(s => s.status === "Retired").map(entry),
      decisions: decisions.map(({ date, start, end, decision, condition }) => ({
        date, card: { start, end }, requirements: [...new Set<string>(ids(decision + " " + condition, "N?FR"))],
      })),
    },
  };
}
