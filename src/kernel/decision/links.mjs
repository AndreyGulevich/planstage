import { outcome, own, text } from './common.mjs'
import { coverage, deliveryTargets, linkKey } from './delivery.mjs'

export function candidates(ctx, unit) {
  const { plan, policy, facts } = ctx
  const out = outcome({ ...ctx, unit, action: 'candidates' })
  const rule = policy.delivery
  if (unit && !plan.units.some(u => u.id === unit && !u.retired)) out.block('UNIT_INVALID', 'Неизвестный предмет')
  if (!rule || rule.strategy === 'none') out.block('DELIVERY_POLICY', 'Поставка не настроена')
  if (out.reasons.length) return out.finish({ candidates: [] })
  const groups = coverage({ ...ctx, unit }, rule, out)
  if (facts.deliveriesComplete === false || !Array.isArray(facts.deliveries))
    out.unknown('DELIVERY_INCOMPLETE', 'Нужны полные данные для выбора')
  const rows = []
  for (const record of facts.deliveries ?? []) {
    if (record.superseded || record.generation != null && record.generation !== plan.generation ||
        record.project !== plan.project || record.plan !== plan.id ||
        record.source !== rule.provider || !deliveryTargets(rule).includes(record.target) || !text(record.id) ||
        record.revision !== out.revision || !out.matchesPolicy(record.policyDigest) ||
        rule.server && record.server !== rule.server) continue
    for (const group of groups) {
      if (!Array.isArray(record.units) || !group.every(id => record.units.includes(id))) continue
      if ((rule.strategy === 'stage' || rule.distinctPerStage) && record.units.length !== 1 ||
          rule.strategy === 'group' && record.units.length !== group.length) continue
      const key = rule.strategy === 'incremental' ? record.part : rule.strategy === 'plan' ? 'plan' : group.join('+')
      if (!text(key) || rule.strategy === 'incremental' && !rule.parts?.includes(key)) continue
      const scoped = linkKey(rule, key, record.target)
      rows.push({ key: scoped, source: record.source, externalId: record.id, units: group,
        target: record.target, author: record.author, input: record.input, output: record.output, selected: own(facts.links, scoped) === record.id })
    }
  }
  if (!rows.length) out.unknown('DELIVERY_MISSING', 'Поставки не найдены')
  for (const key of new Set(rows.map(r => r.key))) {
    const choices = rows.filter(r => r.key === key)
    if (choices.length > 1 && choices.filter(c => c.selected).length !== 1)
      out.unknown('DELIVERY_AMBIGUOUS', 'Требуется выбор поставки', key)
  }
  return out.finish({ candidates: rows })
}

export function selectLink(ctx, input) {
  const found = candidates(ctx, input.unit)
  if (found.reasons.some(r => r.code !== 'DELIVERY_AMBIGUOUS')) return found
  const out = outcome({ ...ctx, unit: input.unit, action: 'link' })
  const matches = found.candidates.filter(c => c.externalId === input.externalId &&
    c.source === input.source && c.target === input.target && (!input.key || input.key === c.key))
  if (matches.length !== 1) {
    out.block('LINK_INVALID', 'Нет единственного подходящего объекта')
    return out.finish()
  }
  const { key, source, externalId, units, target } = matches[0]
  const prior = ctx.state.links?.findLast(r => r.key === key)
  return out.finish({ link: { key, source, externalId, target, units, project: ctx.plan.project, server: ctx.policy.delivery.server, actor: ctx.actor.id,
    generation: ctx.plan.generation, revision: out.revision, policyDigest: out.policyDigest,
    operationId: input.operationId, supersedes: prior?.operationId } })
}
