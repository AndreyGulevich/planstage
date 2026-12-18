import { digest, failure } from '../hash.mjs'
import { current, fresh, own, outcome, text, validTime, hash } from './common.mjs'

const modes = ['none', 'single-owner', 'self', 'planned', 'coordinator']
const external = ['gitlab', 'github', 'external']
const controlled = ['implement', 'resume', 'claim', 'write', 'deliver', 'complete', 'transfer', 'sync', 'link']

function identify(c, identity, { actor, plan, now }, out) {
  if (!actor || !text(actor.id)) {
    out.unknown('IDENTITY_REQUIRED', 'Личность исполнителя не подтверждена')
    return false
  }
  if (!current(actor, now, out, 'IDENTITY_INVALID')) return false
  if (identity === 'none') return true
  if ((actor.source ?? 'local') !== identity) out.block('IDENTITY_SOURCE', 'Другой источник личности')
  if (identity === 'local') {
    if (c.workspace && actor.workspace !== c.workspace) out.block('WORKSPACE', 'Привязка рабочей копии не совпадает')
    return true
  }
  out.need(actor.authorized, 'IDENTITY_AUTHORITY', 'Не подтверждены полномочия в проекте')
  out.need(actor.project == null ? undefined : actor.project === plan.project, 'IDENTITY_PROJECT', 'Не подтверждён проект')
  out.need(!actor.server || !c.server ? undefined : actor.server === c.server, 'IDENTITY_SERVER', 'Не подтверждён доверенный сервер')
  if (identity === 'external' && (!validTime(actor.expiresAt) || actor.revoked !== false)) {
    out.unknown('IDENTITY_VALIDITY', 'Нужны срок и проверка отзыва внешнего удостоверения')
  }
  return true
}

// Символ доступен только на внутреннем пути расчёта эффекта. Поля запроса
// и наблюдения не дают права отложить проверку до сборки манифеста.
export const pendingOwner = Symbol('pendingOwner')

export function prepareOwner(ctx, action) {
  const { actor, plan, policy, unit, facts } = ctx
  const c = resolveCoordination(policy)
  if (c.mode !== 'single-owner' || !external.includes(c.identity) || !controlled.includes(action) ||
      (action === 'write' && plan.status === 'draft' && unit == null) ||
      actor.kind === 'human' || actor.kind === 'agent' || actor.id !== facts.owner?.id) return
  const { ownerConfirmation, operationId, preview, ...independent } = facts
  ctx.facts = independent
  ctx[pendingOwner] = digest(facts.owner)
  return { proof: ownerConfirmation, id: facts.owner.id }
}

// digest — итоговый SHA-256 просмотра, включая аргументы, снимок,
// изменения файлов, внешние эффекты, реальный корень и срок просмотра.
export function ownerChallenge({ operationId, digest: preview }) {
  if (!text(operationId) || !hash(preview)) throw Error('OWNER_CONFIRMATION')
  return Object.freeze({ operationId, preview })
}

export function ownerProof(proof, challenge, id, used = false) {
  const fail = status => failure('OWNER_CONFIRMATION', status, 'Нужно одноразовое подтверждение владельца для этого просмотра')
  if (proof === null || proof?.revoked || proof?.stale || proof?.replaced || proof?.authorized === false ||
      proof?.expiresAt != null && !fresh(proof, new Date().toISOString())) return fail('BLOCKED')
  if (!proof || proof.unavailable || !validTime(proof.expiresAt) || proof.revoked !== false ||
      proof.authorized !== true) return fail('UNKNOWN')
  if (proof.id !== id || proof.operationId !== challenge.operationId ||
      proof.preview !== challenge.preview || proof.used !== used) return fail('BLOCKED')
  return { version: 1, status: 'READY', reasons: [] }
}

// Разрешение уже погашено. Срок и известный отзыв по-прежнему
// ограничивают незавершённые эффекты исходной операции.
export function consumedOwner(consent, proof, id) {
  if (!consent || consent.id !== id || !fresh(consent, new Date().toISOString())) return failure('OWNER_CONFIRMATION')
  return proof === undefined ? { status: 'READY' } : ownerProof(proof, consent, id, proof?.used === true)
}

