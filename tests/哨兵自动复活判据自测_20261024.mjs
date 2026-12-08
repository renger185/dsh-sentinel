/**
 * 哨兵 · 「会话自动复活」判据自测（2026-10-24 14:50）
 *
 * 跑法：node tests\哨兵自动复活判据自测_20261024.mjs
 * 只用假数据，不碰会话、不发消息。
 */
import assert from 'node:assert'
import {
  classifyEnd, graceMinutes, judgeRescue, pickRescueModel,
  isModelSideError, judgeTaskGuard,
  END_OK, END_MANUAL, END_CHILD, END_CLOSED, END_UNKNOWN, END_RESCUABLE,
} from '../plugin/rescue_watch.js'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exitCode = 1
    throw new Error(name)
  }
  pass += 1
  console.log('✅ ' + name)
}

const MIN = 60 * 1000
const NOW = Date.parse('2026-10-24T15:00:00+08:00')

// ── ① 收尾分类 ──────────────────────────────────────────
console.log('\n== ① 收尾分类：该救 / 不该救 ==')
ok('正常跑完 → 不碰', classifyEnd('completed') === END_OK)
ok('报错 → 该救', classifyEnd('error') === END_RESCUABLE)
ok('消息被挡 → 该救', classifyEnd('blocked') === END_RESCUABLE)
ok('被打断 → 该救', classifyEnd('interrupted') === END_RESCUABLE)
ok('手动停（aborted/user）→ 不碰', classifyEnd('aborted', 'user') === END_MANUAL)
ok('子任务被父任务取消 → 不碰', classifyEnd('aborted', 'parent') === END_CHILD)
ok('哨兵自己释放句柄 → 不碰', classifyEnd('aborted', 'disposed') === END_CLOSED)
ok('认不出的 aborted → 不碰', classifyEnd('aborted', 'whatever') === END_UNKNOWN)
ok('只有开头没结尾（空）→ 不碰', classifyEnd('') === END_UNKNOWN)

// ── ② 等待时间：第一次 10 分钟、之后 30 分钟 ──────────────
console.log('\n== ② 等待时间（boss 14:27 选 C）==')
ok('第一次等 10 分钟', graceMinutes(0) === 10)
ok('第二次起等 30 分钟', graceMinutes(1) === 30)
ok('第三次也是 30 分钟', graceMinutes(3) === 30)

// ── ③ 巡检判据 ──────────────────────────────────────────
console.log('\n== ③ 巡检判据：只碰没人在用、又不是手动停的 ==')
const base = {
  id: 's1', status: 'idle', kind: 'error', inner: '',
  endAt: NOW - 11 * MIN, openTurn: false, activityAt: NOW - 11 * MIN,
  lastHumanAt: 0, attempts: 0, lastActionAt: 0,
}
const one = (patch) => judgeRescue([Object.assign({}, base, patch)], NOW, {})

ok('失败收尾、安静 11 分钟 → 该救（第 1 次）',
  one({}).length === 1 && one({})[0].minutes === 11 && one({})[0].attempt === 1,
  JSON.stringify(one({})))
ok('只过了 5 分钟 → 再等等', one({ endAt: NOW - 5 * MIN }).length === 0)
ok('正在跑（有人在用）→ 不碰', one({ status: 'running' }).length === 0)
ok('手动停 → 不碰', one({ kind: 'aborted', inner: 'user' }).length === 0)
ok('正常跑完 → 不碰', one({ kind: 'completed' }).length === 0)
ok('哨兵自己收尾 → 不碰', one({ kind: 'aborted', inner: 'disposed' }).length === 0)
ok('刚有人发话（3 分钟前）→ 不碰', one({ lastHumanAt: NOW - 3 * MIN }).length === 0)
ok('15 分钟前有人发过话 → 该救', one({ lastHumanAt: NOW - 15 * MIN }).length === 1)

// 第二次要等 30 分钟
ok('已经换过 1 次、只过了 20 分钟 → 不急',
  one({ attempts: 1, endAt: NOW - 20 * MIN }).length === 0)
ok('已经换过 1 次、过了 31 分钟 → 换下一个',
  one({ attempts: 1, endAt: NOW - 31 * MIN }).length === 1
  && one({ attempts: 1, endAt: NOW - 31 * MIN })[0].attempt === 2)
ok('换满 5 次 → 停手', one({ attempts: 5 }).length === 0)
ok('刚换完 10 分钟（冷却 30 分钟）→ 不动手',
  one({ attempts: 1, lastActionAt: NOW - 10 * MIN, endAt: NOW - 40 * MIN }).length === 0)

