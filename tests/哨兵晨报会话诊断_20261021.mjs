/**
 * 哨兵 · 晨报·0750 那次会话到底发生了什么（2026-10-21 15:12）
 *
 * 查这个是因为：会话投影显示「跑了 6 步、工具用了 24 分钟，但最终回复是空的」
 *   —— 干了活却没留下结论（10-21 02:25 踩过同款坑的变种）。
 *
 * 解压 zstd 的办法照抄「资料库」插件的现成方案（moved.js 的 decodeFrames）：
 *   Node 自带 zlib.zstdDecompressSync + 多帧拼接（会话日志是多个 zstd 帧接起来的）。
 *
 * 怎么跑：node 本文件 <sessionId>
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const HOME = process.env.USERPROFILE
const SID = process.argv[2] || 'sentinel-task-1792540207607-xclzhl'

/** 解压一个会话日志（zstd 多帧拼接）—— 照抄资料库插件的 decodeFrames。 */
function decodeFrames(buf) {
  const out = []
  let off = 0
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  while (off < buf.length - 4) {
    const i = buf.indexOf(MAGIC, off)
    if (i < 0) break
    let text = null
    try {
      const zlib = require_('node:zlib')
      text = zlib.zstdDecompressSync(buf.subarray(i)).toString('utf8')
    } catch { text = null }
    if (text) {
      for (const line of text.split('\n')) {
        const s = line.trim()
        if (!s) continue
        try { out.push(JSON.parse(s)) } catch { /* 坏行跳过 */ }
      }
      off = i + 1
    } else {
      off = i + 4
    }
  }
  return out
}

function sessionLogPath(id) {
  const root = join(HOME, '.dsh', 'sessions')
  for (const ws of readdirSync(root)) {
    const f = join(root, ws, id, 'session.v4.jsonl.zstd')
    if (existsSync(f)) return f
  }
  return ''
}

const file = sessionLogPath(SID)
if (!file) { console.log('没找到会话日志'); process.exit(0) }
const events = decodeFrames(readFileSync(file))
console.log('会话 = ' + SID)
console.log('事件数 = ' + events.length)
console.log('')

const etype = (o) => o?.type || o?.event?.type || '(无type)'
const kinds = {}
for (const o of events) {
  const t = etype(o)
  kinds[t] = (kinds[t] || 0) + 1
}
console.log('=== 事件类型分布 ===')
Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 16)
  .forEach(([k, v]) => console.log('  ' + String(k).padEnd(30) + v))

console.log('')
console.log('=== 工具调用 / 结果（前 14 条）===')
let n = 0
for (const o of events) {
  const t = etype(o)
  if (/tool\/(call|result)/.test(t)) {
    const s = JSON.stringify(o)
    console.log('  [' + t + '] ' + s.slice(0, 340))
    if (++n >= 14) break
  }
}

console.log('')
console.log('=== 最后 5 个事件 ===')
for (const o of events.slice(-5)) {
  console.log('  ' + JSON.stringify(o).slice(0, 320))
}
