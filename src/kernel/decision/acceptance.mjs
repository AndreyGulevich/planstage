import { scenarios } from '../planning/sources.mjs'
import { deltaRevision } from '../planning/preparation.mjs'
import { reservation } from './reservation.mjs'
import { resolveCoordination } from './authority.mjs'
import { resultRevision } from './result.mjs'
import { coverage } from '../planning/coverage.mjs'
import { waitKey, waitUnits } from './links.mjs'
import { revisionSubject, outcomeTarget, basisMatches, exceptionMatches, validBasis } from './basis.mjs'
import { evidenceSources, evidenceStatus, publicationFields } from './clients.mjs'
import { digest, failure, sha256 } from '../hash.mjs'
import { requiredWork, approvalTime, decisionPolicyDigest, acceptanceScope, sameScope, current, descendants, fresh, hash, outcome, own, publicEvidence, text } from './common.mjs'
import { verifyImplementation } from '../checks.mjs'
import { acceptanceContext, checkObligations, resultObligations } from './obligations.mjs'
import { deliveryDecision, deliveryParts, bindParts, verifyParts, collectParts, dependencyDeliveries } from './delivery.mjs'
import { acceptanceRules, outcomeVotes, checkReviews, quorum } from './review.mjs'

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

// Для частичного решения учитываем только адресованные работы. Весь
// граф, в том числе сквозные условия, проверяется при complete.
function outcomeWork(plan,subject,need) {
  const {graph}=plan.effective
  const whole=subject.kind==='plan'
  const roots=whole?[undefined]:subject.kind==='requirement'?
    graph.requirements.find(row=>row.id===subject.id).units:[subject.id]
  const ids=new Set(),leaves=new Set(),delivery=new Map()
  function include(root) {
    const {required,emptyGroups}=requiredWork(graph,root)
    if (!required.length && root && graph.units.find(u=>u.id===root)?.kind!=='group') required.push({id:root})
    if (emptyGroups.length || !required.length) need(false,'IMPLEMENTATION_EMPTY',root)
    for (const {id} of required) {
      leaves.add(id)
      for (let row=graph.units.find(u=>u.id===id);row;row=graph.units.find(u=>u.id===row.parent)) {
        ids.add(row.id)
        if (row.id===root) break
      }
    }
  }
  for (const root of roots) include(root)
  const {stamp,facts}=plan
  const edges=plan.waits?.edges??[]
  const local=ref=>waitKey(ref.key)===waitKey(stamp)
  const incoming=edges.filter(e=>local(e.to)&&e.condition==='delivered').map(e=>e.to.id)
  const external=[]
  if (graph.settings.delivery.strategy!=='none') for (const root of roots) {
    const parts=deliveryParts(graph,root,incoming)
    if (parts.status==='READY') collectParts(delivery,parts.value)
    else need(false,parts.reasons[0].code,root)
  }
  // Явная зависимость от необязательной работы также остаётся условием
  // приёмки. Независимые пропущенные задачи не становятся обязательными.
  const checked=new Set()
  for (const id of ids) {
    const row=graph.units.find(u=>u.id===id)
    for (const dep of row.dependsOn??[]) {
      const key=dep.id??dep
      if (!edges.some(e=>e.source==='local' && local(e.from) && local(e.to) && e.from.id===id &&
          e.to.id===key && e.condition===(dep.condition??graph.settings.execution.dependency)))
        need(undefined,'DEPENDENCY_UNKNOWN',key)
    }
    for (const edge of edges) {
      if (checked.has(edge) || !local(edge.from) || edge.from.kind!=='plan' &&
          !waitUnits({...graph,contracts:plan.contracts},edge.from).some(u=>u.id===id)) continue
      checked.add(edge)
      if (plan.cancelled?.includes(waitKey(edge.to.key))) need(false,'DEPENDENCY_CANCELLED',edge.to.id)
      else if (local(edge.to) && ['done','delivered'].includes(edge.condition)) {
        if (edge.to.revision!==stamp.revision) need(undefined,'DEPENDENCY_UNKNOWN',edge.to.id)
        include(edge.to.id)
        if (edge.condition==='delivered') {
          if (!edge.parts?.length) need(undefined,'DELIVERY_MISSING',edge.to.id)
          else collectParts(delivery,edge.parts)
        }
      } else if (edge.condition==='delivered') external.push(edge)
      else need(facts.satisfies?.(structuredClone(edge),structuredClone(stamp)),'DEPENDENCY_CONDITION',edge.to.id)
    }
  }
  if (whole) for (const {results} of delivery.values()) for (const id of results) leaves.add(id)
  for (const id of ids) {
    if (facts.blocked?.includes(id)) need(false,'UNIT_BLOCKED',id)
    if (facts.stale?.includes(id)||plan.stale?.includes(id)) need(undefined,'PROGRESS_UNKNOWN',id)
    need(own(facts.criteria,id),'CRITERION_REQUIRED',id)
    if (plan.progress?.[id]!=='done') need(false,'IMPLEMENTATION_PENDING',id)
  }
  for (const id of leaves) {
    if (plan.tasks && !plan.tasks.some(t=>t.unitId===id && t.done)) need(false,'TASK_PENDING',id)
    if (!hash(own(plan.results,id))) need(undefined,'RESULT_UNKNOWN',id)
  }
  return {ids,parts:[...delivery.values()],external}
}

