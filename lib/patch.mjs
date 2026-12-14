import { createHash } from 'node:crypto'

const sourceName = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.(?:m?js|cjs|jsx|tsx?|json|html|css|md|txt|py|rs|go|java|swift|c|cpp|h|hpp)$/u

function content(text, max) {
  if (typeof text !== 'string' || !text.trim() || text.length > max || text.includes('\0') || !text.isWellFormed()) {
    throw new Error('파일 내용을 확인하세요. UTF-8 텍스트 ' + max + '자까지 가능합니다.')
  }
}

export function sources(files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('작업할 파일 두 개를 선택하세요.')
  const names = new Set()
  return files.map(({ name, text }) => {
    if (typeof name !== 'string' || name.length > 100 || !sourceName.test(name)
        || names.has(name.normalize().toLowerCase())) throw new Error('서로 다른 소스 파일 이름 두 개가 필요합니다.')
    names.add(name.normalize().toLowerCase())
    content(text, 2000)
    const base = createHash('sha256').update(text).digest('hex').slice(0, 16)
    return { name, text, base }
  })
}

export function applyEdit(file, edit) {
  const { base, before, after } = edit || {}
  if (base !== file.base || typeof before !== 'string' || !before || typeof after !== 'string' || after === before
      || Object.keys(edit).some(k => !['base','before','after'].includes(k))) {
    throw new Error(file.name + '의 원본 버전 또는 변경 형식이 다릅니다.')
  }
  const at = file.text.indexOf(before)
  if (at < 0 || at !== file.text.lastIndexOf(before)) throw new Error(file.name + '에서 원문이 정확히 한 번 일치해야 합니다.')
  const revised = file.text.slice(0, at) + after + file.text.slice(at + before.length)
  content(revised, 4000)
  if (file.name.endsWith('.json')) {
    try { JSON.parse(revised) } catch { throw new Error(file.name + ' 변경 후 JSON 문법 오류가 있습니다.') }
  }
  file.revised = revised
}

function lines(text) {
  const parts = text.split('\n')
  const last = parts.pop()
  if (last) parts.push(last + '\n\\ No newline at end of file')
  return parts
}

// The full original is the patch context. No path or diff header comes from a model.
export function makePatch(files) {
  return files.map(({ name, text, revised }) => {
    if (!revised) throw new Error('모든 파일의 변경안이 필요합니다.')
    const a = lines(text), b = lines(revised)
    let from = 0, endA = a.length, endB = b.length
    while (from < Math.min(endA, endB) && a[from] === b[from]) from++
    while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
    const mark = (prefix, rows) => rows.map(line => prefix + line + '\n').join('')
    return 'diff --git a/' + name + ' b/' + name + '\n--- a/' + name + '\n+++ b/' + name +
      '\n@@ -1,' + a.length + ' +1,' + b.length + ' @@\n' +
      mark(' ', a.slice(0, from)) + mark('-', a.slice(from, endA)) + mark('+', b.slice(from, endB)) + mark(' ', a.slice(endA))
  }).join('')
}
