import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlanStage, initProject, localRegistry } from "../../dist/index.js";
import { gitIdentity, writeBinding } from "../../dist/storage/git-registry.js";
import { emptyProject, legacyProject } from "./packed.mjs";
import { MemoryRegistry, operation } from "./registry.mjs";

export function markProject(root, registryFormat = 3) {
  const file = join(root, ".planstage/manifest.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({...data, registryFormat}, null, 2) + "\n");
}

export function configure(root) {
  appendFileSync(join(root, ".planstage/config.yaml"),
    "\ncomposition:\n  projectId: repo\n  actors: {alice: agent, bob: agent, joe: human}\n  presets:\n    batch:\n      execution: {mode: parallel, maxParallel: 3}\n");
}

export async function localV2() {
  const f = legacyProject("strict","local");
  configure(f.cwd);
  return {...f,root:f.cwd};
}

export async function seedRegistry(root, adapter, patch = {}) {
  const project = "repo";
  const registry = adapter ?? localRegistry(root, project);
  if (!Object.keys(patch).length) {
    markProject(root);
    const out = await initProject(root,{registry:adapter,projectId:project});
    assert.equal(out.registry.status,"READY",JSON.stringify(out.registry));
    return registry;
  }
  // Исторические смешанные установки содержат исключения legacy и документы v3.
  const snapshot = await registry.read(project);
  const op = operation("init-" + gitIdentity(root).clone, snapshot.version, project);
  op.kind = "init";
  op.payload.state = {project, phase:"active", legacy:{}, migrated:[], bases:{}, assignments:[],
    counters:{}, open:{}, history:[], tracked:[], clones:[gitIdentity(root).clone], ...patch};
  if (snapshot.version) op.payload.state = {...snapshot.state, clones:[...snapshot.state.clones,gitIdentity(root).clone]};
  assert.equal((await registry.apply(op)).status, "READY");
  markProject(root);
  writeBinding(root, {format:3, project, source:registry.source, external:!!adapter, active:true}, null);
  return registry;
}

export async function coordination({registry, external = false, ...options} = {}) {
  const f = emptyProject(), root = f.cwd;
  const adapter = registry ?? (external ? new MemoryRegistry() : undefined);
  const result = await initProject(root,{schema:"strict",provider:"local",agents:[],projectId:"repo",registry:adapter});
  assert.equal(result.registry.status,"READY",JSON.stringify(result.registry));
  configure(root);
  const store = adapter ?? localRegistry(root,"repo");
  const api = createPlanStage({root, registry:adapter, ...options});
  return {...f, root, registry:store, api, m:api.managed,
    create:["create", "--schema-version", "4", "--slug", "timer", "--name", "Таймер", "--issue", "TEST-1", "--base", "main"]};
}
