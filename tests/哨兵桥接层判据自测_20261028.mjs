/**
 * 哨兵 · 桥接层判据契约锁自测（2026-10-28 21:5x）
 *
 * 【为什么需要这个自测】
 *   10-28 21:4x 查出来的病根：**桥接层一直是生效的（8/8 agent 挂着哨兵版 schedule_create），
 *   但两个探针都报「没接管 / 会拦」** —— 纯判据问题（假阴性），害我差点去改注册逻辑。
 *   ⇒ 这类"判据骗人"的坑，光靠改代码不够 ⇒ 必须把判据钉死：
 *     ① 源码里必须有「实时查 agent 视图」的判据；
 *     ② agent/created 回调里必须**重算标志 + 回写状态文件**；
 *     ③ route-guard 探针必须**带 agent scope**（否则永远假报"会拦"）；
 *     ④ 状态文件写盘必须抽成函数（钩子里能调）。
 *   以后谁把判据改回旧写法 ⇒ 这个自测当场 FAIL（不用等boss重启才发现）。
 *
 * 【为什么用源码断言而不是端到端】
 *   端到端要重启 DSH 才能验（插件代码只在重启后生效）⇒ 改坏当下查不出来。
 *   ⇒ 这里用**源码级契约锁**（10-27 治"同一个病修一处"的同一个手法）：
 *     改坏当下跑这个自测就红。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵桥接层判据自测_20261028.mjs"
 */
import { readFileSync } from 'node:fs'

const PLUGIN = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js'
const GUARD = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/sentinel_route_guard.js'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '　' + extra : '')) }
}

const src = readFileSync(PLUGIN, 'utf8')
const guard = readFileSync(GUARD, 'utf8')

console.log('=== 哨兵 · 桥接层判据契约锁自测（2026-10-28）===')
console.log('')

// ① 状态写盘抽成了函数（钩子里能调）
ok('① 状态写盘抽成了 writeBridgeState() 函数', /const writeBridgeState = \(\) => \{/.test(src))
ok('① 启动时也调 writeBridgeState()', /writeBridgeState\(\)/.test(src))

// ② agent/created 回调里必须重算标志并回写
const createdIdx = src.indexOf("ctx.on('agent/created'")
ok('② 找得到 agent/created 钩子', createdIdx > 0)
const createdBlock = createdIdx > 0 ? src.slice(createdIdx, createdIdx + 900) : ''
ok('② 钩子里重算 bridgeRegistered', /bridgeRegistered = agentCount > 0/.test(createdBlock))
ok('② 钩子里回写状态文件 writeBridgeState()', /writeBridgeState\(\)/.test(createdBlock))

// ③ bridge-status 必须有实时判据（agent 视图）
const bsIdx = src.indexOf("path: '/api/sentinel/bridge-status'")
ok('③ 找得到 bridge-status 接口', bsIdx > 0)
const bsBlock = bsIdx > 0 ? src.slice(bsIdx, bsIdx + 4200) : ''
ok('③ 输出里有 agentChecked / agentWithSentinel', /agentChecked/.test(bsBlock) && /agentWithSentinel/.test(bsBlock))
ok('③ 有 bridgeEffective（实时判据结论）', /bridgeEffective/.test(bsBlock))
ok('③ agent 视图查询用 a 本身当 scope', /at\.get\('schedule_create',\s*a\)/.test(bsBlock))
ok('③ 查不到 agent 时明说「查不到 ≠ 没接管」', /查不到 ≠ 没接管|查不到（\*\*查不到/.test(bsBlock))

// ④ route-guard 探针必须带 agent scope
const rgIdx = src.indexOf("path: '/api/sentinel/route-guard-status'")
ok('④ 找得到 route-guard-status 接口', rgIdx > 0)
const rgBlock = rgIdx > 0 ? src.slice(rgIdx, rgIdx + 4200) : ''
ok('④ 探针用 makeGuard({ toolsSvc }) 带 tools 服务', /makeGuard\(\{\s*toolsSvc\s*\}\)/.test(rgBlock))
ok('④ 探针用 agent scope 复测（blockedInExecutionScope）', /blockedInExecutionScope/.test(rgBlock))
ok('④ 找出真实 agent 当 scope', /scopeAgent/.test(rgBlock))

// ⑤ guard 模块本身：agent scope 判据不能被改坏
ok('⑤ guard 用 exec.agent 当 scope 查定义', /const scope = \(exec && exec\.agent\) \? exec\.agent : undefined/.test(guard))
ok('⑤ 识别标志是「哨兵系统」', /BRIDGE_MARK = '哨兵系统'/.test(guard))
ok('⑤ 查不到就按「不是我们的」处理（宁可多拦）', /查不到就\*\*按「不是我们的」处理\*\*/.test(guard))

// ⑥ 版本号必须是**源码里当前那一版**（一眼看出跑的是哪一版）
// ⚠️ 2026-11-06 13:0x 改判据：**原来写死 '20261028-2155'**，
//   源码版本一更新（2026-11-06 改成 20261106-1250）断言就红 ⇒
//   红了也不是功能坏了，是**契约锁过期** ⇒ 反而养成「看到红就以为出事」的坏习惯。
//   ⇒ 改成：源码里的 SENTINEL_VERSION 必须存在，且是**当天/近期格式**（YYYYMMDD-HHMM）。
//   真实判据仍是「跑的是哪一版」，但不会因为版本号前进而误报。
{
  const m = src.match(/SENTINEL_VERSION\s*=\s*'(\d{8}-\d{4})'/)
  ok('⑥ 版本号存在且是 YYYYMMDD-HHMM 格式（能一眼看出跑的是哪一版）', !!m,
    '没读到 SENTINEL_VERSION 或格式不对')
  if (m) {
    console.log(`     （当前源码版本：${m[1]}）`)
  }
}

console.log('')
console.log(`通过 ${pass} 条，失败 ${fail} 条`)
if (fail === 0) {
  console.log('✅ 判据契约锁全过 ⇒ 桥接层的「假阴性」修法不会被悄悄改回去')
  process.exit(0)
} else {
  console.log('⛔ 契约锁有红 ⇒ 判据可能被改回旧写法（要查）')
  process.exit(1)
}
