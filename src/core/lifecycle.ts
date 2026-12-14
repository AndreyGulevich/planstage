import { fromMarkdown } from "mdast-util-from-markdown";
import { markdown, rows, empty } from "../markdown/parser.mjs";
import { isSdk, inspectPlan } from "../validation/plan.mjs";
import { rebuild } from "../markdown/derived.mjs";
import { assertFormat, type FormatOptions, type Diagnostic } from "./diagnostics.js";
import type { ParseResult, Plan } from "./model.js";
import type { Storage, planRecord } from "../storage/catalog.js";

export const destinations = { block: "blocked", resume: "active", verify: "verifying", complete: "completed", cancel: "cancelled" };
export type Action = keyof typeof destinations;
export type Options = { reason: string; revision: string; to?: string; dryRun?: boolean };
export type Project = Storage & {
  forDocument?(text:string): Project;
  profile?: { id: string; family?: string };
  policy(plan: Pick<Plan, "schemaVersion" | "strategy">): import("../schemas/registry.js").Data;
  parse?(text: string): ParseResult;
  resolveDocument?(text:string): ReturnType<typeof import("../application/document.js").resolveDocument>;
  format: FormatOptions; branch?: string; stage?: string; local?: object;
  portable?: { profile: { id: string }; policy(plan: Plan): import("../schemas/registry.js").Data; parse(text: string): ParseResult };
};
export function allowed(from: string, to: string) {
  switch (from) {
    case "active": return ["blocked", "verifying", "completed", "cancelled"].includes(to);
    case "blocked": return ["active", "cancelled"].includes(to);
    case "verifying": return ["active", "blocked", "completed", "cancelled"].includes(to);
    default: return false;
  }
}

const finalStatus = {commit:"Committed", manual:"Accepted", mr:"Merged", pr:"Merged"};
export function delivered(status: string, delivery: Plan["strategy"]["delivery"]) {
  return ["Group", "Retired", finalStatus[delivery]].includes(status);
}

export function finalIssues({ plan }: ParseResult) {
  const pending: Diagnostic[] = [], errors: Diagnostic[] = [];
  if (!plan) return { pending, errors };
  const block = markdown(plan.sections.checks ?? "").map(s => s.body).join("\n");
  const checks = rows(block) as string[][];
  const unconfirmed = plan.checks.filter(({ id }) =>
    !checks.some(row => row[0] === id && row.length >= 3 && /^(Passed|Done|Пройдено|Выполнено)$/i.test(row.at(-1)!)));
  if (!plan.checks.length) pending.push({ code: "MISSING_SECTION", entityId: "checks", message: "Нет подтверждения CHECK" });
  for (const { id } of unconfirmed)
    pending.push({ code: "INVALID_STATUS", entityId: id, message: "Нет подтверждения " + id });
  for (const stage of plan.stages)
    if (!delivered(stage.status, plan.strategy.delivery))
      errors.push({ code: "INVALID_STATUS", entityId: stage.id, message: "Не завершён " + stage.id });
  return { pending, errors };
}

export function changeStatus(project: Project, record: ReturnType<typeof planRecord>, action: Action, reason: string, date: string) {
  const { status } = record;
  // Смещения Markdown отсчитываются от первого символа после BOM.
  const bom = record.text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = record.text.slice(bom.length);
  const to = destinations[action];
  if (!allowed(status, to)) throw Error("Недопустимый переход " + status + " → " + to);
  if (!record.feature || !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(record.id ?? "")) throw Error("Сначала проверьте формат и ID");
  if (typeof reason !== "string" || empty(reason) || /[\r\n\0]/.test(reason)) throw Error("Нужно основание в одну строку");
  const portable = project.portable;
  if (project.resolveDocument && portable) {
    const {parsed} = project.resolveDocument(text);
    if (!parsed.plan || parsed.plan.schemaVersion !== 2 && parsed.diagnostics.length) throw Error("Проверьте документ");
  } else assertFormat(text, project.format, portable?.profile.id);
  const nodes = fromMarkdown(text).children;
  const header = /^(- \*\*(?:Статус|Состояние работы|Status):\*\*[ \t]*\x60?)([a-z]+)\b/;
  const fields = nodes.flatMap(n => n.type === "list" ? n.children : [])
    .map(n => n.position!.start.offset!).filter(i => header.test(text.slice(i)));
  if (fields.length !== 1 || header.exec(text.slice(fields[0]!))?.[2] !== status)
    throw Error("Проверьте поле статуса в паспорте");
  const i = fields[0]!;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const entry = date + " · " + status + " → " + to + " — " + (to === "cancelled" ? "остановка работы, " : "") + reason.trim();
  let result = text;
  if (portable) {
    if (action === "complete") {
      const result = portable.parse(text);
      const { pending, errors } = finalIssues(result);
      const issue = result.diagnostics[0] ?? pending[0] ?? errors[0];
      if (issue) throw Error(issue.message);
    }
    // История не входит в редактируемое тело последнего раздела схемы.
    const title = "PlanStage · " + (text.includes("- **Plan type:**") ? "History" : "История");
    const journal = markdown(text).at(-1)?.title === title ? "" : "## " + title + nl + nl;
    result += nl + nl + journal + entry + nl;
    if (markdown(result).at(-1)?.title !== title) throw Error("Проверьте границы разделов перед переходом");
  } else {
    const heading = (number: number) => nodes.find(n => n.type === "heading" && n.depth === 2 &&
      text.startsWith("## " + number + ". ", n.position!.start.offset!))?.position;
    const at = heading(23)?.end.offset, last = heading(24)?.end.offset;
    if (!at || !last || at >= last || i >= at) throw Error("Нужны разделы 23 и 24 плана");
    const final = to === "completed" || to === "cancelled";
    const summary = "Факт — " + entry;
    if (final) {
      const end = nodes.find(n => n.type === "heading" && n.depth === 2 &&
        n.position!.start.offset! > last)?.position!.start.offset ?? text.length;
      result = text.slice(0, end) + nl + summary + nl + nl + text.slice(end);
      if (isSdk(text) && !text.includes("<!-- plan:checks "))
        result += nl + "## Итог" + nl + nl + summary + nl;
    }
    result = result.slice(0, at) + nl + nl + entry + nl + result.slice(at);
    const info = inspectPlan({ plan: text, mode: "draft" }, project);
    if (action === "complete" && info.openChecks.length) throw Error("Открыты " + info.openChecks.join(", "));
    if (action === "verify" && !info.openChecks.length) throw Error("Укажите открытые CHECK");
  }
  result = result.slice(0, i) + result.slice(i).replace(header, "$1" + to);
  if (!portable && isSdk(text) && text.includes("<!-- plan:checks ")) {
    if (rebuild(text, false, project) !== text) throw Error("Сверьте вычисляемые блоки SDK");
    result = rebuild(result, false, project);
  }
  return bom + result;
}
