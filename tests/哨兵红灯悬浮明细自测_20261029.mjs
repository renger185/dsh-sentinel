/**
 * 自测（2026-10-29）：哨兵灯「悬浮显示具体情况」。
 *
 * boss原话：「亮红灯我们不清楚是哪里出现问题，现在需要鼠标悬浮的时候，
 *   显示出现问题的具体情况。」
 *
 * 测法（按行为判，不按代码形状判——10-25 的教训）：
 *   ① 从 client.js 源码里抠出 sentinelProblemLines / sentinelHoverTitle 两个纯函数，
 *      用 new Function 还原成真函数，拿假数据逐种组合跑断言；
 *   ② 再对 client.js 做几条接线断言（三处悬浮都接上了、详情页区块注入了、版本号更新了）。
 *
 * 跑法：node 哨兵红灯悬浮明细自测_20261029.mjs   （退出码 0 = 全过）
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'plugin', 'client.js')
const src = readFileSync(clientPath, 'utf8')

let pass = 0, fail = 0
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n      ' + extra : '')) }
}

/** 从源码里抠一个顶层 function 声明（配对大括号），返回函数体源文本 */
function grabFn(name) {
  const at = src.indexOf('function ' + name + '(')
  if (at < 0) return null
  let i = src.indexOf('{', at), depth = 0, inStr = null
  for (; i < src.length; i++) {
    const c = src[i], prev = src[i - 1]
    if (inStr) { if (c === inStr && prev !== '\\') inStr = null; continue }
    if (c === "'" || c === '"' || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1) }
  }
  return null
}

function makeFn(name, ...argNames) {
  const body = grabFn(name)
  if (!body) return null
  // hoverTitle 内部要调 sentinelProblemLines ⇒ 两个函数体一起带进作用域
  const helper = name === 'sentinelHoverTitle' ? (grabFn('sentinelProblemLines') || '') : ''
  try { return new Function(...argNames, helper + '\n' + body + `\nreturn ` + name + `(` + argNames.join(',') + `)`) }
  catch (e) { console.log('  （还原 ' + name + ' 失败：' + e.message + '）'); return null }
}

console.log('\n【一、抠函数 + 还原】')
const problemLines = makeFn('sentinelProblemLines', 'data')
const hoverTitle = makeFn('sentinelHoverTitle', 'data', 'error')
ok(!!problemLines, 'sentinelProblemLines 能从 client.js 抠出并还原')
ok(!!hoverTitle, 'sentinelHoverTitle 能从 client.js 抠出并还原')

console.log('\n【二、逐条明细 sentinelProblemLines】')
const REAL_NOW = {   // 模拟 2026-10-29 11:2x 的真实 /status 形状
  state: 'error', bad: 2, winBad: 2, unread: 0, total: 55, completedToday: 7,
  reason: '有 2 处 Windows 任务异常',   // 后端 status_reason.js 组的总述
  scriptBad: 1, modelBad: 2, modelDot: 0, fallbackTotal: 4, fallbackOk: 4, fallbackStale: false,
  checkedAt: '2026-10-29 09:21:23',
  problems: [
    { id: 'GBrain 向量库每日正规备份', cn_name: 'GBrain 向量库每日正规备份', kind: '任务被停', reason: '任务被停' },
    { id: '哨兵系统·自动备份', cn_name: '哨兵系统·自动备份', kind: '任务被停', reason: '任务被停' },
  ],
  sentinelRed: [
    { id: '测试任务甲', kind: '没跑起来', minutes: 42, detail: '到点 09:00，已经过了 42 分钟还没跑（超过 30 分钟判中断）' },
  ],
  scriptProblems: [
    { id: '测试任务甲', cn_name: '测试任务甲', kind: '哨兵任务失败', reason: '模型没出声', at: '2026-10-29 09:00' },
  ],
}
if (problemLines) {
  const lines = problemLines(REAL_NOW)
  ok(Array.isArray(lines) && lines.length === 4, '三条来源各归各：4 条明细（实得 ' + (lines && lines.length) + '）',
    JSON.stringify(lines))
  ok(lines.some((l) => l.includes('GBrain 向量库每日正规备份：任务被停')), 'Windows 侧：任务名 + 异常类型')
  ok(lines.some((l) => l.includes('哨兵系统·自动备份：任务被停')), 'Windows 侧第二条也在')
  ok(lines.some((l) => l.includes('没跑起来') && l.includes('42 分钟')), '哨兵中断：类型 + 具体几分钟')
  ok(lines.some((l) => l.includes('模型没出声')), '脚本层：上次跑挂的原因（原文带出）')
  ok(!lines.some((l) => l.includes('任务被停——任务被停')), 'kind 和 reason 相同时不念两遍')
  ok(problemLines(null).length === 0 && problemLines(undefined).length === 0, '空数据安全返回 []')
  const dup = problemLines({ problems: [{ id: '甲', cn_name: '甲', kind: '任务被停', reason: '任务被停' }, { id: '甲', cn_name: '甲', kind: '任务被停', reason: '任务被停' }] })
  ok(dup.length === 1, '同一条重复出现只念一次（去重生效）')
  const many = problemLines({ problems: Array.from({ length: 12 }, (_, i) => ({ id: '任务' + i, cn_name: '任务' + i, kind: '异常' })) })
  ok(many.length === 12, '12 条全列（悬浮里才截断，明细本身不截断）')
}

