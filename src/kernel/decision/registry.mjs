import { digest, failure } from '../hash.mjs'
import { decide } from './decide.mjs'
import { text } from './common.mjs'

const conflict = () => failure('OPERATION_CONFLICT', 'BLOCKED', 'Этот ID уже занят другой операцией')
const unavailable = () => failure('REGISTRY_UNAVAILABLE', 'UNKNOWN', 'Не удалось получить подтверждённый ответ реестра')

function operation(input) {
  const { action, plan, unit, actor, assignee, operationId, expectedVersion, preview, scope } = input
  const principal = ({ id, workspace, source, server, principal, kind } = {}) => ({ id, workspace, source, server, principal, kind })
  const fingerprint = digest({ project: plan.project, plan: plan.id, generation: plan.generation, action, actor: principal(actor),
    unit, scope, assignee: principal(assignee), expectedVersion, preview })
  return { operationId, project: plan.project, fingerprint }
}

// Хранилище атомарно заменяет снимок при совпадении версии. Функция не открывает его сама.
export function registerAssignment(input) {
  const { plan, facts = {}, actor, action, assignee, expectedVersion, operationId } = input
  const registry = facts.registry
  if (!['claim', 'release', 'assign'].includes(action) || !text(operationId)) return failure('INVALID_OPERATION')
  if (!registry || registry.unavailable || !Array.isArray(registry.entries)) return unavailable()
  const key = operation(input)
  const prior = registry.operations?.find(op => op.project === key.project && op.operationId === operationId)
  if (prior) {
    if (key.fingerprint !== prior.fingerprint) return conflict()
    const access = decide({ ...input, action: 'readAssignment', unit: undefined })
    if (access.status !== 'READY') return access
    return { ...prior.result, replayed: true }
  }
  if (input.lookupOnly) return failure('OPERATION_NOT_FOUND')
  if (registry.version !== expectedVersion || !Number.isSafeInteger(expectedVersion)) return failure('REGISTRY_CONFLICT')
  const decision = decide(input)
  if (decision.status !== 'READY') return decision
  const { allocation, ...result } = decision
  const { previous, ...reservation } = allocation
  const entries = registry.entries.filter(entry => entry !== previous)
  const version = registry.version + 1
  if (action !== 'release') {
    const target = action === 'assign' ? assignee : actor
    if (!text(target?.id)) return failure('ASSIGNEE_REQUIRED')
    if (action === 'assign') {
      const access = decide({ ...input, actor: target, action: 'readAssignment', unit: undefined })
      if (access.status !== 'READY') return access
    }
    const { workspace, source, server, principal } = target
    entries.push({ ...reservation, project: plan.project, plan: plan.id, generation: plan.generation,
      revision: result.revision, policyDigest: result.policyDigest, actor: target.id, workspace, principal, source, server, version })
  }
  const receipt = { ...result, registryVersion: version, operationId }
  const operations = [...(registry.operations ?? []), { ...key, result: receipt }]
  return { ...receipt, registry: { ...registry, version, entries, operations } }
}

function snapshot({ version, entries, frozen, phase, complete, unavailable, caseSensitive }) {
  return { version, entries, frozen, phase, complete, unavailable, ...(typeof caseSensitive === 'boolean' && { caseSensitive }) }
}

// Весь контекст, включая удостоверенного инициатора и получателя, собирает сервис.
function applyRequest({ registry, request, context, scope }) {
  if (!text(scope) || scope !== request?.scope || request.version !== 1 || !['read', 'lookup', 'apply'].includes(request.method)) {
    return failure('REGISTRY_PROTOCOL')
  }
  const { plan, actor } = context
  if (!text(actor?.id)) return failure('IDENTITY_REQUIRED', 'UNKNOWN')
  if (request.method === 'read') {
    const access = decide({ ...context, action: 'readAssignment', unit: undefined })
    if (access.status !== 'READY') return access
    return { ...access, registry: snapshot(registry) }
  }
  const { project, plan: id, generation, operationId, unit, action, expectedVersion, preview, assignee } = request
  if (project !== plan.project || id !== plan.id || generation !== plan.generation || assignee !== context.assignee?.id) return conflict()
  return registerAssignment({ ...context, scope, operationId, unit, action, expectedVersion, preview,
    facts: { ...context.facts, registry }, lookupOnly: request.method === 'lookup' })
}

export function registryRequest(input) {
  const { registry, ...decision } = applyRequest(input)
  const response = { ...decision, scope: input.scope }
  if (registry) response.registry = snapshot(registry)
  return registry && input.request.method === 'apply' ? { registry, response } : { response }
}

export function createSharedRegistryClient({ address, auth, transport, scope }) {
  if (!text(address) || !text(scope) || typeof transport !== 'function') throw TypeError('REGISTRY_CLIENT')
  async function send(method, input = {}) {
    const { project, plan, generation, operationId, unit, action, expectedVersion, preview, assignee } = input
    const request = { version: 1, method, scope, project, plan, generation, operationId, unit, action, expectedVersion, preview, assignee }
    try {
      const result = await transport({ address, auth, request })
      if (result?.version !== 1 || result.scope !== scope || !['READY', 'BLOCKED', 'UNKNOWN'].includes(result.status) || !Array.isArray(result.reasons)) return unavailable()
      const { registry, ...decision } = result
      if (result.status !== 'READY') return decision
      if (method === 'read' && (!Number.isSafeInteger(registry?.version) || !Array.isArray(registry?.entries))) return unavailable()
      if (method !== 'read' && (result.operationId !== operationId || result.registryVersion !== expectedVersion + 1 ||
        result.subject?.project !== project || result.subject.plan !== plan || result.subject.generation !== generation ||
        result.action !== action || result.unit !== unit)) return unavailable()
      return registry ? { ...decision, registry: snapshot(registry) } : decision
    } catch { return unavailable() }
  }
  return Object.freeze({ read: () => send('read'), apply: input => send('apply', input), lookup: input => send('lookup', input) })
}
