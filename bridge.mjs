import { parseArgs } from 'node:util'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Bridge } from './lib/bridge.mjs'
import { skills } from './lib/goals.mjs'
import { mcp } from './lib/mcp.mjs'
import { tailnet } from './lib/network.mjs'
import { secret, serve } from './lib/server.mjs'
import { uuid } from './lib/store.mjs'

const help = [
  'Agent Bridge · Node.js 22.13+',
  '  node bridge.mjs demo                   두 데모 노드를 로컬에서 실행',
  '  node bridge.mjs start                  내 Tailscale IP에서 수신 (기본 Codex)',
  '  node bridge.mjs mcp [--demo]           기존 AI 클라이언트용 stdio MCP',
  '  --ui 4780                              로컬 화면 포트 (데모 반대편은 +1)',
  '  --agent codex|claude|ollama|session|demo   데모에서는 두 번째 기기에 적용',
  '  --both                                 로컬 데모에서 양쪽 모두 지정한 내장 AI 사용',
  '  --model 이름                           로컬 Ollama 모델',
  '  --skills API,테스트                    허용 기기에 알릴 작업 분야 (최대 8개)',
  '  --auto                                 Ollama 또는 데모에서만 자동 처리',
  '  --thread UUID                          session 모드에서 지정한 Codex 세션에 알림'
].join('\n')

const handles = []
function stop() { for (const h of handles.splice(0)) h.close() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

function toolKey(dir) {
  const file = join(dir, 'mcp.key')
  try { writeFileSync(file, secret(), { flag: 'wx', mode: 0o600 }) }
  catch (err) { if (err.code !== 'EEXIST') throw err }
  return readFileSync(file, 'utf8')
}

async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true, options: {
      ui: { type: 'string', default: '4780' }, agent: { type: 'string' },
      model: { type: 'string' }, thread: { type: 'string' },
      skills: { type: 'string' },
      auto: { type: 'boolean' }, both: { type: 'boolean' }, demo: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
    }
  })
  const [cmd] = positionals
  if (v.help || !cmd) return console.log(help)
  if (positionals.length !== 1 || !['demo','start','mcp'].includes(cmd)) throw new Error(help)
  const port = Number(v.ui)
  if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('화면 포트 범위를 확인하세요.')
  const dir = join(homedir(), '.agentbridge')
  if (v.both && (cmd !== 'demo' || !['codex','claude','ollama'].includes(v.agent))) {
    throw new Error('--both는 demo에서 --agent codex, claude, ollama 중 하나와 함께 사용하세요.')
  }
  if (cmd === 'mcp') {
    if (!v.demo) mkdirSync(dir, { recursive: true, mode: 0o700 })
    return mcp(port, v.demo ? 'demo' : toolKey(dir))
  }
  const agent = v.agent || (cmd === 'demo' ? 'demo' : 'codex')
  if (!['codex','claude','ollama','session','demo'].includes(agent) || v.demo) throw new Error(help)
  if (agent === 'ollama' && !v.model?.trim()) throw new Error('로컬 Ollama 모델을 --model로 지정하세요.')
  if (v.auto && !['ollama','demo'].includes(agent)) throw new Error('자동 처리는 Ollama와 데모만 지원합니다.')
  if (v.thread !== undefined && (agent !== 'session' || !uuid.test(v.thread))) throw new Error('session 모드와 세션 UUID가 필요합니다.')
  const options = { agent, model: v.model, thread: v.thread, auto: Boolean(v.auto), skills: skills(v.skills?.split(',')) }
  const admin = cmd === 'demo' && agent === 'demo' ? 'demo' : secret()
  const url = p => 'http://127.0.0.1:' + p + '/' + (admin === 'demo' ? '' : '#' + admin)

  if (cmd === 'start') {
    const net = await tailnet()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const keys = { admin, mcp: toolKey(dir) }
    const bridge = new Bridge(net, options, join(dir, net.self.id + '.sqlite'))
    handles.push(await serve(bridge, port, keys))
    if (process.platform === 'darwin') {
      const shortcut = join(dir, 'AgentBridge-' + port + '.webloc')
      writeFileSync(shortcut, '<plist version="1.0"><dict><key>URL</key><string>' +
        url(port) + '</string></dict></plist>', { mode: 0o600 })
      handles.push({ close: () => rmSync(shortcut, { force: true }) })
      console.log('이 Mac에서만 열기 (공유 금지)', shortcut)
    }
    console.log('Tailscale · %s:%s · %s', net.self.ip, net.self.port, agent)
    console.log('내 작업함 (주소 공유 금지)', url(port))
    console.log('각자 화면에서 상대 기기를 허용하세요. 종료 Ctrl+C')
  } else {
    const a = { id: 'atlas', name: 'Atlas', ip: '127.0.0.1', port: 0 }
    const b = { id: 'nova', name: 'Nova', ip: '127.0.0.1', port: 0 }
    const demoKey = secret()
    const left = new Bridge({ self: a, peers: [b], demoKey }, {
      ...(v.both ? options : { agent: 'demo', auto: false }), otherPort: port + 1
    })
    const right = new Bridge({ self: b, peers: [a], demoKey }, {
      ...options, auto: agent === 'demo' || options.auto, otherPort: port
    })
    const keys = { admin, mcp: agent === 'demo' ? 'demo' : secret() }
    if (agent !== 'demo') {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      keys.mcp = toolKey(dir)
    }
    handles.push(await serve(left, port, keys, 650))
    handles.push(await serve(right, port + 1, keys, 650))
    if (agent === 'demo') left.send({ peer: b.id, project: '연결 테스트', prompt: 'Atlas에서 Nova까지 응답을 확인하고 있어요.' })
    if (!v.both) right.send({ peer: a.id, project: '샘플 프로젝트', prompt: '로그인 API의 테스트 항목을 세 가지 제안해 줘.' })
    await Promise.all([left.tick(), right.tick()])
    console.log('로컬 데모 · 종료 시 기록이 사라집니다. 종료 Ctrl+C')
    console.log('Atlas · ' + (v.both ? agent : '수신 승인 연습'), url(port))
    console.log('Nova  · ' + agent, url(port + 1))
  }
}

main().catch(err => {
  stop()
  if (err.code === 'EADDRINUSE' && err.address !== '127.0.0.1') {
    console.error('Tailscale 수신 포트가 이미 열려 있습니다. 이 기기에서 실행 중인 Bridge를 먼저 종료하세요.')
  } else console.error(err.code === 'EADDRINUSE' ? '포트가 사용 중입니다. 이전 Bridge를 종료하거나 --ui 포트를 바꾸세요.' : err.message)
  process.exitCode = 1
})
