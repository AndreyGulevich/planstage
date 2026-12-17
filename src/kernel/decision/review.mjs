import {validDecisionLinks} from '../planning/preparation.mjs'
import {revisionBasis,revisionSubject} from './basis.mjs'
import { approvalTime, compareDecisionTimes, changeApproval, matchesChange, validApprovalFields, decisionPolicyDigest, acceptanceScope, sameScope, requestScope, current, scopeIds, outcome, own, publicApproval, publicEvidence, text } from './common.mjs'
import { digest, failure, intentOf } from '../hash.mjs'
import { resultRevision } from './result.mjs'
import { deliveryDecision } from './delivery.mjs'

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

// «implementation» — согласование плана реализации, до написания кода.
export const byResult = type => ['code', 'compliance', 'acceptance'].includes(type)

function voteResult(ctx, scope, acceptance, type) {
  if (acceptance) return resultRevision(ctx, scope)
  if (!byResult(type) && scope?.kind !== 'change') return null
  const partial = ctx.policy.review?.mode === 'impact'
  return resultRevision(ctx, partial ? scope : 'plan', true)
}

function matchesResult(ctx, rule, record) {
  const expected = voteResult(ctx, rule.subject, rule.acceptance, record.type)
  if (expected === undefined) return
  if ((record.result ?? null) === expected) return true
  const { review } = ctx.policy
  if (rule.acceptance || review?.mode !== 'manual' || !record.scopeResult) return false
  // Ручное сужение допустимо лишь для неизменившегося предмета.
  const scoped = resultRevision(ctx, rule.subject, true)
  if (!scoped || scoped !== record.scopeResult) return false
  const impact = reviewImpact({ mode: 'manual', changed: [subjectId(rule.subject)],
    minimum: review.minimum, selection: ctx.facts.reviewSelection })
  if (impact.status === 'UNKNOWN') return
  return impact.status === 'READY' && !impact.subjects.includes('plan') && !impact.subjects.includes(subjectId(rule.subject))
}

export function approvalRevision(rule, subjectRevisions, planRevision) {
  return rule.acceptance ? planRevision : own(subjectRevisions, subjectId(rule.subject)) ?? planRevision
}

