import { field, terminal } from './store.mjs'
import { goalPrompt } from './goal-prompts.mjs'
import { applyEdit, makePatch, sources } from './patch.mjs'

const invalid = message => { throw new Error(message) }
const step = (id, title, dependsOn = []) => ({ id, title, dependsOn, worker: 'local', attempt: 0 })

export function skills(tags = []) {
  if (!Array.isArray(tags) || tags.length > 8) invalid('작업 분야는 최대 8개입니다.')
  return [...new Set(tags.map(tag => field(tag, 32)))]
}

function work(item) {
  const { id, title, worker, dependsOn, acceptance } = item || {}
  if (typeof id !== 'string' || !/^[A-Z][A-Z0-9]{0,11}$/.test(id) || !['local','peer'].includes(worker)
      || !Array.isArray(dependsOn) || dependsOn.length > 3 || new Set(dependsOn).size !== dependsOn.length) {
    invalid('작업 ID, 담당 기기 또는 선행 작업이 잘못됐습니다.')
  }
  return { ...step(id, field(title, 200), dependsOn), worker, acceptance: field(acceptance, 200), file: item.file ?? undefined }
}

function validate(tasks, files = []) {
  if (!Array.isArray(tasks) || tasks.length < 2 || tasks.length > 6) invalid('계획에는 작업이 2~6개 필요합니다.')
  const items = tasks.map(work)
  if (new Set(items.map(t => t.id)).size !== items.length) invalid('중복된 작업 ID입니다.')
  if (new Set(items.map(t => t.worker)).size !== 2) invalid('두 기기 모두에 작업이 필요합니다.')
  const editors = items.filter(t => t.file !== undefined)
  if (editors.length !== files.length || new Set(editors.map(t => t.worker)).size !== files.length
      || files.some(f => !editors.some(t => t.file === f.name))) invalid('선택한 파일을 기기별로 하나씩 배정해야 합니다.')
  const done = new Set()
  while (done.size < items.length) {
    const ready = items.find(t => !done.has(t.id) && t.dependsOn.every(id => done.has(id)))
    if (!ready) invalid('선행 작업이 누락됐거나 서로를 기다리는 순환이 있습니다.')
    done.add(ready.id)
  }
  return items
}

export function createGoal(store, local, peer, data, proposal) {
  if (!peer?.allowed || !peer.online || !peer.collaboration) invalid('연결된 협업 지원 기기를 선택하세요.')
  if (proposal && data.files !== undefined) invalid('파일은 로컬 화면에서만 선택할 수 있습니다.')
  const files = data.files === undefined ? undefined : sources(data.files)
  const goal = store.add('goal', peer.id, { project: data.project, prompt: field(data.goal, 800) }, proposal ? 'pending' : 'running')
  store.savePlan(goal.id, {
    steps: [step('plan', '협업 계획 수립')], events: [], calls: 0, questions: 0, retries: 0, files,
    members: { local, peer: { agent: peer.agent, skills: peer.skills, workload: peer.workload, auto: peer.auto } }
  })
  return goal
}

export function controlGoal(store, data) {
  const goal = typeof data.id === 'string' && store.task(data.id)
  if (goal?.direction !== 'goal' || terminal.has(goal.state)) invalid('진행 중인 협업을 선택하세요.')
  if (data.op === 'stopGoal') return store.stopGoal(goal, 'rejected', '소유자가 협업을 중단했습니다.')
  if (!store.allowed(goal.peer)) invalid('허용하지 않은 기기입니다.')
  if (data.op === 'resumeGoal' && goal.state === 'pending') return store.change(goal, 'running')
  if (goal.state !== 'running') invalid('협업을 먼저 승인하세요.')
  const plan = store.plan(goal.id)
  if (data.op === 'shareStep' && plan.steps.some(s => s.ref && s.ref === data.ref)) {
    const task = store.task(data.ref)
    if (task?.direction === 'out' && task.state === 'confirm') {
      store.change(task, 'sending')
      return goal
    }
  }
  const target = plan.steps.find(s => s.id === data.step)
  if (data.op === 'answerStep' && target?.askUser) {
    target.answer = field(data.answer, 300)
    delete target.askUser
    store.savePlan(goal.id, plan)
    return goal
  }
  invalid('이미 처리됐거나 확인할 수 없는 단계입니다.')
}

function resolve(plan, item, reply) {
  if (reply.add) {
    const added = work(reply.add)
    item.dependsOn.push(added.id)
    const tasks = [...plan.steps.slice(1, -1), added]
    validate(tasks, plan.files)
    plan.steps.splice(-1, 0, added)
    plan.steps.at(-1).dependsOn.push(added.id)
    item.answer = added.id + '의 결과를 참고하세요.'
    plan.events.push(item.id + '의 선행 작업 추가 · ' + added.title)
  } else if (reply.askUser) {
    item.askUser = field(reply.askUser, 300)
  } else {
    item.answer = field(reply.answer, 300)
    plan.events.push(item.id + ' 답변 · ' + item.answer)
  }
}

