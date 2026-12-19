import { verifySeries, type SeriesVerifier } from "./commit-series.js";
import { inspectEpic } from "./epic.js";
import type { PlanStrategy } from "../core/strategy.js";
import { currentPlan } from "../markdown/directory.js";
import { inspectChange, type DeliveryProvider } from "./change-provider.js";
import { snapshotDigest, type JsonValue, summarize, type DeliveryOptions, type DeliveryRecord, type DeliveryStep } from "../core/delivery.js";
import { readHeader } from "../core/diagnostics.js";
import { delivered, type Project } from "../core/lifecycle.js";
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
import { discoverEpicStages, verifyEnterprise, stageHeader } from "./readiness.mjs";

type Doc = { id: string; slug: string; text: string; path: string; revision: string };
type Policy = { version?: number; schema?: string; workflow?: Data; provider?: Data; git?: Data };
type Gitlab = ReturnType<typeof createGitlabProvider>;
type Info = ReturnType<typeof inspectPlan>;
type Stage = Pick<DeliveryStep, "id" | "checks" | "declared"> & { stageStatus: string };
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
    return { id, checks, stageStatus:status, declared: !value || value === "-" ? undefined : value };
  });
  return { stages, checks: plan.checks.map((c) => c.id) };
}

function stagesOf(info: Info): Stage[] {
  return [...info.steps.values()]
    .filter((s) => !["Retired", "Group"].includes(s.status))
    .map(({ id, checks, status, mr }) => {
      const header = stageHeader(info,id);
      const merged = header.match(/\b[a-f0-9]{40}\b/g);
      const declared = info.steps.get(id)?.discovered?.sha ?? (status === "Committed" ? mr : status === "Merged" && merged?.length === 1 ? merged[0] : undefined);
      return { id, checks: checks ?? [], stageStatus:status, declared,
        ...(status === "Merged" && {mr:mr?.match(/!\d+/)?.[0]}) };
    });
}

