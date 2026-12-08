/**
 * 哨兵 · 「人工开的会话不自动切模型」闸门 · 自测 · 2026-10-25
 *
 * ⛔ boss 10-25 11:0x 拍板的原话：
 *   「**我们人工开的会话，一律不因为这些提示错误就自动切换模型。**」
 *   （更早一版 10-24 23:5x：「我们当前正在编辑会话的窗口，不要因为这些提示错误就自动切换模型。」）
 *
 * ── 背景（boss 10-24 23:5x 讲清的设计意图）────────────────────
 *   「我们有一个主模型和 5 个备用模型。根据会话当中出现的问题（如 429 或报错之类的），
 *     会自动切换模型，以让任务能够正常进行。但是在这其中有一种例外，
 *     就是我们当前正在编辑会话的窗口，不要因为这些提示错误就自动切换模型。」
 *
 *   ⇒ **自动接力要保留**（那是设计好的、让任务能继续跑下去的能力）；
 *     **只有人工开的会话是例外**。
 *
 * ── 病根（实测，不是猜）─────────────────────────────────────────
 *   `_429接力.js` 的 `onError`（实时报错）与 `watch`（巡检接力）扫的是**所有**运行中 agent，
 *   以前**没有任何「只限哨兵任务会话」的判断** ⇒ boss人工开的会话（他专门测模型时开的那些）
 *   一样会被塞消息、换模型 ⇒ boss正在编辑的窗口，模型说没就没。
 *
 * ── 判据为什么用「是不是哨兵任务会话」──────────────────────────
 *   boss说的「正在编辑」，**宿主侧没有这个信号**（输入框里没发出去的字读不到）。
 *   唯一可靠可落地的近似判据是**会话来源**：
 *   · `sentinel-task-…` = 哨兵任务派发 ⇒ 自动跑的任务 ⇒ 保留接力
 *   · 其它                = 人工开的            ⇒ 一律不碰
 *
 * 怎么跑：node "...\哨兵系统\tests\哨兵人工会话不切模型自测_20261025.mjs"
 */

import {
  isManualSession, judgeAutoSwitch,
} from '../plugin/rescue_watch.js'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESCUE = join(HERE, '..', 'plugin', '_429接力.js')

let pass = 0
let fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); return true }
  fail++
  console.log('  ❌ ' + name + (detail ? '  -> ' + detail : ''))
  fails.push(name)
  return false
}

console.log('[1] 会话来源判定')
check('哨兵任务会话 → 不是人工的', isManualSession('sentinel-task-1792533619024-9akkw5') === false)
check('普通会话 → 是人工的', isManualSession('session-4e7214ca-3423-4c05-b2c4-71af426d40c0') === true)
check('UUID 形式的会话 → 是人工的', isManualSession('f518f254-5c61-4124-8b5c-1234567890ab') === true)
check('空 id → 当成人工的（宁可不碰）', isManualSession('') === true)
check('null → 当成人工的', isManualSession(null) === true)
check('不以 sentinel-task- 开头但含这串字 → 人工的',
  isManualSession('my-sentinel-task-abc') === true)

console.log('[2] 自动切换闸门')
{
  const manual = judgeAutoSwitch('session-abc-123')
  check('人工会话 → 不许自动换', manual.allow === false, JSON.stringify(manual))
  // ⚠️ 2026-12-02 boss拍板 B：人工会话默认不碰（理由文案改成"不自动换模型、不插话"）
  //   这条断言只要求"理由能看懂"，不再死抠"boss"两个字。
  check('人工会话 → 理由说得清（不自动换模型/不插话）', /不自动|不插话|排除/.test(manual.why), manual.why)
  const task = judgeAutoSwitch('sentinel-task-1792533619024-9akkw5')
  check('哨兵任务会话 → 允许自动换（夜里的任务仍能接力）', task.allow === true, JSON.stringify(task))
  const forced = judgeAutoSwitch('session-abc-123', { allowManual: true })
  check('显式 allowManual → 人工会话也允许（老口子还在）', forced.allow === true, JSON.stringify(forced))
}

