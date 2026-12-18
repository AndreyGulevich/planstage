import { branch as validBranch } from "../core/strategy.js";
import { configPath } from "../storage/profiles.mjs";
import { read } from "../storage/transactions.mjs";
import { configPath as coreConfig } from "../kernel/project.mjs";
import { selectAgents } from "../agents/adapters.js";
import { stringify } from "yaml";
import { resolveProject } from "../config/resolve.js";
import { renderTemplate } from "../schemas/document.js";
import { rules, type Data, type Language } from "../schemas/registry.js";

// Разделяем установщики до проверки формата. Ошибка чтения одного
// файла не служит поводом создать конфигурацию другого формата.
export function usesCoreSetup(root: string, format?: string, legacyOperation = false) {
  if (format !== undefined && !["4", "6"].includes(format)) throw Error("Укажите --schema-version 4 или 6");
  if (format === "6") {
    if (legacyOperation) throw Error("Для прежнего реестра укажите init --schema-version 4");
    return true;
  }
  const core = read(root, coreConfig) !== null;
  const previous = read(root, ".planstage/config.yaml") !== null || read(root, ".planflow/config.yaml") !== null;
  if (legacyOperation || format === "4") {
    if (core && !previous) throw Error("В этом проекте уже настроен Core");
    return false;
  }
  return core || !previous;
}

export interface InitOptions {
  registry?: import("../core/registry.js").Registry;
  projectId?: string;
  independent?: boolean;
  importDrafts?: boolean;
  dryRun?: boolean;
  revision?: string;
  type?: string;
  schema?: string;
  language?: string;
  provider?: string;
  agents?: string[];
  branch?: string;
}
export const instructions = "AGENTS.md";
export const start = "<!-- planstage:start -->",
  end = "<!-- planstage:end -->";
const delivery = new Map([
  ["local", "commit"],
  ["github", "pr"],
  ["gitlab", "mr"],
  ["manual", "manual"],
]);
const legacy = "enterprise";

function initial(options: InitOptions) {
  const { type = "generic", schema = "standard", language = "ru", agents = ["codex"] } = options;
  const strict = schema === legacy;
  const { provider = strict ? "gitlab" : "local", branch = strict ? "next" : "main" } = options;
  if (!delivery.has(provider) || !validBranch(branch))
    throw Error("Проверьте провайдера и имя целевой ветки");
  const remote = provider === "gitlab" || provider === "github";
  return {
    version: 2,
    ...(strict && { planDelivery: { allowed: ["direct-mr"], epicMerge: [] } }),
    project: { type, language },
    schema,
    storage: strict
      ? { plans: "docs/exec-plans", assets: "docs/feature-assets" }
      : { plans: "docs/plans", assets: "docs/plan-assets" },
    git: { base: (remote ? "origin/" : "") + branch, target: "refs/heads/" + branch },
    provider: { type: provider },
    workflow: {
      ...(!strict && { delivery: delivery.get(provider) }),
      requireFinalAcceptance: true,
      ...(strict && Object.fromEntries(rules.map((key) => [key, true]))),
    },
    size: { analyzer: strict ? "typescript" : "git" },
    agents,
  };
}

export function blueprint(root: string, options: InitOptions, installed: boolean) {
  const seed = installed ? undefined : initial(options);
  const { config, profile } = resolveProject(root, seed);
  const project = config.project as Data,
    storage = config.storage as Data;
  const language = project.language as Language,
    en = language === "en";
  const agents = config.agents as string[],
    provider = (config.provider as Data)?.type as string;
  const strict = profile.family === legacy;
  selectAgents(agents);
  if (
    !delivery.has(provider) ||
    (!strict && delivery.get(provider) !== (config.workflow as Data).delivery)
  )
    throw Error("Проверьте agents, provider и workflow.delivery");
  if (strict && (en || provider !== "gitlab"))
    throw Error("Для enterprise нужны ru, GitLab и строгая политика поставки");
  const plans = strict ? "docs/exec-plans" : "docs/plans",
    assets = strict ? "docs/feature-assets" : "docs/plan-assets";
  if (storage?.plans !== plans || storage.assets !== assets || storage.template || config.scopes)
    throw Error("Перенос каталогов и настройка scopes требуют отдельной миграции");
  const selected: InitOptions = {
    type: project.type as string,
    schema: profile.id,
    language,
    provider,
    agents,
    branch: String((config.git as Data)?.target).replace(/^refs\/heads\//, ""),
  };
  if (
    installed &&
    Object.entries(options).some(
      ([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(selected[k as keyof InitOptions])
    )
  )
    throw Error("Параметры отличаются. Измените " + configPath(root) + " и выполните update --dry-run");
  const template = renderTemplate(profile, language);
  const block = [
    start,
    "## PlanStage",
    "",
    (en ? "Plans" : "Планы") + " — \x60" + plans + "/active/\x60 (" + profile.id + ").",
    en
      ? "Run \x60planstage doctor\x60 before editing and \x60planstage check --all\x60 after edits."
      : "Перед правками выполните \x60planstage doctor\x60, после — \x60planstage check --all\x60.",
    end,
  ].join("\n");
  const index = en
    ? "# Active plans\n\n| Priority | Plan | Next step | Review |"
    : "# Активные планы\n\n| Приоритет | План | Следующий шаг | Пересмотр |";
  return {
    selected,
    settings: config,
    profile,
    plans,
    assets,
    template,
    block: agents.length ? block : "",
    index: index + "\n| --- | --- | --- | --- |\n",
    config: seed && stringify(seed),
  };
}
