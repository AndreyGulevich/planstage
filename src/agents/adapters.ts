import { bundledSkill } from "../storage/setup.mjs";
import { yaml } from "../schemas/registry.js";

export const originalSkills = ["plan", "implement", "review", "revise", "complete"].map((key) => "planstage-" + key);
export const reviewedSkills = [...originalSkills, "planstage-verify-change"];
export const skills = [...reviewedSkills, "planstage-planning"];

// Проверка обнаружения файлов не подтверждает запуск модели или работу других версий.
function adapter(id: string, directory: string, discoveryVersions: string[] = []) {
  return { id, directory, format: 1, discoveryVersions };
}
export const adapters = [
  adapter("codex", ".agents/skills", ["0.177.4"]),
  adapter("claude", ".claude/skills"),
  adapter("cursor", ".cursor/skills"),
  adapter("copilot", ".github/skills"),
];

export function selectAgents(ids: string[], clientVersion?: string) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw Error("Укажите список агентов без повторов");
  const selected = adapters.filter((a) => ids.includes(a.id));
  if (selected.length !== ids.length) throw Error("Неизвестный агент. Выполните planstage agent list");
  if (
    clientVersion !== undefined &&
    (selected.length !== 1 || !selected[0]!.discoveryVersions.includes(clientVersion))
  )
    throw Error("Для этой версии не подтверждено обнаружение навыков. Проверьте planstage agent list");
  return selected;
}

export function templates() {
  return skills.map((name) => {
    const text: string = bundledSkill(name.slice("planstage-".length));
    const parts = text.split(/^---$/m);
    const meta = yaml(parts[1] ?? null, name);
    if (
      parts.length !== 3 ||
      parts[0] ||
      !parts[2]?.trim() ||
      meta.name !== name ||
      typeof meta.description !== "string" ||
      !meta.description.trim() ||
      meta.description.length > 1024
    )
      throw Error("Проверьте SKILL.md в пакете " + name);
    return { name, text };
  });
}
