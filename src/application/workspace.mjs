import { installation, refusal } from "./installation.js";
import { environment, externalRefusal } from "./enroll.mjs";
import { catalog } from "../storage/catalog.js";
import { readBinding } from "../storage/git-registry.js";
import { actorContext, resolveActor, selectActor as saveActor } from "./actor.mjs";
import { revision } from "../markdown/entities.mjs";
import { review, reviewDate } from "./graph.js";
import { actorId } from "../core/composition.js";
import { creationRestriction } from "./document.js";
import { delivered } from "../core/lifecycle.js";
const reasons = (result) =>
  (result?.reasons ?? [result?.reason ?? "UNAVAILABLE"]).map((reason) =>
    typeof reason === "string" ? reason : reason.code,
  );
const sameRegistry = (before, after) =>
  before.registry === after.registry &&
  before.mode === after.mode &&
  before.source === after.source &&
  before.scope === after.scope &&
  before.version === after.version;

/** У нового плана уже есть все заголовки. Отсутствующий раздел или иная
 * ошибка документа не должны выглядеть как пустой шаблон после create.
 * @returns {boolean}
 */
function emptyDraft({ header, profile, parsed: { plan, diagnostics } }, id) {
  return header.schemaVersion === 4 && plan?.id === id && plan.status === "active" &&
    diagnostics.length > 0 && diagnostics.every((d) => d.code === "MISSING_SECTION") &&
    profile.sections.every(({ id }) => Object.hasOwn(plan.sections, id) &&
      ((profile.family === "enterprise" && id === "passport") || !plan.sections[id]));
}

