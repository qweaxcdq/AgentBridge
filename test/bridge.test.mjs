import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Bridge } from '../lib/bridge.mjs'
import { parseStatus, tailnet, exchange } from '../lib/network.mjs'
import { serve, secret } from '../lib/server.mjs'
import { Store } from '../lib/store.mjs'

const sample = { peer: 'B', project: '공동 개발', prompt: '테스트 항목 세 가지' }
const keys = { admin: 'private-test', mcp: 'demo' }

async function pair(t, agent = 'session') {
  const a = { id: 'A', name: '왼쪽', ip: '127.0.0.1', port: 0 }
  const b = { id: 'B', name: '오른쪽', ip: '127.0.0.1', port: 0 }
  const demoKey = secret()
  const left = new Bridge({ self: a, peers: [b], demoKey }, { agent: 'session' })
  const right = new Bridge({ self: b, peers: [a], demoKey }, { agent })
  const one = await serve(left, 0, keys, 0)
  t.after(one.close)
  const two = await serve(right, 0, keys, 0)
  t.after(two.close)
  return { left, right, a, b, one, two }
}

const post = (port, body, key = keys.admin, path = '/api', headers = {}) =>
  fetch('http://127.0.0.1:' + port + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Bridge': key, ...headers }
  })

test('Tailscale requires a running local IPv4 and clears contacts on failed refresh or identity change', async () => {
  const Self = { ID: 'me', HostName: 'local', TailscaleIPs: ['fd7a::1', '100.67.0.1'] }
  const Peer = {
    first: { ...Self, ID: 'other', TailscaleIPs: ['100.127.1.2'] },
    second: { ...Self, ID: 'bad', TailscaleIPs: ['100.128.0.1','127.0.0.1','192.168.1.1'] }
  }
  let status = { Self, Peer, BackendState: 'Running' }
  const net = await tailnet(async () => parseStatus(status))
  assert.deepEqual(net.peers.map(p => p.id), ['other'])
  status.BackendState = 'Stopped'
  await net.refresh()
  assert.deepEqual(net.peers, [])
  await assert.rejects(tailnet(async () => parseStatus(status)))
  status.BackendState = 'Running'
  await net.refresh()
  assert.equal(net.error, '')
  status.Self = { ...Self, ID: 'new' }
  await net.refresh()
  assert.deepEqual(net.peers, [])
})

test('Tailscale reports the active path without exposing physical peer addresses', () => {
  const Self = { ID: 'self', TailscaleIPs: ['100.77.0.1'] }
  const peer = { ID: 'friend', TailscaleIPs: ['100.77.0.2'], Active: true, Relay: 'test' }
  const route = extra => parseStatus({ Self, BackendState: 'Running', Peer: { p: { ...peer, ...extra } } }).peers[0]
  assert.equal(route({ Active: false }).route, undefined)
  assert.equal(route({}).route, 'derp')
  assert.equal(route({ PeerRelay: 'example' }).route, 'peer-relay')
  const direct = route({ CurAddr: '192.168.0.13:4411' })
  assert.equal(direct.route, 'direct')
  assert.equal(JSON.stringify(direct).includes('192.168'), false)
  assert.throws(() => parseStatus({ BackendState: 'NeedsLogin' }), /로그인/)
  assert.throws(() => parseStatus({ BackendState: 'NeedsMachineAuth' }), /기기 승인/)
})

test('each node sends and receives concurrently, with approvals and rejection independent', async t => {
  const { left, right, one, two } = await pair(t)
  const send = (port, peer) => post(port, { op: 'send', ...sample, peer }).then(r => r.json())
  const [ab, ba] = await Promise.all([send(one.port, 'B'), send(two.port, 'A')])
  await Promise.all([left.tick(), right.tick()])
  assert.equal(right.store.task(ab.id).state, 'pending')
  assert.equal(left.store.task(ba.id).state, 'pending')
  await post(two.port, { op: 'approve', id: ab.id })
  await post(one.port, { op: 'reject', id: ba.id })
  await Promise.all([left.tick(), right.tick()])
  assert.equal(left.store.task(ab.id).state, 'running')
  assert.equal(right.store.task(ba.id).state, 'rejected')
  assert.equal((await post(one.port, { op: 'approve', id: ab.id })).status, 400)
})

test('private worker drafts stay local, edited final response and follow-up context propagate', async t => {
  const { left, right } = await pair(t)
  const { id } = left.send(sample)
  await left.tick()
  right.decide(id, 'approve')
  right.decide(id, 'reply', 'private draft')
  await left.tick()
  assert.equal(left.store.task(id).state, 'review')
  assert.equal(left.store.task(id).result, '')
  right.decide(id, 'publish', 'approved')
  await left.tick()
  assert.equal(left.store.task(id).result, 'approved')
  const follow = left.send({ ...sample, prompt: '후속 질문', parent: id })
  await left.tick()
  const input = right.store.input(right.store.task(follow.id))
  assert.deepEqual(input.previous, { prompt: sample.prompt, result: 'approved' })
  assert.throws(() => left.send({ ...sample, project: 'elsewhere', parent: id }))
  assert.throws(() => right.decide(id, 'publish', 'altered'))
})

