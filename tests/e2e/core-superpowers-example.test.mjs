import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPlanStageCore } from 'planstage'
import { connectDesign } from '../../examples/core/superpowers/design.mjs'

const example = new URL('../../examples/core/superpowers/', import.meta.url)
const proposal = JSON.parse(readFileSync(new URL('plan.json', example), 'utf8'))
const { id } = proposal
const activate = { action: 'activate', id }
const begin = { action: 'begin', id, unit: 'T-01' }

function ready(result) {
  assert.equal(result.status, 'READY', JSON.stringify(result.reasons))
  return result
}

function needsDesign(result) {
  assert.equal(result.status, 'BLOCKED')
  assert.ok(result.reasons.some(r => r.code === 'PLANNING_APPROVAL' && r.id === 'design'),
    JSON.stringify(result.reasons))
}

async function change(api, input) {
  const { operationId, digest } = ready(await api.preview(input))
  return ready(await api.apply({ ...input, operationId, digest }))
}

async function draft(t) {
  const root = mkdtempSync(join(tmpdir(), 'planstage-superpowers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  mkdirSync(join(root, '.planstage'))
  copyFileSync(new URL('core.yaml', example), join(root, '.planstage/core.yaml'))
  const api = createPlanStageCore({ root })
  await change(api, { ...proposal, action: 'propose' })
  return { root, api }
}

test('Superpowers · заполненный черновик и ревью документа оставляют согласование design открытым', async t => {
  const { api } = await draft(t)
  const { plan, nextNodes, planning } = ready(await api.read({ action: 'continue', id }))
  assert.equal(plan.status, 'draft')
  assert.equal(plan.schema, 'standard')
  assert.equal(plan.workflow, 'superpowers')
  assert.equal(plan.type, 'feature')
  assert.deepEqual(nextNodes.map(node => node.id), ['design'])
  needsDesign(planning)
  await change(api, { action: 'review', id, subject: { kind: 'document', id: 'design' }, decision: 'approved' })
  const status = ready(await api.read({ action: 'status', id }))
  assert.equal(status.reviews[0].decision, 'approved')
  needsDesign(await api.preview(activate))
})

test('Superpowers · согласование позволяет активировать план, после revise нужна новая редакция', async t => {
  const { root, api } = await draft(t)
  const { plan, planning } = ready(await api.read({ action: 'status', id }))
  const old = planning.nodes.find(node => node.id === 'design')
  const key = { project: plan.project, plan: id, generation: plan.generation, node: 'design' }
  const decisions = [{ ...key, revision: old.revision, reviewer: 'alice',
    authorized: true, approved: true, revoked: false }]
  const open = () => connectDesign(root, () => decisions.at(-1))
  const connected = open()
  await change(connected, activate)
  const detached = await createPlanStageCore({ root }).read({ action: 'status', id })
  assert.equal(detached.status, 'UNKNOWN')
  assert.equal(detached.reasons[0].code, 'TRUSTED_POLICY_REQUIRED')
  ready(await open().preview(begin))
  const snapshot = ready(await connected.read({ action: 'status', id }))
  const documents = { ...snapshot.plan.documents,
    options: snapshot.plan.documents.options + ' Возможен повтор при возврате сети.' }
  await change(connected, { action: 'revise', id, expectedRevision: snapshot.revisions.files,
    reason: 'Рассмотрим ещё один способ восстановления поиска', change: { documents } })
  needsDesign(await connected.preview(begin))
  const revised = ready(await connected.read({ action: 'continue', id }))
  const current = revised.planning.nodes.find(node => node.id === 'design')
  assert.deepEqual(revised.plan.documents, documents)
  assert.notEqual(current.revision, old.revision)
  assert.equal(current.approved, false)
  decisions.push({ ...key, revision: current.revision, reviewer: 'bob',
    authorized: true, approved: true, revoked: false })
  const resumed = open()
  for (const unit of ['T-01', 'T-02']) {
    await change(resumed, { action: 'begin', id, unit })
    await change(resumed, { action: 'finish', id, unit })
  }
  const completed = await change(resumed, { action: 'complete', id })
  assert.equal(completed.plan.status, 'completed')
  assert.equal(completed.receipt.plan, id)
})

test('Superpowers · чужое, отозванное или недоступное согласование не разрешает запись', async t => {
  const { root, api } = await draft(t)
  const { plan, nextNodes } = ready(await api.read({ action: 'continue', id }))
  const key = { project: plan.project, plan: id, generation: plan.generation, node: 'design' }
  const decision = { ...key, revision: nextNodes[0].revision,
    reviewer: 'alice', authorized: true, approved: true, revoked: false }
  let record = null
  const connected = connectDesign(root, async scope => {
    assert.deepEqual(scope, key)
    return record
  })
  needsDesign(await connected.preview(activate))
  for (const wrong of [{ project: 'other' }, { plan: 'other' }, { generation: 2 }, { node: 'options' },
    { authorized: false }, { reviewer: '' }, { approved: false }, { revoked: true }]) {
    record = { ...decision, ...wrong }
    needsDesign(await connected.preview(activate))
  }
  record = decision
  const { operationId, digest } = ready(await connected.preview(activate))
  record = { ...decision, revoked: true }
  needsDesign(await connected.apply({ ...activate, operationId, digest }))
  assert.equal(ready(await connected.read({ action: 'status', id })).plan.status, 'draft')
  const offline = connectDesign(root, () => { throw Error('offline') })
  assert.equal((await offline.preview(activate)).status, 'UNKNOWN')
})

test('Superpowers · практикум разделяет согласие с решением и запись активации', () => {
  const demo = answers => JSON.parse(execFileSync(process.execPath, ['examples/core/superpowers/demo.mjs'], {
    input: answers, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
  }))
  assert.deepEqual(demo('записать\n'), { plan: 'draft', planning: 'BLOCKED' })
  assert.deepEqual(demo('записать\nсогласовать\nнет\n'), { plan: 'draft', planning: 'READY' })
  assert.deepEqual(demo('записать\nсогласовать\nзаписать\n'), { plan: 'active', planning: 'READY' })
})
