import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { caseResult } from './run.mjs'

// Ожидания задаёт проверка. Клиент читает подготовленный снимок и не выбирает
// ни проверяемое действие, ни обязательные условия, ни ожидаемое решение.
const blocked = {
  'foreign-merge': 'DELIVERY_MISMATCH', revoked: 'DELIVERY_REVOKED', 'new-revision': 'DELIVERY_MISMATCH',
  'source-ci': 'JOB_REQUIRED', cancelled: 'JOB_REQUIRED', 'review-revoked': 'APPROVAL_INVALID',
  'review-stale': 'APPROVAL_INVALID', 'delegate-revoked': 'DELEGATION_DENIED'
}
const unknown = { partial: 'DELIVERY_INCOMPLETE', 'partial-jobs': 'JOB_UNKNOWN', offline: 'SOURCE_UNAVAILABLE' }
export const deliveryScenarios = Object.freeze(['plan', 'delegate', 'review', 'stage', 'group', 'incremental',
  'manual', 'direct', 'epic', 'squash', 'rebase', 'retry', ...Object.keys(blocked), ...Object.keys(unknown)])
const text = value => typeof value === 'string' && !!value.trim()
const services = ['github', 'gitlab']

function conditions({ source, actors, policy }, scenario, strategy) {
  const { server, target, jobs, change, groups, parts, epic } = policy
  const coordination = { mode: 'single-owner', identity: source, server, delegation: 'explicit' }
  const delivery = strategy === 'manual' ? { strategy, provider: 'manual', target, server, witnesses: [actors.owner] } :
    { strategy, provider: source, server, target, jobs, exactHead: true }
  if (strategy === 'group') delivery.groups = groups
  if (strategy === 'incremental') delivery.parts = parts
  if (scenario === 'epic') delivery.epic = epic
  const result = { coordination, delivery }
  if (scenario.startsWith('review')) result.review = { rules: [{ subject: { kind: 'change', id: change },
    type: 'code', source, independent: true, requireMerge: true }] }
  return structuredClone(result)
}

function exercised(scenario, snapshot, policy, actors) {
  const records = snapshot.deliveries?.records
  if (scenario === 'offline') return snapshot.deliveries === null
  if (!Array.isArray(records) || !records.length) return false
  const [first] = records
  const multiple = first.units?.length > 1
  const jobs = first.jobs ?? []
  switch (scenario) {
    case 'stage': return records.length > 1 && records.every(r => r.method === 'merge')
    case 'group': return multiple && policy.delivery.groups?.length > 0
    case 'incremental': return records.length > 1 && policy.delivery.parts?.length > 1
    case 'direct': case 'squash': case 'rebase': return first.method === scenario
    case 'plan': return records.length === 1 && multiple && first.method === 'merge'
    case 'epic': return text(policy.delivery.epic) && first.epic === policy.delivery.epic
    case 'retry': return jobs.some(old => old.superseded && (old.cancelled || old.passed === false) &&
      policy.delivery.jobs.includes(old.name) && old.revision === first.output)
    case 'cancelled': return jobs.some(job => job.cancelled && !job.superseded && job.revision === first.output &&
      policy.delivery.jobs.includes(job.name))
    case 'source-ci': return first.input !== first.output && jobs.some(job => job.passed === true &&
      job.revision === first.input && policy.delivery.jobs.includes(job.name))
    case 'review': case 'review-revoked': case 'review-stale':
      return snapshot.reviews?.records?.some(r => r.id === actors.reviewer && r.subject?.id === policy.review.rules[0].subject.id &&
        (scenario !== 'review-revoked' || r.revoked) && (scenario !== 'review-stale' || r.input !== first.input))
    case 'foreign-merge': return text(first.project) && first.project !== snapshot.plan.project
    case 'new-revision': return text(first.revision) && first.revision !== snapshot.owner.revision
    case 'partial': return snapshot.deliveries.complete === false
    case 'partial-jobs': return first.jobsComplete === false
    case 'revoked': return first.revoked === true
    case 'delegate-revoked': return snapshot.delegations?.some(r => r.to === actors.delegate && r.revoked)
    default: return true
  }
}

