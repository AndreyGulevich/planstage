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

// Адрес и способ авторизации выбирает вызывающая сторона, не содержимое checkout.
/** @param {{project:string, jobToken?:string, readToken?:string, fetch?:typeof globalThis.fetch,
 * timeout?:number, get?:(path:string, query:any, options:any)=>Promise<any>}} options */
export function createGitlabProvider({
  project,
  jobToken,
  readToken,
  fetch = globalThis.fetch,
  timeout = 15000,
  get: reader,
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
  async function get(path, query = {}, { raw = false } = {}) {
    try {
      if (reader) return await reader(path, query, { raw });
      const params = new URLSearchParams();
      for (const [key, values] of Object.entries(query))
        for (const value of [values].flat()) params.append(key, value);
      const endpoint = scope + path + (params.size ? '?' + params : '');
      if (jobToken !== undefined || readToken !== undefined) {
        const response = await fetch(url.origin + '/api/v4/' + endpoint, {
          method: 'GET',
          headers: readToken ? { 'PRIVATE-TOKEN': readToken } : { 'JOB-TOKEN': jobToken },
          redirect: 'error',
          signal: AbortSignal.timeout(timeout),
        });
        if (!response.ok) throw Error();
        return await (raw ? response.text() : response.json());
      }
      const { stdout } = await exec(
        'glab',
        ['api', '--method', 'GET', '--hostname', url.host, endpoint],
        { timeout, maxBuffer: 8 * 1024 * 1024 },
      );
      return raw ? stdout : JSON.parse(stdout);
    } catch {
      throw Error('GitLab API недоступен или вернул неполный ответ.');
    }
  }
  return { type: /** @type {const} */ ('gitlab'), project, get,
    async branchHead(name) {
      const branch = await get('/repository/branches/' + encodeURIComponent(name));
      known(branch?.name === name && sha(branch.commit?.id));
      return branch.commit.id;
    },
    inspect: (request, verify) => inspectChange(project, get, request, verify),
    capture: (request) => capture({ project, get }, request) };
}

async function capture({ project, get }, { target, refs, planPath, removals }) {
  const identity = await get('');
  known(id(identity?.id));
  same(identity.web_url, project, 'Другой проект GitLab.');
  const projectId = identity.id;
  const branch = await get('/repository/branches/' + encodeURIComponent(target));
  known(branch?.name === target && sha(branch.commit?.id));
  const targetSha = branch.commit.id;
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
    const mergedSha = squash ?? merge ?? mr.sha;
    return {
      mr,
      record: {
        mr: mr.web_url,
        headSha: mr.sha,
        baseSha: base_sha,
        mergedSha,
        merge,
        squash,
        target: mr.target_branch,
        source: mr.source_branch,
      },
    };
  }
  const sources = [];
  let planText;
  for (const { iid, stage, source, sha: ref } of refs) {
    const { mr, record } = await merged(iid);
    same(record.source, source, 'Другая исходная ветка MR.');
    same(record.mergedSha, ref, 'SHA слияния расходится с планом.');
    if (record.target !== target) {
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
    const common = await get('/repository/merge_base', { 'refs[]': [ref, targetSha] });
    known(sha(common?.id));
    same(common.id, ref, 'Слияние отсутствует в истории цели.');
    if (stage === 'plan') {
      const raw = async (path) => {
        const text = await get('/repository/files/' + encodeURIComponent(path) + '/raw', { ref }, { raw: true });
        known(typeof text === 'string');
        return text;
      };
      planText = await remotePlan(planPath, await raw(planPath), raw);
      const approval = await get('/merge_requests/' + iid + '/approvals');
      known(typeof approval?.approved === 'boolean' && Array.isArray(approval.approved_by));
      if (approval.iid !== undefined) same(approval.iid, iid, 'Одобрение другого MR.');
      if (approval.project_id !== undefined)
        same(approval.project_id, projectId, 'Одобрение другого проекта.');
      requireEvidence(
        approval.approved && approval.approved_by.length && !(approval.approvals_left > 0),
        'Одобрение плана отсутствует или отозвано.',
      );
      known(approval.approved_by.every((row) => id(row.user?.id)));
      record.approvers = approval.approved_by.map((row) => row.user.id).sort();
    }
    const pipeline = mr.head_pipeline;
    known(id(pipeline?.id) && [ref, mr.sha].includes(pipeline.sha));
    const ci = await get('/pipelines/' + pipeline.id);
    known(ci?.id === pipeline.id && ci.sha === pipeline.sha && typeof ci.status === 'string');
    same(ci.project_id, projectId, 'CI другого проекта.');
    for (const status of [ci.status, pipeline.status ?? ci.status])
      same(status, 'success', 'CI не завершён успешно.');
    sources.push({ ...record, stage, pipeline: { id: ci.id, sha: ci.sha, status: ci.status } });
  }
  const deletions = [];
  for (const iid of removals) {
    const { record } = await merged(iid);
    same(record.target, target, 'Другая цель MR удаления.');
    deletions.push({ iid, ...record });
  }
  return { projectId, targetSha, sources, planText, deletions };
}

// Проверка отдельного MR. capture сохраняет прежний протокол допуска плана Vinteo.
async function inspectChange(project, get, { number, target, base, head, merged }, verify) {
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
    match(mr.squash_commit_sha ?? mr.merge_commit_sha ?? head, merged);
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
    if (approval.sha !== undefined) match(approval.sha, head);
    known(typeof approval.approved === 'boolean' && Array.isArray(approval.approved_by));
    requireEvidence(approval.approved && approval.approved_by.length && !(approval.approvals_left > 0), 'Нет одобрения MR.');
    const approver = approval.approved_by[0].user.id;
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
    Object.assign(result, { approver, run: run.id });
  }
  const branch = await get('/repository/branches/' + encodeURIComponent(target));
  match(branch.name, target);
  match(branch.commit?.id, base);
  return result;
}
