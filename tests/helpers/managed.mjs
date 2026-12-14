import assert from "node:assert/strict";
import { project } from "./packed.mjs";
import { sections } from "./sections.mjs";
import { createPlanStage } from "../../dist/index.js";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
export const request = (overrides={})=>({actor:"alice",operationId:randomUUID(),...overrides});
export function ready(out) { assert.equal(out.status,"READY",JSON.stringify(out)); return out; }
export function setup(options={}) {
  const f=project("strict","local");
  appendFileSync(join(f.cwd,".planstage/config.yaml"),
    "\ncomposition:\n  projectId: repo\n  actors: {alice: agent, bob: agent, joe: human}\n  presets:\n    batch:\n      execution: {mode: parallel, maxParallel: 3}\n");
  const api=createPlanStage({root:f.cwd,...options});
  return {...f,api,m:api.managed,root:f.cwd};
}
export async function connect(m,mode="declared") {
  const input=request({mode,project:"repo"});
  const preview=ready(await m.enroll({...input,dryRun:true}));
  return ready(await m.enroll({...input,digest:preview.digest}));
}
export async function draft(m,overrides={}) {
  const data=sections(2);
  data.stages=data.stages.replace("| ST-01 | 1","| Нет | 1");
  const c=ready(await m.createComposed(request({name:"Clock",slug:"clock",issue:"TEST-1",base:"main",
    composition:{preset:"batch"},stageFiles:{"ST-01":["a.ts"],"ST-02":["b.ts"]},sections:data,...overrides})));
  return {plan:c.id,revision:c.localRevision};
}