function ownerAccess(input, c, identity, out) {
  const { plan, now, action, actor, unit, facts } = input
  const owner = facts.owner
  if (!current(owner, now, out, 'OWNER_REQUIRED')) return
  if (!text(owner.id)) out.unknown('OWNER_REQUIRED', 'Неизвестен владелец принятой редакции')
  if (owner.revision == null || owner.generation == null) out.unknown('OWNER_REVISION', 'Неизвестна принятая редакция')
  else if (owner.revision !== out.revision || owner.generation !== plan.generation) {
    out.block('STALE_OWNER', 'Владение не подтверждено для текущего поколения и редакции')
  }
  if (owner.transferPending || owner.targetConflict || owner.approved === false) out.block('OWNER_CONFLICT', 'Принятие редакции или передача не завершены')
  if (external.includes(identity)) {
    out.need(owner.source && owner.server && owner.project ? owner.source === identity && owner.server === c.server && owner.project === plan.project : undefined,
      'OWNER_SCOPE', 'Не подтверждены проект и источник владельца')
  } else if (owner.bindingChanged || owner.workspace != null && owner.workspace !== actor.workspace) out.block('OWNER_WORKSPACE', 'Требуется новая локальная привязка')
  const same = actor.id === owner.id && (!actor.principal || actor.principal === owner.id)
  if (same && actor.kind !== 'agent') {
    if ((external.includes(identity) || c.humanOnly) && actor.kind !== 'human') {
      if (input[pendingOwner] !== digest(owner)) {
        out.unknown('OWNER_CONFIRMATION', 'Нужно одноразовое подтверждение владельца для этого просмотра')
      }
    }
    return
  }
  const delegation = c.delegation ?? 'none'
  if (delegation === 'none' || c.humanOnly || action === 'transfer' ||
      (delegation === 'agents' && actor.kind !== 'agent') ||
      (delegation === 'team' && !c.team?.includes(actor.id))) {
    out.block('NOT_OWNER', 'Операцию может выполнить только владелец или разрешённый делегат')
    return
  }
  if (!Array.isArray(facts.delegations)) return out.unknown('DELEGATION_REQUIRED', 'Неизвестны делегации владельца')
  const granted = facts.delegations.some(g => g.from === owner.id && g.to === actor.id && g.generation === plan.generation &&
    (g.ownershipGeneration ?? 1) === (owner.ownershipGeneration ?? 1) &&
    g.unit === unit && Array.isArray(g.actions) && g.actions.includes(action) && !g.revoked &&
    fresh(g, now) && (!actor.principal || actor.principal === owner.id))
  if (!granted) out.block('DELEGATION_DENIED', 'Нет действующей делегации на этот предмет и действие')
}

export function resolveCoordination(policy) {
  const c = policy.coordination ?? {}
  const mode = c.mode === 'custom' ? c.assignment : c.mode ?? 'none'
  const assigned = ['self', 'planned', 'coordinator'].includes(mode)
  const identity = c.identity ?? (mode === 'none' ? 'none' : 'local')
  const registry = c.registry ?? 'none'
  const exclusivity = c.exclusivity ?? (assigned ? 'task' : 'none')
  return { ...c, mode, assignment: mode, identity, registry, exclusivity, assigned,
    delegation: c.delegation ?? 'none', claimRequired: assigned || !['none', 'advisory'].includes(exclusivity) }
}

export function authority(input, out) {
  const { policy, action, plan, actor, facts, unit } = input
  const c = resolveCoordination(policy)
  const { mode, assigned, registry, identity, exclusivity } = c
  if (!modes.includes(mode) || !['none', 'local', ...external].includes(identity) ||
      !['none', 'agents', 'team', 'explicit'].includes(c.delegation ?? 'none') ||
      !['none', 'local', 'shared', 'external'].includes(registry) ||
      !['none', 'advisory', 'stage', 'task', 'files'].includes(exclusivity) ||
      (identity === 'none' && (mode !== 'none' || exclusivity !== 'none')) ||
      (registry === 'none' && (assigned || exclusivity !== 'none' || c.limit != null)) ||
      (c.limit != null && (!Number.isSafeInteger(c.limit) || c.limit < 1)) ||
      (c.humanOnly && !external.includes(identity))) out.block('COORDINATION_INVALID', 'Несовместимые условия координации')
  const permissions = own(c.permissions, action)
  const permissionRequired = permissions !== undefined || (action === 'assign' && mode === 'coordinator')
  const confirmed = (identity !== 'none' || permissionRequired || actor) && identify(c, identity, input, out)
  if (actor?.actions != null && (!Array.isArray(actor.actions) || !actor.actions.includes(action))) {
    out.block('ACTION_DENIED', 'Удостоверение не разрешает эту операцию')
  }
  if (permissionRequired) {
    const allowed = permissions ?? c.coordinators
    if (!Array.isArray(allowed) || (confirmed && !allowed.includes(actor.id))) out.block('PERMISSION_DENIED', 'Не разрешено это действие')
  }
  if (facts.permissions && own(facts.permissions, action) !== undefined) out.need(facts.permissions[action], 'PERMISSION_DENIED', 'Нет права на операцию')
  const draftWrite = action === 'write' && plan.status === 'draft' && unit == null
  if (confirmed && mode === 'single-owner' && controlled.includes(action) && !draftWrite) ownerAccess(input, c, identity, out)
  if (action === 'assign' && mode !== 'coordinator') out.block('COORDINATOR_REQUIRED', 'Назначает только координатор')
  return c
}

