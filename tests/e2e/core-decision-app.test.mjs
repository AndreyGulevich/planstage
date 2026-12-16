import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPlanStageCore, coreDecision, createExtensions } from '../../dist/index.js'

const create = { action: 'create', id: 'timer', title: 'Таймер', tasks: [{ id: 'T', title: 'Сигнал' }] }
const request = (action, fields = {}) => ({ id: 'timer', action, ...fields })
const ready = value => { assert.equal(value.status, 'READY', JSON.stringify(value.reasons)); return value }
function project(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'planstage-decision-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const api = createPlanStageCore({ root, ...options })
  const run = async (action, fields) => {
    const input = request(action, fields)
    const { digest, operationId } = ready(await api.preview(input))
    return ready(await api.apply({ ...input, operationId, digest }))
  }
  return { root, api, run }
}
const finish = { unit: 'T' }
const check = { id: 'C', type: 'unit', unit: 'T' }
const passed = { passed: true, observed: 'Сигнал прозвучал', selected: 1, executed: 1, skipped: 0, failed: 0 }

test('R04. Несовместимые типы одной проверки запрещают активацию', async t => {
  const { api } = project(t, { policy: { checks: { rules: [{ ...check, required: true }] } } })
  const view = await api.preview({ ...create, checks: [{ ...check, type: 'lint', required: false }] })
  assert.equal(view.status, 'BLOCKED')
  assert.equal(view.reasons[0].code, 'CHECK_CONFLICT')
})
for (const policy of ['strict', 'adaptive']) test('R04. Неизвестный охват не закрывает ' + policy, async t => {
  const { api, run } = project(t, { policy: { checks: { policy } },
    observe: () => policy === 'strict' ? {} : { analysis: { complete: false } } })
  await run('create', create)
  await run('finish', finish)
  for (const action of ['verify', 'accept', 'complete']) {
    const view = await api.preview(request(action))
    assert.equal(view.status, 'UNKNOWN', action)
    assert.ok(view.reasons.some(r => r.code === 'COVERAGE_UNKNOWN'))
  }
  assert.equal((await api.read(request('status'))).plan.status, 'active')
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
})

test('R05. Байты предка и транзитивного входа меняют ключ, флажок его сохраняет, focused не заменяет final', async t => {
  let calls = 0
  const { api, run, root } = project(t, {
    runners: { C: { version: '1', run() { calls++; return passed } } },
    analysis: { analyzers: ['dependencies'], paths: ['timer.js'], dependencies: { 'timer.js': ['api.js'], 'api.js': ['config.js'] } }
  })
  for (const file of ['timer.js', 'api.js', 'config.js']) writeFileSync(join(root, file), '60')
  await run('create', { ...create, tasks: [{ id: 'S', kind: 'stage', title: 'Логика', paths: ['timer.js'] },
    { ...create.tasks[0], parent: 'S' }], checks: [check] })
  await run('verify', { mode: 'plan' })
  assert.equal(calls, 0)
  await run('verify')
  await run('finish', finish)
  await run('verify')
  assert.equal(calls, 1)
  ready(await api.preview(request('complete')))
  writeFileSync(join(root, 'config.js'), '90')
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  const result = await run('verify', { mode: 'focused', focus: 'T' })
  assert.equal(result.outcome.mode, 'focused')
  await run('verify', { mode: 'focused', focus: 'T' })
  assert.equal(calls, 2)
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  await run('verify')
  writeFileSync(join(root, 'timer.js'), '90')
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  await run('verify')
  assert.equal(calls, 4)
  await run('complete')
})

test('R06. Необязательное правило не исполняет требование ревью', async t => {
  const { api, run } = project(t, { policy: { review: { rules: [{ required: false, source: 'user' }] },
    acceptance: { require: ['review'] } } })
  await run('create', create)
  await run('finish', finish)
  const result = await api.preview(request('complete'))
  assert.equal(result.status, 'BLOCKED')
  assert.ok(result.reasons.some(r => r.code === 'REVIEW_POLICY'))
})

test('R06. Одобрение архитектуры действует на создание, активацию и старт', async t => {
  const { api, run } = project(t, { policy: { review: { plan: { required: true, source: 'user', type: 'architecture' } } } })
  assert.notEqual((await api.preview(create)).status, 'READY')
  await run('propose', { ...create, action: 'propose' })
  await run('review', { type: 'requirements' })
  assert.notEqual((await api.preview(request('activate'))).status, 'READY')
  await run('review', { type: 'architecture', subject: { kind: 'plan', id: 'timer' } })
  await run('activate')
  await run('begin', finish)
})

test('R07. Флажок не снимает предел задачи и этапа', async t => {
  const sizes = { T: { added: 100, deleted: 0 }, S: { added: 100, deleted: 0 } }
  const { api, run, root } = project(t, { observe: () => ({ sizes }), policy: {
    execution: { size: { task: { mode: 'hard', limit: 1 }, stage: { mode: 'hard', limit: 3 } } } } })
  await run('create', { ...create, tasks: [{ id: 'S', kind: 'stage', title: 'Логика' }, { ...create.tasks[0], parent: 'S' }] })
  const path = join(root, 'docs/plans/timer.md')
  writeFileSync(path, readFileSync(path, 'utf8').replace('[ ] Сигнал', '[x] Сигнал'))
  const close = await api.preview(request('complete'))
  assert.equal(close.status, 'BLOCKED')
  assert.deepEqual(close.reasons.filter(r => r.code === 'SIZE_LIMIT').map(r => r.target).sort(), ['S', 'T'])
  sizes.S.added = sizes.T.added = 1
  sizes.T.ambiguous = true
  assert.equal((await api.preview(request('complete'))).status, 'UNKNOWN')
  sizes.T.ambiguous = false
  await run('complete')
})

test('R14. Настраиваемый владелец получает и передаёт те же права', async t => {
  const policy = { coordination: { mode: 'custom', assignment: 'single-owner', identity: 'local' } }
  const { api, run, root } = project(t, { policy, actor: { id: 'alice' } })
  await run('create', create)
  const next = request('next')
  assert.equal(ready(await api.read(next)).next.id, 'T')
  const bob = createPlanStageCore({ root, policy, actor: { id: 'bob' } })
  assert.notEqual((await bob.read(next)).status, 'READY')
  await run('transfer', { owner: 'bob', reason: 'Смена' })
  assert.equal(ready(await bob.read(next)).next.id, 'T')
  assert.notEqual((await api.read(next)).status, 'READY')
})

test('R06. Изменение одной задачи сохраняет независимое решение и отменяет связанное', async t => {
  const rules = ['T', 'B'].map(id => ({ type: 'architecture', source: 'user', subject: { kind: 'task', id } }))
  const { api, run } = project(t, { policy: { review: { mode: 'impact', rules } } })
  const tasks = [...create.tasks, { id: 'B', title: 'Вывод' }]
  await run('create', { ...create, tasks, checks: [{ ...check, unit: 'B', required: false }] })
  for (const { type, subject } of rules) await run('review', { type, subject })
  const revision = await run('revise', { reason: 'Корректировка', change: { units: [tasks[0], { ...tasks[1], title: 'Новый вывод' }] } })
  assert.deepEqual(revision.impact.subjects.sort(), ['B', 'C'])
  ready(await api.preview(request('begin', finish)))
  assert.notEqual((await api.preview(request('begin', { unit: 'B' }))).status, 'READY')
  const review = { type: 'architecture', subject: rules[1].subject }
  await run('review', { ...review, remarks: [{ id: 'R', required: true, text: 'Неясный текст' }] })
  assert.notEqual((await api.preview(request('begin', { unit: 'B' }))).status, 'READY')
  await run('review', { ...review, remarks: [{ id: 'R', required: true, resolved: true, response: 'Проверено' }] })
  await run('begin', { unit: 'B' })
})

test('R15. При разбиении старые ключи остаются в истории и не передают прогресс', async t => {
  const { api, run } = project(t)
  await run('create', create)
  await run('finish', finish)
  const units = ['A', 'B'].map(id => ({ id, title: id }))
  const transform = { kind: 'split', from: ['T'], to: ['A', 'B'], mapping: { T: ['A', 'B'] } }
  const input = { reason: 'Два сигнала', change: { units, transform } }
  const invalid = structuredClone(input)
  invalid.change.transform.mapping.T.pop()
  assert.equal((await api.preview(request('revise', invalid))).status, 'BLOCKED')
  await run('revise', input)
  const { plan, history } = ready(await api.read(request('status')))
  assert.deepEqual(history.at(-1).transform, transform)
  assert.equal(plan.units.find(u => u.id === 'T').retired, true)
  assert.ok(plan.units.filter(u => u.id !== 'T').every(u => u.progress === 'pending'))
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
  await run('revise', { reason: 'Один этап', change: { units: [{ id: 'S', title: 'Итог', kind: 'stage' }],
    transform: { kind: 'merge', from: ['A', 'B'], to: ['S'], mapping: { A: ['S'], B: ['S'] } } } })
  await run('finish', { unit: 'S' })
  await run('complete')
})

test('R15. Выбор поставки не заменяет доказательство, отзыв отменяет допуск', async t => {
  const policy = { delivery: { strategy: 'plan', provider: 'git', target: 'main' } }
  let preserved, revoked = false
  const { api, run } = project(t, { policy, observe: ({ plan }) => ({
    deliveries: ['one', 'two'].map(id => ({ id, units: ['plan'], source: 'git', project: plan.project,
      plan: plan.id, target: 'main', revision: coreDecision.decisionRevision(plan), input: id, output: 'build',
      policyDigest: coreDecision.decisionPolicyDigest(policy), author: 'alice', integrated: true, authorized: true,
      complete: true, revoked: id === 'two' && revoked, observedAt: '2026-03-10T12:00:00Z', preserved }))
  }) })
  await run('create', create)
  await run('finish', finish)
  const found = await api.read(request('candidates', finish))
  assert.equal(found.status, 'UNKNOWN')
  assert.equal(found.candidates.length, 2)
  const link = { source: 'git', externalId: 'two', target: 'main', unit: 'T' }
  assert.equal((await api.preview(request('link', { ...link, target: 'release' }))).status, 'BLOCKED')
  await run('link', link)
  assert.equal((await api.preview(request('complete'))).status, 'UNKNOWN')
  preserved = true
  const view = ready(await api.preview(request('complete')))
  assert.deepEqual(view.receipt.basis.deliveries.map(row => row.id), ['two'])
  revoked = true
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
})

test('R16. Основание приёмки отделено от нового поколения поставщика и текущей отмены', async t => {
  const from = { project: 'demo', plan: 'timer', kind: 'plan', id: 'timer' }
  const to = { project: 'api', plan: 'server', kind: 'contract', id: 'service' }
  let generation = 1
  const { api, run, root } = project(t, { project: 'demo',
    observe: ({ plan }) => ({ reversions: [{ id: 'undo', reference: 'rollback/1', status: 'READY', source: 'git',
      project: plan.project, plan: plan.id, generation: 1, revision: coreDecision.decisionRevision(plan),
      policyDigest: coreDecision.decisionPolicyDigest({}), complete: true, verified: true, authorized: true, revoked: false,
      input: 'v1', output: 'v2', observedAt: '2026-03-10T12:00:00Z' }] }),
    workspace: () => ({
    projects: [{ id: 'demo' }, { id: 'api' }], links: [{ type: 'consumes', from, to }],
    evidence: [{ ...to, source: 'ci', published: true, verified: true, generation, revision: 'v' + generation,
      proof: 'build/' + (generation + 4) }]
  }) })
  await run('create', create)
  await run('finish', finish)
  const { receipt } = await run('complete')
  assert.equal(receipt.basis.workspace[0].generation, 1)
  generation = 2
  const { axes, workspace } = ready(await api.read(request('status')))
  assert.equal(axes.execution.state, 'done')
  assert.equal(axes.acceptance.state, 'accepted')
  assert.equal(workspace.basis[0].generation, 2)
  await run('revert', { reason: 'Отменён', reference: 'rollback/1' })
  assert.equal(ready(await api.read(request('status'))).axes.delivery.state, 'reverted')
  await run('archive')
  await run('restore')
  await run('reopen', { reason: 'Повтор' })
  const history = ready(await api.read(request('receipt', { generation: 1 })))
  assert.equal(history.receipt.basis.workspace[0].proof, 'build/5')
  const path = join(root, '.planstage/receipts/timer/1.json')
  const data = JSON.parse(readFileSync(path, 'utf8'))
  data.receipt.basis.workspace[0].generation++
  data.checksum = coreDecision.decisionPolicyDigest(data.receipt)
  writeFileSync(path, JSON.stringify(data))
  assert.equal((await api.read(request('receipt', { generation: 1 }))).status, 'BLOCKED')
})

