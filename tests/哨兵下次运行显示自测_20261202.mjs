/**
 * 哨兵系统 · 「下次运行」显示自测（2026-12-02 建）
 *
 * ## 为什么要有（重载后实机核对当场抓到）
 * 2026-12-02 19:4x 重载后核对面板，发现「下次运行」那一列在**界面态撒谎**：
 *   · 「GBrain 九检体检」是**仅周五**，下次运行却显示 2026-12-03（**周四**）
 *   · 「待办自动销账」是**仅周一**，显示周四
 *   · 「财务数据月更」是**每月 1 号**，显示 12-03
 * 根因：ownNextRun 只算"几点"，**没算日期维度的模式**（weekly / monthly / everyndays）
 *   ⇒ 全部落进 daily 分支。跟 11-07 那次 ondate / trade 是同一个病。
 *
 * ## 这份自测怎么验（不用起插件）
 * 从 index.js 里**抠出 ownNextRun 源码**，配上同口径的最小依赖桩，直接调它。
 * 好处：改坏了当场红，不用等重载、不用碰生产。
 *
 * 跑法：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵下次运行显示自测_20261202.mjs"
 */
import { readFileSync } from 'node:fs'

// ⚠️ 支持环境变量指定被测文件（变异验证：拿改坏前的备份跑必须**红**）
const INDEX = process.env.SENTINEL_INDEX ? String(process.env.SENTINEL_INDEX) : '<WORKSPACE_ROOT>\\管理\\哨兵系统\\plugin\\index.js'
const src = readFileSync(INDEX, 'utf8')
const lines = src.split(/\r?\n/)

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}

const start = lines.findIndex((l) => l.startsWith('function ownNextRun('))
ok('找得到 ownNextRun', start >= 0)
let depth = 0, end = -1
for (let i = start; i < lines.length; i++) {
  for (const ch of lines[i]) { if (ch === '{') depth++; else if (ch === '}') depth-- }
  if (depth === 0 && i > start) { end = i; break }
}
ok('函数体抠得完整（大括号配平）', end > start)

const body = lines.slice(start, end + 1).join('\n')
const helpers = `
const LUNCH_FROM = 11*60+30, LUNCH_TO = 13*60;
function hm2min(s){const m=/^(\\d{1,2}):(\\d{2})$/.exec(String(s||'').trim());if(!m)return null;const h=+m[1],mi=+m[2];if(h>23||mi>59)return null;return h*60+mi}
function min2hm(n){const p=x=>String(x).padStart(2,'0');return p(Math.floor(n/60))+':'+p(n%60)}
function kindOf(t){const k=String((t&&t.runKind)||'daily');return ['daily','range','interval','times'].includes(k)?k:'daily'}
const MODES=['daily','once','trade','holiday','weekly','lunar','monthly','ondate','everyndays'];
function modeOf(t){const r=String((t&&t.mode)||'').trim();if(!r)return 'once';return MODES.includes(r)?r:'once'}
function stepOf(t){const n=Math.round(Number(t&&t.intervalMinutes?t.intervalMinutes:0));return Number.isFinite(n)&&n>=1?n:1}
function lunchSkip(t,slotMin){return !!(t&&t.skipLunch===true&&slotMin>LUNCH_FROM&&slotMin<LUNCH_TO)}
function isTradeDay(){return true}
function nextTradeDay(d){return d}
function onceAlreadyRan(){return false}
`
const fn = new Function(helpers + '\n' + body + '\n return ownNextRun;')()
// 固定"现在"= 2026-12-02（周三）19:40，结果可复现
const now = new Date(2026, 11, 2, 19, 40, 0)

const cases = [
  ['仅周五 → 落到周五 12-04', { mode: 'weekly', weekdays: [5], runKind: 'daily', at: '06:00' }, '2026-12-04 06:00'],
  ['仅周一 → 落到周一 12-07', { mode: 'weekly', weekdays: [1], runKind: 'daily', at: '07:40' }, '2026-12-07 07:40'],
  ['仅周二 → 落到周二 12-08', { mode: 'weekly', weekdays: [2], runKind: 'daily', at: '09:40' }, '2026-12-08 09:40'],
  ['今天就是周三、时刻还没到 → 就是今天', { mode: 'weekly', weekdays: [3], runKind: 'daily', at: '21:10' }, '2026-12-02 21:10'],
  ['每月 1 号（12-01 已过）→ 2027-01-01', { mode: 'monthly', months: [], monthDays: [1], runKind: 'daily', at: '10:10' }, '2027-01-01 10:10'],
  ['每月 1、15 号 → 12-15', { mode: 'monthly', months: [], monthDays: [1, 15], runKind: 'daily', at: '10:10' }, '2026-12-15 10:10'],
  ['每隔 3 天（从 11-27 起）→ 12-03', { mode: 'everyndays', everyDays: 3, anchorDate: '2026-11-27', runKind: 'daily', at: '09:05' }, '2026-12-03 09:05'],
  ['每隔 10 天（从 12-05 起，还没到）→ 12-05', { mode: 'everyndays', everyDays: 10, anchorDate: '2026-12-05', runKind: 'daily', at: '09:05' }, '2026-12-05 09:05'],
  ['星期几一天没选 → 不显示（宁可不写也不骗人）', { mode: 'weekly', weekdays: [], runKind: 'daily', at: '06:00' }, ''],
]
for (const [name, t, want] of cases) {
  const got = fn(t, now) || ''
  ok(name, got === want, '实际=' + (got || '(空)') + ' 期望=' + (want || '(空)'))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
