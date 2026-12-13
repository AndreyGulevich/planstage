import { inspectEpic } from "./epic.js";
import type { PlanStrategy } from "../core/strategy.js";
import { currentPlan } from "../markdown/directory.js";
import { inspectChange, type DeliveryProvider } from "./change-provider.js";
import { snapshotDigest, type JsonValue, summarize, type DeliveryOptions, type DeliveryRecord, type DeliveryStep } from "../core/delivery.js";
import type { Project } from "../core/lifecycle.js";
import { loadSchema, record, type Data } from "../schemas/registry.js";
import { rows } from "../markdown/parser.mjs";
import { revision } from "../markdown/entities.mjs";
import { configPath } from "../storage/profiles.mjs";
import { fingerprint, git as runGit, read } from "../storage/transactions.mjs";
import { resolveBranch, resolveCommit, git } from "../git/snapshot.mjs";
import { cleanInput, reachable } from "../providers/local.mjs";
import { inspectWitness, witness } from "../providers/manual.js";
import { Blocked, type createGitlabProvider } from "../providers/gitlab.mjs";
import { ids, inspectPlan, confirmed } from "../validation/plan.mjs";
import { contractProject } from "../validation/contracts.mjs";
import { agreement } from "../validation/snapshot.mjs";
import { reference } from "./readiness.mjs";
import { card } from "./views.mjs";

type Doc = { id: string; slug: string; text: string; path: string; revision: string };
type Policy = { schema?: string; workflow?: Data; provider?: Data; git?: Data };
type Gitlab = ReturnType<typeof createGitlabProvider>;
type Info = ReturnType<typeof inspectPlan>;
type Stage = Pick<DeliveryStep, "id" | "checks" | "declared"> & { stageStatus?: string };
type CheckIssue = {
  stage: string;
  check: string;
  code: Extract<ReturnType<typeof inspectWitness>, string> | "MISSING_EVIDENCE" | "DUPLICATE_EVIDENCE" | "INPUT_MISMATCH";
};
const empty = (list: unknown) => Array.isArray(list) && !list.length;
const full = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function fromAgent(root: string, agent: NonNullable<DeliveryOptions["agent"]>, operation: Set<string>): DeliveryRecord[] {
  const { evidence: data, finish, author, limitations } = agent;
  if (
    !record(data) ||
    !record(finish) ||
    !record(finish.handoff) ||
    !record(finish.git) ||
    !record(finish.ci) ||
    !["PASS", "UNKNOWN"].includes(String(finish.ci.status)) ||
    !record(finish.diff) ||
    ![finish.diff.worktree, finish.diff.index].every((d) => record(d) && d.code === 0) ||
    ![data.missing, finish.problems, finish.outsideStage, finish.remaining, finish.missingChecks].every(empty) ||
    !Array.isArray(finish.git.changes) ||
    finish.git.changes.some((c) => c.index?.trim() || c.worktree?.trim()) ||
    data.invalid !== 0 ||
    !Array.isArray(data.runs)
  )
    return [];
  const { plan, stage, revision: hash, evidence } = finish.handoff;
  if (typeof plan !== "string" || typeof stage !== "string" || typeof hash !== "string" || !Array.isArray(evidence))
    return [];
  const snapshot = cleanInput(root,operation);
  const current = (v: unknown) => record(v) && Object.entries(snapshot).every(([key, value]) => v[key] === value);
  if (!current(data.snapshot) || finish.git.head !== snapshot.head) return [];
  const runs = data.runs;
  const latest = new Map<string, DeliveryRecord>();
  // finish перечисляет все успешные запуски. evidence упорядочен от новых к старым.
  for (const { check, id, log } of evidence) {
    const matches = runs.filter((r) => r.id === id);
    const run = matches[0];
    if (
      matches.length !== 1 ||
      run.schema !== 1 ||
      run.stable !== true ||
      run.code !== 0 ||
      !current(run.input) ||
      run.plan !== plan ||
      run.check !== check ||
      run.status !== "current" ||
      run.log !== log ||
      log !== ".cache/agent-cli/" + id + ".log"
    )
      throw Error("Нет текущего запуска");
    const first = runs.find((r) => r.plan === plan && r.check === check && r.status === "current");
    if (first === run && typeof run.logDigest === "string")
      latest.set(check, {
        plan,
        stage,
        check,
        source: "commit",
        revision: hash,
        input: snapshot.head,
        author,
        limitations,
        log,
        digest: run.logDigest,
        result: "passed",
      });
  }
  return [...latest.values()];
}

