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
import {startUI,type Planning,type CandidateInput,type Brief} from "planstage";
import {createGitlabProvider} from "planstage";
async function inspectReview(result: {deliveryReview?: unknown}) {
  const provider = createGitlabProvider({project:"https://git.example.test/team/project"});
  const request = {number:2, target:"main", base:"base", head:"head", merged:"merged"};
  const checked = await provider.inspect(request, true, true, result.deliveryReview);
  const reviewer: number | undefined = checked.approver;
  const approved: string | undefined = checked.approvalHead;
  const inherited: number | undefined = checked.inheritedReview?.reviewer;
}
const planning:Planning=api.planning;
const planFromChat=async (brief:Brief,input:CandidateInput)=>{
  const consent=await planning.preview(brief);
  if(consent.status!=="READY") return;
  const {requestId,digest}=consent.value;
  // @ts-expect-error Desktop permissions must be accepted explicitly
  await planning.send({requestId,digest});
  await planning.send({requestId,digest,acceptDesktopPermissions:true});
  const result=await planning.previewCandidate(requestId,input);
  if(result.status==="READY" && result.value.state==="candidate" && result.value.canCreate){
    // @ts-expect-error writing requires a candidate digest
    await planning.create(requestId,input);
    return planning.create(requestId,{...input,digest:result.value.digest});
  }
};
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
import { installed } from "../helpers/scenario.mjs";
import { planningFixture } from "../helpers/planning.mjs";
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

async function installedPlanning(schema="strict") {
  const {createPlanStage}=await installed();
  const f=await planningFixture({external:true});
  const restart=()=>createPlanStage({root:f.root,...f.options});
  const api=restart(), {planning}=api;
  await api.workspace.selectActor("alice");
  f.respond(ready(await planning.cliCapabilities()));
  const {requestId,digest}=ready(await planning.preview(f.brief)).value;
  ready(await planning.send({requestId,digest,acceptDesktopPermissions:true}));
  f.desktop.match();
  const data=Object.fromEntries(api.builder.sections({schema,type:"feature"})
    .filter(x=>x.id!=="passport").map(({id})=>[id,f.candidate.sections[id]??"Описание"]));
  if (schema==="enterprise") {
    data.checks="| CHECK-01 | Время | FR-01 | US-01 | ST-01 | Запланировано |\n\n- [ ] CHECK-01: Время\n- Статус — Запланировано";
    data.details="CHECK-01. Протокол ожидается.";
  }
  const candidate={...f.candidate,sections:data,composition:{schema,strategy:{delivery:"commit",target:"main"}}};
  const input={constraints:f.brief.constraints,candidate};
  const preview=async(patch={})=>ready(await planning.previewCandidate(requestId,
    {...input,candidate:{...candidate,sections:{...data,...patch}}})).value;
  const create=async()=>{
    const view=await preview();
    assert.equal(view.canCreate,true,JSON.stringify(view));
    return planning.create(requestId,{...input,digest:view.digest});
  };
  return {...f,api,restart,requestId,preview,create};
}

for (const schema of ["strict","enterprise"])
test("Установленный пакет сохраняет связь с задачей в "+schema,async()=>{
  const f=await installedPlanning(schema);
  if(schema==="strict") {
    const complete=sections(1,f.git("rev-parse","HEAD"));
    for(const [key,reason] of [["stages","STAGE_RESULT"],["checks","CHECK_RESULT"]]) {
      const view=await f.preview({[key]:complete[key]});
      assert.equal(view.canCreate,false);
      assert.ok(view.restrictions.includes(reason));
      assert.ok(!("digest" in view));
    }
    assert.deepEqual(ready(await f.api.managed.operations()).operations,[]);
  }
  const {id:plan,revision,linked}=ready(await f.create()).value;
  assert.equal(linked,true);
  const api=f.restart();
  const saved=api.locate(plan);
  assert.equal(saved.revision,revision);
  const parsed=api.resolveDocument(saved.text).parsed.plan;
  assert.equal(parsed.schema,schema);
  if(schema==="enterprise") assert.ok(parsed.sections.passport.split("\n").includes("- **Связано:** TEST-1"));
  else assert.equal(parsed.sections.goal,"Связь — TEST-1\n\nПауза");
  if(schema==="strict") {
    ready(await api.managed.publishBasis({plan,revision}));
    const target={plan,stage:"ST-01",intent:"implement",mode:"single"};
    assert.deepEqual((await api.codex.preview(target)).reasons,["CODEX_BUSY"]);
    assert.deepEqual(ready(await api.managed.assignments({})).assignments,[]);
    Object.assign(f.desktop.history[0],{status:"completed",completedAt:Date.now()});
    const {requestId,digest}=ready(await api.codex.preview(target)).value;
    f.desktop.read=async id=>({id,cwd:f.root,status:{type:"active"}});
    assert.equal((await api.codex.send({requestId,digest,acceptDesktopPermissions:true})).status,"BLOCKED");
    assert.deepEqual(ready(await api.managed.assignments({})).assignments,[]);
    assert.deepEqual(f.desktop.calls,["create","open","enqueue"]);
  }
});

test("Установленный пакет восстанавливает запись после смены выбора при закрытии",async()=>{
  const f=await installedPlanning();
  const apply=f.registry.apply.bind(f.registry);
  let closed;
  f.registry.apply=async op=>{
    const outcome=await apply(op);
    if(op.kind==="builderCreate") {
      closed=op;
      await f.api.workspace.selectActor("bob");
    }
    return outcome;
  };
  assert.equal((await f.create()).status,"UNKNOWN");
  assert.ok(closed);
  const snapshot=await f.registry.read("repo");
  assert.equal(snapshot.operations[closed.id].applied,true);
  assert.notEqual((await f.restart().planning.reconcileCreation(f.requestId)).status,"READY");
  await f.api.workspace.selectActor("alice");
  const api=f.restart();
  assert.equal(ready(await api.planning.reconcileCreation(f.requestId)).value.linked,true);
  assert.deepEqual(await f.registry.read("repo"),snapshot);
  assert.equal(api.list().length,1);
});

test("Установленный пакет исключает позднюю регистрацию после сверки",async()=>{
  const f=await installedPlanning();
  const apply=f.registry.apply.bind(f.registry);
  let delayed;
  f.registry.apply=async op=>{delayed=op; throw Error("timeout");};
  assert.equal((await f.create()).status,"UNKNOWN");
  assert.equal(delayed.kind,"open");
  f.registry.apply=apply;
  const api=f.restart();
  const out=ready(await api.planning.reconcileCreation(f.requestId)).value;
  assert.equal(out.reason,"NOT_APPLIED");
  assert.deepEqual((await apply(delayed)).reasons,["VERSION_CONFLICT"]);
  assert.deepEqual(api.list(),[]);
  assert.deepEqual((await f.registry.read("repo")).state.open,{});
});
