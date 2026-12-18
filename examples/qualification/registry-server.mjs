// Одноразовый сервер только для локального испытания. Один процесс владеет файлом.
import {createServer} from 'node:http'
import {service} from './registry-service.mjs'

if (!process.send) throw Error('Запустите стенд через tests/qualification/run.mjs')
const [entry,file,scenario] = process.argv.slice(2)
const run = await service(await import(entry),file,scenario)
let auth, revoked = false, disconnect = false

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
    const response = await run(id, request, revoked, disconnect)
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(response))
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
