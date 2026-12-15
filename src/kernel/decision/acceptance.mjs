import { digest, sha256 } from '../hash.mjs'
import { current, descendants, done, fresh, hash, outcome, own, text } from './common.mjs'
import { quorum } from './review.mjs'

const modes = ['none', 'automatic', 'manual', 'independent', 'combined', 'agent', 'external']
const controls = ['checks', 'verification', 'release', 'deployment', 'planning', 'sync']

function exception(input, out, condition) {
  const { facts, policy, unit, now } = input
  const allowed = own(policy.acceptance?.exceptions, condition)
  if (!Array.isArray(allowed) || !Array.isArray(facts.exceptions)) return false
  const valid = facts.exceptions.find(e => e.condition === condition && e.subject === (unit ?? 'plan') &&
    allowed.includes(e.kind) && text(e.id) && text(e.reason) && e.authorized === true && !e.revoked &&
    e.revision === out.revision && e.policyDigest === out.policyDigest && e.decision === 'approved' &&
    (e.expiresAt == null || fresh(e, now)) && (!['transfer', 'defer'].includes(e.kind) || text(e.followUp)) &&
    (!['transfer', 'exclude'].includes(e.kind) || e.revised === true))
  if (valid) out.warn('EXCEPTION', 'Разрешено исключение для условия', condition)
  return Boolean(valid)
}

function requirements(input, out, approval) {
  const { plan, unit, facts, now } = input
  const items = descendants(plan, unit)
  const applies = check => !unit || !check.unit || items.some(u => u.id === check.unit)
  if (!done(plan, unit)) out.block('IMPLEMENTATION_PENDING', 'Не завершены обязательные результаты')
  if (items.some(u => u.blocked)) out.block('UNIT_BLOCKED', 'Этап приостановлен')
  if (facts.pendingOperations?.length) out.block('PENDING_OPERATION', 'Есть незавершённые операции')
  const required = new Set(approval.require ?? [])
  if (plan.checks?.some(check => applies(check) && check.required !== false)) required.add('checks')
  for (const condition of required) {
    if (['implementation', 'review', 'delivery'].includes(condition)) continue
    if (!controls.includes(condition)) {
      out.block('CONDITION_INVALID', 'Неизвестное условие приёмки', condition)
      continue
    }
    const observation = own(facts, condition)
    if (observation?.status !== 'READY' && exception(input, out, condition)) continue
    if (current(observation, now, out, 'CONDITION_REQUIRED', condition)) {
      if (observation.source != null) {
        if (!['manual', 'git', 'gitlab', 'github', 'ci', 'test', 'artifact', 'agent', 'external'].includes(observation.source) ||
            observation.project !== plan.project || observation.plan !== plan.id ||
            observation.revision !== out.revision || observation.policyDigest !== out.policyDigest) {
          out.block('EVIDENCE_MISMATCH', 'Свидетельство получено для другого предмета или политики', condition)
        }
        out.need(observation.authorized, 'EVIDENCE_AUTHORITY', 'Не подтверждены полномочия источника', condition)
        if (observation.revoked == null || observation.complete !== true || !text(observation.id) ||
            !text(observation.input) || !text(observation.output) || !text(observation.observedAt)) {
          out.unknown('EVIDENCE_INCOMPLETE', 'Свидетельство неполно', condition)
        }
        if (observation.source === 'agent') out.need(observation.reportVerified, 'AGENT_REPORT', 'Нет проверенного отчёта агента', condition)
      }
      if (observation.checksum != null) {
        const log = own(facts.logs, observation.id)
        out.need(typeof log === 'string' ? sha256(log) === observation.checksum : undefined,
          'EVIDENCE_CHECKSUM', 'Содержимое журнала не подтверждено', condition)
      }
      out.need(['READY', 'BLOCKED'].includes(observation.status) ? observation.status === 'READY' : undefined,
        'CONDITION_REQUIRED', 'Не выполнено условие приёмки', condition)
    }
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
  const sources = { manual: ['user'], independent: ['user', 'gitlab', 'github', 'external'], agent: ['agent'], external: ['external', 'gitlab', 'github'] }
  const groups = mode === 'combined' ? acceptance.approvals : [{ sources: sources[mode], independent: mode === 'independent' }]
  if (!Array.isArray(groups) || !groups.length) return out.block('ACCEPTANCE_POLICY', 'Не заданы группы приёмки')
  for (const rule of groups) quorum(input, out, { subject: unit ?? 'plan', ...rule, acceptance: true }, approvals)
}

export function verifyClosure({ plan, receipt, checksum, policy = {}, now, proof, requireIndependent = false }) {
  const out = outcome({ action: 'closure', plan, policy, facts: { checksum, proof } })
  if (!receipt) {
    out.need(receipt === null ? false : undefined, 'RECEIPT_REQUIRED', 'Нет протокола')
    return out.finish()
  }
  const files = receipt.files
  if (receipt.version !== 1 || digest(receipt) !== checksum || receipt.project !== plan.project ||
      receipt.plan !== plan.id || receipt.generation !== plan.generation || receipt.revision !== out.revision ||
      receipt.policyDigest !== out.policyDigest || receipt.decision !== 'accepted' || !hash(receipt.preview) ||
      !text(receipt.strategy) || !text(receipt.from) || !text(receipt.to) || !Array.isArray(files) || !files.length ||
      files.some(file => !text(file.path) || (file.before !== null && !hash(file.before)) || (file.after !== null && !hash(file.after)) ||
        file.before === null && file.after === null) || new Set(files.map(f => f.path)).size !== files.length) {
    out.block('RECEIPT_MISMATCH', 'Не совпадает состав протокола, предмет или редакция')
  }
  if (requireIndependent || policy.acceptance?.independentClosure) {
    if (current(proof, now, out, 'CLOSURE_PROOF')) {
      if (proof.status != null && proof.status !== 'READY') {
        out.need(proof.status === 'BLOCKED' ? false : undefined, 'CLOSURE_PROOF', 'Недоступное или отрицательное подтверждение')
      }
      if (!text(proof.id) || proof.checksum !== checksum) out.block('CLOSURE_SUBJECT', 'Не совпадает независимое подтверждение')
      for (const key of ['independent', 'authorized', 'reproduced']) out.need(proof[key], 'CLOSURE_PROOF', 'Нет независимого воспроизведения закрытия')
      out.need(proof.revoked == null ? undefined : proof.revoked === false, 'CLOSURE_REVOCATION', 'Не проверен отзыв')
    }
  }
  return out.finish()
}
