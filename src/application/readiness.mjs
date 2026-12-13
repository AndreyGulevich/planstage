import { currentPlan, historicalPlan } from '../markdown/directory.js';
import { isDeepStrictEqual as equal } from 'node:util';
import { posix } from 'node:path';
import { git, requireRoot, resolveCommit } from '../git/snapshot.mjs';
import { fieldsOf } from '../validation/documents.mjs';
import { amounts, inspectPlan } from '../validation/plan.mjs';
import { agreement } from '../validation/snapshot.mjs';
import {
  contractProject,
  inspectContractLinks,
  verifyDeliveryContracts,
} from '../validation/contracts.mjs';
import { Blocked, requireEvidence as check } from '../providers/gitlab.mjs';
import { read } from '../storage/transactions.mjs';
import { markdown } from '../markdown/parser.mjs';
import { revision } from '../markdown/entities.mjs';
import { card } from './views.mjs';

export function reference(text, stage, source, project) {
  const iid = Number(text.match(/!(\d+)\b/)?.[1]);
  const sha = text.match(/\b[a-f0-9]{40}\b/)?.[0];
  for (const [, url, num] of text.matchAll(/(https?:\/\/[^\s)]+)\/-\/merge_requests\/(\d+)/g))
    check(url === project && Number(num) === iid, 'Ссылка ведёт на другой MR.');
  if (!iid || !sha) throw Error('Нет номера MR или SHA.');
  return { iid, sha, stage, source };
}
function dependencies(info, step, found = new Set()) {
  for (const id of step.deps) {
    if (found.has(id)) continue;
    const dep = info.steps.get(id);
    check(dep?.status === 'Merged', 'Нет записи о слиянии зависимости ' + id + '.');
    found.add(id);
    dependencies(info, dep, found);
  }
  return found;
}
const text = (root, ...args) => git(root, args, {}, { strict: true }).toString().trimEnd();
function checkout(root, base, path) {
  requireRoot(root, true);
  const head = resolveCommit(root, 'HEAD'),
    baseSha = resolveCommit(root, base);
  check(!text(root, 'ls-files', '-u', '-z'), 'В checkout есть неразрешённые конфликты.');
  return {
    baseSha,
    head,
    project: contractProject(root),
    branch: text(root, 'rev-parse', '--abbrev-ref', 'HEAD'),
    mergeBase: text(root, 'merge-base', '--all', baseSha, head),
    revision: revision(currentPlan(root, path)),
  };
}
function history(root, dir, refs, plan, info, { baseSha, head }) {
  for (const { stage, sha } of refs) {
    const file = dir + 'mr/' + stage + '.md';
    const revisions = text(root, 'log', '--format=%H', baseSha, '--', ':(literal)' + file).split(
      '\n',
    );
    const body = (rev) => git(root, ['cat-file', 'blob', rev + ':' + file]).toString();
    function metadata(rev) {
      const errors = [];
      const header = markdown(body(rev)).find((section) => section.title === 'Паспорт');
      const fields = fieldsOf(header?.body ?? '', errors);
      check(!errors.length && fields.get('ID плана') === plan.id, 'Другой план в описании MR.');
      return fields;
    }
    if (stage === 'plan') {
      const latest = revisions.find((rev) => metadata(rev).get('Операция') !== 'lifecycle');
      check(
        latest === sha && ['создание', 'корректировка'].includes(metadata(sha).get('Операция')),
        'Устаревшая редакция плана.',
      );
    } else {
      const data = metadata(sha);
      const [, fact] = amounts(data.get('Оценка') ?? '');
      check(
        revisions[0] === sha &&
          data.get('ID шага') === stage &&
          body(sha) === body(head) &&
          body(sha) === read(root, file),
        'Подмена описания зависимости.',
      );
      check(
        fact && equal(fact, info.steps.get(stage).fact),
        'Размер зависимости не совпадает с MR.',
      );
    }
  }
}
function mockups(root, dir, plan, info, stage, ref, { baseSha, head, project }) {
  const prefix = dir + 'mockups/';
  const tree = (sha) => text(root, 'ls-tree', '-rz', sha, '--', ':(literal)' + prefix);
  const accepted = tree(ref);
  check(
    tree(baseSha) === accepted && tree(head) === accepted,
    'Макеты изменились после согласования.',
  );
  const files = new Set(
    accepted
      .split('\0')
      .filter((line) => /^100(?:644|755) blob /.test(line))
      .map((line) => line.split('\t')[1]),
  );
  const report = read(root, dir + 'mr/' + stage + '.md') ?? '';
  const raw = project + '/-/raw/' + ref + '/';
  for (const section of markdown(report)) {
    for (const image of section.images)
      if (image.includes('/mockups/'))
        check(
          image.startsWith(raw) && files.has(image.slice(raw.length)),
          'Неверный адрес макета.',
        );
  }
  for (const section of info.sections)
    for (const image of section.images)
      if (image.includes('/mockups/'))
        check(
          files.has(posix.join(posix.dirname(plan.path), image)),
          'Макет отсутствует в слитом плане.',
        );
  check(
    !text(root, 'status', '--porcelain', '--untracked-files=all', '--', ':(literal)' + prefix),
    'Локальные макеты изменены.',
  );
}