function portableStages(project: NonNullable<Project["portable"]>, text: string, final: boolean) {
  const { plan, diagnostics } = project.parse(text);
  if (final && (!plan || diagnostics.length)) return { stages:[], checks:plan?.checks.map(c => c.id) ?? [] };
  if (!plan || diagnostics.length) throw Error("Сначала проверьте формат плана");
  const leaves = plan.stages.filter((s) => !["Retired", "Group"].includes(s.status));
  const stages = leaves.map(({ id, start, end, status }) => {
    const value = rows(text.slice(start, end))[0]?.[6] ?? "";
    const checks = plan.checks
      .filter(
        (c) =>
          (leaves.length === 1 && (!final || !(ids(text.slice(c.start, c.end), "ST") as string[]).length)) ||
          plan.links.some((link) => link.stage === id && link.check === c.id) ||
          (ids(text.slice(c.start, c.end), "ST") as string[]).includes(id)
      )
      .map((c) => c.id);
    return { id, checks, ...(plan.strategy && {stageStatus:status}), declared: !value || value === "-" ? undefined : value };
  });
  return { stages, checks: plan.checks.map((c) => c.id) };
}

function stagesOf(info: Info): Stage[] {
  return [...info.steps.values()]
    .filter((s) => !["Retired", "Group"].includes(s.status))
    .map(({ id, checks }) => {
      const header = card(info.parts[18], id).split("#### 18.2.")[0]!;
      const declarations = [...header.matchAll(/^- (?:Коммит —|Слияние — Коммит)\s*(.*)$/gm)];
      const value = declarations[0]?.[1]?.trim();
      const declared = declarations.length > 1 ? "" : value?.replace(/^\x60([a-f0-9]+)\x60$/, "$1");
      return { id, checks: checks ?? [], declared };
    });
}

