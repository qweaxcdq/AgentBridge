import assert from 'node:assert/strict'
import { response } from './server.mjs'
import { screen } from './view.mjs'

assert.equal(screen(response(true)), '홈')
assert.equal(response(false).message, '로그인 실패')
assert.equal(screen(response(false)), '로그인 실패')
console.log('로그인 성공과 실패 시나리오 통과')