// false исключает запись из числа кандидатов. При неподтверждённом голосе
// оставляем исходную причину и не добавляем к ней нехватку кворума.
function verifyRecord(record, rule, input, out, subject) {
  const { facts, now } = input
  const before = out.reasons.length
  const revision = approvalRevision(rule, facts.subjectRevisions, out.revision)
  if (!current(record, now, out, 'APPROVAL_INVALID', subject)) return
  if (!validApprovalFields(record)) {
    out.unknown('APPROVAL_INVALID', 'Неверный формат полномочий или замечаний', subject)
    return false
  }
  if (record.revision !== revision || !out.matchesPolicy(record.policyDigest) ||
      record.generation != null && record.generation !== input.plan.generation) {
    out.block('APPROVAL_STALE', 'Согласована другая редакция или политика', subject)
    return false
  }
  if (rule.acceptance || byResult(record.type) || rule.subject?.kind === 'change') {
    const matches = matchesResult(input, rule, record)
    if (matches === undefined) out.unknown('RESULT_UNKNOWN', 'Не подтверждены входы результата', subject)
    else if (!matches) out.block('RESULT_CHANGED', 'Согласован другой результат', subject)
  }
  // Сохранённая ссылка добавляется к снимку после чтения клиента. На момент
  // приёмки голос должен относиться именно к выбранному MR или PR.
  if (changeApproval(record) && ['accept', 'complete'].includes(input.action)) {
    const delivery = deliveryDecision(input)
    const matches = r => r.target === record.target && r.id === subject
    const chosen = delivery.selected?.some(matches) && facts.deliveries.find(r => !r.superseded && matches(r))
    if (chosen) out.need(matchesChange(record, chosen),
      'APPROVAL_STALE', 'Согласована другая редакция изменения', subject)
    else out.need(delivery.status === 'UNKNOWN' ? undefined : false,
      'APPROVAL_DELIVERY', 'Согласование не относится к выбранной поставке', subject)
  }
  out.need(record.authorized, 'APPROVAL_AUTHORITY', 'Не подтверждены полномочия проверяющего', subject)
  out.need(record.decision === 'approved', 'APPROVAL_REJECTED', 'Предмет не согласован', subject)
  const timely = approvalTime(record.at, now)
  if (record.decision === 'rejected' && timely) (out.used.rejectionTimes ??= []).push(record.at)
  if (!text(record.id)) out.unknown('APPROVER', 'Не установлен проверяющий', subject)
  if (record.remarks?.some(item => item.required && !item.resolved)) out.block('OPEN_REMARK', 'Не снято обязательное замечание', subject)
  if (rule.independent) {
    // Строковый ключ не различает требование и единицу с тем же ID.
    const ambiguous = input.plan.requirements?.some(d => d.id === subject) &&
      input.plan.units.some(u => u.id === subject)
    const authors = ambiguous ? facts.authors : own(facts.subjectAuthors, subject) ?? facts.authors
    if (!Array.isArray(authors) || facts.authorsComplete === false) out.unknown('AUTHORS_UNKNOWN', 'Неизвестны все авторы', subject)
    else if (authors.includes(record.id) || authors.includes(record.principal)) out.block('SELF_APPROVAL', 'Автор не является независимым проверяющим', subject)
    out.need(record.independent, 'INDEPENDENCE', 'Не доказана независимость проверяющего', subject)
  }
  if (rule.requireMerge) for (const field of ['merged', 'inBase', 'mergeVerified']) {
    out.need(record[field], 'MERGE_REQUIRED', 'Нужно подтверждение слияния точной редакции в выбранную базу', subject)
  }
  if (record.source === 'agent') out.need(record.reportVerified, 'AGENT_REPORT', 'Нет проверенного отчёта агента', subject)
  if (!timely) out.unknown('APPROVAL_TIME', 'Не подтверждено время решения проверяющего', subject)
  if (out.reasons.length === before) return true
}

// Предшествующее решение подтверждает порядок, но не входит в кворум.
function predecessor(input, rule, record, out, subject) {
  const priorRule = { subject: rule.subject }
  const eligible = (input.facts.reviews ?? []).filter(r => {
    if (r.id !== rule.after || r.superseded || !sources.includes(r.source) ||
        !sameSubject(r, rule, input.plan) || !(compareDecisionTimes(r.at, record.at) < 0)) return false
    const probe = outcome(input)
    return verifyRecord(r, priorRule, input, probe, subject) && !probe.reasons.length
  })
  const prior = eligible.sort((a, b) => compareDecisionTimes(b.at, a.at) ||
    digest(publicApproval(a)).localeCompare(digest(publicApproval(b))))[0]
  if (!prior) out.unknown('REVIEW_ORDER', 'Не подтверждён порядок согласования', subject)
  return prior
}

/** @param {{mode?:string,approvals?:object[]}} [rule] */
export function acceptanceRules({ mode, approvals } = {}) {
  const sources = { manual: ['user'], independent: ['user', 'gitlab', 'github', 'external'], agent: ['agent'], external: ['external', 'gitlab', 'github'] }
  if (mode === 'combined') return approvals ?? []
  return sources[mode] ? [{ sources: sources[mode], independent: mode === 'independent' }] : []
}

export function ruleSources(rule) {
  return rule.sources ?? (rule.source ? [rule.source] : [])
}

