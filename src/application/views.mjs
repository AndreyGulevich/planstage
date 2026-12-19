import { rows } from '../markdown/sections.mjs';
import { confirmed, ids, inspectPlan } from '../validation/plan.mjs';
import { parseDocument } from '../markdown/parser.mjs';

export function availability(info, step, config, verifiedMerges = new Set()) {
  const blocked = step.deps.filter((id) => !verifiedMerges.has(id) && !confirmed(info, id));
  if (!config?.local && (!/!\d+/.test(info.planning) || !/\b[a-f0-9]{40}\b/.test(info.planning)))
    blocked.unshift('Нет записи о слиянии плана');
  if (info.status !== 'active') blocked.push(info.status);
  if (['Blocked', 'Group', 'Retired', 'Merged', 'Committed'].includes(step.status))
    blocked.push(step.status);
  return { available: !blocked.length, blocked };
}
export function summary(plan, short, config, inspected) {
  const { text, ...meta } = plan;
  if (!plan.feature)
    return { ...meta, next: 'Старый формат, используйте read. Запись недоступна.' };
  const info = inspected ?? inspectPlan({ plan: text, mode: 'draft' }, config);
  const stage = rows(info.parts[1]).find((r) => r[0] === 'Стадия работы')?.[1];
  const issues = [...info.errors, ...info.pending];
  const gaps = new Set(issues.map((s) => Number(s.match(/^Раздел (\d+)/)?.[1])).filter(Boolean));
  const steps = [...info.steps.values()]
    .filter((s) => !['Retired', 'Group', 'Merged', 'Committed'].includes(s.status))
    .map((s) => ({ id: s.id, ...availability(info, s, config) }));
  const next =
    issues[0] ??
    steps.find((s) => s.available)?.id ??
    steps[0]?.blocked.join(', ') ??
    'Проверьте итоговую приёмку';
  const result = { id: plan.id, revision: plan.revision, next, steps };
  return short
    ? result
    : {
        ...meta,
        ...result,
        stage,
        filled: 24 - gaps.size,
        current: steps.find((s) => info.steps.get(s.id).status === 'In progress')?.id,
        openChecks: info.openChecks,
        results: info.checks.filter((id) => !info.openChecks.includes(id)),
        missing: issues,
        external: config?.local
          ? 'Проверьте локальный коммит через readiness'
          : 'GitLab и CI не проверены',
      };
}

export function projectStage(plan, id, config) {
  if (!plan.feature) throw Error('Для выборки шага нужен план функции.');
  const info = inspectPlan({ plan: plan.text, mode: 'draft' }, config);
  const selected = info.steps.get(id);
  if (!selected) throw Error('Неизвестный шаг ' + id);
  const { screens, ...step } = selected;
  const chains = rows(info.parts[19]).filter((r) => r[4] === id);
  const linked = new Set([id, ...step.deps, ...chains.flat()]);
  const { sections } = parseDocument(plan.text);
  const links = sections.flatMap(({ start, aliases }) => {
    const heading = plan.text.slice(start, plan.text.indexOf('\n', start));
    const key = ids(heading.replace(/^#+\s+/, ''), 'IM|US|N?FR|UI|CHECK|ST')[0];
    return linked.has(key) ? [{ id: key, path: plan.path + '#' + aliases[0] }] : [];
  });
  const { next } = summary(plan, true, config, info);
  return {
    id: plan.id,
    path: plan.path,
    revision: plan.revision,
    next,
    gitlab: 'unknown',
    step: { ...step, screens: [...(screens ?? [])], ...availability(info, selected, config) },
    dependencies: step.deps.map((key) => ({
      id: key,
      status: info.steps.get(key)?.status ?? 'unknown',
      confirmed: Boolean(confirmed(info, key)),
    })),
    chains,
    files: rows(info.parts[12]).filter((r) => r[2] === id),
    impact: impact(info, id),
    links,
  };
}

export function card(body, id) {
  const kind = id.split('-')[0] + '-';
  return (
    body
      .split(/^### /m)
      .slice(1)
      .find((block) => ids(block.split('\n')[0]).find((key) => key.startsWith(kind)) === id)
      ?.trim() ?? ''
  );
}
export function impact(info, id) {
  const mapping = rows(info.parts[5])
    .filter((r) => r[0].startsWith('IM-') && (!id || ids(r[5], 'ST').includes(id)))
    .map(([key, why, who, behavior, result]) => ({ id: key, why, who, behavior, result }));
  const impact = info.parts[4]
    .split(/(?=^R-\d+)|(?<=\n)(?=\|\s*R-\d+)|(?<=\|\n)/m)
    .filter(
      (block) =>
        !id ||
        !/^(\|\s*)?R-\d+/.test(block) ||
        !ids(block, 'CHECK').length ||
        ids(block, 'CHECK').some((check) => info.steps.get(id)?.checks?.includes(check)),
    )
    .join('');
  return { mapping, impact };
}
export function view(plan, op, id, config) {
  const info = inspectPlan({ plan: plan.text, mode: 'draft' }, config);
  const meta = { id: plan.id, revision: plan.revision, gitlab: 'unknown' };
  if ((op === 'stage' || id) && !info.steps.has(id)) throw Error('Неизвестный шаг ' + id);
  if (op === 'impact') return { ...meta, ...impact(info, id) };
  const steps = [...info.steps.values()].map(({ screens, ...s }) => ({
    ...s,
    screens: [...(screens ?? [])],
    remaining: 400 - (s.fact?.[2] ?? s.total),
    ...availability(info, s, config),
  }));
  if (op === 'stage') {
    const step = steps.find((s) => s.id === id);
    const chains = rows(info.parts[19]).filter((r) => r[4] === id);
    const missing = inspectPlan(
      { plan: plan.text, mode: 'stage', stageId: id },
      config,
    ).errors.filter((s) => s.includes(id) || s.includes('слияни'));
    return {
      ...meta,
      ...step,
      card: card(info.parts[18], id),
      chains,
      files: rows(info.parts[12]).filter((r) => r.includes(id)),
      missing,
    };
  }
  const active = steps.filter((s) => s.status !== 'Retired');
  return {
    ...meta,
    steps: active,
    history: steps.filter((s) => s.status === 'Retired'),
    totals: info.totals,
    progress: {
      merged: active.filter((s) => confirmed(info, s.id)).length,
      total: info.totals.mrs,
    },
  };
}