export function transferOwnership({ plan, policy = {}, facts = {}, actor, successor, reason, now, ...internal }) {
  const input = { plan, policy, facts, actor, action: 'transfer', now, [pendingOwner]: internal[pendingOwner] }
  const out = outcome(input)
  const c = authority(input, out)
  const { owner, transfer } = facts
  const generation = owner?.ownershipGeneration ?? 1
  if (c.mode !== 'single-owner' || !text(reason) || !Number.isSafeInteger(generation) ||
      generation < 1 || generation >= Number.MAX_SAFE_INTEGER || !['active', 'blocked'].includes(plan.status)) {
    out.block('TRANSFER_INVALID', 'Требуется открытый план с владельцем и основание передачи')
  }
  identify(c, c.identity, { plan, actor: successor, now }, out)
  if (successor?.id === owner?.id || successor?.kind === 'agent') out.block('TRANSFER_SUCCESSOR', 'Нужен новый подтверждённый владелец')
  if (current(transfer, now, out, 'TRANSFER_REQUIRED')) {
    out.need(transfer.authorized, 'TRANSFER_AUTHORITY', 'Не подтверждены полномочия на передачу')
    if (transfer.from !== owner?.id || transfer.to !== successor?.id || transfer.decision !== 'approved' ||
        transfer.revision !== out.revision || transfer.ownershipGeneration !== generation || !out.matchesPolicy(transfer.policyDigest)) {
      out.block('TRANSFER_MISMATCH', 'Не подтверждена передача текущего владения')
    }
    if (c.transfer?.requireMerge || c.transfer?.enterprise) {
      for (const field of ['merged', 'inBase', 'mergeVerified', 'independent', 'authorVerified', 'ciPassed', 'separateChange']) {
        out.need(transfer[field], 'TRANSFER_MERGE', 'Не подтверждено отдельное согласованное слияние передачи')
      }
      if (c.transfer.enterprise && transfer.source !== 'gitlab') out.block('TRANSFER_SOURCE', 'Нужен GitLab')
    }
  }
  const result = out.finish()
  if (result.status !== 'READY') return result
  const { id, source, server, project, workspace } = successor
  return { ...result, owner: { id, source, server, project, workspace, generation: plan.generation,
    ownershipGeneration: generation + 1, revision: out.revision }, reason }
}

// Участника и конкретный сеанс устанавливает доверенный клиент.
// Личность из задачи никогда не заменяет недоступное удостоверение.
export function workIdentity(actor, plan, action='begin') {
  if (!text(actor?.id) || !text(actor.session) || !text(actor.workspace) || actor.unavailable)
    return failure('IDENTITY_REQUIRED','UNKNOWN')
  if (actor.revoked || actor.stale || actor.replaced || actor.authorized === false ||
      actor.project != null && actor.project !== plan.stamp.project ||
      actor.expiresAt != null && !fresh(actor,plan.now)) return failure('IDENTITY_INVALID')
  if (plan.identitySource && actor.source !== plan.identitySource ||
      actor.source && actor.source !== 'local' && (!external.includes(actor.source) ||
        actor.authorized !== true || !actor.project || !actor.server ||
        actor.source === 'external' && (!actor.expiresAt || actor.revoked !== false)))
    return failure('IDENTITY_REQUIRED','UNKNOWN')
  if (plan.server && plan.server !== actor.server) return failure('IDENTITY_SERVER')
  if (actor.actions && (!Array.isArray(actor.actions) || !actor.actions.includes(action)))
    return failure('ACTION_DENIED')
  return {status:'READY',value:{actor:actor.id,session:actor.session,workspace:actor.workspace}}
}

// Дополняем запись об авторе результата, сохраняя прежнюю привязку резерва.
export function finishIdentity(identity,actor) {
  // Локальная учётная запись может быть единственным идентификатором.
  // Для внешнего источника сохраняем и отсутствие подтверждённой личности.
  const local=!actor.source || actor.source==='local'
  if (local && actor.principal===undefined) return identity
  return {...identity,principal:text(actor.principal)?actor.principal:null}
}

export function holdsLease(entry, identity) {
  return !entry.recoveryOf && !entry.cleanupOf && entry.session === identity.session && entry.actor === identity.actor &&
    entry.workspace === identity.workspace
}
