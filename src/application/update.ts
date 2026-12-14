import { version } from "../index.mjs";
import { lines, revision } from "../markdown/entities.mjs";
import { withSetupLock, read } from "../storage/transactions.mjs";
import { apply, missing } from "../storage/setup.mjs";
import { record } from "../schemas/registry.js";
import { settingsDir } from "../storage/profiles.mjs";
import { blueprint, instructions, start, end, type InitOptions } from "./init.js";

type Settings = { dryRun?: boolean; revision?: string };
type Conflict = { path: string; diff: string; action: string };
export function ownership(raw: string | null, file: string, agent?: string): Record<string, string> {
  return raw === null ? {} : readManifest(raw, file, agent).hashes;
}

export function readManifest(raw: string, file: string, agent?: string): { version: string; hashes: Record<string, string> } {
  const data = JSON.parse(raw);
  const alpha = /^0\.1\.0-alpha\.(0|[1-9]\d*)$/;
  const prior = alpha.exec(data?.version);
  if (
    data?.version !== version &&
    data?.version !== "0.12.0" &&
    data?.version !== "0.11.1" &&
    data?.version !== "0.11.0" &&
    data?.version !== "0.11.0-codex.1" &&
    data?.version !== "0.11.0-codex.0" &&
    data?.version !== "0.10.1" &&
    data?.version !== "0.10.0" &&
    data?.version !== "0.9.3" &&
    data?.version !== "0.9.2" &&
    data?.version !== "0.9.1" &&
    data?.version !== "0.9.0" &&
    data?.version !== "0.8.0" &&
    data?.version !== "0.7.2" &&
    data?.version !== "0.7.1" &&
    data?.version !== "0.7.0" &&
    data?.version !== "0.6.0" &&
    data?.version !== "0.5.1" &&
    data?.version !== "0.5.0" &&
    data?.version !== "0.4.2" &&
    data?.version !== "0.4.1" &&
    data?.version !== "0.4.0" &&
    data?.version !== "0.3.2" &&
    data?.version !== "0.3.1" &&
    data?.version !== "0.3.0" &&
    data?.version !== "0.2.1" &&
    data?.version !== "0.2.0" &&
    data?.version !== "0.1.0" &&
    (!prior || Number(prior[1]) > 24)
  )
    throw Error("Несовместимая версия " + file);
  const keys = agent ? ["format", "version", "hashes", "id"] : ["format", "version", "hashes"];
  if (
    data?.id !== agent ||
    data?.format !== 1 ||
    typeof data.version !== "string" ||
    !record(data.hashes) ||
    Object.keys(data).some((key) => !keys.includes(key)) ||
    !Object.values(data.hashes).every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))
  )
    throw Error("Проверьте формат " + file);
  return { version: data.version, hashes: data.hashes };
}

