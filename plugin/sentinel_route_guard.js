/**
 * 哨兵系统 · 「新建任务默认走哨兵」闸门 · 2026-10-24
 *
 * ⛔ 这道闸门防什么（boss 10-24 拍板第 ② 条：「新建任务默认走哨兵模式」）：
 *   AI 不许再用 DSH 原生定时器（schedule_create / schedule_update）建任务，
 *   一律走哨兵系统的任务表。
 *
 * ── 为什么必须有（真实事故，不是设想）──────────────────────────────
 *   10-24 实测：DSH 原生 schedule.json 里躺着一条**活跃的**定时任务
 *   （每周五 20:00「上海公开活动」），而哨兵 32 条任务里**没有它**、
 *   哨兵基线里**也没有它** ⇒ 它在跑，但巡检**看不见它**。
 *   根因：**原生那条路是通的**（AI 的 schedule_create 工具直接走它），
 *   而哨兵侧**一个拦截点都没有**。
 *
 * ── 为什么用 guard（而不是 restrict / waterfall）─────────────────────
 *   DSH 官方插件开发文档（cordis-plugin-development/references/practices.md）
 *   写明三档强度：**restrict 只能减工具 / guard 只能否决 / waterfall 能改写**，
 *   「越强的机制，越要保住别人贡献的东西」。
 *   ⇒ 本闸门用 **guard**：它是**单调否决**（不管谁先注册都拦得住），
 *     且只否决、不改写、不动别的工具 ⇒ 副作用最小。
 *
 * ── 为什么必须放模块层（不是塞在 index.js 里）─────────────────────
 *   ① **可单测**：判据要能脱离 DSH 单独跑（规矩：先探针后写码、先有尺子再动生产码）。
 *   ② **可读**：拦截口径集中一处，不散落在几千行里。
 *
 * ── 拦截口径（boss拍板的直接翻译）─────────────────────────────────
 *   · **拦**：schedule_create（新建）、schedule_update（改）
 *   · **放行**：schedule_list（只读查询）、schedule_delete（清残留）
 *     —— 删原生残留是**迁移动作的一部分**，拦它会挡住我们自己干活。
 *   · **兜底**：其它 schedule_* 工具**一律放行**，别误伤。
 *
 * ⚠️ 拒绝时必须给**人话理由 + 正确做法**，不能只说「不许」。
 *    AI 拿到理由才知道该改走哪条路，而不是卡在那儿反复重试。
 */

/** 被拦的工具（建/改任务） */
export const BLOCKED_TOOLS = ['schedule_create', 'schedule_update']

/** 明确放行的工具（只读查询 / 清理残留） */
export const ALLOWED_TOOLS = ['schedule_list', 'schedule_delete']

/** 拒绝理由（AI 拿到就知道该改走哪条路） */
export const DENY_REASON = [
  '这个工具建的是 DSH 原生定时器，哨兵系统看不见它（不在哨兵任务表、不在基线、巡检查不到）。',
  '按boss 10-24 定的规矩：新建任务默认走哨兵模式。',
  '正确做法：改走哨兵系统的建任务接口 —— ',
  'POST http://127.0.0.1:<端口>/api/sentinel/own-task',
  'body: {"op":"create","title":"任务名","prompt":"提示词","at":"HH:mm","runKind":"daily","mode":"daily"}',
  '（mode 可选 daily/trade/holiday/weekly/monthly/lunar/once/ondate/everyndays；'
    + 'weekly 要带 weekdays=[1..7]、monthly 带 monthDays=[1,15] 可多天、'
    + 'everyndays 带 everyDays=N + anchorDate=YYYY-MM-DD）。',
  '建完哨兵任务后，若确实还需要保留原生那条，用 /api/sentinel/dsh-schedule 删原生残留。',
].join('')

/**
 * 判定：这个工具调用该不该被拦。
 *
 * @param {string} toolName 工具名（DSH 的 exec.name）
 * @returns {boolean} true = 该拦
 */
export function shouldBlock(toolName) {
  const n = String(toolName || '')
  if (!n) return false
  // 明确放行的先判（防止白名单里将来加了名字却被黑名单逻辑误伤）
  if (ALLOWED_TOOLS.includes(n)) return false
  return BLOCKED_TOOLS.includes(n)
}

/**
 * 哨兵桥接层注册的工具的**识别标志**（在描述里）。
 *
 * ⚠️ 为什么需要它（2026-10-24 19:2x 实测踩到）：
 *   桥接层注册的工具**也叫 `schedule_create`**（这就是"覆盖"的实现方式），
 *   而 guard 拦的**也是** `schedule_create` ⇒ **guard 会把哨兵自己的工具也拦掉**！
 *   ⇒ 必须让 guard 认得出「这个 schedule_create 是哨兵自己的，不是官方那个」。
 *
 * ⚠️ 为什么用**描述**当识别标志（不是"注册来源"）：
 *   DSH 的 guard 回调拿到的 exec 里**没有工具定义本身**（只有 name/signal/schema 等），
 *   拿不到"谁注册的"。
 *   ⇒ 唯一能可靠区分的：**去查这个工具名当前可见的定义，看它的描述**。
 *   而 DSH 的工具注册表**后注册的覆盖先注册的** ⇒ 覆盖成功后，
 *   `tools.get('schedule_create')` 拿到的**就是哨兵那个**（描述里含这个标志）。
 */
