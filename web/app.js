const $ = selector => document.querySelector(selector)
if (location.hash) {
  sessionStorage.setItem('admin', location.hash.slice(1))
  history.replaceState(null, '', '/')
}
const key = sessionStorage.getItem('admin') || 'demo'
const states = {
  pending: '승인 대기', sending: '전송 대기', queued: '실행 대기', running: '작업 중',
  review: '결과 검토', done: '완료', rejected: '거절', failed: '실패',
  waiting: '선행 대기', confirm: '발송 확인', question: '답변 필요', stopped: '중단'
}
const agents = { demo: '데모', session: '기존 세션', codex: 'Codex', claude: 'Claude', ollama: 'Ollama' }
const drafts = new Map()
let data, filter = 'all', selected, parent, detailKey, listKey, deviceKey, busy = false

function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (cls) node.className = cls
  return node
}

function button(label, fn, cls) {
  const b = el('button', label, cls)
  b.type = 'button'
  b.onclick = fn
  return b
}

async function api(op, fields = {}) {
  const res = await fetch('/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bridge': key },
    body: JSON.stringify({ op, ...fields }), signal: AbortSignal.timeout(4000)
  })
  const response = await res.json()
  if (!res.ok) throw new Error(response.error)
  return response
}

function notify(text) {
  $('#notice').hidden = !text
  $('#notice').textContent = text
}

async function act(op, fields) {
  if (busy) return
  busy = true
  const dialog = $('dialog[open]')
  try {
    const res = await api(op, fields)
    if (op === 'reject' || op === 'publish') drafts.delete(fields.id)
    if (op === 'answerStep') drafts.delete(fields.id + fields.step)
    if (op === 'send' || op === 'startGoal') {
      selected = res.id
      filter = op === 'send' ? 'out' : 'goal'
      $('#compose').close()
    }
    if (dialog) dialog.querySelector('.error').textContent = ''
    await refresh()
  } catch (err) {
    if (dialog) dialog.querySelector('.error').textContent = err.message
    else notify(err.message)
  } finally { busy = false }
}

const allowed = () => data.peers.filter(p => p.allowed)
const nameOf = id => data.peers.find(p => p.id === id)?.name || id
const status = state => el('span', states[state], 'badge ' + state)
const mode = p => (agents[p.agent] || p.agent) + ' · ' + (p.auto ? '자동 처리' : '직접 승인')

function route() {
  const peer = allowed().find(p => p.id === $('#target').value)
  $('#collaborate').disabled = !peer?.online || !peer.collaboration
  $('#collaborate').title = $('#collaborate').disabled ? '양쪽에 Agent Bridge 0.2 이상을 실행하고 연결하세요.' : ''
  $('.route').classList.toggle('connected', Boolean(peer?.online))
  const routeName = { direct: '직접 연결', 'peer-relay': '기기 중계', derp: 'DERP 중계' }[peer?.route]
  const online = routeName || '연결됨'
  $('#online').textContent = peer?.online ? (peer.workload ? online + ' · 처리 중 ' + peer.workload + '건' : online) : '연결 대기'
  $('#theirs').textContent = peer?.online ? mode(peer) : (peer?.error ||
    (data.peers.length ? '기기 관리에서 허용' : 'Tailscale 기기 대기'))
}

