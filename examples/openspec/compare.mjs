import { readFileSync } from "node:fs";
import { fromMarkdown } from "mdast-util-from-markdown";
import { createPlanStage, revision } from "planstage";

const version = "1.2.0";
const schema = "spec-driven";
const clean = s => s.trim().replace(/\s+/gu, " ");
const text = node => node.value ?? node.children?.map(text).join(node.type === "list" ? " " : "") ?? "";
function nodes(s) {
  if (typeof s !== "string") throw Error();
  return fromMarkdown(s).children;
}
const prose = s => nodes(s).filter(n => ["paragraph", "list"].includes(n.type)).map(text).join(" ");

// Разделы верхнего уровня. Блоки кода не становятся заголовками или задачами.
function sections(markdown, depth) {
  const headers = nodes(markdown).filter(n => n.type === "heading" && n.depth <= depth);
  return headers.flatMap((h, i) => h.depth !== depth ? [] : [{
    title: clean(text(h)),
    body: markdown.slice(h.position.end.offset, headers[i + 1]?.position.start.offset).trim(),
  }]);
}
function tasks(markdown) {
  const result = [], seen = new Set();
  for (const list of nodes(markdown).filter(n => n.type === "list")) {
    for (const item of list.children) {
      const match = /^\[([ xX])\]\s+(\d+(?:\.\d+)+)\s+(.+)$/.exec(clean(text(item)));
      if (!match || seen.has(match[2]) || item.children.length !== 1) throw Error();
      seen.add(match[2]);
      result.push({ number: match[2], done: match[1] !== " ", title: match[3] });
    }
  }
  if (!result.length) throw Error();
  return result;
}

