import { historicalPlan } from '../markdown/directory.js';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { requireRoot, git, resolveBranch, resolveCommit } from '../git/snapshot.mjs';
import { measureChanges } from '../git/size.mjs';
import { sources, passed, revision } from '../markdown/entities.mjs';
import { markdown, parseDocument } from '../markdown/parser.mjs';
import { inspectPlan, same } from '../validation/plan.mjs';
import { agreement } from '../validation/snapshot.mjs';
import { read } from '../storage/transactions.mjs';

function requireFact(valid, message) {
  if (!valid) throw Error(message);
}
function linked(plan, url) {
  requireFact(url && !/[:#?\\]/.test(url) && !posix.isAbsolute(url), 'Нужна локальная ссылка');
  return posix.join(posix.dirname(plan.path), decodeURIComponent(url));
}

export function reachable(root, branch, sha) {
  requireRoot(root, true);
  const run = (...args) => git(root, args).toString('utf8').trim();
  run('check-ref-format', branch);
  const target = resolveBranch(root, branch);
  requireFact(
    typeof sha === 'string' &&
      /^[a-f0-9]+$/.test(sha) &&
      sha.length === target.length &&
      // resolveBranch уже проверил тип и полный SHA вершины в этом чтении.
      (sha === target || resolveCommit(root, sha) === sha),
    'Нужен полный SHA коммита',
  );
  requireFact(run('merge-base', sha, target) === sha, 'Коммит не входит в целевую ветку');
  const parents = run('rev-list', '--parents', '-n', '1', sha).split(' ');
  requireFact(parents.length === 2, 'Нужен обычный коммит с одним родителем');
  return { target, parents };
}

// Приёмка A связывает один самостоятельный этап с одним обычным коммитом.
function delivery(storage, plan, info, stage, sha) {
  const { root, local } = storage;
  const { parents } = reachable(root, local.target, sha);
  const step = info.steps.get(stage);
  const cards = sources(plan.text);
  const card = cards.get(stage);
  requireFact(
    plan.feature &&
      info.planId === plan.id &&
      info.slug === plan.slug &&
      info.steps.size === 1 &&
      step?.checks?.length &&
      card?.files?.length &&
      ['Pending', 'In progress', 'Review', 'Committed'].includes(step.status),
    'Проверьте план и самостоятельный этап',
  );
  const original = plan.path.replace('/completed/', '/active/');
  const previous = markdown(
    historicalPlan(root, original, parents[1], git(root, ['cat-file', 'blob', parents[1] + ':' + original]).toString('utf8')),
  );
  requireFact(
    isDeepStrictEqual(agreement(previous, true), agreement(info.sections, true)),
    'Содержание плана отличается от проверяемой редакции',
  );
  const size = measureChanges({ cwd: root, base: parents[1], head: sha }, local.size);
  requireFact(
    size.status !== 'fail' &&
      same(
        size.files.flatMap((f) => (f.previousPath ? [f.previousPath, f.path] : [f.path])),
        card.files.map((f) => f.path),
      ),
    'Проверьте размер и состав файлов коммита',
  );
  if (step.status === 'Committed') {
    requireFact(
      card.merge === 'Коммит ' + sha &&
        card.mr === 'не требуется' &&
        step.fact?.[0] === size.added &&
        step.fact[1] === size.deleted,
      'Сверьте коммит и фактический размер',
    );
  }
  const protocols = new Set();
  for (const id of step.checks) {
    const c = cards.get(id);
    const urls = parseDocument(c?.evidence ?? '').urls;
    requireFact(
      passed(c?.status ?? '') && urls.length === 1,
      'Нужен пройденный ' + id + ' с протоколом',
    );
    const file = linked(plan, urls[0]);
    protocols.add(file);
    const report = JSON.parse(read(root, file));
    requireFact(
      report?.plan === plan.id &&
        report.stage === stage &&
        report.sha === sha &&
        report.checks?.[id] === 'passed',
      'Проверьте протокол ' + id + ' и SHA',
    );
  }
  return { size, protocols };
}

export async function localReadiness(storage, plan, { stage, sha }) {
  const result = { plan: plan.id, stage, revision: plan.revision, sources: [], reasons: [] };
  try {
    const info = inspectPlan({ plan: plan.text, mode: 'review' }, storage);
    requireFact(
      plan.status === 'active' && !info.errors.length,
      info.errors[0] ?? 'Нужен активный план',
    );
    const { size } = delivery(storage, plan, info, stage, sha);
    return { ...result, readiness: 'READY', sha, size, sources: [storage.local.target] };
  } catch (error) {
    return { ...result, readiness: 'BLOCKED', reasons: [error.message] };
  }
}

// Сравниваем текст без запуска пользовательских фильтров checkout.
function contractText(bytes) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes)
    .replaceAll('\r\n', '\n');
}

