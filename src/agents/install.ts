import { guardSetup, readManifest } from "../application/installation.js";
import { version } from "../index.mjs";
import { resolveConfig } from "../config/resolve.js";
import { configPath as coreConfigPath } from "../kernel/project.mjs";
import { configPath } from "../storage/profiles.mjs";
import { revision } from "../markdown/entities.mjs";
import { read } from "../storage/transactions.mjs";
import { apply, bindDirectories } from "../storage/setup.mjs";
import { adapters, selectAgents, skills, templates } from "./adapters.js";

export interface AgentOptions {
  agents?: string[];
  clientVersion?: string;
  revision?: string;
  dryRun?: boolean;
}

function legacyConfig(root: string, load: (path: string) => string | null = path => read(root, path)) {
  const config = load(configPath(root));
  if (config === null && load(coreConfigPath) !== null)
    throw Error(`Для проекта v5 выберите клиента через planstage core clients list --json. Пример для Codex
echo '{"clients":["codex"]}' | planstage core clients preview --json`);
  return config;
}

export function listAgents(root: string) {
  const configured = selectAgents(legacyConfig(root) === null ? [] : (resolveConfig(root).agents ?? []) as string[]);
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
  legacyConfig(root, load);
  const ids = options.agents === undefined ? (resolveConfig(root).agents ?? []) as string[] : options.agents;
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
  const { root: target, dirs, bindings, check } = bindDirectories(root, folders);
  const stamp: string = revision(
    JSON.stringify([version, action, agents, options.clientVersion, [...inputs], dirs, changes, bindings])
  );
  if (options.revision !== undefined && options.revision !== stamp)
    throw Error("Редакция изменилась, повторите --dry-run");
  const dryRun = options.dryRun === true;
  if (!dryRun && !conflicts.length && (changes.length || dirs.length)) apply(target, dirs, changes, inputs, check);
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
