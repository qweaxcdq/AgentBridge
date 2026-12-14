import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const terminal = new Set(['done', 'rejected', 'failed'])
export const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/

export function field(s, max) {
  if (typeof s !== 'string' || !s.trim() || s.includes('\0') || s.length > max) {
    throw new Error('빈 내용이거나 입력 길이가 한도를 넘었습니다 (' + max + '자).')
  }
  return s.trim()
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY, direction TEXT, peer TEXT, project TEXT, prompt TEXT, parent TEXT,
        state TEXT, result TEXT DEFAULT '', created INTEGER, updated INTEGER
      );
      CREATE INDEX IF NOT EXISTS task_state ON tasks(direction, state);
    `)
  }

  // Never silently rerun a worker after a crash or with a different local agent.
  recover() {
    this.db.exec("UPDATE tasks SET state='failed', result='실행 중 노드가 종료됐습니다.' " +
      "WHERE direction='in' AND state IN ('queued', 'running')")
  }

  all(sql, ...args) { return this.db.prepare(sql).all(...args) }
  visible() {
    return this.all(`
      WITH recent AS (SELECT id FROM tasks ORDER BY updated DESC LIMIT 80)
      SELECT * FROM tasks WHERE state NOT IN ('done','rejected','failed') OR id IN recent
      ORDER BY created DESC, rowid DESC
    `).map(t => t.parent ? { ...t, previous: this.input(t).previous } : t)
  }
  task(id) { return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id) }
  allowed(id) { return Boolean(this.db.prepare('SELECT 1 FROM peers WHERE id=?').get(id)) }

  allow(peer) {
    this.db.prepare('INSERT OR REPLACE INTO peers VALUES(?,?)').run(peer.id, peer.name)
  }

  revoke(peer) {
    this.db.prepare('DELETE FROM peers WHERE id=?').run(peer)
    this.db.prepare("UPDATE tasks SET state='failed',result='연결 허용을 해제했습니다.',updated=? " +
      "WHERE peer=? AND state NOT IN ('done','failed','rejected')").run(Date.now(), peer)
  }

  add(direction, peer, data, state) {
    const id = direction === 'out' ? randomUUID() : data.id
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('잘못된 작업 ID')
    const project = field(data.project, 48)
    const prompt = field(data.prompt, 8000)
    const parent = data.parent ?? null
    const existing = this.task(id)
    if (existing) {
      if (existing.direction !== direction || existing.peer !== peer || existing.project !== project
          || existing.prompt !== prompt || existing.parent !== parent) throw new Error('작업 ID 충돌')
      return existing
    }
    if (parent !== null) {
      const prev = typeof parent === 'string' && this.task(parent)
      if (!prev || prev.state !== 'done' || prev.direction !== direction
          || prev.peer !== peer || prev.project !== project) throw new Error('이어갈 수 없는 작업입니다.')
    }
    const active = this.db.prepare("SELECT count(*) n FROM tasks WHERE direction=? AND peer=? " +
      "AND state NOT IN ('done','failed','rejected')").get(direction, peer)
    if (active.n >= 20) throw new Error('기기별 대기 작업 한도(20개)를 초과했습니다.')
    const now = Date.now()
    this.db.prepare('INSERT INTO tasks(id,direction,peer,project,prompt,parent,state,created,updated)' +
      ' VALUES(?,?,?,?,?,?,?,?,?)').run(id, direction, peer, project, prompt, parent, state, now, now)
    return this.task(id)
  }

  change(task, state, result = '') {
    const info = this.db.prepare('UPDATE tasks SET state=?,result=?,updated=? WHERE id=? AND state=?')
      .run(state, result, Date.now(), task.id, task.state)
    if (!info.changes) throw new Error('이미 처리된 작업입니다.')
    return this.task(task.id)
  }

  // A follow-up carries only the preceding approved exchange, not private session history.
  input(task) {
    const { id, project, prompt } = task
    const parent = task.parent && this.task(task.parent)
    const previous = parent ? { prompt: parent.prompt, result: parent.result } : undefined
    return { id, project, prompt, previous }
  }
}
