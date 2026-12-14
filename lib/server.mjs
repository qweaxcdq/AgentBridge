import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readJson } from './network.mjs'
import { callTool } from './mcp.mjs'
import { makePatch } from './patch.mjs'

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/mark.svg', ['mark.svg', 'image/svg+xml']]
])

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

function server(handler) {
  return createServer({ requestTimeout: 10000, headersTimeout: 8000 }, (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'")
    handler(req, res).catch(err => json(res, 400, { error: err instanceof SyntaxError ? '잘못된 JSON' : '요청을 확인하세요.' }))
  })
}

function peerServer(bridge) {
  const { net, store } = bridge
  return server(async (req, res) => {
    function deny() { json(res, 403, { error: '연결이 허용되지 않았습니다.' }) }
    if (req.method !== 'POST' || req.url !== '/bridge/v1' || req.headers.origin
        || req.headers['content-type'] !== 'application/json'
        || (net.demoKey && req.headers['x-demo-key'] !== net.demoKey)) return deny()
    const data = await readJson(req)
    const peer = net.peers.find(p => p.ip === req.socket.remoteAddress && p.id === data.from)
    if (!peer || data.to !== net.self.id || !store.allowed(peer.id)) return deny()
    let reply
    try { reply = bridge.receive(peer.id, data) }
    catch { reply = { error: '작업 확인 실패' } }
    json(res, 200, { ...reply, from: net.self.id, to: peer.id })
  })
}

function localServer(bridge, keys) {
  const { net, options, store } = bridge
  return server(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort
    const origin = req.headers.origin
    if (req.headers.host !== host || (origin && origin !== 'http://' + host)) {
      return json(res, 403, { error: '로컬 주소와 포트를 확인하세요.' })
    }
    if (req.method === 'GET' && assets.has(req.url)) {
      const [file, type] = assets.get(req.url)
      const bytes = await readFile(new URL('../web/' + file, import.meta.url))
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(bytes)
    }
    const tool = req.url === '/tools'
    if (req.method !== 'POST' || (req.url !== '/api' && !tool)
        || req.headers['content-type'] !== 'application/json'
        || req.headers['x-bridge'] !== (tool ? keys.mcp : keys.admin)) {
      return json(res, 403, { error: '실행 터미널에 표시된 전체 주소로 다시 접속하세요.' })
    }
    const data = await readJson(req)
    try {
      if (tool) return json(res, 200, callTool(bridge, data.name, data.args || {}))
      if (data.op === 'state') {
        return json(res, 200, {
          self: { ...net.self, skills: options.skills }, peers: bridge.peers(), error: net.error, agent: options.agent, auto: options.auto,
          otherPort: options.otherPort, demo: Boolean(net.demoKey), tasks: store.visible()
        })
      }
      if (data.op === 'permit' && typeof data.id === 'string' && typeof data.allow === 'boolean') {
        bridge.permit(data.id, data.allow)
        return json(res, 200, { ok: true })
      }
      if (data.op === 'send') return json(res, 200, bridge.send(data))
      if (data.op === 'startGoal' && data.example === true) {
        data.files = await Promise.all(['view.mjs','server.mjs'].map(async name => ({
          name, text: await readFile(new URL('../examples/login/' + name, import.meta.url), 'utf8')
        })))
      } else if (data.op === 'startGoal' && data.files && (options.agent === 'demo' || bridge.links.get(data.peer)?.agent === 'demo')) {
        throw new Error('데모 에이전트는 제공된 로그인 예제 파일만 처리합니다.')
      }
      if (data.op === 'patch' && typeof data.id === 'string') {
        const goal = store.task(data.id)
        if (goal?.direction !== 'goal' || goal.state !== 'done') throw new Error('완료된 파일 협업을 선택하세요.')
        const { files } = store.plan(goal.id)
        if (!files) throw new Error('파일 없는 협업입니다.')
        return json(res, 200, { patch: makePatch(files) })
      }
      if (['startGoal','resumeGoal','shareStep','answerStep','stopGoal'].includes(data.op)) {
        return json(res, 200, bridge.goal(data))
      }
      if (['approve','reject','publish'].includes(data.op) && typeof data.id === 'string') {
        return json(res, 200, bridge.decide(data.id, data.op, data.result))
      }
      json(res, 400, { error: '지원하지 않는 요청입니다.' })
    } catch (err) {
      json(res, 400, { error: err.code ? '입력을 확인하세요.' : err.message })
    }
  })
}

export function secret() { return randomBytes(32).toString('base64url') }

export async function serve(bridge, uiPort, keys, pollMs = 1600) {
  const { net } = bridge
  const local = localServer(bridge, keys)
  const remote = peerServer(bridge)
  let poll, refresh
  function close() {
    clearInterval(poll)
    clearInterval(refresh)
    for (const s of [local, remote]) {
      s.close()
      s.closeAllConnections()
    }
    bridge.close()
  }
  try {
    remote.listen(net.self.port, net.self.ip)
    await once(remote, 'listening')
    net.self.port = remote.address().port
    bridge.store.recover()
    local.listen(uiPort, '127.0.0.1')
    await once(local, 'listening')
    if (pollMs) poll = setInterval(() => bridge.tick(), pollMs)
    if (net.refresh) refresh = setInterval(() => net.refresh(), 10000)
    return { port: local.address().port, close }
  } catch (err) { close(); throw err }
}
