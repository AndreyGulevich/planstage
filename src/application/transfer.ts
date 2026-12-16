import { cancelledTransfer, checkRegistryState, type Outcome, type Registry, type Snapshot } from "../core/registry.js";
import { legacyWriteBlocked } from "../storage/transactions.mjs";
import { checkedRegistry } from "../storage/registry.js";
import { gitIdentity, localRegistry, readBinding, writeBinding } from "../storage/git-registry.js";
import { hash, opId } from "./enroll.mjs";

/** Доверенная сторона передаёт полный перечень источников независимо от их доступности. */
export interface TransferRequest {
  project: string; operationId: string; participants: string[];
  sources: Registry[]; target: Registry;
  clones: {root: string; source: string}[];
}

type Frozen = {registry: Registry; snapshot: Snapshot};
type State = Snapshot["state"];
class Refused extends Error {}

async function settle<T>(tasks: Promise<T>[]) {
  const results = await Promise.allSettled(tasks);
  return results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

function agree(rows: State[]) {
  const seen = new Map<string,unknown>();
  for (const row of rows) for (const [id,value] of Object.entries(row)) {
    if (seen.has(id) && hash(seen.get(id)) !== hash(value)) throw new Refused("CONFLICTING_HISTORY");
    seen.set(id,value);
  }
  return Object.fromEntries(seen);
}

function merge(frozen: Frozen[]) {
  const sources = frozen.map(({snapshot}) => snapshot.state);
  const first = sources[0]!;
  const all = (field: string) => [...new Set(sources.flatMap(s=>s[field]))];
  const migrated = all("migrated"), tracked = all("tracked");
  const legacy = Object.fromEntries(Object.entries(first.legacy).filter(([id,entry]) =>
    !migrated.includes(id) && !tracked.includes(id) &&
    sources.every(s => Object.hasOwn(s.legacy,id) && hash(s.legacy[id]) === hash(entry))));
  const imported = agree(frozen.flatMap(({snapshot:s}) => [s.state.imported ?? {},s.operations]));
  const bases = agree(sources.map(s=>s.bases));
  const migratedRows = agree(sources.map(s=>s.migratedRows ?? {}));
  const counters = new Map<string,number>();
  for (const s of sources) {
    for (const [key,value] of Object.entries<number>(s.counters))
      counters.set(key,Math.max(value,counters.get(key) ?? 0));
  }
  const builderPresets=agree(sources.map(s=>s.builderPresets??{}));
  return {...(Object.keys(builderPresets).length && {builderPresets}),project:first.project,legacy,migrated,tracked,migratedRows,imported,bases,
    clones:all("clones"),history:sources.flatMap(s=>s.history),counters:Object.fromEntries(counters),
    open:{},assignments:[]};
}

function switchBindings(input: TransferRequest, frozen: Frozen[], preview = false) {
  const {project,target,clones} = input;
  const expected = new Map<string,string>();
  for (const {registry,snapshot} of frozen) {
    if (!snapshot.state.clones.length) throw Error();
    for (const clone of snapshot.state.clones) {
      if (expected.has(clone)) throw Error();
      expected.set(clone,registry.source);
    }
  }
  const bindings = clones.map(({root,source}) => {
    if (legacyWriteBlocked(root)) throw new Refused("MIGRATION_REQUIRED");
    const clone = gitIdentity(root).clone;
    if (expected.get(clone) !== source) throw Error();
    expected.delete(clone);
    const previous = readBinding(root);
    const external = !target.source.startsWith("local:");
    if (previous && previous.format !== 3) throw new Refused("LEGACY_REGISTRY");
    if (!previous?.active || previous.project !== project ||
        !previous.external && previous.source !== localRegistry(root,project).source ||
        ![source,target.source].includes(previous.source) ||
        (!external && localRegistry(root,project).source !== target.source)) throw Error();
    return {root,previous,next:{...previous,source:target.source,external}};
  });
  if (expected.size) throw Error();
  if (preview) return;
  for (const {root,previous,next} of bindings)
    if (hash(previous) !== hash(next)) writeBinding(root,next,previous);
  for (const {root,next} of bindings) if (hash(readBinding(root)) !== hash(next)) throw Error();
}

export async function transfer(input: TransferRequest): Promise<Outcome> {
  const {project,operationId:id,target:destination} = input;
  const scope = destination.source;
  try {
    const target = checkedRegistry(destination);
    const participants = [...input.participants].sort();
    const sources = new Map(input.sources.map(s=>[s.source,checkedRegistry(s)]));
    if (!opId(id) || !participants.length || new Set(participants).size !== participants.length ||
        participants.includes(scope) || sources.size !== input.sources.length ||
        input.sources.some(s=>!participants.includes(s.source))) throw new Refused("INVALID_PARTICIPANTS");
    const transfer = {id,target:scope,participants};
    const matches = (s: State) => s.transfer?.id === id && s.transfer.target === scope &&
      hash(s.transfer.participants) === hash(participants);
    const key = (source:string,phase:string) => "transfer:"+hash([project,source,id,phase]);
    async function apply(registry: Registry, snap: Snapshot, phase: string, state: State) {
      const kind = "transfer:"+phase;
      const attempt = phase==="drain" || phase==="abort" ? phase+":"+snap.version : phase;
      const outcome = await registry.apply({project,id:key(registry.source,attempt),kind,expectedVersion:snap.version,
        inputDigest:hash({kind,transfer,before:snap.digest,state}),payload:{state}});
      if (outcome.status !== "READY") throw Error();
      return outcome;
    }
    let next = await target.read(project);
    if (next.protocol !== 3) throw new Refused("LEGACY_REGISTRY");
    if (target.supportsV3Snapshot !== true) throw Error();
    if (next.version) checkRegistryState(next);
    if (next.version && !matches(next.state)) throw new Refused("TARGET_IN_USE");
    if (next.state.phase === "active") {
      const saved = next.operations[key(scope,"activate")];
      if (!saved) throw Error();
      return {...saved,operationId:id};
    }

    async function abortDrain(snapshots: Snapshot[]) {
      if (next.version || !snapshots.every(({state}) => state.phase === "active" ||
          state.phase === "drain" && matches(state))) return;
      await settle(snapshots.map(async (snapshot,i) => {
        if (snapshot.state.phase !== "drain") return;
        const {transfer:pending,...state} = snapshot.state;
        if (pending.previous) state.transfer = pending.previous;
        await apply(sources.get(participants[i]!)!,snapshot,"abort",{...state,phase:"active"});
      }));
    }

    // До первого drain проверяем весь список, включая привязки рабочих копий.
    const probes = await settle(participants.map(async source => {
      const registry = sources.get(source);
      if (!registry) throw Error();
      const snapshot = await registry.read(project);
      if (snapshot.protocol !== 3) throw new Refused("LEGACY_REGISTRY");
      checkRegistryState(snapshot);
      if (snapshot.operations[cancelledTransfer(project,snapshot.scope,id)]) throw new Refused("TRANSFER_CANCELLED");
      if (snapshot.state.draftsOnly) throw new Refused("INCOMPATIBLE_REGISTRY");
      if (registry.supportsV3Snapshot !== true) throw Error();
      if (snapshot.state.phase !== "active" && !matches(snapshot.state)) throw new Refused("TRANSFER_CONFLICT");
      return {registry,snapshot};
    }));
    switchBindings(input,probes,true);
    const drained = await settle(probes.map(async ({registry,snapshot}) => {
      if (snapshot.state.phase === "active") {
        const previous = snapshot.state.transfer;
        await apply(registry,snapshot,"drain",{...snapshot.state,phase:"drain",
          transfer:previous ? {...transfer,previous} : transfer});
        snapshot = await registry.read(project);
      }
      if (!matches(snapshot.state)) throw new Refused("TRANSFER_CONFLICT");
      if (snapshot.state.assignments.length || Object.keys(snapshot.state.open).length)
        throw new Refused("DRAIN_REQUIRED");
      return {registry,snapshot};
    }));
    // После остановки наборы уже не меняются, а заморозку отменить нельзя.
    const snapshots = drained.map(({snapshot}) => snapshot);
    try {
      // Проверяем также основы, перенесённые строки и ID операций.
      // После freeze заново соберём историю с записями самой заморозки.
      merge(drained);
    } catch (error) {
      if (error instanceof Refused) await abortDrain(snapshots);
      throw error;
    }
    // Первый источник в детерминированном порядке разрешает гонку
    // freeze с отменой. Остальные замораживаем лишь после его подтверждения.
    const freeze = async ({registry,snapshot}: Frozen) => {
      if (snapshot.state.phase === "drain") {
        await apply(registry,snapshot,"freeze",{...snapshot.state,phase:"freeze"});
        snapshot = await registry.read(project);
      }
      if (!matches(snapshot.state) || snapshot.state.phase !== "freeze") throw Error();
      return {registry,snapshot};
    };
    const first = await freeze(drained[0]!);
    const frozen = [first, ...await settle(drained.slice(1).map(freeze))];
    const manifest = Object.fromEntries(frozen.map(({registry:r,snapshot:s})=>
      [r.source,{version:s.version,digest:s.digest}]));
    const state = {...merge(frozen),phase:"import",transfer:{...transfer,manifest,protocol:3}};
    if (!next.version) {
      await apply(target,next,"import",state);
      next = await target.read(project);
    }
    if (next.protocol!==3 || hash(next.state) !== hash(state)) throw Error();
    switchBindings(input,frozen);
    for (const {registry,snapshot} of frozen)
      if ((await registry.read(project)).digest !== snapshot.digest) throw Error();
    const outcome = await apply(target,next,"activate",{...state,phase:"active"});
    return {...outcome,operationId:id};
  } catch (e) {
    return {scope,operationId:id,version:0,status:e instanceof Refused?"BLOCKED":"UNKNOWN",
      reasons:[e instanceof Refused?e.message:"TRANSFER_INCOMPLETE"]};
  }
}
