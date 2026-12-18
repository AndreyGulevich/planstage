import { digest, sha256 } from '../hash.mjs'
import { current, hash, outcome, own, text, publicApproval, validApprovalFields, validTime } from './common.mjs'

export function deliveryTargets(rule) {
  return [...new Set([rule.stageTarget ?? rule.target, ...(rule.targets ?? []).filter(t => t.required === true).map(t => t.id)])]
}

export const evidenceSources = ['manual', 'git', 'gitlab', 'github', 'ci', 'test', 'artifact', 'agent', 'external']

export function publicationFields(condition, record) {
  return text(record.version) && (condition !== 'deployment' || text(record.environment))
}

// Проверяем именно выбранную запись. Журнал поступает отдельно от клиента,
// его текст не переносится в ответ адаптера или протокол закрытия.
export function evidenceStatus(ctx, condition, record) {
  const { plan, policy, now, facts } = ctx
  const out = outcome({ plan, policy, action: condition, facts: { record } })
  const delivery = condition === 'delivery'
  const target = delivery ? record.id : condition
  const code = delivery ? 'DELIVERY_REVOKED' : 'EVIDENCE_INACTIVE'
  if (record?.unavailable) {
    // Недоступность источника не отменяет запреты из последнего наблюдения.
    const { unavailable, ...last } = record
    out.unknown('EVIDENCE_UNAVAILABLE', 'Источник подтверждения недоступен', target)
    current(last, now, out, code, target)
  } else current(record, now, out, code, target)
  if (!record) return out.finish()
  if (record.reverted || record.superseded)
    out.block(code, 'Подтверждение отменено, устарело или заменено', target)
  if (delivery || record.source != null) {
    if (!evidenceSources.includes(record.source) || record.project !== plan.project || record.plan !== plan.id ||
        record.generation != null && record.generation !== plan.generation ||
        record.revision !== out.revision || !out.matchesPolicy(record.policyDigest))
      out.block(delivery ? 'DELIVERY_MISMATCH' : 'EVIDENCE_MISMATCH', 'Свидетельство другого предмета или политики', target)
    out.need(record.authorized, delivery ? 'DELIVERY_AUTHORITY' : 'EVIDENCE_AUTHORITY', 'Не подтверждены полномочия источника', target)
    if (!text(record.id) || !text(record.input) || !text(record.output) || record.complete !== true ||
        typeof record.revoked !== 'boolean' || !validTime(record.observedAt) || !validTime(now) ||
        Date.parse(record.observedAt) > Date.parse(now))
      out.unknown(delivery ? 'DELIVERY_INCOMPLETE' : 'EVIDENCE_INCOMPLETE', 'Нет полных актуальных данных о результате', target)
    if (record.source === 'agent') out.need(record.reportVerified, 'AGENT_REPORT', 'Нет проверенного отчёта агента', target)
  }
  if ((condition === 'release' || condition === 'deployment') && record.status === 'READY') {
    if (!text(record.source) || record.generation == null || !publicationFields(condition, record))
      out.unknown('PUBLICATION_INCOMPLETE', 'Нужны источник, поколение, версия и для развёртывания среда', target)
    const release = own(facts, 'release')
    if (condition === 'deployment' && release?.status === 'READY' && text(release.version) &&
        text(record.version) && release.version !== record.version)
      out.block('DEPLOYMENT_VERSION', 'Развёрнута другая версия выпуска', target)
  }
  if (record.checksum != null || record.source === 'artifact') {
    const log = own(facts.logs, record.id)
    out.need(record.checksum == null || typeof log !== 'string' ? undefined :
      hash(record.checksum) && sha256(log) === record.checksum,
    'EVIDENCE_CHECKSUM', 'Содержимое журнала не подтверждено', target)
  }
  if (!delivery || record.status != null)
    out.need(['READY', 'BLOCKED'].includes(record.status) ? record.status === 'READY' : undefined,
      'CONDITION_REQUIRED', 'Не выполнено условие приёмки', target)
  return out.finish()
}

const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const pick = (record, fields) => Object.fromEntries(fields.filter(key =>
  ['string', 'number', 'boolean'].includes(typeof record[key])).map(key => [key, record[key]]))

