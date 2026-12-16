import { done, own, outcome } from './common.mjs'

function checkSize({ facts, policy }, item, out) {
  const rule = policy.execution?.size?.[item.kind]
  if (!rule || rule.mode === 'off') return
  const sample = own(facts.sizes, item.id)
  if (sample) {
    const { added, deleted, complete, ambiguous, from, to, included, excluded } = sample
    const row = { unit: item.id, added, deleted, complete, ambiguous, from, to, included, excluded }
    out.measurements.push(Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)))
  }
  const warn = rule.mode === 'warn'
  const measured = [sample?.added, sample?.deleted].every(n => Number.isSafeInteger(n) && n >= 0)
  if (rule.mode === 'custom') {
    out.need(sample?.allowed, 'SIZE_CUSTOM', 'Решение анализатора размера не подтверждено', item.id)
  } else if (!['hard', 'warn'].includes(rule.mode) || !Number.isSafeInteger(rule.limit) || rule.limit < 0) {
    out.block('SIZE_POLICY', 'Некорректный предел размера')
  } else if (!measured || sample.complete === false || sample.ambiguous) {
    (warn ? out.warn : out.unknown)('SIZE_UNKNOWN', 'Нет точной разбивки размера изменения', item.id)
  } else if (sample.added + sample.deleted > rule.limit) {
    (warn ? out.warn : out.block)('SIZE_LIMIT', 'Размер превышает предел, требуется разделение', item.id)
  }
}

export function dependencyRule(policy, dep) {
  const id = typeof dep === 'string' ? dep : dep.id
  const condition = dep.condition ?? policy.execution?.dependency ?? 'done'
  return { id, condition }
}

export const ordersNext = item => !item.retired && item.required !== false

function dependency(input, item, dep, out) {
  const { plan, policy, facts } = input
  const { id, condition } = dependencyRule(policy, dep)
  if (id === item.id || !plan.units.some(u => u.id === id)) out.block('DEPENDENCY_INVALID', 'Неверная зависимость', id)
  else if (condition === 'done') out.need(done(plan, id), 'DEPENDENCY_PENDING', 'Не завершена зависимость', id)
  else out.need(own(own(facts.dependencies, id), condition), 'DEPENDENCY_CONDITION', 'Не подтверждён требуемый результат', id)
  return { id, condition }
}

export function dependencyRows(input, item) {
  if (!item.dependsOn?.length) return []
  const out = outcome(input)
  return item.dependsOn.map(dep => {
    const offset = out.reasons.length
    const edge = dependency(input, item, dep, out)
    const reasons = out.reasons.slice(offset)
    return { ...edge, status: reasons[0]?.status ?? 'READY', reasons }
  })
}

export function prerequisites(input, item, out) {
  const { plan, policy } = input
  for (const dep of item.dependsOn ?? []) dependency(input, item, dep, out)
  if (policy.execution?.order === 'sequential') {
    for (const sibling of plan.units) {
      if (sibling.id === item.id) break
      if (sibling.parent === item.parent && ordersNext(sibling) && !done(plan, sibling.id)) {
        out.block('ORDER', 'Не завершён предыдущий шаг', sibling.id)
      }
    }
  }
  checkSize(input, item, out)
}

export function execution(input, out) {
  const { plan, action, unit } = input
  const active = ['implement', 'claim', 'assign', 'resume', 'deliver', 'accept', 'complete'].includes(action) ||
    (action === 'write' && unit != null)
  const start = ['implement', 'resume', 'claim'].includes(action)
  if (active && plan.status !== 'active') out.block('PLAN_INACTIVE', 'План не активен')
  if (action === 'complete' && unit != null) out.block('PLAN_REQUIRED', 'Завершить можно только весь план')
  if ((start || action === 'assign' || (action === 'write' && unit != null)) && (plan.phase === 'verifying' || plan.executionRestricted)) {
    out.block('EXECUTION_RESTRICTED', 'Перед исполнением требуется корректировка плана')
  }
  if (plan.legacy?.draftsOnly && !(action === 'write' && plan.status === 'draft' && !unit)) out.block('DRAFTS_ONLY', 'Допустимы только черновики')
  if (unit == null) {
    if (start || ['release', 'assign'].includes(action)) out.block('UNIT_REQUIRED', 'Укажите единицу работы')
    return []
  }
  const lineage = []
  let id = unit
  while (id != null) {
    const item = plan.units.find(u => u.id === id)
    if (!item || lineage.includes(item)) {
      out.block('UNIT_INVALID', 'Неизвестная единица или цикл вложенности', id)
      break
    }
    lineage.push(item)
    if (item.retired && action !== 'release') out.block('UNIT_RETIRED', 'Единица снята с исполнения', id)
    const resume = action === 'resume' && item.id === unit
    if (resume && (!item.blocked || item.kind !== 'stage')) out.block('NOT_BLOCKED', 'Нужен приостановленный этап')
    if (item.blocked && active && !resume && !['assign', 'claim'].includes(action)) out.block('UNIT_BLOCKED', 'Этап приостановлен', id)
    if (start) prerequisites(input, item, out)
    id = item.parent
  }
  if (action === 'implement' && (lineage[0]?.kind === 'group' || lineage[0]?.progress === 'done')) {
    out.block('NO_WORK', 'Нет незавершённых задач')
  }
  return lineage
}
