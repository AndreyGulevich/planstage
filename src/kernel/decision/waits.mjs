import { requiredWork } from './common.mjs'
import { dependencyRule, ordersNext } from './execution.mjs'
import { withAncestors } from './obligations.mjs'
import { executionLinks } from './execution.mjs'
import { waitSubject, waitKey, waitUnits } from './links.mjs'
import { deliveryParts } from './delivery.mjs'
import { workspaceWaits } from '../planning/workspace.mjs'

// Ребро направлено от события к его предпосылке. Обходим без рекурсии:
// цепочка последовательных соседей может быть длиннее стека вызовов.
function findCycle(events) {
  const visited = new Set()
  const path = new Map()
  for (const root of events) {
    if (visited.has(root)) continue
    const stack = [root]
    while (stack.length) {
      const event = stack.at(-1)
      if (!path.has(event)) path.set(event, event.waits.values())
      const next = path.get(event).next()
      if (next.done) {
        visited.add(event)
        path.delete(stack.pop())
      } else if (path.has(next.value)) {
        return [...stack.slice(stack.indexOf(next.value)), next.value]
      } else if (!visited.has(next.value)) stack.push(next.value)
    }
  }
}

// Без обязательной поставки и очереди обычные зависимости уже проверены
// при чтении документа. Только группа или необязательная работа могут
// оставить условие done без обязательного результата.
export function hasExecutionWaits(plan, policy) {
  const sequential = policy.execution?.order === 'sequential'
  if (sequential && plan.units.some(u => u.kind === 'group' && ordersNext(u))) return true
  if (!plan.units.some(u => !u.retired && u.dependsOn?.length)) return false
  if (sequential) return true
  const optional = new Set()
  for (const item of plan.units) {
    if (item.retired) continue
    if (item.kind === 'group' && ordersNext(item)) return true
    if (item.required === false) optional.add(item.id)
  }
  return optional.size > 0 && plan.units.some(item => !item.retired && item.dependsOn?.some(dep => {
    const { id, condition } = dependencyRule(policy, dep)
    return condition === 'done' && optional.has(id)
  }))
}

/**
 * @param input
 * @param out
 * @param {{groups?:string[][],scopes?:Map<string,Set<string>>,results?:ReturnType<typeof requiredWork>}} [options]
 */
export function checkWaits({ plan, policy }, out, { groups = [], scopes, results = requiredWork(plan) } = {}) {
  const sequential = policy.execution?.order === 'sequential'
  if (groups.length && !plan.units.some(u => !u.retired && u.dependsOn?.length)) return

  const deliveries = new Map()
  for (const group of groups) {
    const merge = { label: 'поставка [' + group.join(', ') + ']', waits: new Set() }
    for (const id of group) deliveries.set(id, merge)
  }
  const work = new Map()
  for (const item of plan.units) {
    if (item.retired) continue
    const start = { label: 'начало ' + item.id, unit: item.id, waits: new Set() }
    const finish = { label: 'завершение ' + item.id, unit: item.id, waits: new Set([start]) }
    const merges = new Set()
    for (const scope of scopes?.get(item.id) ?? []) {
      if (deliveries.has(scope)) merges.add(deliveries.get(scope))
    }
    // У необязательной работы вне этапов может не быть общей поставки.
    // Явная зависимость от её слияния всё равно требует завершения работы.
    if (groups.length && !merges.size && item.kind !== 'group')
      merges.add({ label: 'поставка [' + item.id + ']', waits: new Set([finish]) })
    work.set(item.id, { item, start, finish, merges })
  }

  // Завершение агрегирует только обязательные результаты, в том числе
  // через необязательных предков. Начало наследует условия всех предков.
  const needed = withAncestors(plan, results.required.map(u => u.id))
  const empty = results.emptyGroups.length ? withAncestors(plan, results.emptyGroups.map(u => u.id)) : new Set()
  const canFinish = id => needed.has(id) && !empty.has(id)
  const previous = new Map()
  for (const { item, start, finish, merges } of work.values()) {
    const parent = work.get(item.parent)
    if (parent) {
      start.waits.add(parent.start)
      if (needed.has(item.id)) parent.finish.waits.add(finish)
    }
    if (sequential) {
      // Остальные обязательные соседи уже предшествуют ближайшему.
      const prior = previous.get(item.parent)
      if (prior) {
        if (!canFinish(prior.unit)) out.block('GROUP_EMPTY',
          'Начало ' + item.id + ' ждёт завершения ' + prior.unit + ' с пустой обязательной группой', prior.unit)
        start.waits.add(prior)
      }
      if (ordersNext(item)) previous.set(item.parent, finish)
    }
    // Задачи этапа уже входят в его завершение. Остальные поставляются с планом.
    if (item.kind === 'stage') deliveries.get(item.id)?.waits.add(finish)
    if (item.kind === 'task' && item.required !== false && scopes?.get(item.id).has('plan'))
      deliveries.get('plan')?.waits.add(finish)
    for (const dep of item.dependsOn ?? []) {
      const { id, condition } = dependencyRule(policy, dep)
      const target = work.get(id)
      if (!target) continue
      if (condition === 'done') {
        if (!canFinish(id)) out.block('DEPENDENCY_INVALID',
          'Начало ' + item.id + ' ждёт завершения ' + id + ', но у зависимости нет всех обязательных результатов', id)
        start.waits.add(target.finish)
      }
      if (!['delivered', 'merged'].includes(condition)) continue
      for (const merge of target.merges) {
        start.waits.add(merge)
        // Запрос поставки самой задачи требует её выполнения, даже если
        // для поставки только родительского этапа она необязательна.
        if (target.item.kind !== 'group' && !needed.has(id)) merge.waits.add(target.finish)
        // Даже необязательная работа внутри поставки не может требовать
        // предварительного слияния этой же поставки.
        if (merges.has(merge)) merge.waits.add(finish)
      }
    }
  }
  const cycle = findCycle([...work.values()].map(row => row.start))
  if (!cycle) return
  const code = cycle.some(e => !e.unit) ? 'DELIVERY_CYCLE' : 'ORDER_CYCLE'
  out.block(code, 'Цикл ожидания — ' + cycle.map(e => e.label).join(' → '), cycle.find(e => e.unit).unit)
}