function publicRecord(record, paged) {
  const fields = ['id', 'project', 'plan', 'generation', 'server', 'source', 'author', 'target', 'input', 'output', 'revision',
    'policyDigest', 'observedAt', 'expiresAt', 'part', 'position', 'epic', 'method', 'integrated', 'preserved',
    'revoked', 'authorized', 'unavailable', 'replaced', 'stale', 'complete', 'superseded', 'reverted', 'reportVerified',
    'authorVerified', 'contentVerified', 'epicIntegrated', 'epicMerge', 'finalTarget', 'jobsComplete', 'checksum', 'status']
  const result = pick(record, fields)
  if (fields.some(key => record[key] != null && !Object.hasOwn(result, key))) result.complete = false
  if (Array.isArray(record.units)) result.units = record.units.filter(text)
  if (Array.isArray(record.jobs)) result.jobs = record.jobs.filter(object).map(job =>
    pick(job, ['name', 'revision', 'passed', 'superseded', 'revoked', 'cancelled', 'source', 'server', 'project', 'target']))
  if (paged) result.jobsComplete = record.jobsComplete === true
  if (result.jobs && result.jobs.length !== record.jobs.length) result.jobsComplete = false
  return result
}

// Короткая форма — уже собранный клиентом список. Для постраничного ответа
// полнота поставок и полнота заданий подтверждаются независимо.
function addDeliveries(facts, page, target, out) {
  const paged = !Array.isArray(page)
  const records = paged ? page?.records : page
  if (!Array.isArray(records) || !records.every(object)) {
    facts.deliveriesComplete = false
    if (page != null) out.unknown('DELIVERY_INVALID', 'Нет полного списка поставок')
    return
  }
  if (paged && page.complete !== true) facts.deliveriesComplete = false
  if (paged && text(page.head)) facts.targetHeads = { ...facts.targetHeads, [target]: page.head }
  facts.deliveries ??= []
  for (const record of records) {
    if (record.target !== target) {
      out.block('DELIVERY_TARGET', 'Клиент вернул сведения о другой цели')
      continue
    }
    const proof = publicRecord(record, paged)
    if (paged && record.generation == null) proof.complete = false
    facts.deliveries.push(proof)
  }
}

function addReviews(facts, page, request, source, server) {
  if (!Array.isArray(page?.records) || !page.records.every(object)) {
    facts.reviewsComplete = false
    return
  }
  facts.reviews ??= []
  if (page.complete !== true) facts.reviewsComplete = false
  if (page.authorsComplete !== true || !Array.isArray(page.authors) || !page.authors.every(text)) facts.authorsComplete = false
  else facts.authors = [...new Set([...(facts.authors ?? []), ...page.authors])]
  for (const row of page.records) {
    if (!validApprovalFields(row) || !text(row.id) || !text(row.subject) && !object(row.subject)) {
      facts.reviewsComplete = false
      continue
    }
    const vote = { ...publicApproval(row), ...pick(row, ['merged', 'inBase', 'mergeVerified', 'stale', 'replaced', 'unavailable']) }
    // Фильтр публичных полей не должен превращать неверную дату в отсутствующую.
    if (row.at !== undefined && vote.at === undefined) vote.at = null
    if (row.source !== source || row.server !== server || row.project !== request.project ||
        row.plan !== request.plan || row.generation !== request.generation) vote.authorized = false
    if (typeof row.revoked !== 'boolean') vote.unavailable = true
    if (row.scope && object(row.subject) && (row.scope.kind !== row.subject.kind || row.scope.id !== row.subject.id))
      vote.authorized = false
    const scope = row.scope ?? row.subject
    if (scope.kind === 'change') {
      const matches = facts.deliveries?.filter(r => !r.superseded && r.id === scope.id &&
        r.target === row.target && r.server === server && r.source === source && r.project === request.project &&
        r.plan === request.plan && (r.generation == null || r.generation === request.generation) &&
        r.revision === request.revision && r.policyDigest === request.policyDigest)
      if ((!matches?.length && facts.deliveriesComplete === false) || matches?.length > 1) {
        // Неизвестная связь не отменяет явный отказ по самому голосу.
        if (!vote.revoked && vote.authorized !== false && vote.decision !== 'rejected') vote.unavailable = true
      } else if (!matches?.length || !text(row.input) || !text(row.output) ||
          row.input !== matches[0].input || row.output !== matches[0].output) vote.authorized = false
      else {
        Object.assign(vote, { input: row.input, output: row.output, target: row.target })
        if (matches[0].author === row.id || matches[0].author === row.principal) vote.independent = false
      }
    }
    facts.reviews.push(vote)
  }
}

