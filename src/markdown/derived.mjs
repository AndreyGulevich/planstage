import { readHeader } from "../core/diagnostics.js";
import { blocks, cost, flag, insert, lines, revision, sources, table } from './entities.mjs';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { markdown } from './parser.mjs';
import { confirmed, ids, inspectPlan, isSdk } from '../validation/plan.mjs';
const links = (v, kind) => ids(v.links?.join(' '), kind).join(', ') || '{{связи}}';
const deps = (v) => v.dependencies.join(', ') || 'Нет';
function generated(records, merged, commit) {
  const column = commit ? 'SHA' : 'MR';
  const of = (kind) =>
    [...records]
      .filter(([id]) => id.startsWith(kind + '-'))
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  const result = new Map();
  function registry(kind, n, header, values) {
    const entries = of(kind);
    if (entries.length)
      result.set(
        n,
        table(
          'ID|' + header,
          entries.map(([id, v]) => [id, v.title, ...values(v)]),
        ),
      );
  }
  registry('US', 6, 'Сценарий|Роль|Приоритет|Этап', (v) => [v.actor, v.priority, links(v, 'ST')]);
  registry('UI', 7, 'Экран|Назначение|Сценарии|Этап', (v) => [
    v.purpose,
    links(v, 'US'),
    links(v, 'ST'),
  ]);
  registry('FR', 8, 'Требование|Приоритет|Сценарий|Приёмочный тест', (v) => [
    v.priority,
    links(v, 'US'),
    links(v, 'CHECK'),
  ]);
  registry('CHECK', 15, 'Название|Требование|Сценарий|Этап|Статус', (v) => [
    links(v, 'N?FR'),
    links(v, 'US'),
    links(v, 'ST'),
    v.status,
  ]);
  const steps = of('ST'),
    active = steps.filter(([, v]) => v.status !== 'Retired'),
    leaves = active.filter(([, v]) => v.status !== 'Group');
  const open = of('CHECK')
    .filter(([id, v]) => flag(id, v).includes('[ ]'))
    .map(([id]) => id);
  if (steps.length || of('CHECK').length)
    result.set(
      2,
      (commit ? 'Подтверждено коммитов ' : 'Подтверждено слияний ') +
        merged +
        ' из ' +
        leaves.length +
        '. Открытые проверки — ' +
        (open.join(', ') || 'нет') +
        '.',
    );
  if (steps.length) {
    const files = [],
      matrix = [],
      graph = [],
      road = [];
    let a = 0,
      d = 0;
    for (const [id, v] of steps) {
      const { added, deleted } = cost(v),
        mr = v.status === 'Group' ? 'Нет' : (v.mr ?? (commit ? 'После коммита' : 'Ожидается после открытия'));
      road.push([id, v.title, deps(v), added, deleted, added + deleted, mr, v.status]);
      if (['Group', 'Retired'].includes(v.status)) continue;
      a += added;
      d += deleted;
      for (const file of v.files) files.push([file.path, 'Изменить', id, file.added, file.deleted]);
      for (const [im, us, fr, ui, check] of v.chains) matrix.push([im, us, fr, ui, id, check, mr]);
      const node = (s) => s.replace(/[-.]/g, '_') + '[' + s + ']';
      graph.push('    ' + node(id));
      for (const dep of v.dependencies)
        if (records.get(dep)?.status !== 'Retired')
          graph.push('    ' + node(dep) + ' --> ' + node(id));
    }
    if (files.length) result.set(12, table('Файл|Действие|Этап|+|−', files));
    const children = active.filter(([, v]) => v.parent).length;
    const form = new Intl.PluralRules('ru').select(leaves.length);
    const unit = form === 'one' ? 'коммит' : form === 'few' ? 'коммита' : 'коммитов';
    const fence = String.fromCharCode(96).repeat(3);
    result.set(
      17,
      [
        active.length -
          children +
          ' этапов, ' +
          children +
          ' подэтапов, ' +
          leaves.length +
          (commit ? ' ' + unit : ' MR') + ' реализации, +' +
          a +
          '/−' +
          d +
          ' = ' +
          (a + d) +
          ' строк.',
        table('ID|Результат|Зависимости|+|−|Всего|' + column + '|Статус', road),
        [fence + 'mermaid', 'flowchart LR', ...graph, fence].join('\n'),
      ].join('\n\n'),
    );
    if (matrix.length)
      result.set(19, table('Impact|Сценарий|Требование|Интерфейс|Этап|Тест|' + column, matrix));
  }
  return result;
}
function build(text, authorEdit, merged, commit) {
  const all = blocks(text);
  const expected = authorEdit ? new Map() : generated(sources(text), merged, commit);
  if (isSdk(text)) {
    const parts = markdown(text);
    const body = (n) => parts.find((p) => p.title.startsWith(n + '. '))?.body ?? '';
    if (!authorEdit || all.has('checks'))
      expected.set('checks', (body(15).match(/^- \[[ xX]\] CHECK-\d+: .+$/gm) ?? []).join('\n'));
    if (/Состояние работы:\*\* \x60?(completed|cancelled)/.test(parts[0].body))
      expected.set('result', body(24).trim());
  }
  const marker = (key, content) =>
    '<!-- plan:' + key + ' ' + revision(content) + ' -->\n' + content + '\n<!-- /plan -->';
  for (const b of [...all.values()].reverse()) {
    if (b.kind !== 'plan') continue;
    if (!/^(?:2|6|7|8|12|15|17|19|checks|result)$/.test(b.key))
      throw Error('Неизвестный вычисляемый блок ' + b.key);
    const key = Number(b.key) || b.key;
    if (authorEdit && !expected.has(key)) continue;
    const content = expected.get(key);
    text =
      text.slice(0, b.from) +
      (content === undefined ? '' : lines(text, marker(key, content))) +
      text.slice(b.to);
    expected.delete(key);
  }
  for (const [key, content] of expected) {
    const block = marker(key, content);
    if (typeof key === 'number') text = insert(text, key, block);
    else {
      const title = key === 'checks' ? 'Критерии приёмки' : 'Итог';
      const part = markdown(text).find((p) => p.title === title);
      if (part?.body.trim()) throw Error('Сверьте ручной раздел SDK ' + title);
      if (part) {
        const at = fromMarkdown(text).children.find(
          (node) =>
            node.type === 'heading' &&
            text.slice(node.position.start.offset, node.position.end.offset) === '## ' + title,
        )?.position.end.offset;
        if (!at) throw Error('Сверьте заголовок SDK ' + title);
        text = text.slice(0, at) + lines(text, '\n\n' + block) + text.slice(at);
      } else text = text.trimEnd() + lines(text, '\n\n## ' + title + '\n\n' + block + '\n');
    }
  }
  return text;
}

// Сначала пересобираем карту, затем считаем по ней подтверждённые слияния.
export function rebuild(text, authorEdit = false, config) {
  const commit = config?.format?.version === 2
    ? readHeader(text, config.format).strategy.delivery === "commit" : !!config?.local;
  const initial = build(text, authorEdit, 0, commit);
  if (authorEdit || !/(?:Merged|Committed)/.test(initial)) return initial;
  const info = inspectPlan({ plan: initial, mode: 'draft' }, config);
  const count = [...info.steps.keys()].filter((id) => confirmed(info, id)).length;
  return count ? build(initial, false, count, commit) : initial;
}
