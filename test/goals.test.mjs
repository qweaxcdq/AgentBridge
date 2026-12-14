import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Bridge } from '../lib/bridge.mjs'
import { serve, secret } from '../lib/server.mjs'
import { callTool } from '../lib/mcp.mjs'

const request = { peer: 'B', project: '로그인', goal: '로그인 명세와 화면 동작, 서버 검사 사례를 함께 작성해 줘.' }
const keys = { admin: 'admin', mcp: 'tools' }

async function pair(t, agent = 'demo', auto = true, db) {
  const a = { id: 'A', name: 'Atlas', ip: '127.0.0.1', port: 0 }
  const b = { id: 'B', name: 'Nova', ip: '127.0.0.1', port: 0 }
  const demoKey = secret()
  const left = new Bridge({ self: a, peers: [b], demoKey }, { agent, auto }, db)
  const right = new Bridge({ self: b, peers: [a], demoKey }, { agent, auto })
  const one = await serve(left, 0, keys, 0)
  t.after(() => { if (!left.stop.signal.aborted) one.close() })
  const two = await serve(right, 0, keys, 0)
  t.after(two.close)
  await Promise.all([left.tick(), right.tick()])
  return { left, right, one, two }
}

async function post(port, body, path = '/api', key = keys.admin) {
  const res = await fetch('http://127.0.0.1:' + port + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Bridge': key }
  })
  const value = await res.json()
  assert.equal(res.status, 200, JSON.stringify(value))
  return value
}

test('a single goal drives two HTTP nodes, resolves a question and repairs only the failed branch', { timeout: 20000 }, async t => {
  const { one, left, right } = await pair(t)
  const { id } = await post(one.port, { op: 'startGoal', ...request })
  const seen = new Set()
  let goal
  for (let n = 0; n < 400; n++) {
    await left.tick()
    goal = left.store.visible().find(row => row.id === id)
    const [f, b, check] = ['F', 'B', 'check'].map(key => goal.steps.find(s => s.id === key))
    if (f?.state === 'running' && b?.state === 'running') seen.add('parallel')
    if (check && check.state !== 'waiting') assert.ok(f.output && b.output)
    if (goal.state !== 'running') break
    await delay(40)
  }
  assert.equal(goal.state, 'done', JSON.stringify(goal))
  assert.ok(seen.has('parallel'))
  assert.deepEqual(goal.steps.map(s => [s.id, s.attempt]), [['plan',1],['S',1],['F',2],['B',1],['check',2]])
  assert.match(goal.events.join(' '), /질문/)
  assert.match(goal.events.join(' '), /message/)
  assert.equal(right.store.visible().length, 2)
  assert.equal(left.store.visible().length, 1)
  assert.equal(callTool(left, 'bridge_status', { id }).result, goal.result)
  assert.match(goal.result, /message/)
})

test('optional live Codex plans, delegates, then integrates approved text', {
  skip: process.env.BRIDGE_LIVE !== 'codex', timeout: 180000
}, async t => {
  const { left, right, one } = await pair(t, 'codex', false)
  const args = { ...request, project: 'Arithmetic',
    goal: '서로 독립인 두 작업만 배정하세요. local은 19+23을, peer는 26+11을 계산합니다. 최종 통합 결과에는 두 답과 그 합을 숫자로 명시하세요.' }
  const { id } = await post(one.port, { name: 'bridge_create_plan', args }, '/tools', keys.mcp)
  await post(one.port, { op: 'resumeGoal', id })
  const until = Date.now() + 170000
  while (Date.now() < until) {
    await left.tick()
    const [goal] = left.store.visible()
    assert.ok(left.store.plan(id).calls <= 4, 'unexpected additional model calls')
    if (goal.state !== 'running') {
      assert.equal(goal.state, 'done', goal.result)
      for (const n of ['42','37','79']) assert.ok(goal.result.includes(n), goal.result)
      assert.equal(right.store.visible().length, 1)
      return
    }
    for (const step of goal.steps.filter(s => s.state === 'confirm')) {
      assert.match(step.preview, /26/)
      assert.match(step.preview, /11/)
      await post(one.port, { op: 'shareStep', id, ref: step.ref })
    }
    for (const task of right.store.visible()) {
      if (task.state === 'pending') right.decide(task.id, 'approve')
      if (task.state === 'review') {
        assert.equal(left.store.task(task.id).result, '')
        assert.match(task.result, /37/)
        right.decide(task.id, 'publish', task.result)
      }
    }
    await delay(350)
  }
  assert.fail('live collaboration timed out')
})

