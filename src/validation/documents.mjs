import { empty, markdown } from '../markdown/parser.mjs';
import { rows, sectionsOf } from '../markdown/sections.mjs';
import { closedSeries } from '../application/complete.js';
import { amounts, evidence, ids, noScreen, same, inspectWithSeries } from './plan.mjs';
import { checkSnapshot, documentPaths } from './snapshot.mjs';

export const mrTitles = [
  'Паспорт',
  'Цель функциональности',
  'Базовые сценарии',
  'UI/UX',
  'Impact',
  'Impact Mapping',
  'Архитектура',
  'Дорожная карта',
  'Приёмка',
  'Размер и самопроверка',
];

export function fieldsOf(body, errors) {
  const fields = new Map();
  for (const [, key, value] of body.matchAll(/^- ([^—\n]+?) —[ \t]*(.*)$/gm)) {
    if (fields.has(key) || empty(value)) errors.push('Паспорт — проверьте поле ' + key);
    fields.set(key, value.replaceAll('`', '').trim());
  }
  return fields;
}

function checkUI(sections, info, implementation, pinned, sha, errors, stepId, assets) {
  const { images, body } = sections.find((p) => p.title === 'UI/UX') ?? { images: [], body: '' };
  if (!info.hasUI) {
    if (!noScreen(body)) errors.push('UI/UX — объясните отсутствие UI и покажите вход → результат');
    return;
  }
  const planImages = info.sections.find((p) => p.title.startsWith('7. '))?.images ?? [];
  const reference = implementation ? (info.steps.get(stepId)?.mockups ?? []) : planImages;
  const mockups = reference
    .filter((s) => s.includes('/mockups/'))
    .map((s) => s.split('/mockups/')[1]);
  const shown = images.filter((s) => s.includes('/mockups/'));
  const internal = implementation && /Интерфейс на этом шаге не измен[её]н/i.test(body);
  if (
    !shown.length ||
    !/!\[[^\]\n]*(?:макет|прототип)[^\]\n]*\]\(/i.test(body) ||
    (!pinned && shown.some((url) => !url.startsWith('../mockups/'))) ||
    (!implementation &&
      mockups.some((file) => !shown.some((url) => url.endsWith('/mockups/' + file)))) ||
    shown.some(
      (url) =>
        !mockups.includes(url.split('/mockups/')[1]) ||
        (pinned && !url.includes('/-/raw/' + sha + '/' + assets + '/' + info.slug + '/mockups/')),
    )
  )
    errors.push('UI/UX — проверьте подписи и ссылки на макеты согласованной редакции');
  if (!internal) {
    for (const dir of ['current', ...(implementation ? ['implementation'] : [])]) {
      if (
        dir === 'current' &&
        !planImages.some((url) => url.includes('/current/')) &&
        /новый экран|ранее .*не было/i.test(body)
      )
        continue;
      if (
        !images.some(
          (url) =>
            url.startsWith('../' + dir + '/') ||
            url.includes('/' + assets + '/' + info.slug + '/' + dir + '/'),
        )
      )
        errors.push('UI/UX — нет изображения с подписью из ' + dir);
    }
  }
}

function checkStage(fields, info, stepId, parts, errors) {
  const step = info.steps.get(stepId);
  if (!step?.checks) return;
  const deps = fields.get('Зависимости') ?? '';
  if (
    !deps ||
    !same(ids(deps, 'ST'), step.deps) ||
    step.deps.some((id) => !deps.includes(info.steps.get(id)?.mr?.match(/!\d+/)?.[0]))
  )
    errors.push('Паспорт — Зависимости и MR шага ' + stepId + ' расходятся с планом');
  const estimate = fields.get('Оценка') ?? '';
  const [expected, fact] = amounts(estimate);
  if (
    !expected ||
    expected.join() !== [step.added, step.deleted, step.total].join() ||
    !fact ||
    fact.join() !== step.fact?.join() ||
    !/Факт — \+/.test(estimate) ||
    !/Предел — 400/.test(estimate) ||
    !same(ids(estimate, 'CHECK'), step.checks)
  )
    errors.push('Паспорт — сверьте оценку, Факт, предел и CHECK для ' + stepId);
  const acceptance = parts[9];
  if (
    !same([...new Set(ids(acceptance, 'CHECK'))], step.checks) ||
    !evidence(acceptance, step.checks)
  )
    errors.push('Приёмка — нужен фактический результат CHECK и доказательства ' + stepId);
  const rest = parts[10].match(/остаток(?: до 400)?\s*[—:]?\s*(\d+)/i);
  if (!rest || !fact || Number(rest[1]) !== 400 - fact[2] || !parts[10].includes(String(fact[2])))
    errors.push('Размер и самопроверка — нет итога или остатка');
}

