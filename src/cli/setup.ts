import { initProject, updateProject } from "../application/update.js";
import type { InitOptions } from "../application/init.js";

type Flags = Omit<InitOptions, "agents"> & { agents?: string; revision?: string; "dry-run"?: boolean };
type Ask = (prompt: string) => Promise<string>;

export async function setupCommand(root: string, command: "init" | "update", flags: Flags, ask?: Ask) {
  const { revision, "dry-run": dryRun, agents, ...options } = flags;
  let list = agents;
  if (ask && command === "init") {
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
      ? initProject(root, { ...options, agents: selected, ...settings })
      : updateProject(root, settings);
  };
  if (!ask || dryRun) return run(!!dryRun, revision);
  const review = run(true, revision);
  if (review.conflicts.length || !(review.files.length || review.dirs.length)) return review;
  const question = [...review.dirs, ...review.files].join("\n") + "\nПрименить изменения? [y/N]";
  return /^(y|yes|д|да)$/i.test(await ask(question)) ? run(false, review.revision) : { ...review, cancelled: true };
}
