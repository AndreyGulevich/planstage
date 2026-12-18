import { git } from "../git/snapshot.mjs";
import { Blocked, pageInfo, requireEvidence as check } from "./gitlab.mjs";

type Provider = {project: string; get(path: string, query?: Record<string, unknown>): Promise<any>};
type Merge = {
  root: string; projectId: number; iid: number; source: string; target: string;
  merged: string; jobs: readonly string[];
};
const id = (n: number) => Number.isSafeInteger(n) && n > 0;
const sha = (s: string) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
function time(s: string) {
  if (typeof s !== "string") return NaN;
  const day = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(s)?.[1];
  if (!day) return NaN;
  const instant = Date.parse(s);
  // Сверяем локальную дату отдельно, поскольку смещение может изменить день в UTC.
  return Number.isFinite(instant) && new Date(day).toISOString().startsWith(day) ? instant : NaN;
}
const read = (root: string, ...args: string[]) => git(root, args).toString().trim();

async function* pages(api: Provider, path: string, query = {}) {
  const seen = new Set<number>();
  let expectedPages: number | undefined;
  let expectedRows: number | undefined;
  for (let page = 1; page <= 100; page++) {
    const rows = await api.get(path, {...query, page, per_page: 100});
    check(Array.isArray(rows) && rows.length <= 100, "Неполный ответ GitLab.");
    for (const row of rows) {
      check(id(row?.id) && !seen.has(row.id), "Неоднозначная история GitLab.");
      seen.add(row.id);
      yield row;
    }
    const info = pageInfo(rows);
    expectedPages ??= info?.totalPages;
    expectedRows ??= info?.totalRows;
    if (expectedPages !== undefined) {
      check((info?.totalPages ?? expectedPages) === expectedPages &&
        (page <= expectedPages || !rows.length) && (!info?.continued || page < expectedPages),
        "Противоречивое число страниц GitLab.");
    }
    if (expectedRows !== undefined) {
      check((info?.totalRows ?? expectedRows) === expectedRows &&
        (info?.continued ? seen.size < expectedRows : seen.size <= expectedRows),
        "Противоречивое число записей GitLab.");
    }
    if (rows.length < 100 && !info?.continued) {
      check(page >= (expectedPages ?? 0) && (expectedRows === undefined || seen.size === expectedRows),
        "История GitLab получена не полностью.");
      return;
    }
  }
  throw Error("История GitLab получена не полностью.");
}

// GitLab выделяет правки заголовка парой idiff. Другие HTML-события не принимаем.
function metadata(body: string) {
  if (typeof body !== "string" || /[\r\n]/.test(body)) return false;
  if (/^mentioned in merge request [\w][\w.-]*![1-9]\d*$/.test(body)) return true;
  const title = /^<p>changed title from <code class="idiff">(.+?)<\/code> to <code class="idiff">(.+)<\/code><\/p>$/.exec(body);
  if (!title) return false;
  const before = title[1]!.replaceAll(/<span class="idiff left right deletion">([^<>]+)<\/span>/g, "$1");
  const after = title[2]!.replaceAll(/<span class="idiff left right addition">([^<>]+)<\/span>/g, "$1");
  return before !== after && !/[<>]/.test(before + after);
}

// Только явно выбранная политика для уже слитых MR. При ошибке штатной
// проверки approvals не переключаемся на события автоматически.
export async function reviewedMerge(api: Provider, request: Merge) {
  return verifyMerge(api, mergeSnapshot(request));
}

function mergeSnapshot(request: Merge): Merge {
  const {root, projectId, iid, source, target, merged, jobs:required} = request;
  const jobs = Array.isArray(required) ? [...required] : [];
  check(id(projectId) && id(iid) && sha(merged) && source && target && source !== target &&
    jobs.length && jobs.every(j => typeof j === "string" && j.trim()) &&
    new Set(jobs).size === jobs.length, "Проверьте параметры MR и обязательных заданий.");
  return {root, projectId, iid, source, target, merged, jobs};
}

