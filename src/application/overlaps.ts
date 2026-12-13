import { contractRule, coverage, type Input, type PlanSource } from "../core/contracts.js";
import { revision } from "../markdown/entities.mjs";
import { openPlans, ruleInputs } from "./overlaps.mjs";

type Candidate = PlanSource & { snapshot: string };

function index(plan: Candidate) {
  const rules = (ruleInputs(plan) as Input[]).map((input) => contractRule(input, []));
  const planRevision = revision(plan.text);
  const seen = new Set<string>();
  const references = rules.flatMap(({ requirement, stages, checks, evidence, bindings, sources }) =>
    sources.flatMap(({ key, project, path, anchor, revision, link }) => {
      const identity = JSON.stringify([requirement, key, revision]);
      if (seen.has(identity)) return [];
      seen.add(identity);
      return [
        {
          project,
          file: path,
          anchor,
          key,
          revision,
          link,
          requirement,
          stages,
          checks,
          evidence,
          bindings,
          plan: plan.id,
          path: plan.path,
          snapshot: plan.snapshot,
          planRevision,
        },
      ];
    })
  );
  return { id: plan.id, coverage: coverage(rules), references };
}

type Reference = ReturnType<typeof index>["references"][number];
export interface Match {
  target: { project: string; path: string; anchor?: string };
  current: Reference;
  other: Reference;
}

export function planOverlaps(local: PlanSource[], key: string, snapshots: unknown[]) {
  const { current, others } = openPlans(local, key, snapshots) as { current: Candidate; others: Candidate[] };
  const own = index(current);
  const compared = others.map(index);
  const overlaps: Match[] = [],
    fileHints: Match[] = [];
  for (const item of own.references) {
    const { project, file: path, anchor } = item;
    for (const plan of compared)
      for (const other of plan.references) {
        if (other.project !== project || other.file !== path) continue;
        if (anchor && other.key === item.key) overlaps.push({ target: { project, path, anchor }, current: item, other });
        else fileHints.push({ target: { project, path }, current: item, other });
      }
  }
  const targets = new Set(own.references.filter((r) => r.anchor).map((r) => r.key)).size;
  return {
    id: current.id,
    snapshot: current.snapshot,
    targets,
    coverage: own.coverage,
    comparedPlans: compared.map((p) => p.id),
    comparedCoverage: compared.map(({ id, coverage }) => ({ id, coverage })),
    overlaps,
    fileHints,
  };
}
