import { readGitState } from "./git-registry.js";
import { selectionApi } from "../application/next.js";
import { coordinate, writeAssigned } from "../application/coordination.js";
import { graph } from "../application/graph.js";
import { complete, receipt, closedSeries } from "../application/complete.js";
import { acceptanceSnapshot } from "../application/acceptance.js";
import { delivery, deliverySnapshot } from "../application/evidence.js";
import { verifyChange } from "../application/verify-change.js";
import { finalIssues } from "../core/lifecycle.js";
import { transition } from "../application/transition.js";
import { stringify } from "yaml";
import { loadSchema } from "../schemas/registry.js";
import { readSelector, readHeader, assertTemplate, PlanFormatError } from "../core/diagnostics.js";


import { readiness } from "../application/readiness.mjs";
import { mr } from "../application/change.mjs";
import { documentPaths, inventory } from "../validation/snapshot.mjs";
import { validateDocuments } from "../validation/documents.mjs";
import { snapshotPlans, planDiff } from "../application/diff.mjs";
import { planReview } from "../application/review.mjs";
import { planOverlaps } from "../application/overlaps.js";
import { contractHistory } from "../application/history.js";
import { compareSnapshot, readChanges } from "../git/snapshot.mjs";
import { measureChanges } from "../git/size.mjs";
import { summary, projectStage, view } from "../application/views.mjs";
import { relatedStage } from "../application/context.mjs";
import { validate } from "../application/validate.mjs";
import { revision } from "../markdown/entities.mjs";
import { write } from "../application/write.mjs";
import { candidates, catalog } from "./catalog.js";
import { validDate, workspace } from "../validation/workspace.js";
import { roots } from "../config/roots.mjs";
import { markdown } from "../markdown/parser.mjs";
import { planTitles, selection } from "../markdown/sections.mjs";
import { configPath } from "./profiles.mjs";
import { resolveSchema, validId } from "../schemas/registry.js";
import { isDeepStrictEqual } from "node:util";
import { strategyKeys } from "../core/strategy.js";
import { identityWithoutMigration, assertNoDeliveryMigration, fingerprint, pendingTransaction, git, read, transaction } from "./transactions.mjs";

function scan(storage, scope, status) {
  return catalog(storage, scope, status).map(entry => entry.record);
}

function list(storage, { scope, status = "active", type, search = "" } = {}) {
  if (type !== undefined && !validId(type)) throw Error("Проверьте --type");
  const terms = search.trim().toLowerCase().split(/\s+/);
  return scan(storage, scope, status)
    .filter(({ supported, type: kind, id, slug, title, path }) => {
      const haystack = [id, slug, title, path].join(" ").toLowerCase();
      return (!type || (type === "legacy" ? !supported : kind === type)) && terms.every((term) => haystack.includes(term));
    })
    .map(({ text, title, ...meta }) => {
      try { return { ...meta, ...storage.metadata(text) }; }
      catch (error) { return {...meta, diagnostics:[{message:error.message}]}; }
    });
}

function locate(storage, key, previous) {
  if (!key) throw Error("Укажите ID или slug");
  const all = candidates(storage, key, previous);
  const hits = all.filter((p) => p.id === key || p.slug === key);
  const duplicates = hits[0]?.id ? all.filter((p) => p.id === hits[0].id) : [];
  if (duplicates.length > 1) throw Error("Повтор ID: " + duplicates.map((p) => p.path).join(", "));
  if (!hits.length) throw Error("План не найден: " + key);
  if (hits.length !== 1) throw Error("Укажите ID: " + hits.map((p) => p.id + " " + p.path).join(", "));
  return hits[0];
}

