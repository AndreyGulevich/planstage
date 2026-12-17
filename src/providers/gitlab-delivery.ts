import { git } from "../git/snapshot.mjs";
import { revision } from "../markdown/entities.mjs";
import { requireEvidence as check } from "./gitlab.mjs";

type Provider = {project: string; get(path: string, query?: Record<string, unknown>): Promise<any>};
type Merge = {
  root: string; projectId: number; iid: number; source: string; target: string;
  merged: string; jobs: readonly string[];
};
const id = (n: number) => Number.isSafeInteger(n) && n > 0;
const sha = (s: string) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const time = (s: string) => typeof s === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
const read = (root: string, ...args: string[]) => git(root, args).toString().trim();

async function* pages(api: Provider, path: string, query = {}) {
  const seen = new Set<number>();
  for (let page = 1; page <= 100; page++) {
    const rows = await api.get(path, {...query, page, per_page: 100});
    check(Array.isArray(rows) && rows.length <= 100, "Неполный ответ GitLab.");
    for (const row of rows) {
      check(id(row?.id) && !seen.has(row.id), "Неоднозначная история GitLab.");
      seen.add(row.id);
      yield row;
    }
    if (rows.length < 100) return;
  }
  throw Error("История GitLab получена не полностью.");
}

// Только явно выбранная политика для уже слитых MR. При ошибке штатной
// проверки approvals не переключаемся на события автоматически.
export async function reviewedMerge(api: Provider, request: Merge) {
  const {root, projectId, iid, source, target, merged, jobs} = request;
  check(id(projectId) && id(iid) && sha(merged) && source && target && source !== target &&
    Array.isArray(jobs) && jobs.length && jobs.every(j => typeof j === "string" && j.trim()) &&
    new Set(jobs).size === jobs.length, "Проверьте параметры MR и обязательных заданий.");
  const path = "/merge_requests/" + iid;
  const mr = await api.get(path);
  const run = mr?.head_pipeline;
  const ref = "refs/merge-requests/" + iid + "/head";
  check(id(mr?.id) && mr.iid === iid && id(mr.author?.id) && mr.state === "merged" &&
    mr.web_url === api.project + "/-" + path && mr.source_branch === source && mr.target_branch === target &&
    [mr.project_id, mr.source_project_id, mr.target_project_id].every(p => p === projectId) &&
    sha(mr.sha) && sha(mr.diff_refs?.start_sha) && mr.diff_refs?.head_sha === mr.sha &&
    [mr.merge_commit_sha, mr.squash_commit_sha].every(s => s === null || sha(s)) &&
    (mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha) === merged, "Другой MR или результат слияния.");
  const start = time(run?.created_at), end = time(mr.merged_at);
  check(start < end && id(run.id) && run.project_id === projectId && run.ref === ref &&
    run.source === "merge_request_event" && run.sha === mr.sha && run.status === "success",
    "Нет успешного CI последней редакции MR.");
  const tree = (commit: string) => read(root, "rev-parse", commit + "^{tree}");
  check(tree(merged) === tree(mr.sha), "После слияния изменилось дерево MR.");

  const results = new Map<string, number>();
  for await (const job of pages(api, "/pipelines/" + run.id + "/jobs")) {
    if (!jobs.includes(job.name)) continue;
    check(!results.has(job.name) && job.allow_failure === false && job.status === "success" && job.commit?.id === mr.sha &&
      job.pipeline?.id === run.id && job.pipeline.project_id === projectId &&
      job.pipeline.ref === ref && job.pipeline.sha === mr.sha, "Не подтверждено задание CI.");
    results.set(job.name, job.id);
  }
  check(results.size === jobs.length, "Нет обязательных заданий CI.");

  const votes = new Map<number, {at: number; approval: number | null}>();
  let last = Infinity;
  for await (const note of pages(api, path + "/notes", {order_by:"created_at", sort:"desc"})) {
    const at = time(note.created_at);
    check(at <= last && note.project_id === projectId && note.noteable_type === "MergeRequest" &&
      note.noteable_id === mr.id && note.noteable_iid === iid && typeof note.system === "boolean",
      "Неполная история событий MR.");
    last = at;
    if (!note.system || at <= start) continue;
    check(note.imported === false, "Импортированное событие MR.");
    const body = note.body;
    if (body === "approved this merge request" || body === "unapproved this merge request") {
      const user = note.author?.id;
      const approved = body === "approved this merge request";
      check(id(user) && (!approved || at < end) && votes.get(user)?.at !== at, "Неоднозначное одобрение.");
      if (!votes.has(user)) votes.set(user, {at, approval: approved ? note.id : null});
    } else {
      check(body === "enabled an automatic merge when all merge checks for " + mr.sha + " pass" ||
        /^(?:assigned to|requested review from|removed review request for) @[\w.-]+$/.test(body) ||
        /^(?:resolved all threads|canceled the automatic merge|marked this merge request as \*\*(?:draft|ready)\*\*|changed the description|mentioned in merge request !\d+|mentioned in issue #\d+|mentioned in commit [a-f0-9]{40})$/.test(body),
        "Не подтверждена неизменность редакции MR.");
    }
  }
  for (const [reviewer, vote] of votes) {
    if (reviewer !== mr.author.id && vote.approval) {
      return {project:projectId, mr:iid, source, target, input:merged, start:String(mr.diff_refs.start_sha), head:String(mr.sha),
        pipeline:Number(run.id), jobs:jobs.map(name => ({name, id:results.get(name)!})),
        reviewer, approval:vote.approval};
    }
  }
  throw Error("Нет независимого одобрения последней редакции MR.");
}

type Stage = Merge & {plan:string; stage:string; revision:string; checks:readonly string[]};

/** Сохраните text в log каждого результата перед передачей records в readiness. */
export async function stageEvidence(api: Provider, request: Stage) {
  const {plan, stage, revision:version, checks} = request;
  check(plan && stage && /^[a-f0-9]{64}$/.test(version) && Array.isArray(checks) && checks.length &&
    checks.every(k => /^CHECK-\d+$/.test(k)) && new Set(checks).size === checks.length,
    "Нужны редакция плана и однозначный список проверок.");
  const proof = await reviewedMerge(api, request);
  return checks.map(key => {
    const text = JSON.stringify({...proof, plan, stage, revision:version, check:key});
    return {plan, stage, revision:version, check:key, input:proof.input, source:"gitlab" as const,
      author:"GitLab #" + proof.reviewer, limitations:[], result:"passed" as const, text, digest:revision(text)};
  });
}

type Epic = {root:string; projectId:number; branch:string; base:string; head:string; targetHead:string;
  stages: readonly Omit<Merge, "root" | "target" | "projectId">[]};

/** base — доверенное начало истории, stages — от первого MR к последнему. */
export async function verifyEpic(api: Provider, epic: Epic) {
  const {root, projectId, branch, base, head, targetHead, stages} = epic;
  check([base, head, targetHead].every(sha) && stages.length &&
    new Set(stages.map(s => s.iid)).size === stages.length, "Проверьте границы и список MR эпика.");
  const ancestor = (a:string, b:string) => read(root, "merge-base", "--is-ancestor", a, b);
  ancestor(base, targetHead);
  const proofs = [];
  let cursor = head;
  for (const stage of [...stages].reverse()) {
    const proof = await reviewedMerge(api, {...stage, root, projectId, target:branch});
    // Между этапами разрешено только чистое слияние из целевой ветки.
    while (cursor !== proof.input) {
      const [parent, incoming, extra] = read(root, "show", "-s", "--format=%P", cursor).split(" ");
      check(parent && incoming && !extra, "Посторонний коммит в эпике.");
      ancestor(incoming!, targetHead);
      const tree = read(root, "merge-tree", "--write-tree", parent!, incoming!);
      check(tree === read(root, "rev-parse", cursor + "^{tree}"), "Изменено слияние целевой ветки.");
      cursor = parent!;
    }
    const start = read(root, "rev-parse", proof.input + "^1");
    // Учитываем несколько коммитов одного fast-forward MR.
    const before = proof.start;
    check(before !== proof.head, "Пустая редакция MR.");
    ancestor(before, proof.head);
    if (proof.input !== proof.head) {
      check(start === before, "Изменена база этапа.");
      const parents = read(root, "show", "-s", "--format=%P", proof.input).split(" ");
      check(parents.length === 1 || (parents.length === 2 && parents[1] === proof.head),
        "Неизвестный родитель слияния.");
    }
    cursor = before;
    proofs.unshift(proof);
  }
  check(cursor === base, "История эпика не соответствует списку этапов.");
  return proofs;
}

/** Подготовка двух полей после уже согласованной правки. Файлы не записываются. */
export async function updatePlanning(api: Provider, request: Merge, previous: {iid:number; merged:string},
  documents: {path:string; plan:string; passport:string}) {
  check(id(previous.iid) && previous.iid !== request.iid && sha(previous.merged) &&
    previous.merged !== request.merged, "Не задана предыдущая редакция плана.");
  const proof = await reviewedMerge(api, request);
  read(request.root, "merge-base", "--is-ancestor", previous.merged, proof.input);
  const path = documents.path;
  check(path && !path.includes("\\") && !path.split("/").some(part => !part || part === "." || part === ".."),
    "Недопустимый путь плана.");
  const blob = (commit:string) => git(request.root, ["cat-file", "blob", commit + ":" + path]).toString();
  check(blob(proof.input) === documents.plan && blob(proof.start) !== documents.plan,
    "MR не содержит указанную корректировку плана.");
  function update(text:string, field:RegExp) {
    const matches = text.match(field);
    check(matches?.length === 1, "Нет однозначной ссылки на план.");
    const line = matches![0]!;
    const link = (n:number) => "](" + api.project + "/-/merge_requests/" + n + ")";
    check((line.match(/!\d+\b/g) ?? []).length === 1 &&
      line.includes("!" + previous.iid + link(previous.iid)) &&
      (line.match(/\b[a-f0-9]{40}\b/g) ?? []).length === 1 && line.includes(previous.merged),
      "Ссылка на предыдущую редакцию расходится с планом.");
    return text.replace(field, () => line.replace("!" + previous.iid + link(previous.iid),
      () => "!" + proof.mr + link(proof.mr)).replace(previous.merged, proof.input));
  }
  return {plan:update(documents.plan, /^\|[ \t]*Планирование[ \t]*\|.*$/gm),
    passport:update(documents.passport, /^- MR плана — .*$/gm)};
}
