import { dependencyDeliveries } from './delivery.mjs'
import { done, own, outcome } from './common.mjs'

function checkSize({ facts, policy }, item, out) {
  const rule = policy.execution?.size?.[item.kind]
  if (!rule || rule.mode === 'off') return
  const sample = own(facts.sizes, item.id)
  if (sample) {
    const { added, deleted, complete, ambiguous, from, to, included, excluded } = sample
    const row = { unit: item.id, added, deleted, complete, ambiguous, from, to, included, excluded }
    out.measurements.push(Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)))
  }
  const warn = rule.mode === 'warn'
  const measured = [sample?.added, sample?.deleted].every(n => Number.isSafeInteger(n) && n >= 0)
  if (rule.mode === 'custom') {
    out.need(sample?.allowed, 'SIZE_CUSTOM', 'Решение анализатора размера не подтверждено', item.id)
  } else if (!['hard', 'warn'].includes(rule.mode) || !Number.isSafeInteger(rule.limit) || rule.limit < 0) {
    out.block('SIZE_POLICY', 'Некорректный предел размера')
  } else if (!measured || sample.complete === false || sample.ambiguous) {
    (warn ? out.warn : out.unknown)('SIZE_UNKNOWN', 'Нет точной разбивки размера изменения', item.id)
  } else if (sample.added + sample.deleted > rule.limit) {
    (warn ? out.warn : out.block)('SIZE_LIMIT', 'Размер превышает предел, требуется разделение', item.id)
  }
}

export function dependencyRule(policy, dep) {
  const id = typeof dep === 'string' ? dep : dep.id
  const condition = dep.condition ?? policy.execution?.dependency ?? 'done'
  return { id, condition }
}

export const ordersNext = item => !item.retired && item.required !== false

function dependency(input, item, dep, out) {
  const { plan, policy, facts } = input
  const { id, condition } = dependencyRule(policy, dep)
  if (id === item.id || !plan.units.some(u => u.id === id)) out.block('DEPENDENCY_INVALID', 'Неверная зависимость', id)
  else if (condition === 'done') out.need(done(plan, id), 'DEPENDENCY_PENDING', 'Не завершена зависимость', id)
  else out.need(own(own(facts.dependencies, id), condition), 'DEPENDENCY_CONDITION', 'Не подтверждён требуемый результат', id)
  return { id, condition }
}

export function dependencyRows(input, item) {
  if (!item.dependsOn?.length) return []
  const out = outcome(input)
  return item.dependsOn.map(dep => {
    const offset = out.reasons.length
    const edge = dependency(input, item, dep, out)
    const reasons = out.reasons.slice(offset)
    return { ...edge, status: reasons[0]?.status ?? 'READY', reasons }
  })
}

export function prerequisites(input, item, out) {
  const { plan, policy } = input
  for (const dep of item.dependsOn ?? []) dependency(input, item, dep, out)
  if (policy.execution?.order === 'sequential') {
    for (const sibling of plan.units) {
      if (sibling.id === item.id) break
      if (sibling.parent === item.parent && ordersNext(sibling) && !done(plan, sibling.id)) {
        out.block('ORDER', 'Не завершён предыдущий шаг', sibling.id)
      }
    }
  }
  checkSize(input, item, out)
}

export function execution(input, out) {
  const { plan, action, unit } = input
  const active = ['implement', 'claim', 'assign', 'resume', 'deliver', 'accept', 'complete'].includes(action) ||
    (action === 'write' && unit != null)
  const start = ['implement', 'resume', 'claim'].includes(action)
  if (active && plan.status !== 'active') out.block('PLAN_INACTIVE', 'План не активен')
  if (action === 'complete' && unit != null) out.block('PLAN_REQUIRED', 'Завершить можно только весь план')
  if ((start || action === 'assign' || (action === 'write' && unit != null)) && (plan.phase === 'verifying' || plan.executionRestricted)) {
    out.block('EXECUTION_RESTRICTED', 'Перед исполнением требуется корректировка плана')
  }
  if (plan.legacy?.draftsOnly && !(action === 'write' && plan.status === 'draft' && !unit)) out.block('DRAFTS_ONLY', 'Допустимы только черновики')
  if (unit == null) {
    if (start || ['release', 'assign'].includes(action)) out.block('UNIT_REQUIRED', 'Укажите единицу работы')
    return []
  }
  const lineage = []
  let id = unit
  while (id != null) {
    const item = plan.units.find(u => u.id === id)
    if (!item || lineage.includes(item)) {
      out.block('UNIT_INVALID', 'Неизвестная единица или цикл вложенности', id)
      break
    }
    lineage.push(item)
    if (item.retired && action !== 'release') out.block('UNIT_RETIRED', 'Единица снята с исполнения', id)
    const resume = action === 'resume' && item.id === unit
    if (resume && (!item.blocked || item.kind !== 'stage')) out.block('NOT_BLOCKED', 'Нужен приостановленный этап')
    if (item.blocked && active && !resume && !['assign', 'claim'].includes(action)) out.block('UNIT_BLOCKED', 'Этап приостановлен', id)
    if (start) prerequisites(input, item, out)
    id = item.parent
  }
  if (action === 'implement' && (lineage[0]?.kind === 'group' || lineage[0]?.progress === 'done')) {
    out.block('NO_WORK', 'Нет незавершённых задач')
  }
  return lineage
}