const task = (id, worker = 'local', dependsOn = []) => ({ id, worker, dependsOn, title: id + ' 작업', acceptance: '기준 일치' })
const simple = [task('A'), task('B', 'peer', ['A'])]
const view = bridge => bridge.store.visible().find(t => t.direction === 'goal')
const inbox = bridge => callTool(bridge, 'bridge_inbox', {})
const parsed = input => JSON.parse(input.prompt.split('\n').at(-1))
const reply = (bridge, result) => {
  const [input] = inbox(bridge)
  assert.ok(input, 'expected a running local session task')
  return callTool(bridge, 'bridge_reply', { id: input.id, result: JSON.stringify(result) })
}

function begin(left, tasks = simple) {
  const { id } = left.goal({ ...request, op: 'startGoal' })
  assert.equal(parsed(inbox(left)[0]).kind, 'plan')
  reply(left, { tasks })
  return id
}

async function deliver(left, right, result) {
  const goal = view(left)
  const step = goal.steps.find(s => s.state === 'confirm')
  assert.ok(step)
  left.goal({ op: 'shareStep', id: goal.id, ref: step.ref })
  await left.tick()
  right.decide(step.ref, 'approve')
  assert.equal(reply(right, result).state, 'review')
  await left.tick()
  assert.equal(left.store.task(step.ref).result, '')
  right.decide(step.ref, 'publish', JSON.stringify(result))
  await left.tick()
  return step.ref
}

test('MCP only proposes. The owner releases each outbound prompt and only published results are integrated', async t => {
  const { left, right, one } = await pair(t, 'session', false)
  const { id, state } = await post(one.port, { name: 'bridge_create_plan', args: request }, '/tools', keys.mcp)
  assert.equal(state, 'pending')
  assert.deepEqual(inbox(left), [])
  assert.throws(() => callTool(left, 'resumeGoal', { id }))
  await post(one.port, { op: 'resumeGoal', id })
  reply(left, { tasks: simple })
  reply(left, { result: '공통 입력' })
  const step = view(left).steps.find(s => s.id === 'B')
  assert.match(step.preview, /공통 입력/)
  assert.ok(!JSON.stringify(callTool(left, 'bridge_status', { id })).includes('공통 입력'))
  assert.throws(() => left.goal({ op: 'shareStep', id, ref: 'old' }))
  await left.tick()
  assert.deepEqual(right.store.visible(), [])
  const ref = await deliver(left, right, { result: '검사 결과' })
  assert.throws(() => left.goal({ op: 'shareStep', id, ref }))
  assert.deepEqual(parsed(inbox(left)[0]).inputs.map(i => i.result), ['공통 입력','검사 결과'])
  reply(left, { verdict: 'pass', result: '검증 완료', evidence: '두 결과 일치' })
  assert.equal(view(left).state, 'done')
  assert.equal(view(left).result, '검증 완료')
})

test('unknown, duplicate, cyclic, oversized and out-of-scope plans never dispatch work', async t => {
  const { left, right } = await pair(t, 'session', false)
  for (const tasks of [
    [task('A'), task('B','peer',['X'])], [task('A'), task('A','peer')],
    [task('A','local',['B']), task('B','peer',['A'])], [task('A'),task('B','third')],
    [...simple, ...Array.from('CDEFG', id => task(id))],
    [task('A'), task('B')], [task('A'), { ...task('B','peer'), acceptance: '' }]
  ]) {
    const id = begin(left, tasks)
    assert.equal(left.store.task(id).state, 'failed')
    assert.equal(left.store.all('SELECT id FROM assignments WHERE goal=?', id).length, 1)
  }
  assert.throws(() => left.goal({ ...request, op: 'startGoal', peer: 'unknown' }))
  assert.throws(() => left.goal({ ...request, op: 'startGoal', goal: '가'.repeat(801) }))
  left.links.get('B').collaboration = false
  assert.throws(() => left.goal({ ...request, op: 'startGoal' }))
  await left.tick()
  assert.deepEqual(right.store.visible(), [])
})

