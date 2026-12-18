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

export function waitSubject(plan, item) {
  const {project,store,id,generation,revision} = plan
  return {key:{project,store,id,generation},revision,kind:item?.kind ?? 'plan',id:item?.id ?? id}
}

export const waitKey = ({project,store,id,generation}) => JSON.stringify([project,store,id,generation])

export function bindWaitLink(link, plans) {
  const unknown = message => ({status:'UNKNOWN',reasons:[{code:'WORKSPACE_BINDING',message}]})
  const invalid = message => ({status:'BLOCKED',reasons:[{code:'WORKSPACE_LINK',message}]})
  if (!text(link.source)) return unknown('Нет источника подтверждения')
  for (const end of [link.from,link.to]) {
    const key = end?.key
    const plan = key && plans.get(waitKey(key))
    if (!plan || ![key.project,key.store,key.id].every(text) || !Number.isSafeInteger(key.generation) ||
        key.generation < 1 || !Number.isSafeInteger(end.revision) || end.revision < 1 || end.revision !== plan.revision)
      return unknown('Нет актуального снимка для ' + end?.id)
    if (!text(end.id)) return invalid('Нужен ID предмета')
    if (end.kind === 'plan' && end.id === plan.id) continue
    if (end.kind === 'specification') {
      if (end !== link.to || link.condition !== 'published') return invalid('Нужна публикация спецификации')
      if (!plan.requirements) return unknown('Нет привязок спецификаций')
      if (!plan.requirements.some(row => row.area === end.id)) return invalid('Нет области ' + end.id)
      continue
    }
    if (['contract','requirement'].includes(end.kind)) {
      const list = end.kind === 'contract' ? plan.contracts : plan.requirements
      if (!Array.isArray(list)) return unknown('Нет привязок предмета ' + end.id)
      const rows = list.filter(row => row.id === end.id)
      if (rows.length !== 1) return invalid('Нет однозначной привязки ' + end.id)
      const {units} = rows[0]
      if (!Array.isArray(units) || !units.length) return unknown('Нет состава результата ' + end.id)
      if (units.some(id => !plan.units.some(item => item.id === id && !item.retired && item.kind !== 'group')))
        return invalid('Нет работы для результата ' + end.id)
      continue
    }
    if (!plan.units.some(item => item.id === end.id && item.kind === end.kind))
      return invalid('Предмет отсутствует в редакции ' + end.id)
  }
  if (['cancelled','superseded'].includes(plans.get(waitKey(link.to.key)).status))
    return invalid('Отменённое изменение не подтверждает зависимость')
  if (!['done','delivered','accepted','closed','published'].includes(link.condition) ||
      link.condition === 'published' && !['specification','contract'].includes(link.to.kind) ||
      link.condition === 'delivered' && ['contract','requirement'].includes(link.to.kind) ||
      link.condition === 'closed' && link.to.kind !== 'plan')
    return invalid('Недопустимое условие связи')
  return {status:'READY',value:{...link,type:'blocks',from:link.to,to:link.from}}
}

// Состав берётся из привязанной редакции, а не из самой ссылки.
export function waitUnits(plan,ref) {
  if (!['contract','requirement'].includes(ref.kind)) return [ref]
  const rows = ref.kind === 'contract' ? plan.contracts : plan.requirements
  return rows.find(row => row.id === ref.id).units.map(id =>
    waitSubject(plan,plan.units.find(item => item.id === id)))
}
