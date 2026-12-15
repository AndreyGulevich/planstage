import { current, descendants, outcome, own, text, validTime } from './common.mjs'

const strategies = ['plan', 'stage', 'group', 'incremental', 'manual']
const providers = ['manual', 'git', 'gitlab', 'github', 'ci', 'test', 'artifact', 'agent', 'external']
const remote = ['gitlab', 'github', 'external']

function coverage(input, rule, out) {
  const { plan, unit } = input
  const leaves = plan.units.filter(u => u.kind !== 'group' && !u.retired && u.required !== false && !plan.units.some(c => c.parent === u.id))
  const stages = plan.units.filter(u => u.kind === 'stage' && !u.retired && u.required !== false)
  const ids = stages.map(u => u.id)
  if (!ids.length || leaves.some(leaf => !stages.some(s => descendants(plan, s.id).includes(leaf)))) ids.push('plan')
  let groups
  if (rule.strategy === 'group') {
    groups = rule.groups
    if (!Array.isArray(groups) || !groups.every(g => Array.isArray(g) && g.length) ||
        ids.some(id => !groups.flat().includes(id)) || groups.flat().some(id => !ids.includes(id)) ||
        new Set(groups.flat()).size !== groups.flat().length) {
      out.block('GROUP_COVERAGE', 'Требуется полное разбиение этапов по поставкам')
      return []
    }
  } else if (['plan', 'incremental'].includes(rule.strategy)) groups = [ids]
  else groups = ids.map(id => [id])
  for (const group of groups) {
    for (const item of stages.filter(s => group.includes(s.id))) {
      if (item.dependsOn?.some(dep => group.includes(dep.id ?? dep) &&
          ['delivered', 'merged'].includes(dep.condition ?? input.policy.execution?.dependency))) {
        out.block('DELIVERY_CYCLE', 'Предварительное слияние внутри общей поставки невозможно', item.id)
      }
    }
  }
  if (unit == null) return groups
  const subset = new Set(descendants(plan, unit).map(u => u.id))
  return groups.filter(group => group.some(id => subset.has(id) || id === 'plan' || descendants(plan, id).some(u => u.id === unit)))
}

function validate(record, rule, input, out) {
  const { plan, now, facts } = input
  const id = record.id
  if (!current(record, now, out, 'DELIVERY_REVOKED', id)) return
  if (!text(id) || record.project !== plan.project || record.plan !== plan.id || record.target !== rule.target ||
      record.revision !== out.revision || record.source !== rule.provider || record.policyDigest !== out.policyDigest ||
      record.reverted || record.superseded) out.block('DELIVERY_MISMATCH', 'Не подтверждены источник, предмет или конечная цель', id)
  out.need(record.authorized, 'DELIVERY_AUTHORITY', 'Не подтверждены полномочия источника', id)
  if (record.complete !== true || record.revoked == null || !validTime(record.observedAt) ||
      !text(record.input) || !text(record.output) || !text(record.author)) {
    out.unknown('DELIVERY_INCOMPLETE', 'Нужны полные сведения об изменении, авторе и результате', id)
  }
  if (rule.maxAgeMs != null && (!validTime(now) || Date.parse(now) - Date.parse(record.observedAt) > rule.maxAgeMs)) {
    out.unknown('DELIVERY_STALE', 'Нужно повторное наблюдение', id)
  }
  if (record.source === 'manual') {
    if (rule.strategy !== 'manual' || rule.witnesses && !rule.witnesses.includes(record.author)) {
      out.block('MANUAL_DENIED', 'Ручное подтверждение не допускается', id)
    }
  } else {
    out.need(record.integrated, 'DELIVERY_INTEGRATION', 'Нет подтверждения конечной интеграции', id)
    out.need(record.preserved, 'DELIVERY_PRESERVATION', 'Не доказано сохранение поведения', id)
  }
  if (remote.includes(rule.provider)) {
    out.need(rule.server && record.server ? record.server === rule.server : undefined, 'DELIVERY_SERVER', 'Не подтверждён сервер', id)
    out.need(record.authorVerified, 'DELIVERY_AUTHOR', 'Не подтверждён автор изменения', id)
  }
  if (record.source === 'agent') out.need(record.reportVerified, 'AGENT_REPORT', 'Нет проверенного отчёта', id)
  if (['squash', 'rebase'].includes(record.method) || rule.requireContent) {
    out.need(record.contentVerified, 'DELIVERY_CONTENT', 'Не доказана связь с итоговым составом', id)
  }
  if (rule.epic) out.need(record.epic === rule.epic && record.epicIntegrated === true,
    'EPIC_TARGET', 'Не подтверждено продвижение из ветки эпика', id)
  if (rule.exactHead) out.need(facts.targetHead ? record.output === facts.targetHead : undefined,
    'DELIVERY_HEAD', 'Неизвестна или изменилась целевая редакция', id)
  for (const name of rule.jobs ?? []) {
    const jobs = record.jobs?.filter(job => job.name === name && job.revision === record.output && !job.superseded)
    if (!jobs || record.complete !== true) out.unknown('JOB_UNKNOWN', 'Нет списка обязательных заданий', name)
    else out.need(jobs.length === 1 && jobs[0].passed === true && !jobs[0].revoked, 'JOB_REQUIRED', 'Нет успеха на итоговой редакции', name)
  }
}