export function quorum(input, out, rule, records) {
  const allowed = ruleSources(rule)
  const target = subjectId(rule.subject)
  const minimum = rule.quorum ?? 1
  if (!Array.isArray(allowed) || !allowed.length || !allowed.every(s => sources.includes(s)) ||
      !Number.isSafeInteger(minimum) || minimum < 1) return out.block('QUORUM_POLICY', 'Неверное правило согласования', target)
  if (!Array.isArray(records)) return (records === null ? out.block : out.unknown)('APPROVAL_REQUIRED', 'Нет списка согласований', target)
  const people = new Map()
  let unavailable = rule.acceptance ? input.facts.approvalsComplete === false : input.facts.reviewsComplete === false
  if (unavailable) out.unknown('APPROVAL_INCOMPLETE', 'Получена только часть согласований', target)
  for (const record of records) {
    if (rule.after && record.id === rule.after) continue
    if (!sameSubject(record, rule, input.plan) || !allowed.includes(record.source) ||
        record.superseded || (rule.type && record.type !== rule.type)) continue
    const verified = verifyRecord(record, rule, input, out, target)
    if (verified === false) continue
    const prior = verified && rule.after && predecessor(input, rule, record, out, target)
    if (!verified || rule.after && !prior) {
      unavailable = true
      continue
    }
    // Порядок ответа источника не должен выбирать ни псевдоним, ни состав кворума.
    const person = record.principal ?? record.id
    const key = JSON.stringify([person, record.id, record.source, record.operationId, digest(publicApproval(record))])
    if (!people.has(person) || key < people.get(person).key) people.set(person, { key, record, prior })
  }
  if (people.size >= minimum) {
    const ordered = [...people.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    for (const { record, prior } of ordered.slice(0, minimum)) {
      out.used.approvals.push(record)
      if (prior) (out.used.reviewOrder ??= []).push(prior)
    }
  }
  if (people.size < minimum && !unavailable) out.block('QUORUM_MISSING', 'Недостаточно разных проверяющих', target)
}

const types = ['requirements', 'architecture', 'implementation', 'code', 'compliance', 'acceptance']
export const subjectId = subject => subject?.kind === 'plan' ? 'plan' : subject?.id ?? subject ?? 'plan'

export function sameSubject(record, rule, plan) {
  if (rule.acceptance) {
    const expected = rule.subject
    const scope = acceptanceScope(plan, record.scope ?? record.subject)
    if (!sameScope(scope, expected) || record.generation != null && record.generation !== plan.generation) return false
    return typeof record.subject === 'string' ? record.subject === subjectId(scope) :
      sameScope(acceptanceScope(plan, record.subject), scope)
  }
  const target = subjectId(rule.subject)
  if (subjectId(record.subject) !== target) return false
  const scope = record.scope ?? record.subject
  if (typeof scope !== 'object' || !scope) return !rule.subject?.kind
  const expected = rule.subject?.kind ?? (target === 'plan' ? 'plan' : plan.units.find(u => u.id === target)?.kind)
  return subjectId(scope) === target && (!expected || scope.kind === expected) && validSubject(plan, scope)
}

function validSubject(plan, subject) {
  if (!subject || !text(subject.id) || subject.kind !== 'plan' && subject.id === 'plan') return false
  switch (subject.kind) {
    case 'plan': return subject.id === plan.id || subject.id === 'plan'
    case 'task': case 'stage': return plan.units.some(u => u.id === subject.id && u.kind === subject.kind && !u.retired)
    case 'document': return own(plan.documents, subject.id) !== undefined
    case 'section': return Object.values(plan.documents).filter(d => own(d.sections, subject.id) !== undefined).length === 1
    case 'requirement': return plan.requirements.some(r => r.id === subject.id)
    case 'change': return true
    default: return false
  }
}

export function approvalTarget({ plan, facts }, input) {
  if (input.action === 'accept') {
    const scope = requestScope(plan, input)
    return { scope, subject: subjectId(scope), type: input.type, revision: intentOf(plan) }
  }
  const unit = plan.units.find(u => u.id === input.unit)
  const scope = input.subject ?? (unit ? { kind: unit.kind, id: unit.id } : { kind: 'plan', id: plan.id })
  const subject = subjectId(scope)
  if (!validSubject(plan, scope) || input.type && !types.includes(input.type) ||
      unit && (subject !== unit.id || scope.kind !== unit.kind)) throw Error('INVALID_SUBJECT')
  if (scope.kind === 'change' && !own(facts.subjectRevisions, subject)) throw Error('CHANGE_REQUIRED')
  return { scope: { kind: scope.kind, id: subject === 'plan' ? plan.id : scope.id }, subject, type: input.type,
    revision: own(facts.subjectRevisions, subject) ?? intentOf(plan) }
}

export function localApproval(ctx, input) {
  const { actor, plan, policy, state } = ctx
  const { scope, subject, revision } = approvalTarget(ctx, input)
  const result = voteResult(ctx, scope, input.action === 'accept', input.type)
  if (result === undefined) throw Error('RESULT_UNKNOWN')
  const scopeResult = input.action === 'review' && policy.review?.mode === 'manual' && byResult(input.type) ?
    resultRevision(ctx, scope, true) : undefined
  const rows = state[input.action === 'review' ? 'reviews' : 'approvals'] ?? []
  const previous = rows.findLast(row => row.subject === subject && row.id === actor.id &&
    row.principal === actor.principal && row.type === input.type &&
    (input.action === 'review' ? !row.scope || row.scope.kind === scope.kind :
      row.generation === plan.generation && sameScope(acceptanceScope(plan, row.scope ?? row.subject), scope)))
  if (input.supersedes != null && previous?.operationId !== input.supersedes) throw Error('SUPERSESSION_INVALID')
  const remarks = input.remarks ?? []
  if (!validApprovalFields({remarks,principal:actor.principal}) || remarks.some(r => !text(r?.id) || r.author && r.author !== actor.id ||
      r.resolved && !text(r.response)) || new Set(remarks.map(r => r.id)).size !== remarks.length) throw Error('INVALID_REMARK')
  const open = previous?.remarks?.filter(r => r.required && !r.resolved && !remarks.some(n => n.id === r.id && n.resolved)) ?? []
  if (remarks.some(r => open.some(o => o.id === r.id) && !r.required)) throw Error('OPEN_REMARK')
  return { source: 'user', id: actor.id, principal: actor.principal, independent: actor.independent,
    subject, scope, type: input.type, revision,
    generation: plan.generation, result: result ?? undefined, scopeResult, policyDigest: decisionPolicyDigest(policy), authorized: true,
    decision: input.decision ?? 'approved', operationId: input.operationId, supersedes: previous?.operationId,
    remarks: [...open.filter(o => !remarks.some(r => o.id === r.id)), ...remarks.map(r => ({ ...r, author: actor.id }))] }
}

export function localHistory(rows, transitions, at) {
  const replaced = new Set(rows.map(r => r.supersedes).filter(Boolean))
  return rows.map(row => {
    let revision = row.revision
    for (const change of transitions ?? []) {
      if (change.from !== revision || row.subject === 'plan' || change.subjects.includes('plan') ||
          change.subjects.includes(row.subject) || row.scope?.kind === 'change') continue
      revision = change.to
    }
    return { ...row, revision, originalRevision: row.revision, superseded: replaced.has(row.operationId), at: at(row.operationId) }
  })
}

export function requiredReviews(ctx, action) {
  const { policy, plan, unit } = ctx
  const review = policy.review ?? {}
  const groups = [], reasons = []
  const fail = message => reasons.push({ status: 'BLOCKED', code: 'REVIEW_POLICY', message })
  const final = action === 'accept' || action === 'complete'
  const activation = action === 'activate' || action === 'create'
  const relevant = ctx.relevant ?? (unit ? scopeIds(plan, unit) : undefined)
  function applies(rule) {
    if (rule.required === false) return false
    if (action !== 'review' && rule.actions && !rule.actions.includes(activation ? 'activate' : action) && !rule.actions.includes(action)) return false
    if (action !== 'review' && !rule.actions && !final && byResult(rule.type)) return false
    const id = subjectId(rule.subject)
    if (activation && !rule.actions && id !== 'plan') return false
    if (typeof rule.subject === 'object' && !validSubject(plan, rule.subject) || rule.type && !types.includes(rule.type)) {
      fail('Неизвестный тип или предмет согласования')
    }
    if (relevant && rule.subject?.kind === 'requirement') {
      if (ctx.acceptanceScope?.kind === 'requirement') return ctx.acceptanceScope.id === id
      return plan.requirements.find(d => d.id === id)?.units?.some(u => relevant.has(u))
    }
    return !relevant || !plan.units.some(u => u.id === id) || relevant.has(id)
  }
  if (!modes.includes(review.mode ?? 'full')) fail('Неизвестный режим ревью')
  const rules = [...(review.rules ?? [])]
  if (review.plan?.required) rules.push({ ...review.plan, subject: 'plan' })
  for (const rule of rules.filter(applies)) groups.push({ minimum: 1, rules: [rule] })
  for (const group of review.groups ?? []) {
    const minimum = group.minimum ?? 1
    const active = group.rules.filter(applies)
    if (!active.length) continue
    if (!Number.isSafeInteger(minimum) || minimum < 1 || minimum > active.length) fail('Недостижимая группа согласования')
    else groups.push({ minimum, rules: active })
  }
  if ((review.required || final && policy.acceptance?.require?.includes('review')) && !groups.length)
    fail('Нет правил обязательного ревью')
  return { groups, subjects: [...new Set(groups.flatMap(g => g.rules.map(r => subjectId(r.subject))))], reasons }
}

export function checkReviews(input, out) {
  const { action } = input
  if (!['implement', 'resume', 'claim', 'deliver', 'accept', 'complete', 'create', 'activate'].includes(action) &&
      !(action === 'write' && input.unit != null)) return
  checkGroups(input, out, requiredReviews(input, action))
}

function checkGroups(input, out, { groups, reasons, matches }) {
  const { facts } = input
  out.merge({ reasons })
  for (const group of groups) {
    const successes = [], failures = [], scoped = [], other = []
    for (const rule of group.rules) {
      const probe = outcome(input)
      quorum(input, probe, rule, facts.reviews)
      const relevant = !matches || matches(rule)
      if (!probe.reasons.length) (relevant ? successes : other).push(probe.used)
      else {
        const failed = probe.finish({ rejectionTimes: probe.used.rejectionTimes })
        failures.push(failed)
        if (relevant) scoped.push(failed)
      }
    }
    // Для события хотя бы одно одобрение группы должно относиться к его предмету.
    if (matches && !successes.length && other.length >= group.minimum) {
      const unknown = scoped.filter(r => r.status === 'UNKNOWN')
      for (const result of unknown.length ? unknown : scoped) out.merge(result)
    }
    successes.push(...other)
    if (successes.length < group.minimum) {
      const unknown = failures.filter(r => r.status === 'UNKNOWN')
      for (const result of successes.length + unknown.length >= group.minimum ? unknown : failures) {
        out.merge(result)
        if (result.rejectionTimes) (out.used.rejectionTimes ??= []).push(...result.rejectionTimes)
      }
    } else for (const used of successes.slice(0, group.minimum)) {
      out.used.approvals.push(...used.approvals)
      if (used.reviewOrder) (out.used.reviewOrder ??= []).push(...used.reviewOrder)
    }
  }
}

// У решения по предмету учитываются и правила с ограничением на будущие действия.
// Альтернативная группа проверяется целиком, даже если у правил разные предметы.
export function reviewRules(ctx, row) {
  const required = requiredReviews({ ...ctx, unit: undefined }, 'review')
  const matches = rule => sameSubject(row, rule, ctx.plan)
  const applies = rule => matches(rule) && (!rule.type || row.type === rule.type)
  const groups = required.groups.filter(group => group.rules.some(applies))
  if (!groups.length) {
    const review = ctx.policy.review ?? {}
    const optional = [...(review.rules ?? []), ...(review.groups ?? []).flatMap(group => group.rules)]
    if (review.plan) optional.push({ ...review.plan, subject: 'plan' })
    const rules = optional.filter(rule => rule.required === false && applies(rule) &&
      ruleSources(rule).some(source => source !== 'none'))
    groups.push({ minimum: 1, rules: rules.length ? rules : [{ subject: row.scope, type: row.type, source: 'user' }] })
  }
  const local = groups.some(group => group.rules.some(rule => applies(rule) && ruleSources(rule).includes('user')))
  return { groups, reasons: required.reasons, local, matches }
}

export function reviewOutcome(ctx, rules) {
  const out = outcome(ctx)
  checkGroups(ctx, out, rules)
  return out.finish({ used: publicEvidence(out.used) })
}

export function reviewChange(before, after, policy, facts) {
  const changed = []
  const graph = (plan, extra) => {
    const edges = [...(extra?.edges ?? [])]
    for (const [id, doc] of Object.entries(plan.documents)) {
      for (const section of Object.keys(doc.sections ?? {})) edges.push([section, id])
    }
    for (const delta of plan.requirements) {
      for (const id of [...(delta.units ?? []), ...(delta.checks ?? [])]) edges.push([delta.id, id])
    }
    for (const unit of plan.units) {
      if (unit.parent) edges.push([unit.id, unit.parent], [unit.parent, unit.id])
      for (const dep of unit.dependsOn ?? []) edges.push([dep.id ?? dep, unit.id])
    }
    for (const check of plan.checks) if (check.unit) edges.push([check.unit, check.id])
    return { complete: extra?.complete ?? true, externalUnknown: extra?.externalUnknown, edges }
  }
  for (const k of ['goal', 'title', 'schema', 'type', 'workflow', 'sync', 'noDeltaReason'])
    if (before[k] !== after[k]) changed.push('plan')
  for (const key of ['units', 'requirements', 'checks', 'documents']) {
    const byId = plan => key === 'documents' ? plan.documents : Object.fromEntries(plan[key].map(i => [i.id, i]))
    const a = byId(before), b = byId(after)
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const previous = own(a, id), current = own(b, id)
      if (digest(previous ?? null) === digest(current ?? null)) continue
      changed.push(id)
      if (key !== 'documents') continue
      const oldSections = previous?.sections ?? {}, newSections = current?.sections ?? {}
      for (const section of new Set([...Object.keys(oldSections), ...Object.keys(newSections)]))
        if (digest({ value: own(oldSections, section) }) !== digest({ value: own(newSections, section) })) changed.push(section)
    }
    if (key === 'units' && !changed.length && digest(Object.keys(a)) !== digest(Object.keys(b))) changed.push('plan')
  }
  const selection = facts.reviewSelection
  const result = reviewImpact({ mode: policy.review?.mode, changed,
    before: graph(before, facts.reviewGraph?.before), after: graph(after, facts.reviewGraph?.after),
    selection, minimum: policy.review?.minimum })
  return { ...result, from: intentOf(before), to: intentOf(after), changed,
    ...(policy.review?.mode === 'manual' && { reason: selection?.reason }) }
}


