export function response(valid) {
  return valid ? { ok: true } : { ok: false, detail: '로그인 실패' }
}
