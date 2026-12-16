import { digest, intentOf } from '../hash.mjs'

export { intentOf as decisionRevision }

// Язык и раскладка новых планов не влияют на допуск к существующему плану.
// Полная конфигурация по-прежнему участвует в просмотре и контроле записи.
function decisionPolicy(policy) {
  const result = { ...policy }
  if (['ru', 'en'].includes(result.language)) delete result.language
  if (result.storage && typeof result.storage === 'object' && !Array.isArray(result.storage) &&
      (['file', 'directory'].includes(result.storage.layout) || !Object.keys(result.storage).length)) {
    const { layout, ...constraints } = result.storage
    if (Object.keys(constraints).length) result.storage = constraints
    else delete result.storage
  }
  return result
}

export const decisionPolicyDigest = policy => digest(decisionPolicy(policy))

// В прежних записях решений сохранён SHA-256 всей политики. Сверяем
// только варианты двух известных параметров, сохраняя каждое другое поле.
function priorDigests(policy) {
  const rules = decisionPolicy(policy)
  const values = new Set()
  const languages = Object.hasOwn(rules, 'language') ? [undefined] : [undefined, 'ru', 'en']
  for (const language of languages) {
    const variant = { ...rules, ...(language && { language }) }
    values.add(digest(variant))
    if (rules.storage === undefined) values.add(digest({ ...variant, storage: {} }))
    if (rules.storage !== undefined && (!rules.storage || typeof rules.storage !== 'object' ||
        Array.isArray(rules.storage) || Object.hasOwn(rules.storage, 'layout'))) continue
    for (const layout of ['file', 'directory']) values.add(digest({ ...variant, storage: { ...rules.storage, layout } }))
  }
  return values
}

export function policyIdentity(policy) {
  const policyDigest = decisionPolicyDigest(policy)
  let prior
  const matchesPolicy = value => value === policyDigest || hash(value) && (prior ??= priorDigests(policy)).has(value)
  return { policyDigest, matchesPolicy }
}

export const text = value => typeof value === 'string' && value.trim().length > 0
export const own = (map, key) => map && Object.hasOwn(map, key) ? map[key] : undefined
export const validTime = time => text(time) && Number.isFinite(Date.parse(time))
export const fresh = (record, now) => validTime(now) && validTime(record?.expiresAt) && Date.parse(record.expiresAt) > Date.parse(now)
export const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// Дата без пояса зависит от машины. Date.parse нормализует лишний день
// февраля и отбрасывает доли секунды после миллисекунд.
function decisionTime(value) {
  if (!text(value)) return
  const match = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(?:Z|[+-]\d\d:\d\d)$/i.exec(value)
  if (!match || !validTime(value) || !new Date(match[1]).toISOString().startsWith(match[1])) return
  const fraction = (match[3] ?? '').padEnd(9, '0')
  return BigInt(Date.parse(value)) * 1000000n + BigInt(fraction.slice(3))
}

export function compareDecisionTimes(a, b) {
  const left = decisionTime(a), right = decisionTime(b)
  return left === undefined || right === undefined ? NaN : Number(left - right)
}

// Без требования порядка допустимы прежние голоса без отметки времени.
export function approvalTime(at, now) {
  if (at === undefined) return true
  const vote = decisionTime(at), limit = decisionTime(now)
  if (vote === undefined) return false
  if (limit === undefined) return
  return vote <= limit
}

const decisionFields = ['id', 'source', 'type', 'principal', 'revision', 'originalRevision', 'operationId',
  'result', 'scopeResult', 'policyDigest', 'decision', 'at', 'authorized', 'independent', 'expiresAt', 'supersedes',
  'superseded', 'revoked', 'generation']
const pick = (record, keys) => Object.fromEntries(keys.filter(k =>
  ['string', 'number', 'boolean'].includes(typeof own(record, k))).map(k => [k, record[k]]))

export function validApprovalFields(record) {
  return (record.principal === undefined || text(record.principal)) &&
    (record.remarks === undefined || Array.isArray(record.remarks) && record.remarks.every(r =>
      text(r?.id) && ['required', 'resolved'].every(k => r[k] === undefined || typeof r[k] === 'boolean') &&
      ['text', 'response', 'author'].every(k => r[k] === undefined || typeof r[k] === 'string')))
}

