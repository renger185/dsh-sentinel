/**
 * 哨兵 · 自动复活「接线自测」（2026-10-24 15:00）
 *
 * 验什么：
 *   ① 四种真实漏网错（免费额度完 / openai_error / 渠道没注册 / 空回复）**认不认**；
 *   ② 脚本错、参数错 **不认**（不白烧额度）；
 *   ③ 没有 sessionController 时，报错**不抛**、能力实况如实说"发不出去"；
 *   ④ 面板 report() 里能看到 watch 段（巡检轨的账）。
 *
 * 跑法：node tests\哨兵自动复活_接线自测_20261024.mjs
 */
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { installLimitRescue } from '../plugin/_429接力.js'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

const ctx = {
  agents: { list: () => [], get: () => null },
  sessionProjections: { stateOf: () => null },
  get: () => null,
}
const r = installLimitRescue({ ctx, globalFallbacks: () => [], watch: false, dryRun: true, retryGapMs: 1 })

const cases = [
  ['Free usage limit reached. Subscribe to OpenCode Go', true],
  ['openai_error', true],
  ['no adapter registered for provider "minimax1"', true],
  ['minimax: 模型未返回任何内容块', true],
  ['minimax: HTTP 401 — {"error":"invalid access token"}', true],
  ['400: unknown model \'minimax m3.1-flash\'', true],
  ['no eligible anonymous exit; retry after cooldown', true],
  ['ENOENT: no such file or directory, open \'x.py\'', false],
  ['invalid params: temperature must be 1', false],
  ['tool call failed: exit code 2', false],
]

console.log('== ① 判据认不认（该认 7 / 不该认 3）==')
for (const [msg, expect] of cases) {
  const sid = 'sentinel-task-17000000000' + Math.random().toString(36).slice(2, 8)
  await r.onError({ id: sid, session: {} }, new Error(msg))
  const got = r.report().items.some((x) => x.sessionId === sid)
  ok((expect ? '认' : '不认') + '：' + msg.slice(0, 42), got === expect)
}

console.log('\n== ② 没有发消息入口时：不抛、如实报 ==')
const cap = r.capability()
ok('能力实况：canSend=false、canSwitch=false', cap.canSend === false && cap.canSwitch === false, JSON.stringify(cap))
ok('能力实况：结论明说发不出去', String(cap.verdict).indexOf('发不了') >= 0, cap.verdict)
await r.onError({ id: 'sentinel-task-17000000000-no-sender', session: {} }, new Error('429 rate limit'))
const books = r.report().items.find((x) => x.sessionId === 'sentinel-task-17000000000-no-sender')
ok('发不出去要留痕（send-failed），不许静默', books && books.log.some((l) => l.kind === 'send-failed'), JSON.stringify(books && books.log))

console.log('\n== ③ 巡检轨：没人、没会话时也要正常返回 ==')
const sw = await r.sweep()
ok('空列表巡检 ok=true、动作数 0', sw.ok === true && sw.acted === 0, JSON.stringify(sw))
const rep = r.report()
ok('面板里有 watch 段（含规则与上次巡检时间）', !!rep.watch && !!rep.watch.rules && rep.watch.rules.firstMin === 10)
ok('面板规则：第一次 10 分钟 / 之后 30 分钟 / 只碰空闲',
  rep.watch.rules.firstMin === 10 && rep.watch.rules.nextMin === 30 && rep.watch.rules.onlyIdle === true)
ok('巡检默认不启用（自测传了 watch:false）', rep.watch.enabled === false)
// boss 15:24「B 也做」：定时任务会话也包进来（靠 taskGuard 防重复干活）
ok('定时任务会话已包进巡检（skipTaskSessions=false）', rep.watch.rules.skipTaskSessions === false)
ok('定时任务会话带守卫（taskGuard=true）', rep.watch.rules.taskGuard === true)

console.log('\n== ④ 源码级防漂移（boss 15:24「A 也做」）==')
// 判据只此一份：派发链必须**调**统一函数，不许再自己抄一份关键字表。
const idxSrc = readFileSync(new URL('../plugin/index.js', import.meta.url), 'utf8')
ok('派发链判据已统一到 isModelSideError',
  idxSrc.includes('import { isModelSideError }') && idxSrc.includes('return isModelSideError(msg)'))
ok('派发链失败报错里带上模型原文（否则换不了模型）',
  idxSrc.includes('（模型报错：'))
ok('会话接力也调同一份判据',
  readFileSync(new URL('../plugin/_429接力.js', import.meta.url), 'utf8').includes('const looksLikeRateLimit = isModelSideError'))

console.log('\n=== 全部通过：' + pass + ' 条 ===')
