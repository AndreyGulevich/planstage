import { waitKey } from './links.mjs'
import { validateDeliverySettings } from '../settings.mjs'
import { digest } from '../hash.mjs'
import { deliveryBasis } from './basis.mjs'
import { approvalTime, compareDecisionTimes, descendants, outcome, own, requiredWork, text, validTime } from './common.mjs'
import { deliveryTargets, evidenceSources, evidenceStatus } from './clients.mjs'
import { branchRef, checkDeliveryHead } from './git.mjs'
import { checkWaits, hasExecutionWaits } from './waits.mjs'

export { deliveryTargets }

const strategies = ['plan', 'stage', 'group', 'incremental', 'manual']
const remote = ['gitlab', 'github', 'external']

export function deliveryRoute(rule) {
  return { stageTarget: rule.stageTarget ?? rule.target, finalTarget: rule.target, integration: rule.epicMerge ?? 'none' }
}

function validRoute(rule) {
  const { stageTarget, finalTarget, integration } = deliveryRoute(rule)
  if (rule.epic !== undefined && (!text(rule.epic) || !text(finalTarget) ||
      branchRef(rule.epic) === branchRef(finalTarget))) return false
  if (rule.epicMerge === undefined) return stageTarget === finalTarget && (!rule.integrationRequired || !!rule.epic)
  return ['none', 'git', 'mr'].includes(rule.epicMerge) && text(stageTarget) && stageTarget === rule.epic &&
    (rule.integrationRequired === undefined || rule.integrationRequired === (integration !== 'none'))
}

export function matchesPromotion(rule, record) {
  if (!validRoute(rule)) return false
  if (!rule.epic) return true
  // В коротком маршруте v5 наблюдатель сразу сообщает результат на конечной цели.
  if (rule.epicMerge === undefined) return record.epic === rule.epic && record.epicIntegrated === true
  const { stageTarget, finalTarget, integration } = deliveryRoute(rule)
  if (record.target !== stageTarget || integration === 'none') return true
  return record.epic === stageTarget && record.epicIntegrated === true &&
    record.epicMerge === integration && record.finalTarget === finalTarget
}

// Задача поставляется в составе ближайшего обязательного этапа или плана.
// Зависимость группы распространяется на все её действующие результаты.
function deliveryScopes(items) {
  const index = new Map(items.map(item => [item.id, item]))
  const scopes = new Map(items.map(item => [item.id, new Set()]))
  for (const item of items) {
    if (item.kind === 'group') continue
    const lineage = new Set()
    let stage
    for (let row = item; row && !lineage.has(row); row = index.get(row.parent)) {
      lineage.add(row)
      if (row.kind === 'stage' && row.required !== false) stage ??= row.id
    }
    for (const row of lineage) scopes.get(row.id).add(stage ?? 'plan')
  }
  return scopes
}

export function coverage(input, rule, out) {
  const { plan, unit } = input
  const results = requiredWork(plan)
  const { required, emptyGroups } = results
  const items = descendants(plan)
  const scopes = deliveryScopes(items)
  if (!required.length || emptyGroups.length) out.block('GROUP_EMPTY', 'Нет обязательного результата')
  const ids = items.filter(u => u.kind === 'stage' && u.required !== false).map(u => u.id)
  if (!ids.length || required.some(leaf => scopes.get(leaf.id).has('plan'))) ids.push('plan')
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
  checkWaits(input, out, { groups, scopes, results })
  if (input.relevant) return groups.filter(group => group.some(id => id === 'plan' || input.relevant.has(id)))
  if (unit == null) return groups
  const subset = new Set(descendants(plan, unit).map(u => u.id))
  return groups.filter(group => group.some(id => subset.has(id) || id === 'plan' || descendants(plan, id).some(u => u.id === unit)))
}

