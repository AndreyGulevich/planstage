import { requireEvidence } from '../providers/gitlab.mjs';
import { git } from '../git/snapshot.mjs';
import { parseDocument } from '../markdown/parser.mjs';
import { contractTarget } from './plan.mjs';

const read = (cwd, ...args) => git(cwd, args).toString('utf8').trimEnd();
export function contractProject(cwd) {
  try {
    const raw = read(cwd, 'config', '--get', 'remote.origin.url').replace(
      /^(?:ssh:\/\/)?git@([^/:]+)[:/]/,
      'https://$1/',
    );
    const url = new URL(raw);
    return url.origin + url.pathname.replace(/(?:\.git)?\/?$/, '');
  } catch {
    return undefined;
  }
}

function confirmCommit(cwd, sha, ref) {
  if (read(cwd, 'cat-file', '-t', sha) !== 'commit') throw Error('SHA не указывает на коммит');
  if (read(cwd, 'merge-base', sha, ref) !== sha)
    throw Error('коммит отсутствует в проверяемой истории');
}
function deletion(cwd, sha, base = undefined) {
  const parent = base ?? read(cwd, 'rev-parse', '--verify', sha + '^1');
  if (base) {
    if (!/^[a-f0-9]{40}$/.test(base)) throw Error('нет достоверной базы diff');
    confirmCommit(cwd, base, sha);
  }
  const args = [
    'diff',
    '--unified=0',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    parent,
    sha,
    '--',
    '.',
    ':(exclude,glob)**/exec-plans/**',
    ':(exclude,glob)**/feature-assets/**',
  ];
  const patch = read(cwd, ...args);
  const removed = /^@@[^\n]*\n(?:[ +][^\n]*\n)*-/m.exec(patch);
  requireEvidence(removed, 'diff не содержит удалённых строк за пределами материалов плана');
  const file = patch.lastIndexOf('diff --git ', removed.index);
  const excerpt =
    patch.slice(file, patch.indexOf('\n', file)) +
    '\n' +
    patch.slice(removed.index, removed.index + 2048);
  return {
    sha,
    diff: patch.length <= 2048 ? patch : excerpt,
    truncated: patch.length > 2048,
    parent,
  };
}
function inspect(cwd, target, ref) {
  const { sha, type, path, anchor } = target;
  confirmCommit(cwd, sha, ref);
  if (type === 'commit') return deletion(cwd, sha);
  const entry = read(cwd, 'ls-tree', '-z', sha, '--', ':(literal)' + path);
  if (!/^100(?:644|755) blob /.test(entry)) throw Error('в коммите нет обычного файла ' + path);
  if (anchor) {
    const body = git(cwd, ['cat-file', 'blob', sha + ':' + path]).toString('utf8');
    const range = anchor.match(/^L([1-9]\d*)(?:-L?([1-9]\d*))?$/);
    if (range) {
      const start = Number(range[1]),
        end = Number(range[2] ?? start);
      const lines = body ? body.replace(/\n$/, '').split('\n').length : 0;
      if (end < start || end > lines) throw Error('диапазон строк вне файла');
    } else if (!/\.md$/i.test(path) || !parseDocument(body).anchors.has(anchor)) {
      throw Error('якорь не найден в файле');
    }
  }
  return { sha, path, anchor };
}

export function confirmedDeletion(root, sha, ref, base) {
  confirmCommit(root, sha, ref);
  return deletion(root, sha, base);
}

/** @param {string} cwd @param {unknown[]} references @param {{ref?: string, project?: string, verifyRemoval?: (row: unknown, ref: string) => unknown}} [options] */
export function inspectContractLinks(
  cwd,
  references,
  { ref = 'HEAD', verifyRemoval, project } = {},
) {
  if (!references.length) return [];
  if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw Error('Проверьте базу Git');
  const expected = project ?? contractProject(cwd);
  return references.map((row) => {
    const target = contractTarget(row.kind, row.url);
    const failure = (reason) => ({ ...row, status: 'unverified', reason });
    if (!target || target.project !== expected)
      return failure('не удалось сопоставить ссылку с проектом Git');
    if (target.iid) {
      if (verifyRemoval) return verifyRemoval(row, ref);
      return { ...failure('слияние требует проверки GitLab API (--gitlab)'), iid: target.iid };
    }
    try {
      return { ...row, status: 'verified', ...inspect(cwd, target, ref) };
    } catch (error) {
      return failure(error.message);
    }
  });
}

export function contractProblem(row) {
  return 'Раздел 23 — ' + row.ids + ' — не проверено: ' + row.url + ' — ' + row.reason;
}

// Привязываем удаление к истории принятой цели, включая fast-forward из нескольких коммитов.
export function verifyDeliveryContracts(root, rows, ref, deletions) {
  for (const row of rows) {
    if (row.status === 'verified') continue;
    if (!row.iid) throw Error('Не подтверждена редакция контракта.');
    const mr = deletions.find((item) => item.iid === row.iid);
    confirmCommit(root, mr.mergedSha, ref);
    deletion(root, mr.mergedSha, mr.merge || mr.squash ? undefined : mr.baseSha);
  }
}