test('R06, R16. Служебные поля решений не попадают в статус и протокол, лишние голоса не учитываются', async t => {
  const policy = { review: { plan: { required: true, source: 'user' } }, acceptance: { mode: 'manual' } }
  const { api, run } = project(t, { policy, observe: ({ plan }) => {
    const row = { subject: 'plan', source: 'user', id: 'alice', authorized: true, decision: 'approved',
      policyDigest: coreDecision.decisionPolicyDigest(policy), revision: coreDecision.decisionRevision(plan),
      extra: 'private-value', remarks: [{ id: 'x', text: 'Уточнено', extra: 'private-value' }] }
    return { reviews: [row], acceptances: [{ ...row, id: 'bob' }, { ...row, id: 'eve' }] }
  } })
  await run('create', create)
  await run('finish', finish)
  const status = ready(await api.read(request('status')))
  assert.equal(JSON.stringify(status).includes('private-value'), false)
  const result = await run('complete')
  assert.equal(JSON.stringify(result).includes('private-value'), false)
  assert.deepEqual(result.receipt.basis.approvals.map(a => a.id), ['alice', 'bob'])
})

test('R07. Проверка зависимости перед приёмкой и при закрытии учитывает отмену результата', async t => {
  let delivered = true
  const { api, run } = project(t, { observe: () => ({ dependencies: { T: { delivered } } }) })
  await run('create', { ...create, tasks: [...create.tasks, { id: 'B', title: 'Вывод', dependsOn: [{ id: 'T', condition: 'delivered' }] }] })
  for (const unit of ['T', 'B']) await run('finish', { unit })
  delivered = false
  for (const action of ['accept', 'complete']) {
    const view = await api.preview(request(action))
    assert.equal(view.status, 'BLOCKED')
    assert.ok(view.reasons.some(r => r.code === 'DEPENDENCY_CONDITION'))
  }
  delivered = true
  await run('complete')
})

test('R05. Режимы не расширяют область проверки, срок и точная сборка проверяются отдельно', async t => {
  let build = '5'
  const runner = { version: '1', noFilesReason: 'Проверка артефакта', run: () => passed }
  const { api, run } = project(t, { runners: { C: runner, D: runner }, policy: { checks: { exactBuild: true } },
    observe: () => ({ build, analysis: { checks: ['D'], complete: true } }) })
  await run('create', { ...create, tasks: [{ id: 'S', kind: 'stage', title: 'Логика' },
    { ...create.tasks[0], parent: 'S' }, { id: 'B', title: 'Запуск' }],
  checks: [check, { ...check, id: 'D', unit: 'B', required: false }] })
  await run('finish', finish)
  await run('finish', { unit: 'B' })
  for (const [mode, focus, ids] of [['stage', 'S', ['C']], ['affected', undefined, ['C', 'D']], ['full', undefined, ['C', 'D']]]) {
    const result = await run('verify', { mode, focus })
    assert.deepEqual(result.outcome.results.map(r => r.id), ids)
    assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  }
  await run('verify')
  ready(await api.preview(request('complete')))
  build = '6'
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  await run('verify')
  runner.ttl = 0
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
})

test('R05. Отсутствующий вход для точной сборки запрещает зачёт', async t => {
  const { api, run } = project(t, { policy: { checks: { exactBuild: true } },
    runners: { C: { version: '1', noFilesReason: 'Проверка артефакта', run: () => passed } } })
  await run('create', { ...create, checks: [check] })
  assert.equal((await api.preview(request('verify'))).status, 'UNKNOWN')
})

test('R14. Перенос всего рабочего каталога не переносит локальные полномочия', async t => {
  const options = { policy: { coordination: { mode: 'custom', assignment: 'single-owner', identity: 'local' } },
    actor: { id: 'alice' } }
  const first = project(t, options)
  const copy = project(t, options)
  await first.run('create', create)
  cpSync(first.root, copy.root, { recursive: true })
  ready(await first.api.preview(request('begin', finish)))
  assert.notEqual((await copy.api.preview(request('begin', finish))).status, 'READY')
  assert.notEqual((await copy.api.preview(request('transfer', { owner: 'bob', reason: 'Переезд' }))).status, 'READY')
})

test('R16. Частичная приёмка учитывает только проверки своей области и сквозные условия', async t => {
  const runner = { version: '1', noFilesReason: 'Модель', run: () => passed }
  const { api, run } = project(t, { policy: { acceptance: { mode: 'manual' } }, runners: { C: runner } })
  await run('create', { ...create, tasks: [...create.tasks, { id: 'B', title: 'Предел' }],
    checks: [check, { id: 'D', type: 'unit', unit: 'B' }] })
  await run('finish', finish)
  await run('verify', { mode: 'focused', focus: 'T' })
  await run('accept', finish)
  assert.notEqual((await api.preview(request('accept', { unit: 'B' }))).status, 'READY')
  await run('finish', { unit: 'B' })
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
})

test('R16. Протокол с действующим исключением не меняется при его отзыве', async t => {
  const policy = { acceptance: { require: ['release'], exceptions: { release: ['defer'] } } }
  let revoked = false
  const { api, run } = project(t, { policy, observe: ({ plan }) => ({
    release: { status: 'BLOCKED' }, exceptions: [{ id: 'alice', kind: 'defer', subject: 'plan', condition: 'release',
      reason: 'Нет окна', responsible: 'bob', followUp: 'NEXT', decision: 'approved', revoked, authorized: true,
      revision: coreDecision.decisionRevision(plan), policyDigest: coreDecision.decisionPolicyDigest(policy) }]
  }) })
  await run('create', create)
  await run('finish', finish)
  const { receipt } = await run('complete')
  assert.equal(receipt.basis.exceptions[0].responsible, 'bob')
  revoked = true
  const status = ready(await api.read(request('status')))
  assert.equal(status.axes.acceptance.current, 'BLOCKED')
  assert.deepEqual(ready(await api.read(request('receipt'))).receipt, receipt)
})

test('Ревью. План не принимает голос задачи со служебным ID', async t => {
  const policy = { acceptance: { mode: 'manual' } }
  const { api, run } = project(t, { policy, observe: ({ plan }) => ({
    acceptances: [{ subject: 'plan', scope: { kind: 'task', id: 'plan' }, source: 'user', id: 'alice',
      authorized: true, decision: 'approved', policyDigest: coreDecision.decisionPolicyDigest(policy),
      revision: coreDecision.decisionRevision(plan) }]
  }) })
  await run('create', create)
  await run('finish', finish)
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
  await run('accept')
  await run('complete')
  assert.equal((await api.preview({ ...create, id: 'another', tasks: [{ id: 'plan', title: 'Задача' }] })).status, 'BLOCKED')
})

test('Ревью. Изменившийся раздел документа требует нового согласования', async t => {
  const subject = { kind: 'section', id: 'timeout' }
  const documents = timeout => ({ design: { text: 'Таймер', sections: { timeout } } })
  const { api, run } = project(t, { policy: { review: { mode: 'impact', rules: [{ subject, source: 'user' }] } } })
  await run('create', { ...create, documents: documents('30') })
  await run('review', { subject })
  ready(await api.preview(request('begin', finish)))
  const result = await run('revise', { reason: 'Настройка', change: { documents: documents('60') } })
  assert.ok(result.impact.subjects.includes('timeout'))
  assert.equal((await api.preview(request('begin', finish))).status, 'BLOCKED')
  await run('review', { subject })
  await run('begin', finish)
})

test('Ревью. Изменение кода во время проверки не блокирует следующий запуск', async t => {
  let calls = 0
  const { api, root, run } = project(t, { runners: { C: { version: '1', run() {
    if (!calls++) writeFileSync(join(root, 'timer.js'), '90')
    return passed
  } } } })
  writeFileSync(join(root, 'timer.js'), '60')
  await run('create', { ...create, checks: [{ ...check, files: ['timer.js'] }] })
  await run('finish', finish)
  const input = request('verify')
  const { operationId, digest } = ready(await api.preview(input))
  const result = await api.apply({ ...input, operationId, digest })
  assert.equal(result.status, 'UNKNOWN')
  assert.ok(result.reasons.some(r => r.code === 'INPUT_CHANGED'))
  assert.deepEqual((await api.read()).pending, [])
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  assert.deepEqual(await api.recover({ operationId }), JSON.parse(JSON.stringify(result)))
  await run('verify')
  assert.equal(calls, 2)
  await run('complete')
})

test('Смена входа необязательного CHECK оставляет отчёт без зачёта и не блокирует новый запуск', async t => {
  let calls = 0
  const { api, root, run } = project(t, { runners: { C: { version: '1', run() {
    if (!calls++) writeFileSync(join(root, 'timer.js'), '90')
    return passed
  } } } })
  writeFileSync(join(root, 'timer.js'), '60')
  await run('create', { ...create, checks: [{ ...check, required: false, files: ['timer.js'] }] })
  const result = await run('verify')
  assert.equal(result.outcome.results[0].code, 'INPUT_CHANGED')
  assert.deepEqual((await api.read()).pending, [])
  assert.deepEqual(await api.recover({ operationId: result.operationId }), JSON.parse(JSON.stringify(result)))
  assert.equal((await run('verify')).outcome.results[0].status, 'READY')
  assert.equal(calls, 2)
})

test('Ревью. Последняя проверка изменила уже проверенный файл первой', async t => {
  let calls = 0
  const runner = run => ({ version: '1', resources: ['локальный процесс'], run })
  const { root, api, run } = project(t, { runners: {
    C: runner(() => passed),
    D: runner(() => {
      if (!calls++) writeFileSync(join(root, 'timer.js'), '90')
      return passed
    })
  } })
  writeFileSync(join(root, 'timer.js'), '60')
  writeFileSync(join(root, 'other.js'), 'abc')
  await run('create', { ...create, checks: [{ ...check, files: ['timer.js'] }, { ...check, id: 'D', files: ['other.js'] }] })
  const input = request('verify')
  const { operationId, digest } = ready(await api.preview(input))
  const result = await api.apply({ ...input, operationId, digest })
  assert.equal(result.status, 'UNKNOWN')
  assert.ok(result.reasons.some(r => r.code === 'INPUT_CHANGED' && r.message === 'C'))
  assert.deepEqual((await api.read()).pending, [])
  await run('verify')
})

test('B04. Группа, требование и соседний этап', async t => {
  const { api, run } = project(t, { policy: { acceptance: { mode: 'manual' } } })
  const subject = { kind: 'group', id: 'G' }
  await run('create', { ...create, tasks: [{ ...subject, title: 'Время' },
    { id: 'A', title: 'Сигнал', parent: 'G' }, { id: 'B', title: 'Вывод', kind: 'stage' }] })
  await run('finish', { unit: 'A' })
  const group = await run('accept', { unit: 'G' })
  assert.equal(group.approval.scope.kind, 'group')
  assert.deepEqual(ready(await api.preview(request('accept', { subject }))).approval.scope, subject)
  for (const fields of [{ subject, unit: 'A' }, { subject: { kind: 'requirement', id: 'A' } },
    { subject: { kind: 'task', id: 'G' } }, { subject: { kind: 'group', id: 'X' } }])
    assert.equal((await api.preview(request('accept', fields))).status, 'BLOCKED')
  assert.equal((await api.preview(request('review', { subject }))).status, 'BLOCKED')
  assert.equal((await api.preview(request('accept'))).status, 'BLOCKED')
  await run('finish', { unit: 'B' })
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
  await run('accept')
  const { receipt } = await run('complete')
  await run('reopen', { reason: 'Корректировка' })
  await run('activate')
  for (const unit of ['A', 'B']) await run('finish', { unit })
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  const next = await run('accept', { subject })
  assert.equal(next.approval.supersedes, undefined)
  const { acceptances } = ready(await api.read(request('status')))
  assert.deepEqual(acceptances.map(r => [r.scope.kind, r.generation, r.superseded]),
    [['group', 1, false], ['plan', 1, false], ['group', 2, false]])
  assert.deepEqual(ready(await api.read(request('receipt', { generation: 1 }))).receipt, receipt)
  await run('accept')
  await run('complete')
})

