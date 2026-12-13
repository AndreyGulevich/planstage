import { contractTarget } from "../validation/plan.mjs";

export type PlanSource = {
  id: string;
  slug?: string;
  text: string;
  path: string;
  status: string;
  state?: string;
};
export type ContractProof = {
  kind: string;
  url: string;
  sha?: string;
  iid?: number;
  status: "unverified" | "verified";
  reason?: string;
};
export interface Input {
  requirement: string;
  behavior: string;
  links: string[];
  analysis?: string;
  bindings: { stage: string; check: string; evidence: string[] }[];
  references: { kind: string; url: string; ids: string }[];
}

function source(link: string) {
  // Та же проверка полного SHA и пути для двух форм ссылок. Ссылки приёмки проверяет владелец.
  const url = link.replace(/^(https:\/\/github\.com\/[\w-]+\/[\w.-]+)\/blob\//, "$1/-/blob/");
  const target = contractTarget("Контракт", url);
  if (!target?.path || !target.sha) return [];
  const { project, path, sha: revision, anchor } = target;
  const key = JSON.stringify([project, path, anchor]);
  return [{ key, project, path, anchor, revision, link }];
}

const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

export function contractRule(input: Input, deliveries: ContractProof[]) {
  const { requirement, behavior, links, bindings } = input;
  const stages = bindings.map((b) => b.stage),
    checks = bindings.map((b) => b.check);
  const evidence = bindings.flatMap((b) => b.evidence);
  const field = (name: string) => behavior.match(new RegExp("^- " + name + " — (.+(?:\\n(?!- |#).*)*)", "m"))?.[1]?.trim();
  const sources = unique(links).flatMap(source);
  return {
    requirement,
    behavior: field("Критерий") ?? behavior.trim(),
    previous: field("Было") ?? input.analysis ?? null,
    replacement: field("Замена") ?? null,
    stages: unique(stages),
    checks: unique(checks),
    evidence: unique(evidence),
    bindings,
    sources,
    deliveries,
  };
}
export type ContractRule = ReturnType<typeof contractRule>;

export function coverage(rules: ContractRule[]) {
  const missing = rules.filter((r) => !r.sources.some((s) => s.anchor)).map((r) => r.requirement);
  const linked = rules.length - missing.length;
  return {
    total: rules.length,
    linked,
    missing,
    status: !linked ? "unknown" : missing.length ? "partial" : "complete",
    ...(!linked && { reason: "Нет распознанных ссылок на правила с полным SHA и якорем" }),
  };
}

export function changes(previous: ContractRule[], current: ContractRule[], stage?: string) {
  const index = (list: ContractRule[]) => new Map(list.map((r) => [r.requirement, r]));
  const before = index(previous),
    after = index(current);
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((requirement) => {
    const a = before.get(requirement) ?? null,
      b = after.get(requirement) ?? null;
    if (stage && !a?.stages.includes(stage) && !b?.stages.includes(stage)) return [];
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const kind = !a ? "added" : !b ? "removed" : "changed";
    return [{ requirement, kind, before: a, after: b }];
  });
}
