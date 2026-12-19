import { remotePlan } from '../markdown/directory.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const id = (value) => Number.isSafeInteger(value) && value > 0;
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export class Blocked extends Error {}
export class ForeignSource extends Error {}
export function requireEvidence(value, reason) {
  if (!value) throw new Blocked(reason);
}
function known(value) {
  if (!value) throw Error('Неполные данные GitLab');
}
function same(actual, expected, reason) {
  known(actual !== undefined && actual !== null);
  requireEvidence(actual === expected, reason);
}

// Сохраняем контракт get и не доверяем полям JSON как признаку продолжения.
const pagination = new WeakMap();
export const pageInfo = rows => pagination.get(rows);
function countHeader(headers, name) {
  const value = headers.get(name);
  if (value == null) return undefined;
  known(/^\d+$/.test(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
}
function pageBody(rows, headers, page) {
  const current = countHeader(headers, 'x-page');
  known(current === undefined || current === page);
  const totalRows = countHeader(headers, 'x-total');
  const next = headers.get('x-next-page');
  const totalPages = countHeader(headers, 'x-total-pages');
  if (next) {
    known(next === String(page + 1));
    known(totalPages === undefined || totalPages > page);
  } else {
    // Без номера следующей страницы не используем адрес из Link.
    known(!/\brel\s*=\s*(?:"[^"]*\bnext\b|next\b)/i.test(headers.get('link') ?? ''));
    known(totalPages === undefined || totalPages <= page);
  }
  pagination.set(rows, {continued: Boolean(next), totalPages, totalRows});
  return rows;
}

// Адрес и способ авторизации выбирает вызывающая сторона, не содержимое checkout.
/** Пользовательский get обязан возвращать полные страницы до последней
 * либо отклонять запрос, если полнота не подтверждена.
 * @param {{project:string, jobToken?:string, readToken?:string, fetch?:typeof globalThis.fetch,
 * mergeCompletesStage?:boolean, timeout?:number, get?:(path:string, query:any, options:any)=>Promise<any>,
 * currentUser?:()=>Promise<{id:number}>}} options */
export function createGitlabProvider({
  project,
  jobToken,
  mergeCompletesStage=false,
  readToken,
  fetch = globalThis.fetch,
  timeout = 15000,
  get: reader,
  currentUser,
}) {
  const url = new URL(project);
  if (
    url.protocol !== 'https:' ||
    project !== url.origin + url.pathname ||
    !/^\/[\w.-]+(?:\/[\w.-]+)+$/.test(url.pathname) ||
    !id(timeout) ||
    (readToken !== undefined && (jobToken !== undefined || typeof readToken !== 'string' || !readToken)) ||
    (jobToken !== undefined && (typeof jobToken !== 'string' || !jobToken))
  )
    throw Error('Проверьте параметры GitLab.');
  const scope = 'projects/' + encodeURIComponent(url.pathname.slice(1));
  async function request(endpoint, raw = false, page = 0) {
    try {
      if (jobToken !== undefined || readToken !== undefined) {
        const response = await fetch(url.origin + '/api/v4/' + endpoint, {
          method: 'GET',
          headers: readToken ? { 'PRIVATE-TOKEN': readToken } : { 'JOB-TOKEN': jobToken },
          redirect: 'error',
          signal: AbortSignal.timeout(timeout),
        });
        if (!response.ok || (page && response.status !== 200)) throw Error();
        if (page) return pageBody(await response.json(), response.headers, page);
        return await (raw ? response.text() : response.json());
      }
      const { stdout } = await exec(
        'glab',
        ['api', '--method', 'GET', '--hostname', url.host, ...(page ? ['--include'] : []), endpoint],
        { timeout, maxBuffer: 8 * 1024 * 1024 },
      );
      if (page) {
        const parts = stdout.split(/\r?\n\r?\n/);
        const [status, ...lines] = parts.shift().split(/\r?\n/);
        known(/^HTTP\/\S+ 200\b/.test(status));
        const headers = new Headers();
        for (const line of lines) {
          const colon = line.indexOf(':');
          known(colon > 0);
          headers.append(line.slice(0, colon), line.slice(colon + 1));
        }
        return pageBody(JSON.parse(parts.join('\n\n')), headers, page);
      }
      return raw ? stdout : JSON.parse(stdout);
    } catch {
      throw Error('GitLab API недоступен или вернул неполный ответ.');
    }
  }
  async function get(path, query = {}, { raw = false } = {}) {
    try {
      if (reader) return await reader(path, query, { raw });
      const params = new URLSearchParams();
      for (const [key, values] of Object.entries(query))
        for (const value of [values].flat()) params.append(key, value);
      const page = !raw && id(query.page) && /\/(jobs|notes)$/.test(path) ? query.page : 0;
      return await request(scope + path + (params.size ? '?' + params : ''), raw, page);
    } catch {
      throw Error('GitLab API недоступен или вернул неполный ответ.');
    }
  }
  // Не смешиваем учётную запись glab с переданным клиентом или токеном задания.
  if (!reader && jobToken === undefined && currentUser === undefined) currentUser = async () => {
    const user = await request('user');
    known(id(user?.id));
    return {id:user.id};
  };
  return { type: /** @type {const} */ ('gitlab'), project, get, mergeCompletesStage,
    ...(currentUser && {currentUser}),
    async branchHead(name) {
      const branch = await get('/repository/branches/' + encodeURIComponent(name));
      known(branch?.name === name && sha(branch.commit?.id));
      return branch.commit.id;
    },
    /** @param {unknown} [deliveryReview] */
    inspect: (request, verify, strictApproval = false, deliveryReview) =>
      inspectChange(project, get, request, verify, strictApproval, deliveryReview),
    capture: (request) => capture({ project, get }, request) };
}

// Only the full enterprise history walk can defer the independence check or
// issue a receipt. A serialized result must be verified again before reuse.
export const pendingReview = Symbol('pendingReview');
const receipts = new WeakMap();
export function recordReview({data,verify}) {
  receipts.set(Object.freeze(data),verify);
  return data;
}

// В штатном GET /approvals нет SHA. Сверяем версию diff и учитываем
// только независимые одобрения, полученные строго после её создания.
async function currentApprovers(get, mr, approval, defer = false) {
  same(approval.iid, mr.iid, 'Одобрение другого MR.');
  same(approval.project_id, mr.project_id, 'Одобрение другого проекта.');
  known(id(mr.author?.id) && approval.approved_by.every(row => id(row?.user?.id)));
  let rows = approval.approved_by;
  if (approval.sha !== undefined) {
    same(approval.sha, mr.sha, 'Одобрена другая редакция.');
  } else {
    let latest;
    const seen = new Set();
    for (let page = 1; ; page++) {
      known(page <= 100);
      const versions = await get('/merge_requests/' + mr.iid + '/versions', { per_page: 100, page });
      known(Array.isArray(versions) && versions.length <= 100);
      for (const version of versions) {
        known(id(version?.id) && !seen.has(version.id));
        seen.add(version.id);
        if (!latest || version.id > latest.id) latest = version;
      }
      if (versions.length < 100) break;
    }
    known(latest && sha(latest.head_commit_sha) && sha(latest.start_commit_sha) && sha(latest.base_commit_sha));
    for (const key of ['head', 'start', 'base'])
      same(latest[key + '_commit_sha'], mr.diff_refs[key + '_sha'], 'Другая версия изменений MR.');
    const time = value => {
      known(typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)));
      return Date.parse(value);
    };
    const created = time(latest.created_at);
    rows = rows.filter(row => time(row.approved_at) > created);
  }
  requireEvidence(rows.some(row => defer || row.user.id !== mr.author.id), 'Нет независимого одобрения текущей версии MR.');
  return rows.map(row => row.user.id).sort((a,b) => a-b);
}

