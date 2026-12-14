import assert from "node:assert/strict";
import test from "node:test";
import { compose } from "../../dist/config/composition.js";

const project = {
  schema: "strict", version: 2,
  git: { target: "refs/heads/main" }, workflow: { delivery: "mr" },
  provider: { type: "gitlab" }, planDelivery: { allowed: ["epic-mr", "direct-mr"], epicMerge: ["mr"] },
  composition: {
    defaults: { execution: { mode: "parallel", maxParallel: 4 } },
    presets: { migration: { type: "migration", execution: { maxParallel: 3 } } },
    allowed: { schemas: ["strict", "standard"], actors: ["agent", "mixed"] },
    required: { actors: { requireAssignment: true }, review: { independent: true } },
    maxParallel: 5, projectId: "example", actors: { alice: "human", worker: "agent" },
  },
};
const trusted = { composition: { allowed: { schemas: ["strict"] }, maxParallel: 2 } };

test("композиция раскрывает один набор и применяет наименьший предел", () => {
  const plan = compose(project, trusted, {
    preset: "migration", review: { stage: "required" },
    strategy: { delivery: "mr", target: "main", epic: "migration", epicMerge: "mr" },
  });
  assert.equal(plan.execution.maxParallel, 2);
  assert.equal(plan.type, "migration");
  assert.deepEqual(plan.review, { plan: "optional", stage: "required", independent: true });
  assert.deepEqual(plan.strategy, { delivery: "mr", target: "main", epic: "migration", epicMerge: "mr" });
  assert.equal(plan.preset, undefined);
  assert.equal(compose(project, trusted, { execution: { mode: "sequential" } }).execution.maxParallel, 1);
});

test("конфликт правил указывает поле до записи", () => {
  assert.throws(() => compose(project, trusted, { execution: { maxParallel: 0 } }), /execution\.maxParallel/);
  assert.throws(() => compose(project, trusted, { preset: ["migration", "another"] }), /preset/);
  assert.throws(() => compose(project, trusted, { actors: { requireAssignment: false } }), /actors\.requireAssignment/);
  assert.throws(() => compose(project, { composition: { allowed: { schemas: ["lightweight"] } } }, {}), /allowed\.schemas/);
  assert.throws(() => compose(project, trusted, { strategy: { delivery: "mr", target: "another" } }), /strategy\.target/);
});
