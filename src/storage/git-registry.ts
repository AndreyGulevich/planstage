import { checkSnapshot, emptySnapshot, protocol, transition, unavailable,
  type Registry, type Snapshot } from "../core/registry.js";
import { snapshotDigest, type JsonValue } from "../core/delivery.js";
import { backupSnapshot, changeSlot, gitIdentity, hash, loadSlot, marker, slot } from "./git-files.mjs";

export { gitIdentity };
export interface Binding {
  project: string; source: string; mode: "declared" | "verified"; active: boolean; external: boolean;
  [key: string]: unknown;
}
const digest = (o: unknown) => snapshotDigest(o as JsonValue);
type Identity = ReturnType<typeof gitIdentity>;

function bindingValue(identity: Identity, raw: any): Binding | null {
  if (raw === null) return null;
  const {binding,checksum} = raw;
  if (!binding || typeof binding.project !== "string" || !binding.project.trim() ||
      typeof binding.source !== "string" || !binding.source.trim() || !["declared","verified"].includes(binding.mode) ||
      typeof binding.active !== "boolean" || typeof binding.external !== "boolean" ||
      checksum !== digest([identity.clone,binding])) throw Error("Проверьте привязку проекта");
  return binding;
}

export function readBinding(root: string) {
  if (!marker(root)) return null;
  const identity = gitIdentity(root);
  return bindingValue(identity,loadSlot(slot(identity,identity.location,true)));
}

export function writeBinding(root: string, next: Binding, expected: Binding | null): void {
  const identity = gitIdentity(root);
  changeSlot(root,slot(identity,identity.location,true),(raw: unknown) => {
    const current = bindingValue(identity,raw);
    if (digest(current) !== digest(expected) || current && current.project !== next.project)
      throw Error("Изменилась привязка проекта");
    const value = {binding:next,checksum:digest([identity.clone,next])};
    bindingValue(identity,value);
    return {value};
  });
}

export function localRegistry(root: string, projectId: string): Registry {
  const identity = gitIdentity(root);
  const source = "local:" + hash(JSON.stringify([identity.clone,projectId]));
  const entry = slot(identity,projectId);
  const check = (project: string) => {
    if (project !== projectId || gitIdentity(root).clone !== identity.clone)
      throw Error("Неверный проект или рабочая копия");
  };
  const decode = (raw: Snapshot | null) => {
    const snapshot = raw === null ? emptySnapshot(projectId,source) : checkSnapshot(raw,projectId);
    if (snapshot.scope !== source) throw Error("Проверьте область реестра");
    return snapshot;
  };
  const read = async (project: string) => { check(project); return decode(loadSlot(entry)); };
  return {
    source,protocol,read,supportsV4:true,
    async lookup(project,id) {
      const {operations} = await read(project);
      return Object.hasOwn(operations,id) ? operations[id]! : null;
    },
    async apply(op) {
      try {
        check(op.project);
        return changeSlot(root,entry,(raw: Snapshot | null) => {
          const current = decode(raw);
          const {snapshot,outcome} = transition(current,op);
          if (current.version && current.protocol===1 && snapshot.protocol===2) {
            backupSnapshot(entry,current);
          }
          return {value:snapshot === current ? raw : snapshot,result:outcome};
        });
      } catch {
        return unavailable(op,source);
      }
    },
  };
}