test('B04. Группа учитывает общего предка один раз и требует хотя бы один результат', async t => {
  const { run, api } = project(t, { policy: { acceptance: { mode: 'manual' },
    execution: { size: { stage: { mode: 'warn', limit: 1 } } } },
    observe: () => ({ sizes: { S: { added: 5, deleted: 0 } } }) })
  const subject = { kind: 'group', id: 'G' }
  await run('create', { ...create, tasks: [{ ...subject, title: 'Время' },
    { kind: 'stage', id: 'S', parent: 'G', title: 'Сигнал' },
    ...['A', 'B'].map(id => ({ id, parent: 'S', title: id })),
    { kind: 'group', id: 'Z', title: 'Нет результатов', required: false }] })
  for (const unit of ['A', 'B']) await run('finish', { unit })
  const { plan, decision } = await run('accept', { subject })
  assert.deepEqual(decision.measurements.map(m => m.unit), ['S'])
  assert.deepEqual(decision.warnings.map(r => r.code), ['SIZE_LIMIT'])
  assert.deepEqual(coreDecision.resolveAcceptanceSubject(plan, { subject }).units, ['G', 'S', 'A', 'B'])
  assert.equal((await api.preview(request('accept', { unit: 'Z' }))).status, 'BLOCKED')
})

function deliverySnapshot(api, source, scenario, actorRole, policy) {
  const now = '2026-03-10T12:00:00Z'
  const server = 'demo.invalid', project = 'demo'
  const plan = { version: 5, project, id: 'P', generation: 1, title: 'Release', goal: 'Send',
    layout: 'file', schema: 'lightweight', workflow: 'guided', type: 'feature', status: 'active',
    units: ['A', 'B'].map(id => ({ id, kind: 'stage', title: id, criterion: id, progress: 'done' })),
    checks: [], requirements: [], documents: {} }
  const scope = { project, server, source }
  const identity = { ...scope, id: actorRole === 'delegate' ? 'bob' : 'alice', kind: 'human', authorized: true, revoked: false }
  const revision = api.decisionRevision(plan), generation = 1
  const owner = { ...scope, id: 'alice', revision, generation }
  const delegations = [{ from: 'alice', to: 'bob', generation, actions: ['complete'],
    expiresAt: '2026-03-11T00:00:00Z', revoked: scenario === 'delegate-revoked' }]
  const common = { ...scope, plan: plan.id, generation, revision, policyDigest: api.decisionPolicyDigest(policy),
    authorized: true, revoked: false, target: 'main', extra: 'private-value' }
  const job = { name: 'test', revision: 'dest', passed: true, target: 'main' }
  const first = { ...common, id: 'm1', units: ['A', 'B'], input: 'src', output: 'dest', author: 'alice',
    integrated: true, preserved: true, complete: true, authorVerified: true, observedAt: now, method: 'merge',
    jobs: [job], jobsComplete: true }
  const deliveries = { records: [first], complete: true, head: 'dest' }
  const review = { ...common, id: 'carol', type: 'code', decision: 'approved', subject: { kind: 'change', id: 'm1' },
    input: 'src', output: 'dest', independent: true, merged: true, mergeVerified: true, inBase: true }
  const reviews = { records: [review], complete: true, authors: ['alice'], authorsComplete: true }
  switch (scenario) {
    case 'stage': first.units = ['A']; deliveries.records.push({ ...first, id: 'm2', units: ['B'] }); break
    case 'incremental':
      Object.assign(first, { part: 'one', position: 1 })
      deliveries.records.push({ ...first, id: 'm2', part: 'two', position: 2 })
      break
    case 'manual': first.source = 'manual'; break
    case 'direct': first.method = 'direct'; break
    case 'epic': first.epic = 'integration'; first.epicIntegrated = true; break
    case 'squash': case 'rebase': first.method = scenario; first.contentVerified = true; break
    case 'foreign-merge': first.project = 'other'; break
    case 'revoked': first.revoked = true; break
    case 'new-revision': plan.goal = 'Updated'; owner.revision = api.decisionRevision(plan); break
    case 'partial': deliveries.complete = false; break
    case 'partial-jobs': first.jobsComplete = false; break
    case 'source-ci': job.revision = 'src'; break
    case 'cancelled': job.cancelled = true; break
    case 'retry': first.jobs.unshift({ ...job, cancelled: true, superseded: true }); break
    case 'review-revoked': review.revoked = true; break
    case 'review-stale': first.input = 'new'; break
    case 'offline': return { plan, now, identity, owner, delegations, deliveries: null, reviews, manualShaEdits: 0 }
  }
  return { plan, now, identity, owner, delegations, deliveries, reviews, manualShaEdits: 0 }
}

for (const source of ['gitlab', 'github']) test(source + '. Точная цель, отзыв и полнота наблюдений', async t => {
  const server = 'demo.invalid', project = 'demo'
  const policy = { delivery: { strategy: 'plan', provider: source, server, target: 'main', exactHead: true, jobs: ['test'] },
    coordination: { mode: 'single-owner', identity: source, server },
    review: { rules: [{ type: 'code', subject: { kind: 'change', id: 'm1' }, source, independent: true, requireMerge: true }] } }
  const evaluate = async (scenario, patch = () => {}, refresh = () => {}) => {
    const snapshot = deliverySnapshot(coreDecision, source, scenario, 'owner', policy)
    patch(snapshot, snapshot.deliveries?.records[0], snapshot.reviews.records[0])
    const { plan, now, owner } = snapshot
    const client = { server, project, identity: () => snapshot.identity, reviews: () => snapshot.reviews,
      deliveries() { if (scenario === 'offline') throw Error('private-value'); return snapshot.deliveries } }
    const result = await coreDecision.registerDecisionClients({ [source]: client }).observe({ plan, policy, now })
    assert.ok(!JSON.stringify(result).includes('private-value'))
    refresh(result.facts)
    const decision = coreDecision.decide({ plan, now, policy, action: 'complete', actor: result.actor, facts: { owner, links: snapshot.links, ...result.facts } })
    return result.status === 'BLOCKED' ? result : decision
  }
  for (const [expected, scenarios] of Object.entries({
    READY: ['plan', 'retry'], UNKNOWN: ['offline', 'partial', 'partial-jobs'],
    BLOCKED: ['new-revision', 'foreign-merge', 'source-ci', 'cancelled', 'revoked', 'review-revoked', 'review-stale']
  })) for (const scenario of scenarios) {
    const result = await evaluate(scenario)
    assert.equal(result.status, expected, scenario + JSON.stringify(result.reasons))
  }
  const stale = await evaluate('plan', undefined, facts => { facts.deliveries[0].input = 'new' })
  assert.equal(stale.status, 'BLOCKED')
  const partial = await evaluate('cancelled', (s, r) => { r.jobsComplete = false })
  assert.equal(partial.status, 'BLOCKED')
  assert.deepEqual(partial.reasons.map(r => r.code).sort(), ['JOB_REQUIRED', 'JOB_UNKNOWN'])
  await t.test('Выбранная поставка может находиться на следующей странице', async () => {
    const other = (s, r) => { r.id = 'm2'; s.links = { plan: 'm1' } }
    const incomplete = await evaluate('partial', other)
    assert.equal(incomplete.status, 'UNKNOWN', JSON.stringify(incomplete.reasons))
    assert.ok(incomplete.reasons.every(r => r.status === 'UNKNOWN'))
    assert.ok(incomplete.reasons.some(r => r.code === 'DELIVERY_INCOMPLETE'))
    const complete = await evaluate('plan', other)
    assert.equal(complete.status, 'BLOCKED')
    assert.ok(complete.reasons.some(r => r.code === 'DELIVERY_MISSING'))
    assert.equal((await evaluate('review-revoked', (s, r) => {
      other(s, r)
      s.deliveries.complete = false
    })).status, 'BLOCKED')
  })
  await t.test('Повреждённая запись не скрывает известный отказ задания', async () => {
    for (const invalid of [null, {}, { name: 'test' }]) {
      const result = await evaluate('plan', (s, r) => { r.jobs = [{ ...r.jobs[0], passed: false }, invalid] })
      assert.equal(result.status, 'BLOCKED', JSON.stringify(result.reasons))
      assert.deepEqual(result.reasons.map(r => r.code).sort(), ['JOB_REQUIRED', 'JOB_UNKNOWN'])
      const incomplete = await evaluate('plan', (s, r) => { r.jobs.unshift(invalid) })
      assert.equal(incomplete.status, 'UNKNOWN')
    }
  })
  // Второй кандидат новее, но голос выдан только для m1.
  for (const [chosen, expected] of [['m1', 'READY'], ['m2', 'BLOCKED'], [undefined, 'UNKNOWN']]) {
    const decision = await evaluate('plan', (s, r) => {
      s.deliveries.records.unshift({ ...r, id: 'm2', input: 'other' })
      r.observedAt = '2026-03-10T11:00:00Z'
      if (chosen) s.links = { plan: chosen }
    })
    assert.equal(decision.status, expected, JSON.stringify(decision.reasons))
  }
  for (const patch of [
    s => { s.identity.source = 'external' }, s => { s.identity.server = 'other' },
    s => { s.deliveries.head = 'other' }, (s, r) => { r.generation++ },
    (s, r) => { r.jobs[0].target = 'branch' }, (s, r) => { r.jobs[0].project = 'other' },
    (s, r) => { r.jobs[0].revoked = true }, (s, r, v) => { v.id = 'alice' },
    (s, r, v) => { v.server = 'other' }, (s, r, v) => { v.target = 'release' },
    (s, r, v) => { v.scope = v.subject; v.subject = 'm1'; v.input = 'other' },
    (s, r, v) => { v.subject.id = 'm2' }, (s, r, v) => { v.generation++ }
  ]) assert.equal((await evaluate('plan', patch)).status, 'BLOCKED', String(patch))
  for (const patch of [
    s => { s.reviews.complete = false }, s => { s.reviews.authorsComplete = false },
    (s, r) => { delete r.jobsComplete }, (s, r) => { delete r.jobs[0].passed },
    (s, r) => { r.jobs = [null] }, (s, r) => { delete r.jobs }
  ]) assert.equal((await evaluate('plan', patch)).status, 'UNKNOWN', String(patch))
})

test('Поставка. Один архив и одинаковые случаи GitLab и GitHub через функцию и CLI стенда', async t => {
  const { runDeliveryTrial, deliveryScenarios } = await import('../qualification/delivery.mjs')
  const { trialExitCode } = await import('../qualification/run.mjs')
  const root = mkdtempSync(join(tmpdir(), 'planstage-delivery-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', root]))
  const archive = join(root, pack.filename)
  execFileSync('tar', ['-xzf', archive, '-C', root])
  symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'junction')
  const candidate = join(root, 'package')
  const packageDigest = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const module = join(root, 'trial.mjs')
  const run = (code, trial) => {
    writeFileSync(module, `import {coreDecision} from '${pathToFileURL(join(candidate, 'dist/index.js'))}'
      ${deliverySnapshot}
      export function createTrial(name) {
        if (name !== 'delivery') throw Error('private-value')
        const trial = ${JSON.stringify(trial)}
        trial.client.read = ({scenario, actorRole, policy}) => deliverySnapshot(coreDecision, trial.source, scenario, actorRole, policy)
        return trial
      }`)
    const result = spawnSync(process.execPath, ['tests/qualification/run.mjs', 'delivery', module], { encoding: 'utf8' })
    assert.equal(result.status, code, result.stdout + result.stderr)
    for (const value of [module, 'private-value', 'demo.invalid', 'alice']) assert.ok(!result.stdout.includes(value))
    return JSON.parse(result.stdout).cases
  }
  let previous
  for (const source of ['gitlab', 'github']) {
    const read = ({ scenario, actorRole, policy }) => deliverySnapshot(coreDecision, source, scenario, actorRole, policy)
    const trial = { source, candidate, packageDigest, environment: 'simulation', project: 'demo', scenarios: deliveryScenarios,
      actors: { owner: 'alice', delegate: 'bob', reviewer: 'carol' }, policy: { server: 'demo.invalid', target: 'main',
        jobs: ['test'], change: 'm1', groups: [['A', 'B']], parts: ['one', 'two'], epic: 'integration' },
      client: { project: 'demo', server: 'demo.invalid', read } }
    const rows = await runDeliveryTrial(trial)
    assert.equal(rows.length, 23)
    const falseAllows = rows.filter(r => r.expected !== 'READY' && r.actual === 'READY').length
    const falseDenials = rows.filter(r => r.expected === 'READY' && r.actual !== 'READY').length
    assert.equal(falseAllows + falseDenials, 0, JSON.stringify(rows.filter(r => r.expected !== r.actual)))
    assert.equal(trialExitCode(rows), 0, JSON.stringify(rows.filter(r => r.limitations.length || r.expected !== r.actual)))
    assert.deepEqual(run(0, trial), rows)
    const summary = rows.map(r => [r.scenario, r.actorRole, r.actual, r.reasons])
    if (previous) assert.deepEqual(previous, summary)
    previous = summary
    const missing = run(2, { ...trial, scenarios: ['plan'] })
    assert.equal(missing.filter(r => r.limitations.includes('SCENARIO_MISSING')).length, rows.length - 1)
    run(1, { ...trial, actors: { ...trial.actors, owner: 'other' } })
    const unknown = await runDeliveryTrial({ ...trial, client: { ...trial.client, read: () => { throw Error('private-value') } } })
    assert.equal(trialExitCode(unknown), 2)
    assert.ok(unknown.every(r => r.actual === 'UNKNOWN' && r.limitations.length))
    assert.ok(!JSON.stringify(unknown).includes('private-value'))
  }
})

