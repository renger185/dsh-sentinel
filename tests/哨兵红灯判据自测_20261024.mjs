/**
 * 哨兵 · 「红灯」判据自测（2026-10-24 11:0x 重构后）
 *
 * boss原话（10:22，两次强调）：
 *   「应该是**任务中断超过 30 分钟以上才预警**；如果任务继续恢复了，
 *    那就不应该再报红灯了。所以说你从逻辑上面的话，应该是判断就出现了漏洞跟问题。」
 *
 * 定稿口径（本自测就按这个钉）：
 *   · 红灯 = 任务「没跑起来」或「卡住（没动静）」**超过 30 分钟**；
 *   · 一旦恢复（今天跑完了 / 又在动了 / 闸门说过今天不跑）⇒ **不红**；
 *   · 因为插件**每 30 秒实时重算**，恢复后下一次轮询自动不红（不靠"事后撤掉"）。
 *
 * 怎么跑：node 哨兵红灯判据自测_20261024.mjs
 * 退出码 0 = 全过
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const STUCK = join(SRC, 'plugin', 'stuck_check.js')
const INDEX = join(SRC, 'plugin', 'index.js')
const LEDGER = join(SRC, '哨兵总账_20261019_1645.py')
const PATROL = join(SRC, '哨兵巡检_20261019_1655.py')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const { judgeSentinelRed } = await import(pathToFileURL(STUCK).href)

// ── 用一个固定的"现在"：2026-10-24 10:30（本地时间）
const NOW = new Date(2026, 9, 24, 10, 30, 0).getTime()
const YDAY = '2026-10-23'
const TODAY = '2026-10-24'
const iso = (minsAgo) => new Date(NOW - minsAgo * 60000).toISOString().replace('T', ' ').slice(0, 19)
const hm = (minsAgo) => {
  const d = new Date(NOW - minsAgo * 60000)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

const task = (id, kw) => Object.assign({
  id, title: id, enabled: true, runKind: 'daily', mode: 'daily',
  at: hm(40), lastRunDate: YDAY, running: false,
}, kw || {})

const redIds = (tasks, activity) => {
  const m = new Map()
  const out = judgeSentinelRed(tasks, NOW, {
    lastActivityOf: (t) => (activity && activity[t.id]) || 0,
  })
  for (const r of out) m.set(r.id, r)
  return m
}

console.log('· A 红灯判据（中断/没跑起来超 30 分钟）')
{
  const t1 = task('due40_notrun')                                    // 到点 40 分钟没跑
  const t2 = task('due40_done', { lastRunDate: TODAY })              // 今天跑完了（恢复）
  const t3 = task('due40_running_fresh', { running: true, runningSince: iso(50) })   // 在跑、2 分钟前有动静
  const t4 = task('due40_running_silent', { running: true, runningSince: iso(50) })  // 在跑、35 分钟没动静
  const t5 = task('due20', { at: hm(20) })                           // 只过了 20 分钟（宽限内）
  const t6 = task('due40_skipped', { at: hm(40), lastSkipSlot: TODAY + ' ' + hm(40) })  // 闸门说今天不跑
  const t7 = task('range_silent', { runKind: 'range', running: true, runningSince: iso(60) })
  const t8 = task('range_idle', { runKind: 'range' })                 // 区间型没在跑 → 不按漏跑判
  const t9 = task('disabled', { enabled: false })
  const tasks = [t1, t2, t3, t4, t5, t6, t7, t8, t9]
  const activity = {}
  activity['due40_running_fresh'] = NOW - 2 * 60000
  activity['due40_running_silent'] = NOW - 35 * 60000
  activity['range_silent'] = NOW - 40 * 60000

  const red = redIds(tasks, activity)
  const has = (id) => red.has(id)
  console.log('  判出红：' + JSON.stringify([...red.keys()]))
  ok('① 到点 40 分钟没跑 → 红（这是真中断）', has('due40_notrun'))
  ok('①之二 红的原因写的是「没跑起来」', (red.get('due40_notrun') || {}).kind === '没跑起来',
    JSON.stringify(red.get('due40_notrun')))
  ok('② 今天已经跑完（恢复）→ **不红**', !has('due40_done'))
  ok('③ 正在跑、2 分钟前还有动静 → 不红（不许把正常长任务当卡住）', !has('due40_running_fresh'))
  ok('④ 正在跑、但 35 分钟没动静 → 红（卡住）', has('due40_running_silent'))
  ok('④之二 卡住的原因写的是「中断（卡住）」',
    (red.get('due40_running_silent') || {}).kind === '中断（卡住）',
    JSON.stringify(red.get('due40_running_silent')))
  ok('⑤ 才过 20 分钟 → 不红（30 分钟宽限）', !has('due20'))
  ok('⑥ 闸门说过今天不跑（交易日/节假日等）→ 不红', !has('due40_skipped'))
  ok('⑦ 区间型任务卡住 40 分钟没动静 → 红', has('range_silent'))
  ok('⑧ 区间型没在跑 → 不按「没跑起来」判', !has('range_idle'))
  ok('⑨ 停用的任务 → 不红', !has('disabled'))
  ok('⑩ 只有该红的才红（共 3 条）', red.size === 3, '实际 ' + red.size + ' 条：' + [...red.keys()].join(','))
}

console.log('· B 接线核对（静态）')
const index = readFileSync(INDEX, 'utf8')
ok('⑪ 插件 import 了红灯判据', /from '\.\/stuck_check\.js'/.test(index))
ok('⑫ /status 里真的调了它，并给了「最后活动时间」', /judgeSentinelRed\(readOwnTasks\(\), now, \{ lastActivityOf: sessionActivityMs \}\)/.test(index))
ok('⑬ 灯红 = Windows 异常 + 哨兵中断条数', /const bad = winBad \+ sentinelRed\.length/.test(index))
ok('⑭ 巡检过期时也照样按实时判红（不因过期而假绿）',
  /state: redN > 0 \? 'error' : 'unknown'/.test(index))

const patrol = readFileSync(PATROL, 'utf8')
// ⚠️ 只查 main() 那一段：build_report 里那个 `bad` 是**报告文字用的**（该报还是要报），
//    不是决定灯色的那个。
const mainSeg = (() => {
  const a = patrol.indexOf('def main():')
  const b = patrol.indexOf('rep = build_report(d)')
  return (a >= 0 && b > a) ? patrol.slice(a, b) : ''
})()
ok('⑮ 巡检：「该跑没跑」不再染红灯（main 里灯色的 bad 不含它）',
  mainSeg.length > 0 && !/bad \+= len\(d\.get\("own_missed_today"\)/.test(mainSeg))
ok('⑯ 巡检：但漏跑照样推企微、返回码非 0',
  /need_alert = \(bad > 0\) or \(missed_n > 0\) or model_bad > 0/.test(patrol))
const ledger = readFileSync(LEDGER, 'utf8')
ok('⑰ 总账：宽限统一到 30 分钟', /MISSED_GRACE_MIN = 30/.test(ledger))

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