export function workspace(base, api, guardedSelection) {
  const { storage, root, settings } = base;

  function actorOptionsScope() {
    base.check();
    const binding = readBinding(root);
    const project = settings.composition?.projectId;
    if (binding && (!binding.active || (project && binding.project !== project)))
      throw Error("BINDING_CHANGED");
    return {
      mode: binding ? "connected" : "local",
      actors: Object.keys(settings.composition?.actors ?? {}).filter(actorId).sort(),
    };
  }

  async function actorOptions() {
    try {
      return { ...actorOptionsScope(), ...resolveActor(base) };
    } catch (error) {
      return { mode:"unavailable", actors:[], actor:null, source:/** @type {const} */ ("unavailable"),
        ...(error.message === "ACTOR_SELECTION_INVALID" && {reason:error.message}) };
    }
  }

  /** @param {string} actor */
  async function selectActor(actor) {
    const state = installation(root,base.adapter);
    const denied = refusal(state) ?? (state.binding?.external && await externalRefusal(environment(base)));
    if (denied) throw Error(denied.reasons[0]);
    const scope = actorOptionsScope();
    return { ...scope, ...saveActor(base,actor) };
  }

  // The same catalog and document resolver as list, including the title and
  // review fields already parsed during the scan. No per-row locate or graph.
  function index(guards) {
    const issues = [];
    const entries = catalog(storage, undefined, undefined, issues);
    if (guards) {
      // Recheck identity, location and content after all asynchronous decisions.
      guards.push(() => {
        const currentIssues = [];
        const now = catalog(storage, undefined, undefined, currentIssues);
        if (
          JSON.stringify(issues) !== JSON.stringify(currentIssues) ||
          entries.length !== now.length ||
          entries.some(
            ({ record }, i) => record.path !== now[i].record.path || record.text !== now[i].record.text,
          )
        )
          throw Error("INPUT_CHANGED");
      });
    }
    const ids = new Set(),
      duplicates = new Set();
    for (const {
      record: { id },
    } of entries) {
      if (ids.has(id)) duplicates.add(id);
      ids.add(id);
    }
    const plans = entries.map(({ record, fields, validStatus }) => {
      const { id, title, slug, scope, status, text } = record;
      const row = {
        id,
        title: title || slug,
        scope,
        status,
        revision: revision(text),
        review: reviewDate(fields, status),
        blocked: status === "blocked",
        waiting: status === "verifying",
      };
      try {
        const document = api.resolveDocument(text);
        const { header, parsed } = document;
        const stages = parsed.plan?.stages ?? [];
        const leaves = stages.filter((s) => !["Group", "Retired"].includes(s.status));
        if (status === "active") {
          row.blocked = leaves.some((s) => s.status === "Blocked");
          row.waiting =
            leaves.length > 0 && leaves.every((s) => delivered(s.status, parsed.plan.strategy.delivery));
        }
        const validRecord = !!id && !duplicates.has(id) && validStatus;
        return {
          ...row,
          schema: document.profile.id,
          schemaVersion: header.schemaVersion,
          type: header.type ?? record.type,
          restriction: creationRestriction(document),
          invalid: !validRecord || !parsed.plan || !!parsed.diagnostics.length,
          draft: validRecord && emptyDraft(document, id),
        };
      } catch {
        return { ...row, invalid: true, draft: false };
      }
    });
    const partial = !!issues.length || plans.some((p) => p.invalid);
    const draftsOnly = partial && !issues.length && plans.every((p) => !p.invalid || p.draft);
    return { plans, partial, draftsOnly };
  }

  async function assignments() {
    const snapshot = await api.managed.assignments({});
    let binding;
    try {
      binding = readBinding(root);
    } catch {
      /* unreadable binding */
    }
    const { source } = binding ?? {};
    const mode = binding ? "connected" : undefined;
    const { scope, version } = snapshot;
    const issue = reasons(snapshot)[0] ?? "REGISTRY_UNAVAILABLE";
    const registry = snapshot.status === "READY" && mode ? null :
      issue === "INIT_REQUIRED" && installation(root,base.adapter).kind === "local-v2" ? "LOCAL_V2" : issue;
    return { mode, source, scope, version, registry, rows: registry ? [] : snapshot.assignments };
  }

  async function overview() {
    const { mode, registry } = await assignments();
    return { ...index(), mode, registry };
  }

  async function detail(id) {
    if (typeof id !== "string" || !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) throw Error();
    let doc, partial = false;
    try {
      doc = api.locate(id);
    } catch (error) {
      // A damaged sibling prevents a uniqueness proof. Show only local
      // content, never infer eligibility or acceptance from this scan.
      const issues = [];
      const matches = catalog(storage, undefined, undefined, issues).filter((e) => e.record.id === id);
      if (!issues.length || matches.length !== 1) throw error;
      const { record } = matches[0];
      doc = { ...record, revision: revision(record.text) };
      partial = true;
    }
    const model = api.resolveDocument(doc.text);
    const { plan } = model.parsed;
    if (!plan || plan.id !== id) throw Error();
    const snapshot = await assignments();
    const graph = partial ? null : await api.graph(id).catch(() => null);
    const acceptance = partial ? null : await api.acceptance(id).catch(() => null);
    const registryChanged = !partial && !sameRegistry(snapshot, await assignments());
    const rows = partial || registryChanged ? [] : snapshot.rows;
    if ((graph && graph.revision !== doc.revision) || (!partial && api.locate(id).revision !== doc.revision))
      throw Error();
    const acceptanceIssue = partial
      ? "INCOMPLETE_CATALOG"
      : registryChanged
        ? "STALE_SNAPSHOT"
        : acceptance?.revision && acceptance.revision !== doc.revision
          ? "INPUT_CHANGED"
          : null;
    const currentAcceptance = !acceptanceIssue && acceptance?.revision === doc.revision;
    const stages = plan.stages
      .filter((s) => s.status !== "Retired")
      .map(({ id: stage, title, status, dependencies }) => {
        const owner = rows.find((a) => a.plan === id && a.stage === stage);
        const choice = graph?.nodes.find((n) => n.id === stage)?.eligibility;
        return {
          id: stage,
          title,
          status,
          dependencies,
          owner: owner?.actor,
          stale: owner?.stale,
          planned: model.header.composition?.actors?.owners?.[stage],
          eligibility: choice?.status ?? "UNKNOWN",
          reasons: reasons(choice),
        };
      });
    return {
      id,
      title: plan.title,
      goal: plan.sections.goal,
      draft: emptyDraft(model, id),
      revision: doc.revision,
      stages,
      registry: registryChanged ? "STALE_SNAPSHOT" : snapshot.registry,
      partial,
      review: review(doc, doc.status),
      progress: graph?.progress,
      restriction: creationRestriction(model),
      acceptance: currentAcceptance ? acceptance.status : "UNKNOWN",
      acceptanceReasons: acceptanceIssue ? [acceptanceIssue] : acceptance?.reasons ?? ["ACCEPTANCE_UNAVAILABLE"],
      acceptanceOpenChecks: currentAcceptance ? acceptance.openChecks ?? [] : [],
    };
  }

  /** @param {string} [explicit] */
  async function work(explicit) {
    const selected = actorContext(base,explicit);
    const { actor, guardActor } = selected;
    const snapshot = await assignments();
    const { mode, registry, scope, version, rows } = snapshot;
    const guards = [];
    const checks = guardedSelection(guards,selected);
    const { plans, partial } = index(guards);
    const assigned = rows
      .filter((a) => a.actor === actor)
      .map(({ plan, stage, stale }) => ({ plan, stage, stale }));
    const available = [],
      denied = [],
      legacy = [];
    const result = { actor, source:selected.actorSource, mode, registry, partial, assigned, available, denied, legacy };
    for (const row of plans) {
      const { id: plan, revision } = row;
      if (!["active", "blocked"].includes(row.status)) continue;
      if (row.status === "blocked") {
        denied.push({ plan, reasons: ["PLAN_INACTIVE"] });
        continue;
      }
      if (row.invalid) {
        denied.push({ plan, reasons: ["INVALID_PLAN"] });
        continue;
      }
      // Recheck both managed and legacy delivery inputs after all reads.
      const choice =
        row.schemaVersion === 2
          ? await checks.legacy(plan).catch(() => null)
          : await checks.available({ plan, revision });
      if (row.schemaVersion === 2 && choice?.status === "READY" && choice.revision === revision) {
        legacy.push({ plan, stage: choice.next });
        continue;
      }
      if (
        registry ||
        !choice?.stages ||
        choice.scope !== scope ||
        choice.version !== version ||
        choice.revision !== revision
      ) {
        denied.push({ plan, reasons: choice?.stages ? ["STALE_SNAPSHOT"] : reasons(choice),
          ...(!choice?.stages && choice?.message && { message:choice.message }) });
        continue;
      }
      for (const entry of choice.stages) {
        const { stage } = entry;
        if (
          entry.status === "READY" &&
          choice.status === "READY" &&
          !entry.owner &&
          !rows.some((a) => a.plan === plan && a.stage === stage)
        )
          available.push({ plan, stage });
        else denied.push({ plan, stage, owner: entry.owner, reasons: reasons(entry),
          ...(entry.message && { message:entry.message }) });
      }
    }
    const after = await assignments();
    if (!sameRegistry(snapshot, after))
      return { ...result, registry: "STALE_SNAPSHOT", assigned: [], available: [], legacy: [], denied: [] };
    try {
      guardActor();
      for (const guard of guards) guard();
    } catch (error) {
      const reason = error.message === "ACTOR_CHANGED" || error.message === "ACTOR_SELECTION_INVALID"
        ? error.message : "INPUT_CHANGED";
      return { ...result, partial:true, assigned:[], available:[], legacy:[], denied:[{reasons:[reason]}] };
    }
    return result;
  }
  return { overview, detail, work, actorOptions, selectActor };
}