function render({ format, owner, area }, { name, issue, base, strategy, schema }, id, date, pos, sha, branch) {
  const sdk = format === "sdk";
  const meta = sdk ? "kind: guide\nscope: execution-plans" : "kind: exec-plan\nscope: repository";
  const fields = {
    "Вид плана": "feature",
    ID: id,
    [sdk ? "Состояние работы" : "Статус"]: "active",
    Приоритет: "{{приоритет}}",
    Владелец: owner,
    "Начат / обновлён": date,
    "Следующий пересмотр": "{{дата}}",
    Связано: issue,
  };
  const header =
    Object.entries(fields)
      .map(([k, v]) => "- **" + k + ":** " + v)
      .join("\n") + "\n\n";
  const table = [
    "| Поле | Значение |",
    "| --- | --- |",
    "| Автор и участники приёмки | {{участники}} |",
    "| Стадия работы | Draft |",
    "| Исходное состояние | " + pos.branch + " " + pos.head + ", база " + base + " " + sha + " |",
    "| Планирование | " + branch + " |",
    "| Область | " + area + " |",
  ].join("\n");
  const prefix = `---\n${meta}\n${stringify({schema,schemaVersion:2,strategy})}---\n\n# ${name}\n\n`;
  const passport = (sdk ? "" : header) + table + "\n\n";
  const sections = planTitles.map((title, i) => "## " + title + "\n\n" + (i ? "" : passport)).join("");
  return prefix + (sdk ? header : "") + sections + (sdk ? "## Критерии приёмки\n\n" : "");
}