function intentGroups(layers, actions, relevant, plan, basis) {
  const groups = []
  let applicable = false
  const valid = subject => !subject || (subject.kind === 'plan' ?
    ['plan',plan.id].includes(subject.id) : basis.values.has(revisionSubject(subject)))
  for (const {source,review} of layers) {
    const rows = [...(review.groups ?? [])]
    for (const rule of review.rules ?? []) rows.push({rules:[rule]})
    if (review.plan?.required) rows.push({rules:[{...review.plan,subject:{kind:'plan',id:plan.id}}]})
    if (review.minimum?.some(s => !valid(s))) return failure('REVIEW_SUBJECT')
    for (const row of rows) {
      if (row.rules.some(rule => !valid(rule.subject) || rule.type && !types.includes(rule.type)))
        return failure('REVIEW_SUBJECT')
      const rules = row.rules.filter(rule => rule.required !== false && !byResult(rule.type) &&
        (!rule.actions || rule.actions.some(a => actions.includes(a))))
      if (!rules.length) continue
      applicable = true
      const minimum = row.minimum ?? 1
      if (minimum > rules.length) return failure('REVIEW_POLICY')
      // При затронутом предмете проверяем всю альтернативную группу.
      if (relevant && !rules.some(rule => relevant.has(revisionSubject(rule.subject)))) continue
      groups.push({source,minimum,rules})
    }
  }
  if (layers.some(row=>row.review.required) && !applicable) return failure('REVIEW_POLICY')
  return {status:'READY',value:groups}
}

