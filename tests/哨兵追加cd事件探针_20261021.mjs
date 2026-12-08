/**
 * 探针：用官方事件 `working-directory/change` 改会话目录（2026-10-21 19:55）
 *
 * 【为什么换这条路】
 *   我 19:1x 改的是会话文件的 **header**（第一帧）—— 磁盘上确实改对了，
 *   但 **DSH 读的是「投影缓存」+「事件流」**，不认 header 的改动：
 *     实测挂工作区报 `its cwd resolves to '<WORKSPACE_ROOT>/<工作区产物目录>\scripts'`
 *     → **header 改了等于没改**。
 *
 * 【官方怎么做】
 *   DSH 内置一个工具 `working_directory({cd})`，它的实现是往会话里**追加一条事件**：
 *     `{ type: 'working-directory/change', data: { cwd } }`
 *   → 这是**官方认可**的改目录方式，会话读的时候会按事件流取最新值。
 *
 * 这个探针：在**一条**会话上追加这条事件，然后看 DSH 认不认。
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const zlib = require_('node:zlib')
const HOME = process.env.USERPROFILE
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

const sid = process.argv.slice(2).find((a) => !a.startsWith('--')) || ''
if (!sid) { console.log('用法: node 本文件 <sessionId> [--apply]'); process.exit(0) }
const apply = process.argv.includes('--apply')

function findDir(id) {
  const root = join(HOME, '.dsh', 'sessions')
  for (const ws of readdirSync(root)) {
    const d = join(root, ws, id)
    if (existsSync(d)) return d
  }
  return ''
}

const dir = findDir(sid)
if (!dir) { console.log('找不到会话目录'); process.exit(1) }
const file = join(dir, 'session.v4.jsonl.zstd')
const buf = readFileSync(file)

// 解出所有事件 + 记下每帧边界
let off = 0
const frames = []
while (off < buf.length - 4) {
  const i = buf.indexOf(MAGIC, off)
  if (i < 0) break
  let text = null
  try { text = zlib.zstdDecompressSync(buf.subarray(i)).toString('utf8') } catch { text = null }
  if (text) { frames.push({ start: i, text }); off = i + 1 } else off = i + 4
}

// 最后一个事件的 seq
let lastSeq = 0
for (const f of frames) {
  for (const ln of f.text.split('\n')) {
    const s = ln.trim()
    if (!s) continue
    try { const o = JSON.parse(s); if (typeof o.seq === 'number' && o.seq > lastSeq) lastSeq = o.seq } catch { /* 坏行 */ }
  }
}

// 现在 cwd（**以事件流为准**，header 只是初始值）
//
// ⚠️ 2026-10-21 19:5x 实测教训：
//   我 19:1x 改的是 header（第一帧）→ **磁盘上改对了，但 DSH 不认**。
//   实测挂工作区报 `its cwd resolves to '<WORKSPACE_ROOT>/<工作区产物目录>\scripts'`
//   → **DSH 读的是「事件流」+「投影缓存」，header 改了等于没改**。
//   官方 `working_directory` 工具的做法就是**追加一条 working-directory/change 事件**。
let headerCwd = ''
let eventCwd = ''
for (const f of frames) {
  for (const ln of f.text.split('\n')) {
    const s = ln.trim()
    if (!s) continue
    try {
      const o = JSON.parse(s)
      if (o.type === 'session' && o.cwd) headerCwd = o.cwd
      if (o.type === 'working-directory/change' && o.data && o.data.cwd) eventCwd = o.data.cwd
    } catch { /* 坏行 */ }
  }
}
// 真正生效的是「最后一条 working-directory/change」，没有就用 header
const curCwd = eventCwd || headerCwd

function firstLevel(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const root = '<WORKSPACE_ROOT>'
  if (!s.toLowerCase().startsWith(root.toLowerCase() + '/')) return ''
  const seg = s.slice(root.length + 1).split('/').filter(Boolean)
  return seg.length ? '<WORKSPACE_ROOT>\\' + seg[0] : ''
}
const target = firstLevel(curCwd)

console.log('=== 探针：追加 working-directory/change 事件 ===')
console.log('  会话: ' + sid)
console.log('  帧数: ' + frames.length + '   最后一个 seq: ' + lastSeq)
console.log('  header 里的 cwd: ' + headerCwd + (headerCwd !== eventCwd && eventCwd ? '（已被事件覆盖）' : ''))
console.log('  事件流里的 cwd: ' + (eventCwd || '（没有 working-directory/change 事件）'))
console.log('  ★ 实际生效的: ' + curCwd)
console.log('  目标 cwd: ' + (target || '（不在一级目录下）'))
console.log('')

if (!target || target === curCwd) { console.log('不用改'); process.exit(0) }

const ev = {
  type: 'working-directory/change',
  seq: lastSeq + 1,
  time: Date.now(),
  data: { cwd: target },
}
console.log('  要追加的事件: ' + JSON.stringify(ev))
console.log('')

if (!apply) {
  console.log('（这是只检查。要真写加 --apply）')
  process.exit(0)
}

// 备份
const p2 = (n) => String(n).padStart(2, '0')
const d0 = new Date()
const tag = d0.getFullYear() + p2(d0.getMonth() + 1) + p2(d0.getDate())
  + '_' + p2(d0.getHours()) + p2(d0.getMinutes()) + p2(d0.getSeconds())
const bak = join('<WORKSPACE_ROOT>/管理/哨兵系统/备份', '会话追加cd事件前_' + tag + '_' + sid)
mkdirSync(bak, { recursive: true })
copyFileSync(file, join(bak, 'session.v4.jsonl.zstd'))
console.log('已备份: ' + bak)

// 追加一帧（新 zstd 帧接在最后）
const newFrame = zlib.zstdCompressSync(Buffer.from(JSON.stringify(ev) + '\n', 'utf8'))
writeFileSync(file, Buffer.concat([buf, newFrame]))
console.log('已追加一帧（' + newFrame.length + ' 字节），原文件 ' + buf.length + ' 字节不变')

// 验证：读回来能不能解出这条事件
const chk = readFileSync(file)
let found = false
let o2 = 0
while (o2 < chk.length - 4) {
  const i = chk.indexOf(MAGIC, o2)
  if (i < 0) break
  let t = null
  try { t = zlib.zstdDecompressSync(chk.subarray(i)).toString('utf8') } catch { t = null }
  if (t) {
    if (t.includes('working-directory/change') && t.includes(target)) found = true
    o2 = i + 1
  } else o2 = i + 4
}
console.log('')
console.log('=== 验证 ===')
console.log((found ? '  ✅ ' : '  ❌ ') + '事件能读回来')
console.log('')
console.log('⚠️ 现在要**重载插件**或等 DSH 重读会话，才知道它认不认这条事件。')
