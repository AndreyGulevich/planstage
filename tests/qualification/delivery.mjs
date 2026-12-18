import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { caseResult } from './run.mjs'

// Ожидания задаёт проверка. Клиент читает подготовленный снимок и не выбирает
// ни проверяемое действие, ни обязательные условия, ни ожидаемое решение.
const blocked = {
  'foreign-merge': 'DELIVERY_MISMATCH', revoked: 'DELIVERY_REVOKED', 'new-revision': 'DELIVERY_MISMATCH',
  'source-ci': 'JOB_REQUIRED', cancelled: 'JOB_REQUIRED', 'review-revoked': 'QUORUM_MISSING',
  'review-stale': 'QUORUM_MISSING', 'delegate-revoked': 'PERMISSION_DENIED'
}
const unknown = { partial: 'DELIVERY_INCOMPLETE', 'partial-jobs': 'JOB_UNKNOWN', offline: 'DELIVERY_MISSING' }
export const deliveryScenarios = Object.freeze(['plan', 'delegate', 'review', 'stage', 'group', 'incremental',
  'manual', 'direct', 'epic', 'squash', 'rebase', 'retry', ...Object.keys(blocked), ...Object.keys(unknown)])
const text = value => typeof value === 'string' && !!value.trim()
const services = ['github', 'gitlab']

function conditions({ source, policy }, scenario, strategy) {
  const { server, target, jobs, groups, parts, epic } = policy
  const delivery = strategy === 'manual' ? { strategy, provider: 'manual', target, server } :
    { strategy, provider: source, server, target, jobs, exactHead: true }
  if (strategy === 'group') delivery.groups = groups
  if (strategy === 'incremental') delivery.parts = parts
  if (scenario === 'epic') Object.assign(delivery, { epic, stageTarget: epic, epicMerge: 'mr' })
  const result = { delivery }
  if (scenario.startsWith('review')) result.review = { rules: [{ type: 'code', source, independent: true,
    actions: ['complete'] }] }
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
    case 'epic': return text(policy.delivery.epic) && records.some(r => r.part === '@integration' && r.from === policy.delivery.epic)
    case 'retry': return jobs.some(old => old.superseded && (old.cancelled || old.passed === false) &&
      policy.delivery.jobs.includes(old.name) && old.revision === first.output)
    case 'cancelled': return jobs.some(job => job.cancelled && !job.superseded && job.revision === first.output &&
      policy.delivery.jobs.includes(job.name))
    case 'source-ci': return first.input !== first.output && jobs.some(job => job.passed === true &&
      job.revision === first.input && policy.delivery.jobs.includes(job.name))
    case 'review': case 'review-revoked': case 'review-stale':
      return snapshot.reviews?.records?.some(r => r.id === actors.reviewer && r.subject?.id === snapshot.stamp.id &&
        (scenario !== 'review-revoked' || r.revoked) && (scenario !== 'review-stale' || r.revision !== snapshot.stamp.revision))
    case 'foreign-merge': return text(first.project) && first.project !== snapshot.stamp.project
    case 'new-revision': return text(first.basis) && first.revision !== snapshot.stamp.revision
    case 'partial': return snapshot.deliveries.complete === false
    case 'partial-jobs': return first.jobsComplete === false
    case 'revoked': return first.revoked === true
    case 'delegate-revoked': return snapshot.identity.revoked === true
    default: return true
  }
}

function evaluate(api, trial, actorRole, settings, snapshot) {
  const { actors, project } = trial
  const { now, stamp, identity, deliveries, reviews, units, results, facts, progress } = snapshot
  const { corePlanning, coreDecision } = api
  const effective = corePlanning.resolveSettings({version: 4, project}, undefined, {settings, units})
  if (effective.status !== 'READY') throw Error('POLICY')
  const plan = { effective: effective.value, stamp, now, facts, results, progress, status: snapshot.status }
  const records = deliveries?.records ?? []
  const votes = reviews?.records ?? []
  const issues = []
  if (identity.id !== actors[actorRole]) issues.push('ACTOR_MISMATCH')
  if (identity.revoked || !identity.authorized) issues.push('PERMISSION_DENIED')
  for (const record of records) {
    if (record.project !== project || record.author !== actors.owner) issues.push('DELIVERY_MISMATCH')
  }
  if (settings.review && votes.some(r => r.server !== trial.policy.server || r.project !== project ||
      r.change !== trial.policy.change || !records.some(d => d.id === r.change && d.input === r.input)))
    issues.push('REVIEW_MISMATCH')
  const decision = coreDecision.evaluateOutcome(plan, [...records, ...votes], 'complete')
  if (settings.review && decision.status === 'READY' &&
      !decision.basis.votes.some(r => r.id === actors.reviewer && r.principal === actors.reviewer))
    issues.push('REVIEWER_MISMATCH')
  const incomplete = deliveries && deliveries.complete !== true
  const partialReviews = settings.review && reviews?.complete !== true
  const reasons = [...new Set([...issues,...decision.reasons.map(r => r.code),...(incomplete?['DELIVERY_INCOMPLETE']:[]),
    ...(partialReviews?['APPROVAL_INCOMPLETE']:[])])]
  return {actual: issues.length ? 'BLOCKED' : (incomplete || partialReviews) && decision.status === 'READY' ? 'UNKNOWN' : decision.status, reasons}
}

export async function runDeliveryTrial(trial = {}) {
  const { source, client, project, actors, policy, scenarios, candidate } = trial
  const cases = []
  let api
  if (text(candidate) && isAbsolute(candidate)) {
    try { api = await import(pathToFileURL(join(candidate, 'dist/index.js'))) } catch { /* Нет архива */ }
  }
  for (const scenario of deliveryScenarios) {
    const actorRole = scenario.startsWith('delegate') ? 'delegate' : 'owner'
    const strategy = scenario === 'epic' ? 'stage' : ['stage', 'group', 'incremental', 'manual'].includes(scenario) ? scenario : 'plan'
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
      if (!snapshot?.identity || typeof snapshot.identity.authorized !== 'boolean' || snapshot.identity.server !== policy.server ||
          snapshot.identity.project !== project || snapshot.identity.source !== source ||
          typeof snapshot.identity.revoked !== 'boolean' || snapshot.stamp?.project !== project ||
          !text(snapshot.stamp.id) || !text(snapshot.stamp.store) || !/^[a-f0-9]{64}$/.test(snapshot.stamp.intent) ||
          !['revision','generation','policyRevision','stateVersion'].every(k =>
            Number.isSafeInteger(snapshot.stamp[k]) && snapshot.stamp[k] > 0) ||
          !snapshot.facts || !snapshot.results || !snapshot.progress || !Number.isFinite(Date.parse(snapshot.now)) ||
          !Number.isSafeInteger(snapshot.manualShaEdits) || snapshot.manualShaEdits < 0) {
        unavailable('SNAPSHOT_INCOMPLETE')
        continue
      }
      row.manualShaEdits = snapshot.manualShaEdits
      if (!exercised(scenario, snapshot, rules, actors)) {
        unavailable('SCENARIO_UNPROVEN')
        continue
      }
      Object.assign(row, evaluate(api, trial, actorRole, rules, snapshot))
      const code = blocked[scenario] ?? unknown[scenario]
      if (row.actual === expected && code && !row.reasons.includes(code)) row.limitations.push('REASON_UNPROVEN')
      if (row.actual === 'UNKNOWN' && expected !== 'UNKNOWN') row.limitations.push('OBSERVATION_INCOMPLETE')
    } catch { unavailable('TRIAL_UNAVAILABLE') }
  }
  return cases
}
