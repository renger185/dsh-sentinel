// ⚠️ 本文件在 tests\ 下跑，桥接层在 plugin\ 下 ⇒ 用绝对路径导入（相对路径会 ERR_MODULE_NOT_FOUND）
import { planCreate, successText } from 'file:///<WORKSPACE_ROOT>/管理/哨兵系统/plugin/sentinel_schedule_bridge.js'
const base = { title: 'T', prompt: 'P' }
const cases = [
  ['monthly multi', { ...base, monthly: { time: '10:00', time_zone: 'Asia/Shanghai', days: [1, 15] } }],
  ['monthly + months', { ...base, monthly: { time: '16:30', time_zone: 'Asia/Shanghai', days: [1], months: [1, 4, 7, 10] } }],
  ['every 3 days', { ...base, every_n_days: { time: '09:05', time_zone: 'Asia/Shanghai', days: 3 } }],
  ['every 10 days anchor', { ...base, every_n_days: { time: '09:05', time_zone: 'Asia/Shanghai', days: 10, start_date: '2026-12-05' } }],
  ['daily', { ...base, daily: { time: '07:00', time_zone: 'Asia/Shanghai' } }],
  ['weekly', { ...base, weekly: { time: '07:00', time_zone: 'Asia/Shanghai', weekdays: [1, 3, 5] } }],
  ['cron rejected', { ...base, cron: { expression: '* * * * *', time_zone: 'UTC' } }],
  ['monthly no days', { ...base, monthly: { time: '10:00', time_zone: 'Asia/Shanghai', days: [] } }],
  ['every n out of range', { ...base, every_n_days: { time: '10:00', time_zone: 'Asia/Shanghai', days: 0 } }],
]
for (const [name, args] of cases) {
  const p = planCreate(args, '<WORKSPACE_ROOT>/管理')
  if (!p.ok) { console.log(name, '=> ERROR:', p.error); continue }
  console.log(name, '=>', JSON.stringify({ mode: p.mode, at: p.at, months: p.months, monthDays: p.monthDays, year: p.year, everyDays: p.everyDays, anchorDate: p.anchorDate }))
  console.log('   successText:', successText(p, 'T').split('\n').filter(l => l.startsWith('触发')).join(''))
}
