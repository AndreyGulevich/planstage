import { current, own, text, validTime } from './common.mjs'
import { failure } from '../hash.mjs'

const sources = ['user', 'agent', 'gitlab', 'github', 'external']
const modes = ['full', 'impact', 'manual']

export function reviewImpact({ mode = 'full', changed = [], before, after, selection, minimum = [] }) {
  const full = { version: 1, status: 'READY', reasons: [], subjects: ['plan'] }
  if (!modes.includes(mode)) return failure('REVIEW_MODE')
  if (before?.externalUnknown || after?.externalUnknown) return failure('EXTERNAL_IMPACT', 'UNKNOWN')
  if (!changed.length) return { ...full, subjects: [...minimum] }
  if (mode === 'full' || changed.some(s => ['goal', 'scope', 'policy', 'plan'].includes(s))) return full
  if (mode === 'manual') {
    if (!selection || selection.authorized == null) return failure('SELECTION_REQUIRED', 'UNKNOWN')
    if (!selection.authorized || !text(selection.reason) || !selection.subjects?.length) return failure('INVALID_SELECTION')
    return { ...full, subjects: [...new Set([...minimum, ...selection.subjects])] }
  }
  if (before?.complete !== true || after?.complete !== true || !Array.isArray(before.edges) || !Array.isArray(after.edges)) return full
  const edges = [...before.edges, ...after.edges]
  const affected = new Set([...minimum, ...changed])
  for (const id of affected) for (const [from, to] of edges) if (id === from) affected.add(to)
  return { ...full, subjects: [...affected] }
}

function verifyRecord(record, rule, input, out, subject) {
  const { facts, now } = input
  const revision = own(facts.subjectRevisions, subject) ?? out.revision
  if (!current(record, now, out, 'APPROVAL_INVALID', subject)) return false
  if (record.revision !== revision || record.policyDigest !== out.policyDigest) {
    out.block('APPROVAL_STALE', 'Согласована другая редакция или политика', subject)
    return false
  }
  out.need(record.authorized, 'APPROVAL_AUTHORITY', 'Не подтверждены полномочия проверяющего', subject)
  out.need(record.decision === 'approved', 'APPROVAL_REJECTED', 'Предмет не согласован', subject)
  if (!text(record.id)) out.unknown('APPROVER', 'Не установлен проверяющий', subject)
  if (record.remarks?.some(item => item.required && !item.resolved)) out.block('OPEN_REMARK', 'Не снято обязательное замечание', subject)
  if (rule.independent) {
    const authors = own(facts.subjectAuthors, subject) ?? facts.authors
    if (!Array.isArray(authors) || facts.authorsComplete === false) out.unknown('AUTHORS_UNKNOWN', 'Неизвестны все авторы', subject)
    else if (authors.includes(record.id) || authors.includes(record.principal)) out.block('SELF_APPROVAL', 'Автор не является независимым проверяющим', subject)
    out.need(record.independent, 'INDEPENDENCE', 'Не доказана независимость проверяющего', subject)
  }
  if (rule.requireMerge) for (const field of ['merged', 'inBase', 'mergeVerified']) {
    out.need(record[field], 'MERGE_REQUIRED', 'Нужно подтверждение слияния точной редакции в выбранную базу', subject)
  }
  if (record.source === 'agent') out.need(record.reportVerified, 'AGENT_REPORT', 'Нет проверенного отчёта агента', subject)
  if (rule.after) {
    const prior = facts.reviews?.find(r => r.id === rule.after && r.decision === 'approved' && !r.revoked)
    out.need(validTime(prior?.at) && validTime(record.at) ? Date.parse(prior.at) < Date.parse(record.at) : undefined,
      'REVIEW_ORDER', 'Не подтверждён порядок согласования', subject)
  }
  return true
}

export function quorum(input, out, rule, records) {
  const allowed = rule.sources ?? (rule.source ? [rule.source] : [])
  const target = rule.subject ?? 'plan'
  const minimum = rule.quorum ?? 1
  if (!Array.isArray(allowed) || !allowed.length || !allowed.every(s => sources.includes(s)) ||
      !Number.isSafeInteger(minimum) || minimum < 1) return out.block('QUORUM_POLICY', 'Неверное правило согласования', target)
  if (!Array.isArray(records)) return (records === null ? out.block : out.unknown)('APPROVAL_REQUIRED', 'Нет списка согласований', target)
  const people = new Set()
  let unavailable = rule.acceptance ? input.facts.approvalsComplete === false : input.facts.reviewsComplete === false
  if (unavailable) out.unknown('APPROVAL_INCOMPLETE', 'Получена только часть согласований', target)
  for (const record of records) {
    if (record.subject !== target || !allowed.includes(record.source) || record.superseded || (rule.type && record.type !== rule.type)) continue
    if (rule.acceptance && input.facts.result != null && record.result !== input.facts.result) {
      out.block('RESULT_CHANGED', 'Согласован другой результат', target)
    }
    if (record.unavailable) unavailable = true
    if (verifyRecord(record, rule, input, out, target)) people.add(record.principal ?? record.id)
  }
  if (people.size < minimum && !unavailable) out.block('QUORUM_MISSING', 'Недостаточно разных проверяющих', target)
}

export function checkReviews(input, out, lineage) {
  const { policy, action, unit, facts } = input
  const final = action === 'accept' || action === 'complete'
  if (!(final || ['implement', 'resume', 'claim', 'deliver'].includes(action) || action === 'write' && unit != null)) return
  const review = policy.review ?? {}
  if (!modes.includes(review.mode ?? 'full')) out.block('REVIEW_MODE', 'Неизвестный режим ревью')
  const rules = [...(review.rules ?? [])]
  if (review.plan?.required) rules.push({ ...review.plan, subject: 'plan' })
  if ((review.required || final && policy.acceptance?.require?.includes('review')) && !rules.length) {
    out.block('REVIEW_POLICY', 'Нет правил обязательного ревью')
  }
  for (const rule of rules) {
    if (rule.required === false || rule.actions && !rule.actions.includes(action)) continue
    if (!final && !rule.actions && ['code', 'compliance', 'acceptance'].includes(rule.type)) continue
    if (unit != null && rule.subject && rule.subject !== 'plan' &&
        input.plan.units.some(u => u.id === rule.subject) && !lineage.some(u => u.id === rule.subject)) continue
    quorum(input, out, rule, facts.reviews)
  }
}