// В снимок попадают только данные. Клиент провайдера и текст журналов остаются снаружи.
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
export function readProof(root: string, options: DeliveryOptions | string, final = false, recovering = false): DeliveryOptions {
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

export function deliveryPosition({root,portable}: {root:string;portable?:Project["portable"] | boolean}, strategy: PlanStrategy, final: boolean) {
  const target = "refs/heads/" + (strategy.epic ?? strategy.target);
  const localSha = (ref: string): string | null => {
    try { return resolveBranch(root,ref); } catch { return null; }
  };
  const gitMerge = final && strategy.epicMerge === "git";
  const stageRemote = !portable && strategy.delivery === "mr"
    ? localSha("refs/remotes/origin/"+(strategy.epic ?? strategy.target)) : undefined;
  const targetSha = strategy.delivery === "mr" && !gitMerge ? stageRemote ?? null : localSha(target);
  return { branch: runGit(root, "rev-parse", "--abbrev-ref", "HEAD") as string, head: resolveCommit(root, "HEAD") as string,
    target, targetSha, ...(stageRemote !== undefined && {stageRemote}), ...((strategy.delivery === "commit" || gitMerge) && { shallow:gitIsShallow(root) }),
    ...(gitMerge && { integrationSha:localSha("refs/heads/" + strategy.target) }),
    project: contractProject(root) ?? null };
}

function inputs(project: Project & {configRevision?: string | null}, policy: Policy, bundle: DeliveryOptions, strategy: PlanStrategy, final = false) {
  const { root, portable } = project;
  const config = fingerprint(root, configPath(root));
  const profile = loadSchema(root, project.profile?.id ?? portable?.profile.id ?? "enterprise");
  if ((project.configRevision !== undefined && config !== project.configRevision) ||
      (portable && snapshotDigest(json(profile)) !== snapshotDigest(json(portable.profile))))
    throw Error("Изменились правила или схема, заново откройте проект");
  const position = deliveryPosition(project,strategy,final);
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
  const epicRequest = final && strategy.epicMerge === "mr" ? bundle.epicRequest : undefined;
  const evidence = { ...(Object.hasOwn(bundle,"series") ? { seriesBundle:bundle, index:revision(git(project.root,["ls-files","--stage","-z"])) } : {}), records, ...(epicRequest && { epicRequest:requests({epic:epicRequest})!.epic }),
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
  operation: Set<string>,
  strategy: PlanStrategy, rulesDigest: string
) {
  const { root, portable } = project;
  const { workflow = {} } = config;
  const mode = strategy.delivery;
  const type = config.provider?.type ?? "gitlab";
  const strict = Object.keys(workflow).some((key) => !["delivery", "requireFinalAcceptance"].includes(key));
  const source =
    mode === "mr" && type === "gitlab"
      ? "gitlab"
      : portable && mode === "pr" && type === "github" ? "github"
      : mode === "commit" && ((!strict && type === "local") || (!portable && type === "gitlab"))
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
  let agentRecords: DeliveryRecord[] = [];
  if (bundle.agent && source === "commit") {
    try {
      agentRecords = fromAgent(root, bundle.agent, operation);
      records.push(...agentRecords);
    } catch {
      /* Недоступный снимок не подтверждает поставку. */
    }
  }
  const info = portable ? undefined : inspectPlan({ plan: doc.text, mode: "draft", checkContracts:true }, project);
  if (info) await discoverEpicStages(project,doc,info,provider);
  const { stages, checks } = info
    ? { stages: stagesOf(info), checks: info.checks }
    : portableStages(portable!, doc.text, final);
  // План в чистом HEAD не может содержать SHA собственного коммита.
  // Его заменяет снимок агента только для полного набора CHECK этой редакции.
  if (portable && agentRecords.length) {
    for (const stage of stages) {
      if (stage.declared || !stage.checks.length) continue;
      const runs = agentRecords.filter(r => r.plan === doc.id && r.revision === doc.revision && r.stage === stage.id);
      if (stage.checks.every(check => runs.some(r => r.check === check))) stage.declared = runs[0]!.input;
    }
  }
  const declarations = new Set<string>();
  const repeated = new Set<string>();
  for (const {declared} of stages) {
    if (!declared) continue;
    if (declarations.has(declared)) repeated.add(declared);
    declarations.add(declared);
  }
  const assigned = new Set(stages.flatMap((stage) => stage.checks));
  const unassigned = checks.filter((check) => !assigned.has(check));
  if (Object.hasOwn(bundle, "series")) {
    let steps: DeliveryStep[];
    try {
      if (!final || portable || !info || !bundle.series || mode !== "mr" || strategy.epic || type !== "gitlab" ||
          readHeader(doc.text,project.format).schemaVersion !== 2 ||
          Object.keys(bundle).some(k => k !== "series" && k !== "records") ||
          !stages.length || unassigned.length || info.errors.length ||
          stages.some(s => s.declared || !["Pending","In progress","InProgress","Review"].includes(s.stageStatus) ||
            /!\d+/.test(info.steps.get(s.id)?.mr ?? "")))
        throw new Blocked("Для серии нужен итоговый снимок enterprise v2 без MR этапов");
      for (const r of records) {
        const entry = inspectWitness(root, r?.result === "failed" ? {...r,result:"passed"} : r);
        if (typeof entry === "string") {
          checkIssues.push({stage:r.stage,check:r.check,code:entry});
          if (entry === "UNAVAILABLE_LOG") throw Error(entry);
          throw new Blocked(entry + " " + r.check + " " + r.input);
        }
      }
      const approval = () => verifyEnterprise(project,doc,info,provider,{
        delivered:true,final:true,seriesOnly:true,stages:stages.map(s => s.id),evidence:{records:[]}
      });
      const verified = await approval();
      const plan = verified.sources[0];
      const series = bundle.series;
      const confirm = () => verifySeries(root,series,stages,records,{
        project:verified.project,projectId:verified.projectId,plan:doc.id,revision:doc.revision,
        policy:rulesDigest,target:verified.target,targetSha:verified.targetSha,planMr:plan.mr,planSha:plan.mergedSha
      },(project as Project & {hooks?:{verifySeries?:SeriesVerifier}}).hooks?.verifySeries);
      const result = await confirm();
      if (snapshotDigest(json(verified)) !== snapshotDigest(json(await approval())))
        throw new Blocked("Изменилось согласование плана или цель серии");
      if (snapshotDigest(result.fact) !== snapshotDigest((await confirm()).fact))
        throw new Blocked("Изменилось подтверждение серии коммитов");
      facts.push(json({...verified,series:result.fact}));
      steps = stages.map(s => ({...s,status:"READY",commits:result.commits[s.id],
        evidence:records.filter(r => r.stage === s.id && r.result === "passed")}));
    } catch (error) {
      const blocked = error instanceof Blocked;
      steps = stages.map(s => ({...s,status:blocked ? "BLOCKED" : "UNKNOWN",evidence:[],
        reason:blocked ? error.message : "Не удалось подтвердить серию коммитов"}));
    }
    if (revision(current()) !== doc.revision) throw Error("Редакция изменилась во время проверки серии");
    return {report:summarize(doc.id,doc.revision,steps,unassigned),facts,checkIssues};
  }
  const branch = "refs/heads/" + (strategy.epic ?? strategy.target);
  let target: string | undefined;
  if (portable && source === "commit") {
    try {
      target = resolveBranch(root, branch);
    } catch {
      /* Нет локальной цели */
    }
  }
  const shallow = source === "commit" && gitIsShallow(root);
  async function check(stage: Stage): Promise<DeliveryStep> {
    const fail = (reason: string, status: "BLOCKED" | "UNKNOWN" = "BLOCKED"): DeliveryStep => ({
      ...stage,
      status,
      reason,
      evidence: [],
    });
    if (!delivered(stage.stageStatus,mode))
      return fail("Статус этапа не подтверждает выбранный способ поставки");
    if (mode !== "manual" && (!stage.declared || repeated.has(stage.declared)))
      return fail("Нужно отдельное свидетельство поставки этапа");
    if (!source) return fail("Неподдерживаемая политика поставки", "UNKNOWN");
    if (!portable && (!info || info.errors.length || (!info.steps.get(stage.id)?.discovered && !confirmed(info, stage.id)))) return fail("Нет записи о поставке этапа");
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
    if (info) {
      if (stage.declared !== input) return fail("Другой SHA этапа");
      try {
        facts.push(json({ stage:stage.id,...await verifyEnterprise(project,doc,info,provider,{
          stage:stage.id,delivered:true,final,evidence:{records}
        }) }));
      } catch (e) {
        return e instanceof Blocked ? fail(e.message) : fail("Недостаточно данных GitLab или Git", "UNKNOWN");
      }
    } else if (source === "commit") {
      if (shallow) return fail("Нужна полная история Git", "UNKNOWN");
      if (!target) return fail("Не найдена целевая ветка", "UNKNOWN");
      if (stage.declared !== input || !full.test(input))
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
      const result = await inspectChange(provider, "check", request, { root, config, planStrategy:true });
      if (result.status !== "READY") return fail(result.reason!, result.status);
      const { projectId, number, target, head, base, merged, start, diffBase, source: branchName, approver, run } = result.change!;
      facts.push(json({ stage:stage.id, project: result.project, projectId, number, target, head, base, merged, start,
        diffBase, source: branchName, approver, run }));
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
  project = project.forDocument?.(doc.text) ?? project;
  const resolved = project.resolveDocument?.(doc.text);
  const model = resolved?.header ?? readHeader(doc.text,project.format,project.profile?.id ?? project.portable?.profile.id);
  if (model.schemaVersion !== 2 && (!resolved?.policy || resolved.parsed.diagnostics.length))
    throw Error("Проверьте действующие правила и определения плана");
  const { strategy } = model;
  config = resolved?.policy ?? project.policy(model);
  const recovering = final && operation.size > 0;
  const bundle = readProof(root,options,final,recovering);
  const local = inputs(project,config,bundle,strategy,final);
  let { report, facts, checkIssues } = await evaluate(project,config,provider,doc,bundle,current,final,operation,strategy,local.rulesDigest);
  // Ответы по отдельным этапам обязаны описывать один проект и одну редакцию цели.
  const targets = new Set(facts.map(fact => {
    const data = fact as Data;
    return JSON.stringify([data.project,data.projectId,data.target,data.targetSha ?? data.base,data.stageTarget,data.planTargetSha,data.approvedRevision,(data.sources as unknown[])?.[0]]);
  }));
  if (targets.size > 1) {
    const steps = report.steps.map(step => step.status !== "READY" ? step :
      {...step, status:"UNKNOWN" as const, reason:"Изменился проект или цель", evidence:[]});
    report = summarize(doc.id,doc.revision,steps,report.unassigned);
  }
  // Цель итогового MR отличается от цели этапов. Проверяем её отдельно.
  const stage = facts[0] as Data | undefined;
  const epic = final && report.status === "READY"
    ? await inspectEpic(root,strategy,!project.portable ? stage?.targetSha as string :
        strategy.delivery === "mr" ? stage?.base as string : local.position.targetSha,
        stage?.projectId,provider,bundle.epicRequest,!project.portable,stage?.planTargetSha as string | undefined)
    : undefined;
  if (epic && revision(current()) !== doc.revision) throw Error("Редакция изменилась во время проверки эпика");
  facts.push(json({role:"strategy", ...strategy}));
  if (epic) facts.push(json({role:"epic", ...epic}));
  const usesAgent = bundle.agent && report.steps.some(s => s.evidence.some(r =>
    !bundle.records?.some(item=>item?.plan===r.plan && item.stage===r.stage && item.check===r.check && item.revision===r.revision)));
  const agentInput = usesAgent ? cleanInput(root,operation) : undefined;
  const guardLocal = () => {
    if (model.schemaVersion !== 2 && project.resolveDocument?.(doc.text).parsed.diagnostics.length)
      throw Error("Изменились определения плана");
    if (agentInput && agentInput.index !== cleanInput(root,operation).index)
      throw Error("Изменился индекс Git");
    if (inputs(project,config,readProof(root,options,final,recovering),strategy,final).localDigest !== local.localDigest ||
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
  return { report, strategy, epic, inputDigest, facts, guard, proofFiles, checkIssues,
    seriesDecision:bundle.series?.decision, ...local };
}

export function verifiedRemovalIds(snapshot: Awaited<ReturnType<typeof deliverySnapshot>>) {
  // verifyEnterprise уже сверил удаления с Git и обеими выдачами GitLab.
  // Передаём дальше только номера из общего успешного снимка этой редакции.
  const verifiedRemovals = new Set<number>();
  if (snapshot.report.status === "READY") {
    for (const fact of snapshot.facts) {
      if (!fact || typeof fact !== "object" || Array.isArray(fact) || !Array.isArray(fact.deletions)) continue;
      for (const row of fact.deletions)
        if (row && typeof row === "object" && !Array.isArray(row) && typeof row.iid === "number")
          verifiedRemovals.add(row.iid);
    }
  }
  return verifiedRemovals;
}

export async function delivery(project: Project, config: Policy, provider: Gitlab | DeliveryProvider, doc: Doc,
                               options: DeliveryOptions | string = {}) {
  return (await deliverySnapshot(project,config,provider,doc,options)).report;
}

// Источники берём из проверенного снимка, а не из файла подтверждений.
export function stageChange(snapshot: Awaited<ReturnType<typeof deliverySnapshot>>, step: DeliveryStep) {
  const type = step.evidence[0]?.source;
  if (type !== "gitlab" && type !== "github") return;
  const fact = snapshot.facts.find(row => (row as Data)?.stage === step.id) as Data | undefined;
  if (!fact) return;
  const {project,projectId} = fact;
  if (fact.sources) {
    const item = (fact.sources as Data[]).find(s => s.stage === step.id);
    if (!item) return;
    return {project,projectId,type,enterprise:true,change:{number:Number(String(item.mr).split("/").at(-1)),
      target:item.target,base:fact.targetSha,head:item.headSha,merged:item.mergedSha}};
  }
  const {number,target,base,head,merged} = fact;
  return {project,projectId,type,change:{number,target,base,head,merged}};
}
