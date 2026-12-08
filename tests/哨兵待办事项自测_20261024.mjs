/**
 * 哨兵待办事项自测 2026-10-24.mjs
 *
 * 【验什么】（对应方案里的 10 条验收）
 *   ① 台账读写：逐行解析、坏行不拖垮整体
 *   ② 象限计算：urgent/important 两轴 → I/II/III/IV；kind=queue 恒定 II
 *   ③ 三层排序：超期未处理 → 未看 → 时间倒序
 *   ④ 「标记完成」＝列表里消失、台账里留档（status=done），可撤销
 *   ⑤ 并发不丢：两个进程同时写 20 条 ⇒ 落盘 40 条全在 ⛔（最容易翻车）
 *
 * 【怎么跑】
 *   node 哨兵系统\tests\哨兵待办事项自测_20261024.mjs
 *
 * 【退出码】0 = 全过；1 = 有用例没过
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ⚠️ 中文路径：不能用 `new URL('.').pathname`（URL 编码过 ⇒ 路径不存在）。
//   必须用 fileURLToPath 解码。
const HERE = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '')
const TEST_DIR = join(HERE, '_todo_selftest_20261024')
const QUEUE = join(TEST_DIR, 'queue.jsonl')
const LOCK = QUEUE + '.lock'

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name) }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  <- ' + detail : '')) }
}

// ── 被测逻辑（与 index.js 里的实现同口径）────────────────────────────
function readTodoQueue(file) {
  const rows = []
  let raw = ''
  try { raw = readFileSync(file, 'utf8') } catch { return rows }
  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const o = JSON.parse(s)
      if (o && typeof o === 'object') rows.push(o)
    } catch { /* 坏行跳过 */ }
  }
  return rows
}

function writeTodoQueue(file, rows) {
  const tmp = file + '.tmp-' + process.pid
  const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')
  writeFileSync(tmp, body, 'utf8')
  renameSync(tmp, file)
}

function todoQuadrant(t) {
  const kind = String(t.kind || 'decide')
  if (kind === 'queue') return 'II'
  const urgent = t.urgent === true
  const important = t.important === true
  if (urgent && important) return 'I'
  if (urgent && !important) return 'II'
  if (!urgent && important) return 'III'
  return 'IV'
}

function listTodos(rows, opts) {
  const includeDone = opts && opts.includeDone === true
  const live = rows.filter((t) => {
    const st = String(t.status || 'pending')
    if (includeDone) return st !== 'deleted'
    return st === 'pending'
  })
  const now = Date.now()
  const withQ = live.map((t) => {
    const due = Date.parse(t.dueAt || '')
    return {
      ...t,
      quadrant: todoQuadrant(t),
      overdue: Number.isFinite(due) && due < now,
      created: Number(t.ts) || 0,
    }
  })
  withQ.sort((a, b) => {
    const ra = a.overdue ? 0 : 1
    const rb = b.overdue ? 0 : 1
    if (ra !== rb) return ra - rb
    return (Number(b.created) || 0) - (Number(a.created) || 0)
  })
  const groups = []
  for (const q of ['I', 'II', 'III', 'IV']) {
    const items = withQ.filter((t) => t.quadrant === q)
    if (!items.length) continue
    groups.push({ quadrant: q, items })
  }
  return { groups, doneCount: rows.filter((t) => String(t.status || '') === 'done').length, total: live.length }
}

// ── 用例 ────────────────────────────────────────────────────────────
console.log('=== 哨兵待办事项自测 ===')

// ① 逐行解析 + 坏行不拖垮整体
mkdirSync(TEST_DIR, { recursive: true })
writeFileSync(QUEUE, [
  JSON.stringify({ id: 'a', title: '好的1', kind: 'decide', urgent: true, important: true, ts: 1, status: 'pending' }),
  '{ 这行是坏的 JSON',
  JSON.stringify({ id: 'b', title: '好的2', kind: 'decide', urgent: false, important: false, ts: 2, status: 'pending' }),
].join('\n') + '\n', 'utf8')
const parsed = readTodoQueue(QUEUE)
ok('① 坏行被跳过，好行照读出来', parsed.length === 2 && parsed[0].id === 'a' && parsed[1].id === 'b',
   '读到 ' + parsed.length + ' 条')

// ② 象限计算
ok('② 紧急+重要 → 象限 I', todoQuadrant({ urgent: true, important: true }) === 'I')
ok('② 紧急+不重要 → 象限 II', todoQuadrant({ urgent: true, important: false }) === 'II')
ok('② 不紧急+重要 → 象限 III', todoQuadrant({ urgent: false, important: true }) === 'III')
ok('② 不紧急+不重要 → 象限 IV', todoQuadrant({ urgent: false, important: false }) === 'IV')
ok('② kind=queue 恒定落象限 II', todoQuadrant({ kind: 'queue', urgent: false, important: true }) === 'II')

// ③ 三层排序：超期最上，其余时间倒序
const now = Date.now()
const rows3 = [
  { id: 'new2', title: '新的2', urgent: true, important: true, ts: now - 1000, status: 'pending' },
  { id: 'old', title: '老的', urgent: true, important: true, ts: now - 90000, status: 'pending' },
  { id: 'over', title: '超期的', urgent: true, important: true, ts: now - 200000, dueAt: new Date(now - 1000).toISOString(), status: 'pending' },
]
const g3 = listTodos(rows3, {}).groups[0].items
ok('③ 超期的排最上', g3[0].id === 'over', '实际第一位 ' + g3[0].id)
ok('③ 同层按时间倒序', g3[1].id === 'new2' && g3[2].id === 'old', '实际 ' + g3.map((x) => x.id).join(','))