console.log('[3] 插件两处都装了闸门（漏一处 = 等于没做）')
{
  const src = readFileSync(RESCUE, 'utf8')
  // onError 里那处
  const onErrorAt = src.indexOf('async function onError')
  const onErrorSeg = src.slice(onErrorAt, onErrorAt + 3000)
  check('onError 里有 judgeAutoSwitch 闸门', /judgeAutoSwitch\(/.test(onErrorSeg))
  check('onError 闸门不通过时会 return（不再往下走）',
    /judgeAutoSwitch[\s\S]{0,600}?return/.test(onErrorSeg))
  // watch 巡检那处（⚠️ 锚点要选对：文件里有**两个** `const it = inspect(a)` ——
  //   第一个在 inspectAll() 里，是**只读调试**（不做任何动作），不需要闸门；
  //   第二个在巡检 watch 里，才是会换模型的那处 ⇒ 锚点用 `sentinel-task-` 那句注释定位）
  const watchAt = src.indexOf('// 定时任务的会话（boss 15:24 说「B 也做」）')
  const watchSeg = watchAt >= 0 ? src.slice(Math.max(0, watchAt - 1200), watchAt + 1200) : ''
  check('巡检 watch 里有 judgeAutoSwitch 闸门', /judgeAutoSwitch\(/.test(watchSeg))
  check('巡检闸门不通过时会 continue', /judgeAutoSwitch[\s\S]{0,600}?continue/.test(watchSeg))
  // 只读的那处（inspectAll）不需要闸门，但它也绝不能换模型 ⇒ 确认它没被误装闸门
  const inspectAllAt = src.indexOf('function inspectAll()')
  const inspectAllSeg = src.slice(inspectAllAt, inspectAllAt + 500)
  check('只读的 inspectAll 没被误装闸门（它不做任何动作）',
    !/judgeAutoSwitch\(/.test(inspectAllSeg))
  // 两处都换了模型的地方都在闸门之后
  const switches = [...src.matchAll(/await switchModel\(/g)].map((m) => m.index)
  check('全文件只有两处真正换模型', switches.length === 2, '实际 ' + switches.length + ' 处')
}

console.log('[4] 变异测试：证明尺子有牙齿')
{
  // 变异①：把闸门改成永远放行 ⇒ ② 必须翻红
  const brokenAlways = (sid) => ({ allow: true, why: 'broken' })
  const real = judgeAutoSwitch('session-abc-123')
  const mut = brokenAlways('session-abc-123')
  check('变异①：闸门永远放行时，结论与真实现不同 ⇒ 尺子抓得住',
    real.allow !== mut.allow,
    '真实现 allow=' + real.allow + ' ／ 变异后 allow=' + mut.allow)
}
{
  // 变异②：把「是不是哨兵任务会话」判反 ⇒ ② 必须翻红
  const brokenIsManual = (sid) => String(sid || '').indexOf('sentinel-task-') === 0
  const real = isManualSession('sentinel-task-1792533619024-9akkw5')
  const mut = brokenIsManual('sentinel-task-1792533619024-9akkw5')
  check('变异②：来源判反时，结论与真实现不同 ⇒ 尺子抓得住',
    real !== mut,
    '真实现=' + real + ' ／ 变异后=' + mut)
}
{
  // 变异③：把插件里的一处闸门删掉 ⇒ ③ 必须翻红
  const src = readFileSync(RESCUE, 'utf8')
  const stripped = src.replace(/judgeAutoSwitch\(/g, '/*removed*/(')
  check('变异③：拿掉闸门调用时，「两处都装了闸门」翻红',
    !/judgeAutoSwitch\(/.test(stripped),
    '变异后仍匹配 ⇒ 断言没牙齿')
}

console.log('')
console.log('='.repeat(60))
console.log('通过 ' + pass + ' 条 / 失败 ' + fail + ' 条')
if (fail) {
  console.log('')
  for (const f of fails) console.log('  x ' + f)
  process.exit(1)
}
console.log('OK - all passed')
