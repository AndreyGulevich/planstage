import assert from "node:assert/strict";
import { legacyProject } from "./packed.mjs";
import { sections } from "./sections.mjs";
import { createPlanStage } from "../../dist/index.js";
import { randomUUID } from "node:crypto";
import { configure, seedRegistry } from "./coordination.mjs";
const fixtures = new WeakMap();
export const request = (overrides={})=>({actor:"alice",operationId:randomUUID(),...overrides});
export function ready(out) { assert.equal(out.status,"READY",JSON.stringify(out)); return out; }
export function setup(options={}) {
  const f=legacyProject("strict","local");
  const root=f.cwd;
  configure(root);
  const api=createPlanStage({root,...options});
  fixtures.set(api.managed,{root,registry:options.registry});
  return {...f,api,m:api.managed,root};
}
export async function connect(m,fixture=fixtures.get(m)) {
  const {root,registry}=fixture;
  const plans=createPlanStage({root}).list();
  const legacy=Object.fromEntries(plans.filter(p=>p.schemaVersion===2).map(p=>[p.id,{path:p.path,scope:p.scope}]));
  return seedRegistry(root,registry,Object.keys(legacy).length?{legacy}:{});
}
export async function draft(m,overrides={}) {
  const data=sections(2);
  data.stages=data.stages.replace("| ST-01 | 1","| Нет | 1");
  const c=ready(await m.createComposed(request({name:"Clock",slug:"clock",issue:"TEST-1",base:"main",
    composition:{preset:"batch"},stageFiles:{"ST-01":["a.ts"],"ST-02":["b.ts"]},sections:data,...overrides})));
  return {plan:c.id,revision:c.localRevision};
}
