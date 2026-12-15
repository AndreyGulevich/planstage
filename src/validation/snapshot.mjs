import { revision } from "../markdown/entities.mjs";
import { baseline } from "../storage/source.mjs";
import { git } from "../git/snapshot.mjs";
import { assemble, readPlan } from "../markdown/directory.js";
import { marker, folder } from "../markdown/render.js";
import { isDeepStrictEqual } from "node:util";
import { verifyClosure } from "../application/complete.js";
import { readHeader, withoutOwnerId } from "../core/diagnostics.js";
import { allowed, changeStatus } from "../core/lifecycle.js";
import { redirect } from "../storage/links.mjs";
import { describe, planRecord } from "../storage/catalog.js";
import { posix } from 'node:path';
import { parseDocument, markdown, passport } from '../markdown/parser.mjs';
import { evidence, ids, inspectPlan } from './plan.mjs';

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
  for (const [path, body] of files) {
    const owner = rules.owner(path);
    if (!owner) continue;
    const match =
      /^(active|verifying|completed|cancelled)\/(?!README\.md$|_)(?:\d{4}-\d\d-\d\d-)?([^/]+)\.md$/.exec(
        path.slice(owner.dir.length + 1),
      );
    if (!match) continue;
    const prefix = folder(path) + "/";
    const parts = body.startsWith(marker) ? new Map([...files].filter(([name]) =>
      name === path || name.startsWith(prefix) && !name.startsWith(prefix+"assets/"))) : undefined;
    const text = parts ? assemble(path,parts) : body;
    const plan = planRecord(path, text, owner.dir, match[1]);
    if (plan.feature)
      plans.set(path, {
        parts, id: plan.id,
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

// План без строк «Протокол ожидается» сохраняет исходные инструкции.
// Дописывать результаты можно только в конец 18.6 для перечисленных там CHECK.
function withoutAppendedResults(raw) {
  if (!/^CHECK-\d+(?:\.\d+)?\. Пройдено, /m.test(raw)) return raw;
  const headings = parseDocument(raw).sections;
  for (let i = headings.length - 1; i >= 0; i--) {
    const { start, depth } = headings[i];
    if (depth !== 4 || !raw.startsWith('#### 18.6.', start)) continue;
    const field = raw.slice(start, headings[i + 1]?.start).trimEnd();
    const lines = field.split('\n');
    const results = new Set();
    while (lines.length > 1) {
      const line = lines.at(-1);
      const id = /^(CHECK-\d+(?:\.\d+)?)\. Пройдено, /.exec(line)?.[1];
      if (!id || results.has(id) || ids(line, 'CHECK').length !== 1 ||
          !evidence(line, [id]) || !parseDocument(line).urls.length) break;
      results.add(id);
      lines.pop();
    }
    const instructions = lines.join('\n');
    if (!results.size || /^CHECK-\d/m.test(instructions)) continue;
    const listed = new Set(ids(lines.slice(1).join('\n'), 'CHECK'));
    if ([...results].every(id => listed.has(id)))
      raw = raw.slice(0, start) + instructions.trimEnd() + raw.slice(start + field.length);
  }
  return raw;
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
      if (n === 18 && implementation) raw = withoutAppendedResults(raw);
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
    if (!['Merged','Committed'].includes(info.steps.get(id)?.status) || normalize(card) !== normalize(before.get(id)))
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

// При оформлении корректировки в паспорте можно зафиксировать MR и SHA
// ранее принятого плана. Их подлинность проверяет поставщик GitLab.
export function ownerTransfer(before, after, format) {
  try {
    const prior = readHeader(before,format), next = readHeader(after,format);
    if (prior.schemaVersion !== 4 || next.schemaVersion !== 4 || !prior.composition.ownership ||
        !next.composition.ownership || prior.composition.ownership.owner === next.composition.ownership.owner)
      return false;
    const old = withoutOwnerId(before), updated = withoutOwnerId(after);
    if (old === updated) return true;
    const planning = /^\| Планирование \| ([^|\r\n]+) \|$/gm;
    const [a, extra] = old.matchAll(planning), [b, another] = updated.matchAll(planning);
    if (!a || !b || extra || another) return false;
    const refs = b[1].match(/!\d+\b/g) ?? [];
    const iid = Number(refs[0]?.slice(1));
    if (refs.length !== 1 || !Number.isSafeInteger(iid) || iid < 1 ||
        b[1].match(/\b[a-f0-9]{40}\b/g)?.length !== 1) return false;
    const branch = value => value.split(/[\s\x60,]/).find(Boolean);
    return branch(a[1]) === branch(b[1]) && old.replace(planning, () => b[0]) === updated &&
      markdown(updated)[1]?.body.includes(b[0]) === true;
  } catch {
    return false;
  }
}

// Сравниваем с базой и при корректировке. Слияние и историческую
// достоверность MR подтверждает поставщик данных о проекте.
function checkHistory(old, info, storage, stepId, errors, transfer) {
  const prior = inspectPlan({ plan: old.text, mode: 'draft' }, storage);
  if (!isDeepStrictEqual(prior.ownership,info.ownership) &&
      (!transfer || !ownerTransfer(old.text,info.plan,storage.format)))
    errors.push("Владельца можно передать только отдельной корректировкой плана");
  if (!isDeepStrictEqual(prior.strategy, info.strategy)) {
    const started = [...prior.steps.values()].some(s => !['Pending','Group'].includes(s.status) || /!\d+|[a-f0-9]{40}/.test(s.mr));
    if (started || stepId || storage.hooks?.unstarted?.({
      id:old.id, path:old.path, strategy:prior.strategy, planning:prior.planning,
    }) !== true) errors.push('Смена стратегии требует подтверждения отсутствия начатых этапов в обеих ветках и открытых MR');
  }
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
    if (!['Merged', 'Committed', 'Retired'].includes(prev.status)) continue;
    if (
      step?.status !== prev.status ||
      step?.mr !== prev.mr ||
      card(prior, prev.id) !== card(info, prev.id)
    )
      errors.push(
        (prev.status !== 'Retired'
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

// Проверенный перенос фиксирует исходную редакцию. Если до согласования
// статус менялся, воспроизводим только штатные переходы по первой линии Git.
export function matchesTransition(storage, entry, base, path, text) {
  const verifying=path.replace('/active/','/verifying/');
  if (![path,verifying].includes(entry.path)) return false;
  if (entry.path===path && entry.revision===revision(text)) return true;
  const {root}=storage;
  const paths=[path,verifying,folder(path),folder(verifying)];
  const commits=git(root,['log','--first-parent','--format=%H',base,'--',
    ...paths.map(p=>':(literal)'+p)]).toString().trim().split('\n').filter(Boolean);
  let newer;
  for (const sha of commits) {
    const source=baseline(root,sha);
    const locations=[path,verifying].filter(p=>source.exists(p));
    if (locations.length!==1) return false;
    const file=locations[0];
    const body=readPlan(source,file,source.read(file));
    const {record,validStatus}=describe(file,body,entry.scope,posix.basename(posix.dirname(file)));
    if (!validStatus || record.id!==entry.id || !record.feature) return false;
    if (!newer && (file!==path || body!==text)) return false;
    if (newer && (newer.text!==body || newer.path!==file)) {
      const action={active:'resume',blocked:'block',verifying:'verify'}[newer.status];
      const section=markdown(newer.text).find(s=>s.title.startsWith('23. '));
      const match=section?.body.trim().match(/^(\d{4}-\d\d-\d\d) · [a-z]+ → [a-z]+ — ([^\r\n]+)/);
      if (!action || !match || !allowed(record.status,newer.status)) return false;
      let expected=changeStatus(storage,record,action,match[2],match[1]);
      if (file!==newer.path)
        expected=redirect(file,expected,file,newer.path,storage,undefined,source.read(file).startsWith(marker));
      if (expected!==newer.text) return false;
    }
    if (entry.path===file && entry.revision===revision(body)) return true;
    newer=record;
  }
  return false;
}

export function firstApproval(storage, old, base) {
  if (!old || !/^[a-f0-9]{40}$/.test(base)) return false;
  const scope = [...storage.owners].find(([,owner]) => owner === old.owner)?.[0];
  const {id,path,text} = old;
  const record = storage.hooks?.transition?.({id,scope,path,base});
  if (!scope || record?.firstApproval !== true || record.id !== id || record.path !== path ||
      record.scope !== scope || !/^[a-f0-9]{64}$/.test(record.sourceRevision) ||
      Object.keys(record.history ?? {}).length || !matchesTransition(storage,record,base,path,text)) return false;
  const draft = inspectPlan({plan:text,mode:"draft"},storage);
  return draft.planId === id && !draft.errors.length && draft.status === "active" &&
    !/!\d+|\b[a-f0-9]{40}\b/.test(draft.planning+" "+draft.parts[18]) &&
    [...draft.steps.values()].every(s => ["Group","Pending"].includes(s.status));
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
    if (lifecycle || preview || operation === 'первое согласование') errors.push('Нужен полный снимок изменений');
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
    (info.status !== 'active' || [...info.steps.values()].some((step) => ['Merged','Committed'].includes(step.status)))
  )
    errors.push('Нужен активный план без слияний при создании');
  if (operation === "первое согласование" &&
      (!firstApproval(storage,old,changes.baseCommit) || old.path !== next?.path ||
       /!\d+|\b[a-f0-9]{40}\b/.test(info.planning+" "+info.parts[18]) ||
       [...info.steps.values()].some(s=>!["Pending","Group"].includes(s.status))))
    errors.push("Не подтверждено первое согласование перенесённого черновика");
  const single = storage.coordination?.mode === "single-owner";
  if (info.ownership && (!single || info.sdk))
    errors.push("Для владения планом требуется режим single-owner в проекте enterprise");
  if (operation === "создание" && single && !info.sdk && !info.ownership &&
      readHeader(info.plan,storage.format).schemaVersion === 4)
    errors.push("Укажите владельца нового плана");
  if (old) {
    const transfer = operation === "корректировка" && next?.path === old.path &&
      paths.every(path => path === canonical || path === old.path || (old.parts?.has(path) && next.parts?.has(path)));
    checkHistory(old, info, storage, fields.get('ID шага'), errors, transfer);
  }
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
  const receiptFiles = paths.filter(path => [...storage.owners.values()].some(o => path.startsWith(o.dir + '/receipts/')));
  let receipt;
  if (lifecycle && info.status === 'completed' && old && next) {
    const scope = [...storage.owners].find(([,owner]) => owner === next.owner)?.[0];
    try {
      if (old.owner !== next.owner || receiptFiles.length !== 1) throw Error('Нужен один новый протокол в области плана');
      receipt = verifyClosure(storage,scope,old,next,info.strategy,before,after,paths.filter(p=>p!==canonical),canonical);
    } catch (error) { errors.push(error.message); }
  } else if (receiptFiles.length) errors.push('Протокол допустим только при завершении плана');
  const touched = new Set(integrationDocuments.length ? [info.planId] : []);
  for (const file of paths) {
    const mockup = rules.asset(file)?.match(/^([^/]+)\/mockups\//);
    for (const [files, plans] of [
      [before, previous],
      [after, current],
    ]) {
      if (!files.has(file)) continue;
      if (plans.has(file)) touched.add(plans.get(file).id);
      for (const p of plans.values()) if (p.parts?.has(file)) touched.add(p.id);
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
    // complete создаёт первый указатель completed. Его точные байты уже связаны
    // с предварительным просмотром и полным перечнем изменений в verifyClosure.
    if (receipt && !before.has(file) && file === posix.dirname(next.path) + '/README.md') continue;
    if (receipt && [old,next].some(p=>p.parts && file.startsWith(folder(p.path)+'/assets/'))) continue;
    if (file === receipt || old?.parts?.has(file) || next?.parts?.has(file)) continue;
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
