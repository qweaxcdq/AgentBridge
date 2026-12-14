import { execute, wakeSession } from './agent.mjs'
import { exchange } from './network.mjs'
import { field, Store, terminal } from './store.mjs'

// No drafts, local diagnostics, or other peers' work ever cross the peer API.
function receipt(task) {
  return { id: task.id, state: task.state, result: task.state === 'done' ? task.result : '' }
}

export class Bridge {
  constructor(net, options, path = ':memory:') {
    this.net = net
    this.options = options
    this.store = new Store(path)
    this.links = new Map()
    this.syncing = new Set()
    this.jobs = new Map()
    this.stop = new AbortController()
    if (net.demoKey) for (const p of net.peers) this.store.allow(p)
  }

  peers() {
    const peers = new Map(this.store.all('SELECT * FROM peers').map(p => [p.id, p]))
    for (const p of this.net.peers) peers.set(p.id, p)
    return [...peers.values()].map(p => ({
      ...p, allowed: this.store.allowed(p.id), online: false,
      ...this.links.get(p.id), ...(!p.ip ? { online: false, error: '기기 확인 대기' } : {})
    }))
  }

  permit(id, allow) {
    if (this.net.demoKey) throw new Error('데모에서는 연결할 기기가 고정됩니다.')
    if (allow) {
      const p = this.net.peers.find(p => p.id === id)
      if (!p) throw new Error('기기를 찾지 못했습니다.')
      this.store.allow(p)
    } else {
      this.store.revoke(id)
      this.links.delete(id)
      for (const job of this.jobs.values()) if (job.peer === id) job.controller.abort()
    }
  }

  send(data) {
    if (typeof data.peer !== 'string' || !this.store.allowed(data.peer)) throw new Error('허용하지 않은 기기입니다.')
    return this.store.add('out', data.peer, data, 'sending')
  }

  receive(peer, data) {
    if (data.op === 'hello') {
      const [load] = this.store.all("SELECT count(*) n FROM tasks WHERE direction='in' AND state IN ('queued','running')")
      return { agent: this.options.agent, auto: this.options.auto, workload: load.n }
    }
    if (data.op === 'offer') {
      const state = this.options.auto ? 'queued' : 'pending'
      const task = this.store.add('in', peer, data, state)
      this.pump()
      return receipt(task)
    }
    if (data.op === 'poll' && typeof data.id === 'string') {
      const task = this.store.task(data.id)
      if (task?.peer === peer && task.direction === 'in') return receipt(task)
    }
    throw new Error('작업을 찾을 수 없습니다.')
  }

  decide(id, action, text) {
    const task = this.store.task(id)
    if (task?.direction !== 'in' || terminal.has(task.state)) throw new Error('처리할 수 없는 작업입니다.')
    if (action === 'reject') {
      this.jobs.get(id)?.controller.abort()
      return this.store.change(task, 'rejected')
    }
    if (action === 'approve' && task.state === 'pending') {
      this.store.change(task, 'queued')
      this.pump()
      return this.store.task(id)
    }
    if (action === 'publish' && task.state === 'review') {
      return this.store.change(task, 'done', field(text, 32000))
    }
    if (action === 'reply' && task.state === 'running' && this.options.agent === 'session') {
      return this.store.change(task, 'review', field(text, 32000))
    }
    throw new Error('작업 상태가 변경됐습니다. 다시 확인하세요.')
  }

  pump() {
    if (this.stop.signal.aborted || this.jobs.size) return
    const [next] = this.store.all("SELECT * FROM tasks WHERE direction='in' AND state='queued' ORDER BY rowid LIMIT 1")
    if (!next) return
    const task = this.store.change(next, 'running')
    const { agent, thread, auto } = this.options
    const session = agent === 'session'
    if (session && !thread) return this.pump()
    const controller = new AbortController()
    this.jobs.set(task.id, { controller, peer: task.peer })
    const result = session
      ? wakeSession(thread, task.id, controller.signal)
      : execute(this.options, this.store.input(task), controller.signal)
    result.then(answer => {
      if (controller.signal.aborted || session) return
      this.store.change(task, auto || agent === 'demo' ? 'done' : 'review', answer)
    }).catch(err => {
      if (!controller.signal.aborted && this.store.task(task.id)?.state === 'running') {
        this.store.change(task, 'failed', err.message.slice(0, 250))
      }
    }).finally(() => {
      this.jobs.delete(task.id)
      this.pump()
    })
  }

  async sync(peer) {
    const id = peer.id
    const permitted = () => !this.stop.signal.aborted && this.store.allowed(id)
      && this.net.peers.some(p => p.id === id && p.ip === peer.ip)
    try {
      const info = await exchange(this.net, peer, { op: 'hello' })
      if (!permitted()) return
      this.links.set(id, {
        online: true, agent: field(info.agent, 32), auto: info.auto === true,
        workload: Number.isSafeInteger(info.workload) ? info.workload : 0
      })
      const tasks = this.store.all("SELECT * FROM tasks WHERE peer=? AND direction='out' " +
        "AND state NOT IN ('done','failed','rejected')", id)
      for (const task of tasks) {
        if (!permitted()) return
        const msg = task.state === 'sending'
          ? { op: 'offer', id: task.id, project: task.project, prompt: task.prompt, parent: task.parent }
          : { op: 'poll', id: task.id }
        const reply = await exchange(this.net, peer, msg)
        if (!permitted()) return
        if (reply.error) {
          this.store.change(task, 'failed', '상대가 요청을 처리하지 못했습니다.')
          continue
        }
        if (reply.id !== task.id || !['pending','queued','running','review','done','rejected','failed'].includes(reply.state)) {
          throw new Error('잘못된 응답')
        }
        if (task.state !== reply.state) {
          this.store.change(task, reply.state, reply.state === 'done' ? field(reply.result, 32000) : '')
        }
      }
    } catch (err) {
      if (permitted()) this.links.set(id, {
        online: false, error: err.message === '상대 기기에서 연결 허용 필요' ? err.message : '연결 대기'
      })
    }
  }

  async tick() {
    if (this.stop.signal.aborted) return
    await Promise.all(this.net.peers.map(async peer => {
      if (this.syncing.has(peer.id) || !this.store.allowed(peer.id)) return
      this.syncing.add(peer.id)
      try { await this.sync(peer) }
      finally { this.syncing.delete(peer.id) }
    }))
  }

  close() {
    this.stop.abort()
    for (const { controller } of this.jobs.values()) controller.abort()
    this.store.db.close()
  }
}
