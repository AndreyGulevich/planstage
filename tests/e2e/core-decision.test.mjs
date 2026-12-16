import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlanStageCore, coreDecision as api } from '../../dist/index.js'

const now = '2026-03-10T12:00:00Z'
const until = '2026-03-11T00:00:00Z'
const task = (id, fields = {}) => ({ id, kind: 'task', title: id, criterion: 'passes', progress: 'pending', ...fields })
const plan = {
  version: 5, project: 'demo', id: 'P', generation: 1, title: 'Release', goal: 'Send',
  status: 'active', units: [task('S', { kind: 'stage' }), task('A', { parent: 'S', paths: ['src/a'] }), task('B')],
  layout: 'file', schema: 'lightweight', workflow: 'guided', type: 'feature', checks: [], requirements: [], documents: {}
}
const actor = { id: 'alice', source: 'local', workspace: 'one' }
const coordination = { mode: 'single-owner', identity: 'local' }
const base = { plan, now, action: 'implement', unit: 'A', actor }
const owner = () => ({ id: 'alice', generation: 1, revision: api.decisionRevision(plan) })
const owned = () => ({ ...base, policy: { coordination }, facts: { owner: owner() } })
const expect = (result, status, code) => {
  assert.equal(result.status, status, JSON.stringify(result.reasons))
  if (code) assert.ok(result.reasons.some(r => r.code === code), JSON.stringify(result.reasons))
}

test('Принятая редакция допускает владельца без захвата, правка в плане прав не даёт', () => {
  const request = owned()
  const decision = api.decide(request)
  expect(decision, 'READY')
  assert.equal(decision.coordination.claimRequired, false)
  assert.deepEqual(decision, api.decide(structuredClone(request)))
  expect(api.decide({ ...request, actor: { id: 'mallory' } }), 'BLOCKED', 'NOT_OWNER')
  expect(api.decide({ ...request, facts: {}, plan: { ...plan, owner: owner() } }), 'UNKNOWN')
  expect(api.decide({ ...request, actor: undefined }), 'UNKNOWN')
  expect(api.decide({ ...request, facts: { owner: null } }), 'BLOCKED')
  expect(api.decide({ ...request, plan: { ...plan, generation: 2 } }), 'BLOCKED')
  expect(api.decide({ ...request, facts: { owner: { ...owner(), transferPending: true } } }), 'BLOCKED')
  expect(api.decide({ ...request, policy: { coordination: { ...coordination, identity: 'none' } } }), 'BLOCKED')
  const progressed = structuredClone(plan)
  progressed.units[2].progress = 'done'
  expect(api.decide({ ...request, plan: progressed }), 'READY')
  progressed.units[2].criterion = 'changed'
  expect(api.decide({ ...request, plan: progressed }), 'BLOCKED', 'STALE_OWNER')
})

test('Одинаковые имена из других источников не удостоверяют личность. Требуются полномочия на актуальную редакцию', () => {
  for (const source of ['github', 'gitlab', 'external']) {
    const identity = { source, server: 'demo.example', project: plan.project }
    const request = {
      ...owned(), policy: { coordination: { ...coordination, identity: source, server: identity.server } },
      actor: { ...actor, ...identity, authorized: true, expiresAt: until, revoked: false, kind: 'human' },
      facts: { owner: { ...owner(), ...identity } }
    }
    expect(api.decide(request), 'READY')
    for (const patch of [{ server: 'fake.example' }, { project: 'other' }, { source: 'local' }, { revoked: true }, { expiresAt: now }]) {
      expect(api.decide({ ...request, actor: { ...request.actor, ...patch } }), 'BLOCKED')
    }
    expect(api.decide({ ...request, actor: { ...request.actor, authorized: undefined } }), 'UNKNOWN')
    expect(api.decide({ ...request, actor: { ...request.actor, kind: undefined } }), 'UNKNOWN')
    expect(api.decide({ ...request, actor: { ...request.actor, kind: 'agent' } }), 'BLOCKED')
  }
})

test('Делегация ограничивает действия, адресата, срок, предмет и поколение, агент в учётной записи владельца проверяется отдельно', () => {
  const delegate = { ...actor, id: 'helper', kind: 'agent' }
  const grant = { from: 'alice', to: 'helper', actions: ['implement'], generation: 1, unit: 'A', expiresAt: until }
  for (const delegation of ['agents', 'team', 'explicit', 'none']) {
    const request = { ...owned(), actor: delegate, policy: { coordination: { ...coordination, delegation, team: ['helper'] } },
      facts: { owner: owner(), delegations: [grant] } }
    expect(api.decide(request), delegation === 'none' ? 'BLOCKED' : 'READY')
    expect(api.decide({ ...request, action: 'write' }), 'BLOCKED')
    for (const patch of [{ from: 'other' }, { unit: 'B' }, { generation: 2 }, { expiresAt: now }, { revoked: true }]) {
      expect(api.decide({ ...request, facts: { ...request.facts, delegations: [{ ...grant, ...patch }] } }), 'BLOCKED')
    }
    expect(api.decide({ ...request, actor: { ...actor, kind: 'agent' } }), 'BLOCKED')
  }
  expect(api.decide({ ...owned(), policy: { coordination: { ...coordination, humanOnly: true } } }), 'BLOCKED')
})

test('Свободное назначение сохраняет ограничения записи, роли, статуса, стадии и предков', () => {
  expect(api.decide(base), 'READY')
  expect(api.decide({ ...base, action: 'write', policy: { coordination: { permissions: { write: ['bob'] } } } }), 'BLOCKED')
  expect(api.decide({ ...base, action: 'launch' }), 'BLOCKED')
  for (const state of [{ status: 'blocked' }, { phase: 'verifying' }, { executionRestricted: true }, { legacy: { draftsOnly: true } }]) {
    expect(api.decide({ ...base, plan: { ...plan, ...state } }), 'BLOCKED')
  }
  const blocked = structuredClone(plan)
  blocked.units[0].blocked = true
  for (const action of ['implement', 'write', 'resume']) expect(api.decide({ ...base, plan: blocked, action }), 'BLOCKED')
  expect(api.decide({ ...base, unit: 'B', plan: blocked }), 'READY')
  expect(api.decide({ ...base, unit: 'S', plan: blocked, action: 'resume' }), 'READY')
  expect(api.decide({ ...base, unit: 'S', plan: { ...blocked, status: 'blocked' }, action: 'resume' }), 'BLOCKED')
  blocked.units[2].dependsOn = ['A']
  expect(api.decide({ ...base, unit: 'B', plan: blocked }), 'BLOCKED')
  blocked.units[1].parent = 'A'
  expect(api.decide({ ...base, plan: blocked }), 'BLOCKED')
  const denial = api.decide({ ...owned(), plan: blocked, facts: {} })
  expect(denial, 'BLOCKED')
  assert.ok(denial.reasons.some(reason => reason.status === 'UNKNOWN'))
})

test('Последовательный порядок, оценка и лимит не исчезают при свободной координации', () => {
  expect(api.decide({ ...base, unit: 'B', policy: { execution: { order: 'sequential' } } }), 'BLOCKED')
  const request = { ...base, policy: { execution: { size: { task: { mode: 'hard', limit: 3 } } } } }
  expect(api.decide(request), 'UNKNOWN')
  expect(api.decide({ ...request, facts: { sizes: { A: { added: 2, deleted: 2 } } } }), 'BLOCKED')
  expect(api.decide({ ...request, facts: { sizes: { A: { added: 1, deleted: 2 } } } }), 'READY')
  request.policy.execution.size.task.mode = 'warn'
  const warning = api.decide(request)
  expect(warning, 'READY')
  assert.equal(warning.warnings.length, 1)
})

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const empty = { version: 0, entries: [] }
const claim = { ...base, operationId: 'take-1', action: 'claim', expectedVersion: 0,
  facts: { registry: empty }, policy: { coordination: { mode: 'self', identity: 'local', registry: 'local', exclusivity: 'files' } } }
const change = (input, coordination) => ({ ...input, policy: { coordination: { ...input.policy.coordination, ...coordination } } })

test('Захват и освобождение требуют версии, проверяют повтор, область файлов, родителя и состояние источника', () => {
  const first = api.registerAssignment(claim)
  expect(first, 'READY')
  const facts = { registry: first.registry }
  assert.equal(first.registry.version, 1)
  assert.equal(empty.entries.length, 0)
  const next = { ...claim, facts }
  assert.equal(api.registerAssignment(next).replayed, true)
  expect(api.registerAssignment({ ...next, actor: { ...actor, id: 'guest' } }), 'BLOCKED', 'OPERATION_CONFLICT')
  expect(api.registerAssignment({ ...next, operationId: 'take-2' }), 'BLOCKED', 'REGISTRY_CONFLICT')
  expect(api.decide({ ...next, action: 'implement' }), 'READY')
  expect(api.decide({ ...next, action: 'implement', actor: { ...actor, workspace: 'two' } }), 'BLOCKED')
  expect(api.decide({ ...next, facts: {} }), 'UNKNOWN')
  expect(api.decide({ ...next, facts: { registry: { ...first.registry, frozen: true } } }), 'BLOCKED')
  expect(api.decide({ ...next, unit: 'B' }), 'UNKNOWN')
  const collision = { ...next, unit: 'B', actor: { id: 'guest' }, plan: structuredClone(plan) }
  collision.plan.units[2].paths = ['src/./a/index']
  expect(api.decide(collision), 'BLOCKED', 'PATH_BUSY')
  collision.plan.units[2].paths = ['src/../b']
  expect(api.decide(collision), 'BLOCKED', 'PATH_INVALID')
  collision.plan.units[2].paths = ['src/b']
  expect(api.decide(collision), 'READY')
  expect(api.decide(change(collision, { limit: 1 })), 'BLOCKED', 'SLOT_LIMIT')
  expect(api.decide(change({ ...next, unit: 'S', actor: { id: 'guest' } }, { exclusivity: 'stage' })), 'BLOCKED')
  const release = { ...next, action: 'release', operationId: 'free', expectedVersion: 1 }
  expect(api.registerAssignment({ ...release, actor: { id: 'guest' } }), 'BLOCKED')
  const freed = api.registerAssignment(release)
  assert.equal(freed.registry.entries.length, 0)
  assert.equal(freed.registry.version, 2)
  expect(api.decide({ ...next, facts: { registry: freed.registry }, action: 'implement' }), 'BLOCKED')
})

