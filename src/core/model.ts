import { fromMarkdown } from "mdast-util-from-markdown";
import { passport, planHeading, rows } from "../markdown/parser.mjs";
import { readHeader, diagnostic, PlanFormatError, type Diagnostic, type FormatOptions } from "./diagnostics.js";

import type { PlanStrategy } from "./strategy.js";
import type { Profile } from "../schemas/registry.js";
import { readSections } from "../schemas/document.js";

const states = ["active", "blocked", "verifying", "completed", "cancelled"] as const;
const statuses = [
  "Pending",
  "Group",
  "In progress",
  "InProgress",
  "Review",
  "Blocked",
  "Merged",
  "Committed",
  "Accepted",
  "Retired",
] as const;

/** Полуинтервал UTF-16 в исходной строке, включая исходные переводы строк. */
export interface Span {
  start: number;
  end: number;
}
export interface Entity extends Span {
  id: string;
  title: string;
}
export interface Stage extends Entity {
  dependencies: string[];
  status: (typeof statuses)[number];
}
export interface Link {
  impact: string | null;
  scenario: string | null;
  requirement: string;
  screen: string | null;
  stage: string;
  check: string;
}
export interface Decision extends Span {
  date: string;
  decision: string;
  condition: string;
}
interface PlanModel {
  source: string;
  id: string;
  schema: string;
  sections: Record<string, string>;
  strategy: PlanStrategy;
  title: string;
  status: (typeof states)[number];
  priority: string;
  impacts: Entity[];
  scenarios: Entity[];
  requirements: Entity[];
  screens: Entity[];
  risks: Entity[];
  checks: Entity[];
  stages: Stage[];
  links: Link[];
  decisions: Decision[];
}
export type Plan = PlanModel & Omit<Extract<ReturnType<typeof readHeader>, {schemaVersion: 2}>, "offset"> |
  PlanModel & Omit<Extract<ReturnType<typeof readHeader>, {schemaVersion: 3 | 4}>, "offset">;

export interface ParseResult {
  plan: Plan | null;
  diagnostics: Diagnostic[];
}

function validate(plan: Plan, diagnostics: Diagnostic[]) {
  const leaves = plan.stages.filter((stage) => stage.status !== "Group" && stage.status !== "Retired");
  const targets = new Set(leaves.map((stage) => stage.id));
  const groups = [plan.impacts, plan.scenarios, plan.requirements, plan.screens, leaves, plan.checks];
  const registries = groups.map((group) => new Set(group.map((item) => item.id)));
  for (const { impact, scenario, requirement, screen, stage, check } of plan.links) {
    [impact, scenario, requirement, screen, stage, check].forEach((id, i) => {
      if (id !== null && !registries[i]?.has(id)) diagnostics.push(diagnostic("UNKNOWN_REFERENCE", id));
    });
  }

  // Удаляем вершины без зависимостей без рекурсии по пользовательскому графу.
  const pending = new Map(plan.stages.map((stage) => [stage.id, new Set<string>()]));
  const dependents = new Map<string, string[]>();
  const order = new Map(plan.stages.map((stage, index) => [stage.id, index]));
  for (const { id, dependencies, status } of plan.stages) {
    if (status === "Retired") continue;
    const deps = pending.get(id)!;
    for (const dep of dependencies) {
      if (!targets.has(dep) || deps.has(dep) || (plan.schemaVersion !== 2 &&
          plan.composition.execution.mode === "sequential" && order.get(dep)! >= order.get(id)!)) {
        diagnostics.push(diagnostic("UNKNOWN_DEPENDENCY", id));
        continue;
      }
      deps.add(dep);
      if (!dependents.has(dep)) dependents.set(dep, []);
      dependents.get(dep)!.push(id);
    }
  }
  const queue = [...pending.keys()].filter((id) => !pending.get(id)!.size);
  for (const id of queue) {
    pending.delete(id);
    for (const next of dependents.get(id) ?? []) {
      const deps = pending.get(next)!;
      deps.delete(id);
      if (!deps.size) queue.push(next);
    }
  }
  if (pending.size) diagnostics.push(diagnostic("DEPENDENCY_CYCLE"));
}