function intentRule(rule, target, facts, now, planId) {
  const people = new Map(), principals = new Map()
  const authors = facts.authors
  let unknown = !Array.isArray(facts.reviews) || facts.reviewsComplete !== true
  const independent = rule.independent === true
  if (independent && (!Array.isArray(authors) || !authors.length || !authors.every(text) || facts.authorsComplete !== true))
    return {status:'UNKNOWN',code:'AUTHORS_UNKNOWN',votes:[]}
  for (const vote of facts.reviews ?? []) {
    if (vote.target !== target || !ruleSources(rule).includes(vote.source) ||
        revisionSubject(vote.subject) !== revisionSubject(rule.subject) ||
        vote.subject?.kind === 'plan' && ![planId,'plan'].includes(vote.subject.id) ||
        !types.includes(vote.type) || byResult(vote.type) || rule.type && vote.type !== rule.type ||
        vote.superseded || vote.revoked || vote.stale || vote.replaced || vote.authorized === false ||
        vote.expiresAt && compareDecisionTimes(vote.expiresAt,now) <= 0) continue
    if (vote.unavailable || !text(vote.id) || !text(vote.principal) || vote.authorized !== true ||
        !text(vote.at) || !approvalTime(vote.at,now) ||
        vote.expiresAt != null && !Number.isFinite(compareDecisionTimes(vote.expiresAt,now)) ||
        vote.source === 'agent' && vote.reportVerified !== true) {
      unknown = true
      continue
    }
    if (independent && (authors.includes(vote.principal) || authors.includes(vote.id) || vote.independent === false)) continue
    if (independent && vote.independent !== true) { unknown = true; continue }
    if (vote.decision === 'rejected' || vote.remarks?.some(r=>r.required && !r.resolved))
      return {status:'BLOCKED',code:'APPROVAL_REJECTED',votes:[]}
    if (vote.decision === 'approved') {
      const key = JSON.stringify([vote.source,vote.id])
      if (principals.has(key) && principals.get(key)!==vote.principal)
        return {status:'UNKNOWN',code:'APPROVER',votes:[]}
      principals.set(key,vote.principal)
      people.set(vote.principal,vote)
    }
  }
  const votes = [...people.values()]
  if (facts.reviewsComplete === true && votes.length >= (rule.quorum ?? 1)) return {status:'READY',votes}
  return {status:unknown?'UNKNOWN':'BLOCKED',code:unknown?'APPROVAL_INCOMPLETE':'QUORUM_MISSING',votes}
}

