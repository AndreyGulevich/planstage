import { createHash } from 'node:crypto';
import { rows } from './sections.mjs';
import { fromMarkdown } from 'mdast-util-from-markdown';

// Распознаём явно записанный результат, не выводим успех из наличия ссылки.
export function passed(text = '') {
  return (
    !/(?:не\s*|без\s+)(?:пройден|успеш|подтвержд|выполнен)|провален|fail(?:ed)?\b|неудач/i.test(
      text,
    ) && /пройден|подтвержд[её]н|успеш|выполнен|pass(?:ed)?\b/i.test(text)
  );
}

export const revision = (text) => createHash('sha256').update(text).digest('hex');
export const lines = (text, input) =>
  input.replace(/\r?\n/g, text.includes('\r\n') ? '\r\n' : '\n');

const labels = {
  title: 'Название',
  actor: 'Роль',
  priority: 'Приоритет',
  goal: 'Цель',
  links: 'Связи',
  purpose: 'Назначение',
  states: 'Состояния',
  criterion: 'Критерий',
  status: 'Статус',
  evidence: 'Факт и доказательства',
  conditions: 'Условия',
  actions: 'Действия',
  expected: 'Ожидаемый результат',
  reason: 'Причина',
  replacedBy: 'Замена',
  merge: 'Слияние',
  revision: 'Проверенная редакция',
  limits: 'Ограничения',
  verification: 'Самопроверка',
  ui: 'Изменение интерфейса',
  build: 'Сборка',
  e2e: 'E2E',
};
export const schema = {
  R: [4, 'title probability impact mitigation check', 'Риск|Вероятность|Влияние|Мера|Проверка'],
  IM: [5, 'goal actor behavior result stages', 'Зачем|Кто|Изменение поведения|Что реализуем|Этап'],
  US: [6, 'title actor priority goal preconditions steps', '', 'links'],
  UI: [7, 'title purpose mockup', '', 'links states current implementation'],
  EL: [7, 'parent title states', 'Экран|Элемент|Состояния'],
  FR: [8, 'title priority criterion', '', 'links'],
  NFR: [9, 'category criterion check', 'Категория|Требование|Проверка'],
  ERR: [13, 'title response recovery check', 'Ошибка|Реакция|Восстановление|Проверка'],
  CHECK: [15, 'title criterion status', '', 'links conditions actions expected evidence'],
  ST: [
    18,
    'title',
    '',
    'parent dependencies files status added deleted chains scope solution implementation tests completion mr fact merge reason replacedBy revision limits verification ui build e2e',
  ],
  Q: [21, 'title stage owner decision', 'Вопрос|Этап|Ответственный|Решение'],
};
const arrays = [
  'dependencies',
  'links',
  'replacedBy',
  'stages',
  'steps',
  'files',
  'chains',
  'preconditions',
];
const refs = {
  dependencies: 'ST',
  replacedBy: 'ST',
  stages: 'ST',
  links: 'IM|US|N?FR|UI|ST|CHECK',
};
const number = (n) => Number.isSafeInteger(n) && n >= 0;
const string = (v) =>
  typeof v === 'string' &&
  v.trim() &&
  !v.includes('<!--') &&
  !v.includes('<br>') &&
  !v.includes('\r');
const isId = (s, type) =>
  typeof s === 'string' && new RegExp('^(?:' + type + ')-\\d{2,}(?:\\.\\d+)?$').test(s);
