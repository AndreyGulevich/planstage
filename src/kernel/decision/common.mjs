import { digest, intentOf } from '../hash.mjs'

export { digest as decisionPolicyDigest, intentOf as decisionRevision }

export const text = value => typeof value === 'string' && value.trim().length > 0
export const own = (map, key) => map && Object.hasOwn(map, key) ? map[key] : undefined
export const validTime = time => text(time) && Number.isFinite(Date.parse(time))
export const fresh = (record, now) => validTime(now) && validTime(record?.expiresAt) && Date.parse(record.expiresAt) > Date.parse(now)
export const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// Время последнего опроса проверяется при каждом решении. Только его сдвиг
// при том же доказательстве не требует повторного согласования.
export function evidenceInputs(facts) {
  if (!Array.isArray(facts.deliveries)) return facts
  const deliveries = facts.deliveries.map(record => {
    if (record?.source !== 'git' || !validTime(record.observedAt)) return record
    const { observedAt, ...fields } = record
    return fields
  })
  return { ...facts, deliveries }
}

export function outcome(input) {
  const { plan, action, actor, unit, facts = {}, policy = {} } = input
  const revision = intentOf(plan)
  const policyDigest = digest(policy)
  const reasons = []
  const warnings = []
  const subject = { project: plan.project, plan: plan.id, generation: plan.generation, unit: unit ?? null }
  const block = (code, message, target = unit) => reasons.push({ status: 'BLOCKED', code, message, target })
  const unknown = (code, message, target = unit) => reasons.push({ status: 'UNKNOWN', code, message, target })
  const warn = (code, message, target = unit) => warnings.push({ code, message, target })
  const need = (condition, code, message, target) => {
    if (condition !== true) (condition == null ? unknown : block)(code, message, target)
  }
  const merge = result => {
    reasons.push(...result.reasons)
    warnings.push(...(result.warnings ?? []))
  }
  function finish(extra = {}) {
    const status = reasons.some(r => r.status === 'BLOCKED') ? 'BLOCKED' : reasons.length ? 'UNKNOWN' : 'READY'
    const fingerprint = digest({ subject, action, actor, policyDigest, plan, facts: evidenceInputs(facts), status, reasons })
    return { version: 1, subject, action, unit, revision, policyDigest, status, reasons, warnings, fingerprint, ...extra }
  }
  return { revision, policyDigest, reasons, block, unknown, warn, need, merge, finish }
}

// null означает подтверждённое отсутствие, undefined — отсутствие наблюдения.
export function current(record, now, out, code, target) {
  if (!record || record.unavailable) {
    (record === null ? out.block : out.unknown)(code, 'Нет действующего подтверждения', target)
    return false
  }
  if (record.revoked || record.authorized === false || record.stale || record.replaced) {
    out.block(code, 'Подтверждение отозвано, устарело или выдано без полномочий', target)
    return false
  }
  if (record.expiresAt != null && !fresh(record, now)) {
    (validTime(now) ? out.block : out.unknown)(code, 'Срок действия не подтверждён', target)
    return false
  }
  return true
}

export function descendants(plan, unit) {
  if (unit == null) return plan.units
  const ids = new Set([unit])
  for (const id of ids) for (const child of plan.units) if (child.parent === id) ids.add(child.id)
  return plan.units.filter(item => ids.has(item.id))
}

export function leaves(plan, unit) {
  const parents = new Set(plan.units.map(u => u.parent))
  return descendants(plan, unit).filter(u => !parents.has(u.id))
}

export function done(plan, unit) {
  const required = leaves(plan, unit).filter(item => item.required !== false)
  return required.length > 0 && required.every(item => item.kind !== 'group' && item.progress === 'done')
}