// Снимок для проверки структуры графа ещё не содержит сведений об исполнении.
export function executionLinks(plan, ref) {
  const edges = []
  const index = new Map(plan.units.map(item => [item.id,item]))
  const invalid = id => ({status:'BLOCKED',reasons:[{code:'DEPENDENCY_INVALID',
    message:'Неверная зависимость или вложенность ' + id}]})
  const dependency = plan.settings?.execution?.dependency
  if (dependency !== undefined && !['done','delivered'].includes(dependency)) return invalid(dependency)
  const visited = new Set()
  for (const item of plan.units) {
    if (index.get(item.id) !== item || item.id === 'plan') return invalid(item.id)
    const chain = new Set()
    for (let row = item; row && !visited.has(row); row = index.get(row.parent)) {
      if (chain.has(row) || row.parent != null && !index.has(row.parent)) return invalid(row.id)
      chain.add(row)
    }
    for (const row of chain) visited.add(row)
    for (const dep of item.dependsOn ?? []) {
      if (!dep || dep.condition === null) return invalid(item.id)
      const {id,condition} = dependencyRule(plan.settings ?? {},dep)
      if (!index.has(id) || !['done','delivered'].includes(condition)) return invalid(id)
      edges.push({type:'depends-on',from:ref(plan,item),to:ref(plan,index.get(id)),condition,source:'local'})
    }
  }
  return {status:'READY',value:edges}
}

import { measureSize } from '../settings.mjs'
import { failure } from '../hash.mjs'
import { waitKey, waitUnits } from './links.mjs'

// Наблюдения по внешним связям и поставке проверяются клиентом для
// конкретного ребра с поколениями, предметами и всеми целями поставки.
export function workAdmission(plan, item) {
  const {facts = {},progress = {},effective,stamp,waits} = plan
  const review = own(plan.beginReviews,item.id)
  if (review && review.status!=='READY') return review
  const lineage = [], warnings = []
  for (let row=item; row; row=plan.units.find(parent=>parent.id===row.parent)) {
    lineage.push(row.id)
    if (row.blocked || facts.blocked?.includes(row.id)) return failure('UNIT_BLOCKED','BLOCKED',row.id)
    if (effective) {
      const sample = own(facts.sizes,row.id)
      const result = measureSize(effective,row.kind,sample?.actual,sample?.allowed)
      if (result.status !== 'READY') return result
      for (const code of result.value.warnings) warnings.push({code,unit:row.id})
    }
  }
  if (progress[item.id] === 'done') return failure('NO_WORK')
  if (facts.stale?.includes(item.id)) return failure('PROGRESS_UNKNOWN','UNKNOWN',item.id)
  if (facts.allowed && facts.allowed[item.id] !== true)
    return failure('ACTION_DENIED',facts.allowed[item.id]===false?'BLOCKED':'UNKNOWN',item.id)
  for (const row of plan.units.filter(u=>lineage.includes(u.id))) {
    for (const dep of row.dependsOn ?? []) {
      const {id,condition} = dependencyRule(plan.settings,dep)
      if (facts.stale?.includes(id)) return failure('PROGRESS_UNKNOWN','UNKNOWN',id)
      if (condition==='done' && progress[id]!=='done') return failure('DEPENDENCY_PENDING','BLOCKED',id)
      if (condition==='delivered' && !waits?.edges.some(e=>e.source==='local' && e.from.id===row.id && e.to.id===id &&
          e.condition===condition && waitKey(e.from.key)===waitKey(stamp)))
        return failure('DELIVERY_UNKNOWN','UNKNOWN',id)
    }
  }
  const deliveries=[]
  for (const edge of waits?.edges ?? []) {
    if (waitKey(edge.from.key)!==waitKey(stamp)) continue
    if (edge.from.kind!=='plan' && !waitUnits(plan,edge.from).some(row=>lineage.includes(row.id))) continue
    if (plan.cancelled?.includes(waitKey(edge.to.key))) return failure('DEPENDENCY_CANCELLED','BLOCKED',edge.to.id)
    if (edge.source==='local' && edge.condition==='done' && waitKey(edge.to.key)===waitKey(stamp)) continue
    if (edge.condition==='delivered') {
      deliveries.push(edge)
      continue
    }
    const met = facts.satisfies?.(structuredClone(edge),structuredClone(stamp))
    if (met !== true) return failure('DEPENDENCY_CONDITION',met===false?'BLOCKED':'UNKNOWN',edge.to.id)
  }
  const proof=dependencyDeliveries(plan,deliveries)
  if (proof.status!=='READY') return proof
  return {status:'READY',value:warnings}
}

// При завершении используем только фактические измерения. Оценка из
// предложения плана для этой проверки не подходит.
export function finishSizes(effective, lineage, sizes) {
  const warnings = [], measurements = []
  for (const {id,kind} of lineage) {
    const {actual,allowed,added,deleted,from,files} = own(sizes,id) ?? {}
    const result = measureSize(effective,kind,actual,allowed)
    if (result.status !== 'READY') return result
    for (const code of result.value.warnings) warnings.push({code,unit:id})
    if (actual !== undefined || allowed !== undefined) measurements.push({unit:id,actual,allowed,added,deleted,from,files})
  }
  return {status:'READY',value:{warnings,measurements}}
}