function deltas(specs) {
  if (!specs || typeof specs !== "object" || Array.isArray(specs)) throw Error();
  const result = [];
  for (const [capability, markdown] of Object.entries(specs)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(capability)) throw Error();
    const groups = sections(markdown, 2);
    if (!groups.length) throw Error();
    for (const { title, body } of groups) {
      const operation = /^(ADDED|MODIFIED|REMOVED|RENAMED) Requirements$/.exec(title)?.[1];
      if (!operation || !body) throw Error();
      if (operation === "RENAMED") {
        const items = nodes(body).flatMap(n => n.type === "list" ? n.children.map(text) : []);
        if (!items.length || items.length % 2) throw Error();
        for (let i = 0; i < items.length; i += 2) {
          const from = /^FROM:\s*(?:### Requirement:\s*)?(.+)$/.exec(items[i])?.[1];
          const to = /^TO:\s*(?:### Requirement:\s*)?(.+)$/.exec(items[i + 1])?.[1];
          if (!from || !to) throw Error();
          result.push({ capability, operation, title: from, to });
        }
        continue;
      }
      const requirements = sections(body, 3);
      if (!requirements.length) throw Error();
      for (const rule of requirements) {
        const title = /^Requirement: (.+)$/.exec(rule.title)?.[1];
        const scenarios = sections(rule.body, 4).filter(s => /^Scenario: .+/.test(s.title));
        if (!title || !rule.body) throw Error();
        const description = prose(rule.body);
        if (operation === "REMOVED") {
          if (!/\bReason\b/.test(description) || !/\bMigration\b/.test(description)) throw Error();
        } else if (!/\b(SHALL|MUST)\b/.test(description) || !scenarios.length ||
            scenarios.some(s => !/\bWHEN\b[\s\S]+\bTHEN\b/.test(prose(s.body)))) throw Error();
        result.push({ capability, operation, title, scenarios: scenarios.length });
      }
    }
  }
  if (!result.length) throw Error();
  return result;
}

function compare(plan, change) {
  if (change.version !== version || change.schema !== schema ||
      Object.keys(change).some(k => !["version", "schema", "proposal", "design", "tasks", "specs"].includes(k)))
    throw Error();
  const losses = [];
  const loss = (kind, ref) => losses.push({ kind, ref });
  function document(input, mapping) {
    const parts = sections(input, 2);
    if (!parts.some(p => Object.hasOwn(mapping, p.title) && p.body)) throw Error();
    const matches = parts.map(({ title, body }) => {
      const section = Object.hasOwn(mapping, title) ? mapping[title] : null;
      const target = section && plan.sections[section];
      if (!target || clean(body) !== clean(target)) loss("manualReview", title);
      return { title, section, identical: Boolean(target && clean(body) === clean(target)) };
    });
    return { sections: matches.map(m => m.section).filter(Boolean), matches };
  }
  const proposal = document(change.proposal, { Why: "goal", "What Changes": "scope" });
  const design = document(change.design, { Context: "architecture", Decisions: "decisions", "Risks / Trade-offs": "risks" });
  const work = tasks(change.tasks), rules = deltas(change.specs);
  function match(item, group, targets) {
    const hits = targets.filter(t => clean(t.title) === item.title);
    if (hits.length > 1 || group.filter(x => x.title === item.title).length > 1) {
      loss("ambiguous", item.title);
      return null;
    }
    if (!hits.length) loss("unmatched", item.title);
    return hits[0]?.id ?? null;
  }
  for (const task of work) {
    task.stage = match(task, work, plan.stages.filter(s => !["Group", "Retired"].includes(s.status)));
    if (task.done) loss("taskStatus", task.number);
  }
  for (const rule of rules) {
    rule.requirement = null;
    if (rule.operation === "RENAMED") loss("rename", rule.title);
    else if (rule.operation === "REMOVED") loss("removal", rule.title);
    else {
      rule.requirement = match(rule, rules, plan.requirements);
      loss("scenarioSemantics", rule.title);
    }
  }
  for (const s of plan.stages) {
    if (!work.some(t => t.stage === s.id)) loss("stage", s.id);
    for (const dep of s.dependencies) loss("dependency", [s.id, dep]);
    if (s.status !== "Pending") loss("stageStatus", s.id);
  }
  for (const r of plan.requirements) if (!rules.some(d => d.requirement === r.id)) loss("requirement", r.id);
  for (const l of plan.links) loss("traceability", [l.impact, l.scenario, l.requirement, l.screen, l.stage, l.check]);
  // Если модель прочитала только часть матрицы, потеря должна остаться видна.
  const matrix = (plan.sections.traceability ?? "").split(/\r?\n/).filter(s => s.trim());
  const triples = plan.links.map(l => [l.requirement, l.stage, l.check].join("→"));
  if (matrix.length !== triples.length || matrix.some((line, i) =>
      line.replace(/\s+/gu, "").replaceAll("->", "→") !== triples[i]))
    loss("unmappedTraceability", "traceability");
  for (const c of plan.checks) loss("check", c.id);
  for (const key of ["evidence", "acceptance", "results", "details"])
    if (plan.sections[key]) loss("evidence", key);
  const mapped = new Set([...proposal.sections, ...design.sections, "stages", "requirements", "checks",
    "traceability", "evidence", "acceptance", "results", "details"]);
  for (const [key, body] of Object.entries(plan.sections)) if (body && !mapped.has(key)) loss("section", key);
  // Даже отмеченная задача не переносит происхождение и проверку результата PlanStage.
  const unsupportedProofs = ["merge", "commit", "ci", "manual", "logDigest"];
  return { version, schema, status: "comparison", writable: false, plan: plan.id, revision: revision(plan.source),
    unsupportedProofs,
    proposal, design, tasks: work, deltas: rules, losses };
}

try {
  const { plan, diagnostics } = createPlanStage({ root: process.cwd() }).model(process.argv[2]);
  if (!plan || diagnostics.length) throw Error();
  console.log(JSON.stringify(compare(plan, JSON.parse(readFileSync(0, "utf8")))));
} catch {
  console.log(JSON.stringify({ status: "unsupported", writable: false, supported: { version, schema } }));
  process.exitCode = 2;
}