function nested(v, keys) {
  return (
    v &&
    Object.keys(v).sort().join() === keys.split(' ').sort().join() &&
    Object.entries(v).every(([k, x]) => (['added', 'deleted'].includes(k) ? number(x) : string(x)))
  );
}
function valid(key, v, kind) {
  if (['added', 'deleted'].includes(key)) return number(v);
  if (key === 'fact') return nested(v, 'added deleted');
  if (key === 'parent') return isId(v, kind === 'EL' ? 'UI' : 'ST');
  if (key === 'stage') return isId(v, 'ST');
  if (key === 'check') return isId(v, 'CHECK');
  if (arrays.includes(key)) {
    if (!Array.isArray(v)) return false;
    if (key === 'steps') return v.length && v.every((s) => nested(s, 'action expected'));
    if (key === 'files') return v.length && v.every((s) => nested(s, 'path added deleted'));
    if (key === 'chains')
      return v.every(
        (c) =>
          Array.isArray(c) &&
          c.length === 5 &&
          ['IM', 'US', 'N?FR', 'UI', 'CHECK'].every(
            (k, i) => isId(c[i], k) || (i === 3 && c[i] === 'Нет'),
          ),
      );
    if (key === 'preconditions') return v.every(string);
    return new Set(v).size === v.length && v.every((s) => isId(s, refs[key]));
  }
  if (['mockup', 'current', 'implementation'].includes(key) && kind === 'UI')
    return string(v) && !/[()\s]/.test(v);
  return string(v);
}
const cell = (v) =>
  String(v)
    .replace(/(?<!\\)\|/g, '\\|')
    .replaceAll('\n', '<br>');
const uncell = (v) => v.replaceAll('<br>', '\n').replaceAll('\\|', '|');
export const row = (cells) => '| ' + cells.map(cell).join(' | ') + ' |';
export function table(header, data) {
  const fields = header.split('|');
  return [row(fields), row(fields.map(() => '---')), ...data.map(row)].join('\n');
}
const list = (v) => v?.join(', ') || 'Нет';
const split = (v) => (v === 'Нет' ? [] : v.split(', '));
export const amount = ({ added, deleted }) =>
  '+' + added + '/−' + deleted + ' = ' + (added + deleted);
