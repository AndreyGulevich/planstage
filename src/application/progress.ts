import type { DeliveryReport } from "../core/delivery.js";
import type { Stage } from "../core/model.js";

// Критичны все самые длинные цепочки исполняемых этапов, включая равные ветви.
export function dependencies(nodes: Stage[]) {
  const leaves = nodes.filter(s => s.status !== "Group");
  const pending = new Map(leaves.map(s => [s.id, s.dependencies.length]));
  const outgoing = new Map(leaves.map(s => [s.id, [] as string[]]));
  for (const stage of leaves) for (const dep of stage.dependencies) outgoing.get(dep)!.push(stage.id);
  const queue = leaves.filter(s => !s.dependencies.length).map(s => s.id);
  const before = new Map<string, number>();
  let longest = 0;
  for (const id of queue) {
    const length = (before.get(id) ?? 0) + 1;
    longest = Math.max(longest, length);
    for (const next of outgoing.get(id)!) {
      before.set(next, Math.max(before.get(next) ?? 0, length));
      pending.set(next, pending.get(next)! - 1);
      if (!pending.get(next)) queue.push(next);
    }
  }
  const after = new Map<string, number>();
  for (const id of queue.reverse()) {
    let length = 0;
    for (const next of outgoing.get(id)!) length = Math.max(length, after.get(next)! + 1);
    after.set(id, length);
  }
  return nodes.flatMap(({ id: to, dependencies, status }) => dependencies.map(from => ({
    from, to, critical: status !== "Group" && (before.get(from) ?? 0) + after.get(to)! + 2 === longest,
  })));
}

// Не переносим в публичную проекцию пути, сообщения провайдера и свободный текст.
export function progress(report: DeliveryReport) {
  const steps = new Map(report.steps.map(step => [step.id, step]));
  const assignments = new Map<string, Set<string>>();
  for (const { id, checks } of report.steps) for (const check of checks) {
    if (!assignments.has(check)) assignments.set(check, new Set());
    assignments.get(check)!.add(id);
  }
  function check(id: string) {
    const stages = [...(assignments.get(id) ?? [])];
    const evidence = stages.flatMap(stage => {
      const proof = steps.get(stage)!.evidence.find(record => record.check === id);
      return proof ? [{ stage, digest: proof.digest, source: proof.source }] : [];
    });
    return { stages, evidence, verified: !!stages.length && stages.length === evidence.length };
  }
  function stage({ id, dependencies }: Stage) {
    const step = steps.get(id);
    return {
      delivery: step?.status ?? null,
      unverifiedDependencies: dependencies.filter(dep => steps.get(dep)?.status !== "READY"),
    };
  }
  return { check, stage };
}