for (const source of ['github', 'gitlab']) test(source + '. Стабильная ссылка переживает повтор CI без редактирования SHA', async t => {
  const server = 'demo.invalid'
  const policy = { delivery: { strategy: 'plan', provider: source, server, target: 'main', exactHead: true, jobs: ['test'] } }
  let head = 'a'.repeat(40), verified = head
  const client = coreDecision.registerDecisionClients({ [source]: { server, project: 'demo',
    deliveries({ project, plan, generation, revision, policyDigest, target }) {
      const row = { source, server, project, plan, revision, policyDigest, target, units: ['plan'], generation,
        input: 'topic', output: head, observedAt: '2026-03-10T12:00:00Z', complete: true, author: 'alice',
        authorVerified: true, authorized: true, revoked: false, integrated: true, preserved: true, jobsComplete: true,
        jobs: [{ name: 'test', revision: verified, passed: true }] }
      return { head, complete: true, records: [{ ...row, id: 'm1' }, { ...row, id: 'm2' },
        { ...row, id: 'm3', generation: generation + 1 }] }
    } } })
  const { root, api, run } = project(t, { project: 'demo', policy, observe: client.observe })
  await run('create', create)
  await run('finish', finish)
  const file = join(root, 'docs/plans/timer.md')
  const { candidates } = await api.read(request('candidates'))
  assert.deepEqual(candidates.map(c => c.externalId), ['m1', 'm2'])
  const { link } = await run('link', { source, target: 'main', externalId: 'm2' })
  assert.equal(link.project, 'demo')
  assert.equal(link.server, server)
  assert.ok(!JSON.stringify(link).includes(head))
  const before = readFileSync(file, 'utf8')
  assert.match(before, /externalId: m2/)
  assert.ok(!before.includes(head))
  ready(await api.preview(request('complete')))
  head = 'b'.repeat(40)
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
  verified = head
  const { receipt } = ready(await api.preview(request('complete')))
  assert.deepEqual(receipt.basis.deliveries.map(r => [r.id, r.output]), [['m2', head]])
  assert.equal(readFileSync(file, 'utf8'), before)
})

async function groupProject(t) {
  const subject = { kind: 'group', id: 'G' }
  const to = { project: 'sdk', plan: 'deliver', kind: 'contract', id: 'api' }
  const fact = { ...to, generation: 1, revision: 'v1', verified: true, published: true, source: 'ci', proof: 'job1' }
  const link = { type: 'depends-on', condition: 'published', current: true, to,
    from: { project: 'demo', plan: 'timer', kind: 'task', id: 'A' } }
  const snapshot = { projects: [{ id: 'demo' }, { id: 'sdk' }], evidence: [fact], links: [link] }
  const { api, root, run } = project(t, { project: 'demo', workspace: () => snapshot, observe: () => ({}),
    policy: { acceptance: { mode: 'manual' } } })
  execFileSync('git', ['init', '-q'], { cwd: root })
  await run('create', { ...create, tasks: [{ ...subject, title: 'Время' },
    { id: 'A', title: 'Сигнал', parent: 'G' }, { id: 'B', title: 'Вывод' }] })
  await run('finish', { unit: 'A' })
  return { api, root, run, snapshot, fact, link, subject }
}

test('C01. Отзыв у A блокирует A, группу G и весь план, сохраняя допуск B', async t => {
  const { api, fact, subject } = await groupProject(t)
  fact.revoked = true
  const group = await api.preview(request('accept', { subject }))
  assert.equal(group.status, 'BLOCKED')
  for (const result of [group, await api.preview(request('accept', { unit: 'G' })),
    await api.preview(request('accept', { unit: 'A' })), await api.preview(request('accept')),
    await api.read(request('evaluate', { operation: 'accept', params: { subject } }))]) {
    assert.equal(result.status, 'BLOCKED')
    assert.ok(result.reasons.some(r => r.code === 'DEPENDENCY_REVOKED'))
  }
  ready(await api.preview(request('begin', { unit: 'B' })))
})

for (const state of ['revoked', 'unavailable', 'mixed', 'changed']) {
  test('C01. Изменение публикации после просмотра приёмки G не записывает голос — ' + state, async t => {
    const { api, snapshot, fact, link, subject, root } = await groupProject(t)
    const input = request('accept', { subject })
    const path = join(root, 'docs/plans/timer.md')
    const before = readFileSync(path)
    const { operationId, digest } = ready(await api.preview(input))
    if (state === 'changed') Object.assign(fact, { revision: 'v2', proof: 'job2' })
    if (state === 'revoked' || state === 'mixed') fact.revoked = true
    if (state === 'unavailable') snapshot.projects[1].access = false
    if (state === 'mixed') snapshot.links.push({ ...link, to: { ...link.to, id: 'missing' } })
    const apply = await api.apply({ ...input, operationId, digest })
    assert.notEqual(apply.status, 'READY')
    assert.equal(apply.status, state === 'unavailable' ? 'UNKNOWN' : 'BLOCKED')
    if (state === 'mixed') assert.deepEqual(apply.reasons.map(r => r.code).sort(),
      ['DEPENDENCY_REVOKED', 'DEPENDENCY_UNKNOWN'])
    const votes = ready(await api.read(request('status'))).acceptances
    assert.equal(votes.length, 0)
    assert.deepEqual(readFileSync(path), before)
  })
}

test('C01. Статус и вложенные решения берут публикации из одного снимка', async t => {
  const { root, snapshot, fact } = await groupProject(t)
  let calls = 0
  const api = createPlanStageCore({ root, project: 'demo', observe: () => ({}), workspace: () => {
    calls++
    if (calls > 1) fact.revoked = true
    return snapshot
  }, policy: { acceptance: { mode: 'manual' } } })
  const status = ready(await api.read(request('status')))
  assert.equal(calls, 1)
  assert.equal(status.workspace.status, 'READY')
  assert.equal(status.eligible.find(row => row.id === 'B').status, 'READY')
  assert.ok(!status.completion.reasons.some(r => r.code === 'DEPENDENCY_REVOKED'))
})

test('C01. После отзыва контракта текущее решение по целому пересчитывается, голос остаётся в истории', async t => {
  const { api, fact, run } = await groupProject(t)
  await run('finish', { unit: 'B' })
  await run('accept')
  assert.equal(ready(await api.read(request('status'))).axes.acceptance.current, 'READY')
  fact.revoked = true
  const status = ready(await api.read(request('status')))
  assert.equal(status.axes.acceptance.current, 'BLOCKED')
  assert.equal(status.acceptances.length, 1)
  assert.equal(status.completion.status, 'BLOCKED')
})

async function resultVote(t, action) {
  const vote = action === 'accept' ? {} : { type: 'code' }
  const policy = action === 'accept' ? { acceptance: { mode: 'manual' } } :
    { review: { rules: [{ ...vote, source: 'user' }] } }
  let calls = 0
  const { root, run, api } = project(t, { policy, runners: {
    C: { version: '1', fresh: true, run() { calls++; return passed } }
  } })
  const file = join(root, 'app.js')
  writeFileSync(file, 'v1')
  await run('create', { ...create, checks: [{ id: 'C', type: 'unit', files: ['app.js'] }] })
  await run('finish', finish)
  await run('verify')
  const original = await run(action, vote)
  await run('verify')
  const close = request('complete')
  ready(await api.preview(close))
  writeFileSync(file, 'v2')
  assert.notEqual((await api.preview(close)).status, 'READY')
  await run('verify')
  assert.equal(calls, 3)
  const complete = await api.preview(close)
  if (complete.status === 'READY') await api.apply({ ...close, digest: complete.digest, operationId: complete.operationId })
  assert.notEqual(complete.status, 'READY')
  assert.equal((await api.read(request('status'))).plan.status, 'active')
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
  const updated = await run(action, vote)
  assert.match(updated.approval.result, /^[a-f0-9]{64}$/)
  assert.notEqual(updated.approval.result, original.approval.result)
  const { receipt } = await run('complete')
  assert.equal(receipt.basis.approvals[0].result, updated.approval.result)
}

test('C03. Зелёный повтор после правки требует новой ручной приёмки', t => resultVote(t, 'accept'))
test('C03. Зелёный повтор после правки требует нового ревью кода', t => resultVote(t, 'review'))

for (const type of ['code', 'compliance', 'acceptance']) test('C03. Внешний голос связан с результатом — ' + type, async t => {
  let vote
  const policy = { review: { rules: [{ type, sources: ['user', 'external'] }] } }
  const { root, run, api } = project(t, { policy, observe: () => ({ reviews: vote ? [vote] : [] }) })
  const file = join(root, 'app.js')
  writeFileSync(file, 'v1')
  await run('create', { ...create, tasks: [{ ...create.tasks[0], paths: ['app.js'] }] })
  await run('finish', finish)
  const proposal = () => api.preview(request('review', { type }))
  const { approval } = ready(await proposal())
  vote = { ...approval, source: 'external', id: 'alice', result: undefined }
  const close = request('complete')
  assert.notEqual((await api.preview(close)).status, 'READY')
  vote.result = approval.result
  ready(await api.preview(close))
  writeFileSync(file, 'v2')
  assert.notEqual((await api.preview(close)).status, 'READY')
  vote.result = ready(await proposal()).approval.result
  const { receipt } = await run('complete')
  assert.equal(receipt.basis.approvals[0].result, vote.result)
})

for (const [mode, graph, selection, stale] of [
  ['full', {}, undefined, true], ['impact', {}, undefined, false],
  ['impact', { before: { edges: [['B', 'X'], ['X', 'T']] } }, undefined, true],
  ['impact', { after: { edges: [['B', 'T']] } }, undefined, true],
  ['impact', { after: { complete: false } }, undefined, true],
  ['manual', {}, { authorized: true, reason: 'Локальная правка', subjects: ['B'] }, false],
  ['manual', {}, { authorized: true, reason: 'Общая правка', subjects: ['T'] }, true],
  ['manual', {}, undefined, true]
]) test('C03. Пересмотр T после правки B — ' + JSON.stringify({mode, graph, selection}), async t => {
  const vote = { type: 'code', unit: 'T' }
  const policy = { review: { mode, rules: [{ subject: 'T', type: 'code', source: 'user' }] } }
  const { root, run, api } = project(t, { policy, observe: () => ({ reviewGraph: graph, reviewSelection: selection }) })
  const tasks = ['T', 'B'].map(id => ({ id, title: id, paths: [id + '.js'] }))
  for (const task of tasks) writeFileSync(join(root, task.paths[0]), 'v1')
  await run('create', { ...create, tasks })
  for (const { id } of tasks) await run('finish', { unit: id })
  await run('review', vote)
  const close = request('complete')
  ready(await api.preview(close))
  writeFileSync(join(root, 'B.js'), 'v2')
  assert.equal((await api.preview(close)).status === 'READY', !stale)
  writeFileSync(join(root, 'T.js'), 'v2')
  assert.notEqual((await api.preview(close)).status, 'READY')
  await run('review', vote)
  await run('complete')
})

