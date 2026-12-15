import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { legacyProject } from "../helpers/packed.mjs";
import { fill } from "../helpers/enterprise-plan.mjs";
import { createPlanStage } from "../../dist/index.js";

const save = (root, path, text) => writeFileSync(join(root, path), text);
const commit = (git, name) => {
  git("add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", name);
  return git("rev-parse", "HEAD");
};

test("каталог не зависит от порядка планов, снимок использует исходники выбранного коммита", () => {
  const { cwd: root, git, run } = legacyProject("standard", "local");
  const config = ".planstage/config.yaml";
  save(root, config, readFileSync(join(root, config), "utf8") + "\ncomposition:\n  allowed: {schemas: [standard, strict, local-strict], types: [bugfix, migration]}\n");
  const definition = ".planstage/schemas/local-strict/schema.yaml";
  mkdirSync(join(root, ".planstage", "schemas", "local-strict"), { recursive: true });
  const strict = "version: 1\nextends: strict\nsections: {}\n";
  save(root, definition, strict);
  const api = createPlanStage({ root });
  const cases = [
    { slug: "a-bugfix", schema: "standard", type: "bugfix", id: "PLAN-20261214-BUGFIX" },
    { slug: "z-migration", schema: "local-strict", type: "migration", id: "PLAN-20261214-MIGRATE" },
  ];
  const render = (item, step) => api.render({ id: item.id, title: item.type, composition: { schema: item.schema, type: item.type },
    sections: { stages: "| ST-01 | " + step + " | None | 1 | 0 | 1 | - | Pending |" } });
  for (const item of cases) save(root, "docs/plans/active/" + item.slug + ".md", render(item, "Before " + item.type));
  const first = commit(git, "Initial composed documents");
  assert.deepEqual(api.list().map(plan => plan.type), ["bugfix", "migration"]);
  renameSync(join(root, "docs/plans/active/a-bugfix.md"), join(root, "docs/plans/active/z2-bugfix.md"));
  save(root, "docs/plans/active/z2-bugfix.md", render(cases[0], "After bugfix"));
  save(root, "docs/plans/active/z-migration.md", render(cases[1], "After migration"));
  const second = commit(git, "Change both stages and reverse order");
  assert.deepEqual(api.list().map(plan => plan.type), ["migration", "bugfix"]);
  for (const { id, schema, type } of cases) {
    assert.equal(api.locate(id).schema, schema);
    assert.equal(api.model(id).plan.type, type);
    assert.equal(api.status(id, { stage: "ST-01" }).title, "After " + type);
    assert.match(api.read(id, "stages").text, /After/);
  }
  save(root, definition, strict + "# modified current definition\n");
  assert.ok(api.model(cases[1].id).diagnostics.some(d => d.code === "DEFINITIONS_CHANGED"));
  assert.ok(api.doctor().errors.some(d => d.code === "DEFINITIONS_CHANGED"));
  for (const [sha, word] of [[first, "Before"], [second, "After"]]) {
    const { plans } = api.snapshotPlans(sha);
    for (const { id, schema, type } of cases) {
      const plan = plans.find(p => p.id === id);
      assert.equal(plan.type, type);
      assert.equal(plan.schema, schema);
      assert.match(plan.text, new RegExp(word + " " + type));
    }
  }
  assert.throws(() => api.render({ id: cases[0].id, title: "Mixed", composition: { schema: "enterprise" } }), /schema/i);
  run(["diff", cases[0].id, "--from", first, "--to", second], 2);
  run(["review", cases[0].id, "--stage", "ST-01", "--head", second, "--base", first], 2);
});

test("enterprise diff и review с head используют редакции Git", () => {
  const { cwd: root, git, run, create } = legacyProject("enterprise");
  const { id, path } = run(create);
  const api = createPlanStage({ root });
  const base = commit(git, "Set up enterprise");
  const text = fill(api.locate(id).text, { draft: true });
  save(root, path, text);
  const first = commit(git, "Initial enterprise stage");
  save(root, path, text.replace("Добавить экспорт для команды", "Обновить экспорт команды"));
  const second = commit(git, "Update enterprise stage");
  save(root, path, text.replace("Добавить экспорт для команды", "Текущая правка"));
  assert.ok(api.diff(id, { from: first, to: second }).changes.some(change => change.id === "ST-01"));
  const review = api.review(id, { head: second, base, stage: "ST-01" });
  assert.equal(review.comparison.head, second);
  assert.match(review.fileDetails ?? "", /client\.js/);
});