test('Плановое, ручное и произвольное назначение не дают права на чужой резерв', () => {
  const planned = change(claim, { mode: 'planned', planned: { A: actor.id } })
  expect(api.decide(planned), 'READY')
  expect(api.decide({ ...planned, actor: { id: 'guest' } }), 'BLOCKED')
  expect(api.decide(change(claim, { mode: 'custom' })), 'BLOCKED')
  expect(api.decide(change(claim, { mode: 'custom', assignment: 'self' })), 'READY')
  const coordinator = change(claim, { mode: 'coordinator', coordinators: ['alice'] })
  expect(api.decide(coordinator), 'BLOCKED')
  const assign = { ...coordinator, action: 'assign', assignee: { id: 'bob', workspace: 'two' } }
  expect(api.registerAssignment({ ...assign, actor: { id: 'guest' } }), 'BLOCKED')
  const result = api.registerAssignment(assign)
  expect(result, 'READY')
  const start = { ...coordinator, facts: { registry: result.registry }, action: 'implement', actor: assign.assignee }
  expect(api.decide(start), 'READY')
  expect(api.decide({ ...start, plan: { ...plan, goal: 'updated' } }), 'BLOCKED', 'STALE_ASSIGNMENT')
  const warning = change({ ...claim, facts: start.facts }, { exclusivity: 'advisory', mode: 'none' })
  assert.ok(api.decide(warning).warnings.length)
})