export function changeApproval(record) {
  return (record.scope ?? record.subject)?.kind === 'change' && ['gitlab', 'github'].includes(record.source)
}

export function matchesChange(record, delivery) {
  return delivery?.id === (record.scope ?? record.subject).id && delivery.source === record.source &&
    (record.server == null || record.server === delivery.server) && text(record.target) &&
    delivery.target === record.target && delivery.input === record.input && delivery.output === record.output
}

export function publicApproval(record) {
  const subject = typeof record.subject === 'string' ? record.subject : pick(record.subject, ['kind', 'id'])
  const scope = record.scope ? pick(record.scope, ['kind', 'id']) : undefined
  const remarks = Array.isArray(record.remarks) ? record.remarks.map(r =>
    pick(r, ['id', 'text', 'required', 'resolved', 'response', 'author'])) : undefined
  const change = changeApproval(record) ? pick(record, ['target', 'input', 'output', 'server']) : {}
  return { ...pick(record, decisionFields), ...change, subject, scope, remarks }
}

export function publicEvidence(used, reviews = undefined) {
  const approvals = [...new Set(used.approvals)].map(publicApproval)
  return {
    ...(used.reviewOrder && { reviewOrder: [...new Set(used.reviewOrder)].map(record => ({
      ...publicApproval(record), role: 'review', ...(record.source === 'agent' && { reportVerified: record.reportVerified })
    })) }),
    approvals: reviews ? [
      ...[...new Set(reviews)].map(r => ({ ...publicApproval(r), role: 'review' })),
      ...approvals.map(r => ({ ...r, role: 'acceptance' }))
    ] : approvals,
    exceptions: used.exceptions.map(e => ({ ...pick(e, [...decisionFields, 'subject', 'kind', 'condition', 'reason',
      'responsible', 'followUp', 'revised']), scope: pick(e.scope, ['kind', 'id']) }))
  }
}

// Время последнего опроса проверяется при каждом решении. Только его сдвиг
// при том же доказательстве не требует повторного согласования.
export function evidenceInputs(facts) {
  if (!Array.isArray(facts.deliveries)) return facts
  const deliveries = facts.deliveries.map(record => {
    if (record?.source !== 'git' || !validTime(record.observedAt)) return record
    const { observedAt, ...fields } = record
    return fields
  })
  return { ...facts, deliveries }
}

export function outcome(input) {
  const { plan, action, actor, unit, facts = {}, policy = {} } = input
  const revision = intentOf(plan)
  const { policyDigest, matchesPolicy } = policyIdentity(policy)
  const used = { approvals: [], exceptions: [] }
  const reasons = []
  const warnings = []
  const measurements = []
  const subject = { project: plan.project, plan: plan.id, generation: plan.generation, unit: unit ?? null,
    ...input.acceptanceScope }
  const block = (code, message, target = unit) => reasons.push({ status: 'BLOCKED', code, message, target })
  const unknown = (code, message, target = unit) => reasons.push({ status: 'UNKNOWN', code, message, target })
  const warn = (code, message, target = unit) => warnings.push({ code, message, target })
  const need = (condition, code, message, target) => {
    if (condition !== true) (condition == null ? unknown : block)(code, message, target)
  }
  const merge = result => {
    reasons.push(...result.reasons)
    warnings.push(...(result.warnings ?? []))
    measurements.push(...(result.measurements ?? []))
  }
  function finish(extra = {}) {
    const status = reasons.some(r => r.status === 'BLOCKED') ? 'BLOCKED' : reasons.length ? 'UNKNOWN' : 'READY'
    const fingerprint = digest({ subject, action, actor, policyDigest, plan, facts: evidenceInputs(facts), status, reasons })
    return { version: 1, subject, action, unit, revision, policyDigest, status, reasons, warnings, fingerprint, ...(measurements.length && { measurements }), ...extra }
  }
  return { revision, policyDigest, matchesPolicy, reasons, block, unknown, warn, need, merge, finish, used, measurements }
}