console.log('\n【三、悬浮全文 sentinelHoverTitle】')
if (hoverTitle) {
  const t1 = hoverTitle(REAL_NOW, null)
  ok(t1.startsWith('哨兵系统：有 2 处 Windows 任务异常'), '第一行 = 总述（跟状态栏同一句话）',
    '实际第一行=[' + String(t1).split('\n')[0] + ']')
  ok(t1.includes('巡检时间：2026-10-29 09:21:23'), '红灯也带巡检时间（一眼看出信息新旧）')
  ok(t1.includes('GBrain 向量库每日正规备份'), '红灯悬浮里有具体任务名')
  ok(t1.includes('42 分钟还没跑'), '红灯悬浮里有「多久了」')
  ok(!t1.includes('模型不可用'), '红灯时只说红灯的事（不掺模型层，2026-10-24 措辞口径）')
  ok(t1.endsWith('（每 10 秒自动刷新）'), '末行注明刷新节奏')
  ok(hoverTitle(null, '接口超时').includes('查不到状态'), '接口挂了：如实说查不到，不编')
  const GREEN = { state: 'ok', bad: 0, unread: 3, total: 55, completedToday: 7, checkedAt: '2026-10-29 09:21:23',
    reason: '全部正常', scriptBad: 0, modelBad: 0, modelDot: 0, problems: [], sentinelRed: [], scriptProblems: [] }
  const t2 = hoverTitle(GREEN, null)
  ok(t2.includes('全部正常') && t2.includes('55 条任务'), '绿灯：总述 + 任务量')
  ok(t2.includes('3 条跑完了还没看'), '绿灯：附「跑完没看」条数（黄灯的料）')
  ok(t2.includes('巡检时间：2026-10-29 09:21:23'), '绿灯：附巡检时间')
  const STALE = { state: 'unknown', unread: 0, total: 55, modelBad: 1, fallbackOk: null, modelDot: 0,
    reason: '巡检结果已过期，等今天 09:05 那轮',
    problems: [], sentinelRed: [], scriptProblems: [], checkedAt: '2026-10-28 09:21:23' }
  const t3 = hoverTitle(STALE, null)
  ok(t3.includes('巡检结果已过期'), '巡检过期：总述如实说过期')
  ok(t3.includes('模型不可用') && t3.includes('备用情况未知'), '过期未知：说「未知」，不说成「全挂了」')
  const MANY = { state: 'error', unread: 0, total: 55, problems: Array.from({ length: 12 }, (_, i) => ({ id: '任务' + i, cn_name: '任务' + i, kind: '异常' })),
    sentinelRed: [], scriptProblems: [] }
  const t4 = hoverTitle(MANY, null)
  ok(t4.includes('还有 2 条，点开哨兵看全部'), '超 10 条：截断并提示点开看全部')
  // 2026-10-29 下午补：后端加了「被停实时复核」⇒ 有核对时间先说核对时间
  const RECHECKED = { ...REAL_NOW, recheckAt: '13:05:12' }
  const t5 = hoverTitle(RECHECKED, null)
  ok(t5.includes('问题核对时间：13:05:12'), '复核过：先说「问题核对时间」（一眼看出是新话）')
  ok(t5.includes('巡检时间：2026-10-29 09:21:23'), '复核过：巡检时间也保留（两个时间都能对上）')
  const t6 = hoverTitle(REAL_NOW, null)
  ok(!t6.includes('问题核对时间'), '没复核过：不给核对时间（不编）')
}

console.log('\n【四、接线断言（client.js 源码）】')
ok(src.includes('title: sentinelHoverTitle(status.data, status.error)'), '面板顶部那盏灯接上了悬浮明细')
ok(src.includes("title: sentinelHoverTitle(data, error)"), '侧边栏入口接上了悬浮明细')
ok(src.includes("ctx.slots.inject('plugins.detail.section'"), '插件详情页区块注入了（plugins.detail.section）')
ok(src.includes("id: 'sentinel-problems'"), '详情页区块有自己的 id（不占官方格子）')
ok(src.includes("pkgName !== '@local/dsh-sentinel'"), '详情页区块只在自己的详情页渲染（别的插件页不出）')
ok(src.includes("function Beacon({ state, size, scriptBad, modelBad, title })"), 'Beacon 支持 title 透传')
// 版本号判据：**不低于** 2026-10-29-1305 就算过（格式 YYYY-MM-DD-HHMM 可直接按字符串比大小）。
//   为什么不用「等于某个具体号」：界面每改一次就要 +1，写死具体号 ⇒ 下次改版本号这个自测
//   平白变红（假失败）。判据应该盯「够不够新」，不该盯「恰好是哪个」。
const _ver = (src.match(/const CLIENT_VERSION = '([^']+)'/) || [])[1] || ''
ok(_ver >= '2026-10-29-1305', '界面版本号不低于 2026-10-29-1305（当前 ' + (_ver || '没读到') + '）')

console.log('\n══════════════════════════════')
console.log('自测结果：通过 ' + pass + ' / 失败 ' + fail)
process.exit(fail ? 1 : 0)