const blockedWait = (code,message,details={}) => ({status:'BLOCKED',reasons:[{code,message,...details}]})
const subjectId = ref => JSON.stringify([waitKey(ref.key),ref.revision,ref.kind,ref.id])

function cycleFailure(cycle) {
  // Убираем соседние начало и завершение из короткого пути. Полные адреса
  // вместе с условиями сохраняем для одинаковых ID в разных проектах.
  const trail = cycle.slice(0,-1)
  const first = trail.findIndex(node => node.local)
  if (first > 0) trail.push(...trail.splice(0,first))
  trail.push(trail[0])
  const events = trail.map(({ref,event}) => ({...ref,event}))
  const path = events.filter((row,i) => !i || subjectId(row) !== subjectId(events[i-1]))
    .map(row => row.key.id + '/' + row.id)
  if (path.length === 1) path.push(path[0])
  return blockedWait('WAIT_CYCLE','Цикл ожидания ' + events.map(row =>
    row.key.project + '/' + row.key.id + '/' + row.id + ' (' + row.event + ')').join(' → '),{path,events})
}

export function buildWaits(plan,links=[],executionRevision=plan.revision) {
  const workspace = workspaceWaits(plan,links)
  if (workspace.status !== 'READY') return workspace
  const {plans,blocks} = workspace.value
  const incoming = new Map()
  for (const {to,condition} of workspace.value.edges) {
    if (condition !== 'delivered' || to.kind === 'plan') continue
    const key = waitKey(to.key)
    if (!incoming.has(key)) incoming.set(key,new Set())
    incoming.get(key).add(to.id)
  }
  const partsFor = (snapshot,id) => deliveryParts(snapshot,id,incoming.get(waitKey(snapshot)))
  const nodes = new Map(), local = new Set(), edges = []
  function event(ref,name) {
    const id = subjectId(ref) + ':' + name
    if (!nodes.has(id)) nodes.set(id,{ref,event:name,waits:new Set()})
    return nodes.get(id)
  }
  for (const snapshot of plans.values()) {
    const dependencies = executionLinks(snapshot,waitSubject)
    if (dependencies.status !== 'READY') return dependencies
    for (const edge of dependencies.value) local.add(edge)
    const delivery = partsFor(snapshot)
    if (delivery.status !== 'READY') return delivery
    const root = waitSubject(snapshot)
    const index = new Map(snapshot.units.map(item => [item.id,item]))
    const required = withAncestors(snapshot,requiredWork(snapshot).required.map(item => item.id))
    for (const item of [undefined,...snapshot.units]) {
      const ref = waitSubject(snapshot,item)
      const start = event(ref,'start'), finish = event(ref,'done')
      finish.waits.add(start)
      event(ref,'accepted').waits.add(finish)
      if (!item) continue
      const parent = waitSubject(snapshot,index.get(item.parent))
      start.waits.add(event(parent,'start'))
      if (required.has(item.id)) event(parent,'done').waits.add(finish)
    }
    event(root,'closed').waits.add(event(root,'accepted'))
  }

  for (const link of [...local,...workspace.value.edges]) {
    const {from,to,condition} = link
    const supplier = plans.get(waitKey(to.key))
    const waitFor = to.kind === 'specification' ? 'closed' : condition
    const consumers = waitUnits(plans.get(waitKey(from.key)),from)
    const start = event(from,'start')
    if (local.has(link)) start.local = true
    if (to.kind === 'group' && !requiredWork(supplier,to.id).required.length)
      return blockedWait('GROUP_EMPTY','Нет обязательных результатов ' + to.id)
    for (const consumer of consumers) if (consumer !== from) event(consumer,'start').waits.add(start)
    const target = event(to,condition)
    if (to.kind === 'specification') target.waits.add(event(waitSubject(supplier),'closed'))
    if (to.kind === 'contract' || to.kind === 'requirement') {
      for (const unit of waitUnits(supplier,to)) target.waits.add(event(unit,'done'))
    }
    start.waits.add(target)
    const edge = {...link,waitFor}
    if (condition === 'delivered') {
      const result = partsFor(supplier,to.kind === 'plan' ? 'plan' : to.id)
      if (result.status !== 'READY') return result
      if (!result.value.length) return blockedWait('DELIVERY_DISABLED','Поставка отключена')
      edge.parts = result.value
      target.waits.add(event(to,'done'))
      const index = new Map(supplier.units.map(item => [item.id,item]))
      for (const part of edge.parts) {
        for (const id of [...part.units,...part.results]) {
          if (id !== 'plan') target.waits.add(event(waitSubject(supplier,index.get(id)),'done'))
        }
      }
      // Даже необязательный потребитель не может ждать собственную часть.
      for (const consumer of consumers) {
        if (waitKey(consumer.key) !== waitKey(to.key) || consumer.kind === 'plan') continue
        const own = partsFor(supplier,consumer.id)
        if (own.status !== 'READY') return own
        if (own.value.some(p => edge.parts.some(part => part.id === p.id)))
          target.waits.add(event(consumer,'done'))
      }
    }
    edges.push(edge)
  }
  const cycle = findCycle(nodes.values())
  if (cycle) return cycleFailure(cycle)
  if (executionRevision === plan.revision) return {status:'READY',value:{edges,blocks}}

  // Привязка и проверка циклов выполнены по исходным снимкам. После
  // перехода меняется только конец, принадлежащий текущему поколению
  // изменяемого плана. Номера редакций других планов остаются прежними.
  const endpoint = ref => plans.get(waitKey(ref.key)) === plan ? {...ref,revision:executionRevision} : ref
  const bind = edge => ({...edge,from:endpoint(edge.from),to:endpoint(edge.to)})
  return {status:'READY',value:{edges:edges.map(bind),blocks:blocks.map(bind)}}
}

