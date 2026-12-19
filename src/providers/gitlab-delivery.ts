import { git } from "../git/snapshot.mjs";
import { Blocked, pageInfo, requireEvidence as check } from "./gitlab.mjs";

export { mergePlan } from "../application/enterprise-proof.mjs";

type Provider = {project: string; get(path: string, query?: Record<string, unknown>, options?:unknown): Promise<any>};
type Review = {iid:number; source:string; target:string; merged:string; jobs:readonly string[]; path:string};
type Merge = {
  repeatReview?: Review;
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

/** GitLab CE omits both IDs. A verified event supplies identity, never a diff SHA. */
export function communityReader(api:Provider, projectId:number) {
  check(id(projectId), "Неизвестный проект.");
  return async (path:string, query?:Record<string,unknown>, options?:unknown) => {
    const data=await api.get(path,query,options);
    const match=/^\/merge_requests\/([1-9]\d*)\/approvals$/.exec(path);
    if (!match || data?.approved!==true || ["project_id","iid","sha"].some(k=>Object.hasOwn(data,k))) return data;
    const iid=Number(match[1]);
    const endpoint="/merge_requests/"+iid;
    const mr=await api.get(endpoint);
    check(id(iid) && id(mr?.id) && mr.iid===iid && mr.project_id===projectId &&
      mr.web_url===api.project+"/-"+endpoint && Array.isArray(data.approved_by) && data.approved_by.length,
      "Не подтверждён MR одобрения.");
    const end=mr.merged_at==null ? Infinity : time(mr.merged_at);
    const events=new Map<number,{at:number;approved:boolean}>();
    for await (const note of systemNotes(api,iid,projectId,mr.id)) {
      if (!["approved this merge request","unapproved this merge request"].includes(note.body)) continue;
      const user=note.author?.id, at=time(note.created_at);
      check(note.imported===false && id(user) && events.get(user)?.at!==at, "Неоднозначное событие.");
      if (!events.has(user)) events.set(user,{at,approved:note.body==="approved this merge request"});
    }
    for (const row of data.approved_by) {
      const event=events.get(row?.user?.id);
      check(event?.approved && event.at>=time(row.approved_at) && event.at<=end,
        "Нет действующего подтверждения одобрения.");
    }
    return {...data,project_id:projectId,iid};
  };
}

/** Limited job-token reader. Only explicitly pinned merged MRs can use system events. */
export function jobReader(api:Provider, options:{root:string; projectId:number;
  merges:readonly Omit<Merge,"root"|"projectId"|"repeatReview">[]}) {
  const {root,projectId}=options;
  const pinned=new Map<number,Merge>();
  for (const row of options.merges) {
    const request=mergeSnapshot({...row,root,projectId});
    check(!request.repeatReview && !pinned.has(request.iid), "Неоднозначная политика MR.");
    pinned.set(request.iid,request);
  }
  check(id(projectId), "Неизвестный проект.");
  return async (path:string, query?:Record<string,unknown>, options?:unknown) => {
    if (path==="") return {id:projectId,web_url:api.project};
    const prefix="/repository/branches/";
    if (path.startsWith(prefix)) {
      const name=decodeURIComponent(path.slice(prefix.length));
      const exact=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
      const rows=await api.get("/repository/branches",{regex:"^"+exact+"$",per_page:2});
      check(Array.isArray(rows) && rows.length===1 && rows[0]?.name===name &&
        sha(rows[0]?.commit?.id), "Не подтверждена ветка GitLab.");
      return rows[0];
    }
    const match=/^\/merge_requests\/([1-9]\d*)\/approvals$/.exec(path);
    const request=match && pinned.get(Number(match[1]));
    if (request) {
      const proof=await verifyMerge(api,request);
      return {iid:proof.mr, project_id:projectId,sha:proof.head,approved:true,
        approved_by:[{user:{id:proof.reviewer}}]};
    }
    if (path==="/repository/merge_base") {
      const refs=query?.["refs[]"];
      check(Array.isArray(refs) && refs.length===2 && refs.every(sha), "Проверьте SHA веток.");
      const base=read(root,"merge-base","--all",...(refs as string[]));
      check(sha(base),"Неоднозначная база слияния.");
      return {id:base};
    }
    return api.get(path,query,options);
  };
}

function mergeSnapshot(request: Merge): Merge {
  const {root, projectId, iid, source, target, merged, jobs:required} = request;
  const jobs = Array.isArray(required) ? [...required] : [];
  check(id(projectId) && id(iid) && sha(merged) && source && target && source !== target &&
    jobs.length && jobs.every(j => typeof j === "string" && j.trim()) &&
    new Set(jobs).size === jobs.length, "Проверьте параметры MR и обязательных заданий.");
  const review = request.repeatReview;
  if (review === undefined) return {root,projectId,iid,source,target,merged,jobs};
  const verified = mergeSnapshot({root,projectId,iid:review.iid,source:review.source,
    target:review.target,merged:review.merged,jobs:review.jobs});
  check(verified.iid !== iid && validPath(review.path), "Проверьте MR повторного ревью.");
  return {root,projectId,iid,source,target,merged,jobs,repeatReview:{...verified,path:review.path}};
}

async function verifyMerge(api: Provider, request: Merge) {
  const stage = await verifyDelivery(api, request);
  const review = request.repeatReview;
  if (!review) return {...stage.proof, ...await vote(api, stage)};
  // Подтверждение — самостоятельный MR с единственным файлом, привязанным к обоим SHA.
  const second = await verifyDelivery(api, {...review,projectId:request.projectId,root:request.root});
  const {root, projectId, iid, merged}=request;
  const {head,start}=second.proof;
  const marker = JSON.stringify({projectId,iid,head:stage.proof.head,merged})+"\n";
  check(second.startTime > stage.end &&
    changedPaths(root,start,head).join("\0") === review.path &&
    file(root,head,review.path) &&
    git(root,["show",head+":"+review.path]).toString() === marker,
    "Повторное ревью относится к другой поставке.");
  const decision = await vote(api,second,stage.authorId);
  return {...stage.proof,...decision,reviewMR:review.iid,reviewHead:head};
}

async function verifyDelivery(api: Provider, request: Merge) {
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

  return {proof:{project:projectId,mr:iid,source,target,input:merged,start:startSha,head,pipeline,jobs:verifiedJobs},
    mrId, authorId, startTime:start, end};
}

async function* systemNotes(api:Provider,iid:number,projectId:number,mrId:number) {
  const path = "/merge_requests/" + iid;
  let last = Infinity;
  for await (const note of pages(api, path + "/notes", {order_by:"created_at", sort:"desc"})) {
    const at = time(note.created_at);
    check(Number.isFinite(at) && note.project_id === projectId && note.noteable_type === "MergeRequest" &&
      note.noteable_id === mrId && note.noteable_iid === iid && typeof note.system === "boolean",
      "Неполная история событий MR.");
    if (!note.system) continue;
    check(at <= last, "Неполная история событий MR.");
    last = at;
    yield note;
  }
}

async function vote(api:Provider, stage:Awaited<ReturnType<typeof verifyDelivery>>, excluded?:number) {
  const {mrId,authorId,startTime:start,end,proof:{mr:iid,head,project:projectId}}=stage;
  const votes = new Map<number, {at: number; approval: number | null}>();
  for await (const note of systemNotes(api,iid,projectId,mrId)) {
    const at=time(note.created_at);
    if (at <= start) continue;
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
    if (reviewer !== authorId && reviewer !== excluded && vote.approval)
      return {reviewer, approval:vote.approval};
  }
  throw Error("Нет независимого одобрения последней редакции MR.");
}

type Resolution = {parent:string; incoming:string; path:string; blob:string};
type StageSnapshot = {plan:string; stage:string; definition:string; result:string};

type Epic = {root:string; projectId:number; branch:string; base:string; head:string; targetHead:string;
  resolutions?: readonly Resolution[];
  records?: readonly {parent:string; commit:string; path:string; blob:string}[];
  stageAt?: (commit:string, iid:number) => StageSnapshot | Promise<StageSnapshot>;
  stages: readonly Omit<Merge, "root" | "target" | "projectId">[]};

function validPath(path:string) {
  return typeof path==="string" && !/[\0\r\n]/.test(path) &&
    path.split("/").every(p=>p && p!=="." && p!=="..");
}

function changedPaths(root:string, before:string, after:string) {
  const bytes=git(root, ["diff-tree","-r","--no-renames","--name-only","-z",before,after]);
  return new TextDecoder("utf-8",{fatal:true}).decode(bytes).split("\0").slice(0,-1);
}

function file(root:string, ref:string, path:string, blob?:string) {
  return validPath(path) && read(root,"ls-tree",ref,"--",":(literal)"+path)
    .startsWith("100644 blob "+(blob ? blob+"\t" : ""));
}

function verifyRecord(epic:Epic, commit:string, parent:string) {
  const rules=epic.records?.filter(r=>r.commit===commit && r.parent===parent);
  const rule=rules?.[0];
  const {root}=epic;
  check(rules?.length===1 && rule && sha(rule.blob) && file(root,commit,rule.path,rule.blob) &&
    changedPaths(root,parent,commit).join("\0")===rule.path &&
    (!read(root,"ls-tree",parent,"--",":(literal)"+rule.path) || file(root,parent,rule.path)),
    "Посторонний коммит в эпике.");
}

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
  const rules = new Map(matches.map(rule=>[rule.path,rule.blob]));
  const changed=changedPaths(root,tree!,commit);
  check(matches.length===paths.length && rules.size===paths.length &&
    new Set(paths).size===paths.length && paths.every(path=>rules.has(path)),
    "Нужно подтверждение конфликта для этой пары родителей.");
  check(changed.length===paths.length && changed.every(path=>rules.has(path)) &&
    paths.every(path=>sha(rules.get(path)!) && file(root,parent,path) && file(root,incoming,path) &&
      file(root,commit,path,rules.get(path))), "Разрешение конфликта не совпадает с подтверждённым результатом.");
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
    records:epic.records?.map(rule=>({...rule})),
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
      check(parent && !extra, "Посторонний коммит в эпике.");
      if (!incoming) {
        verifyRecord(snapshot,cursor,parent!);
        cursor=parent!;
        continue;
      }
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
