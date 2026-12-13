import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

export const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

export function pathParts(name) {
  const parts = name.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /^\.git$/i.test(part) || /[\\:\0]|[. ]$/.test(part))
      throw Error("Недопустимый путь " + name);
  }
  return parts;
}

export function safe(root, name) {
  let path = root;
  for (const part of pathParts(name)) {
    path = join(path, part);
    if (stat(path)?.isSymbolicLink()) throw Error("Символическая ссылка " + path);
  }
  return path;
}

export function roots(directory, config, checkPath) {
  if (!stat(directory)?.isDirectory()) throw Error("Нужен каталог проекта");
  const root = realpathSync(directory);
  const check = checkPath ?? (path => safe(root, path));
  const { storage = {}, project = {}, git = {}, scopes = { project: {} } } = config;
  const plans = storage.plans ?? "docs/exec-plans";
  const owners = new Map();
  for (const [scope, options] of Object.entries(scopes)) {
    const prefix = options.root ?? ".";
    if (prefix !== ".") check(prefix);
    const dir = options.plans ?? (prefix === "." ? plans : prefix + "/" + plans);
    if (prefix !== "." && !dir.startsWith(prefix + "/")) throw Error("Проверьте корень " + scope);
    if ([...owners.values()].some((o) => o.dir === dir)) throw Error("Повтор каталога " + dir);
    const template = options.template ?? storage.template ?? plans + "/active/_feature-template.md";
    const assets = options.assets ?? storage.assets ?? "docs/feature-assets";
    // Стандартный шаблон проверяет read при создании плана. Недоступный active
    // должен попасть в отчёт каталога вместе с остальными состояниями.
    for (const path of [dir, assets]) check(path);
    if (options.template != null || storage.template != null) check(template);
    const { format = "feature", area = project.name ?? scope, owner = project.owner ?? "{{владелец}}" } = options;
    if (!["feature", "sdk"].includes(format)) throw Error("Проверьте формат " + scope);
    owners.set(scope, { dir, assets, template, area, owner, format });
  }
  const scope = config.defaultScope ?? owners.keys().next().value;
  if (!owners.has(scope)) throw Error("Не задан основной каталог");
  const { plan: branch = "codex/plan-{slug}", stage = "codex/stage-{slug}-{stage}" } = git.branches ?? {};
  if (typeof stage !== "string" || !stage.includes("{stage}") || /[|\s`]/.test(stage))
    throw Error("Проверьте шаблон ветки этапа");
  const integrations = storage.integrations ?? "docs/integrations";
  const related = storage.related ?? ["docs/features", "docs/architecture", "docs/superpowers/specs"];
  if (!Array.isArray(related)) throw Error("Проверьте пути связанных документов");
  for (const dir of [integrations, ...related]) check(dir);
  return { root, owners, scope, base: git.base, branch, stage, integrations, related };
}
