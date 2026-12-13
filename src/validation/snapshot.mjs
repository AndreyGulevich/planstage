import { allowed } from "../core/lifecycle.js";
import { redirect } from "../storage/links.mjs";
import { planRecord } from "../storage/catalog.js";
import { posix } from 'node:path';
import { parseDocument, markdown, passport } from '../markdown/parser.mjs';
import { ids, inspectPlan } from './plan.mjs';

export function documentPaths(storage) {
  const owners = [...storage.owners.values()];
  const dirs = [...new Set(owners.map((o) => o.assets))];
  const relative = (file, dir) => (file.startsWith(dir + '/') ? file.slice(dir.length + 1) : '');
  return {
    owner: (file) =>
      owners.find((o) =>
        /^(?:active|verifying|completed|cancelled)\/[^/]+$/.test(relative(file, o.dir)),
      ),
    asset: (file) =>
      dirs.map((dir) => relative(file, dir)).find((path) => /^[^/]+\/(?:mockups|mr)\//.test(path)),
    integration: (file) =>
      /^[^/]+\/(?:design|legacy-map)\.md$/.test(relative(file, storage.integrations)),
    related: (file) => storage.related.some((dir) => /^.+\.md$/.test(relative(file, dir))),
  };
}

/** @typedef {{ path: string, text: string }} IntegrationPlan */
/** @typedef {{ plans: Map<string, IntegrationPlan>, plan: IntegrationPlan | undefined, files: Map<string, string> }} IntegrationSnapshot */

/** @param {string} text @param {string} from */
function localLinks(text, from) {
  const directory = posix.dirname(from);
  return parseDocument(text).urls.flatMap((url) => {
    const path = url?.split(/[?#]/, 1)[0];
    return path && !/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path) ? [posix.join(directory, path)] : [];
  });
}

/** @param {IntegrationSnapshot} snapshot @param {string} design */
function ownsIntegration({ plans, plan, files }, design) {
  const text = files.get(design);
  if (!plan || !text) return false;
  const backlinks = localLinks(text, design);
  const owners = [...plans.values()].filter(
    (candidate) =>
      backlinks.includes(candidate.path) &&
      localLinks(candidate.text, candidate.path).includes(design),
  );
  return owners.length === 1 && owners[0].path === plan.path;
}

/**
 * @param {string[]} paths
 * @param {IntegrationSnapshot} previous
 * @param {IntegrationSnapshot} current
 * @param {Set<string>} [otherModes]
 */
function allowedIntegrationDocuments(paths, previous, current, otherModes, rules) {
  const documents = paths.filter((path) => rules.integration(path));
  if (!documents.length) return [];
  const directory = posix.dirname(documents[0]);
  if (
    documents.some(
      (path) =>
        posix.dirname(path) !== directory || !current.files.has(path) || otherModes?.has(path),
    )
  )
    return [];
  const design = posix.join(directory, 'design.md');
  if (
    !ownsIntegration(current, design) ||
    (previous.files.has(design) && !ownsIntegration(previous, design))
  )
    return [];
  return documents;
}

// В каждой стороне — все пути разницы и неизменённые планы для поиска
// владельцев. Отсутствие ключа означает, что файла на этой стороне нет.
export function inventory(files, rules) {
  const plans = new Map();
  for (const [path, text] of files) {
    const owner = rules.owner(path);
    if (!owner) continue;
    const match =
      /^(active|verifying|completed|cancelled)\/(?!README\.md$|_)(?:\d{4}-\d\d-\d\d-)?([^/]+)\.md$/.exec(
        path.slice(owner.dir.length + 1),
      );
    if (!match) continue;
    const plan = planRecord(path, text, owner.dir, match[1]);
    if (plan.feature)
      plans.set(path, {
        id: plan.id,
        slug: plan.slug,
        owner,
        status: match[1],
        path,
        text,
        state: plan.status,
      });
  }
  return plans;
}

// Проекция согласованной части. Не выбрасываем блоки кода из сравнения.
export function agreement(parts, implementation = false) {
  return parts
    .filter(({ title }) => !['Критерии приёмки', 'Итог'].includes(title))
    .map(({ raw, title }) => {
      const n = parseInt(title, 10) || 0;
      if ([2, 23, 24].includes(n)) return '';
      if (n === 0 || n === 1)
        return raw
          .replace(
            /^(- \*\*(?:Статус|Состояние работы|Начат \/ обновлён|Следующий пересмотр):\*\*).*/gm,
            '$1',
          )
          .replace(/^(\| (?:Стадия работы|Планирование)\s*\|).*/gm, '$1');
      // Контрольная сумма меняется вместе с фактами. Само содержимое
      // реестра по-прежнему сравниваем, исключая только разрешённые поля.
      if ([15, 17, 19].includes(n))
        raw = raw.replace(/^(<!-- plan:(?:15|17|19) )[a-f0-9]{64} -->$/gm, '$1-->');
      if (n === 15)
        return raw
          .replace(/^- \[[xX ]\] /gm, '- ')
          .replace(/^(- (?:Статус|Факт и доказательства) — ).*/gm, '$1')
          .replace(/^(\| CHECK-\d+ .*?\|[^|\n]*\|[^|\n]*\|[^|\n]*\|)[^|\n]*\|$/gm, '$1');
      if (n === 17)
        return raw.replace(/^(\|\s*ST-[^|\n]+\|(?:[^|\n]*\|){5})[^|\n]*\|[^|\n]*\|$/gm, '$1');
      if (n === 18)
        return raw
          .replace(/^- \[[xX ]\] /gm, '- ')
          .replace(/^(- (?:Слияние|Проверенная редакция) — ).*/gm, '$1')
          .replace(
            /^(CHECK-[^\n]+?\.) (?:Протокол ожидается|Пройдено,|Факт ).*$/gm,
            (line, check) => (implementation ? check : line),
          )
          .replace(/^(Ветка `[^`\n]+`, ).*$/gm, '$1')
          .replace(/^(Оценка \+\d+\/[−-]\d+ = \d+\. )Факт.*$/gm, '$1')
          .replace(
            /^(Статус [^\n]+\. Оценка \+\d+\/[−-]\d+ = \d+\.) Факт \+\d+\/[−-]\d+ = \d+\.$/gm,
            '$1',
          );
      if (n === 19) return raw.replace(/^(\|\s*IM-.*\|)[^|\n]*\|$/gm, '$1');
      return raw;
    });
}

function linkOnly(file, before, after, old, next) {
  if (!file.endsWith('.md') || !before || !after || old === next) return false;
  const updated = redirect(file, before, old, next);
  return updated === after && before !== after;
}

function allowedIndex(file, before = '', after = '', old, next) {
  if (
    !file.endsWith('/README.md') ||
    ![old, next].some((path) => path && posix.dirname(file) === posix.dirname(path))
  )
    return false;
  const strip = (text, path) =>
    text
      .split('\n')
      .filter((line) => !path || !line.includes('](' + posix.basename(path) + ')'))
      .join('\n');
  const prior = strip(before, old);
  const updated = old && next && old !== next ? redirect(file, prior, old, next) : prior;
  return updated === strip(after, next);
}

function checkAgreement(prior, info, implementation, errors) {
  const previous = agreement(prior, implementation);
  for (const [n, value] of agreement(info.sections, implementation).entries()) {
    if (previous[n] !== value) errors.push('Раздел ' + n + ' — изменена согласованная часть плана');
  }
}

function checkStep(old, info, fields, revision, errors) {
  const prior = markdown(old.text);
  checkAgreement(prior, info, true, errors);
  if (!revision?.endsWith('/' + old.path))
    errors.push('Паспорт — неверная ссылка на редакцию плана');
  const current = fields.get('ID шага');
  const blocks = (sections) =>
    new Map(
      (sections.find((p) => p.title.startsWith('18. '))?.body ?? '')
        .split(/^### /m)
        .slice(1)
        .map((block) => [ids(block.split('\n')[0], 'ST')[0], block]),
    );
  const before = blocks(prior);
  for (const [id, card] of blocks(info.sections)) {
    if (id === current || card === before.get(id)) continue;
    // Можно подтвердить слияние предшественника, сохранив уже внесённые факты.
    const normalize = (body) =>
      body
        ?.replace(/^(Ветка `[^`\n]+`, ).*$/gm, '$1')
        .replace(/^(- (?:Слияние|Проверенная редакция) — ).*$/gm, '$1');
    if (info.steps.get(id)?.status !== 'Merged' || normalize(card) !== normalize(before.get(id)))
      errors.push('Раздел 18 — изменены факты другого шага ' + id);
  }
}

function checkTransition(info, basePlan, fields, errors) {
  const prior = markdown(basePlan);
  const old = passport(
    prior[0].body + '\n' + (prior.find((p) => p.title.startsWith('1. '))?.body ?? ''),
  );
  const from = (old.get('Статус') ?? old.get('Состояние работы') ?? '').split(' ')[0];
  const transition = from + ' → ' + info.status;
  if (
    !allowed(from, info.status) ||
    !fields.get('Переход')?.startsWith(transition) ||
    !/\p{L}/u.test(fields.get('Переход')?.slice(transition.length) ?? '') ||
    !info.parts[23].includes(transition)
  )
    errors.push('Паспорт — недопустимый переход ' + transition);
  if (
    !/\]\([^)]+\)/.test(fields.get('Подтверждения') ?? '') ||
    !/\]\([^)]+\)/.test(info.parts[23]) ||
    !/факт|итог|подтвержд/i.test(info.parts[24])
  )
    errors.push('Раздел 23 — нужны основание и подтверждения перехода из разделов 23–24');
  if (info.status === 'verifying') {
    const open = ids(info.parts[23], 'CHECK');
    for (const id of open)
      if (!info.checks.includes(id)) errors.push('Раздел 23 — неизвестный ' + id);
    for (const id of info.openChecks) {
      const line = info.parts[23].split('\n').find((row) => ids(row, 'CHECK').includes(id)) ?? '';
      const owner = line
        .slice(line.indexOf(id) + id.length)
        .split(/\d{4}-\d\d-\d\d/)[0]
        .replace(/CHECK-\d+|(?:^| )до\s*$/g, '');
      if (!/\d{4}-\d\d-\d\d/.test(line) || !/\p{L}{2,}/u.test(owner))
        errors.push('Раздел 23 — укажите владельца и срок для ' + id);
    }
    if (!info.openChecks.length) errors.push('Раздел 23 — укажите открытые проверки');
  }
  if (info.status === 'cancelled' && !/останов/i.test(info.parts[23]))
    errors.push('Раздел 23 — подтвердите остановку работы');
  checkAgreement(prior, info, false, errors);
}