test('a question can insert a validated prerequisite or pause for the owner without holding a worker', async t => {
  const { left, right } = await pair(t, 'session', false)
  const id = begin(left)
  reply(left, { result: '기존 기준' })
  await deliver(left, right, { question: '입력 ID 확인 필요' })
  assert.equal(parsed(inbox(left)[0]).kind, 'resolve')
  reply(left, { add: task('C','local',['A']) })
  assert.equal(parsed(inbox(left)[0]).task.id, 'C')
  reply(left, { question: '어떤 ID?' })
  reply(left, { askUser: '내부 ID 또는 공개 ID?' })
  assert.equal(view(left).steps.find(s => s.id === 'C').state, 'question')
  assert.deepEqual(inbox(left), [])
  left.goal({ op: 'answerStep', id, step: 'C', answer: '내부' })
  assert.throws(() => left.goal({ op: 'answerStep', id, step: 'C', answer: '변경' }))
  assert.equal(parsed(inbox(left)[0]).answer, '내부')
  reply(left, { result: '내부 ID 사용' })
  const b = view(left).steps.find(s => s.id === 'B')
  assert.deepEqual(b.dependsOn, ['A','C'])
  assert.match(b.preview, /내부 ID 사용/)
  await deliver(left, right, { result: '처리 방법' })
  reply(left, { verdict: 'pass', evidence: '확인', result: '최종 결과' })
  assert.equal(view(left).state, 'done')
})

test('changing an upstream artifact invalidates all downstream attempts and stale deliveries cannot replace fresh work', async t => {
  const { left, right } = await pair(t, 'session', false)
  begin(left, [task('F','local',['S']), task('B','peer',['S']), task('S')])
  let oldRef
  for (let n = 1; n <= 3; n++) {
    reply(left, { result: '명세 ' + n })
    assert.equal(parsed(inbox(left)[0]).inputs[0].result, '명세 ' + n)
    reply(left, { result: '화면 ' + n })
    const ref = await deliver(left, right, { result: '서버 ' + n })
    assert.notEqual(oldRef, ref)
    if (oldRef) {
      assert.throws(() => right.decide(oldRef, 'publish', 'stale'))
      assert.throws(() => left.decide(oldRef, 'reply', 'stale'))
    }
    oldRef = ref
    const inputs = parsed(inbox(left)[0]).inputs
    assert.deepEqual(inputs.map(i => i.result), ['화면 ' + n,'서버 ' + n,'명세 ' + n])
    reply(left, { verdict: 'retry', task: 'S', reason: '명세 수정' })
  }
  assert.equal(view(left).state, 'failed')
  assert.match(view(left).result, /수정 한도/)
  assert.equal(inbox(left).length, 0)
})

test('cancelling, refusing and revoking stop further assignments and prevent release of queued drafts', async t => {
  const { left, right } = await pair(t, 'session', false)
  const release = () => {
    const id = begin(left)
    reply(left, { result: '준비' })
    const ref = view(left).steps.find(s => s.id === 'B').ref
    left.goal({ op: 'shareStep', id, ref })
    return { id, ref }
  }
  const first = release()
  left.goal({ op: 'stopGoal', id: first.id })
  await left.tick()
  assert.equal(left.store.task(first.id).state, 'rejected')
  assert.deepEqual(right.store.visible(), [])
  const second = release()
  await left.tick()
  right.decide(second.ref, 'reject')
  await left.tick()
  assert.equal(left.store.task(second.id).state, 'failed')
  assert.equal(inbox(right).length, 0)
  const third = release()
  delete left.net.demoKey
  left.permit('B', false)
  assert.equal(left.store.task(third.id).state, 'failed')
  assert.equal(left.store.task(third.ref).state, 'failed')
  assert.deepEqual(inbox(left), [])
})

