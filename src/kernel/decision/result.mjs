import { digest } from '../hash.mjs'
import { relatedUnits } from '../planning/preparation.mjs'
import { acceptanceScope } from './common.mjs'

// Входы частичной приёмки и ревью по влиянию. Удалённая связь остаётся
// значимой при пересмотре, новая тоже участвует в проверке прежнего голоса.
function area(plan, scope, graphs, minimum) {
  const subjects = new Set([scope.id])
  const roots = new Set()
  const checks = new Set()
  const edges = graphs.flatMap(g => g.edges ?? [])
  let ids
  // Внешняя связь может вести и к зависимости работы, и к её CHECK.
  // Расширяем область до тех пор, пока появляются новые входы.
  for (;;) {
    for (const id of subjects) {
      const delta = id === scope.id && scope.kind !== 'requirement' ? undefined :
        plan.requirements.find(d => d.id === id)
      if (delta) {
        for (const unit of delta.units) roots.add(unit)
        for (const check of delta.checks) checks.add(check)
      }
      if (id !== scope.id || !delta) roots.add(id)
      if (id !== scope.id) checks.add(id)
    }
    ids = new Set(relatedUnits(plan.units, [...roots]).map(u => u.id))
    for (const check of plan.checks) if (ids.has(check.unit)) checks.add(check.id)
    const relevant = id => subjects.has(id) || ids.has(id) || checks.has(id)
    if (subjects.has('plan') || minimum.some(id => id === 'plan' || relevant(id))) return () => true
    const size = subjects.size
    for (const [from, to] of edges) if (relevant(to)) subjects.add(from)
    if (size === subjects.size) break
  }
  return row => !row.unit || ids.has(row.unit) || checks.has(row.id)
}

// Без локального снимка (чистый decide) источником результата остаётся
// наблюдатель. null означает отсутствие отдельного результата, undefined —
// неизвестный обязательный вход. Дата, ID и исход запуска здесь не участвуют.
export function resultRevision({ plan, facts, policy }, subject, review = false) {
  const snapshot = facts.resultInputs
  if (!snapshot) return facts.result ?? null
  const graphs = review ? [facts.reviewGraph?.before, facts.reviewGraph?.after].filter(Boolean) : []
  if (!snapshot.complete || graphs.some(g => g.externalUnknown)) return
  const scope = acceptanceScope(plan, subject)
  const bounded = scope && scope.kind !== 'plan' && !graphs.some(g => g.complete === false)
  const minimum = review && policy.review?.mode === 'impact' ? policy.review.minimum ?? [] : []
  const applies = bounded ? area(plan, scope, graphs, minimum) : () => true
  const files = snapshot.files.filter(applies)
  const checks = snapshot.checks.filter(applies)
  if (files.some(row => !row.key) || checks.some(row => !row.key)) return
  if (!files.length && !checks.length) return facts.result ?? null
  return digest({ files, checks, result: facts.result })
}
