import { actorId } from "../core/composition.js";
import type { Status } from "../core/delivery.js";

export type Role = "coordinator" | "executor" | "reviewer" | "acceptor";
export interface AuthorityRequest {
  project: string;
  plan: string;
  stage?: string;
  mode: "verified" | "declared";
  actor?: string;
  role: Role;
  action: string;
  revision: string;
  independent?: boolean;
}
export interface Attestation extends AuthorityRequest {
  actor: string;
  decision: Status;
  authors?: string[];
}
export interface Authority {
  verify(request: AuthorityRequest): Promise<Attestation>;
  currentActor?(request: { project: string }): Promise<string | null>;
}

const evidenceRole = (role: Role) => role === "reviewer" || role === "acceptor";

// Действия выполняет текущий пользователь. Субъект доказательства ревью
// или приёмки определяется отдельно по ответу поставщика в authorize.
export function uiAuthority(provider?: Authority): Authority | undefined {
  if (!provider) return;
  return {
    currentActor: request => provider.currentActor?.(request) ?? Promise.resolve(null),
    async verify(request) {
      const { project, actor, mode, role } = request;
      if (mode !== "verified") return provider.verify(request);
      const current = await provider.currentActor?.({ project });
      if (!validActor(current) || (!evidenceRole(role) && actor !== current)) throw Error("WRONG_ACTOR");
      const proof = await provider.verify(request);
      if (current !== await provider.currentActor?.({ project })) throw Error("WRONG_ACTOR");
      return proof;
    },
  };
}
export const validActor = actorId;
export function verdict(status: Status, ...reasons: string[]) { return {status, reasons}; }

export async function authorize(request: AuthorityRequest, provider?: Authority) {
  const evidence = evidenceRole(request.role);
  if (!evidence && !validActor(request.actor)) return verdict("UNKNOWN","ACTOR_REQUIRED");
  if (request.mode === "declared" && !evidence && !request.independent) return verdict("READY");
  if (!provider) return verdict("UNKNOWN","AUTHORITY_REQUIRED");
  try {
    const proof = await provider.verify({...request});
    if (!proof || !validActor(proof.actor)) return verdict("UNKNOWN","MISSING_SUBJECT");
    for (const field of ["project","plan","stage","action","role","revision","mode"] as const)
      if (request[field] !== proof[field]) return verdict("BLOCKED","WRONG_ATTESTATION");
    if (request.actor && proof.actor !== request.actor) return verdict("BLOCKED","WRONG_ACTOR");
    if (proof.decision === "BLOCKED") return verdict("BLOCKED","DENIED");
    if (proof.decision !== "READY") return verdict("UNKNOWN","NO_DECISION");
    if (request.independent) {
      if (!Array.isArray(proof.authors) || !proof.authors.length || !proof.authors.every(validActor))
        return verdict("UNKNOWN","AUTHORSHIP_REQUIRED");
      if (proof.authors.includes(proof.actor)) return verdict("BLOCKED","SELF_REVIEW");
    }
    return verdict("READY");
  } catch { return verdict("UNKNOWN","AUTHORITY_UNAVAILABLE"); }
}
