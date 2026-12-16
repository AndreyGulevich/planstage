import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { connectDesign } from './design.mjs'

const input = createInterface({ input: process.stdin })
const answers = input[Symbol.asyncIterator]()
async function confirm(question, word) {
  console.error(`${question} Для подтверждения введите «${word}».`)
  return (await answers.next()).value === word
}

function ready(result) {
  if (result.status !== 'READY') throw Error(JSON.stringify(result.reasons))
  return result
}

async function save(api, request) {
  const { operationId, digest, plan, changes } = ready(await api.preview(request))
  console.error(JSON.stringify({ operationId, digest, plan, changes }, null, 2))
  if (!await confirm(`Записать ${request.action} во временный проект?`, 'записать')) return false
  ready(await api.apply({ ...request, operationId, digest }))
  return true
}

async function demo(root) {
  execFileSync('git', ['init', '-q', root])
  mkdirSync(join(root, '.planstage'))
  copyFileSync(new URL('core.yaml', import.meta.url), join(root, '.planstage/core.yaml'))
  const proposal = JSON.parse(readFileSync(new URL('plan.json', import.meta.url), 'utf8'))
  const { id } = proposal
  // Только для практикума. Один участник, решение хранится до выхода из программы.
  let decision = null
  const api = connectDesign(root, () => decision)
  if (!await save(api, { ...proposal, action: 'propose' })) return { plan: null }
  const { plan, planning } = ready(await api.read({ action: 'continue', id }))
  const pending = planning.reasons.find(r => r.code === 'PLANNING_APPROVAL' && r.id === 'design')
  if (!pending) throw Error('Узел design не ожидает решения')
  const subject = { project: plan.project, plan: id, generation: plan.generation, node: 'design',
    revision: pending.revision }
  console.error(JSON.stringify({ ...subject, goal: plan.goal, documents: plan.documents }, null, 2))
  if (await confirm('Согласовать именно эту редакцию design?', 'согласовать')) {
    decision = { ...subject, reviewer: 'demo', authorized: true, approved: true, revoked: false }
    await save(api, { action: 'activate', id })
  }
  const current = ready(await api.read({ action: 'status', id }))
  return { plan: current.plan.status, planning: current.planning.status }
}

const root = mkdtempSync(join(tmpdir(), 'planstage-superpowers-demo-'))
try {
  console.log(JSON.stringify(await demo(root)))
} finally {
  input.close()
  rmSync(root, { recursive: true, force: true })
}
