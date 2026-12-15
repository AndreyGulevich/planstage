import { guardSetup } from "../application/installation.js";
import { version } from "../index.mjs";
import { resolveConfig } from "../config/resolve.js";
import { configPath } from "../storage/profiles.mjs";
import { readManifest } from "../application/update.js";
import { revision } from "../markdown/entities.mjs";
import { read } from "../storage/transactions.mjs";
import { apply, missing } from "../storage/setup.mjs";
import { adapters, selectAgents, originalSkills, reviewedSkills, skills, templates } from "./adapters.js";

export interface AgentOptions {
  agents?: string[];
  clientVersion?: string;
  revision?: string;
  dryRun?: boolean;
}

export function listAgents(root: string) {
  const configured = selectAgents(read(root,configPath(root)) === null ? [] : (resolveConfig(root).agents ?? []) as string[]);
  return {
    version,
    skills: [...skills],
    agents: adapters.map((a) => ({ ...structuredClone(a), selected: configured.includes(a) })),
  };
}

export function agentSkills(root: string, action: "install" | "update", options: AgentOptions = {}) {
  if (action !== "install" && action !== "update") throw Error("Нужна команда install или update");
  guardSetup(root);
  const inputs = new Map<string, string | null>();
  function load(path: string): string | null {
    const text = read(root, path);
    inputs.set(path, text);
    return text;
  }
  let ids = options.agents;
  if (ids === undefined) {
    load(configPath(root));
    ids = (resolveConfig(root).agents ?? []) as string[];
  }
  const agents = selectAgents(ids, options.clientVersion);
  const requested = templates();
  const changes: { path: string; before: string | null; after: string }[] = [];
  const conflicts: { path: string; action: string }[] = [];
  const folders: string[] = [];
  function change(path: string, before: string | null, after: string) {
    if (before !== after) changes.push({ path, before, after });
  }
  for (const { id, directory, format } of agents) {
    const manifest = directory + "/.planstage.json",
      raw = load(manifest);
    if (raw === null && action === "update") throw Error("Сначала выполните planstage agent install --agents " + id);
    const installed = raw === null ? undefined : readManifest(raw, manifest, id);
    const hashes = installed?.hashes ?? {};
    const expected = installed?.version === version || installed?.version === "0.15.0" ? skills
      : installed && ["0.12.0", "0.12.1", "0.13.0", "0.13.1", "0.14.0"].includes(installed.version) ? reviewedSkills
      : originalSkills;
    if (installed && (Object.keys(hashes).length !== expected.length || expected.some((s) => !Object.hasOwn(hashes, s))))
      throw Error("Проверьте список навыков в " + manifest);
    const next: Record<string, string> = {};
    folders.push(directory.split("/")[0]!, directory);
    for (const { name, text } of requested) {
      const folder = directory + "/" + name,
        path = folder + "/SKILL.md";
      folders.push(folder);
      const before = load(path);
      next[name] = revision(text);
      if (before !== null && (!Object.hasOwn(hashes, name) || (revision(before) !== hashes[name] && before !== text))) {
        conflicts.push({
          path,
          action:
            "Сохраните ручные правки отдельно, сверьте SKILL.md с пакетом и повторите " + action + " --dry-run",
        });
      } else change(path, before, text);
    }
    change(manifest, raw, JSON.stringify({ format, version, id, hashes: next }, null, 2) + "\n");
  }
  const dirs: string[] = missing(root, folders);
  const stamp: string = revision(
    JSON.stringify([version, action, agents, options.clientVersion, [...inputs], dirs, changes])
  );
  if (options.revision !== undefined && options.revision !== stamp)
    throw Error("Редакция изменилась, повторите --dry-run");
  const dryRun = options.dryRun === true;
  if (!dryRun && !conflicts.length && (changes.length || dirs.length)) apply(root, dirs, changes, inputs);
  return {
    version,
    action,
    agents: structuredClone(agents),
    revision: stamp,
    dryRun,
    dirs,
    files: changes.map((c) => c.path),
    conflicts,
  };
}
