import { intentOf } from '../hash.mjs'
import { acceptanceScope, acceptanceUnit, requestScope, descendants, scopeIds, outcome, requiredWork } from './common.mjs'
import { planChecks } from '../checks.mjs'
import { prerequisites } from './execution.mjs'

/**
 * @param {import('../types.js').CorePlan} plan
 * @param {{unit?:string,subject?:import('../types.js').CoreAcceptanceSubject}} request
 * @returns {import('../types.js').CoreAcceptanceSubject & {units:string[],checks:string[],revision:string}}
 */
export function resolveAcceptanceSubject(plan, { unit, subject } = {}) {
  const scope = requestScope(plan, { unit, subject })
  const delta = scope.kind === 'requirement' ? plan.requirements.find(d => d.id === scope.id) : undefined
  const roots = delta ? delta.units : [acceptanceUnit(scope)]
  if (delta && (!Array.isArray(roots) || !roots.length ||
      roots.some(id => !['task', 'stage'].includes(acceptanceScope(plan, id)?.kind)) ||
      !Array.isArray(delta.checks) || !delta.checks.length || delta.checks.some(id => !plan.checks.some(c => c.id === id)))) {
    throw Error('INVALID_SUBJECT')
  }
  const units = [...new Set(roots.flatMap(id => descendants(plan, id).map(u => u.id)))]
  const relevant = withAncestors(plan, units)
  const checks = new Set(delta?.checks ?? [])
  for (const c of plan.checks ?? []) if (!c.unit || relevant.has(c.unit)) checks.add(c.id)
  return { ...scope, units, checks: [...checks], revision: intentOf(plan) }
}

export function withAncestors(plan, units) {
  const relevant = new Set(units)
  const parents = new Map(plan.units.map(u => [u.id, u.parent]))
  for (const id of relevant) if (parents.get(id)) relevant.add(parents.get(id))
  return relevant
}

export function acceptanceContext(input, request) {
  const subject = resolveAcceptanceSubject(input.plan, request)
  const { kind, id } = subject
  const unit = acceptanceUnit(subject)
  const relevant = kind === 'plan' ? undefined : withAncestors(input.plan, subject.units)
  return { ...input, unit, acceptanceScope: { kind, id }, acceptanceSubject: subject, relevant }
}

export function checkObligations({ policy, plan, unit, selection, coverage, analysis, relevant, acceptanceSubject }) {
  if (!selection && policy.checks) selection = planChecks({ plan, checks: plan.checks, rules: policy.checks.rules,
    mode: 'final', policy: policy.checks.policy, analysis })
  if (unit && !relevant) relevant = scopeIds(plan, unit)
  const applies = row => !relevant || !row.unit || relevant.has(row.unit) || acceptanceSubject?.checks.includes(row.id)
  const required = new Set()
  for (const row of plan.checks ?? []) if (row.required !== false && applies(row)) required.add(row.id)
  for (const row of Array.isArray(policy.checks?.rules) ? policy.checks.rules : []) if (row?.required && applies(row)) required.add(row.id)
  for (const delta of plan.requirements ?? []) if (delta.operation === 'REMOVED' && (!relevant || delta.units.some(id => relevant.has(id)))) required.add(delta.absenceCheck)
  for (const row of selection?.selected ?? []) if (row.required && applies(row)) required.add(row.id)
  const result = selection?.status && selection.status !== 'READY' ? selection : required.size ? coverage : undefined
  if (result === coverage && Array.isArray(coverage?.passed)) {
    const covered = new Set(coverage.passed)
    if (coverage.status !== 'READY') for (const reason of coverage.reasons ?? []) covered.add(reason.target)
    if ([...required].some(id => !covered.has(id))) return {
      version: 1, status: coverage.status === 'BLOCKED' ? 'BLOCKED' : 'UNKNOWN', required: [...required],
      reasons: [...(coverage.reasons ?? []).map(r => ({ ...r, status: r.status ?? coverage.status })),
        { status: 'UNKNOWN', code: 'CHECK_REQUIRED', message: 'Не подтверждены обязательные проверки' }]
    }
  }
  const status = result?.status ?? (required.size ? 'UNKNOWN' : 'READY')
  const reasons = result?.reasons?.length ? result.reasons : status === 'READY' ? [] :
    [{ code: 'CHECK_REQUIRED', message: 'Не подтверждены обязательные проверки' }]
  return { version: 1, status, required: [...required], reasons: reasons.map(r => ({ ...r, status: r.status ?? status })) }
}

export function resultObligations(ctx, unit = ctx.unit) {
  const out = outcome({ ...ctx, unit })
  // Текущий допуск пересчитывается и для уже записанного голоса.
  const workspace = ctx.workspaceFor?.({ action: 'accept', subject: ctx.acceptanceScope })
  if (workspace) out.merge({ reasons: workspace.reasons.map(reason => ({
    ...reason, status: reason.unknown ? 'UNKNOWN' : 'BLOCKED'
  })) })
  const results = []
  const selected = ctx.relevant && new Set(ctx.acceptanceSubject.units)
  const checked = new Set()
  const { required, emptyGroups } = requiredWork(ctx.plan, unit)
  for (const group of emptyGroups) {
    if (!selected || selected.has(group.id)) out.block('GROUP_EMPTY', 'Нет обязательного результата', group.id)
  }
  for (const leaf of required) {
    if (selected && !selected.has(leaf.id)) continue
    let item = leaf
    const before = out.reasons.length
    while (item && !checked.has(item.id)) {
      checked.add(item.id)
      prerequisites(ctx, item, out)
      item = ctx.plan.units.find(u => u.id === item.parent)
    }
    results.push({ id: leaf.id, implemented: leaf.progress === 'done',
      reasons: out.reasons.slice(before) })
  }
  return out.finish({ results })
}

// Всегда считаем полный набор. Область конкретного запуска отфильтровывает
// исполнителей, но не изменяет обязательств перед приёмкой.
export function coverageObligations(plan) {
  const { graph, obligations } = plan.effective
  const { policy } = graph.settings.checks
  const checks = obligations.checks.map(check => ({ ...check }))
  const experiments = (plan.prepared ?? plan.preparation)?.experiments ?? []
  for (const experiment of experiments) for (const { check, unit } of experiment.cases) {
    if (!check) {
      // Единственное наблюдение задачи без записи в checks[].
      if (checks.some(c => c.unit === unit && c.required)) return {
        status: 'BLOCKED', reasons: [{code:'QUESTION_EXPERIMENT', message:experiment.question}]
      }
      checks.push({ id: 'question:'+experiment.question, unit, required: true, type: 'manual' })
    } else {
      const row = checks.find(c => c.id === check)
      if (!row) return { status: 'BLOCKED', reasons: [{code:'CHECK_REQUIRED', message:check}] }
      row.required = true
    }
  }
  const analysis = plan.facts?.analysis
  const selection = planChecks({ plan: { ...graph, requirements: graph.requirements?.filter(d =>
    d.operation !== 'REMOVED' || d.absenceCheck) }, checks, policy, analysis })
  return { ...selection, experiments }
}
