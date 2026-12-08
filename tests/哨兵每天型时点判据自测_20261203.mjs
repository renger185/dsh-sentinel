/**
 * 哨兵系统 · 「每天型任务的时点判据」自测（2026-12-03 建）
 *
 * ## 为什么要有（实测抓到的真 bug）
 * 2026-12-02 23:47 复盘时发现：「每日会话总结」（每天 23:30）**当天那一轮没跑**，
 * nextRun 直接跳到了 12-03。查记录：它 12-02 00:02:41 跑过一次（补的是 **12-01** 的 23:30），
 * lastRunDate 被写成 12-02 ⇒ 12-02 23:30 那个时点被「今天已经跑过」挡掉 ⇒ 隔一天跑一次。
 *
 * 根因：每天型任务的去重用的是「日期比」（lastRunDate === 今天），
 * 而 23:xx 的任务一旦拖过零点，就会把自己**次日**那一轮的时点吃掉。
 * 修法：**按时点比**（lastSlot === 今天+这个时点），跟区间型同一套判据。
 *
 * 跑法：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵每天型时点判据自测_20261203.mjs"
 * 变异验证：SENTINEL_INDEX=<改坏前的 index.js> node 本文件 ⇒ 必须红
 */
import { readFileSync } from 'node:fs'

const INDEX = process.env.SENTINEL_INDEX
  ? String(process.env.SENTINEL_INDEX)
  : '<WORKSPACE_ROOT>\\管理\\哨兵系统\\plugin\\index.js'
const lines = readFileSync(INDEX, 'utf8').split(/\r?\n/)

let pass = 0, fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('  ✅ ' + n) } else { fail++; console.log('  ❌ ' + n + (d ? '　' + d : '')) } }
const isCode = (l) => { const s = String(l || '').trim(); return s && !s.startsWith('//') && !s.startsWith('*') && !s.startsWith('/*') }

// 找「每天型去重」那一段：if (kind === 'daily') 且块里出现 min2hm(slot)
let idx = -1
for (let i = 0; i < lines.length; i++) {
  if (!/if \(kind === 'daily'\) \{/.test(lines[i])) continue
  const block = lines.slice(i, i + 14).join('\n')
  if (block.includes('min2hm(slot)')) { idx = i; break }
}
ok('找得到「每天型去重」那段', idx >= 0)

if (idx >= 0) {
  const block = lines.slice(idx, idx + 14).filter(isCode).join('\n')
  ok('按**时点**比（用了 lastSlot）', /lastSlot/.test(block), block.slice(0, 200))
  ok('不再按**日期**比（块里没有 lastRunDate）', !/lastRunDate/.test(block), block.slice(0, 200))
  ok('比较的是「今天 + 这个时点」', /todayStr\(\)/.test(block) && /min2hm\(slot\)/.test(block), block.slice(0, 200))
}

// 补跑那条路仍要保留「今天跑过就不补」（否则同一天会被反复补跑）
const reconIdx = lines.findIndex((l) => /const _recon = reconcileDispatchedRun/.test(l))
ok('过点补跑那条路还在（对账函数仍在调用）', reconIdx > 0)
if (reconIdx > 0) {
  const around = lines.slice(Math.max(0, reconIdx - 40), reconIdx).filter(isCode).join('\n')
  ok('补跑前仍按 lastRunDate 判「今天跑过没有」', /lastRunDate/.test(around), around.slice(-200))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