function checkRoadmap(parts, info, errors) {
  const roadmap = parts[8];
  for (const id of ids(roadmap + '\n' + parts[9], 'ST|CHECK')) {
    if (!info.steps.has(id) && !info.checks.includes(id))
      errors.push('Дорожная карта или Приёмка — неизвестный ' + id);
  }
  for (const numbers of amounts(parts[10]))
    if (numbers.join() !== [info.totals.added, info.totals.deleted, info.totals.total].join())
      errors.push('Размер и самопроверка — сверьте итог без групп');
  const listed = rows(roadmap).filter(([id]) => id.startsWith('ST-'));
  for (const step of info.steps.values()) {
    if (step.status === 'Retired') continue;
    const row = listed.find(([id]) => id === step.id);
    if (
      !ids(roadmap, 'ST').includes(step.id) ||
      (listed.length &&
        (!row ||
          row.slice(3, 6).join() !== [step.added, step.deleted, step.total].join() ||
          !same(ids(row[2], 'ST'), step.deps) ||
          (step.checks && !same(ids(row[6] ?? '', 'CHECK'), step.checks))))
    )
      errors.push('Дорожная карта — проверьте ' + step.id);
  }
  const accepted = new Set();
  for (const row of rows(parts[9]).filter(([key]) => key.startsWith('CHECK-'))) {
    const [id] = row;
    if (row.length !== 3 || accepted.has(id)) errors.push('Приёмка — проверьте строку ' + id);
    accepted.add(id);
  }
  for (const id of info.checks)
    if (!ids(parts[9], 'CHECK').includes(id)) errors.push('Приёмка — нет результата ' + id);
}

