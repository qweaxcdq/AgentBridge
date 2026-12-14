const $ = selector => document.querySelector(selector)
if (location.hash) {
  sessionStorage.setItem('admin', location.hash.slice(1))
  history.replaceState(null, '', '/')
}
const key = sessionStorage.getItem('admin') || 'demo'
const states = {
  pending: '승인 대기', sending: '전송 대기', queued: '실행 대기', running: '작업 중',
  review: '결과 검토', done: '완료', rejected: '거절', failed: '실패'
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
    if (op === 'send') {
      selected = res.id
      filter = 'out'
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
    ? '데모 에이전트는 요청을 그대로 돌려줘요. 두 노드는 이 컴퓨터에서만 통신하고 종료하면 작업 기록이 사라져요.'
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

function compose(prev) {
  parent = prev?.id
  $('#form').reset()
  $('#compose .error').textContent = ''
  $('#compose-title').textContent = prev ? '이어서 요청하기' : '작업 보내기'
  $('#recipient').replaceChildren(...allowed().map(p => new Option(p.name + (p.online ? '' : ' (연결 대기)'), p.id)))
  $('#recipient').value = prev?.peer || $('#target').value
  $('#recipient').disabled = Boolean(prev)
  $('#project').value = prev?.project || ''
  $('#project').readOnly = Boolean(prev)
  $('#context').textContent = prev ? '상대 에이전트에 직전 요청과 답변을 함께 전달해요.' : '공유 가능한 내용만 보내세요. 연결이 끊기면 재연결 후 자동 전송돼요.'
  $('#compose').showModal()
  $(prev ? '#prompt' : '#project').focus()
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
    hint = data.agent === 'demo' ? '승인하면 데모 에이전트가 요청을 그대로 돌려줘요.'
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

function tasks() {
  const waiting = data.tasks.filter(t => t.direction === 'in' && ['pending','review'].includes(t.state)).length
  const received = $('button[data-filter="in"]')
  const label = waiting ? '받은 작업 (' + waiting + ')' : '받은 작업'
  if (received.textContent !== label) received.textContent = label
  const visible = data.tasks.filter(t => filter === 'all' || filter === t.direction)
  const current = visible.find(t => t.id === selected) || visible[0]
  selected = current?.id
  const next = JSON.stringify([filter, selected, visible.map(t => [t.id,t.state,nameOf(t.peer)])])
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
      top.append(el('span', (t.direction === 'in' ? '↙  ' : '↗  ') + nameOf(t.peer), 'truncate'), status(t.state))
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
$('#devices').onclick = () => $('#manage').showModal()
$('#target').onchange = route
$('#form').onsubmit = e => {
  e.preventDefault()
  act('send', { parent, peer: $('#recipient').value, project: $('#project').value, prompt: $('#prompt').value })
}
for (const b of document.querySelectorAll('.close')) b.onclick = () => b.closest('dialog').close()
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { filter = b.dataset.filter; tasks() }
await refresh()
setInterval(() => { if (!busy && !document.hidden) refresh() }, 1100)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
