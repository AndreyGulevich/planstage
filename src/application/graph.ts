import type { Project } from "../core/lifecycle.js";
import { parsePlan, type Entity, type Span, type Stage } from "../core/model.js";
import { parseDocument } from "../markdown/parser.mjs";
import { legacyProfile } from "../markdown/sections.mjs";
import { describe } from "../storage/catalog.js";
import { ids, inspectPlan } from "../validation/plan.mjs";
import { validDate } from "../validation/workspace.js";
import { delivery } from "./evidence.js";
import { dependencies, progress } from "./progress.js";
import { availability } from "./views.mjs";

type Input = Parameters<typeof delivery>;
export type PlanGraph = Awaited<ReturnType<typeof graph>>;

function cards(text: string) {
  const targets = new Map<string, Span>();
  const { sections } = parseDocument(text);
  let section = 0;
  for (const [i, { start, depth }] of sections.entries()) {
    const newline = text.indexOf("\n", start);
    const line = text.slice(start, newline < 0 ? text.length : newline);
    if (depth <= 2) section = Number(/^##\s+(\d+)\./.exec(line)?.[1]);
    const id = /^#{3,4}\s+(?:[\d.]+\s+)?(ST-\d+(?:\.\d+)?|CHECK-\d+)(?=\s|$)/.exec(line)?.[1];
    if (!id || section !== (id.startsWith("ST") ? 18 : 15)) continue;
    let j = i + 1;
    while (sections[j] && sections[j]!.depth > depth) j++;
    if (targets.has(id)) throw Error("Повтор карточки");
    targets.set(id, { start, end: sections[j]?.start ?? text.length });
  }
  return ({ id, start, end }: Entity) => targets.get(id) ?? { start, end };
}

export function review(doc: Input[3], status: string) {
  const { fields } = describe(doc.path, doc.text, "", status);
  const date = fields.get("Следующий пересмотр")?.replace(/\.$/, "");
  if (!date || !validDate(date)) return null;
  const overdue = !["completed", "cancelled"].includes(status) && date < new Date().toISOString().slice(0, 10);
  return { date, overdue };
}

export function graphModel(project: Project, doc: Input[3]) {
  const { text } = doc;
  const { plan, diagnostics } = project.portable?.parse(text) ?? parsePlan(text, project.format, legacyProfile);
  if (!plan || plan.id !== doc.id || diagnostics.length || !plan.stages.length)
    throw Error("Проверьте структуру плана и зависимости этапов");
  const { id, status, stages } = plan;
  const info = project.portable ? undefined : inspectPlan({ plan: text, mode: "draft" }, project);
  // Доступность и поставка используют разбор Vinteo. Не смешиваем разные наборы этапов.
  if (info && (info.errors.length || info.planId !== id || info.status !== status ||
      info.steps.size !== stages.length || stages.some(s => {
        const step = info.steps.get(s.id);
        return step?.status !== s.status || step.deps.join(",") !== s.dependencies.join(",");
      }))) throw Error("Проверьте паспорт и таблицу этапов плана");
  return { plan, info };
}

export async function graph(project: Project, config: Input[1], provider: Input[2], doc: Input[3], options?: Input[4]) {
  const { text, revision } = doc;
  const { plan, info } = graphModel(project, doc);
  const { id, status, stages, decisions } = plan;
  const card = cards(text);
  const report = await delivery(project, config, provider, doc, options).catch(() => {
    throw Error("Проверьте доказательства и перечитайте редакцию плана");
  });
  const result = progress(report);
  const groups = new Set(stages.filter(s => s.status === "Group").map(s => s.id));
  const active = stages.filter(s => s.status !== "Retired");
  function entry(s: Stage) {
    const parent = s.id.split(".")[0]!;
    return { id: s.id, status: s.status, parent: parent !== s.id && groups.has(parent) ? parent : null, card: card(s) };
  }
  const nodes = active.map(s => {
    const proof = result.stage(s);
    const blocked: string[] = info ? availability(info, info.steps.get(s.id), project).blocked : [
      ...proof.unverifiedDependencies,
      ...(status === "active" ? [] : [status]),
      ...(["Blocked", "Group", "Merged", "Committed", "Accepted"].includes(s.status) ? [s.status] : []),
    ];
    return { ...entry(s), ...proof, blocked };
  });
  const checks = plan.checks.map(c => ({ id: c.id, card: card(c), ...result.check(c.id) }));
  const unverifiedChecks = checks.filter(c => !c.verified).map(c => c.id);
  const openChecks: string[] = info ? [...new Set<string>(info.openChecks.filter(c => c !== undefined))] : unverifiedChecks;
  return {
    id, status, revision, review: review(doc, status), nodes, edges: dependencies(active),
    checks, openChecks, unverifiedChecks, progress: report.progress, delivery: report.status,
    history: {
      retired: stages.filter(s => s.status === "Retired").map(entry),
      decisions: decisions.map(({ date, start, end, decision, condition }) => ({
        date, card: { start, end }, requirements: [...new Set<string>(ids(decision + " " + condition, "N?FR"))],
      })),
    },
  };
}
