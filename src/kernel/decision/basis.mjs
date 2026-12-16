import { digest } from '../hash.mjs'
import { own } from './common.mjs'
import { deliveryDecision } from './delivery.mjs'
import { resultRevision } from './result.mjs'
import { requiredReviews } from './review.mjs'

const pick = (record, keys) => Object.fromEntries(keys.filter(k => own(record, k) != null).map(k => [k, record[k]]))
const link = ['id', 'source', 'target', 'input', 'output', 'revision', 'author', 'units', 'part', 'position',
  'observedAt', 'expiresAt', 'authorized', 'checksum', 'policyDigest', 'generation', 'server']

export function buildBasis(ctx, decision) {
  const { facts, policy } = ctx
  const required = new Set(policy.acceptance?.require ?? [])
  required.add('implementation')
  if (policy.checks?.verifyImplementation) required.add('verification')
  if (facts.checkSelection?.selected?.some(c => c.required)) required.add('checks')
  if (requiredReviews(ctx, 'complete').groups.length) required.add('review')
  const delivery = deliveryDecision(ctx)
  if (delivery.applicable) required.add('delivery')
  const evidence = decision.used
  const approvals = evidence.approvals
  const exceptions = evidence.exceptions
  const deliveries = (delivery.selected ?? []).map(({ id, target }) => {
    const record = facts.deliveries.find(r => !r.superseded && r.id === id && r.target === target)
    return pick(record, record.source === 'git' ? link.filter(k => k !== 'observedAt') : link)
  })
  const conditions = [...required].map(condition => {
    const exception = exceptions.find(e => e.condition === condition)
    if (exception) return { condition, exception: exception.id }
    const fields = condition === 'deployment' ? [...link, 'version', 'environment'] :
      condition === 'release' ? [...link, 'version'] : link
    const proof = pick(own(facts, condition), fields)
    const checks = condition === 'checks' ? facts.checkEvidence?.filter(e =>
      facts.checkSelection.selected.some(row => row.required && row.id === e.id)) : undefined
    return { condition, ...proof, checks }
  })
  const scope = ctx.acceptanceScope ?? { kind: 'plan', id: ctx.plan.id }
  const data = { version: 1, scope, result: resultRevision(ctx, scope) ?? undefined, conditions, approvals, exceptions, deliveries,
    measurements: decision.measurements, workspace: ctx.workspace?.basis ?? [] }
  return { ...data, checksum: digest(data) }
}

export function validBasis(basis) {
  if (basis === undefined) return true
  if (basis?.version !== 1) return false
  const { checksum, ...data } = basis
  return digest(data) === checksum && ['conditions', 'approvals', 'exceptions', 'deliveries', 'workspace']
    .every(k => Array.isArray(data[k]))
}