export function cost(s) {
  return s.files
    ? s.files.reduce((r, f) => ({ added: r.added + f.added, deleted: r.deleted + f.deleted }), {
        added: 0,
        deleted: 0,
      })
    : s;
}
export function flag(id, v) {
  return (
    '- [' +
    (passed(v.status) && v.evidence && v.evidence !== 'Ожидается после проверки' ? 'x' : ' ') +
    '] ' +
    id +
    ': ' +
    cell(v.criterion)
  );
}
const subtitles = [
  'Паспорт этапа',
  'Границы этапа',
  'Изменения файлов',
  'Техническое решение',
  'Пошаговая реализация',
  'Проверки этапа',
  'Контроль размера',
  'Критерии завершения этапа',
];
const subkeys = ['', 'scope', '', 'solution', 'implementation', 'tests', '', 'completion'];
function render(id, v, branch, commit) {
  const kind = id.split('-')[0],
    [, required, header] = schema[kind];
  if (header)
    return table('ID|' + header, [
      [id, ...required.split(' ').map((k) => (Array.isArray(v[k]) ? list(v[k]) : v[k]))],
    ]);
  if (kind === 'ST' && v.status === 'Group')
    return table('ID группы|Результат|Зависимости|Оценка +|Оценка −', [
      [id, v.title, list(v.dependencies), v.added, v.deleted],
    ]);
  const title = (kind === 'CHECK' ? '#### ' : '### ') + id + ' — ' + cell(v.title);
  const lines = [title];
  if (kind === 'ST' && !commit) v = { merge: 'Ожидается после слияния', ...v };
  if (kind === 'CHECK') v = { evidence: 'Ожидается после проверки', ...v };
  const fields = Object.entries(labels)
    .filter(
      ([k]) =>
        k !== 'title' &&
        v[k] &&
        !(kind === 'ST' && k === 'status') &&
        !(kind === 'CHECK' && k === 'criterion'),
    )
    .map(([k, label]) => '- ' + label + ' — ' + cell(Array.isArray(v[k]) ? list(v[k]) : v[k]));
  if (kind === 'ST') {
    const sum = cost(v);
    const passport = [
      'Родитель — ' + (v.parent ?? 'нет') + '. Зависимости — ' + list(v.dependencies) + '.',
      'Ветка ' +
        String.fromCharCode(96) +
        branch +
        String.fromCharCode(96) +
        ', ' +
        v.status +
        (commit ? '. Коммит ' : '. MR ') +
        (v.mr ?? (commit ? 'ожидается после поставки' : 'ожидается после открытия')) +
        '.',
      'Оценка ' +
        amount(sum) +
        '. Факт ' +
        (v.fact ? amount(v.fact) : 'ожидается перед сдачей') +
        '.',
    ].join('\n');
    const body = [
      passport +
        (fields.length ? '\n\n' + fields.join('\n') : '') +
        (v.chains?.length
          ? '\n\n' + table('Impact|Сценарий|Требование|Интерфейс|Тест', v.chains)
          : ''),
      v.scope,
      table(
        'Файл|Операция|+|−',
        v.files.map((f) => [f.path, 'Изменить', f.added, f.deleted]),
      ),
      v.solution,
      v.implementation,
      v.tests,
      'Оценка ' + amount(sum) + ', остаток ' + (400 - sum.added - sum.deleted) + '.',
      v.completion,
    ];
    subtitles.forEach((s, i) =>
      lines.push('#### 18.' + (i + 1) + '. ' + s, body[i] ?? '{{заполнить}}'),
    );
  } else {
    if (kind === 'CHECK') lines.push(flag(id, v));
    lines.push(fields.join('\n'));
    if (kind === 'US') {
      if (v.preconditions.length)
        lines.push(v.preconditions.map((s) => '- Условие — ' + cell(s)).join('\n'));
      lines.push(
        table(
          'Действие|Результат',
          v.steps.map((s) => [s.action, s.expected]),
        ),
      );
    }
    if (kind === 'UI')
      for (const [k, label] of [
        ['current', 'До изменения'],
        ['mockup', 'Макет'],
        ['implementation', 'Сборка'],
      ])
        if (v[k]) lines.push('![' + label + ' ' + id + '](' + v[k] + ')');
  }
  return lines.join('\n\n');
}
function parse(id, body) {
  const kind = id.split('-')[0],
    [, required, header] = schema[kind];
  const data = rows(body).map((r) => r.map(uncell));
  if (header)
    return Object.fromEntries(
      required
        .split(' ')
        .map((k, i) => [k, k === 'stages' ? split(data[1][i + 1]) : data[1][i + 1]]),
    );
  if (data[0]?.[0] === 'ID группы') {
    const [, title, deps, a, d] = data[1];
    return { title, dependencies: split(deps), added: +a, deleted: +d, status: 'Group' };
  }
  const value = { title: uncell(body.split('\n')[0].split(' — ').slice(1).join(' — ')) };
  const fields = kind === 'ST' ? body.split(/^#### 18\.\d\..*$/m) : [];
  for (const [, label, s] of (fields[1] ?? body).matchAll(/^- (.+?) — (.+)$/gm)) {
    const key = Object.keys(labels).find((k) => labels[k] === label);
    if (key) value[key] = arrays.includes(key) ? split(s) : uncell(s);
  }
  if (kind === 'US') {
    value.preconditions = [...body.matchAll(/^- Условие — (.+)$/gm)].map((m) => uncell(m[1]));
    value.steps = data.slice(1).map(([action, expected]) => ({ action, expected }));
  }
  if (kind === 'UI')
    for (const [, label, url] of body.matchAll(
      /^!\[(До изменения|Макет|Сборка) UI-\d+\]\((.+)\)$/gm,
    ))
      value[{ 'До изменения': 'current', Макет: 'mockup', Сборка: 'implementation' }[label]] = url;
  if (kind === 'CHECK') value.criterion = uncell(body.match(/^- \[.\] CHECK-\d+: (.*)$/m)[1]);
  if (kind === 'ST') {
    const [, parent, deps] = fields[1].match(/Родитель — (.+?)\. Зависимости — (.*)\./);
    if (parent !== 'нет') value.parent = parent;
    value.dependencies = split(deps);
    const [, status, mr] = fields[1].match(/Ветка .*?, (.+?)\. (?:MR|Коммит) (.*)\./);
    value.status = status;
    if (!['ожидается после открытия','ожидается после поставки'].includes(mr)) value.mr = mr;
    const fact = fields[1].match(/Факт \+(\d+)\/−(\d+)/);
    if (fact) value.fact = { added: +fact[1], deleted: +fact[2] };
    value.chains = rows(fields[1]).slice(1);
    value.files = rows(fields[3])
      .slice(1)
      .map(([path, , a, d]) => ({ path: uncell(path), added: +a, deleted: +d }));
    subkeys.forEach((k, i) => {
      if (k && fields[i + 1].trim() !== '{{заполнить}}') value[k] = fields[i + 1].trim();
    });
  }
  if (value.merge === 'Ожидается после слияния') delete value.merge;
  if (value.evidence === 'Ожидается после проверки') delete value.evidence;
  return value;
}

// Только отдельные комментарии верхнего уровня. Примеры в коде не управляют записью.
function collectBlocks(text, verifyHash) {
  const result = new Map();
  let start;
  for (const node of fromMarkdown(text).children) {
    if (node.type !== 'html') continue;
    const match = node.value.match(/^<!-- (source|plan):([\w.-]+)(?: ([a-f0-9]{64}))? -->$/);
    if (match) {
      if (start || result.has(match[2])) throw Error('Повтор или вложенность блока ' + match[2]);
      start = {
        kind: match[1],
        key: match[2],
        hash: match[3],
        from: node.position.start.offset,
        body: node.position.end.offset,
      };
      continue;
    }
    if (!/^<!-- \/(?:source|plan) -->$/.test(node.value)) continue;
    if (!start || node.value !== '<!-- /' + start.kind + ' -->')
      throw Error('Нарушена пара маркеров');
    const content = text
      .slice(start.body, node.position.start.offset)
      .replaceAll('\r\n', '\n')
      .replace(/^\n|\n$/g, '');
    if (verifyHash && start.kind === 'plan' && start.hash !== revision(content))
      throw Error('Ручная правка блока ' + start.key + '. Сверьте его с предыдущей редакцией.');
    result.set(start.key, {
      ...start,
      content,
      to: node.position.end.offset,
    });
    start = undefined;
  }
  if (start) throw Error('Нет конца блока ' + start.key);
  return result;
}
export function blocks(text) {
  return collectBlocks(text, true);
}

function sourceRecords(markers) {
  const records = new Map();
  for (const [id, b] of markers) if (b.kind === 'source') records.set(id, parse(id, b.content));
  return records;
}
export function sources(text) {
  return sourceRecords(blocks(text));
}

// Смысловое сравнение исключает вычисленные блоки целиком. Их содержимое
// не является источником требований, даже если его изменили вручную.
export function comparisonCards(text) {
  const markers = collectBlocks(text, false);
  return { markers, named: sourceRecords(markers) };
}

export function insert(text, n, block) {
  const heading = fromMarkdown(text).children.find(
    (node) =>
      node.type === 'heading' &&
      node.depth === 2 &&
      text.slice(node.position.start.offset).startsWith('## ' + n + '. '),
  );
  if (!heading) throw Error('Не найден раздел ' + n);
  const at = heading.position.end.offset;
  return text.slice(0, at) + lines(text, '\n\n' + block) + text.slice(at);
}
export function edit(plan, kind, key, input, stage = 'codex/stage-{slug}-{stage}', local) {
  if (!Object.hasOwn(schema, kind) || !input || typeof input !== 'object' || Array.isArray(input))
    throw Error('Проверьте вид и объект JSON');
  const text = plan.text,
    records = sources(text),
    old = records.get(key);
  if (key && (!old || !key.startsWith(kind + '-'))) throw Error('Не найдена карточка ' + key);
  const [n, required, , optional = ''] = schema[kind],
    value = { ...old, ...input };
  if (kind === 'ST') {
    value.status ??= 'Pending';
    if (value.status === 'Committed' && (!local || !/^[a-f0-9]{40}$/.test(value.mr)))
      throw Error('Для Committed нужен полный SHA коммита');
    if (local && value.status === 'Merged') throw Error('Для коммита нужен статус Committed');
    if (['Committed','Merged'].includes(old?.status) && Object.keys(input).some(k => JSON.stringify(old[k]) !== JSON.stringify(input[k])))
      throw Error('Сохраните историю поставленного шага');
    value.dependencies ??= [];
    if (
      !(local && value.status === 'Committed') &&
      !['Group', 'Pending', 'Blocked', 'In progress', 'Review', 'Merged', 'Retired'].includes(
        value.status,
      )
    )
      throw Error('Проверьте статус ST');
    if (value.status === 'Group') {
      if (
        Object.keys(value).some(
          (k) => !['status', 'title', 'added', 'deleted', 'dependencies'].includes(k),
        ) ||
        !number(value.added) ||
        !number(value.deleted) ||
        value.files ||
        value.parent ||
        value.mr ||
        value.chains
      )
        throw Error('Для группы нужны added и deleted без карточки');
    } else if (!value.files || value.added !== undefined || value.deleted !== undefined)
      throw Error('Нужны files самостоятельного шага');
    if (
      (value.parent && records.get(value.parent)?.status !== 'Group') ||
      (old && old.parent !== value.parent)
    )
      throw Error('Проверьте родителя ST');
    if (
      value.status === 'Retired' &&
      (!old ||
        old.status === 'Merged' ||
        !value.reason ||
        !Array.isArray(value.replacedBy) ||
        value.replacedBy.some(
          (s) =>
            !records.has(s) || s === key || ['Retired', 'Group'].includes(records.get(s).status),
        ) ||
        Object.keys(input).some((k) => !['status', 'reason', 'replacedBy'].includes(k)))
    )
      throw Error('Проверьте снятие, причину и замены шага');
    if (
      (old?.status === 'Committed' && value.status !== 'Committed') ||
      (old?.status === 'Merged' && value.status !== 'Merged') ||
      (old?.status === 'Retired' && value.status !== 'Retired')
    )
      throw Error('Сохраните историю шага');
  }
  for (const k of required.split(' ')) if (!(k in value)) throw Error('Нужно поле ' + k);
  for (const [k, v] of Object.entries(value))
    if (!(required + ' ' + optional).split(' ').includes(k) || !valid(k, v, kind))
      throw Error('Проверьте поле ' + k);
  if (
    old?.links?.some((s) => !value.links.includes(s)) &&
    !input.links.some((s) => !old.links.includes(s))
  )
    throw Error('Разрыв связи ' + key + '. Замените ссылку явно.');
  const prefix = kind === 'ST' && value.parent ? value.parent + '.' : kind + '-';
  const numbers = [...records.keys()]
    .filter((k) => k.startsWith(prefix))
    .map((k) => parseInt(k.slice(prefix.length), 10));
  const id =
    key ?? prefix + String(Math.max(0, ...numbers) + 1).padStart(prefix.endsWith('.') ? 1 : 2, '0');
  const branch = stage.replaceAll('{slug}', plan.slug).replaceAll('{stage}', id);
  const content = render(id, value, branch, local);
  if (!key)
    for (const [k, v] of records)
      if (k.startsWith(prefix) && v.parent === value.parent && render(id, v, branch, local) === content)
        return { text, entityId: k };
  const block = '<!-- source:' + id + ' -->\n' + content + '\n<!-- /source -->';
  const at = blocks(text).get(id);
  if (at && render(id, old, branch, local) !== at.content)
    throw Error('Ручные изменения карточки ' + id + '. Сверьте формат перед записью.');
  const next = at
    ? text.slice(0, at.from) + lines(text, block) + text.slice(at.to)
    : insert(text, kind === 'ST' && value.status === 'Group' ? 17 : n, block);
  const parsed = sources(next).get(id);
  if (!parsed || render(id, parsed, branch, local) !== content)
    throw Error('Неоднозначная разметка ' + id);
  const size = kind === 'ST' ? cost(value) : null;
  return {
    text: next,
    entityId: id,
    excess: size ? Math.max(0, size.added + size.deleted - 400) : undefined,
  };
}