function create(storage, options) {
  const { root, owners } = storage;
  const { name, slug, issue, base = storage.base, scope = storage.scope } = options;
  const input = Object.fromEntries(strategyKeys.filter(key => options[key] !== undefined).map(key => [key, options[key]]));
  const compositionInput = options.composition === undefined ? undefined : structuredClone(options.composition);
  const composed = compositionInput === undefined ? undefined : storage.resolveComposition(compositionInput);
  if (storage.coordination?.mode === "single-owner" && composed?.profile.family === "enterprise" &&
      "count" in composed.composition.actors && !composed.composition.ownership) throw Error("OWNER_REQUIRED");
  const stageFiles = composed ? structuredClone(options.stageFiles ?? {}) : undefined;
  const sections = composed ? structuredClone(options.sections ?? {}) : undefined;
  if (composed && Object.keys(input).length) throw Error("Укажите strategy в composition");
  if (!composed && !storage.portable && (!input.delivery || !input.target || base !== storage.base || options["target-branch"] !== undefined))
    throw Error("Для enterprise укажите --delivery и --target из настроек проекта");
  if (Object.keys(input).length && !input.delivery) throw Error("Проверьте --delivery и схему плана");
  const strategy = composed?.composition.strategy ?? storage.resolve(input);
  const passport = options.passport && structuredClone(options.passport);
  if (passport !== undefined && (composed?.profile.family !== "enterprise" ||
      !("count" in composed.composition.actors) || !passport || typeof passport !== "object" || Array.isArray(passport) ||
      Object.entries(passport).some(([k,v]) => !["owner","participants","reviewDate"].includes(k) ||
        typeof v !== "string" || /[\r\n|]/.test(v)) ||
      (passport.reviewDate && !validDate(passport.reviewDate))))
    throw Error("Проверьте параметры плана — паспорт и дату пересмотра YYYY-MM-DD");
  const params = { ...(passport && {passport}), schema:composed?.profile.id ?? storage.profile.id, name, slug, issue, base, scope, strategy, configRevision: storage.configRevision,
    ...(composed && { composition:composed.composition, definitionsSha256:composed.definitionsSha256, stageFiles, sections }) };
  const owner = owners.get(scope);
  if (!owner || typeof slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    throw Error("Проверьте --scope и --slug");
  const branch = storage.branch.replaceAll("{slug}", slug);
  if (
    ![name, issue, base, owner.owner, owner.area, branch].every(
      (v) => typeof v === "string" && v.trim() && !/[\r\n|\[\]]/.test(v),
    )
  )
    throw Error("Проверьте параметры плана");
  const matches = (plan) => scan(storage).filter((p) => p.id === plan.id || p.slug === slug);
  function prepare(pos, date, saved) {
    const original = saved?.files?.[1]?.before;
    const file = date + "-" + slug + ".md",
      dir = owner.dir + "/active/";
    const path = dir + file,
      index = dir + "README.md";
    const id = "PLAN-" + date.replaceAll("-", "") + "-" + slug.toUpperCase();
    const before = original ?? read(root, index);
    const plan = { id, slug, path, strategy };
    if (
      matches(plan).some((p) => original === undefined || p.path !== path) ||
      before?.includes("](" + file + ")")
    )
      throw Error("Уже существует " + slug);
    const template = storage.portable ? null : read(root, owner.template);
    if (!storage.portable) assertTemplate(template ?? "", storage.profile.id);
    const headings = template && markdown(template).slice(1);
    if (!storage.portable && (headings?.length !== planTitles.length || headings.some((p, i) => p.title !== planTitles[i])))
      throw Error("Проверьте 24 раздела шаблона " + owner.template);
    // Обновление удалённой ветки не меняет уже начатую операцию.
    const verify = ["-c", "core.warnAmbiguousRefs=true", "rev-parse", "--verify", "--end-of-options"];
    const sha = saved?.baseSha ?? git(root, ...verify, base + "^{commit}");
    if (typeof sha !== "string" || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha)) throw Error("Проверьте SHA базы");
    let text;
    if (composed) {
      const content = { ...sections };
      if (composed.profile.family === "enterprise") {
        const original = render({...owner, owner:passport?.owner || owner.owner}, params, id, date, pos, sha, branch);
        let first = markdown(original)[1].body.replace(/^- \*\*(?:Вид плана|ID|Статус|Приоритет):\*\*.*\n/gm, "");
        if ("count" in composed.composition.actors) {
          // Неизвестные реквизиты оставляем для заполнения до ревью.
          first = first.replace(/^- \*\*Владелец:\*\* \{\{владелец\}\}\n/m, "")
            .replace(/^- \*\*Следующий пересмотр:\*\* .*\n/m, () => passport?.reviewDate
              ? "- **Следующий пересмотр:** " + passport.reviewDate + "\n" : "")
            .replace("| Автор и участники приёмки | {{участники}} |", () =>
              "| Автор и участники приёмки | " + (passport?.participants ?? "") + " |")
            .replace("\n| Поле |", "\n\n| Поле |");
        }
        content.passport = first.trim() + (content.passport ? "\n\n" + content.passport : "");
      }
      text = storage.render({ id, title: name, composition: compositionInput, stageFiles, sections: content });
    } else {
      text = storage.portable ? storage.portable.render({ id, title: name, strategy }) : render(owner, params, id, date, pos, sha, branch);
    }
    const row = storage.portable && before?.includes("| Priority")
      ? "| Pending | [" + name + "](" + file + ") | Fill in the plan | Pending |"
      : "| Уточнить | [" + name + "](" + file + ") | Заполнить паспорт | Уточнить |";
    const after = before?.replace(
      storage.portable ? /^\| (?:Priority|Приоритет).*(?:\r?\n\|.*)+/m : /^\| Приоритет.*(?:\r?\n\|.*)+/m,
      (m) => m + (before.includes("\r\n") ? "\r\n" : "\n") + row,
    );
    if (!after || after === before) throw Error("Проверьте таблицу " + index);
    return {
      baseSha: sha,
      plan: { ...plan, revision: revision(text), filled: 0, next: storage.portable ? "Заполните обязательные разделы схемы" : "Заполните паспорт, раздел 1" },
      dirs: ["current", "mockups", "implementation", "diagrams", "mr"].map(
        (part) => owner.assets + "/" + slug + "/" + part,
      ),
      files: [
        { path, before: null, after: text },
        { path: index, before, after },
      ],
    };
  }
  function guard() {
    storage.checkRules();
    if (composed && !isDeepStrictEqual(storage.resolveComposition(compositionInput), composed))
      throw new PlanFormatError("DEFINITIONS_CHANGED");
  }
  const checks = { saved: pendingTransaction(root, params), guard, rollback: false };
  return transaction(root, params, options.dryRun || options["dry-run"], prepare, (plan) => {
    const found = matches(plan);
    if (found.length !== 1 || found[0].id !== plan.id || found[0].path !== plan.path)
      throw Error("Проверьте единственность плана");
  }, checks);
}

export function checkStrategyRules(root, profile, configRevision) {
  assertNoDeliveryMigration(root);
  checkConfiguration(root,profile,configRevision);
}

