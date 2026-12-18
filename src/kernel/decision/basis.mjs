import { syncStatus } from '../planning/preparation.mjs'
import { digest } from '../hash.mjs'
import { descendants, acceptanceScope, changeApproval, compareDecisionTimes, matchesChange, hash, outcome, own, policyIdentity, sameScope, text, validApprovalFields, validTime } from './common.mjs'
import { coverage, deliveryDecision, deliveryTargets, matchesPromotion } from './delivery.mjs'
import { evidenceSources, publicationFields } from './clients.mjs'
import { checkObligations } from './obligations.mjs'
import { resultRevision } from './result.mjs'
import { acceptanceRules, approvalRevision, byResult, requiredReviews, ruleSources, sameSubject, subjectId } from './review.mjs'

const pick = (record, keys) => Object.fromEntries(keys.filter(k => own(record, k) != null).map(k => [k, record[k]]))
const link = ['id', 'source', 'target', 'input', 'output', 'revision', 'author', 'units', 'part', 'position',
  'observedAt', 'expiresAt', 'authorized', 'checksum', 'policyDigest', 'generation', 'server']

// Для исторического основания проверяется состав решения. Актуальность
// срока проверяет приёмка в момент использования исключения.
export function exceptionMatches(e, { plan, policy }, scope, { revision, matchesPolicy }) {
  const allowed = own(policy.acceptance?.exceptions, e?.condition)
  return Array.isArray(allowed) && text(e?.kind) && allowed.includes(e.kind) &&
    sameScope(acceptanceScope(plan, e.scope ?? e.subject), scope) &&
    (e.subject === undefined || sameScope(acceptanceScope(plan, e.subject), scope)) &&
    (e.project === undefined || e.project === plan.project) && (e.plan === undefined || e.plan === plan.id) &&
    (e.generation === undefined || e.generation === plan.generation) &&
    text(e.id) && text(e.reason) && text(e.responsible) && e.authorized === true && !e.revoked &&
    !e.unavailable && !e.stale && !e.replaced && !e.superseded && e.decision === 'approved' &&
    e.revision === revision && matchesPolicy(e.policyDigest) &&
    (e.expiresAt == null || validTime(e.expiresAt)) &&
    (!['transfer', 'defer'].includes(e.kind) || text(e.followUp)) &&
    (!['transfer', 'exclude'].includes(e.kind) || e.revised === true)
}

function conditionsFor(ctx, checks, delivery) {
  const { policy } = ctx
  const required = new Set(policy.acceptance?.require ?? [])
  required.add('implementation')
  if (policy.checks?.verifyImplementation) required.add('verification')
  if (checks.length) required.add('checks')
  if (requiredReviews(ctx, 'complete').groups.length) required.add('review')
  if (delivery) required.add('delivery')
  return required
}

function reviewScope(row) {
  return row.scope ?? row.subject ?? 'plan'
}

function partialResult(row, mode) {
  const scope = reviewScope(row)
  return row.role === 'review' && byResult(row.type) && scope !== 'plan' && scope.kind !== 'plan' &&
    (mode === 'impact' || mode === 'manual' && row.scopeResult != null)
}

function approvalResultMatches(row, basis, mode) {
  const scope = reviewScope(row)
  if (row.role === 'review' && !byResult(row.type) && scope.kind !== 'change') return true
  const whole = (row.result ?? null) === (basis.result ?? null)
  if (!partialResult(row, mode)) return whole
  const scoped = own(basis.reviewResults, digest(scope))
  if (mode === 'impact') return scoped !== undefined && (row.result ?? null) === scoped
  return whole || text(scoped) && row.scopeResult === scoped
}

