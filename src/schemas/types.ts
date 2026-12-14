import { profileFiles, profileRevision } from "../storage/profiles.mjs";
import { inheritSections, ProfileError, record, validId, yaml, type Data, type Profile } from "./registry.js";

const required = (ru: string, en: string) => ({ ru, en, required: true });
const builtins: Record<string, Data> = {
  feature: { version: 1, sections: {} },
  bugfix: { version: 1, extends: "feature", sections: {
    reproduction: required("Воспроизведение", "Reproduction"),
    cause: required("Причина", "Root cause"),
    regression: required("Регрессия", "Regression"),
  } },
  migration: { version: 1, extends: "feature", sections: {
    "current-state": required("Исходное состояние", "Current state"),
    "target-state": required("Целевое состояние", "Target state"),
    rollback: required("Откат", "Rollback"),
  } },
  refactoring: { version: 1, extends: "feature", sections: {
    invariants: required("Инварианты", "Invariants"),
    behavior: required("Проверка поведения", "Behavior verification"),
  } },
  research: { version: 1, extends: "feature", sections: {
    hypothesis: required("Гипотеза", "Hypothesis"),
    experiment: required("Эксперимент", "Experiment"),
    conclusion: required("Вывод", "Conclusion"),
  } }
};

export function resolveType(profile: Profile, type: string, files: ReturnType<typeof profileFiles>) {
  if ((profile.family === "enterprise" || profile.id === "enterprise") && type !== "feature")
    throw new ProfileError("type", files.config, "Семейство enterprise поддерживает тип feature");
  const sections = new Map(profile.sections.map(section => [section.id, section]));
  // resolveSchema records the definitions it encounters from the child toward its ancestors.
  const definitions = Object.entries(profile.revisions ?? {}).reverse().map(([path, digest]) =>
    ["schema:" + path.split("/").at(-2), digest]);
  const seen = new Set<string>();
  function inherit(name: unknown, from: string, field: string) {
    if (!validId(name) || seen.has(name) || seen.size >= 24) throw new ProfileError(field, from, "Недопустимое имя, цикл или глубина типа");
    seen.add(name);
    const file = files.type(name);
    const builtin = Object.hasOwn(builtins, name);
    const data = builtin ? builtins[name]! : undefined;
    const raw = builtin ? JSON.stringify(data) : files.read(file);
    if (raw === undefined) throw new ProfileError(field, from, "Тип не найден");
    const definition = data ?? yaml(raw, file);
    for (const key of Object.keys(definition))
      if (!["version", "extends", "sections"].includes(key)) throw new ProfileError(key, file);
    if (definition.version !== 1) throw new ProfileError("version", file);
    if (!builtin || "extends" in definition) inherit(definition.extends, file, "extends");
    if (!record(definition.sections)) throw new ProfileError("sections", file);
    inheritSections(sections, definition.sections, file);
    definitions.push(["type:" + name, profileRevision(raw)]);
  }
  inherit(type, files.config, "type");
  return { profile: { ...profile, sections: [...sections.values()] }, definitionsSha256: profileRevision(JSON.stringify(definitions)) };
}
