import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { createPlanStage } from "../../dist/index.js";
import { normalizeBrief, normalizeConstraints, renderPrompt } from "../../dist/application/planning-input.mjs";
import { coordination } from "../helpers/coordination.mjs";

const brief = (constraints = {}, fields = {}) => ({
  language: "ru",
  constraints: { version: 1, ...constraints },
  description: "Запланировать обновление таймера",
  materials: [],
  ...fields,
});

function config(root, change) {
  const path = join(root, ".planstage/config.yaml");
  const document = parse(readFileSync(path, "utf8"));
  change(document);
  writeFileSync(path, stringify(document));
}

test("авто, проект и явные поля", async () => {
  const { root } = await coordination();
  config(root, value => {
    value.composition.required = { review: { independent: true } };
    value.composition.defaults = { review: { stage: "required" } };
  });
  const catalog = await createPlanStage({ root }).builder.catalog();
  const normalized = normalizeBrief(root, catalog, brief({
    schema: { mode: "auto" },
    strategy: "project",
    review: { independent: "project", stage: "project", plan: "optional" },
    acceptance: { automated: "required" },
  }));
  assert.equal(normalized.constraints.schema, undefined);
  assert.deepEqual(normalized.constraints.strategy, { kind: "direct-commit", delivery: "commit", target: "main" });
  assert.deepEqual(normalized.constraints.review, { plan: "optional", stage: "required", independent: true });
  assert.deepEqual(normalized.constraints.acceptance, { automated: "required" });
  assert.match(renderPrompt(normalized), /"strict"/);
  assert.throws(() => normalizeBrief(root, catalog, brief({ schema: "enterprise", type: "bugfix" })));
  assert.throws(() => normalizeBrief(root, catalog, brief({ review: { independent: "optional" } })));
  const explicit = normalizeBrief(root, catalog, brief({ review: { stage: "optional" } }));
  assert.equal(explicit.constraints.review.stage, "optional");
  assert.deepEqual(Object.keys(normalizeBrief(root, catalog, brief({
    acceptance: { manual: "optional" }, issue: "NL-5", name: "Таймер",
  })).constraints), ["version", "name", "issue", "acceptance"]);
  assert.equal(normalizeBrief(root, catalog, brief()).constraints.review, undefined);
  assert.throws(() => normalizeBrief(root, catalog, { ...brief(), actor: "alice" }));
  assert.throws(() => normalizeBrief(root, catalog, { ...brief(), actorSource: "selected" }));
  assert.throws(() => normalizeBrief(root, catalog, brief({ actor: "alice" })));
});

test("каталог учитывает ограничения проекта и поставщика", async () => {
  const { root } = await coordination();
  config(root, value => {
    value.composition.allowed = { execution: ["sequential"], types: ["feature", "bugfix"] };
    value.planDelivery = { allowed: ["epic-mr"], epicMerge: ["git", "mr"] };
  });
  const dir = join(root, ".planstage/schemas/company");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "schema.yaml"), "version: 1\nextends: enterprise\nsections: {}\n");
  const catalog = await createPlanStage({
    root,
    trusted: { planDelivery: { allowed: ["epic-mr"], epicMerge: ["mr"] } },
    provider: { type: "gitlab", inspect: () => assert.fail("Проверка каталога не запрашивает GitLab") },
  }).builder.catalog();
  assert.equal(catalog.planning.target, "main");
  const { strict, company } = catalog.planning.profiles;
  assert.deepEqual(strict.executionModes, ["sequential"]);
  assert.deepEqual(strict.deliveryKinds, ["epic-mr"]);
  assert.deepEqual(strict.epicMergeByKind["epic-mr"], ["mr"]);
  assert.equal(strict.defaults.strategy, undefined);
  assert.equal(normalizeBrief(root, catalog, brief({
    schema: "strict", strategy: { delivery: "mr", epic: "auto" },
  })).constraints.strategy.epic, "auto");
  assert.deepEqual(company.types, ["feature"]);
  assert.deepEqual(company.deliveryKinds, ["epic-mr"]);
  assert.deepEqual(company.epicMergeByKind["epic-mr"], ["mr"]);
  for (const constraint of [
    { execution: { mode: "parallel" } },
    { strategy: { delivery: "mr", epic: "epic/test", epicMerge: "git" } },
    { strategy: { delivery: "mr", epic: "epic/test", target: "other" } },
    { strategy: { kind: "direct-mr" } },
    { strategy: { delivery: "mr", epic: "main/test" } },
  ]) assert.throws(() => normalizeBrief(root, catalog, brief({ schema: "strict", ...constraint })), /INVALID_CONSTRAINTS/);
  const preset = catalog.presets.find(p => p.key === "safe-migration");
  assert.ok(preset.warnings.some(warning => warning.kind === "manual"));
});

