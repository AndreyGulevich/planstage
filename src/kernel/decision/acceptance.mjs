import { scenarios } from '../planning/sources.mjs'
import { deltaRevision } from '../planning/preparation.mjs'
import { reservation } from './reservation.mjs'
import { resolveCoordination } from './authority.mjs'
import { resultRevision } from './result.mjs'
import { basisMatches, exceptionMatches, validBasis } from './basis.mjs'
import { evidenceStatus } from './clients.mjs'
import { digest } from '../hash.mjs'
import { approvalTime, decisionPolicyDigest, acceptanceScope, sameScope, current, descendants, fresh, hash, outcome, own, publicEvidence, text } from './common.mjs'
import { verifyImplementation } from '../checks.mjs'
import { acceptanceContext, checkObligations, resultObligations } from './obligations.mjs'
import { deliveryDecision } from './delivery.mjs'
import { acceptanceRules, checkReviews, quorum } from './review.mjs'

export { acceptanceRules }

const modes = ['none', 'automatic', 'manual', 'independent', 'combined', 'agent', 'external']
const controls = ['checks', 'verification', 'release', 'deployment', 'planning', 'sync']

function exception(input, out, condition) {
  const { facts, unit, now } = input
  if (!Array.isArray(facts.exceptions)) return false
  const scope = input.acceptanceScope ?? acceptanceScope(input.plan, unit ?? 'plan')
  const valid = facts.exceptions.find(e => e?.condition === condition &&
    exceptionMatches(e, input, scope, out) && (e.expiresAt == null || fresh(e, now)))
  if (valid) out.used.exceptions.push({ ...valid, scope })
  if (valid) out.warn('EXCEPTION', 'Разрешено исключение для условия', condition)
  return Boolean(valid)
}

function requiredBehavior({ plan, relevant }, scope) {
  const required = []
  for (const delta of plan.requirements) {
    const removal = delta.operation === 'REMOVED'
    if (!removal && delta.operation !== 'RENAMED') continue
    if (scope.kind === 'requirement' ? scope.id !== delta.id :
      relevant && !delta.units.some(id => relevant.has(id))) continue
    let ids
    try {
      ids = typeof delta.base === 'string' ? scenarios(delta.base) : delta.base?.scenarios?.map(s => s.id)
    } catch { /* Нет гарантии полного перечня сценариев. */ }
    for (const scenario of ids?.length ? ids : [undefined]) required.push({
      requirement: delta.id, scenario, behavior: removal ? 'absent' : 'preserved',
      checks: removal ? [delta.absenceCheck] : delta.checks
    })
  }
  return required
}

function requirements(input, out, approval) {
  const { plan, unit, facts } = input
  const { acceptanceSubject: subject, relevant } = input
  const items = relevant ? plan.units.filter(u => relevant.has(u.id)) : descendants(plan, unit)
  if (subject?.kind === 'requirement') {
    const row = input.planning?.sync?.find(row => row.id === subject.id)
    const proof = row?.implementation
    const revision = deltaRevision(plan.requirements.find(d => d.id === subject.id), plan, input.policy)
    if (!proof || row.revision !== revision || proof.status === 'READY' && proof.revision !== revision)
      out.unknown('IMPLEMENTATION_UNKNOWN', 'Нет подтверждения сценариев требования', subject.id)
    else if (proof.status !== 'READY') out.merge({ reasons: proof.reasons.map(r => ({
      ...r, status: r.unknown ? 'UNKNOWN' : r.status ?? proof.status
    })) })
  }
  const obligations = resultObligations(input)
  out.merge(obligations)
  if (!obligations.results.length || obligations.results.some(r => !r.implemented)) out.block('IMPLEMENTATION_PENDING', 'Не завершены обязательные результаты')
  if (items.some(u => u.blocked)) out.block('UNIT_BLOCKED', 'Этап приостановлен')
  if (facts.pendingOperations?.length) out.block('PENDING_OPERATION', 'Есть незавершённые операции')
  const required = new Set(approval.require ?? [])
  const partial = relevant?.has(facts.partialChecks?.unit) ? facts.partialChecks : undefined
  const coverage = partial?.coverage ?? facts.checks
  const checks = checkObligations({ policy: input.policy, plan, unit, relevant, acceptanceSubject: subject,
    // Фокус определяет доказательства запуска. Обязательства берём для всего предмета.
    selection: facts.checkSelection, coverage, analysis: facts.analysis })
  const deferred = checks.status === 'BLOCKED' && coverage?.status === 'BLOCKED' &&
    !coverage.revoked && !coverage.unavailable && !coverage.stale && coverage.authorized !== false &&
    (!coverage.source || coverage.authorized === true && coverage.complete === true) &&
    checks.reasons.length && checks.reasons.every(r => r.status === 'BLOCKED' && r.code === 'CHECK_FAILED' &&
      checks.required.includes(r.target) && exception(input, out, r.target))
  if (checks.status !== 'READY' && !deferred) out.merge(checks)
  if (checks.required.length) {
    required.add('checks')
    if (coverage?.validUntil != null && !(Date.parse(input.now) < coverage.validUntil))
      out.unknown('CHECK_NOT_CURRENT', 'Истёк срок проверки')
  }
  if (input.policy.checks?.verifyImplementation) {
    const scope = input.acceptanceScope ?? acceptanceScope(plan, unit ?? 'plan')
    const verification = verifyImplementation(facts.verification?.findings, {
      subject: scope, revision: out.revision, result: resultRevision(input, scope), now: input.now,
      required: requiredBehavior(input, scope)
    })
    if (verification.status !== 'READY') out.merge({ reasons: verification.reasons.map(r => ({ ...r, status: verification.status })) })
    required.add('verification')
  }
  for (const condition of required) {
    if (['implementation', 'review', 'delivery'].includes(condition)) continue
    if (!controls.includes(condition)) {
      out.block('CONDITION_INVALID', 'Неизвестное условие приёмки', condition)
      continue
    }
    const observation = condition === 'checks' ? coverage : own(facts, condition)
    const result = evidenceStatus(input, condition, observation)
    // Исключение допустимо для известного отрицательного результата.
    // Оно не отменяет проверку самого свидетельства.
    if (observation?.status === 'BLOCKED' && result.reasons.every(r => r.code === 'CONDITION_REQUIRED') &&
        (condition === 'checks' ? deferred : exception(input, out, condition))) continue
    out.merge(result)
  }
}