async function serveRegistry(file, crash = false) {
  const context = change(claim, { registry: 'shared', limit: 1 })
  const module = new URL('../../dist/kernel/decision/index.mjs', import.meta.url).href
  const service = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from 'node:http'
    import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
    import { registryRequest } from '${module}'
    const file = ${JSON.stringify(file)}
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      const context = ${JSON.stringify(context)}
      context.actor.id = req.headers.authorization
      const registry = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 0, entries: [] }
      const result = registryRequest({ registry, request, context, scope: 'demo' })
      if (result.registry?.version > registry.version) {
        writeFileSync(file + '.new', JSON.stringify(result.registry), { flush: true })
        renameSync(file + '.new', file)
        if (${crash}) process.exit(0)
      }
      res.end(JSON.stringify(result.response))
    })
    server.listen(0, '127.0.0.1', () => process.send(server.address().port))
  `], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const [port] = await Promise.race([once(service, 'message'), once(service, 'exit').then(() => { throw Error('Registry exited before listen') })])
  const client = auth => api.createSharedRegistryClient({
    scope: 'demo', address: 'http://127.0.0.1:' + port, auth,
    transport: async ({ address, auth, request }) => (await fetch(address, {
      method: 'POST', headers: { authorization: auth }, body: JSON.stringify(request)
    })).json()
  })
  return { client, service }
}

test('Два клиента одного сервиса, гонка за последний слот, перезапуск после потери ответа и запрет чужого повтора', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planstage-decision-'))
  const file = path.join(dir, 'registry.json')
  const servers = []
  t.after(async () => {
    for (const server of servers) if (server.exitCode === null) server.kill()
    await rm(dir, { recursive: true, force: true })
  })
  const first = await serveRegistry(file, true)
  servers.push(first.service)
  const client = first.client('alice')
  const request = { operationId: 'a', expectedVersion: 0, action: 'claim', unit: 'A', project: 'demo', plan: 'P', generation: 1 }
  const exit = once(first.service, 'exit')
  expect(await client.apply(request), 'UNKNOWN')
  await exit
  expect(await client.read(), 'UNKNOWN')
  const second = await serveRegistry(file)
  servers.push(second.service)
  const alice = second.client('alice')
  const bob = second.client('bob')
  assert.equal((await alice.lookup(request)).replayed, true)
  assert.equal((await alice.apply(request)).replayed, true)
  const stolen = await bob.lookup(request)
  expect(stolen, 'BLOCKED', 'OPERATION_CONFLICT')
  assert.equal(stolen.registry, undefined)
  assert.equal((await alice.read()).registry.version, 1)
  expect(await alice.apply({ ...request, operationId: 'release', expectedVersion: 1, action: 'release' }), 'READY')
  const race = await Promise.all([alice, bob].map((c, i) => c.apply({ ...request, expectedVersion: 2, operationId: 'race' + i })))
  assert.deepEqual(race.map(r => r.status).sort(), ['BLOCKED', 'READY'])
  const final = await bob.read()
  assert.equal(final.registry.version, 3)
  assert.equal(final.registry.entries.length, 1)
  assert.equal(final.registry.operations, undefined)
})

const finished = { ...plan, units: plan.units.map(unit => ({ ...unit, progress: 'done' })) }
function signed(policy, fields = {}) {
  return { id: 'alice', source: 'user', subject: 'plan', authorized: true, decision: 'approved',
    revision: api.decisionRevision(finished), policyDigest: api.decisionPolicyDigest(policy), ...fields }
}
const closing = (policy, facts = {}) => ({ plan: finished, policy, actor, action: 'complete', facts, now })

test('Согласование проверяет старые связи, порядок, независимость, кворум и точное слияние', () => {
  const graph = { edges: [['FR2', 'ST2'], ['ST2', 'CHECK3']], complete: true }
  const impact = api.reviewImpact({ mode: 'impact', changed: ['FR2'], before: graph, after: { ...graph, edges: [] } })
  assert.deepEqual(impact.subjects.sort(), ['CHECK3', 'FR2', 'ST2'])
  assert.deepEqual(api.reviewImpact({ mode: 'impact', changed: ['goal'], before: graph, after: graph }).subjects, ['plan'])
  assert.deepEqual(api.reviewImpact({ mode: 'impact', changed: ['FR2'], before: graph }).subjects, ['plan'])
  expect(api.reviewImpact({ mode: 'manual', changed: ['FR2'] }), 'UNKNOWN')
  const policy = { review: { mode: 'impact', plan: { required: true, independent: true, sources: ['gitlab'], quorum: 2, requireMerge: true } } }
  const first = signed(policy, { source: 'gitlab', independent: true, merged: true, inBase: true, mergeVerified: true })
  const other = { ...first, id: 'bob' }
  const evaluate = (reviews, authors = ['eve']) => api.decide({ ...base, policy, facts: { reviews, authors } })
  expect(evaluate([first, other]), 'READY')
  expect(evaluate([first, other], null), 'UNKNOWN')
  expect(evaluate([first, other], ['alice']), 'BLOCKED')
  expect(evaluate([first, { ...other, principal: 'alice' }]), 'BLOCKED')
  for (const patch of [{ decision: 'rejected' }, { revoked: true }, { inBase: false }, { source: 'agent' },
    { remarks: [{ required: true, resolved: false }] }, { revision: 'old' }, { policyDigest: 'stale' }]) {
    expect(evaluate([first, { ...other, ...patch }]), 'BLOCKED')
  }
  expect(evaluate([first, { ...other, mergeVerified: undefined }]), 'UNKNOWN')
  expect(evaluate([]), 'BLOCKED')
  expect(evaluate(undefined), 'UNKNOWN')
  expect(api.decide({ ...base, policy, action: 'review' }), 'READY')
})

test('Условия решения о приёмке не зависят от него самого. Обязательные факты не выводятся из прогресса', () => {
  expect(api.decide({ ...closing({}), plan }), 'BLOCKED')
  expect(api.decide(closing({}, { pendingOperations: ['op'] })), 'BLOCKED')
  expect(api.decide({ ...closing({}), plan: { ...finished, units: [] } }), 'BLOCKED')
  const withChecks = { ...finished, checks: [{ id: 'C1', type: 'test' }] }
  expect(api.decide({ ...closing({}), plan: withChecks }), 'UNKNOWN')
  expect(api.decide({ ...closing({}, { checks: { status: 'READY' } }), plan: withChecks }), 'READY')
  const policy = { acceptance: { mode: 'manual', require: ['implementation', 'checks', 'verification', 'release', 'deployment'] } }
  const facts = { checks: { status: 'READY' }, verification: { status: 'READY' }, ...publication(policy) }
  const request = closing(policy, facts)
  expect(api.decide({ ...request, action: 'accept' }), 'READY')
  expect(api.decide(request), 'UNKNOWN')
  expect(api.decide({ ...request, facts: { ...facts, approvals: [] } }), 'BLOCKED')
  expect(api.decide({ ...request, facts: { ...facts, verification: undefined, checks: { status: 'BLOCKED' } } }), 'BLOCKED')
  expect(api.decide({ ...request, facts: { ...facts, approvals: [signed(policy)] } }), 'READY')
  expect(api.decide({ ...request, facts: { ...facts, approvals: [signed(policy, { subject: 'A' })] } }), 'BLOCKED')
  expect(api.decide({ ...request, facts: { ...facts, approvals: [signed(policy)], release: { status: 'READY', revoked: true } } }), 'BLOCKED')
})

test('Семь способов приёмки, явные исключения и просроченные решения', () => {
  for (const mode of ['none', 'automatic']) expect(api.decide(closing({ acceptance: { mode } })), 'READY')
  for (const [mode, source] of [['manual', 'user'], ['agent', 'agent'], ['external', 'external'], ['independent', 'user']]) {
    const policy = { acceptance: { mode } }
    const proof = signed(policy, { source, reportVerified: true, independent: true })
    const evaluate = patch => api.decide(closing(policy, { approvals: [{ ...proof, ...patch }], authors: ['bob'] }))
    expect(evaluate({}), 'READY')
    for (const patch of [{ revoked: true }, { expiresAt: now }, { decision: 'rejected' }, { authorized: false }, { source: 'none' }]) {
      expect(evaluate(patch), 'BLOCKED')
    }
    if (mode === 'agent') expect(evaluate({ reportVerified: false }), 'BLOCKED')
    if (mode === 'independent') expect(evaluate({ id: 'bob' }), 'BLOCKED')
  }
  const policy = { acceptance: { mode: 'combined', approvals: [{ source: 'user' }, { source: 'external', quorum: 2 }] } }
  const approvals = [signed(policy), signed(policy, { source: 'external', id: 'a' }), signed(policy, { source: 'external', id: 'b' })]
  expect(api.decide(closing(policy, { approvals })), 'READY')
  expect(api.decide(closing(policy, { approvals: approvals.slice(1) })), 'BLOCKED')
  const partial = { acceptance: { mode: 'none', require: ['verification'], exceptions: { verification: ['defer'] } } }
  const exception = signed(partial, { condition: 'verification', kind: 'defer', reason: 'Delayed', responsible: 'alice', expiresAt: until, followUp: 'P2' })
  const facts = { verification: { status: 'BLOCKED' }, exceptions: [exception] }
  expect(api.decide(closing(partial, facts)), 'READY')
  expect(api.decide(closing(partial, { ...facts, exceptions: [{ ...exception, expiresAt: now }] })), 'BLOCKED')
})

test('Независимый допуск связывает протокол с редакцией, изменением и проверяющим вне рабочего дерева', () => {
  const revision = api.decisionRevision(finished)
  const policy = { acceptance: { independentClosure: true } }
  const receipt = { version: 1, project: plan.project, plan: plan.id, generation: 1, revision,
    policyDigest: api.decisionPolicyDigest(policy), preview: 'a'.repeat(64), strategy: 'plan',
    files: [{ path: 'report', before: 'b'.repeat(64), after: 'c'.repeat(64) }], from: 'before', to: 'after', decision: 'accepted' }
  const checksum = api.decisionPolicyDigest(receipt)
  const proof = { checksum, id: 'outside', authorized: true, independent: true, revoked: false, reproduced: true }
  const verify = fields => api.verifyClosure({ plan: finished, policy, receipt, checksum, now, proof, ...fields })
  expect(verify({}), 'READY')
  expect(verify({ proof: { ...proof, status: 'BLOCKED' } }), 'BLOCKED')
  expect(verify({ proof: { ...proof, status: 'UNKNOWN' } }), 'UNKNOWN')
  expect(verify({ proof: undefined }), 'UNKNOWN')
  expect(verify({ proof: null }), 'BLOCKED')
  expect(verify({ proof: { ...proof, revoked: true } }), 'BLOCKED')
  expect(verify({ policy: { acceptance: {} }, requireIndependent: true }), 'BLOCKED')
  for (const changes of [{ generation: 2 }, { to: 'fake' }, { files: [] }]) {
    const forged = { ...receipt, ...changes }
    expect(verify({ receipt: forged, checksum: api.decisionPolicyDigest(forged) }), 'BLOCKED')
  }
})

const shipped = { ...finished, units: ['A', 'B'].map(id => task(id, { kind: 'stage', progress: 'done' })) }
function shipment(policy, fields = {}) {
  return { ...signed(policy), source: policy.delivery.provider, id: 'm1', project: 'demo', plan: 'P',
    revision: api.decisionRevision(shipped), target: 'main', units: ['A', 'B'], author: 'alice', integrated: true, preserved: true,
    input: 'src', output: 'dest', complete: true, observedAt: now, revoked: false, ...fields }
}
function dispatch(policy, deliveries, facts) {
  return { ...closing(policy, { deliveries, ...facts }), plan: shipped }
}

function epicStage(epicMerge, overrides = {}) {
  const policy = { delivery: { strategy: 'stage', provider: 'git', target: 'main', stageTarget: 'topic',
    epic: 'topic', epicMerge, integrationRequired: epicMerge !== 'none', distinctPerStage: true, ...overrides } }
  const records = ['A', 'B'].map(unit => shipment(policy, { target: 'topic', units: [unit], id: unit }))
  return { policy, records, evaluate: (items, facts) => api.deliveryDecision(dispatch(policy, items, facts)) }
}

test('C13. Эпик без финального слияния требует отдельных результатов на ветке этапов', async () => {
  const { policy, records, evaluate } = epicStage('none')
  const result = evaluate(records)
  expect(result, 'READY')
  assert.deepEqual(result.selected, [{ id: 'A', target: 'topic' }, { id: 'B', target: 'topic' }])
  assert.notEqual(result.epicIntegrated, true)
  expect(evaluate(records.map(r => ({ ...r, epicIntegrated: false }))), 'READY')
  expect(evaluate(records.map(r => ({ ...r, target: 'main', epic: 'topic', epicIntegrated: true }))), 'BLOCKED')
  expect(evaluate([{ ...records[0], units: ['A', 'B'] }]), 'BLOCKED', 'SHARED_DELIVERY')
  const observed = []
  const client = api.registerDecisionClients({ git: { project: 'demo', server: 'local',
    deliveries({ target }) { observed.push(target); return records } } })
  await client.observe(dispatch({ delivery: { ...policy.delivery, server: 'local' } }, []))
  assert.deepEqual(observed, ['topic'])
})

for (const mode of ['git', 'mr']) test('C13. Обязательное продвижение эпика через ' + mode, async () => {
  const { policy, records, evaluate } = epicStage(mode, { server: 'local', jobs: ['test'] })
  const promoted = records.map(r => ({ ...r, server: 'local', epic: 'topic', epicIntegrated: true,
    epicMerge: mode, finalTarget: 'main', jobs: [{ name: 'test', revision: r.output, passed: true }] }))
  const change = patch => evaluate([{ ...promoted[0], ...patch }, promoted[1]])
  expect(change({ epicMerge: mode === 'git' ? 'mr' : 'git' }), 'BLOCKED', 'EPIC_TARGET')
  expect(change({ epicIntegrated: false }), 'BLOCKED', 'EPIC_TARGET')
  expect(change({ epicIntegrated: undefined }), 'BLOCKED', 'EPIC_TARGET')
  expect(change({ finalTarget: 'other' }), 'BLOCKED', 'EPIC_TARGET')
  expect(change({ epic: 'other' }), 'BLOCKED', 'EPIC_TARGET')
  expect(change({ jobs: [] }), 'BLOCKED', 'JOB_REQUIRED')
  expect(evaluate(promoted), 'READY')
  const clients = api.registerDecisionClients({ git: { project: 'demo', server: 'local', deliveries: () => promoted } })
  const request = dispatch(policy, promoted)
  const { facts } = await clients.observe(request)
  expect(api.deliveryDecision({ ...request, facts }), 'READY')
  const { buildBasis } = await import('../../dist/kernel/decision/basis.mjs')
  const receipt = buildBasis(request, api.decide(request))
  assert.ok(receipt.deliveries.every(row => row.target === 'topic' && row.epicMerge === mode &&
    row.finalTarget === 'main' && row.epicIntegrated === true))
})

for (const [stageTarget, target] of [['topic', 'refs/heads/topic'], ['refs/heads/topic', 'topic']]) {
  test('C13. Продвижение из ' + stageTarget + ' в ту же ветку ' + target + ' запрещено', () => {
    const { records, evaluate } = epicStage('git', { stageTarget, epic: stageTarget, target })
    expect(evaluate(records.map(r => ({ ...r, target: stageTarget, epic: stageTarget, epicIntegrated: true,
      epicMerge: 'git', finalTarget: target }))), 'BLOCKED', 'DELIVERY_POLICY')
  })
}

test('C13. Политика переноса не позволяет снять обязательный CI или поменять способ слияния', async () => {
  const { effectivePolicy } = await import('../../dist/kernel/legacy/parity.mjs')
  const { policy, records, evaluate } = epicStage('mr', { workflow: { requireSuccessfulCI: true },
    provider: 'gitlab', enterpriseGitlab: true, server: 'demo' })
  const promoted = records.map(r => ({ ...r, server: 'demo', authorVerified: true, epic: 'topic',
    epicIntegrated: true, epicMerge: 'mr', finalTarget: 'main' }))
  expect(evaluate(promoted), 'UNKNOWN', 'JOB_UNKNOWN')
  const run = patch => evaluate(promoted.map(r => ({ ...r, jobs: [{ name: 'test', revision: r.output, passed: true, ...patch }] })))
  expect(run({ passed: false }), 'BLOCKED', 'JOB_REQUIRED')
  expect(run({ revision: 'other' }), 'BLOCKED', 'JOB_REQUIRED')
  expect(run({}), 'READY')
  for (const delivery of [{ integrationRequired: false }, { workflow: { requireSuccessfulCI: false } }]) {
    assert.throws(() => effectivePolicy({ delivery }, { legacy: {}, delivery: policy.delivery }), /LEGACY_DELIVERY_CHANGED/)
  }
})

test('C13. Неопределённые значения не стирают маршрут и CI после переноса', async () => {
  const { effectivePolicy } = await import('../../dist/kernel/legacy/parity.mjs')
  const { policy } = epicStage('mr', { workflow: { requireSuccessfulCI: true } })
  const migrated = { legacy: {}, delivery: policy.delivery }
  for (const key of ['stageTarget', 'epic', 'epicMerge', 'integrationRequired', 'workflow']) {
    assert.deepEqual(effectivePolicy({ delivery: { [key]: undefined } }, migrated).delivery[key], policy.delivery[key])
    assert.throws(() => effectivePolicy({ delivery: { [key]: null } }, migrated), /LEGACY_DELIVERY_CHANGED/)
  }
})

test('Общий результат, группа и отдельные поставки требуют точного покрытия без выбора случайного кандидата', () => {
  for (const strategy of ['plan', 'group', 'stage', 'manual']) {
    const policy = { delivery: { strategy, target: 'main', provider: strategy === 'manual' ? 'manual' : 'git', groups: [['A', 'B']] } }
    const proof = shipment(policy)
    const split = [{ ...proof, units: ['A'] }, { ...proof, id: 'm2', units: ['B'] }]
    const evaluate = records => api.decide(dispatch(policy, records))
    const valid = strategy === 'stage' ? split : [proof]
    expect(evaluate(valid), 'READY')
    if (strategy !== 'manual') {
      expect(evaluate(strategy === 'stage' ? [proof] : split), 'BLOCKED')
    }
    expect(evaluate([{ ...proof, units: ['A'] }]), 'BLOCKED')
    expect(evaluate(undefined), 'UNKNOWN')
    expect(evaluate([]), 'BLOCKED')
    expect(evaluate(valid.map(r => ({ ...r, revoked: true }))), 'BLOCKED')
    expect(evaluate(valid.map(r => ({ ...r, authorized: false }))), 'BLOCKED')
    if (strategy !== 'manual') expect(evaluate(valid.map(r => ({ ...r, preserved: undefined }))), 'UNKNOWN')
  }
  const policy = { delivery: { strategy: 'plan', provider: 'git', target: 'main' } }
  const candidates = [shipment(policy), shipment(policy, { id: 'm2' })]
  expect(api.deliveryDecision(dispatch(policy, candidates)), 'UNKNOWN', 'DELIVERY_AMBIGUOUS')
  expect(api.deliveryDecision(dispatch(policy, candidates, { links: { plan: 'm2' } })), 'READY')
})

test('Серия проверяет последовательность, фактическое состояние после squash/rebase и CI на конечной цели', () => {
  for (const provider of ['gitlab', 'github']) {
    const policy = { delivery: { strategy: 'incremental', provider, server: 'demo.example', target: 'main', parts: ['one', 'two'], jobs: ['test'] } }
    const part = shipment(policy, { server: 'demo.example', part: 'one', position: 1, method: 'squash', contentVerified: true,
      authorVerified: true, jobs: [{ name: 'test', revision: 'dest', passed: true }] })
    const last = { ...part, id: 'm2', part: 'two', position: 2, method: 'rebase' }
    const evaluate = records => api.decide(dispatch(policy, records))
    expect(evaluate([part, last]), 'READY')
    expect(evaluate([part]), 'BLOCKED')
    for (const patch of [{ position: 1 }, { authorVerified: false }, { target: 'epic' }, { project: 'other' },
      { reverted: true }, { preserved: false }, { server: 'fake' }, { contentVerified: false },
      { jobs: [{ name: 'test', revision: 'src', passed: true }] }, { source: 'manual' }]) {
      expect(evaluate([part, { ...last, ...patch }]), 'BLOCKED')
    }
    expect(evaluate([part, { ...last, complete: false }]), 'UNKNOWN')
  }
})

test('Доверенные клиенты выбираются по политике и привязке, пропажа связи не открывает ручное подтверждение', async () => {
  const policy = { delivery: { strategy: 'plan', provider: 'github', target: 'main', server: 'demo.example' } }
  const observed = shipment(policy, { source: 'github', server: 'demo.example', authorVerified: true })
  const request = dispatch(policy, undefined)
  const clients = api.registerDecisionClients({ github: { server: 'demo.example', project: 'demo',
    deliveries: async () => [observed], identity: async () => ({ id: 'alice', authorized: true, kind: 'human' }) } })
  const observation = await clients.observe(request)
  expect(api.decide({ ...request, facts: observation.facts }), 'READY')
  const mismatch = await clients.observe({ ...request, plan: { ...shipped, project: 'other' } })
  expect(mismatch, 'BLOCKED')
  const ownerRequest = { ...owned(), policy: { coordination: { ...coordination, identity: 'github', server: 'demo.example' } } }
  const identity = await clients.observe(ownerRequest)
  assert.equal(identity.actor.source, 'github')
  expect(api.decide({ ...ownerRequest, actor: identity.actor, facts: { owner: { ...owner(), source: 'github', server: 'demo.example', project: 'demo' } } }), 'READY')
  const offline = api.registerDecisionClients({ github: { server: 'demo.example', project: 'demo', deliveries: () => { throw Error('secret') } } })
  const unavailable = await offline.observe({ ...request, facts: { deliveries: [observed] } })
  expect(unavailable, 'UNKNOWN')
  assert.equal(JSON.stringify(unavailable).includes('secret'), false)
  expect(api.decide({ ...request, facts: unavailable.facts }), 'UNKNOWN')
})

test('Передача требует действующего владельца и одобрения преемника, старое поколение делегации теряет силу', () => {
  const request = { ...owned(), unit: undefined, successor: { id: 'bob', source: 'local' }, reason: 'смена команды' }
  const transfer = signed(request.policy, { from: 'alice', to: 'bob', ownershipGeneration: 1 })
  const input = { ...request, facts: { ...request.facts, transfer } }
  const granted = api.transferOwnership(input)
  expect(granted, 'READY')
  assert.equal(granted.owner.ownershipGeneration, 2)
  assert.equal(granted.owner.id, 'bob')
  expect(api.transferOwnership({ ...input, actor: { id: 'bob' } }), 'BLOCKED')
  expect(api.transferOwnership({ ...input, successor: { id: 'eve' } }), 'BLOCKED')
  expect(api.transferOwnership(request), 'UNKNOWN')
  const delegate = { ...owned(), actor: { id: 'eve' }, policy: { coordination: { ...coordination, delegation: 'explicit' } },
    facts: { owner: granted.owner, delegations: [{ from: 'bob', to: 'eve', unit: 'A', generation: 1, actions: ['implement'], expiresAt: until }] } }
  expect(api.decide(delegate), 'BLOCKED')
  delegate.facts.delegations[0].ownershipGeneration = 2
  expect(api.decide(delegate), 'READY')
})

test('Один непроверенный источник оставляет UNKNOWN. Нельзя закрыть план одной задачей или назначить в verifying', () => {
  const policy = { review: { plan: { required: true, sources: ['user'] } } }
  expect(api.decide(closing(policy, { reviews: [{ ...signed(policy), unavailable: true }] })), 'UNKNOWN')
  expect(api.decide({ ...closing({}), unit: 'A' }), 'BLOCKED')
  const coordinator = change(claim, { mode: 'coordinator', coordinators: ['alice'] })
  expect(api.decide({ ...coordinator, action: 'assign', plan: { ...plan, phase: 'verifying' } }), 'BLOCKED')
  expect(api.decide({ ...base, action: 'deliver', policy: { delivery: { strategy: 'plan', provider: 'gitlab', target: 'main' } } }), 'UNKNOWN')
  expect(api.decide({ ...base, action: 'deliver', policy: { delivery: { strategy: 'none' } } }), 'BLOCKED')
  const pending = { ...base, action: 'deliver', policy: { delivery: { strategy: 'manual', provider: 'manual' } } }
  expect(api.decide(pending), 'BLOCKED')
})

import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'

test('Прямой коммит в изолированном Git. Посторонний коммит не отменяет результат, возврат прежнего файла лишает допуска', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planstage-evidence-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Alice', '-c', 'user.email=a@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env, encoding: 'utf8' }).trim()
  git('init', '--quiet', '-b', 'main')
  async function commit(name, value) {
    await writeFile(path.join(dir, name), value)
    git('add', '--', name)
    git('commit', '--quiet', '-m', 'change')
    return git('rev-parse', 'HEAD')
  }
  await commit('a', 'before')
  const sha = await commit('a', 'after')
  const policy = { delivery: { strategy: 'plan', provider: 'git', target: 'main' } }
  const link = shipment(policy, { id: sha, paths: ['a'] })
  git('switch', '-qc', 'topic')
  git('branch', '-f', 'main', 'HEAD^')
  const epic = { ...link, epic: 'topic', target: 'topic', finalTarget: 'main', epicIntegrated: true }
  const promoted = epicMerge => api.localGitEvidence({ git, link: { ...epic, epicMerge }, now })
  assert.equal((await promoted('git')).epicIntegrated, false)
  git('tag', 'main', sha)
  assert.equal((await promoted('git')).epicIntegrated, false)
  git('tag', '-d', 'main')
  git('branch', '-f', 'main', 'topic')
  git('tag', 'topic', 'HEAD^')
  assert.equal((await promoted('git')).output, sha)
  git('tag', '-d', 'topic')
  const qualified = { ...epic, epicMerge: 'git', target: 'refs/heads/topic', epic: 'refs/heads/topic', finalTarget: 'refs/heads/main' }
  assert.equal((await api.localGitEvidence({ git, link: qualified, now })).epicIntegrated, true)
  const names = ['ветка', '_topic']
  for (const name of names) git('branch', name, sha)
  const results = await Promise.allSettled(names.map(target =>
    api.localGitEvidence({ git, link: { ...epic, target, epic: target, epicMerge: 'none' }, now })))
  assert.deepEqual(results.map(r => [r.value?.target, r.value?.integrated, r.value?.epicIntegrated]),
    names.map(name => [name, true, undefined]))
  for (const target of ['refs/tags/topic', 'refs/heads/../topic', 'refs/heads/refs/heads/topic', 'topic^', 'HEAD', '--all']) {
    await assert.rejects(() => api.localGitEvidence({ git, link: { ...link, target }, now }), /GIT_EVIDENCE/)
  }
  for (const [source, finalTarget] of [[epic, qualified.target], [qualified, epic.target]]) {
    await assert.rejects(() => api.localGitEvidence({ git, link: { ...source, epicMerge: 'git', finalTarget }, now }), /GIT_EVIDENCE/)
  }
  assert.equal((await promoted('git')).epicIntegrated, true)
  for (const mode of ['mr', 'none']) assert.notEqual((await promoted(mode)).epicIntegrated, true)
  git('switch', '-q', 'main')
  const input = dispatch(policy, [])
  const evaluate = async () => {
    const evidence = await api.localGitEvidence({ git, link, now })
    return api.decide(dispatch(policy, [evidence]))
  }
  expect(await evaluate(), 'READY')
  await commit('b', 'unrelated')
  expect(await evaluate(), 'READY')
  await commit('a', 'before')
  expect(await evaluate(), 'BLOCKED')
  await assert.rejects(() => api.localGitEvidence({ git, link: { ...link, paths: ['../out'] }, now }), /GIT_EVIDENCE/)
})

test('Отзыв права чтения блокирует повтор. Наружу не уходит журнал других операций и чужие снимки', async () => {
  const registry = api.registerAssignment(claim).registry
  const repeated = { ...claim, facts: { registry }, actor: { ...actor, actions: ['claim'] } }
  expect(api.registerAssignment(repeated), 'BLOCKED')
  const transport = ({ request }) => {
    const { response } = api.registryRequest({ request, registry, context: claim, scope: 'demo' })
    assert.equal(response.registry?.operations, undefined)
    return response
  }
  const client = api.createSharedRegistryClient({ scope: 'demo', address: 'service', transport })
  expect(await client.read(), 'READY')
  const invalid = api.createSharedRegistryClient({ scope: 'demo', address: 'service', transport: async msg => ({ ...transport(msg), scope: 'another' }) })
  expect(await invalid.read(), 'UNKNOWN')
})

test('Устаревший акт не даёт разрешения на изменённый код, частичное чтение доказательств не означает пустую выборку', async () => {
  const policy = { acceptance: { mode: 'manual' } }
  const facts = { approvals: [signed(policy, { result: 'old' })], result: 'after' }
  expect(api.decide(closing(policy, facts)), 'BLOCKED')
  expect(api.decide(closing(policy, { result: 'new', approvals: [signed(policy, { result: 'new' })] })), 'READY')
  expect(api.decide(closing(policy, { approvals: [], approvalsComplete: false })), 'UNKNOWN')
  const git = { delivery: { strategy: 'plan', provider: 'git', target: 'main' } }
  expect(api.decide(dispatch(git, [], { deliveriesComplete: false })), 'UNKNOWN')
  const observation = await api.registerDecisionClients({ git: {
    server: 'local', project: 'demo', deliveries: () => [{ ...shipment(git), token: 'secret', logs: ['secret'] }]
  } }).observe(dispatch({ delivery: { ...git.delivery, server: 'local' } }, []))
  assert.equal(JSON.stringify(observation).includes('secret'), false)
})

test('Проверка содержимого журнала и отчёта, а также запрет неполного отчёта агента', () => {
  const policy = { acceptance: { mode: 'none', require: ['verification'] } }
  const record = { source: 'test', id: 'T', project: 'demo', plan: 'P', revision: api.decisionRevision(finished),
    policyDigest: api.decisionPolicyDigest(policy), input: 'source', output: 'passed', complete: true, observedAt: now,
    authorized: true, revoked: false, status: 'READY', checksum: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
  const test = (verification, log) => api.decide(closing(policy, { verification, logs: { T: log } }))
  expect(test(record, 'abc'), 'READY')
  expect(test(record, 'def'), 'BLOCKED')
  expect(test(record, undefined), 'UNKNOWN')
  expect(test({ ...record, source: 'agent', reportVerified: false }, 'abc'), 'BLOCKED')
  expect(test({ ...record, source: 'agent', complete: false, reportVerified: true }, 'abc'), 'UNKNOWN')
})

test('После завершения дочерней задачи можно отметить сам этап и снять его блокировку, снятая задача не возвращается', () => {
  const readyStage = structuredClone(finished)
  readyStage.units[0].progress = 'in_progress'
  const stage = { ...base, unit: 'S', plan: readyStage }
  expect(api.decide(stage), 'READY')
  readyStage.units[0].blocked = true
  expect(api.decide({ ...stage, action: 'resume' }), 'READY')
  readyStage.units[2].retired = true
  readyStage.units[2].progress = 'pending'
  expect(api.decide({ ...stage, unit: 'B' }), 'BLOCKED')
})

test('Условия на действие, срок и предмет нельзя подменить строкой или лишним полем из файла', () => {
  expect(api.decide({ ...owned(), actor: { ...actor, actions: ['claim'] } }), 'BLOCKED')
  const assigned = change(claim, { mode: 'planned', planned: {} })
  expect(api.decide({ ...assigned, plan: { ...plan, assignments: { A: actor.id } } }), 'BLOCKED')
  expect(api.decide({ ...base, policy: { coordination: 'single-owner' } }), 'BLOCKED')
  expect(api.decide({ ...base, policy: { acceptance: 'manual' } }), 'BLOCKED')
  expect(api.decide({ ...base, policy: { review: { rules: 'everyone' } } }), 'BLOCKED')
  expect(api.decide({ ...base, policy: { execution: { order: 'unknown' } } }), 'BLOCKED')
  expect(api.decide({ ...base, policy: { coordination: { permissions: { implement: 'alice' } } } }), 'BLOCKED')
  const planned = change(claim, { mode: 'self' })
  const advisory = api.decide(change(planned, { mode: 'none', registry: 'local', exclusivity: 'advisory' }))
  expect(advisory, 'READY')
  assert.equal(advisory.coordination.registryVersion, 0)
})

test('R06. Альтернативные группы требуют заданное число согласований и не подменяют тип', () => {
  const rules = ['architecture', 'requirements'].map(type => ({ source: 'user', type }))
  const evaluate = (minimum, types) => {
    const policy = { review: { groups: [{ minimum, rules }] }, acceptance: { require: ['review'] } }
    return api.decide(closing(policy, { reviews: types.map(type => signed(policy, { type })) }))
  }
  expect(evaluate(1, ['architecture']), 'READY')
  expect(evaluate(2, ['architecture']), 'BLOCKED')
  expect(evaluate(1, ['code']), 'BLOCKED')
  expect(evaluate(2, ['architecture', 'requirements']), 'READY')
})

test('R04. Решение ядра сохраняет неизвестный охват и конфликт без предварительного снимка', () => {
  for (const policy of ['adaptive', 'strict']) expect(api.decide(closing({ checks: { policy } })), 'UNKNOWN', 'COVERAGE_UNKNOWN')
  const conflict = { checks: { rules: [{ id: 'C', required: true, type: 'unit' }] } }
  expect(api.decide({ ...closing(conflict, { checks: { status: 'READY' } }),
    plan: { ...finished, checks: [{ id: 'C', required: false, type: 'lint' }] } }), 'BLOCKED', 'CHECK_CONFLICT')
})

test('R05. Все семь областей сверки обязательны по политике', () => {
  const policy = { checks: { verifyImplementation: true } }
  const findings = ['completeness', 'correctness', 'architecture', 'scenarios', 'regressions', 'scope', 'documentation']
    .map(area => ({ area, reason: 'checked', source: 'review', status: 'VERIFIED' }))
  const result = 'a'.repeat(64)
  const evaluate = () => api.decide(closing(policy, { result, verification: { status: 'READY', findings } }))
  expect(evaluate(), 'UNKNOWN')
  for (const row of findings) Object.assign(row, {
    source: 'test', kind: 'behavior', subject: { kind: 'plan', id: finished.id },
    revision: api.decisionRevision(finished), result, authorized: true, revoked: false,
    location: 'test.js:7', observed: 'Событие принято', severity: 'info', gaps: [], recommendation: 'Сохранить тест'
  })
  expect(evaluate(), 'READY')
  findings.pop()
  expect(evaluate(), 'UNKNOWN')
  findings[0].status = 'FAILED'
  expect(evaluate(), 'BLOCKED')
})

test('R02, R15. Для дополнительной цели используется свой результат на исходной политике', () => {
  const policy = { delivery: { strategy: 'plan', provider: 'git', target: 'main', targets: [{ id: 'release', required: true }] } }
  const main = shipment(policy)
  const release = shipment(policy, { id: 'second', target: 'release' })
  const evaluate = (records, target) => api.deliveryDecision({ ...dispatch(policy, records), target })
  expect(evaluate([main], 'release'), 'BLOCKED')
  expect(evaluate([main]), 'BLOCKED')
  expect(evaluate([main, release], 'unknown'), 'BLOCKED')
  expect(evaluate([main, release]), 'READY')
  assert.deepEqual(evaluate([main, release], 'release').chosen, ['second'])
  expect(evaluate([main, { ...release, revoked: true }]), 'BLOCKED')
})

test('R02, R06. Правило по плану не заменяет приёмку отдельной задачи', async () => {
  const { acceptanceOutcome } = await import('../../dist/kernel/decision/acceptance.mjs')
  const policy = { acceptance: { mode: 'combined', approvals: [{ source: 'user', subject: 'plan' }] } }
  const event = closing(policy, { acceptances: [signed(policy)] })
  expect(acceptanceOutcome(event, 'A'), 'BLOCKED')
  expect(acceptanceOutcome(event, 'plan'), 'READY')
})

test('R07. Размер измеряется для каждого предка один раз, с сохранением снимков и исключений', () => {
  const policy = { execution: { size: { stage: { mode: 'warn', limit: 3 } } } }
  const sizes = { S: { added: 5, deleted: 1, from: 'v1', to: 'v2', excluded: ['generated.ts'] } }
  const input = closing(policy, { sizes })
  const units = [task('S', { kind: 'stage' }), task('A', { parent: 'S', progress: 'done' }), task('B', { parent: 'S', progress: 'done' })]
  const decision = api.decide({ ...input, plan: { ...input.plan, units } })
  expect(decision, 'READY')
  assert.equal(decision.warnings.filter(row => row.code === 'SIZE_LIMIT').length, 1)
  assert.deepEqual(decision.measurements, [{ unit: 'S', ...sizes.S }])
})

test('R04, R16. Неизвестный охват нельзя заменить исключением, разрешённая отсрочка относится к одному CHECK', () => {
  const policy = { acceptance: { exceptions: { C: ['defer'], checks: ['defer'] } } }
  const input = { ...closing(policy), plan: { ...finished, checks: [{ id: 'C', type: 'lint' }] } }
  const exception = signed(policy, { condition: 'C', revision: api.decisionRevision(input.plan),
    kind: 'defer', reason: 'Delayed', responsible: 'alice', expiresAt: until, followUp: 'P2' })
  const failed = { status: 'BLOCKED', reasons: [{ code: 'CHECK_FAILED', target: 'C', message: 'C' }] }
  const evaluate = (condition, checks = failed) => api.decide({ ...input,
    facts: { checks, exceptions: [{ ...exception, condition }] } })
  expect(evaluate('C'), 'READY')
  expect(evaluate('checks'), 'BLOCKED')
  expect(evaluate('C', { status: 'UNKNOWN' }), 'UNKNOWN')
  expect(evaluate('C', { ...failed, revoked: true }), 'BLOCKED')
  expect(evaluate('C', { ...failed, reasons: [...failed.reasons, { code: 'CHECK_CONFLICT' }] }), 'BLOCKED')
})

test('R06. Порядок ревью требует действительной даты и согласования того же предмета', () => {
  const policy = { review: { rules: [{ subject: 'plan', source: 'user', after: 'bob' }] } }
  const prior = signed(policy, { at: '2026-03-10T01:00:00Z', id: 'bob', subject: 'A' })
  const current = signed(policy, { at: '2026-03-10T02:00:00Z' })
  expect(api.decide(closing(policy, { reviews: [prior, current] })), 'UNKNOWN')
  expect(api.decide(closing(policy, { reviews: [{ ...prior, subject: 'plan' }, current] })), 'READY')
  expect(api.decide(closing(policy, { reviews: [{ ...prior, subject: 'plan', at: null }, current] })), 'UNKNOWN')
})

test('Отсрочка не покрывает пропущенную при focused обязательную проверку', () => {
  const policy = { acceptance: { exceptions: { C: ['defer'] } } }
  const checks = ['C', 'D'].map(id => ({ id, type: 'lint', required: true }))
  const input = { ...closing(policy), plan: { ...finished, checks } }
  const exception = signed(policy, { condition: 'C', revision: api.decisionRevision(input.plan),
    kind: 'defer', reason: 'Delayed', responsible: 'alice', expiresAt: until, followUp: 'P2' })
  const failed = { status: 'BLOCKED', passed: [], reasons: [{ code: 'CHECK_FAILED', target: 'C', message: 'C' }] }
  expect(api.decide({ ...input, facts: { checks: failed, exceptions: [exception] } }), 'BLOCKED', 'CHECK_REQUIRED')
})

const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
for (const mode of ['прямой ввод', 'клиент', 'страница']) test('C04. Сумма выбранного объекта, ' + mode, async () => {
  const policy = { delivery: { strategy: 'plan', provider: 'artifact', target: 'main', server: 'local' } }
  const record = shipment(policy, { checksum: abc, generation: 1, server: 'local' })
  const check = async (log, patch = {}, clock = {}) => {
    const records = [{ ...record, ...patch }]
    const request = { ...dispatch(policy, records), ...clock }
    const page = mode === 'страница' ? { complete: true, records } : records
    const facts = mode === 'прямой ввод' ? request.facts : (await api.registerDecisionClients({
      artifact: { project: 'demo', server: 'local', deliveries: () => page }
    }).observe(request)).facts
    return api.decide({ ...request, facts: { ...facts, logs: { m1: log } } })
  }
  const statuses = await Promise.all(['abc', undefined, 'abc\n'].map(async log => (await check(log)).status))
  assert.deepEqual(statuses, ['READY', 'UNKNOWN', 'BLOCKED'])
  expect(await check('abc', { checksum: 'a'.repeat(64) }), 'BLOCKED', 'EVIDENCE_CHECKSUM')
  expect(await check('abc', { checksum: undefined }), 'UNKNOWN')
  expect(await check('abc', { server: undefined }), 'UNKNOWN')
  const observedAt = '2099-01-01T00:00:00Z'
  for (const clock of [{ now: undefined }, { now: 'bad' }, { now }]) {
    expect(await check('abc', { observedAt }, clock), 'UNKNOWN')
    expect(await check('abc', { observedAt, revoked: true }, clock), 'BLOCKED')
  }
  expect(await check('abc', { observedAt }, { now: observedAt }), 'READY')
  for (const patch of [{ revoked: true }, { expiresAt: now }, { project: 'other' }, { generation: 2 },
    { authorized: false }, { source: 'git' }, { server: 'other' }, { status: 'BLOCKED' }])
    expect(await check('abc', patch), 'BLOCKED')
})

test('C04. Поставка проверяет журнал только выбранных объектов каждой цели', () => {
  const policy = { delivery: { strategy: 'plan', provider: 'artifact', target: 'main', targets: [{ id: 'stable', required: true }] } }
  const selected = shipment(policy, { checksum: abc, generation: 1 })
  const other = { ...selected, id: 'other', checksum: 'a'.repeat(64) }
  const stable = { ...selected, target: 'stable' }
  const check = patch => api.decide(dispatch(policy, [other, selected, { ...stable, ...patch }],
    { links: { plan: selected.id }, logs: { other: 'abc', m1: 'abc' } }))
  expect(check({}), 'READY')
  expect(check({ checksum: other.checksum }), 'BLOCKED', 'EVIDENCE_CHECKSUM')
  expect(check({ revoked: true }), 'BLOCKED')
})

function publication(policy) {
  const proof = { project: finished.project, plan: finished.id, generation: finished.generation,
    revision: api.decisionRevision(finished), policyDigest: api.decisionPolicyDigest(policy), source: 'ci',
    input: 'build', output: 'package', complete: true, observedAt: now, authorized: true, revoked: false,
    version: '1.2.0', status: 'READY' }
  return { release: { ...proof, id: 'release' }, deployment: { ...proof, id: 'deployment', environment: 'staging' } }
}

test('C04. Версия и среда обязательны для подтверждённых выпуска и развёртывания', () => {
  const policy = { acceptance: { require: ['release', 'deployment'] } }
  const check = facts => api.decide(closing(policy, facts))
  const bare = check({ release: { status: 'READY' }, deployment: { status: 'READY' } })
  assert.notEqual(bare.status, 'READY')
  const facts = publication(policy)
  expect(check(facts), 'READY')
  for (const key of ['release', 'deployment']) {
    const changed = patch => check({ ...facts, [key]: { ...facts[key], ...patch } })
    for (const patch of [{ generation: 2 }, { plan: 'foreign' }, { project: 'foreign' }, { revision: 'old' },
      { policyDigest: 'old' }, { revoked: true }, { replaced: true }, { superseded: true }, { expiresAt: now },
      { authorized: false }, { source: 'other' }, { version: '1.0' }]) expect(changed(patch), 'BLOCKED')
    for (const patch of [{ version: '' }, { source: undefined }, { observedAt: until }, { complete: false },
      { revoked: undefined }, { generation: undefined }, { checksum: abc }]) expect(changed(patch), 'UNKNOWN')
    const withLog = log => check({ ...facts, [key]: { ...facts[key], checksum: abc }, logs: { [key]: log } })
    expect(withLog('abc'), 'READY')
    expect(withLog('def'), 'BLOCKED')
  }
  expect(check({ ...facts, deployment: { ...facts.deployment, environment: '  ' } }), 'UNKNOWN')
})

test('C04. Один ID на одной цели не может скрыть отзыв или подменить запись в протоколе', () => {
  const policy = { delivery: { strategy: 'plan', provider: 'artifact', target: 'main' } }
  const record = shipment(policy, { checksum: abc, generation: 1 })
  const check = deliveries => api.decide(dispatch(policy, deliveries, { logs: { m1: 'abc' } }))
  const other = { ...record, units: ['A'], checksum: 'a'.repeat(64) }
  expect(check([other, record]), 'UNKNOWN')
  expect(check([{ ...other, revoked: true }, record]), 'BLOCKED')
  expect(check([{ ...record, unavailable: true, revoked: true }]), 'BLOCKED')
})

for (const condition of ['release', 'deployment']) test('C04. Нужен известный момент решения для ' + condition, () => {
  const policy = { acceptance: { require: [condition] } }
  const observedAt = '2099-01-01T00:00:00Z'
  const proof = { ...publication(policy)[condition], observedAt }
  const evaluate = (now, status = 'READY') => api.decide({
    ...closing(policy, { [condition]: { ...proof, status } }), now
  })
  for (const clock of [undefined, 'bad', now]) {
    expect(evaluate(clock), 'UNKNOWN')
    expect(evaluate(clock, 'BLOCKED'), 'BLOCKED')
  }
  expect(evaluate(observedAt), 'READY')
})

test('C04. Недоступность не отменяет известное истечение срока', () => {
  const policy = { delivery: { strategy: 'plan', provider: 'artifact', target: 'main' } }
  const delivery = expiresAt => dispatch(policy, [shipment(policy, {
    generation: 1, checksum: abc, unavailable: true, expiresAt
  })], { logs: { m1: 'abc' } })
  const requests = ['release', 'deployment'].map(condition => {
    const policy = { acceptance: { require: [condition] } }
    return expiresAt => closing(policy, {
      [condition]: { ...publication(policy)[condition], unavailable: true, expiresAt }
    })
  })
  for (const request of [delivery, ...requests]) {
    expect(api.decide(request(until)), 'UNKNOWN')
    const expired = api.decide(request(now))
    expect(expired, 'BLOCKED')
    assert.ok(expired.reasons.some(r => r.status === 'UNKNOWN'))
    assert.ok(expired.reasons.some(r => r.status === 'BLOCKED'))
  }
})

test('C05. Наблюдатель не может сам выбрать ID и отпечаток подтверждаемой операции', () => {
  const identity = { source: 'github', server: 'demo.example', project: plan.project }
  const policy = { coordination: { ...coordination, identity: identity.source, server: identity.server, humanOnly: true } }
  const proof = { id: actor.id, operationId: 'old', preview: 'a'.repeat(64), authorized: true, used: false,
    expiresAt: until, revoked: false }
  const request = { ...base, policy, actor: { ...actor, ...identity, authorized: true }, operationId: 'new',
    facts: { owner: { ...owner(), ...identity }, operationId: proof.operationId, preview: proof.preview, ownerConfirmation: proof } }
  expect(api.decide(request), 'UNKNOWN', 'OWNER_CONFIRMATION')
  expect(api.decide({ ...request, actor: { ...request.actor, kind: 'human' } }), 'READY')
  expect(api.decide({ ...request, actor: { ...request.actor, kind: 'agent' } }), 'BLOCKED', 'NOT_OWNER')
})

test('C08. Снятые задачи не скрывают результаты и не меняют порядок этапов', async () => {
  const { resultObligations } = await import('../../dist/kernel/decision/obligations.mjs')
  const units = [task('S', { kind: 'stage' }), task('A', { parent: 'S', retired: true, required: false }),
    task('T', { progress: 'done' })]
  const ctx = { ...closing({}), plan: { ...plan, units } }
  const required = resultObligations(ctx).results.map(r => r.id)
  assert.deepEqual(required.sort(), ['S', 'T'])
  expect(api.decide(ctx), 'BLOCKED', 'IMPLEMENTATION_PENDING')
  const start = { ...base, unit: 'T', plan: { ...plan, units: [...units.slice(0, 2), task('T')] } }
  const sequential = { execution: { order: 'sequential' } }
  expect(api.decide({ ...start, policy: sequential }), 'BLOCKED', 'ORDER')
  expect(api.decide({ ...start, policy: { execution: { order: 'parallel' } } }), 'READY')
  units[0].progress = 'done'
  expect(api.decide({ ...start, policy: sequential }), 'READY')
  expect(api.decide(ctx), 'READY')
  units[0].kind = 'group'
  expect(api.decide(ctx), 'BLOCKED', 'GROUP_EMPTY')
  assert.deepEqual(resultObligations(ctx).results.map(r => r.id), ['T'])
})

test('C08. Положительный факт слияния не разрешает общую поставку зависимых результатов', () => {
  const units = [...shipped.units, task('a', { parent: 'A', progress: 'done' }),
    task('G', { parent: 'B', kind: 'group' }), task('b', { parent: 'G', progress: 'done' })]
  const evaluate = (dependency, groups, execution) => {
    const policy = { delivery: { strategy: 'group', provider: 'git', target: 'main', groups }, execution }
    const plan = { ...shipped, units: units.map(u => u.id === 'b' ? { ...u, dependsOn: [dependency] } : u) }
    const revision = api.decisionRevision(plan)
    const deliveries = groups.map((group, i) => shipment(policy, { units: group, id: 'm' + i, revision }))
    const facts = { dependencies: { [dependency.id ?? dependency]: { merged: true, delivered: true } } }
    return api.decide({ ...dispatch(policy, deliveries, facts), plan })
  }
  for (const [dep, execution] of [[{ id: 'A', condition: 'merged' }], ['a', { dependency: 'delivered' }]]) {
    expect(evaluate(dep, [['A', 'B']], execution), 'BLOCKED', 'DELIVERY_CYCLE')
    expect(evaluate(dep, [['A'], ['B']], execution), 'READY')
  }
  expect(evaluate('a', [['A', 'B']]), 'READY')
})

const grouped = groups => ({ strategy: 'group', provider: 'git', target: 'main', groups })
const sequential = { order: 'sequential' }
const stage = (id, ...dependsOn) => task(id, { kind: 'stage', dependsOn })
const merged = id => ({ id, condition: 'merged' })
const optionalDelivery = task('b', { parent: 'B', required: false, dependsOn: [merged('D')] })

async function waitProject(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'planstage-cycle-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  execFileSync('git', ['init', '-q', root], { env })
  return root
}

async function applySetup(core, input) {
  const view = await core.preview(input)
  expect(view, 'READY')
  expect(await core.apply({ ...input, digest: view.digest, operationId: view.operationId }), 'READY')
}

function assessed(units, policy, action = 'complete') {
  const plan = { ...shipped, units: units.map(u => ({ ...u, progress: 'done' })) }
  const revision = api.decisionRevision(plan)
  const deliveries = policy.delivery?.groups?.map((group, i) => shipment(policy, { units: group, id: 'm' + i, revision }))
  const dependencies = Object.fromEntries(units.map(u => [u.id, { merged: true, delivered: true }]))
  return api.decide({ ...closing(policy, { deliveries, dependencies }), plan, action })
}

for (const { name, units, policy, control, code } of [
  {
    name: 'D03. Взаимное ожидание двух поставок',
    units: [stage('A', merged('C')), stage('B'), stage('C'), stage('D', merged('B'))],
    policy: { delivery: grouped([['A', 'B'], ['C', 'D']]) },
    control: { delivery: grouped([['A'], ['B'], ['C'], ['D']]) }, code: 'DELIVERY_CYCLE'
  },
  {
    name: 'D03. Явное ожидание поставки необязательной задачи',
    units: [stage('A', merged('b')), stage('D'), stage('B'), optionalDelivery],
    policy: { delivery: grouped([['A', 'D'], ['B']]) },
    control: { delivery: grouped([['A'], ['D'], ['B']]) }, code: 'DELIVERY_CYCLE'
  },
  {
    name: 'D05. Зависимость от следующей задачи',
    units: [task('A', { dependsOn: ['B'] }), task('B')],
    policy: { execution: sequential }, control: { execution: { order: 'parallel' } }, code: 'ORDER_CYCLE'
  },
  {
    name: 'D03+D05. Поставка ждёт последующий этап',
    units: [stage('A'), stage('B', merged('A')), stage('C')],
    policy: { execution: sequential, delivery: grouped([['A', 'C'], ['B']]) },
    control: { execution: { order: 'parallel' }, delivery: grouped([['A', 'C'], ['B']]) }, code: 'DELIVERY_CYCLE'
  }
]) {
  for (const action of ['create', 'activate', 'revise']) test(name + ' блокирует ' + action + ' до записи', async t => {
    const root = await waitProject(t)
    const core = createPlanStageCore({ root, policy })
    const create = { id: 'cycle', action: 'create', title: 'Порядок', units }
    let input = create
    if (action !== 'create') {
      const setup = action === 'activate' ? { ...create, action: 'propose' } :
        { ...create, units: units.map(u => ({ ...u, dependsOn: [] })) }
      await applySetup(core, setup)
      input = { id: create.id, action, ...(action === 'revise' && { reason: 'Зависимости', change: { units } }) }
    }
    const file = path.join(root, 'docs/plans/cycle.md')
    const before = action === 'create' ? null : await readFile(file)
    const view = await core.preview(input)
    expect(view, 'BLOCKED', code)
    const reason = view.reasons.find(r => r.code === code)
    assert.match(reason.message, /A.*B|B.*A/)
    if (action === 'create') {
      const valid = await createPlanStageCore({ root, policy: control }).preview(input)
      expect(valid, 'READY')
      expect(await core.apply({ ...input, operationId: valid.operationId, digest: valid.digest }), 'BLOCKED', code)
    }
    if (before) assert.deepEqual(await readFile(file), before)
    else await assert.rejects(readFile(file), { code: 'ENOENT' })
  })

  test(name + ' блокирует приёмку и закрытие даже при положительных фактах', () => {
    for (const action of ['accept', 'complete']) {
      expect(assessed(units, control, action), 'READY')
      expect(assessed(units, policy, action), 'BLOCKED', code)
    }
  })
}

test('D03+D05. Явное слияние задачи без обязательной поставки плана требует её завершения', async t => {
  const root = await waitProject(t)
  const delivery = { strategy: 'stage', provider: 'git', target: 'main' }
  const units = [stage('A', merged('b')), task('b', { required: false })]
  const input = { action: 'create', id: 'outside', title: 'Порядок', units }
  const policy = { execution: sequential, delivery }
  expect(await createPlanStageCore({ root, policy }).preview(input), 'BLOCKED', 'DELIVERY_CYCLE')
  expect(await createPlanStageCore({ root, policy: { delivery } }).preview(input), 'READY')
  expect(await createPlanStageCore({ root, policy: { execution: sequential } }).preview(input), 'READY')
  for (const action of ['accept', 'complete'])
    expect(assessed(units, policy, action), 'BLOCKED', 'DELIVERY_CYCLE')
})

test('D03. Ожидание этапа целиком не требует поставки необязательной задачи', async t => {
  const policy = { delivery: grouped([['A', 'D'], ['B']]) }
  const units = [stage('A', merged('B')), stage('D'), stage('B'), optionalDelivery]
  const core = createPlanStageCore({ root: await waitProject(t), policy })
  await applySetup(core, { action: 'create', id: 'whole', title: 'Этап', units })
  expect(assessed(units, policy), 'READY')
})

for (const order of ['sequential', 'parallel']) {
  test('D05. Необязательная задача не может подтвердить done в режиме ' + order, async t => {
    const policy = { execution: { order } }
    const core = createPlanStageCore({ root: await waitProject(t), policy })
    const units = [task('A', { required: false }), task('B', { dependsOn: ['A'] })]
    const input = { action: 'create', id: 'empty', title: 'Порядок', units }
    expect(await core.preview(input), 'BLOCKED', 'DEPENDENCY_INVALID')
    await applySetup(core, { ...input, action: 'propose' })
    expect(await core.preview({ action: 'activate', id: input.id }), 'BLOCKED', 'DEPENDENCY_INVALID')
    const external = [units[0], task('B', { dependsOn: [merged('A')] })]
    await applySetup(core, { ...input, id: 'external', units: external })
    expect(await core.preview({ action: 'revise', id: 'external', reason: 'Порядок', change: { units } }),
      'BLOCKED', 'DEPENDENCY_INVALID')
    for (const action of ['accept', 'complete']) {
      expect(assessed(units, policy, action), 'BLOCKED', 'DEPENDENCY_INVALID')
      expect(assessed(external, policy, action), 'READY')
      const aggregate = [{ ...units[0], kind: 'group' }, task('X', { parent: 'A' }), units[1]]
      expect(assessed(aggregate, policy, action), 'READY')
    }
  })
}

test('D05. Последовательный шаг не может ждать пустую обязательную группу после снятия задачи', async t => {
  const policy = { execution: sequential }
  const core = createPlanStageCore({ root: await waitProject(t), policy })
  const units = [task('G', { kind: 'group' }), task('B')]
  const input = { action: 'create', id: 'empty', title: 'Группа', units }
  expect(await core.preview(input), 'BLOCKED', 'GROUP_EMPTY')
  expect(await core.preview({ ...input, units: [{ ...units[0], required: false }, units[1]] }), 'READY')
  const child = task('X', { parent: 'G' })
  await applySetup(core, { ...input, units: [...units, child] })
  expect(await core.preview({ action: 'retire', id: input.id, unit: 'X', reason: 'Снятие' }), 'BLOCKED', 'GROUP_EMPTY')
  const optional = [...units, { ...child, required: false }]
  expect(await core.preview({ action: 'revise', id: input.id, reason: 'Состав', change: { units: optional } }),
    'BLOCKED', 'GROUP_EMPTY')
  for (const action of ['accept', 'complete']) {
    expect(assessed([...units, { ...child, retired: true }], policy, action), 'BLOCKED', 'GROUP_EMPTY')
    expect(assessed([...units, child], policy, action), 'READY')
  }
})

test('D03. Три поставки образуют цикл по условию проекта, явный done разрывает его', () => {
  const policy = { execution: { dependency: 'delivered' }, delivery: grouped([['A', 'B'], ['C', 'D'], ['E', 'F']]) }
  const units = [stage('A', 'C'), stage('B'), stage('C'), stage('D', 'E'), stage('E'), stage('F', 'B')]
  expect(assessed(units, policy), 'BLOCKED', 'DELIVERY_CYCLE')
  units[0] = stage('A', { id: 'C', condition: 'done' })
  expect(assessed(units, policy), 'READY')
})

test('D05. Порядок соседей учитывает обязательных потомков через необязательную группу', () => {
  const policy = { execution: sequential }
  const units = [stage('A'), task('G', { kind: 'group', parent: 'A', required: false }),
    task('a', { parent: 'G', dependsOn: ['b'] }), stage('B'), task('b', { parent: 'B' })]
  expect(assessed(units, policy), 'BLOCKED', 'ORDER_CYCLE')
  units[2].required = false
  expect(assessed(units, policy), 'READY')
  units[2].required = true
  units[0].required = false
  expect(assessed(units, policy), 'READY')
  units[0].required = true
  units[2].retired = true
  expect(assessed(units, policy), 'READY')
})

test('D05. При отключённой поставке конфликт порядка блокирует приёмку и не меняет применимость поставки', () => {
  const units = [task('A', { dependsOn: ['B'] }), task('B')]
  const policy = { execution: sequential, delivery: { strategy: 'none' } }
  const decision = api.deliveryDecision({ plan: { ...plan, units }, policy })
  expect(decision, 'READY')
  assert.equal(decision.applicable, false)
  expect(assessed(units, policy), 'BLOCKED', 'ORDER_CYCLE')
})

test('C08. Поставка этапа после снятия последнего ребёнка сохраняет покрытие', () => {
  const policy = { delivery: { strategy: 'stage', provider: 'git', target: 'main' } }
  const plan = { ...shipped, units: [shipped.units[0], task('a', { parent: 'A', required: false, retired: true })] }
  const proof = shipment(policy, { units: ['A'], revision: api.decisionRevision(plan) })
  expect(api.decide({ ...dispatch(policy, [proof]), plan }), 'READY')
})

test('C08. Файловый резерв включает только действующих потомков при условной записи', () => {
  const units = [task('S', { kind: 'stage', paths: ['a.js'] }),
    task('G', { kind: 'group', parent: 'S', paths: ['docs'] }),
    task('A', { parent: 'G', paths: ['src/./b.js', 'a.js'] }),
    task('old', { parent: 'S', paths: ['c.js'], retired: true, required: false }),
    task('B', { paths: ['src'] }), task('C', { paths: ['c.js'] })]
  const input = { ...claim, plan: { ...plan, units }, unit: 'S' }
  const first = api.registerAssignment(input)
  expect(first, 'READY')
  const other = { ...input, unit: 'B', actor: { ...actor, id: 'bob' }, operationId: 'take-2',
    expectedVersion: 1, facts: { registry: first.registry } }
  expect(api.registerAssignment(other), 'BLOCKED', 'PATH_BUSY')
  const prior = { ...first.registry, entries: [{ ...first.registry.entries[0], paths: ['a.js'] }] }
  expect(api.registerAssignment({ ...other, facts: { registry: prior } }), 'BLOCKED', 'PATH_BUSY')
  assert.deepEqual(first.registry.entries[0].paths, ['a.js', 'docs', 'src/b.js'])
  assert.equal(first.registry.entries.length, 1)
  expect(api.registerAssignment({ ...other, unit: 'C' }), 'READY')
})

test('C08. Область родителя не заменяет неизвестную область обязательного потомка', () => {
  const units = [task('S', { kind: 'stage', paths: ['a.js'] }), task('A', { parent: 'S' })]
  const input = { ...claim, plan: { ...plan, units }, unit: 'S' }
  expect(api.registerAssignment(input), 'UNKNOWN', 'PATHS_UNKNOWN')
  const entry = { project: plan.project, plan: plan.id, generation: plan.generation, unit: 'S', actor: actor.id,
    workspace: actor.workspace, paths: ['a.js'], revision: api.decisionRevision(input.plan),
    policyDigest: api.decisionPolicyDigest(input.policy) }
  const facts = { registry: { version: 1, entries: [entry] } }
  expect(api.decide({ ...input, action: 'implement', facts }), 'UNKNOWN', 'PATHS_UNKNOWN')
  delete units[0].paths
  units[1].paths = ['b.js']
  expect(api.registerAssignment(input), 'READY')
})

test('C08. После снятия A необязательная O не определяет область S и порядок T', () => {
  const units = [task('S', { kind: 'stage' }), task('A', { parent: 'S', retired: true, required: false }),
    task('O', { parent: 'S', required: false, paths: ['o.js'] }), task('T')]
  const plan = { ...shipped, units }
  expect(api.registerAssignment({ ...claim, unit: 'S', plan }), 'UNKNOWN', 'PATHS_UNKNOWN')
  const start = { ...base, unit: 'T', plan, policy: { execution: { order: 'sequential' } } }
  expect(api.decide(start), 'BLOCKED', 'ORDER')
  units[0].progress = 'done'
  expect(api.decide(start), 'READY')
  const policy = { delivery: { strategy: 'stage', provider: 'git', target: 'main' } }
  plan.units = units.slice(0, 3)
  const proof = shipment(policy, { units: ['S'], revision: api.decisionRevision(plan) })
  expect(api.decide({ ...dispatch(policy, [proof]), plan }), 'READY')
})

test('C08. Sequential пропускает снятого соседа даже без признака required', () => {
  const units = [task('A', { retired: true }), task('T')]
  expect(api.decide({ ...base, plan: { ...plan, units }, unit: 'T', policy: { execution: { order: 'sequential' } } }), 'READY')
})

test('C08. Активация черновика со связью на снятого родителя или зависимость запрещена', async () => {
  const { advance } = await import('../../dist/kernel/lifecycle.mjs')
  for (const link of [{ parent: 'S' }, { dependsOn: ['S'] }]) {
    const units = [task('S', { kind: 'stage', retired: true, required: false }), task('T', link)]
    expect(advance({ ...plan, status: 'draft', units }, { action: 'activate' }, actor, {}), 'BLOCKED', 'UNIT_RETIRED')
  }
})

test('C10. Отсрочку дают ответственному в пределах действующего решения', () => {
  const policy = { acceptance: { require: ['verification'], exceptions: { verification: ['defer'] } } }
  const exception = signed(policy, { condition: 'verification', kind: 'defer', reason: 'Delayed',
    responsible: 'alice', followUp: 'P2', expiresAt: until })
  const check = patch => api.decide(closing(policy, { verification: { status: 'BLOCKED' },
    exceptions: [{ ...exception, ...patch }] }))
  expect(check({}), 'READY')
  for (const patch of [{ responsible: undefined }, { responsible: ' ' }, { followUp: ' ' }, { revoked: true },
    { authorized: undefined }, { stale: true }, { unavailable: true }, { superseded: true },
    { generation: 2 }, { plan: 'other' }, { project: 'other' }, { condition: 'other' }, { expiresAt: now },
    { scope: { kind: 'plan', id: plan.id }, subject: 'A' }]) {
    assert.equal(check(patch).status, 'BLOCKED', JSON.stringify(patch))
  }
})