function verify(store, goal, plan, item, reply) {
  if (reply.verdict === 'pass') {
    if (plan.files) makePatch(plan.files)
    item.output = field(reply.evidence, 800)
    store.change(goal, 'done', field(reply.result, 5000))
    return
  }
  const tasks = plan.steps.slice(1, -1)
  const target = tasks.find(t => t.id === reply.task)
  if (reply.verdict !== 'retry' || !target) invalid('검증 결과 또는 수정 대상이 잘못됐습니다.')
  const reason = field(reply.reason, 300)
  if (++plan.retries > 2) invalid('수정 한도에 도달했습니다. ' + reason)
  // Invalidate every consumer of the changed input, even for plans in reverse order.
  const affected = new Set([target.id])
  for (let size = 0; size !== affected.size; ) {
    size = affected.size
    for (const t of tasks) if (t.dependsOn.some(id => affected.has(id))) affected.add(t.id)
  }
  for (const t of tasks) {
    if (!affected.has(t.id)) continue
    if (t.file) delete plan.files.find(f => f.name === t.file).revised
    delete t.output
    delete t.question
    delete t.answer
    delete t.reason
  }
  target.reason = reason
  plan.events.push([...affected].join(', ') + ' 다시 실행 · ' + reason)
}

function collect(store, goal, plan, item, task) {
  if (task.state !== 'done') invalid(item.title + ' · ' + (task.result || (task.state === 'rejected' ? '상대가 거절했습니다.' : '처리에 실패했습니다.')))
  let reply
  try { reply = JSON.parse(task.result.replace(/^```(?:json)?\s*|\s*```$/gi, '')) } catch {}
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) invalid(item.title + ' · JSON 형식의 응답이 필요합니다.')
  delete item.ref
  if (item.id === 'plan') {
    const tasks = validate(reply.tasks, plan.files)
    plan.steps.push(...tasks, step('check', '결과 대조와 통합', tasks.map(t => t.id)))
    item.output = '두 기기에 작업 ' + tasks.length + '건을 배정했습니다.'
  } else if (item.id === 'check') {
    verify(store, goal, plan, item, reply)
  } else if (item.question && !item.answer) {
    resolve(plan, item, reply)
  } else if (reply.question) {
    if (item.question || ++plan.questions > 2) invalid('같은 작업의 재질문 또는 협업 질문 한도를 확인하세요.')
    item.question = field(reply.question, 300)
    plan.events.push(item.id + ' 질문 · ' + item.question)
  } else {
    if (item.file) applyEdit(plan.files.find(f => f.name === item.file), reply.edit)
    else if (reply.edit) invalid('배정되지 않은 파일 변경입니다.')
    item.output = field(reply.result, 1400)
  }
}

function dispatch(store, options, goal, plan, item) {
  const sources = item.dependsOn.map(id => plan.steps.find(s => s.id === id))
  if (sources.some(s => !s.output)) return
  if (++plan.calls > 20) invalid('협업 실행 한도 20회에 도달했습니다.')
  const inputs = sources.map(({ id, title, acceptance, output }) => ({ id, title, acceptance, result: output }))
  const { id, title, acceptance, question, answer, reason } = item
  const kind = id === 'plan' || id === 'check' ? id : question && !answer ? 'resolve' : 'work'
  const source = plan.files?.find(f => f.name === item.file)
  const context = kind === 'plan' ? { members: plan.members, files: plan.files }
    : kind === 'check' ? { inputs, files: plan.files } : { task: { id, title, acceptance }, inputs, question, answer, reason, source }
  const prompt = goalPrompt(kind, goal.prompt, context)
  const remote = kind === 'work' && item.worker === 'peer'
  const automatic = !plan.files && (options.auto || options.agent === 'demo')
  const state = remote ? (automatic ? 'sending' : 'confirm') : 'queued'
  const task = store.add(remote ? 'out' : 'local', goal.peer, { project: goal.project, prompt }, state, goal.id)
  item.ref = task.id
  if (kind !== 'resolve' && !answer) item.attempt++
}

// All output consumption and successor creation commit together. A retry always has a fresh task ID.
export function advanceGoal(store, options, goal) {
  const plan = store.plan(goal.id)
  let changed = false
  for (const item of [...plan.steps]) {
    if (!item.ref) continue
    const task = store.task(item.ref)
    if (!terminal.has(task.state)) continue
    collect(store, goal, plan, item, task)
    changed = true
  }
  for (const item of plan.steps) {
    if (item.ref || item.output || item.askUser) continue
    dispatch(store, options, goal, plan, item)
    if (item.ref) changed = true
  }
  if (changed) store.savePlan(goal.id, plan)
}
