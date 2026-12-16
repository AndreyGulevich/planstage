import { actorId } from "../core/composition.js";
import { worktreeKey, actorSlot, marker, changeSlot, loadSlot } from "../storage/git-files.mjs";
import { gitIdentity } from "../storage/git-registry.js";
import { hash } from "./enroll.mjs";

/** @typedef {{actor:string, source:"explicit"|"selected"|"worktree"|"local"}} Actor */

const identityKey = identity => [identity.clone, ...worktreeKey(identity)];
const checksum = (identity, actor) => hash([identityKey(identity), actor]);

export const actorHint = "Выберите или явно укажите ID исполнителя из справочника проекта.";

/**
 * @param {{root:string,check:()=>void,storage?:object}} base
 * @param {string} [explicit]
 * @returns {Actor}
 */
export function resolveActor(base, explicit) {
  if (explicit !== undefined) {
    base.check();
    if (!actorId(explicit)) throw Error("ACTOR_REQUIRED");
    return { actor:explicit, source:"explicit" };
  }
  const { root, storage } = base;
  const combined = storage?.root===root && storage.checkRules===base.check && storage.checkIdentity;
  if (!combined || !marker(root)) {
    base.check();
    if (!marker(root)) return { actor:"local", source:"local" };
  }
  const identity = combined ? combined() : gitIdentity(root);
  try {
    const saved = loadSlot(actorSlot(identity));
    if (saved !== null) {
      if (!actorId(saved.actor) || saved.checksum !== checksum(identity,saved.actor))
        throw Error();
      return { actor:saved.actor, source:"selected" };
    }
  } catch {
    throw Error("ACTOR_SELECTION_INVALID");
  }
  return { actor:"wt-"+hash(identityKey(identity)).slice(0,24), source:"worktree" };
}

/**
 * @param {{root:string,check:()=>void}} base
 * @param {string} actor
 * @returns {Actor}
 */
export function selectActor(base, actor) {
  const selected = resolveActor(base, actor);
  if (selected.source !== "explicit") throw Error("ACTOR_REQUIRED");
  const { root } = base;
  if (!marker(root)) return selected;
  const identity = gitIdentity(root);
  changeSlot(root,actorSlot(identity),() => {
    base.check();
    return { value:{actor,checksum:checksum(identity,actor)} };
  });
  return { actor, source:"selected" };
}

export function actorContext(base, explicit) {
  const { actor, source } = resolveActor(base, explicit);
  const actorDigest = hash([source, actor]);
  function guardActor() {
    // Явное переопределение не зависит от сохранённого выбора.
    if (source === "explicit") return;
    const current = resolveActor(base);
    if (hash([current.source,current.actor]) !== actorDigest) throw Error("ACTOR_CHANGED");
  }
  return {actor, actorSource:source, actorDigest, guardActor};
}

export function actorEnvironment(env, selected) {
  return {...env,...selected,guard() {
    env.guard();
    selected.guardActor();
  }};
}
