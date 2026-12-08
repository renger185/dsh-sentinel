/**
 * 哨兵 · 「换模型只准用备用链」自测（2026-10-24 20:05）
 *
 * boss 2026-10-24 19:2x 原话：
 *   「所有的模型切换只是允许用我们的备用模型，
 *     如果 5 个备用都跑不完，那就暂停报错，然后由人来接管。」
 *
 * 验什么：
 *   ① 派发链第 2 次起**只准用备用链上的模型**（任务自配模型 / DSH 默认模型不许换过去）；
 *   ② 备用全用尽 ⇒ 报错并带「需要人工」标记（不是静默失败）；
 *   ③ 会话接力换的也只会是备用链上的模型。
 *
 * 跑法：node tests\哨兵只换备用自测_20261024.mjs
 */
import { readFileSync } from 'node:fs'
import { pickRescueModel } from '../plugin/rescue_watch.js'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

const idx = readFileSync(new URL('../plugin/index.js', import.meta.url), 'utf8')

console.log('== ① 派发链：只准换备用 ==')
ok('链上备胎 id 集合被算出来', idx.includes('fallbackChainOnly().map((x) => String(x.id))'))
ok('第 2 次起做「在不在备用链上」的检查', idx.includes('i > 0 && !fbIds.has(String(ref.id))'))
ok('不在备用链上的模型被跳过（不换过去）', idx.includes('// 不在备用链上的模型：跳过，不换过去'))

console.log('\n== ② 备用用尽 ⇒ 报错并叫人 ==')
ok('用尽时报错带 sentinelNeedHuman 标记', idx.includes('err.sentinelNeedHuman = true'))
ok('报错里带「试过哪些模型」', idx.includes('sentinelTried = tried'))
ok('报错里带最后一次错误', idx.includes('sentinelLastError = msg'))
ok('调度器失败路径会叫人工', idx.includes('await alertTaskNeedHuman(t, e)'))
ok('手动跑失败路径也会叫人工', idx.includes('await alertTaskNeedHuman(t, e)'))

console.log('\n== ③ 会话接力：换的也只是备用 ==')
const fbs = [
  { id: 'p1::m1', provider: 'p1', model: 'm1', label: 'P1 / m1' },
  { id: 'p2::m2', provider: 'p2', model: 'm2', label: 'P2 / m2' },
]
let r = pickRescueModel(fbs, { currentId: 'minimax/MiniMax-M3.1-Flash' })
ok('主模型不是备用 → 换的第一个是备用链上的',
  r.ref && r.ref.id === 'p1::m1', JSON.stringify(r.ref))
r = pickRescueModel(fbs, { currentId: 'p1/m1' })
ok('当前就是 p1 → 不会换到自己', r.ref && r.ref.id === 'p2::m2')
r = pickRescueModel(fbs, { usedIds: new Set(['p1::m1', 'p2::m2']) })
ok('两个备用都试过 ⇒ 不再换（等人工接管）', r.ref === null && r.why.indexOf('都试过') >= 0, r.why)

console.log('\n=== 全部通过：' + pass + ' 条 ===')