test('either node can own a goal and accept the other goal at the same time', async t => {
  const { left, right } = await pair(t, 'session', false)
  left.options.skills = ['UI']
  right.options.skills = ['API','테스트']
  await Promise.all([left.tick(), right.tick()])
  const nodes = [left, right]
  for (const node of nodes) {
    const [p] = callTool(node, 'bridge_peers', {})
    const { id } = node.goal({ op: 'startGoal', ...request, peer: p.id })
    const { members } = parsed(inbox(node)[0])
    assert.deepEqual(members.peer.skills, p.skills)
    assert.deepEqual(members.local.skills, node.options.skills)
    reply(node, { tasks: simple })
    reply(node, { result: node.net.self.id + ' 기준' })
    node.goal({ op: 'shareStep', id, ref: view(node).steps[2].ref })
  }
  await Promise.all(nodes.map(n => n.tick()))
  for (const node of nodes) {
    const incoming = node.store.visible().find(row => row.direction === 'in')
    node.decide(incoming.id, 'approve')
    const text = node.net.self.id + ' 답변'
    reply(node, { result: text })
    node.decide(incoming.id, 'publish', JSON.stringify({ result: text }))
  }
  await Promise.all(nodes.map(n => n.tick()))
  for (const node of nodes) {
    const [peer] = node.net.peers
    const results = parsed(inbox(node)[0]).inputs.map(v => v.result)
    assert.deepEqual(results, [node.net.self.id + ' 기준', peer.id + ' 답변'])
    reply(node, { verdict: 'pass', evidence: '교차 확인', result: results.join(' ') })
    assert.equal(view(node).state, 'done')
  }
})

test('a disconnected coordinator reopens its SQLite plan and consumes the original result once after approval', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-goal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'owner.sqlite')
  const { left, right, one } = await pair(t, 'session', false, file)
  const id = begin(left)
  reply(left, { result: '기준' })
  const ref = view(left).steps[2].ref
  left.goal({ op: 'shareStep', id, ref })
  await left.tick()
  right.decide(ref, 'approve')
  await left.tick()
  const net = { ...left.net, self: { ...left.net.self, port: 0 } }
  left.net.peers = []
  await left.tick()
  assert.equal(view(left).steps[2].ref, ref)
  one.close()
  reply(right, { result: '완료' })
  right.decide(ref, 'publish', JSON.stringify({ result: '완료' }))
  const resumed = new Bridge(net, left.options, file)
  const server = await serve(resumed, 0, keys, 0)
  t.after(server.close)
  await resumed.tick()
  assert.equal(view(resumed).state, 'pending')
  assert.equal(view(resumed).steps[2].ref, ref)
  assert.deepEqual(inbox(resumed), [])
  resumed.goal({ op: 'resumeGoal', id })
  await resumed.tick()
  assert.equal(parsed(inbox(resumed)[0]).inputs[1].result, '완료')
  assert.equal(right.store.visible().length, 1)
  reply(resumed, { verdict: 'pass', evidence: '기준 일치', result: '검증 완료' })
  assert.equal(view(resumed).state, 'done')
})

