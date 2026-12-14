import type { Outcome, Registry, Snapshot } from "../core/registry.js";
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

function merge(frozen: Frozen[]) {
  const sources = frozen.map(({snapshot}) => snapshot.state);
  const first = sources[0]!;
  const all = (field: string) => [...new Set(sources.flatMap(s=>s[field]))];
  const migrated = all("migrated"), tracked = all("tracked");
  const legacy = Object.fromEntries(Object.entries(first.legacy).filter(([id,entry]) =>
    !migrated.includes(id) && !tracked.includes(id) &&
    sources.every(s => Object.hasOwn(s.legacy,id) && hash(s.legacy[id]) === hash(entry))));
  function agree(rows: State[]) {
    const seen = new Map<string,unknown>();
    for (const row of rows) for (const [id,value] of Object.entries(row)) {
      if (seen.has(id) && hash(seen.get(id)) !== hash(value)) throw new Refused("CONFLICTING_HISTORY");
      seen.set(id,value);
    }
    return Object.fromEntries(seen);
  }
  const imported = agree(frozen.flatMap(({snapshot:s}) => [s.state.imported ?? {},s.operations]));
  const bases = agree(sources.map(s=>s.bases));
  const migratedRows = agree(sources.map(s=>s.migratedRows ?? {}));
  const counters = new Map<string,number>();
  for (const s of sources) {
    if (s.mode !== first.mode || !["declared","verified"].includes(s.mode)) throw new Refused("MODE_CONFLICT");
    for (const [key,value] of Object.entries<number>(s.counters))
      counters.set(key,Math.max(value,counters.get(key) ?? 0));
  }
  return {project:first.project,mode:first.mode,legacy,migrated,tracked,migratedRows,imported,bases,
    clones:all("clones"),history:sources.flatMap(s=>s.history),counters:Object.fromEntries(counters),
    open:{},assignments:[]};
}

function switchBindings(input: TransferRequest, frozen: Frozen[], mode: string) {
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
    const clone = gitIdentity(root).clone;
    if (expected.get(clone) !== source) throw Error();
    expected.delete(clone);
    const previous = readBinding(root);
    const external = !target.source.startsWith("local:");
    if (!previous?.active || previous.mode !== mode || previous.project !== project ||
        ![source,target.source].includes(previous.source) ||
        (!external && localRegistry(root,project).source !== target.source)) throw Error();
    return {root,previous,next:{...previous,source:target.source,external}};
  });
  if (expected.size) throw Error();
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
      const outcome = await registry.apply({project,id:key(registry.source,phase),kind,expectedVersion:snap.version,
        inputDigest:hash({kind,transfer,before:snap.digest,state}),payload:{state}});
      if (outcome.status !== "READY") throw Error();
      return outcome;
    }
    let next = await target.read(project);
    if (next.version && !matches(next.state)) throw new Refused("TARGET_IN_USE");
    if (next.state.phase === "active") {
      const saved = next.operations[key(scope,"activate")];
      if (!saved) throw Error();
      return {...saved,operationId:id};
    }

    // Доступные источники останавливаем и при отказе одного участника.
    const results = await Promise.allSettled(participants.map(async source => {
      const registry = sources.get(source);
      if (!registry) throw Error();
      let snapshot = await registry.read(project);
      if (!snapshot.version || snapshot.state.project !== project) throw Error();
      if (snapshot.state.phase === "active") {
        await apply(registry,snapshot,"drain",{...snapshot.state,phase:"drain",transfer});
        snapshot = await registry.read(project);
      }
      if (!matches(snapshot.state)) throw new Refused("TRANSFER_CONFLICT");
      if (snapshot.state.assignments.length || Object.keys(snapshot.state.open).length)
        throw new Refused("DRAIN_REQUIRED");
      if (snapshot.state.phase === "drain") {
        await apply(registry,snapshot,"freeze",{...snapshot.state,phase:"freeze"});
        snapshot = await registry.read(project);
      }
      if (!matches(snapshot.state) || snapshot.state.phase !== "freeze") throw Error();
      return {registry,snapshot};
    }));
    const frozen = results.map(result=>{
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    const manifest = Object.fromEntries(frozen.map(({registry:r,snapshot:s})=>
      [r.source,{version:s.version,digest:s.digest}]));
    const state = {...merge(frozen),phase:"import",transfer:{...transfer,manifest}};
    if (!next.version) {
      await apply(target,next,"import",state);
      next = await target.read(project);
    }
    if (hash(next.state) !== hash(state)) throw Error();
    switchBindings(input,frozen,state.mode);
    for (const {registry,snapshot} of frozen)
      if ((await registry.read(project)).digest !== snapshot.digest) throw Error();
    const outcome = await apply(target,next,"activate",{...state,phase:"active"});
    return {...outcome,operationId:id};
  } catch (e) {
    return {scope,operationId:id,version:0,status:e instanceof Refused?"BLOCKED":"UNKNOWN",
      reasons:[e instanceof Refused?e.message:"TRANSFER_INCOMPLETE"]};
  }
}
