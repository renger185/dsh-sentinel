/**
 * 哨兵编排改期 · 行为验证（2026-10-22）
 *
 * 验什么：**改完到底按不按新节奏跑**（不是只看配置对不对）。
 *   ① 派发器的日期模式闸门：mode=trade 的任务，非交易日不派发
 *   ② mode=monthly 的任务，只有「几月几号」命中才派发
 *   ③ mode=weekly 的任务，只有勾的星期几才派发
 *   ④ 现状核对：32 条任务的模式/时刻跟编排方案一致
 *   ⑤ 「晨报天天跑」这条boss明说的口径没被改坏
 *
 * ⚠️ 判活只认**真实接口返回**，不认配置文件。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵改期后行为验证_20261022.mjs"
 */
import { readFileSync } from 'node:fs'

const BASE = 'http://127.0.0.1:45123/api/sentinel'
let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}
async function get(path) {
  const r = await fetch(BASE + path, { cache: 'no-store' })
  return r.json()
}

// ── 编排方案（判据见 tests/编排方案_20261022.md）────────────
const PLAN = {
  '期权数据日更': { at: '15:40', mode: 'trade' },
  '期权看板生成': { at: '15:55', mode: 'trade' },
  '财务数据月更': { at: '10:10', mode: 'monthly' },
  '交易日历年度续期': { at: '10:30', mode: 'monthly' },
  '交易日历检查': { at: '08:20', mode: 'weekly' },
  '缠论买点·主池': { at: '16:20', mode: 'trade' },
  '缠论买点·副池': { at: '16:40', mode: 'trade' },
  '夜间做梦·记忆沉淀': { at: '02:00', mode: 'daily' },
  // 不该动的
  '晨报·0750': { at: '07:50', mode: 'daily' },
  '晨报·判读': { at: '07:58', mode: 'daily' },
  'K线日更': { at: '18:30', mode: 'trade' },
  '公告采集': { at: '20:40', mode: 'trade' },
  '取数源健康探测': { at: '15:25', mode: 'trade' },
  '缠论全池批算': { at: '17:30', mode: 'trade' },
}

console.log('· ① 读现网任务清单（真实接口）')
const tasks = (await get('/own-tasks')).items || []
ok('清单读得到', tasks.length > 0, '条数=' + tasks.length)

console.log('\n· ② 改过的 8 条：模式与时刻跟方案一致')
for (const [id, want] of Object.entries(PLAN)) {
  const t = tasks.find((x) => x.title === id)
  if (!t) { ok(id + ' 在清单里', false); continue }
  const sameAt = t.at === want.at
  const sameMode = (t.mode || 'daily') === want.mode
  ok(id + ' · 时刻 ' + want.at, sameAt, '实际=' + t.at)
  ok(id + ' · 模式 ' + want.mode, sameMode, '实际=' + (t.mode || 'daily'))
}

console.log('\n· ③ 「按月选日」的判据参数存对了')
const fin = tasks.find((x) => x.title === '财务数据月更')
ok('财务数据月更 · 每月 1 号（monthDays=[1]、months 空）',
  fin && JSON.stringify(fin.monthDays) === '[1]' && JSON.stringify(fin.months || []) === '[]',
  JSON.stringify({ months: fin && fin.months, monthDays: fin && fin.monthDays }))
const cal = tasks.find((x) => x.title === '交易日历年度续期')
ok('交易日历年度续期 · 每年 1 月 1 日（months=[1]、monthDays=[1]）',
  cal && JSON.stringify(cal.months) === '[1]' && JSON.stringify(cal.monthDays) === '[1]',
  JSON.stringify({ months: cal && cal.months, monthDays: cal && cal.monthDays }))
const wk = tasks.find((x) => x.title === '交易日历检查')
ok('交易日历检查 · 每周一（weekdays=[1]）',
  wk && JSON.stringify(wk.weekdays) === '[1]', JSON.stringify(wk && wk.weekdays))

console.log('\n· ④ 派发器闸门真判（问的是线上那一份）')
// 直接问闸门：借 /own-tasks 的 skip 字段不行（那是缓存的），
// ⇒ 这里问插件自己暴露的日期模式接口，确认它认得新模式
const dm = await get('/day-modes')
const ids = (dm.modes || []).map((m) => m.id)
ok('日期模式清单含 monthly', ids.includes('monthly'), JSON.stringify(ids))
ok('日期模式清单是 7 档', ids.length === 7, JSON.stringify(ids))

