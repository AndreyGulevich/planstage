import type { ContractRule } from "./contracts.js";

type Source = Pick<ContractRule["sources"][number], "project" | "path" | "anchor" | "revision">;
export interface Assignment {
  agent: string;
  plan: string;
  stage: string;
  revision: string;
  branch: string;
  head: string;
  target: { ref: string; sha: string };
  config: string | null;
  review: { date: string; overdue: boolean } | null;
  dependencies: string[];
  files: string[];
  requirements: string[];
  rules: (Source & { requirement: string })[];
}

export interface Warning {
  kind: "stage" | "dependency" | "sharedDependency" | "requirement" | "rule" | "contractFile" |
    "file" | "revision" | "target" | "overdue" | "branch";
  confidence: "hint" | "exact";
  peer: string;
  plan: string;
  stage: string;
  value: string;
  requirement?: string;
  otherRequirement?: string;
}

export function conflicts(own: Assignment, peers: Assignment[]) {
  const warnings = new Map<string, Warning>();
  function warn(other: Assignment, kind: Warning["kind"], value: string, context = {}) {
    const warning: Warning = {
      peer: other.agent, plan: other.plan, stage: other.stage, kind, value,
      confidence: ["file", "contractFile", "sharedDependency"].includes(kind) ? "hint" : "exact",
      ...context,
    };
    warnings.set(JSON.stringify(warning), warning);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const other of [own, ...peers]) {
    if (other.review && other.review.date < today) warn(other, "overdue", other.review.date);
    if (other === own) continue;
    if (own.branch === other.branch) warn(other, "branch", own.branch);
    if (own.target.ref !== other.target.ref || own.target.sha !== other.target.sha)
      warn(other, "target", other.target.ref + "@" + other.target.sha);
    if (own.plan === other.plan) {
      if (own.revision !== other.revision) warn(other, "revision", other.revision);
      if (own.stage === other.stage) warn(other, "stage", own.stage);
      if (own.dependencies.includes(other.stage)) warn(other, "dependency", other.stage);
      if (other.dependencies.includes(own.stage)) warn(other, "dependency", own.stage);
      for (const dep of own.dependencies)
        if (other.dependencies.includes(dep)) warn(other, "sharedDependency", dep);
      for (const id of own.requirements)
        if (other.requirements.includes(id)) warn(other, "requirement", id);
    }
    for (const file of own.files) if (other.files.includes(file)) warn(other, "file", file);
    for (const a of own.rules) for (const b of other.rules) {
      if (a.project !== b.project || a.path !== b.path) continue;
      const path = a.project + "/" + a.path;
      const context = { requirement: a.requirement, otherRequirement: b.requirement };
      if (a.anchor && a.anchor === b.anchor) warn(other, "rule", path + "#" + a.anchor, context);
      else warn(other, "contractFile", path, context);
    }
  }
  return [...warnings.values()];
}
