import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { project } from "../helpers/packed.mjs";

test("Внешний ESM-клиент использует те же вызовы в TypeScript и JavaScript", () => {
  const { cwd, run, create } = project("lightweight");
  run(create);
  const client = `
import { createPlanStage, createPlanflow } from "planstage";
const api = createPlanStage({ root: "." });
const plans = api.list();
const {revision} = api.read("timer", "goal");
if (plans.length !== 1 || !api.validate("timer").errors.length) throw Error("draft");
if (createPlanflow({root:"."}).read("timer","goal").revision !== revision) throw Error("alias");
const result = api.write("timer", {section:"goal", input:"Пример", revision, dryRun:true});
const next = await api.next("timer");
const draft = api.create({ name:"Demo", slug:"demo", issue:"T", dryRun:true });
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
const strategy: PlanStrategy | undefined = api.create({ name:"Demo",slug:"demo",issue:"T",...policy }).strategy;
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
const stamp: string = result.revision;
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
