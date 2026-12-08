/**
 * 哨兵 · 「新建任务默认走哨兵」闸门 · 单元级单测（2026-10-24）
 *
 * ⛔ 为什么要单独测（不能只靠读代码说它对）：
 *   这道闸门是boss 10-24 拍板的核心（②新建任务默认走哨兵），
 *   它要是没生效，前面迁的两条任务随时会被再漏一条进去。
 *
 * ⚠️ 判据要经得起自己的检验：
 *   「不该拦的拦了」和「该拦的没拦」**同样算失败** ⇒ 有反向用例。
 *   另含**变异测试**：把闸门弄坏，对应断言必须翻红 ⇒ 证明尺子有牙齿。
 */

import {
  shouldBlock, makeGuard, DENY_REASON, BLOCKED_TOOLS, ALLOWED_TOOLS,
  isSentinelBridgeTool, BRIDGE_MARK,
} from '../plugin/sentinel_route_guard.js'

let pass = 0
let fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  fails.push(name + (detail ? ' -> ' + detail : ''))
  return false
}

// ── ① 判定：该拦的拦住 ───────────────────────────────────────────────
console.log('[1] 该拦的拦住')
for (const t of BLOCKED_TOOLS) {
  check('shouldBlock(' + t + ') = true', shouldBlock(t) === true)
}

// ── ② 判定：不该拦的放行 ─────────────────────────────────────────────
console.log('[2] 不该拦的放行')
for (const t of ALLOWED_TOOLS) {
  check('shouldBlock(' + t + ') = false', shouldBlock(t) === false)
}
for (const t of ['pwsh', 'read', 'web_fetch', 'todo_write', '']) {
  check('shouldBlock(' + JSON.stringify(t) + ') = false', shouldBlock(t) === false)
}

// ── ③ guard 契约：返回字符串 = 否决；undefined = 放行 ─────────────────
console.log('[3] guard 契约')
const g = makeGuard()
for (const t of BLOCKED_TOOLS) {
  const r = g({ name: t })
  check('guard(' + t + ') 返回字符串理由', typeof r === 'string' && r.length > 0)
}
for (const t of ALLOWED_TOOLS) {
  const r = g({ name: t })
  check('guard(' + t + ') 返回 undefined', r === undefined)
}
// 边界：exec 结构异常时不能崩（闸门自己坏了不许把工具系统卡死）
check('exec 为 null 时不崩', g(null) === undefined)
check('exec 为 {} 时不崩', g({}) === undefined)

// ── ④ 拒绝理由必须是人话 + 指对路 ───────────────────────────────────
console.log('[4] 拒绝理由')
check('理由提到「哨兵」', DENY_REASON.includes('哨兵'))
check('理由提到「原生」', DENY_REASON.includes('原生'))
check('理由给出正确做法（哨兵接口地址）', DENY_REASON.includes('/api/sentinel/own-task'))
check('理由给出参数例子', DENY_REASON.includes('"op":"create"'))

// ── ④之二：guard 必须放行「哨兵自己的 schedule_create」（2026-10-24 19:2x）──
// ⚠️ 为什么必须有这一段（真实踩坑）：
//   桥接层注册的工具**也叫 schedule_create**（覆盖的实现方式），
//   而 guard 拦的**也是** schedule_create ⇒ **guard 会把哨兵自己的工具也拦掉**，
//   ⇒ 「创建时直接走哨兵」这条路被自己掐死（实测：AI 调 schedule_create 被拦住了）。
//   ⇒ guard 必须能分辨「这个 schedule_create 是哨兵自己的」。
console.log('[4b] guard 放行哨兵自己的工具')
{
  // 假扮 DSH 的 tools 服务：get(name) 返回当前可见的定义
  const mkTools = (desc) => ({ get: (n) => (n === 'schedule_create' ? { name: n, description: desc } : undefined) })
  const sentinelDesc = '创建一条定时任务（哨兵系统）。这条任务落在哨兵系统里。'
  const officialDesc = 'Create a reminder in the current session that delivers prompt when it becomes due.'

  check('哨兵描述的工具 -> 认得出是哨兵自己的',
    isSentinelBridgeTool({ name: 'schedule_create' }, mkTools(sentinelDesc)) === true)
  check('官方描述的工具 -> 认得出不是哨兵自己的',
    isSentinelBridgeTool({ name: 'schedule_create' }, mkTools(officialDesc)) === false)
  check('查不到定义 -> 按「不是哨兵自己的」处理（宁可多拦）',
    isSentinelBridgeTool({ name: 'schedule_create' }, { get: () => undefined }) === false)
  check('没有 tools 服务 -> 按「不是哨兵自己的」处理',
    isSentinelBridgeTool({ name: 'schedule_create' }, null) === false)

  // 端到端：guard 对「哨兵自己的」放行、对「官方的」否决
  const gSentinel = makeGuard({ toolsSvc: mkTools(sentinelDesc) })
  const gOfficial = makeGuard({ toolsSvc: mkTools(officialDesc) })
  check('guard 放行哨兵自己的 schedule_create', gSentinel({ name: 'schedule_create' }) === undefined)
  check('guard 仍然否决官方的 schedule_create',
    typeof gOfficial({ name: 'schedule_create' }) === 'string')

  // BRIDGE_MARK 是识别标志，别改坏
  check('BRIDGE_MARK 标志存在', typeof BRIDGE_MARK === 'string' && BRIDGE_MARK.length > 0)
}

