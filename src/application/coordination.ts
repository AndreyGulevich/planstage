import { conflicts, type Assignment } from "../core/conflicts.js";
import { contractRule, type Input } from "../core/contracts.js";
import type { Project as StorageProject } from "../core/lifecycle.js";
import { git, resolveBranch, resolveCommit } from "../git/snapshot.mjs";
import { configPath } from "../storage/profiles.mjs";
import { fingerprint, read } from "../storage/transactions.mjs";
import { validDate } from "../validation/workspace.js";
import { graphModel, review } from "./graph.js";
import { ruleInputs } from "./overlaps.mjs";
import { stageFiles } from "./review.mjs";
import { write } from "./write.mjs";

type Project = StorageProject & { configRevision?: string | null };
type Doc = Parameters<typeof graphModel>[1];
export interface CoordinationOptions {
  agent: string; stage: string; target?: string; files?: string[]; peers?: Assignment[] | string;
}
export interface AssignedEdit {
  section?: string; entity?: string; id?: string; input: unknown; dryRun?: boolean;
}

const stageId = /^ST-\d+(?:\.\d+)?$/;
const requirement = /^N?FR-\d+$/;
const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const digest = /^[a-f0-9]{64}$/;
const branch = /^refs\/(heads|remotes)\/[\p{L}\p{N}_.\/-]+$/u;
const matches = (v: unknown, pattern: RegExp) => typeof v === "string" && pattern.test(v);
const list = (v: unknown, pattern: RegExp) => Array.isArray(v) && v.every(x => matches(x, pattern));
const path = (v: unknown) => typeof v === "string" && v.split("/").every(p =>
  p && !/^(?:\.{1,2}|\.git)$|[\\:\x00-\x1f]|[. ]$/i.test(p));

function validate(a: Assignment) {
  if (!a || !matches(a.agent, /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,63}$/u) ||
      !matches(a.plan, /^PLAN-\d{8}-[A-Z0-9-]+$/) || !matches(a.stage, stageId) ||
      !matches(a.revision, digest) || !matches(a.branch, branch) || !matches(a.head, sha) ||
      !matches(a.target?.ref, branch) || !matches(a.target.sha, sha) ||
      !(a.config === null || matches(a.config, digest)) ||
      !(a.review === null || (typeof a.review?.date === "string" && validDate(a.review.date) && typeof a.review.overdue === "boolean")) ||
      !list(a.dependencies, stageId) || !list(a.requirements, requirement) ||
      !Array.isArray(a.files) || !a.files.every(path) ||
      !Array.isArray(a.rules) || !a.rules.every(r => r && matches(r.requirement, requirement) &&
        a.requirements.includes(r.requirement) && matches(r.revision, sha) && path(r.path) &&
        matches(r.project, /^https?:\/\/[^\s@?#]+$/) && matches(r.anchor, /^[^\x00-\x1f]*$/)))
    throw Error("Проверьте назначение, путь и полную ссылку на ветку");
}

function peers(root: string, input: CoordinationOptions["peers"] = []) {
  let values: Assignment[];
  try {
    const data = typeof input === "string" ? JSON.parse(read(root, input) ?? "") : input;
    values = Array.isArray(data) ? data : [data.assignment];
    values.forEach(validate);
  } catch { throw Error("Проверьте файл назначений и его содержимое"); }
  return values;
}

function position({ root, configRevision }: Project, ref: string) {
  const config: string | null = fingerprint(root, configPath(root));
  if (configRevision !== undefined && config !== configRevision)
    throw Error("Изменилась конфигурация. Перечитайте проект через createPlanStage.");
  if (!matches(ref, branch)) throw Error("Укажите полный ref целевой ветки");
  git(root, ["check-ref-format", ref]);
  return {
    branch: git(root, ["symbolic-ref", "--quiet", "HEAD"]).toString().trim(),
    head: resolveCommit(root, "HEAD"),
    target: { ref, sha: resolveBranch(root, ref) },
    config,
  };
}

export function coordinate(project: Project, doc: Doc, configured: string | undefined, options: CoordinationOptions) {
  const { plan, info } = graphModel(project, doc);
  if (plan.strategy) configured = "refs/heads/" + (plan.strategy.epic ?? plan.strategy.target);
  const { agent, stage, target = configured, files = [] } = options;
  if (!target || (configured && target !== configured)) throw Error("Проверьте целевую ветку проекта");
  const step = plan.stages.find(s => s.id === stage);
  if (!step || ["Retired", "Group", "Merged", "Committed", "Accepted"].includes(step.status) ||
      ["completed", "cancelled"].includes(plan.status)) throw Error("Выберите открытый самостоятельный этап");
  const planned = info ? stageFiles(info.parts[12], stage).map(f => f.path!.replace(/^`(.*)`$/, "$1")) : [];
  const rules = (ruleInputs(doc) as Input[]).map(input => contractRule(input, [])).filter(r => r.stages.includes(stage));
  const requirements = new Set(plan.links.filter(l => l.stage === stage).map(l => l.requirement));
  for (const rule of rules) requirements.add(rule.requirement);
  if (!Array.isArray(files)) throw Error("Нужен список файлов");
  const assignment: Assignment = {
    agent, stage, plan: plan.id, revision: doc.revision, dependencies: step.dependencies,
    ...position(project, target), review: review(doc, plan.status),
    files: [...new Set([...planned, ...files].map(f => f.replace(/^(?:\.\/)+/, "")))],
    requirements: [...requirements],
    rules: rules.flatMap(r => r.sources.map(({ project, path, anchor, revision }) =>
      ({ project, path, anchor, revision, requirement: r.requirement }))),
  };
  validate(assignment);
  const others = peers(project.root, options.peers);
  const incompleteFiles = [assignment,...others].filter(a => !a.files.length).map(a => a.agent);
  return { assignment, warnings: conflicts(assignment, others), incompleteFiles };
}

export function writeAssigned(project: Project, locate: () => Doc, configured: string | undefined,
  assignment: Assignment, options: AssignedEdit): { id: string; revision: string; changed: boolean; pending: string[] } {
  const a = structuredClone(assignment);
  validate(a);
  function check() {
    try {
      const now = position(project, a.target.ref);
      if (now.target.sha === a.target.sha &&
          now.branch === a.branch && now.head === a.head && now.config === a.config) return;
    } catch { /* Удалённая ветка тоже делает снимок непригодным. */ }
    throw Error("Изменилась цель или рабочая копия. Перечитайте план и повторите coordinate.");
  }
  return write(project, () => {
    const doc = locate();
    if (doc.id !== a.plan) throw Error("Перечитайте назначение для этого плана");
    return doc;
  }, { section: options.section, entity: options.entity, id: options.id, input: options.input,
    revision: a.revision, dryRun: options.dryRun }, check, a.plan, a, configured);
}
