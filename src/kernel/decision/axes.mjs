import { done, leaves, outcome, own } from './common.mjs'
import { checkReviews, requiredReviews } from './review.mjs'
import { evidenceStatus } from './clients.mjs'
import { acceptanceOutcome } from './acceptance.mjs'
import { checkObligations } from './obligations.mjs'

export function statusAxes(ctx, delivery) {
  const { plan, planning, facts, policy, now } = ctx
  const axis = (state, source, applicable = true, known = true, observedAt = now) =>
    ({ state, source, applicable, known, observedAt })
  const applicable = requiredReviews(ctx, 'complete')
  const probe = outcome({ ...ctx, action: 'complete' })
  checkReviews({ ...ctx, action: 'complete' }, probe)
  const review = probe.finish()
  const reviewed = review.status === 'READY' && applicable.groups.length > 0
  const checks = checkObligations({ policy, plan, selection: facts.checkSelection, coverage: facts.checks })
  const testing = !!checks.required.length || checks.status !== 'READY' || !!policy.acceptance?.require?.includes('checks')
  const verified = testing && checks.status === 'READY' && facts.checks?.status === 'READY'
  const implemented = done(plan)
  const required = leaves(plan).filter(u => !u.retired && u.required !== false)
  const count = required.filter(u => u.kind !== 'group' && u.progress === 'done').length
  const progress = implemented ? 'done' : count ? 'partial' : plan.units.some(u => u.progress === 'in_progress') ? 'in_progress' : 'pending'
  const delivered = delivery.status === 'READY' && delivery.applicable === true
  const accepted = plan.status === 'completed' || plan.status === 'archived' && plan.archivedStatus === 'completed'
  const current = acceptanceOutcome(ctx, 'plan')
  const sync = planning.sync ?? []
  const axes = {
    plan: axis(plan.status, 'plan'),
    planning: axis(planning.status === 'READY' ? 'ready' : planning.nodes?.some(n => n.done) ? 'in_progress' : 'pending',
      'planning', true, planning.status !== 'UNKNOWN'),
    execution: { ...axis(progress, 'plan'), total: required.length, done: count },
    blocked: { ...axis(plan.units.some(u => u.blocked) ? 'blocked' : 'clear', 'plan'),
      units: plan.units.filter(u => u.blocked).map(u => u.id) },
    review: axis(reviewed ? 'approved' : review.reasons.some(r => r.code === 'APPROVAL_REJECTED') ? 'rejected' :
      review.reasons.some(r => r.code === 'APPROVAL_STALE') ? 'stale' : applicable.groups.length ? 'pending' : 'not_required',
    'reviews', Boolean(applicable.groups.length), review.status !== 'UNKNOWN'),
    checks: axis(verified ? 'passed' : checks.status === 'BLOCKED' ? 'failed' : checks.status === 'UNKNOWN' ? 'incomplete' : 'pending',
      'checks', testing, checks.status !== 'UNKNOWN'),
    delivery: axis(delivery.reverted ? 'reverted' : delivered ? 'delivered' : delivery.chosen?.length ? 'partial' : 'pending',
      policy.delivery?.provider ?? 'plan', delivery.applicable !== false, delivery.status !== 'UNKNOWN'),
    acceptance: { ...axis(accepted ? 'accepted' : current.reasons.some(r => r.code === 'APPROVAL_REJECTED') ? 'rejected' :
      current.status === 'READY' ? 'ready' : 'pending', 'acceptance', true, current.status !== 'UNKNOWN'), current: current.status },
    specifications: axis(!sync.length ? 'unchanged' : sync.every(r => r.state === 'synchronized') ? 'synced' :
      ctx.syncIssues?.size ? 'conflict' : 'pending', 'requirements', Boolean(sync.length),
    ![...(ctx.syncIssues?.values() ?? [])].some(v => v.status === 'UNKNOWN'))
  }
  for (const [flag, key] of [['released', 'release'], ['deployed', 'deployment']]) {
    const record = own(facts, key)
    const applies = Boolean(record || policy.acceptance?.require?.includes(key))
    const { status } = evidenceStatus(ctx, key, record)
    axes[flag] = axis(status === 'READY', record?.source ?? key, applies, status !== 'UNKNOWN', record?.observedAt)
  }
  for (const [flag, key, value] of [['implemented', 'execution', implemented], ['verified', 'checks', verified],
    ['reviewed', 'review', reviewed], ['delivered', 'delivery', delivered], ['accepted', 'acceptance', accepted]])
    axes[flag] = { ...axes[key], state: value }
  return axes
}