export function buildBasis(ctx, decision, steps) {
  const { facts } = ctx
  const delivery = deliveryDecision(ctx)
  const { required: checkIds } = checkObligations({ ...ctx, selection: facts.checkSelection })
  const required = conditionsFor(ctx, checkIds, delivery.applicable)
  const evidence = decision.used
  const approvals = evidence.approvals
  const records = [...approvals, ...(evidence.reviewOrder ?? [])]
  const scope = ctx.acceptanceScope ?? { kind: 'plan', id: ctx.plan.id }
  const result = resultRevision(ctx, scope) ?? undefined
  // Ручное сужение сохраняем только для реально перенесённого голоса.
  const mode = ctx.policy.review?.mode
  const reviewResults = Object.fromEntries(records.filter(row => partialResult(row, mode) &&
    (mode === 'impact' || (row.result ?? null) !== (result ?? null))).map(reviewScope)
    .map(subject => [digest(subject), resultRevision(ctx, subject, true)]))
  const subjectRevisions = Object.fromEntries(records.filter(r => r.role === 'review')
    .map(r => subjectId(r.subject)).filter(id => own(facts.subjectRevisions, id) != null)
    .map(id => [id, facts.subjectRevisions[id]]))
  const exceptions = evidence.exceptions
  const deliveries = (delivery.selected ?? []).map(({ id, target }) => {
    const record = facts.deliveries.find(r => !r.superseded && r.id === id && r.target === target)
    const fields = record.source === 'git' ? link.filter(k => k !== 'observedAt') : link
    return pick(record, ctx.policy.delivery.epic ? [...fields, 'epic', 'epicMerge', 'epicIntegrated', 'finalTarget'] : fields)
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
  const data = { version: 1, scope, fingerprint: decision.fingerprint, result, reviewResults, conditions, approvals, exceptions, deliveries,
    requiredChecks: checkIds, subjectRevisions, measurements: decision.measurements, workspace: ctx.workspace?.basis ?? [] }
  if (evidence.reviewOrder) data.reviewOrder = evidence.reviewOrder
  if (steps) {
    const written = new Set(steps.map(step => step.id))
    data.synchronized = ctx.planning.sync.filter(row => !written.has(row.id)).map(({ id, revision }) => ({ id, revision }))
  }
  return { ...data, checksum: digest(data) }
}

// Изменение состояния собственных шагов sync ожидаемо. Сверяем выбранные
// свидетельства, а не все поля обновлённого наблюдения и его отпечаток.
export function sameDecisionBasis(ctx, decision, receipt) {
  const selected = ({ checksum, fingerprint, ...data }) => digest(data)
  return selected(receipt.basis) === selected(buildBasis(ctx, decision, receipt.syncSteps))
}

export function validBasis(basis) {
  if (basis === undefined) return true
  if (basis?.version !== 1) return false
  const { checksum, ...data } = basis
  return digest(data) === checksum && ['conditions', 'approvals', 'exceptions', 'deliveries', 'workspace']
    .every(k => Array.isArray(data[k]))
}

// Для чтения истории не применяем нынешнюю политику. В краткой форме
// отсутствовали все поля локальной операции, в следующей — отпечаток решения.
export function validHistory(receipt) {
  if (receipt?.version !== 1 || !validBasis(receipt.basis)) return false
  if (receipt.basis === undefined) {
    return !['operationId', 'actor', 'evidence', 'approvals', 'exceptions', 'reason', 'syncSteps']
      .some(key => Object.hasOwn(receipt, key))
  }
  return sameScope(receipt.basis.scope, { kind: 'plan', id: receipt.plan }) &&
    (receipt.basis.fingerprint === undefined || matchesPreview(receipt) ||
      receipt.basis.synchronized === undefined && matchesPreview({ ...receipt, syncSteps: undefined }))
}

function validDependency(row) {
  return row && ['project', 'plan', 'id', 'revision', 'source', 'proof'].every(field => text(row[field])) &&
    ['plan', 'task', 'stage', 'requirement', 'contract'].includes(row.kind) &&
    ['closed', 'published', 'accepted', 'implemented', 'delivered', 'verified'].includes(row.condition) &&
    Number.isSafeInteger(row.generation) && row.generation > 0 &&
    (row.receipt === undefined && row.condition !== 'closed' || hash(row.receipt))
}

function syncMatches(receipt, plan, policy) {
  const { syncSteps, basis, operationId } = receipt
  const deltas = plan.requirements ?? []
  if (!deltas.length) return syncSteps === undefined && basis.synchronized === undefined
  if (!Array.isArray(syncSteps) || !Array.isArray(basis.synchronized)) return false
  let written = 0, prior = 0
  for (const delta of deltas) {
    const step = syncSteps[written]
    if (step?.id !== delta.id) {
      const row = basis.synchronized[prior++]
      if (row?.id !== delta.id || row.revision !== syncStatus(delta, plan, policy, {}).revision) return false
      continue
    }
    const { event } = step
    if (step.operationId !== digest([operationId, plan.project, plan.id, delta.source, delta.id]) || !hash(event?.proof)) return false
    const row = syncStatus(delta, plan, policy, { events: { [delta.id]: event } })
    if (row.state !== 'due' || row.reasons.length || row.target !== event.target) return false
    written++
  }
  return written === syncSteps.length && prior === basis.synchronized.length
}

export function basisMatches(receipt, plan, policy) {
  if (receipt.basis === undefined) return validHistory(receipt) && receipt.strategy === (policy.delivery?.strategy ?? 'plan')
  if (receipt.strategy !== (policy.delivery?.strategy ?? 'none') || !matchesPreview(receipt)) return false
  const { basis } = receipt
  if (!basis.workspace.every(validDependency) || !syncMatches(receipt, plan, policy)) return false
  const ctx = { plan, policy, action: 'complete' }
  const { matchesPolicy } = policyIdentity(policy)
  // Анализ зависимостей мог добавить обязательные CHECK. Его выбор хранится
  // отдельно от ссылок на выполненные проверки и не отменяет правил плана.
  const checkIds = basis.requiredChecks
  if (!Array.isArray(checkIds) || !checkIds.every(text) || new Set(checkIds).size !== checkIds.length ||
      checkObligations(ctx).required.some(id => !checkIds.includes(id))) return false
  const delivery = policy.delivery && policy.delivery.required !== false && receipt.strategy !== 'none'
  const checks = basis.conditions.find(row => row?.condition === 'checks')?.checks ?? []
  if (!Array.isArray(checks) || checks.some(c => !checkIds.includes(c?.id) || !hash(c.key) || !hash(c.integrity)) ||
      new Set(checks.map(c => c.id)).size !== checks.length ||
      checkIds.some(id => !checks.some(c => c.id === id) && !basis.exceptions.some(e => e?.condition === id))) return false
  const required = conditionsFor(ctx, checkIds, delivery)
  if (basis.conditions.some(row => !required.delete(row?.condition) ||
      row.policyDigest != null && !matchesPolicy(row.policyDigest) ||
      row.revision != null && row.revision !== receipt.revision ||
      row.generation != null && row.generation !== receipt.generation) || required.size) return false
  if (basis.exceptions.some(e => !exceptionMatches(e, ctx, basis.scope, { revision: receipt.revision, matchesPolicy }) ||
      !checkIds.includes(e.condition) && !basis.conditions.some(c => c.condition === e.condition && c.exception === e.id)) ||
      basis.conditions.some(c => c.exception != null &&
        !basis.exceptions.some(e => e.id === c.exception && e.condition === c.condition))) return false
  const release = basis.conditions.find(row => row.condition === 'release')
  const deployment = basis.conditions.find(row => row.condition === 'deployment')
  for (const row of [release, deployment]) {
    if (!row || row.exception != null) continue
    if (!publicationFields(row.condition, row) || !linkMatches(row, receipt, matchesPolicy) ||
        row.generation !== receipt.generation || !validTime(row.observedAt)) return false
  }
  if (release?.version && deployment?.version && release.version !== deployment.version) return false
  if (!approvalsMatch(ctx, receipt, matchesPolicy)) return false
  return delivery ? deliveriesMatch(ctx, receipt, matchesPolicy) : !basis.deliveries.length
}

function linkMatches(row, receipt, matchesPolicy) {
  return text(row?.id) && evidenceSources.includes(row.source) && text(row.input) && text(row.output) &&
    row.authorized === true && row.revision === receipt.revision && matchesPolicy(row.policyDigest) &&
    (row.generation == null || row.generation === receipt.generation) &&
    (row.checksum == null && row.source !== 'artifact' || hash(row.checksum))
}

function approvalsMatch({ plan, policy }, receipt, matchesPolicy) {
  const { basis } = receipt
  const review = requiredReviews({ plan, policy }, 'complete')
  const acceptance = acceptanceRules(policy.acceptance)
  if (review.reasons.length || !Array.isArray(acceptance) ||
      !['automatic', 'none'].includes(policy.acceptance?.mode ?? 'none') && !acceptance.length) return false
  const order = basis.reviewOrder ?? []
  if (!Array.isArray(order)) return false
  const proven = new Set()
  function ordered(rule, row) {
    if (!rule.after) return true
    const prior = order.find(p => p?.id === rule.after && p.role === 'review' &&
      compareDecisionTimes(p.at, row.at) < 0 && sameSubject(p, rule, plan) &&
      ['user', 'agent', 'gitlab', 'github', 'external'].includes(p.source) &&
      (p.source !== 'agent' || p.reportVerified === true) && p.authorized === true && validApprovalFields(p) &&
      p.decision === 'approved' && !p.superseded && !p.remarks?.some(r => r.required && !r.resolved) &&
      (p.generation == null || p.generation === plan.generation) && matchesPolicy(p.policyDigest) &&
      p.revision === approvalRevision({ subject: rule.subject }, basis.subjectRevisions, receipt.revision) &&
      approvalResultMatches(p, basis, policy.review?.mode) &&
      (!changeApproval(p) || basis.deliveries.some(d => matchesChange(p, d))))
    if (prior) proven.add(prior)
    return Boolean(prior)
  }
  const matched = new Set()
  function covered(rule) {
    const people = new Set()
    const sources = ruleSources(rule)
    for (const row of basis.approvals) {
      if (row.role !== (rule.acceptance ? 'acceptance' : 'review') ||
          !sources.includes(row.source) || rule.type && row.type !== rule.type ||
          rule.after && row.id === rule.after || rule.independent && row.independent !== true ||
          !sameSubject(row, rule, plan)) continue
      const revision = approvalRevision(rule, basis.subjectRevisions, receipt.revision)
      if (!text(row.id) || !validApprovalFields(row) || !matchesPolicy(row.policyDigest) || row.authorized !== true ||
          row.decision !== 'approved' || row.revoked || row.superseded || row.revision !== revision ||
          row.generation != null && row.generation !== receipt.generation ||
          !approvalResultMatches(row, basis, policy.review?.mode) ||
          changeApproval(row) && !basis.deliveries.some(d => matchesChange(row, d)) ||
          row.remarks?.some(r => r.required && !r.resolved) || !ordered(rule, row)) continue
      matched.add(row)
      people.add(row.principal ?? row.id)
    }
    return people.size >= (rule.quorum ?? 1)
  }
  return review.groups.every(group => group.rules.filter(covered).length >= group.minimum) &&
    acceptance.every(rule => (!rule.subject || sameScope(acceptanceScope(plan, rule.subject), basis.scope)) &&
      covered({ ...rule, subject: basis.scope, acceptance: true })) && matched.size === basis.approvals.length && proven.size === order.length
}

function deliveriesMatch(ctx, receipt, matchesPolicy) {
  const { basis } = receipt
  const rule = ctx.policy.delivery
  const out = outcome(ctx)
  const groups = coverage(ctx, rule, out)
  if (out.reasons.length || !groups.length) return false
  const selected = new Map()
  let i = 0
  for (const target of deliveryTargets(rule)) for (const group of groups) {
    const series = rule.strategy === 'incremental'
    const parts = series ? rule.parts : [null]
    if (!Array.isArray(parts) || !parts.length) return false
    for (const [index, part] of parts.entries()) {
      const row = basis.deliveries[i++]
      if (!linkMatches(row, receipt, matchesPolicy) || row.source !== rule.provider || row.target !== target ||
          !matchesPromotion(rule, row) ||
          !text(row.author) || row.source !== 'git' && !validTime(row.observedAt) ||
          rule.server != null && row.server !== rule.server ||
          rule.provider === 'manual' && rule.witnesses && !rule.witnesses.includes(row.author) ||
          !Array.isArray(row.units) || !group.every(id => row.units.includes(id)) ||
          (rule.distinctPerStage || ['group', 'stage'].includes(rule.strategy)) && row.units.length !== group.length ||
          series && (row.part !== part || row.position !== index + 1)) return false
      // Ручное свидетельство может покрывать несколько частей одним объектом.
      const key = JSON.stringify([target, row.id])
      if (selected.has(key) && (rule.strategy !== 'manual' || rule.distinctPerStage ||
          selected.get(key) !== digest(row))) return false
      selected.set(key, digest(row))
    }
  }
  return i === basis.deliveries.length
}

export function basisSummary(basis) {
  return {
    approvals: basis.approvals.map(({ id, source, subject, scope }) => ({ id, source, subject, scope })),
    exceptions: basis.exceptions.map(({ id, condition, kind }) => ({ id, condition, kind }))
  }
}

// Связываем снимок решения с точным составом закрытия. Доверие к источнику
// снимка независимо проверяется потребителем через verifyClosure.
export function receiptPreview(receipt) {
  const { project, plan, generation, revision, policyDigest, strategy, files, evidence, actor, operationId,
    from, to, decision, basis } = receipt
  return digest({ project, plan, generation, revision, policyDigest, strategy, files, evidence, actor, operationId,
    from, to, decision, syncSteps: receipt.syncSteps, basis: basis.checksum })
}

function matchesPreview(receipt) {
  const { basis } = receipt
  return sameScope(basis?.scope, { kind: 'plan', id: receipt.plan }) && hash(basis.fingerprint) &&
    hash(receipt.evidence) && text(receipt.actor) && text(receipt.operationId) &&
    hash(receipt.from) && hash(receipt.to) && receipt.preview === receiptPreview(receipt) &&
    basis.approvals.every(r => r != null) && basis.exceptions.every(e => e != null) &&
    digest(basisSummary(basis)) === digest({ approvals: receipt.approvals, exceptions: receipt.exceptions })
}

// Адреса предметов различают одноимённые задачи, требования и проверки.
// Следы старого графа нужны и после удаления связывавшего их решения.
export function revisionBasis(plan) {
  const {graph,materials,tasks,preparation,deltas,waits,effective}=plan
  const values = new Map(), edges = []
  const put = (address, value) => values.set(address, digest(value))
  const link = (a,b) => edges.push([a,b])
  const unit = id => graph.units.find(u => u.id === id)
  const work = id => unit(id)?.kind + ':' + id
  put('policy', [graph.settings,graph.type,graph.noDeltaReason,graph.preparation?.areas,plan.policy,plan.proof])
  put('order', [graph.units.map(u=>u.id),tasks.map(t=>t.unitId)])
  for (const row of graph.units) {
    const id = work(row.id)
    const task = tasks.find(t => t.unitId === row.id)
    put(id,[row,task && [task.sourcePath,task.description]])
    if (row.parent) {
      link(id,work(row.parent))
      link(work(row.parent),id)
    }
    for (const dep of row.dependsOn ?? []) link(work(dep.id ?? dep),id)
  }
  for (const row of effective.obligations.checks) {
    const id = 'check:' + row.id
    put(id,row)
    if (row.unit) {
      link(work(row.unit),id)
      link(id,work(row.unit))
    }
  }
  for (const row of graph.requirements ?? []) {
    const id = 'requirement:' + row.id
    const view = deltas?.find(d=>d.id===row.id)
    put(id,[row,view?.base,view?.proposed,view?.move])
    for (const scenario of view?.scenarios ?? []) {
      const address = 'scenario:' + row.id + ':' + scenario.name
      put(address,scenario)
      link(id,address)
      for (const check of row.checks ?? []) link(address,'check:' + check)
    }
    for (const u of row.units ?? []) link(id,work(u))
    for (const c of row.checks ?? []) link(id,'check:' + c)
  }
  for (const row of graph.preparation?.questions ?? []) {
    const id = 'question:' + row.id
    put(id,[row,preparation?.experiments.find(e=>e.question===row.id)])
    for (const u of row.units ?? []) link(id,work(u))
    for (const c of row.checks ?? []) link(id,'check:' + c)
    for (const node of row.before ?? []) link(id,'document:' + node)
    link('file:' + row.section.split('#')[0],id)
  }
  for (const row of graph.preparation?.decisions ?? []) {
    const id = 'decision:' + row.id
    put(id,[row,preparation?.basis[row.id]])
    for (const q of row.answers ?? []) link('question:' + q,id)
    for (const ref of row.basis) {
      const basis = ref.section ? 'file:' + ref.section.split('#')[0] : 'basis:' + digest(ref)
      link(basis,id)
    }
    for (const ref of row.affects ?? []) link(id,revisionSubject(ref))
  }
  for (const {path,sha256} of materials ?? []) put('file:' + path,sha256)
  for (const node of preparation?.nodes ?? []) {
    const id = 'document:' + node.id
    put(id,node.paths)
    for (const path of node.paths) link('file:' + path,id)
    for (const target of node.unlocks) link(id,'document:' + target)
    for (const task of tasks) if (node.paths.includes(task.sourcePath)) link(work(task.unitId),id)
  }
  for (const {from,to} of waits?.edges ?? []) {
    if (from.key.id !== plan.id || to.key.id !== plan.id) continue
    link(revisionSubject(to),revisionSubject(from))
  }
  return {values,edges}
}

export function revisionSubject(ref) {
  return !ref || ref.kind === 'plan' ? 'plan' : (ref.kind === 'delta' ? 'requirement' : ref.kind) + ':' + ref.id
}

// Прогресс соседней задачи не меняет ни редакцию, ни уже поставленный
// результат. Конкретный состав берём из подтверждённых finish в журнале.
export function deliveryBasis(plan,part) {
  const {stateVersion,...revision}=plan.stamp
  const results=part.results.map(id=>[id,own(plan.results,id)])
  if (!hash(revision.intent) || results.some(([,value])=>!hash(value))) return
  const {id,units,targets,provider,position,from}=part
  return digest({revision,id,units,targets,provider,position,from,results})
}

// Решение об одном предмете нельзя переносить на другой, в другое
// поколение или на изменившуюся сборку. Наблюдения CI в предмет не входят.
export function outcomeTarget(plan,subject) {
  const {stateVersion,...revision}=plan.stamp
  const {result,build}=plan.facts??{}
  if (!hash(revision.intent) || !text(result)) return
  const {graph,obligations}=plan.effective
  const roots=subject.kind==='requirement'?graph.requirements?.find(r=>r.id===subject.id)?.units:
    ['task','stage','group'].includes(subject.kind)?[subject.id]:undefined
  const results=roots?roots.flatMap(root=>descendants(graph,root).map(({id})=>[id,own(plan.results,id)])):
    plan.results
  return digest({revision,subject,result,build,results,obligations})
}

// Участник и исходный коммит относятся к поставке, а не к последней
// проверке сохранности результата. Смена вершины не меняет их задним числом.
export function preservedDeliveries(initial,current,route,publication,rule) {
  const identity=proof=>pick(proof,['id','input','source','author','server','part','target','basis','position','from'])
  if (digest(initial.deliveries.map(identity))!==digest(current.deliveries.map(identity))) return false
  if (route.mode==='local') return true
  return current.deliveries.every((row,i)=>row.target!==route.target ||
    initial.deliveries[i].head===route.base && row.head===publication.head &&
    (!rule.exactHead || row.output===publication.head))
}