test('retry after lost acknowledgement does not run a task twice, even after completion', async t => {
  const { left, right, b } = await pair(t, 'demo')
  const task = left.send(sample)
  const offer = { op: 'offer', id: task.id, ...sample }
  await exchange(left.net, b, offer)
  right.decide(task.id, 'approve')
  await left.tick()
  assert.equal(left.store.task(task.id).state, 'running')
  await delay(1050)
  await left.tick()
  assert.equal((await exchange(left.net, b, offer)).state, 'done')
  assert.ok((await exchange(left.net, b, { ...offer, prompt: 'changed' })).error)
  assert.equal(right.store.all('SELECT * FROM tasks').length, 1)
  assert.equal(left.store.task(task.id).state, 'done')
})

test('local dashboard, MCP and peer endpoints cannot impersonate each other', async t => {
  const { left, b, one } = await pair(t)
  const op = { op: 'state' }
  assert.equal((await post(one.port, op, keys.mcp)).status, 403)
  assert.equal((await post(one.port, op, keys.admin, '/api', { Origin: 'https://example.org' })).status, 403)
  assert.equal((await post(one.port, op, keys.admin, '/tools')).status, 403)
  assert.equal((await post(b.port, op)).status, 403)
  await assert.rejects(exchange({ ...left.net, demoKey: 'wrong' }, b, { op: 'hello' }))
  await assert.rejects(exchange({ ...left.net, self: { ...left.net.self, id: 'wrong' } }, b, { op: 'hello' }))
  const result = await exchange(left.net, b, { op: 'approve', id: randomUUID() })
  assert.ok(result.error)
  const bad = await post(b.port, { from: 'A', to: 'B', op: 'hello' }, '', '/bridge/v1', {
    'X-Demo-Key': left.net.demoKey, Origin: 'http://127.0.0.1'
  })
  assert.equal(bad.status, 403)
})

test('offline work is queued until mutual device permission; revocation stops new offers', async t => {
  const { left, right, a, b } = await pair(t)
  delete left.net.demoKey
  delete right.net.demoKey
  right.permit(a.id, false)
  const { id } = left.send(sample)
  await left.tick()
  assert.equal(left.store.task(id).state, 'sending')
  assert.equal(right.store.task(id), undefined)
  right.permit(a.id, true)
  await left.tick()
  assert.equal(right.store.task(id).state, 'pending')
  left.permit(b.id, false)
  assert.equal(left.store.task(id).state, 'failed')
  assert.throws(() => left.send(sample))
  right.net.peers = [{ ...a, ip: '100.88.2.3' }]
  await assert.rejects(exchange(left.net, b, { op: 'hello' }))
})

test('SQLite recovery retains pending work, interrupts active jobs and keeps outgoing tasks', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'local.sqlite')
  const db = new Store(file)
  db.allow({ id: 'B', name: 'Nova' })
  const receive = state => db.add('in', 'B', { ...sample, id: randomUUID() }, state).id
  const waiting = receive('pending'), running = receive('running'), queued = receive('queued')
  const outgoing = db.add('out', 'B', sample, 'sending')
  db.db.close()
  const reopened = new Store(file)
  reopened.recover()
  assert.ok(reopened.allowed('B'))
  assert.equal(reopened.task(waiting).state, 'pending')
  assert.equal(reopened.task(running).state, 'failed')
  assert.equal(reopened.task(queued).state, 'failed')
  assert.equal(reopened.task(outgoing.id).state, 'sending')
  reopened.db.close()
})

async function client(port, calls) {
  const child = spawn(process.execPath, ['bridge.mjs','mcp','--ui',String(port),'--demo'])
  let stdout = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  const messages = calls.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  child.stdin.end(messages.join('\n') + '\n')
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
  return stdout.trim().split('\n').map(s => JSON.parse(s).result)
}

test('stdio MCP agents on both ends can delegate, read approved inbox, and return a reviewed reply', async t => {
  const { one, two, right, left } = await pair(t)
  const call = (name, args) => ['tools/call', { name, arguments: args }]
  const value = x => JSON.parse(x.content[0].text)
  const [hello, list, peers, sent] = await client(one.port, [
    ['initialize', { protocolVersion: '2025-06-18' }], ['tools/list'], call('bridge_peers'), call('bridge_delegate', sample)
  ])
  assert.equal(hello.protocolVersion, '2025-06-18')
  assert.equal(list.tools.length, 6)
  assert.equal(list.tools.find(x => x.name === 'bridge_create_plan').annotations.readOnlyHint, false)
  assert.deepEqual(list.tools.filter(x => x.annotations.readOnlyHint).map(x => x.name),
    ['bridge_peers', 'bridge_status', 'bridge_inbox'])
  assert.equal(value(peers)[0].id, 'B')
  const { id } = value(sent)
  await left.tick()
  const [before, bypass] = await client(two.port, [call('bridge_inbox'), call('approve', { id })])
  assert.deepEqual(value(before), [])
  assert.equal(bypass.isError, true)
  right.decide(id, 'approve')
  const [received, replied] = await client(two.port, [call('bridge_inbox'), call('bridge_reply', { id, result: 'draft' })])
  assert.equal(value(received)[0].prompt, sample.prompt)
  assert.equal(value(replied).state, 'review')
  right.decide(id, 'publish', 'sent')
  await left.tick()
  const [status] = await client(one.port, [call('bridge_status', { id })])
  assert.equal(value(status).result, 'sent')
})

