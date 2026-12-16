import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { coreDecision, corePlanning, createPlanStageCore } from '../../dist/index.js'
import { codeBlocks } from '../helpers/doc-examples.mjs'

function example(page, name) {
  const path = `docs/core-${page}.ru.md`
  const blocks = codeBlocks(path, 'js').filter(js => js.includes(`export function ${name}(`))
  assert.equal(blocks.length, 1, `${path} · ${name}`)
  // Подставляем только публичные входы собранного пакета. В примерах нет доступа к загрузчику модулей.
  const source = blocks[0].replace(/^import (\{[^}]+\}) from 'planstage'/, 'const $1 = planstage')
    .replace('export function ', 'function ')
  return new Script(source + '\n' + name, { filename: path }).runInNewContext({
    planstage: { coreDecision, corePlanning, createPlanStageCore }
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'planstage-docs-core-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  return root
}

const ready = value => {
  assert.equal(value.status, 'READY', JSON.stringify(value.reasons))
  return value
}
function denied(value, status, code) {
  assert.equal(value.status, status)
  assert.ok(value.reasons.some(r => r.code === code), JSON.stringify(value.reasons))
}
const actor = { id: 'alice', source: 'local' }
const create = { action: 'create', id: 'timer', goal: '60 секунд',
  units: [{ id: 'A', kind: 'stage', title: 'Таймер', paths: ['src/timer'] }] }
async function change(api, action) {
  const input = { id: create.id, ...action }
  const { operationId, digest } = ready(await api.preview(input))
  return ready(await api.apply({ ...input, operationId, digest }))
}

test('Core · независимое подтверждение воспроизводит предмет и файлы текущего протокола', async t => {
  const api = createPlanStageCore({ root: project(t) })
  await change(api, create)
  await change(api, { action: 'finish', unit: 'A' })
  const { plan, receipt } = await change(api, { action: 'complete' })
  const checksum = coreDecision.decisionPolicyDigest(receipt)
  const verify = proof => coreDecision.verifyClosure({ plan, receipt, checksum, proof, requireIndependent: true })
  const short = { checksum, id: 'outside', authorized: true, independent: true, reproduced: true, revoked: false }
  denied(verify(short), 'UNKNOWN', 'CLOSURE_SUBJECT')
  const closureProof = example('decisions', 'closureProof')
  // Имитируем данные внешней сверки. В проверяемую функцию не передаём локальный протокол.
  const reproduced = structuredClone(receipt)
  ready(verify(closureProof(short, reproduced)))
  reproduced.files[0].after = 'a'.repeat(64)
  denied(verify(closureProof(short, reproduced)), 'BLOCKED', 'CLOSURE_SUBJECT')
})

test('Core · приёмка требует полных свидетельств выпуска и развёртывания одной версии', async t => {
  const policy = { acceptance: { require: ['release', 'deployment'] } }
  const api = createPlanStageCore({ root: project(t), policy })
  await change(api, create)
  const { plan } = await change(api, { action: 'finish', unit: 'A' })
  const now = '2026-03-10T12:00:00Z'
  const check = facts => coreDecision.assessmentDecision({ plan, policy, action: 'complete', actor, now, facts })
  const bare = { status: 'READY' }
  denied(check({ release: bare, deployment: bare }), 'UNKNOWN', 'PUBLICATION_INCOMPLETE')
  const publications = example('decisions', 'publications')
  const { release, deployment } = publications(plan, policy)
  ready(check({ release, deployment }))
  denied(check({ release, deployment: { ...deployment, environment: undefined } }), 'UNKNOWN', 'PUBLICATION_INCOMPLETE')
  denied(check({ release, deployment: { ...deployment, version: '2.0.0' } }), 'BLOCKED', 'DEPLOYMENT_VERSION')
})

test('Core · прямой и прикладной API находят правило у одного внешнего клиента', async t => {
  const root = project(t)
  const rule = { id: 'timer', area: 'session', text: '60 секунд' }
  const clients = { main: { search: ({ query }) => query === 'timer' ? [rule] : [] } }
  const sources = { main: { type: 'external', write: true } }
  const query = { source: 'main', query: 'timer' }
  const search = api => api.read({ action: 'explore', query: query.query })
  assert.deepEqual((await search(createPlanStageCore({ root, sources, clients }))).unavailable, ['main'])
  denied(await corePlanning.createRequirements({ root, sources, requirementClients: clients }).search(query),
    'UNKNOWN', 'SOURCE_UNAVAILABLE')
  const connectRules = example('planning', 'connectRules')
  const { direct, api } = connectRules(root, clients.main)
  assert.deepEqual(ready(await direct.search(query)).matches, [rule])
  const result = ready(await search(api))
  assert.deepEqual(result.unavailable, [])
  assert.deepEqual(result.rules.map(({ source, id, text }) => [source, id, text]), [['main', rule.id, rule.text]])
})

test('Core · владелец выбирает следующий просмотр с учётом обязательного резерва', async t => {
  const { plan } = await change(createPlanStageCore({ root: project(t) }), create)
  const owner = { id: actor.id, generation: plan.generation, revision: coreDecision.decisionRevision(plan) }
  const nextPreview = example('clients', 'nextPreview')
  for (const exclusivity of ['none', 'advisory', 'stage', 'task', 'files']) {
    const policy = { coordination: { mode: 'single-owner', registry: 'local', exclusivity } }
    const input = { plan, actor, policy, action: 'implement', unit: 'A', facts: { owner, registry: { version: 0, entries: [] } } }
    const result = coreDecision.decide(input)
    if (['none', 'advisory'].includes(exclusivity)) {
      assert.equal(nextPreview(ready(result)), 'begin')
    } else {
      denied(result, 'BLOCKED', 'CLAIM_REQUIRED')
      assert.equal(nextPreview(result), 'claim')
      const { registry } = ready(coreDecision.registerAssignment({ ...input, action: 'claim', expectedVersion: 0, operationId: 'reserve' }))
      assert.equal(nextPreview(ready(coreDecision.decide({ ...input, facts: { owner, registry } }))), 'begin')
    }
    assert.equal(nextPreview(coreDecision.decide({ ...input, facts: { owner } })), null)
  }
})

test('Core Desktop · открытие, отправка и запись черновика требуют разных подтверждений', async t => {
  const root = project(t)
  const desktop = {
    probe: () => ({ profileHash: 'local', permissions: 'desktop-current',
      canOpen: true, canDiscuss: true, canImplement: true, canPlan: true }),
    read: id => ({ id, cwd: root, status: { type: 'idle' } }),
    queue: () => ({ data: [], nextCursor: null }),
    turns: () => ({ data: [{ id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', status: 'completed', completedAt: 1 }], nextCursor: null }),
    confirmIntent: (thread, intent) => thread === 'bound' && intent === expectedIntent,
    open: () => {}, lookup: () => ({ status: 'UNKNOWN' }), enqueue: () => ({ queueId: 'one' })
  }
  let expectedIntent
  const review = { id: 'bob', subject: 'plan', source: 'user', authorized: true, type: 'architecture',
    decision: 'approved', independent: true, generation: 1 }
  const api = createPlanStageCore({ root, desktop, actor, observe: ({ plan }) =>
    plan.id === 'alarm' ? { authors: [actor.id], reviews: [review] } : {} })
  await change(api, create)
  const requests = example('clients', 'desktopRequests')('bound')
  const confirm = example('clients', 'confirmedDesktop')
  denied(await api.tools(requests.plan), 'BLOCKED', 'PLANNING_BINDING_REQUIRED')
  for (const key of ['open', 'discuss', 'execute', 'bind', 'plan']) {
    expectedIntent = key === 'discuss' ? 'discuss' : 'implement'
    const request = requests[key]
    if (key === 'plan') {
      denied(await api.tools({ ...request, candidate: undefined }), 'BLOCKED', 'DESKTOP_CANDIDATE_REQUIRED')
      const { decision } = await api.preview({ ...request.candidate, id: request.id, action: 'propose' })
      Object.assign(review, { revision: decision.revision, policyDigest: decision.policyDigest })
    }
    const view = ready(await api.tools(request))
    const consent = { preview: view.digest, permissions: true, design: view.designDigest, text: view.textDigest }
    assert.equal(confirm(request, view, { ...consent, preview: 'other' }), null)
    if (key !== 'open') assert.equal(confirm(request, view, { ...consent, permissions: false }), null)
    if (key === 'plan') {
      assert.equal(confirm(request, view, { ...consent, design: 'other' }), null)
      assert.equal(confirm(request, view, { ...consent, text: 'other' }), null)
    }
    const apply = confirm(request, view, consent)
    if (key === 'open') assert.equal(apply.acceptDesktopPermissions, undefined)
    else denied(await api.tools({ ...apply, acceptDesktopPermissions: false }), 'BLOCKED', 'CODEX_PERMISSIONS_REQUIRED')
    if (key === 'plan') {
      denied(await api.tools({ ...apply, acceptDesign: undefined }), 'BLOCKED', 'DESIGN_CONFIRMATION_REQUIRED')
      denied(await api.tools({ ...apply, acceptText: undefined }), 'BLOCKED', 'TEXT_CONFIRMATION_REQUIRED')
    }
    const result = ready(await api.tools(apply))
    if (key === 'plan') assert.equal(result.plan.status, 'draft')
    if (key === 'discuss' || key === 'execute') assert.equal(result.outcome.queueId, 'one')
  }
})
