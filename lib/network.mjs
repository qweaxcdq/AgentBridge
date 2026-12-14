import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { isIPv4 } from 'node:net'
import { promisify } from 'node:util'

export const PEER_PORT = 4782
const macCLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

function device(entry) {
  const ip = entry?.TailscaleIPs?.find(addr => isIPv4(addr) && /^100\./.test(addr)
    && Number(addr.split('.')[1]) >= 64 && Number(addr.split('.')[1]) <= 127)
  if (!ip || !entry.ID) return null
  // A peer may have a home DERP region even while the path is direct.
  let route
  if (entry.Active) {
    if (entry.CurAddr) route = 'direct'
    else if (entry.PeerRelay) route = 'peer-relay'
    else if (entry.Relay) route = 'derp'
  }
  return { id: entry.ID, name: entry.HostName || ip, ip, port: PEER_PORT, route }
}

export function parseStatus(status) {
  if (status.BackendState === 'NeedsLogin') throw new Error('Tailscale 앱에서 로그인한 뒤 Bridge를 다시 실행하세요.')
  if (status.BackendState === 'NeedsMachineAuth') throw new Error('Tailscale 관리자의 기기 승인이 필요합니다.')
  const self = device(status.Self)
  if (status.BackendState !== 'Running' || !self) {
    throw new Error('Tailscale에 로그인하고 IPv4 연결을 확인하세요.')
  }
  const peers = Object.values(status.Peer || {}).map(device)
    .filter(p => p && p.id !== self.id && p.ip !== self.ip)
  return { self, peers }
}

async function getStatus() {
  const cli = process.platform === 'darwin' && existsSync(macCLI) ? macCLI : 'tailscale'
  const { stdout } = await promisify(execFile)(cli, ['status', '--json'], {
    timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    env: cli === macCLI ? { ...process.env, TAILSCALE_BE_CLI: '1' } : process.env
  })
    .catch(err => {
      throw new Error(err.code === 'ENOENT'
        ? 'Tailscale CLI를 찾지 못했습니다. 설치 후 로그인하거나 npm start로 로컬 데모를 실행하세요.'
        : 'Tailscale 상태를 확인할 수 없습니다. tailscale status를 확인하세요.')
    })
  return parseStatus(JSON.parse(stdout))
}

// Only resolve stable device IDs against the local Tailscale daemon, never user-supplied URLs.
export async function tailnet(read = getStatus) {
  const { self, peers } = await read()
  let devices = peers
  let updated = Date.now()
  let error = ''
  return {
    self,
    get error() { return error || (Date.now() - updated > 25000 ? 'Tailscale 상태 갱신 대기' : '') },
    get peers() { return this.error ? [] : devices },
    async refresh() {
      try {
        const snapshot = await read()
        if (self.id !== snapshot.self.id || self.ip !== snapshot.self.ip) {
          throw new Error('내 Tailscale 기기가 변경되었습니다. Bridge를 다시 실행하세요.')
        }
        devices = snapshot.peers
        updated = Date.now()
        error = ''
      } catch (err) { error = err.message }
    }
  }
}

export async function readJson(stream) {
  const chunks = []
  let bytes = 0
  for await (const chunk of stream) {
    bytes += chunk.length
    if (bytes > 512 * 1024) throw new Error('메시지 크기 초과')
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString())
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('잘못된 메시지')
  return data
}

export function exchange(net, peer, message) {
  const data = JSON.stringify({ ...message, from: net.self.id, to: peer.id })
  return new Promise((resolve, reject) => {
    const req = request({
      host: peer.ip, port: peer.port, localAddress: net.self.ip,
      path: '/bridge/v1', method: 'POST', agent: false,
      signal: AbortSignal.timeout(4500),
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...(net.demoKey ? { 'X-Demo-Key': net.demoKey } : {})
      }
    }, res => {
      readJson(res).then(reply => {
        if (res.statusCode !== 200 || reply.from !== peer.id || reply.to !== net.self.id) {
          reject(new Error(res.statusCode === 403 ? '상대 기기에서 연결 허용 필요' : '연결 확인 실패'))
        } else resolve(reply)
      }, reject)
    })
    req.on('error', reject)
    req.end(data)
  })
}
