import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { coordination, localV2 } from "../helpers/coordination.mjs";

test("Внешний ESM-клиент использует те же вызовы в TypeScript и JavaScript", async () => {
  const { cwd, run, create } = await localV2();
  run(create);
  const client = `
import { createPlanStage, createPlanflow } from "planstage";
const api = createPlanStage({ root: "." });
const plans = api.list();
const {revision} = api.read("timer", "goal");
if (plans.length !== 1 || !api.validate("timer").errors.length) throw Error("draft");
if (createPlanflow({root:"."}).read("timer","goal").revision !== revision) throw Error("alias");
const result = await api.write("timer", {section:"goal", input:"Пример", revision, dryRun:true});
const next = await api.next("timer");
const draft = await api.create({ name:"Demo", slug:"demo", issue:"T", dryRun:true });
`;
  writeFileSync(join(cwd, "client.mjs"), client);
  execFileSync(process.execPath, ["client.mjs"], { cwd });
  writeFileSync(join(cwd, "client.mts"), client + `
import type { PlanGraph, CatalogEvidence, PlanStrategy, DeliveryOptions, EpicResult } from "planstage";
import {migrateDelivery,verifyDeliveryBoundary,type CatalogPlan,type MigrationReport} from "planstage";
const direct: PlanStrategy={delivery:"mr",target:"next"};
const catalog: CatalogPlan[]=api.list();
const destination:string|undefined=catalog[0].deliveryPolicy?.stageTarget;
const inspectMigration=(root:string):MigrationReport=>migrateDelivery(root,{inventory:true});
const withHooks=createPlanStage({root:".",hooks:{classify:path=>path.endsWith(".md")?"docs":null}});
const policy: PlanStrategy = {delivery:"commit",target:"main",epic:"epic/test",epicMerge:"mr"};
const created = await api.create({ name:"Demo",slug:"demo",issue:"T",...policy });
if (!("status" in created)) {
  const strategy: PlanStrategy | undefined = created.strategy;
}
if (!draft.id) throw Error("missing id");
const proof: DeliveryOptions = {epicRequest:{number:1,head:"a",base:"b",merged:"c",target:"main"}};
const plansProof: CatalogEvidence = {byPlan:{[draft.id]:proof}};
api.verifiedNext(undefined,plansProof);
const epic: EpicResult | undefined = (await api.acceptance(draft.id,proof)).epic;
// @ts-expect-error a direct strategy cannot require epic integration
const invalid: PlanStrategy = {delivery:"commit",target:"main",epicMerge:"git"};
// @ts-expect-error a final MR needs the merge SHA
const missing: DeliveryOptions = {epicRequest:{number:1,head:"a",base:"b",target:"main"}};
const verification: Promise<import("planstage").VerificationReport> = api.verifyChange("timer");
const graph: Promise<PlanGraph> = api.graph("timer");
const id: string = draft.id;
if ("status" in result) {
  const stamp: string|undefined = result.localRevision;
} else {
  const stamp: string = result.revision;
}
const command = {actor:"bob",operationId:"retry"};
const edit = await api.write(id,{revision,section:"stages",input:"...",stage:"ST-01",assignmentVersion:1,...command});
const migrated = await api.migrate(id,{revision,to:"directory",actor:"bob",operationId:"migrate"});
const transitioned = await api.transition(id,"block",{revision,reason:"blocked",actor:"bob",operationId:"block"});
const completed = await api.complete(id,{revision,evidence:proof,reason:"done",dryRun:false,previewDigest:"x",actor:"bob",operationId:"finish"});
const managed = await api.create({name:"New",slug:"new",issue:"T",actor:"bob",operationId:"new",schemaVersion:4});
if ("status" in managed) {
  const revision: string | undefined = managed.localRevision;
  const operation: string | undefined = managed.operationId;
}
const context = api.context(id,"ST-01",{revision,actor:"alice",eligibilityDigest:"x"});
// @ts-expect-error a managed context needs awaiting
context.step;
const resolved = await context;
const localRevision: string | undefined = resolved.revision;
const stageId: string | undefined = resolved.step?.id;
// @ts-expect-error context step has a known shape
resolved.step?.unknownField();
// @ts-expect-error context is typed after await
resolved.unknownField();
// @ts-expect-error role provider was removed
createPlanStage({root:".",authority:{}});
// @ts-expect-error enrollment moved to init
api.managed.enroll({});
// @ts-expect-error old protocols cannot be upgraded
api.managed.upgrade({});
// @ts-expect-error recovery requires a previous operation
api.managed.recover({plan:id});
// @ts-expect-error new v3 documents are unsupported
api.create({name:"Old",slug:"old",issue:"T",schemaVersion:3});
const step: string|null = next.next;
// @ts-expect-error numeric key
api.read(1, "goal");
// @ts-expect-error missing revision
api.write("timer", {section:"goal", input:"text"});
// @ts-expect-error numeric key
api.next(1);
// @ts-expect-error missing slug
api.create({name:"Oops", issue:"T"});
// @ts-expect-error stage mode needs a stage
api.validate("timer", {mode:"stage"});
`);
  try {
    execFileSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "--strict", "--noEmit",
      "--target", "es2022", "--module", "nodenext", "client.mts"], { cwd });
  } catch (error) { throw Error(error.stdout.toString()); }
});

import assert from "node:assert/strict";
import { ready } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";

test("Верхний уровень API сохраняет операцию, исполнителя и редакцию", async () => {
  const {api,m}=await coordination();
  const input={name:"Clock",slug:"clock",issue:"T-1",sections:sections(1),actor:"alice",operationId:"new-plan"};
  const created=ready(await api.create(input));
  assert.equal(created.operationId,input.operationId);
  assert.equal(created.actor,input.actor);
  assert.deepEqual(await api.create(input),created);
  const plan=created.id;
  assert.equal(created.localRevision,api.locate(plan).revision);
  ready(await m.publishBasis({plan,revision:created.localRevision}));
  const stage="ST-01";
  const {assignmentVersion}=ready(await m.claim({plan,stage,actor:"alice"}));
  const options={stage,assignmentVersion,revision:created.localRevision,section:"stages",
    input:api.model(plan).plan.sections.stages.replace("Pending","In progress")};
  assert.equal((await api.write(plan,{...options,actor:"bob"})).status,"BLOCKED");
  const changed=ready(await api.write(plan,{...options,actor:"alice",operationId:"edit-stage"}));
  assert.equal(changed.operationId,"edit-stage");
  assert.equal(changed.actor,"alice");
  assert.equal(changed.localRevision,api.locate(plan).revision);
  assert.notEqual(changed.localRevision,options.revision);
  for (const [operationId,result] of [
    ["move",()=>api.migrate(plan,{operationId:"move",to:"directory",revision:changed.localRevision})],
    ["block",()=>api.transition(plan,"block",{operationId:"block",reason:"later",revision:changed.localRevision})],
    ["finish",()=>api.complete(plan,{operationId:"finish",evidence:{},reason:"end",revision:changed.localRevision,dryRun:false,previewDigest:"0".repeat(64)})],
  ]) {
    const out=await result();
    assert.equal(out.operationId,operationId);
    assert.equal(out.status,"BLOCKED");
    assert.deepEqual(out.reasons,[operationId==="move" ? "MANAGED_ONLY" : "ACTIVE_ASSIGNMENTS"]);
  }
  assert.equal(api.locate(plan).revision,changed.localRevision);
});
