import { snapshotDigest, type Status, type JsonValue } from "./delivery.js";

export const protocol = 1;
export interface Query { project: string; plan: string; actor: string }
export interface Mutation extends Query { operationId: string }
export interface Decision { status: Status; reasons: string[] }
export interface Outcome extends Decision {
  scope: string; operationId: string; version: number;
  inputDigest?: string; kind?: string; assignmentVersion?: number; localRevision?: string;
  [key: string]: unknown;
}
export interface StoredOutcome extends Outcome { inputDigest: string; kind: string }
export interface Operation {
  project: string; id: string; expectedVersion: number; kind: string; inputDigest: string;
  payload: { state: Record<string, any>; result?: Partial<Outcome> };
}
export interface Snapshot {
  protocol: 1 | 2 | 3; project: string; scope: string; version: number;
  state: Operation["payload"]["state"]; operations: Record<string, StoredOutcome>;
  digest: string;
}
export interface Registry {
  readonly supportsV3Snapshot?: boolean;
  readonly protocol: typeof protocol;
  readonly source: string;
  read(project: string): Promise<Snapshot>;
  apply(op: Operation): Promise<Outcome>;
  lookup(project: string, id: string): Promise<StoredOutcome | null>;
}

const identifier = (s: string) => typeof s === "string" && s.trim() !== "" && !s.includes("\0");
const validVersion = (n: number) => Number.isSafeInteger(n) && n >= 0;
const digest = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const record = (o: unknown) => !!o && typeof o === "object" && !Array.isArray(o);
const hash = (o: object) => snapshotDigest(o as JsonValue);
function seal(data: Omit<Snapshot, "digest">): Snapshot {
  return {...data, digest:hash(data)};
}
export function emptySnapshot(project: string, scope: string): Snapshot {
  if (!identifier(project) || !identifier(scope)) throw Error("Проверьте проект и область");
  return seal({protocol:3, project, scope, version:0, state:{}, operations:{}});
}

export function validOutcome(o: Outcome, id: string, stored: boolean) {
  return record(o) && identifier(id) && o.operationId === id && identifier(o.scope) && validVersion(o.version) &&
    ["READY","BLOCKED","UNKNOWN"].includes(o.status) && Array.isArray(o.reasons) && o.reasons.every(identifier) &&
    (!stored || (o.version > 0 && digest(o.inputDigest!) && identifier(o.kind!)));
}

export function checkSnapshot(s: Snapshot, project: string) {
  const {digest: checksum, ...data} = s;
  if (![1,2,3].includes(s.protocol) || !identifier(project) || s.project !== project || !identifier(s.scope) ||
      !validVersion(s.version) || !record(s.state) || !record(s.operations) || checksum !== hash(data) ||
      (s.protocol === 3 && Object.hasOwn(s.state,"mode")) ||
      (s.state.project !== undefined && s.state.project !== project) ||
      (!s.version && Object.keys(s.state).length !== 0) ||
      Object.keys(s.operations).length !== s.version ||
      Object.entries(s.operations).some(([id,o]) => !validOutcome(o,id,true) || o.scope !== s.scope || o.version > s.version))
    throw Error("Проверьте целостность снимка реестра");
  return s;
}

export function checkRegistryState(snapshot: Snapshot) {
  const {state} = snapshot;
  if (!snapshot.version || state.project !== snapshot.project ||
      !["active","freeze","import","drain"].includes(state.phase) ||
      ![state.tracked,state.migrated,state.clones,state.history,state.assignments].every(Array.isArray) ||
      !state.clones.length || !state.clones.every((id: unknown) => typeof id === "string" && !!id) ||
      ![state.legacy,state.bases,state.counters,state.open].every(record) ||
      snapshot.protocol !== 3 && !["declared","verified"].includes(state.mode))
    throw Error("REGISTRY_UNAVAILABLE");
}

export function checkConnection(snapshot: Snapshot, binding: { project: string; mode?: string; draftsOnly?: unknown }, clone: string) {
  checkRegistryState(snapshot);
  if (binding.draftsOnly !== snapshot.state.draftsOnly || binding.project !== snapshot.project || !snapshot.state.clones.includes(clone) ||
      snapshot.protocol !== 3 && binding.mode !== undefined && snapshot.state.mode !== binding.mode)
    throw Error("REGISTRY_UNAVAILABLE");
}

export function unavailable(op: Operation, scope: string): Outcome {
  return {scope, operationId:op.id, version:op.expectedVersion, status:"UNKNOWN", reasons:["REGISTRY_UNAVAILABLE"]};
}

class Conflict extends Error {}

