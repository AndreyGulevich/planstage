import {assertWriteMode} from "../storage/transactions.mjs";
import { marker } from "../markdown/render.js";
import { redirect } from "../storage/links.mjs";
import { validStrategy, type PlanStrategy } from "../core/strategy.js";
import { acceptanceSnapshot, bindChecks, type AcceptanceReport } from "./acceptance.js";
import { transitionSteps } from "./transition.js";
import { snapshotDigest, type DeliveryOptions, type Status } from "../core/delivery.js";
import type { Project } from "../core/lifecycle.js";
import { revision } from "../markdown/entities.mjs";
import { catalog, type Source } from "../storage/catalog.js";
import { originalSource, transfer, type Change, type Pending } from "../storage/journal.js";
import { binaryDigest, pendingTransaction, read, temporaryPath } from "../storage/transactions.mjs";

type Inputs = Parameters<typeof acceptanceSnapshot>;
type Snapshot = Awaited<ReturnType<typeof acceptanceSnapshot>>;
export type CompleteOptions = { revision: string; reason: string; evidence: DeliveryOptions | string } &
  ({ dryRun: true; previewDigest?: never } | { dryRun: false; previewDigest: string });
export interface CompletionReport {
  id: string;
  status: Status;
  acceptance: AcceptanceReport;
  revision: string | null;
  path?: string;
  files: string[];
  previewDigest?: string;
}

const hash = (value: unknown) => snapshotDigest(JSON.parse(JSON.stringify(value)));
const sha = (text: string | null, binary?: boolean): string | null =>
  text === null ? null : binary ? binaryDigest(text) : revision(text);
const valid = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function manifest(files: Change[]) {
  return files.map(({ path, before, after, binary }) => ({ path, before:sha(before,binary), after:sha(after,binary) }))
    .sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function proof(snapshot: Snapshot) {
  const { report, inputDigest, facts, position, rulesDigest } = snapshot;
  return { inputDigest, facts, position, rulesDigest, checks:report.steps.flatMap(s =>
    s.evidence.map(({ stage, check, source, input, author, digest, limitations, name, reason }) =>
      ({ stage, check, source, input, author, digest, limitations, name, reason }))) };
}

type ReceiptFormat =
  | { version: 1; rulesVersion: 1; scope?: never; strategy?: never }
  | { version: 2; rulesVersion: 2; scope: string; strategy: PlanStrategy };
type Body = ReturnType<typeof proof> & ReceiptFormat & {
  id: string; sourceRevision: string; resultRevision: string;
  date: string; reason: string; files: ReturnType<typeof manifest>; actorDigest?: string;
};
export type Receipt = Body & { observedAt: string; previewDigest: string; checksum: string };

// Сам протокол включаем в отпечаток без производных полей и времени наблюдения.
function preview(body: Body, path: string) {
  const files = [...body.files, { path, before:null, after:hash(body) }].sort((a,b) => a.path < b.path ? -1 : 1);
  return hash({ action:"complete", inputDigest:body.inputDigest, reason:body.reason, date:body.date, files });
}

function parseReceipt(text: string, path: string, id: string, resultRevision: string, enterprise: boolean): Receipt {
  const receipt: Receipt = JSON.parse(text);
  const { checksum, ...signed } = receipt;
  const { observedAt, previewDigest, ...body } = signed;
  if ((body.version !== 1 && body.version !== 2) || body.rulesVersion !== body.version ||
      (body.version === 2 && (!body.scope || !validStrategy(body.strategy,enterprise))) || body.id !== id || body.resultRevision !== resultRevision ||
      !valid(body.sourceRevision) || !valid(body.inputDigest) ||
      (body.actorDigest !== undefined && !valid(body.actorDigest)) || !body.checks.length ||
      new Date(observedAt).toISOString() !== observedAt || hash(signed) !== checksum || preview(body,path) !== previewDigest)
    throw Error("Проверьте протокол приёмки " + path);
  return receipt;
}

function receiptPath(project: Project, scope: string, id: string, revision: string) {
  if (!/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id) || !valid(revision)) throw Error("Проверьте ID и редакцию");
  return project.owners.get(scope)!.dir + "/receipts/" + id + "/" + revision + ".json";
}