function validate(record, rule, input, out) {
  const { now, facts } = input
  const id = record.id
  out.merge(evidenceStatus(input, 'delivery', record))
  if (record.target !== rule.target || record.source !== rule.provider)
    out.block('DELIVERY_MISMATCH', 'Не подтверждены источник или конечная цель', id)
  if (!text(record.author)) out.unknown('DELIVERY_INCOMPLETE', 'Нет автора изменения', id)
  const age = Date.parse(now) - Date.parse(record.observedAt)
  if (rule.maxAgeMs != null && (!validTime(now) || age > rule.maxAgeMs)) {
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
  if (remote.includes(rule.provider) || rule.server != null)
    out.need(text(rule.server) && text(record.server) ? record.server === rule.server : undefined,
      'DELIVERY_SERVER', 'Не подтверждён сервер', id)
  if (remote.includes(rule.provider))
    out.need(record.authorVerified, 'DELIVERY_AUTHOR', 'Не подтверждён автор изменения', id)
  if (['squash', 'rebase'].includes(record.method) || rule.requireContent) {
    out.need(record.contentVerified, 'DELIVERY_CONTENT', 'Не доказана связь с итоговым составом', id)
  }
  out.need(matchesPromotion(input.policy.delivery, record),
    'EPIC_TARGET', 'Не подтверждено продвижение из ветки эпика', id)
  const head = own(facts.targetHeads, rule.target) ?? (rule.target === input.policy.delivery.target ? facts.targetHead : undefined)
  if (rule.exactHead) out.need(head ? record.output === head : undefined,
    'DELIVERY_HEAD', 'Неизвестна или изменилась целевая редакция', id)
  const requiredJobs = new Set(rule.jobs ?? [])
  if (rule.workflow?.requireSuccessfulCI) {
    // У прежнего клиента обязателен успешный CI без списка имён.
    // Проверяем все действующие задания теми же правилами, что и именованные.
    if (!Array.isArray(record.jobs)) out.unknown('JOB_UNKNOWN', 'Нет сведений об обязательном CI', id)
    else {
      for (const job of record.jobs) if (!job?.superseded && text(job?.name)) requiredJobs.add(job.name)
      if (!requiredJobs.size) {
        if (record.jobsComplete === false || record.jobs.some(j => !text(j?.name)))
          out.unknown('JOB_UNKNOWN', 'Нужны полные сведения об обязательном CI', id)
        else out.block('JOB_REQUIRED', 'Нет успешного CI', id)
      }
    }
  }
  for (const name of requiredJobs) {
    if (!Array.isArray(record.jobs)) {
      out.unknown('JOB_UNKNOWN', 'Нет списка обязательных заданий', name)
      continue
    }
    const jobs = record.jobs.filter(job => job?.name === name && text(job.revision) &&
      job.revision === record.output && job.superseded !== true &&
      ['source', 'server', 'project', 'target'].every(key => job[key] == null || job[key] === record[key]))
    if (record.jobsComplete === false || record.complete !== true ||
        record.jobs.some(job => !text(job?.name) || job.name === name && !text(job.revision))) {
      out.unknown('JOB_UNKNOWN', 'Получена только часть списка заданий', name)
      if (jobs.some(job => job.revoked || job.cancelled || job.passed === false))
        out.block('JOB_REQUIRED', 'Задание отменено или завершилось неудачей', name)
      continue
    }
    const [job] = jobs
    if (jobs.length !== 1 || job.revoked || job.cancelled || job.passed === false)
      out.block('JOB_REQUIRED', 'Нет успеха на итоговой редакции', name)
    else if (job.passed !== true) out.unknown('JOB_UNKNOWN', 'Неизвестен результат задания', name)
  }
}

function choose(records, matching, key, input, out) {
  const link = own(input.facts.links, key)
  const filtered = link == null ? matching : matching.filter(r => r.id === link)
  // Основание адресует объект парой (цель, ID). Другая запись этой пары
  // с иным составом не должна исчезнуть за фильтром этапа или части.
  const candidates = filtered.length === 1 ? records.filter(r => r.id === filtered[0].id) : filtered
  // Полнота проверяется после отбора по стабильной ссылке. Сам факт
  // неполного списка уже отражён в DELIVERY_INCOMPLETE.
  if (!candidates.length && input.facts.deliveriesComplete === false) return
  if (candidates.length === 0) out.block('DELIVERY_MISSING', 'Не подтверждена обязательная часть результата', key)
  else if (candidates.length > 1) {
    if (candidates.some(r => r.revoked || r.reverted)) out.block('DELIVERY_CONFLICT', 'Противоречивые свидетельства', key)
    else out.unknown('DELIVERY_AMBIGUOUS', 'Требуется явный выбор объекта поставки', key)
  } else return candidates[0]
}

export function linkKey(rule, key, target) {
  return target === deliveryRoute(rule).stageTarget ? key : JSON.stringify([target, key])
}

export function deliveryDecision({ plan, policy = {}, facts = {}, unit, now, target, relevant, action = 'delivery' }) {
  const input = { plan, policy, facts, unit, now, relevant, action: 'delivery' }
  const out = outcome(input)
  if (plan.history?.some(r => r.action === 'revert' && r.generation === plan.generation)) {
    out.block('DELIVERY_REVERTED', 'Результат отменён')
    return out.finish({ applicable: true, reverted: true })
  }
  const rule = policy.delivery
  const required = policy.acceptance?.require?.includes('delivery')
  if (!rule || rule.required === false || rule.strategy === 'none') {
    if ((action === 'accept' || action === 'complete') && hasExecutionWaits(plan, policy)) checkWaits(input, out)
    if (required) out.block('DELIVERY_POLICY', 'Обязательная поставка не настроена')
    return out.finish({ applicable: false })
  }
  if (!strategies.includes(rule.strategy) || !evidenceSources.includes(rule.provider) ||
      (rule.provider === 'manual') !== (rule.strategy === 'manual') || (rule.strategy !== 'manual' && !text(rule.target))) {
    out.block('DELIVERY_POLICY', 'Проверьте стратегию, источник и конечную цель')
    return out.finish()
  }
  const targets = deliveryTargets(rule)
  if (!validRoute(rule)) {
    out.block('DELIVERY_POLICY', 'Проверьте цель этапов и способ продвижения эпика')
    return out.finish()
  }
  if (target != null && !targets.includes(target) || targets.length > 1 && !targets.every(text)) {
    out.block('DELIVERY_TARGET', 'Цель не входит в обязательные поставки')
    return out.finish()
  }
  const groups = coverage(input, rule, out)
  if (facts.deliveriesComplete === false) out.unknown('DELIVERY_INCOMPLETE', 'Получена только часть сведений о поставке')
  if (!Array.isArray(facts.deliveries)) {
    (facts.deliveries === null ? out.block : out.unknown)('DELIVERY_REQUIRED', 'Нет списка подтверждений поставки')
    return out.finish()
  }
  const records = facts.deliveries.filter(r => !r.superseded)
  const selected = []
  for (const goal of target == null ? targets : [target]) {
    const scoped = records.filter(r => r.target === goal)
    const result = selectDeliveries(input, { ...rule, target: goal }, scoped, groups, out)
    for (const id of result) selected.push({ id, target: goal })
  }
  return out.finish({ applicable: true, chosen: selected.map(r => r.id), selected, candidates: records.map(r => r.id) })
}

function selectDeliveries(input, rule, records, groups, out) {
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
      const record = choose(records, matching, linkKey(input.policy.delivery, key, rule.target), input, out)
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
  return chosen
}


const invalidPart = (code, message) => ({status:'BLOCKED', reasons:[{code,message}]})

// Части считаются по обязательным результатам. Выбор отдельной необязательной
// работы добавляет её ровно к одному запросу доказательств, не к приёмке плана.
export function deliveryParts(plan, unit = 'plan', incoming = []) {
  const rule = plan.settings?.delivery ?? {strategy:'none'}
  try { validateDeliverySettings(rule) } catch (error) {
    return invalidPart('DELIVERY_POLICY', 'Некорректный маршрут ' + error.message)
  }
  const all = unit === 'plan'
  const items = descendants(plan)
  const index = new Map(items.map(item => [item.id,item]))
  const subject = index.get(unit)
  if (index.has('plan') || !all && !subject) return invalidPart('UNIT_INVALID','Неоднозначный предмет ' + unit)
  if (rule.strategy === 'none') return all ? {status:'READY',value:[]} :
    invalidPart('DELIVERY_DISABLED','Поставка отключена')
  const {required, emptyGroups} = requiredWork(plan)
  if (!items.some(item => item.kind === 'stage') || emptyGroups.length)
    return invalidPart('GROUP_EMPTY','Нет этапа или есть пустая обязательная группа')

  const scopes = new Map()
  const scope = item => {
    const seen = new Set()
    while (item && !(item.kind === 'stage' && item.required !== false)) {
      if (seen.has(item)) return undefined
      seen.add(item)
      item = index.get(item.parent)
    }
    return item?.id ?? 'plan'
  }
  for (const item of items) {
    if (item.kind === 'stage' && item.required !== false) scopes.set(item.id,[])
  }
  const selected = new Set()
  const include = item => {
    const id = scope(item)
    if (!scopes.has(id)) scopes.set(id,[])
    scopes.get(id).push(item.id)
  }
  for (const item of required) include(item)
  if (!all) {
    const subset = descendants(plan,unit)
    for (const item of subset) {
      if (item.required !== false && item.kind !== 'group') selected.add(scope(item))
    }
    if (!selected.size) {
      if (subject.kind === 'group') return invalidPart('GROUP_EMPTY','Нет результатов группы ' + unit)
      include(subject)
      selected.add(scope(subject))
    }
  }
  if (scopes.has(undefined)) return invalidPart('UNIT_INVALID','Цикл вложенности')
  // Отдельная группа plan для явно ожидаемой необязательной работы не
  // становится обязательной частью приёмки остальных этапов.
  function waitsForOptionalPlan() {
    const awaited = new Set(incoming)
    for (const consumer of items) for (const dep of consumer.dependsOn ?? []) {
      if ((dep?.condition ?? plan.settings.execution?.dependency) === 'delivered') awaited.add(dep?.id ?? dep)
    }
    for (const id of awaited) {
      const item = index.get(id)
      if (item?.required === false && item.kind !== 'group' && scope(item) === 'plan' &&
          !requiredWork(plan,item.id).required.length) return true
    }
    return false
  }
  const ids = [...scopes.keys()]
  if (!ids.length) return invalidPart('DELIVERY_EMPTY','Нет обязательных частей поставки')
  const targets = deliveryTargets(rule).filter(Boolean)
  const parts = []
  function add(id, units, position) {
    if (!all && !units.some(key => selected.has(key))) return
    const results = [...new Set(units.flatMap(key => scopes.get(key)))]
    parts.push({id,units,results,provider:rule.provider,targets,...(position === undefined ? {} : {position})})
  }
  switch (rule.strategy) {
    case 'group': {
      const optionalPlan = !scopes.has('plan') && waitsForOptionalPlan()
      const groups = rule.groups.filter(group => !(optionalPlan && group.length === 1 && group[0] === 'plan'))
      const keys = groups.flat()
      if (keys.length !== ids.length || new Set(keys).size !== ids.length || keys.some(key => !scopes.has(key)))
        return invalidPart('GROUP_COVERAGE','Нужно точное разбиение частей поставки')
      for (const group of groups) add(group.join('+'),group)
      break
    }
    case 'incremental':
      rule.parts.forEach((id,position) => add(id,ids,position))
      break
    case 'plan': add('plan',ids); break
    default: for (const id of ids) add(id,[id])
  }
  if (all && rule.epic && rule.epicMerge !== 'none') {
    parts.push({id:'@integration',units:ids,results:required.map(item => item.id),
      provider:rule.epicMerge,targets:[rule.target],from:rule.stageTarget})
  }
  return {status:'READY',value:parts}
}

// Граф ожиданий 09 описывает маршрут до появления результата. Привязка
// делается заново из снимка 13 и текущих сведений доверенного клиента.
export function bindParts(plan,parts) {
  return parts.map(part=>({...part,basis:deliveryBasis(plan,part),now:plan.now,
    rule:plan.effective.graph.settings.delivery,heads:plan.facts?.targetHeads}))
}

function verifyDelivery(part,row,target,need) {
  const {provider,rule,basis,now}=part
  if (row.present===false) need(false,'DELIVERY_MISSING')
  const matches=(a,b)=>Array.isArray(a) && digest([...a].sort())===digest([...b].sort())
  for (const [actual,expected] of [[row.basis,basis],[row.from,part.from],[row.position,part.position]])
    if (actual!==expected) need(actual==null?undefined:false,'DELIVERY_MISMATCH')
  for (const key of ['units','results']) need(row[key]==null?undefined:matches(row[key],part[key]),'DELIVERY_MISMATCH')
  need(!text(row.source)?undefined:provider==='mr' ? remote.includes(row.source) &&
    (rule.provider==='git'||rule.provider===row.source) : row.source===provider,'DELIVERY_SOURCE')
  if (rule.server!=null) need(row.server==null?undefined:row.server===rule.server,'DELIVERY_SERVER')
  if (remote.includes(row.source)) {
    need(text(row.server)||undefined,'DELIVERY_SERVER')
    need(row.authorVerified,'DELIVERY_AUTHOR')
  }
  need(text(row.id)&&text(row.author)||undefined,'DELIVERY_INCOMPLETE')
  if (row.source==='manual')
    need(text(row.reason)&&text(row.reference)&&row.human===true||undefined,'MANUAL_REQUIRED')
  need(row.authorized,'DELIVERY_AUTHORITY')
  need(row.revoked==null?undefined:row.revoked===false,'DELIVERY_REVOKED')
  if (row.reverted || row.stale || row.replaced) need(false,'DELIVERY_REVOKED')
  if (row.unavailable || row.complete!==true || !text(row.observedAt) || !approvalTime(row.observedAt,now) ||
      row.expiresAt!=null && !(compareDecisionTimes(row.expiresAt,now)>0)) need(undefined,'DELIVERY_INCOMPLETE')
  checkDeliveryHead(rule,row,own(part.heads,target),need)
}

/** @param {import('../types.js').BoundDeliveryPart[]} parts
 * @param {import('../types.js').Observation[]} observations
 * @returns {import('../types.js').CoreOperationResult<import('../types.js').DeliveryProof[]>} */
export function verifyParts(parts,observations) {
  const reasons=[], proofs=[], used=new Set()
  const records=Array.isArray(observations)?observations.filter(r=>r?.kind==='delivery' && !r.superseded):[]
  for (const part of parts) {
    for (const target of part.targets.length?part.targets:[undefined]) {
      function need(value,code,id=part.id) {
        if (value!==true) reasons.push({status:value===false?'BLOCKED':'UNKNOWN',code,target:id,message:target??id})
      }
      if (!part.rule || !part.basis) { need(undefined,'DELIVERY_BASIS'); continue }
      const rows=records.filter(r=>r.part===part.id && r.target===target)
      if (!rows.length) { need(undefined,'DELIVERY_MISSING'); continue }
      if (rows.length!==1) need(undefined,'DELIVERY_AMBIGUOUS')
      for (const row of rows) {
        verifyDelivery(part,row,target,need)
        const {id,source,server,author,input,output,observedAt,basis,units,results,from,position}=row
        for (const [type,value] of [['id',id],['commit',input]]) {
          if (!text(value)) continue
          const key=digest([target,type,value])
          if (used.has(key) && rows.length===1) need(false,'SHARED_DELIVERY')
          used.add(key)
        }
        proofs.push({part:part.id,target,id,source,server,author,input,output,observedAt,basis,units,results,
          from,position,head:own(part.heads,target),observation:digest(row)})
      }
    }
  }
  return reasons.length?{status:reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':'UNKNOWN',reasons}:
    {status:'READY',value:proofs}
}

// Несколько связей могут адресовать одну поставку, в том числе разные
// необязательные результаты в её составе. Проверяем объединённый запрос.
export function collectParts(delivery,parts) {
  for (const part of parts) {
    const prior=delivery.get(part.id)
    delivery.set(part.id,prior?{...part,results:[...new Set([...prior.results,...part.results])]}:part)
  }
}

// Каждый поставщик проверяется целиком, один раз за решение. Клиент
// передаёт доверенный актуальный снимок, а не флаг успеха связи.
export function dependencyDeliveries(plan,edges) {
  const suppliers=new Map(), reasons=[], proofs=[]
  const fail=(status,code,id)=>reasons.push({status,code,message:id,target:id})
  for (const {from,to,parts} of edges) {
    const key=waitKey(to.key)
    if (!suppliers.has(key)) {
      const candidates=key===waitKey(plan.stamp)?[plan]:
        plan.facts?.suppliers?.filter(p=>p?.stamp && waitKey(p.stamp)===key)??[]
      suppliers.set(key,{supplier:candidates.length===1?candidates[0]:undefined,delivery:new Map()})
    }
    const {supplier,delivery}=suppliers.get(key)
    if (!supplier?.effective?.graph || supplier.stamp.revision!==to.revision || !parts?.length ||
        from.revision!==plan.stamp.revision) {
      fail('UNKNOWN','DELIVERY_UNKNOWN',to.id)
      continue
    }
    const incoming=plan.waits.edges.filter(e=>e.condition==='delivered' && waitKey(e.to.key)===key).map(e=>e.to.id)
    const actual=deliveryParts(supplier.effective.graph,to.kind==='plan'?'plan':to.id,incoming)
    if (actual.status!=='READY' || digest(actual.value)!==digest(parts)) {
      fail('BLOCKED','DELIVERY_MISMATCH',to.id)
      continue
    }
    collectParts(delivery,actual.value)
  }
  for (const {supplier,delivery} of suppliers.values()) {
    if (!delivery.size) continue
    const parts=[...delivery.values()]
    for (const id of new Set(parts.flatMap(part=>[...part.units,...part.results]))) {
      if (id==='plan') continue
      if (supplier.facts?.stale?.includes(id) || supplier.stale?.includes(id) || !supplier.progress)
        fail('UNKNOWN','PROGRESS_UNKNOWN',id)
      else if (own(supplier.progress,id)!=='done') fail('BLOCKED','DEPENDENCY_PENDING',id)
    }
    const proof=verifyParts(bindParts({...supplier,now:plan.now},parts),supplier.facts?.evidence)
    if (proof.status!=='READY') reasons.push(...proof.reasons)
    else proofs.push({stamp:supplier.stamp,deliveries:proof.value})
  }
  return reasons.length?{status:reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':'UNKNOWN',reasons}:
    {status:'READY',value:proofs}
}
