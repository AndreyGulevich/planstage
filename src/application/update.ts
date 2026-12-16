import { resolveConfig } from "../config/resolve.js";
import { initialize } from "./init-registry.mjs";
import { guardSetup, readManifest } from "./installation.js";
import { version } from "../index.mjs";
import { lines, revision } from "../markdown/entities.mjs";
import { withSetupLock, read } from "../storage/transactions.mjs";
import { apply, missing } from "../storage/setup.mjs";
export { readManifest } from "./installation.js";
import { settingsDir } from "../storage/profiles.mjs";
import { blueprint, instructions, start, end, type InitOptions } from "./init.js";

type Settings = { dryRun?: boolean; revision?: string };
type Conflict = { path: string; diff: string; action: string };
export function ownership(raw: string | null, file: string, agent?: string): Record<string, string> {
  return raw === null ? {} : readManifest(raw, file, agent).hashes;
}

export function managedBlock(text: string) {
  const markers = [...text.matchAll(/<!-- (?:planflow|planstage):(start|end) -->/g)];
  const [left, right] = markers;
  if (!markers.length) return null;
  const old = left?.[0] === "<!-- planflow:start -->" && right?.[0] === "<!-- planflow:end -->";
  if (markers.length !== 2 || !left || !right || (!old && (left[0] !== start || right[0] !== end))) return false;
  const from = left.index!, close = right.index! + right[0].length;
  const to = close + (/^\r?\n/.exec(text.slice(close))?.[0].length ?? 0);
  return {from, to, bytes:text.slice(from, to)};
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

type Original = { inputs: [string, string | null][]; dirs: string[] };
function prepareSetup(root: string, command: "init" | "update", options: InitOptions, dryRun: boolean, original?: Original, independent = false, importDrafts = false) {
  const prior = new Map(original?.inputs);
  const inputs = new Map<string, string | null>();
  function load(path: string): string | null {
    const text = prior.has(path) ? prior.get(path)! : read(root, path);
    inputs.set(path, text);
    return text;
  }
  const directory = settingsDir(root);
  const configPath = directory + "/config.yaml", manifest = directory + "/manifest.json";
  const raw = load(manifest),
    config = load(configPath);
  const metadata = raw === null ? null : readManifest(raw,manifest);
  const hashes = metadata?.hashes ?? {},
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
  function finish(dirs: string[], plan?: ReturnType<typeof blueprint>) {
    const selected = plan?.selected;
    const stamp: string = revision(JSON.stringify([command, selected, [...inputs], dirs, changes, plan?.profile, version]));
    const report = { version, revision: stamp, dryRun, selected, dirs, files: changes.map((c) => c.path), conflicts };
    return { report, inputs, changes, settings:plan?.settings, installed, metadata };
  }
  if (importDrafts) {
    if (!config || Object.values(options).some(value => value !== undefined))
      throw Error("Для --import-drafts нужна существующая конфигурация без переопределений");
    const settings = resolveConfig(root);
    // Владелец шаблона, индекса и инструкций остаётся прежним.
    change(manifest, raw, JSON.stringify({format:1, version, registryFormat:3, hashes}, null, 2) + "\n");
    return {...finish([]), settings};
  }
  if (!installed && config !== null) {
    conflict(configPath, "Существующая конфигурация без манифеста. Перенесите её перед init.");
    return finish([]);
  }
  const plan = blueprint(root, options, installed);
  const { plans, assets } = plan;
  const folders = [
    directory,
    "docs",
    plans,
    assets,
    ...["active", "verifying", "completed", "cancelled"].map((s) => plans + "/" + s),
  ];
  const needed: string[] = missing(root, folders);
  const dirs = original ? folders.filter(path => original.dirs.includes(path)) : needed;
  if (needed.some(path => !dirs.includes(path))) throw Error("Изменились каталоги проекта");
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
    const previous = managedBlock(body);
    if (previous === null && !hashes[instructions]) {
      const prefix = body && !body.endsWith("\n") ? lines(body, "\n") : "";
      change(instructions, before, body + prefix + desired);
    } else if (!previous || !hashes[instructions]) {
      conflict(instructions, "Проверьте владение и границы блока " + start + " … " + end);
    } else {
      const {from, to, bytes:block} = previous;
      if (revision(block) !== hashes[instructions] && block !== desired)
        conflict(instructions, difference(block, desired));
      else change(instructions, before, body.slice(0, from) + desired + body.slice(to));
    }
    if (desired) next[instructions] = revision(desired);
  }
  change(manifest, raw, JSON.stringify({ format: 1, version, registryFormat:installed && !independent ? metadata?.registryFormat : 3, hashes: next }, null, 2) + "\n");
  return finish(dirs, plan);
}

export type InitResult = ReturnType<typeof prepareSetup>["report"] & {
  registry: import("../core/registry.js").Decision & {
    action: "create" | "attach" | "reuse" | "independent" | "import-drafts" | "none";
    project?: string;
    protocol?: 3;
    message?: string;
    plans?: import("./independent-start.js").IndependentPlan[];
    fields?: string[];
  };
};

export async function initProject(root: string, options: InitOptions = {}): Promise<InitResult> {
  for (const key of ["mode", "authority"]) if (key in options) throw Error("Параметр " + key + " удалён");
  const { dryRun, revision, registry, projectId, independent, importDrafts, ...files } = options;
  for (const key of Object.keys(files))
    if (!["schema","type","provider","agents","branch","language"].includes(key))
      throw Error("Неизвестный параметр init " + key);
  if (dryRun !== undefined && typeof dryRun !== "boolean") throw Error("Проверьте dryRun");
  const selected = structuredClone(files);
  return initialize(root, {dryRun, revision, registry, projectId, independent, importDrafts},
    (directory: string, original?: Original) => prepareSetup(directory, "init", selected, dryRun === true, original, independent, importDrafts));
}

export function updateProject(root: string, settings: Settings = {}) {
  return withSetupLock(root, (directory: string) => {
    guardSetup(directory);
    const {report, changes, inputs} = prepareSetup(directory, "update", {}, settings.dryRun === true);
    if (settings.revision !== undefined && settings.revision !== report.revision)
      throw Error("Редакция изменилась, повторите --dry-run");
    if (!report.dryRun && !report.conflicts.length) apply(directory, report.dirs, changes, inputs);
    return report;
  });
}
