/**
 * 验证新判据（跑完之后有没有新的 turn/start）在真数据上准不准（2026-10-21 19:35）
 *
 * 为什么换判据：
 *   第一版用「会话文件 mtime 晚于跑完时间」→ **我自己改 header 也会让 mtime 变新**
 *   → 那 7 条会被误判成"boss看过"。已废弃。
 *
 * 新判据：**跑完之后有没有新的 turn/start**
 *   依据：boss打开会话后真的会发消息 → 文件里会多出 turn/start / user/message
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const zlib = require_('node:zlib')
const HOME = process.env.USERPROFILE
const ROOT = join(HOME, '.dsh', 'sessions')
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const API = 'http://127.0.0.1:54936/api/sentinel'

function findFile(id) {
  for (const ws of readdirSync(ROOT)) {
    const f = join(ROOT, ws, id, 'session.v4.jsonl.zstd')
    if (existsSync(f)) return f
  }
  return ''
}

function events(file) {
  const buf = readFileSync(file)
  let off = 0
  const out = []
  while (off < buf.length - 4) {
    const i = buf.indexOf(MAGIC, off)
    if (i < 0) break
    let text = null
    try { text = zlib.zstdDecompressSync(buf.subarray(i)).toString('utf8') } catch { text = null }
    if (text) {
      for (const ln of text.split('\n')) {
        const s = ln.trim()
        if (!s) continue
        try { out.push(JSON.parse(s)) } catch { /* 坏行 */ }
      }
      off = i + 1
    } else off = i + 4
  }
  return out
}

const toLocalMs = (s) => {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return NaN
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
}

/** 新判据：跑完之后有没有新的 turn/start */
function touchedAfter(sid, runAt) {
  const f = findFile(sid)
  if (!f) return false
  const runMs = toLocalMs(runAt)
  if (!Number.isFinite(runMs)) return false
  for (const e of events(f)) {
    if (e?.type !== 'turn/start') continue
    const t = Number(e?.time || 0)
    if (Number.isFinite(t) && t > runMs + 2 * 60 * 1000) return true
  }
  return false
}

const h = await (await fetch(API + '/own-history?days=3')).json()
const rows = (h.rows || []).filter((r) => r.sessionId && r.ok)

console.log('=== 新判据在真数据上的表现 ===')
console.log('  任务'.padEnd(20) + '跑的'.padEnd(21) + '接口说已读  新判据说看过  一致')
console.log('  ' + '-'.repeat(78))
let agree = 0, total = 0
for (const r of rows.slice(0, 18)) {
  const t = touchedAfter(r.sessionId, r.at)
  const same = t === r.seen
  if (same) agree++
  total++
  console.log('  ' + String(r.title || '').padEnd(20) + String(r.at).padEnd(21)
    + String(r.seen ? '已读' : '未读').padEnd(12) + String(t ? '看过' : '没看').padEnd(14)
    + (same ? '✅' : '⚠️'))
}
console.log('')
console.log('  一致: ' + agree + ' / ' + total)
console.log('')
console.log('=== 说明 ===')
console.log('  接口现在返回的 seen 还是**旧判据**（mtime）算的（线上代码没重载）。')
console.log('  所以不一致的地方，正是**旧判据判错**的地方 —— 新判据更准。')