test("каталог не предлагает прямую поставку при закреплённой политике эпика", async () => {
  const { root } = await coordination();
  config(root, value => {
    value.planDelivery = { allowed: ["direct-commit", "epic-commit"], epicMerge: ["none", "git"] };
    value.composition.defaults = {
      strategy: { delivery: "commit", target: "main", epic: "epic/planning", epicMerge: "git" },
    };
  });
  const catalog = await createPlanStage({ root }).builder.catalog();
  assert.deepEqual(catalog.planning.profiles.strict.deliveryKinds, ["epic-commit"]);
  assert.equal(catalog.planning.profiles.strict.defaults.strategy.epic, "epic/planning");
  const partial = normalizeBrief(root, catalog, brief({ strategy: { delivery: "commit" } }));
  assert.deepEqual(partial.constraints.strategy, { delivery: "commit", target: "main" });
  assert.ok(partial.options.profiles.strict);
  assert.throws(() => normalizeBrief(root, catalog, brief({ strategy: { kind: "direct-commit" } })), /INVALID_CONSTRAINTS/);
  const epic = normalizeBrief(root, catalog, brief({ strategy: { kind: "epic-commit" } }));
  assert.deepEqual(epic.constraints.strategy, { kind: "epic-commit", target: "main" });
  assert.deepEqual(normalizeConstraints(catalog, epic.constraints), epic.constraints);
  const project = normalizeBrief(root, catalog, brief({ strategy: "project" }));
  assert.deepEqual(project.constraints.strategy, {
    kind: "epic-commit", delivery: "commit", target: "main", epic: "epic/planning", epicMerge: "git",
  });
  assert.equal(JSON.stringify(normalizeConstraints(catalog, project.constraints)), JSON.stringify(project.constraints));
});

test("явный вид поставки отличает прямую поставку от эпика", async () => {
  const { root } = await coordination();
  config(root, value => {
    value.planDelivery = { allowed: ["direct-commit", "epic-commit"], epicMerge: ["none", "git"] };
  });
  const catalog = await createPlanStage({ root }).builder.catalog();
  for (const kind of ["direct-commit", "epic-commit"]) {
    const normalized = normalizeBrief(root, catalog, brief({ schema: "strict", strategy: { kind } }));
    assert.deepEqual(normalized.constraints.strategy, { kind, target: "main" });
    assert.deepEqual(normalizeConstraints(catalog, normalized.constraints), normalized.constraints);
  }
  for (const strategy of [
    { kind: "epic-commit", delivery: "mr" },
    { kind: "direct-commit", epic: "epic/timer" },
    { kind: "direct-commit", epicMerge: "git" },
    { kind: "epic-pr" },
  ]) assert.throws(() => normalizeBrief(root, catalog, brief({ strategy })), /INVALID_CONSTRAINTS/);
});

test("автоматический выбор не скрывает пользовательские ID auto и project", async () => {
  const { root } = await coordination();
  for (const id of ["auto", "project"]) {
    const schema = join(root, ".planstage/schemas", id);
    const type = join(root, ".planstage/types", id);
    mkdirSync(schema, { recursive: true });
    mkdirSync(type, { recursive: true });
    writeFileSync(join(schema, "schema.yaml"), "version: 1\nextends: strict\nsections: {}\n");
    writeFileSync(join(type, "type.yaml"), "version: 1\nextends: feature\nsections: {}\n");
  }
  symlinkSync("auto", join(root, ".planstage/types/linked"));
  const catalog = await createPlanStage({ root }).builder.catalog();
  assert.ok(!catalog.planning.profiles.strict.types.includes("linked"));
  for (const id of ["auto", "project"]) {
    const normalized = normalizeBrief(root, catalog, brief({ schema: id, type: id }));
    assert.deepEqual(normalized.constraints, { version: 1, schema: id, type: id });
    assert.deepEqual(normalizeConstraints(catalog, normalized.constraints), normalized.constraints);
  }
  for (const [mode, expected] of [["auto", {}], ["project", { schema: "strict", type: "feature" }]]) {
    const normalized = normalizeBrief(root, catalog, brief({ schema: { mode }, type: { mode } }));
    assert.deepEqual(normalized.constraints, { version: 1, ...expected });
  }
});

test("раздел связи определяется семейством схемы", async () => {
  const { root } = await coordination();
  for (const family of ["enterprise", "lightweight", "standard", "strict"]) {
    const dir = join(root, ".planstage/schemas/" + family + "-custom");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "schema.yaml"), "version: 1\nextends: " + family + "\nsections: {}\n");
  }
  const catalog = await createPlanStage({ root }).builder.catalog();
  for (const family of ["enterprise", "lightweight", "standard", "strict"]) {
    const section = family === "enterprise" ? "passport" : "goal";
    assert.equal(catalog.planning.profiles[family].issueSection, section);
    assert.equal(catalog.planning.profiles[family + "-custom"].issueSection, section);
  }
  const automatic = normalizeBrief(root, catalog, brief());
  const copy = renderPrompt(automatic);
  assert.match(copy, /issue.+отдельн/);
  assert.match(copy, /enterprise.+passport/);
  assert.match(copy, /lightweight.+goal/);
  assert.ok(!copy.includes("planning create"));

  const subject = normalizeBrief(root, catalog, brief({ issue: "NL-5" }, { language: "en" }));
  const command = { planningCommand: "'/Applications/PlanStage CLI'", requestId: "acb881f0-d8dc-41a6-85f4-516ddbbd13f7" };
  const attached = renderPrompt(subject, command);
  assert.match(attached, /\$planstage-planning/);
  assert.ok(attached.includes(command.requestId));
  assert.ok(attached.includes(command.planningCommand));
  const [constraints, choices, data] = [...attached.matchAll(/```json\n([\s\S]+?)\n```/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(constraints, { version: 1, issue: "NL-5" });
  assert.equal(choices.target, "main");
  assert.deepEqual(data, { description: subject.description, materials: [] });
});