function devices() {
  const next = JSON.stringify([data.self, data.peers, data.auto, data.agent])
  if (deviceKey === next) return
  deviceKey = next
  document.title = data.self.name + ' · Agent Bridge'
  $('#mode').textContent = data.demo ? '로컬 데모' : 'Tailscale'
  $('#me').textContent = data.self.name
  $('#mine').textContent = mode(data)
  const demoNote = data.agent === 'demo' && data.peers[0]?.agent === 'demo'
    ? '두 노드는 이 컴퓨터에서 예시 응답으로 협업해요. 실제 AI를 호출하지 않으며 종료하면 작업 기록이 사라져요.'
    : '두 노드는 이 컴퓨터에서 실행돼요. 실제 AI에 전달한 요청은 계정 사용량이 차감될 수 있어요. 종료하면 작업함 기록이 사라져요.'
  $('#note').textContent = data.demo ? demoNote
    : '이 기기의 작업 기록은 로컬에 저장돼요. 상대에게 보낼 자료에 개인 정보나 인증 키가 없는지 확인하세요.'
  if (data.demo) {
    const link = $('#switch')
    link.hidden = false
    link.href = 'http://127.0.0.1:' + data.otherPort + '/' + (key === 'demo' ? '' : '#' + key)
    link.textContent = data.peers[0].name + ' 화면 열기 ↗'
  }
  const peers = allowed()
  const target = $('#target'), saved = target.value
  target.replaceChildren(...peers.map(p => new Option(p.name, p.id)))
  if (!peers.length) target.add(new Option('미지정', ''))
  if (peers.some(p => p.id === saved)) target.value = saved
  target.disabled = peers.length < 2
  $('#new').disabled = !peers.length
  route()
  $('#guide').textContent = data.demo ? '로컬 데모에서는 두 기기가 자동으로 연결돼요.'
    : '양쪽에서 서로의 기기를 허용해야 해요. ' + (data.auto ? '허용한 기기는 자동으로 작업을 실행하고 답변을 받습니다.' : '받은 작업은 승인 후 실행돼요.')
  const list = $('#peerlist')
  list.replaceChildren()
  for (const p of [data.self, ...data.peers]) {
    const item = el('div', null, 'peer')
    const label = el('div', p.name + (p === data.self ? ' (내 기기)' : ''))
    label.append(el('small', (p.ip || '주소 확인 대기') + ' · ' + p.id))
    if (p.skills?.length) label.append(el('small', '작업 분야 · ' + p.skills.join(', ')))
    item.append(label)
    if (p !== data.self && !data.demo) {
      item.append(button(p.allowed ? '허용 해제' : '연결 허용', () => {
        if (p.allowed && !confirm('이 기기와 진행 중인 작업을 중지하고 연결을 해제할까요? 이미 전달된 원격 작업은 계속될 수 있어요.')) return
        act('permit', { id: p.id, allow: !p.allowed })
      }))
    }
    list.append(item)
  }
  if (!data.peers.length) list.append(el('p', '현재 보이는 상대 기기가 없어요. 같은 Tailscale 네트워크에 상대 기기를 연결하세요.', 'empty'))
}

function compose(prev, goal = false) {
  parent = prev?.id
  $('#form').reset()
  $('#form').dataset.op = goal ? 'startGoal' : 'send'
  $('#compose .error').textContent = ''
  $('#compose-title').textContent = goal ? '두 기기로 협업하기' : prev ? '이어서 요청하기' : '작업 보내기'
  $('#recipient-label').textContent = goal ? '함께할 기기' : '받는 기기'
  $('#prompt-label').textContent = goal ? '공동 목표' : '작업 요청'
  $('#prompt').maxLength = goal ? 800 : 8000
  $('#prompt').placeholder = goal ? '두 기기가 함께 만들 텍스트 결과와 완료 조건을 적어 주세요.' : '필요한 맥락과 원하는 결과를 적어 주세요.'
  $('#example').hidden = !goal
  $('#form .primary').textContent = goal ? '계획하고 시작하기' : '요청 보내기'
  const choices = allowed().filter(p => !goal || (p.online && p.collaboration))
  $('#recipient').replaceChildren(...choices.map(p => new Option(p.name + (p.online ? '' : ' (연결 대기)'), p.id)))
  $('#recipient').value = prev?.peer || $('#target').value
  $('#recipient').disabled = Boolean(prev)
  $('#source-options').hidden = !goal
  $('#sources').required = false
  $('#project').value = prev?.project || ''
  $('#project').readOnly = Boolean(prev)
  $('#context').textContent = prev ? '상대 에이전트에 직전 요청과 답변을 함께 전달해요.' : '공유 가능한 내용만 보내세요. 연결이 끊기면 재연결 후 자동 전송돼요.'
  if (goal) sourceOptions()
  $('#compose').showModal()
  $(prev ? '#prompt' : '#project').focus()
}

function sourceOptions() {
  const peer = data.peers.find(p => p.id === $('#recipient').value)
  const type = $('#source-type')
  const demo = data.agent === 'demo' || peer?.agent === 'demo'
  type.querySelector('[value=files]').disabled = demo
  if (type.value === 'files' && demo) type.value = 'text'
  $('#pick-files').hidden = type.value !== 'files'
  $('#sources').required = type.value === 'files'
  $('#context').textContent = goalNotice(type.value !== 'text')
  if (type.value === 'example' && !$('#prompt').value) $('#example').click()
}

function goalNotice(files) {
  if (files) return '파일 두 개의 원문과 목표를 이 기기의 AI에 전달하고 작업함에 저장해요. 상대 기기로 보내기 전 요청 원문을 확인하세요. 최대 20회 호출하며, 원본 수정과 코드 실행은 하지 않아요.'
  if (data.agent === 'demo' && data.peers.every(p => p.agent === 'demo')) {
    return '예시 응답으로 계획, 분담, 검증을 진행해요. 로그인 예시에서는 질문과 부분 수정까지 볼 수 있어요.'
  }
  return '텍스트만 처리하며 두 기기를 합쳐 최대 20회 호출해요. ' +
    (data.auto || data.agent === 'demo' ? '목표와 필요한 선행 결과를 상대 기기에 자동으로 전달해요.' : '상대 기기로 보내기 전 내용을 확인할 수 있어요.')
}