async function capture({ project, get }, { target, refs, planPath, removals, strategy, final, comparePlanHead = false, reviewStages = false, [pendingReview]: defer = false }) {
  const identity = await get('');
  known(id(identity?.id));
  same(identity.web_url, project, 'Другой проект GitLab.');
  const projectId = identity.id;
  const branch = await get('/repository/branches/' + encodeURIComponent(target));
  known(branch?.name === target && sha(branch.commit?.id));
  const targetSha = branch.commit.id;
  let planTargetSha = targetSha;
  if (strategy) {
    same(strategy.epic ?? strategy.target, target, 'Другая ветка этапов.');
    if (strategy.epic) {
      const planBranch = await get('/repository/branches/' + encodeURIComponent(strategy.target));
      known(planBranch?.name === strategy.target && sha(planBranch.commit?.id));
      planTargetSha = planBranch.commit.id;
    }
  }
  async function merged(iid) {
    known(id(iid));
    const mr = await get('/merge_requests/' + iid);
    known(
      mr?.iid === iid &&
        sha(mr.sha) &&
        mr.source_branch &&
        mr.target_branch &&
        typeof mr.has_conflicts === 'boolean',
    );
    for (const key of ['project_id', 'source_project_id', 'target_project_id'])
      same(mr[key], projectId, 'MR из другого проекта.');
    same(mr.web_url, project + '/-/merge_requests/' + iid, 'Неверная ссылка MR.');
    same(mr.state, 'merged', 'MR не слит.');
    requireEvidence(!mr.has_conflicts, 'Конфликт MR.');
    const { head_sha, base_sha } = mr.diff_refs ?? {};
    known(sha(base_sha) && head_sha === mr.sha);
    const { merge_commit_sha: merge, squash_commit_sha: squash } = mr;
    known([merge, squash].every((value) => value === null || sha(value)));
    const mergedSha = strategy ? merge ?? squash ?? mr.sha : squash ?? merge ?? mr.sha;
    if (strategy) known(sha(mr.diff_refs.start_sha));
    return {
      mr,
      record: {
        mr: mr.web_url,
        headSha: mr.sha,
        baseSha: base_sha,
        mergedSha,
        ...(strategy && { start:mr.diff_refs.start_sha }),
        ...(strategy && id(mr.author?.id) && {author:mr.author.id}),
        merge,
        squash,
        target: mr.target_branch,
        source: mr.source_branch,
      },
    };
  }
  const sources = [];
  let planText, headPlanText;
  for (const { iid, stage, source, sha: ref } of refs) {
    const { mr, record } = await merged(iid);
    same(record.source, source, 'Другая исходная ветка MR.');
    same(record.mergedSha, ref, 'SHA слияния расходится с планом.');
    if (strategy)
      same(record.target, stage === 'plan' ? strategy.target : target, 'Другая цель MR.');
    if (record.target !== target && (!strategy || (strategy.epicMerge === 'mr' && !final))) {
      requireEvidence(stage === 'plan', 'Другая цель зависимости.');
      const parents = await get('/merge_requests', {
        state: 'opened',
        source_branch: target,
        target_branch: record.target,
        per_page: 100,
      });
      known(Array.isArray(parents));
      const parent = parents.find(
        (p) =>
          p.state === 'opened' &&
          (!strategy || p.project_id === projectId) &&
          p.source_project_id === projectId &&
          p.target_project_id === projectId &&
          p.source_branch === target &&
          p.target_branch === record.target &&
          p.sha === targetSha,
      );
      if (!parent) known(parents.length < 100);
      requireEvidence(parent, 'Не подтверждена интеграционная ветка.');
      known(id(parent.iid));
      record.parent = parent.iid;
    }
    const common = await get('/repository/merge_base', { 'refs[]': [ref, stage === 'plan' ? planTargetSha : targetSha] });
    known(sha(common?.id));
    same(common.id, ref, 'Слияние отсутствует в истории цели.');
    if (stage === 'plan') {
      const readPlan = async (revision) => {
        const raw = async (path) => {
          const text = await get('/repository/files/' + encodeURIComponent(path) + '/raw', { ref: revision }, { raw: true });
          known(typeof text === 'string');
          return text;
        };
        return remotePlan(planPath, await raw(planPath), raw);
      };
      planText = await readPlan(ref);
      if (comparePlanHead && mr.sha !== ref) headPlanText = await readPlan(mr.sha);
    }
    if (stage === 'plan' || reviewStages) {
      const approval = await get('/merge_requests/' + iid + '/approvals');
      known(typeof approval?.approved === 'boolean' && Array.isArray(approval.approved_by));
      if (approval.iid !== undefined) same(approval.iid, iid, 'Одобрение другого MR.');
      if (approval.project_id !== undefined)
        same(approval.project_id, projectId, 'Одобрение другого проекта.');
      requireEvidence(
        approval.approved && approval.approved_by.length && !(approval.approvals_left > 0),
        stage==='plan' ? 'Одобрение плана отсутствует или отозвано.' : 'Одобрение этапа отсутствует или отозвано.',
      );
      known(approval.approved_by.every((row) => id(row.user?.id)));
      record.approvers = approval.approved_by.map((row) => row.user.id).sort();
      if (strategy) {
        record.approvers = await currentApprovers(get, mr, approval, defer && stage === 'plan');
      }
    }
    const pipeline = mr.head_pipeline;
    known(id(pipeline?.id) && [ref, mr.sha].includes(pipeline.sha));
    const ci = await get('/pipelines/' + pipeline.id);
    known(ci?.id === pipeline.id && ci.sha === pipeline.sha && typeof ci.status === 'string');
    same(ci.project_id, projectId, 'CI другого проекта.');
    for (const status of [ci.status, pipeline.status ?? ci.status])
      same(status, 'success', 'CI не завершён успешно.');
    if (strategy) {
      same(ci.sha, mr.sha, 'CI другой редакции.');
      same(ci.source, 'merge_request_event', 'Другой источник CI.');
      same(ci.ref, 'refs/merge-requests/' + iid + '/head', 'CI другого MR.');
      if (pipeline.ref !== undefined) same(pipeline.ref, ci.ref, 'Другая ветка CI.');
      same(pipeline.status, 'success', 'Нет успешного CI.');
    }
    sources.push({ ...record, stage, pipeline: { id: ci.id, sha: ci.sha, status: ci.status,
      ...(strategy && {source:ci.source,ref:ci.ref}) } });
  }
  const deletions = [];
  for (const iid of removals) {
    const { record } = await merged(iid);
    same(record.target, target, 'Другая цель MR удаления.');
    deletions.push({ iid, ...record });
  }
  return { projectId, targetSha, sources, planText, deletions, ...(headPlanText !== undefined && {headPlanText}), ...(strategy && {planTargetSha}) };
}