function extraConditions(plan,evidence,action,target,need) {
  const {obligations,settings}=plan.effective
  const required=new Set(obligations.acceptance)
  const reusable=new Set()
  if (action==='complete') for (const key of obligations.complete) {
    const extra=obligations.sources['complete.'+key]?.every(origin=>origin==='settings.complete.require')
    if (extra && settings.complete?.enabled===false) continue
    if (extra && !required.has(key) && settings.complete.verifyBeforeReceipt===false) reusable.add(key)
    required.add(key)
  }
  const controls=[]
  for (const kind of required) {
    if (['implementation','checks','review','delivery'].includes(kind)) continue
    const rows=evidence.filter(row=>row?.kind===kind && row.target===target && !row.superseded)
    // Предыдущий допуск даёт основание только для неизменного результата.
    // Явный отзыв нельзя скрыть сохранённым успехом.
    const prior=plan.receipt?.basis
    if (!rows.length && reusable.has(kind) && prior?.target===target)
      rows.push(...(prior.controls??[]).filter(row=>row.kind===kind && row.target===target))
    if (rows.length!==1) need(undefined,'CONDITION_UNKNOWN',kind)
    for (const row of rows) {
      if (row.revoked || row.reverted || row.authorized===false || row.stale || row.replaced)
        need(false,'CONDITION_REVOKED',kind)
      if (!text(row.id)||!text(row.source)||row.complete!==true||row.authorized!==true||row.revoked!==false||
          row.unavailable||!text(row.observedAt)||!approvalTime(row.observedAt,plan.now)||
          row.expiresAt!=null && !fresh(row,plan.now)) need(undefined,'CONDITION_UNKNOWN',kind)
      if (text(row.source)) need(evidenceSources.includes(row.source),'CONDITION_SOURCE',kind)
      if (row.source==='agent') need(row.reportVerified,'AGENT_REPORT',kind)
      if (row.source==='artifact' || row.checksum!=null) {
        const log=own(plan.facts.logs,row.id)
        need(typeof log==='string' && hash(row.checksum)?sha256(log)===row.checksum:undefined,'EVIDENCE_CHECKSUM',kind)
      }
      need(row.passed,'CONDITION_REQUIRED',kind)
      if (['release','deployment'].includes(kind) && !publicationFields(kind,row)) need(undefined,'PUBLICATION_UNKNOWN',kind)
      const {id,source,version,environment,observedAt,expiresAt,authorized,revoked,passed,complete}=row
      controls.push({kind,target,id,source,version,environment,observedAt,expiresAt,authorized,revoked,passed,complete,
        checksum:row.checksum,reportVerified:row.reportVerified})
    }
  }
  const versions=controls.filter(row=>['release','deployment'].includes(row.kind)).map(row=>row.version).filter(text)
  if (new Set(versions).size>1) need(false,'VERSION_MISMATCH')
  return {required,controls}
}