function detail(t) {
  const pane = $('#detail')
  const next = JSON.stringify([t, t && nameOf(t.peer), allowed().map(p => p.id)])
  if (detailKey === next) return
  detailKey = next
  pane.replaceChildren()
  if (!t) {
    const empty = el('div', null, 'empty')
    if (!allowed().length) {
      empty.append(el('h2', data.peers.length ? '협업 기기를 선택하세요' : '두 번째 기기를 기다리고 있어요'))
      empty.append(el('p', data.peers.length ? '양쪽에서 서로의 기기를 허용하면 작업을 주고받을 수 있어요.'
        : '상대도 같은 Tailscale 네트워크에 접속하고 Agent Bridge를 실행해주세요.'))
      empty.append(button('기기 확인하기', () => $('#manage').showModal(), 'secondary'))
    } else {
      empty.textContent = '작업 보내기로 협업을 시작하세요.'
    }
    pane.append(empty)
    return
  }
  if (t.direction === 'goal') return goalDetail(pane, t)
  const incoming = t.direction === 'in'
  const names = [data.self.name, nameOf(t.peer)]
  if (incoming) names.reverse()
  const meta = el('div', null, 'meta')
  meta.append(status(t.state), el('span', incoming ? '받은 작업' : '보낸 작업'),
    el('time', new Date(t.created).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })))
  pane.append(meta, el('h2', t.project), el('p', names.join('  →  '), 'path'))
  if (t.parent) {
    const prior = t.previous
    const context = el('details')
    context.append(el('summary', '직전 대화 확인'))
    context.open = incoming && t.state === 'pending'
    context.append(el('div', prior.prompt + '\n\n' + prior.result, 'message'))
    pane.append(context)
  }
  pane.append(el('p', t.prompt, 'message'))
  const footer = el('div', null, 'foot')
  const actions = el('div', null, 'actions')
  const run = op => act(op, { id: t.id })
  let hint
  if (incoming && t.state === 'review') {
    const label = el('label', '전송할 답변')
    const draft = el('textarea')
    draft.rows = 7
    draft.maxLength = 32000
    draft.value = drafts.get(t.id) ?? t.result
    draft.oninput = () => drafts.set(t.id, draft.value)
    label.append(draft)
    pane.append(label)
    hint = '아직 상대에게 공개되지 않았어요. 필요한 부분만 남기고 보내세요.'
    actions.append(button('답변 보내기', () => act('publish', { id: t.id, result: draft.value }), 'primary'))
  } else if (t.result) {
    const result = el('div', null, 'result')
    result.append(el('h3', t.state === 'done' ? '작업 결과' : '처리 안내'), el('div', t.result, 'message'))
    pane.append(result)
  }
  if (incoming && t.state === 'pending') {
    hint = data.agent === 'demo' ? '승인하면 데모 에이전트가 예시 응답을 보내요.'
      : '승인하면 이 기기의 ' + agents[data.agent] + ' 에이전트에 요청을 전달해요. 응답은 검토 후 전송돼요.'
    actions.append(button('승인하고 실행', () => run('approve'), 'primary'))
  }
  if (incoming && ['pending','running','queued','review'].includes(t.state)) {
    actions.append(button(t.state === 'review' ? '답변 폐기' : '거절', () => run('reject')))
  }
  if (!incoming && t.state === 'done' && allowed().some(p => p.id === t.peer)) {
    actions.append(button('이어서 요청하기', () => compose(t), 'primary'))
  }
  if (t.state === 'running' && incoming && data.agent === 'session') hint = '연결한 AI 세션에서 bridge_inbox로 확인하고 bridge_reply로 답하세요.'
  hint ??= { pending: '상대 기기에서 승인을 기다리고 있어요.', sending: '연결되면 자동으로 전달해요.',
    review: '상대가 답변을 검토하고 있어요.', rejected: '이 요청은 거절됐어요.',
    failed: '작업을 완료하지 못했어요.', running: '에이전트가 작업을 처리하고 있어요.', queued: '먼저 받은 작업을 처리 중이에요.' }[t.state]
  if (hint) footer.append(el('p', hint, 'hint'))
  if (actions.childElementCount) footer.append(actions)
  if (footer.childElementCount) pane.append(footer)
}

