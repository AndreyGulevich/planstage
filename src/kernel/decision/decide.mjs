import { done, outcome, publicEvidence } from './common.mjs'
import { authority, pendingOwner } from './authority.mjs'
import { execution } from './execution.mjs'
import { reservation } from './reservation.mjs'
import { checkReviews } from './review.mjs'
import { acceptanceContext } from './obligations.mjs'
import { assessment } from './acceptance.mjs'
import { deliveryDecision } from './delivery.mjs'

export { decisionPolicyDigest, decisionRevision } from './common.mjs'

const actions = ['implement', 'resume', 'claim', 'release', 'assign', 'readAssignment', 'write', 'review', 'verify', 'deliver', 'accept', 'complete', 'sync', 'link']

const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const list = (value, check) => value === undefined || Array.isArray(value) && value.every(check)
const id = value => typeof value === 'string' && value.trim().length > 0

function validPolicy(policy) {
  if (!record(policy) || ['execution', 'coordination', 'review', 'acceptance', 'delivery'].some(key =>
    policy[key] !== undefined && !record(policy[key]))) return false
  const { coordination: c = {}, review: r = {}, acceptance: a = {}, delivery: d = {}, execution: e = {} } = policy
  return (c.permissions === undefined || record(c.permissions) && Object.values(c.permissions).every(v => list(v, id))) &&
    list(r.groups, group => record(group) && Array.isArray(group.rules) && list(group.rules, record)) &&
    list(c.team, id) && list(c.coordinators, id) && list(r.rules, rule => record(rule) && list(rule.actions, id)) &&
    (!r.plan || record(r.plan)) && list(a.require, id) && list(a.approvals, record) &&
    list(d.witnesses, id) && list(d.jobs, id) && ['parallel', 'sequential'].includes(e.order ?? 'parallel')
}

/**
 * @param {{plan: object, action: string, unit?: string, subject?: import('../types.js').CoreAcceptanceSubject, planning?:object, actor?: object, policy?: object, facts?: object, now?: string}} input
 */
export function decide({ plan, action, unit, subject, planning, actor, policy = {}, facts = {}, now, [pendingOwner]: pending }) {
  let input = { plan, action, unit, actor, policy, facts, now, planning, [pendingOwner]: pending }
  if (action === 'accept') {
    try { input = acceptanceContext(input, { unit, subject }) }
    catch {
      const invalid = outcome(input)
      invalid.block('INVALID_SUBJECT', 'Неизвестный предмет приёмки')
      return invalid.finish()
    }
  }
  const out = outcome(input)
  if (!validPolicy(policy) || !record(facts)) {
    out.block('DECISION_INPUT', 'Недопустимый формат политики или наблюдений')
    return out.finish()
  }
  if (plan.units.some(u => u.id === 'plan')) out.block('INVALID_UNIT', 'ID plan зарезервирован для плана')
  if (!actions.includes(action)) out.block('INVALID_ACTION', 'Неизвестное действие')
  const c = authority(input, out)
  const lineage = execution(input, out)
  const allocation = reservation(input, out, c, lineage)
  checkReviews(input, out)
  // Один проверяющий может голосовать и за ревью, и за приёмку.
  const reviews = action === 'complete' ? out.used.approvals.splice(0) : undefined
  assessment(input, out)
  if (action === 'accept' || action === 'complete') out.merge(deliveryDecision(input))
  if (action === 'deliver') {
    const rule = policy.delivery
    if (!rule || rule.strategy === 'none') out.block('DELIVERY_DISABLED', 'Не настроена поставка')
    else if (rule.strategy === 'manual') {
      if (!done(plan, unit)) out.block('IMPLEMENTATION_PENDING', 'Нет завершённого результата')
      if (rule.provider !== 'manual' || !actor?.id || rule.witnesses && !rule.witnesses.includes(actor.id)) {
        out.block('MANUAL_DENIED', 'Нет полномочий на ручное подтверждение')
      }
    } else out.need(facts.deliveryPermission, 'DELIVERY_PERMISSION', 'Нет подтверждения права на внешнюю поставку')
  }
  const coordination = { mode: c.mode, claimRequired: c.claimRequired, registry: c.registry }
  if (c.registry !== 'none') coordination.registryVersion = facts.registry?.version
  if (c.mode === 'single-owner' && facts.owner) {
    coordination.owner = facts.owner.id
    coordination.ownershipGeneration = facts.owner.ownershipGeneration ?? 1
  }
  return out.finish({ allocation, coordination, used: publicEvidence(out.used, reviews) })
}

export function assessmentDecision(input) {
  return decide({ ...input, action: input.action === 'complete' ? 'complete' : 'accept' })
}
export { evaluateOutcome } from './acceptance.mjs'