// Доступно и при нехватке голосов для просмотра. Только admission READY
// разрешает условный переход, согласование результата сюда не входит.
export function revisionAdmission(scope,facts={},now,planId) {
  const votes = [], reasons = []
  for (const group of scope.groups) {
    const rows = group.rules.map(rule=>intentRule(rule,scope.target,facts,now,planId))
    const count = status => rows.filter(r=>r.status===status).length
    votes.push(...rows.flatMap(row=>row.votes))
    if (count('READY') >= group.minimum) continue
    const status = count('READY') + count('UNKNOWN') >= group.minimum ? 'UNKNOWN' : 'BLOCKED'
    const {code} = rows.find(row=>row.status===status)
    reasons.push({status,code,message:code,source:group.source})
  }
  return {votes,reasons,status:reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':reasons.length?'UNKNOWN':'READY'}
}

/**
 * @param {import('../types.js').RevisionPlan} current
 * @param {import('../types.js').RevisionPlan} candidate
 * @param {import('../types.js').Stamp} expected
 * @returns {import('../types.js').CoreOperationResult<import('../types.js').ReviewScope>}
 */
export function reviewRevision(current,candidate,expected) {
  if (!current.stamp || !expected || digest(current.stamp)!==digest(expected) || current.intent!==expected.intent ||
      candidate.id!==expected.id || current.id!==expected.id) return failure('STALE_REVISION')
  for (const plan of current.status==='draft'?[candidate]:[current,candidate]) {
    const nodes = new Set(plan.preparation?.nodes?.map(row=>row.id))
    if (!validDecisionLinks(plan.graph,plan.graph.preparation,nodes,plan.id)) return failure('DECISION_LINK')
  }
  const before = revisionBasis(current), after = revisionBasis(candidate)
  const changed = [...new Set([...before.values.keys(),...after.values.keys()])]
    .filter(id=>before.values.get(id)!==after.values.get(id))
  const activation = candidate.action==='activate', draft = current.status==='draft'
  const original = current.firstApproval ?? 'activate'
  const actions = activation ? ['activate'] : [original,'revise']
  const active = draft ? candidate : current
  const review = active.graph.settings.review ?? {}
  const layers = candidate.effective.obligations.review.filter(row=>row.source!=='plan')
  const proposed = intentGroups(candidate.effective.obligations.review,actions,null,candidate,after)
  if (proposed.status!=='READY' && (!draft || activation || proposed.reasons[0].code==='REVIEW_SUBJECT')) return proposed
  if (active.graph.settings.review) layers.push({source:'plan',review})
  const mode = review.mode ?? 'full'
  const reasons = []
  if (digest(current.links??[])!==digest(candidate.links??[])) reasons.push('WORKSPACE_LINKS')
  if (activation) reasons.push('ACTIVATION')
  if (draft) reasons.push('DRAFT')
  if (mode==='full') reasons.push('FULL')
  if (changed.includes('policy') || changed.includes('order')) reasons.push('COMMON_TERMS')
  // Учитываем и старую границу влияния. Например, удаление affects
  // или изменение основания решения без адресатов требует полного охвата.
  const edges = [...before.edges,...after.edges]
  const affected = new Set(changed)
  for (const id of affected) for (const [from,to] of edges) if (id===from) affected.add(to)
  const unknown = [current,candidate].some(plan=>plan.graph.preparation?.decisions?.some(row=>
    affected.has('decision:'+row.id) && (!row.affects?.length || row.affects.some(ref=>ref.kind==='plan'))))
  if (unknown || candidate.facts?.impactComplete===false || changed.some(s=>s.startsWith('file:')) ||
      current.intent!==candidate.intent && !changed.length) reasons.push('IMPACT_UNKNOWN')
  const mandatory = new Set((review.minimum ?? []).map(revisionSubject))
  const selection = candidate.facts?.selection
  const subjects = new Set([...mandatory,...changed])
  if (!reasons.length && mode==='manual') {
    if (selection?.authorized == null) return failure('SELECTION_REQUIRED','UNKNOWN')
    if (!selection.authorized || !text(selection.reason) || !selection.subjects?.length ||
        selection.subjects.some(s=>revisionSubject(s)!=='plan' && !before.values.has(revisionSubject(s)) &&
          !after.values.has(revisionSubject(s)))) return failure('INVALID_SELECTION')
    for (const ref of selection.subjects) subjects.add(revisionSubject(ref))
    if (subjects.has('plan')) reasons.push('MANUAL_FULL')
  }
  if (mandatory.has('plan')) reasons.push('MINIMUM_FULL')
  if (reasons.length) {
    for (const id of [...before.values.keys(),...after.values.keys()]) subjects.add(id)
  } else {
    for (const id of subjects) for (const [from,to] of edges) if (id===from) subjects.add(to)
    reasons.push(mode==='manual'?'MANUAL':'IMPACT')
  }
  subjects.add('plan')
  const required = draft && !activation ? {status:'READY',value:[]} :
    intentGroups(layers,actions,subjects,active,draft?after:before)
  if (required.status!=='READY') return required
  const groups = required.value
  const target = digest({expected,action:candidate.action,intent:candidate.intent,policy:candidate.policy,
    mapping:candidate.mapping,exclusions:candidate.exclusions,subjects:[...subjects],groups,selection,deltas:candidate.deltas?.map(
      ({id,base,proposed,move})=>({id,base,proposed,move})),basis:candidate.preparation?.basis,
    links:candidate.links,actor:candidate.actor})
  const scope = {mode,changed,subjects:[...subjects],before:before.edges,after:after.edges,groups,reasons,target,selection}
  return {status:'READY',value:{...scope,admission:revisionAdmission(scope,candidate.facts,candidate.now,candidate.id)}}
}
