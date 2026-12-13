import { changes, contractRule, coverage, type Input, type PlanSource } from "../core/contracts.js";
import { inspectContractLinks } from "../validation/contracts.mjs";
import { contractTarget } from "../validation/plan.mjs";
import { revision } from "../markdown/entities.mjs";
import { ruleInputs } from "./overlaps.mjs";

export type HistoryOptions = { from?: string; refs?: string[]; to?: string; stage?: string };
type Snapshot = { sha: string; plans: PlanSource[] };

function readRules(root: string, plan: PlanSource, snapshot: string) {
  const ref = snapshot === "working-tree" ? "HEAD" : snapshot;
  const entries = ruleInputs(plan) as Input[];
  const proofs = new Map<string, ReturnType<typeof inspectContractLinks>[number]>();
  return entries.map((input) => {
    const deliveries = input.references.map((row) => {
      const { kind, url } = row;
      const key = JSON.stringify([kind, url]);
      if (!proofs.has(key)) proofs.set(key, inspectContractLinks(root, [row], { ref })[0]);
      const { status, reason } = proofs.get(key);
      const target = contractTarget(kind, url);
      return {
        kind,
        url,
        status,
        ...(reason && { reason }),
        ...(target?.sha && { sha: target.sha }),
        ...(target?.iid && { iid: target.iid }),
      };
    });
    return contractRule(input, deliveries);
  });
}

// Снимки перечисляются в порядке ревью. Закрытое состояние остаётся доступным в истории.
export function contractHistory(
  root: string,
  key: string,
  { from, refs = [], to, stage }: HistoryOptions,
  snapshot: (ref: string) => Snapshot,
  local: () => PlanSource[]
) {
  if (!Array.isArray(refs)) throw Error("Укажите список редакций Git");
  const groups = [...(from === undefined ? [] : [from]), ...refs].map(snapshot);
  groups.push(to === undefined ? { sha: "working-tree", plans: local() } : snapshot(to));
  const matches = new Set(groups.flatMap((g) => g.plans.filter((p) => p.id === key || p.slug === key).map((p) => p.id)));
  const [id] = matches;
  if (!id || matches.size !== 1) throw Error("Укажите однозначный ID или slug плана — " + key);
  const snapshots = groups.map(({ sha, plans }, i) => {
    const hits = plans.filter((p) => p.id === id);
    if (hits.length > 1 || (!hits.length && i === groups.length - 1)) throw Error("Нужен один план " + id + " в " + sha);
    const plan = hits[0];
    return { sha, plan, all: plan ? readRules(root, plan, sha) : [] };
  });
  const history = snapshots.map(({ sha, plan, all }, i) => {
    const rules = all.filter((r) => !stage || r.stages.includes(stage));
    const previous = snapshots[i - 1];
    const delta = previous ? changes(previous.all, all, stage) : [];
    const delivered = rules.filter((r) => r.deliveries.some((d) => d.status === "verified")).length;
    return {
      snapshot: sha,
      path: plan?.path ?? null,
      revision: plan ? revision(plan.text) : null,
      status: plan?.state ?? plan?.status ?? "missing",
      rules,
      coverage: { ...coverage(rules), delivered },
      changes: delta,
    };
  });
  const last = history.at(-1)!;
  return { id, ...last, history, changes: changes(snapshots[0]!.all, snapshots.at(-1)!.all, stage) };
}
