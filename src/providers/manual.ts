import type { DeliveryRecord } from "../core/delivery.js";
import { revision } from "../markdown/entities.mjs";
import { read } from "../storage/transactions.mjs";

const named = (v: unknown) => typeof v === "string" && !!v.trim() && !/[\r\n\0]/.test(v);

export function witness(root: string, record: DeliveryRecord): DeliveryRecord | undefined {
  const { plan, stage, check, source, input, author, limitations, log, digest, result, name, reason } = record;
  if (result !== "passed" || !named(input) || !named(author) || !named(log) ||
    !Array.isArray(limitations) || !limitations.every(named)) return;
  if (source === "manual" && (!named(name) || !named(reason) || input !== record.revision)) return;
  try {
    const text = read(root, log);
    if (!text?.trim() || revision(text) !== digest) return;
  } catch { return; }
  return { plan, stage, check, source, revision: record.revision, input, author, limitations, log, digest, result,
    ...(source === "manual" && { name, reason }) };
}