export function parsePlan(source: string, config: FormatOptions = {}, profile?: Profile, limit = 400): ParseResult {
  const enterprise = profile?.family === "enterprise" || profile?.id === "enterprise" || !profile;
  let header: ReturnType<typeof readHeader>;
  try {
    header = readHeader(source, profile?.family ? {...config,family:profile.family} : config, profile?.id);
  } catch (error) {
    if (!(error instanceof PlanFormatError)) throw error;
    return { plan: null, diagnostics: [diagnostic(error.code)] };
  }
  const { offset, ...format } = header;
  const body = source.slice(offset);
  const diagnostics: Diagnostic[] = [];
  const stages: Stage[] = [],
    links: Link[] = [],
    decisions: Decision[] = [];
  const registries = new Map<number, Entity[]>();
  const prefixes: Record<number, RegExp> = {
    4: /^R-\d+$/,
    5: /^IM-\d+$/,
    6: /^US-\d+$/,
    7: /^UI-\d+$/,
    8: /^FR-\d+$/,
    9: /^NFR-\d+$/,
    15: /^CHECK-\d+$/,
    17: /^ST-\d+(?:\.\d+)?$/,
  };
  const ids = new Set<string>();
  const cards = new Map<string, { entity: Entity; section: number }>();
  let section = 0,
    metadata = "";
  function add(entity: Entity, number: number) {
    if (ids.has(entity.id)) {
      diagnostics.push(diagnostic("DUPLICATE_ID", entity.id));
      return false;
    }
    ids.add(entity.id);
    if (!registries.has(number)) registries.set(number, []);
    registries.get(number)!.push(entity);
    return true;
  }

  const tree = fromMarkdown(body);
  const sections = profile ? readSections(body, profile, diagnostics, tree) : {};
  const roles: Record<string, number> = { risks: 4, impacts: 5, scenarios: 6, screens: 7, requirements: 8, quality: 9, checks: 15, stages: 17, traceability: 19, decisions: 22 };
  for (const node of tree.children) {
    const begin = offset + node.position!.start.offset!;
    const end = offset + node.position!.end.offset!;
    const block = source.slice(begin, end);
    if (node.type === "heading") {
      if (node.depth === 2) {
        const key = /\{#([^}]+)\}\s*$/.exec(block)?.[1];
        section = profile && !enterprise ? roles[key ?? ""] ?? -1 : Number(/^##\s+(\d+)\./.exec(block)?.[1]);
      }
      const match = /^#{3,4}\s+(?:[\d.]+\s+)?([A-Z]+-\d+)\s+—\s+(.+)/.exec(block);
      if (match && prefixes[section]?.test(match[1]!)) {
        const id = match[1]!;
        if (cards.has(id)) diagnostics.push(diagnostic("DUPLICATE_ID", id));
        cards.set(id, { section, entity: { id, title: match[2]!, start: begin, end } });
      }
    }
    if (node.type === "list" && section >= 0 && section <= 1) metadata += block + "\n";
    if (node.type !== "paragraph") continue;
    if (section === 19 && !enterprise) {
      for (const [, requirement, stage, check] of block.matchAll(/^(?:[ \t]*)(N?FR-\d+)[ \t]*(?:→|->)[ \t]*(ST-\d+(?:\.\d+)?)[ \t]*(?:→|->)[ \t]*(CHECK-\d+)[ \t]*$/gm))
        links.push({ impact: null, scenario: null, screen: null, requirement: requirement!, stage: stage!, check: check! });
    }
    // Ранние планы записывали риски и решения абзацами, иногда по несколько в одном блоке.
    if (section === 4 || section === 22) {
      const entry =
        section === 4 ? /^[ \t]*(R-\d+)[ \t]+—[ \t]+/gm : /^[ \t]*(\d\d\.\d\d\.\d{4}|\d{4}-\d\d-\d\d)\.?[ \t]+/gm;
      const entries = [...block.matchAll(entry)];
      for (const [i, match] of entries.entries()) {
        const label = match[1]!;
        const text = block.slice(match.index, entries[i + 1]?.index).trimEnd();
        const span = { start: begin + match.index, end: begin + match.index + text.length };
        const title = text.slice(match[0].length);
        if (section === 4) add({ ...span, id: label, title }, section);
        else decisions.push({ ...span, date: label, decision: title, condition: "" });
      }
    }
    for (const match of block.matchAll(/^[ \t]*(\|[^\r\n]+)/gm)) {
      const cells = rows(match[0])[0];
      if (!cells) continue;
      const [id = "", title = "", third = "", fourth = "", fifth = "", sixth = ""] = cells;
      const rowEnd = begin + match.index + match[0].length;
      const span = { start: rowEnd - match[1]!.length, end: rowEnd };
      if (section === 19 && id.startsWith("IM-")) {
        links.push({
          impact: id,
          scenario: title,
          requirement: third,
          screen: fourth,
          stage: fifth,
          check: sixth,
        });
      }
      if (section === 22 && /^\d{4}-\d\d-\d\d$/.test(id))
        decisions.push({ ...span, date: id, decision: title, condition: third });
      if (!prefixes[section]?.test(id)) continue;
      const entity = { ...span, id, title };
      if (section !== 17) add(entity, section);
      else if (cells.length !== 5) {
        const status = statuses.find((value) => value === cells[7]);
        if (!status || (status === "Accepted" && enterprise)) diagnostics.push(diagnostic("INVALID_STATUS", id));
        else {
          const cost = Number(fourth) + Number(fifth);
          if (!enterprise && status !== "Group" && status !== "Retired" &&
            (![fourth, fifth, sixth].every(n => /^\d+$/.test(n)) || cost !== Number(sixth) || cost > limit))
            diagnostics.push(diagnostic("LIMIT_EXCEEDED", id));
          const dependencies = /^(нет|none)$/i.test(third) ? [] : third.split(/,\s*/);
          if (add(entity, section)) stages.push({ ...entity, status, dependencies });
        }
      }
    }
  }
  for (const { entity, section } of cards.values()) {
    if (!ids.has(entity.id)) add(entity, section);
  }
  const fields: Map<string, string> = passport(metadata);
  const value = fields.get("ID") ?? "";
  const id = /^PLAN-\d{8}-[A-Z0-9-]+$/.test(value) ? value : undefined;
  const title = planHeading(body);
  const state = (fields.get("Статус") ?? fields.get("Состояние работы"))?.split(/\s+/)[0];
  const status = states.find((value) => value === state);
  const matchingType = format.schemaVersion === 2 || fields.get("Вид плана") === format.type;
  if (!id || !title || !matchingType) diagnostics.push(diagnostic("INVALID_METADATA"));
  if (!status) diagnostics.push(diagnostic("INVALID_STATUS", id));
  if (!id || !title || !status || !matchingType) return { plan: null, diagnostics };
  const items = (number: number) => registries.get(number) ?? [];
  const plan: Plan = {
    id,
    title,
    source,
    status,
    schema: profile?.id ?? "enterprise", sections,
    ...format,
    priority: fields.get("Приоритет") ?? "",
    risks: items(4),
    impacts: items(5),
    scenarios: items(6),
    screens: items(7),
    requirements: [...items(8), ...items(9)],
    checks: items(15),
    stages,
    links,
    decisions,
  };
  if (!plan.screens.length) {
    for (const link of links) if (link.screen && /(?:нет|без|раздел 7)/i.test(link.screen)) link.screen = null;
  }
  if (profile && !enterprise) {
    if (profile.sections.some(s => s.id === "traceability" && s.required) && sections.traceability && !links.length)
      diagnostics.push(diagnostic("UNKNOWN_REFERENCE", "traceability"));
    for (const key of ["stages", "checks"] as const)
      if (!plan[key].length && !diagnostics.some(d => d.entityId === key)) diagnostics.push(diagnostic("MISSING_SECTION", key));
  }
  if (plan.schemaVersion !== 2) {
    const stageIds = new Set(plan.stages.map(stage => stage.id));
    const actors = plan.composition.actors;
    if ("count" in actors && actors.assignment === "planned") {
      const expected = new Set(plan.stages.filter(s => !["Retired","Group"].includes(s.status)).map(s=>s.id));
      for (const stage of new Set([...expected,...Object.keys(actors.owners ?? {})]))
        if (!expected.has(stage) || !actors.owners?.[stage]) diagnostics.push(diagnostic("INVALID_METADATA",stage));
    }
    for (const stage of Object.keys(plan.stageFiles))
      if (!stageIds.has(stage)) diagnostics.push(diagnostic("INVALID_METADATA", stage));
  }
  validate(plan, diagnostics);
  return { plan, diagnostics };
}
