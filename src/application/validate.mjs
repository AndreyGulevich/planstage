import { localFinal } from '../providers/local.mjs';
import { posix } from 'node:path';
import { inspectContractLinks, contractProblem } from '../validation/contracts.mjs';
import { ids, inspectWithSeries } from '../validation/plan.mjs';
import { rebuild } from '../markdown/derived.mjs';
import { parseDocument } from '../markdown/parser.mjs';
import { safe, stat } from '../config/roots.mjs';
import { read } from '../storage/transactions.mjs';

export function diagnostic(message) {
  return {
    message,
    id: ids(message)[0],
    section: message.match(/^Раздел (\d+)/)?.[1],
    fix: 'Проверьте исходные поля и повторите validate.',
  };
}
export function validate(config, plan, options = {}, verifiedRemovals = new Set(), series = new Set()) {
  const { root } = config;
  const { mode, stage: stageId, base = config.base } = options;
  if (
    !['draft', 'review', 'stage', 'final'].includes(mode) ||
    (mode === 'stage') !== Boolean(stageId)
  )
    throw Error('Укажите --mode, для stage также --stage ST-ID');
  const info = inspectWithSeries({ plan: plan.text, mode, stageId }, config, series);
  const { errors, pending, totals } = info;
  const warnings = [];
  const contracts = config.local
    ? localFinal(config, plan, info, mode)
    : inspectContractLinks(root, info.contracts, {
        verifyRemoval: options.verifyRemoval,
        ref: base,
      });
  errors.push(...contracts.filter((row) => row.status !== 'verified' && !(row.iid && verifiedRemovals.has(row.iid))).map(contractProblem));
  if (/<!-- (?:source|plan):/.test(plan.text)) {
    try {
      if (rebuild(plan.text, false, config) !== plan.text)
        errors.push('Обновите вычисляемые области из карточек.');
    } catch (e) {
      errors.push(e.message);
    }
  }
  for (const s of info.steps.values()) {
    if (['Group', 'Retired'].includes(s.status)) continue;
    const total = s.fact?.[2] ?? s.total;
    if (total > 350 && total <= 400)
      warnings.push('Раздел 17 — ' + s.id + ' близок к пределу 400, осталось ' + (400 - total));
    if (s.id === stageId && s.status === 'Blocked')
      errors.push('Раздел 17 — шаг заблокирован ' + s.id);
  }
  for (const [section, item] of info.sections.entries()) {
    for (const url of [...item.images, ...parseDocument(item.raw).urls]) {
      if (!url || /^(?:https?:|mailto:|tel:)/i.test(url)) continue;
      const [file, fragment] = url.split('#');
      const path = file
        ? posix
            .join(posix.dirname(plan.path), decodeURIComponent(file.split('?')[0]))
            .replace(/\/$/, '')
        : plan.path;
      // При предпросмотре и восстановлении целевого файла ещё может не быть.
      const self = path === plan.path && options.preview === true;
      const target = self ? undefined : stat(safe(root, path));
      if (
        (!self && (!target || (item.images.includes(url) && !target.isFile()))) ||
        (fragment &&
          /\.md$/i.test(path) &&
          !parseDocument(self ? plan.text : read(root, path)).anchors.has(decodeURIComponent(fragment)))
      ) {
        (mode === 'draft' ? pending : errors).push(
          'Раздел ' + section + ' — проверьте ссылку ' + url,
        );
      }
    }
  }
  return {
    id: plan.id,
    revision: plan.revision,
    gitlab: 'unknown',
    mode,
    totals,
    ...(contracts.length ? { contracts } : {}),
    errors: errors.map(diagnostic),
    warnings: warnings.map(diagnostic),
    pending: pending.map(diagnostic),
  };
}