export function receipt(project: Project, doc: Inputs[3] & { scope:string; status:string },
                        { revision = doc.revision }: { revision?: string } = {}) {
  project = project.forDocument?.(doc.text) ?? project;
  const { id, scope, revision:currentRevision } = doc;
  if (doc.status !== "completed") throw Error("План не завершён");
  const path = receiptPath(project,scope,id,revision);
  const text = read(project.root,path);
  if (!text) throw Error("Нет протокола приёмки для этой редакции. Укажите SHA-256 закрытия из " + path.slice(0,path.lastIndexOf("/")));
  const record = parseReceipt(text,path,id,revision,!project.portable);
  // Переносимый план со стратегией мог быть закрыт до обновления конфигурации.
  if (record.version === 2 ? record.scope !== scope : !project.portable)
    throw Error("Нет протокола приёмки формата 2 для этой области");
  const matchesCurrent = revision === currentRevision;
  return { id, revision, currentRevision, matchesCurrent, path, receipt:record, historical:true,
    limitations:[matchesCurrent ? "Протокол соответствует текущей редакции закрытого плана." :
      "Текущая редакция отличается от закрытой. Протокол не подтверждает последующие изменения.",
      "Проверена целостность протокола. Исходная редакция, журналы и внешние факты повторно не проверялись."] };
}

function parameters(key:string, {reason,revision,previewDigest}:CompleteOptions) {
  return { action:"complete", key, reason, revision, previewDigest:previewDigest ?? null };
}

export async function complete(project: Project, config: Inputs[1], provider: Inputs[2], key: string,
                               options: CompleteOptions, checksFor?: (snapshot:Snapshot)=>Promise<string>,
                               actorDigest?: string): Promise<CompletionReport> {
  const { root } = project;
  const { reason, revision:expected, dryRun, evidence, previewDigest } = options;
  if (!valid(expected) || !reason?.trim() || !evidence || typeof dryRun !== "boolean" ||
      (dryRun ? previewDigest !== undefined : !valid(previewDigest)))
    throw Error("Для complete нужны evidence, revision, reason и dryRun либо previewDigest после просмотра");
  const params = parameters(key,options);
  const saved: Pending | undefined = pendingTransaction(root, params);
  const source = originalSource(root,saved);
  function original() {
    const matches = catalog(project,undefined,undefined,undefined,source).filter(e => e.record.id === key);
    const record = matches[0]?.record;
    if (matches.length !== 1 || !record || revision(record.text) !== expected)
      throw Error("Укажите уникальный ID и текущую редакцию плана");
    return { ...record, id:key, revision:expected };
  }
  const doc = original();
  project = project.forDocument?.(doc.text) ?? project;
  assertWriteMode(root,project.parse?.(doc.text).plan?.schemaVersion);
  // Сеть используется только между двумя короткими секциями под блокировкой.
  const paths = new Set<string>();
  function account(files: Change[],token?: string) {
    files.forEach(({path},i)=>{
      paths.add(path);
      if (token) paths.add(temporaryPath(path,token,i));
    });
  }
  if (saved) account(saved.files,saved.token);
  const snapshot = await acceptanceSnapshot(project,config,provider,doc,evidence,() => original().text,source,paths);
  const { acceptance, guard } = snapshot;
  const status = acceptance.status;
  if (!saved && status !== "READY") {
    if (!dryRun) throw Error("Приёмка не подтверждена, повторите просмотр");
    return { id:key, status, acceptance, revision:null, files:[] };
  }
  if (checksFor) bindChecks(snapshot,await checksFor(snapshot));
  const { prepare, verify } = transitionSteps(project, key, "complete", { revision:expected, reason }, snapshot.verifiedRemovals, snapshot.seriesStages);
  let changes: Change[] = [];
  const checks = { saved, rollback:!!saved?.rollback, guard(token?:string) {
    if (token) account(changes,token);
    guard();
  } };
  function build(view: Source, date: string) {
    const operation = prepare(view,date,checks.rollback || status !== "READY");
    const { plan, files, dirs } = operation;
    const path = receiptPath(project,doc.scope,key,plan.revision);
    if (view.read(path) !== null) throw Error("Путь протокола уже занят " + path);
    const prior = saved && parseReceipt(saved.files.at(-1)?.after ?? "",path,key,plan.revision,!project.portable);
    if (prior && (status !== "READY" || prior.inputDigest !== acceptance.inputDigest)) checks.rollback = true;
    const { inputDigest, position, facts, rulesDigest, checks:accepted } =
      checks.rollback && prior ? prior : proof(snapshot);
    const body: Body = { version:2, rulesVersion:2, scope:doc.scope, strategy:acceptance.strategy,
      id:key, sourceRevision:expected, resultRevision:plan.revision,
      inputDigest, position, facts, rulesDigest, checks:accepted, date, reason, files:manifest(files),
      ...(actorDigest !== undefined && {actorDigest}) };
    const digest = preview(body,path);
    if (!dryRun && digest !== previewDigest) throw Error(checksFor || actorDigest !== undefined ? "STALE_PREVIEW" : "Изменились входы или previewDigest, повторите просмотр");
    const signed = { ...body, observedAt:prior?.observedAt ?? new Date().toISOString(), previewDigest:digest };
    const after = JSON.stringify({ ...signed, checksum:hash(signed) },null,2) + "\n";
    dirs.push(path.slice(0,path.lastIndexOf("/")));
    files.push({ path, before:null, after });
    if (!checks.rollback && files.some(f => f.before!==f.after && snapshot.proofFiles.has(f.path)))
      throw Error("Храните файлы доказательств отдельно от переносимых материалов");
    changes = files;
    plan.files.push(path);
    return { ...operation, plan:{...plan,previewDigest:digest} };
  }
  const plan = transfer(root,params,dryRun,build,verify,checks);
  return { ...plan, status, acceptance };
}