function difference(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  while (a.length > i && b.length > i && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  return ["@@ " + (i + 1) + " @@", ...a.slice(i).map((s) => "- " + s), ...b.slice(i).map((s) => "+ " + s)].join("\n");
}

function setup(root: string, command: "init" | "update", options: InitOptions, settings: Settings) {
  return withSetupLock(root, (directory: string) => prepareSetup(directory, command, options, settings));
}

function prepareSetup(root: string, command: "init" | "update", options: InitOptions, settings: Settings) {
  const inputs = new Map<string, string | null>();
  function load(path: string): string | null {
    const text = read(root, path);
    inputs.set(path, text);
    return text;
  }
  const directory = settingsDir(root);
  const configPath = directory + "/config.yaml", manifest = directory + "/manifest.json";
  const raw = load(manifest),
    config = load(configPath);
  const hashes = ownership(raw, manifest),
    installed = raw !== null;
  if (command === "update" && !installed) throw Error("Сначала выполните planstage init");
  if (installed && !config) throw Error("Восстановите " + configPath);
  const changes: { path: string; before: string | null; after: string }[] = [];
  const conflicts: Conflict[] = [];
  const next: Record<string, string> = {};
  function change(path: string, before: string | null, after: string) {
    if (before !== after) changes.push({ path, before, after });
  }
  function conflict(path: string, diff: string) {
    conflicts.push({
      path,
      diff,
      action: "Сохраните свои изменения, объедините вручную и повторите " + command + " --dry-run",
    });
  }
  function finish(dirs: string[], selected?: InitOptions) {
    const stamp = revision(JSON.stringify([command, selected, [...inputs], dirs, changes, version]));
    if (settings.revision !== undefined && settings.revision !== stamp)
      throw Error("Редакция изменилась, повторите --dry-run");
    const dryRun = settings.dryRun === true;
    if (!dryRun && !conflicts.length && (changes.length || dirs.length)) apply(root, dirs, changes, inputs);
    return { version, revision: stamp, dryRun, selected, dirs, files: changes.map((c) => c.path), conflicts };
  }
  if (!installed && config !== null) {
    conflict(configPath, "Существующая конфигурация без манифеста. Перенесите её перед init.");
    return finish([]);
  }
  const plan = blueprint(root, options, installed);
  const { plans, assets } = plan;
  const dirs = missing(root, [
    directory,
    "docs",
    plans,
    assets,
    ...["active", "verifying", "completed", "cancelled"].map((s) => plans + "/" + s),
  ]);
  if (plan.config) change(configPath, null, plan.config);
  const index = plans + "/active/README.md";
  const list = load(index);
  if (list === null) change(index, null, plan.index);
  else {
    const header =
      plan.selected.schema === "enterprise" ? /^\| Приоритет.*\r?\n\|/m : /^\| (?:Priority|Приоритет).*\r?\n\|/m;
    if (!header.test(list)) conflict(index, difference("", plan.index));
  }
  const template = plans + "/active/_feature-template.md",
    text = load(template);
  if (installed && (!hashes[template] || Object.keys(hashes).some((key) => key !== template && key !== instructions)))
    throw Error("Проверьте список файлов в " + manifest);
  if (text !== null && (!installed || (revision(text) !== hashes[template] && text !== plan.template)))
    conflict(template, difference(text, plan.template));
  else change(template, text, plan.template);
  next[template] = revision(plan.template);

  if (plan.block || hashes[instructions]) {
    const before = load(instructions),
      body = before ?? "",
      desired = plan.block ? lines(body, plan.block + "\n") : "";
    const markers = [...body.matchAll(/<!-- (?:planflow|planstage):(start|end) -->/g)];
    const [left, right] = markers;
    const old = left?.[0] === "<!-- planflow:start -->" && right?.[0] === "<!-- planflow:end -->";
    if (!markers.length && !hashes[instructions]) {
      const prefix = body && !body.endsWith("\n") ? lines(body, "\n") : "";
      change(instructions, before, body + prefix + desired);
    } else if (markers.length !== 2 || (!old && (left?.[0] !== start || right?.[0] !== end)) || !hashes[instructions]) {
      conflict(instructions, "Проверьте владение и границы блока " + start + " … " + end);
    } else {
      const from = left!.index!,
        close = right!.index! + right![0].length;
      const to = close + (/^\r?\n/.exec(body.slice(close))?.[0].length ?? 0);
      const block = body.slice(from, to);
      if (revision(block) !== hashes[instructions] && block !== desired)
        conflict(instructions, difference(block, desired));
      else change(instructions, before, body.slice(0, from) + desired + body.slice(to));
    }
    if (desired) next[instructions] = revision(desired);
  }
  change(manifest, raw, JSON.stringify({ format: 1, version, hashes: next }, null, 2) + "\n");
  return finish(dirs, plan.selected);
}

export function initProject(root: string, { dryRun, revision, ...options }: InitOptions & Settings = {}) {
  return setup(root, "init", options, { dryRun, revision });
}
export function updateProject(root: string, settings: Settings = {}) {
  return setup(root, "update", {}, settings);
}