// Сравниваем с базой и при корректировке. Слияние и историческую
// достоверность MR подтверждает поставщик данных о проекте.
function checkHistory(old, info, storage, stepId, errors) {
  const prior = inspectPlan({ plan: old.text, mode: 'draft' }, storage);
  const card = (plan, id) =>
    plan.sections
      .find((s) => s.title.startsWith('18. '))
      ?.raw.split(/^### /m)
      .slice(1)
      .find((block) => ids(block.split('\n')[0], 'ST')[0] === id)
      ?.trim();
  for (const prev of prior.steps.values()) {
    const step = info.steps.get(prev.id);
    if (!step) errors.push('Сохраните ID шага ' + prev.id + ' в истории плана');
    if (!['Merged', 'Retired'].includes(prev.status)) continue;
    if (
      step?.status !== prev.status ||
      step?.mr !== prev.mr ||
      card(prior, prev.id) !== card(info, prev.id)
    )
      errors.push(
        (prev.status === 'Merged'
          ? 'Изменена карточка слитого шага '
          : 'Изменена история снятого шага ') + prev.id,
      );
  }
  if (
    stepId &&
    (prior.status !== 'active' ||
      [prior, info].some(
        (data) =>
          !['Pending', 'In progress', 'InProgress', 'Review'].includes(
            data.steps.get(stepId)?.status,
          ),
      ))
  )
    errors.push('Шаг недоступен ' + stepId);
}

export function checkSnapshot(
  { changes, description, basePlan, preview },
  info,
  fields,
  operation,
  canonical,
  errors,
  storage,
) {
  const lifecycle = operation === 'lifecycle';
  if (lifecycle && !basePlan) errors.push('Для lifecycle нужен basePlan из базы сравнения');
  if (!changes) {
    if (lifecycle || preview) errors.push('Нужен полный снимок изменений');
    return;
  }
  const { before } = changes;
  const after = new Map(changes.after);
  if (preview) {
    if (before.has(canonical) && !after.has(canonical)) errors.push('Удалён файл описания');
    after.set(canonical, description);
  }
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter(
    (file) => before.get(file) !== after.get(file),
  );
  const rules = documentPaths(storage);
  const isDescription = (file) => /^[^/]+\/mr\//.test(rules.asset(file) ?? '');
  const descriptions = paths.filter(isDescription);
  if (
    descriptions.length !== 1 ||
    descriptions[0] !== canonical ||
    after.get(canonical) !== description
  )
    errors.push('Нужен ровно один добавленный или обновлённый файл описания ' + canonical);
  const previous = inventory(before, rules),
    current = inventory(after, rules);
  const mine = (plans) => [...plans.values()].filter((p) => p.id === info.planId);
  const [old] = mine(previous),
    [next] = mine(current);
  if (
    mine(previous).length > 1 ||
    mine(current).length !== 1 ||
    next?.text !== info.plan ||
    next?.slug !== info.slug ||
    next?.status !== (info.status === 'blocked' ? 'active' : info.status) ||
    (next?.owner.format === 'sdk') !== info.sdk
  )
    errors.push('ID плана — нужен единственный план по правильному пути и с тем же содержимым');
  const revision = fields.get('Редакция плана')?.match(/\]\(([^)]+)\)/)?.[1];
  if (
    next &&
    operation &&
    (!revision || posix.normalize(posix.join(posix.dirname(canonical), revision)) !== next.path)
  )
    errors.push('Паспорт — неверная ссылка на редакцию плана');
  if (
    operation === 'создание' &&
    (info.status !== 'active' || [...info.steps.values()].some((step) => step.status === 'Merged'))
  )
    errors.push('Нужен активный план без слияний при создании');
  if (old) checkHistory(old, info, storage, fields.get('ID шага'), errors);
  if (!operation && old) checkStep(old, info, fields, revision, errors);
  if ((operation === 'создание') === Boolean(old))
    errors.push('Операция не соответствует ID плана в базе');
  if (lifecycle) {
    if (!old || old.text !== basePlan) errors.push('basePlan не совпадает с базой сравнения');
    else checkTransition(info, basePlan, fields, errors);
  } else if (old && next && (old.status !== next.status || old.state !== next.state))
    errors.push('Смена статуса требует lifecycle');
  const integrationDocuments =
    operation && !lifecycle && next
      ? allowedIntegrationDocuments(
          paths,
          { plans: previous, plan: old, files: before },
          { plans: current, plan: next, files: after },
          changes.integrationDocumentsWithOtherModes,
          rules,
        )
      : [];
  const touched = new Set(integrationDocuments.length ? [info.planId] : []);
  for (const file of paths) {
    const mockup = rules.asset(file)?.match(/^([^/]+)\/mockups\//);
    for (const [files, plans] of [
      [before, previous],
      [after, current],
    ]) {
      if (!files.has(file)) continue;
      if (plans.has(file)) touched.add(plans.get(file).id);
      if (mockup) {
        const owners = [...plans.values()].filter(
          (p) => p.slug === mockup[1] && file.startsWith(p.owner.assets + '/'),
        );
        if (owners.length !== 1) errors.push('Не определён единственный владелец макета ' + file);
        else touched.add(owners[0].id);
      }
    }
    if (mockup && (!operation || lifecycle))
      errors.push('Нельзя менять макет ' + file + ' без корректировки плана');
    if (!operation || isDescription(file) || file === old?.path || file === next?.path) continue;
    if (allowedIndex(file, before.get(file), after.get(file), old?.path, next?.path)) continue;
    if (integrationDocuments.includes(file)) continue;
    if (
      lifecycle &&
      old &&
      next &&
      linkOnly(file, before.get(file), after.get(file), old.path, next.path)
    )
      continue;
    if (!lifecycle) {
      if (
        next &&
        file.startsWith(next.owner.assets + '/' + info.slug + '/') &&
        /\/(?:mockups|current|diagrams)\/.+\.(?:png|svg|jpe?g|webp|gif)$/i.test(file)
      )
        continue;
      if (
        rules.related(file) &&
        next &&
        info.plan.includes(posix.relative(posix.dirname(next.path), file))
      )
        continue;
    }
    errors.push('Недопустимый состав MR плана — ' + file);
  }
  if (touched.size !== 1 || !touched.has(info.planId))
    errors.push('Изменения должны относиться к одному ID плана из описания');
}