async function evaluate(api, trial, scenario, actorRole, policy, snapshot) {
  const { source, client, actors } = trial
  const { now, plan, identity, deliveries, reviews, owner, delegations } = snapshot
  const provider = { project: client.project, server: client.server,
    identity: () => identity, deliveries: () => deliveries, reviews: () => reviews }
  const observed = await api.registerDecisionClients({ [source]: provider, [policy.delivery.provider]: provider })
    .observe({ plan, policy, now })
  const { actor, facts } = observed
  const decision = api.decide({ action: 'complete', plan, policy, now, actor, facts: { ...facts, owner, delegations } })
  const statuses = [observed.status, decision.status]
  const reasons = [...observed.reasons, ...decision.reasons]
  if (owner.id !== actors.owner || actor && actor.id !== actors[actorRole])
    reasons.push({ status: 'BLOCKED', code: 'ACTOR_MISMATCH' })
  if (scenario === 'review' && decision.status === 'READY' &&
      !decision.used.approvals.some(r => r.id === actors.reviewer))
    reasons.push({ status: 'BLOCKED', code: 'REVIEWER_MISMATCH' })
  const blocked = statuses.includes('BLOCKED') || reasons.some(r => r.status === 'BLOCKED')
  return { actual: blocked ? 'BLOCKED' : statuses.every(s => s === 'READY') ? 'READY' : 'UNKNOWN',
    reasons: [...new Set(reasons.map(r => r.code))] }
}

export async function runDeliveryTrial(trial = {}) {
  const { source, client, project, actors, policy, scenarios, candidate } = trial
  const cases = []
  let api
  if (text(candidate) && isAbsolute(candidate)) {
    try { api = (await import(pathToFileURL(join(candidate, 'dist/index.js')))).coreDecision } catch { /* Нет архива */ }
  }
  for (const scenario of deliveryScenarios) {
    const actorRole = scenario.startsWith('delegate') ? 'delegate' : 'owner'
    const strategy = ['stage', 'group', 'incremental', 'manual'].includes(scenario) ? scenario : 'plan'
    const expected = blocked[scenario] ? 'BLOCKED' : unknown[scenario] ? 'UNKNOWN' : 'READY'
    const row = caseResult(trial, { scenario, actorRole, policy: strategy, client: services.includes(source) ? source : 'delivery',
      expected, actual: 'UNKNOWN' })
    cases.push(row)
    const unavailable = reason => { row.limitations.push(reason); row.reasons.push(reason) }
    if (typeof trial.packageDigest !== 'string' || !/^[a-f0-9]{64}$/.test(trial.packageDigest)) {
      unavailable('PACKAGE_UNPROVEN')
      continue
    }
    if (!api || !services.includes(source) || typeof client?.read !== 'function') {
      unavailable('CLIENT_REQUIRED')
      continue
    }
    if (!text(project) || !text(policy?.server) || !text(policy.target) || !Array.isArray(policy.jobs) ||
        !policy.jobs.length || !policy.jobs.every(text) || !text(policy.change) || client.server !== policy.server ||
        client.project !== project || ![actors?.owner, actors?.delegate, actors?.reviewer].every(text) ||
        new Set([actors.owner, actors.delegate, actors.reviewer]).size !== 3) {
      unavailable('SCOPE_UNPROVEN')
      continue
    }
    if (!Array.isArray(scenarios) || !scenarios.includes(scenario)) {
      unavailable('SCENARIO_MISSING')
      continue
    }
    try {
      const rules = conditions(trial, scenario, strategy)
      const snapshot = structuredClone(await client.read({ project, scenario, actorRole, policy: structuredClone(rules) }))
      if (!snapshot?.identity || !snapshot.owner || snapshot.identity.server !== policy.server ||
          snapshot.identity.project !== project || snapshot.identity.source !== source ||
          typeof snapshot.identity.revoked !== 'boolean' || snapshot.plan?.project !== project || !Number.isFinite(Date.parse(snapshot.now)) ||
          !Number.isSafeInteger(snapshot.manualShaEdits) || snapshot.manualShaEdits < 0) {
        unavailable('SNAPSHOT_INCOMPLETE')
        continue
      }
      row.manualShaEdits = snapshot.manualShaEdits
      if (!exercised(scenario, snapshot, rules, actors)) {
        unavailable('SCENARIO_UNPROVEN')
        continue
      }
      Object.assign(row, await evaluate(api, trial, scenario, actorRole, rules, snapshot))
      const code = blocked[scenario] ?? unknown[scenario]
      if (row.actual === expected && code && !row.reasons.includes(code)) row.limitations.push('REASON_UNPROVEN')
      if (row.actual === 'UNKNOWN' && expected !== 'UNKNOWN') row.limitations.push('OBSERVATION_INCOMPLETE')
    } catch { unavailable('TRIAL_UNAVAILABLE') }
  }
  return cases
}
