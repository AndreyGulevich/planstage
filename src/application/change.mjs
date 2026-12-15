import { guardSetup } from "./installation.js";
import { assertFormat } from '../core/diagnostics.js';
import { mkdirSync } from 'node:fs';
import { posix } from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { compareSnapshot, readChanges, git } from '../git/snapshot.mjs';
import { measureChanges } from '../git/size.mjs';
import { firstApproval, inventory, documentPaths } from '../validation/snapshot.mjs';
import { validateDocuments, mrTitles } from '../validation/documents.mjs';
import { inspectContractLinks, contractProblem } from '../validation/contracts.mjs';
import { closedSeries } from './complete.js';
import { inspectPlan, inspectWithSeries } from '../validation/plan.mjs';
import { passport } from '../markdown/parser.mjs';
import { rows } from '../markdown/sections.mjs';
import { safe, stat } from '../config/roots.mjs';
import { locked, replace } from '../storage/transactions.mjs';
import { dirname } from 'node:path';
import { amount, sources, table } from '../markdown/entities.mjs';
import { diagnostic } from './validate.mjs';
import { card, impact } from './views.mjs';
import { rebuild } from '../markdown/derived.mjs';
import { comparePlans, diffDescription, inlineReferences } from './diff.mjs';

function project(root) {
  const url = git(root, ['config', '--get', 'remote.origin.url'])
    .toString()
    .trim()
    .replace(/\.git$/, '')
    .replace(/^(?:ssh:\/\/)?git@([^/:]+)[:/]/, 'https://$1/');
  if (!/^https?:\/\/[\w.-]+(?::\d+)?\/[\w./-]+$/.test(url))
    throw Error('Проверьте адрес origin без учётных данных');
  return url;
}
function links(text, transform, { fragments = false } = {}) {
  const patches = [];
  function visit(node) {
    if (
      ['link', 'image', 'definition'].includes(node.type) &&
      node.url &&
      !/^[a-z][\w+.-]*:/i.test(node.url) &&
      (fragments || !node.url.startsWith('#'))
    ) {
      const start = node.position.start.offset,
        end = node.position.end.offset;
      const raw = text.slice(start, end),
        offset = raw.indexOf(
          node.url,
          node.type === 'definition' ? raw.indexOf(':') + 1 : raw.lastIndexOf('](') + 2,
        );
      if (offset < 0) throw Error('Уточните ссылку ' + node.url);
      const updated = transform(node.url, node.type === 'image');
      patches.push([start + offset, node.url.length, updated]);
    }
    node.children?.forEach(visit);
  }
  visit(fromMarkdown(text));
  for (const [at, len, value] of patches.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, at) + value + text.slice(at + len);
  return text;
}
function contractChanges(text, parts, selected) {
  const records = sources(text);
  const nonFunctional = new Map(rows(parts[9]).map(([id, , criterion]) => [id, criterion]));
  const requirements = new Map();
  for (const [, scenario, id, , , check] of selected) {
    if (!requirements.has(id)) {
      // В планах, заполненных вручную, FR хранится в теле карточки, NFR — в таблице.
      const criterion =
        records.get(id)?.criterion ??
        nonFunctional.get(id) ??
        card(parts[8], id).split('\n').slice(1).join('\n').trim();
      requirements.set(id, { criterion, scenarios: new Set(), checks: new Set() });
    }
    const requirement = requirements.get(id);
    requirement.scenarios.add(scenario);
    requirement.checks.add(check);
  }
  return (
    '### Изменения контракта\n\n' +
    table(
      'Требование|Критерий|Сценарии|Проверки',
      [...requirements].map(([id, { criterion, scenarios, checks }]) => [
        id,
        criterion,
        [...scenarios].join(', '),
        [...checks].join(', '),
      ]),
    )
  );
}
function describe(plan, info, old, canonical, stage, repo, measurement, storage, base) {
  const expanded = inlineReferences(plan.text);
  if (expanded !== plan.text)
    info = inspectPlan(
      { plan: expanded, mode: stage ? 'stage' : 'review', stageId: stage },
      storage,
    );
  const { parts, steps, planning, totals } = info;
  const target = steps.get(stage),
    sha = planning.match(/\b[a-f0-9]{40}\b/)?.[0],
    mr = planning.match(/!\d+/)?.[0];
  const transition = old && old.state !== info.status;
  const operation = !old ? 'создание' : transition ? 'lifecycle' :
    !stage && firstApproval(storage,old,base) ? 'первое согласование' : 'корректировка';
  const fields = passport(info.sdk ? parts[0] || info.sections[0].body : parts[1]);
  const url = (id) => '[' + id + '](' + repo + '/-/merge_requests/' + id?.slice(1) + ')';
  const rel = (path) => posix.relative(posix.dirname(canonical), path);
  const planLink = stage ? repo + '/-/blob/' + sha + '/' + old?.path : rel(plan.path);
  const rebase = (text) =>
    links(
      text,
      (link, image) => {
        if (link.startsWith('#')) return planLink + link;
        const file = posix.join(posix.dirname(plan.path), link);
        if (image && (stage || transition) && file.includes('/mockups/'))
          return repo + '/-/raw/' + sha + '/' + file;
        return rel(file);
      },
      { fragments: true },
    );
  const stepCard = stage ? card(parts[18], stage) : '';
  const detail = stepCard.split(/^#### 18\.\d+\..*$/m);
  const about = [
    '- Тип MR — ' + (stage ? 'реализация' : 'план'),
    '- Название — ' + (target?.title ?? plan.text.match(/^# (.+)/m)?.[1] ?? ''),
    '- Задача — ' + rebase(fields.get('Связано') ?? ''),
    '- ID плана — ' + info.planId,
    stage ? '- ID шага — ' + stage : '- Операция — ' + operation,
    '- Редакция плана — [план](' + planLink + ')',
    '- MR плана — ' + (!old || operation === 'первое согласование' ? 'Ожидается после открытия' : url(mr) + ', SHA ' + (sha ?? '')),
    '- Файл описания — ' + canonical,
  ];
  if (transition) {
    const direction = old.state + ' → ' + info.status;
    const line = parts[23].split('\n').find((s) => s.includes(direction)) ?? '';
    about.push(
      '- Переход — ' + line.slice(line.indexOf(direction)),
      '- Подтверждения — ' +
        rebase(
          parts[23]
            .split('\n')
            .filter((s) => s.includes(']('))
            .join(' '),
        ),
    );
  }
  if (stage) {
    about.push(
      '- Зависимости — ' +
        (target.deps
          .map((id) => id + ' ' + url(steps.get(id)?.mr?.match(/!\d+/)?.[0]))
          .join(', ') || 'Нет'),
      '- Оценка — ' +
        amount(target) +
        '. Факт — ' +
        amount(measurement) +
        '. Предел — 400. Приёмка — ' +
        target.checks.join(', '),
    );
  }
  const selected = rows(parts[19]).filter(
    (r) => r[0].startsWith('IM-') && (!stage || r[4] === stage),
  );
  const unique = (i) => [...new Set(selected.map((r) => r[i]))];
  const scenarios = unique(1)
    .map(
      (id, i) =>
        i +
        1 +
        '. ' +
        card(parts[6], id)
          .replace(/^.*? — /, '')
          .replace(/^Связи — .*$/gm, '')
          .trim()
          .replace(/\n+/g, ' '),
    )
    .join('\n');
  const screens = unique(3)
    .map((id) => card(parts[7], id))
    .join('\n');
  const internal = /Интерфейс на этом шаге не измен[её]н/i.test(stepCard);
  const images = (
    (stage ? screens + '\n' + stepCard : parts[7]).match(/!\[[^\]\n]+\]\([^)]+\)/g) ?? []
  ).filter((s) => !internal || s.includes('/mockups/'));
  const ui = info.hasUI
    ? [
        ...new Set(images),
        internal
          ? 'Интерфейс на этом шаге не изменён.'
          : /новый экран|ранее .*не было/i.test(screens)
            ? 'Новый экран, ранее его не было.'
            : '',
      ].join('\n\n')
    : parts[7];
  const scope = impact(info, stage);
  const mapping = table(
    'Зачем|Кто|Изменение поведения|Что реализуем',
    scope.mapping.map((m) => [m.why, m.who, m.behavior, m.result]),
  );
  const roadmap = stage
    ? stage + ' — ' + target.title + '. ' + target.status + '. ' + (detail[2] ?? '')
    : table(
        'ID|Результат|Зависимости|+|−|Всего|CHECK|Статус',
        [...steps.values()]
          .filter((s) => s.status !== 'Retired')
          .map((s) => [
            s.id,
            s.title,
            s.deps.join(', ') || 'Нет',
            s.added,
            s.deleted,
            s.total,
            s.checks?.join(', ') || 'Группа',
            s.status,
          ]),
      );
  const acceptance = stage
    ? detail[6]
    : table(
        'CHECK|Критерий|Статус',
        rows(parts[15])
          .filter((r) => r[0].startsWith('CHECK-'))
          .map((r) => [r[0], r[1], r.at(-1)]),
      ) +
      '\n\n' +
      parts[15]
        .split('\n')
        .filter((s) => /^- \[.\] CHECK/.test(s))
        .map((s) => s.slice(6))
        .join('\n') +
      (transition ? '\n\n' + parts[23] + '\n' + parts[24] : '');
  const files = stage
    ? measurement.files
        .map((f) => '- ' + f.path + ' — ' + (f.excluded ? f.reason : amount(f)))
        .join('\n')
    : '';
  const extra = stepCard
    .split('\n')
    .filter((s) => /^- (Сборка|E2E|Самопроверка|Ограничения|Проверенная редакция) — /.test(s))
    .join('\n');
  const size =
    (stage
      ? 'Факт ' +
        amount(measurement) +
        '. Остаток ' +
        measurement.remaining +
        '.\n\n' +
        files +
        '\n\n' +
        extra
      : 'Оценка без групп ' + amount(totals) + '. Предел 400 на MR реализации.') +
    '\n\n- [x] Локально сверены структура, связи и размер. GitLab, одобрение и CI не проверены.';
  const sections = [
    about.join('\n'),
    ...[
      parts[3] + (stage ? '\nВклад ' + stage + ' — ' + target.title : ''),
      scenarios,
      ui,
      'Риски и ожидаемый эффект\n\n' + scope.impact,
      mapping,
      (stage ? [detail[3], detail[4]].join('\n') : parts[11] + '\n' + parts[12]) +
        '\n\n' +
        contractChanges(expanded, parts, selected) +
        (old && !stage && !transition
          ? '\n\n### Изменения плана\n\n' + diffDescription(comparePlans(old, plan))
          : ''),
      roadmap,
      acceptance,
      size,
    ].map((s) => rebase(s.trim())),
  ];
  return mrTitles.map((name, i) => '## ' + name + '\n\n' + sections[i].trim()).join('\n\n') + '\n';
}
function checked(snapshot, key, options, storage, config, stored) {
  const { root } = storage;
  const rules = documentPaths(storage);
  const { stage, ref } = options,
    changes = readChanges(snapshot, config);
  const plans = [...inventory(changes.after, rules).values()];
  const hits = plans.filter((p) => p.id === key || p.slug === key);
  if (hits.length !== 1) throw Error('Проверьте ID плана: ' + hits.map((p) => p.path).join(', '));
  const plan = hits[0],
    old = [...inventory(changes.before, rules).values()].find((p) => p.id === plan.id);
  storage = storage.forDocument?.(plan.text) ?? storage;
  assertFormat(plan.text, storage.format);
  if (stage && storage.metadata(plan.text).strategy.delivery === "commit")
    throw Error("Для этапа с поставкой коммитом MR не создаётся");
  const canonical = plan.owner.assets + '/' + plan.slug + '/mr/' + (stage ?? 'plan') + '.md';
  const info = inspectWithSeries(
    {
      plan: plan.text,
      mode: stage ? 'stage' : plan.state === 'completed' ? 'final' : 'review',
      stageId: stage,
    },
    storage,
    plan.state === "completed" ? closedSeries(storage,plan.id,plan.text,changes.after) : undefined,
  );
  const contracts = inspectContractLinks(root, info.contracts, {
    verifyRemoval: options.verifyRemoval,
    ref: snapshot.base,
  });
  const errors = [
    ...info.errors,
    ...contracts
      .filter((row) => row.status !== 'verified' && (!row.iid || stored || options.gitlab))
      .map(contractProblem),
  ];
  const pending = contracts
    .filter((row) => row.iid && row.status !== 'verified')
    .map(contractProblem);

  if (stage && info.steps.get(stage)?.status === 'Blocked')
    errors.push('Раздел 17 — заблокирован ' + stage);
  if (/<!-- (?:source|plan):/.test(plan.text)) {
    try {
      if (rebuild(plan.text, false, storage) !== plan.text)
        errors.push('Пересоберите производные данные');
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (errors.length) return { errors: errors.map(diagnostic) };
  const repo = ref || old ? project(root) : '';
  const measurement = stage ? measureChanges(snapshot, storage.size) : undefined;
  let description =
    stored || ref
      ? changes.after.get(canonical)
      : describe(plan, info, old, canonical, stage, repo, measurement, storage, snapshot.base);
  if (!description)
    return { errors: [diagnostic('Нет изменённого описания в снимке ' + canonical)] };
  const report = validateDocuments(
    {
      plan: plan.text,
      description,
      basePlan: old?.text,
      measurement,
      changes,
      project: repo,
      preview: !ref && !stored,
    },
    storage,
  );
  if (report.stepId !== (stage ?? null)) errors.push('Описание другого этапа');
  errors.push(...report.errors);
  const files = new Map(
    git(snapshot.cwd, ['ls-tree', '-rz', snapshot.head])
      .toString()
      .split('\0')
      .map((row) => [row.slice(row.indexOf('\t') + 1), row.split(' ')[0]]),
  );
  description = links(description, (link, image) => {
    const path = posix.join(posix.dirname(canonical), decodeURIComponent(link.split(/[?#]/)[0]));
    if (!/^100(?:644|755)$/.test(files.get(path))) errors.push('Добавьте локальную цель ' + path);
    return ref
      ? repo +
          '/-/' +
          (image ? 'raw' : 'blob') +
          '/' +
          ref +
          '/' +
          path.split('/').map(encodeURIComponent).join('/') +
          (link.match(/[?#].*$/)?.[0] ?? '')
      : link;
  });
  if (errors.length) return { errors: errors.map(diagnostic) };
  if (stored) return { errors: [], canonical, measurement, gitlab: 'unknown' };
  if (pending.length && !ref) description += '\n' + pending.join('\n') + '\n';
  if (ref)
    description =
      'Проверяемое описание — [файл по SHA](' +
      repo +
      '/-/blob/' +
      ref +
      '/' +
      canonical +
      ')\n\n' +
      description;
  return {
    description,
    canonical,
    measurement,
    warnings: [
      ...pending,
      ...(measurement?.status === 'warn' ? ['Осталось ' + measurement.remaining + ' до 400'] : []),
    ],
    gitlab: 'unknown',
  };
}
export function mr(storage, config, key, options = {}, stored = false) {
  const { root } = storage;
  const { ref, out, type, stage, base } = options;
  if (
    (type === 'plan') === Boolean(stage) ||
    (type && type !== 'plan') ||
    (stage && !/^ST-\d+(?:\.\d+)?$/.test(stage)) ||
    (ref !== undefined && (typeof ref !== 'string' || !/^[a-f0-9]{40}$/.test(ref)))
  )
    throw Error('Укажите --type plan или --stage ST-ID. Для --ref нужен полный SHA.');
  if (stored && out !== undefined) throw Error('Проверка не записывает описание');
  const dryRun = options.dryRun || options['dry-run'];
  const path = out === undefined ? undefined : safe(root, out);
  if (path && !dryRun && stat(path)) throw Error('Файл изменился, перечитайте ' + out);
  const result = compareSnapshot(
    root,
    { base: base ?? (ref ? ref + '^' : storage.base), head: ref },
    (snapshot) => checked(snapshot, key, options, storage, config, stored),
  );
  if (path && result.description) {
    if (!dryRun)
      locked(root, (_, guard) => {
        guardSetup(root);
        mkdirSync(dirname(path), { recursive: true });
        replace(root, out, null, result.description, guard);
      });
    return { path: out, warnings: result.warnings };
  }
  return result;
}