export function assessment(input, out) {
  const { action, facts, policy, actor, unit } = input
  if (action !== 'accept' && action !== 'complete') return
  const acceptance = policy.acceptance ?? {}
  const mode = acceptance.mode ?? 'none'
  requirements(input, out, acceptance)
  if (!modes.includes(mode)) return out.block('ACCEPTANCE_MODE', 'Неизвестный режим приёмки')
  if (mode === 'none' || mode === 'automatic') return
  const approvals = facts.acceptances ?? facts.approvals
  if (action === 'accept') {
    if (!actor?.id) out.unknown('APPROVER', 'Нет проверенного принимающего')
    if (mode === 'manual' && actor?.kind === 'agent') out.block('HUMAN_REQUIRED', 'Требуется решение пользователя')
    if (mode === 'independent') out.need(Array.isArray(facts.authors) && actor ?
      !facts.authors.includes(actor.id) && !facts.authors.includes(actor.principal) && actor.independent : undefined,
    'INDEPENDENCE', 'Не доказана независимость принимающего')
    return
  }
  const groups = acceptanceRules(acceptance)
  if (!Array.isArray(groups) || !groups.length) return out.block('ACCEPTANCE_POLICY', 'Не заданы группы приёмки')
  const subject = input.acceptanceScope ?? acceptanceScope(input.plan, unit ?? 'plan')
  for (const rule of groups) {
    if (rule.subject && !sameScope(acceptanceScope(input.plan, rule.subject), subject)) {
      out.block('ACCEPTANCE_SUBJECT', 'Группа голосует по другому предмету')
      continue
    }
    quorum(input, out, { ...rule, subject, acceptance: true }, approvals)
  }
}

// Фиксация автоматического решения хранится в частном состоянии вместе
// с исходом операции. Запись истории в Markdown не даёт разрешения на sync.
export function automaticAcceptance(ctx, scope, revision) {
  return { scope, generation: ctx.plan.generation, revision, policyDigest: decisionPolicyDigest(ctx.policy),
    result: resultRevision(ctx, scope) }
}

export function acceptanceOutcome(ctx, subject) {
  let input
  try {
    const scope = acceptanceScope(ctx.plan, subject)
    if (!scope) throw Error('INVALID_SUBJECT')
    input = acceptanceContext({ ...ctx, action: 'complete' }, { subject: scope })
  } catch {
    const invalid = outcome(ctx)
    invalid.block('ACCEPTANCE_SUBJECT', 'Неизвестный предмет приёмки')
    return invalid.finish({ used: publicEvidence(invalid.used), approvalTimes: [], rejectionTimes: [] })
  }
  const out = outcome(input)
  reservation(input, out, resolveCoordination(input.policy), [])
  checkReviews(input, out)
  // Отделяем голоса по приёмке от согласований, уже попавших в основания.
  const reviewRejections = out.used.rejectionTimes?.length ?? 0
  const reviewApprovals = out.used.approvals.length
  assessment(input, out)
  if (input.policy.acceptance?.mode === 'automatic') {
    const expected = automaticAcceptance(input, input.acceptanceScope, out.revision)
    const recorded = ctx.state?.automaticAcceptances?.findLast(r =>
      r.generation === expected.generation && sameScope(r.scope, expected.scope))
    if (expected.result === undefined || !recorded || recorded.revision !== expected.revision || !out.matchesPolicy(recorded.policyDigest) ||
        recorded.result !== expected.result) out.block('ACCEPTANCE_REQUIRED', 'Нет автоматического решения по этой области')
  }
  out.merge(deliveryDecision(input))
  return out.finish({ used: publicEvidence(out.used),
    approvalTimes: out.used.approvals.slice(reviewApprovals).map(row => row.at),
    rejectionTimes: out.used.rejectionTimes?.slice(reviewRejections) ?? [] })
}

