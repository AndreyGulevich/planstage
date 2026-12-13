import { fromMarkdown } from 'mdast-util-from-markdown';
import { isDeepStrictEqual } from 'node:util';
import { git, requireRoot, resolveCommit } from '../git/snapshot.mjs';
import { roots } from '../config/roots.mjs';
import { readPlan } from '../markdown/directory.js';
import { marker } from '../markdown/render.js';
import { baseline } from '../storage/source.mjs';
import { markdown, passport } from '../markdown/parser.mjs';
import { comparisonCards } from '../markdown/entities.mjs';
import { rows } from '../markdown/sections.mjs';
import { ids } from '../validation/plan.mjs';

const sections = { 6: 'US', 8: 'FR', 9: 'NFR', 15: 'CHECK', 17: 'ST', 18: 'ST' };
const ordered = (values) =>
  [...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

export function snapshotPlans(root, ref, config = {}, baselineHeader) {
  requireRoot(root);
  const sha = resolveCommit(root, ref);
  let source;
  const check = baselineHeader?.(source = baseline(root,sha));
  const folders = [...(check?.owners ?? roots(root, config).owners).values()].map(({ dir }) => dir + '/');
  const tree = git(root, [
    'ls-tree',
    '-rz',
    sha,
    '--',
    ...folders.map((dir) => ':(literal)' + dir),
  ]);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const plans = [];
  for (const entry of decoder.decode(tree).split('\0')) {
    if (!entry) continue;
    const split = entry.indexOf('\t');
    const path = entry.slice(split + 1);
    const dir = folders.find(
      (folder) => path.startsWith(folder) && path.slice(folder.length).split('/').length === 2,
    );
    if (!dir) continue;
    const match =
      /^(active|verifying|completed|cancelled)\/(?!README\.md$|_)(?:\d{4}-\d\d-\d\d-)?([^/]+)\.md$/.exec(
        path.slice(dir.length),
      );
    if (!match) continue;
    const [mode, , blob] = entry.slice(0, split).split(' ');
    if (mode !== '100644') throw Error('Недопустимый тип Markdown — ' + path);
    let text = decoder.decode(git(root, ['cat-file', 'blob', blob]));
    if (text.startsWith(marker)) text = readPlan(source ??= baseline(root, sha), path, text);
    if (!text.includes('Вид плана') && !text.includes('Plan type')) continue;
    const parts = markdown(text.replace(/^\uFEFF/, ''));
    const fields = passport(
      parts[0].body + '\n' + (parts.find((p) => p.title.startsWith('1. '))?.body ?? ''),
    );
    if (fields.get('Вид плана') !== 'feature') continue;
    check?.(text);
    const state = (fields.get('Статус') ?? fields.get('Состояние работы') ?? match[1])
      .split(/\s+/)[0]
      .replace(/[.,;:]+$/, '');
    plans.push({ id: fields.get('ID'), slug: match[2], status: match[1], path, text, state });
  }
  return { sha, plans };
}

// Разрешаем ссылки до выделения карточек и разделов: определение может быть в другом разделе.
export function inlineReferences(text) {
  const tree = fromMarkdown(text);
  const definitions = new Map();
  function collect(node) {
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
    node.children?.forEach(collect);
  }
  collect(tree);
  const patches = [];
  function visit(node) {
    if (['linkReference', 'imageReference'].includes(node.type)) {
      const url = definitions.get(node.identifier);
      if (url === undefined) throw Error('Не найдена цель ' + node.identifier);
      const start = node.position.start.offset,
        end = node.position.end.offset;
      const raw = text.slice(start, end);
      const suffix = node.referenceType === 'shortcut' ? raw.length : raw.lastIndexOf('[');
      patches.push([start + suffix, end, '(' + url + ')']);
    }
    node.children?.forEach(visit);
  }
  visit(tree);
  for (const [from, to, body] of patches.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, from) + body + text.slice(to);
  return text;
}

// У ручных планов нет маркеров. Собираем карточки по границам Markdown,
// включая примеры кода, и используем строку реестра, если карточки нет.
function manual(text) {
  const records = new Map(),
    registry = new Map(),
    matrix = [];
  let section, id, depth, field;
  for (const node of fromMarkdown(text).children) {
    const raw = text.slice(node.position.start.offset, node.position.end.offset);
    if (node.type === 'heading' && node.depth === 2) {
      section = Number(raw.match(/^## (\d+)\./)?.[1]);
      id = undefined;
      continue;
    }
    const kind = sections[section];
    if (section === 19 && node.type === 'paragraph') {
      matrix.push(...rows(raw).filter(([cell]) => /^IM-\d+$/.test(cell)));
    }
    if (!kind || node.type === 'html' || node.type === 'definition') continue;
    if (node.type === 'heading') {
      if (node.depth <= depth) id = undefined;
      const match = raw.match(
        /^#{3,5} (?:\d+(?:\.\d+)*\.\s+)?((?:US|N?FR|ST|CHECK)-\d+(?:\.\d+)?)\b(.*)/,
      );
      if (match && match[1].startsWith(kind + '-')) {
        id = match[1];
        depth = node.depth;
        field = 'Карточка';
        records.set(id, { Название: match[2].replace(/^\s*[—:-]\s*/, '').trim() });
      } else if (id) field = raw.replace(/^#+ (?:\d+(?:\.\d+)*\. )?/, '');
      continue;
    }
    if (section === 15 && node.type === 'list') {
      const match = raw.match(/^- \[[ xX]\] (CHECK-\d+):/);
      if (match && match[1] !== id) {
        id = match[1];
        depth = 4;
        field = 'Карточка';
        records.set(id, {});
      }
    }
    if (id) {
      const record = records.get(id);
      record[field] = [record[field], raw.trim()].filter(Boolean).join('\n');
    } else if (node.type === 'paragraph') {
      for (const [key, ...cells] of rows(raw)) {
        if (key.startsWith(kind + '-') && !registry.has(key)) registry.set(key, { Строка: cells });
      }
    }
  }
  for (const [key, value] of registry) if (!records.has(key)) records.set(key, value);
  return { records, matrix };
}

function projection(plan) {
  const text = inlineReferences(plan.text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n'));
  const { markers, named } = comparisonCards(text);
  let unmarked = text;
  for (const b of [...markers.values()].reverse())
    unmarked = unmarked.slice(0, b.from) + '\n\n' + unmarked.slice(b.to);
  const { records, matrix } = manual(unmarked);
  for (const [id, source] of named) {
    if (!Object.values(sections).includes(id.split('-')[0])) continue;
    const value = { ...source };
    for (const field of ['links', 'dependencies', 'replacedBy'])
      if (value[field]) value[field] = ordered(value[field]);
    if (value.chains) value.chains = [...value.chains].sort();
    records.set(id, value);
  }
  const relations = [],
    composition = [],
    links = [];
  for (const [id, value] of records) {
    const namedCard = named.has(id);
    const connect = (role, nodes) => {
      for (const node of ordered(nodes).filter((node) => node !== id)) {
        links.push([id, role, node].join(' '));
        relations.push([id, node]);
      }
    };
    if (namedCard) {
      for (const key of ['links', 'dependencies', 'replacedBy', 'parent', 'check']) {
        connect(key, ids(JSON.stringify(value[key])));
      }
    } else {
      connect('связь', ids(JSON.stringify(value)));
    }
    if (!id.startsWith('ST-')) continue;
    const passport = value['Паспорт этапа'] ?? '';
    const parent = value.parent ?? passport.match(/Родитель — (ST-[\d.]+)/)?.[1] ?? '';
    const role =
      value.status ??
      passport.match(/, (Retired|Group)\. MR/)?.[1] ??
      (value.Строка ? 'Group' : '');
    composition.push([id, parent, ['Group', 'Retired'].includes(role) ? role : 'stage'].join(' '));
    let chains = value.chains ?? rows(passport).filter(([key]) => /^IM-\d+$/.test(key));
    if (!namedCard && !chains.length) {
      chains = matrix
        .filter((row) => row[4] === id)
        .map(([im, us, fr, ui, , check]) => [im, us, fr, ui, check]);
      if (chains.length) value['Связи этапа'] = [...chains].sort();
    }
    for (const chain of chains) {
      relations.push([id, ...chain]);
      links.push([id, 'цепочка', ...chain].join(' '));
    }
  }
  return { records, relations, composition: ordered(composition), links: ordered(links) };
}

function affected(id, projections) {
  const related = [id];
  for (const { relations } of projections) {
    for (const row of relations) {
      if (row.includes(id)) related.push(...row);
    }
  }
  return {
    stages: ordered(related.filter((v) => v.startsWith('ST-'))),
    checks: ordered(related.filter((v) => v.startsWith('CHECK-'))),
  };
}

export function comparePlans(old, next) {
  const before = projection(old),
    after = projection(next),
    changes = [];
  for (const id of ordered([...before.records.keys(), ...after.records.keys()])) {
    const a = before.records.get(id),
      b = after.records.get(id);
    const fields = ordered([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])
      .filter((name) => !isDeepStrictEqual(a?.[name], b?.[name]))
      .map((field) => ({ field, before: a?.[field] ?? null, after: b?.[field] ?? null }));
    if (fields.length || !a || !b)
      changes.push({
        id,
        operation: !a ? 'added' : !b ? 'removed' : 'changed',
        fields,
        ...affected(id, [before, after]),
      });
  }
  return {
    changes,
    stageCompositionChanged: !isDeepStrictEqual(before.composition, after.composition),
    linksChanged: !isDeepStrictEqual(before.links, after.links),
    stages: ordered(changes.flatMap((c) => c.stages)),
    checks: ordered(changes.flatMap((c) => c.checks)),
  };
}

function literal(value) {
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll('\n', ' ');
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length)) + 1);
  return fence + ' ' + text + ' ' + fence;
}

export function diffDescription({ changes, stageCompositionChanged, linksChanged }) {
  const overview =
    'Состав этапов ' +
    (stageCompositionChanged ? 'изменился' : 'сохранён') +
    '. Связи ' +
    (linksChanged ? 'изменились' : 'сохранены') +
    '.';
  if (!changes.length)
    return overview + ' Изменений в требованиях, сценариях, проверках и этапах нет.';
  const words = { added: 'добавлено', removed: 'удалено', changed: 'изменено' };
  return (
    overview +
    '\n\n' +
    changes
      .map(({ id, operation, fields, stages, checks }) => {
        const lines = [
          '- **' +
            id +
            '** — ' +
            words[operation] +
            '. Этапы — ' +
            (stages.join(', ') || 'нет') +
            '. Проверки — ' +
            (checks.join(', ') || 'нет') +
            '.',
        ];
        for (const { field, before, after } of fields) {
          const a = typeof before === 'string' ? before.split('\n') : [],
            b = typeof after === 'string' ? after.split('\n') : [];
          let start = 0,
            end = 0;
          while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
          while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end))
            end++;
          const part = (v, lines) =>
            literal(lines.length ? lines.slice(start, lines.length - end).join('\n') : v);
          lines.push(
            '  - ' +
              field +
              ' — ' +
              [before !== null && part(before, a), after !== null && part(after, b)]
                .filter(Boolean)
                .join(' → '),
          );
        }
        return lines.join('\n');
      })
      .join('\n')
  );
}

export function planDiff(root, key, { from, to }, config, baselineHeader) {
  if (!from || !to) throw Error('Нужны --from и --to');
  const a = snapshotPlans(root, from, config, baselineHeader),
    b = snapshotPlans(root, to, config, baselineHeader);
  const matches = ordered(
    [...a.plans, ...b.plans].filter((p) => p.id === key || p.slug === key).map((p) => p.id),
  );
  if (matches.length !== 1) throw Error('Укажите однозначный ID или slug плана — ' + key);
  const [id] = matches;
  const resolve = ({ plans, sha }) => {
    const candidates = plans.filter((p) => p.id === id);
    if (candidates.length !== 1) throw Error('Нужен один план ' + id + ' в ' + sha);
    return candidates[0];
  };
  const old = resolve(a),
    next = resolve(b),
    result = comparePlans(old, next);
  return {
    id,
    from: { ref: a.sha, path: old.path },
    to: { ref: b.sha, path: next.path },
    ...result,
    description: diffDescription(result),
  };
}