test('C03. Изменение файла во время опроса после просмотра не записывает приёмку', async t => {
  let mutate = false
  const { root, api, run } = project(t, { project: 'demo', policy: { acceptance: { mode: 'manual' } },
    workspace: () => {
      if (mutate) writeFileSync(join(root, 'app.js'), 'v2')
      return { projects: [{ id: 'demo' }], links: [] }
    } })
  writeFileSync(join(root, 'app.js'), 'v1')
  await run('create', { ...create, tasks: [{ ...create.tasks[0], paths: ['app.js'] }] })
  await run('finish', finish)
  const input = request('accept')
  const { digest, operationId } = ready(await api.preview(input))
  mutate = true
  const result = await api.apply({ ...input, digest, operationId })
  mutate = false
  assert.deepEqual(ready(await api.read(request('status'))).acceptances, [])
  assert.notEqual(result.status, 'READY')
  await run('accept')
  await run('complete')
})

for (const [label, minimum, edges, stale] of [
  ['B → X из прежнего графа, X → T из плана', [], [['B', 'X']], true],
  ['полный обязательный пересмотр', ['plan'], [], true],
  ['независимая B', [], [], false]
]) test('C03. Повтор проверки B при ревью T — ' + label, async t => {
  const vote = { type: 'code', unit: 'T' }
  const policy = { review: { mode: 'impact', minimum, rules: [{ subject: 'T', type: 'code', source: 'user' }] } }
  const { root, run, api } = project(t, { policy, observe: () => ({ reviewGraph: { before: { edges } } }),
    runners: { C: { version: '1', run: () => passed } } })
  const tasks = [{ id: 'B', title: 'B' }, { id: 'X', title: 'X' },
    { id: 'T', title: 'T', dependsOn: ['X'], paths: ['T.js'] }]
  writeFileSync(join(root, 'T.js'), 'v1')
  writeFileSync(join(root, 'B.js'), 'v1')
  await run('create', { ...create, tasks, checks: [{ ...check, unit: 'B', files: ['B.js'] }] })
  for (const { id } of tasks) await run('finish', { unit: id })
  await run('verify')
  await run('review', vote)
  const close = request('complete')
  ready(await api.preview(close))
  writeFileSync(join(root, 'B.js'), 'v2')
  await run('verify')
  if (stale) {
    const view = await api.preview(close)
    if (view.status === 'READY') await api.apply({ ...close, digest: view.digest, operationId: view.operationId })
    assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
    assert.ok(view.reasons.some(r => r.code === 'RESULT_CHANGED'))
    await run('review', vote)
  }
  await run('complete')
})

test('C04. Оси, допуск и протокол используют один выпуск и развёртывание на выбранной среде', async t => {
  const policy = { acceptance: { require: ['release', 'deployment'] } }
  const observedAt = new Date(Date.now() - 1000).toISOString()
  let release, deployment
  const { api, root, run } = project(t, { policy, observe: () => ({ release, deployment }) })
  await run('create', create)
  await run('finish', finish)
  const { plan } = ready(await api.read(request('status')))
  const proof = { project: plan.project, plan: plan.id, generation: plan.generation, observedAt,
    revision: coreDecision.decisionRevision(plan), policyDigest: coreDecision.decisionPolicyDigest(policy),
    input: 'build', output: 'package', complete: true, authorized: true, revoked: false, status: 'READY' }
  const axes = async (released, deployed) => {
    const { axes } = ready(await api.read(request('status')))
    assert.deepEqual([axes.released.state, axes.deployed.state], [released, deployed])
    if (!released || !deployed) assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  }
  release = deployment = { status: 'READY' }
  await axes(false, false)
  release = { ...proof, id: 'R', source: 'ci', version: '1.2.0' }
  await axes(true, false)
  deployment = { ...proof, id: 'D', source: 'external', version: '1.3.0', environment: 'staging' }
  await axes(true, false)
  const savedRelease = release
  release = undefined
  await axes(false, true)
  release = savedRelease
  deployment.version = release.version
  for (const patch of [{ revoked: true }, { checksum: 'a'.repeat(64) }, { generation: 9 }]) {
    const saved = deployment
    deployment = { ...saved, ...patch }
    await axes(true, false)
    deployment = saved
  }
  await axes(true, true)
  for (const field of ['version', 'environment']) {
    const input = request('complete')
    const { operationId, digest } = ready(await api.preview(input))
    const previous = deployment[field]
    deployment[field] = 'changed'
    if (field === 'version') release.version = deployment.version
    assert.notEqual((await api.apply({ ...input, operationId, digest })).status, 'READY')
    assert.throws(() => readFileSync(join(root, '.planstage/receipts/timer/1.json')), { code: 'ENOENT' })
    assert.equal(ready(await api.read(request('status'))).plan.status, 'active')
    deployment[field] = previous
    if (field === 'version') release.version = previous
  }
  const { receipt } = await run('complete')
  const saved = receipt.basis.conditions.find(r => r.condition === 'deployment')
  const published = receipt.basis.conditions.find(r => r.condition === 'release')
  assert.equal(saved.environment, 'staging')
  assert.equal(saved.source, 'external')
  assert.equal(published.source, 'ci')
  assert.equal(published.version, '1.2.0')
  assert.equal(saved.version, published.version)
})

async function ownerProject(t, sync = false) {
  const identity = { source: 'github', server: 'demo.example', project: 'demo' }
  const actor = { ...identity, id: 'alice', authorized: true, kind: 'human' }
  const client = { actor, calls: 0, lookups: 0, writes: 0, proof: undefined, outcome: undefined }
  const options = { project: identity.project, actor,
    ...(sync === 'external' ? { sources: { main: { type: 'external', write: true } }, requirementClients: { main: {
      read: () => ({ current: delta.base, version: 1 }),
      apply: () => { client.writes++; throw Error('lost') },
      lookup: () => { client.resuming = true; return { status: 'absent' } }
    } } } : sync && { sources: { main: { type: 'native', path: 'rules.yaml' } } }),
    policy: { ...(sync && { requirements: { manual: true } }), coordination: { mode: 'single-owner', identity: identity.source, server: identity.server,
      humanOnly: true, delegation: 'none' } },
    observe() {
      client.observe?.()
      if (client.calls) client.afterConfirmation?.()
      return { owner: client.owner, ownerConfirmation: client.proof,
        operationId: client.proof?.operationId, preview: client.proof?.preview }
    },
    async confirmOwner(challenge) {
      client.calls++
      assert.deepEqual(challenge, client.challenge)
      if (client.denied && client.disconnect) throw Error('lost')
      if (client.denied) return { version: 1, status: 'BLOCKED', reasons: [] }
      client.outcome = { version: 1, status: 'READY', reasons: [], ...client.proof, used: true }
      client.proof = { ...client.proof, used: true }
      client.duringConfirmation?.()
      if (client.disconnect) throw Error('lost')
      return client.outcome
    },
    async resolveOutcome(id, phase) {
      client.lookups++
      assert.equal(id, client.challenge.operationId)
      assert.equal(phase, 'owner')
      return client.lookup
    } }
  const { root, api, run } = project(t, options)
  const rule = text => ({ id: 'R', area: 'session', text, scenarios: [{ id: 'open', when: 'Open', then: 'Wait' }] })
  const delta = { id: 'D', source: 'main', area: 'session', rule: 'R', operation: 'MODIFIED', base: rule('Old'),
    proposed: rule('New'), units: ['T'], checks: ['C'], reason: 'Delay', sync: 'manual' }
  if (sync) writeFileSync(join(root, 'rules.yaml'), JSON.stringify({ rules: [delta.base] }))
  const { plan } = await run('create', { ...create, tasks: [...create.tasks, { id: 'B', title: 'Второй сигнал' }],
    ...(sync && { requirements: [delta], checks: [{ id: 'C', type: 'manual', required: false }] }) })
  client.owner = { ...identity, id: actor.id, revision: coreDecision.decisionRevision(plan), generation: 1 }
  delete actor.kind
  const path = join(root, sync ? 'rules.yaml' : 'docs/plans/timer.md')
  const bytes = () => readFileSync(path, 'utf8')
  const approve = challenge => {
    client.challenge = challenge
    client.proof = { ...challenge, id: actor.id, authorized: true, used: false, revoked: false,
      expiresAt: new Date(Date.now() + 60000).toISOString() }
  }
  return { api, client, approve, root, sources: options.sources, bytes, restart: () => createPlanStageCore({ ...options, root }) }
}

test('C05. Подтверждена другая операция, прежний ответ не разрешает begin и finish', async t => {
  const { api, client, approve, bytes } = await ownerProject(t)
  const before = bytes()
  approve({ operationId: 'old', preview: 'a'.repeat(64) })
  const begin = await api.preview(request('begin', { unit: 'T', operationId: 'new-start' }))
  const finish = await api.preview(request('finish', { unit: 'T', operationId: 'new-end' }))
  assert.notEqual(begin.status, 'READY')
  assert.notEqual(finish.status, 'READY')
  assert.equal(bytes(), before)
  assert.equal(client.calls, 0)
  client.actor.kind = 'human'
  const allowed = ready(await api.preview(request('begin', { unit: 'T' })))
  ready(await api.apply(request('begin', { unit: 'T', operationId: allowed.operationId, digest: allowed.digest })))
  assert.equal(client.calls, 0)
})

test('C05. Просмотр без расходования, смена параметров, точный повтор после перезапуска', async t => {
  const { api, client, approve, bytes, restart } = await ownerProject(t)
  const before = bytes()
  const input = request('begin', { unit: 'T', operationId: 'one' })
  const view = await api.preview(input)
  assert.equal(view.status, 'UNKNOWN')
  assert.equal(view.ownerChallenge.operationId, input.operationId)
  assert.match(view.ownerChallenge.preview, /^[0-9a-f]{64}$/)
  assert.notEqual(view.decision?.status, 'READY')
  approve(view.ownerChallenge)
  assert.equal(ready(await api.preview(input)).digest, view.digest)
  for (const patch of [{ unit: 'B' }, { action: 'finish' }, { operationId: 'two' }, { reason: 'другое' }]) {
    assert.notEqual((await api.preview({ ...input, ...patch })).status, 'READY')
    assert.notEqual((await api.apply({ ...input, ...patch, digest: view.digest })).status, 'READY')
  }
  assert.equal(client.calls, 0)
  assert.equal(bytes(), before)
  const accepted = { ...input, digest: view.digest }
  const first = ready(await api.apply(accepted))
  assert.notEqual(bytes(), before)
  assert.deepEqual(await restart().apply(accepted), first)
  assert.equal(client.calls, 1)
  assert.equal(client.lookups, 0)
})

test('C05. Потеря ответа, сверка исхода и единственное расходование', async t => {
  const { api, client, approve, restart, bytes } = await ownerProject(t)
  const before = bytes()
  const input = request('finish', { unit: 'T', operationId: 'one' })
  const view = await api.preview(input)
  assert.ok(view.ownerChallenge)
  approve(view.ownerChallenge)
  client.disconnect = true
  const accepted = { ...input, digest: view.digest }
  assert.equal((await api.apply(accepted)).status, 'UNKNOWN')
  assert.equal(client.lookups, 1)
  for (const patch of [{ operationId: 'other' }, { preview: 'b'.repeat(64) }, { used: false }, { version: 2 }]) {
    client.lookup = { ...client.outcome, ...patch }
    assert.equal((await restart().apply(accepted)).status, 'UNKNOWN')
  }
  assert.equal(bytes(), before)
  client.lookup = client.outcome
  const resumed = ready(await restart().apply(accepted))
  assert.equal(resumed.plan.units[0].progress, 'done')
  assert.deepEqual(await restart().apply(accepted), resumed)
  assert.equal(client.calls, 1)
})

test('C05. Срок, отзыв и смена владельца во время подтверждения', async t => {
  const { api, client, approve, bytes } = await ownerProject(t)
  const before = bytes()
  const input = request('finish', { unit: 'T', operationId: 'one' })
  const view = await api.preview(input)
  assert.ok(view.ownerChallenge)
  const accepted = { ...input, digest: view.digest }
  for (const patch of [{ revoked: true }, { revoked: undefined }, { authorized: false }, { used: true },
    { expiresAt: undefined }, { expiresAt: '2021-01-01T00:00:00Z' }]) {
    approve(view.ownerChallenge)
    Object.assign(client.proof, patch)
    assert.notEqual((await api.apply(accepted)).status, 'READY')
  }
  assert.equal(client.calls, 0)
  approve(view.ownerChallenge)
  client.duringConfirmation = () => { client.owner.ownershipGeneration = 2 }
  assert.notEqual((await api.apply(accepted)).status, 'READY')
  assert.equal(client.calls, 1)
  assert.equal(bytes(), before)
})

