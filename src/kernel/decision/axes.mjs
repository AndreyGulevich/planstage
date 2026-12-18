import { done, outcome, own, requiredWork, validTime } from './common.mjs'
import { checkReviews, requiredReviews } from './review.mjs'
import { evidenceStatus } from './clients.mjs'
import { acceptanceOutcome } from './acceptance.mjs'
import { checkObligations } from './obligations.mjs'

export function executionCounts(plan) {
  const { required } = requiredWork(plan)
  return { done: required.filter(u => u.progress === 'done').length, total: required.length }
}

function confirmedCount(plan, partial, accepted, total) {
  if (accepted) return total
  // Решение по требованию не заменяет приёмку всей связанной задачи.
  const ids = new Set()
  for (const { scope, status } of partial) {
    if (status !== 'READY' || scope.kind === 'requirement') continue
    for (const leaf of requiredWork(plan, scope.id).required) ids.add(leaf.id)
  }
  return ids.size
}

function latest(times) {
  return times.filter(validTime).reduce((last, time) => !last || Date.parse(time) > Date.parse(last) ? time : last, null)
}

function axis(state, source, applicable = true, known = true, observedAt = null) {
  return { state, source, applicable, known, observedAt }
}

function deliveryAxis({ policy, facts }, delivery) {
  const selected = (delivery.selected ?? []).map(({ id, target }) =>
    facts.deliveries.find(row => !row.superseded && row.id === id && row.target === target))
  // Для прошлого наблюдения должны быть доказаны все остальные условия.
  const last = delivery.status === 'UNKNOWN' && selected.length > 0 &&
    delivery.reasons.every(r => r.code === 'EVIDENCE_UNAVAILABLE' || r.code === 'DELIVERY_STALE')
  const delivered = delivery.status === 'READY' && delivery.applicable === true || last
  const known = delivery.status !== 'UNKNOWN' && !selected.some(row => row.unavailable)
  return axis(delivery.reverted ? 'reverted' : delivered ? 'delivered' : selected.length ? 'partial' : 'pending',
    policy.delivery?.provider ?? 'plan', delivery.applicable !== false, known, latest(selected.map(row => row.observedAt)))
}

function reviewObservation(ctx) {
  const probe = outcome(ctx)
  checkReviews(ctx, probe)
  const result = probe.finish()
  const rejected = probe.used.rejectionTimes
  return { status: result.status, rejected: Boolean(rejected?.length),
    stale: result.reasons.some(r => r.code === 'APPROVAL_STALE'),
    observedAt: latest(rejected ?? probe.used.approvals.map(r => r.at)) }
}

// Только для отображения повторяем те же правила предмета, состава и кворума.
// Исходные факты и решения для допуска остаются неизменными.
function lastObservation(ctx, key, current, evaluate) {
  const rows = ctx.facts[key]
  if (current.status !== 'UNKNOWN' || !Array.isArray(rows) || !rows.some(r => r.unavailable)) return current
  const restored = rows.map(r => r.unavailable ? { ...r, unavailable: false } : r)
  return evaluate({ ...ctx, facts: { ...ctx.facts, [key]: restored } })
}

function reviewAxis(ctx) {
  const applicable = requiredReviews(ctx, 'complete').groups.length > 0
  const current = reviewObservation(ctx)
  const last = lastObservation(ctx, 'reviews', current, reviewObservation)
  const state = !applicable ? 'not_required' : last.status === 'READY' ? 'approved' :
    last.rejected ? 'rejected' : last.stale ? 'stale' : 'pending'
  return axis(state, 'reviews', applicable, current.status !== 'UNKNOWN', last.observedAt)
}

