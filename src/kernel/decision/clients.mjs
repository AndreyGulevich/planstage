import { outcome, own, text } from './common.mjs'

function publicRecord(record) {
  const fields = ['id', 'project', 'plan', 'server', 'source', 'author', 'target', 'input', 'output', 'revision',
    'policyDigest', 'observedAt', 'expiresAt', 'part', 'position', 'epic', 'method', 'integrated', 'preserved',
    'revoked', 'authorized', 'unavailable', 'replaced', 'stale', 'complete', 'superseded', 'reverted', 'reportVerified',
    'authorVerified', 'contentVerified', 'epicIntegrated']
  const result = Object.fromEntries(fields.filter(key => ['string', 'number', 'boolean'].includes(typeof record[key]))
    .map(key => [key, record[key]]))
  if (Array.isArray(record.units)) result.units = record.units.filter(text)
  if (Array.isArray(record.jobs)) result.jobs = record.jobs.map(({ name, revision, passed, superseded, revoked }) =>
    ({ name, revision, passed, superseded, revoked }))
  return result
}

// Адаптеры регистрирует код приложения. Имена из плана не участвуют в выборе клиента.
export function registerDecisionClients(clients) {
  const services = Object.create(null)
  for (const [name, service] of Object.entries(clients)) {
    if (!text(service?.project) || !text(service.server)) throw TypeError('DECISION_CLIENT_SCOPE')
    services[name] = Object.freeze({ ...service })
  }
  return Object.freeze({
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
          if (!text(id) || user.project && user.project !== plan.project || user.server && user.server !== c.server) {
            out.block('CLIENT_IDENTITY', 'Другой субъект или область идентификации')
          } else actor = { id, authorized, kind, revoked, expiresAt, principal, actions, project: plan.project, source: c.identity, server: c.server }
        }
      }
      const d = policy.delivery
      if (d && d.required !== false && d.strategy !== 'none') {
        const deliveries = await invoke(d.provider, d.server, 'deliveries', { target: d.target })
        if (Array.isArray(deliveries)) facts.deliveries = deliveries.map(publicRecord)
        else if (deliveries != null) out.unknown('DELIVERY_INVALID', 'Нет полного списка поставок')
      }
      return out.finish({ actor, facts })
    }
  })
}
