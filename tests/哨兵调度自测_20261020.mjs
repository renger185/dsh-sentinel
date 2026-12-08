/**
 * 哨兵系统 · 调度计算自测（2026-10-20 boss指出「新建任务少了时段/间隔」后补的）
 *
 * 干什么：把 plugin/index.js 里那段「触发计算」抠出来，用真代码跑一遍，
 *        把最容易算错的地方钉死：
 *          · 每天几点：到点才跑，过点不补跑
 *          · 间隔重复：从起点起每 N 分钟一次
 *          · 时间段（区间）：区间内每 N 分钟一次，出了区间不跑
 *          · 午休（11:30-13:00）：勾了「跳过午休」就不在那段跑
 *          · 下次运行：今天没有了要顺延到明天
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵调度自测_20261020.mjs"
 * 退出码 0 = 全过；非 0 = 有没过（哪一条没过会打印出来）
 */
import { readFileSync } from 'node:fs'

const INDEX = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js'
const raw = readFileSync(INDEX, 'utf8')
const a = raw.indexOf('// ===== SENTINEL-SCHEDULE-BEGIN =====')
const b = raw.indexOf('// ===== SENTINEL-SCHEDULE-END =====')
if (a < 0 || b < 0 || b <= a) {
  console.error('❌ 在 index.js 里找不到 SENTINEL-SCHEDULE 标记块，代码结构变了，测试要跟着改')
  process.exit(2)
}
const block = raw.slice(a, b)
const api = new Function(
  block + `
;return { hm2min, min2hm, kindOf, modeOf, stepOf, lunchSkip, ownCurrentSlot, ownSlotDue, ownNextRun, ownScheduleText, ownModeText }`,
)()

/** 造一个本地时间的 Date：'2026-10-20 HH:mm:ss' */
function at(s) {
  const [d, t] = s.split(' ')
  const [y, mo, da] = d.split('-').map(Number)
  const [h, mi, se] = t.split(':').map(Number)
  return new Date(y, mo - 1, da, h, mi, se || 0, 0)
}

let pass = 0
let fail = 0
function ok(name, got, want) {
  const g = JSON.stringify(got)
  const w = JSON.stringify(want)
  if (g === w) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + '　期望 ' + w + '　实际 ' + g) }
}
function okNull(name, got) { ok(name, got, null) }

console.log('· 每天几点')
{
  const t = { runKind: 'daily', at: '09:00' }
  ok('到点后 30 秒该跑', api.ownSlotDue(t, at('2026-10-20 09:00:30')), 540)
  okNull('过了一分钟不再跑', api.ownSlotDue(t, at('2026-10-20 09:02:00')))
  okNull('没到点不跑', api.ownSlotDue(t, at('2026-10-20 08:59:30')))
  ok('下次运行＝今天 09:00（还没到）', api.ownNextRun(t, at('2026-10-20 08:00:00')), '2026-10-20 09:00')
  ok('下次运行＝明天 09:00（今天过了）', api.ownNextRun(t, at('2026-10-20 10:00:00')), '2026-10-21 09:00')
  ok('说明文字', api.ownScheduleText(t), '每天 09:00')
}

console.log('· 间隔重复（从起点起每 N 分钟）')
{
  const t = { runKind: 'interval', at: '09:00', intervalMinutes: 30 }
  ok('09:30:10 跑', api.ownSlotDue(t, at('2026-10-20 09:30:10')), 570)
  okNull('09:15 不跑（还没到 09:30）', api.ownSlotDue(t, at('2026-10-20 09:15:10')))
  okNull('09:35 不跑（这一轮过了）', api.ownSlotDue(t, at('2026-10-20 09:35:10')))
  ok('10:00:05 跑', api.ownSlotDue(t, at('2026-10-20 10:00:05')), 600)
  ok('下次运行＝09:30（现在 09:10）', api.ownNextRun(t, at('2026-10-20 09:10:00')), '2026-10-20 09:30')
  ok('说明文字', api.ownScheduleText(t), '每天 09:00 起每 30 分钟')
}