function goalStatus(goal) {
  if (goal.state === 'rejected') return 'stopped'
  if (goal.state !== 'running') return goal.state
  return goal.steps.find(s => ['confirm','question'].includes(s.state))?.state || 'running'
}

function goalDetail(pane, goal) {
  const { id, steps, state } = goal
  const meta = el('div', null, 'meta')
  meta.append(status(goalStatus(goal)), el('span', goal.files ? '파일 협업' : '텍스트 협업'), el('span', data.self.name + ' ↔ ' + nameOf(goal.peer)))
  pane.append(meta, el('h2', goal.project), el('p', goal.prompt, 'goal-prompt'))
  if (goal.files) pane.append(el('p', goal.files.join(' · ') + ' · 원본 유지', 'hint'))
  if (goal.result) {
    const result = el('div', null, 'result')
    result.append(el('h3', state === 'done' ? '통합 결과' : '처리 안내'), el('div', goal.result, 'message'))
    if (state === 'done' && goal.files) {
      const preview = button('변경안 확인', async () => {
        try {
          const { patch } = await api('patch', { id })
          const download = button('Git 패치 내려받기', () => {
            const save = window.webkit?.messageHandlers?.savePatch
            if (save) return save.postMessage(patch)
            const link = el('a')
            link.href = URL.createObjectURL(new Blob([patch], { type: 'text/x-diff' }))
            link.download = 'bridge-' + id.slice(0, 8) + '.patch'
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 1000)
          }, 'primary')
          const diff = el('pre', null, 'message')
          for (const line of patch.slice(0, -1).split('\n')) {
            const style = line.startsWith('diff ') ? 'filename' : line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : ''
            diff.append(el('span', line + '\n', style))
          }
          preview.replaceWith(diff, download)
        } catch (err) { notify(err.message) }
      })
      result.append(el('p', '코드를 실행하지 않았어요. 원본과 변경 내용을 대조한 뒤 적용하세요.', 'hint'), preview)
    }
    pane.append(result)
  }
  if (state === 'pending') pane.append(el('p', goalNotice(goal.files), 'hint'))
  const list = el('ol', null, 'steps')
  for (const step of steps) {
    const item = el('li')
    const row = el('div', null, 'row')
    const name = step.resolving ? data.self.name + ' · 질문 확인 중' : step.worker === 'peer' ? nameOf(goal.peer) : data.self.name
    const tag = ['plan','check'].includes(step.id) ? '' : step.id + ' · '
    row.append(el('strong', tag + step.title), status(step.state))
    const wait = step.dependsOn.length ? ' · ' + step.dependsOn.join(', ') + ' 이후' : ''
    const attempt = step.attempt > 1 ? ' · ' + step.attempt + '차' : step.answer ? ' · 질문 후 계속' : ''
    item.append(row, el('small', name + (step.file ? ' · ' + step.file : '') + wait + attempt, 'hint'))
    if (step.output) {
      const result = el('details')
      result.append(el('summary', step.id === 'check' ? '검증 근거' : '결과 보기'), el('p', step.output, 'message'))
      item.append(result)
    }
    if (step.preview && state === 'running') {
      const preview = el('details')
      preview.open = true
      preview.append(el('summary', '상대에게 보낼 원문'), el('p', step.preview, 'message'))
      item.append(preview, button('확인하고 보내기', () => act('shareStep', { id, ref: step.ref }), 'primary'))
    }
    if (step.askUser && state === 'running') {
      const label = el('label', step.askUser)
      const answer = el('textarea')
      answer.maxLength = 300
      answer.value = drafts.get(id + step.id) || ''
      answer.oninput = () => drafts.set(id + step.id, answer.value)
      label.append(answer)
      item.append(label, button('답하고 계속하기', () => act('answerStep', { id, step: step.id, answer: answer.value }), 'primary'))
    }
    list.append(item)
  }
  pane.append(list)
  if (goal.events.length) {
    const history = el('div', null, 'history')
    history.append(el('strong', '질문과 계획 변경'))
    for (const event of goal.events) history.append(el('p', event))
    pane.append(history)
  }
  if (state === 'running' || state === 'pending') {
    const actions = el('div', null, 'actions')
    if (state === 'pending') actions.append(button('승인하고 진행', () => act('resumeGoal', { id }), 'primary'))
    if (steps.some(s => ['pending','review'].includes(s.state))) {
      pane.append(el('p', nameOf(goal.peer) + ' 작업함에서 요청이나 결과를 확인해 주세요.', 'hint'))
    } else if (data.agent === 'session' && steps.some(s => (s.worker === 'local' || s.resolving) && s.state === 'running')) {
      pane.append(el('p', '연결한 세션의 bridge_inbox에서 작업을 받아 bridge_reply로 답하세요.', 'hint'))
    }
    actions.append(button('협업 중단', () => {
      if (confirm('새 작업과 로컬 실행을 중단할까요? 이미 전달한 원격 작업은 계속될 수 있어요.')) act('stopGoal', { id })
    }))
    pane.append(actions)
  }
}