function checkConfiguration(root,profile,configRevision) {
  const current = resolveSchema(root, profile.id);
  if (!isDeepStrictEqual(current.profile, profile) ||
      fingerprint(root, configPath(root)) !== configRevision)
    throw Error("Изменилась конфигурация или схема. Перечитайте проект через createPlanStage.");
}

export function createPlanStage({ root, config = {}, configRevision = undefined, provider, hooks, portable: isPortable, document, onStorage }) {
  const portable = isPortable ? document : undefined;
  const storage = Object.assign(roots(root, config), document, {hooks, size:{...config.size, classify:hooks.classify}});
  storage.configRevision = configRevision;
  storage.coordination = config.coordination;
  const checkRules = () => checkStrategyRules(storage.root, document.profile, configRevision);
  storage.checkIdentity = () => {
    const identity = identityWithoutMigration(storage.root);
    checkConfiguration(storage.root, document.profile, configRevision);
    return identity;
  };
  storage.checkBinding = () => {
    const {binding} = readGitState(storage.root,true);
    checkConfiguration(storage.root, document.profile, configRevision);
    return binding;
  };
  storage.checkRules = checkRules;
  storage.format = {family:document.profile.family, version:config.version, schema: config.schema, schemaVersion: config.schemaVersion, verifyStrategy(strategy) {
    checkRules();
    document.verifyStrategy(strategy);
  }};
  storage.portable = portable && { ...portable, checkRules, delivery: config.workflow?.delivery };
  // Корень и индексы общие. Контекст проверки создаётся отдельно для каждого документа.
  storage.forDocument = (text) => {
    const selector = readSelector(text);
    if (selector.schemaVersion !== 4 || selector.schema === document.profile.id) return storage;
    const profile = loadSchema(storage.root, selector.schema);
    const format = { schema:profile.id, family:profile.family, version:2 };
    const portable = profile.family === "enterprise" ? undefined : { ...document, profile, checkRules };
    return { ...storage, profile, format, portable };
  };
  function metadata(text) {
    const { header, parsed, policy, profile: selected } = document.resolveDocument(text);
    if (header.schemaVersion === 2) checkRules();
    const { offset, ...format } = header;
    return { schema:selected.id, ...format,
      ...(header.schemaVersion === 4 && header.composition.ownership && {ownership:header.composition.ownership}), deliveryPolicy:policy?.deliveryPolicy, planDelivery:structuredClone(policy?.planDelivery),
      ...(header.schemaVersion !== 2 && { diagnostics:parsed.diagnostics }) };
  }
  storage.metadata = metadata;
  onStorage?.(storage);
  function card(key, stage, inspect) {
    const doc = get(key);
    const selected = storage.forDocument(doc.text);
    return selected.portable ? overview(key, stage, doc) : {...inspect(doc, selected), ...metadata(doc.text)};
  }
  const compare = ({ base = storage.base, head }, inspect) =>
    compareSnapshot(storage.root, { base, head }, inspect);
  let previous;
  const get = (key) => {
    previous = locate(storage, key, previous);
    const { title, ...plan } = previous;
    return { ...plan, ...metadata(plan.text), revision: revision(plan.text) };
  };
  function withPlan(key, action) {
    const doc = get(key);
    return action(storage.forDocument(doc.text), doc);
  }
  function overview(key, stage, doc = get(key)) {
    const { plan, diagnostics } = document.parse(doc.text);
    if (!plan) throw Error(diagnostics[0].message);
    const steps = plan.stages.filter(s => s.status !== "Retired");
    if (stage && !steps.some(s => s.id === stage)) throw Error("Неизвестный шаг " + stage);
    const value = stage ? steps.find(s => s.id === stage) :
      { id: plan.id, status: plan.status, steps, totals: { stages: steps.length }, missing: diagnostics };
    return { ...value, strategy: plan.strategy };
  }
  /** @param {{ base?: string }} [options] */
  const checkAll = (options = {}) => workspace(storage, options, document.baselineHeader);
  const snapshot = (ref) => snapshotPlans(storage.root, ref, config, document.baselineHeader);
  /** @param {string} key @param {import("../application/history.js").HistoryOptions} [options] */
  const contracts = (key, options = {}) =>
    contractHistory(storage.root, key, options, snapshot, () => scan(storage).filter(p => p.supported));
  function review(plan, options, snapshotConfig) {
    const selected = snapshotConfig ? {
      ...storage, ...roots(storage.root, snapshotConfig, () => undefined),
      format: {schema:plan.schema, family:plan.family, version:2},
    } : storage.forDocument(plan.text);
    const report = planReview(storage.root, plan, options, selected);
    const history = contractHistory(storage.root, plan.id, {
      from:report.comparison.base, to:options.head, stage:options.stage
    }, snapshot, () => [plan]);
    return {...report, contracts:history};
  }
  function validateDocument(plan, options, removals) {
    const selected = storage.forDocument(plan.text);
    if (!selected.portable) {
      const series = plan.status === "completed" ? closedSeries(selected,plan.id,plan.text) : undefined;
      const result = validate(selected, plan, options, removals, series);
      result.errors.push(...(plan.diagnostics ?? []));
      return result;
    }
    const { mode = "review", stage } = options ?? {};
    if (!["draft", "review", "stage", "final"].includes(mode) || (mode === "stage") !== Boolean(stage)) throw Error("Проверьте режим проверки");
    const result = document.parse(plan.text);
    const { plan: model, diagnostics } = result;
    if (stage && !model?.stages.some(s => s.id === stage)) throw Error("Проверьте ID этапа");
    const { pending, errors } = mode === "final"
      ? finalIssues(result) : { pending: [], errors: [] };
    return { id: plan.id, revision: plan.revision, mode, errors: [...diagnostics, ...errors], pending, warnings: [] };
  }
  return {
    ...selectionApi(storage,config,provider),
    doctor: checkAll,
    checkAll,
    readiness: (key, options = {}) =>
      withPlan(key, (selected, doc) => readiness(selected, doc, options, provider)),
    mr: (key, options) => mr(storage, config, key, options),
    checkMr: (key, options) => mr(storage, config, key, options, true),
    inventory: (files) => inventory(files, documentPaths(storage)),
    validateDocuments: (input) => validateDocuments(input, storage),
    snapshotPlans: snapshot,
    contracts,
    diff: (key, options = {}) => planDiff(storage.root, key, options, config, document.baselineHeader),
    /** @param {string} key @param {{base?: string, head?: string, [key: string]: unknown}} [options] */
    review: (key, { base = storage.base, head, ...options } = {}) => {
      if (head === undefined) return review(get(key), { ...options, base });
      const { sha, plans, config: snapshotConfig } = snapshotPlans(storage.root, head, config, document.baselineHeader, true);
      const matches = plans.filter((p) => p.id === key || p.slug === key);
      if (matches.length !== 1 || !matches[0].id || plans.some((p) => p !== matches[0] && p.id === matches[0].id))
        throw Error("Укажите один план функции в редакции " + sha);
      return review(matches[0], { ...options, base, head: sha }, snapshotConfig);
    },
    /** @param {string} key @param {{refs?: string[]}} [options] */
    overlaps: (key, { refs = [] } = {}) => {
      if (!Array.isArray(refs)) throw Error("Укажите список редакций Git");
      return planOverlaps(scan(storage), key, [...new Set(refs)].map(snapshot));
    },
    compareSnapshot: compare,
    readChanges: (options = {}) => compare(options, (snapshot) => readChanges(snapshot, config)),
    measureChanges: (options = {}) =>
      compare(options, (snapshot) => measureChanges(snapshot, { ...storage.size, ...options })),
    /** @param {string} key @param {import("../index.js").ValidationOptions} [options] */
    validate: (key, options) => validateDocument(get(key), options),
    /** @param {string} key @param {import("../core/delivery.js").DeliveryOptions | string} [evidence] */
    verifyChange: (key, evidence) => verifyChange({
      root: storage.root, locate: get, resolve: document.resolveDocument,
      validate: (doc, removals) => validateDocument(doc, {mode:"final"}, removals),
      delivery: (doc, input) => deliverySnapshot(storage, config, provider, doc, input),
    }, key, evidence),
    /** @param {string} key @param {{stage?: string}} [options] */
    status: (key, { stage } = {}) =>
      card(key, stage, (doc, storage) => stage ? projectStage(doc, stage, storage) : summary(doc, false, storage)),
    /** @param {string} key @returns {{id: string, revision: string, next: string|null, steps?: {id:string,available:boolean,blocked:string[]}[]}} */
    next: (key) => {
      const doc = get(key);
      const selected = storage.forDocument(doc.text);
      if (!selected.portable) return summary(doc, true, selected);
      // Подсказка по одному снимку документа. Подтверждение поставки выполняет delivery.
      const result = overview(key, undefined, doc);
      const next = result.status === "active" && !result.missing.length
        ? result.steps.find(s => ["Pending", "In progress", "InProgress"].includes(s.status) && !s.dependencies.length)
        : null;
      return { id: doc.id, revision: doc.revision, next: next?.id ?? null };
    },
    stage: (key, id) => card(key, id, (doc, storage) => view(doc, "stage", id, storage)),
    /** @param {string} key @param {{stage?: string}} [options] */
    impact: (key, { stage } = {}) => withPlan(key, (selected, doc) => view(doc, "impact", stage, selected)),
    /** @param {string} key @param {{stage?: string}} [options] */
    roadmap: (key, { stage } = {}) =>
      card(key, stage, (doc, storage) => stage ? projectStage(doc, stage, storage) : view(doc, "roadmap", undefined, storage)),
    /** @param {string} key @param {string} id @param {{full?:boolean,revision?:string}} [options] */
    context: (key, id, options) => withPlan(key, (selected, doc) => relatedStage(selected, doc, id, options)),
    /** @param {{scope?: string, status?: string, type?: string, search?: string}} [options] @returns {import("../index.js").CatalogPlan[]} */
    list: (options) => list(storage, options),
    /** @param {string} key @param {import("../core/delivery.js").DeliveryOptions | string} [options] */
    delivery: (key, options) => delivery(storage, config, provider, get(key), options),
    /** @param {string} key @param {import("../core/delivery.js").DeliveryOptions | string} evidence */
    acceptance: async (key, evidence) => (await acceptanceSnapshot(storage, config, provider, get(key), evidence)).acceptance,
    /** @param {string} key @param {import("../application/complete.js").CompleteOptions} options */
    complete: (key, options) => complete(storage, config, provider, key, options),
    /** @param {string} key @param {{revision?: string}} [options] */
    receipt: (key, options) => receipt(storage, get(key), options),
    /** @param {string} key @param {import("../core/delivery.js").DeliveryOptions | string} [options] */
    graph: async (key, options) => graph(storage, config, provider, get(key), options),
    /** @param {string} key @param {import("../application/coordination.js").CoordinationOptions} options */
    coordinate: (key, options) => withPlan(key, (selected, doc) => coordinate(selected, doc, options)),
    /** @param {string} key @param {import("../core/conflicts.js").Assignment} assignment @param {import("../application/coordination.js").AssignedEdit} options */
    writeAssigned: (key, assignment, options) => writeAssigned(storage, () => get(key), assignment, options),
    locate: get,
    /** @param {string} key @param {string} section @param {{links?: boolean}} [options] */
    read: (key, section, options) => selection(get(key).text, section, options),
    /** @param {string} key @param {import("../core/lifecycle.js").Action} action @param {import("../core/lifecycle.js").Options} options */
    transition: (key, action, options) => transition(storage, key, action, options),
    /** @param {string} key @param {import("../index.js").WriteOptions} options @returns {{id:string, revision:string, changed:boolean, entityId?:string, excess?:number, pending:string[], next?:string}} */
    write: (key, options) => write(storage, () => get(key), options, undefined, key),
    /** @param {import("../index.js").CreateOptions} options @returns {{id:string, slug:string, path:string, revision:string, filled:number, next:string, strategy:import("../core/strategy.js").PlanStrategy}} */
    create: (options) => create(storage, options),
  };
}
