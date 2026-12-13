import type { DeliveryRecord } from "../core/delivery.js";
import { revision } from "../markdown/entities.mjs";
import { read } from "../storage/transactions.mjs";

const named = (v: unknown) => typeof v === "string" && !!v.trim() && !/[\r\n\0]/.test(v);

type Failure = "FAILED_EVIDENCE" | "REVOKED_EVIDENCE" | "INVALID_EVIDENCE" | "UNAVAILABLE_LOG" | "LOG_DIGEST_MISMATCH";

export function inspectWitness(root: string, record: DeliveryRecord): DeliveryRecord | Failure {
  const { plan, stage, check, source, input, author, limitations, log, digest, result, name, reason } = record;
  if (result === "revoked") return "REVOKED_EVIDENCE";
  if (result === "failed") return "FAILED_EVIDENCE";
  if (result !== "passed" || !named(input) || !named(author) || !named(log) ||
    !Array.isArray(limitations) || !limitations.every(named)) return "INVALID_EVIDENCE";
  if (source === "manual" && (!named(name) || !named(reason) || input !== record.revision)) return "INVALID_EVIDENCE";
  try {
    const text = read(root, log);
    if (!text?.trim()) return "UNAVAILABLE_LOG";
    if (revision(text) !== digest) return "LOG_DIGEST_MISMATCH";
  } catch { return "UNAVAILABLE_LOG"; }
  return { plan, stage, check, source, revision: record.revision, input, author, limitations, log, digest, result,
    ...(source === "manual" && { name, reason }) };
}

export function witness(root: string, record: DeliveryRecord) {
  const result = inspectWitness(root, record);
  return typeof result === "string" ? undefined : result;
}