function choose(records, key, input, out) {
  const link = own(input.facts.links, key)
  const candidates = link == null ? records : records.filter(r => r.id === link)
  if (candidates.length === 0) out.block('DELIVERY_MISSING', 'Не подтверждена обязательная часть результата', key)
  else if (candidates.length > 1) {
    if (candidates.some(r => r.revoked || r.reverted)) out.block('DELIVERY_CONFLICT', 'Противоречивые свидетельства', key)
    else out.unknown('DELIVERY_AMBIGUOUS', 'Требуется явный выбор объекта поставки', key)
  } else return candidates[0]
}

export function deliveryDecision({ plan, policy = {}, facts = {}, unit, now }) {
  const input = { plan, policy, facts, unit, now, action: 'delivery' }
  const out = outcome(input)
  const rule = policy.delivery
  const required = policy.acceptance?.require?.includes('delivery')
  if (!rule || rule.required === false || rule.strategy === 'none') {
    if (required) out.block('DELIVERY_POLICY', 'Обязательная поставка не настроена')
    return out.finish({ applicable: false })
  }
  if (!strategies.includes(rule.strategy) || !providers.includes(rule.provider) ||
      (rule.provider === 'manual') !== (rule.strategy === 'manual') || (rule.strategy !== 'manual' && !text(rule.target))) {
    out.block('DELIVERY_POLICY', 'Проверьте стратегию, источник и конечную цель')
    return out.finish()
  }
  const groups = coverage(input, rule, out)
  if (facts.deliveriesComplete === false) out.unknown('DELIVERY_INCOMPLETE', 'Получена только часть сведений о поставке')
  if (!Array.isArray(facts.deliveries)) {
    (facts.deliveries === null ? out.block : out.unknown)('DELIVERY_REQUIRED', 'Нет списка подтверждений поставки')
    return out.finish()
  }
  const records = facts.deliveries.filter(r => !r.superseded)
  const chosen = []
  for (const group of groups) {
    const candidates = records.filter(r => Array.isArray(r.units) && group.every(id => r.units.includes(id)))
    const series = rule.strategy === 'incremental'
    if (series && (!Array.isArray(rule.parts) || !rule.parts.length || new Set(rule.parts).size !== rule.parts.length)) {
      out.block('DELIVERY_PARTS', 'Не определён состав серии')
      break
    }
    const parts = series ? rule.parts : [null]
    for (const [index, part] of parts.entries()) {
      const key = series ? part : rule.strategy === 'plan' ? 'plan' : group.join('+')
      const matching = series ? candidates.filter(r => r.part === part) : candidates
      if (!matching.length && facts.deliveriesComplete === false) continue
      const record = choose(matching, key, input, out)
      if (!record) continue
      if (series && (record.position !== index + 1 || chosen.includes(record.id))) out.block('SERIES_ORDER', 'Неверный порядок или повтор в серии', key)
      if ((rule.strategy === 'stage' || rule.distinctPerStage) && (record.units.length !== 1 || chosen.includes(record.id))) {
        out.block('SHARED_DELIVERY', 'Требуется отдельная поставка этапа', key)
      }
      if (rule.strategy === 'group' && record.units.length !== group.length) out.block('GROUP_MISMATCH', 'Изменён состав группы', key)
      validate(record, rule, input, out)
      chosen.push(record.id)
    }
  }
  return out.finish({ applicable: true, chosen, candidates: records.map(r => r.id) })
}