test('C05. Инициатор изменился во время расходования согласия', async t => {
  const { api, client, approve, bytes } = await ownerProject(t)
  const before = bytes()
  const input = request('begin', { unit: 'T', operationId: 'owner-change' })
  const view = await api.preview(input)
  approve(view.ownerChallenge)
  client.duringConfirmation = () => { client.actor.kind = 'agent' }
  assert.notEqual((await api.apply({ ...input, digest: view.digest })).status, 'READY')
  assert.equal(bytes(), before)
})

test('C05. Условное согласие покрывает точный внешний эффект синхронизации', async t => {
  const { api, client, approve, bytes, restart } = await ownerProject(t, true)
  const input = request('sync', { delta: 'D', operationId: 'sync-one' })
  const view = await api.preview(input)
  assert.ok(view.ownerChallenge, JSON.stringify(view))
  approve(view.ownerChallenge)
  const accepted = { ...input, digest: view.digest }
  const result = ready(await api.apply(accepted))
  assert.match(bytes(), /New/)
  assert.deepEqual(await restart().apply(accepted), result)
  assert.equal(client.calls, 1)
})

test('C05. Новая цель вложенной записи не входит в подтверждённый просмотр', async t => {
  const { api, root, client, sources, approve, bytes } = await ownerProject(t, true)
  const before = bytes()
  const extra = join(root, 'extra.yaml')
  writeFileSync(extra, before)
  const input = request('sync', { delta: 'D', operationId: 'sync-change' })
  const view = await api.preview(input)
  approve(view.ownerChallenge)
  client.duringConfirmation = () => { sources.main.path = 'extra.yaml' }
  assert.notEqual((await api.apply({ ...input, digest: view.digest })).status, 'READY')
  assert.equal(client.calls, 1)
  assert.equal(bytes(), before)
  assert.equal(readFileSync(extra, 'utf8'), before)
})

test('C05. Условный отказ клиента сохраняется для точного повтора', async t => {
  const { api, client, approve, restart, bytes } = await ownerProject(t)
  const before = bytes()
  const input = request('begin', { unit: 'T', operationId: 'conditional-denial' })
  const view = await api.preview(input)
  approve(view.ownerChallenge)
  client.denied = true
  const accepted = { ...input, digest: view.digest }
  const first = await api.apply(accepted)
  assert.equal(first.status, 'BLOCKED')
  assert.deepEqual(await restart().apply(accepted), first)
  assert.equal(client.lookups, 0)
  assert.equal(client.calls, 1)
  assert.equal(bytes(), before)
})

for (const variant of ['agent', 'revoked', 'expired', 'changed']) {
  test('C05. Последний опрос перед записью sync — ' + variant, async t => {
    const { api, client, approve, bytes } = await ownerProject(t, true)
    const before = bytes()
    const input = request('sync', { delta: 'D', operationId: 'sync-late' })
    const view = await api.preview(input)
    approve(view.ownerChallenge)
    let observations = 0
    client.afterConfirmation = () => {
      // Повторная подготовка и отдельный допуск sync. Затем проверка шага,
      // его права и последнее чтение состояния перед записью.
      if (++observations !== 5) return
      if (variant === 'agent') client.actor.kind = 'agent'
      if (variant === 'revoked') client.proof.revoked = true
      if (variant === 'expired') client.proof.expiresAt = '2021-01-01T00:00:00Z'
      if (variant === 'changed') client.proof.preview = 'a'.repeat(64)
    }
    const result = await api.apply({ ...input, digest: view.digest })
    assert.ok(observations >= 5)
    assert.equal(bytes(), before, result.status + ' ' + JSON.stringify(result.reasons))
    assert.equal(result.status, 'BLOCKED')
    assert.equal(client.calls, 1)
  })
}

for (const resume of [false, true]) {
  test('C05. Отзыв перед вызовом внешнего клиента sync, восстановление ' + resume, async t => {
    const { api, client, approve, restart } = await ownerProject(t, 'external')
    const input = request('sync', { delta: 'D', operationId: 'sync-external' })
    const view = await api.preview(input)
    assert.ok(view.ownerChallenge, JSON.stringify(view))
    approve(view.ownerChallenge)
    const accepted = { ...input, digest: view.digest }
    if (resume) {
      assert.equal((await api.apply(accepted)).status, 'UNKNOWN')
      assert.equal(client.writes, 1)
    }
    let observations = 0
    client.afterConfirmation = () => {
      if (resume && !client.resuming) return
      if (++observations === (resume ? 3 : 5)) client.proof.revoked = true
    }
    const result = await restart().apply(accepted)
    assert.equal(client.proof.revoked, true)
    assert.equal(client.writes, resume ? 1 : 0)
    assert.equal(result.status, 'BLOCKED')
    assert.equal(client.calls, 1)
  })
}

test('C05. Потеря отказа, недостоверная и окончательная сверка', async t => {
  const { api, client, approve, restart, bytes } = await ownerProject(t)
  const before = bytes()
  const input = request('begin', { unit: 'T', operationId: 'lost-denial' })
  const view = await api.preview(input)
  approve(view.ownerChallenge)
  client.denied = client.disconnect = true
  const refusal = { version: 1, status: 'BLOCKED', reasons: [{ code: 'OWNER_CONFIRMATION' }],
    ...client.proof, used: false, revoked: true }
  const accepted = { ...input, digest: view.digest }
  for (const patch of [{ id: 'bob' }, { operationId: 'other' }, { preview: 'b'.repeat(64) }, { version: 2 },
    { used: true }, { reasons: [] }, { status: 'UNKNOWN' }]) {
    client.lookup = { ...refusal, ...patch }
    assert.equal((await restart().apply(accepted)).status, 'UNKNOWN')
  }
  client.lookup = refusal
  const first = await restart().apply(accepted)
  assert.equal(first.status, 'BLOCKED')
  client.lookup = undefined
  assert.deepEqual(await restart().apply(accepted), first)
  assert.equal(client.lookups, 8)
  assert.equal(client.calls, 1)
  assert.equal(bytes(), before)
})

test('C05. Установленный человек сменился агентом при последнем опросе sync', async t => {
  const { api, client, bytes } = await ownerProject(t, true)
  const before = bytes()
  client.actor.kind = 'human'
  const input = request('sync', { delta: 'D', operationId: 'sync-human' })
  const view = ready(await api.preview(input))
  let observations = 0
  client.observe = () => { if (++observations === 5) client.actor.kind = 'agent' }
  const result = await api.apply({ ...input, digest: view.digest })
  assert.ok(observations >= 5)
  assert.equal(bytes(), before)
  assert.equal(result.status, 'BLOCKED')
  assert.equal(client.calls, 0)
})

test('C08. После снятия последней задачи остаётся обязательный этап', async t => {
  const { api, run } = project(t)
  await run('create', { ...create, tasks: [
    { id: 'S', kind: 'stage', title: 'Время' }, { id: 'A', title: 'Отсчёт', parent: 'S' }, ...create.tasks] })
  await run('finish', { unit: 'A' })
  await run('finish', { unit: 'S' })
  await run('retire', { unit: 'A', reason: 'Отсчёт больше не нужен' })
  await run('finish', finish)
  const { plan, axes } = ready(await api.read(request('status')))
  assert.equal(plan.units.find(u => u.id === 'S').progress, 'pending')
  assert.equal(plan.units.find(u => u.id === 'A').retired, true)
  assert.equal(axes.execution.total, 2)
  assert.equal(axes.execution.done, 1)
  const close = await api.preview(request('complete'))
  assert.equal(close.status, 'BLOCKED')
  assert.ok(close.reasons.some(r => r.code === 'IMPLEMENTATION_PENDING'))
  await run('finish', { unit: 'S' })
  await run('complete')
})

test('C08. Завершения обязательных листьев достаточно для родителя с вложенной группой', async t => {
  const { run } = project(t)
  await run('create', { ...create, tasks: [{ id: 'S', kind: 'stage', title: 'Этап' },
    { id: 'G', kind: 'group', parent: 'S', title: 'Группа' }, { ...create.tasks[0], parent: 'G' }] })
  await run('finish', finish)
  await run('accept', { unit: 'S' })
  await run('finish', { unit: 'S' })
  await run('complete')
})

for (const action of ['create', 'activate', 'revise']) {
  test('C08. Недостижимая поставка блокируется до записи при ' + action, async t => {
    const policy = { delivery: { strategy: 'group', provider: 'git', target: 'main', groups: [['A', 'B']] } }
    const { api, root, run } = project(t, { policy })
    const stages = ['A', 'B'].map(id => ({ id, kind: 'stage', title: id }))
    const tasks = [...stages, { id: 'b', title: 'Вывод', parent: 'B', dependsOn: [{ id: 'A', condition: 'merged' }] }]
    if (action === 'activate') await run('propose', { title: create.title, tasks })
    if (action === 'revise') await run('create', { ...create, tasks: stages })
    const path = join(root, 'docs/plans/timer.md')
    const before = action === 'create' ? null : readFileSync(path)
    const input = action === 'create' ? { ...create, tasks } : action === 'activate' ? request('activate') :
      request('revise', { change: { units: tasks }, reason: 'Добавлена зависимость' })
    const view = await api.preview(input)
    assert.equal(view.status, 'BLOCKED')
    assert.ok(view.reasons.some(r => r.code === 'DELIVERY_CYCLE'))
    if (before) assert.deepEqual(readFileSync(path), before)
    else assert.throws(() => readFileSync(path), { code: 'ENOENT' })
  })
}

const filesPolicy = { coordination: { mode: 'self', identity: 'local', registry: 'local', exclusivity: 'files' } }
const fileTasks = ['File.ts', 'file.ts', 'file.tsx', 'Src', 'src/New.ts', 'Straße.ts', 'STRAẞE.ts',
  '\u1fb3\u0308.ts', '\u03b1\u0308\u03b9.ts', 'i.ts', 'ı.ts']
  .map((path, i) => ({ id: 'T' + i, title: path, paths: [path] }))
const filePlan = { project: 'demo', id: 'P', generation: 1, status: 'active', units: fileTasks }

test('D02. При резервировании регистр зависит от реестра, исходные пути сохраняются', () => {
  for (const [caseSensitive, expected] of [[false, 'BLOCKED'], [true, 'READY'], [undefined, 'UNKNOWN'], ['false', 'UNKNOWN']]) {
    const input = { action: 'claim', policy: filesPolicy, plan: filePlan }
    for (const [unit, other, status = expected] of [['T0', 'T1'], ['T5', 'T6'], ['T7', 'T8'], ['T9', 'T10', 'READY']]) {
      const original = fileTasks.find(t => t.id === unit).paths[0].normalize('NFC')
      const first = ready(coreDecision.registerAssignment({ ...input, unit, actor: { id: 'alice' }, operationId: 'first',
        expectedVersion: 0, facts: { registry: { version: 0, entries: [], caseSensitive } } }))
      assert.deepEqual(first.registry.entries[0].paths, [original])
      const claim = unit => coreDecision.registerAssignment({ ...input, unit, actor: { id: 'bob' },
        operationId: 'second', expectedVersion: 1, facts: { registry: first.registry } })
      const second = claim(other)
      assert.equal(second.status, status, original)
      if (status !== 'READY') assert.ok(second.reasons.some(r => r.code === (status === 'BLOCKED' ? 'PATH_BUSY' : 'PATH_CASE_UNKNOWN')))
      ready(claim('T2'))
    }
  }
})

test('D02. Общий реестр передаёт правило сравнения и применяет его к ещё не созданным потомкам', async () => {
  let registry = { version: 0, entries: [], caseSensitive: false }
  const policy = { coordination: { ...filesPolicy.coordination, registry: 'shared' } }
  const client = id => coreDecision.createSharedRegistryClient({ scope: 'demo', address: 'local', transport({ request }) {
    const result = coreDecision.registryRequest({ registry, request: { ...request, caseSensitive: true }, scope: 'demo',
      context: { plan: filePlan, policy, actor: { id } } })
    if (result.registry) registry = result.registry
    return result.response
  } })
  const input = { action: 'claim', project: 'demo', plan: 'P', generation: 1 }
  ready(await client('alice').apply({ ...input, expectedVersion: 0, operationId: 'one', unit: 'T3' }))
  const bob = client('bob')
  assert.equal(ready(await bob.read()).registry.caseSensitive, false)
  const second = await bob.apply({ ...input, expectedVersion: 1, operationId: 'two', unit: 'T4' })
  assert.equal(second.status, 'BLOCKED')
  assert.ok(second.reasons.some(r => r.code === 'PATH_BUSY'))
  assert.equal(registry.version, 1)
})