// 半路断掉（有 turn/start、没有 turn/end）
ok('半路断了、12 分钟没动静 → 该救，而且要插队接管',
  one({ openTurn: true, activityAt: NOW - 12 * MIN }).length === 1
  && one({ openTurn: true, activityAt: NOW - 12 * MIN })[0].steer === true)
ok('半路断了、才 3 分钟没动静 → 再等等',
  one({ openTurn: true, activityAt: NOW - 3 * MIN }).length === 0)

// 多个会话各判各的
const many = judgeRescue([
  Object.assign({}, base, { id: 'a' }),
  Object.assign({}, base, { id: 'b', status: 'running' }),
  Object.assign({}, base, { id: 'c', kind: 'completed' }),
], NOW, {})
ok('三个会话里只挑出该救的那一个', many.length === 1 && many[0].id === 'a')

// ── ④ 换哪个模型 ────────────────────────────────────────
console.log('\n== ④ 换模型：先体检、不撞死模型、不重复 ==')
const fbs = [
  { id: 'p1::m1', provider: 'p1', model: 'm1', label: 'P1 / m1' },
  { id: 'p2::m2', provider: 'p2', model: 'm2', label: 'P2 / m2' },
  { id: 'p3::m3', provider: 'p3', model: 'm3', label: 'P3 / m3' },
]
let r = pickRescueModel(fbs, { badIds: new Set(['p1/m1']) })
ok('体检说 p1 坏了 → 跳过它，换 p2', r.ref && r.ref.id === 'p2::m2', JSON.stringify(r))
r = pickRescueModel(fbs, { badIds: new Set(['p1/m1', 'p2/m2']) })
ok('前两个都坏 → 换 p3', r.ref && r.ref.id === 'p3::m3')
r = pickRescueModel(fbs, { badIds: new Set(['p1/m1', 'p2/m2', 'p3/m3']) })
ok('全坏 → 一个都不换，并说明原因', r.ref === null && r.why.indexOf('全') >= 0, r.why)
r = pickRescueModel(fbs, { currentId: 'p1/m1' })
ok('现在就是 p1 → 不重复换它', r.ref && r.ref.id === 'p2::m2')
r = pickRescueModel(fbs, { usedIds: new Set(['p1::m1']) })
ok('本轮已经用过 p1 → 换下一个', r.ref && r.ref.id === 'p2::m2')
r = pickRescueModel([], {})
ok('备用链是空的 → 不换，并说明', r.ref === null && r.why.length > 0)

// ── ⑤ 判据统一（boss 15:24「A 也做」）：派发链和会话接力共用一个判断 ──
console.log('\n== ⑤ 判据统一：模型侧错误只此一份 ==')
for (const msg of [
  '429 Too Many Requests',
  'invalid access token',
  "400 unknown model 'minimax m3.1-flash'",
  'no eligible anonymous exit',
  'Free usage limit reached',
  'openai_error',
  'no adapter registered for provider "minimax1"',
  '模型未返回任何内容块',
]) {
  ok('该认：' + msg.slice(0, 34), isModelSideError(msg) === true)
}
for (const msg of [
  'ENOENT: no such file or directory',
  'invalid params: temperature must be 1',
  'tool call failed: exit code 2',
  '',
]) {
  ok('不该认：' + (msg || '(空)'), isModelSideError(msg) === false)
}

// ── ⑥ 定时任务会话的守卫（boss 15:24「B 也做」）──────────
console.log('\n== ⑥ 定时任务会话：该救的救、重复干活的不救 ==')
ok('任务正在跑 → 不碰', judgeTaskGuard({ running: true }, NOW).allow === false)
ok('这条会话在流水里已成功 → 不碰',
  judgeTaskGuard({ running: false, matchedOk: true, newestRunAt: NOW }, NOW - 30 * MIN).allow === false)
ok('这条任务之后又跑过一次 → 不碰（旧会话）',
  judgeTaskGuard({ newestRunAt: NOW }, NOW - 30 * MIN).allow === false)
ok('没有更新的成功、也没在跑 → 该救',
  judgeTaskGuard({ running: false, matchedOk: false, newestRunAt: 0 }, NOW - 30 * MIN).allow === true)
ok('流水里没有这条会话（信息不足）→ 按该救处理',
  judgeTaskGuard({}, NOW - 30 * MIN).allow === true)
ok('刚跑完 1 分钟内不算「之后又跑过」',
  judgeTaskGuard({ newestRunAt: NOW - 30 * MIN + 40 * 1000 }, NOW - 30 * MIN).allow === true)

console.log('\n=== 全部通过：' + pass + ' 条 ===')
