import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { legacyProject } from "../helpers/packed.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";
import { createPlanStage, resolveConfig } from "../../dist/index.js";
import { inspectPlan } from "../../dist/validation/plan.mjs";
import * as snapshots from "../../dist/validation/snapshot.mjs";
import { rules } from "../../dist/application/basis.mjs";
import { prepareComposition } from "../../dist/application/migrate-composition.js";

const ownership = { mode: "single", owner: 10 };
const coordination = { mode: "single-owner" };
const config = { coordination, composition: { required: { actors: { requireAssignment: true } } } };
const strategy = { delivery: "mr", target: "next" };
const selection = { schemaVersion: 4, strategy };
const owned = { ...selection, ownership };

function fixture() {
  const { cwd: root, create, run, git } = legacyProject("enterprise");
  const { id, path } = run(create);
  const api = createPlanStage({ root, config });
  const file = join(root, path);
  const body = fill(readFileSync(file, "utf8"), { draft: true }).split("\n---\n")[1];
  function render(composition) {
    return api.render({ id, title: "Таймер", composition }).split("\n---\n")[0] + "\n---\n" + body;
  }
  return { api, root, id, file, path, render, git };
}

test("single-owner допускается только явной настройкой enterprise с известным режимом", () => {
  const { cwd: root } = legacyProject("enterprise");
  assert.deepEqual(resolveConfig(root, config).coordination, coordination);
  for (const bad of [{}, {mode:"other"}, {...coordination, owner:10}, "single-owner"])
    assert.throws(() => resolveConfig(root, { coordination: bad }));
  assert.throws(() => resolveConfig(legacyProject("strict").cwd, config));
  assert.throws(() => createPlanStage({root}).resolveComposition(owned));
});

test("Владелец заменяет назначения только для своего v4 и виден при чтении", () => {
  const { api, root, id, file, render } = fixture();
  const text = render(owned);
  writeFileSync(file, text);
  const { plan, diagnostics } = api.parse(text);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(plan.composition.ownership, ownership);
  assert.deepEqual(plan.composition.actors, { count: "multiple", assignment: "self", requireAssignment: false });
  assert.equal(render(plan.composition), text);
  assert.deepEqual(api.status(id).ownership, ownership);
  assert.deepEqual(api.status(id,{stage:"ST-01"}).ownership, ownership);
  assert.deepEqual(inspectPlan({plan:text}).ownership, ownership);
  assert.ok(createPlanStage({root}).parse(text).diagnostics.length);
  const legacy = api.parse(render(selection)).plan;
  assert.equal(legacy.composition.actors.requireAssignment, true);
  assert.ok(!Object.hasOwn(legacy.composition,"ownership"));
  const old = resolveConfig(root,{composition:config.composition});
  assert.equal(rules({settings:old},legacy),rules({settings:resolveConfig(root,config)},legacy));
});

test("Некорректное владение и попытки обойти назначения не проходят чтение или сборку", () => {
  const { api, render } = fixture();
  for (const owner of [0, -1, 0.1, 2 ** 53, "10", null, undefined])
    assert.throws(() => render({...owned,ownership:{...ownership,owner}}));
  for (const patch of [{ownership:{owner:10}}, {ownership:{...ownership,actor:"alice"}},
    {ownership:{...ownership,mode:"shared"}}, {actors:{assignment:"planned",owners:{}}},
    {actors:{assignment:"coordinator"}}, {schema:"strict"}, {strategy:{...strategy,delivery:"commit"}}])
    assert.throws(() => render({...owned,...patch}));
  assert.throws(() => render({ownership,strategy}));
  assert.throws(() => render({...selection,actors:{requireAssignment:false}}));
  const text = render(owned);
  for (const altered of [
    text.replace("owner: 10",'owner: "10"'), text.replace("owner: 10","owner: 0"),
    text.replace("requireAssignment: false","requireAssignment: true"),
    text.replace("assignment: self","assignment: coordinator"),
    text.replace("schemaVersion: 4","schemaVersion: 3"),
    text.replace("delivery: mr","delivery: commit"),
    render(selection).replace("requireAssignment: true","requireAssignment: false")
  ]) assert.equal(api.parse(altered).plan, null);
});

test("Пересборка состава сохраняет владельца и не подменяет MR передачи", () => {
  const { api, root, id, file, render } = fixture();
  const migrate = composition => prepareComposition({api,root,settings:resolveConfig(root,config),trusted:{}},
    {plan:id,revision:api.locate(id).revision,composition},{version:1});
  writeFileSync(file, render(owned));
  assert.deepEqual(api.parse(migrate({review:{stage:"required"}}).text).plan.composition.ownership,ownership);
  assert.throws(() => migrate({ownership:{owner:20}}));
  writeFileSync(file, render(selection));
  assert.throws(() => migrate({ownership}));
});

test("Передача меняет только числовой ID и ссылку на согласованную редакцию", () => {
  const { render } = fixture();
  const before = render(owned);
  const after = before.replace("owner: 10","owner: 21");
  const updated = after.replace("codex/plan-timer |","codex/plan-timer !2 "+"a".repeat(40)+" |");
  assert.ok(snapshots.ownerTransfer(before,after));
  assert.ok(snapshots.ownerTransfer(before,updated));
  const flow = before.replace("ownership:\n  mode: single\n  owner: 10","ownership: {mode: single, owner: 10}");
  assert.ok(snapshots.ownerTransfer(flow,flow.replace("owner: 10","owner: 20")));
  const planned = updated.replace("codex/plan-timer !2","codex/plan-timer, MR !2 слит, SHA");
  assert.ok(snapshots.ownerTransfer(before,planned));
  assert.ok(snapshots.ownerTransfer(before.replaceAll("\n","\r\n"),planned.replaceAll("\n","\r\n")));
  for (const change of [before, render(selection), updated.replace("!2","!0"), updated.replace("!2","!2 !3"), after+"\n", after.replace("owner: 21","owner: 0"),
    after.replace("ST-01","ST-19"), updated.replace("codex/plan-timer","codex/plan-other"),
    after.replace("codex/plan-timer |","codex/plan-timer !3 |")])
    assert.equal(snapshots.ownerTransfer(before,change),false);
});

test("Корректировка MR не позволяет изменить план при передаче или обойти режим", () => {
  const { api, id, file, render, git } = fixture();
  git("remote","add","origin","https://gitlab.example.test/group/repo");
  const save = text => {
    writeFileSync(file,text);
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Snapshot");
  };
  save(render(owned));
  git("update-ref","refs/remotes/origin/next","HEAD");
  const base = git("rev-parse","HEAD");
  const update = text => {
    save(text.replace("codex/plan-timer |","codex/plan-timer !1 "+base+" |"));
    return api.mr(id,{type:"plan",dryRun:true});
  };
  const transferred = render(owned).replace("owner: 10","owner: 21");
  assert.equal(update(transferred).errors,undefined);
  assert.ok(update(transferred.replace("Открытых вопросов нет","Остался вопрос")).errors?.length);
  assert.ok(update(render(selection)).errors?.length);
});
