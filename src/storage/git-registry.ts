import { checkConnection, checkSnapshot, emptySnapshot, protocol, transition, unavailable,
  type Registry, type Snapshot } from "../core/registry.js";
import { identityWithoutMigration, legacyWriteBlocked } from "./transactions.mjs";
import { snapshotDigest, type JsonValue } from "../core/delivery.js";
import { changeSlot, gitIdentity, hash, hasLocalSnapshot, loadSlot, marker, slot } from "./git-files.mjs";

export { gitIdentity };
export interface Binding {
  project: string; source: string; format?: 3; mode?: "declared" | "verified"; active: boolean; external: boolean;
  [key: string]: unknown;
}
const digest = (o: unknown) => snapshotDigest(o as JsonValue);
type Identity = ReturnType<typeof gitIdentity>;

function bindingValue(identity: Identity, raw: any): Binding | null {
  if (raw === null) return null;
  const {binding,checksum} = raw;
  if (!binding || typeof binding.project !== "string" || !binding.project.trim() ||
      typeof binding.source !== "string" || !binding.source.trim() || binding.source.includes("\0") ||
      binding.project.includes("\0") || (binding.format === undefined
        ? !["declared","verified"].includes(binding.mode)
        : binding.format !== 3 || Object.hasOwn(binding,"mode")) ||
      typeof binding.active !== "boolean" || typeof binding.external !== "boolean" ||
      checksum !== digest([identity.clone,binding])) throw Error("Проверьте привязку проекта");
  return binding;
}

export function readBinding(root: string) {
  if (!marker(root)) return null;
  return readGitState(root).binding;
}

export function readGitState(root: string, checkMigration = false) {
  const identity = checkMigration ? identityWithoutMigration(root) : gitIdentity(root);
  const binding = bindingValue(identity,loadSlot(slot(identity,identity.location,true)));
  return {identity,binding};
}

export function writeBinding(root: string, next: Binding, expected: Binding | null): void {
  const identity = gitIdentity(root);
  changeSlot(root,slot(identity,identity.location,true),(raw: unknown) => {
    const current = bindingValue(identity,raw);
    if (next.format !== 3 || current && current.format !== 3) throw Error("LEGACY_REGISTRY");
    if (digest(current) !== digest(expected) || current && current.project !== next.project)
      throw Error("Изменилась привязка проекта");
    const value = {binding:next,checksum:digest([identity.clone,next])};
    bindingValue(identity,value);
    return {value};
  });
}

function decode(raw: Snapshot | null, project: string, source: string) {
  const snapshot = raw === null ? emptySnapshot(project,source) : checkSnapshot(raw,project);
  if (snapshot.scope !== source) throw Error("Проверьте область реестра");
  return snapshot;
}

export function localSnapshot(root: string, project: string) {
  const identity = gitIdentity(root);
  return decode(loadSlot(slot(identity,project)),project,localSource(identity,project));
}

function localSource(identity: Identity, project: string) {
  return "local:" + hash(JSON.stringify([identity.clone,project]));
}

export function localRegistry(root: string, projectId: string): Registry {
  const identity = gitIdentity(root);
  const source = localSource(identity,projectId);
  const entry = slot(identity,projectId);
  const check = (project: string) => {
    if (project !== projectId || gitIdentity(root).clone !== identity.clone)
      throw Error("Неверный проект или рабочая копия");
  };
  const read = async (project: string) => { check(project); return decode(loadSlot(entry),projectId,source); };
  return {
    source,protocol,read,supportsV3Snapshot:true,
    async lookup(project,id) {
      const {operations} = await read(project);
      return Object.hasOwn(operations,id) ? operations[id]! : null;
    },
    async apply(op) {
      try {
        check(op.project);
        return changeSlot(root,entry,(raw: Snapshot | null) => {
          if (legacyWriteBlocked(root))
            return {value:raw,result:{...unavailable(op,source),status:"BLOCKED",reasons:["MIGRATION_REQUIRED"]}};
          const current = decode(raw,projectId,source);
          const binding = readBinding(root);
          if (!binding && !current.version && hasLocalSnapshot(identity)) throw Error("REGISTRY_UNAVAILABLE");
          if (binding && !binding.active) {
            const intent = binding.intent as {operation?: string} | undefined;
            if (op.kind !== "init" || !intent || digest(op) !== intent.operation)
              throw Error("INIT_PENDING");
          }
          if (binding && current.version) checkConnection(current,binding,identity.clone);
          if (binding?.project === projectId && binding.format !== 3)
            return {value:raw,result:{...unavailable(op,source),status:"BLOCKED",reasons:["LEGACY_REGISTRY"]}};
          const importing = !current.version && op.kind === "transfer:import" &&
            op.payload.state.phase === "import" && op.payload.state.transfer?.target === source;
          if (!importing && (binding || current.state.clones)) {
            if (!binding || binding.project !== projectId || binding.source !== source ||
                binding.active && !current.version || !binding.active && op.kind !== "init")
              throw Error("REGISTRY_UNAVAILABLE");
          }
          const {snapshot,outcome} = transition(current,op);
          return {value:snapshot === current ? raw : snapshot,result:outcome};
        });
      } catch {
        return unavailable(op,source);
      }
    },
  };
}