// Защищённый CI независимо повторяет complete --dry-run на исходной редакции.
// Значение из ветки MR не может служить подтверждением собственного протокола.
type ClosureDoc = { id:string; text:string; path:string };
export function verifyClosure(project: Project & {hooks?:import("../index.js").PlanStageOptions["hooks"]},
                              scope:string, old:ClosureDoc, next:ClosureDoc, strategy:PlanStrategy,
                              before:Map<string,string>, after:Map<string,string>, paths:string[], canonical?:string) {
  const id = next.id, sourceRevision = revision(old.text), resultRevision = revision(next.text);
  const path = receiptPath(project,scope,id,resultRevision);
  const text = after.get(path);
  if (!text || before.has(path) || !paths.includes(path)) throw Error("Нет нового протокола " + path);
  const record = parseReceipt(text,path,id,resultRevision,true);
  const filesToCheck: Change[] = paths.filter(p => p !== path).map(p => ({
    path:p, before:before.get(p) ?? null, after:after.get(p) ?? null,
    binary: !/\.md$/i.test(p) && [old.path,next.path].some(doc => p.startsWith(doc.slice(0,-3)+"/assets/"))
  }));
  // При переносе complete перенаправляет ссылки. Позже описание заменяется
  // паспортом lifecycle, который проверяется отдельно по правилам MR.
  const description = canonical && before.get(canonical);
  if (canonical && description) {
    const updated = redirect(canonical,description,old.path,next.path,project,undefined,
      before.get(old.path)?.startsWith(marker));
    if (updated !== description) filesToCheck.push({path:canonical,before:description,after:updated});
  }
  const files = manifest(filesToCheck);
  const changed = record.files.filter(f => f.before !== f.after);
  if (old.id !== id || record.version !== 2 || record.scope !== scope ||
      record.sourceRevision !== sourceRevision || hash(record.strategy) !== hash(strategy) ||
      hash(changed) !== hash(files) ||
      project.hooks?.closure?.({id,scope,sourceRevision,resultRevision}) !== record.previewDigest)
    throw Error("Не подтверждены состав или факты закрытия " + id);
  return path;
}

// Протокол в самой ветке не даёт разрешения. Владелец CI повторяет просмотр
// на исходной редакции и возвращает digest только для конкретного результата.
export function closedSeries(project: Project & {hooks?:import("../index.js").PlanStageOptions["hooks"]},
                             id:string, text:string, files?:Map<string,string>) {
  const resultRevision = revision(text);
  const empty = new Set<string>();
  if (!project.hooks?.closure || !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) return empty;
  for (const scope of project.owners.keys()) {
    const path = receiptPath(project,scope,id,resultRevision);
    const raw = files ? files.get(path) : read(project.root,path);
    if (!raw) continue;
    const record = parseReceipt(raw,path,id,resultRevision,true);
    if (record.scope !== scope || !record.facts.some(f =>
        f && typeof f === "object" && !Array.isArray(f) && f.series)) return empty;
    const {sourceRevision,previewDigest} = record;
    if (project.hooks.closure({id,scope,sourceRevision,resultRevision}) !== previewDigest) return empty;
    return new Set(record.checks.map(row=>row.stage));
  }
  return empty;
}
