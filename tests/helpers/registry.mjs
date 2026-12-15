import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { emptySnapshot, transition } from "../../dist/core/registry.js";
import { checkedRegistry } from "../../dist/storage/registry.js";

export class MemoryRegistry {
  protocol = 1;
  supportsV3Snapshot = true;
  snapshots = new Map();
  constructor(source = "test") { this.source = source; }
  snapshot(project) { return this.snapshots.get(project) ?? emptySnapshot(project, this.source + ":" + project); }
  async read(project) { return structuredClone(this.snapshot(project)); }
  async apply(op) {
    const {snapshot, outcome} = transition(this.snapshot(op.project), op);
    this.snapshots.set(op.project, snapshot);
    return structuredClone(outcome);
  }
  async lookup(project, id) { return structuredClone(this.snapshot(project).operations[id] ?? null); }
}

export function operation(id, version = 0, project = "p") {
  return {project, id, expectedVersion:version, kind:"claim",
    inputDigest:createHash("sha256").update(id).digest("hex"),
    payload:{state:{counter:version+1,history:[id]},result:{assignmentVersion:version+1}}};
}

export async function contract(adapter) {
  const registry = checkedRegistry(adapter);
  const a = operation("a"), b = operation("b");
  assert.equal(await registry.lookup("p", "a"), null);
  const outcomes = await Promise.all([registry.apply(a), registry.apply(b)]);
  assert.equal(outcomes.filter(o => o.status === "READY").length, 1);
  const winner = outcomes.findIndex(o => o.status === "READY");
  const op = [a,b][winner];
  assert.deepEqual(outcomes[1-winner].reasons, ["VERSION_CONFLICT"]);
  assert.equal(await registry.lookup("p", [a,b][1-winner].id), null);
  const first = await registry.lookup("p", op.id);
  assert.deepEqual(first, outcomes[winner]);
  assert.equal(first.assignmentVersion, 1);
  assert.equal(first.inputDigest, op.inputDigest);
  assert.equal(first.kind, "claim");
  first.assignmentVersion = 42;
  op.payload.state.history.push("mutated");
  const saved = await registry.read("p");
  assert.deepEqual(saved.state, {counter:1,history:[op.id]});
  saved.state.counter = 99;
  assert.equal((await registry.read("p")).state.counter, 1);
  assert.equal((await registry.apply({...op,inputDigest:"0".repeat(64)})).status, "BLOCKED");
  assert.equal((await registry.apply({...op,kind:"release"})).status, "BLOCKED");
  assert.equal((await registry.apply(operation("next",1))).version,2);
  assert.deepEqual(await registry.apply(operation(op.id)), outcomes[winner]);
  assert.equal((await registry.read("p")).version,2);
}