export function statusAxes(ctx, delivery) {
  const { plan, planning, facts, policy } = ctx
  const review = reviewAxis({ ...ctx, action: 'complete' })
  const reviewed = review.known && review.state === 'approved'
  const checks = checkObligations({ policy, plan, selection: facts.checkSelection, coverage: facts.checks })
  const testing = !!checks.required.length || checks.status !== 'READY' || !!policy.acceptance?.require?.includes('checks')
  const proof = evidenceStatus(ctx, 'checks', facts.checks)
  const failed = checks.status === 'BLOCKED' || testing && proof.status === 'BLOCKED'
  const covered = testing && checks.status === 'READY'
  const verified = covered && proof.status === 'READY'
  const previous = covered && proof.status === 'UNKNOWN' && proof.reasons.every(r => r.code === 'EVIDENCE_UNAVAILABLE')
  const known = !testing || failed || checks.status !== 'UNKNOWN' && proof.status !== 'UNKNOWN'
  const evidence = Array.isArray(facts.checkEvidence) ? facts.checkEvidence : []
  const checkTimes = evidence.filter(r => checks.required.includes(r?.id) &&
    Number.isSafeInteger(r.at) && Number.isFinite(new Date(r.at).valueOf())).map(r => new Date(r.at).toISOString())
  const implemented = done(plan)
  const counts = executionCounts(plan)
  const progress = implemented ? 'done' : counts.done ? 'partial' :
    plan.units.some(u => !u.retired && u.progress === 'in_progress') ? 'in_progress' : 'pending'
  const delivered = delivery.status === 'READY' && delivery.applicable === true
  const closed = plan.status === 'completed' || plan.status === 'archived' && plan.archivedStatus === 'completed'
  const current = acceptanceOutcome(ctx, 'plan')
  const readiness = plan.status !== 'active' ? 'BLOCKED' : ctx.readiness ?? current.status
  const accepted = current.status === 'READY' && (closed || (policy.acceptance?.mode ?? 'none') !== 'none')
  const last = lastObservation(ctx, facts.acceptances ? 'acceptances' : 'approvals', current,
    snapshot => acceptanceOutcome(snapshot, 'plan'))
  const rejected = last.rejectionTimes.length > 0
  const priorDecision = last !== current && (last.status === 'READY' || rejected)
  const decisionAt = policy.acceptance?.mode === 'automatic' ? ctx.automaticAcceptedAt :
    latest(rejected ? last.rejectionTimes : last.approvalTimes)
  const partial = (policy.acceptance?.mode ?? 'none') === 'none' ? [] : ctx.partial ?? []
  const confirmed = confirmedCount(plan, partial, accepted, counts.total)
  const sync = planning.sync ?? []
  const axes = {
    plan: axis(plan.status, 'plan'),
    planning: axis(planning.status === 'READY' ? 'ready' : planning.nodes?.some(n => n.done) ? 'in_progress' : 'pending',
      'planning', true, planning.status !== 'UNKNOWN'),
    execution: { ...axis(progress, 'plan'), ...counts },
    confirmed: { ...axis(confirmed && confirmed === counts.total ? 'done' : confirmed ? 'partial' : 'pending',
      'acceptance', true, current.status !== 'UNKNOWN', accepted ? decisionAt : null), done: confirmed, total: counts.total },
    blocked: { ...axis(plan.units.some(u => u.blocked) ? 'blocked' : 'clear', 'plan'),
      units: plan.units.filter(u => u.blocked).map(u => u.id) },
    review,
    checks: axis(verified || previous ? 'passed' : failed ? 'failed' : !known ? 'incomplete' : 'pending',
      'checks', testing, known, facts.checks?.observedAt ?? latest(checkTimes)),
    delivery: deliveryAxis(ctx, delivery),
    acceptance: { ...axis(rejected ? 'rejected' : accepted || priorDecision ? 'accepted' : readiness === 'READY' ? 'ready' : 'pending',
      'acceptance', true, !priorDecision && (readiness === 'READY' || current.status !== 'UNKNOWN'), decisionAt),
    current: current.status, readiness },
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
  axes.accepted.known = current.status !== 'UNKNOWN'
  return axes
}

// Результат исполнительной единицы и готовность её предков независимы.
// Проверка этапа может закончиться позже, не снимая отметки потомков.
export function unitResult(plan, id, facts) {
  const required = new Set(plan.effective.obligations.checks.filter(row => row.unit === id &&
    (row.required !== false || facts?.coverage?.required.includes(row.id))).map(row=>row.id))
  // Проверка единственного наблюдения существует только в плане опытов.
  // Обязательность не зависит от того, удалось ли уже построить отчёт.
  for (const experiment of plan.prepared?.experiments??[]) for (const row of experiment.cases) {
    if (row.unit===id) required.add(row.check??'question:'+experiment.question)
  }
  const reasons = []
  function need(value,code,target) {
    if (value !== true) reasons.push({code,message:target,status:value===false?'BLOCKED':'UNKNOWN'})
  }
  need(own(facts?.criteria,id),'CRITERION_REQUIRED',id)
  for (const check of required) {
    const current=own(facts?.coverage?.checks,check)
    need(own(facts?.checks,check)===false?false:current,'CHECK_REQUIRED',check)
  }
  return reasons.length ? {status:reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':'UNKNOWN',reasons} :
    {status:'READY',value:[...required]}
}

export function compositeProgress(plan, facts, progress = plan.progress) {
  const executable = new Set(plan.tasks.map(row=>row.unitId))
  const children = new Map(plan.units.map(u=>[u.id,[]]))
  for (const row of plan.units) children.get(row.parent)?.push(row)
  const doneUnits = [], pending = [], done = new Set()
  function visit(row) {
    const {id} = row
    const required = children.get(id).filter(visit)
    if (executable.has(id)) {
      if (progress[id]==='done' && !plan.stale?.includes(id)) {
        const result = unitResult(plan,id,facts)
        if (result.status==='READY' && !facts?.checking?.includes(id)) done.add(id)
        else pending.push({id,reasons:result.reasons??[{code:'CHECK_RUNNING',message:id}]})
      }
      return row.required !== false
    }
    if (!required.length) return false
    if (required.every(child=>done.has(child.id))) {
      const result = unitResult(plan,id,facts)
      if (result.status==='READY' && !facts?.checking?.includes(id)) {
        doneUnits.push(id)
        done.add(id)
      } else pending.push({id,reasons:result.reasons??[{code:'CHECK_RUNNING',message:id}]})
    }
    return true
  }
  for (const row of plan.units) if (!row.parent) visit(row)
  return {doneUnits,pending}
}
