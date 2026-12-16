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

function ownerAccess({ plan, now, action, actor, unit, facts }, c, identity, out) {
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
      const proof = facts.ownerConfirmation
      if (!current(proof, now, out, 'OWNER_CONFIRMATION')) return
      out.need(proof.authorized === true && proof.id === owner.id && proof.operationId === facts.operationId &&
        text(proof.operationId) && hash(proof.preview) && proof.preview === facts.preview && proof.used === false,
      'OWNER_CONFIRMATION', 'Нужно одноразовое подтверждение владельца для этого просмотра')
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

export function transferOwnership({ plan, policy = {}, facts = {}, actor, successor, reason, now }) {
  const input = { plan, policy, facts, actor, action: 'transfer', now }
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