async function merged(
  project: Project,
  doc: Doc,
  info: Info,
  provider: Gitlab,
  target: string,
  id: string,
  input: string,
  final: boolean
) {
  const origin = contractProject(project.root);
  if (!origin || !provider?.capture || !target) throw Error();
  if (origin !== provider.project) throw new Blocked("Другой проект GitLab");
  const name = (template: string) => template.replaceAll("{slug}", doc.slug);
  const plan = reference(info.planning, "plan", name(project.branch!), origin);
  const header = card(info.parts[18], id).split("#### 18.2.")[0];
  const step = reference(header, id, name(project.stage!).replaceAll("{stage}", id), origin);
  if (step.sha !== input || info.steps.get(id).mr.match(/!(\d+)/)?.[1] !== String(step.iid))
    throw new Blocked("Другой MR или SHA");
  const capture = await provider.capture({
    target,
    refs: [plan, step],
    planPath: doc.path.replace(/\/(verifying|completed)\//, "/active/"),
    removals: [],
  });
  if (!capture.planText) throw Error("Нет редакции согласованного плана");
  const prior = inspectPlan({ plan: capture.planText, mode: "draft" }, project);
  if (
    prior.errors.length ||
    prior.planId !== doc.id ||
    JSON.stringify(agreement(info.sections, true)) !== JSON.stringify(agreement(prior.sections, true))
  )
    throw new Blocked("Изменён согласованный план");
  const { projectId, targetSha } = capture;
  const sources: (typeof capture.sources[number] & { approvers?: number[] })[] = capture.sources;
  if (sources[1]?.mergedSha !== input || sources[1].pipeline.status !== "success") throw Error();
  if (final && (!projectId || !full.test(targetSha) || !sources[0]?.approvers?.length ||
      sources[0]?.mergedSha !== plan.sha || sources.some(s => !s.pipeline?.id || s.pipeline.status !== "success")))
    throw Error();
  return { project: origin, projectId, target, targetSha, approvedRevision: revision(capture.planText),
    sources: sources.map(({stage, headSha, baseSha, mergedSha, approvers, pipeline}) => ({
      stage, headSha, baseSha, mergedSha, approvers, run: pipeline?.id, sha: pipeline?.sha
    })) };

}

// В снимок попадают только данные. Клиент провайдера и текст журналов остаются снаружи.
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
function proof(root: string, options: DeliveryOptions | string, final: boolean, recovering: boolean): DeliveryOptions {
  if (typeof options !== "string") return structuredClone(options);
  const text = read(root, options);
  if (text === null && final) return {};
  if (text === null) throw Error("Не найден файл подтверждений");
  try {
    const bundle = JSON.parse(text);
    if (!record(bundle) || (bundle.records !== undefined && !Array.isArray(bundle.records))) throw Error();
    return bundle;
  } catch {
    // Только при повторе незаконченной записи отсутствие свидетельств запускает проверяемый откат.
    if (recovering) return {};
    throw Error("Проверьте JSON подтверждений");
  }
}

function inputs(project: Project & {configRevision?: string | null}, policy: Policy, bundle: DeliveryOptions, strategy?: PlanStrategy, final = false) {
  const { root, portable } = project;
  const config = fingerprint(root, configPath(root));
  const profile = loadSchema(root, portable?.profile.id ?? "vinteo-v1");
  if ((project.configRevision !== undefined && config !== project.configRevision) ||
      (portable && snapshotDigest(json(profile)) !== snapshotDigest(json(portable.profile))))
    throw Error("Изменились правила или схема, заново откройте проект");
  const target = String(policy.git?.target ?? policy.git?.base ?? "");
  const localSha = (ref: string): string | null => {
    try { return strategy ? resolveBranch(root,ref) : resolveCommit(root,ref); } catch { return null; }
  };
  const gitMerge = final && strategy?.epicMerge === "git";
  const targetSha = strategy?.delivery === "mr" && !gitMerge ? null : localSha(target);
  const position = { branch: runGit(root, "rev-parse", "--abbrev-ref", "HEAD") as string, head: resolveCommit(root, "HEAD") as string,
    target, targetSha, ...(strategy && (strategy.delivery === "commit" || gitMerge) && { shallow:gitIsShallow(root) }),
    ...(gitMerge && { integrationSha:localSha("refs/heads/" + strategy.target) }),
    project: contractProject(root) ?? null };
  if (!bundle || (bundle.records !== undefined && !Array.isArray(bundle.records)))
    throw Error("Проверьте подтверждения");
  const logs = bundle.records?.map(r => {
    try { return fingerprint(root, r.log); } catch { return null; }
  });
  const records = bundle.records?.map(r => {
    if (!r) return null;
    const { plan, stage, check, source, revision, input, author, limitations, log, digest, result, name, reason } = r;
    return { plan, stage, check, source, revision, input, author, limitations, log, digest, result, name, reason };
  });
  const requests = (map: DeliveryOptions["pullRequests"]) => map && Object.fromEntries(
    Object.entries(map).map(([stage, r]) => [stage, r && {
      number:r.number, target:r.target, base:r.base, head:r.head, merged:r.merged
    }]));
  const epicRequest = final && strategy?.epicMerge === "mr" ? bundle.epicRequest : undefined;
  const evidence = { records, ...(epicRequest && { epicRequest:requests({epic:epicRequest})!.epic }),
    mergeRequests:requests(bundle.mergeRequests), pullRequests:requests(bundle.pullRequests),
    agent:bundle.agent };
  const rulesDigest = snapshotDigest(json({ config, profile, policy, strategy }));
  return { position, rulesDigest, localDigest: snapshotDigest(json({ position, rulesDigest, evidence, logs })) };
}

function gitIsShallow(root: string) {
  return git(root, ["rev-parse","--is-shallow-repository"]).toString().trim() !== "false";
}

async function evaluate(
  project: Project,
  config: Policy,
  provider: Gitlab | DeliveryProvider,
  doc: Doc,
  bundle: DeliveryOptions,
  current: () => string,
  final: boolean,
  operation = new Set<string>(),
  strategy = false
) {
  const { root, portable } = project;
  const { workflow = {}, git = {} } = config;
  const mode = workflow.delivery ?? "mr";
  const type = config.provider?.type ?? "gitlab";
  const strict = Object.keys(workflow).some((key) => !["delivery", "requireFinalAcceptance"].includes(key));
  const source =
    mode === "mr" && type === "gitlab"
      ? "gitlab"
      : portable && mode === "pr" && type === "github" ? "github"
      : !strict && mode === "commit" && type === "local"
        ? "commit"
        : !strict && portable && mode === "manual" && type === "manual"
          ? "manual"
          : undefined;

  if (
    !bundle ||
    typeof bundle !== "object" ||
    Array.isArray(bundle) ||
    (bundle.records !== undefined && !Array.isArray(bundle.records))
  )
    throw Error("Проверьте подтверждения");

  const facts: JsonValue[] = [];
  const checkIssues: CheckIssue[] = [];
  const records = [...(bundle.records ?? [])];
  if (bundle.agent && source === "commit") {
    try {
      records.push(...fromAgent(root, bundle.agent, operation));
    } catch {
      /* Недоступный снимок не подтверждает поставку. */
    }
  }
  const info = portable ? undefined : inspectPlan({ plan: doc.text, mode: "draft" }, project);
  const { stages, checks } = info
    ? { stages: stagesOf(info), checks: info.checks }
    : portableStages(portable!, doc.text, final);
  const declarations = new Set<string>();
  const repeated = new Set<string>();
  if (strategy) {
    for (const {declared} of stages) {
      if (!declared) continue;
      if (declarations.has(declared)) repeated.add(declared);
      declarations.add(declared);
    }
  }
  const assigned = new Set(stages.flatMap((stage) => stage.checks));
  const unassigned = checks.filter((check) => !assigned.has(check));
  const branch = typeof git.target === "string" ? git.target : "";
  let target: string | undefined;
  if (source === "commit" && branch.startsWith("refs/heads/")) {
    try {
      target = resolveBranch(root, branch);
    } catch {
      /* Нет локальной цели */
    }
  }
  const shallow = strategy && source === "commit" &&
    gitIsShallow(root);
  async function check(stage: Stage): Promise<DeliveryStep> {
    const fail = (reason: string, status: "BLOCKED" | "UNKNOWN" = "BLOCKED"): DeliveryStep => ({
      ...stage,
      status,
      reason,
      evidence: [],
    });
    if (strategy && stage.stageStatus !== (source === "commit" ? "Committed" : "Merged"))
      return fail("Статус этапа не подтверждает выбранный способ поставки");
    if (strategy && (!stage.declared || repeated.has(stage.declared)))
      return fail("Нужно отдельное свидетельство поставки этапа");
    if (!source) return fail("Неподдерживаемая политика поставки", "UNKNOWN");
    if (source === "gitlab" && !portable && (!info || !confirmed(info, stage.id))) return fail("Нет записи о слиянии");
    if (!stage.checks.length) return fail("Нет привязанных CHECK");
    const evidence: DeliveryRecord[] = [];
    const issues: CheckIssue[] = [];
    for (const check of stage.checks) {
      const entries = records.filter(
        (r) =>
          r?.plan === doc.id &&
          r.stage === stage.id &&
          r.check === check &&
          r.revision === doc.revision &&
          r.source === source
      );
      const entry = !entries.length ? "MISSING_EVIDENCE" :
        entries.length > 1 ? "DUPLICATE_EVIDENCE" : inspectWitness(root, entries[0]!);
      if (typeof entry === "string") issues.push({ stage:stage.id, check, code:entry });
      else if (evidence.length && entry.input !== evidence[0]!.input)
        issues.push({ stage:stage.id, check, code:"INPUT_MISMATCH" });
      else evidence.push(entry);
      if (issues.length && !final) break;
    }
    if (issues.length) {
      checkIssues.push(...issues);
      return fail("Нет однозначного подтверждения " + issues[0]!.check);
    }
    const input = evidence[0]!.input;
    if (source === "commit") {
      if (shallow) return fail("Нужна полная история Git", "UNKNOWN");
      if (!target) return fail("Не найдена целевая ветка", "UNKNOWN");
      if (stage.declared !== undefined && (!full.test(stage.declared) || stage.declared !== input))
        return fail("Другой SHA этапа");
      try {
        if (reachable(root, branch, input).target !== target) return fail("Изменилась цель", "UNKNOWN");
      } catch {
        return fail("Не подтверждён коммит в целевой ветке");
      }
    }
    if (source === "github" || (source === "gitlab" && portable)) {
      if (workflow.requirePlanApproval || workflow.requirePlanMerge)
        return fail("Не подтверждено отдельное согласование плана", "UNKNOWN");
      const github = source === "github";
      const request = (github ? bundle.pullRequests : bundle.mergeRequests)?.[stage.id];
      if (!request || request.merged !== input || stage.declared !== (github ? "#" : "!") + request.number)
        return fail(github ? "Нужны номер PR и SHA слияния этапа" : "Нужны номер MR и SHA слияния этапа");
      const result = await inspectChange(provider, "check", request, { root, config, planStrategy:strategy });
      if (result.status !== "READY") return fail(result.reason!, result.status);
      const { projectId, number, target, head, base, merged, start, diffBase, source: branchName, approver, run } = result.change!;
      facts.push(json({ stage:stage.id, project: result.project, projectId, number, target, head, base, merged, start,
        diffBase, source: branchName, approver, run }));
    } else if (source === "gitlab") {
      const normalize = (ref: string) => ref.replace(/^(?:refs\/heads\/|(?:refs\/remotes\/)?origin\/)/, "");
      const base = normalize(String(git.base ?? ""));
      const target = normalize(branch) || base;
      if (base && !full.test(base) && target !== base) return fail("Целевая ветка расходится с базой");
      if (full.test(base)) return fail("Нужна проверяемая целевая ветка", "UNKNOWN");
      try {
        if (!provider || !("capture" in provider)) throw Error();
        facts.push(json(await merged(project, doc, info!, provider, target, stage.id, input, final)));
      } catch (e) {
        return e instanceof Blocked ? fail(e.message) : fail("Недостаточно данных GitLab", "UNKNOWN");
      }
    }
    return { ...stage, status: "READY", evidence };
  }
  const steps: DeliveryStep[] = [];
  for (const stage of stages) steps.push(await check(stage));
  if (revision(current()) !== doc.revision || (target && resolveBranch(root, branch) !== target))
    throw Error("Вход изменился во время проверки");
  return { report:summarize(doc.id, doc.revision, steps, unassigned), facts, checkIssues };
}

export async function deliverySnapshot(project: Project, config: Policy, provider: Gitlab | DeliveryProvider, doc: Doc,
                                       options: DeliveryOptions | string = {},
                                       current = () => currentPlan(project.root, doc.path), final = false, operation = new Set<string>()) {
  const { root } = project;
  const model = project.portable?.parse(doc.text).plan;
  if (model?.strategy) config = project.portable!.policy(model);
  const recovering = final && operation.size > 0;
  const bundle = proof(root,options,final,recovering);
  const local = inputs(project,config,bundle,model?.strategy,final);
  let { report, facts, checkIssues } = await evaluate(project,config,provider,doc,bundle,current,final,operation,!!model?.strategy);
  // Ответы по отдельным этапам обязаны описывать один проект и одну редакцию цели.
  const targets = new Set(facts.map(fact => {
    const data = fact as Data;
    return JSON.stringify([data.project,data.projectId,data.target,data.targetSha ?? data.base]);
  }));
  if (targets.size > 1) {
    const steps = report.steps.map(step => step.status !== "READY" ? step :
      {...step, status:"UNKNOWN" as const, reason:"Изменился проект или цель", evidence:[]});
    report = summarize(doc.id,doc.revision,steps,report.unassigned);
  }
  // Цель итогового MR отличается от цели этапов. Проверяем её отдельно.
  const strategy = model?.strategy;
  const stage = facts[0] as Data | undefined;
  const epic = final && strategy && report.status === "READY"
    ? await inspectEpic(root,strategy,strategy.delivery === "mr" ? stage?.base as string : local.position.targetSha,
        stage?.projectId,provider,bundle.epicRequest)
    : undefined;
  if (epic && revision(current()) !== doc.revision) throw Error("Редакция изменилась во время проверки эпика");
  if (strategy) facts.push(json({role:"strategy", ...strategy}));
  if (epic) facts.push(json({role:"epic", ...epic}));
  const usesAgent = bundle.agent && report.steps.some(s => s.evidence.some(r =>
    !bundle.records?.some(item=>item?.plan===r.plan && item.stage===r.stage && item.check===r.check && item.revision===r.revision)));
  const agentInput = usesAgent ? cleanInput(root,operation) : undefined;
  const guardLocal = () => {
    if (agentInput && agentInput.index !== cleanInput(root,operation).index)
      throw Error("Изменился индекс Git");
    if (inputs(project,config,proof(root,options,final,recovering),strategy,final).localDigest !== local.localDigest ||
        report.steps.some(s => s.evidence.some(r => !witness(root,r))))
      throw Error("Вход изменился во время проверки");
  };
  guardLocal();
  // После отдельного запроса readiness перепроверяем и документ.
  // Во время переноса за его текущую версию отвечает журнал замен.
  const guard = final ? guardLocal : () => {
    guardLocal();
    if (revision(current()) !== doc.revision) throw Error("Редакция изменилась во время проверки");
  };
  const inputDigest = snapshotDigest(json({ local:local.localDigest, report, facts }));
  const proofFiles = new Set([...(typeof options === "string" ? [options] : []),
    ...(bundle.records ?? []).map(r=>r?.log), ...report.steps.flatMap(s=>s.evidence.map(r=>r.log))]);
  return { report, epic, inputDigest, facts, guard, proofFiles, checkIssues, ...local };
}

export async function delivery(project: Project, config: Policy, provider: Gitlab | DeliveryProvider, doc: Doc,
                               options: DeliveryOptions | string = {}) {
  if (project.portable?.parse(doc.text).plan?.strategy)
    return (await deliverySnapshot(project,config,provider,doc,options)).report;
  const bundle = typeof options === "string" ? proof(project.root,options,false,false) : options;
  return (await evaluate(project,config,provider,doc,bundle,() => currentPlan(project.root,doc.path),false)).report;
}