// Голос в истории и действующее решение кворума могут различаться.
export function partialDecisions(ctx, records) {
  const subjects = new Map()
  for (const row of [...records, ...(ctx.state?.automaticAcceptances ?? [])]) {
    if (row.generation != null && row.generation !== ctx.plan.generation) continue
    const scope = acceptanceScope(ctx.plan, row.scope ?? row.subject)
    if (scope && scope.kind !== 'plan') subjects.set(JSON.stringify([scope.kind, scope.id]), scope)
  }
  return [...subjects.values()].map(scope => {
    const { status, reasons, used } = acceptanceOutcome(ctx, scope)
    return { scope, status, reasons, used }
  })
}

export function verifyClosure({ plan, receipt, checksum, policy = {}, now, proof, requireIndependent = false }) {
  const out = outcome({ action: 'closure', plan, policy, facts: { checksum, proof } })
  if (!receipt) {
    out.need(receipt === null ? false : undefined, 'RECEIPT_REQUIRED', 'Нет протокола')
    return out.finish()
  }
  const files = receipt.files
  if (plan.history?.some(r => r.action === 'revert' && r.generation === plan.generation))
    out.block('DELIVERY_REVERTED', 'Результат отменён')
  if (receipt.version !== 1 || !validBasis(receipt.basis) || !basisMatches(receipt, plan, policy) ||
      digest(receipt) !== checksum || receipt.project !== plan.project ||
      receipt.plan !== plan.id || receipt.generation !== plan.generation || receipt.revision !== out.revision ||
      !out.matchesPolicy(receipt.policyDigest) || receipt.decision !== 'accepted' || !hash(receipt.preview) ||
      !text(receipt.strategy) || !text(receipt.from) || !text(receipt.to) || !Array.isArray(files) || !files.length ||
      files.some(file => !text(file?.path) || (file.before !== null && !hash(file.before)) || (file.after !== null && !hash(file.after)) ||
        file.before === null && file.after === null) || new Set(files.map(f => f.path)).size !== files.length) {
    out.block('RECEIPT_MISMATCH', 'Не совпадает состав протокола, предмет или редакция')
  } else if (receipt.basis) {
    // Для локального протокола без явного now сверяем даты с моментом чтения.
    // Как и прежде, для проверки срока действия нужен явный момент наблюдения.
    const observedAt = now === undefined ? new Date().toISOString() : now
    for (const key of ['exceptions', 'approvals', 'reviewOrder', 'deliveries', 'conditions']) {
      for (const row of receipt.basis[key] ?? []) {
        current(row, now, out, 'CLOSURE_EVIDENCE', row.condition ?? row.id)
        if (key === 'approvals' || key === 'reviewOrder')
          out.need(approvalTime(row.at, observedAt), 'CLOSURE_EVIDENCE', 'Не подтверждено время решения проверяющего', row.id)
        if (row.superseded) out.block('CLOSURE_EVIDENCE', 'Основание закрытия заменено', row.id)
      }
    }
  }
  // Краткая историческая форма не даёт нового локального допуска.
  if (requireIndependent || policy.acceptance?.independentClosure || receipt.basis === undefined) {
    current(proof, now, out, 'CLOSURE_PROOF')
    if (proof) {
      if (proof.superseded) out.block('CLOSURE_PROOF', 'Независимое подтверждение заменено')
      if (proof.status != null && proof.status !== 'READY') {
        out.need(proof.status === 'BLOCKED' ? false : undefined, 'CLOSURE_PROOF', 'Недоступное или отрицательное подтверждение')
      }
      out.need(proof.id === undefined ? undefined : text(proof.id), 'CLOSURE_PROOF', 'Не установлен проверяющий')
      for (const key of ['independent', 'authorized', 'reproduced']) out.need(proof[key], 'CLOSURE_PROOF', 'Нет независимого воспроизведения закрытия')
      out.need(proof.revoked == null ? undefined : proof.revoked === false, 'CLOSURE_REVOCATION', 'Не проверен отзыв')
      for (const key of ['checksum', 'project', 'plan', 'generation', 'revision', 'policyDigest', 'strategy',
        'preview', 'from', 'to', 'decision', 'files']) {
        // Прежний проверяющий возвращал только сумму краткого протокола.
        if (receipt.basis === undefined && key !== 'checksum' && proof[key] === undefined) continue
        const expected = key === 'checksum' ? checksum : receipt[key]
        const match = proof[key] === undefined ? undefined : expected !== undefined && digest(proof[key]) === digest(expected)
        out.need(match, 'CLOSURE_SUBJECT', 'Не совпадает независимое подтверждение', key)
      }
    }
  }
  return out.finish()
}