test("описание или материалы, ограничения допуска и объём UTF-8", async () => {
  const { root } = await coordination();
  config(root, value => { value.composition.maxParallel = 2; });
  const catalog = await createPlanStage({ root }).builder.catalog();
  assert.throws(() => normalizeBrief(root, catalog, brief({}, { description: "  " })), /INVALID_BRIEF/);
  assert.throws(() => normalizeBrief(root, catalog, brief({ execution: { mode: "parallel", maxParallel: 3 } })), /INVALID_CONSTRAINTS/);
  assert.throws(() => normalizeBrief(root, catalog, brief({ execution: { maxParallel: "auto" } })), /INVALID_CONSTRAINTS/);
  const materials = Array.from({ length: 10 }, (_, n) => ({ kind: "text", value: "Пункт " + n }));
  assert.equal(normalizeBrief(root, catalog, brief({}, { materials, description: "" })).materials.length, 10);
  assert.throws(() => normalizeBrief(root, catalog, brief({}, { materials: [...materials, materials[0]] })), /INVALID_MATERIALS/);

  const command = { planningCommand: "'/usr/local/bin/planstage'", requestId: "97e9fbb4-3c7d-440a-ada8-8af29bc73a81" };
  const small = normalizeBrief(root, catalog, brief({}, { description: "я" }));
  for (const binding of [undefined, command]) {
    const space = 32_768 - Buffer.byteLength(renderPrompt(small, binding)) + 2;
    const value = "я".repeat(Math.floor(space / 2)) + (space % 2 ? "a" : "");
    const exact = normalizeBrief(root, catalog, brief({}, { description: value }));
    assert.equal(Buffer.byteLength(renderPrompt(exact, binding)), 32_768);
    assert.throws(() => renderPrompt(normalizeBrief(root, catalog, brief({}, { description: value + "a" })), binding), /PROMPT_TOO_LARGE/);
  }
});

test("материалы передают относительные ссылки и текст без локального имени", async () => {
  const { root } = await coordination();
  const catalog = await createPlanStage({ root }).builder.catalog();
  mkdirSync(join(root, "docs/inputs"), { recursive: true });
  writeFileSync(join(root, "docs/inputs/notes.txt"), "Содержимое на диске");
  symlinkSync("docs/inputs", join(root, "alias"));
  const materials = [
    { kind: "file", value: "Прочитанный в браузере Markdown" },
    { kind: "path", value: "docs/inputs/notes.txt" },
    { kind: "issue", value: "https://github.com/Krivega/planstage/issues/12" },
    { kind: "issue", value: "https://git.example.test/group/subgroup/repo/-/issues/10" },
    { kind: "chat", value: "https://chatgpt.com/c/97e9fbb4-3c7d-440a-ada8-8af29bc73a81" },
    { kind: "plan", value: "PLAN-20261215-TIMER" },
  ];
  const text = renderPrompt(normalizeBrief(root, catalog, brief({}, { materials })));
  assert.match(text, /браузере Markdown/);
  assert.match(text, /docs\/inputs\/notes\.txt/);
  assert.doesNotMatch(text, /Содержимое на диске/);
  assert.ok(!text.includes(root));
  for (const material of [
    { kind: "path", value: "../secret.txt" },
    { kind: "path", value: "docs/../docs/inputs/notes.txt" },
    { kind: "path", value: "alias/notes.txt" },
    { kind: "path", value: ".Git/config" },
    { kind: "path", value: ".planstage/config.yaml" },
    { kind: "issue", value: "file:///tmp/issue" },
    { kind: "issue", value: "https://me@github.com/Krivega/planstage/issues/12" },
    { kind: "issue", value: "https://github.com/Krivega/planstage/issues/12?" },
    { kind: "issue", value: "https://github.com/Krivega/planstage/issues/12#details" },
    { kind: "chat", value: "https://example.test/c/97e9fbb4-3c7d-440a-ada8-8af29bc73a81" },
    { kind: "plan", value: "TIMER" },
    { kind: "file", value: "api_key: some-private-value" },
    { kind: "file", value: "я".repeat(16_385) },
    { kind: "text", value: "data", path: "/Users/me/private.txt" },
  ]) assert.throws(() => normalizeBrief(root, catalog, brief({}, { materials: [material] })),
    error => !error.message.includes(material.value) && /INVALID_MATERIALS|SENSITIVE_CONTEXT|PROMPT_TOO_LARGE/.test(error.message));
  assert.throws(() => normalizeBrief(root, catalog, brief({ name: "password=secret" })), /SENSITIVE_CONTEXT/);
});