export function localFinal(storage, plan, info, mode) {
  if (mode !== 'final' && info.status !== 'completed') return [];
  try {
    requireFact(
      ['active', 'completed'].includes(info.status) && plan.path.includes('/' + info.status + '/'),
      'Сверьте каталог и статус плана',
    );
    const [stage, step] = info.steps.entries().next().value ?? [];
    const card = sources(plan.text).get(stage);
    const sha = card?.merge?.match(/^Коммит ([a-f0-9]+)$/)?.[1];
    requireFact(step?.status === 'Committed' && sha, 'Нет подтверждённого этапа');
    const { size, protocols } = delivery(storage, plan, info, stage, sha);
    const acceptance = info.parts[23].replace(/^- (?:Контракт|Удаление) .*$/gm, '');
    for (const url of parseDocument(acceptance).urls) {
      if (url && !/[:#?\\]/.test(url) && !posix.isAbsolute(url))
        protocols.delete(linked(plan, url));
    }
    requireFact(!protocols.size, 'Раздел 23 — укажите проверенный протокол каждого CHECK');
    requireFact(info.contracts.length > 0, 'Нужен контракт поставки');
    return info.contracts.map((row) => {
      const file = linked(plan, row.url);
      const text = read(storage.root, file);
      requireFact(
        text &&
          size.files.some((item) => item.path === file) &&
          contractText(git(storage.root, ['cat-file', 'blob', sha + ':' + file])) ===
            text.replaceAll('\r\n', '\n'),
        'Проверьте редакцию контракта ' + file,
      );
      return { ...row, sha, status: 'verified' };
    });
  } catch (error) {
    info.errors.push(error.message);
    return [];
  }
}

// Снимок agent evidence для чистого HEAD. Несохранённые изменения не являются коммитом.
// В ходе восстановления допускаются только уже сверенные пути операции.
export function cleanInput(root, operation = new Set()) {
  requireRoot(root, true);
  const run = (...args) => git(root, args, {}, { strict: true });
  const head = resolveCommit(root, 'HEAD');
  const index = revision(run('ls-files', '--stage', '-z'));
  if (
    run('ls-files', '-v', '-z')
      .toString()
      .split('\0')
      .some((file) => /^[a-zS] /.test(file)) ||
    run('status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none')
      .toString().split('\0').some(row => row &&
        (!/^(?: [MD]|\?\?) /.test(row) || !operation.has(row.slice(3)))) ||
    resolveCommit(root, 'HEAD') !== head ||
    revision(run('ls-files', '--stage', '-z')) !== index
  )
    throw Error('Нужен чистый HEAD');
  return {
    head,
    index,
    working: revision(revision('')),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  };
}

// Вершина эпика может сама быть слиянием. Здесь проверяется включение всей истории.
export function inspectEpicGit(root, epic, target) {
  requireRoot(root, true);
  const local = name => resolveBranch(root, 'refs/heads/' + name);
  const head = local(epic);
  const base = local(target);
  requireFact(git(root, ['rev-parse', '--is-shallow-repository']).toString().trim() === 'false',
    'Нужна полная история Git');
  let included = true;
  try {
    git(root, ['merge-base', '--is-ancestor', head, base], {}, { strict: true });
  } catch (error) {
    if (error.status !== 1) throw error;
    included = false;
  }
  requireFact(head === local(epic) && base === local(target), 'Ветки изменились');
  return { head, base, included };
}