function tasks() {
  const waiting = data.tasks.filter(t => t.direction === 'in' && ['pending','review'].includes(t.state)).length
  const received = $('button[data-filter="in"]')
  const label = waiting ? '받은 작업 (' + waiting + ')' : '받은 작업'
  if (received.textContent !== label) received.textContent = label
  const visible = data.tasks.filter(t => filter === 'all' || filter === t.direction)
  const current = visible.find(t => t.id === selected) || visible[0]
  selected = current?.id
  const next = JSON.stringify([filter, selected, visible.map(t => [t.id,t.direction === 'goal' ? goalStatus(t) : t.state,nameOf(t.peer)])])
  if (listKey !== next) {
    listKey = next
    for (const tab of document.querySelectorAll('nav button')) tab.setAttribute('aria-pressed', tab.dataset.filter === filter)
    const list = $('#list')
    list.replaceChildren()
    if (!visible.length) list.append(el('p', '표시할 작업이 없어요.', 'empty'))
    for (const t of visible) {
      const b = button(null, () => { selected = t.id; tasks() }, 'item')
      b.setAttribute('aria-current', t === current)
      const top = el('span', null, 'row')
      const group = t.direction === 'goal'
      const label = group ? '협업 · ' : t.direction === 'in' ? '↙  ' : '↗  '
      top.append(el('span', label + nameOf(t.peer), 'truncate'), status(group ? goalStatus(t) : t.state))
      const bottom = el('small', null, 'row')
      bottom.append(el('span', t.project, 'truncate'), el('time', new Date(t.created).toLocaleTimeString('ko-KR', { timeStyle: 'short' })))
      b.append(top, el('span', t.prompt, 'summary'), bottom)
      list.append(b)
    }
  }
  detail(current)
}

let version = 0
async function refresh() {
  const request = ++version
  try {
    const state = await api('state')
    if (request !== version) return
    data = state
    notify(data.error)
    devices()
    tasks()
  } catch (err) {
    notify(err instanceof TypeError ? '로컬 Bridge와 연결이 끊겼어요. 다시 연결을 시도하고 있어요.' : err.message)
  }
}
$('#new').onclick = () => compose()
$('#collaborate').onclick = () => compose(null, true)
$('#source-type').onchange = sourceOptions
$('#recipient').onchange = () => { if (!$('#source-options').hidden) sourceOptions() }
$('#example').onclick = () => {
  $('#project').value ||= '로그인 설계'
  $('#prompt').value = $('#source-type').value === 'example'
    ? '로그인 실패 시 서버와 화면 모두 message 필드를 쓰도록 두 파일을 수정해 줘. 성공 시 홈 이동은 유지해 줘.'
    : '로그인 성공 시 홈 이동, 비밀번호 오류 시 안내를 위한 공통 명세와 화면 동작, 서버 테스트 사례를 작성하고 서로 일치하는지 확인해 줘.'
  $('#prompt').focus()
}
$('#devices').onclick = () => $('#manage').showModal()
$('#target').onchange = route
$('#form').onsubmit = async e => {
  e.preventDefault()
  const op = $('#form').dataset.op
  const body = op === 'startGoal' ? { goal: $('#prompt').value } : { parent, prompt: $('#prompt').value }
  const peer = $('#recipient').value, project = $('#project').value
  if (op === 'startGoal' && $('#source-type').value === 'example') body.example = true
  if (op === 'startGoal' && $('#source-type').value === 'files') {
    const files = [...$('#sources').files]
    if (files.length !== 2 || files.some(f => f.size > 8000)) {
      $('#compose .error').textContent = '2,000자 이내의 작은 파일 두 개를 선택하세요.'
      return
    }
    try {
      const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      body.files = await Promise.all(files.map(async f => ({ name: f.name, text: utf8.decode(await f.arrayBuffer()) })))
    } catch {
      $('#compose .error').textContent = 'UTF-8 텍스트 파일을 확인하세요.'
      return
    }
    if (!$('#compose').open) return
  }
  act(op, { peer, project, ...body })
}
for (const b of document.querySelectorAll('.close')) b.onclick = () => b.closest('dialog').close()
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { filter = b.dataset.filter; tasks() }
await refresh()
setInterval(() => { if (!busy && !document.hidden) refresh() }, 1100)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