export const BRIDGE_MARK = '哨兵系统'

/**
 * 判断这个工具调用是不是「哨兵桥接层自己的那个」。
 *
 * ⚠️⚠️ 2026-10-24 21:4x **实测定论：必须用「执行时同一个 scope」去查**。
 *   病根（这次踩得最深的一个坑）：
 *     · 官方工具注册在 **agent 层**（每个 agent 一份）；
 *     · 我注册在 **全局层**；
 *     · DSH 的查找规则（`dsh-tools` 的 `view(scope)`）：
 *       「agent 自己那层**最后覆盖**」⇒ 全局层的同名注册**被 agent 层压住**；
 *     · ⇒ **全局视图里看到的是哨兵那个，agent 视图里看到的是官方那个**。
 *   ⇒ 如果 guard 用**全局视图**判断，它会以为「这是哨兵自己的」⇒ **放行**
 *     ⇒ 结果真的执行了官方的 ⇒ **建到了原生定时器那边**（漏网）。
 *   ⇒ **正解**：guard 用 `exec.agent` 当 scope 去查（跟 DSH 派发时 `resolveExecution` 一样），
 *     查到的才是**真正会执行的那个定义**。
 *
 * @param {Object} exec DSH 的 guard 回调入参
 * @param {Object} [toolsSvc] tools 服务（用来查当前可见的定义）
 * @returns {boolean} true = 是哨兵自己的 ⇒ guard 应当**放行**
 */
export function isSentinelBridgeTool(exec, toolsSvc) {
  try {
    const name = exec && exec.name ? exec.name : ''
    if (!name) return false
    if (BLOCKED_TOOLS.indexOf(name) < 0) return false
    if (!toolsSvc || typeof toolsSvc.get !== 'function') return false
    // ⚠️ 关键：**用 agent 当 scope**（跟派发时一样）⇒ 查到的是真正会执行的那个。
    //   拿不到 agent 就退回全局视图；但那时宁可**多拦**（下面查不到一律按「不是我们的」）。
    const scope = (exec && exec.agent) ? exec.agent : undefined
    let def = null
    try { def = toolsSvc.get(name, scope) } catch { def = null }
    if (!def && scope !== undefined) {
      // agent 视图拿不到 ⇒ 再问全局；还是拿不到 ⇒ 按「不是哨兵自己的」处理
      try { def = toolsSvc.get(name, undefined) } catch { def = null }
    }
    if (!def) return false
    const desc = String(def.description || '')
    return desc.indexOf(BRIDGE_MARK) >= 0
  } catch {
    // ⚠️ 查不到就**按「不是我们的」处理** ⇒ 照常拦（宁可多拦，别放过漏网的）
    return false
  }
}

/**
 * 生成 DSH 的 guard 回调。
 *
 * DSH 的 guard 契约（dsh-tools/lib/index.js）：
 *   · 同步函数
 *   · **返回字符串 = 否决**（理由会原样报给调用方）
 *   · 返回 undefined = 放行
 *   · 多个 guard 里**第一个返回字符串的赢**，且与注册顺序无关（单调）。
 *
 * @param {Object} [opts]
 * @param {Function} [opts.onBlock] 被拦时的回调（记一笔用），不抛错
 * @param {Object} [opts.toolsSvc] tools 服务（用来分辨「哨兵自己的工具」）
 * @returns {Function} guard 回调
 */
export function makeGuard(opts) {
  const onBlock = opts && typeof opts.onBlock === 'function' ? opts.onBlock : null
  const toolsSvc = opts && opts.toolsSvc ? opts.toolsSvc : null
  return function sentinelRouteGuard(exec) {
    try {
      const name = exec && exec.name ? exec.name : ''
      if (!shouldBlock(name)) return undefined
      // ⚠️ 2026-10-24 19:2x：**哨兵自己的工具要放行**——
      //   桥接层覆盖成功后，工具名还是 schedule_create；
      //   不放行的话 guard 会把「创建时直接走哨兵」这条路自己掐死。
      if (isSentinelBridgeTool(exec, toolsSvc)) return undefined
      // 留一笔痕（记痕失败绝不影响拦截本身）
      if (onBlock) {
        try {
          onBlock({ toolName: name, reason: DENY_REASON, at: new Date().toISOString() })
        } catch { /* 记痕失败不拖垮拦截 */ }
      }
      return DENY_REASON
    } catch {
      // ⚠️ guard 自己出错时**必须放行**，不能因为闸门坏了把整个工具系统卡死
      return undefined
    }
  }
}