console.log('· 时间段（区间）')
{
  // ⚠️ 区间的时点是**按区间起点对齐**的：09:30 起每 60 分钟 → 09:30 / 10:30 / 11:30 …
  //    （不是按整点：boss 2026-10-19 定的口径跟 Windows 那边一样）
  const t = { runKind: 'range', timeFrom: '09:30', timeTo: '15:00', intervalMinutes: 60 }
  ok('10:30 跑', api.ownSlotDue(t, at('2026-10-20 10:30:10')), 630)
  okNull('09:35 不跑（这一轮 09:30 过了）', api.ownSlotDue(t, at('2026-10-20 09:35:10')))
  ok('11:30 跑', api.ownSlotDue(t, at('2026-10-20 11:30:10')), 690)
  okNull('15:00 不跑（每 60 分钟的时点是 14:30）', api.ownSlotDue(t, at('2026-10-20 15:00:10')))
  okNull('15:30 不跑（出了区间）', api.ownSlotDue(t, at('2026-10-20 15:30:10')))
  ok('下次运行＝10:30（现在 09:35）', api.ownNextRun(t, at('2026-10-20 09:35:00')), '2026-10-20 10:30')
  ok('下次运行＝明天 09:30（今天跑完了）', api.ownNextRun(t, at('2026-10-20 15:30:00')), '2026-10-21 09:30')
  ok('说明文字', api.ownScheduleText(t), '每天 09:30–15:00 每 60 分钟')

  // 每 30 分钟时，区间末端 15:00 正好是一个时点
  const t2 = { runKind: 'range', timeFrom: '09:30', timeTo: '15:00', intervalMinutes: 30 }
  ok('每 30 分钟时 15:00 跑（区间末端也算）', api.ownSlotDue(t2, at('2026-10-20 15:00:10')), 900)
  ok('每 30 分钟时 10:00 跑', api.ownSlotDue(t2, at('2026-10-20 10:00:10')), 600)
}

console.log('· 午休（11:30–13:00，交易时间里的那段间隔）')
{
  const t = { runKind: 'range', timeFrom: '09:30', timeTo: '15:00', intervalMinutes: 30, skipLunch: true }
  okNull('12:00 不跑（在午休里）', api.ownSlotDue(t, at('2026-10-20 12:00:10')))
  okNull('12:30 不跑（在午休里）', api.ownSlotDue(t, at('2026-10-20 12:30:10')))
  ok('13:00 跑（下午开盘）', api.ownSlotDue(t, at('2026-10-20 13:00:10')), 780)
  ok('11:30 跑（上午收盘那一格不跳）', api.ownSlotDue(t, at('2026-10-20 11:30:10')), 690)
  ok('下次运行跳过午休（现在 12:00 → 13:00）', api.ownNextRun(t, at('2026-10-20 12:00:00')), '2026-10-20 13:00')
  ok('说明文字带避让', api.ownScheduleText(t), '每天 09:30–15:00 每 30 分钟（跳过午休 11:30–13:00）')
}
{
  const t2 = { runKind: 'range', timeFrom: '09:30', timeTo: '15:00', intervalMinutes: 30 }
  ok('没勾避让时 12:00 照跑', api.ownSlotDue(t2, at('2026-10-20 12:00:10')), 720)
}

console.log('· 日型（哪些日子跑）')
{
  ok('每天', api.ownModeText({ mode: 'daily' }), '每天')
  ok('交易日', api.ownModeText({ mode: 'trade' }), '仅交易日')
  ok('法定工作日', api.ownModeText({ mode: 'holiday' }), '仅法定工作日')
  ok('老任务没写 mode 也按每天', api.ownModeText({}), '每天')
  ok('老任务没写 runKind 也按每天几点', api.kindOf({}), 'daily')
}

console.log('· 各种脏数据都不能把程序带崩')
{
  const bad = [null, undefined, {}, { runKind: 'xx', at: 'zz' }, { runKind: 'range', timeFrom: '15:00', timeTo: '09:00' }]
  for (const t of bad) {
    const r = api.ownSlotDue(t, at('2026-10-20 10:00:10'))
    if (r === null || typeof r === 'number') { pass++; console.log('  ✅ 脏数据没崩：' + JSON.stringify(t)) }
    else { fail++; console.log('  ❌ 脏数据返回怪东西：' + JSON.stringify(t) + ' → ' + r) }
  }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