function aliasesFile(root) {
  writeFileSync(join(root, 'File.ts'), '')
  return statSync(join(root, 'file.ts'), { throwIfNoEntry: false })?.ino === statSync(join(root, 'File.ts')).ino
}

test('D02. Захват и начало работ в Git-проекте учитывают реальный регистр тома', async t => {
  const { root, run } = project(t, { policy: filesPolicy, actor: { id: 'alice' } })
  execFileSync('git', ['init', '-q'], { cwd: root })
  const sameFile = aliasesFile(root)
  await run('create', { ...create, tasks: fileTasks })
  await run('claim', { unit: 'T0' })
  await run('begin', { unit: 'T0' })
  const bob = createPlanStageCore({ root, policy: filesPolicy, actor: { id: 'bob' } })
  for (const action of ['claim', 'begin']) {
    const input = request(action, { unit: 'T1' })
    const view = await bob.preview(input)
    if (sameFile) {
      assert.equal(view.status, 'BLOCKED')
      assert.ok(view.reasons.some(r => r.code === 'PATH_BUSY'))
    } else {
      const { operationId, digest } = ready(view)
      ready(await bob.apply({ ...input, operationId, digest }))
    }
  }
  ready(await bob.preview(request('claim', { unit: 'T2' })))
})

test('D02. Старый локальный резерв мог прийти из рабочей копии без различения регистра', async t => {
  const { localArea, privateKey } = await import('../../dist/kernel/store.mjs')
  const { seal } = await import('../../dist/kernel/project.mjs')
  const { root, run } = project(t, { project: 'demo', policy: filesPolicy, actor: { id: 'alice' } })
  const sameFile = aliasesFile(root)
  await run('create', { ...create, tasks: fileTasks })
  await run('claim', { unit: 'T0' })
  const path = join(localArea(root), privateKey('demo', 'registry'))
  const { value } = JSON.parse(readFileSync(path, 'utf8'))
  delete value.caseSensitive
  writeFileSync(path, seal(value))
  const bob = createPlanStageCore({ root, project: 'demo', policy: filesPolicy, actor: { id: 'bob' } })
  const result = await bob.preview(request('claim', { unit: 'T1' }))
  assert.equal(result.status, sameFile ? 'BLOCKED' : 'UNKNOWN')
  assert.ok(result.reasons.some(r => r.code === (sameFile ? 'PATH_BUSY' : 'PATH_CASE_UNKNOWN')))
  assert.equal(readFileSync(path, 'utf8'), seal(value))
  await run('release', { unit: 'T0' })
  ready(await bob.preview(request('claim', { unit: 'T1' })))
})

test('D02. Общий реестр не ослабляет локальные ограничения файла', async t => {
  const policy = { coordination: { ...filesPolicy.coordination, registry: 'shared' } }
  const snapshot = { version: 0, caseSensitive: true, entries: [] }
  const registry = { read: () => ({ status: 'READY', registry: snapshot }), apply: assert.fail, lookup: assert.fail }
  const { root, run, api } = project(t, { policy, registry, actor: { id: 'bob' } })
  const sameFile = aliasesFile(root)
  await run('create', { ...create, tasks: fileTasks })
  const input = request('claim', { unit: 'T1' })
  const { operationId, digest } = ready(await api.preview(input))
  snapshot.version++
  snapshot.entries.push({ actor: 'alice', unit: 'T0', paths: ['File.ts'] })
  const result = await api.preview(input)
  assert.equal(result.status, sameFile ? 'BLOCKED' : 'READY', JSON.stringify(result.reasons))
  if (sameFile) assert.ok(result.reasons.some(r => r.code === 'PATH_BUSY'))
  const changed = await api.apply({ ...input, operationId, digest })
  assert.equal(changed.status, 'BLOCKED')
  assert.ok(changed.reasons.some(r => r.code === (sameFile ? 'PATH_BUSY' : 'STALE_PREVIEW')))
  assert.equal(snapshot.caseSensitive, true)
})

test('C08. При захвате соседней работы повторно сверяется область потомков в локальном реестре', async t => {
  const policy = { coordination: { mode: 'self', identity: 'local', registry: 'local', exclusivity: 'files' } }
  const { root, run } = project(t, { policy, actor: { id: 'alice' } })
  await run('create', { ...create, tasks: [{ id: 'S', kind: 'stage', title: 'Время', paths: ['a.js'] },
    { id: 'A', parent: 'S', title: 'Отсчёт', paths: ['b.js'] }, { id: 'B', title: 'Вывод', paths: ['b.js'] }] })
  const bob = createPlanStageCore({ root, policy, actor: { id: 'bob' } })
  const input = request('claim', { unit: 'B' })
  const { operationId, digest } = ready(await bob.preview(input))
  await run('claim', { unit: 'S' })
  const claimB = await bob.preview(input)
  assert.equal(claimB.status, 'BLOCKED')
  assert.ok(claimB.reasons.some(r => r.code === 'PATH_BUSY'))
  assert.equal((await bob.apply({ ...input, operationId, digest })).status, 'BLOCKED')
  assert.equal((await bob.preview(request('release', { unit: 'B' }))).status, 'BLOCKED')
  await run('release', { unit: 'S' })
  ready(await bob.preview(input))
})

test('C08. Необязательная задача не подменяет этап после снятия последнего обязательного потомка', async t => {
  const { api, run } = project(t)
  await run('create', { ...create, tasks: [
    { id: 'S', kind: 'stage', title: 'Время' }, { id: 'A', title: 'Отсчёт', parent: 'S' },
    { id: 'O', title: 'Цвет', parent: 'S', required: false }, ...create.tasks] })
  await run('retire', { unit: 'A', reason: 'Отсчёт больше не нужен' })
  await run('finish', finish)
  const { axes } = ready(await api.read(request('status')))
  assert.equal(axes.execution.total, 2)
  assert.equal(axes.execution.done, 1)
  assert.equal((await api.preview(request('complete'))).status, 'BLOCKED')
  await run('finish', { unit: 'S' })
  await run('complete')
})

test('C08. При пересмотре в sequential сохраняются снятая работа и её история', async t => {
  const { run } = project(t, { policy: { execution: { order: 'sequential' } } })
  const tasks = [{ id: 'A', title: 'Отсчёт' }, ...create.tasks]
  await run('create', { ...create, tasks })
  const { plan: before } = await run('retire', { unit: 'A', reason: 'Отменён' })
  const { plan } = await run('revise', { change: { units: [tasks[0], { ...tasks[1], title: 'Звонок' }] }, reason: 'Уточнение' })
  await run('begin', finish)
  assert.deepEqual(plan.units[0], before.units[0])
})

for (const link of [{ parent: 'S' }, { dependsOn: ['S'] }, { dependsOn: [{ id: 'S', condition: 'merged' }] }]) {
  test('C08. Нельзя связать действующую работу со снятым этапом ' + JSON.stringify(link), async t => {
    const { api, run, root } = project(t)
    const tasks = [{ id: 'S', kind: 'stage', title: 'Время' }, { id: 'A', parent: 'S', title: 'Отсчёт' }, ...create.tasks]
    await run('create', { ...create, tasks })
    for (const unit of ['A', 'S']) await run('retire', { unit, reason: 'Отменён' })
    const path = join(root, 'docs/plans/timer.md')
    const before = readFileSync(path)
    const change = { units: tasks.map(u => u.id === 'T' ? { ...u, ...link } : u) }
    const view = await api.preview(request('revise', { change, reason: 'Смена этапа' }))
    assert.equal(view.status, 'BLOCKED')
    assert.ok(view.reasons.some(r => r.code === 'UNIT_RETIRED'))
    assert.deepEqual(readFileSync(path), before)
    const { plan } = await run('revise', { change: { units: tasks }, reason: 'Без новых связей' })
    assert.equal(plan.units.find(u => u.id === 'A').parent, 'S')
    await run('finish', finish)
    await run('complete')
  })
}

test('C09. Истечение минимального срока CHECK после просмотра не позволяет записать закрытие', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { api, run } = project(t, {
    policy: { checks: { rules: [{ ...check, ttl: 3600000 }] } },
    runners: { C: { version: '1', noFilesReason: 'Модель', run: () => passed } }
  })
  await run('create', { ...create, checks: [{ ...check, ttl: 1 }] })
  await run('finish', finish)
  await run('verify')
  const { digest, operationId } = ready(await api.preview(request('complete')))
  t.mock.timers.tick(1)
  assert.equal((await api.preview(request('complete'))).status, 'UNKNOWN')
  assert.notEqual((await api.apply(request('complete', { digest, operationId }))).status, 'READY')
  assert.equal((await api.read(request('status'))).plan.status, 'active')
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
  await run('verify')
  await run('complete')
})

test('C09. CHECK устарел во время опроса клиента перед закрытием', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let expire = false
  const { api, run } = project(t, { project: 'demo', workspace: () => {
    if (expire) t.mock.timers.tick(1)
    return { projects: [{ id: 'demo' }], links: [] }
  }, runners: { C: { version: '1', ttl: 1, noFilesReason: 'Модель', run: () => passed } } })
  await run('create', { ...create, checks: [check] })
  await run('finish', finish)
  await run('verify')
  ready(await api.preview(request('complete')))
  expire = true
  assert.notEqual((await api.preview(request('complete'))).status, 'READY')
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
})

const areas = ['completeness', 'correctness', 'architecture', 'scenarios', 'regressions', 'scope', 'documentation']
function implementationFindings(plan, result) {
  return areas.map(area => {
    const behavior = ['correctness', 'scenarios', 'regressions'].includes(area)
    return { area, subject: { kind: 'plan', id: plan.id }, revision: coreDecision.decisionRevision(plan), result,
      source: behavior ? 'test' : 'review', kind: behavior ? 'behavior' : 'structure', status: 'VERIFIED',
      authorized: true, revoked: false, location: 'timer.test.js:1', reason: 'Проверен сигнал',
      observed: 'Один сигнал через 60 секунд', severity: 'info', gaps: [], recommendation: 'Сохранить тест' }
  })
}

test('C09. Семь отметок схемы не подтверждают поведение. Выводы относятся к проверенному результату', async t => {
  const policy = { checks: { verifyImplementation: true } }
  let findings = areas.map(area => ({ area, reason: 'checked', source: 'schema', status: 'VERIFIED' }))
  const { root, run, api } = project(t, { policy, observe: () => ({ verification: { status: 'READY', findings } }) })
  writeFileSync(join(root, 'timer.js'), 'v1')
  await run('create', { ...create, tasks: [{ ...create.tasks[0], paths: ['timer.js'] }] })
  await run('finish', finish)
  const close = () => api.preview(request('complete'))
  const complete = await close()
  assert.notEqual(complete.status, 'READY')
  const { plan } = ready(await api.read(request('status')))
  const current = async () => implementationFindings(plan,
    ready(await api.preview(request('review', { type: 'code' }))).approval.result)
  const valid = await current()
  for (const patch of [
    { subject: { kind: 'task', id: 'T' } }, { result: 'a'.repeat(64) }, { revision: 'b'.repeat(64) },
    { authorized: false }, { revoked: true }, { location: '' }, { severity: '' }, { reason: ' ' },
    { gaps: undefined }, { gaps: ['Нет таймера'] }, { recommendation: undefined }, { source: 'schema' },
    { kind: 'structure' }, { observed: '' }, { status: 'NOT_VERIFIED' }, { status: 'NOT_APPLICABLE' }
  ]) {
    findings = valid.map(row => row.area === 'correctness' ? { ...row, ...patch } : row)
    assert.notEqual((await close()).status, 'READY', JSON.stringify(patch))
  }
  findings = [...valid, { ...valid[0], status: 'NOT_VERIFIED' }]
  assert.notEqual((await close()).status, 'READY')
  findings = [...valid, { ...valid[0], status: 'FAILED' }]
  assert.equal((await close()).status, 'BLOCKED')
  findings = valid
  findings.at(-1).status = 'NOT_APPLICABLE'
  findings.at(-1).reason = ''
  assert.notEqual((await close()).status, 'READY')
  findings.at(-1).reason = 'Правка не меняет документацию'
  ready(await close())
  writeFileSync(join(root, 'timer.js'), 'v2')
  assert.notEqual((await close()).status, 'READY')
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
  findings = await current()
  await run('complete')
})