// Проверка отдельного MR. capture сохраняет прежний протокол допуска плана Enterprise.
/**
 * @typedef {Readonly<{
 *   id:string, path:string, base:string, head:string, merged:string, previous:string,
 *   sourceRevision:string, revision:string, epic:string, target:string,
 *   project:string, projectId:number, planTargetSha:string, number:number,
 *   author:number, previousNumber:number, previousHead:string, reviewer:number
 * }>} DeliveryReview
 */
/** @returns {Promise<import('../application/change-provider.js').Change & {diffBase:string, inheritedReview?:DeliveryReview}>} */
async function inspectChange(project, get, { number, target, base, head, merged }, verify, strictApproval, receipt, expectedReviewer) {
  const identity = await get('');
  known(id(identity?.id));
  same(identity.web_url, project, 'Другой проект GitLab.');
  const projectId = identity.id;
  const path = '/merge_requests/' + number;
  const mr = await get(path);
  const match = (value, expected) => same(value, expected, 'Другой MR, проект, ветка или SHA.');
  match(mr.iid, number);
  match(mr.web_url, project + '/-/merge_requests/' + number);
  match(mr.project_id, projectId);
  match(mr.target_project_id, projectId);
  known(id(mr.source_project_id));
  if (mr.source_project_id !== projectId) throw new ForeignSource("Исходная ветка MR принадлежит другому проекту");
  match(mr.target_branch, target);
  match(mr.sha, head);
  match(mr.diff_refs?.head_sha, head);
  match(mr.state, merged ? 'merged' : 'opened');
  known(mr.source_branch && typeof mr.title === 'string');
  if (merged) {
    known([mr.merge_commit_sha, mr.squash_commit_sha].every(v => v === null || sha(v)));
    match((strictApproval ? mr.merge_commit_sha ?? mr.squash_commit_sha : mr.squash_commit_sha ?? mr.merge_commit_sha) ?? head, merged);
    match((await get('/repository/merge_base', { 'refs[]': [merged, base] })).id, merged);
  } else match(mr.diff_refs.start_sha, base);
  known(sha(mr.diff_refs.start_sha) && sha(mr.diff_refs.base_sha));
  const result = { start: mr.diff_refs.start_sha, diffBase: mr.diff_refs.base_sha, number, target, base, head, merged: merged ?? null, projectId, source: mr.source_branch, title: mr.title };
  if (verify) {
    match(mr.draft, false);
    match(mr.has_conflicts, false);
    const approval = await get(path + '/approvals');
    match(approval.iid, number);
    match(approval.project_id, projectId);
    if (!strictApproval && approval.sha !== undefined) match(approval.sha, head);
    known(typeof approval.approved === 'boolean' && Array.isArray(approval.approved_by));
    requireEvidence(approval.approved && approval.approved_by.length && !(approval.approvals_left > 0), 'Нет одобрения MR.');
    const inherit = strictApproval && receipts.has(receipt) && receipt.project === project &&
      receipt.projectId === projectId && receipt.target === target && receipt.number === number &&
      receipt.head === head && receipt.merged === merged && receipt.planTargetSha === base &&
      receipt.author === mr.author?.id && receipts.get(receipt)();
    let approver = approval.approved_by[0]?.user?.id;
    if (strictApproval) {
      const reviewers = await currentApprovers(get, mr, approval, inherit);
      approver = reviewers.find(user => user !== mr.author.id &&
        (expectedReviewer === undefined || user === expectedReviewer));
    }
    if (!approver && inherit) {
      const prior = await inspectChange(project, get, {
        number: receipt.previousNumber, head: receipt.previousHead, merged: receipt.previous, target, base,
      }, true, true, undefined, receipt.reviewer);
      match(prior.author, receipt.author);
      match(prior.approver, receipt.reviewer);
      approver = prior.approver;
      result.inheritedReview = receipt;
    }
    const run = mr.head_pipeline;
    known(id(approver) && id(run?.id));
    match(run.sha, head);
    const ci = await get('/pipelines/' + run.id);
    match(ci.id, run.id);
    match(ci.sha, head);
    match(ci.project_id, projectId);
    match(ci.source, 'merge_request_event');
    match(ci.ref, 'refs/merge-requests/' + number + '/head');
    if (run.ref !== undefined) match(run.ref, ci.ref);
    requireEvidence(ci.status === 'success' && run.status === 'success', 'Нет успешного CI.');
    Object.assign(result, { approver, run: run.id, runHead: ci.sha,
      ...(strictApproval && {author:mr.author.id}),
      ...(strictApproval || approval.sha === head ? {approvalHead:result.inheritedReview?.previousHead ?? head} : {}) });
  }
  const branch = await get('/repository/branches/' + encodeURIComponent(target));
  match(branch.name, target);
  match(branch.commit?.id, base);
  if (result.inheritedReview)
    requireEvidence(receipts.get(receipt)(), 'Разрешение на перенос в Epic отозвано.');
  return result;
}
