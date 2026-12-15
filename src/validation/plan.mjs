import { readHeader } from "../core/diagnostics.js";
import { empty, markdown, parseDocument, passport } from '../markdown/parser.mjs';
import { planTitles, rows, sectionsOf } from '../markdown/sections.mjs';
import { passed } from '../markdown/entities.mjs';

export const ids = (text = '', type = 'IM|US|N?FR|UI|ST|CHECK') =>
  text.match(new RegExp('\\b(?:' + type + ')-\\d+(?:\\.\\d+)?\\b', 'g')) ?? [];

export function evidence(text, checks) {
  const entries = text.split(/(?=^(?:\|\s*)?CHECK-\d+)/m);
  return checks.every((id) =>
    entries.some(
      (entry) => ids(entry, 'CHECK').includes(id) && passed(entry) && /\]\([^)]+\)/.test(entry),
    ),
  );
}
export function isSdk(text) {
  const header = text.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '';
  return /^scope: execution-plans$/m.test(header);
}

export function noScreen(body) {
  const explanation = body.replace(/`[^`]+`/g, '').replace(/Интерфейса нет\.?|Нет UI\.?/gi, '');
  return (
    /(?:без экран|не управляет экран|нет экран|программно|не имеет интерфейс|без UI|только SDK|библиотек|нет UI|интерфейса нет)/i.test(
      body,
    ) &&
    /[\p{L}\d][^\n→]*→\s*[\p{L}\d"']/u.test(body) &&
    /[\p{L}]{3,}\s+[\p{L}]{3,}/u.test(explanation)
  );
}
export function amounts(text) {
  return [...text.matchAll(/\+(\d+)\s*\/\s*[−-](\d+)\s*=\s*(\d+)/g)].map((m) =>
    m.slice(1).map(Number),
  );
}
export function same(a, b) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}

const processFile = /(?:^|\/)(?:exec-plans|feature-assets)\//;

export function contractTarget(kind, link) {
  try {
    const url = new URL(link);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    const match = url.pathname.match(/^(.+?)\/-\/(blob|commit|merge_requests)\/(.+)$/);
    if (!match) return;
    const [, prefix, type, value] = match;
    const project = url.origin + prefix;
    if (kind === 'Контракт' && type === 'blob') {
      const file = value.match(/^([a-f0-9]{40})\/(.+)$/);
      if (!file) return;
      const path = decodeURIComponent(file[2]);
      if (
        processFile.test(path) ||
        path.split('/').some((part) => !part || ['.', '..'].includes(part)) ||
        /[\0-\x1f]/.test(path)
      )
        return;
      return { project, type, sha: file[1], path, anchor: decodeURIComponent(url.hash.slice(1)) };
    }
    if (kind !== 'Удаление') return;
    if (type === 'commit' && /^[a-f0-9]{40}\/?$/.test(value))
      return { project, type, sha: value.slice(0, 40) };
    const number = type === 'merge_requests' && value.match(/^([1-9]\d*)(?:\/diffs)?\/?$/);
    if (number && Number.isSafeInteger(Number(number[1])))
      return { project, type, iid: Number(number[1]) };
  } catch {
    // Невалидный URL или кодировка пути.
  }
  return undefined;
}

// Раздел 19 связывает требования с CHECK. Результаты CHECK и доказательства
// слитых этапов уже проверяются при final, здесь нужна поставленная редакция.
function checkOwnerContracts(body, definitions, registry, errors, final, local) {
  const required = new Set([...registry.keys()].filter((id) => /^N?FR-/.test(id)));
  const covered = new Set();
  const references = [];
  for (const [, kind, list, target] of body.matchAll(
    /^- (Контракт|Удаление) ((?:N?FR-\d+)(?:,\s*N?FR-\d+)*) — (.+)$/gm,
  )) {
    const targets = parseDocument(target + definitions).urls.filter((url) =>
      local ? kind === 'Контракт' && !/[:#?]/.test(url) : contractTarget(kind, url),
    );
    if (!targets.length && !final) errors.push('Раздел 23 — неверная ссылка на контракт');
    for (const url of targets) references.push({ kind, ids: list, url });
    for (const id of ids(list, 'N?FR')) {
      if (!required.has(id)) errors.push('Раздел 23 — неизвестное требование ' + id);
      if (targets.length) covered.add(id);
    }
  }
  if (!final) return references;
  for (const id of required)
    if (!covered.has(id))
      errors.push(
        'Раздел 23 — ' + id + ': укажите редакцию контракта владельца по SHA или MR удаления',
      );
  return references;
}

function cards(body, kind, section, errors) {
  const result = new Map();
  for (const block of body.split(/^### /m).slice(1)) {
    const [title, ...lines] = block.split('\n');
    const id = ids(title, kind)[0];
    if (!id) continue;
    if (result.has(id)) errors.push('Раздел ' + section + ' — повтор ' + id);
    result.set(id, lines.join('\n'));
  }
  return result;
}

function totalsFor(steps) {
  const active = steps.filter((s) => s.status !== 'Retired');
  const leaves = active.filter((s) => s.status !== 'Group');
  const { added, deleted } = sum(leaves);
  const children = active.filter((s) => s.id.includes('.')).length;
  return {
    stages: active.length - children,
    children,
    mrs: leaves.length,
    added,
    deleted,
    total: added + deleted,
  };
}

function sum(steps) {
  return steps.reduce(
    (acc, s) => ({ added: acc.added + s.added, deleted: acc.deleted + s.deleted }),
    { added: 0, deleted: 0 },
  );
}

function checkTotals(body, totals, missing, commit) {
  const table = new Map(rows(body).map(([key, value]) => [key, value]));
  const labels = [
    'Этапы верхнего уровня',
    'Подэтапы',
    commit ? 'Коммиты реализации' : 'MR реализации',
    'Добавления логики',
    'Удаления логики',
    'Общий объём логики',
  ];
  const values = Object.values(totals);
  if (table.has(labels[0])) {
    for (const [i, name] of labels.entries())
      if (table.get(name) !== String(values[i]))
        missing.push('Раздел 17 — ' + name + ' должно быть ' + values[i]);
  } else {
    const text = body.replace(/один/gi, '1');
    const counts = text.match(/(\d+) этап\p{L}*,\s*(\d+) подэтап\p{L}*,\s*(\d+) (MR|коммит(?:а|ов)?) реализации/u);
    if (counts && (counts[4] === 'MR') === Boolean(commit))
      missing.push('Раздел 17 — сверьте способ поставки в итогах');
    const numbers = [...(counts?.slice(1,4).map(Number) ?? []), ...(amounts(text)[0] ?? [])];
    if (values.some((n, i) => n !== numbers[i]))
      missing.push('Раздел 17 — итоги без групп и снятых шагов должны быть ' + values.join(', '));
  }
}

// Форматы W1 — общая таблица файлов (12) и оценка внутри карточки (18.3).
function fileEstimates(text, step) {
  const values = [];
  let columns = [];
  for (const row of rows(text)) {
    if (row.includes('Этап') || (row.includes('Операция') && row.includes('+'))) {
      columns = row;
      continue;
    }
    const index = columns.indexOf('Этап');
    if (!columns.length || (step && row[index] !== step)) continue;
    const count = (column, label) =>
      Number(row[columns.indexOf(column)] ?? row[columns.indexOf(label)] ?? 0);
    values.push({ added: count('+', 'Добавления'), deleted: count('−', 'Удаления') });
  }
  if (!step)
    for (const [, a, d] of text.matchAll(/\+(\d+)\/[−-](\d+)/g))
      values.push({ added: +a, deleted: +d });
  return sum(values);
}

function checkEstimate(step, fields, parts, missing) {
  const { id, added, deleted, total } = step;
  for (const [section, sums] of [
    [12, fileEstimates(parts[12], id)],
    [18, fileEstimates(fields[3] ?? '', null)],
  ]) {
    if (sums.added !== added || sums.deleted !== deleted)
      missing.push('Раздел ' + section + ' — ' + id + ' проверьте суммы по файлам');
  }
  const control = fields[7] ?? '';
  const measure = amounts(control)[0];
  const rest = control.match(/(?:остаток|запас) (\d+)/i);
  if (
    (measure && measure.join() !== [added, deleted, total].join()) ||
    (rest && +rest[1] !== 400 - total)
  )
    missing.push('Раздел 18 — ' + id + ' неверная оценка или остаток в контроле размера');
}

// В стандартном формате учитывается первое упоминание ветки, в том числе текст ссылки.
export function branchSlug(text, branch) {
  if (branch === 'codex/plan-{slug}') return text.match(/codex\/plan-([a-z0-9-]+)/)?.[1];
  const [prefix, suffix] = branch.split('{slug}');
  return text
    .split(/[\s\x60,|\[\]]+/)
    .filter((s) => s.startsWith(prefix) && s.endsWith(suffix))
    .map((s) => s.slice(prefix.length, s.length - suffix.length))
    .find((s) => /^[a-z0-9-]+$/.test(s));
}

function matchesStage(header, template, slug, id) {
  const expected = template.replaceAll('{slug}', slug ?? '').replaceAll('{stage}', id);
  if (template === 'codex/stage-{slug}-{stage}')
    return header.match(/codex\/stage-[\w.-]+/)?.[0] === expected;
  const prefix = template.split(/\{(?:slug|stage)\}/)[0];
  const value = header.match(/^Ветка (.+)/m)?.[1] ?? header;
  return (
    value.split(/[\s\x60,|\[\]]+/).find((s) => s.startsWith(prefix) && /ST-\d+/.test(s)) ===
    expected
  );
}

function roadmap(parts, mode, stageId, errors, missing, stageBranch, local, series) {
  const blocks = cards(parts[18], 'ST', 18, errors);
  const steps = new Map();
  const groups = new Map();
  const chains = [];
  for (const row of rows(parts[17]).filter(([key]) => key.startsWith('ST-'))) {
    const [id, title, dependencies, a, d, total, mr, status] = row;
    if (![5, 8].includes(row.length)) {
      errors.push('Раздел 17 — ' + id + ' неверное число столбцов');
      continue;
    }
    const records = row.length === 5 ? groups : steps;
    if (records.has(id)) errors.push('Раздел 17 — повтор ' + id);
    if (!/^ST-\d+(?:\.\d+)?$/.test(id) || ![a, d].every((n) => /^\d+$/.test(n)))
      errors.push('Раздел 17 — неверные ID или оценка ' + id);
    const deps = ids(dependencies, 'ST');
    if (
      !/^нет$/i.test(dependencies) &&
      (!deps.length ||
        new Set(deps).size !== deps.length ||
        !/^ST-\d+(?:\.\d+)?(?:,\s*ST-\d+(?:\.\d+)?)*$/.test(dependencies))
    )
      missing.push('Раздел 17 — ' + id + ' проверьте зависимости');
    records.set(id, {
      id,
      title,
      deps,
      added: +a,
      deleted: +d,
      total: +total,
      mr,
      status,
    });
  }
  const totals = totalsFor([...steps.values()]);
  checkTotals(parts[17], totals, missing, local);
  if (!totals.mrs) missing.push('Раздел 17 — нужны самостоятельные этапы');
  const mergedMRs = new Set();
  const visited = new Set();
  function visit(step, path) {
    if (path.has(step.id)) {
      errors.push('Раздел 17 — цикл зависимостей ' + step.id);
      return;
    }
    if (visited.has(step.id)) return;
    path.add(step.id);
    for (const dep of step.deps) {
      const other = steps.get(dep);
      if (!other || other.status === 'Group')
        missing.push('Раздел 17 — неизвестная или несамостоятельная зависимость ' + dep);
      else if (other.status === 'Retired') missing.push('Раздел 17 — ссылка на снятый ' + dep);
      else visit(other, path);
      if (
        mode === 'stage' &&
        stageId === step.id &&
        other?.status !== (local ? 'Committed' : 'Merged')
      )
        missing.push('Раздел 17 — ' + dep + ' без слияния');
    }
    path.delete(step.id);
    visited.add(step.id);
  }
  for (const id of groups.keys())
    if (steps.get(id)?.status !== 'Group') missing.push('Раздел 17 — нет группы ' + id);
  for (const id of blocks.keys()) if (!steps.has(id)) missing.push('Раздел 17 — нет этапа ' + id);
  for (const step of steps.values()) {
    const { id, added, deleted, total, status, mr, deps } = step;
    const label = 'Раздел 17 — ' + id;
    const card = blocks.get(id) ?? '';
    const retired = status === 'Retired';
    if (!card && status !== 'Group') missing.push('Раздел 18 — нет карточки ' + id);
    if (retired) {
      if (!/Retired/.test(card) || !/причин/i.test(card))
        missing.push(label + ' — укажите причину снятия');
      continue;
    }
    visit(step, new Set());
    if (
      (!(local && status === 'Committed') &&
        !['Pending', 'Group', 'In progress', 'InProgress', 'Review', 'Blocked', 'Merged'].includes(
          status,
        )) ||
      total !== added + deleted
    )
      missing.push(label + ' — проверьте сумму и статус');
    if (status === 'Group') {
      const children = [...steps.values()].filter(
        (s) => s.id.startsWith(id + '.') && s.status !== 'Retired',
      );
      const sums = sum(children);
      const group = groups.get(id);
      if (total <= 400 || children.length < 2 || card || mr !== 'Нет' || id.includes('.'))
        missing.push(label + ' — группа только свыше 400, без MR и карточки');
      if (
        !group ||
        group.added !== added ||
        group.deleted !== deleted ||
        !same(deps, group.deps) ||
        sums.added !== added ||
        sums.deleted !== deleted
      )
        missing.push(label + ' — суммы группы и детей или исходные данные расходятся');
      continue;
    }
    if (total > 400) missing.push(label + ' — предел 400, разбейте шаг');
    const parent = id.includes('.') ? id.split('.')[0] : null;
    if (parent && steps.get(parent)?.status !== 'Group')
      missing.push(label + ' — нет родительской группы ' + parent);
    const prefix = 'Раздел 18 — ' + id;
    const fields = card.split(/^#### 18\.\d+\..*$/m);
    const header = fields[1] ?? '';
    if (
      [...card.matchAll(/^#### 18\.(\d+)\./gm)].map((m) => m[1]).join() !== '1,2,3,4,5,6,7,8' ||
      fields.slice(1).some((field) => empty(field))
    )
      missing.push(prefix + ' — нужны подразделы 18.1–18.8');
    const [estimate, fact] = amounts(header);
    if (!estimate || estimate[0] !== added || estimate[1] !== deleted || estimate[2] !== total)
      missing.push(prefix + ' — оценка расходится с реестром');
    checkEstimate(step, fields, parts, missing);
    const combined = rows(header).find(([key]) => key === 'Родитель и зависимости')?.[1];
    const depends = header.match(/Зависимости — ([^\n]+)/i)?.[1];
    const parentId = header.match(/Родитель — (нет|ST-\d+)/i)?.[1];
    const simple = /без родителя и зависимостей/i.test(header);
    if (
      combined
        ? !same(ids(combined, 'ST'), parent ? [parent, ...deps] : deps)
        : simple
          ? parent || deps.length
          : !depends || !same(ids(depends, 'ST'), deps) || parentId !== (parent ?? 'нет')
    )
      missing.push(prefix + ' — сверьте родителя и зависимости');
    if (!matchesStage(header, stageBranch, parts.slug, id) || !header.includes(status))
      missing.push(prefix + ' — проверьте ветку и статус');
    const links = rows(header).filter(([key]) => key.startsWith('IM-'));
    const checks = [...new Set(links.map((row) => row[4]))];
    if (!checks.length || !same(checks, [...new Set(ids(fields[6] ?? '', 'CHECK'))]))
      missing.push(prefix + ' — проверьте CHECK этапа');
    for (const link of links) chains.push([...link.slice(0, 4), id, link[4]]);
    step.screens = new Set(links.map((link) => link[3]));
    step.checks = checks;
    step.fact = fact;
    const committed = local && status === 'Committed';
    const merged = status === 'Merged';
    if (committed && (!/^[a-f0-9]{40}$/.test(mr) || !header.includes("Коммит " + mr + ".")))
      errors.push(prefix + ' — нужен полный SHA коммита в карточке и таблице');
    if (committed && mergedMRs.has(mr)) errors.push(prefix + ' — повтор SHA');
    if (committed) mergedMRs.add(mr);
    if (local && merged) errors.push(prefix + ' — нужен локальный коммит');
    if (merged) {
      const number = mr?.match(/!\d+/)?.[0];
      if (number && mergedMRs.has(number)) errors.push(label + ' — повтор MR ' + number);
      mergedMRs.add(number);
    }
    if (
      merged &&
      (!/!\d+/.test(mr) ||
        !header.includes(mr.match(/!\d+/)?.[0]) ||
        !/\b[a-f0-9]{40}\b/.test(card) ||
        !/\bCI\b/.test(card))
    )
      missing.push(prefix + ' — нужны MR, SHA и CI слияния');
    if (
      (mode === 'final' || ['verifying', 'completed'].includes(parts.status)) &&
      !merged &&
      !series.has(id) &&
      !committed
    )
      missing.push(prefix + (local ? ' — нет локального коммита' : ' — нет слияния MR'));
    if (merged || committed || series.has(id) || (mode === 'stage' && stageId === id)) {
      if (!fact || fact[0] + fact[1] !== fact[2] || fact[2] > 400)
        missing.push(prefix + ' — нужен факт +/− в пределах 400');
      if (!evidence(fields[6] ?? '', checks))
        missing.push(prefix + ' — требуется результат CHECK с доказательством');
    }
  }
  if (
    mode === 'stage' &&
    (!steps.has(stageId) ||
      ['Group', 'Retired', 'Merged', 'Committed'].includes(steps.get(stageId).status) ||
      parts.status !== 'active')
  )
    errors.push('Раздел 17 — нужен ID шага в работе ' + (stageId ?? ''));
  return { steps, totals, chains };
}

function trace(parts, steps, chains, errors, missing) {
  const registry = new Map();
  for (const [section, kind] of /** @type {const} */ ([
    [5, 'IM'],
    [6, 'US'],
    [7, 'UI'],
    [8, 'FR'],
    [9, 'NFR'],
    [15, 'CHECK'],
  ])) {
    const entries = rows(parts[section]).filter(([key]) => key.startsWith(kind + '-'));
    const blocks = cards(parts[section], kind, section, errors);
    if (!entries.length && kind !== 'UI' && kind !== 'NFR')
      missing.push('Раздел ' + section + ' — нет ' + kind);
    for (const row of entries) {
      const [id] = row;
      const label = 'Раздел ' + section + ' — ' + id;
      if (registry.has(id)) errors.push(label + ' повторяется');
      registry.set(id, row);
      if (
        kind === 'FR' &&
        (!same(ids(row[3], 'US'), [...new Set(ids(blocks.get(id), 'US'))]) ||
          !same(ids(row[4], 'CHECK'), [...new Set(ids(blocks.get(id), 'CHECK'))]))
      )
        missing.push(label + ' — связи не совпадают с карточкой');
      if (kind === 'IM' && row.length !== 6)
        missing.push(label + ' — нужны четыре поля карты и этапы');
      if (!['US', 'UI', 'FR'].includes(kind)) continue;
      const body = blocks.get(id) ?? '';
      if (empty(body)) missing.push(label + ' — нет карточки');
      if (
        kind === 'US' &&
        (!ids(body, 'IM').length ||
          !ids(body, 'N?FR').length ||
          !ids(body, 'CHECK').length ||
          empty(body.replace(/Приоритет[^.\n]*\.?|Связи[^\n]*/gi, '')))
      )
        missing.push(label + ' — нет результата или связей');
      if (kind === 'UI' && !/!\[[^\]\n]+\]\([^)]*\/mockups\//.test(body))
        missing.push(label + ' — нужен макет с подписью');
    }
    for (const id of blocks.keys())
      if (!registry.has(id)) missing.push('Раздел ' + section + ' — нет ' + id + ' в реестре');
  }
  const hasUI = [...registry.keys()].some((id) => id.startsWith('UI-'));
  if (!hasUI && !noScreen(parts[7]))
    missing.push('Раздел 7 — объясните отсутствие UI и покажите вход → результат');
  if (hasUI && !/\/current\/|ранее .*не было|новый экран/i.test(parts[7]))
    missing.push('Раздел 7 — нужен исходный экран или объяснение');
  const matrix = rows(parts[19]).filter(([key]) => key.startsWith('IM-'));
  const keys = matrix.map((row) => row.slice(0, 6).join('|'));
  if (new Set(keys).size !== keys.length) errors.push('Раздел 19 — повтор цепочки');
  for (const row of chains)
    if (!keys.includes(row.join('|')))
      missing.push('Раздел 19 — потеряна цепочка ' + row.join(' '));
  const covered = new Set();
  for (const row of matrix) {
    const [im, us, req, ui, st, check, mr] = row;
    const step = steps.get(st);
    const label = 'Раздел 19 — ' + row.join(' ');
    if (
      !step ||
      ['Retired', 'Group'].includes(step.status) ||
      !chains.some((c) => c.join('|') === row.slice(0, 6).join('|'))
    )
      missing.push(label + ' — нет такой связи в карточке');
    if (
      !/^IM-/.test(im) ||
      !/^US-/.test(us) ||
      !/^N?FR-/.test(req) ||
      !/^CHECK-/.test(check) ||
      row.length !== 7 ||
      (hasUI ? !/^UI-/.test(ui) : !/(?:нет|без|раздел 7)/i.test(ui)) ||
      !ids(registry.get(check)?.join(' ') ?? '').includes(req) ||
      !ids(registry.get(check)?.join(' ') ?? '').includes(us) ||
      !ids(registry.get(im)?.at(-1) ?? '').includes(st)
    )
      missing.push(label + ' — проверьте ID и связи');
    if (['Merged','Committed'].includes(step?.status) && mr !== step.mr) missing.push(label + ' — сверьте MR или SHA');
    row.slice(0, 6).forEach((key) => covered.add(key));
  }
  for (const id of registry.keys())
    if (!covered.has(id)) missing.push('Раздел 19 — не покрыт ' + id);
  for (const n of [4, 5, 6, 7, 8, 9, 12, 13, 15, 17, 18, 19]) {
    const body =
      n === 18
        ? parts[n]
            .split(/^### /m)
            .filter((block) => !block.includes('Retired'))
            .join('\n')
        : parts[n];
    for (const id of new Set(ids(body))) {
      if (!registry.has(id) && !steps.has(id))
        missing.push('Раздел ' + n + ' — неизвестный ID ' + id);
      if (steps.get(id)?.status === 'Retired' && n !== 17)
        missing.push('Раздел ' + n + ' — ссылка на снятый ' + id);
    }
  }
  return { registry, hasUI };
}

/**
 * @param {{ plan: string, mode?: string, stageId?: string, checkContracts?: boolean }} input
 * @param {{ branch?: string, stage?: string, format?: import("../core/diagnostics.js").FormatOptions, local?: object }} [options]
 */
export function inspectPlan(input, options) {
  return inspectWithSeries(input, options);
}

// Не читаем допуск из Markdown или пользовательских параметров validate.
/**
 * @param {Parameters<typeof inspectPlan>[0]} input
 * @param {Parameters<typeof inspectPlan>[1]} [options]
 * @param {Set<string>} [series]
 */
export function inspectWithSeries(
  { plan, mode = 'review', stageId = undefined, checkContracts = false },
  { branch = 'codex/plan-{slug}', stage = 'codex/stage-{slug}-{stage}', local, format } = {},
  series = new Set(),
) {
  const errors = [],
    pending = [];
  const missing = mode === 'draft' ? pending : errors;
  if (!['draft', 'review', 'stage', 'final'].includes(mode))
    errors.push('Неизвестный режим проверки');
  const header = readHeader(plan,format);
  const { strategy } = header;
  const sections = markdown(plan);
  const parts = sectionsOf(sections, planTitles, errors, missing);
  const sdk = isSdk(plan);
  const fields = passport(sdk ? sections[0].body : parts[1]);
  const planId = fields.get('ID');
  const status = fields.get(sdk ? 'Состояние работы' : 'Статус')?.split(' ')[0];
  const planning = rows(parts[1]).find(([key]) => key === 'Планирование')?.[1] ?? '';
  const slug = branchSlug(branch === 'codex/plan-{slug}' ? parts[1] : planning, branch);
  if (
    !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(planId) ||
    fields.get('Вид плана') !== 'feature' ||
    !slug ||
    !['active', 'blocked', 'completed', 'cancelled', 'verifying'].includes(status)
  )
    errors.push('Раздел 1 — проверьте ID плана, вид, статус и ветку');
  for (const name of [
    'Приоритет',
    'Владелец',
    'Начат / обновлён',
    'Следующий пересмотр',
    'Связано',
  ])
    if (empty(fields.get(name))) missing.push('Раздел 1 — ' + name + ' не заполнено');
  if (
    !/(?:плюс|преимуществ)/i.test(parts[4]) ||
    !/(?:минус|недостат)/i.test(parts[4]) ||
    !/(?:R-\d+|риск)/i.test(parts[4])
  )
    missing.push('Раздел 4 — укажите преимущества, недостатки и риски');
  if (!local && mode === 'stage' && (!/!\d+/.test(planning) || !/\b[a-f0-9]{40}\b/.test(planning)))
    missing.push('Раздел 1 — укажите MR и SHA слияния плана');
  const { steps, totals, chains } = roadmap(
    { ...parts, status, slug },
    mode,
    stageId,
    errors,
    missing,
    stage,
    strategy.delivery === "commit",
    series,
  );
  const screens = cards(parts[7], 'UI', 7, []);
  for (const step of steps.values()) {
    step.mockups = [...(step.screens ?? [])].flatMap((id) =>
      markdown(screens.get(id) ?? '')[0].images.filter((url) => url.includes('/mockups/')),
    );
  }
  const { registry, hasUI } = trace(parts, steps, chains, errors, missing);
  const criteria = [...parts[15].matchAll(/^- \[([ xX])\] (CHECK-\d+):[ \t]*(.*)$/gm)];
  const checks = [...registry.keys()].filter((key) => key.startsWith('CHECK-'));
  if (
    !same(
      checks,
      criteria.map((m) => m[2]),
    )
  )
    missing.push('Раздел 15 — сверьте карточки CHECK с реестром');
  const headings = [...parts[15].matchAll(/^#### (CHECK-\d+)\b/gm)].map((m) => m[1]);
  if (headings.length && !same(headings, checks))
    missing.push('Раздел 15 — проверьте заголовки ' + headings.join(', '));
  const final = mode === 'final' || status === 'completed';
  const definitions =
    final || checkContracts
      ? '\n\n' + sections.flatMap((section) => section.definitions).join('\n\n')
      : '';
  const contracts =
    final || checkContracts
      ? checkOwnerContracts(
          parts[23],
          definitions,
          registry,
          final ? missing : errors,
          final,
          local,
        )
      : [];
  const outcomes = parts[15].split(/^- \[[ xX]\] CHECK-\d+:/m);
  for (const [i, [, mark, id, text]] of criteria.entries()) {
    const result = outcomes[i + 1]?.match(/^- Статус — (.+)/m)?.[1];
    if (
      empty(text) ||
      empty(result) ||
      (final && (mark === ' ' || !passed(registry.get(id)?.at(-1)) || !passed(result)))
    )
      missing.push('Раздел 15 — не подтверждён ' + id);
  }
  if ((status === 'completed' || (local && final)) && !/^.*\bfinal\b[^\n]*$/im.test(parts[23]))
    missing.push('Раздел 23 — нужен успешный final');
  if (
    final &&
    [parts[23], parts[24]].some((body) =>
      body
        .split('\n')
        .some((line) => /\bfinal\b/i.test(line) && !passed(line.slice(line.search(/\bfinal\b/i)))),
    )
  )
    missing.push('Раздел 23 — не подтверждён final');
  if (
    final &&
    (/^- \[ \]/m.test(parts[23]) ||
      /ожида[ею]т/i.test(parts[24]) ||
      !parseDocument(parts[23] + definitions).urls.length)
  )
    missing.push('Раздел 23 — нужны завершённая приёмка, доказательства и итоги раздела 24');
  const extras = sections.slice(1).filter((p) => !planTitles.includes(p.title));
  if (sdk) {
    if (
      extras[0]?.title !== 'Критерии приёмки' ||
      extras[0].body.trim() !== criteria.map((m) => m[0]).join('\n')
    )
      missing.push('Критерии приёмки SDK не совпадают с разделом 15');
    if (
      ['completed', 'cancelled'].includes(status) &&
      (!extras[1] ||
        extras[1].title !== 'Итог' ||
        !parts[24].trim().endsWith(extras[1].body.trim()) ||
        empty(extras[1].body))
    )
      missing.push('Итог SDK должен повторять итог раздела 24');
  }
  if (extras.length > (sdk ? (['completed', 'cancelled'].includes(status) ? 2 : 1) : 0))
    errors.push('Лишний раздел плана');
  return {
    errors,
    pending,
    totals,
    planId,
    status,
    slug,
    parts,
    sections,
    steps,
    checks,
    contracts,
    openChecks: criteria.filter((m) => m[1] === ' ').map((m) => m[2]),
    hasUI,
    planning,
    strategy,
    ...(header.schemaVersion === 4 && header.composition.ownership && {ownership:header.composition.ownership}),
    sdk,
  };
}

export function validatePlan(input) {
  const { errors, pending, totals, planId } = inspectPlan(input);
  return { errors, pending, totals, planId };
}

export function confirmed(info, id) {
  const step = info.steps.get(id);
  return (
    step?.status === (info.strategy.delivery === 'commit' ? 'Committed' : 'Merged') &&
    step.fact &&
    ![...info.pending, ...info.errors].some(
      (m) =>
        ids(m, 'ST').includes(id) && /слияния|факт|доказательств|ветку и статус|повтор MR|SHA|коммит/.test(m),
    )
  );
}
