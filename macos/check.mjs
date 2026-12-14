// Run with dist/AgentBridge.app/Contents/MacOS/node macos/check.mjs
import assert from 'node:assert/strict'
import { subscribe } from 'node:diagnostics_channel'
import { setTimeout as delay } from 'node:timers/promises'
import { Bridge } from '../dist/AgentBridge.app/Contents/Resources/AgentBridge/lib/bridge.mjs'
import { serve, secret } from '../dist/AgentBridge.app/Contents/Resources/AgentBridge/lib/server.mjs'

const demoKey = secret()
const [a, b] = ['atlas', 'nova'].map(id => ({ id, name: id, ip: '127.0.0.1', port: 0 }))
const node = (self, peer) => new Bridge({ self, peers: [peer], demoKey }, { agent: 'demo', auto: true })
const atlas = node(a, b), nova = node(b, a)
const calls = []
let blocked = true
subscribe('http.server.request.start', ({ request }) => {
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/bridge/v1')
  assert.equal(request.headers['x-demo-key'], demoKey)
  if (blocked) return request.destroy()
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => calls.push(JSON.parse(body)))
})
const servers = await Promise.all([atlas, nova].map(n => serve(n, 0, {}, 0)))
try {
  for (const [sender, receiver] of [[atlas, nova], [nova, atlas]]) {
    const { id } = sender.send({ peer: receiver.net.self.id, project: 'test', prompt: 'ping' })
    blocked = true
    await sender.tick()
    assert.ok(!receiver.store.task(id))
    blocked = false
    await sender.tick()
    assert.equal(receiver.store.task(id).prompt, 'ping')
    for (let i = 0; i < 50 && receiver.store.task(id).state !== 'done'; i++) await delay(100)
    assert.equal(receiver.store.task(id).state, 'done')
    blocked = true
    await sender.tick()
    assert.notEqual(sender.store.task(id).state, 'done')
    blocked = false
    await sender.tick()
    assert.equal(sender.store.task(id).state, 'done')
    assert.equal(sender.store.task(id).result, receiver.store.task(id).result)
    assert.deepEqual(calls.filter(c => c.id === id).map(c => c.op), ['offer', 'poll'])
  }
  console.log(calls.map(c => [c.from, c.to, c.op]))
} finally {
  for (const s of servers) s.close()
}
