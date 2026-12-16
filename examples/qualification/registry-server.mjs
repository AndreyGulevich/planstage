// Одноразовый сервер только для локального испытания. Один процесс владеет файлом.
import {createServer} from 'node:http'
import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs'

if (!process.send) throw Error('Запустите стенд через tests/qualification/run.mjs')
const [entry, file, scenario] = process.argv.slice(2)
const {coreDecision} = await import(entry)
const task = (id, path) => ({id, paths: [path], kind: 'task', title: id, criterion: 'passes', progress: 'pending'})
const plan = {version: 5, project: 'demo', id: 'P', generation: 1, title: 'Trial', goal: 'Test',
  status: 'active', units: [task('A', 'src/a'), task('B', scenario === 'path' ? 'src/a/file' : 'src/b')],
  checks: [], documents: {}, requirements: []}
const policy = {coordination: {mode: 'self', identity: 'local', registry: 'shared',
  exclusivity: 'files', limit: scenario === 'slot' ? 1 : 2}}
let auth, revoked = false, disconnect = false
let registry = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {version: 0, entries: []}

const server = createServer(async (req, res) => {
  const id = Object.keys(auth).find(key => req.headers.authorization === 'Bearer ' + auth[key])
  if (!id || req.method !== 'POST' || req.url !== '/registry') return res.writeHead(403).end()
  try {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += chunk
      if (body.length > 16384) return res.writeHead(413).end()
    }
    const request = JSON.parse(body)
    const context = {plan, policy, actor: {id, source: 'local'}, facts: {permissions: {readAssignment: !revoked}}}
    // До фиксации нет await. Владелец файла записывает снимок и журнал одним переименованием.
    const result = coreDecision.registryRequest({request, scope: 'demo', registry, context})
    if (result.registry) {
      writeFileSync(file + '.new', JSON.stringify(result.registry), {mode: 0o600, flush: true})
      renameSync(file + '.new', file)
      registry = result.registry
      if (disconnect) process.exit(0)
    }
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(result.response))
  } catch {
    res.writeHead(500).end()
  }
})

// Сбои задаёт родительский процесс. HTTP-клиентам этот канал недоступен.
process.on('disconnect', () => process.exit(0))
process.on('message', message => {
  if (message.auth) {
    auth = message.auth
    server.listen(0, '127.0.0.1', () => process.send({port: server.address().port}))
  } else {
    if (message.kind === 'disconnect') disconnect = true
    if (message.kind === 'revoke') revoked = true
    process.send({ack: message.kind})
  }
})
