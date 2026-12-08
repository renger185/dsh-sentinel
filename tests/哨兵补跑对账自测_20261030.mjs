/**
 * 哨兵 · 「补跑对账闸」自测（2026-10-30 · boss拍板 A）
 *
 * 修的是什么（10-30 复验查实的事实）：
 *   去重锁生效之后仍然有重复投递 —— 10-29 傍晚 4 组、8 个会话，占窗口 30 个会话的 26.7%。
 *   病根：每天型任务的**补跑分支**只认「今天跑过没有」（lastRunDate），
 *   而「派发记账」（lastSlot）在 10-21 19:4x 被**故意拿掉**了
 *   （理由是「派发时记了一笔 ≠ 真跑过了」）。
 *   ⇒ 留下这个洞：**早上那遍其实跑完了，但进程崩在「投递后、记账前」**
 *   ⇒ 任务表里只剩「投过」的痕迹、没有「跑成」的痕迹
 *   ⇒ 傍晚被判「今天没跑」⇒ 同一个时点又投了一遍 ⇒ 同一件事当天干了两遍。
 *
 * 这次怎么修（boss拍板 A）：
 *   **把「派发记账」和「跑成记账」拆成两个字段**，补跑之前先**对账**：
 *     · lastSlot / lastDispatchAt / lastDispatchSid = 派发记账（投之前就落盘）
 *     · lastRunDate / lastRunAt                  = 跑成记账（跑完才写）
 *   对账三种结果：
 *     ① 那个会话有正文产出 ⇒ 其实跑成了 ⇒ 补记成功，今天不再补跑；
 *     ② 没产出、刚投不久   ⇒ 当作还在跑 ⇒ 不重复投；
 *     ③ 没产出、又很久     ⇒ 真失败 ⇒ 照原规矩补跑（熔断照旧）。
 *
 * 验什么：
 *   ① 判据表六种情形逐条钉死（含边界值）；
 *   ② 接线核对（源码层）：新字段有没有落盘、对账有没有接进补跑分支、
 *      自检口有没有新标记、版本号有没有 +1；
 *   ③ **10-21 删掉的那行不许原样加回**（加回去会让派出去没跑成的任务今天一次都不补）。
 *
 * 跑法：node tests\哨兵补跑对账自测_20261030.mjs
 * ⚠️ 全程**只读**：不派发任务、不写任务表、不动 DSH。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'plugin', 'index.js')
const src = readFileSync(SRC, 'utf8')

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

// ── 把纯逻辑抠出来跑（跟本目录其它自测同款：抠源码 + new Function）──
const begin = src.indexOf('// ===== SENTINEL-SCHEDULE-BEGIN =====')
const end = src.indexOf('// ===== SENTINEL-SCHEDULE-END =====')
if (begin < 0 || end < 0) {
  console.error('❌ 抠不出 SENTINEL-SCHEDULE 那段源码，判据没地方跑')
  process.exit(1)
}
const block = src.slice(begin, end)
const { decideDispatchReconcile, RECONCILE_MIN_GAP_MS } = new Function(
  block + '\nreturn { decideDispatchReconcile, RECONCILE_MIN_GAP_MS }',
)()

const NOW = Date.parse('2026-10-29T19:00:00+08:00')
const KEY = '2026-10-29 09:00'
const SID = 'sentinel-task-1793235605594-3pocvp'

console.log('== ① 这个时点今天没投过 ⇒ 照常补跑（不能误伤正常补跑）==')
ok('没投过 ⇒ 照常补跑', decideDispatchReconcile({
  slotKey: '2026-10-28 09:00', todaySlotKey: KEY,
  dispatchSid: '', dispatchAt: 0, outcome: { exists: false, answered: false }, now: NOW,
}).action === 'run')

console.log('\n== ② 投过 + 那个会话有产出 ⇒ 不再投 + 要补记（10-29 那 4 组的正解）==')
const d2 = decideDispatchReconcile({
  slotKey: KEY, todaySlotKey: KEY,
  dispatchSid: SID, dispatchAt: NOW - 10 * 3600 * 1000,
  outcome: { exists: true, answered: true }, now: NOW,
})
ok('跑成了 ⇒ 不再投', d2.action === 'skip', JSON.stringify(d2))
ok('跑成了 ⇒ 要补记成功', d2.reconcile === true)

console.log('\n== ③ 投过 + 没产出 + 刚投不久 ⇒ 当作还在跑，不重复投 ==')
const d3 = decideDispatchReconcile({
  slotKey: KEY, todaySlotKey: KEY,
  dispatchSid: 'sentinel-task-1793235605594-xxxxxx', dispatchAt: NOW - 60 * 1000,
  outcome: { exists: true, answered: false }, now: NOW,
})
ok('刚投不久没产出 ⇒ 不重复投', d3.action === 'skip', JSON.stringify(d3))
ok('刚投不久没产出 ⇒ 不补记（它本来就没跑成）', d3.reconcile === false)

console.log('\n== ④ 投过 + 没产出 + 已经很久 ⇒ 真失败 ⇒ 照原规矩补跑 ==')
const d4 = decideDispatchReconcile({
  slotKey: KEY, todaySlotKey: KEY,
  dispatchSid: 'sentinel-task-1793235605594-xxxxxx', dispatchAt: NOW - 2 * 3600 * 1000,
  outcome: { exists: true, answered: false }, now: NOW,
})
ok('很久没产出 ⇒ 照常补跑', d4.action === 'run', JSON.stringify(d4))

console.log('\n== ⑤ 边界：正好到最小间隔（30 分钟）⇒ 照常补跑 ==')
const d5 = decideDispatchReconcile({
  slotKey: KEY, todaySlotKey: KEY,
  dispatchSid: 'sentinel-task-1793235605594-xxxxxx', dispatchAt: NOW - RECONCILE_MIN_GAP_MS,
  outcome: { exists: true, answered: false }, now: NOW,
})
ok('正好 30 分钟 ⇒ 照常补跑', d5.action === 'run', JSON.stringify(d5))
ok('最小间隔 = 30 分钟', RECONCILE_MIN_GAP_MS === 30 * 60 * 1000, String(RECONCILE_MIN_GAP_MS))

console.log('\n== ⑥ 老记录（2026-10-30 之前派的，没有 sid / 没有派发时刻）⇒ 不挡 ==')
const d6 = decideDispatchReconcile({
  slotKey: KEY, todaySlotKey: KEY,
  dispatchSid: '', dispatchAt: 0, outcome: { exists: false, answered: false }, now: NOW,
})
ok('老记录 ⇒ 照常补跑（不挡）', d6.action === 'run', JSON.stringify(d6))

console.log('\n== ⑦ 接线核对（源码层）==')
ok('派发前把 lastDispatchSid 落盘', /lastDispatchSid: _preSid/.test(src))
ok('派发前把 lastDispatchAt 落盘', /lastDispatchAt: t\.lastDispatchAt/.test(src))
ok('预生成的会话 id 传进了派发链', /runOwnTaskWithChain\(t, _preSid\)/.test(src))
ok('补跑分支接上了对账', /const _recon = reconcileDispatchedRun\(t, at\)/.test(src))
ok('对账说「不要投」就真的不投', /if \(_recon\) return null/.test(src))
ok('对账发现跑成了要补记 lastRunDate', /lastRunDate: t\.lastRunDate/.test(src))
ok('对账的会话产出判据 = 有非空回复', /turns\.some\(\(x\) => String\(\(x && x\.response\) \|\| ''\)\.trim\(\)\.length > 0\)/.test(src))
ok('自检口加了 reconcileGuard 标记', /reconcileGuard:/.test(src))
// ⚠️ 2026-11-03 修（判据漂移·过期自测）：这条原来写死 `SENTINEL_VERSION = '20261030-0830'`（**等于**判据）。
//   病根：每次改生产代码都要 +1 版本号（「改代码必改号」是硬规矩），可这条判据把具体号写死了
//        ⇒ 版本号一过 20261030-0830 这条就**永远红**，跟「改动有没有落进去」毫无关系 ⇒ 假红。
//   修法：改「**不低于**阈值」（>=），跟同目录 `哨兵红灯悬浮明细自测`/`哨兵被停实时复核自测` 同一套做法。
//        版本号格式 `YYYYMMDD-HHMM` 可直接按**字符串比大小**（定长数字段，字典序=时间序）。
//        阈值钉在「补跑对账这套判据落地那一版」= 20261030-0830 ⇒ 低于它=改动没落进去（真该红），
//        高于它=判据在位（过）。以后改版本号不再误红。
{
  const m = src.match(/const SENTINEL_VERSION = '(\d{8}-\d{4})'/)
  const ver = m ? m[1] : ''
  ok('版本号不低于 20261030-0830（当前 ' + (ver || '没读到') + '）', ver >= '20261030-0830')
}

console.log('\n== ⑧ 10-21 删掉的那行不许原样加回 ==')
const cuStart = src.indexOf("if (kind !== 'daily') return null")
const cuEnd = src.indexOf('return at', cuStart)
const catchUp = src.slice(cuStart, cuEnd)
ok('补跑分支里没有把 lastSlot 当「真跑过」',
  !/lastSlot\s*===\s*\(todayStr\(\)/.test(catchUp), catchUp.slice(0, 200))
ok('区间/间隔型那道 lastSlot 比对还在（别误删）',
  /if \(String\(t\.lastSlot \|\| ''\) === \(todayStr\(\) \+ ' ' \+ min2hm\(slot\)\)\) return null/.test(src))

console.log('\n✅ 全部通过：' + pass + ' 项')