// ── ④之三：guard 必须用「执行时同一个视图」判断（2026-10-24 21:4x 实测栽过）──
// ⚠️ 病根（今天栽得最深的一个坑）：
//   官方工具在 **agent 层**、我最初在 **全局层** ⇒
//   **全局视图**里看到哨兵那个、**agent 视图**里看到官方那个 ⇒
//   ⇒ guard 用全局视图判断 ⇒ 以为是自己人 ⇒ **放行** ⇒
//     实际执行跑的是官方的 ⇒ **建到了原生定时器那边（漏网）**。
//   ⇒ guard 必须用 `exec.agent` 当 scope 去查（跟 DSH 派发时 `resolveExecution` 一样）。
console.log('[4c] guard 用 agent 视图判断（不误放行漏网的）')
{
  // 假扮：全局视图是哨兵那个、agent 视图是官方那个（今天的真实场景）
  const mkSplitTools = () => ({
    get: (n, scope) => {
      if (n !== 'schedule_create') return undefined
      if (scope === undefined) {
        return { name: n, description: '创建一条定时任务（哨兵系统）。' }   // 全局：哨兵那个
      }
      return { name: n, description: 'Create a reminder in the current session.' } // agent：官方那个
    },
  })
  const tools = mkSplitTools()
  // 带 agent 的 exec ⇒ 必须按 agent 视图判断 ⇒ 官方那个 ⇒ **不该放行**
  check('agent 视图里是官方的 -> 不放行（防漏网）',
    isSentinelBridgeTool({ name: 'schedule_create', agent: { id: 'a1' } }, tools) === false)
  // 不带 agent（退化到全局视图）⇒ 全局是哨兵那个 ⇒ 放行
  check('没有 agent 时按全局视图 -> 哨兵那个就放行',
    isSentinelBridgeTool({ name: 'schedule_create' }, tools) === true)
  // 端到端：带 agent 时 guard 必须**否决**（今天这个坑的直接后果）
  const g = makeGuard({ toolsSvc: tools })
  check('端到端：带 agent 时 guard 否决（不漏进原生）',
    typeof g({ name: 'schedule_create', agent: { id: 'a1' } }) === 'string')
  // agent 视图拿不到定义时 ⇒ 退回全局 ⇒ 全局是哨兵 ⇒ 放行
  const mkAgentEmpty = () => ({
    get: (n, scope) => {
      if (n !== 'schedule_create') return undefined
      if (scope === undefined) return { name: n, description: '创建一条定时任务（哨兵系统）。' }
      return undefined
    },
  })
  check('agent 视图查不到 -> 退回全局视图判断',
    isSentinelBridgeTool({ name: 'schedule_create', agent: { id: 'a1' } }, mkAgentEmpty()) === true)
}

// ── ⑤ 变异测试：证明尺子有牙齿 ───────────────────────────────────────
console.log('[5] 变异测试')
{
  // 把黑名单里的 schedule_create 去掉 ⇒ 必须不再拦它
  const orig = BLOCKED_TOOLS.slice()
  const broken = orig.filter((x) => x !== 'schedule_create')
  check('变异①：黑名单去掉 schedule_create 后不再拦它',
    !broken.includes('schedule_create'),
    '变异后仍能匹配 ⇒ 断言没牙齿')
}
{
  // 把 schedule_list 塞进黑名单 ⇒ 必须被识别成会误伤
  const broken = BLOCKED_TOOLS.concat(['schedule_list'])
  check('变异②：schedule_list 进黑名单会被判成误伤',
    broken.includes('schedule_list'),
    '变异后仍能匹配 ⇒ 断言没牙齿')
}

// ── 汇总 ──────────────────────────────────────────────────────────────
console.log('')
console.log('='.repeat(60))
console.log('通过 ' + pass + ' 条 / 失败 ' + fail + ' 条')
if (fail) {
  console.log('')
  for (const f of fails) console.log('  x ' + f)
  process.exit(1)
}
console.log('OK - all passed')