// Резерв охраняет только выбранное назначение или весь план для составной
// операции. Независимые этапы в том же снимке могут завершаться параллельно.
function protectOpen(current: Snapshot, op: Operation, state: Snapshot["state"], result?: Partial<Outcome>) {
  for (const [id,entry] of Object.entries<any>(current.state.open ?? {})) {
    const {plan,stage,exclusive,worktree,journalDigest} = entry;
    const overlaps = (a: any) => a.plan === plan && (exclusive || a.exclusive || a.stage === stage);
    const protectedFields = (s: Snapshot["state"]) => hash([
      s.bases?.[plan] ?? null, s.legacy?.[plan] ?? null, s.migrated?.includes(plan) ?? false,
      s.tracked?.includes(plan) ?? false, (s.assignments ?? []).filter(overlaps),
    ]);
    if (op.id === id) {
      if (state.open?.[id] || entry.inputDigest !== op.inputDigest || entry.kind !== op.kind ||
          worktree !== result?.worktree || journalDigest !== result?.journalDigest ||
          typeof result?.applied !== "boolean") throw new Conflict("WRONG_RESERVATION");
      if (result.applied) continue;
    } else if (!state.open?.[id] || hash(state.open[id]) !== hash(entry) ||
        Object.entries(state.open).some(([key,value]) => key !== id && overlaps(value))) {
      throw new Conflict("OPERATION_OPEN");
    }
    if (protectedFields(current.state) !== protectedFields(state)) throw new Conflict("OPERATION_OPEN");
  }
}

// Входной хеш описывает команду. Результат перехода содержит только метаданные,
// собранные библиотекой после проверки допуска на expectedVersion.
export const cancelledTransfer = (project: string, scope: string, id: string) =>
  "transfer:" + hash([project, scope, id, "cancelled"]);

export function reduce(current: Snapshot, op: Operation): Snapshot {
  checkSnapshot(current, op.project);
  if (current.protocol !== 3) throw new Conflict("LEGACY_REGISTRY");
  if (!identifier(op.id) || !identifier(op.kind) || !digest(op.inputDigest) || !validVersion(op.expectedVersion))
    throw new Conflict("INVALID_OPERATION");
  if (Object.hasOwn(current.operations, op.id)) {
    const saved = current.operations[op.id]!;
    if (saved.kind !== op.kind || saved.inputDigest !== op.inputDigest) throw new Conflict("OPERATION_CONFLICT");
    return current;
  }
  if (current.version !== op.expectedVersion) throw new Conflict("VERSION_CONFLICT");
  const {project,scope} = current;
  const version = current.version + 1;
  const {state,result} = JSON.parse(JSON.stringify(op.payload)) as Operation["payload"];
  const outcome: StoredOutcome = {status:"READY", reasons:[], ...result, scope, operationId:op.id, version,
    kind:op.kind, inputDigest:op.inputDigest};
  if (!record(state) || Object.hasOwn(state,"mode") || state.project !== undefined && state.project !== project ||
      op.kind === "upgrade" || !validOutcome(outcome,op.id,true)) throw new Conflict("INVALID_OPERATION");
  if (current.version && state.draftsOnly !== current.state.draftsOnly ||
      state.draftsOnly && (state.draftsOnly !== true || state.phase !== "active" ||
        state.assignments?.length !== 0 || !record(state.bases) || Object.keys(state.bases).length))
    throw new Conflict("INCOMPATIBLE_REGISTRY");
  // Предыдущий клиент может не знать о журнале возврата. Проверка при
  // условной записи защищает даже от его запоздалого drain.
  if (state.phase === "drain" && state.transfer?.id &&
      current.operations[cancelledTransfer(project,scope,state.transfer.id)])
    throw new Conflict("TRANSFER_CANCELLED");
  const {phase,open,assignments} = current.state;
  if (phase === "freeze" ||
      phase === "import" && (op.kind !== "transfer:activate" || state.phase !== "active" ||
        hash({...state,phase}) !== hash(current.state)) ||
      phase === "drain" && !(op.kind === "transfer:freeze" && state.phase === "freeze" &&
        !assignments.length && !Object.keys(open).length && hash({...state,phase}) === hash(current.state) ||
        op.kind === "transfer:abort" && state.phase === "active" && current.state.transfer &&
        hash(state.transfer ?? null) === hash(current.state.transfer.previous ?? null) &&
        hash({...state,phase,transfer:current.state.transfer}) === hash(current.state) ||
        state.phase === "drain" && (op.kind === "release" || Object.hasOwn(open,op.id))))
    throw new Conflict("REGISTRY_FROZEN");
  protectOpen(current,op,state,result);
  return seal({protocol:3,project,scope,version,state,operations:{...current.operations,[op.id]:outcome}});
}

export function transition(current: Snapshot, op: Operation): {snapshot: Snapshot; outcome: Outcome} {
  try {
    const snapshot = reduce(current, op);
    return {snapshot, outcome:snapshot.operations[op.id]!};
  } catch (e) {
    if (!(e instanceof Conflict)) throw e;
    return {snapshot:current, outcome:{scope:current.scope, operationId:op.id, version:current.version,
      status:"BLOCKED", reasons:[e.message]}};
  }
}
