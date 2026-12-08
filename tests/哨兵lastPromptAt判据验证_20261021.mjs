/**
 * 最终判据验证：`sessionListMetadata.lastPromptAt`（2026-10-21 19:40）
 *
 * 演进过程（都记下来，免得以后又绕回去）：
 *   ❌ 第一版：会话文件 mtime 晚于跑完时间
 *      病根：**我自己改 header 也会让 mtime 变新** → 那 7 条被误判成"看过"
 *   ❌ 第二版：跑完之后有没有新的 turn/start
 *      病根：**boss只打开看、一个字不发时，DSH 什么都不写** → 9 条真看过的被判成"没看"
 *   ✅ 现在：投影缓存里的 `sessionListMetadata.lastPromptAt`
 *      = **最后一次发消息的时刻**，DSH 自己维护，不受我改文件影响。
 *
 * 验证方法：拿它跟「boss确认看过的」对比。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.USERPROFILE
const PROJ = join(HOME, '.dsh', 'storages', 'session_projcache', 'sessions')
const API = 'http://127.0.0.1:54936/api/sentinel'

const toLocalMs = (s) => {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return NaN
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
}

/** 最后发消息的时刻（毫秒） */
function lastPromptAt(sid) {
  const f = join(PROJ, String(sid || '') + '.json')
  if (!existsSync(f)) return NaN
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    const v = j?.record?.rows?.sessionListMetadata?.val
    return Number(v?.lastPromptAt || NaN)
  } catch { return NaN }
}

const h = await (await fetch(API + '/own-history?days=3')).json()
const rows = (h.rows || []).filter((r) => r.sessionId && r.ok)

const p2 = (n) => String(n).padStart(2, '0')
const fmt = (ms) => {
  if (!Number.isFinite(ms)) return '（没有）'
  const d = new Date(ms)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
    + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds())
}

console.log('=== lastPromptAt 判据 ===')
console.log('  任务'.padEnd(20) + '跑的'.padEnd(21) + '最后发消息'.padEnd(21) + '晚(分)  算看过')
console.log('  ' + '-'.repeat(84))
let seenN = 0
for (const r of rows.slice(0, 18)) {
  const lp = lastPromptAt(r.sessionId)
  const runMs = toLocalMs(r.at)
  const diff = Number.isFinite(lp) && Number.isFinite(runMs) ? Math.round((lp - runMs) / 60000) : NaN
  // 跑完之后又发过消息（>2 分钟）→ boss点开聊过
  const touched = Number.isFinite(diff) && diff > 2
  if (touched) seenN++
  console.log('  ' + String(r.title || '').padEnd(20) + String(r.at).padEnd(21)
    + fmt(lp).padEnd(21) + String(Number.isFinite(diff) ? diff : '-').padStart(6) + '  '
    + (touched ? '看过' : '没看'))
}
console.log('')
console.log('  判成看过: ' + seenN + ' / ' + Math.min(rows.length, 18))
console.log('')
console.log('=== 这个判据好在哪 ===')
console.log('  · `lastPromptAt` 是 **DSH 自己维护**的「最后发消息时刻」')
console.log('  · **不受我改 header 影响**（改文件不碰投影缓存）')
console.log('  · **boss打开会话聊两句就会更新** → 正是他要的「我看过了」')
console.log('  ⚠️ 局限：boss**只打开、一个字不发**时它不变（DSH 对"纯打开"不落痕迹）')
console.log('     → 这种只能靠他点「看这次」记一笔，没有别的办法')