test('offline retries keep the same ID, an automatic local model processes the queue serially', async t => {
  const { left, right, b } = await pair(t, 'ollama')
  right.options.auto = true
  right.options.model = 'test-only'
  const prompts = []
  let concurrent = 0, maximum = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    const payload = JSON.parse(opts.body)
    assert.equal(payload.model, 'test-only')
    prompts.push(JSON.parse(payload.messages[1].content).prompt)
    maximum = Math.max(++concurrent, maximum)
    await delay(40)
    concurrent--
    return Response.json({ message: { content: '로컬 결과' } })
  })
  const first = left.send(sample)
  const second = left.send({ ...sample, prompt: '추가 요청' })
  left.net.peers = []
  await left.tick()
  assert.equal(left.store.task(first.id).state, 'sending')
  left.net.peers = [b]
  await left.tick()
  while (right.jobs.size) await delay(20)
  await left.tick()
  assert.equal(left.store.task(second.id).result, '로컬 결과')
  assert.deepEqual(prompts, [sample.prompt, '추가 요청'])
  assert.equal(maximum, 1)
})

test('existing session notification uses the configured thread and task ID only', { skip: process.platform === 'win32' }, async t => {
  const { left, right } = await pair(t)
  const dir = mkdtempSync(join(tmpdir(), 'bridge-wake-'))
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })
  const file = join(dir, 'codex')
  writeFileSync(file, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\n', { mode: 0o700 })
  process.env.PATH = dir + ':' + path
  right.options.thread = randomUUID()
  const { id } = left.send(sample)
  await left.tick()
  right.decide(id, 'approve')
  while (right.jobs.size) await delay(20)
  const args = readFileSync(file + '.args', 'utf8').trim().split('\n')
  assert.deepEqual(args.slice(0, 4), ['queue', '--thread', right.options.thread, '--message'])
  assert.ok(args[4].includes(id))
  assert.ok(!args[4].includes(sample.prompt))
  assert.equal(args[5], '--resume')
  assert.equal(right.store.task(id).state, 'running')
})

test('queue limits, prompt size and same-device replies are enforced', async t => {
  const { left, right } = await pair(t)
  assert.throws(() => left.send({ ...sample, prompt: 'x'.repeat(8001) }))
  assert.throws(() => left.send({ ...sample, prompt: '  ' }))
  for (let i = 0; i < 20; i++) left.send(sample)
  assert.throws(() => left.send(sample))
  const { id } = right.send({ ...sample, peer: 'A' })
  await right.tick()
  assert.throws(() => left.receive('unrelated', { op: 'poll', id }))
})

for (const agent of ['codex','claude']) {
  test('optional live ' + agent + ' round-trip', { skip: process.env.BRIDGE_LIVE !== agent, timeout: 130000 }, async t => {
    const { left, right } = await pair(t, agent)
    const { id } = left.send({ ...sample, project: 'Arithmetic', prompt: '19+23의 답을 숫자로만 답해 주세요.' })
    await left.tick()
    right.decide(id, 'approve')
    while (right.jobs.size) await delay(200)
    await left.tick()
    const review = right.store.task(id)
    assert.equal(review.state, 'review', review.result)
    assert.equal(left.store.task(id).result, '')
    assert.equal(review.result, '42')
    right.decide(id, 'publish', review.result)
    await left.tick()
    assert.equal(left.store.task(id).result, '42')
  })
}

test('one device can exchange tasks with two mutually allowed peers and revoke just one', async t => {
  const devices = ['A','B','C'].map(id => ({ id, name: id, ip: '127.0.0.1', port: 0 }))
  const nodes = devices.map(self => new Bridge({ self, peers: devices.filter(p => p !== self) }, { agent: 'session' }))
  for (const node of nodes) {
    const server = await serve(node, 0, keys, 0)
    t.after(server.close)
  }
  const [a, b, c] = nodes
  a.permit('B', true)
  a.permit('C', true)
  b.permit('A', true)
  const first = a.send(sample)
  const second = a.send({ ...sample, peer: 'C', prompt: 'C only' })
  await a.tick()
  assert.equal(b.store.task(first.id).state, 'pending')
  assert.ok(!b.store.task(second.id))
  assert.ok(!c.store.task(second.id))
  c.permit('A', true)
  await a.tick()
  assert.equal(c.store.task(second.id).prompt, 'C only')
  assert.ok(!c.store.task(first.id))
  a.permit('B', false)
  assert.equal(a.store.task(first.id).state, 'failed')
  c.decide(second.id, 'approve')
  c.decide(second.id, 'reply', 'C reply')
  c.decide(second.id, 'publish', 'C reply')
  await a.tick()
  assert.equal(a.store.task(second.id).result, 'C reply')
})
