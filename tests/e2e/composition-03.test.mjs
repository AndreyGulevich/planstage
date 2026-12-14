import assert from "node:assert/strict";
import test from "node:test";
import { readSelector } from "../../dist/core/diagnostics.js";
import { parsePlan } from "../../dist/core/model.js";
import { renderPlan } from "../../dist/schemas/document.js";
import { loadSchema } from "../../dist/schemas/registry.js";
import { resolveType } from "../../dist/schemas/types.js";
import { profileFiles } from "../../dist/storage/profiles.mjs";

const files = profileFiles(process.cwd());
const { profile, definitionsSha256 } = resolveType(loadSchema(process.cwd(), "strict"), "migration", files);
const composition = {
  schema: "strict", type: "migration",
  execution: { mode: "parallel", maxParallel: 3 },
  actors: { mode: "mixed", requireAssignment: true },
  review: { plan: "required", stage: "required", independent: true },
  strategy: { delivery: "mr", target: "main", epic: "migration", epicMerge: "mr" },
  acceptance: { automated: "required", manual: "required" },
};
const sections = { stages: "| ST-01 | Prepare | None | 1 | 0 | 1 | - | Pending |", rollback: "Keep manual notes." };
const input = { id: "PLAN-20261214-MIGRATE", title: "Migration", composition, definitionsSha256,
  stageFiles: { "ST-01": ["docs/manual.md"] }, sections };

test("v3 сохраняет состав, пути этапов и смещения в двуязычном паспорте", () => {
  for (const language of ["ru", "en"]) {
    const source = "\uFEFF" + renderPlan(profile, input, language).replaceAll("\n", "\r\n");
    assert.deepEqual(readSelector(source), { schemaVersion: 3, schema: "strict", type: "migration" });
    assert.match(source, /(?:Вид плана|Plan type):\*\* migration/);
    const { plan } = parsePlan(source, {}, profile);
    assert.deepEqual(plan.composition, input.composition);
    assert.equal(plan.definitionsSha256, definitionsSha256);
    assert.deepEqual(plan.stageFiles, input.stageFiles);
    assert.equal(source.slice(plan.stages[0].start, plan.stages[0].end), sections.stages);
    assert.equal(plan.sections.rollback, sections.rollback);
    assert.equal(source.match(/^strategy:/gm)?.length, 1);
  }
});

test("v3 отклоняет расхождение вида, дубли YAML и неполный заголовок", () => {
  const valid = renderPlan(profile, input);
  assert.throws(() => readSelector(valid.replace("type: migration", "type: migration\ntype: bugfix")));
  assert.throws(() => readSelector(valid.replace(/^definitionsSha256: .*\n/m, "")));
  const altered = valid.replace("Вид плана:** migration", "Вид плана:** feature");
  assert.equal(parsePlan(altered, {}, profile).plan, null);
  assert.throws(() => renderPlan(profile, { ...input, stageFiles: { "ST-01": ["../outside"] } }), /stageFiles/);
});

test("v2 сохраняет заголовок со стратегией без полей v3", () => {
  const source = renderPlan(profile, { id: input.id, title: input.title, strategy: composition.strategy });
  assert.deepEqual(readSelector(source), { schemaVersion: 2, schema: "strict", type: "feature" });
  assert.equal(parsePlan(source, {}, profile).plan.composition, undefined);
  assert.throws(() => readSelector(source.replace("schemaVersion: 2", "schemaVersion: 2\ntype: migration")));
});
