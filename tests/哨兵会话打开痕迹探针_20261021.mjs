/**
 * 验证「boss在左边点开会话」有没有留下痕迹（2026-10-21 18:55）
 *
 * boss 18:4x 报的第二个 bug：
 *   「我从左边状态栏已经点会话看过了，但是为什么历史里面显示还是未读？这个是不是一个bug」
 *
 * 要查清：DSH 到底记不记「会话被打开过」这件事。
 *   ① 会话文件的修改时间 vs 那次跑完的时间 —— 差多少
 *   ② 如果boss点开会话会写文件，那 mtime 会明显晚于跑完时间
 *   ③ 如果 DSH 完全不记，那就只能用「mtime 晚于跑完时间」当近似判据（并说明它不精确）
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.USERPROFILE
const API = 'http://127.0.0.1:54936/api/sentinel'
const ROOT = join(HOME, '.dsh', 'sessions')

const p2 = (n) => String(n).padStart(2, '0')
const fmt = (ms) => {
  const d = new Date(ms)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
    + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds())
}
const toLocalMs = (s) => {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return NaN
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
}

function findSessionFile(id) {
  for (const ws of readdirSync(ROOT)) {
    const d = join(ROOT, ws, id)
    if (!existsSync(d)) continue
    const f = join(d, 'session.v4.jsonl.zstd')
    if (existsSync(f)) return f
  }
  return ''
}

const hist = await (await fetch(API + '/own-history?days=1')).json()
const rows = (hist.rows || []).filter((r) => r.sessionId)

console.log('=== 会话文件最后修改时间 vs 那次跑完的时间 ===')
console.log('')
console.log('  ' + '任务'.padEnd(18) + '跑的'.padEnd(21) + '会话文件最后改'.padEnd(21) + '差(分)  已读标记')
console.log('  ' + '-'.repeat(88))
const diffs = []
for (const r of rows.slice(0, 14)) {
  const f = findSessionFile(r.sessionId)
  if (!f) { console.log('  ' + (r.title || '').padEnd(18) + String(r.at).padEnd(21) + '（磁盘没找到）'); continue }
  const mt = statSync(f).mtimeMs
  const runMs = toLocalMs(r.at)
  const diff = Math.round((mt - runMs) / 60000)
  diffs.push({ title: r.title, at: r.at, mt, diff, seen: r.seen, archived: r.archived })
  console.log('  ' + (r.title || '').padEnd(18) + String(r.at).padEnd(21) + fmt(mt).padEnd(21)
    + String(diff).padStart(6) + '  ' + (r.seen ? '已读' : '未读') + (r.archived ? '（归档）' : ''))
}

console.log('')
console.log('=== 分析 ===')
const late = diffs.filter((d) => d.diff > 1)          // 跑完之后又被改过
const same = diffs.filter((d) => Math.abs(d.diff) <= 1) // 基本就是跑完那一下
console.log('  跑完之后**又被改过**的（差 > 1 分钟）: ' + late.length + ' 条')
for (const d of late) {
  console.log('    ' + d.title + '  跑完 ' + d.at + '  文件改成 ' + fmt(d.mt)
    + '（晚 ' + d.diff + ' 分钟）  已读标记=' + (d.seen ? '是' : '否'))
}
console.log('  基本就是跑完那一下（差 <= 1 分钟）: ' + same.length + ' 条')

console.log('')
console.log('=== 结论 ===')
console.log('  DSH **没有任何「会话被打开过」的记录**（会话文件里没有 view/open/seen 事件，')
console.log('  storages 里也没有 lastViewed/readAt 字段）→ 见前面查证。')
console.log('  → 唯一可用的近似判据：**会话文件的最后修改时间晚于那次跑完的时间**。')
console.log('     boss点开会话时，DSH 会写文件（标题/投影/尾部种子），mtime 就往后走了。')
console.log('  ⚠️ 但这个判据**不精确**：别的原因写文件也会让它变晚（比如自动改名、归档操作）。')