// Проверяем внешние входы и выходы после свёртки, включая условия после
// применения настроек именно той редакции, в которой объявлена связь.
export function compareSplitWaits(before,after,mapping) {
  const inverse = new Map()
  for (const [id,parts] of Object.entries(mapping)) {
    if (!before.units.some(item => item.id === id) || !Array.isArray(parts) || !parts.length)
      return blockedWait('SPLIT_MAP','Неверное разбиение ' + id)
    for (const part of parts) {
      if (inverse.has(part) || !after.units.some(item => item.id === part))
        return blockedWait('SPLIT_MAP','Неоднозначная часть ' + part)
      inverse.set(part,id)
    }
  }
  function collapse(edges,project) {
    const result = new Set()
    for (const {from,to,condition} of edges) {
      const a = project(from.id), b = project(to.id)
      if (a !== b) result.add(JSON.stringify([a,b,condition]))
    }
    return result
  }
  const old = executionLinks(before,waitSubject), next = executionLinks(after,waitSubject)
  if (old.status !== 'READY') return old
  if (next.status !== 'READY') return next
  const a = collapse(old.value,id => id)
  const b = collapse(next.value,id => inverse.get(id) ?? id)
  for (const [expected,actual] of [[a,b],[b,a]]) for (const edge of expected) {
    if (!actual.has(edge)) return blockedWait('SPLIT_EDGE','Изменена зависимость ' + edge)
  }
  // Свёртка скрывает потерю входа у одной из параллельных частей.
  // Между двумя разбиениями каждый вход ждёт все конечные части.
  const inputs = new Set(inverse.keys()), outputs = new Set(inputs), actual = new Set()
  for (const {from,to,condition} of next.value) {
    if (inverse.has(from.id) && inverse.get(from.id) === inverse.get(to.id)) {
      inputs.delete(from.id)
      outputs.delete(to.id)
    }
    actual.add(JSON.stringify([from.id,to.id,condition]))
  }
  const ends = (id,set) => Object.hasOwn(mapping,id) ? mapping[id].filter(part => set.has(part)) : [id]
  for (const {from,to,condition} of old.value) {
    const consumers = ends(from.id,inputs), suppliers = ends(to.id,outputs)
    if (!consumers.length || !suppliers.length) return blockedWait('SPLIT_MAP','Нет начала или конца разбиения')
    for (const consumer of consumers) for (const supplier of suppliers) {
      if (!actual.has(JSON.stringify([consumer,supplier,condition])))
        return blockedWait('SPLIT_EDGE','Потеряна зависимость ' + consumer + ' → ' + supplier)
    }
  }
  return {status:'READY',value:[...a].map(row => JSON.parse(row))}
}
