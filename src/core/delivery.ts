import { revision } from "../markdown/entities.mjs";
import type { ChangeRequest } from "../application/change-provider.js";
export interface DeliveryRecord {
  plan: string; stage: string; check: string;
  source: "commit" | "manual" | "gitlab" | "github";
  revision: string; input: string;
  author: string; limitations: string[]; log: string; digest: string;
  result: "passed" | "failed" | "revoked";
  name?: string; reason?: string;
  scenario?: string; actual?: string; complete?: boolean;
}
export interface DeliveryOptions {
  series?: import("../application/commit-series.js").CommitSeries;
  records?: DeliveryRecord[];
  epicRequest?: ChangeRequest & { merged: string };
  mergeRequests?: Record<string, ChangeRequest>;
  pullRequests?: Record<string, ChangeRequest>;
  agent?: { evidence: unknown; finish: unknown; author: string; limitations: string[] };
}
export type Status = "READY" | "BLOCKED" | "UNKNOWN";
export interface DeliveryStep {
  commits?: string[];
  id: string; checks: string[]; declared?: string; stageStatus?: string; mr?: string;
  status: Status; reason?: string; evidence: DeliveryRecord[];
}
export interface DeliveryReport {
  id: string; revision: string; status: Status; steps: DeliveryStep[]; unassigned: string[];
  progress: { total: number; completed: number; merged: number; committed: number; manual: number; unconfirmed: number };
}

export function summarize(id: string, revision: string, steps: DeliveryStep[], unassigned: string[]): DeliveryReport {
  const total = steps.length;
  const accepted = steps.filter(s => s.status === "READY");
  const count = (source: DeliveryRecord["source"]) => accepted.filter(s => s.evidence[0]?.source === source).length;
  const completed = accepted.length;
  const status = !total || unassigned.length || steps.some(s => s.status === "BLOCKED") ? "BLOCKED" : completed === total ? "READY" : "UNKNOWN";
  return { id, revision, steps, status, unassigned, progress: {
    total, completed, merged: count("gitlab") + count("github"), committed: count("commit"),
    manual: count("manual"), unconfirmed: total - completed,
  } };
}


export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key]!)).join(",") + "}";
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) throw Error("Нужны данные JSON");
  return JSON.stringify(value);
}

export function snapshotDigest(value: JsonValue): string {
  return revision(canonical(value));
}

export interface CatalogEvidence {
  byPlan: Record<string, DeliveryOptions>;
}

export type CheckKind = "reviewPlan" | "reviewStage" | "automated" | "manual";
export interface CheckRequest {
  project: string;
  plan: string;
  stage?: string;
  kind: CheckKind;
  revision: string;
  resultSha?: string;
}
export interface CheckFact extends CheckRequest {
  source: "github" | "gitlab" | "ci";
  version: string;
  result: "passed" | "failed" | "revoked";
  reviewer?: string;
  /** Полный список авторов в том же пространстве ID, что и reviewer. */
  authors?: string[];
}
