import { initProject, updateProject } from "../application/update.js";
import type { InitOptions } from "../application/init.js";

type Flags = Omit<InitOptions, "agents" | "registry" | "projectId"> & { "import-drafts"?: boolean; agents?: string; revision?: string; "dry-run"?: boolean };
type Ask = (prompt: string) => Promise<string>;

export async function setupCommand(root: string, command: "init" | "update", flags: Flags, ask?: Ask) {
  const { revision, "dry-run": dryRun, agents, "import-drafts": importDrafts, ...options } = flags;
  let list = agents;
  if (ask && command === "init" && !options.independent && !importDrafts) {
    options.type ??= (await ask("Проект generic/node/game [generic]")) || undefined;
    options.schema ??= (await ask("Схема [standard]")) || undefined;
    options.language ??= (await ask("Язык ru/en [ru]")) || undefined;
    if (options.schema === "enterprise") options.branch ??= (await ask("Целевая ветка [next]")) || "next";
    options.provider ??= (await ask("Провайдер local/github/gitlab/manual")) || undefined;
    list ??= (await ask("Агенты codex,claude,cursor,copilot или none [codex]")) || undefined;
  }
  const selected = list === undefined ? undefined : list === "none" ? [] : list.split(",").map((id) => id.trim());
  const run = (preview: boolean, stamp?: string) => {
    const settings = { dryRun: preview, revision: stamp };
    return command === "init"
      ? initProject(root, { ...options, importDrafts, agents: selected, ...settings })
      : updateProject(root, settings);
  };
  if (!ask || dryRun) return run(!!dryRun, revision);
  const review = await run(true, revision);
  const registry = "registry" in review ? (review as Awaited<ReturnType<typeof initProject>>).registry : undefined;
  const connection = registry && !["none","reuse"].includes(registry.action) ? ["Подключить реестр " + registry.project] : [];
  if (review.conflicts.length || registry && registry.status !== "READY" ||
      !(review.files.length || review.dirs.length || connection.length)) return review;
  const plans = registry?.plans?.map(p=>[p.id,p.path,"v"+p.schemaVersion,p.revision].join(" ")) ?? [];
  const question = [...review.dirs, ...review.files, ...connection,...plans,...(registry?.message ? [registry.message] : [])].join("\n") + "\nПрименить изменения? [y/N]";
  return /^(y|yes|д|да)$/i.test(await ask(question)) ? run(false, review.revision) : { ...review, cancelled: true };
}