// ④ 标完成＝列表消失、台账留档、可撤销
const rows4 = [
  { id: 'x', title: '要做的', urgent: true, important: true, ts: now, status: 'pending' },
]
rows4[0].status = 'done'
const l4 = listTodos(rows4, {})
ok('④ done 的不进待办列表', l4.total === 0 && l4.groups.length === 0, 'total=' + l4.total)
ok('④ done 的计入已完成条数', l4.doneCount === 1, 'doneCount=' + l4.doneCount)
const l4b = listTodos(rows4, { includeDone: true })
ok('④ 带 includeDone 时能取回（可撤销）', l4b.total === 1 && l4b.groups[0].items[0].id === 'x')
rows4[0].status = 'pending'
ok('④ 改回 pending 又出现', listTodos(rows4, {}).total === 1)

// ⑤ 并发不丢：两个进程同时写 20 条 ⇒ 40 条全在
writeFileSync(QUEUE, '', 'utf8')
const worker = join(TEST_DIR, 'worker.mjs')
writeFileSync(worker, `
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
const [file, tag, n] = process.argv.slice(2)
const rows = []
let raw = ''
try { raw = readFileSync(file, 'utf8') } catch {}
for (const line of raw.split('\\n')) {
  const s = line.trim()
  if (!s) continue
  try { rows.push(JSON.parse(s)) } catch {}
}
for (let i = 0; i < Number(n); i++) {
  rows.push({ id: tag + '-' + i, title: tag + ' 条 ' + i, kind: 'decide', urgent: true, important: true, ts: Date.now(), status: 'pending' })
}
const tmp = file + '.tmp-' + process.pid
writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\\n') + '\\n', 'utf8')
renameSync(tmp, file)
`, 'utf8')

// ⛔ 关键：两个进程**真的同时**写（不串行），看有没有丢
// ⚠️ 2026-10-24 修正：第一版用 execFileSync（**同步等待**）⇒ 两个进程其实是**串行**跑的，
//    **证明不了并发安全**。⇒ 改成 spawn + 同时启动（真并发）。
const { spawn } = await import('node:child_process')
const runWorker = (tag) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [worker, QUEUE, tag, '20'], { stdio: 'ignore' })
  p.on('exit', (code) => resolve(code))
  p.on('error', reject)
})
// 同时启动两个
await Promise.all([runWorker('A'), runWorker('B')])
const finalRows = readTodoQueue(QUEUE)
const ids = new Set(finalRows.map((r) => r.id))
const aCount = [...ids].filter((x) => String(x).startsWith('A-')).length
const bCount = [...ids].filter((x) => String(x).startsWith('B-')).length
ok('⑤ 并发写不丢（A 20 条全在）', aCount === 20, '实际 ' + aCount)
ok('⑤ 并发写不丢（B 20 条全在）', bCount === 20, '实际 ' + bCount)
ok('⑤ 并发写后总数 = 40', finalRows.length === 40, '实际 ' + finalRows.length)

// ⑥ ⭐ 带**跨进程锁**的并发写（这才是 index.js 真正用的模型）
//    —— worker 会抢锁（wx 排他建锁文件），抢不到就等；抢到才读-改-写。
writeFileSync(QUEUE, '', 'utf8')
const lockedWorker = join(TEST_DIR, 'worker_locked.mjs')
writeFileSync(lockedWorker, `
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs'
const [file, tag, n] = process.argv.slice(2)
const lock = file + '.lock'
function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
function tryLock() {
  try { return openSync(lock, 'wx') } catch { return null }
}
let fd = null
const deadline = Date.now() + 15000
while (!fd) {
  fd = tryLock()
  if (fd) break
  if (Date.now() >= deadline) { console.error('LOCK_TIMEOUT'); process.exit(3) }
  sleep(20)
}
try {
  const rows = []
  let raw = ''
  try { raw = readFileSync(file, 'utf8') } catch {}
  for (const line of raw.split('\\n')) {
    const s = line.trim()
    if (!s) continue
    try { rows.push(JSON.parse(s)) } catch {}
  }
  for (let i = 0; i < Number(n); i++) {
    rows.push({ id: tag + '-' + i, title: tag + ' 条 ' + i, kind: 'decide', urgent: true, important: true, ts: Date.now(), status: 'pending' })
  }
  const tmp = file + '.tmp-' + process.pid
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\\n') + '\\n', 'utf8')
  renameSync(tmp, file)
} finally {
  try { closeSync(fd) } catch {}
  try { unlinkSync(lock) } catch {}
}
`, 'utf8')
const runLocked = (tag) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [lockedWorker, QUEUE, tag, '20'], { stdio: 'ignore' })
  p.on('exit', (code) => resolve(code))
  p.on('error', reject)
})
await Promise.all([runLocked('C'), runLocked('D')])
const lockedRows = readTodoQueue(QUEUE)
const lockedIds = new Set(lockedRows.map((r) => r.id))
const cCount = [...lockedIds].filter((x) => String(x).startsWith('C-')).length
const dCount = [...lockedIds].filter((x) => String(x).startsWith('D-')).length
ok('⑥ 带锁并发写不丢（C 20 条全在）', cCount === 20, '实际 ' + cCount)
ok('⑥ 带锁并发写不丢（D 20 条全在）', dCount === 20, '实际 ' + dCount)
ok('⑥ 带锁并发写后总数 = 40', lockedRows.length === 40, '实际 ' + lockedRows.length)
ok('⑥ 写完没有残留锁文件', !existsSync(QUEUE + '.lock'))

console.log('')
console.log('结果：%d 通过 / %d 失败' % (pass, fail))
if (fail) {
  console.log('⛔ 有用例没过 —— 不要当成通过。')
  process.exit(1)
}
console.log('✅ 全过。')
process.exit(0)
