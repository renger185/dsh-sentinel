/**
 * 探针：怎么可靠判断「boss在左边点开过这个会话」（2026-10-21 19:30）
 *
 * 背景：
 *   上一版用「会话文件 mtime 晚于跑完时间」当判据 —— 但它有副作用：
 *   **我自己改 header 也会让 mtime 变新** → 那 7 条会被误判成"boss看过"。
 *
 * 要找一个**不受我操作影响**的判据。候选：
 *   ① `session/end-seed` 事件 —— DSH 每次打开会话都会 append 一个（之前查晨报会话时见过）
 *   ② 会话文件里 `session/title` 之后有没有别的痕迹
 *   ③ DSH 投影缓存里的 turnOutline 有没有变化
 *
 * 怎么验证：拿「确定看过」和「确定没看过」的会话对比。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const zlib = require_('node:zlib')
const HOME = process.env.USERPROFILE
const ROOT = join(HOME, '.dsh', 'sessions')
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function findFile(id) {
  for (const ws of readdirSync(ROOT)) {
    const f = join(ROOT, ws, id, 'session.v4.jsonl.zstd')
    if (existsSync(f)) return f
  }
  return ''
}

function readEvents(file) {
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

// 对照组：boss**确定看过**的（历史页标了已读）+ 确定没看过的
const KNOWN_READ = [
  ['定时任务存活巡检', 'sentinel-task-1792544408402-jzg71r'],
  ['产业链节点巡检', 'sentinel-task-1792543954751-nfhbns'],
  ['观察池审核', 'sentinel-task-1792574709200-lmjd3i'],
]
const KNOWN_UNREAD = [
  ['期权看板生成', 'sentinel-task-1792573975150-tdz1gp'],
  ['取数源健康探测', 'sentinel-task-1792573954828-fauxwb'],
]

function stat(id) {
  const f = findFile(id)
  if (!f) return null
  const ev = readEvents(f)
  const kinds = {}
  for (const o of ev) kinds[o.type] = (kinds[o.type] || 0) + 1
  const st = statSync(f)
  return {
    events: ev.length,
    endSeed: kinds['session/end-seed'] || 0,
    titles: kinds['session/title'] || 0,
    turns: kinds['turn/start'] || 0,
    mt: st.mtimeMs,
    kinds,
  }
}

const p2 = (n) => String(n).padStart(2, '0')
const fmt = (ms) => {
  const d = new Date(ms)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
    + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds())
}

console.log('=== 对照组：boss**确定看过**的 ===')
console.log('  任务'.padEnd(20) + '事件数  end-seed  title  turn  文件最后改')
console.log('  ' + '-'.repeat(76))
for (const [name, sid] of KNOWN_READ) {
  const s = stat(sid)
  if (!s) { console.log('  ' + name.padEnd(20) + '（找不到）'); continue }
  console.log('  ' + name.padEnd(20) + String(s.events).padEnd(7) + String(s.endSeed).padEnd(10)
    + String(s.titles).padEnd(7) + String(s.turns).padEnd(6) + fmt(s.mt))
}

console.log('')
console.log('=== 对照组：boss**没看过**的 ===')
console.log('  任务'.padEnd(20) + '事件数  end-seed  title  turn  文件最后改')
console.log('  ' + '-'.repeat(76))
for (const [name, sid] of KNOWN_UNREAD) {
  const s = stat(sid)
  if (!s) { console.log('  ' + name.padEnd(20) + '（找不到）'); continue }
  console.log('  ' + name.padEnd(20) + String(s.events).padEnd(7) + String(s.endSeed).padEnd(10)
    + String(s.titles).padEnd(7) + String(s.turns).padEnd(6) + fmt(s.mt))
}

console.log('')
console.log('=== 分析 ===')
console.log('  · `session/end-seed` 是 DSH 每次打开会话时追加的标记（之前查晨报会话见过）')
console.log('  · 如果「看过」的都是 >= 2、没看过的是 1（只有跑完那次）→ 它就是可靠判据')
console.log('  · 而且它**不受我改 header 影响**（我只重写第 1 帧，不碰后面的 end-seed）')