// Адаптеры регистрирует код приложения. Имена из плана не участвуют в выборе клиента.
/** @param {Record<string, import('../types.js').CoreDecisionClient>} clients */
export function registerDecisionClients(clients) {
  const services = Object.create(null)
  for (const [name, service] of Object.entries(clients)) {
    if (!text(service?.project) || !text(service.server)) throw TypeError('DECISION_CLIENT_SCOPE')
    services[name] = Object.freeze({ ...service })
  }
  return Object.freeze({
    /**
     * @param {{plan:import('../types.js').CorePlan, policy?:object, now?:string, unit?:string}} input
     * @returns {Promise<import('../types.js').CoreObservation>}
     */
    async observe({ plan, policy = {}, now, unit }) {
      const out = outcome({ action: 'observe', plan, policy, unit })
      const facts = {}
      let actor
      const request = { project: plan.project, plan: plan.id, generation: plan.generation, unit,
        revision: out.revision, policyDigest: out.policyDigest, now }
      async function invoke(source, server, method, params) {
        const client = own(services, source)
        if (!client || typeof client[method] !== 'function') {
          out.unknown('CLIENT_MISSING', 'Доверенный клиент недоступен', source)
          return
        }
        if (client.project !== plan.project || server !== client.server) {
          out.block('CLIENT_SCOPE', 'Другая привязка сервера или проекта', source)
          return
        }
        try {
          const value = await client[method]({ ...request, ...params })
          if (value != null) return value
        } catch { /* Данные исключения могут содержать адреса и секреты. */ }
        out.unknown('SOURCE_UNAVAILABLE', 'Нет ответа доверенного клиента', source)
      }
      const c = policy.coordination
      if (['gitlab', 'github', 'external'].includes(c?.identity)) {
        const user = await invoke(c.identity, c.server, 'identity')
        if (user) {
          const { id, authorized, kind, revoked, expiresAt, principal, actions } = user
          if (!text(id) || user.project != null && user.project !== plan.project || user.server != null && user.server !== c.server ||
              user.source != null && user.source !== c.identity) {
            out.block('CLIENT_IDENTITY', 'Другой субъект или область идентификации')
          } else actor = { id, authorized, kind, revoked, expiresAt, principal, actions, project: plan.project, source: c.identity, server: c.server }
        }
      }
      const d = policy.delivery
      if (d && d.required !== false && d.strategy !== 'none') {
        for (const target of deliveryTargets(d)) {
          const deliveries = await invoke(d.provider, d.server, 'deliveries', { target })
          addDeliveries(facts, deliveries, target, out)
        }
      }
      const review = policy.review
      const rules = [review?.plan, ...(review?.rules ?? []), ...(review?.groups ?? []).flatMap(group => group.rules)]
      const sources = new Set(rules.filter(rule => rule && rule.required !== false)
        .flatMap(rule => rule.sources ?? [rule.source]))
      for (const source of sources) {
        if (!['github', 'gitlab'].includes(source)) continue
        const server = d?.provider === source ? d.server : c?.identity === source ? c.server : review.server
        const page = await invoke(source, server, 'reviews')
        addReviews(facts, page, request, source, server)
      }
      return out.finish({ actor, facts })
    }
  })
}

// Вызов зарегистрированного обработчика является границей доверия.
// План и отчёт не выбирают источник, предмет, предшественников или срок.
const reportFields = ['passed', 'observed', 'complete', 'revoked', 'skipped', 'failed', 'executed', 'selected',
  'artifact', 'limitations', 'performer', 'violates', 'build', 'expiresAt', 'reportVerified', 'checksum', 'runId',
  'input', 'procedure', 'criterion', 'environment', 'platform']
const caseFields = ['delta', 'scenario', 'environment', 'platform', 'observed', 'passed', 'skipped', 'build',
  'behavior', 'question', 'conclusion', 'basis', 'method', 'limitations', 'artifact', 'violates', 'revoked', 'criterion']
function projectReport(value) {
  if (!object(value)) return null
  const report = pick(value, reportFields)
  if (reportFields.some(key => value[key] !== undefined && !Object.hasOwn(report,key))) return null
  if (value.cases !== undefined) {
    if (!Array.isArray(value.cases) || !value.cases.every(object)) return null
    report.cases = value.cases.map(row => pick(row,caseFields))
  }
  return report
}

export function intactObservation(observation) {
  if (observation?.kind !== 'check' || !hash(observation.integrity)) return false
  const { integrity, ...body } = observation
  try { return integrity === digest(body) } catch { return false }
}

export function observeCheck(input, operationId, after, at, value) {
  if (!text(operationId)) return
  const report = projectReport(value) ?? { complete:false, unavailable:'CHECK_UNAVAILABLE' }
  const previous = after.filter(row => intactObservation(row) && row.input === input.key &&
    row.operationId !== operationId && Date.parse(row.observedAt) <= Date.parse(at)).map(row => row.integrity)
  const attempt = digest([input.subject, operationId, input.check])
  const body = { kind:'check', attempt, operationId, previous, observedAt:at, input:input.key,
    subject:input.subject, source:input.source, version:input.version, actor:input.actor, result:input.result,
    check:input.check, mode:input.mode, focus:input.focus, ttl:input.ttl, fresh:input.fresh, report }
  return { ...body, integrity:digest(body) }
}