for (const agent of ['demo','codex']) {
  test(agent + ' file collaboration exports only reviewed edits that apply to an isolated login fixture', {
    skip: agent === 'codex' && process.env.BRIDGE_LIVE_PATCH !== 'codex', timeout: 245000
  }, async t => {
    const { left, right, one } = await pair(t, agent, agent === 'demo')
    const { id } = await post(one.port, { op: 'startGoal', ...request, example: true,
      goal: '로그인 실패 시 화면과 서버가 공통으로 message를 쓰게 하세요. 기존 두 파일에서 error와 detail 필드 이름만 변경하세요. 다른 내용, 성공 동작과 형식은 그대로 유지하세요.' })
    const until = Date.now() + (agent === 'demo' ? 18000 : 225000)
    let shares = 0
    while (Date.now() < until) {
      await left.tick()
      const goal = view(left)
      if (goal.state !== 'running') break
      assert.ok(left.store.plan(id).calls <= 8)
      for (const step of goal.steps.filter(s => s.state === 'confirm')) {
        if (!shares) assert.deepEqual(right.store.visible(), [])
        assert.doesNotMatch(step.preview, /export function screen.*export function response/s)
        await post(one.port, { op: 'shareStep', id, ref: step.ref })
        shares++
      }
      for (const task of right.store.visible()) {
        if (task.state === 'pending') right.decide(task.id, 'approve')
        if (task.state === 'review') {
          assert.equal(left.store.task(task.id).result, '')
          right.decide(task.id, 'publish', task.result)
        }
      }
      await delay(agent === 'demo' ? 45 : 350)
    }
    const goal = view(left)
    assert.equal(goal.state, 'done', goal.result)
    assert.ok(shares >= 1)
    const { patch } = await post(one.port, { op: 'patch', id })
    assert.equal((patch.match(/^diff --git/gm) || []).length, 2)
    assert.throws(() => callTool(left, 'patch', { id }))
    const dir = mkdtempSync(join(tmpdir(), 'bridge-integration-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const fixture = join(process.cwd(), 'examples/login')
    cpSync(fixture, dir, { recursive: true })
    const source = (base, name) => readFileSync(join(base, name), 'utf8')
    const original = ['view.mjs','server.mjs'].map(name => source(fixture, name))
    const run = (command, args, input) => execFileSync(command, args, { cwd: dir, encoding: 'utf8', stdio: 'pipe', input })
    run('git', ['init','--quiet'])
    assert.throws(() => run(process.execPath, ['check.mjs']))
    run('git', ['apply','--check','-'], patch)
    run('git', ['apply','-'], patch)
    // Only execute the exact, locally approved fixture. No generated program is trusted by this test.
    assert.equal(source(dir, 'view.mjs'), original[0].replace('response.error','response.message'))
    assert.equal(source(dir, 'server.mjs'), original[1].replace('detail:', 'message:'))
    assert.equal(source(dir, 'check.mjs'), source(fixture, 'check.mjs'))
    assert.match(run(process.execPath, ['check.mjs']), /시나리오 통과/)
    assert.deepEqual(['view.mjs','server.mjs'].map(name => source(fixture, name)), original)
    assert.throws(() => run('git', ['apply','--check','-'], patch))
  })
}

test('file ownership, approval and revision checks hold even with automatic text handling', async t => {
  const { left, right } = await pair(t, 'session', false)
  const files = [{ name: 'x.js', text: 'local-only' }, { name: 'y.js', text: 'shared' }]
  const requestWithFiles = { op: 'startGoal', ...request, files }
  assert.throws(() => callTool(left, 'bridge_create_plan', requestWithFiles))
  const items = [{ ...task('A'), file: 'x.js' }, { ...task('B','peer'), file: 'y.js' }]
  for (const file of ['x.js','other.js']) {
    left.goal(requestWithFiles)
    reply(left, { tasks: [items[0], { ...items[1], file }] })
    assert.equal(view(left).state, 'failed')
  }
  left.options.auto = true
  left.goal(requestWithFiles)
  reply(left, { tasks: items })
  const step = view(left).steps[2]
  assert.equal(step.state, 'confirm')
  assert.ok(!step.preview.includes('local-only'))
  assert.ok(step.preview.includes('shared'))
  await left.tick()
  assert.equal(right.store.visible().length, 0)
  reply(left, { result: '변경', edit: { base: 'wrong', before: 'local-only', after: 'changed' } })
  assert.equal(view(left).state, 'failed')
  assert.equal(left.store.task(step.ref).state, 'failed')
  assert.equal(inbox(left).length, 0)
})

test('unverified text and invalid proposed prerequisites cannot complete a goal', async t => {
  const { left, right } = await pair(t, 'session', false)
  begin(left)
  reply(left, { result: '화면' })
  await deliver(left, right, { result: '서버' })
  reply(left, { verdict: 'pass', result: '근거 없음' })
  assert.equal(view(left).state, 'failed')
  begin(left)
  reply(left, { question: '새 작업' })
  reply(left, { add: task('C','peer',['B']) })
  assert.equal(view(left).state, 'failed')
  assert.match(view(left).result, /순환/)
  assert.equal(right.store.visible().length, 1)
})
