// Из корня после npm run build
// node tests/qualification/run.mjs services "$PWD/examples/qualification/registry.mjs"
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {preparePackage} from '../../tests/helpers/package-fixture.mjs'
import {runServiceTrial} from '../../tests/qualification/services.mjs'
import {trialExitCode} from '../../tests/qualification/run.mjs'

const scenarios = ['path', 'slot', 'lost-reply']

async function openServer(candidate, file, scenario) {
  const auth = {alice: randomUUID(), bob: randomUUID()}
  const entry = pathToFileURL(join(candidate, 'dist/index.js')).href
  let child, stopped, address
  async function send(message) {
    const current = child
    return new Promise((resolve, reject) => {
      const fail = () => finish(null)
      const timer = setTimeout(fail, 30000)
      function finish(result) {
        clearTimeout(timer)
        current.off('exit', fail)
        current.off('message', finish)
        if (result) resolve(result)
        else reject(Error('Служба не ответила'))
      }
      current.once('exit', fail)
      current.once('message', finish)
      current.send(message, error => { if (error) fail() })
    })
  }
  async function close() {
    if (child?.exitCode === null && child.signalCode === null) child.kill()
    await stopped
  }
  async function restart() {
    await close()
    child = fork(new URL('./registry-server.mjs', import.meta.url), [entry, file, scenario], {
      execArgv: [], env: {PATH: process.env.PATH}, stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
    stopped = new Promise(done => child.once('close', done))
    child.once('error', () => child.kill())
    try {
      const {port} = await send({auth})
      address = 'http://127.0.0.1:' + port + '/registry'
    } catch (error) {
      await close()
      throw error
    }
  }
  await restart()
  return {
    scope: 'demo', auth, get address() { return address },
    async transport({auth, request}) {
      // После перезапуска порт меняется. Адрес принадлежит только нашему дочернему процессу.
      if (!child.connected) throw Error('Служба остановлена')
      const result = await fetch(address, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: {authorization: 'Bearer ' + auth, 'content-type': 'application/json'}, body: JSON.stringify(request)})
      if (!result.ok) throw Error('Нет ответа реестра')
      return result.json()
    },
    effects: () => JSON.parse(readFileSync(file, 'utf8')).state.registry.version,
    interrupt: kind => send({kind}), restart, close
  }
}

export function createTrial(name) {
  if (name !== 'services') throw Error('Нужен сценарий services')
  const dir = mkdtempSync(join(tmpdir(), 'planstage-registry-'))
  process.once('exit', () => rmSync(dir, {recursive: true, force: true}))
  const {sha256} = preparePackage(resolve(import.meta.dirname, '../..'), dir)
  const candidate = join(dir, 'node_modules/planstage')
  const targets = Object.fromEntries(scenarios.map(s => [s, [join(dir, s)]]))
  const allow = scenarios.flatMap(s => ['claim', 'restart', 'revoke', ...(s === 'lost-reply' ? ['disconnect'] : [])]
    .map(effect => ({effect, target: targets[s][0], disposable: true})))
  return {
    candidate, packageDigest: sha256, environment: 'local-http', allow,
    registry: {targets, open(scenario, [file]) {
      if (scenarios.includes(scenario) && file === join(dir, scenario)) {
        mkdirSync(file)
        return openServer(candidate, join(file,'state.json'), scenario)
      }
    }},
    fault: (kind, adapter) => kind === 'restart' ? adapter.restart() : adapter.interrupt(kind)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const trial = createTrial('services')
  const cases = await runServiceTrial(trial)
  const selected = cases.filter(row => scenarios.includes(row.scenario))
  const complete = scenarios.every(s => selected.filter(row => row.scenario === s).length === 1)
  console.log('Локальный реестр HTTP · SHA-256', trial.packageDigest)
  for (const row of selected) console.log(row.scenario, row.actual, '· записей', row.effects, ...new Set([...row.reasons, ...row.limitations]))
  console.log('Вне этой проверки осталось сценариев служб', cases.length - selected.length)
  process.exitCode = complete ? trialExitCode(selected) : 2
}