async function verifyTransition(t, delta, behavior, observed) {
  const { api, run } = project(t)
  await run('create', { ...create, checks: [check] })
  await run('finish', finish)
  const { plan } = ready(await api.read(request('status')))
  plan.requirements = [{ id: 'D', units: ['T'], checks: ['C'], base: { name: 'Timer', scenarios: [{ id: 'open' }] }, ...delta }]
  const result = 'd'.repeat(64)
  const findings = implementationFindings(plan, result)
  const evaluate = () => coreDecision.decide({ action: 'complete', plan, policy: { checks: { verifyImplementation: true } },
    facts: { result, checks: { status: 'READY', passed: ['C'] }, verification: { status: 'READY', findings } } })
  assert.equal(evaluate().status, 'UNKNOWN')
  const proof = { ...findings.find(f => f.area === 'scenarios'), requirement: 'D', scenario: 'open', check: 'C',
    behavior, observed }
  for (const patch of [{ behavior: behavior === 'absent' ? 'preserved' : 'absent' }, { requirement: 'X' },
    { check: 'C2' }, { scenario: 'closed' }, { status: 'NOT_APPLICABLE' }, { kind: 'structure', source: 'schema' }]) {
    findings.push({ ...proof, ...patch })
    assert.notEqual(evaluate().status, 'READY', JSON.stringify(patch))
    findings.pop()
  }
  findings.push(proof)
  ready(evaluate())
}

test('C09. Удаление требует свидетельства отсутствия прежнего поведения', t =>
  verifyTransition(t, { operation: 'REMOVED', absenceCheck: 'C', proposed: null }, 'absent', 'Сигнал больше не звучит'))

test('C09. Переименование требует свидетельства сохранности прежнего поведения', t =>
  verifyTransition(t, { operation: 'RENAMED', toName: 'Alarm', proposed: { name: 'Alarm', scenarios: [{ id: 'open' }] } },
    'preserved', 'После смены имени сигнал звучит через 60 секунд'))

// Часы сдвигаются, пока prepare ждёт результат просмотра afterComplete.
// Делегируем событие настоящему реестру, сам реестр остаётся неизменным.
function onCompletePreview(callback, expected = 'afterComplete') {
  const registry = createExtensions()
  return Object.freeze({
    ...registry,
    async dispatch(event, context, preview, progress) {
      const response = await registry.dispatch(event, context, preview, progress)
      if (event === expected && preview) callback()
      return response
    }
  })
}

test('C09. CHECK истекает во время dispatch после решения, до записи протокола', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let expire = false
  let calls = 0
  let previews = 0
  const extensions = onCompletePreview(() => {
    previews++
    if (expire) t.mock.timers.tick(1)
  })
  const { api, root, run } = project(t, { extensions, runners: { C: { version: '1', noFilesReason: 'Модель',
    run() { calls++; return { passed: true, observed: 'Без ошибок' } } } } })
  await run('create', { ...create, checks: [{ id: 'C', type: 'lint', ttl: 1 }] })
  await run('finish', finish)
  await run('verify')
  const { digest, operationId } = ready(await api.preview(request('complete')))
  const file = join(root, 'docs/plans/timer.md')
  const original = readFileSync(file)
  const start = Date.now()
  expire = true
  const refused = await api.apply(request('complete', { digest, operationId }))
  expire = false
  assert.equal(Date.now(), start + 1)
  assert.equal(refused.status, 'UNKNOWN')
  assert.ok(refused.reasons.some(reason => reason.code === 'CHECK_NOT_CURRENT'))
  assert.deepEqual(readFileSync(file), original)
  assert.equal(previews, 2)
  assert.equal(calls, 1)
  assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
  await run('verify')
  await run('complete')
  assert.equal(calls, 2)
  assert.equal(previews, 4)
})

for (const required of [true, false]) test('C09. Истечение срока выводов во время dispatch, обязательность ' + required, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let expire = false
  let previews = 0
  let findings
  let observations = 0
  const extensions = onCompletePreview(() => {
    previews++
    if (expire) t.mock.timers.tick(1)
  })
  const { api, root, run } = project(t, {
    extensions, policy: { checks: { verifyImplementation: required } },
    observe: () => { observations++; return { verification: { status: 'READY', findings } } }
  })
  writeFileSync(join(root, 'timer.js'), 'v1')
  await run('create', { ...create, tasks: [{ ...create.tasks[0], paths: ['timer.js'] }] })
  await run('finish', finish)
  const { plan } = ready(await api.read(request('status')))
  const { result } = ready(await api.preview(request('review', { type: 'code' }))).approval
  const fresh = () => implementationFindings(plan, result)
    .map(row => ({ ...row, expiresAt: new Date(Date.now() + 1).toISOString() }))
  findings = fresh()
  const beforePreviews = previews
  const { digest, operationId } = ready(await api.preview(request('complete')))
  const file = join(root, 'docs/plans/timer.md')
  const original = readFileSync(file)
  assert.equal(Date.parse(findings[0].expiresAt), Date.now() + 1)
  expire = true
  const before = observations
  const applied = await api.apply(request('complete', { digest, operationId }))
  expire = false
  assert.equal(Date.now(), Date.parse(findings[0].expiresAt))
  assert.equal(observations, before + 1)
  assert.equal(previews, beforePreviews + 2)
  if (required) {
    assert.equal(applied.status, 'UNKNOWN')
    assert.deepEqual(readFileSync(file), original)
    assert.ok(applied.reasons.some(reason => reason.code === 'NOT_VERIFIED'))
    assert.equal((await api.read(request('receipt'))).status, 'BLOCKED')
    findings = fresh()
    await run('complete')
  } else ready(applied)
  ready(await api.read(request('receipt')))
})

for(const patch of [{environment:'test'}, {revoked:true}, {}])
  test('ARCH-4. Смена основания после beforeComplete '+JSON.stringify(patch),async t=>{
    const policy={acceptance:{require:['deployment']}}
    const observedAt=new Date(Date.now()-1000).toISOString()
    let deployment,calls=0
    const event='beforeComplete'
    const extensions=createExtensions({modules:[{id:'handler',kind:'integration',version:'1',apiVersion:1,
      capabilities:[event],invoke(){calls++;Object.assign(deployment,patch);return {status:'READY'}}}],
      hooks:[{id:'hook',event,module:'handler',mode:'required',executor:'auto'}]})
    const {api,root,run}=project(t,{policy,extensions,observe:()=>({deployment})})
    await run('create',create)
    const {plan}=await run('finish',finish)
    deployment={project:plan.project,plan:plan.id,generation:plan.generation,observedAt,
      revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy),
      input:'build',output:'package',complete:true,authorized:true,revoked:false,status:'READY',
      id:'D',source:'external',version:'1.2.0',environment:'staging'}
    const {digest,operationId}=ready(await api.preview(request('complete')))
    const result=await api.apply(request('complete',{digest,operationId}))
    const file=join(root,'.planstage/receipts/timer/1.json')
    if(Object.keys(patch).length) {
      assert.throws(()=>readFileSync(file),{code:'ENOENT'})
      assert.notEqual(result.status,'READY')
      assert.notEqual((await api.recover({operationId})).status,'READY')
      Object.assign(deployment,{environment:'staging',revoked:false})
      const recovery=ready(await api.recover({operationId}))
      ready(await api.recover({operationId,digest:recovery.digest}))
    } else ready(result)
    assert.equal(JSON.parse(readFileSync(file)).receipt.basis.conditions.find(c=>c.condition==='deployment').environment,'staging')
    assert.equal(calls,1)
  })

for(const patch of [{expiresAt:'2025-01-03T00:00:00Z'},{replaced:true},{revoked:true},{}])
  test('ARCH-6. Порядок ревью требует действующего основания '+JSON.stringify(patch),async t=>{
    const policy={review:{rules:[{source:'user',subject:'plan',type:'code',after:'bob'}]}}
    const {api,root,run}=project(t,{policy,observe:({plan})=>{
      const vote={subject:'plan',source:'user',type:'code',authorized:true,decision:'approved',generation:1,
        revision:coreDecision.decisionRevision(plan),policyDigest:coreDecision.decisionPolicyDigest(policy)}
      return {reviews:[{...vote,id:'bob',at:'2025-01-01T00:00:00Z',...patch},{...vote,id:'alice',at:'2025-01-02T00:00:00Z'}]}
    }})
    await run('create',create)
    await run('finish',finish)
    const preview=await api.preview(request('complete'))
    if(Object.keys(patch).length) {
      assert.notEqual(preview.status,'READY')
      assert.ok(preview.reasons.some(r=>r.code==='REVIEW_ORDER'))
      assert.throws(()=>readFileSync(join(root,'.planstage/receipts/timer/1.json')),{code:'ENOENT'})
      return
    }
    const {plan,receipt}=await run('complete')
    assert.deepEqual(receipt.basis.approvals.map(r=>r.id),['alice'])
    assert.deepEqual(receipt.basis.reviewOrder?.map(r=>r.id),['bob'])
    const {receiptPreview}=await import('../../dist/kernel/decision/basis.mjs')
    const verify=r=>{
      const {checksum,...data}=r.basis
      r.basis.checksum=coreDecision.decisionPolicyDigest(data)
      r.preview=receiptPreview(r)
      return coreDecision.verifyClosure({plan,policy,receipt:r,checksum:coreDecision.decisionPolicyDigest(r),now:'2026-01-01T00:00:00Z'})
    }
    ready(verify(receipt))
    for(const invalid of [{revoked:true},{replaced:true},{expiresAt:'2025-01-01T00:00:00Z'},{at:'2025-02-01T00:00:00Z'},null]) {
      const copy=structuredClone(receipt)
      if(!invalid) delete copy.basis.reviewOrder
      else Object.assign(copy.basis.reviewOrder[0],invalid)
      assert.notEqual(verify(copy).status,'READY')
    }
  })

for (const action of ['complete', 'accept']) for (const delay of [1, 0]) {
  test('ARCH-1r. Срок связи перед записью ' + action + ', задержка ' + delay, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const from = { project: 'demo', plan: 'timer', kind: 'plan', id: 'timer' }
    const to = { project: 'sdk', plan: 'deliver', kind: 'contract', id: 'api' }
    const evidence = [{ ...to, generation: 1, revision: 'v1', verified: true, published: true, source: 'ci', proof: 'job1',
      expiresAt: new Date(Date.now() + 1).toISOString() }]
    const links = [{ type: 'depends-on', condition: 'published', current: true, from, to }]
    let applying = false, calls = 0, reads = 0
    const extensions = onCompletePreview(() => {
      if (applying) { calls++; t.mock.timers.tick(delay) }
    }, action === 'accept' ? 'afterAcceptance' : 'afterComplete')
    const policy = action === 'accept' ? { acceptance: { mode: 'manual' } } : {}
    const { root, api, run } = project(t, { project: 'demo', extensions, policy, workspace() {
      if (applying) reads++
      return { projects: [{ id: 'demo' }, { id: 'sdk' }], evidence, links }
    } })
    await run('create', create)
    await run('finish', finish)
    const { digest, operationId } = ready(await api.preview(request(action)))
    const file = join(root, 'docs/plans/timer.md')
    const original = readFileSync(file)
    applying = true
    const result = await api.apply(request(action, { digest, operationId }))
    applying = false
    assert.equal(calls, 1)
    assert.equal(reads, 1)
    const status = ready(await api.read(request('status')))
    assert.equal(status.workspace.status, delay ? 'BLOCKED' : 'READY')
    assert.equal(status.acceptances.length, Number(!delay && action === 'accept'))
    assert.equal((await api.read(request('receipt'))).status === 'READY', !delay && action === 'complete')
    if (delay) {
      assert.deepEqual(readFileSync(file), original)
      assert.equal(result.reasons[0].code, 'DEPENDENCY_UNVERIFIED')
    } else ready(result)
    assert.deepEqual((await api.read()).pending, [])
  })
}