// null означает подтверждённое отсутствие, undefined — отсутствие наблюдения.
export function current(record, now, out, code, target) {
  if (!record || record.unavailable) {
    (record === null ? out.block : out.unknown)(code, 'Нет действующего подтверждения', target)
    return false
  }
  if (record.revoked || record.authorized === false || record.stale || record.replaced) {
    out.block(code, 'Подтверждение отозвано, устарело или выдано без полномочий', target)
    return false
  }
  if (record.expiresAt != null && !fresh(record, now)) {
    (validTime(now) ? out.block : out.unknown)(code, 'Срок действия не подтверждён', target)
    return false
  }
  return true
}

export function activeTree(plan) {
  const tree = new Map()
  for (const item of plan.units) if (!item.retired) tree.set(item.id, [])
  for (const item of plan.units) if (!item.retired) tree.get(item.parent)?.push(item.id)
  return tree
}

export function descendants(plan, unit, tree = activeTree(plan)) {
  if (unit == null) return plan.units.filter(item => tree.has(item.id))
  if (!tree.has(unit)) return []
  const ids = new Set([unit])
  for (const id of ids) for (const child of tree.get(id)) ids.add(child)
  return plan.units.filter(item => ids.has(item.id))
}

export function scopeIds(plan, unit) {
  if (!plan) return new Set(unit ? [unit] : [])
  const ids = new Set(descendants(plan, unit).map(u => u.id))
  for (let id = unit; id;) {
    id = plan.units.find(u => u.id === id)?.parent
    if (!id || ids.has(id)) break
    ids.add(id)
  }
  return ids
}

function workScope(plan, unit, tree = activeTree(plan)) {
  const items = descendants(plan, unit, tree)
  const parents = new Map(items.map(item => [item.id, item.parent]))
  // Необязательная работа не заменяет результат этапа. При этом обязательная
  // задача учитывается и через промежуточную необязательную группу.
  const covered = new Set()
  for (const item of items) {
    if (item.required !== false && item.kind !== 'group' && item.parent) covered.add(item.parent)
  }
  for (const id of covered) if (parents.get(id)) covered.add(parents.get(id))
  const terminal = items.filter(item => !covered.has(item.id))
  return { leaves: terminal.filter(item => item.kind !== 'group' &&
      (item.required !== false || !tree.get(item.id).length)),
    emptyGroups: terminal.filter(item => item.kind === 'group' && item.required !== false) }
}

export function leaves(plan, unit) {
  return workScope(plan, unit).leaves
}

export function requiredWork(plan, unit, tree) {
  const { leaves, emptyGroups } = workScope(plan, unit, tree)
  return { required: leaves.filter(item => item.required !== false), emptyGroups }
}

export function done(plan, unit) {
  const { required, emptyGroups } = requiredWork(plan, unit)
  return !emptyGroups.length && required.length > 0 && required.every(item => item.progress === 'done')
}

// Строки старого протокола обозначают только план или единицу работы.
// Требование всегда указывается явно, даже когда его ID уникален.
export function acceptanceScope(plan, value) {
  const id = typeof value === 'string' ? value : value?.id
  if (!text(id)) return
  const kind = typeof value === 'string' ? (id === 'plan' ? 'plan' : plan.units?.find(u => u.id === id)?.kind) : value.kind
  if (kind === 'plan') return id === 'plan' || id === plan.id ? { kind, id: plan.id } : undefined
  if (id === 'plan') return
  if (kind === 'requirement') {
    if (plan.requirements?.some(d => d.id === id)) return { kind, id }
  } else if (['task', 'stage', 'group'].includes(kind) &&
      plan.units?.some(u => u.id === id && u.kind === kind && !u.retired)) return { kind, id }
}

export const sameScope = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id
export const acceptanceUnit = scope => ['task', 'stage', 'group'].includes(scope?.kind) ? scope.id : undefined

export function requestScope(plan, { unit, subject }) {
  const work = typeof unit === 'string' ? acceptanceScope(plan, unit) : undefined
  const scope = subject === undefined ? work ?? acceptanceScope(plan, 'plan') :
    typeof subject === 'object' && acceptanceScope(plan, subject)
  if (!scope || unit !== undefined && (!acceptanceUnit(work) || !sameScope(work, scope))) throw Error('INVALID_SUBJECT')
  return scope
}
