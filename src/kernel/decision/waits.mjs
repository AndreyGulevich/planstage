import { requiredWork } from './common.mjs'
import { dependencyRule, ordersNext } from './execution.mjs'
import { withAncestors } from './obligations.mjs'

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