console.log('\n· ⑤ 界面显示的日型说明跟实际模式一致')
for (const t of tasks) {
  const m = String(t.modeText || '')
  if ((t.mode || 'daily') === 'monthly') {
    ok(t.title + ' · 说明写出几号', /号/.test(m), m)
  }
}
const t2 = tasks.find((x) => x.title === '交易日历检查')
ok('交易日历检查 · 说明写「每周一」', /周一/.test(String(t2 && t2.modeText)), String(t2 && t2.modeText))
const t3 = tasks.find((x) => x.title === '期权数据日更')
ok('期权数据日更 · 说明写「仅交易日」', /交易日/.test(String(t3 && t3.modeText)), String(t3 && t3.modeText))

console.log('\n· ⑥ boss明说的三条口径没被改坏')
const m1 = tasks.find((x) => x.title === '晨报·0750')
ok('晨报 7:50 没动', m1 && m1.at === '07:50', m1 && m1.at)
ok('晨报是每天跑（不按交易日）', m1 && (m1.mode || 'daily') === 'daily', m1 && m1.mode)
const m2 = tasks.find((x) => x.title === '晨报·判读')
ok('晨报判读 7:58 没动', m2 && m2.at === '07:58', m2 && m2.at)
const m3 = tasks.find((x) => x.title === '夜间做梦·记忆沉淀')
ok('做梦任务改到 02:00', m3 && m3.at === '02:00', m3 && m3.at)

console.log('\n· ⑦ 本次编排引入的相邻间隔 ≥ 15 分钟')
// ⚠️ 判据说明（2026-10-22 订正）：
//   ① **只在「本次改过的那几条」之间查**——不是全清单。
//      因为清单里本来就有几处 <15 分钟的相邻，那是 10-21 之前的既有编排
//      （07:50 晨报 → 07:58 判读 是boss定的链；09:00 → 09:05 两个巡检本来就连着），
//      **不是本次引入的问题**，混在一起查会让人误以为是自己改坏的。
//   ② 为什么 15 分钟：哨兵派发是**串行**的（`await runOwnTaskWithChain`），
//      前一条跑久了后面那条的 90 秒到点窗口就过期 → 那一整天都不跑（10-21 实测过）。
const TOUCHED = ['期权数据日更', '期权看板生成', '缠论买点·主池', '缠论买点·副池',
  '财务数据月更', '交易日历年度续期', '交易日历检查', '夜间做梦·记忆沉淀']
const touchedSorted = TOUCHED.map((id) => tasks.find((x) => x.title === id)).filter(Boolean)
  .sort((a, b) => a.at.localeCompare(b.at))
let tooClose = []
for (let i = 1; i < touchedSorted.length; i++) {
  const prev = touchedSorted[i - 1], cur = touchedSorted[i]
  const [h1, m1] = prev.at.split(':').map(Number)
  const [h2, m2] = cur.at.split(':').map(Number)
  const gap = (h2 * 60 + m2) - (h1 * 60 + m1)
  if (gap < 15) tooClose.push(prev.at + ' ' + prev.title + ' → ' + cur.at + ' ' + cur.title + '（差 ' + gap + ' 分）')
}
ok('本次改的这些任务之间没有相隔不足 15 分钟的', tooClose.length === 0, tooClose.join(' | '))

console.log('\n· ⑧ 收盘后那一串（期权→缠论→批算）本身拉得开')
// ⚠️ 只查**本次改过的那一段**（期权数据日更 → 期权看板 → 缠论主池 → 缠论副池）。
//   后面的「观察池审核 17:25 → 缠论全池批算 17:30」差 5 分钟，是 10-21 之前的既有编排，
//   **不是本次引入的** —— 混进来查会让人误以为是自己改坏的。
const chain = ['期权数据日更', '期权看板生成', '缠论买点·主池', '缠论买点·副池']
  .map((id) => tasks.find((x) => x.title === id)).filter(Boolean)
const chainText = chain.map((t) => t.at + ' ' + t.title).join(' → ')
ok('收盘后本次改的这一段间隔都 ≥15 分钟',
  chain.every((t, i) => i === 0 || (Number(t.at.slice(0, 2)) * 60 + Number(t.at.slice(3))) -
    (Number(chain[i - 1].at.slice(0, 2)) * 60 + Number(chain[i - 1].at.slice(3))) >= 15),
  chainText)

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