function approvalSubjects(graph,subject,ids) {
  const scope=graph.settings.acceptance.scope
  if (!scope) return [subject]
  if (typeof scope==='object') {
    const selected=acceptanceScope(graph,scope)
    if (!selected || subject.kind!=='plan' && !sameScope(selected,subject)) return []
    return [selected]
  }
  if (subject.kind!=='plan') return scope===subject.kind?[subject]:[]
  if (scope==='plan') return [subject]
  const rows=scope==='requirement'?graph.requirements:graph.units.filter(u=>u.kind===scope && ids.has(u.id))
  return (rows??[]).map(row=>({kind:scope,id:row.id}))
}

/** @param {import('../types.js').OutcomePlan} plan
 * @param {import('../types.js').Observation[]} evidence
 * @param {'accept'|'complete'} action
 * @returns {import('../types.js').CoreResult} */
export function evaluateOutcome(plan,evidence,action) {
  if (!['accept','complete'].includes(action)) return failure('INVALID_ACTION')
  if (!Array.isArray(evidence) || !plan.facts) return failure('EVIDENCE_UNKNOWN','UNKNOWN')
  const graph={...plan.effective.graph,id:plan.stamp.id}
  const subject=acceptanceScope(graph,action==='complete'?'plan':plan.subject??'plan')
  if (!subject) return failure('ACCEPTANCE_SUBJECT')
  const reasons=[]
  function need(value,code,id=subject.id) {
    if (value!==true) reasons.push({status:value===false?'BLOCKED':'UNKNOWN',code,message:id,target:id})
  }
  const target=outcomeTarget(plan,subject)
  if (!target) need(undefined,'RESULT_UNKNOWN')
  if (plan.status!=='active') need(false,'PLAN_INACTIVE')
  if (plan.pending || plan.facts.pendingOperations?.length) need(false,'PENDING_OPERATION')
  if (plan.leases?.length) need(false,'ACTIVE_RESERVATION')
  const {ids,parts,external}=outcomeWork(plan,subject,need)
  const dependencies=dependencyDeliveries(plan,external)
  if (dependencies.status!=='READY') reasons.push(...dependencies.reasons)
  const {required,controls}=extraConditions(plan,evidence,action,target,need)
  const delivery=verifyParts(bindParts(plan,parts),evidence)
  if (delivery.status!=='READY') reasons.push(...delivery.reasons)
  if (!parts.length && required.has('delivery')) need(false,'DELIVERY_POLICY')
  const relevant=subject.kind==='plan'?undefined:new Set(['plan',...graph.units.filter(u=>ids.has(u.id)).map(revisionSubject)])
  const linked=new Set()
  if (relevant) for (const row of graph.requirements??[]) if (row.units?.some(id=>ids.has(id))) {
    relevant.add('requirement:'+row.id)
    for (const check of row.checks??[]) linked.add(check)
  }
  const checks=coverage(plan,evidence)
  const report=checks.status==='READY'?checks.value:checks.report
  const applies=id=>{
    const row=plan.effective.obligations.checks.find(c=>c.id===id)
    return !relevant || !row?.unit || ids.has(row.unit) || linked.has(id)
  }
  if (checks.status!=='READY') for (const reason of checks.reasons) {
    if (report && report.required.includes(reason.target) && !applies(reason.target) &&
        reason.code!=='CRITERION_REFUTED') continue
    reasons.push({...reason,status:reason.status??checks.status})
  }
  if (required.has('checks') && !report?.required.some(applies)) need(undefined,'CHECK_REQUIRED')
  const scope=approvalSubjects(graph,subject,ids)
  if (!scope.length) need(false,'ACCEPTANCE_SUBJECT')
  const {votes,reasons:issues}=outcomeVotes(plan,evidence,action,scope,relevant,required.has('review'))
  reasons.push(...issues)
  const status=reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':reasons.length?'UNKNOWN':'READY'
  const basis={target,subject,scope,votes,controls,dependencies:dependencies.value,deliveries:delivery.status==='READY'?delivery.value:[],
    checks:report?.confirmed.filter(row=>applies(row.check)),results:[...ids]}
  const automatic=status==='READY' && graph.settings.acceptance.mode==='automatic'
  return {version:1,status,reasons,coverage:report,subject,target,
    ...(status==='READY' && {basis}),...(automatic && {automatic:{target,subject}})}
}