export function validateDocuments(input, storage) {
  const { plan, description } = input;
  const errors = [];
  const sections = markdown(description);
  const parts = sectionsOf(sections, mrTitles, errors, errors);
  const fields = fieldsOf(parts[1], errors);
  const implementation = fields.get('Тип MR') === 'реализация';
  const kind = implementation ? 'implementation' : 'plan';
  const planId = fields.get('ID плана');
  const stepId = fields.get('ID шага') ?? null;
  const operation = fields.get('Операция');
  const info = {
    ...inspectWithSeries({ plan, mode: implementation ? 'stage' : 'review', stageId: stepId }, storage,
      operation === 'lifecycle' && input.changes ? closedSeries(storage,planId,plan,input.changes.after) : undefined),
    plan,
  };
  errors.push(...info.errors);
  if (!implementation && fields.get('Тип MR') !== 'план')
    errors.push('Паспорт — неизвестный Тип MR');
  for (const name of ['Название', 'Задача', 'Редакция плана', 'MR плана'])
    if (!fields.get(name)) errors.push('Паспорт — нет поля ' + name);
  if (planId !== info.planId) errors.push('Паспорт — ID плана не совпадает');
  if (
    implementation
      ? operation || !stepId
      : stepId || !['создание', 'корректировка', 'первое согласование', 'lifecycle'].includes(operation)
  )
    errors.push('Паспорт — проверьте операцию и ID шага');
  const path =
    input.changes && [...input.changes.after].find(([, content]) => content === plan)?.[0];
  const owner = path && documentPaths(storage).owner(path);
  const assets = (
    owner ??
    [...storage.owners.values()].find((o) => (o.format === 'sdk') === info.sdk) ??
    storage.owners.get(storage.scope)
  ).assets;
  const canonical = assets + '/' + info.slug + '/mr/' + (implementation ? stepId : 'plan') + '.md';
  if (fields.get('Файл описания') !== canonical)
    errors.push('Паспорт — Файл описания должен быть ' + canonical);
  const revision = fields.get('Редакция плана') ?? '';
  const mr = fields.get('MR плана') ?? '';
  if (operation === 'первое согласование' && mr !== 'Ожидается после открытия')
    errors.push('Для первого согласования ещё нет MR плана');
  if (implementation && info.strategy.delivery === 'commit') errors.push('Этап поставляется коммитом');
  const sha = (implementation ? revision : mr).match(/\b[a-f0-9]{40}\b/)?.[0];
  if (!revision.includes('/' + info.slug + '.md)') && !revision.includes('-' + info.slug + '.md)'))
    errors.push('Паспорт — ссылка на редакцию плана');
  if (
    !['создание','первое согласование'].includes(operation) &&
    (!sha || !/\[!(\d+)\]\(https?:\/\/[^)]+\/merge_requests\/\1\)/.test(mr))
  )
    errors.push('Паспорт — нужна ссылка на слитый MR плана и SHA');
  if (
    implementation &&
    (!revision.includes('/-/blob/' + sha + '/') ||
      !info.planning.includes(sha) ||
      !info.planning.includes(mr.match(/!\d+/)?.[0]))
  )
    errors.push('Паспорт — сверьте MR и SHA слияния плана');
  // Совпадения пути и SHA недостаточно, ссылки должны вести в исходный проект.
  if (input.project && !['создание','первое согласование'].includes(operation)) {
    const project = input.project;
    const number = info.planning.match(/!(\d+)\b/)?.[1];
    const accepted = info.planning.match(/\b[a-f0-9]{40}\b/)?.[0];
    if (
      !number ||
      !accepted ||
      accepted !== sha ||
      !mr.includes('[!' + number + '](' + project + '/-/merge_requests/' + number + ')')
    )
      errors.push('Паспорт — проверьте проект, MR плана и SHA');
    if (implementation && !revision.includes('](' + project + '/-/blob/' + accepted + '/'))
      errors.push('Паспорт — ссылка на редакцию плана ведёт в другой проект');
    if (implementation || operation === 'lifecycle') {
      const prefix = project + '/-/raw/' + accepted + '/' + assets + '/' + info.slug + '/mockups/';
      for (const image of sections.flatMap((s) => s.images)) {
        if (image.includes('/mockups/') && !image.startsWith(prefix))
          errors.push('UI/UX — адрес макета не соответствует проекту и редакции плана');
      }
    }
  }
  if (!/^\d+\. \S/m.test(parts[3])) errors.push('Базовые сценарии — нужны действия и результат');
  checkUI(
    sections,
    info,
    implementation,
    implementation || operation === 'lifecycle',
    sha,
    errors,
    stepId,
    assets,
  );
  for (const [name, re] of Object.entries({
    плюс: /плюс/iu,
    минус: /минус/iu,
    риск: /риск|(?:^|[.\n] )при [^,.\n]+[, ]+[^.\n]+/imu,
  })) {
    if (!re.test(parts[5])) errors.push('Impact — укажите ' + name + ' и последствия');
  }
  const [head, ...map] = rows(parts[6]);
  if (
    head?.join('|') !== 'Зачем|Кто|Изменение поведения|Что реализуем' ||
    !map.length ||
    map.some((row) => row.length !== 4 || row.some((cell) => /^нет$/i.test(cell)))
  )
    errors.push('Impact Mapping — нужны четыре поля каждой цепочки');
  if (!/^- \[[xX]\] \S/m.test(parts[10]) || /^- \[ \]/m.test(parts[10]))
    errors.push('Размер и самопроверка — завершите самопроверку');
  if (implementation) {
    checkStage(fields, info, stepId, parts, errors);
    if (input.measurement) {
      const { added, deleted, total } = input.measurement;
      if (info.steps.get(stepId)?.fact?.join() !== [added, deleted, total].join())
        errors.push(
          'Размер — Факт расходится с Git, получено +' + added + '/−' + deleted + ' = ' + total,
        );
    }
  } else checkRoadmap(parts, info, errors);
  checkSnapshot(input, info, fields, operation, canonical, errors, storage);
  return { kind, planId, stepId, errors };
}
