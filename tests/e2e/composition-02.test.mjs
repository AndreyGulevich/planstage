import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveType } from "../../dist/schemas/types.js";
import { loadSchema } from "../../dist/schemas/registry.js";
import { profileFiles } from "../../dist/storage/profiles.mjs";

test("переносимые типы сохраняют базовые разделы и добавляют двуязычные обязательные разделы", t => {
  const root = mkdtempSync(join(tmpdir(), "planstage-composition-types-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = profileFiles(root);
  const base = loadSchema(root, "standard");
  for (const [type, additional] of Object.entries({
    feature: [], bugfix: [["Воспроизведение", "Reproduction"], ["Причина", "Root cause"], ["Регрессия", "Regression"]],
    migration: [["Исходное состояние", "Current state"], ["Целевое состояние", "Target state"], ["Откат", "Rollback"]],
    refactoring: [["Инварианты", "Invariants"], ["Проверка поведения", "Behavior verification"]],
    research: [["Гипотеза", "Hypothesis"], ["Эксперимент", "Experiment"], ["Вывод", "Conclusion"]],
  })) {
    const { profile } = resolveType(base, type, files);
    assert.deepEqual(profile.sections.slice(0, base.sections.length), base.sections);
    assert.deepEqual(profile.sections.slice(base.sections.length).map(s => [s.required && s.ru, s.en]), additional);
  }
  const enterprise = loadSchema(root, "enterprise");
  assert.equal(resolveType(enterprise, "feature", files).profile.sections.length, 24);
  assert.throws(() => resolveType(enterprise, "bugfix", files), /type/);
});

test("хеш учитывает исходники всех родителей локального типа и запрещает ослабление", t => {
  const root = mkdtempSync(join(tmpdir(), "planstage-composition-types-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = loadSchema(root, "strict");
  const files = profileFiles(root);
  const define = (id, body) => {
    const dir = join(root, ".planstage", "types", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "type.yaml"), body);
  };
  define("parent", "version: 1\nextends: bugfix\nsections: {}\n");
  define("child", "version: 1\nextends: parent\nsections: {}\n");
  const before = resolveType(base, "child", files).definitionsSha256;
  define("parent", "version: 1\nextends: bugfix\nsections: {}\n# parent changed\n");
  const after = resolveType(base, "child", files).definitionsSha256;
  assert.match(after, /^[a-f0-9]{64}$/);
  assert.notEqual(after, before);
  define("parent", "version: 1\nextends: child\nsections: {}\n");
  assert.throws(() => resolveType(base, "child", files), /extends/);
  define("parent", "version: 1\nextends: bugfix\nsections:\n  reproduction: {required: false}\n");
  assert.throws(() => resolveType(base, "child", files), /sections\.reproduction\.required/);
});
