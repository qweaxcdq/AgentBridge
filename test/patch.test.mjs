import test from 'node:test'
import assert from 'node:assert/strict'
import { sources, applyEdit, makePatch } from '../lib/patch.mjs'

const files = [{ name: 'view.mjs', text: 'const x = 1\n' }, { name: 'server.json', text: '{"x":1}' }]

test('file names and content come only from two unique, bounded source snapshots', () => {
  for (const name of ['../attack.js','dir/foo.js','/tmp/foo.js','.env','key.pem','VIEW.mjs','a\nb.js']) {
    assert.throws(() => sources([files[0], { name, text: 'a' }]))
  }
  for (const text of ['', 'x'.repeat(2001), 'a\0b', '\udc00']) {
    assert.throws(() => sources([files[0], { name: 'z.js', text }]))
  }
  assert.throws(() => sources([files[0]]))
  assert.throws(() => sources([...files, files[1]]))
})

test('only exact, unique edits to the assigned snapshot may produce a patch', () => {
  const pair = sources(files)
  const [js, json] = pair
  const edit = { base: js.base, before: '1', after: '2' }
  assert.throws(() => applyEdit(js, { ...edit, base: 'old' }))
  assert.throws(() => applyEdit(js, { ...edit, before: 'missing' }))
  assert.throws(() => applyEdit(js, { ...edit, before: ' ' }))
  assert.throws(() => applyEdit(js, { ...edit, name: 'other.js' }))
  assert.throws(() => applyEdit(js, { ...edit, after: '1' }))
  assert.throws(() => applyEdit(json, { ...edit, base: json.base, after: 'invalid' }))
  applyEdit(js, edit)
  assert.throws(() => makePatch(pair))
  applyEdit(json, { ...edit, base: json.base })
  assert.equal(js.text, files[0].text)
  const patch = makePatch(pair)
  assert.match(patch, /\+const x = 2/)
  assert.match(patch, /No newline at end of file/)
})