export async function readiness(storage, plan, options, provider) {
  const { root } = storage;
  const { stage, base = storage.base ?? 'HEAD' } = options;
  if (!stage || !plan.feature) throw Error('Укажите план функции и --stage ST-ID.');
  const inspect = (body) =>
    inspectPlan({ plan: body, mode: 'draft', checkContracts: true }, storage);
  const info = inspect(plan.text);
  const step = info.steps.get(stage);
  if (!step) throw Error('Неизвестный шаг ' + stage);
  const result = { plan: plan.id, stage, revision: plan.revision, sources: [], reasons: [] };
  try {
    check(
      info.status === 'active' &&
        ['Pending', 'In progress', 'InProgress', 'Review'].includes(step.status),
      'План или шаг вне доступного состояния.',
    );
    check(!info.errors.length && info.slug === plan.slug, 'Нарушена структура плана.');
    const deps = dependencies(info, step);
    const local = checkout(root, base, plan.path);
    const { baseSha, project } = local;
    if (!project || !provider) throw Error();
    check(project === provider.project, 'Другой проект origin.');
    const fullName =
      base === 'HEAD'
        ? ''
        : text(root, 'rev-parse', '--verify', '--symbolic-full-name', '--end-of-options', base);
    const branch = fullName.match(/^refs\/(?:heads\/|remotes\/origin\/)(.+)$/)?.[1];
    const target = options.targetBranch ?? options['target-branch'] ?? branch;
    if (!target) throw Error();
    check(!branch || branch === target, 'Целевая ветка расходится с базой.');
    Object.assign(result, { baseSha, target });
    const name = (template) => template.replaceAll('{slug}', plan.slug);
    const ref = reference(info.planning, 'plan', name(storage.branch), project);
    const refs = [ref];
    for (const id of deps) {
      const header = card(info.parts[18], id).split('#### 18.2.')[0];
      const source = name(storage.stage).replaceAll('{stage}', id);
      const item = reference(header, id, source, project);
      check(
        info.steps.get(id).mr.match(/!(\d+)/)?.[1] === String(item.iid),
        'Разные MR зависимости.',
      );
      refs.push(item);
    }
    const rows = inspectContractLinks(root, info.contracts, { ref: baseSha });
    const capture = () =>
      provider.capture({
        target,
        refs,
        planPath: plan.path,
        removals: rows.map((r) => r.iid).filter(Boolean),
      });
    const first = await capture();
    const { targetSha, sources } = first;
    check(
      baseSha === targetSha && local.mergeBase === targetSha,
      'База шага расходится с целью GitLab.',
    );
    const agreed = agreement(info.sections, true);
    const blob = (sha) => historicalPlan(root, plan.path, sha, git(root, ['cat-file', 'blob', sha + ':' + plan.path]).toString());
    for (const item of refs)
      check(
        text(root, 'merge-base', item.sha, baseSha) === item.sha,
        'Слияние отсутствует в истории.',
      );
    check(first.planText === blob(ref.sha), 'Другая редакция слитого плана.');
    const prior = inspect(blob(baseSha));
    check(
      prior.contracts.every((row) => info.contracts.some((item) => equal(item, row))),
      'Изменена ссылка на принятый контракт.',
    );
    for (const id of deps)
      if (prior.steps.get(id)?.status === 'Merged')
        check(
          card(prior.parts[18], id) === card(info.parts[18], id),
          'Подмена истории зависимости.',
        );
    for (const snapshot of [prior, inspect(first.planText)]) {
      check(
        snapshot.planId === plan.id &&
          !snapshot.errors.length &&
          snapshot.status === 'active' &&
          equal(agreement(snapshot.sections, true), agreed),
        'Согласованная часть плана отличается.',
      );
    }
    check(
      prior.steps.get(stage)?.status === step.status ||
        prior.steps.get(stage)?.status === 'Pending',
      'Шаг недоступен в цели.',
    );
    verifyDeliveryContracts(root, rows, baseSha, first.deletions);
    const dir = storage.owners.get(plan.scope).assets + '/' + plan.slug + '/';
    history(root, dir, refs, plan, info, local);
    const second = await capture();
    if (
      !equal(first, second) ||
      !equal(local, checkout(root, base, plan.path)) ||
      local.revision !== plan.revision
    )
      throw Error();
    mockups(root, dir, plan, info, stage, ref.sha, local);
    return { ...result, readiness: 'READY', targetSha, sources };
  } catch (error) {
    if (error instanceof Blocked)
      return { ...result, readiness: 'BLOCKED', reasons: [error.message] };
    return {
      ...result,
      readiness: 'UNKNOWN',
      reasons: ['Полноту и актуальность сведений GitLab и Git подтвердить не удалось.'],
    };
  }
}