async function verifyMerge(api: Provider, request: Merge) {
  const {root, projectId, iid, source, target, merged, jobs} = request;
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
  const head = String(mr.sha), startSha = String(mr.diff_refs.start_sha);
  const pipeline = Number(run.id), mrId = Number(mr.id), authorId = Number(mr.author.id);
  const tree = (commit: string) => read(root, "rev-parse", commit + "^{tree}");
  check(tree(merged) === tree(head), "После слияния изменилось дерево MR.");

  const results = new Map<string, number>();
  for await (const job of pages(api, "/pipelines/" + pipeline + "/jobs")) {
    if (!jobs.includes(job.name)) continue;
    check(!results.has(job.name) && job.allow_failure === false && job.status === "success" && job.commit?.id === head &&
      job.pipeline?.id === pipeline && job.pipeline.project_id === projectId &&
      job.pipeline.ref === ref && job.pipeline.sha === head, "Не подтверждено задание CI.");
    results.set(job.name, job.id);
  }
  const verifiedJobs = jobs.map(name => {
    const jobId = results.get(name);
    if (jobId === undefined || !id(jobId)) throw new Blocked("Нет обязательных заданий CI.");
    return {name, id:jobId, revision:head, passed:true};
  });

  const votes = new Map<number, {at: number; approval: number | null}>();
  let last = Infinity;
  for await (const note of pages(api, path + "/notes", {order_by:"created_at", sort:"desc"})) {
    const at = time(note.created_at);
    check(at <= last && note.project_id === projectId && note.noteable_type === "MergeRequest" &&
      note.noteable_id === mrId && note.noteable_iid === iid && typeof note.system === "boolean",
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
      check(metadata(body) || body === "enabled an automatic merge when all merge checks for " + head + " pass" ||
        /^(?:assigned to|requested review from|removed review request for) @[\w.-]+$/.test(body) ||
        /^(?:resolved all threads|canceled the automatic merge|marked this merge request as \*\*(?:draft|ready)\*\*|changed the description|mentioned in merge request !\d+|mentioned in issue #\d+|mentioned in commit [a-f0-9]{40})$/.test(body),
        "Не подтверждена неизменность редакции MR.");
    }
  }
  for (const [reviewer, vote] of votes) {
    if (reviewer !== authorId && vote.approval) {
      return {project:projectId, mr:iid, source, target, input:merged, start:startSha, head,
        pipeline, jobs:verifiedJobs,
        reviewer, approval:vote.approval};
    }
  }
  throw Error("Нет независимого одобрения последней редакции MR.");
}

type Resolution = {parent:string; incoming:string; path:string; blob:string};
type StageSnapshot = {plan:string; stage:string; definition:string; result:string};

type Epic = {root:string; projectId:number; branch:string; base:string; head:string; targetHead:string;
  resolutions?: readonly Resolution[];
  stageAt?: (commit:string, iid:number) => StageSnapshot | Promise<StageSnapshot>;
  stages: readonly Omit<Merge, "root" | "target" | "projectId">[]};

function verifySync(epic: Epic, commit: string, parent: string, incoming: string) {
  const {root, resolutions = []} = epic;
  const output = git(root, ["merge-tree","--write-tree","--no-messages","--name-only","-z",parent,incoming],
    {}, {diff:true, strict:true});
  const decoder = new TextDecoder("utf-8",{fatal:true});
  const [tree,...paths] = decoder.decode(output).split("\0");
  check(tree && sha(tree) && paths.pop() === "", "Неполный результат слияния.");
  if (!paths.length) {
    check(tree === read(root,"rev-parse",commit+"^{tree}"), "Изменено слияние целевой ветки.");
    return;
  }
  const matches = resolutions.filter(r => r.parent === parent && r.incoming === incoming);
  const rule = matches[0];
  if (matches.length !== 1 || !rule || paths.length !== 1 || paths[0] !== rule.path || !sha(rule.blob))
    throw Error("Нужно подтверждение конфликта для этой пары родителей.");
  // Удаления, смена режима файла и изменения вне подтверждённого документа запрещены.
  const changed = git(root, ["diff-tree","-r","--no-renames","--name-only","-z",tree!,commit]);
  check(decoder.decode(changed) === rule.path+"\0" &&
    [parent,incoming].every(ref => read(root,"ls-tree",ref,"--",":(literal)"+rule.path).startsWith("100644 blob ")) &&
    read(root,"ls-tree",commit,"--",":(literal)"+rule.path).startsWith("100644 blob "+rule.blob+"\t"),
    "Разрешение конфликта не совпадает с подтверждённым результатом.");
}

async function verifyStage(epic: Epic, iid: number, merged: string, syncs: string[]) {
  if (epic.stageAt === undefined || !syncs.length) return;
  const original = {...await epic.stageAt(merged,iid)};
  const valid = (value:string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  check(original?.plan?.trim() && original.stage?.trim() && valid(original.definition) && valid(original.result),
    "Нет исходного снимка этапа.");
  for (const commit of syncs) {
    const current = await epic.stageAt(commit,iid);
    check(current?.plan === original.plan && current.stage === original.stage &&
      current.definition === original.definition && current.result === original.result,
      "Изменилось содержание или результат этапа.");
  }
}

/** base — доверенное начало истории, stages — от первого MR к последнему. */
export async function verifyEpic(api: Provider, epic: Epic) {
  const {root, projectId, branch, base, head, targetHead} = epic;
  const stages = Array.from(epic.stages, stage => mergeSnapshot({...stage, root, projectId, target:branch}));
  const snapshot = {...epic, stages, stageAt:epic.stageAt?.bind(epic),
    resolutions:epic.resolutions?.map(rule => ({...rule}))};
  check([base, head, targetHead].every(sha) && stages.length &&
    new Set(stages.map(s => s.iid)).size === stages.length, "Проверьте границы и список MR эпика.");
  const ancestor = (a:string, b:string) => read(root, "merge-base", "--is-ancestor", a, b);
  ancestor(base, targetHead);
  const proofs = [];
  const syncs: string[] = [];
  let cursor = head;
  for (const stage of stages.reverse()) {
    const proof = await verifyMerge(api, stage);
    while (cursor !== proof.input) {
      const [parent, incoming, extra] = read(root, "show", "-s", "--format=%P", cursor).split(" ");
      check(parent && incoming && !extra, "Посторонний коммит в эпике.");
      ancestor(incoming!, targetHead);
      verifySync(snapshot, cursor, parent!, incoming!);
      syncs.push(cursor);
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
    await verifyStage(snapshot, stage.iid, proof.input, syncs);
    cursor = before;
    proofs.unshift(proof);
  }
  check(cursor === base, "История эпика не соответствует списку этапов.");
  return proofs;
}
