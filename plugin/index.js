/**
 * 哨兵系统 — Host 半边。
 *
 * 干什么：给网页壳供「哨兵状态」+「任务编辑」两件事。
 *       它自己不跑任务，只回答和转发；真正改调度的是下面的 applyEdit，
 *       每一次改都先导一份 XML 存底，改完立刻回报结果。
 *
 * 三条铁律（写在代码里，不是嘴上说说）：
 *   ① 改之前必备份 —— 任何一次写入前，先把任务当前定义导成 XML 存进 哨兵系统\编辑留痕\
 *   ② 改完必回报 —— 返回真实的前后对比，不假装成功
 *   ③ 不认识的字段不猜 —— 拿不到就报错，不猜时间、不猜命令
 *
 * 状态从哪来：tasks_registry.json（总账）
 *         + 哨兵状态.json（巡检脚本每天 09:05 写）
 *         + 哨兵已读.json（点开面板时写「看过了」）
 */

import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync, unlinkSync, rmSync, readdirSync, appendFileSync, renameSync, openSync, closeSync, realpathSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
// ⚠️ 2026-10-22 07:50：429 限流自动接力（boss 01:31 要的新功能）。
//    单独一个文件，因为它是**独立的一整套逻辑**（监听所有会话 → 重试两次 → 换备用模型）。
//    塞进 index.js 会让这个已经 7500 行的文件更难维护。
import { installLimitRescue } from './_429接力.js'
// ⚠️ 2026-10-24：「该跑没跑」误报的自愈逻辑单独一个文件 —— 为的是自测能直接调它。
import { healMissedInStatusFile } from './missed_heal.js'
// ⚠️ 2026-10-24 10:3x：红灯判据（中断 / 没跑起来超 30 分钟）也单独一个纯函数文件 ——
//   今天已经因为这条判错过一次（正在跑的被当成没跑，全机红了一上午），必须能被自测钉死。
import { judgeSentinelRed } from './stuck_check.js'
import { makeGuard, BLOCKED_TOOLS } from './sentinel_route_guard.js'
import {
  planCreate, successText, CREATE_PARAMETERS, CREATE_OUTPUT_SCHEMA, renderCreateResult,
} from './sentinel_schedule_bridge.js'
import { filterTasks, matchWhere } from './sentinel_search.js'
// ⚠️ 2026-12-01：派发心跳看门狗（插件内半份）——每约 10 分钟查一次「派发心跳.json」新鲜度，
//   超 10 分钟没更新 = 派发循环内部卡死 ⇒ 推企微 p2。插件整个进程死的那个盲区由
//   Windows 计划任务半份（scripts\哨兵派发心跳看门狗_20261201.py）补，两份共用同一份状态文件。
import { checkDispatchHeartbeat } from './dispatch_heartbeat_watch.js'
// ⚠️ 2026-11-06 16:06 boss拍板：建任务前先查重，防「重复建设一样的任务」。
//   判据全在独立文件里（纯函数、可单测）⇒ 这里只负责调。
import { findSimilarTasks, describeSimilar } from './sentinel_dedupe.js'
// ⚠️ 2026-10-24 12:2x：状态栏那一句话的文案也抽出来了 —— boss重载后当场发现
//   「有 有 4 个模型不可用」，而且新旧数字混着念。这种话必须能一条条念过再上线。
import { buildStatusReason } from './status_reason.js'
// ⚠️ 2026-10-24 15:3x：模型侧错误判据统一到纯函数文件（boss 15:24「A 也做」）。
//   原来这里和会话接力各写一份关键字表，改一边忘一边 ⇒ 近 48 小时 17 次失败，
//   派发链只认 3 次（401 / 模型名不认识不换备胎）。现在只此一份。
import { isModelSideError } from './rescue_watch.js'
// ⚠️ 2026-10-24 19:4x：「备用模型用尽 → 叫人工接管」的告警通道（内容脱敏后推企微 p2）。
//   boss 19:2x 定的口径：5 个备用都跑不完 ⇒ 暂停报错 ⇒ 由人来接管。
import { alertExhausted } from './rescue_alert.js'
// ⚠️ 2026-11-18 加：**执行路由**（boss 08:57 提的「自动路由其他模型 + 缩短执行时间」）。
//   跟老接力的分工：这个走**主路**（报错当场换），老接力退成**兜底**（停住了才救）。
import { installExecRouter } from './exec_router.js'
// ⚠️ 2026-11-24 boss拍板：「AI自动化任务」——独立模块（设置/模型检查/待办对账/白名单/只读试跑），
//   第0阶段默认关闭、只观察；写入与续跑执行器未接入，最小权限起步。
import { installAiAuto } from './ai_auto.js'
// ⚠️⚠️ 2026-11-29 23:0x 加（boss拍板 A 方案）：
//   **实时对账** —— 让插件自己算「任务没了/被停/被改」，不再依赖每天写一次的巡检快照。
//   病根：快照超 24 小时就判 unknown ⇒ 某晚巡检漏跑 ⇒ 灯灰一整天（boss问「常驻为什么还会过期」）。
//   做法：后台子进程慢算（实测 18 秒）+ 结论缓存，面板读结论（瞬间）。
import { createReconciler } from './realtime_reconcile.js'
// ⚠️ 2026-11-21 boss拍板：**推送通道**（P0/P1…PN 自定义 webhook + 每条任务指定通道）。
//   通道地址的真源在研究侧 push_channels.json（手机远程、研究推送脚本都从它取），
//   ⇒ 这里读写**同一份**，不另存（另存 = 改了一处机器不认，正是这次要避免的病）。
//
// ⚠️ 通道表的读写**只有这一份实现**（在 push_channel.js 里，index.js 只调用它）。
//   ⚠️ 2026-11-21 复核修：先前进过两份（index.js 一份、模块一份）⇒ 必然走样。
//   ⇒ 现在只有一份；路径**当参数传**（不靠模块级共享变量）——
//     实测 Windows 上自测与 index.js 可能拿到两个模块实例，
//     共享变量互相看不见 ⇒ 注入形同没做 ⇒ 一律传参。
import {
  readChannelTable, writeChannels, checkChannelUrl, pushTaskResult,
  normalizeChannelName, channelLabel, channelOrder, CHANNEL_FILES, maskLocalPaths,
  maskChannelUrl, readChannelNotes, writeChannelNotes,
} from './push_channel.js'

const execFileAsync = promisify(execFile)

// ⚠️ `sessions` 是为了给跑出来的会话改名（boss 2026-10-21 第 3 点）；
//    `sessionTitle` 是 DSH 内置的会话改名服务。
//    ⚠️ 这两个**不能写进 inject**：万一是可选服务、没挂上，
//    写进 inject 会让整个插件起不来。改成运行时 ctx.get 取，取不到就跳过。
export const inject = ['webServer', 'agents', 'sessionProjections', 'agentDefaultModel', 'schedule']
// SENTINEL-RELOAD-MARKER 20261020_2232

// ===== SENTINEL-SCHEDULE-BEGIN =====
// 哨兵任务的触发计算（纯函数，不碰 IO，单独可测）
//
// 版本标记：改完代码把这个号 +1，接口会回显它 ——
// 一眼能看出「线上跑的是哪一版」，省得每次都猜（2026-10-20 验收时踩过这个坑）
// ⚠️ 不能用 export：这个代码块会被自测脚本抠出来用 new Function 执行
// ⚠️ 2026-10-24 19:1x 改：版本号 +1（上一轮改了大量代码却忘了 +1 ——
//   结果重启后线上跑的是新版、版本号却还是旧号 ⇒ 一眼看不出跑的是哪一版，
//   这个标记就白设了。**改代码必须同时改这个号**。
// ⚠️ 2026-11-07 11:0x 改：ownTaskGuardrails() 加第 3 条「报告给boss看的样子」
//   （摘要块／不许留占位符／交付物可点链接＋present 卡片）⇒ 版本号同步更新。
//   ⚠️ 本轮又漏了一次（11-07 13:2x 才发现）⇒ 提醒：改 index.js 必须同时改这一行。
// ⚠️ 2026-11-18 10:35 改：加「执行路由」（报错当场换模型，主路；老接力退成兜底）
//   ⇒ 版本号同步更新。**改 index.js 必须同时改这一行**（本轮又验证了一次必要性：
//     接线自测就是靠它判断「线上跑的到底是不是新代码」）。
// ⚠️ 2026-12-02 17:1x 改：全面排查（推送作用域致命 bug／派发不再阻塞／新增「每隔 N 天」／按月多天／农历放行）
const SENTINEL_VERSION = '20261203-0010'
//
// boss 2026-10-20 定：新建任务表单要能选两件事
//   ① 触发方式：每天几点 / 时间段（区间）/ 间隔重复
//   ② 日期模式：每天 / A 股交易日 / 法定节假日（只在法定工作日跑）
//
// 「今天该不该跑」（交易日历、放假安排）**不在这里**——那是闸门的活，
// 规矩只写一遍：派发器问 run_custom_task.py --check，跟 Windows 那边同一份判据。
//
// 为什么单独拎出来放模块层：这段是整个系统里最容易算错的地方
// （区间跨午夜、午休、间隔对齐、时点去重），放在一处才验得动。
// ⚠️ 2026-11-19 加 'times'：一条任务里自定义多个时间点（boss原话「添加几次时间就触发几次」）。
//   原来的 daily/range/interval 只能给一个起点或等间隔，拼不出 10:00/11:00/13:30/15:00 这种。
const SCHEDULE_KINDS = ['daily', 'range', 'interval', 'times']
// 日期模式（2026-10-21 boss 22:45 定：上半是「什么时候跑」，下半是「哪些日子跑」）
//   daily   每天
//   once    只做 1 次（boss 22:40 提的：从「触发方式」下沉到「日期模式」）
//   trade   A 股交易日
//   holiday 法定工作日
//   weekly  自定义星期几（boss 22:45 提的）
//   lunar   农历（生日）——**纯本地计算，不用联网**（23:05 实测）
//   monthly 按月选日（2026-10-22 boss提的：「每月 1 号」「每季 1 号」）
//           months + monthDays 两个维度，纯本地计算
//   ondate  指定某一天（2026-10-24 boss定的补缺口：「就这一天跑一次」）
//           ⚠️ 与 once 的区别：once 是「今天没跑过就跑」，ondate 是「就那天跑」
const SCHEDULE_MODES = ['daily', 'once', 'trade', 'holiday', 'weekly', 'lunar', 'monthly', 'ondate', 'everyndays']
// A 股交易时段：上午 09:30-11:30，下午 13:00-15:00
// 中间 11:30-13:00 是午休——**交易时间里的那段间隔**，选「全天 09:30-15:00」时它不跑
const LUNCH_FROM = 11 * 60 + 30
const LUNCH_TO = 13 * 60
// 最小间隔（分钟）：哨兵任务每跑一次就是开一个新会话，密了自己踩自己
const MIN_INTERVAL_MINUTES = 5
// 派发容忍窗口（秒）：调度器 20 秒一轮，容忍它自身的几秒延迟
const DUE_TOLERANCE_SEC = 90
// 乱码任务被跳过时的错误文案（2026-10-21 23:40 加）
const GARBLED_TASK_ERROR = '这条任务的名字/提示词是乱码（中文变成了问号），已跳过不派发。请用界面重建这条任务。'

/** 'HH:mm' → 当天第几分钟；不对就 null。 */
function hm2min(s) {
  const m = String(s == null ? '' : s).trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const h = Number(m[1]); const mi = Number(m[2])
  if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null
  return h * 60 + mi
}

/** 当天第几分钟 → 'HH:mm'。 */
function min2hm(v) {
  const x = Math.max(0, Math.min(24 * 60 - 1, Math.round(v)))
  const h = Math.floor(x / 60); const mi = x % 60
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0')
}

function kindOf(t) {
  const k = String(t && t.runKind ? t.runKind : 'daily')
  return SCHEDULE_KINDS.indexOf(k) >= 0 ? k : 'daily'
}

/**
 * 这段文字是不是「中文被编码搞坏」留下的问号串？
 *
 * ⚠️ 为什么要有这道闸门（2026-10-21 23:40 实测踩到，代价是一场假对话）：
 *
 *   实测经过：
 *     ① 另一个会话用 PowerShell 5.1 的 `Invoke-WebRequest -Body $body` 往本接口
 *        建一条测试任务，$body 里带中文标题「__自测_周一三五」和中文提示词；
 *     ② PowerShell 5.1 的 web cmdlet **默认按 ANSI（gb2312）编码请求体**，
 *        而 gb2312 编不了的字符 → **直接变成 `?`(0x3F)，不可逆**。
 *        实测回显服务器收到的原始字节：
 *          title  = "__??_????"   （`自测_周一三五` 6 个汉字 → 6 个 0x3F）
 *          prompt = "??????,????"（`端到端自测用，跑完会删` → 问号 + 半角逗号还在）
 *        ⇒ **不是 UTF-8 乱码（那种还能反解），是字符当场丢了**，
 *          所以服务端**再怎么修都救不回来**，只能在入口拒收。
 *     ③ 后端当时**没拦**：乱码 id「__??_????」当成了正常任务名建了进去；
 *     ④ 建任务时点是 09:00、当时已过 23:40 → `needsCatchUp=true`；
 *        调度器下一轮就把它当正事派发 → **开了一个真会话**，
 *        把「??????,????」当用户指令投给了模型 →
 *        **凭空多出一场毫无意义的对话**（我这条会话就是它派发出来的）。
 *
 *   判据：**连续 2 个以上的 `?`**（外加整串里没有别的字母数字）就是编码坏了。
 *   为什么是「连续 2 个」：单个 `?` 是正常问句里会有的；
 *   为什么排除「还夹着别的字母数字」：像 `a?b` 这种不是编码坏了，是内容本身。
 *
 *   为什么要「拒收」而不是「拦下来当假任务」：
 *     boss正常在界面上建任务，前端走的是浏览器 fetch（UTF-8），
 *     不会触发这道闸门；只有**用命令行/脚本绕过来建**才会。
 *     ⇒ 这道闸门拦的是「用错工具乱建」，**不会误伤boss正常使用**。
 */
function looksLikeMojibake(s) {
  const x = String(s == null ? '' : s)
  if (!x) return false
  // 连续 2 个以上的问号
  if (!/\?{2,}/.test(x)) return false
  // 去掉问号、逗号、空格之后如果还剩下正经文字 → 不是编码坏了
  const rest = x.replace(/[\s?,，]+/g, '')
  if (rest.length > 0) return false
  return true
}

function modeOf(t) {
  // ⚠️ 2026-11-30 boss拍板：**所有哨兵任务建时必须说清频次；没说清的，一律按一次性处理**。
  //   修前：mode 缺失/不认识 → 落回 'daily'（每天跑）⇒ 没选频次的任务被默认成每天，
  //   这正是「测试任务天天跑」的病根之一。
  //   修法：缺失/不认识 → 兜底 'once'（一次性）。建任务入口另做强制（见 normalizeSchedule）。
  const raw = String((t && t.mode) || '').trim()
  if (!raw) return 'once'
  return SCHEDULE_MODES.indexOf(raw) >= 0 ? raw : 'once'
}

/** 间隔分钟数（区间内、间隔重复都用它）。 */
function stepOf(t) {
  const n = Math.round(Number(t && t.intervalMinutes ? t.intervalMinutes : 0))
  return Number.isFinite(n) && n >= 1 ? n : 1
}

/** 这个时点是不是午休（要跳过）。只对勾了「跳过午休」的任务生效。 */
function lunchSkip(t, slotMin) {
  return !!(t && t.skipLunch === true && slotMin > LUNCH_FROM && slotMin < LUNCH_TO)
}

/**
 * 现在这一轮该在几点跑（返回「当天第几分钟」）；不在这一轮就 null。
 *
 * · daily    每天 at 这一时刻
 * · range    每天 timeFrom 起、每 step 分钟一次，直到 timeTo
 * · interval 从 at 起、每 step 分钟一次，到当天结束
 * · once     **只跑一次**（boss 2026-10-21 22:40 提的：有些任务只做 1 次）
 */
function ownCurrentSlot(t, now) {
  const kind = kindOf(t)
  const step = stepOf(t)
  const nowMin = now.getHours() * 60 + now.getMinutes()

  // 「只做 1 次」：已经跑过了就不再排
  //   ⚠️ 2026-10-21 23:10：once 从 runKind 改成**日期模式**（mode），
  //      判据跟着改成 modeOf(t) === 'once'。
  //   判据用 onceDate（跑过的那一天），不是 enabled——
  //   置 enabled=false 会让任务从清单里「消失」，boss看不到它跑没跑。
  if (modeOf(t) === 'once' && onceAlreadyRan(t, now)) return null

  // ⚠️ 2026-10-24 新增：「指定某一天」——指定的日子过了就不再排。
  //   为什么要在这里判（而不是只靠闸门）：
  //     闸门（run_custom_task.py --check ondate）判的是「今天该不该跑」，
  //     但**派发器算 slot**这一步在闸门之前 —— 若不在这里挡住，
  //     过期任务**每天都会进 due 队列**（虽然最后被闸门拦下不跑），
  //     相当于天天空转一次（每次都要起一个 Python 进程问闸门）。
  //   ⇒ 这里先判掉，省掉那些空转。
  //
  // ⚠️⚠️ 2026-11-07 改（boss 11-07 交办「哨兵补一次性事项字段」时查实）：
  //   原判据是 `od < todayStamp`（**只有过期才挡**）⇒
  //   **还没到指定日子的任务，每天到点都会进 due 队列**，然后被闸门拦下
  //   ⇒ 一次一次地空转（每次起一个 Python 进程问闸门），而且派发器日志里
  //     会天天出现「这条要跑了」的痕迹 ⇒ 看着像天天跑、其实一天没跑。
  //   ⇒ 改成 **`od !== todayStamp`（只有当天才排）**：
  //     · 今天不是指定那天 → 压根不进 due 队列（不空转、派发器日志干净）
  //     · 今天就是指定那天 → 照常排（含补跑窗口，同一天内都算数）
  //   ⚠️ 为什么这样改不会漏跑：
  //     · 指定那天到点时 `od === todayStamp` ⇒ 照排。
  //     · 补跑（needsCatchUp）也发生在**同一天内** ⇒ 仍是同一天 ⇒ 照排。
  //     · 跨天补跑（第二天才补）本来就是「过期不跑」（原判据也挡）⇒ 无变化。
  if (modeOf(t) === 'ondate') {
    const od = String((t && t.onDate) || '').trim()
    if (!od) return null                       // 没填日期 = 永远不会跑
    const p2 = (n) => String(n).padStart(2, '0')
    const todayStamp = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate())
    if (od !== todayStamp) return null         // 只在指定那一天排（过了/没过都不排）
  }

  // ⚠️ 2026-11-06 加：「按月选日」填了**年份** = 只跑那一年（一次性）。
  //   为什么要在这一层就挡住（跟上面 ondate 同一条理由）：
  //     闸门（run_custom_task.py --check monthly year=2026）判的是「今天该不该跑」，
  //     但**派发器算 slot**这一步在闸门之前 —— 若不在这里挡住，
  //     过期任务**每天都会进 due 队列**（虽然最后被闸门拦下不跑），
  //     相当于天天空转一次（每次都要起一个 Python 进程问闸门）。
  //   ⇒ 年份不是今年 ⇒ 直接不排。
  if (modeOf(t) === 'monthly') {
    const y = Number(String((t && t.year) || '').trim())
    if (String((t && t.year) || '').trim() !== '' && Number.isFinite(y) && now.getFullYear() !== y) {
      return null
    }
  }

  if (kind === 'range') {
    const from = hm2min((t && t.timeFrom) || (t && t.at))
    const to = hm2min(t && t.timeTo)
    if (from === null || to === null || to <= from) return null
    if (nowMin < from) return null
    const k = Math.floor((nowMin - from) / step)
    const slot = from + k * step
    if (slot > to) return null
    return lunchSkip(t, slot) ? null : slot
  }

  if (kind === 'interval') {
    const from = hm2min(t && t.at)
    if (from === null) return null
    if (nowMin < from) return null
    const k = Math.floor((nowMin - from) / step)
    return from + k * step
  }

  // ⚠️ 2026-11-19 加：一条任务里自定义多个时间点（boss原话「添加几次时间就触发几次」）。
  //   存法：任务上 times 数组，元素是 'HH:mm'。
  //   算法：取「不大于现在的最大时间点」——跟 daily 一样，过了点还没跑就补跑，
  //   而 ownTaskDue 后面那套「同一时点不重复」由 lastSlot（todayStr + ' ' + 时点）挡住。
  if (kind === 'times') {
    const arr = Array.isArray(t && t.times) ? t.times : []
    const mins = arr.map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
    if (!mins.length) return null
    let picked = null
    for (const m of mins) { if (nowMin >= m) picked = m }
    if (picked === null) return null
    return lunchSkip(t, picked) ? null : picked
  }

  const at = hm2min(t && t.at)
  if (at === null) return null
  return nowMin >= at ? at : null
}

/**
 * 该跑了就返回这一轮的时点（当天第几分钟），否则 null。
 * 容忍窗口 90 秒——调度器 20 秒一轮，早一点点晚一点点都算数。
 */
function ownSlotDue(t, now) {
  const slot = ownCurrentSlot(t, now)
  if (slot === null) return null
  const due = new Date(now)
  due.setHours(Math.floor(slot / 60), slot % 60, 0, 0)
  const delta = (now.getTime() - due.getTime()) / 1000
  if (delta < 0 || delta > DUE_TOLERANCE_SEC) return null
  return slot
}

/**
 * ⚠️ 2026-11-29 23:1x 加（D 方案·跨天补漏）
 *
 * 判断「上次跑是不是在**今天之前**」——也就是"昨天或更早就该跑、但今天还没跑"。
 *
 * @param {string} lastRunDate 形如 '2026-11-27'；空串表示从没跑过
 * @returns {boolean} true = 今天之前（该补）
 */
function isMissedBeforeToday(lastRunDate) {
  const s = String(lastRunDate || '').trim()
  // 从来没跑过 ⇒ 当成"该补"（新任务或记账丢了）
  if (!s) return true
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!m) return false   // 格式不认识 ⇒ 不猜，不补
  const last = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const today = new Date()
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const l0 = new Date(last.getFullYear(), last.getMonth(), last.getDate())
  return l0.getTime() < t0.getTime()
}

/** D 方案：早上补漏最早几点开始（凌晨不补，避免跟夜里任务挤一起） */
const EARLY_CATCHUP_MIN = 6 * 60   // 06:00



/** D 方案：记录「今天已经为这条任务做过跨天补漏」的痕迹，防同一天补两次 */
const _catchupSeen = new Map()
function markCatchupSeen(taskId, nowMs) {
  try { _catchupSeen.set(String(taskId || ''), Number(nowMs) || Date.now()) } catch { /* 忽略 */ }
}
function catchupSeenToday(taskId) {
  try {
    const t = _catchupSeen.get(String(taskId || ''))
    if (!t) return false
    const d = new Date(t)
    const n = new Date()
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  } catch { return false }
}

/**
 * A 股交易日历（模块级缓存）。
 *
 * 为什么放模块级：ownNextRun 是模块级函数，但交易日历路径在 apply(ctx,config) 里。
 *   ⇒ 用模块级变量把日历传进去（apply 初始化时赋值）。
 *
 * ⚠️ 2026-11-07 加：这个缓存是「下次运行时间」显示正确的关键。
 *   boss反馈「仅交易日任务的下次运行显示成周六（11/8），应该是周一（11/9）」。
 *   根因：ownNextRun 的 daily 分支只做 +1 天，**完全没看 mode==='trade'**。
 */
let TRADE_CALENDAR = { path: '', days: null, loadedAt: 0 }
const TRADE_CALENDAR_TTL_MS = 60 * 1000   // 1 分钟

function setTradeCalendarPath(p) {
  const s = String(p || '').trim()
  if (s !== TRADE_CALENDAR.path) {
    TRADE_CALENDAR = { path: s, days: null, loadedAt: 0 }
  }
}

/** 读交易日历（带 1 分钟缓存；读不到返回空数组，不猜）。 */
function tradeCalendarDays() {
  const nowMs = Date.now()
  if (TRADE_CALENDAR.days && (nowMs - TRADE_CALENDAR.loadedAt) < TRADE_CALENDAR_TTL_MS) {
    return TRADE_CALENDAR.days
  }
  let days = []
  try {
    // ⚠️ 用 readFileSync 直接读，不走 apply 作用域里的 readJson —— 那个函数
    //   在 apply 内部，这里（模块级）拿不到。
    if (TRADE_CALENDAR.path) {
      const cal = JSON.parse(readFileSync(TRADE_CALENDAR.path, 'utf8'))
      if (cal && Array.isArray(cal.trade_dates)) days = cal.trade_dates.slice()
    }
  } catch { days = [] }
  TRADE_CALENDAR = { path: TRADE_CALENDAR.path, days, loadedAt: nowMs }
  return days
}

/** 这天是不是 A 股交易日。读不到日历 ⇒ **不猜**，按「是」处理（宁可多显示一天，不谎报）。 */
function isTradeDay(d) {
  const days = tradeCalendarDays()
  if (!days.length) return true
  const p = (n) => String(n).padStart(2, '0')
  const key = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  return days.indexOf(key) >= 0
}

/**
 * 从 d 起往后找下一个交易日（d 本身是交易日就返回 d）。
 * 最多往后找 30 天；找不到就返回 d（不猜、不空显示）。
 */
function nextTradeDay(d) {
  const cur = new Date(d.getTime())
  for (let i = 0; i < 30; i++) {
    if (isTradeDay(cur)) return cur
    cur.setDate(cur.getDate() + 1)
  }
  return d
}

/**
 * 「1次」这个任务是不是已经跑过了？
 *
 * 判据：任务上的 `onceDate`（跑过的那一天，'yyyy-MM-dd'）。
 * ⚠️ 为什么不用 enabled 字段：
 *   一次性任务跑完后**不该被停用**——停了它就从清单里「消失」，
 *   boss看不到「这条跑过了」。留着它、标成「已跑完」才对。
 *
 * ⚠️ 为什么不用 lastRunDate：
 *   那是「上次跑的日期」，一条「1次」任务跑完后如果boss又改了时刻想再跑一次，
 *   用 lastRunDate 判断会永远不让它再跑。onceDate 单独记，只在这个模式下有效。
 *
 * ⚠️⚠️ 2026-11-30 修（boss原话：测试任务建的是一次性，为什么天天在跑）：
 *   修前判据是 `d === today`——「**今天**跑过就停」。
 *   ⇒ 昨天跑过的任务（d = 昨天 ≠ 今天）每天到点都重新派发 ⇒ **一次性任务天天跑**。
 *   修法：判据改成 `d !== ''`——**只要跑过一天，就永不重跑**（一次性的语义就是「只跑这一次」）。
 *   boss改时刻想重跑时，界面会清掉 onceDate（见编辑分支），那时才允许再跑。
 *   ⚠️ 不引入 `onceTargetDate`：11-07 自测已定论「指定某一天」由 `ondate` 档承担（单一事实源）。
 */
function onceAlreadyRan(t, now) {
  const d = String((t && t.onceDate) || '').trim()
  return d !== ''   // 只要跑过一天，就永不重跑
}

/** 下次运行（'yyyy-MM-dd HH:mm'）；今天没有就顺延到明天。 */
function ownNextRun(t, now) {
  const kind = kindOf(t)
  const step = stepOf(t)
  const p = (n) => String(n).padStart(2, '0')
  const stamp = (d) => d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())

  // 「只做 1 次」：跑过了就没有下次了（界面上会显示「已跑完」）
  //   ⚠️ 2026-10-21 23:10 改：once 从 runKind 改成**日期模式**（mode），判据跟着改。
  //   ⚠️⚠️ **必须放在 daily 分支前面**！once 的 runKind 也是 daily，
  //      放后面会被 daily 分支先 return 掉 —— 跑完了还显示「明天 10:00 跑」，
  //      boss以为它还会再跑一次。（23:15 调试时抓到的）
  // ⚠️ 2026-11-06 加：「按月选日」填了年份 = 只跑那一年（一次性）。
  //   年份不是今年 ⇒ **没有下次了**（界面上显示空，别让boss以为它还会跑）。
  //   放在 daily 分支**前面**——跟上面 once 那条同一条道理（once 的 runKind 也是 daily）。
  if (modeOf(t) === 'monthly') {
    const yrRaw = String((t && t.year) || '').trim()
    const y = Number(yrRaw)
    if (yrRaw !== '' && Number.isFinite(y) && now.getFullYear() !== y) {
      return ''
    }
  }

  if (modeOf(t) === 'once') {
    if (onceAlreadyRan(t, now)) return ''
    const at = hm2min(t && t.at)
    if (at === null) return ''
    const d = new Date(now)
    d.setHours(Math.floor(at / 60), at % 60, 0, 0)
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
    return stamp(d)
  }

  // ⚠️ 2026-11-07 加：「指定某一天」的**下次运行**。
  //   为什么必须单独处理（不修会骗boss）：
  //     ondate 任务的 runKind 也是 daily ⇒ 不单独处理就落进下面的 daily 分支
  //     ⇒ 界面天天显示「明天 09:00 跑」⇒ **boss以为它天天跑**，
  //        实际上它只跑那一天（跑完就该退休了）。
  //     ⇒ 这里改成：显示**指定那一天**的时刻；指定那天过了 ⇒ 显示空（没有下次了）。
  if (modeOf(t) === 'ondate') {
    const od = String((t && t.onDate) || '').trim()
    if (!od) return ''
    const at = hm2min(t && t.at)
    if (at === null) return ''
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(od)
    if (!m) return ''
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (isNaN(d.getTime())) return ''
    d.setHours(Math.floor(at / 60), at % 60, 0, 0)
    const p2 = (n) => String(n).padStart(2, '0')
    const todayStamp = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate())
    if (od < todayStamp) return ''            // 过期：没有下次了
    if (od === todayStamp && String(t.lastRunDate || '') === todayStamp) {
      return ''                              // 今天就是那天、而且已经跑过了：没有下次了
    }
    return stamp(d)
  }

  // ⚠️⚠️ 2026-12-02 19:4x 加（重载后实机核对当场抓到）：
  //   「自定义星期几」「按月选日」「每隔 N 天」这三档的**下次运行**原来没算"日期维度"，
  //   直接落进下面的 daily 分支 ⇒ **界面写的是明天，实际那天不跑**：
  //     实测：「GBrain 九检体检」= 仅周五，下次运行却显示 2026-12-03（周四）；
  //          「待办自动销账」= 仅周一，显示 12-03（周四）；
  //          「财务数据月更」= 每月 1 号，显示 12-03。
  //   ⇒ 跟 11-07 那次 ondate / trade 是同一个病（界面骗boss）。
  //   修法：按「日期模式 → 找个合格的日子 → 再看那天几点」往后找，最多找 400 天。
  if (['weekly', 'monthly', 'everyndays'].indexOf(modeOf(t)) >= 0) {
    const m0 = modeOf(t)
    const p2x = (n) => String(n).padStart(2, '0')
    // 当天时刻备选（跟上面 kinds 的取法一致）
    const mins = (kind === 'times')
      ? (Array.isArray(t.times) ? t.times : []).map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
      : [(kind === 'range' ? hm2min(t.timeFrom || t.at) : hm2min(t && t.at))]
    if (!mins.length || mins[0] === null) return ''
    // 这一天的日期维度合不合格
    const dayOk = (d) => {
      if (m0 === 'weekly') {
        const ws = Array.isArray(t.weekdays) ? t.weekdays.map(Number) : []
        if (!ws.length) return false
        const wd = d.getDay() === 0 ? 7 : d.getDay()
        return ws.indexOf(wd) >= 0
      }
      if (m0 === 'monthly') {
        const yr = String((t && t.year) || '').trim()
        if (yr && Number(yr) !== d.getFullYear()) return false
        const ms = Array.isArray(t.months) ? t.months.map(Number) : []
        const ds = Array.isArray(t.monthDays) ? t.monthDays.map(Number) : []
        if (ms.length && ms.indexOf(d.getMonth() + 1) < 0) return false
        if (ds.length && ds.indexOf(d.getDate()) < 0) return false
        return true   // 两样都没选 = 每天都算（跟闸门口径一致）
      }
      // everyndays
      const n = Number(String(t.everyDays == null ? '' : t.everyDays).trim())
      const anc = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((t && t.anchorDate) || '').trim())
      if (!Number.isFinite(n) || n < 1 || !anc) return false
      const aMid = new Date(Number(anc[1]), Number(anc[2]) - 1, Number(anc[3])).getTime()
      const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - aMid) / 86400000)
      return diff >= 0 && diff % n === 0
    }
    const nowMin = now.getHours() * 60 + now.getMinutes()
    for (let i = 0; i <= 400; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)
      if (!dayOk(d)) continue
      for (const mm of mins) {
        if (i === 0 && mm <= nowMin) continue
        d.setHours(Math.floor(mm / 60), mm % 60, 0, 0)
        // 「每两周」那个老字段：隔周跑（只对按天推的这几种有意义）
        if (t.biweekly === true && m0 === 'weekly' && i < 14) { /* 交给派发器判，显示不额外处理 */ }
        return stamp(d)
      }
    }
    return ''   // 400 天内都没有合格的日子（多半是配置矛盾，宁可不显示也不骗人）
  }

  // ⚠️ 2026-12-02 加：「每隔 N 天」的**下次运行**。
  //   不单独处理就会落进下面的 daily 分支 ⇒ 界面显示「明天 09:00」，
  //   可明天根本不是节点日 ⇒ 又变成「界面骗boss」那一类错。
  if (modeOf(t) === 'everyndays') {
    const n = Number(String(t && t.everyDays == null ? '' : t.everyDays).trim())
    const rawA = String((t && t.anchorDate) || '').trim()
    const ma = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawA)
    if (!Number.isFinite(n) || n < 1 || !ma) return ''
    const anchor = new Date(Number(ma[1]), Number(ma[2]) - 1, Number(ma[3]))
    if (isNaN(anchor.getTime())) return ''
    const allMins = (kind === 'times')
      ? (Array.isArray(t.times) ? t.times : []).map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
      : [(kind === 'range' ? hm2min(t.timeFrom || t.at) : hm2min(t && t.at))]
    if (!allMins.length || allMins[0] === null) return ''
    const anchorMid = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate()).getTime()
    const nowMin = now.getHours() * 60 + now.getMinutes()
    for (let i = 0; i <= 400; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)
      const diff = Math.round((d.getTime() - anchorMid) / 86400000)
      if (diff < 0) continue
      if (diff % n !== 0) continue
      for (const mm of allMins) {
        // 今天这一档：已经过点的时点不算「下次」
        if (i === 0 && mm <= nowMin) continue
        d.setHours(Math.floor(mm / 60), mm % 60, 0, 0)
        return stamp(d)
      }
    }
    return ''
  }

  if (kind === 'daily') {
    const at = hm2min(t && t.at)
    if (at === null) return ''
    // ⚠️ 2026-11-08 修：这里原来写的是 `const d`，但下面 trade 模式那一行要
    //   **重新赋值**（d = nextTradeDay(d)）⇒ 运行时抛
    //   「Assignment to constant variable.」⇒ /api/sentinel/own-tasks 整个 500
    //   ⇒ **哨兵任务页打不开**（boss 11-08 10:38 报「界面加载打不开」）。
    //   ⇒ 改成 let（只改这一处声明，不动别的逻辑）。
    let d = new Date(now)
    d.setHours(Math.floor(at / 60), at % 60, 0, 0)
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
    // ⚠️ 2026-11-07 修：mode==='trade' 的任务**要跳到下一个交易日**。
    //   病根（boss 11-07 反馈）：周六看面板，trade 模式任务显示「下次 11/08 周六」，
    //   但周六不是交易日，实际要等到周一 ⇒ 显示与真实执行对不上。
    //   根因：这段只做 +1 天，从来没看过 mode。
    if (modeOf(t) === 'trade') d = nextTradeDay(d)
    return stamp(d)
  }

  // ⚠️ 2026-11-21 加：一条任务里多个时间点（times）的「下次运行」。
  //   病根（实测）：这条任务 runKind='times'、times=[10:00,11:00,13:30,15:00]，
  //   但 ownNextRun 没有 times 分支 ⇒ 掉进下面 range/interval 那套（step=1）
  //   ⇒ 界面会显示「下次运行 = 现在 + 1 分钟」，一天到晚在跳，boss没法信。
  //   ⇒ 按 times 列表取「今天还没到的最近一个点」，没了就顺到下一天第一个点。
  if (kind === 'times') {
    const arr = Array.isArray(t && t.times) ? t.times : []
    const mins = arr.map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
    if (!mins.length) return ''
    const nowMin = now.getHours() * 60 + now.getMinutes()
    let slot = null
    for (const m of mins) { if (m > nowMin) { slot = m; break } }
    const d = new Date(now)
    if (slot === null) { d.setDate(d.getDate() + 1); slot = mins[0] }
    d.setHours(Math.floor(slot / 60), slot % 60, 0, 0)
    if (modeOf(t) === 'trade') {
      const td = nextTradeDay(d)
      if (td.getTime() !== d.getTime()) {
        d.setTime(td.getTime())
        d.setHours(Math.floor(mins[0] / 60), mins[0] % 60, 0, 0)
      }
    }
    return stamp(d)
  }

  const from = hm2min(kind === 'range' ? ((t && t.timeFrom) || (t && t.at)) : (t && t.at))
  const to = kind === 'range' ? hm2min(t && t.timeTo) : 24 * 60 - 1
  if (from === null || to === null || to < from) return ''
  const nowMin = now.getHours() * 60 + now.getMinutes()

  let slot = -1
  if (nowMin < from) {
    slot = from
  } else {
    const k = Math.floor((nowMin - from) / step)
    let s = from + k * step
    if (s <= nowMin) s = from + (k + 1) * step
    if (s <= to) slot = s
  }
  if (slot >= 0 && lunchSkip(t, slot)) {
    let s = slot + step
    while (s <= to && lunchSkip(t, s)) s += step
    slot = s <= to ? s : -1
  }
  const d = new Date(now)
  if (slot < 0) {
    d.setDate(d.getDate() + 1)
    slot = from
  }
  // ⚠️ 2026-11-07 加：区间/间隔型 + trade 模式 ⇒ 也要落到交易日上。
  //   病根同上：非交易日（周六）算出来还是周六，实际那天不跑。
  if (modeOf(t) === 'trade') {
    const td = nextTradeDay(d)
    if (td.getTime() !== d.getTime()) { d.setTime(td.getTime()); slot = from }
  }
  d.setHours(Math.floor(slot / 60), slot % 60, 0, 0)
  return stamp(d)
}

/** 给人看的触发说明（界面上直接显示，别让boss自己换算）。 */
function ownScheduleText(t) {
  const kind = kindOf(t)
  if (kind === 'range') {
    const from = min2hm(hm2min(t.timeFrom || t.at) || 0)
    const to = min2hm(hm2min(t.timeTo) || 0)
    return '每天 ' + from + '–' + to + ' 每 ' + stepOf(t) + ' 分钟'
      + (t && t.skipLunch === true ? '（跳过午休 11:30–13:00）' : '')
  }
  if (kind === 'interval') {
    return '每天 ' + min2hm(hm2min(t.at) || 0) + ' 起每 ' + stepOf(t) + ' 分钟'
  }
  // ⚠️ 2026-11-21 加：多时点（times）的触发说明。
  //   不补这档会掉进最后的 `return '每天 ' + at` ⇒ 界面上只写「每天 10:00」，
  //   boss以为 11:00/13:30/15:00 不会跑（实测就是这么被问的）。
  if (kind === 'times') {
    const mins = (Array.isArray(t && t.times) ? t.times : [])
      .map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
    if (!mins.length) return '多时点（没填时间点 · 永远不会跑）'
    return '每天 ' + mins.map(min2hm).join('/')
  }

  // 「1次」「自定义星期几」「农历」是**日期模式**（不是触发方式），
  //   它们的说明由 ownModeText 那儿出（23:10 改：once 从 runKind 下沉到 mode）
  return '每天 ' + min2hm(hm2min(t.at) || 0)
}

/** 农历月份名（界面上显示用）。 */
const LUNAR_MONTH_NAMES = {
  1: '正月', 2: '二月', 3: '三月', 4: '四月', 5: '五月', 6: '六月',
  7: '七月', 8: '八月', 9: '九月', 10: '十月', 11: '冬月', 12: '腊月',
}
const LUNAR_DAY_NAMES = {
  1: '初一', 2: '初二', 3: '初三', 4: '初四', 5: '初五', 6: '初六',
  7: '初七', 8: '初八', 9: '初九', 10: '初十', 11: '十一', 12: '十二',
  13: '十三', 14: '十四', 15: '十五', 16: '十六', 17: '十七', 18: '十八',
  19: '十九', 20: '二十', 21: '廿一', 22: '廿二', 23: '廿三', 24: '廿四',
  25: '廿五', 26: '廿六', 27: '廿七', 28: '廿八', 29: '廿九', 30: '三十',
}
const WEEKDAY_SHORT = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '日' }

/** 给人看的日型说明。 */
function ownModeText(t) {
  const m = modeOf(t)
  if (m === 'trade') return '仅交易日'
  if (m === 'holiday') return '仅法定工作日'
  if (m === 'once') {
    const ran = String((t && t.onceDate) || '')
    if (ran) return '只做 1 次（已跑完：' + ran + '）'
    return '只做 1 次'
  }
  if (m === 'weekly') {
    const ws = Array.isArray(t && t.weekdays) ? t.weekdays.slice().sort() : []
    if (!ws.length) return '自定义（没选星期几）'
    return '仅' + ws.map((n) => '周' + (WEEKDAY_SHORT[n] || n)).join('、')
  }
  if (m === 'monthly') {
    // 2026-10-22 加：按月选日（几月 + 几号两个维度）
    // ⚠️ 2026-11-06 加：填了年份 = 只跑那一年（一次性）
    const ms = Array.isArray(t && t.months) ? t.months.slice().sort((a, b) => a - b) : []
    const ds = Array.isArray(t && t.monthDays) ? t.monthDays.slice().sort((a, b) => a - b) : []
    const yrRaw = String((t && t.year) || '').trim()
    const parts = []
    if (ms.length) parts.push(ms.map((n) => n + '月').join('、'))
    if (ds.length) parts.push('每月' + ds.join('、') + '号')
    if (yrRaw) {
      // 一次性：显示成「仅 2026-11-08（只跑一次）」这种一眼能看懂的
      const one = yrRaw + '-' + (ms.length === 1 ? String(ms[0]).padStart(2, '0') : (ms.length ? String(ms[0]).padStart(2, '0') + '…' : '??'))
        + '-' + (ds.length === 1 ? String(ds[0]).padStart(2, '0') : (ds.length ? String(ds[0]).padStart(2, '0') + '…' : '??'))
      return '仅 ' + one + '（只跑一次）'
    }
    if (!parts.length) return '每天（按月选日两样都没选）'
    return '仅' + parts.join(' · ')
  }
  if (m === 'lunar') {
    const lm = Number((t && t.lunarMonth) || 0)
    const ld = Number((t && t.lunarDay) || 0)
    if (!lm || !ld) return '农历（没填几月几号）'
    return '仅农历' + (LUNAR_MONTH_NAMES[lm] || lm + '月') + (LUNAR_DAY_NAMES[ld] || ld + '日')
  }
  // ⚠️ 2026-11-07 加：「指定某一天」的日型说明。
  //   为什么要加（不修会骗boss）：
  //     ondate 这一档原来**漏了**⇒ 落进最后的 `return '每天'`
  //     ⇒ 界面上写「每天」，但这条任务**只跑那一天** ⇒ boss以为它天天跑。
  //     （跟 ownNextRun 那处同一个病根：这档是 10-24 后补的，三处只补了两处。）
  if (m === 'ondate') {
    const od = String((t && t.onDate) || '').trim()
    if (!od) return '指定某一天（没填日期 · 永远不会跑）'
    return '仅 ' + od + ' 跑一次'
  }
  // ⚠️ 2026-12-02 加：每隔 N 天（不写这档会落进最后 `return '每天'` ⇒ 界面骗boss）
  if (m === 'everyndays') {
    const n = Number(String((t && t.everyDays) == null ? '' : t.everyDays).trim())
    const a = String((t && t.anchorDate) || '').trim()
    if (!Number.isFinite(n) || n < 1) return '每隔 N 天（没填 N · 判不出来）'
    if (!a) return '每隔 ' + n + ' 天（没填算起那天 · 判不出来）'
    return '每隔 ' + n + ' 天（从 ' + a + ' 算起）'
  }
  return '每天'
}
// ⛔ 2026-10-30（boss拍板 A）：**补跑对账**的判定（纯函数，不碰 IO，单独可测）。
//
// 【背景】10-30 复验查实：去重锁生效之后**仍然有重复投递** —— 10-29 傍晚 4 组、8 个会话。
//   病根：每天型任务的**补跑分支**只认「今天跑过没有」（lastRunDate），
//   而「派发记账」（lastSlot）在 10-21 19:4x 被**故意拿掉**了 ——
//   理由是「派发时记了一笔 ≠ 真跑过了」（那次是因为派出去没跑成的任务当天一次没跑）。
//   ⇒ 于是留下这个洞：**早上那遍其实跑完了，但进程在「投递后、记账前」被重启**
//   ⇒ 任务表里只剩「投过」的痕迹、没有「跑成」的痕迹
//   ⇒ 傍晚被判成「今天没跑」⇒ **同一个时点又投了一遍** ⇒ 同一件事当天干了两遍
//   （10-29 实测：4 个任务各干两遍，其中「定时任务存活巡检」两遍都改了生产脚本）。
//
// 【修法】boss拍板 A：**把「派发记账」和「跑成记账」拆成两个字段**，补跑之前先**对账**：
//   · lastSlot / lastDispatchAt / lastDispatchSid = 派发记账（**投之前**就落盘 ⇒ 进程崩了也不丢）
//   · lastRunDate / lastRunAt                  = 跑成记账（跑完才写）
//   对账时回到上次派发那个会话去看它后来到底跑成没有：
//   ① 有正文产出 ⇒ 其实跑成了（只是记账丢了）⇒ **补记成功**，今天不再补跑；
//   ② 没产出、但刚投不久 ⇒ 当作**还在跑** ⇒ 不重复投；
//   ③ 没产出、又已经很久 ⇒ 真失败 ⇒ 照原规矩补跑（熔断照旧）。
//
// ⚠️ 为什么**不能**把 10-21 删掉的那行原样加回：
//   那行是「lastSlot === 今天+这个点 ⇒ 不补」，它把「派发记账」当「真跑过」⇒
//   派出去但没跑成的任务**今天就永远不补了**（10-21 实测：晨报·判读、每日巡检当天一次没跑）。
//   ⇒ 现在拆成两个字段：**派发记账只用来挡「重复投递」，跑成记账才用来判「要不要补跑」**。
//
// 派发后多久之内不许再投同一个时点：
//   30 分钟 —— 10-28 那场风暴是 40～60 秒一次连发；
//   而正常任务实测执行时长 9～40 分钟（存活巡检 68 步 9 分钟、晨报类 40 分钟）。
const RECONCILE_MIN_GAP_MS = 30 * 60 * 1000

/**
 * 补跑前对账：这个时点该不该再投一次。
 *
 * @param {object} o
 * @param {string} o.slotKey      任务表里记的「上次派发的时点键」（如 '2026-10-29 09:00'）
 * @param {string} o.todaySlotKey 今天这个时点的键（这次补跑要投的那个时点）
 * @param {string} o.dispatchSid  上次派发那个会话的 id（没有 ⇒ 查不到那次）
 * @param {number} o.dispatchAt   上次派发的时刻（毫秒）
 * @param {{exists:boolean,answered:boolean}} o.outcome 上次那个会话的产出情况
 * @param {number} [o.now]        现在（毫秒）
 * @param {number} [o.gapMs]      最小间隔（默认 30 分钟）
 * @returns {{action:'run'|'skip', reason:string, reconcile:boolean}}
 *   action='skip' ⇒ 不要投；reconcile=true ⇒ 那次其实跑成了，要补记成功
 */
function decideDispatchReconcile(o) {
  const now = Number(o.now || Date.now())
  const gapMs = Number(o.gapMs || RECONCILE_MIN_GAP_MS)
  // 这个时点今天没投过 ⇒ 没有重复可言 ⇒ 照常补跑
  if (String(o.slotKey || '') !== String(o.todaySlotKey || '')) {
    return { action: 'run', reason: '这个时点今天没投过', reconcile: false }
  }
  const dispAt = Number(o.dispatchAt || 0)
  const sid = String(o.dispatchSid || '')
  // ① 有会话 id、而且那个会话有正文产出 ⇒ 那次真跑成了 ⇒ 补记成功，今天不再补跑
  if (sid && o.outcome && o.outcome.answered) {
    return { action: 'skip', reason: '上次派发的那次已经跑成（记账丢了）⇒ 补记成功，今天不再补跑', reconcile: true }
  }
  // ② 没产出、但刚投不久 ⇒ 当作还在跑 ⇒ 不重复投
  if (dispAt && (now - dispAt) < gapMs) {
    return { action: 'skip', reason: '上次派发还没出结果（刚投不久）⇒ 当作还在跑，不重复投', reconcile: false }
  }
  // ③ 又没干完、又已经很久了 ⇒ 真失败 ⇒ 照原规矩补跑（熔断照旧）
  return { action: 'run', reason: '上次派发确实没干成 ⇒ 照常补跑', reconcile: false }
}

// ===== SENTINEL-SCHEDULE-END =====

/** 状态文件比总账新，且在 24 小时内 → 认为巡检刚跑过，认它的结论。
 *  ⚠️ 2026-10-26 23:3x boss拍板：12 小时 → 24 小时。
 *    原因：巡检**一天只跑一次**（09:05），12 小时保鲜期 ⇒ 每天 21:15 起报告过期、
 *    灯必然变灰到第二天早上（10-26 实测）。保鲜期必须 ≥ 一天才能无缝衔接。
 *    ⚠️ 代价（boss已知并接受）：Windows 侧任务异常最多晚 24 小时才显示。
 *    哨兵自身红灯不依赖这份报告（见下方过期分支），不受影响。 */
const STATUS_MAX_AGE_MS = 24 * 60 * 60 * 1000

// ===== SELF-CHECK-SOURCE-BEGIN =====
// 「现在跑的是哪份代码」的证据（2026-10-21 boss重启后要能一条命令问出来）。
//
// ⚠️ 为什么要读**自己这份源码**：
//   磁盘上的文件是「准备跑的」，内存里跑的是「正在跑的」。
//   boss重启了插件，要确认新代码真上去了，光看磁盘不够 ——
//   得从**正在跑的这一份**里读出标记，才算数。
//
//   怎么拿到自己这份源码：import.meta.url 就是本文件的绝对路径。
const SELF_FILE = (() => {
  try { return fileURLToPath(import.meta.url) } catch { return '' }
})()
const SELF_SOURCE = (() => {
  try { return SELF_FILE ? readFileSync(SELF_FILE, 'utf8') : '' } catch { return '' }
})()
const SELF_DISK_MTIME = (() => {
  try { return SELF_FILE ? fmtLocal(mtimeMs(SELF_FILE)) : '' } catch { return '' }
})()
/**
 * 把源码里的注释剔掉，只留真代码。
 *
 * 为什么需要：判据「代码里不许出现 ctx.sessions」如果连注释一起匹配，
 *   就会把「⚠️ 不能写 ctx.sessions」这种**提醒**判成违规 —— 误报。
 *   （2026-10-21 踩到：源码里 5 处 ctx.sessions 全在注释里，自检接口报 False，
 *     真代码一处都没有。）
 *
 * ⚠️ 只处理两种注释：双斜杠行注释 和 斜杠星号块注释。
 *    字符串里出现的双斜杠不管（源码里没有这种写法，够用）。
 */
function stripComments(src) {
  try {
    return String(src || '')
      .replace(/\/\*[\s\S]*?\*\//g, '')      // 块注释
      .replace(/^\s*\/\/.*$/gm, '')           // 整行行注释
      .replace(/\s\/\/.*$/gm, '')             // 行尾行注释
  } catch {
    return String(src || '')
  }
}
// ===== SELF-CHECK-SOURCE-END =====

export function apply(ctx, config) {
  const dir = String(config.dir || '').trim()
  const statusFile = String(config.statusFile || '').trim() || join(dir, '哨兵状态.json')
  const registryFile = String(config.registryFile || '').trim() || join(dir, 'tasks_registry.json')
  const readFile = String(config.readFile || '').trim() || join(dir, '哨兵已读.json')
  const editLogDir = String(config.editLogDir || '').trim() || join(dir, '编辑留痕')
  // A股交易日历：研究侧每年 1 月 1 日自动续期（数据来自新浪，非本插件推算）
  const calendarFile = String(config.calendarFile || '').trim()
    || '<WORKSPACE_ROOT>/<工作区产物目录>/scripts/data/a_share_calendar.json'
  // ⚠️ 2026-11-07 加：把交易日历路径交给模块级 ownNextRun 用。
  //   病根：ownNextRun 算「下次运行」时，trade 模式的任务**没跳到下一个交易日**，
  //   面板上显示成周六（11/8），但实际要等周一（11/9）才跑。
  setTradeCalendarPath(calendarFile)
  // 交易日历重算脚本（研究侧那个，联网取新浪交易日历再落盘）
  const calendarRefreshScript = String(config.calendarRefreshScript || '').trim()
    || '<WORKSPACE_ROOT>/<工作区产物目录>/scripts/refresh_a_share_calendar.py'
  const PYTHON_GATE = String(config.python || '').trim()
    || '<PY_INSTALL>\\python.exe'

  // ⚠️ 2026-11-29 23:0x（A 方案）：实时对账器。
  //   为什么用 PYTHON_GATE 的兜底逻辑但对账更宽松：真正的对账要跑 PowerShell 枚举计划任务，
  //   Python 只是壳；找不到 Python 时 `runOnce()` 会返回明确原因，**不会**让插件起不来。
  const reconciler = createReconciler({
    dir,
    // 优先用哨兵自己惯用的那个 Python（上面 PYTHON_GATE 可能指向研究侧）
    pythonPath: String(config.reconcilePython || '').trim()
      || (existsSync('<PYTHON_EXE>')
        ? '<PYTHON_EXE>'
        : PYTHON_GATE),
    ledgerTool: join(dir, '哨兵总账_20261019_1645.py'),
    onLog: (kind, msg) => {
      try {
        appendFileSync(join(dir, 'logs', '实时对账.log'),
          '[' + fmtLocal(Date.now()) + '] ' + kind + ' ' + String(msg || '') + '\n', 'utf8')
      } catch { /* 日志写不进去不影响主流程 */ }
    },
  })
  // 只有真插件才起后台循环（自测传 reconcileWatch:false）
  if (config.reconcileWatch !== false) reconciler.start(60 * 60 * 1000)
  const GATE_SCRIPT = join(dir, 'run_custom_task.py')
  // 读计划任务的快路径脚本（2026-10-20 为「现行任务加载太慢」加的）
  const TASKS_SCRIPT = join(dir, 'sentinel_tasks.py')
  // 读运行历史的常驻 PowerShell 服务（2026-10-20 boss：「一起搬」）
  const HISTORY_SCRIPT = join(dir, 'sentinel_history.ps1')
  // 哨兵自己的任务清单（boss 2026-10-20 定：「换个地方存任务，由哨兵自己发提醒」）
  const ownTasksFile = join(dir, '哨兵任务.json')
  // ⚠️ 2026-11-21：通道表路径可由配置覆盖（**默认仍是研究那份真源**）。
  //   自测用它指向临时目录 ⇒ 接口那条主路径（弹窗点「保存并生效」）才真跑得到。
  //   ⚠️ 路径**当参数传下去**，不靠模块级共享变量：
  //   实测 Windows 上自测与 index.js 可能拿到**两个模块实例**（ESM 按 URL 缓存，
  //   两边 URL 规范化不一致）⇒ 改共享变量互相看不见 ⇒ 注入形同没做。
  const _chFiles = String(config.pushChannelsFile || '').trim()
    ? [String(config.pushChannelsFile).trim()]
    : null
  // ⚠️ 2026-11-22：通道**备注**（boss「写明是哪个渠道」）存哨兵自己的一份，
  //   **不写进研究那张表**（那边是地址＋default 兜底，别的脚本在读）。
  const CHANNEL_NOTES_FILE = join(dir, '通道备注.json')
  // 哨兵会话型任务的**基线**（巡检拿它比，查「被删/被停/被改」）
  const ownBaselineFile = join(dir, '哨兵会话任务基线.json')
  // 任务名对照表：历史脚本的中文名 / 旧英文名 / 职责描述
  // （建哨兵任务时选「这是哪个脚本的活」，用它自动带出时刻和职责）
  const nameMapFile = join(dir, '任务名对照.json')
  // 哨兵任务默认在哪个工作区执行
  const ownTaskCwd = String(config.taskCwd || '').trim() || '<WORKSPACE_ROOT>/管理'
  // 调度器轮询间隔（毫秒）
  const DISPATCH_POLL_MS = 20000

  /**
   * 怎么认出「哪些任务归哨兵管」。
   *
   * ⚠️ 2026-10-19 改：原来是「任务名以 Touzhen/GBrain/Sentinel 等英文前缀开头」，
   * boss决定以后任务全用中文名——那样旧规则会一条都匹配不上，列表直接变空。
   *
   * 现在改成「根目录任务 减 软件自带 减 长期保活」，规则分两层：
   *
   *   ① 软件自带的（Edge/WPS/Adobe/NVIDIA/QQ浏览器/BrowserSkill）→ 名字挡掉
   *   ② **长期保活的不归哨兵管**（boss 2026-10-19 定）：
   *      这类任务不是「到点跑一次」，而是「一直挂着、挂了就拉起」——
   *      看门狗、端口转发、工作台保活、期权监控守护都属于这类。
   *      它们归「系统监控」那套管，哨兵只看到点执行的定时任务。
   *      判定用触发方式，不写死名字：带重复间隔（PT5M/PT15M 这种）、
   *      或登录/开机触发的，都算保活。
   *
   * 这样以后加中文任务不用回来改名单，新加的保活任务也会自动排除。
   */
  const EXCLUDE_NAMES = [
    'Adobe Pop-up Blocker',
    'Launch Adobe CCXProcess',
    'MicrosoftEdgeUpdateBrowserReplacementTask',
    'MicrosoftEdgeUpdateTaskMachineCore',
    'MicrosoftEdgeUpdateTaskMachineUA',
    'NVIDIA App SelfUpdate_{B2FE1952-0186-46C3-BAEC-A80AA35AC5B8}',
    'QQBrowser Updater Task',
    'QQBrowser Updater Task(Core)',
    'WpsUpdateLogonTask_Administrator',
    'WpsUpdateTask_Administrator',
    'WpsWakeWnsLogonTask',
    'BrowserSkill-Daemon-HealthCheck',
    'BrowserSkill-Daemon-Logon',
  ]

  const prefixes = Array.isArray(config.taskPrefixes) && config.taskPrefixes.length
    ? config.taskPrefixes
    : ['Touzhen', 'GBrain', 'gbrain', 'SessionReview', 'DshPhoneProxy', 'DshWecomBot', 'Sentinel']

  /**
   * 模型归一成「渠道 + 模型」一条记录。
   *
   * boss 2026-10-20 提的：「备用模型里面要放渠道跟模型，不要光放模型」。
   * 所以 id 用 `渠道::模型` 拼起来，界面上显示成「渠道 / 模型」，
   * 光看模型名认不出是哪条线路来的（deepseek-flash 在好几家都有）。
   */
  function normalizeModelRef(v) {
    if (v === null || v === undefined) return null
    if (typeof v === 'string') {
      const s = v.trim()
      if (!s) return null
      // 下拉框的 value 就是 `渠道::模型` 拼的，这里要还原出渠道
      const sep = s.indexOf('::')
      if (sep > 0) {
        const provider = s.slice(0, sep)
        const model = s.slice(sep + 2).trim()
        if (!model) return null
        return {
          id: s, provider, providerName: provider, model, name: model,
          label: provider + ' / ' + model,
        }
      }
      // 老写法只有一个模型名：渠道未知，但先留着，别把已有配置弄丢
      return { id: s, provider: '', providerName: '', model: s, name: s, label: s }
    }
    if (typeof v !== 'object') return null
    const provider = String(v.provider ?? '').trim()
    const model = String(v.model ?? v.id ?? '').trim()
    if (!model) return null
    const providerName = String(v.providerName ?? provider).trim()
    const name = String(v.name ?? model).trim() || model
    return {
      id: provider ? provider + '::' + model : model,
      provider,
      providerName,
      model,
      name,
      label: providerName ? providerName + ' / ' + name : name,
    }
  }

  /**
   * 模型清单（渠道 + 模型）。
   *
   * 2026-10-20 重查过来源，改成直接问 DSH 运行时的 llm 服务：
   *   listProviders()      → 现在挂着哪些渠道
   *   listModels(渠道)      → 这个渠道下现在有哪些模型
   * 这是权威的活数据：渠道撤了、模型下线了，这里立刻跟着变。
   *
   * 运行时服务读不到时（服务没起来/接口变了），退回读本机配置 + 会话历史，
   * 宁可少列几个，也不能让整个下拉框空掉。
   */
  async function listModels() {
    const found = new Map()   // id -> 模型记录

    const add = (provider, providerName, model, name) => {
      if (!model) return
      const rec = normalizeModelRef({
        provider, providerName, model, name,
      })
      if (!rec) return
      if (!found.has(rec.id)) found.set(rec.id, rec)
    }

    // ── ① 运行时 llm 服务（权威，优先）──
    let liveCount = 0
    try {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : (ctx.llm || null)
      if (llm) {
        const providers = llm.listProviders() || []
        for (const p of providers) {
          let ms = []
          try { ms = (await llm.listModels(p.id)) || [] } catch { ms = [] }
          for (const m of ms) {
            add(p.id, p.name || p.id, m.id, m.name)
            liveCount++
          }
        }
      }
    } catch { /* 运行时读不到就退回文件来源 */ }

    // ── ② 兜底：主配置里的 providers ──
    if (!liveCount) {
      const patchFile = String(config.patchFile || '').trim()
        || join(process.env.USERPROFILE || process.env.HOME || '',
                '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
      try {
        const yml = readFileSync(patchFile, 'utf8')
        let curProvider = ''
        let inProviders = false
        let inModels = false
        for (const line of yml.split('\n')) {
          if (/^\s*providers:\s*$/.test(line)) { inProviders = true; inModels = false; continue }
          if (inProviders && /^[A-Za-z-]/.test(line)) { inProviders = false; inModels = false; continue }
          if (!inProviders) continue
          const pm = line.match(/^\s{6}([A-Za-z0-9_-]+):\s*$/)
          if (pm) { curProvider = pm[1]; inModels = false; continue }
          if (/^\s*models:\s*$/.test(line)) { inModels = true; continue }
          if (inModels) {
            // 见到 "- id: xxx" 就收。不做缩进判断——
            // 2026-10-19 实测踩坑：第一个 `- id:` 在 10 空格，属性行在 12 空格，
            // 若用「缩进>=8 就是属性行」判断，第二个 `- id:` 会被误判成属性而漏掉。
            const mid = line.match(/-\s*id:\s*([A-Za-z0-9._\/-]+)/)
            if (mid) add(curProvider, curProvider, mid[1], mid[1])
          }
        }
      } catch { /* 配置读不到就用会话历史兜 */ }
    }

    // ── ③ 兜底：会话缓存里真实用过的（渠道 + 模型一起扒）──
    if (!liveCount) {
      try {
        const sessDir = join(process.env.USERPROFILE || process.env.HOME || '',
                            '.dsh', 'storages', 'session_projcache', 'sessions')
        if (existsSync(sessDir)) {
          for (const fn of readdirSync(sessDir)) {
            if (!fn.endsWith('.json')) continue
            try {
              const raw = readFileSync(join(sessDir, fn), 'utf8')
              // 扒「渠道 + 模型」成对出现的记录：模型光有名字认不出线路
              for (const mm of raw.matchAll(/"provider"\s*:\s*"([^"]{1,60})"\s*,\s*"model"\s*:\s*"([^"]{1,80})"/g)) {
                add(mm[1], mm[1], mm[2], mm[2])
              }
            } catch { /* 单个文件读坏不影响其它 */ }
          }
        }
      } catch { /* 会话目录读不到就算了 */ }
    }

    // 默认模型：运行时的 agentDefaultModel 说了算
    let defProvider = ''
    let defModel = ''
    try {
      const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : (ctx.agentDefaultModel || null)
      const sel = adm?.currentSelection?.()
      if (sel) {
        defProvider = String(sel.provider ?? sel.providerId ?? '').trim()
        defModel = String(sel.model ?? sel.modelId ?? '').trim()
      }
    } catch { /* 取不到就靠配置里的标记 */ }
    if (!defModel) {
      try {
        const patchFile = join(process.env.USERPROFILE || process.env.HOME || '',
                              '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
        const yml = readFileSync(patchFile, 'utf8')
        const dm = yml.match(/agent-default-model[\s\S]{0,400}?\bmodel:\s*([A-Za-z0-9._\/-]+)/)
        if (dm) defModel = dm[1]
      } catch { /* 没有就算了 */ }
    }

    const list = [...found.values()]
    for (const m of list) {
      if (defModel && m.model === defModel
        && (!defProvider || !m.provider || m.provider === defProvider)) {
        m.isDefault = true
      }
    }
    // 默认的排最前，其余按「渠道 + 模型」字母序
    list.sort((a, b) => {
      if (a.isDefault && !b.isDefault) return -1
      if (!a.isDefault && b.isDefault) return 1
      return a.label.localeCompare(b.label)
    })
    return list
  }

  /**
   * 把前端传来的模型值解析成完整的一条「渠道 + 模型」记录。
   *
   * 下拉框的 value 是 `渠道::模型`，渠道的**显示名**（比如 OpenAI Compatible）
   * 要从运行时的清单里补回来——不然存下来的就只有个渠道代号。
   */
  async function resolveModelRef(v) {
    const rec = normalizeModelRef(v)
    if (!rec) return null
    if (rec.provider && rec.providerName === rec.provider) {
      try {
        const list = await listModels()
        const hit = list.find((m) => m.id === rec.id)
        if (hit) {
          rec.providerName = hit.providerName
          rec.name = hit.name
          rec.label = hit.label
        }
      } catch { /* 补不上就用渠道代号当名字，不影响功能 */ }
    }
    return rec
  }

  function readJson(file) {
    try {
      // ⚠️ 2026-12-01 加：去 BOM 容错。实测事故：16:12 有人（疑 PowerShell
      //   Set-Content/Out-File -Encoding UTF8，PS5.1 会写 BOM）把 哨兵任务.json
      //   写回时带上了 3 字节 BOM ⇒ JSON.parse 直接失败 ⇒ readOwnTasks 返回空
      //   ⇒ 「哨兵任务」页空白（数据其实一条没丢）。Node 的 readFileSync('utf8')
      //   保留 BOM 字符，JSON.parse 不认 ⇒ 这里先剥掉再 parse，带不带 BOM 都读得出来。
      return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    } catch {
      return null
    }
  }

  // ── 待办事项（boss 2026-10-24 09:43 拍板）──────────────────────────
  //
  // 【为什么台账放在管理的交付物目录、而不是哨兵自己目录下】
  //   因为 `todo_bridge.py`（10-20 boss定的「待办事项插件」适配层）
  //   和 skill `task-duration-guard` 里写好的「加进待办怎么落」，
  //   **都已经指向这个文件**（`日志\交付物\todo_pending_queue.jsonl`）。
  //   ⇒ 换地方 = 改两处既有约定 = 制造分叉。**唯一真相源，就用这一个。**
  const TODO_QUEUE_FILE = '<WORKSPACE_ROOT>\\管理\\日志\\交付物\\todo_pending_queue.jsonl'

  /**
   * 读待办台账。
   *
   * ⚠️ 为什么逐行 JSON.parse 而不是整体 JSON.parse：
   *   这文件是**追加型 jsonl**，历史上可能有一行坏（实测见过：
   *   编码坏掉的一行会让整体 parse 直接失败 ⇒ **整个台账读不出来**）。
   *   ⇒ 逐行解析、坏行跳过，**一行坏不影响其余**（跟对话日志那套同理）。
   */
  function readTodoQueue() {
    const rows = []
    let raw = ''
    try {
      raw = readFileSync(TODO_QUEUE_FILE, 'utf8')
    } catch {
      return rows
    }
    for (const line of raw.split('\n')) {
      const s = line.trim()
      if (!s) continue
      try {
        const o = JSON.parse(s)
        if (o && typeof o === 'object') rows.push(o)
      } catch {
        // 坏行跳过（不因为一行坏就丢掉整个台账）
      }
    }
    return rows
  }

  /** 把待办数组写回台账（原子替换：先写临时文件再 replace）。 */
  function writeTodoQueue(rows) {
    const tmp = TODO_QUEUE_FILE + '.tmp-' + process.pid
    const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')
    writeFileSync(tmp, body, 'utf8')
    // ⚠️ 用 rename 不用 copyFile：copyFile 到已存在文件在 Windows 上会失败。
    renameSync(tmp, TODO_QUEUE_FILE)
  }

  /**
   * 待办台账的**跨进程文件锁**（Node 原生，无第三方依赖）。
   *
   * ⚠️ 为什么必须有（boss 2026-10-24 09:43 的功能，落地时才发现）：
   *   这份台账会被**多个会话同时写**（白天 8 条会话并行）。
   *   「读全部 → 改 → 原子替换」在并发下**必丢**（后写的把先写的整段覆盖掉）
   *   —— 与 10-23 晚「对话日志被别的会话覆盖掉」是同一类事故。
   *
   * ⚠️ 为什么用 `openSync(lock, 'wx')`：
   *   Node 没有 msvcrt（实测 `require('msvcrt')` 报 MODULE_NOT_FOUND），
   *   而 `wx` = 排他创建 ⇒ 第二个进程会拿到 EEXIST ⇒ 天然的跨进程互斥。
   *   **已实测真并发**：一个进程 GOT、另一个 LOCKED ⇒ 互斥生效。
   *
   * ⚠️ 锁的粒度＝**整个台账**（粗粒度）：待办量小（几十条），
   *   粗粒度最简单、最不容易出错 ⇒ 不做细粒度。
   */
  const TODO_LOCK_FILE = TODO_QUEUE_FILE + '.lock'
  const TODO_LOCK_WAIT_MS = 15000
  const TODO_LOCK_STALE_MS = 60000

  /** 尝试拿锁；拿不到返回 null。 */
  function tryTodoLock() {
    try {
      const fd = openSync(TODO_LOCK_FILE, 'wx')
      // 写上持有者信息（便于排查是谁占着）
      try { writeFileSync(fd, String(process.pid) + ' ' + new Date().toISOString()) } catch { /* 写不进去也不影响锁 */ }
      return fd
    } catch (e) {
      if (e && (e.code === 'EEXIST' || e.code === 'EPERM' || e.code === 'EACCES')) return null
      // 别的错（比如目录不存在）⇒ 当成拿不到
      return null
    }
  }

  /** 锁是不是放太久没释放（进程被强杀时的残留）。 */
  function todoLockIsStale() {
    try {
      const st = statSync(TODO_LOCK_FILE)
      return (Date.now() - st.mtimeMs) > TODO_LOCK_STALE_MS
    } catch {
      return true
    }
  }

  /**
   * 拿锁 → 干完 → 放锁。
   *
   * ⚠️ **锁内必须重新读最新**（不能拿锁前的快照写回去）——
   *   这是 10-23 boss定的那个坑（「只加锁会丢」的根因）。
   * @param {Function} fn 同步函数；在**锁内**执行，返回值原样传出
   */
  function withTodoLock(fn) {
    const deadline = Date.now() + TODO_LOCK_WAIT_MS
    let fd = null
    while (!fd) {
      fd = tryTodoLock()
      if (fd) break
      // 锁是残留的（有人被强杀）⇒ 清掉重试
      if (todoLockIsStale()) {
        try { unlinkSync(TODO_LOCK_FILE) } catch { /* 清不掉就等下一轮 */ }
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error('待办台账正被别人写（等了 ' + Math.round(TODO_LOCK_WAIT_MS / 1000)
          + ' 秒还没拿到锁）—— 稍后重试')
      }
      // 同步等 50ms（Node 单线程，用同步 sleep 不阻塞事件循环更简单可靠）
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
    try {
      return fn()          // ← fn 内部**必须重新读最新**
    } finally {
      try { closeSync(fd) } catch { /* 关不上也要把锁文件删了 */ }
      try { unlinkSync(TODO_LOCK_FILE) } catch { /* 已被别人清掉 */ }
    }
  }

  /**
   * 待办状态的枚举（boss 09:43 拍板的三种动作）。
   *
   * ⚠️ `done` 的语义（boss原话「如果一件事做完了，自动就把它消除掉」）：
   *   **列表里消失，但台账里留着记录**（status=done）——
   *   ① boss的体感＝"点完成它就没了"；② 万一点错了还能改回来。
   *   **不能一按就物理删行**（不可逆；boss 10-21 22:45「不能点开之后就无法取消」）。
   */
  const TODO_STATUS = ['pending', 'done', 'shelved', 'deleted']

  /**
   * 象限（boss 09:43 拍板「页面里按四象限来排序」）。
   *
   * ⚠️ 象限**不硬编进台账**，而是**按 urgent/important 两个轴现算** ——
   *   boss改主意时只要改两个布尔，**历史条目不用重写**。
   *   `kind='queue'`（有时限待办）恒定落象限 II：有时限＝紧急；长活挂起＝当前不重要不紧急。
   */
  function todoQuadrant(t) {
    const kind = String(t.kind || 'decide')
    if (kind === 'queue') return 'II'
    const urgent = t.urgent === true
    const important = t.important === true
    if (urgent && important) return 'I'
    if (urgent && !important) return 'II'
    if (!urgent && important) return 'III'
    return 'IV'
  }

  const QUADRANT_NAMES = {
    I: '象限 I · 紧急且重要',
    II: '象限 II · 紧急不重要',
    III: '象限 III · 重要不紧急',
    IV: '象限 IV · 不重要不紧急',
  }

  /**
   * 待办归属工作区（2026-11-24 boss：在时间前加一列）。
   *
   * 优先用条目自己记下的 workspace；老条目没这个字段时，只从详情里的
   * 实际目录反推一级工作区（跟任务/历史页同一个 workspaceNameOf 口径）。
   * 找不到目录凭据就留空，界面显示「未标」，不靠标题猜项目。
   */
  function todoWorkspaceOf(t) {
    const own = String((t && t.workspace) || '').trim()
    if (own) return own
    const text = [t && t.detail, t && t.desc].filter(Boolean).join('\n')
    const m = text.match(/[A-Za-z]:[\\\/]deepseek[\\\/](研究|管理|生活事情)(?:[\\\/]|\b)/)
    if (m) return m[1]
    // 老自动扫描条目只有「出处：对话日志_xxx」和主题，没有完整目录。
    // 只认主题里已经写明的「口径：研究/管理/生活事情」，不凭标题猜。
    const scope = text.match(/口径[：:]\s*(研究|管理|生活事情)/)
    if (scope) return scope[1]
    // 另一段明确写着「期权流程 SOP 化」的，就是研究的期权事项。
    return /期权流程正式\s*SOP\s*化|期权流程\s*SOP\s*化/.test(text) ? '研究' : ''
  }

  /**
   * 待办列表（页面用）：按象限分组 + 组内三层排序。
   *
   * 三层排序（boss 2026-10-23 定的规矩，**不另发明**）：
   *   ① 超期未处理最上 ② 未看次之 ③ 已完成沉底（不删）
   * 同层按时间倒序。
   */
  function listTodos(opts) {
    const includeDone = opts && opts.includeDone === true
    const all = readTodoQueue()
    // ✅ 只有 status='pending' 的进待办池；done/shelved/deleted 不显示
    //    （boss 09:43：「做完了自动就把它消除掉」）。
    const live = all.filter((t) => {
      const st = String(t.status || 'pending')
      if (includeDone) return st !== 'deleted'
      return st === 'pending'
    })
    const now = Date.now()
    const withQ = live.map((t) => {
      const due = Date.parse(t.dueAt || '')
      const overdue = Number.isFinite(due) && due < now
      const created = Number(t.ts) || 0
      return { ...t, workspace: todoWorkspaceOf(t), quadrant: todoQuadrant(t), overdue, created }
    })
    // 组内排序：超期未处理(0) → 未看(1) → 其余(2)；同层时间倒序
    withQ.sort((a, b) => {
      const rank = (x) => (x.overdue ? 0 : 1)
      const ra = rank(a); const rb = rank(b)
      if (ra !== rb) return ra - rb
      return (Number(b.created) || 0) - (Number(a.created) || 0)
    })
    // 象限分组
    const groups = []
    for (const q of ['I', 'II', 'III', 'IV']) {
      const items = withQ.filter((t) => t.quadrant === q)
      if (!items.length) continue
      groups.push({ quadrant: q, name: QUADRANT_NAMES[q], items })
    }
    const doneCount = all.filter((t) => String(t.status || '') === 'done').length
    return {
      groups,
      doneCount,
      total: live.length,
      // ⚠️ boss 09:43：「按四象限来排序」⇒ 象限 I 排最上
      quadrantOrder: ['I', 'II', 'III', 'IV'],
    }
  }

  /**
   * 改一条待办的状态（boss 09:43：「悬浮窗的设置状态可以改」）。
   *
   * ⚠️ 并发安全：**拿锁 → 锁内重读最新 → 改 → 放锁**（`withTodoLock`）。
   *   少了「锁内重读」这一步，光有锁照样会丢（10-23 boss定的坑）。
   */
  function setTodoStatus(id, status, extra) {
    const st = String(status || '')
    if (!TODO_STATUS.includes(st)) {
      return { ok: false, error: '状态不对：' + st }
    }
    return withTodoLock(() => {
      const rows = readTodoQueue()          // ← 锁内重读最新（关键）
      let hit = null
      for (const r of rows) {
        if (String(r.id || '') === String(id || '')) { hit = r; break }
      }
      if (!hit) return { ok: false, error: '找不到这一条待办' }
      hit.status = st
      hit.updatedAt = new Date().toISOString()
      if (extra && typeof extra === 'object') {
        for (const k of Object.keys(extra)) {
          if (k === 'id' || k === 'status') continue
          hit[k] = extra[k]
        }
      }
      writeTodoQueue(rows)
      return { ok: true, item: hit }
    })
  }

  /** 加一条待办。 */
  function addTodo(item) {
    const title = String((item && item.title) || '').trim()
    if (!title) return { ok: false, error: '标题不能空' }
    return withTodoLock(() => {
      const rows = readTodoQueue()          // ← 锁内重读最新
      const now = Date.now()
      const rec = {
        id: 'td-' + now + '-' + Math.floor(Math.random() * 1000),
        ts: now,
        createdAt: new Date(now).toISOString(),
        title,
        desc: String((item && item.desc) || ''),
        detail: String((item && item.detail) || ''),
        meta: (item && item.meta) || {},
        status: 'pending',
        kind: String((item && item.kind) || 'decide'),
        urgent: (item && item.urgent === true),
        important: (item && item.important === true),
        source: String((item && item.source) || 'sentinel'),
        // 2026-11-24：新待办也记归属；没传则从详情里的实际目录识别。
        workspace: todoWorkspaceOf({ ...item, status: undefined }),
      }
      if (item && item.dueAt) rec.dueAt = String(item.dueAt)
      rows.push(rec)
      writeTodoQueue(rows)
      return { ok: true, item: rec }
    })
  }

  function mtimeMs(file) {
    try {
      return statSync(file).mtimeMs
    } catch {
      return 0
    }
  }

  /** 时间戳 → 'yyyy-MM-dd HH:mm:ss'（本地时区）。 */
  function fmtLocal(ms) {
    if (!ms) return ''
    const d = new Date(ms)
    const p = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  }

  // ── 哨兵自己的任务（boss 2026-10-20 定）────────────────────────────
  //
  // 一句话：**任务 = 一段固定提示词，到点开一个新会话重跑一遍。**
  //
  // 为什么不用 DSH 自带的定时器（2026-10-20 查实）：
  //   DSH 的 schedule.json 有两个硬约束——
  //     ① 每条任务必须绑一个会话（sessionId 必填）；
  //     ② 没有隐藏开关，建了就一定出现在 DSH 的「自动化任务」页。
  //   boss要的是「任务只存在于哨兵系统里」，所以我们自己存、自己调度，
  //   **绝不往 DSH 的 schedule.json 里写任何东西**（实测：建了也不会出现）。
  //
  // 每次执行 = 新开一个会话 = 「相当于重新开了一个窗口来执行」。

  /**
   * 哨兵任务清单读不到时置位：**写侧据此拒绝写**。
   *   （11-06 00:16:46 事故：清单文件被写坏 → 读侧当空 → 写侧把空清单写回生产
   *    ⇒ 41 条任务一次性蒸发。这个标志就是那道闸。）
   */
  let _ownTasksUnreadable = false

  function readOwnTasks() {
    const d = readJson(ownTasksFile)
    if (Array.isArray(d)) { _ownTasksUnreadable = false; return d }
    if (d && Array.isArray(d.items)) { _ownTasksUnreadable = false; return d.items }
    // ⚠️ 2026-11-06 01:0x：读不到（文件坏 / 被占用 / 被写坏）时**记一笔**。
    //   老的写法是默默返回空清单 ⇒ 调用方以为「任务没了」，写侧又把空清单写回生产。
    //   现在：读侧照样返回空（不打断调度循环），但**写侧会拒绝写**（见 writeOwnTasks）。
    _ownTasksUnreadable = true
    console.warn('[sentinel][清单读不到] ' + ownTasksFile
      + ' ⇒ 本轮不派发；写侧已上锁（不会把空清单写回生产）')
    return []
  }

  // ── ⚡ 合集（boss 2026-11-03：把相关任务放一起方便查询；支持手动编辑/新建/改名/增删任务）──
  //   存储在 合集.json：{ updatedAt, collections: [ { id, name, taskIds: [] } ] }
  //   任务若不在任何合集的 taskIds 里 ⇒ 前端留一级平铺（没合集的按老方式放）。
  const COLLECTIONS_FILE = join(dir, '合集.json')

  // ⚡ 合集配色板：每建一个合集自动配一色（颜色存进合集、跟合集走）。10 色轮换。
  const COLLECTION_COLORS = ['#2563eb', '#0d9458', '#e8862c', '#8b5cf6', '#0891b2', '#f43146', '#a16207', '#db2777', '#059669', '#7c3aed']
  /** 给第 index 个合集自动配一色（轮换色板）。 */
  function collectionColorAt(i) { return COLLECTION_COLORS[((i % COLLECTION_COLORS.length) + COLLECTION_COLORS.length) % COLLECTION_COLORS.length] }

  /** 按任务名关键词给系统打标签（播种用；规则与前端 systemOfTask 同一份口径）。'' = 不进任何系统。 */
  function systemOfTaskSeed(title) {
    const name = String(title || '')
    const has = (s) => name.indexOf(s) >= 0
    if (has('晨报')) return '晨报系统'
    if (has('缠论')) return '缠论系统'
    if (has('期权')) return '期权系统'
    if (has('产业链')) return '产业链系统'
    if (has('数据库') || has('备份治理')) return '数据库系统'
    if (has('GBrain') || has('做梦') || has('语义探针')) return 'GBrain 与记忆'
    if (has('哨兵') || has('定时任务存活') || has('路径体检')) return '哨兵内务'
    return ''
  }
  const SEED_ORDER = ['晨报系统', '缠论系统', '期权系统', '产业链系统', '数据库系统', 'GBrain 与记忆', '哨兵内务']

  /** 读合集；文件不存在 ⇒ 按 systemOfTaskSeed 播种 7 个系统（用当前哨兵任务真身填 taskIds）。 */
  function readCollections() {
    const d = readJson(COLLECTIONS_FILE)
    if (d && Array.isArray(d.collections)) {
      // ⚡ 旧数据/缺 color 的合集：按索引自动补配一色（每建一个自动配色的迁移逻辑）
      let changed = false
      d.collections.forEach((c, i) => {
        if (!c.color) { c.color = collectionColorAt(i); changed = true }
      })
      if (changed) { try { writeCollections(d.collections) } catch { /* 补配写不上就先返回内存版 */ } }
      return d.collections
    }
    // 播种：用当前任务真身按关键词归到 7 个系统（每个播种合集自动配一色）
    const tasks = readOwnTasks()
    const byName = new Map()
    for (const t of tasks) {
      const g = systemOfTaskSeed(t.title || t.id)
      if (!g) continue
      if (!byName.has(g)) byName.set(g, [])
      byName.get(g).push(String(t.id))
    }
    const collections = SEED_ORDER.filter((g) => byName.has(g)).map((g, i) => ({
      id: 'col-' + (i + 1),
      name: g,
      color: collectionColorAt(i),
      taskIds: byName.get(g),
    }))
    try { writeCollections(collections) } catch { /* 播种写不上就先返回内存版 */ }
    return collections
  }

  /** 写合集（原子单写：tmp → rename，同 writeTodoQueue 那套，避免写坏）。 */
  function writeCollections(collections) {
    const tmp = COLLECTIONS_FILE + '.tmp-' + process.pid
    const payload = JSON.stringify({ updatedAt: fmtLocal(Date.now()), collections }, null, 2) + '\n'
    writeFileSync(tmp, payload, 'utf8')
    try { renameSync(tmp, COLLECTIONS_FILE) } catch {
      try { unlinkSync(COLLECTIONS_FILE) } catch { }
      writeFileSync(COLLECTIONS_FILE, payload, 'utf8')
      try { unlinkSync(tmp) } catch { }
    }
  }

  /** 任务在不在某个合集里（前端用它判断「没合集的留一级平铺」）。 */
  function taskInAnyCollection(taskId, collections) {
    const id = String(taskId || '')
    return collections.some((c) => (c.taskIds || []).some((x) => String(x) === id))
  }

  /**
   * 历史脚本清单（中文名 / 旧英文名 / 职责）。
   *
   * 干什么用（boss 2026-10-20 定）：
   *   哨兵任务跟脚本是**映射关系**——「这个任务是哪个脚本的活」。
   *   建任务时选一个来源脚本，**时刻和职责自动带出来**，不用手填两遍。
   *
   * 数据从哪来：`任务名对照.json`（26 条，历史上归哨兵管过的全部）。
   * ⚠️ 时刻不在这份文件里，在回收站的 XML 里（StartBoundary）；
   *    但那份 XML 30 天后就过期了，所以时刻**只作为参考带出来**，
   *    真正建任务时以手填/选的为准。
   */
  function readNameMap() {
    const d = readJson(nameMapFile)
    if (!d || typeof d !== 'object') return []
    return Object.entries(d).map(([cn, v]) => ({
      name: cn,
      old: String(v?.old || ''),
      role: String(v?.role || ''),
    }))
  }

  /**
   * 写哨兵任务清单（**合并写**，2026-10-21 加·修并发覆盖）。
   *
   * 为什么改（真实事故，2026-10-21 11:39）：
   *   原来这里是「全量覆盖写」——把内存里的 items 整个盖到磁盘上。
   *   而 items 是**读文件那一刻**的快照。任何一个会话在这之后改了任务表
   *   （建任务/改时刻/删任务/记账），它手里那份旧快照一写回去，
   *   **别人的改动就被无声抹掉**。
   *   11:39 实测：另一条会话只是「查」了任务清单（只读操作），
   *   但之后插件的写回把内存旧版本盖了上去 → 连带删掉刚建的测试任务、
   *   还把刚改过的财务时刻改回旧值。**没有报错、没有痕迹**。
   *
   * 现在的做法（**只认显式声明**，合并写）：
   *   写回前**重读磁盘**，只改调用方**明确说**要改的部分：
   *     · `patches`     → 只把这些 id 的这些字段写到磁盘那条上，其余字段一律保持磁盘版
   *     · `additions`   → 只新增这些条目
   *     · `removedIds`  → 只删这些 id
   *   **不做「内存 vs 磁盘不同就算改动」的推断** ——
   *   那个推断是错的：别人的新值在磁盘上、我的内存快照里是旧的，
   *   一比就成「差异」，一写就又盖回去（离线自测场景①直接报失败）。
   *   也不做「内存里有、磁盘上没有 = 新增」的推断（那正是 11:39 删掉别人新建任务的根因），
   *   更不做「内存里没有 = 删除」的推断（会误删）。
   *
   * 为什么不做文件锁：两个会话可能长时间各持一份内存快照，
   *   加锁只能防同时写，防不了「先后写」。只认显式声明才是根治。
   *
   * @param {Array} items      本次要写的任务数组（**只作参考，不整份盖上去**）
   * @param {Object} [opts]
   * @param {string[]} [opts.removedIds] 本次明确要删除的任务 id
   * @param {Object} [opts.patches] 精确补丁：{ [id]: {字段: 新值} }
   *        —— 只把这些字段写到磁盘对应那条上，**其余字段一律保持磁盘版**。
   *        派发器用它记账（只改 lastRunDate/lastSlot 等几个字段），
   *        避免把「20 秒前的旧快照」当成改动盖回去。
   */
  function writeOwnTasks(items, opts) {
    const removed = new Set((opts && opts.removedIds) || [])
    const patches = (opts && opts.patches) || null
    const additions = (opts && opts.additions) || null
    try {
      // ① 重读磁盘（拿最新的那份）
      let diskItems = []
      let diskReadOk = false
      try {
        const raw = readJson(ownTasksFile)
        if (raw && Array.isArray(raw.items)) { diskItems = raw.items; diskReadOk = true }
      } catch { /* 磁盘读不到就当空 —— 下面会拦住 */ }
      // ⛔⛔ 2026-11-06 01:0x 加（11-06 00:16:46 事故的闸门）：
      //   磁盘清单**读不到**（文件被写坏 / 被占用 / 格式错）时，**拒绝写**。
      //   老的写法：读不到 → diskItems=[] → 接着把 patches 写出去 ⇒ **生产清单被清空**
      //   ⇒ 41 条任务一次性蒸发（且不可逆）。
      //   现在：读不到就抛错，**一个字节都不写**（旧文件原样留着，人能看见、能救）。
      //   —— 宁可「这一笔没记上」，也不能「把清单写空」。
      if (!diskReadOk) {
        throw new Error('哨兵任务清单读不到（' + ownTasksFile
          + '）⇒ 拒绝写入（防止把空清单写回生产；旧文件原样保留）')
      }

      const byId = new Map()
      for (const d of diskItems) byId.set(String(d.id), d)

      // ② 打补丁：只写调用方**明确声明**要改的字段，其余一律保持磁盘版
      if (patches) {
        for (const [id, fields] of Object.entries(patches)) {
          const d = byId.get(String(id))
          if (!d) continue
          Object.assign(d, fields)
        }
      }

      // ③ 新增：调用方明确说「这是新加的」才加
      //    （**不靠「内存里有、磁盘上没有」来推断** —— 那正是 11:39 事故的根因：
      //      内存是旧快照，别人新加的任务在磁盘上有、在我的内存里没有，
      //      我一写回就被当成「删除」抹掉）
      if (additions) {
        for (const a of additions) {
          if (!a || !a.id) continue
          if (byId.has(String(a.id))) continue
          diskItems.push(a)
          byId.set(String(a.id), a)
        }
      }

      // ④ 删除：只有显式声明才删
      if (removed.size) {
        diskItems = diskItems.filter((t) => !removed.has(String(t.id)))
      }

      // ⚡ A5（性能优化·2026-11-03）：改成**原子单写**。
      //   原来：writeFileSync(tmp) → unlinkSync(正式文件) → writeFileSync(正式文件) → unlinkSync(tmp)
      //     ⇒ 同一份 114KB **序列化后写两遍**（10-21 并发事故留下来的双写），
      //        而且 unlink 掉正式文件到重写完成之间有**一个"文件不存在"的窗口**——
      //        这期间谁的 readJson 撞进来就会读到空 ⇒ 假"清单被清空"。
      //   现在：writeFileSync(tmp) → **renameSync(tmp, 正式)**。
      //     · 只写一遍（省一半 IO）；rename 在同一盘上是原子替换，**没有"文件不存在"的窗口**；
      //     · 这跟本文件 writeTodoQueue（L819-825）是同一套成熟做法，不是新造轮子。
      //     ⚠️ rename 覆盖已存在文件在 Windows 上**是可行的**（copyFile 才不行），
      //        原注释"先删怕覆盖失败"是多余的顾虑——todo 那条线早就这么跑了。
      const tmp = ownTasksFile + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 10)
      const payload = JSON.stringify({ updatedAt: fmtLocal(Date.now()), items: diskItems }, null, 2) + '\n'
      writeFileSync(tmp, payload, 'utf8')
      // ⚠️⚠️ 2026-11-06 01:0x 加：**写完先读回校验，合格才替换正式文件**。
      //   病根：writeFileSync 写到一半被系统 I/O 打断时，tmp 自己是半截的
      //   ⇒ 老写法直接 rename 上去 ⇒ **正式文件变半截**（11-06 00:16:46 实测）。
      //   ⇒ 现在：读回来能解析、条数对得上，才允许替换；不合格就删 tmp 并报错。
      let tmpOk = false
      try {
        const check = readJson(tmp)
        tmpOk = !!(check && Array.isArray(check.items) && check.items.length === diskItems.length)
      } catch { tmpOk = false }
      if (!tmpOk) {
        try { unlinkSync(tmp) } catch { /* 清不掉无所谓 */ }
        throw new Error('写哨兵任务清单失败：临时文件写完读回校验没过（多半是系统 I/O 打断）'
          + ' ⇒ 已丢弃临时文件，正式文件原样未动')
      }
      // ⚠️ rename 被拒时**不再「先删正式文件再直写」**（那条老兜底不是原子的：
      //   直写一半被打断 ⇒ 正式文件变半截 ⇒ 就是 11-06 00:16:46 这次的事故）。
      //   现在：重试 3 次（Windows 上常是文件被短暂占用）；仍失败就**保留旧文件**并报错。
      let renamed = false
      let renameErr = null
      for (let i = 0; i < 3 && !renamed; i++) {
        try { renameSync(tmp, ownTasksFile); renamed = true }
        catch (e) {
          renameErr = e
          if (i < 2) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150) } catch { /* 不支持就当没等 */ } }
        }
      }
      if (!renamed) {
        try { unlinkSync(tmp) } catch { /* 清不掉无所谓 */ }
        throw new Error('写哨兵任务清单失败：rename 连续 3 次被拒（'
          + String(renameErr?.message ?? renameErr ?? '未知') + '）'
          + ' ⇒ 正式文件原样未动（不做破坏性的直写）')
      }
      // ⚠️ 2026-10-24 11:5x 补：写**留痕**（原来只模型链写，任务清单不写）。
      //   闸门盯三个文件，判据统一是「有没有对应的界面留痕」⇒ 不写 ⇒ 假警报。
      //
      //   ⚠️⚠️ **source 必须区分「人改的」和「任务自己跑时写的」**：
      //   哨兵任务**每次跑完都会写这张表**（记 lastRunAt / running / runs 等）——
      //   那是**机器写的**，不是boss改配置。
      //   ⇒ 如果一律标 'ui' ⇒ 闸门永远看不到真问题（狼来了）；
      //      如果一律标 'runtime' ⇒ boss在界面上改任务也会被当成机器写的（漏报）。
      //   ⇒ 判据：**只有「boss在界面上动的那几个字段」才算 ui**；
      //      纯运行记录（lastRunAt / running / runs / lastError 等）一律 runtime。
      //      —— 调用方在**改了人可配的字段**时，用 global.__sentinelWriteSource='ui' 包住。
      try {
        const who = global.__sentinelWriteSource || 'runtime'
        const changedIds = Object.keys(patches || {})
        writeConfigTrace('哨兵任务.json', {
          source: who,
          changed: changedIds,
          added: (additions || []).map((a) => String(a && a.id || '')),
          removed: Array.from(removed),
        })
      } catch { /* 留痕失败不挡主流程 */ }
      return diskItems
    } catch (e) {
      throw new Error('写哨兵任务清单失败：' + String(e?.message ?? e))
    }
  }

  /**
   * 把基线里**某一条**同步成当前值（改任务时自动调用）。
   *
   * ⚠️ 2026-10-23 13:15 加（boss 13:06 指出「为什么我们在界面改了，巡检识别不了，应该是个 bug」）：
   *   **病根**：基线（`哨兵会话任务基线.json`）是**承诺书**，只在人手动跑
   *   `哨兵总账 own-baseline` 时才更新。⇒ **在界面上改了任务时刻，基线不跟着变**，
   *   巡检就报「时刻变了 18:30 → 15:10」——**每次都是假警报**。
   *   （实测：2026-10-22 编排改期改了 8 条，2026-10-23 09:00 巡检就报了；
   *     boss 13:06 拍板「日K更新我们已经改为 15:10」⇒ 那个变更**本来就对**，
   *     是基线没跟上 ⇒ 我的 bug。）
   *
   *   **修法**：**改任务的那一刻，就把基线里那一条同步掉**。
   *   ⇒ 巡检只报**没经界面改动**的变更（真·被人手改生产配置）——那才是它该抓的。
   *
   *   ⚠️ 边界（重要）：
   *   · 只同步**被改的那一条**，不重写整份基线（整份重写会把「真被人手改的」也洗白）。
   *   · 基线里**没有**这条（新建的任务）→ **不自动加**。
   *     为什么：基线的意义是「承诺书」，新增任务要人点头才进（否则「新增」这一项告警就没意义了）。
   *   · 基线文件读不到 → 静默跳过（不让基线问题挡住改任务这个主流程）。
   */
  function syncOwnBaselineEntry(taskId) {
    try {
      const raw = readFileSync(ownBaselineFile, 'utf8')
      const doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
      const items = doc && Array.isArray(doc.items) ? doc.items : null
      if (!items) return false
      const hit = items.find((x) => String(x.id || '') === String(taskId || ''))
      if (!hit) return false                      // 基线里没有这条 → 不自动加
      const own = readOwnTasks().find((t) => String(t.id || '') === String(taskId || ''))
      if (!own) return false
      // 只改「这条任务自己的字段」，其余条目一个都不动
      hit.at = String(own.at || '')
      hit.state = own.enabled === false ? 'Disabled' : 'Ready'
      hit.cmd = ownCommandOf(own)
      hit.cwd = String(own.cwd || '')
      hit.mode = ownModeOf(own)
      hit.mode_spec = ownModeSpecOf(own)
      doc.baseline_date = fmtLocal(Date.now())
      const tmp = ownBaselineFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8')
      try { unlinkSync(ownBaselineFile) } catch { /* Windows 上 rename 覆盖可能失败，先删 */ }
      writeFileSync(ownBaselineFile, JSON.stringify(doc, null, 2) + '\n', 'utf8')
      try { unlinkSync(tmp) } catch { /* 临时文件删不掉也无所谓 */ }
      return true
    } catch {
      return false                            // 基线读不到/写不了 → 静默跳过，不挡主流程
    }
  }

  /**
   * 把基线里**某一条**划掉（删除任务时自动调用）。
   *
   * ⚠️ 2026-11-11 加（boss 11-11 报「哨兵一直亮红灯」，选 B 重设基线后追问「以后删任务还会不会重复」
   *    查出来的洞）：**删除任务那一刻，基线没跟着划掉那一条**。
   *   病根：界面「删除任务」只从任务清单里删了，基线账还记着 ⇒ 巡检天天报「任务没了」= 红灯。
   *   对照：改时刻/停启用早就修好了（syncOwnBaselineEntry，10-23 加），**唯独删除漏了**。
   *   修法：删任务那一刻，把基线里那一条也划掉 ⇒ 账实相符，不误报。
   *   ⚠️ 边界（重要）：
   *     · 只划**被删的那一条**，其余条目一个不动。
   *     · 基线读不到 → 静默跳过（不挡删除主流程；那种情况本就该走 own-baseline 重设）。
   *     · **只覆盖「界面正常删除」这条路**。若任务是「被外部手段偷偷删掉的」（不是走这个接口），
   *       基线不划 ⇒ 巡检照报 ⇒ 那是巡检**该**抓的真故障，不屏蔽。
   */
  function removeOwnBaselineEntry(taskId) {
    try {
      const raw = readFileSync(ownBaselineFile, 'utf8')
      const doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
      const items = doc && Array.isArray(doc.items) ? doc.items : null
      if (!items) return false
      const kept = items.filter((x) => String(x.id || '') !== String(taskId || ''))
      if (kept.length === items.length) return false   // 基线里本来就没这条 → 无事可做
      doc.items = kept
      doc.count = kept.length
      doc.baseline_date = fmtLocal(Date.now())
      const tmp = ownBaselineFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8')
      try { unlinkSync(ownBaselineFile) } catch { /* Windows 上 rename 覆盖可能失败，先删 */ }
      writeFileSync(ownBaselineFile, JSON.stringify(doc, null, 2) + '\n', 'utf8')
      try { unlinkSync(tmp) } catch { /* 临时文件删不掉也无所谓 */ }
      return true
    } catch {
      return false                            // 基线读不到/写不了 → 静默跳过，不挡删除主流程
    }
  }

  /** 这条哨兵任务提示词里的命令（基线要比这个）。 */
  function ownCommandOf(t) {
    const prompt = String(t.prompt || '')
    if (!prompt.includes('```')) return ''
    try {
      const block = prompt.split('```')[1].trim()
      return block.split('\n')[0].trim() || ''
    } catch {
      return ''
    }
  }

  /** 这条哨兵任务的日期模式名。 */
  function ownModeOf(t) {
    return String(t.mode || 'daily')
  }

  /** 这条哨兵任务的日期模式参数（如 "months=1,4|monthDays=1"）。 */
  function ownModeSpecOf(t) {
    const parts = []
    if (Array.isArray(t.weekdays) && t.weekdays.length) parts.push('weekdays=' + t.weekdays.join(','))
    if (Array.isArray(t.months) && t.months.length) parts.push('months=' + t.months.join(','))
    if (Array.isArray(t.monthDays) && t.monthDays.length) parts.push('monthDays=' + t.monthDays.join(','))
    // ⚠️ 2026-11-06 加：「按月选日」的**年份**必须进指纹。
    //   漏了它 ⇒ boss把「每年都跑」改成「只跑 2026 年」，基线里存的规格一样 ⇒ 巡检一声不吭（假绿）。
    //   （跟 10-21「存了 weekdays 却没进基线」、10-24「onDate 没进基线」同一类坑。）
    if (t.year) parts.push('year=' + t.year)
    if (t.lunarMonth) parts.push('lunarMonth=' + t.lunarMonth)
    if (t.lunarDay) parts.push('lunarDay=' + t.lunarDay)
    // ⚠️ 2026-10-24 22:4x 加：「指定某一天」的日期**必须进指纹**。
    //   漏了它 ⇒ 基线里存的规格是空的、任务上是真的 ⇒ 巡检报「被改了」（假警）。
    //   （跟 10-21 那次「存了 weekdays 却没进基线」同一类坑。）
    if (t.onDate) parts.push('onDate=' + t.onDate)
    return parts.join('|')
  }

  /** 这条哨兵任务的下次运行时刻（本地时间 'yyyy-MM-dd HH:mm'）。已过点就顺延到明天。 */
  function nextRunOf(t) {
    return ownNextRun(t, new Date())
  }

  // 每条任务最多留这么多次运行记录（文件不会无限长）
  const MAX_RUNS = 50

  /**
   * 记一次运行流水（哨兵任务**自己的**历史）。
   *
   * 为什么得自己记：
   *   Windows 那边记的是**系统任务**的运行日志，
   *   哨兵任务是会话型任务（每次开一个新会话跑），Windows 那边压根没有它的记录。
   *   boss 2026-10-20 定：「历史完成里面应该只有哨兵任务的记录」——
   *   那这份流水就得由哨兵系统自己记，Windows 那套历史从那一页撤下来。
   *
   * 成功和失败**都记**：跑失败更要看，藏起来等于假绿。
   */
  function recordRun(t, ok, sessionId, error) {
    if (!t) return
    if (!Array.isArray(t.runs)) t.runs = []
    t.runs.push({
      at: fmtLocal(Date.now()),
      ok: ok === true,
      sessionId: String(sessionId || ''),
      error: String(error || ''),
    })
    // 只留最近 MAX_RUNS 条（从后面截）
    if (t.runs.length > MAX_RUNS) t.runs = t.runs.slice(-MAX_RUNS)
  }

  /**
   * 把带 `*` 的文件名模式翻成正则（用于产物足迹的通配匹配）。
   *
   * ⚠️ 2026-10-28 00:2x 加：产物文件名带时间戳/随机号是常态
   *   （备份 `..._20261027_213152.db`、告警 `alert_2026-10-27_50d5d4c0.md`），
   *   写死文件名判据永远对不上 ⇒ 假红。
   *
   * 规则：
   *   · `*`  ⇒ 匹配任意字符（**不含**路径分隔符）
   *   · `?`  ⇒ 匹配单个字符
   *   · 其它字符按字面量（正则里该转义的转义）
   */
  function globToRegExp(pattern) {
    let out = '^'
    for (const ch of String(pattern || '')) {
      if (ch === '*') out += '[^\\\\/]*'
      else if (ch === '?') out += '[^\\\\/]'
      else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
    out += '$'
    try { return new RegExp(out) } catch { return /$^/ }   // 匹配不上任何东西
  }

  /**
   * ⭐ **库内证据**判据（2026-10-28 00:4x 加）：有些活**只写库、不落文件**
   *   （公告TTL归档 / 数据库体检 / 路径体检 / 备份治理 都是这一类）。
   *   ⇒ 没有文件可查 ⇒ 只能查「库里的痕迹」。
   *
   * 任务表里可写 `expectDb`（数组），每项：
   *   { db: '<库文件绝对路径>', table: '<表名>', dateCol: '<日期列名>',
   *     min: <今天至少要有几行>, where: '<额外条件，可省>' }
   *   判据：**今天**这张表在这个日期列上**至少有 min 行** ⇒ 活干成了。
   *   ⚠️ 只读打开（mode=ro），**绝不写库**。
   *   ⚠️ 查不到（表不存在/列不存在/库打不开）⇒ **当没查到**（不算通过，
   *     也不误报成"坏了"——上层会报"判据没验出来"，跟"产物不在"区分开）。
   */
  function checkExpectedDb(t) {
    const spec = t?.expectDb
    if (!Array.isArray(spec) || spec.length === 0) return { ok: true, checked: 0, unverifiable: 0 }
    const today = todayStr()
    // ⚠️ 2026-10-28 00:5x：库里日期列有两种写法（`2026-10-28` 和 `20261028`），
    //   两种都要认 ⇒ 用「去分隔符后比前 8 位」的办法（跟库里的真实格式无关）。
    const todayDigits = today.replace(/-/g, '')
    const problems = []
    let checked = 0
    let unverifiable = 0
    for (const raw of spec) {
      const item = (raw && typeof raw === 'object') ? raw : {}
      const dbPath = String(item.db || '').trim()
      const table = String(item.table || '').trim()
      const dateCol = String(item.dateCol || '').trim()
      if (!dbPath || !table || !dateCol) continue
      checked++
      const min = Number(item.min || 1)
      let cnt = null
      let err = ''
      try {
        // ⛔ 2026-11-02 修（两个真 bug，boss拍板「按建议来」）：
        //   bug A：`require('node:sqlite')` 在本插件里报 `require is not defined`
        //     —— 本插件是 **ESM**（顶部 import ... from），ESM 上下文没有 `require`。
        //     修法：用 ESM 标准的 createRequire（node:module）造一个同步 require 去加载
        //     `node:sqlite`（本机 Node v24 实测 DatabaseSync 可用）。
        //     保持本函数仍是同步（调用处 1549 是同步 try/catch，不动）。
        //   bug B：原来判据 `replace(列,'-','') = ?(今天8位)` 只对「紧凑日期」20261028 成立；
        //     但 announcements.fetched_at 存的是 **datetime**（2026-11-02 13:06:08）⇒
        //     replace 后是 `20261102 13:06:08` ≠ `20261102` ⇒ **永远 0 行 ⇒ 天天误报失败**。
        //     修法：改成 `substr(replace(列,'-',''),1,8) = 今天8位`（取前 8 位），
        //     紧凑格式 / 带时间的 datetime / 纯日期三种都能认（实测 89 条正确命中）。
        const _nodeReq = createRequire(import.meta.url)
        const { DatabaseSync } = _nodeReq('node:sqlite')
        const db = new DatabaseSync(dbPath, { readOnly: true })
        try {
          // ⚠️ 用「replace(列,'-','') 的前 8 位 = 今天」比「date(列)=今天」稳：
          //   后者在列是 `20261028` 这种紧凑格式时会返回 NULL（SQLite 不认）⇒ 永远 0 行；
          //   而带时间的 datetime 又必须**截前 8 位**才等于今天 ⇒ substr(...,1,8) 两者通吃。
          const where = ["substr(replace(" + dateCol + ", '-', ''), 1, 8) = ?"]
          const args = [todayDigits]
          if (item.where) { where.push('(' + String(item.where) + ')'); }
          const sql = "SELECT COUNT(*) AS c FROM " + table + " WHERE " + where.join(' AND ')
          const row = db.prepare(sql).get(...args)
          cnt = Number(row?.c || 0)
        } finally {
          try { db.close() } catch { /* 关不上无所谓 */ }
        }
      } catch (e) {
        err = String(e?.message ?? e).slice(0, 120)
      }
      if (cnt === null) {
        // 判据没验出来（表没了/列改了/库打不开）⇒ **不算通过**，但也不算"坏了"
        unverifiable++
        problems.push('库内证据查不了（表 ' + table + '）：' + (err || '未知原因'))
        continue
      }
      if (cnt < min) {
        problems.push('库内证据不足（' + table + ' 今天只有 ' + cnt + ' 行，要求 ≥ ' + min + ' 行）')
      }
    }
    if (problems.length === 0) return { ok: true, checked, unverifiable }
    return { ok: false, checked, unverifiable, problems }
  }

  /**
   * ⭐ 产出物校验（2026-10-24 15:0x 新增·治「会话跑完但产物没出来」这种假绿）
   *
   * 【病灶（10-24 实测）】今天「晨报·判读」那条：
   *   判读会话 08:17:39 就 aborted/disposed 停摆、稿子根本没出，
   *   但哨兵照样把它记成 **ok=true**（runs 里 ok=true、lastError 空）
   *   => 界面上显示「跑通了」、巡检也看不见异常
   *   => **晨报断供一整天没人知道**（boss是从别的巡检告警里才发现的）。
   *
   * 【为什么不能用「会话跑完没」当判据】
   *   会话跑完 != 活干成了。AI 会话中断（aborted）、脚本被跳过、命令参数错，
   *   都会「会话结束了但活没干成」。会话侧只能证明「它没在继续跑」。
   *
   * 【本函数的判据】**产物足迹**（跟「判活只认产出物足迹+返回码」是同一条纪律）：
   *   任务表里可以写 `expectFiles`（数组），每项是**相对该任务工作目录**的路径；
   *   路径里可用 {YYYYMMDD} 占位（换成今天日期）。
   *   跑完逐个查：文件在不在？修改时间是不是今天（requireToday 默认 true）？
   *   => 全过才认「成功」；有一项不过 => **记成失败 + 写清哪一项不过**。
   *
   * 【不配 expectFiles 的任务】行为**完全不变**（还是按会话跑完记成功）——
   *   这是可选项，不是给所有任务强加新判据。
   */
  function checkExpectedOutputs(t) {
    const spec = t?.expectFiles
    if (!Array.isArray(spec) || spec.length === 0) return { ok: true, checked: 0 }
    const base = String(t?.cwd || ownTaskCwd || '')
    const today = todayStr()
    // ⚠️⚠️ 2026-12-02 07:5x 修 bug（boss重启后晨报报「产出物不存在」但产物明明在）：
    //   病根：`{YYYYMMDD}` 这个占位符按字面意思是**无横杠**的 20261202，
    //     但代码把 `today`（todayStr() 返回 **2026-12-02**，带横杠）填进去
    //     ⇒ 拼出来是 `晨报_2026-12-02.md`，而实际产物叫 `晨报_20261202.md`
    //     ⇒ **永远对不上** ⇒ 每次都被判「产出物不存在」= 假失败。
    //   实测：12-02 07:35 晨报产物 `晨报_20261202.md` 确实生成了，
    //     但任务被记 ok=false，错误写「产出物不存在：...晨报_2026-12-02.md」。
    //   修法：`{YYYYMMDD}` 用无横杠的 todayCompact；`{TODAY}` 保留带横杠（它的语义就是日期串）。
    const todayCompact = today.replace(/-/g, '')
    const problems = []
    let checked = 0
    for (const raw of spec) {
      const item = (typeof raw === 'string') ? { path: raw } : (raw || {})
      let rel = String(item.path || '').trim()
      if (!rel) continue
      checked++
      rel = rel.replace(/\{YYYYMMDD\}/g, todayCompact).replace(/\{TODAY\}/g, today)
      const abs = isAbsolute(rel) ? rel : join(base, rel)
      // ⚠️⚠️ 2026-10-28 00:2x 加：**通配符支持**（boss 10-27 23:4x 要配产物判据时撞到的）。
      //   产物文件名**带时间戳/随机号**是常态：
      //     · 数据库备份：金融研究数据库_v4_20261027_213152.db（分钟级戳）
      //     · 护栏告警：alert_2026-10-27_50d5d4c0.md（随机后缀）
      //   写死文件名 ⇒ 判据永远对不上 ⇒ 永远判失败（假红）。
      //   ⇒ 支持 `*`（同一目录任意名）和 `**`（递归）两种通配。
      //   ⚠️ 匹配到的文件里，取**修改时间最新**的那个来判「是不是今天写的」。
      let hit = null
      if (rel.includes('*')) {
        try {
          const dir = rel.includes('/') || rel.includes('\\')
            ? rel.slice(0, Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\')) + 1)
            : ''
          const pat = rel.slice(dir.length)
          const absDir = isAbsolute(dir) ? dir : join(base, dir)
          let names = []
          try { names = readdirSync(absDir) } catch { names = [] }
          const re = globToRegExp(pat)
          const cands = []
          for (const n of names) {
            if (!re.test(n)) continue
            const fp = join(absDir, n)
            try { if (!statSync(fp).isFile()) continue } catch { continue }
            cands.push(fp)
          }
          if (cands.length) {
            cands.sort((a, b) => {
              try { return statSync(b).mtimeMs - statSync(a).mtimeMs } catch { return 0 }
            })
            hit = cands[0]
          }
        } catch { /* 通配匹配出错 ⇒ 当成没找到 */ }
      }
      const target = hit || abs
      if (!hit && !existsSync(target)) {
        problems.push('产出物不存在：' + rel + '（工作目录 ' + base + '）')
        continue
      }
      if (item.requireToday !== false) {
        let mt = 0
        try { mt = statSync(target).mtimeMs } catch { mt = 0 }
        const d = new Date(mt)
        // ⚠️ 2026-10-29 修：这里拼的日期格式**必须跟 todayStr() 一致（YYYY-MM-DD）**。
        //   原来拼的是 YYYYMMDD（无横杠），today 是带横杠的 ⇒ **永远不相等**
        //   ⇒ 任何配了 expectFiles 的任务都会被判「产出物不是今天写的」＝**永久假红**。
        //   （2026-10-29 21:3x 实测：21:30 主库备份明明出了 77MB 正规快照，
        //     哨兵却把它记成失败，错误原文「修改时间 20261029 != 2026-10-29」。）
        const ymd = '' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
        if (ymd !== today) {
          problems.push('产出物不是今天写的（修改时间 ' + ymd + ' != ' + today + '）：' + rel
            + (hit ? '（匹配到 ' + hit + '）' : ''))
        }
      }
    }
    if (problems.length === 0) return { ok: true, checked }
    return { ok: false, checked, problems }
  }

  /**
   * ⭐ 产出物校验的**共用出口**（2026-10-24 17:4x 加）。
   *
   * 【为什么要抽出来】15:0x 我只把校验接在**调度器**那条路；
   * 17:4x 复查发现**手动跑**那条路（op === 'runNow'）**没接** ⇒
   * 手动跑一条没产出的任务照样记成功 ⇒ **假绿从后门回来了**。
   * ⇒ 教训（写在这里，别再犯）：**加判据要覆盖全部调用点**，
   *   抽成共用函数，让「新增一条路」时漏不掉。
   *
   * ⚠️⚠️ 2026-10-27 23:5x 改（boss 23:4x 定的口径：**判的是最终成果，不是模型会话**）：
   *   【病灶（10-27 晚实测）】20:40~22:30 七条任务，脚本**全跑完了、产物也出来了**
   *   （护栏巡检 20:52 有告警文件、每日备份 21:31 有 79MB 快照），
   *   但因为**模型哑了**（一个模型都没回话）⇒ 会话那步判失败 ⇒
   *   整条记成失败 ⇒ `lastRunDate` 停在昨天 ⇒ 哨兵报「该跑没跑」⇒ **全机红灯**。
   *   ⇒ boss原话：「**任务完成了就不报红灯……某一个两个模型的失败不影响最终的成果，
   *     我们判的是最终成果的路径呀**」。
   *
   *   【新口径】**产物足迹优先**：
   *     · 配了 `expectFiles` 的任务 ⇒ **产物在就算成功**（模型会话成不成功不影响）。
   *     · 产物**不在** ⇒ 失败（这才是真没干成）。
   *   ⇒ 副作用（是好的）：模型哑了但脚本干成了 ⇒ 记成功 ⇒ 灯不红；
   *     真没干成 ⇒ 产物也不在 ⇒ 照常报红。
   *
   * @param {Object} t    任务
   * @param {string} sid  会话 id
   * @param {boolean} sessionOk  会话那步自己判的结果（true=会话跑完了）
   * @returns { ok: boolean, msg: string }  ok=false 时 msg 写清哪一项不过
   */
  function verifyRunOutcome(t, sid, sessionOk) {
    let _outCheck = { ok: true, checked: 0, problems: [] }
    try {
      _outCheck = checkExpectedOutputs(t)
    } catch (e) {
      // 校验本身出异常 ⇒ **不放行**（宁可误报失败，不许假绿）
      _outCheck = { ok: false, checked: 0, problems: ['产出物校验自身异常：' + String(e?.message ?? e).slice(0, 120)] }
    }
    // ⚠️ 2026-12-02 12:3x 记一笔（**排查留痕**，不改行为）：
    //   曾怀疑「产物查不到」是**时序竞争**（脚本收尾慢、校验跑得太早），
    //   试过「每 5 秒重查、最多 45 秒」。**实测证伪，已撤掉**：
    //     晨报 08:02:51 判失败时，`晨报_20261202.md` **早已存在**
    //     （07:35 就写过一版 40072 字节，08:06 又更新成 32550 字节）
    //     ⇒ 不是"还没写完"，是**查了一个根本不存在的路径**。
    //   真病根 = `{YYYYMMDD}` 被填成带横杠的日期（已在 checkExpectedOutputs 修好）。
    //   ⇒ 结论：产物校验不需要重试；查不到就是真查不到（除路径拼错）。
    //     留这段是为了防止将来有人再往「加重试」这个错误方向修一遍。
    // ⚠️ 2026-10-28 00:4x：**库内证据**也一起查（有些活只写库、不落文件：
    //   公告TTL归档 / 数据库体检 / 路径体检 / 备份治理 都是这一类）。
    let _dbCheck = { ok: true, checked: 0, problems: [], unverifiable: 0 }
    try {
      _dbCheck = checkExpectedDb(t)
    } catch (e) {
      _dbCheck = { ok: false, checked: 0, unverifiable: 0,
        problems: ['库内证据校验自身异常：' + String(e?.message ?? e).slice(0, 120)] }
    }
    const _allProblems = []
      .concat(_outCheck.problems || [])
      .concat(_dbCheck.problems || [])
    const _allChecked = Number(_outCheck.checked || 0) + Number(_dbCheck.checked || 0)
    const _allOk = _outCheck.ok !== false && _dbCheck.ok !== false
    // ⚠️⚠️ 2026-10-27 23:5x：**产物在 ⇒ 就算成功**（boss 23:4x 定的口径）。
    //   场景：模型哑了（会话那步判失败），但脚本**真跑完了、产物也出来了**
    //   （10-27 晚 20:40~22:30 实测：护栏巡检 20:52 出了告警文件、每日备份 21:31 出了快照）
    //   ⇒ 这种情况**必须记成功** ⇒ 灯不红（boss原话：「某一个两个模型的失败
    //     不影响最终的成果，我们判的是最终成果的路径呀」）。
    if (_allOk) {
      // 产物齐了，但会话那步是失败的 ⇒ 记成功，但**留一笔**说明会话没成
      //   （boss 10-23 定的「中断要写进任务里，留痕」那套做法）。
      if (sessionOk === false) {
        console.log('[sentinel][产出物校验] ' + (t?.id || '?')
          + ' 产物齐但会话那步没成 ⇒ 按产物记成功（模型哑了不算没干成）')
        return {
          ok: true,
          msg: '',
          artifactOnly: true,
          note: '这次会话本身没跑成（模型没回话），但**产物已出来** ⇒ 按「判最终成果」记成功。',
        }
      }
      return { ok: true, msg: '' }
    }
    // ⚠️ 产物**不在** ⇒ 这才是真没干成（会话成功但产物没出 = 假绿，必须拦住）。
    const _msg = (_allChecked > 0)
      ? ('产出物校验没过（' + _allChecked + ' 项）：' + _allProblems.join('；'))
      : '会话跑完了，但产出物校验没过'
    console.log('[sentinel][产出物校验] ' + (t?.id || '?') + ' 没过：' + _msg)
    return { ok: false, msg: _msg }
  }

  /**
   * 这条任务今天跑完的那次，boss**点开看过没有**。
   *
   * 判据：看过的那次会话 id 记在「已看过」清单里。
   * 为什么要有这个：boss 2026-10-20 说「已完成和未读的排序在上面」——
   * 「未读」就是「跑完了还没看」。不看着急，已看着不用急。
   *
   * 看过清单存在 `哨兵已读.json`（跟「现行脚本」那边看过的记账共用一个地方）。
   */
  function seenRunIds() {
    const r = readJson(readFile) || {}
    const v = r.runs
    if (Array.isArray(v)) return new Set(v.map((x) => String(x || '')))
    if (v && typeof v === 'object') return new Set(Object.keys(v))
    return new Set()
  }

  function hasSeenRun(t) {
    const sid = String(t?.lastSessionId || '')
    if (!sid) return true          // 没跑过的不算「未读」
    return seenRunIds().has(sid)
  }

  /**
   * 这个会话的文件还在不在（真的落盘了）。
   *
   * ⚠️ 为什么要单独查（2026-11-06 00:4x 加）：
   *   「模型限流 ⇒ 会话那步抛错」那条路上，任务表里其实**记着本次的会话编号**
   *   （`t.runningSessionId` / `t.__sentinelLastSessionId`），只是异常分支没去取。
   *   ⇒ 现在取到了，但**不能无条件记**：会话若是 create 就失败了（压根没建出来），
   *   记一个不存在的编号 ⇒ 界面上给个「看这次」按钮、点了报「打不开」⇒ 比现在更糟。
   *   ⇒ 一律**先验文件在不在**，在才记。
   */
  function sessionFileExists(sid) {
    const id = String(sid || '')
    if (!id) return false
    try {
      const dir = findSessionDir(id)
      if (!dir) return false
      return existsSync(join(dir, 'session.v4.jsonl.zstd'))
    } catch {
      return false
    }
  }

  /**
   * 哨兵会话索引：会话 id → 创建时刻（毫秒）。
   *
   * ⛔ 为什么不用读会话文件：哨兵会话的**目录名里就带创建时刻**
   *   （`sentinel-task-<13 位毫秒>-<随机 6 位>`，那是 Date.now()）⇒ 扫目录名就够，
   *   不用解压 zstd（194 个会话逐个解压太慢）。
   *
   * ⚠️ 带缓存：目录变化不快，缓存 60 秒；boss连着点面板也够用。
   */
  let _sessIdxCache = { at: 0, map: null }
  function sentinelSessionIndex() {
    const now = Date.now()
    if (_sessIdxCache.map && (now - _sessIdxCache.at) < 60000) return _sessIdxCache.map
    const map = new Map()
    try {
      const root = join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions')
      if (existsSync(root)) {
        for (const ws of readdirSync(root)) {
          const wsd = join(root, ws)
          if (!existsSync(wsd)) continue
          let names = []
          try { names = readdirSync(wsd) } catch { continue }
          for (const n of names) {
            if (!n.startsWith('sentinel-task-')) continue
            const m = /^sentinel-task-(\d{13})-/.exec(n)
            if (!m) continue
            const ms = Number(m[1])
            if (Number.isFinite(ms)) map.set(n, ms)
          }
        }
      }
    } catch { /* 扫不到就当没有 */ }
    _sessIdxCache = { at: now, map }
    return map
  }

  /** 会话标题（哨兵建会话时会把标题改成任务名）—— 投影缓存里读，缓存 60 秒。 */
  let _titleCache = { at: 0, map: new Map() }
  function sessionTitleOf(sid) {
    const id = String(sid || '')
    if (!id) return ''
    const now = Date.now()
    if ((now - _titleCache.at) >= 60000) _titleCache = { at: now, map: new Map() }
    if (_titleCache.map.has(id)) return String(_titleCache.map.get(id) || '')
    let title = ''
    try {
      const f = join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'session_projcache', 'sessions', id + '.json')
      if (existsSync(f)) {
        const j = readJson(f)
        title = String(j?.record?.rows?.title?.val || '')
      }
    } catch { /* 读不到就当没标题 */ }
    _titleCache.map.set(id, title)
    return title
  }

  /**
   * 给「没记下会话编号」的运行**补回**编号。
   *
   * ⚠️ 为什么需要（2026-11-06 00:4x，boss报「历史完成里大量未读」的根因）：
   *   11-04、11-05 模型大面积限流 ⇒ 会话那步抛错 ⇒ 流水里没记下会话编号
   *   ⇒ 界面判「未读」的条件里「没看过」恒真 ⇒ 挂黄标，且**没有「看这次」按钮**（没编号可点）
   *   ⇒ boss看不了、消不掉。
   *   ⇒ 那些会话**是真开了的**（实测 21 条全部配上了真实会话）⇒ 这里按
   *     「时间窗 + 会话标题（= 任务名）」双条件补回来 ⇒ 按钮能用、点一次就消未读。
   *
   * 🔒 只在返回给界面时补，**不写回数据文件**（插件每次写都是整份重写，
   *   直接改磁盘有并发打架的风险；boss要的只是「能点开、能消」）。
   *
   * @param {string} title 任务名
   * @param {string} at 那次运行的时刻 'yyyy-MM-dd HH:mm:ss'
   * @param {Set<string>} used 已被别的行占用的会话 id
   * @returns {string} 补到的会话 id（补不到就空串）
   */
  function backfillSessionId(title, at, used) {
    const name = String(title || '').trim()
    const atMs = Date.parse(String(at || '').replace(' ', 'T'))
    if (!Number.isFinite(atMs)) return ''
    const idx = sentinelSessionIndex()
    let best = null       // 标题对得上的（精准）
    let fallback = null   // 标题对不上、但时间窗贴得很近的（任务改过名时的兜底）
    for (const [sid, ms] of idx) {
      if (used && used.has(sid)) continue
      const diff = atMs - ms        // 会话先开、流水后记 ⇒ diff 正常 ≥ 0
      if (diff < -60000) continue  // 会话比流水晚最多 1 分钟（容错）
      if (diff > 30 * 60000) continue  // 会话比流水早最多 30 分钟
      const t = sessionTitleOf(sid)
      if (!t) continue
      if (name) {
        if (t.includes(name) || name.includes(t)) {
          // 标题对得上（标题就是任务名）⇒ 精准命中
          if (!best || diff < best.diff) best = { sid, diff }
          continue
        }
        // ⚠️ 标题对不上：多半是**任务改过名**（如「每日16:30 自愈」改成「每月1号16:30 自愈」）
        //   ⇒ 只在**窄时间窗**（±90 秒）里兜底，且**只有在完全没有精准命中时才用**。
        if (diff < -90000 || diff > 90000) continue
        if (!fallback || Math.abs(diff) < Math.abs(fallback.diff)) fallback = { sid, diff }
        continue
      }
      if (!best || diff < best.diff) best = { sid, diff }
    }
    if (best) return best.sid
    return fallback ? fallback.sid : ''
  }

  /**
   * 「这个会话**跑完之后**boss又聊过」→ 当作看过它了。
   *
   * ⚠️ 为什么需要这条（boss 2026-10-21 18:4x 报的 bug）：
   *   「我从左边状态栏已经点会话看过了，但是为什么历史里面显示还是未读？这个是不是一个bug」
   *
   * 【判据演进（三版，前两版都有病根，都记下来免得以后绕回去）】
   *
   *   ❌ 第一版：会话文件的 **mtime** 晚于跑完时间。
   *      病根：**我自己改会话 header 也会让 mtime 变新**（19:1x 改那 7 条目录时踩到）
   *      → 那 7 条被误判成"boss看过"。**废弃。**
   *
   *   ❌ 第二版：跑完之后有没有新的 `turn/start`。
   *      病根：**boss只打开看、一个字不发时，DSH 什么都不写** → 实测 18 条里
   *      有 9 条真看过的被判成"没看"。**废弃。**
   *
   *   ✅ 现在这版：投影缓存里的 **`sessionListMetadata.lastPromptAt`**
   *      = DSH 自己维护的「**最后一次发消息的时刻**」。
   *      实测对照（跑完时刻 → 最后发消息）：
   *        · 定时任务存活巡检：09:10 → **19:05**（+595 分）→ boss点开聊过 ✅
   *        · 产业链节点巡检：08:53 → **18:35**（+582 分）→ 聊过 ✅
   *        · 期权数据日更：16:01 → **18:45**（+165 分）→ 聊过 ✅
   *        · K线日更：18:37 → 18:30（-7 分）→ 没动过
   *        · 备份治理：04:01 → 04:00（-1 分）→ 没动过
   *      好处：**不受我改文件影响**（投影缓存是 DSH 自己维护的）。
   *
   *   ⚠️ **诚实的局限（说清楚，不装）**：
   *      boss**只打开、一个字都不发**时，DSH **不落任何痕迹**（实测查了四处：
   *      会话事件类型、storages 所有 json、投影缓存的时间字段、workspace.json，
   *      **全都没有**「打开过」的记录）。
   *      → 这种只能靠他点「看这次」记一笔，**没有技术办法**。
   *      → 但「打开并聊过」能抓到，那才是他真在意的「我看过了」。
   *
   * @param {string} sid 会话 id
   * @param {string} runAt 那次跑完的时刻（'yyyy-MM-dd HH:mm:ss'）
   * @returns {boolean} 跑完之后有没有再聊过
   */
  function sessionTouchedAfter(sid, runAt) {
    const id = String(sid || '')
    if (!id) return false
    try {
      const runMs = Date.parse(String(runAt || '').replace(' ', 'T'))
      if (!Number.isFinite(runMs)) return false
      const f = join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'session_projcache', 'sessions', id + '.json')
      if (!existsSync(f)) return false
      const j = readJson(f)
      const v = j?.record?.rows?.sessionListMetadata?.val
      const lp = Number(v?.lastPromptAt || NaN)
      if (!Number.isFinite(lp)) return false
      // 跑完之后又发过消息（留 2 分钟余量，防跑完那一刻自己的写入）
      return lp > runMs + 2 * 60 * 1000
    } catch {
      return false   // 查不到就当没看过（保守：该提醒还是提醒）
    }
  }

  /**
   * DSH 里**被归档**的会话 id 集合。
   *
   * ⚠️⚠️ 2026-10-21 18:5x 改（boss报的两个 bug 的**同一个根因**）：
   *
   *   原来判据是「在归档清单 **且** 不在任何工作区下」→ **多加了后半句**。
   *   但 DSH 打开会话的真实判据（从 app.asar 扒的）是：
   *     `reusable = !archivedSessionIds.includes(id) && (工作区===undefined || 工作区.sessionIds 含它)`
   *   → **归档只看清单，跟"在不在工作区"无关**。
   *
   *   后果（实测 61 条会话踩中）：
   *     会话**在归档清单里、同时也还挂在工作区下** → 我判成"没归档"
   *     → ① 历史页不标「已归档」、不给「还原并打开」
   *     → ② boss点了「看这次」→ `openSession` **打不开**（因为 DSH 认为它归档了）
   *        → 有些情况界面反而跳到任务编辑页（boss 18:4x 截图报的）
   *     → ③ 那两条还被算成「未读」，boss在左边看过了这边还红着
   *
   *   **改法：跟 DSH 对齐 —— 只看归档清单，不看工作区。**
   *
   * ⚠️ **归档 ≠ 已读**（boss 17:1x 纠正的）：
   *   归档的会话**不一定看过**（实测 36 个归档里只有 13 个点过「看这次」）。
   *   → 归档只是「不再提醒未读」，**不等于**记一笔已读。
   */
  function archivedSessionIds() {
    const out = new Set()
    // ⚠️️ 2026-10-26 13:1x 改（boss报的 bug：「这个会话我已经看过了才归档，
    //   但哨兵还是显示黄色未阅读」+「其他的都有『还原并打开』，但是这个并没有」）。
    //
    //   【症状】「历史完成」里 `交易日 09:00 自动打开期权监控`（会话
    //     sentinel-task-1792980571696-1p7ulw）那一行同时中了三条：
    //       ① 标着「未读」（黄）—— 但boss说看过了才归档的
    //       ② 没有「还原并打开」按钮 —— 而同页其它归档行都有
    //       ③ 点「看这次」报红字 `sessions.retain: unknown session …`
    //
    //   【实测到的事实】（2026-10-26 13:0x，只读探针 + 直接读盘）
    //     · 磁盘 `<DSH_HOME>\storages\workspace.json`：归档清单 **445 条**，
    //       里面**查无此会话**（`1792980571696` 全文只出现 1 次，在管理的
    //       sessionIds 里，位置 1/178）；
    //     · 同目录另外两条哨兵会话 `…1792980513163-xqqrwb`、`…1792980480003-lbohnq`
    //       **在**归档清单里 ⇒ 界面上它们有「还原并打开」、这一条没有 —— 差别就在这。
    //
    //   【根因判读：已作废 —— 2026-10-26 13:3x 被探针否掉了】
    //     我原先猜「哨兵读盘、DSH 判内存，两份不一致 ⇒ 三个症状同时出现」。
    //     ⇒ **实测不成立**：archiveCompare 打出来 **内存 445 / 磁盘 445，双向差集都是 0**，
    //        这条会话**两边都不在归档清单里**；连盘上 16 份带归档清单的备份
    //        （49/50/427/445 条）翻遍，也**从来没有**它。
    //     ⇒ 所以「没有『还原并打开』」是**对的**（它确实没归档），
    //        「黄灯未读」也是当前判据下的**预期结果**（没记过已看、也没归档）。
    //     ⇒ 真问题挪到别处：**boss说看过并归档了，但归档这个动作没落到任何一份账本上**
    //        （DSH 归档权威在内存，盘上这份从头到尾没写过它）⇒ 待boss确认后定位。
    //     ⇒ 症状③ 那条红字 unknown session 是**前端页面清单旧**（见 openSessionByTarget
    //        10-24 的说明），跟归档无关，Ctrl+F5 即可，本来就不该并进来解释。
    //
    //   【那这次改动还留着吗：留，但换了理由】
    //     读**运行中的 Host**（ctx.workspaceRegistry.archivedSessionIds）跟 DSH 打开会话时
    //     判的是同一份真值，比读盘副本更该用（盘只是落盘副本、可能滞后）——
    //     这是「判据跟 DSH 同源」的规矩（同 10-21 18:5x 那次），**不是本条 bug 的解药**。
    //     拿不到 Host 才退回读盘兜底。
    const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : (ctx.workspaceRegistry || null)
    let live = null
    try {
      // getter 返回数组；万一是函数也兜一下，别赌
      const raw = typeof reg?.archivedSessionIds === 'function'
        ? reg.archivedSessionIds()
        : reg?.archivedSessionIds
      if (Array.isArray(raw)) live = raw
    } catch { live = null }
    if (live) {
      for (const x of live) {
        const id = String(x || '')
        if (id) out.add(id)
      }
      return out
    }
    // 兜底：Host 没给这个服务（老版本 / 没注入）→ 读盘，至少不比改之前差
    try {
      const wsr = join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'workspace.json')
      const ws = readJson(wsr)
      for (const x of (ws?.global?.archivedSessionIds || [])) {
        const id = String(x || '')
        if (id) out.add(id)
      }
    } catch { /* 读不到就当没有归档的 */ }
    return out
  }

  /**
   * 「这个会话已经被boss收走了」的会话 id 集合（boss 2026-10-21 11:5x：
   *   「在'历史完成'里面，已经删除掉的会话，你也要考虑同步把它剔除」）。
   *
   * **判据 = 被归档**（探针实测查清的，见 tests\哨兵会话存活判据探针_20261021.mjs）：
   *   DSH 的 `archivedSessionIds` 里有、且**不在任何工作区**的 sessionIds 下
   *   → boss在 DSH 里**主动收走**的 → 他看到的就是「删掉了」→ 剔。
   *   实测：哨兵流水 22 条里正好 **6 条**是这种。
   *
   * **为什么不用「活表」(sessions.list) 当判据**：
   *   实测活表只有 24 条，而哨兵流水里 22 条**磁盘上全都在**、都能打开 ——
   *   跑完被回收的旧会话不在活表里，**但照样能打开**。
   *   用活表判会把**还能用的记录全剔掉**（误杀）。
   *
   * **为什么不用「磁盘上找不到 = 真没了」当判据**（第一版用过，自测抓到的）：
   *   ① 会话刚跑完、文件**还没落盘**时磁盘上也没有 → 记录被**当场剔掉**（假阴性）
   *   ② 测试沙箱里的会话当然不在真磁盘上 → 记录被**全剔光**（自测 11 条红 9 条）
   *   → **真删不自动剔**：判据不可靠，且剔错了就是丢数据（不可逆）。
   *
   * **流水记录本身不删**（这里只是不显示）：
   *   boss把归档还原了 → 记录还能回来。删流水 = 丢数据，不可逆。
   */
  function goneSessionIds() {
    const out = new Set()
    try {
      // ① 被归档的（boss在 DSH 里主动收走的）
      for (const id of archivedSessionIds()) out.add(id)
    } catch { /* 读不到就当没有归档的 */ }
    // ⚠️⚠️ 2026-10-21 12:0x **去掉「磁盘上没有 = 真没了」那一条**（自测抓到的误杀）：
    //
    //   原来还有第 ② 条：拿流水里记的 sessionId 去磁盘会话目录里找，找不到就当「没了」。
    //   **问题一（误杀）**：会话刚跑完、投影/会话文件**还没落盘**时，磁盘上也没有 →
    //     这条记录会被**当场剔掉**（假阴性）。
    //   **问题二（自测红）**：测试沙箱里的会话当然不在真磁盘上 → 记录被**全剔光**
    //     （哨兵历史排序自测 11 条里红 9 条，症状是「历史里 0 条」）。
    //
    //   **怎么改才对**：boss说的「已删除掉的会话」在 DSH 里的对应状态就是
    //   **归档**（archivedSessionIds 里有、且不在任何工作区下）——
    //   探针实测 22 条哨兵流水里正好 6 条是这种（「磁盘上还在、但不在工作区下」）。
    //   **真删**（磁盘上真没了）**不做自动剔除**：
    //     · 判据不可靠（刚跑完没落盘也会这样）
    //     · 剔错了记录就没了 = 丢数据，不可逆
    //   → 只按「已归档」剔，其余一律留着（boss看到的多余项最多是那 6 条归档的）。
    return out
  }

  function markRunSeen(sessionId) {
    const sid = String(sessionId || '')
    if (!sid) return 0
    const r = readJson(readFile) || {}
    const runs = Array.isArray(r.runs) ? r.runs.slice() : []
    if (runs.includes(sid)) return 0
    runs.push(sid)
    if (runs.length > 500) runs.splice(0, runs.length - 500)
    writeFileSync(readFile, JSON.stringify({ ...r, runs, updatedAt: fmtLocal(Date.now()) }, null, 2) + '\n', 'utf8')
    return 1
  }

  /**
   * 哨兵任务列表的排序（boss 2026-10-20 定的规则）：
   *   ① **未读**的排最上面（今天跑完了，boss还没点开看）
   *   ② 其余按**时间**排（几点跑；区间/间隔型按起点）
   *   ③ 同一时刻的按任务名排（稳定，不跳来跳去）
   *
   * 为什么「未读」在最上面：跑完了没看的东西最需要人管；
   * 已看过的往下沉，让位给还没看的。
   */
  function sortOwnTasks(list) {
    const hm = (t) => {
      const s = String(t?.at || '99:99')
      return s
    }
    return list.slice().sort((a, b) => {
      const ua = a.unread ? 0 : 1
      const ub = b.unread ? 0 : 1
      if (ua !== ub) return ua - ub
      const ha = hm(a); const hb = hm(b)
      if (ha !== hb) return ha < hb ? -1 : 1
      return String(a.title || a.id || '').localeCompare(String(b.title || b.id || ''), 'zh')
    })
  }

  /**
   * 「历史完成」这一页的排序（boss 2026-10-21 01:10 定的四条）：
   *
   *   ① **先按时间顺序**排（新的在上面）
   *   ② **跑通的（完成的）优先向上**
   *   ③ **有异常的排最上面**
   *   ④ **点开看过的沉下去**（看完就回归正常位置）
   *
   * ⚠️ 这四条**不是并列的**，有先后 —— boss的话是「先按照时间顺序排列」，
   *    然后在时间顺序的基础上「完成任务的优先向上」「有异常排最上面」。
   *    所以真正的口径是**分层**：
   *
   *   第 0 层：有异常（这次跑失败，或者这条任务现在还挂着错）→ **最上面**
   *   第 1 层：跑通但还没看（未读）→ 上面
   *   第 2 层：跑通且看过了 → 沉到下面
   *   同一层内：按时间倒序（新的在上面）
   *
   * 为什么第 0 层压过「完成」：boss说「如果有异常，排在最上面」——
   *   异常比「完成」更要紧，一个失败的任务不能因为别人跑通了就往下沉。
   *
   * 为什么「看过的沉下去」优先于「完成」：boss说「点击之后，它又会回归到正常的任务里面去」——
   *   看完就不该继续占着位置，这一条针对的是**未读**的那些。
   *   但「完成」本身是这一页的主题（这一页只放跑完的记录），
   *   所以「跑通 + 已看」仍然留在这一页，只是排到下面，
   *   **不真的移走**（移走 = 从历史里消失，等于丢记录）。
   *
   * @param {Array} rows 历史流水行
   * @returns {Array} 排好序的新数组
   */
  function sortHistoryRows(rows) {
    const group = (r) => {
      // 异常：这次跑失败，或者这条任务现在还挂着错
      // ⚠️ 2026-10-23 23:00 加：**「没跑完」也算异常**（boss 22:2x 定的口径：
      //   「如果任务没跑完，是不应该进入『历史完成』的」⇒ 它属于"没跑完"，要排最上面让人看见）。
      //   判据 = 会话的真实结束原因不是 completed（见 sessionReallyFinished）。
      if (!r.ok || String(r?.taskError || '')) return 0
      if (r.finished === false) return 0
      // ⚠️⚠️ 2026-10-21 17:1x：**已归档的归到「已看」那层**（boss纠正的）
      //   「归档 = 我收起来了」→ 不该再占着「未读」的位置，
      //   也不该跟状态栏的 +N 打架（状态栏那边也把归档的剔掉了）。
      //   记录**照样显示**（不是删掉），只是沉下去 + 标个「已归档」。
      if (r.archived) return 2
      // 跑通但没看
      if (!r.seen) return 1
      // 跑通且看过了 → 沉下去
      return 2
    }
    return (Array.isArray(rows) ? rows : []).slice().sort((a, b) => {
      const ga = group(a); const gb = group(b)
      if (ga !== gb) return ga - gb
      // 同一层内：时间倒序（新的在上面）
      if (a.at !== b.at) return a.at < b.at ? 1 : -1
      return String(a.task || '').localeCompare(String(b.task || ''), 'zh')
    })
  }

  /**
   * 读一个会话文件，看它**有没有真产出**。
   *
   * ⚠️ 判据必须跟派发器里那条**同款**（`turns.some(有非空回复)`）——
   *   两边一个尺子，否则会出现「这边说跑成了、那边说没跑成」⇒ 对账自相矛盾。
   *
   * @returns {{exists:boolean, answered:boolean}}
   */
  function readSessionOutcome(sid) {
    const id = String(sid || '')
    if (!id) return { exists: false, answered: false }
    try {
      const f = join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'session_projcache', 'sessions', id + '.json')
      if (!existsSync(f)) return { exists: false, answered: false }
      const j = readJson(f)
      const outline = j?.record?.rows?.turnOutline
      const turns = (outline && Array.isArray(outline.turns)) ? outline.turns : []
      const answered = turns.some((x) => String((x && x.response) || '').trim().length > 0)
      return { exists: true, answered }
    } catch {
      return { exists: false, answered: false }   // 查不到就当没产出（后面有最小间隔兜底）
    }
  }

  /**
   * 补跑前的**对账**（boss 2026-10-30 拍板 A）。
   *
   * 干什么：这个时点今天**已经投过** ⇒ 别急着再投一遍，
   *   先回到上次派发那个会话去看「它后来到底跑成没有」：
   *   ① 跑成了（只是记账丢了）⇒ **补记成功**，今天不再补跑；
   *   ② 还没出结果、刚投不久 ⇒ 当作还在跑 ⇒ 不重复投；
   *   ③ 又没干完又很久了 ⇒ 真失败 ⇒ 照原规矩补跑（熔断照旧）。
   *
   * ⚠️ 为什么必须有这道闸（10-29 实测 4 组重复）：
   *   早上那遍**其实跑完了**，但进程在「投递后、记账前」被重启 ⇒ 任务表里只剩
   *   「投过」（lastSlot），没有「跑成」（lastRunDate）⇒ 傍晚被判「今天没跑」
   *   ⇒ 同一个时点又投了一遍 ⇒ **同一件事当天干了两遍**。
   *
   * @param {object} t  任务
   * @param {number} slotMin  这次补跑要投的时点（当天第几分钟）
   * @returns {string|null} null＝照常补跑；非 null＝不要投（附带原因）
   */
  function reconcileDispatchedRun(t, slotMin) {
    const todaySlotKey = todayStr() + ' ' + min2hm(slotMin)
    const sid = String((t && t.lastDispatchSid) || '')
    const outcome = readSessionOutcome(sid)
    const d = decideDispatchReconcile({
      slotKey: String((t && t.lastSlot) || ''),
      todaySlotKey,
      dispatchSid: sid,
      dispatchAt: Number((t && t.lastDispatchAt) || 0),
      outcome,
      now: Date.now(),
    })
    if (d.action !== 'skip') return null
    if (d.reconcile) {
      // 那次真跑成了（只是记账丢了）⇒ 补记成功，别再投第二遍
      try {
        t.lastRunDate = todayStr()
        t.lastRunAt = fmtLocal(Date.now())
        t.lastDoneAt = fmtLocal(Date.now())
        t.lastSessionId = sid
        t.needsCatchUp = false
        t.lastReconcileNote = d.reason + '（' + fmtLocal(Date.now()) + '）'
        writeOwnTasks(readOwnTasks(), { patches: { [t.id]: {
          lastRunDate: t.lastRunDate, lastRunAt: t.lastRunAt, lastDoneAt: t.lastDoneAt,
          lastSessionId: t.lastSessionId, needsCatchUp: false,
          lastReconcileNote: t.lastReconcileNote,
        } } })
        console.log('[sentinel][补跑对账] ' + (t?.id || '?') + ' ' + d.reason)
      } catch (e) {
        console.log('[sentinel][补跑对账] ' + (t?.id || '?') + ' 补记账失败：' + String(e?.message ?? e))
      }
    } else {
      console.log('[sentinel][补跑对账] ' + (t?.id || '?') + ' ' + d.reason)
    }
    return d.reason
  }

  /**
   * 这条哨兵任务现在该不该触发。
   *
   * 返回「这一轮该在几点跑」（当天第几分钟），不该跑就返回 null。
   * ⚠️ 这里**只管时刻**，不管「今天该不该跑」——
   *    日期模式（交易日 / 法定工作日）交给闸门（gateCheck），
   *    判据只有一份（run_custom_task.py --check），不在这儿重写一遍。
   *
   * 「跑过没」的记法分两种：
   *   · 每天型   —— 看 lastRunDate（一天只跑一次）
   *   · 区间/间隔 —— 看 lastSlot（每个时点各跑一次）
   */
  function ownTaskDue(t, now) {
    if (!t || t.enabled === false) return null
    // 2026-11-19：手动已在跑时到点也不许再起一份，防重复执行。
    if (t.running === true) return null
    const kind = kindOf(t)

    // ⚠️⚠️ 2026-11-07 加：「指定某一天」的任务**只有指定那天才派发**。
    //   为什么必须放在这里（最顶上），不能只改 ownCurrentSlot：
    //     ownTaskDue 里有**两条补跑路径**会绕过 ownCurrentSlot 直接给出时点：
    //       ① needsCatchUp=true 的补跑分支（直接 `return at`）
    //       ② 「今天这个点过了、今天还没跑」的补跑分支（在 ownSlotDue 返回 null **之后**）
    //     ⇒ 只改 ownCurrentSlot 的话，这两条**照样把 ondate 任务派出去**
    //       ⇒ 一条「11 月 20 日才跑一次」的任务，会从建任务那天起**天天被派发**。
    //   ⇒ 这里统一挡：今天不是指定那天 → 一律不派发（连补跑也不补）。
    //   ⚠️ 同一天内的补跑**不受影响**（今天 == 指定那天 → 放行，走原来的补跑逻辑）。
    //   ⚠️ 这条闸门是「派发前」的最后一关，跟闸门脚本（run_custom_task.py --check ondate）
    //      是**两道独立的闸**（任一道都能挡住）；两层都留着是故意的 ——
    //      少一道就等于少一层防「误派发」的保险。
    if (modeOf(t) === 'ondate') {
      const od = String((t && t.onDate) || '').trim()
      if (!od) return null                      // 没填日期 = 永远不会跑
      const p2 = (n) => String(n).padStart(2, '0')
      const todayStamp = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate())
      if (od !== todayStamp) return null        // 只在指定那一天派发
    }

    // ⚠️⚠️ 2026-11-30 加（boss原话：测试任务建的是一次性，为什么天天在跑）：
    //   `once`（只做 1 次）任务**跑过一次就永远不再派发**。
    //   病根：`onceAlreadyRan` 修前判据是「今天跑过就停」（d === today）
    //     ⇒ 昨天跑过的任务每天到点都重新派发（d = 昨天 ≠ 今天）⇒ 一次性任务天天跑。
    //   修法（两处）：
    //     ① onceAlreadyRan 判据改成「只要跑过一天就停」（d !== ''）
    //     ② 这里的派发守卫：onceDate 已写 → 挡住（含 needsCatchUp / 过点补跑两条路径）
    //   跟 ondate 守卫同理——必须放在 ownTaskDue 最顶上，否则补跑路径会绕过它。
    if (modeOf(t) === 'once' && onceAlreadyRan(t, now)) return null

    // ⚠️⚠️ 2026-10-27 14:3x boss定的口径：**每个模型试一次，都不行就推企微，当天不再补跑**。
    //   原来每天型任务失败后 `lastRunDate` 不更新 → 每轮调度（约 20 秒）都判「该补跑」又开一轮，
    //   今天午间刷出几十个会话就是这样放大的（失败记账处会写 `lastFailDate`）。
    //   现在：今天已经失败过一轮 → 直接判不跑；明天到点照常再试（`lastFailDate` 只挡当天，跨天自然失效）。
    if (kind === 'daily' && String(t.lastFailDate || '') === todayStr()) return null

    // ⚠️⚠️ 2026-10-21 23:40 加：乱码任务**不派发**（兜底闸门）。
    //   入口那道闸门（建任务时拒收）挡住了新来的，但**历史脏数据**还可能躺在清单里
    //   （2026-10-21 实际就有一条「__??_????」，它被派发出去开了个真会话跑「??????,???」）。
    //   ⇒ 派发前再查一次：任务名或提示词是编码坏掉的问号串 → **跳过，不跑**。
    //   静默跳过不好，所以单独记一笔（lastError），boss在界面上能看见。
    if (looksLikeMojibake(t.id) || looksLikeMojibake(t.title) || looksLikeMojibake(t.prompt)) {
      if (String(t.lastError || '') !== GARBLED_TASK_ERROR) {
        t.lastError = GARBLED_TASK_ERROR
        try { writeOwnTasks([t], { patches: { [t.id]: { lastError: GARBLED_TASK_ERROR } } }) } catch { /* 记不上就算了，不拦派发 */ }
      }
      return null
    }

    // ⚠️ 补偿：任务建好的时候，那个点**已经过了**（boss 2026-10-20 遇到的）：
    //   「缠论买点·主池」定在 16:00，但任务 16:02 才建 → 当天那个点没赶上，
    //   结果这条任务当天一次没跑（活是 Windows 那条任务干的，哨兵这条白建了）。
    //
    //   所以：建任务时如果今天的那个点已经过了，标记一下「要补跑」，
    //   下一个派发轮次就补一次（补完清标记，一天只补一次）。
    //   区间/间隔型不用补——它一天要跑很多轮，错过一个时点后面还有。
    if (kind === 'daily' && t.needsCatchUp === true) {
      if (String(t.lastRunDate || '') === todayStr()) {
        t.needsCatchUp = false          // 补过了（或已经跑过），清标记
      } else {
        const at = hm2min(t.at)
        const nowMin = now.getHours() * 60 + now.getMinutes()
        if (at !== null && nowMin >= at) return at   // 补跑
      }
    }

    const slot = ownSlotDue(t, now)
    if (slot === null) {
      // ⚠️⚠️ 2026-10-21 18:5x 修（boss批准的「派发吞任务」那一条）：
      //   「今天这个点过了、但今天还没跑过」→ **也该补跑**。
      //
      //   原来的漏洞（2026-10-21 实测，4 条任务全中）：
      //     派发轮次是**串行**的 —— 它 await runOwnTask()，也就是**等整个会话跑完**
      //     才处理下一条。而「到点」判定只有 **90 秒窗口**（DUE_TOLERANCE_SEC）。
      //     → 上一条任务跑得久（晨报·0750 实测 40 分钟），后面那条的 90 秒窗口
      //       就在这期间悄悄过期了 → 那条**永远等不到**，而且**一声不吭**。
      //     实测 2026-10-21 一天 4 条全中，1:1 对上「跑得久的那条的后面一条」：
      //       · 晨报·判读   07:58 ← 晨报·0750 07:50 跑到 08:31
      //       · 交易日历检查 08:20 ← 同一段
      //       · 哨兵系统·每日巡检 09:05 ← 定时任务存活巡检 09:00 跑到 09:10
      //       · 产业链研究排期 09:40 ← 财务数据月更 09:30 跑到 10:24
      //
      //   修法：**每天型**的任务，点过了、今天还没跑 → 下一个轮次就补跑
      //   （每天只补一次，跑过就由 lastRunDate 挡住）。
      //   区间/间隔型**不改**：它们一天要跑很多轮，错过一轮后面还有，
      //   而且它们的「时点」本身就是连续的一串，改了会重复触发。
      if (kind !== 'daily') return null
      const at = hm2min(t.at)
      if (at === null) return null
      const nowMin = now.getHours() * 60 + now.getMinutes()

      // ══════════════════════════════════════════════════════════════
      // ⚠️⚠️ 2026-11-29 23:1x 加（boss拍板 D 方案：**跨天补漏**）
      //
      //   【病根】原来这里只有一句 `if (String(t.lastRunDate) === todayStr()) return null`
      //     —— 它只管「今天跑过没有」，**完全不管「昨天漏了」**。
      //     实测：`哨兵系统·每日巡检`（23:20）11-28 那晚进程不在 ⇒ 一次没跑
      //     ⇒ 第二天全天它都"今天还没到点" ⇒ **永远不补** ⇒ 巡检快照一直是前天的
      //     ⇒ 超过 24 小时保鲜期 ⇒ **灯灰一整天**。
      //
      //   【改法】点过了、今天还没跑，就再看一眼「上次跑是几天前」：
      //     · 上次跑就是今天            ⇒ 不补（正常）
      //     · 上次跑是**昨天或更早**    ⇒ **补一次**（这就是跨天补漏）
      //     · 从来没有跑过（lastRunDate 空）⇒ 也补（新任务/记账丢了）
      //
      //   【为什么不会变成"天天补跑"】
      //     补跑成功后 `lastRunDate` 会写成今天 ⇒ 当天立刻挡住；
      //     第二天如果又漏了，那是真的又漏了，应该补 —— 这正是我们要的。
      //
      //   【为什么只补 1 次、不限补几天】
      //     不看"漏了几天"，只看"今天跑过没有"。
      //     ⇒ 最坏情况是一天补一次，不会连补三天；也正好对上"漏一晚第二天早上补上"。
      // ══════════════════════════════════════════════════════════════
      const lastRunDate = String(t.lastRunDate || '').trim()
      // 今天已经跑过 ⇒ 不补
      if (lastRunDate === todayStr()) return null

      // ⚠️⚠️ 2026-11-30 方案 A（boss拍板）：关键任务强制补跑
      //   关键任务 = SentinelDailyCheck / SessionReviewNightly / TouzhenMorningStageA / TouzhenMorningStageC
      //   判据：cn_name 或 id 命中关键任务列表
      //   效果：只要 lastRunDate 不是今天，**不管 nowMin < at 还是 nowMin >= at，直接补跑**
      //   这让"漏一晚"最多灰几小时（早 06:00 就补），而不是灰一整天
      const CRITICAL_TASK_IDS = ['SentinelDailyCheck', 'SessionReviewNightly', 'TouzhenMorningStageA', 'TouzhenMorningStageC']
      const isCriticalTask = CRITICAL_TASK_IDS.includes(String(t.id || '').trim()) || CRITICAL_TASK_IDS.includes(String(t.cn_name || '').trim())
      if (isCriticalTask) {
        // 关键任务：直接补跑，跳过 nowMin < at 的等待
        try {
          t.lastSkip = ''
          t.lastCatchupNote = '关键任务补漏：上次跑于 ' + (lastRunDate || '(从未)') + '，今天 ' + at + ' 那一轮还没到/过了，按关键任务规则直接补跑'
          t.lastCatchupAt = fmtLocal(Date.now())
        } catch { /* 记不上不影响补跑 */ }
        markCatchupSeen(t.id, now)
        return at
      }

      if (nowMin < at) {
        // 今天的点还没到。
        // ⚠️ 但「昨天漏了」这种情况，早上就该补，不必干等到今天那个点。
        //   判据：上次跑是**昨天或更早**，且现在已经是早上 6 点之后
        //   （凌晨补跑会把夜里的任务挤在一起，6 点后再补更稳）。
        const missedBefore = isMissedBeforeToday(lastRunDate)

        // ⚠️⚠️ 2026-11-30 17:1x 修 bug（boss现场发现「时间没到就执行了」）：
        //   病根：上面这条跨天补漏在早上 6 点后无条件放行，**没看原计划排在几点**。
        //   实测 11-30 早 06:01–06:19，14 条原本排在下午/晚上的任务
        //   （K线日更15:10、期权15:40/15:55、缠论16:20/17:30、每日巡检23:20…）
        //   被提前一次性跑掉，台账写成今天 ⇒ 下午到点反而跳过，收盘类数据全是隔夜的。
        //   修法：早上补漏只放行「原计划中午 12:00 之前」的任务；
        //   下午/晚上的任务不在早上占位，等它自己的时点过了、走到下面那段再补，
        //   这样跑出来的才是当天正确数据。
        const EARLY_CATCHUP_LATEST_MIN = 12 * 60   // 中午 12:00
        const isMorningTask = at < EARLY_CATCHUP_LATEST_MIN
        // ⚠️⚠️ 2026-12-02 07:0x 修 bug（boss报「昨天说修好了，今天又提前跑了」）：
        //   病根：11-30 那次修只限制了「原计划中午 12 点之前」，**等于默认
        //     「上午的任务早上补跑也算对」**。实测 12-02 06:00:05 一个 tick 里
        //     晨报07:30 / 晨报录入10:00 / 晨报验收10:40 / 期权监控09:00 /
        //     研究体检11:30 五条**上午任务**被一起提前跑掉，lastRunDate 写成
        //     今天 ⇒ 到点反而跳过 ⇒ boss看到的还是「不按时间执行」。
        //   判据错在哪：「补昨天漏的」和「抢今天还没到的」是两件事。
        //     只要 at 还没到，就**没有任何理由**现在跑 —— 今天那一轮会按时来。
        //   修法：跨天补漏只在「原计划时点已经过了」时做（交给下面 2836 行那段），
        //     早上这段**只放行『原计划在 06:00~现在之前已经过点』的任务**。
        //     ⇒ 效果：昨天漏了的晚间任务，次日早上不再抢跑；等它自己时点过了再补。
        //     ⚠️ 代价（明说）：昨天漏了的任务，今天要等到它自己的时点过了才补，
        //       中间多灰几小时。这比「抢跑导致今天整轮作废」轻得多。
        const slotAlreadyPassed = at <= EARLY_CATCHUP_MIN   // 原计划在 06:00 之前（含 06:00）已经过了
        if (missedBefore && nowMin >= EARLY_CATCHUP_MIN && isMorningTask && slotAlreadyPassed) {
          // 记一笔，让boss在面板/日志里看得见"这次是补昨天的"
          try {
            t.lastSkip = ''
            t.lastCatchupNote = '补漏：上次跑于 ' + (lastRunDate || '(从未)')
              + '，今天 ' + at + ' 那一轮还没到，先补一次'
            t.lastCatchupAt = fmtLocal(Date.now())
          } catch { /* 记不上不影响补跑 */ }
          markCatchupSeen(t.id, now)
          return at
        }
        return null
      }

      // 到了今天这个点、但今天没跑过 ⇒ 照原逻辑补
      // （这里就可能跨天了：昨天漏的，今天过点后补上）
    // ⛔ 2026-10-30（boss拍板 A）：**补跑前先对账** —— 这个时点今天**已经投过**没有？
    //   投过 ⇒ 回到上次派发那个会话看它后来到底跑成没有：
    //     ① 跑成了（只是记账丢了）⇒ 补记成功，今天不再补跑；
    //     ② 还没出结果、刚投不久 ⇒ 当作还在跑，不重复投；
    //     ③ 又没干完又很久 ⇒ 真失败 ⇒ 照原规矩补（熔断照旧）。
    //   ⚠️ 10-29 实测 4 组重复就是这么来的：早上那遍跑完了、进程崩在记账之前，
    //   傍晚被判「今天没跑」⇒ 同一个时点又投了一遍 ⇒ 同一件事当天干了两遍。
    const _recon = reconcileDispatchedRun(t, at)
    if (_recon) return null
      // ⚠️⚠️ 2026-10-21 19:4x 修（boss删完会话后复查状态栏时抓到）：
      //   这里原来还有一行 `if (lastSlot === 今天+这个点) return null`
      //   —— 意思是「这个点已经处理过了就别再补」。
      //
      //   **那行是错的，它把「派发时记了一笔」当成「真跑过了」**：
      //   实测 `晨报·判读`（07:58）和 `哨兵系统·每日巡检`（09:05）
      //   的 `lastSlot` 都已经被写成「今天+那个点」，但 `lastRunDate` 是**空的**
      //   → 派发逻辑认为「这个点处理过了」→ 永远不再补 → **今天一次都没跑**。
      //
      //   判断「补不补」的唯一依据应该是 **`lastRunDate`（真跑过没有）**，
      //   不是 `lastSlot`（派发记账）。
      //   → 把那行去掉：只要「过点了 + 今天没跑成」就补。
      //   ⚠️ 不会重复补：真跑成之后 `lastRunDate` 会被写成今天，上面第 1015 行就挡住了。
      return at
    }
    // ⚠️ 2026-11-07 加：双周任务（biweekly=true）只在隔周跑
    // 判据：lastRunDate 存在且上次跑是上周 → 本周不跑
    if (t.biweekly === true && kind === 'daily') {
      const last = String(t.lastRunDate || '').trim()
      if (last) {
        const lastDate = new Date(last + 'T00:00:00')
        const thisMon = new Date(now)
        thisMon.setDate(thisMon.getDate() - thisMon.getDay() + (thisMon.getDay() === 0 ? -6 : 1)) // 本周一
        const lastMon = new Date(lastDate)
        lastMon.setDate(lastMon.getDate() - lastMon.getDay() + (lastMon.getDay() === 0 ? -6 : 1)) // 上次跑那周周一
        const weekDiff = Math.round((thisMon - lastMon) / (7 * 24 * 3600 * 1000))
        if (weekDiff % 2 === 1) {
          // 上周跑了，本周不跑
          return null
        }
      }
    }
    if (kind === 'daily') {
      // ⚠️⚠️ 2026-12-03 00:0x 修（实测抓到的真 bug：23:30 的任务被自己的补跑顶掉）
      //   病根：`lastRunDate === 今天` 这条挡得太粗。
      //     一条 23:30 的任务若在**次日 00:0x** 才跑（补的是前一天的 23:30），
      //     lastRunDate 被写成“次日” ⇒ 次日自己 23:30 那个时点被「今天已跑」挡掉
      //     ⇒ 实际变成**隔一天跑一次**。
      //   实测证据：「每日会话总结」（每日 23:30）12-02 00:02:41 跑完（补 12-01 的 23:30），
      //     随后 12-02 23:30 那一轮**被静默跳过**（lastSlot 还停在 12-01 23:30，nextRun 直接跳到 12-03）。
      //   修法：**按时点比，不按日期比** —— 只有「今天这个时点已经投过」才挡。
      //   不受影响：① 过点补跑那条路（slot 为 null 时仍按 lastRunDate 判，见上面）；
      //            ② 同一时点重复投递（lastSlot 相同即挡）。
      if (String(t.lastSlot || '') === (todayStr() + ' ' + min2hm(slot))) return null
    } else {
      // 同一个时点不重复跑（区间/间隔一天要跑好几轮）
      if (String(t.lastSlot || '') === (todayStr() + ' ' + min2hm(slot))) return null
    }
    return slot
  }

  // 闸门判定的缓存：同一天、同一模式只判一次（一天里日历不会变）
  const gateCache = new Map()

  /**
   * 今天该不该跑（日期模式：每天 / A 股交易日 / 法定工作日）。
   *
   * ⚠️ 判据**只有一份**：问 run_custom_task.py --check，
   *    跟 Windows 那条路、界面上显示的那份日历是同一套。
   *    在这里另写一遍，迟早会出现「界面说交易日、派发说不是」这种两套口径。
   *
   * 三种结果要分清（boss的规矩：不该悄悄跳过）：
   *   · run=true  → 该跑
   *   · run=false → 今天不满足模式（正常跳过，不算错）
   *   · error     → 判不出来（真故障：日历读不到）→ 记 lastError，红灯亮
   */
  /**
   * 今天该不该跑（日期模式闸门）。
   *
   * ⚠️ 判据**只有一份**：问 run_custom_task.py --check，
   *    跟 Windows 那条路、界面上显示的那份日历是同一套。
   *    在这里另写一遍，迟早会出现「界面说交易日、派发说不是」这种两套口径。
   *
   * 三种结果要分清（boss的规矩：不该悄悄跳过）：
   *   · run=true  → 该跑
   *   · run=false → 今天不满足模式（正常跳过，不算错）
   *   · error     → 判不出来（真故障：日历读不到）→ 记 lastError，红灯亮
   *
   * opts（2026-10-21 新增的三档要传东西）：
   *   weekdays      自定义星期几，数组 [1,3,5]（1=周一…7=周日）
   *   lunarMonth    农历几月
   *   lunarDay      农历几日
   *   onceDate      已经跑过的那一天（只做 1 次用）
   */
  async function gateCheck(mode, opts) {
    if (mode === 'daily') return { run: true, reason: '每天都跑', error: '' }
    const o = opts || {}
    // 缓存键要带上参数：同一个模式下、不同农历日期的判据不一样
    const key = todayStr() + '|' + mode + '|' + JSON.stringify(o)
    if (gateCache.has(key)) return gateCache.get(key)
    let res
    try {
      const args = [GATE_SCRIPT, '--check', mode]
      // 额外的 key=value 参数（weekdays=1,3,5 / lunarMonth=8 / lunarDay=15 / onceDate=… /
      //                      months=1,4,7,10 / monthDays=1 / onDate=2026-10-30）
      if (Array.isArray(o.weekdays) && o.weekdays.length) {
        args.push('weekdays=' + o.weekdays.join(','))
      }
      if (Array.isArray(o.months) && o.months.length) {
        args.push('months=' + o.months.join(','))
      }
      if (Array.isArray(o.monthDays) && o.monthDays.length) {
        args.push('monthDays=' + o.monthDays.join(','))
      }
      // ⚠️ 2026-11-06 加：「按月选日」的**年份**（填了 = 只跑那一年，一次性）
      if (o.year) args.push('year=' + o.year)
      // ⚠️ 2026-12-02 加：「每隔 N 天」
      if (o.everyDays !== undefined && o.everyDays !== '') args.push('everyDays=' + o.everyDays)
      if (o.anchorDate) args.push('anchorDate=' + o.anchorDate)
      if (o.lunarMonth) args.push('lunarMonth=' + o.lunarMonth)
      if (o.lunarDay) args.push('lunarDay=' + o.lunarDay)
      if (o.onceDate) args.push('onceDate=' + o.onceDate)
      // ⚠️ 2026-10-24 新增：指定某一天（只在那一天跑）
      if (o.onDate) args.push('onDate=' + o.onDate)
      const { stdout } = await execFileAsync(
        PYTHON_GATE,
        args,
        { timeout: 40000, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' },
      )
      res = JSON.parse(String(stdout || '').trim() || '{}')
    } catch (e) {
      // 命令跑不起来，但也可能它**已经吐了答案**（退出码非 0 之类）。
      // 能解析出来就用，别一律当成「闸门坏了」——
      // 把「今天不跑」误报成「故障」，红灯会白亮一堆。
      const outText = String(e?.stdout || '').trim()
      let parsed = null
      try { parsed = outText ? JSON.parse(outText) : null } catch { parsed = null }
      res = parsed || { ok: false, run: false, reason: '闸门读不出来：' + String(e?.message ?? e) }
    }
    const out = {
      run: res.run === true,
      reason: String(res.reason || ''),
      error: res.ok === false ? String(res.reason || '闸门读不出来') : '',
    }
    gateCache.set(key, out)
    return out
  }

  /**
   * 这条任务的日期模式，闸门要用的参数。
   *
   * ⚠️ 为什么要单独写这个函数：
   *   「只做 1 次」和「农历」两档，判据**依赖任务自己身上的字段**
   *   （onceDate / lunarMonth / lunarDay / weekdays）。
   *   派发器问闸门时必须把这些一起传过去，
   *   否则闸门拿到的是「空的任务」→ 判出来的东西是错的。
   */
  function gateOptsFor(t) {
    const mode = modeOf(t)
    const o = {}
    if (mode === 'weekly') {
      o.weekdays = Array.isArray(t.weekdays) ? t.weekdays : []
    } else if (mode === 'monthly') {
      // 2026-10-22 加：按月选日（几月 + 几号）
      // ⚠️ 2026-11-06 加：year —— 填了 = 只跑那一年（一次性），不填 = 每年都跑
      o.months = Array.isArray(t.months) ? t.months : []
      o.monthDays = Array.isArray(t.monthDays) ? t.monthDays : []
      o.year = t.year || ''
    } else if (mode === 'lunar') {
      o.lunarMonth = t.lunarMonth || 0
      o.lunarDay = t.lunarDay || 0
    } else if (mode === 'once') {
      o.onceDate = t.onceDate || ''
    } else if (mode === 'ondate') {
      // ⚠️ 2026-10-24 新增：指定某一天（只在那一天跑）
      o.onDate = t.onDate || ''
    } else if (mode === 'everyndays') {
      // ⚠️ 2026-12-02 新增：每隔 N 天（判据在 sentinel_daymodes.py，只写一遍）
      o.everyDays = t.everyDays == null ? '' : t.everyDays
      o.anchorDate = t.anchorDate || ''
    }
    return o
  }

  /**
   * 把前端传来的触发设置整理成一条任务上要存的字段。
   *
   * 规矩跟 Windows 那边一致（boss 2026-10-19 定的）：
   *   · 每天几点        → runKind=daily
   *   · 时间段（区间）  → runKind=range，区间里每 intervalMinutes 分钟跑一次
   *   · 间隔重复        → runKind=interval，从 at 起每 intervalMinutes 分钟跑一次
   *
   * ⚠️ 间隔最小 5 分钟：哨兵任务每跑一次就是**开一个新会话**，
   *    密了自己踩自己（还把额度烧了）。这里拦住，不给建。
   */
  function normalizeSchedule(payload) {
    const kind = String(payload.runKind || 'daily')
    if (SCHEDULE_KINDS.indexOf(kind) < 0) return { error: '触发方式不对' }
    // ⚠️ 2026-11-30 boss拍板：建任务必须**显式说清频次**（哪些日子跑）。
    //   修前：mode 没传时默认 'daily' ⇒ 没说清的任务被默认成每天跑（重复建设与测试任务天天跑的病根）。
    //   修法：mode 缺失或不认识 ⇒ **直接拒收**，让调用方必须显式选。
    //   兜底（老任务/绕过入口）在 modeOf() 里另有一层：缺失 ⇒ once（一次性）。
    const modeRaw = String(payload.mode === undefined || payload.mode === null ? '' : payload.mode).trim()
    if (!modeRaw) return { error: '必须选清楚频次（哪些日子跑：每天/仅交易日/只做1次/指定某一天/自定义星期/按月选日/农历/法定工作日），不选不让建' }
    const mode = modeRaw
    if (SCHEDULE_MODES.indexOf(mode) < 0) return { error: '日期模式不对' }
    const at = String(payload.at || '').trim()
    const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

    if (kind === 'range') {
      // 区间的起点：优先 timeFrom，没有就用 at
      //   （把一条「每天几点」的任务改成区间时，老任务身上没有 timeFrom，
      //     这时以 at 为准，不然改不动）
      const timeFrom = String(payload.timeFrom || payload.at || '').trim()
      const timeTo = String(payload.timeTo || '').trim()
      if (!HHMM.test(timeFrom)) return { error: '时间段的开始时刻格式不对，要 HH:mm' }
      if (!HHMM.test(timeTo)) return { error: '时间段的结束时刻格式不对，要 HH:mm' }
      if (timeFrom >= timeTo) return { error: '时间段的开始要早于结束' }
      const n = Number(payload.intervalMinutes || 60)
      if (!Number.isFinite(n) || n < MIN_INTERVAL_MINUTES) {
        return { error: '区间里每隔多少分钟跑一次，最少 ' + MIN_INTERVAL_MINUTES + ' 分钟（每跑一次就是开一个新会话）' }
      }
      payload = { ...payload, runKind: 'daily', at: timeFrom }
      const base = normalizeSchedule(payload)
      return base.error ? base : {
        ...base, runKind: kind, timeFrom, timeTo,
        intervalMinutes: Math.round(n), skipLunch: payload.skipLunch === true,
      }
    }

    if (kind === 'interval') {
      if (!HHMM.test(at)) return { error: '开始时刻格式不对，要 HH:mm' }
      const n = Number(payload.intervalMinutes || 30)
      if (!Number.isFinite(n) || n < MIN_INTERVAL_MINUTES) {
        return { error: '每隔多少分钟跑一次，最少 ' + MIN_INTERVAL_MINUTES + ' 分钟（每跑一次就是开一个新会话）' }
      }
      payload = { ...payload, runKind: 'daily' }
      const base = normalizeSchedule(payload)
      return base.error ? base : {
        ...base, runKind: kind, timeFrom: '', timeTo: '',
        intervalMinutes: Math.round(n), skipLunch: false,
      }
    }

    if (kind === 'times') {
      const arr = Array.isArray(payload.times) ? payload.times : []
      const mins = arr.map(hm2min).filter((x) => x !== null).sort((a, b) => a - b)
      if (!mins.length) return { error: 'times 至少要有一个合法时间点（HH:mm）' }
      const base = normalizeSchedule({ ...payload, runKind: 'daily', at: min2hm(mins[0]) })
      return base.error ? base : {
        ...base, runKind: kind, timeFrom: '', timeTo: '',
        intervalMinutes: 0, skipLunch: false,
        times: mins.map(min2hm),
      }
    }

    if (!HHMM.test(at)) return { error: '时刻格式不对，要 HH:mm' }

    // 「只做 1 次」是**日期模式**（boss 2026-10-21 22:45 定的：它属于「哪些日子跑」，
    //   不是「什么时候跑」）。所以 runKind 保持 daily，判「跑过没有」交给日期模式闸门。
    //
    // ⚠️ 2026-10-21 23:10：之前把 once 当成了 runKind（触发方式），
    //    boss指出这是**维度错位**——「每天几点」和「每天」本来就是同一件事说了两遍。
    //    现在改成：runKind 只有 daily/range/interval，once 下沉到 mode。
    const base = {
      runKind: 'daily', mode, at, timeFrom: '', timeTo: '',
      intervalMinutes: 0, skipLunch: false,
    }

    // 日期模式各自要的额外字段
    // ⚠️ 2026-11-11 新增：once 模式（只做 1 次）必须指定 kind 分类
    //   kind ∈ [invest, research, ops, maintenance, other]
    //   为了让一次性任务可被巡检分类、不堆积成盲区（2026-11-10 复盘暴露：无 kind 导致任务堆积无法分类）
    if (mode === 'once') {
      const validKinds = ['invest', 'research', 'ops', 'maintenance', 'other']
      const k = String(payload.kind || '').trim().toLowerCase()
      if (!k || validKinds.indexOf(k) < 0) {
        return { error: '「只做 1 次」任务必须指定 kind 分类（invest/research/ops/maintenance/other），当前值：「' + (k || '空') + '」' }
      }
      base.kind = k
    }

    if (mode === 'weekly') {
      const ws = Array.isArray(payload.weekdays)
        ? payload.weekdays.map((x) => Number(x)).filter((x) => x >= 1 && x <= 7)
        : []
      if (!ws.length) {
        return { error: '「自定义星期几」至少要选一天（一天都不选 = 永远不会跑）' }
      }
      base.weekdays = Array.from(new Set(ws)).sort()
    }
    if (mode === 'monthly') {
      // 2026-10-22 加：按月选日（几月 + 几号两个维度）
      //   「每月 1 号」  → months=[] + monthDays=[1]
      //   「每季 1 号」  → months=[1,4,7,10] + monthDays=[1]
      //   「每年 1 月 1 日」→ months=[1] + monthDays=[1]
      const rawM = Array.isArray(payload.months) ? payload.months : []
      const rawD = Array.isArray(payload.monthDays) ? payload.monthDays : []
      const ms = rawM.map((x) => Number(x)).filter((x) => x >= 1 && x <= 12)
      const ds = rawD.map((x) => Number(x)).filter((x) => x >= 1 && x <= 31)
      // ⚠️ 2026-10-28 boss定：两样**都没选** = 每天都跑（不再拦）。
      //   原来报「永远不会跑」是把两条独立维度硬拧成「必须选一样」，跟界面上
      //   「不选 = 每个月都算 / 不选 = 每天算」的口径打架。
      //   ⚠️⚠️ 但**传了却全无效**要报错（原来靠「两空必被拒」顺带拦住了非法值，
      //   一放开就把这道防线丢了）——空选和非法值不是一回事。
      if (rawM.length && !ms.length) {
        return { error: '月份只能填 1-12（你填了 ' + rawM.join('、') + '）' }
      }
      if (rawD.length && !ds.length) {
        return { error: '几号只能填 1-31（你填了 ' + rawD.join('、') + '）' }
      }
      base.months = Array.from(new Set(ms)).sort((a, b) => a - b)
      base.monthDays = Array.from(new Set(ds)).sort((a, b) => a - b)
      // ⚠️ 2026-11-06 加：**年份（选填）** —— 填了 = 只跑那一年（一次性）
      //   boss原话：「如果填写了年月日，测试一次性的；如果只是填写月日，则是每年的这个时候。」
      //   ⇒ 不填 = 每年都跑（跟原来一样，不变）；填了 = 只有那一年跑一次，明年不再来。
      const yrRaw = String(payload.year == null ? '' : payload.year).trim()
      if (yrRaw !== '') {
        if (!/^\d{4}$/.test(yrRaw)) {
          return { error: '年份要填 4 位（如 2026），不填就是每年都跑' }
        }
        const y = Number(yrRaw)
        if (!(y >= 1900 && y <= 2999)) {
          return { error: '年份要在 1900-2999 之间' }
        }
        base.year = y
      } else {
        base.year = ''
      }
    }
    if (mode === 'everyndays') {
      // ⚠️ 2026-12-02 新增：「每隔 N 天」（boss原话「没有间隔多少天执行一次」）。
      //   参数两个：
      //     everyDays   N（1-365）
      //     anchorDate  算起那天（yyyy-MM-dd）—— 固定节奏的锚点。
      //   ⚠️ 不填锚点 ⇒ **拒收**，不偷偷拿「今天」顶上：
      //     拿今天顶上看起来能用，但明天再加一条同样配置的任务，两条就**不同相位**了，
      //     而且boss事后看不出「这条到底从哪天算起」。界面会默认填成今天，看得见。
      const nRaw = String(payload.everyDays == null ? '' : payload.everyDays).trim()
      const n = Number(nRaw)
      if (!nRaw) return { error: '「每隔 N 天」要填 N（1-365）' }
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        return { error: '「每隔 N 天」的 N 要填 1-365 的整数（现在填的是「' + nRaw + '」）' }
      }
      const anc = String(payload.anchorDate == null ? '' : payload.anchorDate).trim()
      if (!anc) return { error: '「每隔 N 天」要填「算起那天」（不填就判不出来，会一项都不跑）' }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(anc)) {
        return { error: '「算起那天」格式不对，要 yyyy-MM-dd（现在填的是「' + anc + '」）' }
      }
      const ad = new Date(anc + 'T00:00:00')
      if (isNaN(ad.getTime())) return { error: '「算起那天」不是个真日期：' + anc }
      base.everyDays = n
      base.anchorDate = anc
    }
    if (mode === 'ondate') {
      // ⚠️ 2026-10-24 加：指定某一天（只在那一天跑）
      //   「10 月 30 日跑一次」→ onDate=2026-10-30
      //   ⚠️ 与 once 的区别：once = 「今天没跑过就跑」（今天建会立刻补跑），
      //      ondate = 「就那天跑」（今天建，今天不跑，到那天才跑）。
      const od = String(payload.onDate || '').trim()
      if (!od) {
        return { error: '「指定某一天」要填日期（不填 = 永远不会跑）' }
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(od)) {
        return { error: '「指定某一天」的日期格式不对，要 yyyy-MM-dd' }
      }
      base.onDate = od
    }
    if (mode === 'lunar') {
      const lm = Number(payload.lunarMonth)
      const ld = Number(payload.lunarDay)
      if (!Number.isFinite(lm) || lm < 1 || lm > 12) {
        return { error: '农历月份要在 1-12 之间' }
      }
      if (!Number.isFinite(ld) || ld < 1 || ld > 30) {
        return { error: '农历日要在 1-30 之间' }
      }
      base.lunarMonth = lm
      base.lunarDay = ld
    }
    return base
  }

  /** 探针用：把一个值的结构原样描述（键名 + 类型），不解释不加工。 */
  function shapeOf(v) {
    if (v === null || v === undefined) return String(v)
    if (Array.isArray(v)) return { arrayLen: v.length, first: shapeOf(v[0]) }
    if (typeof v !== 'object') return typeof v + ':' + String(v).slice(0, 60)
    const o = {}
    for (const k of Object.keys(v).slice(0, 20)) o[k] = shapeOf(v[k])
    return o
  }

  /**
   * 找出「这个目录该归哪个工作区」，没有就给它建一个。
   *
   * ⚠️ 为什么不能手改 workspace.json（2026-10-20 23:50 踩到）：
   *   手改是**扛不过 DSH 重启**的 —— DSH 内存里持有工作区状态，
   *   重启后会用它自己的状态把文件覆盖回去，我加的 sessionIds 全被清掉。
   *   （跟之前改 schedule.json 被 DSH 写回，是同一类坑。）
   *   所以补挂必须**在进程内**走 DSH 官方的接口。
   *
   * ⚠️ 为什么有的目录挂不上（2026-10-20 23:35 查实）：
   *   DSH 的工作区是**按目录精确匹配**的 ——
   *   candidateMatches(id, path) = 会话的 canonical cwd === 工作区 path。
   *   子目录 ≠ 父目录 → 挂在父工作区上会被 DSH 自己过滤掉。
   *   所以子目录的会话，得**给那个子目录建一个工作区**再挂。
   */
  async function workspaceForPath(dir) {
    const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : (ctx.workspaceRegistry || null)
    if (!reg) return null
    // ① 正好有
    try {
      const hit = await reg.resolveByPath(dir)
      if (hit) return hit
    } catch { /* 目录不存在之类的，接着往下走 */ }
    // ② 没有就建一个 —— ⚠️⚠️ 但**只能建在 <WORKSPACE_ROOT> 的一级目录上**（boss 2026-10-21 定）
    //
    //   原来这里是「在哪个目录就在哪个目录建工作区」→
    //   任务跑在 `<WORKSPACE_ROOT>/<工作区产物目录>\scripts` 时，
    //   就会在**那个二级目录**上建一个工作区（boss在左侧就看到一堆碎片工作区）。
    //
    //   现在：**先收到一级目录**（研究 / 生活事情 / 管理），
    //   一级目录已有工作区就用它；没有才在一级目录上建。
    //   ⚠️ 不在 <WORKSPACE_ROOT> 下面的目录（别的盘、别的根）→ 不建，如实报「没有匹配的工作区」。
    const first = firstLevelUnderDeepseek(dir)
    if (!first) {
      return { error: '这个目录不在 <WORKSPACE_ROOT> 的一级目录下面，没有对应的工作区' }
    }
    try {
      // 一级目录自己是不是已经有工作区了？
      const hit = await reg.resolveByPath(first)
      if (hit) return hit
    } catch { /* 还没有，接着建 */ }
    try {
      const { realpathSync } = await import('node:fs')
      const canonical = realpathSync(first)
      // 标题取**一级目录名**（boss要的就是「研究」「生活事情」「管理」这种）
      const parts = canonical.replace(/\\/g, '/').split('/').filter(Boolean)
      const title = parts.length ? parts[parts.length - 1] : canonical
      return await reg.createCanonical(canonical, title)
    } catch (e) {
      return { error: String(e?.message ?? e) }
    }
  }

  /**
   * 这个路径在 <WORKSPACE_ROOT> 下面的**一级目录**是哪一级。
   *
   * ⚠️ boss 2026-10-21 定：「**只关联 <WORKSPACE_ROOT> 路径下的一级文件夹**
   *   （如研究、生活事情、管理），**不要用二级文件夹的路径**
   *   （如 <WORKSPACE_ROOT>\研究\核心资产）」。
   *
   * 返回值：
   *   '<WORKSPACE_ROOT>\\研究'  ← 研究自己或它下面的子目录，都归到这一级
   *   null                  ← 不在 <WORKSPACE_ROOT> 下面（或者就是 <WORKSPACE_ROOT> 本身）
   *
   * 为什么要单独一个函数（而不是在各处现写）：
   *   这条规则**只有一处口径** —— 建工作区、挑工作区、补挂会话，三处都要用。
   *   各写一遍必然走样（一处改了另一处没改，就是「有的挂一级有的挂二级」）。
   */
  function firstLevelUnderDeepseek(p) {
    // ⚠️ 2026-11-21 加：**先把重复分隔符并成一个**。
  //   病根（实测）：有的任务 cwd 存成了 `<WORKSPACE_ROOT>\\研究`（双反斜杠，
  //   多半是脚本/接口传参时转义多加了一层）。Windows 路径允许重复分隔符，
  //   所以会话照样跑得起来、也不报错；但这里只做「反斜杠→斜杠」不合并，
  //   就变成 `<WORKSPACE_ROOT>//研究`，**开头对不上 `<WORKSPACE_ROOT>/`** ⇒ 工作区显示空白。
  //   ⇒ 这里合并重复分隔符，「路径能跑」与「工作区显示得出来」两条口径一致。
  const norm = (x) => String(x || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '')
    const s = norm(p)
    if (!s) return null
    const root = '<WORKSPACE_ROOT>'
    // 正好就是 <WORKSPACE_ROOT> 本身 → 没有更上的一级
    if (s.toLowerCase() === root.toLowerCase()) return null
    if (!s.toLowerCase().startsWith(root.toLowerCase() + '/')) return null
    const rest = s.slice(root.length + 1)
    const seg = rest.split('/').filter(Boolean)
    if (!seg.length) return null
    // 只要**第一段**：研究/核心资产/研究数据库/scripts → 研究
    return root + '/' + seg[0]
  }

  /**
   * 某个目录「算哪个工作区」—— 界面上「工作区」那一列显示的就是它。
   *
   * ⚠️ 2026-10-24 00:5x 加（boss要「每个 tab 的任务列后面加一个工作区列」）：
   *   口径跟 2026-10-21 定的「工作区只关联一级目录」**同一份规则** ——
   *   `<WORKSPACE_ROOT>\研究\核心资产\期权监控` 显示 **研究**，不是二级/三级目录名。
   *   规则只写这一处，表格、历史、任务回收站都调它，避免各页显示不一样。
   */
  function workspaceNameOf(p) {
    const first = firstLevelUnderDeepseek(p)
    if (!first) return ''
    const seg = first.split('/').filter(Boolean)
    return seg.length ? seg[seg.length - 1] : ''
  }

  /**
   * 把没挂工作区的哨兵任务会话补挂上去。
   *
   * boss 2026-10-20 22:55 要的：老逻辑建的会话（09:46-18:38 那批）从来没挂过工作区，
   * boss在左侧看不见。修好之后新跑的都自动挂了，但**历史那批不会自动补**。
   */
  async function attachOwnSessions() {
    const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : (ctx.workspaceRegistry || null)
    if (!reg) return { ok: false, error: '拿不到工作区登记处' }

    // 收集所有会话的 id 和工作目录
    const rows = []
    const seen = new Set()
    const push = (id, cwd) => {
      const sid = String(id || '')
      if (!sid || sid.indexOf('sentinel-task-') !== 0 || seen.has(sid)) return
      if (!cwd) return
      seen.add(sid)
      rows.push({ id: sid, cwd: String(cwd) })
    }
    try {
      const live = ctx.get('sessions')
      if (live && typeof live.list === 'function') {
        for (const s of live.list() || []) push(s?.id, s?.header?.cwd)
      }
    } catch { /* 读不到就只用存储那份 */ }
    try {
      // ⚠️ sessionPersistence 是**注入式服务**，插件没在 inject 里声明它，
      //   所以要用 ctx.get('sessionPersistence') 拿（不能直接 ctx.sessionPersistence）。
      const store = ctx.get('sessionPersistence') || ctx.sessionPersistence
      if (store && typeof store.list === 'function') {
        for (const snap of (await store.list()) || []) push(snap?.header?.id, snap?.header?.cwd)
      }
    } catch { /* 读不到就只靠 live 那份 */ }
    try {
      // 探针（2026-10-20 23:57）实测：sessionPersistence.list() 返回 184 条、
      // sessionQuery.listSessions() 也是 184 条，**都没有截断**。
      // 两个来源都取，取并集（哪个能读到算哪个）。
      const q = ctx.get('sessionQuery') || ctx.sessionQuery
      if (q && typeof q.listSessions === 'function') {
        for (const rec of (await q.listSessions()) || []) push(rec?.id || rec?.header?.id, rec?.cwd || rec?.header?.cwd)
      }
    } catch { /* 读不到就靠上面那个 */ }

    // 已经挂上的跳过
    const done = new Set()
    for (const w of reg.list() || []) {
      for (const sid of w.sessionIds || []) done.add(sid)
    }
    const todo = rows.filter((r) => !done.has(r.id))

    const byDir = new Map()
    for (const r of todo) {
      const key = r.cwd.replace(/\\/g, '/').toLowerCase()
      if (!byDir.has(key)) byDir.set(key, [])
      byDir.get(key).push(r)
    }

    const report = { total: rows.length, already: rows.length - todo.length, attached: 0, failed: 0, created: [] }
    for (const [, group] of byDir) {
      const ws = await workspaceForPath(group[0].cwd)
      if (!ws || ws.error) { report.failed += group.length; continue }
      if (ws.title && report.created.indexOf(ws.title) < 0) report.created.push(ws.title)
      for (const r of group) {
        try {
          await ws.attachSession(r.id)
          report.attached += 1
        } catch {
          report.failed += 1
        }
      }
    }
    return { ok: true, report }
  }

  /**
   * 新建 agent 时的模型参数：取 DSH 的「默认模型」。
   *
   * ⚠️ 不传会出事（2026-10-20 踩到）：
   *    不给模型 → 系统提示词模板里的 `{{model}}` 取不到值 →
   *    agent 起来就报错（agent/error: prompt variable "{{model}}" has no value），
   *    而这个错误在 DSH 内部是被**静默吞掉**的，界面上只看得到
   *    「会话开成了，但这一轮没跑出内容」。
   *
   * 取法跟 listModels 里一样：ctx.get('agentDefaultModel').currentSelection()。
   */
  function defaultAgentOptions() {
    try {
      const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : (ctx.agentDefaultModel || null)
      const sel = adm?.currentSelection?.()
      if (sel && sel.model) {
        return {
          provider: sel.provider,
          model: sel.model,
          ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}),
        }
      }
    } catch { /* 取不到就让 DSH 自己兜底 */ }
    return {}
  }

  /**
   * DSH 当前的默认模型（显示用）——「这条任务实际会用哪个模型」。
   *
   * ⚠️ 2026-10-22 00:40 加（boss反馈「备用的模型没起作用」时查出来的）：
   *   哨兵任务**默认都用 DSH 的全局默认模型**跑（除非任务自己配了主模型）。
   *   这个值以前**界面上看不见** → boss以为「配了就会用」，实际根本没接上。
   *   ⇒ 现在把它显示出来，让「这条任务到底用哪个模型」是**可见的**。
   */
  function currentDefaultModelLabel() {
    try {
      const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : (ctx.agentDefaultModel || null)
      const sel = adm?.currentSelection?.()
      if (sel && sel.model) {
        const prov = String(sel.provider || '').trim()
        const mdl = String(sel.model || '').trim()
        return {
          id: prov ? prov + '::' + mdl : mdl,
          label: prov ? (prov + ' / ' + mdl) : mdl,
          provider: prov,
          model: mdl,
        }
      }
    } catch { /* 取不到就空着 */ }
    return { id: '', label: '', provider: '', model: '' }
  }

  /**
   * 这条任务**实际会用**的模型链。
   *
   * ⚠️ 这是「显示」用的，**执行**用的是 runOwnTask 里那份（2026-10-22 00:50 接上的）。
   *    两边必须同口径 —— 一处一份算法，早晚走样。
   *
   * ⚠️⚠️ 2026-10-23 18:5x：**直接复用 `taskModelChain()`**，不再自己算一遍。
   *   原因：加了「全局主模型」之后，显示侧和执行侧的链头不一样了
   *   （显示侧第一位还是备用链、没算上全局主模型）⇒ 会出现「界面显示的链」≠「实际跑的链」。
   *   ⇒ 一处算、两边用，永不走样。
   */
  function effectiveChain(taskId) {
    const c = readTaskConfig(taskId)
    const def = currentDefaultModelLabel()
    const gp = globalPrimaryModel()
    const chain = taskModelChain({ id: taskId })
    const head = chain.length ? chain[0] : null
    // 「走默认模型」＝ 既没配任务自己的主模型、也没设全局主模型
    const usingDefault = !(c && c.model) && !gp
    return {
      chain: chain.map((x) => x.label),
      chainRefs: chain.map((x) => ({ id: x.id, label: x.label })),
      usingDefault,
      defaultModel: def.label,
      // 界面上「模型」那一列显示什么
      primaryLabel: usingDefault ? (def.label || '（DSH 默认模型，取不到）') : (head ? head.label : ''),
      // ⚠️ 2026-10-23 18:5x：全局主模型的标签（前端要能显示「用的是全局主模型 X」）
      globalPrimaryLabel: gp ? gp.label : '',
      hasFallbacks: globalFallbacks().some(Boolean),
    }
  }

  /**
   * 找出「这个目录该归哪个已登记工作区」。
   *
   * ⚠️⚠️ boss 2026-10-21 定：**只认 <WORKSPACE_ROOT> 的一级目录**
   *   （研究 / 生活事情 / 管理），**不要用二级目录**（如 <WORKSPACE_ROOT>\研究\核心资产）。
   *
   * 判定顺序（**一级判定必须排在精确匹配前面**）：
   *   ⓪ 目录在 <WORKSPACE_ROOT> 下面 → **只在一级目录的工作区里选**
   *      （哪怕二级目录自己登记成了工作区，也**一律不认**）
   *   ① 目录正好等于某个工作区 → 就用它（不在 <WORKSPACE_ROOT> 下面的目录走这条）
   *   ② 目录在某个工作区下面 → 用**最近的那一层**
   *   ③ 都不是 → 没有（会话会落到「未分组」）
   *
   * ⚠️⚠️ 为什么一级判定要排在精确匹配**前面**（2026-10-21 自测抓到的）：
   *   原来第 ① 步「精确匹配」先跑 → 只要**有人**在二级目录上登记过工作区
   *   （旧的补挂逻辑会建），任务就被挂到那个二级上，
   *   **压根走不到一级判定** —— 我第一版改完自测就是红的。
   *   症状和「没改」一模一样：会话还是挂在 <WORKSPACE_ROOT>\研究\核心资产\… 上。
   */
  function resolveWorkspaceFor(cwd) {
    const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : (ctx.workspaceRegistry || null)
    if (!reg) return null
    let list = []
    try { list = reg.list() || [] } catch { return null }
    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const needle = norm(cwd)
    if (!needle) return null

    // ⓪ 在 <WORKSPACE_ROOT> 下面 → **只在一级目录的工作区里选**
    //
    //   原来这里是「在所有工作区里找最深的那个父级」→
    //   只要有人**在二级目录上建过工作区**（旧的补挂逻辑会建），
    //   任务就会被挂到那个二级上 → 左侧出现一堆碎片工作区。
    const first = firstLevelUnderDeepseek(cwd)
    if (first) {
      const f = norm(first)
      const hit = list.find((w) => norm(w.path) === f)
      if (hit) return hit
      // 一级目录还没登记成工作区 → 往上退到**已登记**的那个更上层
      //   （例如 <WORKSPACE_ROOT>\研究 没登记，但 <WORKSPACE_ROOT> 登记了 → 用 <WORKSPACE_ROOT>）
      const upper = list
        .filter((w) => {
          const p = norm(w.path)
          return p && f.startsWith(p + '/')
        })
        .sort((a, b) => norm(b.path).length - norm(a.path).length)
      if (upper[0]) return upper[0]
      return null
    }

    // ① 精确（不在 <WORKSPACE_ROOT> 下面的目录走这条）
    const exact = list.find((w) => norm(w.path) === needle)
    if (exact) return exact
    // ② 往上找最近的一层
    const cands = list
      .filter((w) => {
        const p = norm(w.path)
        return p && needle.startsWith(p + '/')
      })
      .sort((a, b) => norm(b.path).length - norm(a.path).length)
    return cands[0] || null
  }

  /**
   * 把一条会话挂到它该在的工作区下（这样boss在左侧看得见）。
   *
   * ⚠️ 为什么必须做这一步（2026-10-20 boss发现「下午跑的两个任务，窗口里都看不到」）：
   *   DSH 左侧的会话是**按工作区分组**显示的。
   *   官方建会话走 `SessionCommandController.create()`，建完立刻 `workspace.attachSession(sessionId)`，
   *   会话就归到那个工作区下面。
   *   而哨兵任务原来直接 `ctx.agents.create()` —— **只建了会话、没挂工作区**，
   *   于是它落进「未分组」，boss在左侧的工作区里根本看不到。
   *   （会话文件是有的、对话是跑了的，只是「没挂上架子」。）
   *
   * 挂不上去也不该拦住任务本身：跑任务是正事，显示是加分项。
   * 所以这里失败只记一笔，不抛。
   */
  async function attachSessionToWorkspace(sessionId, cwd) {
    const target = resolveWorkspaceFor(cwd)
    if (!target) return { attached: false, reason: '没有匹配的工作区' }
    try {
      await target.attachSession(sessionId)
      return { attached: true, workspace: target.title || target.path, path: target.path }
    } catch (e) {
      return { attached: false, reason: String(e?.message ?? e), workspace: target.title || target.path }
    }
  }

  /**
   * 触发一条哨兵任务：开新会话 → 投提示词 → 等它跑完。
   *
   * 用的是 DSH 的 `ctx.agents.create()`（Host 侧 API）：
   *   建一个带新 sessionId 的 agent，等于开了一个新会话窗口；
   *   然后 followup() 把固定提示词投进去，agent 就会跑这一轮。
   */
  /**
   * 这条错误是不是「限流」引起的？
   *
   * ⚠️ boss 2026-10-22 00:50 定的口径：**只限流类错误才换下一个模型**。
   *   其他失败（脚本错、参数错、提示词没带指令）**不换**——
   *   换了也是同样的错，白烧额度还把真故障盖住了。
   *
   * 判据：关键字匹配。覆盖各家渠道常见的说法：
   *   429 / too many requests / rate limit / quota / 限流 / 配额 / 并发超限 …
   */
  function isRateLimitError(msg) {
    // ⚠️ 2026-10-24 15:3x：判据统一到 `rescue_watch.isModelSideError`（boss 15:24「A 也做」）。
    //   原来这里只认 429/quota 那 16 个词；近 48 小时 17 次模型失败里只认出 3 次
    //   ⇒ 定时任务撞上 401 / 模型名不认识 / 网关没出口，备胎从头到尾没上场。
    //   现在跟会话接力同一份判据，改一处两边都生效。
    return isModelSideError(msg)
  }

  /**
   * 这个任务该按哪条模型链跑。
   *
   * 链的构成（boss 2026-10-19 定的「统一规划」）：
   *   主模型（任务自己配的） → 备用 1 → 备用 2 …（全局统一那 5 个）
   * 没配主模型时，第一位是 **DSH 的默认模型**（保持旧行为，不改老任务的表现）。
   */
  function taskModelChain(t) {
    const c = readTaskConfig(t && t.id)
    const gp = globalPrimaryModel()
    const def = defaultAgentOptions()
    const out = []
    const seen = new Set()
    const add = (x) => {
      if (!x || !x.id || seen.has(x.id)) return
      seen.add(x.id)
      out.push(x)
    }

    // ⚠️⚠️ 2026-11-11 08:40 boss拍板（选项 A）：**任务自己设的主模型优先于全局主模型**。
    //   原来顺序是「全局主模型 → 任务自设」，只要全局主模型设了，任务单独配的模型
    //   永远排在第二、一次都轮不到（晨报配的 MiniMax 就一直被 Kilo Nemotron 盖住）。
    //   ⇒ 现在：**任务自设的主模型排链头**，没设的才落到全局主模型 ⇒ 设了就用得上。
    //   影响面：只有单独设了主模型的任务变（现在 = 晨报、夜间做梦·记忆沉淀），
    //   其余没设的任务照旧走全局主模型，表现不变。

    // ① **任务自己配的主模型**（2026-11-11 起：优先于全局主模型）
    if (c && c.model) add(normalizeModelRef(c.model))
    // ② **全局主模型**（boss 2026-10-23 18:5x 定的「主模型 + 5 个备用放一处」；
    //    2026-11-11 起降为任务自设的兜底）
    add(gp)
    // ③ DSH 默认模型（**任务自设和全局主模型都没配时才用**，保持老行为）
    if (!(c && c.model) && !gp && def && def.model) {
      add({
        id: def.provider ? def.provider + '::' + def.model : def.model,
        provider: def.provider || '',
        model: def.model,
        label: def.provider ? (def.provider + ' / ' + def.model) : def.model,
      })
    }
    // ④ 备用链（全局统一那 5 个）
    for (const f of fallbackChainOnly()) add(f)
    return out
  }

  /**
   * 把模型引用变成 agentOptions（派发时要塞给 DSH 的参数）。
   */
  function agentOptionsForModel(ref) {
    if (!ref || !ref.model) return {}
    return {
      provider: ref.provider || undefined,
      model: ref.model,
    }
  }

  /**
   * 派发一条哨兵任务：**按模型链重试**（2026-10-22 00:50 接上的那根线）。
   *
   * ⚠️ 这是boss 2026-10-22 反馈「备用的模型没起作用」的修复：
   *   原来 `modelChain()` **只用来显示**，派发时压根没调用它
   *   ⇒ 任务一直用 DSH 默认模型跑，主模型和 5 个备用**一次都没生效过**。
   *   现在这里真的按链走。
   *
   * 规矩（boss 2026-10-22 00:50 拍板）：
   *   · 链的顺序：主模型 → 备用 1 → 备用 2 …
   *   · **只有限流类错误才换下一个**（429/quota/rate limit…）
   *     其他失败不换——换了也是同样的错，白烧额度还把真故障盖住。
   *   · 换之前**等 10 秒**（boss 2026-10-19 定的「限流了就等 10 秒换下一个」）。
   *
   * @returns { sessionId, modelUsed, modelTried[] }
   */
  async function runOwnTaskWithChain(t, presetSessionId) {
    const chain = taskModelChain(t)
    const tried = []
    if (!chain.length) {
      // 一条模型都拿不到 → 走老路（DSH 自己兜底）
      const sid = await runOwnTaskOnce(t, presetSessionId)
      return { sessionId: sid, modelUsed: '', modelTried: [] }
    }
    // ⚠️⚠️ 2026-10-24 20:0x：boss 19:2x 定的口径 ——
    //   「**所有的模型切换只是允许用我们的备用模型**」。
    //   原来链是：主模型 → 任务自配模型 → DSH 默认 → 5 个备用
    //   ⇒ **换模型可能换到不在备用链上的**（任务自配模型 / DSH 默认模型），
    //   跟boss这句冲突。
    //   ⇒ 现在：**第 1 次**用链头（主模型，那是起点不是「切换」）；
    //     **第 2 次起只准用备用链上的模型**，别的模型一律不许换过去。
    //   （现在配置里任务自配模型是空的、全局主模型已设 ⇒ 实际链本来���是主模型+5 备用，
    //     这道闸是**把口径钉死**，防以后有人改了配置就破例。）
    const fbIds = new Set(fallbackChainOnly().filter(Boolean).map((x) => String(x.id)))
    let lastErr = null
    // ⚠️⚠️ 2026-10-27 23:5x：**本轮实际用的会话 id**。
    //   原来这里只有 `presetSessionId`（手动跑那条路传进来；自动派发那条路是**空的**）
    //   ⇒ 第 2 轮换模型时传进去的还是空 ⇒ `rerunOwnTaskSameSession` 里
    //   `agents.get('')` 拿到 null ⇒ 抛「换不了模型：会话 undefined 已经不在」
    //   ⇒ 整条判失败（10-27 晚 20:40~22:30 七条全栽在这）。
    //   ⇒ 现在：**第 1 轮建出来的会话 id 记在这里，后面几轮都传它**
    //   （同一个会话里换模型续跑 ⇒ 守住「只开一个会话」）。
    let liveSid = String(presetSessionId || '').trim()
    try {
      for (let i = 0; i < chain.length; i++) {
      const ref = chain[i]
      if (i > 0 && !fbIds.has(String(ref.id))) {
        // 不在备用链上的模型：跳过，不换过去（boss 19:2x 的口径）
        continue
      }
      tried.push(ref.label)
      // ⚠️⚠️ 2026-10-27 23:5x：还有下一个模型要试 ⇒ **这一轮不许释放会话**。
      //   不释放，`rerunOwnTaskSameSession` 才拿得到 `agents.get(sid)`，
      //   才能在**同一个会话**里换模型续跑（boss 10-27 13:5x 定的「只开一个会话」）。
      //   链走完（或直接成功）时这个标志会清掉 ⇒ 会话照常释放，不留垃圾。
      if (i < chain.length - 1) {
        t.__sentinelKeepSession = true
      }
      // ⚠️⚠️ 2026-10-27 13:5x boss定的口径：**换模型就在原本的会话里，不许另开新会话**。
      //   原来这里（2026-10-22 01:25 加的那句「换模型必须换会话 id」）一限流就开新会话，
      //   今天（10-27）午间额度用尽那次被它放成了一次几十个会话。
      //   现在：第 1 次正常建会话投递；之后限流 → 在**同一个会话**里换模型 + 重投提示词。
      //   （为什么不用 create 再开：create 用同一个 id 会报「会话已存在」，
      //     所以才有了 `rerunOwnTaskSameSession` 那条路，用 selectModel + prompt 续跑。）
      const sid = liveSid
      try {
        const done = i === 0
          ? await runOwnTaskOnce(t, sid, ref)
          : await rerunOwnTaskSameSession(t, sid, ref)
        // ⚠️ 2026-10-27 23:5x：把第 1 轮**实际建出来的**会话 id 记住
        //   （runOwnTaskOnce 内部自己生成 id 时，外面拿不到 ⇒ 这里兜住）。
        if (!liveSid) {
          liveSid = String(done || '').trim()
          if (!liveSid) liveSid = String(t.__sentinelLastSessionId || '').trim()
        }
        // ⚠️ 2026-11-20 新增：换模型成功后回写任务的 modelTried / lastUsedModel，
        //   复用执行路由的 writebackRescuedModel 逻辑，让界面实时看到实际用的模型。
        if (i > 0 && liveSid) {
          try {
            await writebackRescuedModel({
              sessionId: liveSid,
              provider: ref.provider,
              model: ref.model,
              label: ref.label
            })
          } catch { /* 回写失败不挡主流程 */ }
        }
        return { sessionId: done, modelUsed: ref.label, modelTried: tried }
      } catch (e) {
        const msg = String(e?.message ?? e)
        lastErr = e
        // ⚠️ 2026-10-27 23:5x：**换模型时如果会话 id 是空的**，那是变量没接上
        //   （原来会抛「换不了模型：会话 undefined 已经不在」，白白把整条判失败）。
        //   这种时候**退回到「重新建一个会话」**，
        //   而不是直接报错 —— 宁可多一个会话，也别让已经跑成的活被判成没干成。
        if (i > 0 && !String(sid || '').trim()) {
          const err2 = new Error('换模型时会话 id 为空（内部变量没接上），且链上还有备用模型')
          err2.sentinelNeedHuman = true
          err2.sentinelTried = tried
          throw err2
        }
        // 只有限流类错误才换下一个（boss 10-22 定的口径）；
        // rerun 那条路抛的「换完还是没干成」用 sentinelRetryable 标记（它本身不带 429 字样）。
        if (!isRateLimitError(msg) && !e.sentinelRetryable) {
          throw e
        }
        const hasNext = i < chain.length - 1
        if (!hasNext) {
          // 链走完了还是限流 → 报错（但把试过哪些模型说清楚，便于排查）
          // ⚠️ 2026-10-24 19:4x：这是「备用用尽」的那一步 ⇒ **叫人接管**（boss 19:2x 定的口径）。
          //   原来只 throw，界面和企微都不响 ⇒ boss不知道要接管。
          const err = new Error('限流了，试过 ' + tried.length + ' 个模型都不行：'
            + tried.join(' → ') + '（最后一个错误：' + msg + '）')
          err.sentinelNeedHuman = true
          err.sentinelTried = tried
          err.sentinelLastError = msg
          throw err
        }
        // 限流了 → 等 10 秒换下一个（boss 10-19 定的「限流了就等 10 秒换下一个」）
        try {
          await new Promise((r) => setTimeout(r, 10000))
        } catch { /* 等不了就算了，直接换 */ }
      }
      }   // ← for 循环结束
      throw lastErr || new Error('模型链走完了也没跑成')
    } finally {
      // ⚠️ 2026-10-27 23:5x：链走完 ⇒ 清掉「保留会话」标志。
      //   （会话由 runOwnTaskOnce 的 finally 释放；这里只清标志，别让下一轮误判。）
      try { delete t.__sentinelKeepSession } catch { /* 清不掉也不拦 */ }
      try { delete t.__sentinelLastSessionId } catch { /* 同上 */ }
    }
  }
  async function runOwnTask(t, presetSessionId) {
    const r = await runOwnTaskWithChain(t, presetSessionId)
    return r.sessionId
  }

  /**
   * 哨兵自动任务的**统一硬约束**（2026-10-22 18:5x 加）
   *
   * ⚠️ 为什么加这个（两件事都是实测出来的，不是想当然）：
   *
   * ① **不许改boss的记忆/规则文件**
   *    实测（读 69 个哨兵会话 7967 帧统计）：
   *      · GBrain 六检体检那一场改了 `管理\memory\执行规则表.md`（自己加了条 E3 规矩）
   *      · 数据库护栏巡检那一场改了 `研究\memory\IRON_DB_GOVERNANCE.md`、`IRON_ENGINEERING.md`
   *      · 产业链节点巡检那一场改了 `MEMORY_EXTERNAL.md`
   *    问题不在「改了不好」，在于：①是**半夜自动跑**的 ②**没人授权**它改
   *    ③ 改在几千帧的救火会话里，**boss根本看不到**。
   *    ⇒ 自动任务一律不许动这些文件；真要改，只能在**boss在场的会话**里改。
   *
   * ② **返回码 1 大概率不是「脚本挂了」**
   *    实测：巡检类脚本的返回码是**业务语义** —— 0=全绿 / 1=查出问题 / 2=脚本自身异常。
   *    但哨兵任务的提示词写的是「失败了把完整报错贴出来」→
   *    AI 看到返回码 1 就当成「跑失败了」，于是每晚去「修」一个其实跑得好好的脚本
   *    （实测那一场烧了 1223 次工具调用，而体检 bat 第 3 条命令就跑成功了）。
   *    ⇒ 把语义写进提示词，让它**先看输出再判断**。
   */
  function ownTaskGuardrails(t) {
    return [
      '',
      '## ⛔ 自动任务通用铁律（2026-11-02 boss拍板精简）',
      '',
      '**1. 返回码 1 不等于「脚本挂了」—— 先看输出再判断**',
      '返回码是**业务语义**，不是进程成败：',
      '- `0` = 全绿（真跑通了，而且没查出问题）',
      '- `1` = **查出问题了**（脚本跑成功了，它发现异常并已告警）—— 这是它该干的活，**不是故障**',
      '- `2` = 脚本自身异常（真故障，这才需要处理）',
      '⇒ 看到返回码 1 **不要去「修」脚本**，那是它在正常履职；只有返回码 2、或输出里有 Traceback / 找不到文件 / 权限错误，才是真故障。',
      '',
      '**2. 其余通用铁律**（不许改记忆文件／只做计划内的活／收工日志走并发安全工具／模型链只报不改／报告写法／执行纪律）：',
      '一律按 **《scheduled-task-execution》技能「哨兵自动任务·通用纪律」** 执行；**开工前先查 gbrain 确认口径**，拿不准就照该技能办。',
      '',
      '**3. ⭐ 报告给boss看的样子（2026-11-07 boss加·这三条最容易漏，天天犯）**',
      '① **开头必须有 `## 本次重点` 摘要块**（结论／关键数字／要你定的／交付物 四行），下面是正文展开；',
      '② **「结构简单」不等于「信息简单」** —— 表格里**不许留「待确认」「P?」「待从报告中确认」这类占位**，',
      '   要写什么就回查产物文件把**真值**填上；「关键数字」要给完整清单（如 `P0×2、P1×2，共 6 条`），不许只给一个总数；',
      '③ **交付物每一项都给可点链接**（`[文件名](<示例路径>)`），**不许用反引号包路径**（渲染成灰字、点不开＝没给），',
      '   并且**用 `present` 工具把交付物发成文件卡片**（markdown 链接是补充，卡片是最稳的打开方式，两样都要有）。',
      '   ⚠️ 实测今早（11-07）6 个自动任务会话：present 卡片 0 次、反引号路径 6 处、占位符 8 处 ⇒ boss要复制粘贴才能打开文件。',
      '   判据细节见技能《scheduled-task-execution》通用纪律 §6.1／§6.2 与《task-completion-report》第 0.5.1 节。',
      '',
    ].join('\n')
  }

  async function runOwnTaskOnce(t, presetSessionId, modelRef) {
    const prompt = String(t.prompt || '').trim()
    if (!prompt) throw new Error('任务没有提示词，跑不了')
    const rawCwd = String(t.cwd || ownTaskCwd)
    const sessionId = String(presetSessionId || ('sentinel-task-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)))
    // ⚠️ 2026-10-27 23:5x：把「本次实际用的会话 id」**回传给调用方**。
    //   否则自动派发那条路（presetSessionId 是空的）外面拿不到 id，
    //   换模型那步就没法在同一个会话里续跑 ⇒ 报「会话 undefined 已经不在」。
    try { t.__sentinelLastSessionId = sessionId } catch { /* 记不上不影响 */ }

    // ⚠️ 先定好「这个会话该挂在哪个工作区下」，再建会话（2026-10-20 boss发现「跑完的窗口看不见」）。
    //
    //   为什么要先定：DSH 挂会话时会核对「会话的工作目录 == 工作区的路径」，
    //   不一致直接拒。所以工作目录得**跟着工作区走**，
    //   否则任务跑在子目录（缠论分析\脚本）时永远挂不上去。
    //
    //   任务真正干活的地方由**提示词里写的 cd** 决定（哨兵任务的提示词都写死了工作目录），
    //   会话的起手目录对齐到工作区，不影响它执行什么。
    //
    // ⚠️ ws 可能是 null（目录不属于任何工作区）—— 那就用原目录，
    //    **不能因为挂不上工作区就让任务跑不成**（2026-10-20 自测抓到的）：
    //    跑任务是正事，显示是加分项。
    const ws = resolveWorkspaceFor(rawCwd)
    const cwd = (ws && ws.path) ? ws.path : rawCwd

    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd },
      // ⚠️ 2026-10-22 00:50：这里现在**真的用**传进来的模型了。
      //   原来恒等于 `defaultAgentOptions()`（DSH 默认模型），
      //   ⇒ 主模型和 5 个备用**从来没生效过**（boss反馈「备用的模型没起作用」的根因）。
      //   modelRef 传空 = 老行为（用 DSH 默认模型），保证没配主模型的老任务行为不变。
      agentOptions: modelRef
        ? agentOptionsForModel(modelRef)
        : (t.agentOptions || defaultAgentOptions()),
      // ⚠️ preset 不是 create 的参数，要在 setup 里给会话发事件（2026-10-20 查实）：
      //    它走的是会话事件 `agent-preset/selected`，而且**必须在会话还是空白时设置**
      //    （没开始任何轮次之前；一旦开始过，DSH 会报 agent-preset/locked）。
      //
      //    为什么要设：不设的话哨兵任务建的会话 preset 是 None，
      //    **这个会话没有任何工具**（执行命令、读写文件全没有）→
      //    AI 收到「去跑这个脚本」只能回「我没有命令执行工具」，脚本压根跑不了。
      //    正常会话用的都是 'standard'。
      // ⚠️ preset 必须在 setup 里用**官方服务**挂载（2026-10-20 查实，走了三步弯路）：
      //    ① 写在 create 参数里 → DSH 不认，忽略
      //    ② 手动 append 事件 `agent-preset/selected` → 会话的 preset 名字对了（standard），
      //       但**工具没真挂上**（AI 仍回「没有命令执行工具」）——
      //       因为 append 只是记了一笔账，**没有真正 recompose 工具集**
      //    ③ 正解：`agentPresets.select(agent, id)` —— 它会走 recompose，
      //       真正把该 preset 的工具挂到 agent 的 ctx 上
      //
      //    为什么要挂：不挂的话哨兵任务建的会话**一个工具都没有**
      //    （执行命令、读写文件全没有）→ AI 收到「去跑这个脚本」只能干瞪眼。
      setup: async (agentCtx, agent) => {
        try {
          const target = t.agentPreset || 'standard'
          const svc = (typeof ctx.get === 'function' ? ctx.get('agentPresets') : ctx.agentPresets) || null
          if (svc && typeof svc.select === 'function') {
            await svc.select(agent, target)
          } else if (svc && typeof svc.recompose === 'function') {
            // 退路：直接重组（但不会记事件）
            await svc.recompose(agentCtx, target)
          }
        } catch { /* 挂不上就用默认的，不该拦住任务本身 */ }
      },
    })
    // ⚠️ agent 内部的异常是**静默吞掉**的（DSH 那边 kick() 里 catch 掉了），
    //    所以这里挂一个错误监听，把真实原因抓出来。
    //    不挂的话，界面上只会看到「没跑出内容」，看不到到底为什么。
    let agentError = ''
    try {
      const actx = handle.agent.ctx
      if (actx && typeof actx.on === 'function') {
        actx.on('agent/error', (e) => {
          agentError = String(e?.error?.message ?? e?.error ?? e?.message ?? e ?? '未知错误')
        })
      }
    } catch { /* 挂不上监听不影响主流程 */ }

    try {
      // ⚠️ 先把会话挂到工作区下，boss在左侧才看得见（2026-10-20 boss反馈）
      //    放在 followup 之前：这样万一任务跑很久，boss中途就能点进去看进度。
      let attachInfo = null
      try {
        attachInfo = await attachSessionToWorkspace(sessionId, cwd)
      } catch (e) {
        attachInfo = { attached: false, reason: String(e?.message ?? e) }
      }
      t.lastAttach = attachInfo || null

      // ⚠️⚠️ 2026-10-21 22:25 加：把「本次的会话 id」**在开跑时**就记到任务上。
      //
      //   为什么不能靠 lastSessionId：那个字段是**跑完**才写回的，
      //   任务正在跑的时候它还指着**上一次**的会话。
      //   ⇒ 定时关机模式二（等这条任务跑完就关机）会误判成「早跑完了」，
      //     立刻开始倒计时 —— 那就等于「刚开跑就准备关机」，是错的。
      //
      //   为什么要记这个：模式二要精确知道「这条任务**本次**开的是哪个会话」，
      //   然后盯那个会话的完成信号（turnBoundary.lastStepBoundary.kind）。
      //
      //   顺带解决「会话标题不是任务名」的问题：
      //   实测老会话的标题是模型自动生成的（「执行路径校验脚本」这种），
      //   不是任务名 ⇒ 不能靠标题匹配任务。
      //   有了 runningSessionId 就不需要匹配标题了，**按 id 认**。
      t.runningSessionId = sessionId
      t.runningSince = fmtLocal(Date.now())
      // 立刻落盘（不等跑完）—— 插件崩了也要知道「这条任务当时在跑哪个会话」
      try {
        const cur = readOwnTasks()
        writeOwnTasks(cur, {
          patches: {
            [t.id]: {
              runningSessionId: sessionId,
              runningSince: t.runningSince,
              running: true,
            },
          },
        })
      } catch (e) {
        t.lastTitleError = String(e?.message ?? e)
      }

      // ⚠️⚠️ 2026-10-21 boss第 3 点：「任务名称要跟（会话）的名称保持一致」。
      //
      //   原来这个会话的标题是 DSH **从提示词开头自动截的**，
      //   所以boss看到的是「**现在立刻执行下面这件事，」这种半句话，
      //   跟任务名「每日会话总结」、跟报告标题「每日会话总结」三处都不一样。
      //
      //   DSH 官方有 `ctx.get('sessionTitle').rename(session, title)`（用户指定标题），
      //   探针已确认这个服务是 DSH 内置的（SessionTitleService）。
      //   → 这里把会话标题直接改成**任务名**，三处就统一了。
      //
      //   为什么在 followup 之前改：自动标题是**跑完第一轮之后**才生成的，
      //   先改名它就是「用户标题」，后面的自动生成**不会覆盖它**
      //   （DSH 的 rename 会 supersede 自动标题）。
      //
      //   ⚠️ 拿不到这个服务就跳过 —— 改名是锦上添花，**不能因为它拦住任务本身**。
      try {
        const titles = (typeof ctx.get === 'function' ? ctx.get('sessionTitle') : null) || null
        if (titles && typeof titles.rename === 'function') {
          const wanted = String(t.title || t.id || '').trim()
          if (wanted) {
            const accepted = titles.rename(handle.agent.session, wanted)
            t.sessionTitle = accepted && accepted.title ? String(accepted.title) : wanted
          }
        } else {
          t.sessionTitle = ''
        }
      } catch (e) {
        t.sessionTitle = ''
        // 改不了名不该让任务失败，单独记一笔
        t.lastTitleError = String(e?.message ?? e)
      }

      // ⚠️⚠️ 这里必须带 **role: 'user'** 和一个唯一 id（2026-10-20 22:55 抓到的大 bug）：
      //
      //   原来传的是裸对象 { content, source } —— **没有 role**。
      //   DSH 官方的建消息函数（createUserMessage）会补上 role:'user' 和一个 id，
      //   我们绕过它直接传裸对象，结果这条消息**没有角色**。
      //
      //   后果（实测）：模型收到一条"没有角色"的消息，把它当成上下文的一部分，
      //   **不是用户指令** → 回一句「这条消息里没带具体指令，我不瞎猜」→
      //   **任务啥也没干，但系统记成"跑通"**（假绿）。
      //
      //   症状极隐蔽：会话建了、有标题、有 token 消耗、7 秒就"跑完"，
      //   但脚本压根没执行、产物没生成。
      //
      //   修法：按 DSH 官方那条路的结构来 —— role + content + source + 唯一 id。
      //
      // ⚠️ 2026-10-22 18:5x：提示词后面**追加统一硬约束**（返回码语义 + 不许改记忆文件 + 别跑计划外的活）。
      //   理由见 ownTaskGuardrails() 的注释（都是实测出来的）。
      //   ⚠️ 用 `prompt` 变量追加，**不要改 t.prompt** —— 那是任务自己的正文，
      //      改了会被存回清单、污染boss写的提示词。
      handle.agent.followup({
        id: 'sentinel-msg-' + sessionId + '-' + Date.now(),
        role: 'user',
        content: [{ type: 'text', text: prompt + ownTaskGuardrails(t) }],
        source: { kind: 'user' },
      })
      // ⚠️⚠️ 2026-10-27 09:3x 加（重复投递 · **第二道锁**）：
      //   提示词已经投进这个会话了 ⇒ 记「**本时点已投递**」。
      //   后面模型链要换备用模型时据此判断：**别再另起一个会话重复投递**。
      //   （记不上不拦投递；只对「定时派发」这条路径有意义，手动跑那条路没有 guard。）
      try {
        const _g = t && t.__sentinelSlotGuard
        if (_g && !_g.deliveredSid) {
          _g.deliveredSid = sessionId
          _g.deliveredAt = Date.now()
        }
      } catch { /* 记不上不拦投递 */ }
      await handle.agent.whenIdle()
      // ⚠️ 跑完了要确认真的跑了（2026-10-20 踩到）：
      //    光看 whenIdle() 兑现不算数——实测过一次「会话建了、提示词没进去、
      //    模型压根没跑」（turnOutline 里 prompt 是空的、token 用量是 0）。
      //    所以这里查一下这轮到底有没有真的走完。
      const outline = ctx.sessionProjections
        ? ctx.sessionProjections.stateOf(handle.agent.session, 'turnOutline')
        : null
      const turns = (outline && Array.isArray(outline.turns)) ? outline.turns : []
      const answered = turns.some((t) => String(t.response || '').trim().length > 0)
      // token 用量：模型真的动过脑子的证据
      let usedTokens = 0
      try {
        const usage = ctx.sessionProjections
          ? ctx.sessionProjections.stateOf(handle.agent.session, 'tokenUsage')
          : null
        const totals = (usage && usage.totals) || {}
        usedTokens = Number(totals.uncachedInputTokens || 0)
          + Number(totals.outputTokens || 0)
          + Number(totals.cacheReadTokens || 0)
      } catch { /* 读不到就当 0 */ }
      const hasTurn = turns.length > 0
      // ⚠️⚠️「真跑过」的判据要够硬（2026-10-20 22:55 抓到的假绿）：
      //
      //   原来三条判据：① 有文字回复 ② 用掉 token ③ 有轮次记录。
      //   问题是这三条**模型一句话就能满足**——
      //   它回一句「boss，收到指示，这条消息里没带具体指令」，
      //   就有回复、有 token、有轮次 → 判成「跑通」，
      //   而**脚本压根没执行、产物没生成**。
      //
      //   现在的硬判据：**这一轮真的调过工具**。
      //   哨兵任务全是「执行某条命令」，不调工具 = 一定没干活。
      //
      //   判据从哪来：会话投影里的 sessionStats ——
      //     toolMs > 0     → 工具真的跑过（哪怕 1 毫秒）
      //     steps > turns  → 有过工具调用（模型步数比对话轮数多）
      //   实测（2026-10-20 23:12）：没干活那次 toolMs=0、steps=1；
      //   真的在跑脚本那次 toolMs 明显大于 0。
      let usedTool = false
      let toolMs = 0
      let statSteps = 0
      // ⚠️ 统计有延迟（2026-10-20 23:20 抓到）：
      //   `whenIdle()` 返回时，sessionStats 里的 toolMs 可能还是 0
      //   （工具明明跑了，统计还没落）。
      //   实测：一次真跑通的会话，whenIdle 刚返回时 toolMs=0，
      //   过了十几秒再看才有值。
      //   所以这里**轮询复查**一小会儿，别一读不到就误判「只说没做」。
      for (let i = 0; i < 6; i++) {
        try {
          const stats = ctx.sessionProjections
            ? ctx.sessionProjections.stateOf(handle.agent.session, 'sessionStats')
            : null
          const v = (stats && stats.val) || stats || null
          toolMs = Number(v?.toolMs || 0)
          statSteps = Number(v?.steps || 0)
          if (toolMs > 0 || statSteps > turns.length) { usedTool = true; break }
        } catch { /* 读不到就当没用工具（保守：判失败，宁可误报） */ }
        // 没查到工具痕迹就等一等再看（最多等 5 秒）
        if (i < 5) await new Promise((r) => setTimeout(r, 1000))
      }

      // ⚠️ 2026-10-20 修（boss实测 16:10 那次跑出问题）：
      //   原来只看「有没有文字回复」，没回复就判失败。
      //   但那次 AI **真的执行了脚本**（日志和产物都出来了），
      //   只是回复还没写进会话（脚本在跑 / 回复被工具调用占着），
      //   于是被误判成「没跑出内容」→ 抛错 → **lastRunAt 记不上**
      //   → 界面上显示成「从没跑过」，下个周期还会再跑一遍。
      //   现在改成**四条任一成立就算跑过**：
      //     ① 有文字回复  ② 用掉了 token  ③ 有轮次记录  ④ **调过工具**
      const reallyRan = answered || usedTokens > 0 || hasTurn || usedTool
      if (!reallyRan) {
        throw new Error(
          '会话开成了，但这一轮没跑出内容'
          + (agentError ? '（原因：' + agentError + '）' : '（没抓到具体错误）')
        )
      }
      // ⚠️ 补一条「只说不做」的判据（2026-10-20 22:55）：
      //   模型回了一句「没带具体指令 / 请说要做什么」，
      //   整轮**一次工具都没调** → 那就是没干活，不能记成「跑通」。
      //   这种必须报错，让界面亮红灯 —— 假绿比红灯危险得多。
      //
      // ⚠️ 2026-10-20 23:20 再修：不能只看「有没有调工具」。
      //   统计有延迟（whenIdle 刚返回时 toolMs 还是 0），
      //   真跑通的那次被误判成「只说没做」。
      //   所以改成**两条判据，任一成立就算跑过**：
      //     ① 查到工具痕迹（toolMs>0 或 steps>轮数）—— 最硬的证据
      //     ② 模型的回复里**没有**「没带指令 / 请说要做什么」这类推脱话
      //   ②是兜底：宁可放过一次，也不把真跑通的任务误报成失败。
      const replyText = turns.map((x) => String(x.response || '')).join(' ')
      const pushedBack = /(没带|没有带|未带|不带).{0,6}(具体)?(指令|命令|任务|活)/
        || /(请说|你说).{0,8}(要做什么|要我做什么|需要我做什么|干什么)/
        || /(我瞎猜|不瞎猜|不猜|等你.{0,4}派活|我需要你)/
      if (!usedTool && pushedBack.test(replyText)) {
        throw new Error(
          '这一轮只说没做（模型回的是「没带指令」这类话），活没真干。'
          + ' 模型回的是：' + replyText.slice(0, 200)
        )
      }
      // ⚠️⚠️ 2026-10-23 23:25 改（boss 22:46 纠正：「**那中断之后就算跑完了，应该也是成功的**」）：
      //   上一版按 `turn/end` 的 **reason 字符串**判 ⇒ **判错了**（把 6 条干成了的判成没干成）。
      //   ⇒ 现在的口径（boss定的）：
      //     · **干成了就是干成了** —— 中断（disposed/user）只是**收尾方式**，不是失败；
      //     · **只有"确实没干成"**（工具没返回 / 模型没产出正文）才算失败；
      //     · **中断这件事要写进任务里**（boss原话：「你应该在哨兵任务里面写中断吧」）
      //       ⇒ 记到 `t.lastInterrupt`（界面上能看到「这次中断过，但干成了」）。
      //   ⚠️ 走 Python 工具（Node 的 zstd 只解多帧的第一帧 —— 实测 136KB 只解出 165 字节）。
      let fin = null
      for (let i = 0; i < 8; i++) {
        const rm = await readSessionFinishMap([sessionId])
        fin = rm[String(sessionId || '')] || null
        if (fin) break
        if (i < 7) await new Promise((r) => setTimeout(r, 700))
      }
      if (fin) {
        // ⚠️ 用 ASCII 码判（Windows 下 Python stdout 是 GBK，中文会乱码）
        const _done = fin.verdictCode ? (fin.verdictCode === 'done') : false
        if (_done) {
          // 干成了，但**中断过**（收尾方式不是 completed）⇒ 记一笔，不算失败
          if (fin.reason && fin.reason.indexOf('completed') < 0) {
            t.lastInterrupt = fin.reason
            t.lastInterruptAt = fmtLocal(Date.now())
            t.lastInterruptNote = '这次会话是「' + fin.reason + '」收尾的（不是 completed），但**活干成了** ⇒ 算成功。'
          }
        } else {
          // ⚠️⚠️ 2026-10-27 23:5x：**工具真跑过 ⇒ 算干成了**（boss 23:4x 定的口径）。
          //   病灶（10-27 晚 20:40~22:30 实测）：脚本**全跑完了、产物也出来了**
          //   （护栏巡检 20:52 出了告警文件、每日备份 21:31 出了 79MB 快照），
          //   但**模型最后没回话**（会话尾巴判「没干成」）⇒
          //   整条记成失败 ⇒ 哨兵报「该跑没跑」⇒ 全机红灯。
          //   ⇒ boss原话：「**某一个两个模型的失败不影响最终的成果，
          //     我们判的是最终成果的路径呀**」
          //   ⇒ 判据：**真调过工具**（toolMs>0 / steps>轮数）= 活干成了；
          //     模型有没有回话、是不是被中断，**只作留痕，不作失败判据**。
          //   ⚠️ 仍保留「一次工具都没调 + 会话说没干成」⇒ 失败（假绿照样拦住）。
          //
          // ⚠️⚠️ 2026-11-29 23:2x 抓到一次**真漏网**（当晚 23:20 现场）：
          //   「哨兵系统·每日巡检」23:20 那轮被判成功（lastRunDate=2026-11-29），
          //   但 `哨兵巡检.log` 里 **11-29 一条记录都没有**、`哨兵状态.json` 也没更新。
          //   翻会话文件：整轮只有 4 次工具调用（glob + read×2 + pwsh 探路），
          //   然后被 `aborted/disposed` 关掉。
          //   ⇒ 光"调过工具"证明不了"干成了活"：看了几个文件、跑了条探路命令，也算调过工具。
          //
          //   【正确判据是"产物足迹"】—— 跟本项目一贯纪律一致（判活只认产出物足迹）。
          //     任务表里可以配 `expectFiles`；配了就以**产物有没有生成**为准，
          //     这才是"活到底干成没有"的硬证据。
          //     ⇒ 这一段就是在"会话侧说干成了"之后，**再补一道产物校验**。
          if (usedTool) {
            t.lastInterrupt = fin.reason || 'error'
            t.lastInterruptAt = fmtLocal(Date.now())
            // ⚠️⚠️ 2026-11-29 23:2x：**工具跑过之后，再补一道产物校验**。
            //   现场病例：11-29 23:20 的「哨兵系统·每日巡检」只调了
            //     glob + read×2 + pwsh（探路），就被 disposed 关掉 ⇒ 什么都没产出，
            //     但因为"调过工具"被判成功 ⇒ 快照没更新、灯灰一整天还没人知道。
            //   ⇒ 只认"调过工具"是不够的，得看**活有没有真干成**：
            //     任务表里配了 `expectFiles` 的，就以产物有没有生成为准。
            //   ⚠️ 没配 expectFiles 的任务行为**完全不变**（不给他强加新判据）。
            const _out = checkExpectedOutputs(t)
            if (_out.checked > 0 && !_out.ok) {
              t.lastInterrupt = fin.reason || 'error'
              t.lastInterruptAt = fmtLocal(Date.now())
              t.lastInterruptNote = '这次**没干成**：工具跑过，但产物没出来（' + _out.why + '）'
              throw new Error(
                '这一轮**没干成**：虽然工具跑过（toolMs=' + toolMs + '），'
                + '但**产物校验没过** —— ' + _out.why
                + '。会话结束原因：' + (fin.reason || '未知') + '。'
                + '（判据是产物足迹，不是"有没有调过工具"。）'
                + (agentError ? '（模型报错：' + agentError + '）' : '')
              )
            }
            t.lastInterruptNote = '这次会话尾巴判「没干成」（' + (fin.why || fin.reason || '未知')
              + '），但**工具真跑过**（toolMs=' + toolMs + '）'
              + (_out.checked > 0
                ? ('，且**产物校验过了**（查了 ' + _out.checked + ' 项）')
                : '')
              + ' ⇒ 按「活干成了」算成功，留痕备查。'
            console.log('[sentinel][工具痕迹优先] ' + (t?.id || '?')
              + ' 会话尾巴说没干成，但工具跑过 ⇒ 算成功（不染红）')
            return sessionId
          }
          // 确实没干成 ⇒ 失败，并把原因写清楚
          t.lastInterrupt = fin.reason || ''
          t.lastInterruptAt = fmtLocal(Date.now())
          t.lastInterruptNote = '这次**没干成**（' + fin.why + '）'
          throw new Error(
            '这一轮**没干成**（' + fin.why + '）。'
            + '（会话结束原因：' + (fin.reason || '未知') + '。'
            + '注意：**中断本身不等于失败** —— 只有活没干完才算。）'
            // ⚠️ 2026-10-24 15:3x：把模型报错原文带上。
            //   不带的话，模型链那层只看到「没干成」，认不出是 401 / 模型名不认识
            //   ⇒ 明明换一家就能跑，却不换（boss 15:24「A 也做」要治的就是这个）。
            + (agentError ? '（模型报错：' + agentError + '）' : '')
          )
        }
      } else if (agentError) {
        // ⚠️⚠️ 2026-10-27 23:5x：**工具真跑过 ⇒ 算干成了**（跟上面同一个口径）。
        //   会话尾巴读不出来（模型直接断了）但工具跑过 ⇒ 活干成了，别判失败。
        if (usedTool) {
          t.lastInterrupt = 'error'
          t.lastInterruptAt = fmtLocal(Date.now())
          t.lastInterruptNote = '会话尾巴没验出来，但**工具真跑过**（toolMs=' + toolMs
            + '）⇒ 按「活干成了」算成功，留痕备查。'
          console.log('[sentinel][工具痕迹优先] ' + (t?.id || '?')
            + ' 没验出结果，但工具跑过 ⇒ 算成功（不染红）')
          return sessionId
        }
        // 会话尾巴没验出来、但**抓到了模型报错** ⇒ 按失败算，交给模型链换下一个。
        // （宁可多试一次，也别把"模型挂了"记成"跑通了"——假绿比红灯危险。）
        t.lastInterrupt = 'error'
        t.lastInterruptAt = fmtLocal(Date.now())
        t.lastInterruptNote = '没验出结果，但抓到了模型报错：' + agentError
        throw new Error('模型报错（结果没验出来）：' + agentError)
      }
      return sessionId
    } finally {
      // ⚠️⚠️ 2026-10-27 23:5x 修（boss 23:4x 报的「同一个任务开了两个会话」的真凶）：
      //   原来这里**无条件** `handle.dispose()`。
      //   `dispose()` 把句柄一释放，这个会话就从 `ctx.agents` 里**摘掉**了 ⇒
      //   后面模型链要换备用模型时，`rerunOwnTaskSameSession` 里
      //   `ctx.agents.get(sid)` 拿到的是 null ⇒ 抛「换不了模型：会话 undefined 已经不在」
      //   （10-27 晚 20:40~22:30 那 7 条全栽在这 ⇒ 明明脚本已经跑完、产物也出来了，
      //     却被记成失败 ⇒ 哨兵报「该跑没跑」⇒ 全机红灯）。
      //
      //   【为什么以前没炸】原来换模型是**另起一个新会话**（2026-10-22 那版），
      //     所以第一个会话被 dispose 没关系。10-27 13:5x 按boss口径改成
      //     「换模型在原会话里续跑、不许另开」之后，这个 dispose 就成了致命一刀。
      //
      //   【修法】**还有下一轮要试**（模型链没走完）时**不释放**，
      //     等整条链走完再释放；这样 `agents.get(sid)` 才拿得到，
      //     换模型才能在同一个会话里续跑（守住「只开一个会话」）。
      //   ⚠️ 释放与否只影响 DSH 内部句柄，不影响任务本身。
      const _keepForChain = !!t && t.__sentinelKeepSession === true
      if (!_keepForChain) {
        try { handle.dispose() } catch { /* 释放失败不该影响任务本身 */ }
      }
    }
  }

  /**
   * ⚠️⚠️ 2026-10-27 13:5x 加：boss定的口径 —— **换模型就在原本的会话里，不许另开新会话**。
   *
   *   为什么必须加：
   *     原来 `runOwnTaskWithChain` 里那句「换模型 = 换一个会话 id」（2026-10-22 01:25 加的）——
   *     当时因为 `ctx.agents.create` 用同一个 id 会报「会话已存在」，就绕成开新会话。
   *     但这个绕法是错的：DSH 有正经口子（`sessionController.selectModel` 换模型、
   *     `sessionController.prompt` 往同一会话发消息），`_429接力.js` 一直用这套在同一会话里救。
   *     ⇒ 今天（10-27）午间额度用尽那次，被「换模型=开新会话」放成了一次几十个会话。
   *
   *   这条路径只干三件事：
   *     ① 拿已存在的会话  ② 换模型（下一个请求生效）  ③ 同会话重投提示词、判这次干成没有。
   *   换完模型还是没干成时，抛的错误带 `sentinelRetryable=true`，
   *   让模型链知道「可以接着试下一个模型」—— 因为这类错误本身不带 429 字样。
   *
   * @param {Object} t       任务
   * @param {string} sid     原本那个会话 id（**不新建**）
   * @param {Object} modelRef 要换到的备用模型
   * @returns {string} 同一个会话 id
   */
  async function rerunOwnTaskSameSession(t, sid, modelRef) {
    const prompt = String(t.prompt || '').trim()
    if (!prompt) throw new Error('任务没有提示词，跑不了')
    const sc = (typeof ctx.get === 'function' ? ctx.get('sessionController') : null) || null
    if (!sc || typeof sc.selectModel !== 'function' || typeof sc.prompt !== 'function') {
      throw new Error('换不了模型：sessionController 不可用（不另起新会话，直接报错）')
    }
    const agent = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sid) : null
    if (!agent) {
      throw new Error('换不了模型：会话 ' + sid + ' 已经不在（可能被关了），无法在同一会话里续跑')
    }

    // 抓真实模型报错（换完还是 429 的话，得把这个原因带出去让模型链认出来）
    let agentError = ''
    try {
      const actx = agent.ctx
      if (actx && typeof actx.on === 'function') {
        actx.on('agent/error', (e) => {
          agentError = String(e?.error?.message ?? e?.error ?? e?.message ?? e ?? '未知错误')
        })
      }
    } catch { /* 挂不上监听不影响主流程 */ }

    // 记基准：重投前推进到第几步（后面用它判「这次到底动没动」）
    let beforeSteps = 0
    try {
      const st = ctx.sessionProjections ? ctx.sessionProjections.stateOf(agent.session, 'sessionStats') : null
      const v = (st && st.val) || st || null
      beforeSteps = Number(v?.steps || 0)
    } catch { beforeSteps = 0 }

    // ① 换模型（下一个请求生效）
    await sc.selectModel({
      sessionId: sid,
      provider: modelRef.provider || undefined,
      model: modelRef.model,
      ...(modelRef.reasoningEffort ? { reasoningEffort: modelRef.reasoningEffort } : {}),
    })

    // ② 同一会话重投提示词（含统一硬约束；不改 t.prompt 的道理见 runOwnTaskOnce）
    await sc.prompt({
      sessionId: sid,
      requestId: 'sentinel-rerun-' + sid + '-' + Date.now(),
      content: [{ type: 'text', text: prompt + ownTaskGuardrails(t) }],
      mode: 'queue',
    })

    // ③ 等它跑完，再轮询看推进没推进（限流时模型不响应，步骤不会涨）
    try { await agent.whenIdle() } catch { /* 等不到就用下面的轮询兜底 */ }
    let ok = false
    for (let i = 0; i < 8; i++) {
      try {
        const st = ctx.sessionProjections ? ctx.sessionProjections.stateOf(agent.session, 'sessionStats') : null
        const v = (st && st.val) || st || null
        if (Number(v?.steps || 0) > beforeSteps) { ok = true; break }
      } catch { /* 读不到就当还没推进 */ }
      if (i < 7) await new Promise((r) => setTimeout(r, 1000))
    }
    if (!ok) {
      const err = new Error('换模型（' + modelRef.label + '）后这一轮还是没干成'
        + (agentError ? '（模型报错：' + agentError + '）' : '（没抓到具体错误）')
        + ' ⇒ 换下一个模型，仍在同一个会话里试')
      err.sentinelRetryable = true
      throw err
    }
    return sid
  }

  async function ps(script, timeout = 25000) {
    // 两边编码必须对齐（2026-10-19 实测踩坑）：
    //   PowerShell 往管道写文本时默认用系统 ANSI(GBK)，Node 这边若按 utf8 解就成乱码；
    //   Node 若不指定 encoding 拿到的是 Buffer，String(buffer) 按 latin1 解读也是乱码。
    //   所以：脚本开头强制输出编码为 UTF8，Node 侧显式按 utf8 解。两头对上才对。
    const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;` + script
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrapped],
      { timeout, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' },
    )
    return { out: String(stdout || '').trim(), err: String(stderr || '').trim() }
  }

  const RE_PREFIX = '^(' + prefixes.map((p) => String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'

  // 「归哨兵管」的判定现在有两处实现，必须同口径：
  //   · 任务清单 / 今天完成数 → JS 侧 isOursTask()（读 COM 拿到的 _comType / _rep）
  //   · 运行历史             → PowerShell 侧只按 EXCLUDE_NAMES 挡软件自带
  // （2026-10-20 改：运行历史改成用 .NET 的 EventLogReader 之后，
  //   不再走 Get-ScheduledTask，也就拿不到触发器类型了；
  //   历史记录里本来就不区分保活任务，挡掉软件自带的就够了。）
  //
  // 原来的 psOurs()（PowerShell 版保活判定）已随 Get-ScheduledTask 一起删掉。

  /** 今天已经跑过几条任务 —— 直接问系统，不读总账（总账一天只刷一次，会少算）。 */
  async function completedTodayLive() {
    // 走快路径（见 readTasksFast 的说明）：原来这条要 4-5 秒，
    // 现在 0.3 秒 —— 哨兵面板每次打开都会调它，慢的话整页都在等。
    // ⚠️ 日期格式要对齐：任务清单里的 lastRun 是「2026/10/20 01:21」这种
    //    斜杠格式，而 toLocaleDateString 给的是「2026-10-20」中划线格式，
    //    直接比会永远不相等 → 数字永远是 0。两边都换成斜杠再比。
    const now = new Date()
    const today = now.getFullYear() + '/' +
      String(now.getMonth() + 1).padStart(2, '0') + '/' +
      String(now.getDate()).padStart(2, '0')
    try {
      const all = await readTasksCached()
      let n = 0
      for (const row of all) {
        if (!isOursTask(row)) continue
        const lr = String(row.lastRun || '')
        if (lr.slice(0, 10) === today) n++
      }
      return n
    } catch {
      return null
    }
  }

  /**
   * boss看过没有：看过且是今天 → 不再显示 +N。
   *
   * ⚠️⚠️ 2026-10-21 11:4x 改（boss：「完成了任务而未读按照要求是要在哨兵图标里面
   *   显示黄色和 +N 数字的，为什么现在都没有？」）：
   *
   *   **原来这里只认一个全局时间戳 `read_at`** —— 只要今天任何时刻写过一次
   *   `read_at`（比如打开面板、点一次「补挂旧会话」），**一整天都算「boss看过了」**
   *   → `unread` 永远是 0 → 状态栏永远是绿灯、没有 +N。
   *   实测：今天 11:15 我调了一次补挂接口 → `read_at` 被写成 11:15:30
   *   → 那一整天 `unread=0`（而实际有 4 条真未读）。
   *
   *   **但「未读」是「某一次运行」的状态**（boss 11:14 定的口径：
   *   未读/已读在「历史完成」那一页，那边一行 = 一次运行）。
   *   所以这里必须**逐条数**：今天跑完、且那次会话不在「已看」清单里的，
   *   有几条 —— 那就是 +N。
   *
   *   口径统一到 `seenRunIds()`（`哨兵已读.json` 的 `runs` 数组），
   *   **跟「历史完成」那页的未读判定是同一份** → 两处永远对得上。
   */
  function isReadToday() {
    const r = readJson(readFile)
    if (!r) return false
    // ⚠️ read_at 现在存的是**本地时间**（见 markTasksSeen 的说明），
    //    所以这里也用本地日期来比，不能用 toLocaleDateString 的 UTC 变体。
    return String(r.read_at || '').slice(0, 10) === todayStr()
  }

  /**
   * 今天跑完、但boss还没点开看过的**运行次数**（状态栏的 +N）。
   *
   * 跟「历史完成」那页的未读**同一份口径**（都用 seenRunIds 判）→ 两处不会打架。
   *
   * ⚠️⚠️ 2026-10-21 17:1x boss指出的 bug：**归档的会话不能算「未读」**。
   *
   *   当时的症状：状态栏显示 **+2**，但「历史完成」页里只有 **1 条**未读 → 数字对不上。
   *   根因：差的那条**被归档了**（我 11:5x 加的「剔除归档会话」规则把它从历史页剔了），
   *   **但 unreadRunsToday 还在数它** → 一个数在页面上、另一个数在看不见的地方。
   *
   *   **boss的追问更关键**：「我们在会话中已经阅读过了，为什么还是统计为未读？」
   *   → boss的意思是：**归档 = 我看过了/我收起来了**，不该再提醒。
   *
   *   处置：**归档的会话从「未读」里剔掉**（跟历史页同一条规则 → 两处永远对得上）。
   *   ⚠️ 但**不能就此算了** —— 归档的会话**在 DSH 里打不开**（必须先还原），
   *   boss想看的时候没入口 → 另一件事在下面单独处理（见 archivedRunsToday）。
   *
   * @returns {number} 未看的条数（查不到就返回 0，不谎报）
   */
  async function unreadRunsToday() {
    try {
      const seen = seenRunIds()
      const gone = archivedSessionIds()   // 归档的 ≠ 未读（boss 17:1x 纠正）
      const today = todayStr()
      let n = 0
      // ⚠️ 2026-10-23 23:45：**先批量问清楚真结束原因**（boss 22:2x：「没跑完的不算未读」）
      const _sids = []
      for (const t of readOwnTasks()) {
        for (const r of (Array.isArray(t.runs) ? t.runs : [])) {
          const s = String(r?.sessionId || '')
          // 2026-11-19：未读只关心今天，不再把历史全部成功会话都翻一遍。
          if (s && r?.ok === true && String(r?.at || '').slice(0, 10) === today) _sids.push(s)
        }
      }
      const finishMap = await readSessionFinishMap(_sids)
      for (const t of readOwnTasks()) {
        const runs = Array.isArray(t.runs) ? t.runs : []
        for (const r of runs) {
          const at = String(r?.at || '')
          if (at.slice(0, 10) !== today) continue
          // 跑失败的**不算未读**（boss要的是「完成了但没看」）
          if (r?.ok !== true) continue
          const sid = String(r?.sessionId || '')
          if (!sid) continue
          // ⚠️ 被归档的**不算未读**（跟历史页同一条规则）
          if (gone.has(sid)) continue
          // ⚠️⚠️ 2026-10-23 23:05 加（boss 22:2x 报「没跑完也亮黄灯」查出来的）：
          //   **没跑完的记录不算「未读」** —— 黄灯的意思是「跑完了但还没看」（boss 10-21 定的口径）。
          //   而没跑完的（会话被中断、reason≠completed）被哨兵记成了 ok=true ⇒ 被算进未读 ⇒ **黄灯白亮**。
          //   ⇒ 这里加一道：查会话真实结束原因，不是 completed 的**不算未读**。
          //   ⚠️ 跟历史页用**同一个判据**（sessionReallyFinished）→ 两处永远对得上。
          if (!sessionReallyFinished(sid, finishMap)) continue
          // ① 点过「看这次」记过账 → 看过
          if (seen.has(sid)) continue
          // ② **或者** 会话文件在跑完之后又被写过（boss在左边点开过）→ 也算看过
          //    ⚠️ 跟历史页的 `seen` 用**同一个判据** → 两处永远对得上（这是 17:1x 那次 bug 的教训）
          if (sessionTouchedAfter(sid, at)) continue
          n++
        }
      }
      return n
    } catch {
      return 0
    }
  }

  function markRead() {
    try {
      const r = readJson(readFile) || {}
      writeFileSync(readFile, JSON.stringify({ ...r, read_at: fmtLocal(Date.now()) }, null, 2) + '\n', 'utf8')
    } catch {
      /* 写不进去也不该让接口挂：顶多少显示一次 */
    }
  }

  /**
   * 「哪条任务看过了」——按任务逐条记（boss 2026-10-20 提的排序规则第 2、3 条要）。
   *
   * 为什么要逐条记：原来只有一个全局的 read_at，
   * 只能回答「今天看没看过」，回答不了「哪条看过了」。
   * 排序规则却要求区分「跑完了但没看」（置顶）和「看过了」（往后排），
   * 所以必须按任务记。
   *
   * 存哪：跟老的 read_at 放同一个文件里（read_at 保留，老逻辑照用）。
   * 格式：{ read_at: "...", tasks: { "<任务名>": "<看过的时间>" } }
   *
   * 「看过」的定义：这条任务**今天跑完了**，并且boss在哨兵面板里看过它。
   * 什么时候打这个标记：前端拿到清单时，把「今天跑完但没看过」的任务名单
   * 传给后端，后端把今天跑过、但还没看过的那些标成「已看」——
   * 也就是boss「看过了」这个动作由界面自动记账，不用他手动点。
   */
  function readSeenMap() {
    const r = readJson(readFile)
    if (!r || typeof r !== 'object') return {}
    const t = r.tasks
    if (!t || typeof t !== 'object') return {}
    return t
  }

  function todayStr() {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }

  /**
   * 标记一批任务「今天看过了」。
   * @param {string[]} ids 任务名清单
   */
  function markTasksSeen(ids) {
    if (!Array.isArray(ids) || !ids.length) return 0
    const r = readJson(readFile) || {}
    const map = (r.tasks && typeof r.tasks === 'object') ? r.tasks : {}
    // ⚠️ 时间戳必须用**本地时间**，不能用 toISOString()（那是 UTC）。
    //    2026-10-20 踩到：UTC 记成「2026-10-19T18:17」，
    //    而判断「是不是今天」用的是本地日期「2026-10-20」，
    //    两边对不上 → 记了也当没记过，排序永远不变。
    const now = fmtLocal(Date.now())
    let n = 0
    for (const id of ids) {
      const name = String(id || '').trim()
      if (!name) continue
      if (String(map[name] || '').slice(0, 10) === todayStr()) continue   // 今天已记过
      map[name] = now
      n++
    }
    if (n) {
      try {
        writeFileSync(readFile, JSON.stringify({ ...r, read_at: now, tasks: map }, null, 2) + '\n', 'utf8')
      } catch {
        /* 写不进去也不该让接口挂：顶多少显示一次 */
      }
    }
    return n
  }

  /**
   * 「该跑没跑」**自愈**：这条任务后来跑成功了，就把巡检状态里那条误报清掉。
   *
   * ⚠️ 2026-10-24 09:5x 加（boss 09:39 问「现在红图标是哪里出了问题」查出来的）。
   *
   * 【病根】
   *   09:33 boss重启了 DSH → 哨兵派发器启动时发现两条已过点的任务（09:05 巡检 /
   *   09:30 产业链），按设计**补跑**，09:34 同时开跑。
   *   巡检脚本 09:36 计算「该跑没跑」时，这两条**正在跑、还没记完成**
   *   → 被算成"到点没跑" → 状态文件 bad=2 → **图标变红**。
   *   而且 09:37/09:38 两条都跑成功了，**状态文件却没人改** → 红一直挂着。
   *
   * 【为什么在这里补】
   *   巡检一天只跑一次，它写下的结论要挂到明天。任务明明后来跑成功了，
   *   灯就不该继续红——跑成功的那一刻就是最准的"这条没漏"。
   *   ⇒ 每次任务跑成功，顺手把状态里「这条的该跑没跑」删掉、bad / own_missed_today 各减 1。
   *
   * ⚠️ 只减**这条任务自己的那一条**，别人（Windows 侧异常、别的漏跑）一律不动。
   */
  function healMissedStatus(taskId) {
    try {
      return healMissedInStatusFile(statusFile, taskId, fmtLocal(Date.now()))
    } catch {
      return 0
    }
  }

  /**
   * ⚠️ 2026-11-15 13:3x 加（boss拍板 B 项：界面显示的模型必须跟实际一致）。
   *
   * 救场模块（_429接力.js）每次换模型成功，调这里把「实际换到谁」写回任务表。
   * 原来只写派发那一刻的链头 ⇒ 救场换过 5 个模型后界面还显示链头（假记录）。
   *
   * 只认「哨兵任务自己开的会话」（id 前缀 sentinel-task-），人工会话不碰。
   * 只认「正在跑 / 最近跑过」的任务，防止误写别的任务。
   * 换到的模型先补进 modelTried（去重、留 8 条），lastUsedModel 更新成实际用的那个。
   * 写盘走 writeOwnTasks 的精确补丁（并发安全，不覆盖别人改的字段）。
   *
   * @param {Object} info { sessionId, provider, model, label }
   */
  async function writebackRescuedModel(info) {
    try {
      const sid = String((info && info.sessionId) || '')
      const model = String((info && info.model) || '').trim()
      const provider = String((info && info.provider) || '').trim()
      const label = String((info && info.label) || '')
      if (!sid || !model || sid.indexOf('sentinel-task-') !== 0) return
      const key = provider ? (provider + '/' + model) : model
      const t = readOwnTasks().find((x) =>
        String(x.runningSessionId || '') === sid || String(x.lastSessionId || '') === sid)
      if (!t) return
      const cur = Array.isArray(t.modelTried) ? t.modelTried.slice() : []
      if (cur.indexOf(label) < 0) cur.push(label)
      if (cur.length > 8) cur.splice(0, cur.length - 8)
      const patches = { lastUsedModel: label, modelTried: cur }
      await writeOwnTasks(readOwnTasks(), { patches: { [t.id]: patches } })
      // 留痕（同 2026-10-24 11:5x 的规矩：改动要有账，闸门才不误报）
      try { writeConfigTrace('哨兵任务.json', { changed: [t.id], note: 'rescue-model-writeback' }) } catch { /* 留痕失败不挡主流程 */ }
    } catch { /* 回写失败不该影响救场 */ }
  }

  /**
   * ⚠️ 2026-11-18 加（执行路由用）：**这条会话是哪条任务跑的**。
   *
   * 跟 `_429接力.js` 里的 `taskSessionContext` 同一个口径，但这里是**插件本体那一层**
   * （那边是接力模块内部私有的、拿不到）。两边都只是「查任务流水」，不写任何东西。
   *
   * 为什么要精确判定而不是只看 id 前缀：
   *   自测 / 历史遗留的会话 id 未必带 `sentinel-task-` 前缀，
   *   但它们确实是任务跑的 ⇒ 只看前缀会把它们误判成「人工会话」而放过。
   *
   * @param {string} sid 会话 id
   * @returns {{runs:Array, runningSessionId:string, lastSessionId:string}}
   */
  function taskRunsOfSession(sid) {
    const out = { runs: [], runningSessionId: '', lastSessionId: '' }
    const id = String(sid || '')
    if (!id) return out
    try {
      for (const t of readOwnTasks()) {
        if (!t) continue
        const runs = Array.isArray(t.runs) ? t.runs : []
        const hit = runs.some((r) => String((r && r.sessionId) || '') === id)
        const cur = String(t.runningSessionId || '') === id
        const last = String(t.lastSessionId || '') === id
        if (!hit && !cur && !last) continue
        out.runs = runs
        out.runningSessionId = String(t.runningSessionId || '')
        out.lastSessionId = String(t.lastSessionId || '')
        break
      }
    } catch { /* 读不到就当没查到（不猜） */ }
    return out
  }

  /**
   * 执行路由是否处于「只读试跑」状态（2026-11-18）。
   *
   * 为什么要一个**文件开关**而不是写死在代码里：
   *   路由这东西一旦判错，会去动正在跑的任务会话。出事那一刻boss要能**一键退回只读**，
   *   不能等我去改代码再重启（桌面版改代码还得重启才生效，太慢）。
   *   ⇒ 建一个空文件 `哨兵系统\执行路由_只读.json` 并写 `{"dryRun": true}` 就退回只读；
   *     删掉这个文件、或写 `false`，就恢复真跑。
   *   ⚠️ 读不到 / 写坏了 ⇒ **按真跑处理**（不因为读了半个文件就悄悄停掉功能）。
   *     （这里跟「宁可漏报不误报」相反，理由：这是boss主动要的加速功能，
   *       悄悄停掉＝假绿，boss会以为在跑其实没跑。）
   *
   * ⚠️⚠️ 2026-11-18 11:5x **自测当场抓到的一个真 bug，必须记下来**：
   *   boss很可能用记事本 / 资源管理器 / PowerShell 的 `Set-Content -Encoding UTF8`
   *   去建这个文件 —— 这几种方式在 Windows 上都会**在开头写一个不可见的 BOM 头**（`\uFEFF`）。
   *   带 BOM 的 JSON 用普通 `utf8` 读出来，`JSON.parse` 会抛
   *   「Unexpected token ''」⇒ 走 catch ⇒ **按「不是只读」处理** ⇒
   *   **boss明明建了开关想停下，它却继续换模型**。
   *   这是标准的「假绿」：开关看着在，其实不认。
   *   ⇒ 现在**先剥 BOM 再解析**（`replace(/^\uFEFF/, '')`），
   *     并且**再兜一层**：实在解析不了，就按「文件存在即只读」处理 ——
   *     宁可少换一次模型（保守），也不能让boss创建的刹车踩不下去。
   */
  function readRouterDryRun() {
    const f = join(dir, '执行路由_只读.json')
    try {
      if (!existsSync(f)) return false
      const raw = readFileSync(f, 'utf8').replace(/^\uFEFF/, '')
      try {
        const j = JSON.parse(raw)
        return j && j.dryRun === true
      } catch {
        // 文件在、但内容看不懂（手工改坏了 / 只写了个空文件）
        // ⇒ 按「boss想停」处理（刹车优先，保守方向）
        return true
      }
    } catch {
      return false
    }
  }

  /**
   * 「待接管告警」的总闸（2026-10-24 20:1x）。
   *
   * ⚠️ 为什么要显式开关（19:25/19:26/19:28 误推 3 条假告警的教训）：
   *   旧自测用**假会话 + 假模型**跑接力，告警那一段没关 ⇒ **真往企微推了 3 条**
   *   「备用模型用尽，需要人工接管」⇒ **boss收到假警报**。
   *   ⇒ 现在默认**关**；只有真插件在 apply() 里显式打开才许推。
   *   （日志落盘那道闸是 18:15 加的，同一个教训，第二次栽在同一类问题上。）
   */
  let taskAlertEnabled = false

  /**
   * 备用模型用尽 → **叫人工接管**（boss 2026-10-24 19:2x 定的口径）。
   *
   * boss原话：「所有的模型切换只是允许用我们的备用模型，
   *   如果 5 个备用都跑不完，那就暂停报错，然后由人来接管。」
   *
   * ⚠️ 为什么必须单独做这一步（19:2x 才补上的缺口）：
   *   原来「备用用尽」只 throw 一个错 ⇒ 任务记成失败、界面挂个错，
   *   **但企微不响、面板不亮** ⇒ boss不知道要接管 ——
   *   恰恰是最需要人介入的那一刻没人知道。
   *
   * ⚠️ 20:1x 加的闸门：`taskAlertEnabled` 必须是 true 才许推。
   *   （19:25/19:26/19:28 误推 3 条假告警 —— 自测没关开关 ⇒ 真推到企微了。）
   *
   * @param t  哨兵任务
   * @param e  带 sentinelNeedHuman / sentinelTried 标记的异常
   */
  async function alertTaskNeedHuman(t, e) {    // ⚠️ 2026-10-24 20:1x：跟会话接力一个规矩 —— **必须显式开了闸门才许推**。
    //   （19:25/19:26/19:28 误推 3 条假告警的教训：自测没关开关，真推到企微了。）
    if (taskAlertEnabled !== true) {
      try {
        t.lastNeedHuman = true
        t.lastNeedHumanAt = fmtLocal(Date.now())
        t.lastNeedHumanNote = '备用用尽（告警闸门没开 ⇒ 只留痕，不推企微）'
      } catch { /* 记不上不影响主流程 */ }
      return { ok: true, pushed: false, reason: '告警闸门没开（只留痕）' }
    }
    const payload = {
      title: String((t && (t.title || t.id)) || '（未命名任务）'),
      sessionId: String((t && (t.lastSessionId || '')) || ''),
      models: Array.isArray(e && e.sentinelTried) ? e.sentinelTried : [],
      lastError: String((e && e.sentinelLastError) || (e && e.message) || ''),
      kind: '定时任务',
    }
    const r = await alertExhausted({
      reportDir: join(dir, '报告', '待接管'),
      ledgerFile: join(dir, '报告', '待接管', '推送台账.jsonl'),
      enabled: true,
    }, payload)
    try {
      t.lastNeedHuman = true
      t.lastNeedHumanAt = fmtLocal(Date.now())
      t.lastNeedHumanNote = r.pushed
        ? '已推企微告警：备用模型用尽，等人工接管'
        : '告警没推出去：' + r.reason
    } catch { /* 记不上不影响主流程 */ }
    return r
  }

  /**
   * 把文本里的**本机绝对路径压成文件名**（外发前用）。
   *
   * ⚠️ 实现**在 push_channel.js 里**（maskLocalPaths）——本处只是转调。
   *   原因：index.js 与 push_channel.js 都要用；放一处才不会走样。
   *   （纯函数没有状态 ⇒ 不受「两个模块实例」问题影响。）
   */

  /**
   * 把「某条任务跑完的结果」推到它指定的通道（boss 2026-11-21 21:5x）。
   *
   * ⚠️ 为什么抽成共用函数：
   *   手动跑那条路（runNow）和定时派发那条路**都会跑完**，
   *   两处各写一份推送逻辑 ⇒ 以后改一处忘一处 = 两条路行为不一致
   *   （boss这次的要求就是「改了机器就要自动生效，不靠手工调」）。
   *   ⇒ 一处实现，两处调用，行为永远一致。
   *
   * ⚠️ 没指定通道 ⇒ 一律不推（原来哨兵任务跑完就不推，保持不变）。
   * ⚠️ 不 await：推送慢不该拖住调度循环；推不出去只记一笔，不影响任务本身。
   */
  function pushTaskRunResult(t, sid, ok, note, errText) {
    try {
      // ⚠️ 2026-11-30 改：支持多通道推送（pushChannels 数组），兼容旧的 pushChannel 字符串。
      const channels = Array.isArray(t?.pushChannels) && t.pushChannels.length
        ? t.pushChannels.map(normalizeChannelName).filter(Boolean)
        : (() => { const ch = normalizeChannelName(t?.pushChannel); return ch ? [ch] : [] })()
      if (!channels.length) return { ok: true, pushed: false, reason: '这条任务没指定推送通道（不推送）' }
      // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
      // ⚠️ 2026-11-30 改：pushSummary 默认 false（不选摘要胶囊＝只推「任务名，任务已完成」）
      const pushSummary = !!t.pushSummary  // 默认 false
      const pushDetail = !!t.pushDetail    // 默认 false

      // ── 摘要内容 ──
      let summaryText = ''
      if (pushSummary) {
        const lines = [
          '**结果**：' + (ok ? '成功' : '失败'),
          '**时间**：' + fmtLocal(Date.now()),
          '**会话**：' + (sid ? String(sid) : '（没建成会话）'),
        ]
        if (note) lines.push('**说明**：' + maskLocalPaths(String(note)).slice(0, 300))
        if (!ok && errText) {
          lines.push('**失败原因**：' + maskLocalPaths(String(errText)).slice(0, 300))
        }
        const expect = Array.isArray(t.expectFiles) ? t.expectFiles : []
        if (expect.length) lines.push('**应产出的文件**：' + expect.map(maskLocalPaths).join('、'))
        summaryText = lines.join('\n')
      }

      // ── 最简通知（没选摘要也没选 MD 文档时）──
      if (!pushSummary && !pushDetail) {
        summaryText = '**' + String((t && (t.title || t.id)) || '哨兵任务') + '**，任务已完成'
      }

      // ── MD 详细文档内容（读产出文件）──
      let detailText = ''
      // ⚠️⚠️ 2026-12-02 16:5x 修（阻断级 · boss报「有的没有推送」的直接病根之一）：
      //   产出文件清单 `filePaths` 原来**声明在 `if (pushDetail) { try { … } }` 里**（块级 const），
      //   而下面 pushOne 传参那行 `files: filePaths` 在块**外**引用它
      //   ⇒ 块级 const 出了块就不存在 ⇒ **每次推送必抛 ReferenceError**
      //   （node -e 实测：pd=true / pd=false 两种情况都抛 `filePaths is not defined`）
      //   ⇒ 被最外层 catch 吞掉 ⇒ 统一回「推送准备失败：filePaths is not defined」
      //   ⇒ **一条都推不出去**（而且不写推送台账，看起来像"没推"）。
      //   形状上还带一个后果：pushDetail=false 时也抛 ⇒ 连摘要都推不出去。
      //   修法：清单提到**函数作用域**（下面 pushDetail 段只往里 push，不再声明）。
      const filePaths = []   // 产出文件绝对路径（挂到消息上，不内联截断）
      // ⚠️ 2026-12-02 20:5x：找不到可挂文件时，这里放一段**兜底摘要**（自动退化成推摘要）
      let fallbackSummary = ''
      if (pushDetail) {
        try {
          const base = String(t?.cwd || ownTaskCwd || '')
          const today = todayStr()
          // ⚠️ 2026-12-02 加（boss报「选了 MD 文档但没推文档」）：
          //   **推送挂哪个文件**跟**成功判据要哪个文件**是两件事，别混：
          //     · expectFiles = 成功判据（配了就"没产物=判失败"，会染红）
          //     · pushFiles   = 只是"推送时挂哪个文件"（不影响成败判定）
          //   修前只有 expectFiles ⇒ 想推 MD 就**必须**同时把成功判据收严，
          //   boss不敢配（怕误染红）⇒ 5 条配了"摘要+MD"的任务 expectFiles 全是空的
          //   ⇒ 推送里只有一句「没找到产出文件」，等于没推文档。
          const spec = []
            .concat(Array.isArray(t?.pushFiles) ? t.pushFiles : [])
            .concat(Array.isArray(t?.expectFiles) ? t.expectFiles : [])
            // 同一个文件配了两处 ⇒ 只挂一次
            .filter((x, i, arr) => {
              const key = (typeof x === 'string') ? x : String((x && x.path) || '')
              return !!key && arr.findIndex((y) => ((typeof y === 'string') ? y : String((y && y.path) || '')) === key) === i
            })
          for (const raw of spec) {
            const item = (typeof raw === 'string') ? { path: raw } : (raw || {})
            let rel = String(item.path || '').trim()
            if (!rel) continue
            // ⚠️ 2026-12-02：{YYYYMMDD} 必须填无横杠（跟 checkExpectedOutputs 同口径，上面有详细说明）
            rel = rel.replace(/\{YYYYMMDD\}/g, today.replace(/-/g, '')).replace(/\{TODAY\}/g, today)
            const abs = isAbsolute(rel) ? rel : join(base, rel)
            // 通配符匹配（跟 checkExpectedOutputs 同口径）
            let hit = null
            if (rel.includes('*')) {
              try {
                const dirPart = rel.includes('/') || rel.includes('\\')
                  ? rel.slice(0, Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\')) + 1)
                  : ''
                const pat = rel.slice(dirPart.length)
                const absDir = isAbsolute(dirPart) ? dirPart : join(base, dirPart)
                let names = []
                try { names = readdirSync(absDir) } catch { names = [] }
                const re = globToRegExp(pat)
                const cands = []
                for (const n of names) {
                  if (!re.test(n)) continue
                  const fp = join(absDir, n)
                  try { if (!statSync(fp).isFile()) continue } catch { continue }
                  cands.push(fp)
                }
                if (cands.length) {
                  cands.sort((a, b) => {
                    try { return statSync(b).mtimeMs - statSync(a).mtimeMs } catch { return 0 }
                  })
                  hit = cands[0]
                }
              } catch { /* 通配匹配出错 ⇒ 当成没找到 */ }
            }
            const target = hit || abs
            // ⚠️ 2026-12-01 改：产出文件**挂到消息上**（企微文件消息，点开是完整文档），
            //   不再把内容读进文字消息里截断——文件多大都能完整收到。
            if (hit || existsSync(target)) filePaths.push(target)
          }
          if (filePaths.length) {
            // ⚠️ 2026-12-02 20:5x（boss问「CSV 也一并推过去吗」）：
            //   挂文件**从来不挑后缀**——企微文件消息收的是任意普通文件（≤20MB），
            //   csv / json / html / xlsx / db 都能挂。原来文案写死「MD 详细文档」，
            //   容易让人以为只认 .md ⇒ 现在统一叫「产出文件」，并在文案里点明含表格。
            detailText = '**产出文件**：已作为附件挂上（' + filePaths.length + ' 个，文档与表格都算），点开即可看全文'
          } else {
            // ⚠️ 2026-12-02 20:5x 加（boss原话：「如果没有 MD 文档怎么办？是不是要给它推一个摘要？」）
            //   **是**。找不到任何可挂文件时，不许只丢一句"没找到"——
            //   那样boss收到的是"没内容"的通知。现在自动退化成**推摘要**：
            //   勾了摘要 ⇒ 摘要本来就在；只勾了"推文件" ⇒ 这里补一段最小摘要（结果/时间/一句话说明）。
            //   ⚠️ 注意跟 12-01 那条口径不冲突：12-01 禁的是「把 MD 正文拆段塞进消息」，
            //     这里补的是**摘要要点**，不是全文。
            const fb = [
              '**结果**：' + (ok ? '成功' : '失败'),
              '**时间**：' + fmtLocal(Date.now()),
            ]
            if (note) fb.push('**说明**：' + maskLocalPaths(String(note)).slice(0, 300))
            if (!ok && errText) fb.push('**失败原因**：' + maskLocalPaths(String(errText)).slice(0, 300))
            fallbackSummary = fb.join('\n') + '\n\n（这条任务这次没有产出可挂的文件，按你的口径改成推摘要）'
            detailText = spec.length
              ? '**产出文件**：今天的文件还没落到约定位置（任务是跑完了，文件没找到）'
              : '**产出文件**：这条任务没登记「要挂哪几个文件」'
          }
        } catch (e) {
          detailText = '**MD 详细文档**：读取产出文件失败：' + String(e?.message ?? e).slice(0, 200)
        }
      }

      // ── 组合推送（同一份内容推到所有选中通道）──
      // ⚠️ 2026-12-02 补：**只勾了 MD、没勾摘要**时，正文会只剩一句「文档已挂」——
      //   boss看不出这次是成功还是失败。这里补一行最小的结果头（不是摘要那段全文）。
      const textParts = []
      if (!pushSummary) {
        textParts.push('**结果**：' + (ok ? '成功' : '失败')
          + (ok || !errText ? '' : '\n**失败原因**：' + maskLocalPaths(String(errText)).slice(0, 200)))
      }
      // ⚠️ 2026-12-02 20:5x：没挂上文件 + 也没勾摘要 ⇒ 用兜底摘要顶上
      //   （boss原话：「如果没有 MD 文档怎么办？是不是要给它推一个摘要？」）
      if (!pushSummary && !filePaths.length && fallbackSummary) {
        textParts.push(fallbackSummary)
      }
      textParts.push(summaryText, detailText)
      const fullText = textParts.filter(Boolean).join('\n\n---\n\n')
      const title = String((t && (t.title || t.id)) || '哨兵任务')
      const pushOne = (ch) => pushTaskResult({
        channel: ch,
        title,
        text: fullText,
        channelsFile: _chFiles || undefined,
        reportDir: join(dir, '报告', '任务推送'),
        ledgerFile: join(dir, '报告', '任务推送', '推送台账.jsonl'),
        files: filePaths,   // ⚠️ 2026-12-01：挂文件（点开是完整文档）
      }).then((r) => {
        try {
          writeOwnTasks(readOwnTasks(), { patches: { [t.id]: {
            lastPushChannel: ch, lastPushAt: fmtLocal(Date.now()),
            lastPushOk: r.pushed === true, lastPushNote: String(r.reason || '').slice(0, 200),
          } } })
        } catch { /* 记不上不影响推送本身 */ }
        return r
      }).catch((e) => {
        console.warn('[sentinel][推送] ' + (t && t.id) + ' → ' + ch + ' 异常：' + String(e && e.message ? e.message : e))
        return { ok: false, pushed: false, reason: '推送异常：' + String(e && e.message ? e.message : e) }
      })

      // 多通道：全部并行推（不互相等待）
      if (channels.length === 1) return pushOne(channels[0])
      return Promise.all(channels.map(pushOne)).then((rs) => {
        const allOk = rs.every((r) => r.pushed === true)
        return { ok: allOk, pushed: allOk, reason: rs.map((r, i) => channels[i].toUpperCase() + ':' + (r.pushed ? '✓' : r.reason)).join(' | ') }
      })
    } catch (e) {
      return { ok: false, pushed: false, reason: '推送准备失败：' + String(e && e.message ? e.message : e) }
    }
  }

  /**
   * 哨兵任务（会话型）里有没有失败的。
   *
   * 为什么要有这个（boss 2026-10-20 定）：
   *   原来巡检**只看总账里的 Windows 任务**，23 条哨兵任务它完全不管——
   *   哨兵任务跑失败了，红灯不会亮。boss原话：
   *   「补上，另外，你现在说监控不了脚本，那么在这里做一个脚本的监控，
   *     正常状态下是绿色扫描的，闪烁绿点。如果运行中的脚本出现了异常，
   *     则这个位置闪烁红点，红点的大小是正常的 1.5 倍。」
   *
   * 判定口径（宽松一点，宁可漏报也不误报）：
   *   · 只看**最近 24 小时**的失败（老早的失败不该一直顶着红灯）
   *   · 失败 = 有 lastError 且没被清掉
   */
  function ownTaskProblems() {
    const out = []
    const now = Date.now()
    const DAY = 24 * 60 * 60 * 1000
    try {
      for (const t of readOwnTasks()) {
        if (!t.lastError) continue
        const at = Date.parse(String(t.lastRunAt || '').replace(' ', 'T'))
        if (Number.isFinite(at) && now - at > DAY) continue
        out.push({
          id: t.id,
          cn_name: t.title || t.id,
          kind: '哨兵任务失败',
          reason: String(t.lastError).slice(0, 200),
          at: t.lastRunAt || '',
        })
      }
    } catch { /* 读不到就当没有 */ }
    return out
  }

  /**
   * 侧边栏图标要不要**闪紫点** —— 只看「备用模型还剩几个能用」。
   *
   * ⚠️ 2026-10-24 00:5x 加（boss原话）：
   *   「哨兵系统的图标里面闪紫点，应该是 5 个备用模型都有问题才闪。
   *    如果只是其中 1、2 个或 3 个的话，不用闪，因为我们有一个主模型是可以用的；
   *    如果其中有一个备用模型支持，那就 OK 了，说明有备份，
   *    而不是说中间有一两个有问题就全部都闪烁」
   *
   * 判据（只此一条）：
   *   · 备用链上**一个能用的都没有**（0 个）→ 真没退路 → **闪紫点**
   *   · 只要还有 1 个能用 → 有备份，主模型还顶着 → **不闪**
   *   （以前是「坏一个就闪」⇒ 天天闪 ⇒ 狼来了，boss 10-24 纠正）
   *
   * ⚠️ 数据读不到 / 探针没跑成 / 结果过期（>26 小时）⇒ **不闪**。
   *    宁可漏报一次，也不拿「读不到」当「全坏了」乱闪。
   */
  function modelDotState() {
    const fb = globalFallbacks().filter(Boolean)
    const total = fb.length
    if (!total) return { dot: 0, total: 0, bad: 0, ok: 0, stale: false }
    let st = null
    try {
      st = JSON.parse(readFileSync(join(dir, '模型健康状态.json'), 'utf8'))
    } catch {
      return { dot: 0, total, bad: 0, ok: null, stale: true }
    }
    if (!st || st.ok === false) return { dot: 0, total, bad: 0, ok: null, stale: true }
    const at = Date.parse(String(st.checked_at || '').replace(' ', 'T'))
    const stale = !Number.isFinite(at) || (Date.now() - at > 26 * 3600 * 1000)
    // ⚠️ 2026-10-24 11:5x：过期时 ok 给 **null**（"未知"），不要给 total ——
    //   给 total 会让提示语念成「备用链 5 个都正常」，可其实这轮根本没体检。
    if (stale) return { dot: 0, total, bad: 0, ok: null, stale: true }
    // 探针只把「坏的」写进 items，所以「谁坏了」= items 里的 id
    const badIds = new Set(
      (Array.isArray(st.items) ? st.items : [])
        .filter((x) => x && !x.prod)
        .map((x) => String(x.id || '')),
    )
    const bad = fb.filter((f) => f && badIds.has(String(f.provider) + '/' + String(f.model))).length
    return { dot: (total > 0 && bad >= total) ? 1 : 0, total, bad, ok: total - bad, stale: false }
  }

  /**
   * 这条任务当前那次会话「最后一次有动静」的时刻（毫秒）——判「卡住」用。
   *
   * 为什么用会话文件的写入时间，而不是看「跑了多久」：
   *   实测有正常的长任务（夜间做梦 51 分钟、交易日历年度续期 42 分钟、
   *   定时任务存活巡检 33 分钟）—— 它们一直在动，不该红。
   *   只有**连续 30 分钟没有任何写入**才说明它真的停住了。
   * ⚠️ 读不到就返回 0：判据那边会退回用 runningSince，仍判不出就**不报**（宁可漏报不误报）。
   */
  function sessionActivityMs(t) {
    try {
      const sid = String(t?.runningSessionId || t?.lastSessionId || '')
      const dir = findSessionDir(sid)
      if (!dir) return 0
      const f = join(dir, 'session.v4.jsonl.zstd')
      if (existsSync(f)) return statSync(f).mtimeMs
      // 兜底：会话目录里最新动过的那个文件
      let newest = 0
      for (const name of readdirSync(dir)) {
        try {
          const m = statSync(join(dir, name)).mtimeMs
          if (m > newest) newest = m
        } catch { /* 单个文件读不到不影响 */ }
      }
      return newest
    } catch {
      return 0
    }
  }

  /**
   * ⚠️ 2026-12-02 07:0x 加：**僵尸 running 体检**（治「任务永远卡在正在跑、再也不派发」）。
   *
   * 【为什么必须有这个】
   *   `ownTaskDue` 最顶上的 `if (t.running === true) return null` 是防重复执行的门。
   *   但「谁能把 running 复位成 false」只有派发循环里 `_runOne` 收尾那一处。
   *   ⇒ 派发那一轮没走到收尾（进程重启 / 会话被归档 / 模型链挂死），
   *     running 就**永久 true**，这条任务从此一次都不会再派发，且界面上看不出异常。
   *
   * 【实测】12-02 查出 K线日更 / 同花顺每日选股推送 / 涨停板归因分析
   *   从 12-01 15:10:12 卡到当时（946 分钟），对应的会话早已归档。
   *
   * 【判据】（宁可漏放不可错放——正常长任务不能被误杀）
   *   同时满足才复位：
   *     ① running === true
   *     ② runningSince 能解析
   *     ③ **会话已经不在了**（目录找不到 / 最近动静超过 STALE_RUNNING_MIN 分钟）
   *        或者 runningSince 本身超过 STALE_RUNNING_MIN 分钟
   *   只要会话还在持续写盘（30 分钟内有动静），一律不碰。
   *
   * @returns {string[]} 被复位的任务 id（给日志用）
   */
  function reapStaleRunning() {
    const STALE_RUNNING_MIN = 90      // runningSince 超过这么久 + 会话没动静 ⇒ 判死
    const ACTIVITY_GRACE_MIN = 30     // 会话 30 分钟内还有写盘 ⇒ 认为它还活着
    // ⚠️ 硬上限（2026-12-02 07:0x 实测补上）：
    //   实测「同花顺每日选股推送」卡了 957 分钟，但它的会话文件 13 分钟前还被写过
    //   （自动复活机制在往里追加）⇒ 光看「有没有动静」会**永远放行**，卡满一天。
    //   哨兵任务是「开一个窗口跑一件事」，跑 6 小时本身就是异常
    //   （实测正常的长任务：夜间做梦 51 分钟、交易日历年度续期 42 分钟，
    //     离 6 小时还远得很）⇒ 超过硬上限一律判死，不再看动静。
    const HARD_MAX_MIN = 6 * 60
    const out = []
    let items = []
    try { items = readOwnTasks() } catch { return out }
    const patches = {}
    const nowMs = Date.now()
    for (const t of items) {
      if (!t || t.running !== true) continue
      const id = String(t.id || '')
      if (!id) continue
      // ⚠️ 2026-12-02：**本进程正在跑它** ⇒ 一定不是僵尸，别复位。
      //   （复位了会立刻被当成"空闲"⇒ 同一个时点再派一份 ⇒ 双跑；
      //     而队列那边还拿着它，等于两条会话同时干同一件事。）
      if (_inFlight.has(id)) continue
      // runningSince 解析（格式 yyyy-MM-dd HH:mm:ss）
      let sinceMs = 0
      try {
        const s = String(t.runningSince || '').trim()
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/)
        if (m) {
          sinceMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
            Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime()
        }
      } catch { sinceMs = 0 }
      if (!Number.isFinite(sinceMs) || sinceMs <= 0) continue
      const ageMin = (nowMs - sinceMs) / 60000
      // 会话还有动静吗（读不到算 0 = 不知道）
      let act = 0
      try { act = Number(sessionActivityMs(t)) || 0 } catch { act = 0 }
      const silentMin = act > 0 ? (nowMs - act) / 60000 : Infinity
      const sessionGone = act <= 0            // 会话目录都找不到 ⇒ 肯定没了
      const dead = (ageMin >= HARD_MAX_MIN)    // 跑超过 6 小时 ⇒ 哨兵任务无论如何不正常
        || (sessionGone && ageMin >= STALE_RUNNING_MIN)
        || (silentMin >= STALE_RUNNING_MIN && ageMin >= STALE_RUNNING_MIN)
        || ageMin >= 24 * 60                  // 兜底：挂满一天一律判死
      if (!dead) continue
      if (silentMin < ACTIVITY_GRACE_MIN && ageMin < HARD_MAX_MIN) continue   // 还在动且没过硬上限 ⇒ 不碰
      // 复位
      t.running = false
      t.lastReapNote = '「正在跑」卡死了 ' + Math.round(ageMin) + ' 分钟（会话已不在/久无动静），'
        + '已自动复位；这条任务下次到点会正常派发。原会话：' + String(t.runningSessionId || '(无)')
      t.lastReapAt = fmtLocal(nowMs)
      patches[id] = {
        running: false,
        lastReapNote: t.lastReapNote,
        lastReapAt: t.lastReapAt,
      }
      out.push(id)
    }
    if (out.length) {
      try { writeOwnTasks(readOwnTasks(), { patches }) } catch { /* 写不进去下轮再来 */ }
    }
    return out
  }

  // ── 「任务被停/任务没了」的**实时复核**（2026-10-29 修boss指出的 bug）──────────
  //
  //   boss 12:5x：「那么按照你说的这就是 bug，为什么不修复？」——指的正是这个：
  //   巡检一天一轮（09:05 档），快照之后任务被修回（10-29 实况：10:09 毒霸禁 14 条、
  //   10:15 自愈全修回，但快照停在 09:21 ⇒ 「任务被停」的红灯挂着到第二天 09:05，
  //   白天大半天**灯跟实际不符**）。
  //
  //   修法：读快照时对「任务被停 / 任务没了」两类**实时问系统**这条任务现在的状态，
  //   已恢复的从问题清单里摘掉，红灯当场消。
  //   ⚠️ 只复核能实时判的两类：
  //     · 「任务被停」：现在 State 不是 Disabled（且任务存在）⇒ 已恢复（Ready/Running 都算）
  //     · 「任务没了」：现在任务存在 ⇒ 已恢复
  //     · 「任务被改」要整段比对定义，重，不复核（保留快照说法）；
  //     · 「该跑没跑 / 同一活两边都启用」是巡检当场的编排判断，也不复核。
  //   ⚠️ 复核结果缓存 60 秒：Get-ScheduledTask 一次约 2 秒（每调用一次把系统里全部
  //      任务枚举一遍），前端 10 秒一轮，不缓存会把接口拖成秒级。
  //   ⚠️ 查失败（超时/异常）时**保留快照说法**——宁可多红一分钟，不冒险藏红（假绿更危险）。
  let _stopRecheck = { at: 0, key: '', states: null, pending: null }
  async function recheckStoppedProblems(problems) {
    const list = Array.isArray(problems) ? problems : []
    const targets = list.filter((p) => p && (p.kind === '任务被停' || p.kind === '任务没了'))
    if (!targets.length) return { problems: list, removed: 0, recheckAt: '' }
    const now = Date.now()
    const key = targets.map((p) => p.kind + '|' + String(p.id)).sort().join('\n')
    let states = null
    if (_stopRecheck.states !== null && _stopRecheck.key === key && now - _stopRecheck.at < 60000) {
      states = _stopRecheck.states
    } else {
      // 2026-11-19：多个 10 秒轮询不能叠出多条 PowerShell 慢查询。
      // 同一份问题清单共用同一个在途请求，等待上限由调用方统一控制。
      if (!_stopRecheck.pending || _stopRecheck.pending.key !== key) {
        const parts = targets.map((p, i) => {
          const safe = String(p.id).replace(/'/g, "''")
          return `$t=Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue;`
            + `Write-Output ("${i}|" + $(if($t){[string]$t.State}else{'GONE'}))`
        })
        const pending = { key, promise: null }
        pending.promise = (async () => {
          const { out } = await ps(parts.join(';'), 25000)
          const next = {}
          for (const line of String(out || '').split('\n')) {
            const m = String(line).trim().match(/^(\d+)\|(.+)$/)
            if (!m) continue
            const t = targets[Number(m[1])]
            if (t) next[t.kind + '|' + String(t.id)] = m[2].trim()
          }
          _stopRecheck = { at: Date.now(), key, states: next, pending: null }
          return next
        })().catch((e) => {
          if (_stopRecheck.pending === pending) _stopRecheck.pending = null
          throw e
        })
        _stopRecheck.pending = pending
      }
      try {
        states = await _stopRecheck.pending.promise
      } catch {
        // 查失败：保留快照说法，绝不把「没查成」画成正常。
        return { problems: list, removed: 0, recheckAt: '' }
      }
    }
    const kept = []
    let removed = 0
    for (const p of list) {
      if (p && (p.kind === '任务被停' || p.kind === '任务没了')) {
        const s = states[p.kind + '|' + String(p.id)]
        const recovered =
          p.kind === '任务被停' ? (s && s !== 'GONE' && s !== 'Disabled')
            : (s && s !== 'GONE')
        if (recovered) { removed++; continue }
      }
      kept.push(p)
    }
    return { problems: kept, removed, recheckAt: new Date(now).toLocaleTimeString('zh-CN', { hour12: false }) }
  }

  const statusCache = { snapshot: null, at: 0, pending: null }
  async function sentinelStatus() {
    const now = Date.now()
    const reg = readJson(registryFile)
    const total = Array.isArray(reg?.items) ? reg.items.length : 0
    const doneToday = await completedTodayLive()
    // ⚠️⚠️ 2026-10-21 11:4x 改：unread 改成**逐条数「今天跑完且没看过的运行」**。
    //
    //   原来是 `isReadToday() ? 0 : doneToday` —— 只认一个**全局时间戳** read_at：
    //   今天**任何时候**写过一次 read_at（打开面板、点一次「补挂旧会话」…），
    //   **一整天都算「boss看过了」** → unread 永远 0 → 状态栏永远绿灯、没有 +N。
    //   实测：今天 11:15 我调了一次补挂接口 → read_at 被写 → 整天 unread=0
    //   （而实际有 4 条真未读，boss要的就是这 4 条亮黄灯 +4）。
    //
    //   现在：**逐条数**今天跑通、且那次会话不在「已看」清单里的有几条。
    //   口径跟「历史完成」那页的未读**同一份**（都用 seenRunIds）→ 两处永远对得上。
    //   ⚠️ 跑失败的**不算未读**（boss要的是「完成了但没看」）。
    const unread = await unreadRunsToday()
    const base = { total, completedToday: doneToday, unread }

    // ⚠️ 哨兵任务（会话型）的失败，**单独算**，不混进 `bad`（boss 2026-10-20 纠正）：
    //   boss原话：「不是说灯永远是绿的，灯还是要考虑我们之前说的黄灯和红灯的状态。
    //   只是我们在绿灯的时候**加了一层对脚本的监控**。」
    //   也就是说**两套是分开的**：
    //     · 灯（state）= 任务系统状态：绿=正常、黄=有跑完没看、红=任务系统出异常
    //     · 光点（scriptBad）= 脚本监控层：红点闪烁 = 有脚本跑挂了
    //   所以脚本异常**不能**把灯变红，只能变成红点。
    const ownBad = ownTaskProblems()

    const st = readJson(statusFile)
    const fresh = mtimeMs(statusFile) > 0 && now - mtimeMs(statusFile) <= STATUS_MAX_AGE_MS
    // ════════════════════════════════════════════════════════════════
    // ⚠️⚠️ 2026-11-29 23:0x（A 方案·boss拍板）：**快照过期不再是死路**
    //
    //   【病根】原来只有一条路：快照过期 ⇒ 直接返回 state='unknown' ⇒ 灯灰。
    //     而快照一天才写一次（23:20）、保鲜期 24 小时 ⇒ 某晚漏跑就灰一整天。
    //     boss问：「哨兵任务不是常驻、都是正常运行的，为什么还会有过期这种事情？」
    //
    //   【改法】先看**实时对账**有没有结论：
    //     · 有 ⇒ 用它的结果（任务没了/被停/被改 的条数 + 明细），**灯照常判绿/红**
    //     · 没有 ⇒ 才退回老逻辑（判 unknown）
    //   实时对账是插件自己在后台算的，跟"每天一次的快照"完全无关 ⇒ **不会再过期**。
    //
    //   ⚠️ 关键取舍：对账结论就算"算完已经过了一会儿"（软过期），**也照用**，
    //     只在 payload 里带上 `reconcileAt` / `reconcileAgeMin` / `reconcileStale`，
    //     让面板能注明"这是几点算的"。
    //     理由：给一个带时间戳的真实结论，远好过因为算不动就报"不知道"。
    // ════════════════════════════════════════════════════════════════
    const recon = (() => {
      try { return reconciler.getResult() } catch { return { available: false } }
    })()
    const reconSum = (() => {
      try { return reconciler.summarize(recon) } catch { return null }
    })()
    // ⚠️⚠️ 2026-10-24 10:3x 重构（boss 10:22 两次强调）：
    //   「应该是**任务中断超过 30 分钟以上**才预警；如果任务继续恢复了，那就不应该再报红灯了」
    //   ⇒ 红灯改成**实时判**：每条任务「该干没干 / 干到一半停住」超过 30 分钟才红；
    //      一旦恢复（跑完了、又在动了）→ 下一次 10 秒轮询就自动不红
//      （2026-10-26 15:3x boss拍板：30 秒 → 10 秒；前端 client.js POLL_MS=10000）。
    //   ⚠️ 不再靠「巡检写一次、管一整天」—— 那套会：一个瞬时状态红一整天（今天 09:36 就是）。
    //   ⚠️ 巡检那边也同步改了：**「到点没跑」不再染红灯**（只推企微报告）。
    const sentinelRed = judgeSentinelRed(readOwnTasks(), now, { lastActivityOf: sessionActivityMs })
    // ⚠️⚠️ 2026-10-29 修：先把「任务被停/任务没了」拿实时状态复核一遍（见上面 recheckStoppedProblems 的说明），
    //   已恢复的摘掉、红灯当场消；摘掉几条，Windows 侧异常数同步减。
    const _rc = await recheckStoppedProblems(Array.isArray(st?.problems) ? st.problems : [])
    const liveProblems = _rc.problems
    if (st && fresh) {
      const winBad = Math.max(0, Number(st.bad ?? 0) - _rc.removed)
      // ⚠️⚠️ 2026-10-23 20:15 修一个**真 bug**（boss 20:0x 报「图标全天红色预警」）：
      //   **灯色只看任务系统**（Windows 任务异常 + 巡检过期）——**不含脚本异常**，
      //   这条是boss 2026-10-20 定的：灯＝任务系统状态，光点＝脚本监控层。
      //   但 2026-10-23 14:4x 加「模型体检」时，把**坏模型数直接加进了 `bad`**
      //   ⇒ `bad` 从 0 变成 24 ⇒ **侧边栏图标整天红着**（boss 20:0x 报）。
      //   ⇒ 修法：**坏模型不计入 `bad`**，改并进**光点**（scriptBad）——
      //      该响照样响（红点闪），但**任务系统的灯该绿就绿**。
      // ⚠️ 2026-10-24 11:5x：坏模型数**优先用实时体检**（模型健康状态.json 的 bad_total）。
      //   巡检快照里的 model_bad 可能已经过时：实测 09:36 快照说「4 个不可用」，
      //   11:54 的体检只剩 1 个 —— 拿旧数写提示语，会跟"备用链 5 个都正常"自相矛盾。
      let modelBad = Number(st.model_bad ?? 0)
      try {
        const mh = readJson(join(dir, '模型健康状态.json'))
        if (mh && mh.ok !== false && Number.isFinite(Number(mh.bad_total))) {
          modelBad = Number(mh.bad_total)
        }
      } catch { /* 读不到就用快照里的数 */ }
      // 灯红 = Windows 侧任务系统异常（实时复核后的） + 哨兵任务中断超 30 分钟
      const bad = winBad + sentinelRed.length
      const problems = [
        ...liveProblems.slice(0, 20),
        ...sentinelRed.map((r) => ({
          id: r.id, cn_name: r.id, kind: r.kind,
          reason: r.detail, at: '',
        })),
      ]
      // ⚠️⚠️ 2026-10-23 20:30 修：**红点（脚本）和紫点（模型）要分开**。
      //   原来我图省事，把模型坏**并进了 scriptBad** ⇒ 前端拿到的是混合数，
      //   没法分别决定红点/紫点 ⇒ boss 20:1x 要的「换另一个高亮色」落不了地。
      //   ⇒ 现在：**scriptBad 只放脚本**，**modelBad 只放模型**，两层各管各的点。
      const scriptBadCount = ownBad.length
      // ⚠️ 2026-10-24 00:5x：紫点判据单独算（boss定：**5 个备用全坏才闪**）。
      //   不再拿「坏模型数」直接点亮 —— 那几个备用坏一半不是事，主模型还顶着。
      const dotInfo = modelDotState()
      return {
        ...base,
        state: bad > 0 ? 'error' : 'ok',
        bad,
        winBad,
        // 脚本异常单独一栏，前端拿它决定**红点**
        scriptBad: scriptBadCount,
        scriptProblems: ownBad,
        ownBad: ownBad.length,
        // ⚠️ 坏模型数单列（2026-10-23 20:15/20:30）—— 用来写文字，**不再直接决定紫点**
        modelBad: modelBad,
        // ⭐ 紫点：备用链剩几个能用（2026-10-24 boss定的口径）
        modelDot: dotInfo.dot,
        fallbackTotal: dotInfo.total,
        fallbackOk: dotInfo.ok,
        fallbackBad: dotInfo.bad,
        fallbackStale: dotInfo.stale,
        problems: problems.slice(0, 20),
        checkedAt: String(st.checked_at || ''),
        // ⚠️ 2026-10-29：「任务被停/没了」实时复核的时间（没复核给空）——
        //   界面上让boss能分清「这是 09:21 巡检的旧话」还是「刚刚才核对过」
        recheckAt: _rc.recheckAt || '',
        // ⚠️ 2026-10-24 10:3x：把「中断的那几条」也交给界面（面板上要看得见是哪条、停了多久）
        sentinelRed,
        // 状态栏那一句话：文案统一在 plugin/status_reason.js（自测逐条念过再上线）
        reason: buildStatusReason({
          winBad,
          redN: sentinelRed.length,
          scriptBad: scriptBadCount,
          modelBad,
          modelDot: dotInfo.dot,
          fbTotal: dotInfo.total,
          fbOk: dotInfo.ok,
          fbStale: dotInfo.stale,
        }),
      }
    }
    // ── 巡检结果过期 / 还没巡检过 ─────────────────────────────────
    // ⚠️ 2026-10-24 10:3x：**哨兵任务的红灯不依赖巡检**（实时判）。
    //   Windows 侧那份数据过期了不知道，但「哪条哨兵任务中断超 30 分钟」是能算的，
    //   有就照样红（不能因为巡检过期就把红藏起来 = 假绿）。
    const redN = sentinelRed.length

    // ⚠️⚠️ 2026-11-29 23:0x（A 方案）：**有过期快照，但有实时对账结论** ⇒ 照常判灯。
    //   这是整个改动的核心：快照过期不再等于"灯灰"。
    if (reconSum) {
      const rBad = Number(reconSum.bad) || 0
      const badTotal = rBad + redN
      const rProblems = [
        ...(reconSum.problems || []).slice(0, 20),
        ...sentinelRed.map((r) => ({
          id: r.id, cn_name: r.id, kind: r.kind, reason: r.detail, at: '',
        })),
      ]
      return {
        ...base,
        // 跟正常分支同一套口径：有异常就红，没有就绿
        state: badTotal > 0 ? 'error' : 'ok',
        bad: badTotal > 0 ? badTotal : null,
        problems: rProblems,
        // 快照时间照旧带出来（boss要看得出"巡检多久没跑"），但**不再拿它判死**
        checkedAt: st ? String(st.checked_at || '') : '',
        recheckAt: fmtLocal(recon.data && recon.data.at ? recon.data.at : now),
        scriptBad: ownBad.length,
        scriptProblems: ownBad,
        ownBad: ownBad.length,
        modelBad: Number(st?.model_bad ?? 0),
        // 实时对账能算，紫点也可以正常画（有数据就不装"不知道"）
        modelDot: 0,
        fallbackTotal: globalFallbacks().filter(Boolean).length,
        fallbackOk: null,
        fallbackBad: null,
        fallbackStale: false,
        sentinelRed,
        // ⚠️ 新增三个字段给面板注明"数据是哪来的、几点算的"
        reconcile: {
          at: recon.atText || '',
          ageMin: recon.ageMin,
          stale: !!recon.stale,
          veryStale: !!recon.veryStale,
          source: 'realtime',
          regCount: reconSum.regCount,
          liveCount: reconSum.liveCount,
          unregistered: (reconSum.unregistered || []).length,
          missedToday: (reconSum.missedToday || []).length,
          dualEnabled: (reconSum.dualEnabled || []).length,
        },
        reason: badTotal > 0
          ? ('实时对账发现 ' + badTotal + ' 条异常（任务没了/被停/被改）'
            + '｜巡检快照仍停在 ' + (st ? String(st.checked_at || '') : '未知'))
          : ('实时对账正常（' + (recon.atText || '') + ' 算的）'
            + '｜巡检快照：' + (fresh ? '新鲜' : '已过期（不影响判断）')),
      }
    }

    // 既没有新鲜快照、也没有实时结论 ⇒ 只能诚实地报"不知道"（老逻辑）
    return {
      ...base,
      state: redN > 0 ? 'error' : 'unknown',
      bad: redN > 0 ? redN : null,
      problems: sentinelRed.map((r) => ({ id: r.id, cn_name: r.id, kind: r.kind, reason: r.detail, at: '' })),
      checkedAt: st ? String(st.checked_at || '') : '',
      // ⚠️ 2026-10-29：巡检过期分支同样带复核时间（这分支没有 Windows 侧复核，给空）
      recheckAt: '',
      scriptBad: ownBad.length,
      scriptProblems: ownBad,
      ownBad: ownBad.length,
      // ⚠️ 2026-10-23 20:30：这个分支（巡检结果过期）也要带 modelBad，
      //   否则前端这一轮没有紫点可画（灯本来也不确定）。
      modelBad: Number(st?.model_bad ?? 0),
      // ⚠️ 2026-10-24 00:5x：巡检结果过期时**紫点也不画**（不拿旧结论闪）。
      modelDot: 0,
      fallbackTotal: globalFallbacks().filter(Boolean).length,
      // ⚠️ 2026-10-24 11:0x：这里**不能给 0** —— 0 会被前端说成
      //   「备用还有 0 个能用」，听着像"全挂了"，其实是"这轮没算"。
      //   给 null（前端据此说"备用情况未知"）。
      fallbackOk: null,
      fallbackBad: null,
      fallbackStale: true,
      sentinelRed,
      // ⚠️ 2026-11-29 23:0x：把"实时对账为什么没结论"也说出来，别只说"等巡检"
      reconcile: {
        at: '', ageMin: null, stale: false, veryStale: false,
        source: 'none',
        running: !!recon.running,
        error: String(recon.error || ''),
      },
      reason: redN > 0
        ? ('巡检结果过期，但已经有 ' + redN + ' 条哨兵任务中断/没跑起来（超 30 分钟）')
        : (recon.running
          ? '实时对账正在算（第一次要 20 秒左右），巡检快照也过期了'
          : (function () {
              // ⚠️⚠️ 2026-11-30 方案 C（boss拍板）：灰灯原因**显眼说清**，
              //   原文案写「等今天 09:05 那轮」是旧值（任务早已改到 23:20），
              //   而且不说过期多久 ⇒ boss分不清「过期」还是「系统坏了」。
              //   现在：巡检时间 + 已过期多久，一句话说全。
              const checkedAt = st ? String(st.checked_at || '') : ''
              let ageTxt = ''
              try {
                const ms = mtimeMs(statusFile)
                if (ms > 0) {
                  const h = (Date.now() - ms) / 3600000
                  ageTxt = h >= 1 ? ('已过期约 ' + Math.round(h) + ' 小时') : ('已过期约 ' + Math.max(1, Math.round(h * 60)) + ' 分钟')
                }
              } catch { /* 算不出来就不带这半句 */ }
              const head = checkedAt
                ? ('巡检快照停在 ' + checkedAt + (ageTxt ? '，' + ageTxt : ''))
                : '还没巡检过'
              return head + '（每日巡检 23:20 跑；实时对账也没给出结论）'
            })()
          + (recon.error ? ('｜实时对账也没成：' + String(recon.error).slice(0, 80)) : '')),
    }
  }

  // ── 编辑相关 ────────────────────────────────────────────────────

  function sendJson(res, body, code = 200) {
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }

  /**
   * 读请求体，**按 UTF-8 解码**。
   *
   * ⚠️ 为什么必须这么读（2026-10-19 实测踩坑）：
   *   直接 `for await (const chunk of req) body += chunk` 时，chunk 是 Buffer，
   *   拼成字符串走 latin1。肉眼看 body 里「中文还在」，其实已经是乱码字符，
   *   JSON.parse 之后中文键名和值全对不上，取出来是空。
   *   症状最坑：接口正常返回 ok，字段却是空的，**不报任何错**。
   *   正确做法：收 Buffer，拼起来后用 UTF-8 显式解码，再 JSON.parse。
   */
  async function readBody(req) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    // chunk 可能是 Buffer，也可能是字符串（取决于传输层怎么给的）：
    //   是 Buffer → 按 UTF-8 解码；
    //   是字符串 → 它已经解码过一次，直接用。
    // 关键在别用 `body += chunk` 混着拼：字符串拼接走的是 latin1，
    // 中文字节会被当成单字节字符，JSON.parse 后中文键名对不上，字段取出来是空。
    if (chunks.length === 1 && typeof chunks[0] === 'string') return chunks[0]
    const buf = Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'))))
    return buf.toString('utf8')
  }

  /** 编辑前的存底：把任务当前定义导成 XML 存起来。没有它就不许改。 */
  async function backupTask(name) {
    if (!existsSync(editLogDir)) mkdirSync(editLogDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const out = join(editLogDir, `${stamp}_${name}.xml`)
    const script =
      `$ErrorActionPreference='Stop';` +
      `Export-ScheduledTask -TaskName '${String(name).replace(/'/g, "''")}' | ` +
      `Out-File -FilePath '${out.replace(/'/g, "''")}' -Encoding utf8`
    await ps(script, 20000)
    if (!existsSync(out)) throw new Error('存底失败：没生成 XML')
    return out
  }

  /**
   * 改一条任务。
   * op: 'time'   改运行时刻（time: 'HH:mm'，保持原来的日/周/月频率）
   *     'toggle' 开/停（enabled: true/false）
   * 改时间只动触发时刻，不动命令、身份、工作目录 —— 那是「重做任务」，不是「改时间」。
   */
  async function applyEdit(name, op, payload) {
    // 「新建」不走这条路的常规流程：它还没有任务名（名字在 payload.name 里），
    // 也不存在可以存底的对象。所以先分出去，别拿改已有任务的检查去卡它
    //（2026-10-19 实测：一建就报「缺任务名」，查了半天才发现是顺序问题）。
    if (op === 'create') {
      return createTask(payload)
    }

    if (!name) throw new Error('缺任务名')
    const safe = String(name).replace(/'/g, "''")
    const backup = await backupTask(name)

    if (op === 'delete') {
      // 删除走「先进回收站、再从系统删」：
      //   ① 备份原件（backupTask 已经做过，在编辑留痕里）
      //   ② 复制一份进回收站，带删除时间 —— 回收站是给人看的「一键恢复」入口
      //   ③ 删系统里的任务
      //   ④ 删成功才登记回收站记录；删失败不留垃圾记录
      // 原件拿不到就不许删：留不住还原凭据的删除，等于把任务彻底弄丢。
      const exist = await ps(
        `$ErrorActionPreference='SilentlyContinue';` +
        `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'YES'}else{'NO'}`,
        15000,
      )
      if ((exist.out || '').indexOf('YES') < 0) throw new Error('系统里已经没有这条任务了：' + name)

      // 先把原件抓下来（这一步失败就中止，不允许无凭据删除）
      let xml = ''
      try {
        const r = await ps(`Export-ScheduledTask -TaskName '${safe}'`, 20000)
        xml = r.out || ''
      } catch { xml = '' }
      if (!xml || !/<Task/.test(xml)) throw new Error('拿不到这条任务的原件，为安全起见没有删除')

      // 删完要确认真的没了。不能只看命令退出码——
      // 任务若「正在运行」，Unregister 可能失败但不报错，或报错被吞掉。
      const { out, err } = await ps(
        `$ErrorActionPreference='Continue';` +
        `try { Unregister-ScheduledTask -TaskName '${safe}' -Confirm:$false -ErrorAction Stop } ` +
        `catch { Write-Output ('ERR:' + $_.Exception.Message) };` +
        `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'STILL'}else{'GONE'}`,
        25000,
      )
      const txt = String(out || '')
      const gone = txt.indexOf('GONE') >= 0
      if (!gone) {
        // 把真实原因带回去，别只说「删不掉」
        const why = (txt.match(/ERR:(.*)/) || [])[1] || (err || '').trim() || '未知原因'
        throw new Error('删除没成功：' + why)
      }

      // 删成功 → 进回收站
      const entry = addToRecycle(name, xml)
      return {
        op, before: backup, after: '已删除（可在回收站一键恢复）', deleted: true,
        restoreHint: backup, recycle: entry,
      }
    }

    if (op === 'toggle') {
      const want = payload.enabled === true
      const script =
        `$ErrorActionPreference='Stop';` +
        (want
          ? `Enable-ScheduledTask -TaskName '${safe}' | Out-Null;`
          : `Disable-ScheduledTask -TaskName '${safe}' | Out-Null;`) +
        `$t=Get-ScheduledTask -TaskName '${safe}';Write-Output $t.State`
      const { out } = await ps(script)
      const now = String(out || '').trim()
      // 回读核对，不能只凭命令没报错就算成功（同 batchToggle 的说明）：
      // 运行中的任务 Disable 不报错但不生效，状态还是 Running。
      if (!want && now === 'Running') {
        throw new Error('这条任务正在运行，系统拒绝暂停。请等它跑完，或手动结束该进程后再停用')
      }
      if (want && now === 'Disabled') {
        throw new Error('命令执行了，但状态仍是已停用')
      }
      return { op, before: backup, after: now, enabled: want }
    }
    if (op === 'time') {
      const t = String(payload.time || '')
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(t)) throw new Error('时间格式不对，要 HH:mm')

      // 做法：导出 XML → 只改 StartBoundary 的时刻 → 原样注册回去。
      //
      // 为什么不用 New-ScheduledTaskTrigger 重建触发器（2026-10-19 实测踩坑）：
      //   月度/年度任务的触发类型在 PowerShell 里只报 `MSFT_TaskTrigger`，
      //   拿不到是月度还是年度，重建就会把「每年 1 月 1 日」降级成别的频率。
      //   直接改对象再 Set-ScheduledTask 同样被拒（0x80070057 参数不正确）。
      //   走 XML 只动时间那一处，频率、重复、身份、命令全部原样带回——
      //   这是唯一实测走得通、且不会顺手改坏别的东西的办法。
      const safe = String(name).replace(/'/g, "''")
      const { out: xml } = await ps(`Export-ScheduledTask -TaskName '${safe}'`, 20000)
      if (!xml || !/<StartBoundary>/.test(xml)) {
        throw new Error('这条任务没有固定时刻（登录/开机触发），改不了时间；请用开/停')
      }
      const newXml = xml.replace(
        /(<StartBoundary>[^<]*T)(\d{2}):(\d{2})(:\d{2})?(<\/StartBoundary>)/,
        `$1${t}$4$5`,
      )
      if (newXml === xml) throw new Error('没能定位到触发时刻，未做任何改动')

      const tmp = join(editLogDir, `_tmp_${Date.now()}.xml`)
      if (!existsSync(editLogDir)) mkdirSync(editLogDir, { recursive: true })
      writeFileSync(tmp, newXml, 'utf8')
      await ps(
        `$ErrorActionPreference='Stop';` +
        `Register-ScheduledTask -Xml (Get-Content -LiteralPath '${tmp.replace(/'/g, "''")}' -Raw -Encoding UTF8) ` +
        `-TaskName '${safe}' -Force | Out-Null;` +
        `$b=@((Get-ScheduledTask -TaskName '${safe}').Triggers)[0].StartBoundary;` +
        `Write-Output $b`,
        25000,
      )
      try { unlinkSync(tmp) } catch { /* 临时文件没删掉不影响什么 */ }
      return { op, before: backup, after: t, time: t }
    }

    throw new Error('不认识的操作：' + op)
  }

  /**
   * 把值安全地送进 PowerShell。
   *
   * 为什么不直接拼进 `-Command`（2026-10-19 实测踩坑）：
   *   Node 传给 powershell.exe -Command 的那段脚本文本，会在进入前按系统 ANSI
   *   编码转换一次，中文全变问号。Base64 传值也救不了——问题出在**脚本文本本身**，
   *   不是值。（实测：命令里的中文对了，工作目录的中文仍是问号。）
   *   正解：把整段脚本写成 UTF-8 文件，让 PowerShell 读文件执行，
   *   文本不过命令行这一层，编码原样保留。
   */
  function b64(s) {
    return Buffer.from(String(s), 'utf8').toString('base64')
  }

  /** 写一个临时 .ps1（UTF-8 无 BOM）并执行它；执行完清掉。 */
  async function psFile(scriptText, timeout = 30000) {
    const file = join(tmpdir(), 'dsh-sentinel-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.ps1')
    // ⚠️ 必须带 UTF-8 BOM（2026-10-19 实测）：
    //   PowerShell 5.1 读 .ps1 靠 BOM 判断编码，没 BOM 就按系统 ANSI(GBK) 读，
    //   UTF-8 的中文全变乱码（实测 <WORKSPACE_ROOT>\鎬诲姟\鍝ㄥ叺绯荤粺）。
    //   加了 BOM 才认 UTF-8，中文路径原样保留。
    writeFileSync(file, '\uFEFF' + scriptText, 'utf8')
    try {
      return await ps(
        `$ErrorActionPreference='Stop'; & '${file.replace(/'/g, "''")}'`,
        timeout,
      )
    } finally {
      try { unlinkSync(file) } catch { /* 临时文件没删掉不影响什么 */ }
    }
  }

  /**
   * 新建一条自定义任务。
   *
   * 交易日模式的做法（2026-10-19 定）：Windows 调度器本身不认识「交易日」，
   * 所以登记时一律按「每天到点」登记，真正的「今天是不是交易日」判断放在
   * 哨兵系统的执行闸脚本里 —— 非交易日它秒退，不跑你的活。
   * 这样「交易日」只是多一层判断，不会把调度本身搞复杂，随时能改。
   */
  async function createTask(payload) {
    const nm = String(payload.name || '').trim()
    // 任务名允许中文（boss 2026-10-19 定：后面全部保持中文）。
    // 只挡掉真正会出事的字符：
    //   \ / : * ? " < > |  是 Windows 文件名非法字符（任务名会落成同名文件）
    //   控制字符一律不要
    // 长度按 2-60 个字算，中文一个字算一个。
    if (!nm || nm.length < 2 || nm.length > 60) {
      throw new Error('任务名要 2-60 个字')
    }
    if (/[\\/:*?"<>|\x00-\x1f]/.test(nm)) {
      throw new Error('任务名不能含这些字符：\\ / : * ? " < > |')
    }
    if (/^[.\s]|[.\s]$/.test(nm)) {
      throw new Error('任务名不能用点或空格开头/结尾')
    }
    const mode = String(payload.mode || 'daily')
    const known = MODES.find((x) => x.id === mode)
    if (!known || !known.ready) throw new Error('这个时间模式现在还不可用：' + mode)
    // ⚠️ 2026-10-22：「按月选日」一样都没选 = 永远不会跑 → 建之前就拦住。
    //   （跟哨兵会话任务那条 normalizeSchedule 的判据一致：一样都不选 → 报错）
    if (mode === 'monthly') {
      const rawM = Array.isArray(payload.months) ? payload.months : []
      const rawD = Array.isArray(payload.monthDays) ? payload.monthDays : []
      const ms = rawM.map(Number).filter((x) => x >= 1 && x <= 12)
      const ds = rawD.map(Number).filter((x) => x >= 1 && x <= 31)
      // ⚠️ 2026-10-28 boss定：两样都没选 = 每天都跑，不再拦。
      //   （原注释「一样都不选 → 报错」已作废，跟 sentinel_daymodes.check_monthly 对齐。）
      //   ⚠️ 但**传了却全无效**照样报错（原来靠「两空必被拒」顺带拦非法值，一放开就丢了）。
      if (rawM.length && !ms.length) throw new Error('月份只能填 1-12（你填了 ' + rawM.join('、') + '）')
      if (rawD.length && !ds.length) throw new Error('几号只能填 1-31（你填了 ' + rawD.join('、') + '）')
      if (ms.length) payload.months = ms
      if (ds.length) payload.monthDays = ds
      // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
      const yrRaw = String(payload.year == null ? '' : payload.year).trim()
      if (yrRaw !== '') {
        if (!/^\d{4}$/.test(yrRaw)) throw new Error('年份要填 4 位（如 2026），不填就是每年都跑')
        const y = Number(yrRaw)
        if (!(y >= 1900 && y <= 2999)) throw new Error('年份要在 1900-2999 之间')
        payload.year = y
      } else {
        payload.year = ''
      }
    }

    // ★ 新增：优先用调用方传来的 cwd，回退配置默认值
    const cwd = String(payload.cwd || ownTaskCwd).trim()

    const cmd = String(payload.command || '').trim()
    if (!cmd) throw new Error('要写清楚跑什么命令')
    const wd = cwd  // ★ 用捕获到的 cwd 作为工作目录
    const time = String(payload.time || '09:00')
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) throw new Error('时间格式不对，要 HH:mm')

    // 时间段 / 间隔  两种加时方式（boss 2026-10-19 要）
    //   range:    每天 timeFrom 到 timeTo 之间反复跑（用 Repetition 实现）
    //   interval: 从 time 起每 N 分钟跑一次
    const timeTo = String(payload.timeTo || '').trim()
    const wantRange = payload.range === true
    let intervalMinutes = 0
    if (payload.intervalMinutes !== undefined && payload.intervalMinutes !== null && payload.intervalMinutes !== '') {
      intervalMinutes = Number(payload.intervalMinutes)
      if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1) {
        throw new Error('间隔要大于等于 1 分钟')
      }
    }
    const wantInterval = intervalMinutes >= 1

    if (wantRange && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(timeTo)) {
      throw new Error('时间段的结束时刻格式不对，要 HH:mm')
    }
    if (wantRange && time >= timeTo) throw new Error('时间段的开始要早于结束')

    const safe = nm.replace(/'/g, "''")
    const probe = await ps(
      `$ErrorActionPreference='SilentlyContinue';` +
      `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'EXISTS'}else{'NEW'}`,
      15000,
    )
    if ((probe.out || '').indexOf('EXISTS') >= 0) throw new Error('已经有同名任务了：' + nm)

    // 节假日模式：必须已经拿到真实清单才让建，否则拦住。
    // 清单本身是「一年算一次、存本地」的，所以这里只是确认它在那儿，不重算。
    let holidayFile = ''
    if (mode === 'holiday') {
      const h = await holidayList(new Date().getFullYear(), true)
      if (!h || !h.ok) {
        throw new Error('法定节假日清单没拉到（' + ((h && h.reason) || '联网失败') + '），暂时不能建这个模式')
      }
      holidayFile = join(dir, '法定节假日.json')
    }

    // 需要闸门的模式：交易日 / 法定节假日 / 按月选日 —— Windows 不认识这仨，
    // 都通过闸脚本先判断再执行，非运行日秒退。
    // ⚠️ 2026-10-22 加 monthly：原来 needGate 只认 trade/holiday，
    //   若把 monthly 放进 MODES 却不加闸门 → **Windows 任务会每天裸跑**，
    //   等于「界面上写着每月 1 号、实际天天跑」——假功能，比没有更坏。
    const needGate = mode === 'trade' || mode === 'holiday' || mode === 'monthly'
    // ⚠️ 2026-10-22：「按月选日」要把**判据参数**一起传给闸门
    //   （哪几个月、每月几号）—— 不传的话闸门只知道「今天几号」，
    //   「每季 1 号」会被当成「每月 1 号」，1/4/7/10 月之外也照跑。
    const modeArgs = mode === 'monthly'
      ? ' months=' + (Array.isArray(payload.months) && payload.months.length
          ? payload.months.map(Number).sort((a, b) => a - b).join(',') : '')
        + ' monthDays=' + (Array.isArray(payload.monthDays) && payload.monthDays.length
          ? payload.monthDays.map(Number).sort((a, b) => a - b).join(',') : '')
        // ⚠️ 2026-11-06 加：年份也必须传给闸门 —— 不传的话闸门只知道「今天几号」，
        //   「只跑 2026 年」会被当成「每年都跑」⇒ 明年照跑（假功能比没有更坏）。
        + (payload.year ? ' year=' + payload.year : '')
      : ''
    const cmdToRun = needGate
      ? `"${PYTHON_GATE}" "${GATE_SCRIPT}" "${nm}" "${mode}" "${cmd}"${modeArgs}`
      : cmd

    // 脚本整段写成 UTF-8 文件执行，中文路径原样保留（见 psFile 的说明）。
    // 字符串用 PowerShell 的单引号字面量：里面只把单引号换成两个，
    // 不能用 JSON.stringify —— 它的 \" 转义在 PowerShell 里不是合法写法
    //（实测报 ParserError: UnexpectedToken）。
    const psStr = (s) => "'" + String(s).replace(/'/g, "''") + "'"
    const script = `$ErrorActionPreference='Stop'
$cmdText = ${psStr(cmdToRun)}
$wdText  = ${psStr(wd)}
# 触发器：每天到点；要重复的话加 Repetition
$newTrig = New-ScheduledTaskTrigger -Daily -At ${psStr(time)}
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 4)
# ⚠️ 重复时长不能写「无限」（2026-10-19 实测踩坑）：
#    [TimeSpan]::MaxValue 会被序列化成 P99999999DT23H59M59S，超出 XML 允许范围，
#    Register-ScheduledTask 直接报「value which is incorrectly formatted or out of range」。
#    所以给一个够用的有限时长；时段/间隔模式按「实际窗口 + 1 天余量」算。
${wantRange ? `$spanMinutes = [int](([datetime]'${timeTo}' - [datetime]'${time}').TotalMinutes)
$dur = New-TimeSpan -Minutes ($spanMinutes + 5)
$rep = (New-ScheduledTaskTrigger -Once -At ${psStr(time)} -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration $dur).Repetition
$newTrig.Repetition = $rep` : ''}
${wantInterval ? `$rep2 = New-ScheduledTaskTrigger -Once -At ${psStr(time)} -RepetitionInterval (New-TimeSpan -Minutes ${intervalMinutes}) -RepetitionDuration (New-TimeSpan -Days 1)
$newTrig.Repetition = $rep2.Repetition` : ''}
$exe='C:\\Windows\\System32\\cmd.exe'
$arg='/c "' + $cmdText + '"'
# 工作目录不走 -WorkingDirectory 参数：那个参数在绑定时按系统 ANSI 编码再转一次，
# 中文变问号（实测 <WORKSPACE_ROOT>\??\????）。改成先在脚本里算出路径字符串，
# 再用 -WorkingDirectory 传这个**变量**——变量本身已是正确的 Unicode，
# 参数绑定这一步就不再重新编码。命令之所以没事，是因为它走的是字符串拼接。
$wdArg = $wdText
$action=New-ScheduledTaskAction -Execute $exe -Argument $arg -WorkingDirectory $wdArg
$principal=New-ScheduledTaskPrincipal -UserId ${psStr(String(config.runAs || 'Administrator'))} -LogonType S4U -RunLevel Limited
$task=New-ScheduledTask -Action $action -Trigger $newTrig -Settings $settings -Principal $principal
Register-ScheduledTask -TaskName ${psStr(nm)} -InputObject $task -Force | Out-Null
Write-Output 'CREATED'
`

    await psFile(script, 30000)
    // 建完立刻导一份存底，将来重建有据可依
    let saved = ''
    try { saved = await backupTask(nm) } catch { saved = '' }
    // 模型配置单独存（只有主模型；备选是全局统一的，不一条条存）
    const model = await resolveModelRef(payload.model)
    writeTaskConfig(nm, {
      id: nm,
      cwd: cwd,   // ★ 新增字段存进去
      model: model
        ? { id: model.id, provider: model.provider, providerName: model.providerName,
            model: model.model, name: model.name, label: model.label }
        : '',
      updatedAt: new Date().toISOString(),
    })
    return {
      created: nm, mode, time, command: cmdToRun, backup: saved,
      model: model ? model.label : '',
      fallbacks: globalFallbacks().map((x) => (x ? x.label : '')),
    }
  }

  /**
   * 批量开 / 停。
   *
   * 为什么单独做一个函数、而不是前端循环调单条：
   *   一次起一个 PowerShell 约 2-3 秒，33 条就是一分半，人等到以为卡死。
   *   这里用**一次** PowerShell 处理完所有任务，几秒内出结果。
   *
   * 逐条回报成败：不能因为一条失败就说「全部成功」，
   * 也不能因为一条失败就中止其余——每条都试，最后把失败的列出来。
   */
  async function batchToggle(ids, enabled) {
    const list = (Array.isArray(ids) ? ids : []).filter((x) => String(x || '').trim())
    if (!list.length) throw new Error('没有选中任何任务')
    const want = enabled === true

    // 任务名走 Base64 传入，避开中文和引号在命令行上的转义问题
    const b64 = Buffer.from(JSON.stringify(list), 'utf8').toString('base64')
    const script = String.raw`$ErrorActionPreference='Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('__B64__'))
$names = $json | ConvertFrom-Json
$ok = @(); $bad = @()
foreach($n in $names){
  try {
    if('__WANT__' -eq '1'){ Enable-ScheduledTask -TaskName $n -ErrorAction Stop | Out-Null }
    else { Disable-ScheduledTask -TaskName $n -ErrorAction Stop | Out-Null }
    # ⚠️ 不能只凭「命令没报错」就算成功（2026-10-19 实测）：
    #   任务正在运行时，Disable 不报错、但也不生效，状态仍是 Running。
    #   只看异常的话，界面会报「已暂停 1 条」，实际压根没停——假成功。
    #   所以改完必须回读状态，对不上就算失败。
    #
    # ⚠️ 回读要等一小下再读（2026-10-19 实测）：启用/停用后状态不是瞬间就位的，
    #   紧接着读可能拿到旧值，导致「明明成功了却报失败」。等 200ms 再读，读不到就再等一次。
    Start-Sleep -Milliseconds 200
    $now = [string](Get-ScheduledTask -TaskName $n -ErrorAction Stop).State
    if('__WANT__' -eq '1'){
      if($now -ne 'Disabled'){ $ok += $n }
      else {
        Start-Sleep -Milliseconds 400
        $now2 = [string](Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue).State
        if($now2 -ne 'Disabled'){ $ok += $n }
        else { $bad += [pscustomobject]@{ name=$n; why='命令执行了但状态仍是已停用' } }
      }
    } else {
      if($now -eq 'Running'){
        $bad += [pscustomobject]@{ name=$n; why='正在运行中，系统拒绝暂停。请先等它跑完，或手动结束该进程' }
      } elseif($now -eq 'Disabled'){ $ok += $n }
      else {
        Start-Sleep -Milliseconds 400
        $now2 = [string](Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue).State
        if($now2 -eq 'Disabled'){ $ok += $n }
        else { $bad += [pscustomobject]@{ name=$n; why=('状态未变为已停用，当前 ' + $now2) } }
      }
    }
  } catch {
    $bad += [pscustomobject]@{ name=$n; why=[string]$_.Exception.Message }
  }
}
$res = [pscustomobject]@{ ok=$ok; bad=$bad }
Write-Output ($res | ConvertTo-Json -Depth 4 -Compress)
`
      // ⚠️ 必须 replaceAll：String.replace 只换第一处，而 __WANT__ 在脚本里出现两次
      //   （执行那行 + 回读判断那行）。只换第一处的结果是：启用操作走进了「停用」分支，
      //   把成功报成失败（2026-10-19 实测：批量启动报「成功 0 失败 2」，状态其实已恢复）。
      .replaceAll('__B64__', b64)
      .replaceAll('__WANT__', want ? '1' : '0')

    const { out } = await ps(script, 60000)
    if (!out) throw new Error('批量操作失败：系统没返回内容')
    let res
    try {
      res = JSON.parse(out)
    } catch {
      throw new Error('批量操作失败：返回内容不是合法 JSON')
    }
    const okList = Array.isArray(res.ok) ? res.ok : (res.ok ? [res.ok] : [])
    const badList = Array.isArray(res.bad) ? res.bad : (res.bad ? [res.bad] : [])
    return {
      op: 'batchToggle', enabled: want,
      // ⚠️ 原来这里叫 ok（放的是「成功的名字列表」），而接口外层又写了 ok:true，
      //    展开时被列表覆盖 → 前端拿到的 body.ok 是数组不是布尔。
      //    碰巧能用（数组恒为真），但语义是乱的。改成 okList，别再撞名。
      okList: okList, bad: badList,
      total: list.length, okCount: okList.length, badCount: badList.length,
    }
  }

  /**
   * 回收站（2026-10-19 boss定）：
   *   删除的任务进回收站，保留 30 天，到期自动清掉；期间可一键恢复。
   *
   * 为什么用「一个目录 + 一个清单」而不是数据库：
   *   原件本身就是 XML 文件，直接放目录里最直观——出事了不靠插件也能手工恢复。
   *   清单只记「谁、什么时候删的、原件叫什么」，丢了也能从目录反推。
   */
  const RECYCLE_DIR = join(dir, '回收站')
  const RECYCLE_FILE = join(dir, '回收站', '清单.json')
  const KEEP_DAYS = 30

  function readRecycle() {
    const d = readJson(RECYCLE_FILE)
    if (!d || !Array.isArray(d.items)) return { items: [] }
    return d
  }

  function writeRecycle(data) {
    if (!existsSync(RECYCLE_DIR)) mkdirSync(RECYCLE_DIR, { recursive: true })
    writeFileSync(RECYCLE_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8')
  }

  /**
   * 清掉超过 30 天的条目。
   * 每次读写回收站时顺手清一次——不用额外的定时任务，也不怕它没跑。
   */
  function purgeExpired(data) {
    const now = Date.now()
    const keep = []
    const removed = []
    for (const it of data.items) {
      const t = Date.parse(it.deletedAt || '')
      if (!Number.isFinite(t) || now - t > KEEP_DAYS * 24 * 3600 * 1000) {
        removed.push(it)
        // 原件也一并删掉
        try {
          const f = join(RECYCLE_DIR, it.file || '')
          if (it.file && existsSync(f)) unlinkSync(f)
        } catch { /* 删不掉原件不影响清单清理 */ }
      } else {
        keep.push(it)
      }
    }
    data.items = keep
    return removed
  }

  /** 把一个任务的原件放进回收站并登记。 */
  /**
   * 登记一条回收站记录。
   * xml 传内容就用内容写文件；file 传文件名说明 PowerShell 那边已经写好了。
   */
  function addToRecycle(name, xml, file) {
    if (!existsSync(RECYCLE_DIR)) mkdirSync(RECYCLE_DIR, { recursive: true })
    let f = file
    if (!f) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const safeName = String(name).replace(/[\\/:*?"<>|]/g, '_')
      f = `${stamp}_${safeName}.xml`
      writeFileSync(join(RECYCLE_DIR, f), xml, 'utf8')
    }

    const data = readRecycle()
    purgeExpired(data)
    data.items.unshift({
      id: name,
      file: f,
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + KEEP_DAYS * 24 * 3600 * 1000).toISOString(),
    })
    writeRecycle(data)
    return data.items[0]
  }

  /** 从回收站恢复一条任务。 */
  async function restoreFromRecycle(name) {
    const data = readRecycle()
    purgeExpired(data)
    const it = data.items.find((x) => x.id === name)
    if (!it) throw new Error('任务回收站里没有这条任务（可能已超过 ' + KEEP_DAYS + ' 天被清理）')
    const f = join(RECYCLE_DIR, it.file || '')
    if (!it.file || !existsSync(f)) throw new Error('任务回收站里的原件找不到了：' + (it.file || ''))

    const safe = String(name).replace(/'/g, "''")
    const exist = await ps(
      `$ErrorActionPreference='SilentlyContinue';` +
      `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'YES'}else{'NO'}`,
      15000,
    )
    if ((exist.out || '').indexOf('YES') >= 0) {
      throw new Error('系统里已经有同名任务了：' + name + '。请先改名或删掉现有的再恢复')
    }

    const { out } = await ps(
      `$ErrorActionPreference='Stop';` +
      `Register-ScheduledTask -Xml (Get-Content -LiteralPath '${f.replace(/'/g, "''")}' -Raw -Encoding UTF8) ` +
      `-TaskName '${safe}' -Force | Out-Null;` +
      `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'OK'}else{'NO'}`,
      25000,
    )
    if ((out || '').indexOf('OK') < 0) throw new Error('恢复失败：注册回去没成功')

    // 恢复成功 → 从回收站移除记录（原件留一份进编辑留痕，方便再删再恢复）
    data.items = data.items.filter((x) => x.id !== name)
    writeRecycle(data)
    try { await backupTask(name) } catch { /* 存底失败不影响恢复本身 */ }
    return { restored: name }
  }

  /** 回收站清单（顺带清过期）。 */
  function listRecycle() {
    const data = readRecycle()
    const removed = purgeExpired(data)
    if (removed.length) writeRecycle(data)
    return data.items
  }

  /**
   * 这条回收站记录属于**哪个工作区**（界面上「工作区」列用）。
   *
   * ⚠️ 2026-10-24 00:5x 加：boss要每个 tab 的任务列后面都有工作区列。
   *   任务已经删了、清单里只剩名字和原件 —— 工作区只能**从原件 XML 里读**：
   *     `<WorkingDirectory>`（计划任务自己记的工作目录）→ 收成 <WORKSPACE_ROOT> 一级目录
   *     没有工作目录 → 从 `<Command>` / `<Arguments>` 里找 `<WORKSPACE_ROOT>\...` 的路径。
   *   ⚠️ 读不到就返回 ''（界面显示「—」），**不猜**。
   *     早期删的、原件已经清掉的那些本来就查不出工作区，猜一个反而误导。
   */
  function recycleWorkspace(it) {
    if (it && it.workspace) return String(it.workspace)
    if (!it || !it.file) return ''
    const f = join(RECYCLE_DIR, String(it.file))
    if (!existsSync(f)) return ''
    let text = ''
    try {
      const buf = readFileSync(f)
      // Export-ScheduledTask 存下来的是 UTF-16（带 BOM）；也有 PowerShell 写成 UTF-8 的
      if (buf.length > 1 && buf[0] === 0xff && buf[1] === 0xfe) {
        text = buf.toString('utf16le')
      } else if (buf.length > 1 && buf[0] === 0xfe && buf[1] === 0xff) {
        const b = Buffer.from(buf)
        b.swap16()
        text = b.toString('utf16le')
      } else {
        text = buf.toString('utf8').replace(/^\uFEFF/, '')
      }
    } catch {
      return ''
    }
    const pick = (tag) => {
      const m = text.match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>'))
      return m ? String(m[1]).trim() : ''
    }
    const wd = pick('WorkingDirectory')
    let name = workspaceNameOf(wd)
    if (name) return name
    // 没写工作目录 → 从命令行里找 <WORKSPACE_ROOT>\... 的路径（只认一级目录）
    const cmd = (pick('Command') + ' ' + pick('Arguments')).replace(/&quot;/g, '"')
    const m = cmd.match(/[A-Za-z]:\\deepseek\\[^\s"']+/i)
    if (m) name = workspaceNameOf(m[0])
    return name
  }

  /**
   * **永久删除**任务回收站里的一条（boss 2026-10-24 要的）。
   *
   * boss原话：「里面加一个『删除』功能。目前只有『一键恢复』，没有『删除』」
   *
   * ⚠️ 这一步**不可逆**（跟「删除任务」不是一回事）：
   *   删除任务 = 先进回收站、30 天内随时能一键恢复；
   *   **这个删除 = 把回收站里留下的原件也删掉 ⇒ 以后再也没法恢复。**
   *
   * 所以只做三件事，多一件都不做：
   *   ① 删**清单里登记的那一条** + 它对应的**那一个原件**，别的文件一个不碰
   *   ② 删之前先写一行留痕（`logs\任务回收站_永久删除.log`）：谁、什么时候、删了什么
   *   ③ 删完回读清单，确认真的没了；还在就报错（不假装成功）
   */
  async function purgeFromRecycle(name) {
    const target = String(name || '').trim()
    if (!target) throw new Error('没有指定要删哪一条')
    const data = readRecycle()
    purgeExpired(data)
    const it = data.items.find((x) => x.id === target)
    if (!it) throw new Error('任务回收站里没有这条（可能已被清掉）')

    let removedFile = ''
    if (it.file) {
      try {
        const f = join(RECYCLE_DIR, String(it.file))
        if (existsSync(f)) {
          // 保险：只删回收站目录里的文件（不跟路径拼到外面去）
          if (dirname(f) === RECYCLE_DIR || f.startsWith(RECYCLE_DIR)) {
            unlinkSync(f)
            removedFile = String(it.file)
          }
        }
      } catch (e) {
        throw new Error('原件删不掉：' + String(e?.message ?? e))
      }
    }

    data.items = data.items.filter((x) => x.id !== target)
    writeRecycle(data)

    // 留痕（写不进也不挡删除本身，但要在返回里说清楚）
    let logged = true
    try {
      const logDir = join(dir, 'logs')
      if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true })
      appendFileSync(
        join(logDir, '任务回收站_永久删除.log'),
        '[' + new Date().toISOString() + '] 永久删除 「' + target + '」'
        + '（原件 ' + (removedFile || '无') + '，删除时间 '
        + String(it.deletedAt || '') + '）\n',
        'utf8',
      )
    } catch {
      logged = false
    }

    const back = readRecycle().items.some((x) => x.id === target)
    if (back) throw new Error('删除后清单里还在，没删干净（请刷新再看一眼）')
    return { purged: target, file: removedFile, logged }
  }

  /**
   * 批量删除。
   *
   * 安全设计（boss 2026-10-19 定，删了不怕，靠回收站兜底）：
   *   ① 每条删之前**必须先拿到 XML 原件**，拿不到就跳过这条，绝不做无凭据删除
   *   ② 原件先进回收站（保留 30 天），再从系统删
   *   ③ 逐条回报成败，失败的不影响其余
   *
   * 一次 PowerShell 处理完，不逐条起进程——32 条要等一分半，人以为卡死。
   */
  async function batchDelete(ids) {
    const list = (Array.isArray(ids) ? ids : []).filter((x) => String(x || '').trim())
    if (!list.length) throw new Error('没有选中任何任务')

    // 一次 PowerShell 干完三件事：取原件 → 进回收站 → 删任务。
    //
    // 为什么不分开做（2026-10-19 实测踩坑）：
    //   原来是「每条起一个进程导 XML」，3 条就花了 12.7 秒，32 条得一分多钟，
    //   人等到以为卡死。合并后一次进程全干完。
    //
    // 安全顺序仍不放松：**必须先把 XML 写出来，才允许删**。
    // XML 拿不到的条目直接跳过，绝不做无凭据删除。
    const b64 = Buffer.from(JSON.stringify(list), 'utf8').toString('base64')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const script = String.raw`$ErrorActionPreference='Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$names = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('__B64__')) | ConvertFrom-Json
$recycle = '__RECYCLE__'
if(-not (Test-Path -LiteralPath $recycle)){ New-Item -ItemType Directory -Path $recycle -Force | Out-Null }
$results = @()
foreach($n in $names){
  $safe = ($n -replace '[\\/:*?"<>|]','_')
  $xml = $null
  $file = $null
  try {
    $xml = Export-ScheduledTask -TaskName $n -ErrorAction Stop
  } catch {
    $xml = $null
  }
  if([string]::IsNullOrWhiteSpace($xml)){
    $results += [pscustomobject]@{ name=$n; ok=$false; why='拿不到原件，为安全起见没有删除' }
    continue
  }
  # 1) 先进回收站 —— 这一步成功才允许往下删
  try {
    $file = '__STAMP__' + '_' + $safe + '.xml'
    $xml | Out-File -FilePath (Join-Path $recycle $file) -Encoding utf8 -Force
  } catch {
    $results += [pscustomobject]@{ name=$n; ok=$false; why='任务回收站写入失败，没有删除' }
    continue
  }
  # 2) 再删任务，并回读确认真的没了
  try {
    Unregister-ScheduledTask -TaskName $n -Confirm:$false -ErrorAction Stop | Out-Null
    Start-Sleep -Milliseconds 120
    if(Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue){
      throw ('删除后状态仍是 ' + (Get-ScheduledTask -TaskName $n).State)
    }
    $results += [pscustomobject]@{ name=$n; ok=$true; file=$file }
  } catch {
    # 删失败：把刚写进回收站的那份撤掉，别留没人用的垃圾
    try {
      $f = Join-Path $recycle $file
      if($file -and (Test-Path -LiteralPath $f)){ Remove-Item -LiteralPath $f -Force }
    } catch {}
    $results += [pscustomobject]@{ name=$n; ok=$false; why=$_.Exception.Message }
  }
}
# 空数组 ConvertTo-Json 什么都不输出，这里显式给 []，跟清单接口同一个坑
if($results.Count -eq 0){ Write-Output '[]' } else { Write-Output ($results | ConvertTo-Json -Depth 4 -Compress) }
`
      .replace('__B64__', b64)
      .replace('__RECYCLE__', RECYCLE_DIR.replace(/'/g, "''").replace(/\\/g, '\\\\'))
      .replace('__STAMP__', stamp)

    const { out } = await ps(script, 120000)
    if (!out) throw new Error('批量删除失败：系统没返回内容')
    let rows
    try {
      rows = JSON.parse(out)
    } catch {
      throw new Error('批量删除失败：返回内容不是合法 JSON')
    }
    const arr = Array.isArray(rows) ? rows : (rows ? [rows] : [])
    const ok = []
    const bad = []
    const recycled = []
    for (const r of arr) {
      if (r && r.ok) ok.push(r.name)
      else if (r) bad.push({ name: r.name, why: r.why || '未知原因' })
    }
    // 删成功的这些，PS 里已经把 XML 写进回收站目录了，这里补登记清单
    for (const r of arr) {
      if (r && r.ok && r.file) {
        recycled.push(addToRecycle(r.name, '', r.file))
      }
    }
    return {
      op: 'batchDelete', total: list.length,
      okCount: ok.length, badCount: bad.length,
      ok, bad,
      note: '删除的任务已进任务回收站，保留 ' + KEEP_DAYS + ' 天，期间可一键恢复',
    }
  }

  /**
   * 工作区列表（boss 2026-10-19 要「根据现在的工作区提供下拉菜单」）。
   *
   * 读 DSH 自己的工作区注册表，不用另存一份——它就是真源。
   * 读不到就给当前目录一个兜底项，别让下拉框空着。*/
  function listWorkspaces() {
    const p = String(config.workspaceFile || '').trim()
      || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'storages', 'workspace.json')
    const d = readJson(p)
    const out = []
    if (d && d.tables && d.tables.workspaces) {
      for (const [id, w] of Object.entries(d.tables.workspaces)) {
        if (!w || !w.path) continue
        out.push({ path: String(w.path), title: String(w.title || w.path) })
      }
    }
    // 按标题排一下，default 那句没信息量的放最后
    out.sort((a, b) => {
      if (a.title === 'default-workspace') return 1
      if (b.title === 'default-workspace') return -1
      return a.title.localeCompare(b.title, 'zh')
    })
    if (!out.length) out.push({ path: dir, title: '哨兵系统' })
    return out
  }

  /**
   * 法定节假日清单 —— 一年算一次，算完存本地（boss 2026-10-20 定的）。
   *
   * 规矩：**不要每次点开都重算**。
   *   先看本地有没有这一年的；有就直接用（零网络）；
   *   没有才联网算一次，算完立刻存下来。
   *   过了 1 月 1 号，年份对不上，自动算新年份。
   *
   * 这份清单的**唯一事实源在 Python 那边**（sentinel_holidays.py）：
   * 界面上看的是它，闸门脚本判的也是它，规则只写一遍。
   * 这里只是把它的结果转给前端。
   */
  async function holidayList(year, force) {
    const y = Number(year) || new Date().getFullYear()
    const args = [join(dir, 'sentinel_holidays.py'), String(y)]
    if (force) args.push('--refresh')
    const { stdout } = await execFileAsync(
      PYTHON_GATE,
      args,
      { timeout: 40000, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' },
    )
    const text = String(stdout || '').trim()
    if (!text) throw new Error('放假清单工具没输出内容')
    return JSON.parse(text)
  }

  /**
   * 放假清单的数据状态（界面提示用）。
   *
   * ⚠️ boss 2026-10-21 22:45 定的：
   *   「如果以阳历计算，过了 12 月 30 号，到了明年 1 月 1 号元旦时，
   *     要求再次点击以重新联网更新数据。」
   *   ⇒ 判据：**本年的清单还在，但已经快到年底了**（12/30 之后）→ 提示更新。
   *
   * ⚠️ 只有「法定节假日」需要这套提醒：
   *   农历是**纯本地计算**（23:05 实测断网也能算），没有"数据过期"这回事。
   */
  function holidayDataState() {
    const out = {
      ok: true,
      year: new Date().getFullYear(),
      hasData: false,
      restCount: 0,
      workCount: 0,
      fetchedAt: '',
      cached: false,
      /** 要不要提示boss去更新 */
      needRefresh: false,
      /** 提示文案（界面上直接显示） */
      hint: '',
      /** 农历库装没装（装不上农历模式不可用） */
      lunarAvailable: false,
    }
    try {
      const raw = readJson(join(dir, '法定节假日.json')) || {}
      const years = raw.years && typeof raw.years === 'object' ? raw.years : {}
      const hit = years[String(out.year)] || (Number(raw.year) === out.year ? raw : null)
      if (hit) {
        out.hasData = true
        out.restCount = Array.isArray(hit.rest_days) ? hit.rest_days.length : 0
        out.workCount = Array.isArray(hit.work_days) ? hit.work_days.length : 0
        out.fetchedAt = String(hit.fetchedAt || raw.updatedAt || '')
      }
    } catch { /* 读不到就当没有 */ }

    // 农历库在不在（探一下，不真的算）
    // ⚠️ 2026-10-21 23:20 改探针方式：
    //    原来用 `python -c "import lunarcalendar; print('OK')"`，
    //    实测在插件里**探不出来**（永远 false）——execFileSync 在这个环境里
    //    拿不到输出（跟「PowerShell 的 stdout 回显不稳」同款坑）。
    //    改成问**自己的模块**：sentinel_daymodes.py import 时就会试装 lunarcalendar，
    //    它知道到底行不行（--check 那个入口本来就返回 lunarAvailable）。
    try {
      const probeOut = execFileSync(
        PYTHON_GATE,
        [join(dir, 'sentinel_daymodes.py'), 'check', 'daily'],
        { timeout: 20000, windowsHide: true, encoding: 'utf8' },
      )
      const parsed = JSON.parse(String(probeOut || '').trim() || '{}')
      out.lunarAvailable = parsed.lunarAvailable === true
    } catch { out.lunarAvailable = false }

    // 过期提醒：12/30 之后提醒更新（boss 22:45 定的那个时点）
    const now = new Date()
    const md = (now.getMonth() + 1) * 100 + now.getDate()
    if (md >= 1230) {
      out.needRefresh = true
      out.hint = (out.hasData
        ? '本年的放假安排已经在本地了，但快到年底了。'
        : '本年的放假安排还没拉下来。')
        + '点「重新拉取」会联网更新一次（官方每年放一次安排，不联网拿不到明年的）。'
    } else if (!out.hasData) {
      out.hint = '本年的放假安排还没拉下来。点「重新拉取」会联网更新一次。'
    } else {
      out.hint = '放假安排已经拉好了（' + out.restCount + ' 天休息、'
        + out.workCount + ' 天补班）。明年官方放出来之后点「重新拉取」更新。'
    }
    return out
  }

  /**
   * 每条任务的附加配置（模型、备选模型等）。
   *
   * 为什么单独存文件、不塞进 Windows 计划任务：
   *   计划任务只认「什么时候跑、跑什么」，塞不进我们的模型偏好；
   *   硬塞进命令参数里会让命令行变得又长又脆。
   *   单独一个 JSON，任务名对应一个文件，改模型不用碰系统任务本体。
   */
  function taskConfigDir() {
    return join(dir, '任务配置')
  }

  function taskConfigPath(name) {
    return join(taskConfigDir(), String(name).replace(/[\\/:*?"<>|]/g, '_') + '.json')
  }

  function readTaskConfig(name) {
    return readJson(taskConfigPath(name)) || {}
  }

  function writeTaskConfig(name, cfg) {
    const d = taskConfigDir()
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
    writeFileSync(taskConfigPath(name), JSON.stringify({
      ...cfg,
      cwd: cfg.cwd || ownTaskCwd   // ★ 兜底
    }, null, 2) + '\n', 'utf8')
    // ⚠️ 2026-10-24 11:5x 补：写**留痕**（原来只模型链写，任务配置不写）。
    //   闸门 `scripts\check_boss_config_untouched_20261023.py` 盯着这三个文件
    //   （模型链 / 任务清单 / 每条任务的主模型配置），判据是「有没有对应的界面留痕」。
    //   ⇒ 不写留痕 ⇒ boss在界面上改单条任务的主模型，闸门也会判成「AI 擅自动的」
    //      ⇒ **假警报**（10-23 20:57 修过一次同类病：拿错了留痕目录）。
    //   ⇒ 修法：跟模型链同一个留痕目录、同一个 source 口径（ui＝boss在界面上改）。
    try { writeConfigTrace('任务配置\\' + name + '.json', { model: cfg && cfg.model ? cfg.model.id : '' }) } catch { /* 留痕失败不挡主流程 */ }
  }

  /** 列出所有任务配置（清单接口用）。 */
  function listTaskConfigs() {
    const out = {}
    try {
      const d = taskConfigDir()
      if (!existsSync(d)) return out
      for (const fn of readdirSync(d)) {
        if (!fn.endsWith('.json')) continue
        const c = readJson(join(d, fn))
        if (c && c.id) out[c.id] = c
      }
    } catch { /* 读不到就当没有 */ }
    return out
  }

  /**
   * 首次使用确认（boss 2026-10-20 定）。
   *
   * 要说什么：**以后自动化任务默认用哨兵系统，Harness 自带的自动化任务不再用了。**
   * 为什么要拦：这是**改变使用习惯**的事。不提醒的话，人会继续去 Harness 自带的
   *   自动化页建任务，建完发现哨兵这边看不见、也不归哨兵管，两头乱。
   *
   * 「第一次」按**每个用户**算（boss定）——所以按 Windows 登录用户名记。
   * 存在 `哨兵系统\已确认用户.json`，一个人确认过一次就不再问。
   */
  const ACK_FILE = () => join(dir, '已确认用户.json')

  /** 当前 Windows 登录用户（用来区分「谁」）。 */
  function currentUser() {
    return String(
      process.env.USERNAME
      || process.env.USER
      || (process.env.USERPROFILE || '').split(/[\\/]/).pop()
      || 'unknown',
    )
  }

  function readAcks() {
    const d = readJson(ACK_FILE())
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : {}
  }

  /** 这个用户确认过了吗。 */
  function hasAcked(user) {
    const acks = readAcks()
    return !!(acks[user] && acks[user].ackedAt)
  }

  /** 记一次确认。 */
  function markAcked(user) {
    const acks = readAcks()
    acks[user] = { ackedAt: fmtLocal(Date.now()), by: user }
    try {
      writeFileSync(ACK_FILE(), JSON.stringify(acks, null, 2) + '\n', 'utf8')
    } catch { /* 写不进去也不该让界面卡住 */ }
    return acks[user]
  }

  /**
   * 全局配置：备用模型链（boss 2026-10-20 定的「只调整一次」）。
   *
   * 规矩：每条任务只存**一个主模型**（用哪个模型建的会话，就默认用哪个）。
   * 剩下 5 个备用模型是**全局统一**的一份，所有任务共用——
   * 改一次，所有任务跟着改，不用一条条去点。
   *
   * 存在 哨兵系统\全局配置.json，和任务配置分开放：
   * 任务配置是「这条任务用哪个模型」，全局配置是「备用链长什么样」。
   *
   * 2026-10-21 21:31 加：`autoBackup` 开关（boss：「该按钮可以默认打开或关闭」）。
   *   跟备用模型放一起，因为都是**全局统一、只调一次**的东西。
   *   默认开——这是个防线，防线默认关着等于没装。
   */
  function globalConfigFile() {
    return join(dir, '全局配置.json')
  }

  /**
   * 任务职责对照表（中文名 + 一句话说明）。
   *
   * 数据源：**研究监控页的 TASK_CN**（`研究\核心资产\研究看板\workbench\sched_monitor.py`）。
   * 为什么用它而不是自己存一份：
   *   · 那是**已经在用的权威表**（64 条，中文名新旧名都有，职责写得最准）；
   *   · 哨兵这边再存一份就是**两份口径**，改一处忘一处就会打架——
   *     哨兵系统最忌讳这个（总账、插件、巡检三处口径已经统一过一次）。
   *   · 它是纯 Python 字面量，用正则挖出来即可，不用 import（那文件 import 依赖多）。
   *
   * 挖不到就返回空表（不报错）——职责显示不出来不该让整个清单挂掉。
   */
  const TASK_CN_FILE = '<WORKSPACE_ROOT>/研究/核心资产/研究看板/workbench/sched_monitor.py'
  let taskCnCache = { at: 0, map: null }
  function readTaskCn() {
    // 缓存 30 秒：这份文件很少变，不用每次请求都去挖
    if (taskCnCache.map && Date.now() - taskCnCache.at < 30000) return taskCnCache.map
    const map = {}
    try {
      const src = readFileSync(TASK_CN_FILE, 'utf8')
      const i = src.indexOf('TASK_CN')
      if (i >= 0) {
        // 只取 TASK_CN 字典那一段，别把整个文件都扫了
        const seg = src.slice(i, i + 12000)
        const re = /"([^"]+)"\s*:\s*\("([^"]*)"\s*,\s*"([^"]*)"\)/g
        let m
        while ((m = re.exec(seg)) !== null) {
          // key 可以是旧英文名，也可以直接是中文名
          map[m[1]] = { cn: m[2], role: m[3] }
          // 中文名也建一份索引，但**先到先得**——
          // ⚠️ 2026-10-20 踩到：TASK_CN 里「期权监控·开机启动」（TouzhenOptMonitor_Open，
          //    那条任务早退役了）和「期权监控·登录启动」（TouzhenOptMonitor_Logon，在跑）
          //    长得像但不是一回事。无脑覆盖的话，
          //    实际在跑的 Logon 会被显示成「开机启动」，职责也就错了（开机 vs 登录）。
          if (m[2] && !map[m[2]]) map[m[2]] = { cn: m[2], role: m[3] }
        }
      }
    } catch { /* 挖不到就空着，不报错 */ }
    taskCnCache = { at: Date.now(), map }
    return map
  }

  /**
   * TASK_CN 里有**两条把键和值写反了**（2026-10-20 查实）：
   *   TouzhenOptMonitor_Logon（实际在跑，**登录**时触发）
   *     → 表里写的是「期权监控·**开机**启动 / 开机拉起盘中监控程序」
   *   TouzhenOptMonitor_Open（这任务早退役了，系统里已不存在）
   *     → 表里写的是「期权监控·**登录**启动 / 登录桌面后补拉一次盘中监控」
   * 两条正好对调了。不修正的话，监控页会把「登录时触发的任务」显示成「开机启动」，
   * 职责也跟着错。
   *
   * 为什么在哨兵这边修、而不去改研究那份 TASK_CN：
   *   · 那是研究监控页的表，**跨项目改它**要跟那边对齐，不该我单方面动；
   *   · 这里用**显式的修正表**（可审计、看得见），不做「按触发器自动改文案」那种魔法——
   *     自动替换文字容易改出新错。
   *   · 等研究侧把 TASK_CN 那两条改回来，把这张表删掉就行。
   */
  const TASK_CN_FIX = {
    TouzhenOptMonitor_Logon: { cn: '期权监控·登录启动', role: '登录桌面后补拉一次盘中监控' },
  }

  /** 这条任务是干什么的（一句话）；查不到就空串。 */
  function taskRole(id, cn) {
    const fix = TASK_CN_FIX[id]
    if (fix) return fix.role
    const map = readTaskCn()
    // 优先按**实际任务名**（英文名或中文名）精确匹配——
    // 「期权监控·开机启动」和「期权监控·登录启动」长得像但不是一回事，
    // 按中文名兜底容易张冠李戴（2026-10-20 踩到过一次）。
    if (map[id] && map[id].role) return map[id].role
    if (cn && map[cn] && map[cn].role) return map[cn].role
    return ''
  }

  /** 这条任务的中文名（带修正表）。 */
  function taskCnName(id) {
    const fix = TASK_CN_FIX[id]
    if (fix) return fix.cn
    const hit = readTaskCn()[id]
    return (hit && hit.cn) || ''
  }

  /**
   * 任务 → 关联会话（boss 2026-10-20 提的：「查证一下线性脚本有没有关联任务会话，
   * 如果有关联会话的话，也要显示出来」）。
   *
   * 查证结论（2026-10-20 实测，不是猜的）：
   *   · **Windows 脚本任务本身不产会话**。查了现存的 7 条保活 + 回收站里 27 条被删的，
   *     它们跑的命令全是 Python 脚本 / .bat / GUI 程序，**一条都不调 DSH**，
   *     所以历史上也没留下过「这次执行产生的会话」。
   *   · **有会话的是 DSH 那套定时任务**（schedule.json 里的）——它必须绑一个会话，
   *     每次投递都往那个会话发提醒，投递记录在 deliveryHistory.messageId 里。
   *
   * 所以「关联会话」怎么找，用两条路：
   *   ① **正解**：任务自己记着的会话 id（哨兵任务有 lastSessionId；DSH 任务在 schedule.json 里）
   *   ② **线索**：会话的对话里**提到了这个任务名** —— 这不是「这次执行的会话」，
   *      但常常就是处理这件事的那个会话（比如「每日会话总结」跑完，讨论它的那条会话）。
   *      显示出来能省一次搜索。
   *
   * 两种都标清楚性质，不混为一谈（免得把「提到过的会话」当成「执行的会话」）。
   */
  const SESS_CACHE_DIR = join(process.env.USERPROFILE || process.env.HOME || '',
    '.dsh', 'storages', 'session_projcache', 'sessions')
  let sessCache = { at: 0, list: null }

  /** 读一遍 DSH 的会话投影（缓存 20 秒——会话列表不会秒变）。 */
  function readSessions() {
    if (sessCache.list && Date.now() - sessCache.at < 20000) return sessCache.list
    const out = []
    try {
      for (const fn of readdirSync(SESS_CACHE_DIR)) {
        if (!fn.endsWith('.json')) continue
        try {
          const j = JSON.parse(readFileSync(join(SESS_CACHE_DIR, fn), 'utf8'))
          // ⚠️ 这里必须是 j.record，不能写 j.get('record', {})！
          //    j 是 JSON.parse 出来的**普通对象**，没有 .get 方法。
          //    写成 .get() 会抛 TypeError，被 catch 吞掉 →
          //    所有会话「一个都读不进来」，而表面上看不出任何错。
          //    （2026-10-20 踩到：排查了两小时，症状是「关联会话永远是 0 条」）
          const rec = j.record || {}
          const rows = rec.rows || {}
          const ident = rec.identity || {}
          const tu = (rows.turnOutline || {}).val
          const turns = (tu && typeof tu === 'object' && Array.isArray(tu.turns)) ? tu.turns : []
          out.push({
            id: fn.replace(/\.json$/, ''),
            title: (rows.title || {}).val || '',
            cwd: ident.cwd || '',
            createdAt: ident.createdAt || 0,
            // 会话里出现过的任务名（从标题 + 各轮提问里找）
            text: [(rows.title || {}).val || '']
              .concat(turns.map((t) => String(t.prompt || '')))
              .join('\n'),
            turns: turns.length,
          })
        } catch { /* 单个会话读坏不影响其它 */ }
      }
    } catch { /* 目录读不到就当没有关联会话 */ }
    sessCache = { at: Date.now(), list: out }
    return out
  }

  /**
   * 按 id 找会话；**找不到、或找到的还没标题，就绕开缓存重读一遍**。
   *
   * 为什么（2026-10-20 踩到）：
   *   任务刚跑完开的新会话，投影文件要过一会儿才落盘、标题也要过一会儿才定。
   *   那 20 秒的缓存里可能只有它的壳（没标题），
   *   结果界面上显示成「（这次执行的会话）」这种没名字的——
   *   而实际上会话是有标题的（「只回复两个字：好的」那种）。
   *   所以「按 id 找不到」**或「找到但没标题」**时，
   *   都宁可多读一遍整个目录，也不要给个空标题。
   */
  function findSession(id) {
    if (!id) return null
    let hit = readSessions().find((x) => x.id === id)
    if (hit && hit.title) return hit
    // 缓存里没有 / 还没标题 → 强制重读一次（跳过缓存）
    sessCache = { at: 0, list: null }
    hit = readSessions().find((x) => x.id === id)
    return hit || null
  }

  /**
   * 读一个会话的**工作目录**（cwd）。
   *
   * 为什么需要（2026-10-21 17:3x）：
   *   还原归档会话之后要把它**挂回工作区**，而 DSH 的 attachSession 要求
   *   「会话的 cwd **精确等于** 工作区路径」→ 挂之前得先知道它的 cwd 是多少。
   *
   * 走的是**投影缓存**（readSessions 已经读了 identity.cwd），
   * 缓存过期就强制重读一次（跟 findSession 同一个套路）。
   *
   * @returns {string} cwd（读不到就返回空字符串）
   */
  function readSessionHeaderCwd(id) {
    if (!id) return ''
    const hit = readSessions().find((x) => x.id === id)
    if (hit && hit.cwd) return hit.cwd
    // 强制重读一次（可能刚建、缓存里还没有）
    sessCache = { at: 0, list: null }
    const again = readSessions().find((x) => x.id === id)
    return (again && again.cwd) ? String(again.cwd) : ''
  }

  /**
   * 一个会话的**目录**在磁盘哪儿（找不到就返回空字符串）。
   *
   * 为什么要它（2026-10-21 20:0x）：删运行记录时要**把会话文件送进回收站**
   *   （删除双闸门②：先送回收站、不硬删），得先定位文件。
   *
   * @param {string} id 会话 id
   * @returns {string} 会话目录（`~/.dsh/sessions/<工作区目录>/<id>`），找不到返回 ''
   */
  function findSessionDir(id) {
    const sid = String(id || '')
    if (!sid) return ''
    try {
      const root = join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions')
      if (!existsSync(root)) return ''
      for (const ws of readdirSync(root)) {
        const dir = join(root, ws, sid)
        if (existsSync(dir)) return dir
      }
      return ''
    } catch {
      return ''
    }
  }

  /**
   * 这条任务的关联会话。
   * @returns {{id:string,title:string,kind:'run'|'mention',at:string}[]}
   */
  function taskSessions(taskId, cnName) {
    const out = []
    const seen = new Set()

    // ① 正解：任务自己记着的会话
    //    哨兵任务：lastSessionId（每次执行开的会话）
    //    DSH 定时任务：schedule.json 里的 sessionId
    try {
      const own = readOwnTasks().find((t) => t.id === taskId)
      if (own && own.lastSessionId) {
        const s = findSession(own.lastSessionId)
        out.push({
          id: own.lastSessionId,
          title: s ? s.title : '（这次执行的会话）',
          kind: 'run',
          at: own.lastRunAt || '',
        })
        seen.add(own.lastSessionId)
      }
    } catch { /* 读不到就跳过 */ }
    try {
      const sch = readJson(join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'schedule.json'))
      const t = sch && sch.tables && sch.tables.tasks ? sch.tables.tasks : {}
      for (const v of Object.values(t)) {
        const rec = (v && v.record) || {}
        const title = rec.title || ''
        // 任务名对得上（中文名或旧英文名）
        const match = (taskId && title && taskId === title)
          || (cnName && title && title.indexOf(cnName) >= 0)
          || (rec.id && taskId && String(rec.id).indexOf(taskId) >= 0)
        if (match && v.sessionId && !seen.has(v.sessionId)) {
          const s = findSession(v.sessionId)
          out.push({
            id: v.sessionId,
            title: s ? s.title : title,
            kind: 'run',
            at: (v.lastDelivery && v.lastDelivery.deliveredAt) || '',
          })
          seen.add(v.sessionId)
        }
      }
    } catch { /* 读不到就跳过 */ }

    // ② 线索：会话里提到过这个任务
    const needles = [taskId, cnName].filter(Boolean)
    for (const s of readSessions()) {
      if (seen.has(s.id)) continue
      if (needles.some((n) => n && s.text.indexOf(n) >= 0)) {
        out.push({
          id: s.id,
          title: s.title || '（无标题会话）',
          kind: 'mention',
          at: s.createdAt ? fmtLocal(s.createdAt).slice(0, 16) : '',
        })
        seen.add(s.id)
      }
    }
    // 「这次执行产生的」排前面，其次按时间新的在前
    out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'run' ? -1 : 1
      return String(b.at).localeCompare(String(a.at))
    })
    return out.slice(0, 8)
  }

  function readGlobalConfig() {
    const c = readJson(globalConfigFile())
    return c && typeof c === 'object' ? c : {}
  }

  /**
   * 写一条「配置改动留痕」（boss 10-23 20:48 那条铁律的机器判据）。
   *
   * ⚠️ 2026-10-24 11:5x 抽成独立函数（原来只有 writeGlobalConfig 内联写）：
   *   闸门 `scripts\check_boss_config_untouched_20261023.py` 盯**三个**文件
   *   （模型链 / 任务清单 / 每条任务的主模型配置），判据统一是「有没有对应的界面留痕」。
   *   ⇒ 原来只有模型链写留痕 ⇒ **任务清单和任务配置**在界面上正常改动，
   *      闸门也判成「AI 擅自动的」⇒ **假警报**（10-23 20:57 修过一次同类病）。
   *   ⇒ 三个文件统一走这里，口径只有一处。
   *
   * @param {string} file  被改的文件（相对 哨兵系统 目录）
   * @param {object} extra 附加信息（模型链记 primary/fallbacks，任务记 id/enabled 等）
   */
  function writeConfigTrace(file, extra) {
    try {
      const traceDir = join(dir, '配置改动留痕')
      if (!existsSync(traceDir)) mkdirSync(traceDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const who = global.__sentinelWriteSource || 'unknown'
      writeFileSync(join(traceDir, `${stamp}_${who}.json`), JSON.stringify({
        file: String(file || ''),
        at: new Date().toISOString(),
        source: who,
        ...(extra || {}),
      }, null, 2) + '\n', 'utf8')
    } catch { /* 留痕失败不挡主流程 */ }
  }

  function writeGlobalConfig(cfg) {
    writeFileSync(globalConfigFile(), JSON.stringify(cfg, null, 2) + '\n', 'utf8')
    // ⚠️ 2026-10-23 20:55 加：写**留痕**。
    //   为什么：执行规则表 **域 H1**（boss 10-23 20:48 定「模型链只报不改」）——
    //   规矩要有**机器判据**才靠得住（20:0x 我为了复现 bug 就自己写过这个文件）。
    //   ⇒ 留痕里记下「谁写的、什么时候写的」，
    //   闸门 `scripts\check_boss_config_untouched_20261023.py` 据此判「是不是boss自己改的」。
    //   ⚠️ `source` = 'ui'（boss在界面上改）｜'ai'（AI 改的 ⇒ 该被闸门抓到）。
    writeConfigTrace('全局配置.json', {
      primary: cfg && cfg.primary ? cfg.primary.id : '',
      fallbacks: (cfg && cfg.fallbacks || []).map((x) => (x && x.id) || null),
    })
  }

  /**
   * 自动备份开关（boss 2026-10-21 21:31 定）。
   *
   * 为什么单独拎出来说：
   *   哨兵的 29 条会话型任务**只存在 哨兵任务.json 这一个文件里**，
   *   现有的巡检只能事后报「少了」，**不能事后救回来**
   *   （巡检的恢复能力只覆盖 Windows 计划任务，靠 XML留痕；会话型任务没留原件）。
   *   ⇒ 磁盘坏了 / 文件被误删 / 并发写覆盖，这 29 条一起没，没东西能救。
   *   这个开关就是那份「能救回来」的后门。
   *
   * 默认开：防线默认关着等于没装。
   * 存哪：跟备用模型同一份 全局配置.json（都是全局统一、只调一次的东西）。
   */
  function autoBackupEnabled() {
    const c = readGlobalConfig()
    // 没有这个字段 = 第一次用 = 默认开
    if (!c || typeof c.autoBackup !== 'boolean') return true
    return c.autoBackup
  }

  function setAutoBackup(on) {
    const c = readGlobalConfig()
    c.autoBackup = on === true
    c.updatedAt = new Date().toISOString()
    writeGlobalConfig(c)
    return c.autoBackup
  }

  /**
   * 自动备份脚本（boss 2026-10-21 21:31 定：每天 23:00 自动备份一次）。
   * 放在哨兵系统根目录，跟 run_custom_task.py 那些脚本并列。
   */
  const AUTO_BACKUP_SCRIPT = join(dir, '自动备份_哨兵任务_20261021.py')
  // 任务名允许配置覆盖（2026-10-21 21:52 加）：
  //   自测时用假名，就能测「任务没建」的假绿防护，
  //   **不用去删生产那条真任务**（那会真把防线拆了）。
  //   生产不传这个配置 → 走默认值，跟界面上的名字一致。
  const AUTO_BACKUP_TASK_NAME = String(config.autoBackupTaskName || '').trim()
    || '哨兵系统·自动备份'

  // ══════════════════════════════════════════════════════════════
  // 定时关机（boss 2026-10-21 22:03 定）
  // ══════════════════════════════════════════════════════════════
  //
  // boss原话：
  //   「在『自动备份』前面再加一个『定时关机』的按钮，实现两种模式关机当前电脑：
  //     第一种：指定时间，到了该时间电脑关闭。
  //     第二种：绑定一个会话，在该会话完成 10 分钟后自动关机。
  //     第三种：选择频次：一次 / 每天 / 自定义（星期几）/ 法定工作日」
  //   boss 22:10 追加：「该功能默认关闭，等你把功能造全之后，我们会先演练一次。」
  //
  // 【关机是不可逆动作】所以有三道保险：
  //   ① 默认关闭 —— 必须boss主动打开
  //   ② 演练模式 —— 第一次只发通知不真关机（boss 22:10 定的）
  //   ③ 到点前 10 分钟提醒 —— 给boss反悔窗口
  //
  // 【关键判据复用】不重写已有的东西：
  //   · 日型（法定工作日 / 交易日）→ 走 run_custom_task.py --check，跟哨兵任务同一套
  //   · 「会话完成」→ 走会话投影的 turnBoundary.lastStepBoundary.kind == 'end'
  //     （实测 228 个会话：222 个 end / 6 个 start）
  //   · 频次（一次/每天/星期几）→ 复用哨兵自己的调度器（20 秒轮询）
  //
  // 存哪：跟 autoBackup 同一份 全局配置.json（都是全局统一、只调一次的东西）。
  //
  // ⚠️ 为什么不做成 Windows 计划任务：
  //   ① 模式二要盯的是「哨兵任务本次的会话」——那是 DSH 进程内才知道的事，
  //      计划任务（另一个进程）根本看不到；
  //   ② 哨兵自己的调度器已经在跑了，挂在它上面省一个进程、少一处失联风险；
  //   ③ boss已经有一条「所有自动化任务走哨兵建」的规矩，不另开入口。
  const SHUTDOWN_NOTIFY_LEAD_MIN = 10   // 到点前多少分钟提醒boss
  const SHUTDOWN_AFTER_TASK_MIN = 10    // 任务跑完后多少分钟关机（boss定的 10 分钟）
  // 演练模式：只发通知，不真关机。boss 2026-10-21 22:10 定「先演练一次」。
  const SHUTDOWN_DRYRUN_DEFAULT = true

  /**
   * 关机配置（存在 全局配置.json 的 shutdown 字段里）。
   *
   * 结构：
   *   {
   *     enabled: false,          // 总开关，**默认关**（boss 22:10 定）
   *     dryRun: true,            // 演练模式：只发通知不真关机
   *     mode: 'time' | 'task',   // 模式一（定时）/ 模式二（任务完成后）
   *     at: '23:00',             // 模式一：关机时刻
   *     freq: 'once'|'daily'|'weekly'|'workday',
   *     weekdays: [1,3,5],       // freq=weekly：周一到周日（1=周一）
   *     taskId: '任务名',         // 模式二：绑定的哨兵任务
   *     afterMinutes: 10,        // 模式二：任务完成后多少分钟关机
   *     updatedAt: '...'
   *   }
   */
  function readShutdownConfig() {
    const c = readGlobalConfig()
    const s = c && typeof c.shutdown === 'object' && c.shutdown ? c.shutdown : {}
    const mode = String(s.mode || 'time')
    const freq = String(s.freq || 'once')
    const weekdays = Array.isArray(s.weekdays)
      ? s.weekdays.map((x) => Number(x)).filter((x) => x >= 1 && x <= 7)
      : []
    return {
      enabled: s.enabled === true,
      dryRun: typeof s.dryRun === 'boolean' ? s.dryRun : SHUTDOWN_DRYRUN_DEFAULT,
      mode: (mode === 'task' ? 'task' : 'time'),
      at: typeof s.at === 'string' ? s.at : '',
      freq: (['once', 'daily', 'weekly', 'workday'].indexOf(freq) >= 0 ? freq : 'once'),
      weekdays,
      taskId: typeof s.taskId === 'string' ? s.taskId : '',
      afterMinutes: Number.isFinite(Number(s.afterMinutes))
        ? Math.max(1, Math.min(120, Number(s.afterMinutes))) : SHUTDOWN_AFTER_TASK_MIN,
      updatedAt: s.updatedAt || '',
    }
  }

  function writeShutdownConfig(patch) {
    const c = readGlobalConfig()
    const cur = readShutdownConfig()
    const next = Object.assign({}, cur, patch || {})
    next.updatedAt = new Date().toISOString()
    c.shutdown = next
    writeGlobalConfig(c)
    return next
  }

  /**
   * 关机这件事的**运行态**（不是配置，是「现在到哪一步了」）。
   *
   * 存在哪：内存 + 一个状态文件。
   * 为什么要有状态文件：插件重启后，「还有 3 分钟要关机」这件事不能丢
   * （丢了 = 该关的没关，或者boss想取消却找不到）。
   */
  const SHUTDOWN_STATE_FILE = () => join(dir, '哨兵关机状态.json')

  function readShutdownState() {
    const s = readJson(SHUTDOWN_STATE_FILE())
    return (s && typeof s === 'object') ? s : {}
  }

  function writeShutdownState(s) {
    try {
      writeFileSync(SHUTDOWN_STATE_FILE(), JSON.stringify(s, null, 2) + '\n', 'utf8')
    } catch { /* 写不进去也不该让整个关机逻辑挂掉 */ }
  }

  /**
   * 发一条系统通知（boss在界面上能看到「还有 N 分钟要关机」）。
   *
   * ⚠️ 为什么用原生 Toast 而不是现成的模块（2026-10-21 22:12 实测）：
   *   · BurntToast 模块**本机没装**（试过，加载失败）
   *   · WinForms 弹球通知在 S4U 任务里拿不到交互式桌面
   *   · 原生 Toast（WinRT）实测**能发出去**（DSH 跑在会话 1，交互式）
   *
   * ⚠️ 通知**只是提醒**，不是主通道：
   *   万一通知被静音/专注助手拦了，主通道（插件面板上的倒计时）还在，
   *   boss照样能取消。所以「通知发不出去」不能让关机流程卡住。
   */
  async function notifyShutdown(title, text) {
    const script = `$ErrorActionPreference='SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
$xml = @"
<toast><visual><binding template="ToastGeneric"><text>${String(title).replace(/[<>&]/g, '')}</text><text>${String(text).replace(/[<>&]/g, '')}</text></binding></visual></toast>
"@
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = New-Object Windows.UI.Notifications.ToastNotification $doc
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('哨兵系统').Show($toast)
Write-Output 'SENT'
`
    try {
      await psFile(script, 15000)
      return { ok: true, sent: true }
    } catch (e) {
      // 通知发不出去**不是**故障——主通道是插件面板，不许因此卡住关机流程
      return { ok: false, sent: false, error: String(e?.message ?? e) }
    }
  }

  /**
   * 真的关机。
   *
   * ⚠️ 演练模式（dryRun）：**只发通知，不调关机命令**。
   *    boss 2026-10-21 22:10 定「造全之后先演练一次」——
   *    演练要能看见「通知弹出来了、倒计时在走」，但**绝不能真把boss的电脑关了**。
   *
   * ⚠️ 为什么要 `/f`（强制关闭未保存程序）：
   *   不加 /f 的话，有未保存内容的程序会弹「是否保存」框，
   *   那台机器就**永远关不掉**（等人点）——等于定时关机失效。
   *   boss既然设了定时关机，就是要关。加 /f。
   *
   * ⚠️ 为什么要 `/c`（写原因）：
   *   关机原因会进 Windows 事件日志（Event ID 1074 / 6006），
   *   事后能看出「这台机器是自己关的，还是被哨兵关的」。
   */
  /**
   * ⏳ 关机前的**缓冲时间（秒）**——boss 2026-10-22 01:16 定的：
   *   「任务关机前至少要提前 5 分钟跳出窗口提示，给出一个充分的反应时间以便取消。
   *     你不能直接上来就关机呀，要有个缓冲时间」
   *
   * ⚠️ 为什么这个特别重要（00:55 事故的教训）：
   *   原来用的是 `shutdown /s /f /t 0` —— **0 秒，立刻关**。
   *   机器说关就关，boss连反应的时间都没有，更别说取消。
   *   ⇒ 现在固定留 **5 分钟**缓冲：
   *      · Windows 会自己弹出**全屏倒计时窗口**（「Windows 将在 5 分钟后关闭」）
   *        这个是系统级的，**挡不住、看得见**，比任何通知都硬
   *      · 这 5 分钟里随时能取消（`shutdown /a`，或界面上的「取消这次关机」）
   */
  const SHUTDOWN_BUFFER_SEC = 300

  async function doShutdown(reason) {
    // ⚠️⚠️⚠️ 2026-10-22 01:15 修**致命 bug**（boss 00:55 事故的直接原因）：
    //
    //   原来这里读的是 `st.dryRun`（**状态文件**里的 dryRun）——
    //   而状态文件**从来没有 dryRun 这个字段**（它只有 phase/armedKey/onceDoneDate 等）
    //   ⇒ `st.dryRun` 恒为 `undefined` ⇒ **永远进不了演练分支** ⇒
    //     **「演练模式」照样真的关了机**。
    //
    //   铁证（系统事件 1074 的 Comment）：
    //     00:55:38 | Comment: 哨兵系统 · 定时关机（演练）   ← 写着「演练」，机器真关了
    //     00:57:49 | Comment: 哨兵系统 · 定时关机（演练）   ← 又一次
    //
    //   ⇒ 演练开关必须读**配置**（cfg.dryRun），不是状态文件。
    //      状态文件只管「这一次执行到哪一步了」。
    const cfg = readShutdownConfig()
    if (cfg.dryRun === true) {
      const n = await notifyShutdown('哨兵系统 · 定时关机（演练）', reason)
      writeShutdownState(Object.assign({}, readShutdownState(), {
        phase: 'dryrun', lastResult: '演练完成：只发了通知，没有真关机', lastAt: fmtLocal(Date.now()),
      }))
      return { ok: true, dryRun: true, notified: n.sent, reason }
    }
    const st = readShutdownState()

    // ⚠️⚠️ 2026-10-22 01:18：**已经排好待关机了，就不要再发一次**。
    //   再发一次会把 Windows 的倒计时**重置**（等于又把 5 分钟从头发一遍），
    //   boss会觉得「怎么一直在倒计时、永远关不了」。
    if (st.phase === 'pending-shutdown' && st.shutdownAt) {
      const left = Math.round((parseLocalStamp(st.shutdownAt) - Date.now()) / 1000)
      if (left > 0) {
        return {
          ok: true, dryRun: false, alreadyPending: true,
          bufferSeconds: left, shutdownAt: st.shutdownAt,
          note: '已经在倒计时了，没有再发一次（免得把倒计时重置）',
        }
      }
    }

    // 先取消任何已有的待关机，避免叠加两个倒计时
    try { await ps(`shutdown.exe /a 2>&1 | Out-Null`, 8000) } catch { /* 没有待关机时这命令会报错，忽略 */ }
    // ⚠️ `/t 300` = **5 分钟缓冲**（boss 01:16 定的），不是 /t 0
    const cmd = `shutdown.exe /s /f /t ${SHUTDOWN_BUFFER_SEC} /c "${String(reason).replace(/"/g, '')}"`
    const shutdownAt = fmtLocal(Date.now() + SHUTDOWN_BUFFER_SEC * 1000)
    try {
      const { out } = await ps(cmd, 20000)
      // 先记「正在倒计时」+ 什么时候关，再去通知
      writeShutdownState(Object.assign({}, st, {
        phase: 'pending-shutdown',
        shutdownAt, bufferSeconds: SHUTDOWN_BUFFER_SEC,
        lastResult: '已排定 ' + shutdownAt + ' 关机（留了 '
          + Math.round(SHUTDOWN_BUFFER_SEC / 60) + ' 分钟缓冲，随时可取消）',
        lastAt: fmtLocal(Date.now()),
      }))
      // 再叠一条通知（Windows 自己的全屏倒计时也会同时弹）
      await notifyShutdown('哨兵系统 · 即将关机',
        Math.round(SHUTDOWN_BUFFER_SEC / 60) + ' 分钟后（' + shutdownAt.slice(11, 16)
        + '）关机。要取消请打开哨兵插件点「取消这次关机」。')
      return {
        ok: true, dryRun: false, output: String(out || ''),
        bufferSeconds: SHUTDOWN_BUFFER_SEC, shutdownAt,
      }
    } catch (e) {
      const msg = String(e?.message ?? e)
      writeShutdownState(Object.assign({}, st, {
        phase: 'failed', lastError: msg, lastAt: fmtLocal(Date.now()),
      }))
      // ⚠️ 关机失败必须看得见——不能悄悄不关
      throw new Error('关机命令没成功：' + msg)
    }
  }

  /**
   * 取消一次待执行的关机。
   *
   * 两件事一起做：
   *   ① 调 shutdown /a（撤掉系统那边已经排好的倒计时）
   *   ② 清掉本地状态（不然面板上还显示「还有 3 分钟」，是假象）
   */
  async function cancelShutdown() {
    const st = readShutdownState()
    try {
      await ps(`shutdown.exe /a 2>&1 | Out-Null`, 10000)
    } catch {
      // 1116 = 没有待关机（本来就没事），不算失败
    }
    writeShutdownState(Object.assign({}, st, {
      phase: 'cancelled',
      cancelledAt: fmtLocal(Date.now()),
      cancelledFrom: String(st.phase || ''),
      lastResult: 'boss手动取消了这次关机',
    }))
    await notifyShutdown('哨兵系统 · 已取消关机', '这次定时关机已取消，电脑不会关。')
    return { ok: true, cancelled: true }
  }

  /**
   * 频次判定：今天该不该执行这次关机？
   *
   * 四档（boss 2026-10-21 22:03 定）：
   *   once    一次 —— 只在「配好的那一天」执行，过了就等下一次手动开启
   *   daily   每天
   *   weekly  自定义星期几（1=周一 … 7=周日，任意组合）
   *   workday 法定工作日（跟哨兵任务用同一套判据）
   *
   * ⚠️ 「法定工作日」**不重写**：`gateCheck('holiday')` 问的就是
   *    run_custom_task.py --check holiday ——跟哨兵任务里那个闸门是同一份代码、
   *    同一份数据。boss说「沿用我们之前哨兵任务里面的时间那一套」，
   *    这里就是字面意义上的沿用。
   */
  async function shutdownFreqAllows(cfg, now) {
    const freq = cfg.freq
    if (freq === 'daily') return { run: true, reason: '每天都关' }
    if (freq === 'weekly') {
      const wd = now.getDay() === 0 ? 7 : now.getDay()   // 1=周一 … 7=周日
      if (!cfg.weekdays.length) {
        return { run: false, reason: '「自定义」频次里一天都没选，永远不会触发', error: '选星期几时至少要选一天' }
      }
      if (cfg.weekdays.indexOf(wd) >= 0) {
        const names = ['一', '二', '三', '四', '五', '六', '日']
        return { run: true, reason: '今天是周' + names[wd - 1] + '（在选中的日子里）' }
      }
      return { run: false, reason: '今天不在选中的日子里' }
    }
    if (freq === 'workday') {
      const g = await gateCheck('holiday')
      if (g.error) return { run: false, reason: g.error, error: g.error }
      if (g.run) return { run: true, reason: g.reason || '今天是法定工作日' }
      return { run: false, reason: g.reason || '今天不是法定工作日' }
    }
    // once：只在「配好的那一天」执行一次
    const st = readShutdownState()
    if (st.onceDoneDate === todayStr()) {
      return { run: false, reason: '今天已经执行过这一次了' }
    }
    return { run: true, reason: '一次性（今天执行一次后就不再重复）' }
  }

  /**
   * 模式二：绑定的哨兵任务**本次**的会话完成了吗？
   *
   * ⚠️ 这段是整个模式二的核心，也是最容易做错的地方（2026-10-21 22:10 查实）：
   *
   *   哨兵任务跑一次 = 开一个新会话。任务对象上记的 `lastSessionId` 是
   *   **上一次跑完**那个会话 id —— 任务正在跑的时候，它还是上一次的！
   *   ⇒ 光盯着 lastSessionId 会判成「已完成」，然后立刻关机（错！）。
   *
   *   正解：找**所有** id 以 `sentinel-task-` 开头、且
   *   **创建时间在最近这个窗口内**的会话，看有没有「正在跑」的。
   *   会话 id 里带着时间戳（`sentinel-task-<毫秒时间戳>-<随机>`），
   *   可以直接从中解析出创建时刻，不用猜。
   *
   *   判「跑完」：会话投影的 turnBoundary.lastStepBoundary.kind == 'end'
   *   （实测 228 个会话：222 个 end / 6 个 start —— 这个信号是可靠的）。
   */
  const SESS_PREFIX = 'sentinel-task-'

  /** 从会话 id 里解析创建时刻（毫秒时间戳）；解析不出来返回 0。 */
  function sessionIdCreatedAt(sid) {
    const m = String(sid || '').match(/^sentinel-task-(\d{10,})-/i)
    if (!m) return 0
    const n = Number(m[1])
    return Number.isFinite(n) && n > 1000000000000 ? n : 0
  }

  /**
   * 找「某条哨兵任务**本次**的会话」，并判断它跑完没有。
   *
   * ⚠️ 这段是整个模式二的核心（2026-10-21 22:25 定稿）：
   *
   *   坑 1：**不能靠会话标题匹配任务名**。
   *     实测（22:20 查真实数据）：哨兵任务开的会话，标题是**模型自动生成的**
   *     ——「执行路径校验脚本」「这是一条定时任务，请照原样」这种，
   *     **不是任务名**。（虽然插件里有改名逻辑，但那是 10-20 才加的，
   *     老会话全是老标题。）
   *     ⇒ 靠标题匹配会漏掉一大半，判成「这条任务没跑过」。
   *
   *   坑 2：**不能靠 lastSessionId**。
   *     那个字段是**跑完**才写回的，任务正在跑时它还指着上一次的会话。
   *     ⇒ 会误判成「早跑完了」，立刻开始倒计时 = 刚开跑就准备关机。
   *
   *   正解：任务**开跑时**就把本次会话 id 记在 `runningSessionId` 上
   *     （见 runOwnTask 里那段）。这里**按 id 精确认**，
   *     再看它的完成信号：
   *       turnBoundary.lastStepBoundary.kind == 'end'  → 跑完了
   *       turnBoundary.lastStepBoundary.kind == 'start' → 还在跑
   *     （实测 228 个会话：222 个 end / 6 个 start，这个信号可靠）
   *
   * 返回 { state: 'none'|'running'|'done'|'unknown', sessionId, createdAt }
   */
  function taskSessionState(taskId) {
    // ① 优先：任务自己记着的「本次会话 id」
    const items = readOwnTasks()
    const t = items.find((x) => String(x.id) === String(taskId))
    if (t) {
      const sid = String(t.runningSessionId || '').trim()
      if (sid) {
        const proj = readSessionProjection(sid)
        const kind = proj && proj.kind ? proj.kind : ''
        const created = sessionIdCreatedAt(sid)
        if (kind === 'start') {
          return { state: 'running', sessionId: sid, createdAt: created }
        }
        if (kind === 'end') {
          return { state: 'done', sessionId: sid, createdAt: created }
        }
        // 投影读不到（可能刚建、还没落盘）→ 当成还在跑，别急着判完成
        return { state: 'running', sessionId: sid, createdAt: created }
      }
      // ② 退路：任务跑完了但 runningSessionId 没清（老任务 / 插件重启过）
      //    这时用 lastSessionId —— 它至少是「最近一次跑完的那个会话」
      const last = String(t.lastSessionId || '').trim()
      if (last) {
        const proj = readSessionProjection(last)
        const kind = proj && proj.kind ? proj.kind : ''
        if (kind === 'end') {
          return { state: 'done', sessionId: last, createdAt: sessionIdCreatedAt(last) }
        }
        return { state: 'running', sessionId: last, createdAt: sessionIdCreatedAt(last) }
      }
    }
    return { state: 'none' }
  }

  /** 读一个会话的 turnBoundary 状态（'start' | 'end' | ''）。 */
  function readSessionProjection(sid) {
    try {
      const f = join(SESS_CACHE_DIR, String(sid) + '.json')
      if (!existsSync(f)) return null
      const j = JSON.parse(readFileSync(f, 'utf8'))
      const tb = (j.record && j.record.rows && j.record.rows.turnBoundary) || null
      const v = tb && tb.val ? tb.val : tb
      const k = v && v.lastStepBoundary ? String(v.lastStepBoundary.kind || '') : ''
      return { kind: k }
    } catch { return null }
  }

  /**
   * 读一批会话的「**到底干完没有**」。
   *
   * ⚠️⚠️ 2026-10-23 23:15 改（boss 22:46 纠正）：
   *   上一版用 `turn/end` 的 **reason 字符串**判「跑完没」⇒ **判错了**：
   *   boss原话：「**那中断之后就算跑完了，应该也是成功的**。
   *     如果不成功，就不应该进来，对不对？」
   *   实测：6 条 `aborted/disposed` 的会话**其实干成了**（有完整结论、工具都返回了）
   *   ⇒ `disposed` 是哨兵自己 `handle.dispose()` 释放句柄（**正常收尾**），不是失败。
   *   ⇒ 现在的判据：**看"最后一步是否完整"**（工具调用有没有返回、模型有没有产出正文），
   *     **reason 只作参考、不作判据**。
   *   实测（97 个哨兵会话）：干成了 88 ／ 没干成 9。
   *
   * 【为什么走 Python】会话日志是**多帧** zstd，Node 内置 zstd 只解第一帧
   *   （实测 136KB 只解出 165 字节）⇒ 走 Python 工具（解一条 1 毫秒）。
   */
  const finishCache = new Map()
  async function readSessionFinishMap(sids) {
    const need = []
    for (const sid of sids) {
      const k = String(sid || '')
      if (!k) continue
      if (!finishCache.has(k)) need.push(k)
    }
    if (need.length) {
      const dirs = []
      for (const sid of need) {
        const d = findSessionDir(sid)
        if (!d) { finishCache.set(sid, null); continue }
        dirs.push(d)
      }
      if (dirs.length) {
        try {
          const { stdout } = await execFileAsync(
            PYTHON_GATE,
            [join(dir, '会话跑完判定_20261023.py'), '--json', ...dirs],
            { timeout: 30000, windowsHide: true, maxBuffer: 8 << 20, encoding: 'utf8' },
          )
          const arr = JSON.parse(String(stdout || '').trim() || '[]')
          for (const it of (Array.isArray(arr) ? arr : [])) {
            // ⚠️ 2026-10-23 23:58：**按 sid 匹配，不按目录路径**。
            //   原来按 `it.dir` 反查 —— 但 Python 输出的路径（反斜杠）
            //   跟 Node 的 `path.join` 拼出来的路径**分隔符不一致** ⇒ 查不到 ⇒ 全判成「没干成」。
            //   Python 已经把 sid 算好了（就是目录名）⇒ 直接用它。
            const sid = String(it.sid || '')
            if (sid) finishCache.set(sid, it)
          }
        } catch (e) {
          for (const sid of need) if (!finishCache.has(sid)) finishCache.set(sid, null)
        }
      }
      for (const sid of need) if (!finishCache.has(sid)) finishCache.set(sid, null)
    }
    const out = {}
    for (const sid of sids) out[String(sid || '')] = finishCache.get(String(sid || '')) || null
    return out
  }

  /**
   * 这条会话**真的干完了**吗？
   *
   * ⚠️ 判据（2026-10-23 23:15 定，**不按 reason 判**）：
   *   · 工具调用**都有返回** ＋ 模型**产出了正文** ⇒ 干成了 ✅
   *   · 有工具没返回 / 一个正文都没有 ⇒ 没干成 ❌
   *   · **读不到** ⇒ 按**没干成**算（保守：宁可少显示，不要假绿）
   */
  function sessionReallyFinished(sid, finishMap) {
    const r = (finishMap && finishMap[String(sid || '')]) ?? finishCache.get(String(sid || '')) ?? null
    if (!r) return false
    // ⚠️ 2026-10-23 23:13：**用 ASCII 码判，不比中文**。
    //   Windows 下 Python stdout 默认 GBK，Node 按 utf8 解 ⇒ 中文乱码
    //   （实测 verdict 变成 "�ɳ���"）⇒ 比中文永远不成立。
    //   ⇒ 判据一律用 `verdictCode`（'done' / 'notdone'）。
    if (r.verdictCode) return r.verdictCode === 'done'
    return false
  }

  // ══════════════════════════════════════════════════════════════
  // 关机调度器
  // ══════════════════════════════════════════════════════════════
  //
  // 挂在哨兵自己的调度循环里（20 秒一轮），不另开进程。
  //
  // 状态机（存在 哨兵关机状态.json，插件重启不丢）：
  //   idle      什么都没等着
  //   armed     已排好今天的关机（到点会关）
  //   notified  已提醒过boss「还有 N 分钟」（同一场只提醒一次）
  //   countdown 任务已跑完，正在倒计时（模式二）
  //   done      这次执行完了
  //   cancelled boss手动取消了
  //   failed    关机失败（⚠️ 必须看得见）
  //
  // ⚠️ 为什么用「今天 + 时刻」当键：
  //   同一天同一时刻只能触发一次（20 秒轮询会重复命中）。
  //   用 `armedKey = 日期 + 时刻` 记住「这次已经排过了」。

  /** 今天这次该在什么时刻关（模式一）；不该关返回 null。 */
  function shutdownSlotFor(cfg, now) {
    if (cfg.mode !== 'time') return null
    const at = hm2min(cfg.at)
    if (at === null) return null
    const nowMin = now.getHours() * 60 + now.getMinutes()
    // 到点了（含 90 秒容忍窗口，跟哨兵任务同一套）
    if (nowMin >= at && nowMin - at <= 2) return at
    return null
  }

  /**
   * 「到点前 10 分钟」那一刻是不是到了。
   *
   * ⚠️ 2026-10-22 01:00 加（boss 22:10 定的「提前 10 分钟做提示」）：
   *   原来**根本没有实现「到点前提醒」**——代码注释写着「已经在别处做过了」，
   *   但那个「别处」不存在。实际行为是：**到点那一刻才发通知、同一轮就关机**，
   *   boss压根没时间反悔。
   *   ⇒ 现在真的提前 10 分钟提醒。
   */
  function shutdownNotifySlotFor(cfg, now) {
    if (cfg.mode !== 'time') return null
    const at = hm2min(cfg.at)
    if (at === null) return null
    const nowMin = now.getHours() * 60 + now.getMinutes()
    const notifyAt = at - SHUTDOWN_NOTIFY_LEAD_MIN
    if (notifyAt < 0) return null   // 跨过 0 点的情况（不到 10 分钟后就到点）→ 不单独提醒
    // 提醒窗口放宽到 5 分钟（调度器 20 秒一轮，理论上 1 分钟够，但留余量）
    if (nowMin >= notifyAt && nowMin - notifyAt <= 5) return notifyAt
    return null
  }

  /**
   * 「错过了原定时刻，但还在今天的窗口内」——补关用。
   *
   * ⚠️ 2026-10-22 01:05 加（boss 22:10 定的「明天早上看是否真的关机了」）：
   *   原来「到点」的判定窗口只有 **2 分钟**（`nowMin - at <= 2`）。
   *   要是那 2 分钟里 DSH 恰好在重启 / 调度器那轮卡了 / 电脑被别的操作占了，
   *   **这次关机就永远错过**，而且没有任何补救。
   *   ⇒ 加一个 30 分钟的补关窗口：过了点 30 分钟内都还会关。
   *   （30 分钟够覆盖一次重启、一次卡顿；再长就可能误关第二天的机器了。）
   */
  function shutdownOverdueSlotFor(cfg, now) {
    if (cfg.mode !== 'time') return null
    const at = hm2min(cfg.at)
    if (at === null) return null
    const nowMin = now.getHours() * 60 + now.getMinutes()
    const overdue = nowMin - at
    if (overdue > 2 && overdue <= 30) return at
    return null
  }

  /**
   * 跑一轮关机判定。
   *
   * @param now  当前时间
   * @returns {acted:boolean, note:string}  acted=true 表示这一轮真的做了动作
   */
  async function shutdownTick(now) {
    const cfg = readShutdownConfig()
    const st = readShutdownState()
    let acted = false
    let note = ''

    // ① boss手动取消过 → 本轮不做任何事
    if (st.phase === 'cancelled' && st.cancelledDate === todayStr()) {
      return { acted: false, note: '今天已被手动取消' }
    }

    // ② 开关没开 → 什么都不做（默认关，boss 22:10 定）
    if (!cfg.enabled) {
      // 开关关着但状态还停在 armed/notify → 状态要跟着关掉（不然面板显示假象）
      if (st.phase === 'armed' || st.phase === 'notified' || st.phase === 'countdown') {
        writeShutdownState(Object.assign({}, st, {
          phase: 'idle', lastResult: '开关已关闭，待执行的关机已作废',
        }))
      }
      return { acted: false, note: '开关关闭' }
    }

    // ③ 演练模式：到点只发通知、只走倒计时，**绝不真关机**
    //    （boss 22:10 定：造全之后先演练一次）

    if (cfg.mode === 'time') {
      // ── 模式一：定时关机 ──
      const slot = shutdownSlotFor(cfg, now)
      const freq = await shutdownFreqAllows(cfg, now)
      const key = todayStr() + ' ' + min2hm(slot === null ? 0 : slot)

      // 频次不满足 → 不排这次
      if (slot !== null && !freq.run) {
        if (st.armedKey !== key && st.phase !== 'skipped') {
          writeShutdownState(Object.assign({}, st, {
            phase: 'skipped', armedKey: key, lastResult: '今天不关：' + freq.reason,
            lastAt: fmtLocal(Date.now()),
          }))
          acted = true
          note = '今天不关：' + freq.reason
        }
        return { acted, note }
      }
      if (freq.error) {
        writeShutdownState(Object.assign({}, st, {
          phase: 'failed', lastError: freq.error, lastAt: fmtLocal(Date.now()),
          lastResult: '判不出来：' + freq.error,
        }))
        return { acted: false, note: '判不出来：' + freq.error }
      }

      // ⚠️⚠️ 2026-10-22 01:00：**提前 10 分钟提醒**（boss 22:10 定的）。
      //   这一段是「到点前的那一次」，跟「到点执行」是两件事：
      //     · 提前 10 分钟 → 只发通知 + 记状态（phase='notified'），**不关机**
      //     · 到点那一刻     → 真关机
      const nslot = shutdownNotifySlotFor(cfg, now)
      if (nslot !== null && st.phase !== 'notified' && st.phase !== 'done') {
        const nKey = todayStr() + ' ' + min2hm(nslot)
        if (st.notifiedKey !== nKey) {
          writeShutdownState(Object.assign({}, st, {
            phase: 'notified', armedKey: key, notifiedKey: nKey,
            notifiedAt: fmtLocal(Date.now()), targetAt: min2hm(slot2Of(cfg)),
            lastResult: '还有 ' + SHUTDOWN_NOTIFY_LEAD_MIN + ' 分钟关机（' + min2hm(slot2Of(cfg))
              + '），要取消请打开哨兵插件点「取消这次关机」',
          }))
          await notifyShutdown('哨兵系统 · 即将关机',
            '还有 ' + SHUTDOWN_NOTIFY_LEAD_MIN + ' 分钟（' + min2hm(slot2Of(cfg))
            + '）电脑就会关机。要取消请打开哨兵插件点「取消这次关机」。')
          acted = true
          note = '已提前提醒'
          return { acted, note }
        }
      }

      if (slot === null) {
        // 还没到点：如果已经排好了就保持；没排就记「今天会在 HH:mm 关」
        if (st.phase !== 'armed' && st.phase !== 'notified') {
          const next = min2hm(slot2Of(cfg))
          writeShutdownState(Object.assign({}, st, {
            phase: 'armed', armedKey: todayStr() + ' ' + next,
            armedAt: fmtLocal(Date.now()),
            targetAt: next,
            lastResult: '已排好：今天 ' + next + ' 关机' + (cfg.dryRun ? '（演练模式，不真关）' : ''),
          }))
        }
        return { acted: false, note: '还没到点' }
      }

      // 到点了：真关
      //   ⚠️ 2026-10-22 01:05：判定条件放宽了。
      //      原来要求 `st.armedKey === key && st.phase === 'notified'`——
      //      意思是「必须先成功发过提前 10 分钟那条通知」才关。
      //      现在「提前提醒」和「到点执行」是**两件独立的事**：
      //        · 提前提醒那一轮没跑成（比如那几分钟 DSH 正在重启）→ 不该挡住关机
      //        · 到点了就关（这才是boss要的）
      if (st.phase !== 'done' && st.phase !== 'dryrun' && st.phase !== 'cancelled' && st.phase !== 'pending-shutdown') {
        const reason = '哨兵系统 · 定时关机（' + (cfg.dryRun ? '演练' : '已生效') + '）'
        // ⚠️⚠️⚠️ 2026-10-22 01:20 修**第二个致命 bug**（boss问的「只关一次为什么关了好几次」）：
        //
        //   原来顺序是：**先发关机命令**（doShutdown）→ **后写状态**（onceDoneDate）。
        //   而 `shutdown /s /f /t 0` 是**立刻**关机的 ⇒
        //   **进程在写状态文件之前就被杀了** ⇒ `onceDoneDate` 丢失
        //   ⇒ 重启后一看「今天还没跑过」⇒ **又关一次** ⇒ 反复开关机。
        //
        //   铁证（系统事件 1074）：00:55:38 关、00:57:49 又关，Comment 都是「演练」
        //   —— 而状态文件里 armedKey 一直是「2026-10-22 00:55」，
        //   说明**每次重启后它都以为「00:55 那次还没跑过」**。
        //
        //   ⇒ 修法：**先把「这次执行过了」记下来，再去关机**。
        //      顺序反了，「只关一次」就永远关不住。
        //
        // ⚠️ 2026-10-22 01:35 再修一处（自测抓到的）：
        //   **只有真关机才写 onceDoneDate**。
        //   演练也写的话 → 演练过一次之后 forever 都不再执行 ⇒ 演练模式没法反复测。
        //   （onceDoneDate 的意义是「这一天已经真关过了」，演练不算。）
        const _stPatch = {
          phase: cfg.dryRun ? 'dryrun' : 'shutting',
          armedKey: key,
          lastAt: fmtLocal(Date.now()),
          lastResult: cfg.dryRun
            ? '演练：到点了，只发了通知，没有真关机'
            : '已发出关机命令（' + min2hm(slot2Of(cfg)) + '）',
          lastError: '',
        }
        if (!cfg.dryRun) _stPatch.onceDoneDate = todayStr()
        writeShutdownState(Object.assign({}, st, _stPatch))
        await doShutdown(reason)
        acted = true
        note = cfg.dryRun ? '演练到点（没真关）' : '已关机'
        return { acted, note }
      }

      // ⚠️⚠️ 2026-10-22 01:05：**补关**（错过原定时刻也能关）。
      //   为什么需要：到点的判定窗口原本只有 2 分钟。
      //   那 2 分钟里 DSH 恰好在重启 / 调度器那轮卡了 → 这次关机就永远错过，
      //   而boss要的是「明天早上看是否真的关机了」——错过就等于没测成。
      //   ⇒ 过了点 30 分钟内，仍然会关。
      const over = shutdownOverdueSlotFor(cfg, now)
      if (over !== null && st.phase !== 'done' && st.phase !== 'dryrun' && st.phase !== 'cancelled' && st.phase !== 'pending-shutdown') {
        const lateMin = now.getHours() * 60 + now.getMinutes() - over
        const reason = '哨兵系统 · 定时关机（补关，晚了 ' + lateMin + ' 分钟）'
        // ⚠️ 2026-10-22 01:22：顺序同上——**先记「跑过了」，再关机**
        writeShutdownState(Object.assign({}, st, {
          phase: cfg.dryRun ? 'dryrun' : 'shutting',
          armedKey: key, onceDoneDate: todayStr(),
          lastAt: fmtLocal(Date.now()),
          lastResult: cfg.dryRun
            ? '演练（补关）：只发了通知，没有真关机'
            : '已补发关机命令（比预定晚了 ' + lateMin + ' 分钟）',
          lastError: '',
        }))
        await doShutdown(reason)
        acted = true
        note = cfg.dryRun ? '演练补关（没真关）' : '已补关'
        return { acted, note }
      }
    }

    // ── 模式二：绑定的哨兵任务跑完后，倒计时关机 ──
    const taskId = String(cfg.taskId || '').trim()
    if (!taskId) {
      writeShutdownState(Object.assign({}, st, {
        phase: 'failed', lastError: '没选要绑定哪个哨兵任务', lastAt: fmtLocal(Date.now()),
      }))
      return { acted: false, note: '没选任务' }
    }
    const freq = await shutdownFreqAllows(cfg, now)
    if (freq.error) {
      writeShutdownState(Object.assign({}, st, {
        phase: 'failed', lastError: freq.error, lastAt: fmtLocal(Date.now()),
      }))
      return { acted: false, note: freq.error }
    }
    if (!freq.run) {
      return { acted: false, note: '今天不关：' + freq.reason }
    }

    // 找这条任务**本次**的会话（按 runningSessionId 精确认，不靠标题匹配）
    const s = taskSessionState(taskId)

    // 还没找到任何会话 → 还没开始，盯着
    if (s.state === 'none' || s.state === 'unknown') {
      if (st.phase !== 'watching') {
        writeShutdownState(Object.assign({}, st, {
          phase: 'watching', watchTask: taskId,
          lastResult: '在等「' + taskId + '」跑完', lastAt: fmtLocal(Date.now()),
        }))
      }
      return { acted: false, note: '等任务跑完' }
    }

    // 正在跑 → 继续等
    if (s.state === 'running') {
      const patch = { phase: 'watching', watchTask: taskId, watchSession: s.sessionId }
      if (st.watchSession !== s.sessionId) {
        patch.lastResult = '「' + taskId + '」正在跑，等它完成'
        patch.lastAt = fmtLocal(Date.now())
        acted = true
      }
      writeShutdownState(Object.assign({}, st, patch))
      return { acted, note: '任务在跑' }
    }

    // 跑完了 → 检查倒计时
    if (s.state === 'done') {
      // ⚠️ 倒计时起点 = 「任务跑完的那一刻」，不是会话创建那一刻。
      //    任务上记着 lastDoneAt（派发器跑完时写的，2026-10-21 22:28 加）。
      //    一个任务跑 3 小时，用会话创建时刻算就差 3 小时 —— 会「一跑完就关机」。
      const doneAt = st.taskDoneAt || parseLocalStamp(taskDoneStampOf(taskId)) || s.createdAt
      const deadline = doneAt + cfg.afterMinutes * 60000
      const remain = deadline - now.getTime()

      if (remain <= 0) {
        // 倒计时到 → 关机
        const reason = '哨兵系统 · 任务完成后自动关机（' + taskId + '，演练）'
        // ⚠️ 2026-10-22 01:24：顺序同上——**先记「跑过了」，再关机**
        //   （不然真关机时进程被杀，onceDoneDate 丢失 → 重启后又关一次）
        writeShutdownState(Object.assign({}, st, {
          phase: cfg.dryRun ? 'dryrun' : 'shutting',
          watchTask: taskId, watchSession: s.sessionId, taskDoneAt: doneAt,
          onceDoneDate: todayStr(),
          lastAt: fmtLocal(Date.now()),
          lastError: '',
          lastResult: cfg.dryRun
            ? '演练：任务跑完 + 倒计时到，只发了通知，没有真关机'
            : '任务跑完 + 倒计时到，已发出关机命令',
        }))
        await doShutdown(reason)
        acted = true
        note = cfg.dryRun ? '演练到点（没真关）' : '已关机'
        return { acted, note }
      }

      // 倒计时中 → 到点前 10 分钟提醒
      const remainMin = Math.ceil(remain / 60000)
      if (remainMin <= SHUTDOWN_NOTIFY_LEAD_MIN && st.phase !== 'notified' && st.phase !== 'countdown') {
        writeShutdownState(Object.assign({}, st, {
          phase: 'notified', watchTask: taskId, watchSession: s.sessionId, taskDoneAt: doneAt,
          notifiedAt: fmtLocal(Date.now()),
          lastResult: '「' + taskId + '」已跑完，还有 ' + remainMin + ' 分钟关机',
        }))
        await notifyShutdown('哨兵系统 · 即将关机',
          '「' + taskId + '」已跑完，' + remainMin + ' 分钟后电脑会关机。要取消请打开哨兵插件点「取消关机」。')
        acted = true
        note = '已提醒'
        return { acted, note }
      }
      if (st.phase !== 'countdown') {
        writeShutdownState(Object.assign({}, st, {
          phase: 'countdown', watchTask: taskId, watchSession: s.sessionId, taskDoneAt: doneAt,
          lastResult: '「' + taskId + '」已跑完，还有 ' + remainMin + ' 分钟关机',
          lastAt: fmtLocal(Date.now()),
        }))
        acted = true
      }
      return { acted, note: '倒计时中' }
    }

    return { acted: false, note: '等待中' }
  }

  /** 模式一：今天的目标时刻（给面板显示用）。 */
  function slot2Of(cfg) {
    const at = hm2min(cfg.at)
    return at === null ? 0 : at
  }

  /**
   * 频率的中文说法（boss 2026-10-21 22:45 定的：
   * 「需要在『定时关机』前面显示几点几分将会自动关机，后面要写上频率（是一次还是每天等）」）。
   *
   * ⚠️ 必须**把频率写上去**——只写「23:00」boss看不出是每天关还是只关一次。
   */
  function shutdownFreqText(cfg) {
    const f = cfg.freq
    if (f === 'daily') return '每天'
    if (f === 'once') return '一次'
    if (f === 'workday') return '法定工作日'
    if (f === 'weekly') {
      const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
      const ws = (cfg.weekdays || []).slice().sort((a, b) => a - b)
      if (!ws.length) return '自定义（没选星期几）'
      if (ws.length === 7) return '每天'
      return ws.map((w) => names[w - 1]).join('、')
    }
    return ''
  }

  /**
   * 「下一次会在几点关机」——给按钮上那行字用。
   *
   * 返回 { time: '23:00', freqText: '每天', label: '23:00 每天自动关机' }
   */
  async function shutdownNextLabel(cfg) {
    if (!cfg.enabled) return { time: '', freqText: '', label: '' }
    if (cfg.mode === 'time') {
      if (!cfg.at) return { time: '', freqText: shutdownFreqText(cfg), label: '' }
      const freqText = shutdownFreqText(cfg)
      return {
        time: cfg.at,
        freqText,
        label: cfg.at + ' ' + freqText + '自动关机',
      }
    }
    // 模式二：不是固定时刻，显示「某任务跑完后 N 分钟」
    const freqText = shutdownFreqText(cfg)
    const label = cfg.taskId
      ? ('「' + cfg.taskId + '」跑完后 ' + cfg.afterMinutes + ' 分钟关机' + (freqText ? '（' + freqText + '）' : ''))
      : ''
    return { time: '', freqText, label }
  }

  /**
   * 'yyyy-MM-dd HH:mm:ss' → 毫秒时间戳；解析不出来返回 0。
   *
   * ⚠️ 要按**本地时区**解析：任务上的 lastDoneAt 就是本地时间写的，
   *    用 Date.parse() 会按 UTC 算 → 本地时间差 8 小时 → 倒计时差 8 小时。
   */
  function parseLocalStamp(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/)
    if (!m) return 0
    const d = new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4]), Number(m[5]), Number(m[6] || 0),
    )
    const t = d.getTime()
    return Number.isFinite(t) ? t : 0
  }

  /** 这条任务上次跑完的时刻（毫秒时间戳）；没有返回 0。 */
  function taskDoneStampOf(taskId) {
    const t = readOwnTasks().find((x) => String(x.id) === String(taskId))
    if (!t) return 0
    return parseLocalStamp(t.lastDoneAt)
  }

  /**
   * 关机功能的当前状态（界面上那个面板用）。
   *
   * ⚠️ 跟自动备份一个道理：**「开关开着」不等于「真会关」**。
   *    面板要把这几样都摆出来，boss一眼能看出：
   *      开关开没开 / 演练还是真关 / 今天会不会关 / 什么时候关 / 还有几分钟
   */
  async function shutdownStatus() {
    const cfg = readShutdownConfig()
    const st = readShutdownState()
    const now = new Date()
    const out = {
      ok: true,
      enabled: cfg.enabled,
      dryRun: cfg.dryRun,
      mode: cfg.mode,
      at: cfg.at,
      freq: cfg.freq,
      weekdays: cfg.weekdays,
      taskId: cfg.taskId,
      afterMinutes: cfg.afterMinutes,
      phase: st.phase || 'idle',
      lastResult: st.lastResult || '',
      lastError: st.lastError || '',
      lastAt: st.lastAt || '',
      todayWillRun: false,
      todayReason: '',
      remainMinutes: 0,
      // 「下一次会在几点关机 + 频率」（boss 22:45 定：按钮上要显示这个）
      nextTime: '',
      nextFreqText: '',
      nextLabel: '',
      problems: [],
    }
    // ⚠️ 2026-10-22 01:24 加：**待关机倒计时**（boss 01:16 定的「至少提前 5 分钟 + 能取消」）。
    //   界面上要能看到「还有 4 分 30 秒就关，点这里取消」——
    //   不能只在系统那个全屏提示里，插件面板上也必须有，否则boss打开插件看不到状态。
    if (st.phase === 'pending-shutdown' && st.shutdownAt) {
      const leftMs = parseLocalStamp(st.shutdownAt) - now.getTime()
      out.pendingShutdown = {
        at: st.shutdownAt,
        remainSeconds: Math.max(0, Math.round(leftMs / 1000)),
        remainMinutes: Math.max(0, Math.ceil(leftMs / 60000)),
        bufferSeconds: Number(st.bufferSeconds || SHUTDOWN_BUFFER_SEC),
      }
      out.remainMinutes = out.pendingShutdown.remainMinutes
    }
    // 先算「下次关机」标签（关着的时候是空，开了才有）
    try {
      const nl = await shutdownNextLabel(cfg)
      out.nextTime = nl.time
      out.nextFreqText = nl.freqText
      out.nextLabel = nl.label
    } catch { /* 算不出来就空着，不影响别的 */ }
    if (!cfg.enabled) {
      out.problems.push('定时关机当前是关闭状态，不会自动关机')
      return out
    }
    if (!cfg.dryRun) {
      out.problems.push('当前是「真关机」模式：到点会直接关掉电脑。'
        + '第一次建议先在演练模式跑一遍，确认通知能弹出来。')
    }
    if (cfg.mode === 'time') {
      if (!cfg.at) {
        out.problems.push('没填关机时刻')
        return out
      }
      const freq = await shutdownFreqAllows(cfg, now)
      out.todayWillRun = freq.run
      out.todayReason = freq.reason
      if (freq.error) out.problems.push(freq.error)
      // 距目标时刻还有多少分钟
      const at = hm2min(cfg.at)
      if (at !== null) {
        const nowMin = now.getHours() * 60 + now.getMinutes()
        let diff = at - nowMin
        if (diff < 0) diff += 24 * 60
        out.remainMinutes = diff
      }
    } else {
      if (!cfg.taskId) {
        out.problems.push('没选要绑定哪个哨兵任务')
        return out
      }
      const freq = await shutdownFreqAllows(cfg, now)
      out.todayWillRun = freq.run
      out.todayReason = freq.reason
      if (freq.error) out.problems.push(freq.error)
      const s = taskSessionState(cfg.taskId)
      out.taskState = s.state
      out.taskSession = s.sessionId || ''
      if (st.phase === 'countdown' || st.phase === 'notified') {
        const doneAt = Number(st.taskDoneAt || 0)
        if (doneAt) {
          const remain = doneAt + cfg.afterMinutes * 60000 - now.getTime()
          out.remainMinutes = Math.max(0, Math.ceil(remain / 60000))
        }
      }
    }
    if (st.phase === 'failed') {
      out.problems.push('上次执行失败：' + (st.lastError || '原因不明'))
    }
    return out
  }

  /**
   * 界面上要显示的哨兵任务清单（模式二用）。
   *
   * 只列哨兵自己的任务（会话型），带最近一次跑的时间和状态。
   * boss在这 29 条里挑一条绑定——boss 2026-10-21 22:03 澄清：
   * 「绑定一个哨兵任务里面的自动化任务」。
   */
  function shutdownTaskOptions() {
    const items = readOwnTasks()
    return items.map((t) => ({
      id: t.id,
      title: t.title || t.id,
      at: t.at || '',
      enabled: t.enabled !== false,
      mode: t.mode || 'daily',
      lastRunAt: t.lastRunAt || '',
      lastRunDate: t.lastRunDate || '',
      lastSessionId: t.lastSessionId || '',
      running: t.running === true,
    }))
  }

  /**
   * 自动备份的当前状态（界面上那个提醒要用）。
   *
   * 判据：
   *   · 开没开 → 全局配置里的 autoBackup 字段（缺省 = 开）
   *   · Windows 计划任务在不在、在不在跑 → 问系统
   *   · 最近一份备份什么时候的、备份了多少条 → 扫备份目录
   *
   * ⚠️ 「有开关但没计划任务」= 假绿：界面上看着开着，其实一次都没跑过。
   *    所以这两样都要查，不能只报开关状态。
   */
  async function autoBackupStatus() {
    const enabled = autoBackupEnabled()
    const out = {
      ok: true,
      enabled,
      taskName: AUTO_BACKUP_TASK_NAME,
      taskExists: false,
      taskState: '',
      taskNextRun: '',
      lastBackup: '',
      lastBackupDir: '',
      lastBackupFiles: 0,
      backupCount: 0,
      // 保留份数：boss 2026-10-21 22:55 定，从 7 份改成 **2 份**。
      // ⚠️ 这是**硬编码的第二份口径**——真正说了算的是脚本里的 KEEP 常量。
      //    改的时候两处一起改，否则面板显示 2 份、实际留 7 份（或者反过来）。
      keep: 2,
      scriptExists: false,
      problems: [],
    }
    try { out.scriptExists = existsSync(AUTO_BACKUP_SCRIPT) } catch { /* 忽略 */ }
    if (!out.scriptExists) {
      out.problems.push('备份脚本不在：' + AUTO_BACKUP_SCRIPT)
    }

    // 计划任务在不在
    try {
      const safe = AUTO_BACKUP_TASK_NAME.replace(/'/g, "''")
      const { out: o } = await ps(
        `$ErrorActionPreference='SilentlyContinue';` +
        `$t=Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue;` +
        `if($t){$i=Get-ScheduledTaskInfo -TaskName '${safe}' -ErrorAction SilentlyContinue;` +
        `Write-Output ('STATE=' + $t.State);` +
        `Write-Output ('NEXT=' + $i.NextRunTime);` +
        `Write-Output ('LAST=' + $i.LastRunTime);` +
        `Write-Output ('RESULT=' + $i.LastTaskResult)}else{Write-Output 'NONE'}`,
        15000,
      )
      const lines = String(o || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      for (const line of lines) {
        const kv = line.split('=')
        const k = kv[0]
        const v = kv.slice(1).join('=')
        if (k === 'STATE') { out.taskState = v; out.taskExists = true }
        else if (k === 'NEXT') out.taskNextRun = v
        else if (k === 'LAST') out.lastTaskRun = v
        else if (k === 'RESULT') out.lastTaskResult = v
      }
      if (!out.taskExists) {
        out.problems.push('还没建 23:00 的自动备份计划任务（开关是开的，但没有任务在跑）')
      }
    } catch (e) {
      out.problems.push('查计划任务失败：' + String(e?.message ?? e))
    }

    // 最近一份备份
    try {
      const root = join(dir, '备份', '自动备份')
      if (!existsSync(root)) {
        out.problems.push('还没有任何备份')
      } else {
        const names = readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort()
          .reverse()
        out.backupCount = names.length
        if (names.length) {
          const latest = names[0]
          const p = join(root, latest)
          out.lastBackupDir = p
          try {
            const st = statSync(p)
            out.lastBackup = fmtLocal(st.mtime)
          } catch { /* 忽略 */ }
          // 算文件数
          let n = 0
          const stack = [p]
          while (stack.length) {
            const cur = stack.pop()
            let ents = []
            try { ents = readdirSync(cur, { withFileTypes: true }) } catch { continue }
            for (const e of ents) {
              if (e.isDirectory()) stack.push(join(cur, e.name))
              else n++
            }
          }
          out.lastBackupFiles = n
          // 新鲜度：超过 30 小时算过期（每天 23:00 跑一次，允许漏一天）
          try {
            const ageH = (Date.now() - statSync(p).mtime) / 3600000
            if (ageH > 30) {
              out.problems.push('最近一份备份已经 ' + ageH.toFixed(1) + ' 小时没更新了')
            }
          } catch { /* 忽略 */ }
        }
      }
    } catch (e) {
      out.problems.push('读备份目录失败：' + String(e?.message ?? e))
    }
    return out
  }

  /**
   * 立刻备份一次（界面上「立即备份」按钮用）。
   * 走的是同一个脚本 —— 界面上点的和定时跑的，**走同一条路**，
   * 不会出现「手点的好使、自动的不行」这种两套逻辑。
   */
  async function runAutoBackupNow() {
    const py = PYTHON_GATE
    const { out, err } = await ps(
      `$ErrorActionPreference='Continue';` +
      `& '${py.replace(/'/g, "''")}' '${AUTO_BACKUP_SCRIPT.replace(/'/g, "''")}' --apply;` +
      `Write-Output ('__RC__=' + $LASTEXITCODE)`,
      180000,
    )
    const text = String(out || '') + String(err || '')
    const m = text.match(/__RC__=(\d+)/)
    const rc = m ? Number(m[1]) : -1
    return {
      ok: rc === 0,
      rc,
      output: text.replace(/__RC__=\d+/g, '').trim(),
    }
  }

  /**
   * 自动备份开关的开关动作（建/删 23:00 的计划任务）。
   *
   * 为什么要跟开关绑在一起：
   *   开关开着但计划任务没建 = 假绿（看着开着，其实一次没跑过）。
   *   所以「打开」这个动作 = 建任务，「关闭」= 删任务，两件事一起做。
   *
   * 时刻：23:00（boss 2026-10-21 定）。
   *   ⚠️ 本机 23:00 已有一条系统任务（Data Integrity Check And Scan，磁盘检查），
   *      两者不冲突（它不碰哨兵数据），但**都要跑**，
   *      所以计划任务设置里开了「错过也补跑」（StartWhenAvailable）。
   *
   * 身份：S4U（不弹窗，boss 2026-10-18 定的「定时任务不弹窗」）。
   */
  async function setAutoBackupTask(enabled) {
    const safe = AUTO_BACKUP_TASK_NAME.replace(/'/g, "''")
    if (!enabled) {
      // 删任务前先导一份原件存底（跟哨兵删任务的规矩一致：先留底再删）
      try { await backupTask(AUTO_BACKUP_TASK_NAME) } catch { /* 存不上也不挡着 */ }
      const { out } = await ps(
        `$ErrorActionPreference='SilentlyContinue';` +
        `Unregister-ScheduledTask -TaskName '${safe}' -Confirm:$false -ErrorAction SilentlyContinue;` +
        `if(Get-ScheduledTask -TaskName '${safe}' -ErrorAction SilentlyContinue){'STILL'}else{'GONE'}`,
        20000,
      )
      if (String(out || '').trim() === 'STILL') {
        throw new Error('关不掉这条计划任务，系统拒绝了')
      }
      setAutoBackup(false)
      return { enabled: false, taskRemoved: true }
    }
    // 建任务
    const cmd = `"${PYTHON_GATE}" "${AUTO_BACKUP_SCRIPT}" --apply`
    const script = `$ErrorActionPreference='Stop'
$cmdText = '${cmd.replace(/'/g, "''")}'
$newTrig = New-ScheduledTaskTrigger -Daily -At '23:00'
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$exe='C:\\Windows\\System32\\cmd.exe'
$arg='/c "' + $cmdText + '"'
$action=New-ScheduledTaskAction -Execute $exe -Argument $arg -WorkingDirectory '${dir.replace(/'/g, "''")}'
$principal=New-ScheduledTaskPrincipal -UserId '${String(config.runAs || 'Administrator')}' -LogonType S4U -RunLevel Limited
$task=New-ScheduledTask -Action $action -Trigger $newTrig -Settings $settings -Principal $principal
Register-ScheduledTask -TaskName '${safe}' -InputObject $task -Force | Out-Null
$b=(Get-ScheduledTask -TaskName '${safe}').Triggers[0].StartBoundary
Write-Output ('CREATED=' + $b)
`
    await psFile(script, 30000)
    setAutoBackup(true)
    return { enabled: true, taskCreated: true }
  }

  /**
   * 全局备用模型（最多 5 个，**严格按boss保存的顺序和位置**，不再按渠道去重）。
   *
   * ⚠️ 2026-11-22 boss原话：「备选模型的位置设置好之后就应该固定，
   *   不要每次一保存就把备选 4、5 切到 1、2 往前切，不允许这么做。」
   *   原来这里 `seenProvider` 会把同渠道的备选挤掉并前移 ⇒ 就是boss点的这个毛病。
   *   ⇒ 现在只做归一化，**一个都不删、一个都不挪**。
   */
  function globalFallbacks() {
    const c = readGlobalConfig()
    const arr = Array.isArray(c.fallbacks) ? c.fallbacks : []
    // ⚠️ 2026-11-22 14:2x boss原话：「备选模型的位置设置好之后就应该是固定位置，
    //   不要每次一保存就把备选 4、5 切到 1、2 往前切」。
    //   ⇒ 空槽位在数组里**保留为 null 占位**，不跳过、不前移；
    //     路由侧（pickRouteModel）遇到 null 直接跳过即可，位置语义不变。
    const out = []
    for (const v of arr) {
      if (out.length >= 5) break
      out.push(normalizeModelRef(v)) // null 原样保留
    }
    while (out.length < 5) out.push(null)
    return out
  }

  /**
   * 全局**主模型**（boss 2026-10-23 18:5x 定：「一个主模型，后面 5 个备用模型，全部都放在里面」）。
   *
   * ⚠️ 为什么加这个（boss的原意 + 我踩过的坑）：
   *   原来主模型**不在这个面板里** ⇒ 主模型在 DSH「设置」里改、备用链在这个面板里改，
   *   **两处分开** ⇒ 极易配错（boss 18:4x 就问「主模型在哪儿设置」）。
   *   ⇒ 现在**主模型 + 5 个备用**都在「备用模型（全局）」这一个面板里，一眼看得全。
   *
   * 【优先级】
   *   链的第一位 = **这个主模型**（如果设了）→ 任务自己配的主模型 → DSH 默认模型
   *   ⇒ 设了它，所有任务都用它当主模型（比 DSH 默认模型优先）。
   *   ⇒ 没设它（老配置）→ 行为跟以前完全一样（用 DSH 默认模型），**不改老任务的表现**。
   *
   * 存哪：跟备用链同一份 `全局配置.json`（都是全局统一、只调一次的东西）。
   */
  function globalPrimaryModel() {
    const c = readGlobalConfig()
    if (!c || !c.primary) return null
    return normalizeModelRef(c.primary)
  }

  /**
   * 429 限流的备选链：主模型 → 备选 1 → 备选 2 …
   * 限流了就等 10 秒换下一个。
   *
   * 放在这里是为了**一处实现、处处生效**（boss 2026-10-19 提的「统一规划」）：
   *   无论任务从哪条路执行（定时器、命令行、界面触发），都走这个函数。
   *
   * 备选来自全局统一配置（2026-10-20）：不再一条条单独设。
   */
  function modelChain(cfg) {
    // ⚠️⚠️ 2026-10-23 19:15：改成了**薄封装**。
    //   原来它「自己塞主模型」，在没配主模型时返回的链**整个是备用链**
    //   ⇒ 备用链第一位顶到链头、DSH 默认模型被挤后面 ⇒ 显示侧与执行侧不一致（假绿）。
    //   ⇒ 现在**链的算法只有一处**：`taskModelChain()`。
    //   这个函数只保留给「批量设主模型时预览链」这类场景用。
    const chain = []
    const push = (v) => {
      const r = normalizeModelRef(v)
      if (!r) return
      if (chain.some((x) => x.id === r.id)) return
      chain.push(r)
    }
    push(cfg && cfg.model)
    for (const f of fallbackChainOnly()) push(f)
    return chain
  }

  /**
   * 备用链（**不含主模型**）—— 给「显示链」用。
   *
   * ⚠️⚠️ 2026-10-23 19:15 修一个**真 bug**（boss 18:5x 那个改动把它暴露出来了）：
   *   `modelChain(cfg)` 在**没配主模型**时，`push(cfg.model)` 推不进去，
   *   返回的链**整个都是备用链** ⇒ 备用链的第一位顶到了链头，
   *   **DSH 默认模型被挤到后面**（实际链的第一位变成了备用链第一位）。
   *   ⇒ 显示侧说「走默认模型」，执行侧却拿备用链第一位当主模型 ⇒ **假绿**。
   *
   *   （这是 2026-10-22 01:10 修过的老问题同源：当时 `taskModelChain` 自己处理了，
   *    但 `effectiveChain` 直接复用 `modelChain` 就又露出来了。
   *    ⇒ 教训：**链的算法只能有一处**，显示侧不许另算。）
   *
   * 【为什么单独留这个函数】
   *   「主模型是谁」这件事有三层，优先级不同，必须**一处决定**：
   *     ① 全局主模型（boss 18:5x 加的，面板里第一项）
   *     ② 任务自己配的主模型
   *     ③ DSH 默认模型
   *   ⇒ 由 `taskModelChain()` 统一决定；这个函数只负责「**剩下的备用链**」。
   */
  function fallbackChainOnly() {
    return globalFallbacks()
  }

  /**
   * 交易日历状态：覆盖到哪天、还剩几天、逾没逾期。
   *
   * 「逾期」的门槛跟研究侧的「交易日历检查」**同一个口径**：覆盖不足 120 天算逾期
   * （官方一般 12 月下旬出次年安排，提前 4 个月就该续）。
   * 口径必须同源，两边各定一个数会打架。
   */
  const CAL_WARN_DAYS = 120

  function calendarState() {
    const cal = readJson(calendarFile)
    const today = new Date().toLocaleDateString('sv-SE')
    if (!cal || !Array.isArray(cal.trade_dates)) {
      return {
        ok: false,
        source: '',
        reason: '读不到交易日历（' + calendarFile + '）。',
        range: [],
        count: 0,
        isTradingDay: false,
        today,
        daysLeft: -1,
        warnDays: CAL_WARN_DAYS,
        overdue: true,
      }
    }
    const range = Array.isArray(cal.range) ? cal.range : []
    const last = String(range[1] || '')
    let daysLeft = -1
    if (last) {
      const end = new Date(last + 'T00:00:00')
      const now = new Date(today + 'T00:00:00')
      daysLeft = Math.round((end - now) / 86400000)
    }
    return {
      ok: true,
      source: String(cal.source || ''),
      updatedAt: String(cal.updated_at || ''),
      range,
      count: cal.trade_dates.length,
      isTradingDay: cal.trade_dates.indexOf(today) >= 0,
      today,
      daysLeft,
      warnDays: CAL_WARN_DAYS,
      overdue: daysLeft < CAL_WARN_DAYS,
    }
  }

  /**
   * 跑一次日历刷新（联网取数 → 落盘）。
   * 脚本失败时它自己会保留旧缓存不动（退出码 2），所以这里如实回报，不假装成功。
   */
  async function runCalendarRefresh() {
    try {
      const r = await execFileAsync(
        PYTHON_GATE,
        [calendarRefreshScript],
        { timeout: 120000, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' },
      )
      return { ok: true, output: String(r.stdout || '').trim() }
    } catch (e) {
      const out = (String(e?.stdout || '') + '\n' + String(e?.stderr || '')).trim()
      return { ok: false, output: out, code: e?.code }
    }
  }

  /**
   * 读一遍 Windows 计划任务（快路径）。
   *
   * ⚠️ 为什么不用 Get-ScheduledTask（2026-10-20 boss反馈「现行任务打开太慢」）：
   *   老办法是 PowerShell 里 Get-ScheduledTask（2.0 秒）＋逐条 Get-ScheduledTaskInfo
   *   （3.2 秒）＋每次现起 powershell.exe 的启动开销（1.8 秒）＝ 一次 6-7 秒。
   *   根因不是「查得多」，而是 Get-ScheduledTask 每调用一次就把系统里全部
   *   297 条任务的全量定义重新拉一遍，逐条查运行信息更是每条再问一次。
   *
   *   现在改走 sentinel_tasks.py：COM 的 Schedule.Service 接口，
   *   一次连接、一次遍历就全部到手。实测 0.18 秒，进程起停 0.3 秒。
   *
   * 口径完全一致（2026-10-20 逐字段比对过 27 条任务，只有 3 处差异，
   * 且都是改进不是退化）：
   *   · 频率：触发器类型 → Daily / Weekly / Monthly / Time / Logon / Boot / Event
   *     （老的 Monthly 会显示成空白，现在能正确显示「每月」）
   *   · 启用：用 Enabled 而不是 State —— 任务「正在跑」时 State 是 Running，
   *     但它可能已被停用（DshWecomBot 就是「在跑但已停用」）
   *   · 保活判定：登录/开机触发，或带重复间隔 → 不归哨兵管
   */
  async function readTasksFast() {
    const outFile = join(tmpdir(), 'dsh-sentinel-tasks-' + Date.now() + '.json')
    try {
      await execFileAsync(
        PYTHON_GATE,
        [TASKS_SCRIPT, outFile],
        { timeout: 30000, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' },
      )
      const raw = readFileSync(outFile, 'utf8')
      const rows = JSON.parse(raw)
      return Array.isArray(rows) ? rows : [rows]
    } finally {
      try { unlinkSync(outFile) } catch { /* 删不掉就让它留在临时目录，无所谓 */ }
    }
  }

  /**
   * 任务清单的短时缓存。
   *
   * 为什么加：哨兵面板一打开会同时问「任务清单」和「今天跑了几条」两个接口，
   * 两边都要读一遍计划任务。不缓存的话，同一次刷新会把系统问两遍。
   *
   * 缓存 3 秒：够把「一次页面刷新里的重复问」合并掉，
   * 又短到改完任务点「刷新」立刻能看到新状态（不会拿到过期数据）。
   */
  let taskCache = { at: 0, rows: null, pending: null }
  const TASK_CACHE_MS = 10000
  async function readTasksCached() {
    if (taskCache.rows && Date.now() - taskCache.at < TASK_CACHE_MS) return taskCache.rows
    // 2026-11-19：多个按钮/状态请求同时到达时，只查一次系统。
    if (taskCache.pending) return taskCache.pending
    taskCache.pending = readTasksFast()
      .then((rows) => {
        taskCache = { at: Date.now(), rows, pending: null }
        return rows
      })
      .catch((e) => { taskCache.pending = null; throw e })
    return taskCache.pending
  }

  /**
   * 「归哨兵管」吗？
   *
   * ⚠️ 判据在 2026-10-20 改过（boss定的「现行脚本 = 监控 DeepSeek 的所有脚本」）：
   *
   *   原来按**触发方式**判：登录/开机触发的、带重复间隔的 → 当成「长期保活」挡掉。
   *   **这是错的**——它挡掉的是「跑活的方式」，不是「归属」。
   *   实测被误挡的 7 条里，**6 条恰恰是 DSH 自己的活**：
   *     DshPhoneProxy（手机远程·传达室）、DshWecomBot（手机远程·企微机器人）、
   *     TouzhenWorkbench_AutoStart / TouzhenWorkbench_Guard_15min（工作台）、
   *     TouzhenDashboardKeepAlive（看板保活）、
   *     TouzhenOptMonitor_Guard / TouzhenOptMonitor_Logon（期权监控）
   *   这些都是boss自己的活，监控页却一条都看不见。
   *
   *   现在按**归属**判：只要是「我们的活」就显示，不管它是到点跑一次、
   *   登录时起、还是每 5 分钟保活。
   *   真正要挡的只有**外部软件自己的**（Adobe、Edge、NVIDIA、WPS、QQ浏览器、BrowserSkill）。
   *
   * 另注：软件自带任务的挡法仍然要靠**名字名单**——
   *   它们的触发器五花八门（「每天一次」「事件触发」都有），光看触发方式挡不住
   *   （2026-10-20 换快路径时踩过一次，混进来两条）。
   */
  function isOursTask(row) {
    if (EXCLUDE_NAMES.includes(row.id)) return false               // 外部软件自己的
    // ⚠️ 2026-10-20 补：现在读**所有文件夹**的任务了（boss说会在「研究」文件夹里建任务），
    //    微软系统那 94 条也一起读进来了。
    //
    //    挡法**双保险**（boss看到 98 条混进来后要求修的）：
    //      ① 路径黑名单：已知的系统/第三方前缀一律挡
    //      ② 根目录以外、又不在这份「我们自己建的文件夹」名单里的 → 也挡
    //
    //    为什么要 ②：光靠 ① 是黑名单，微软将来换个文件夹名就漏一条进来。
    //    ② 是白名单兜底——**只有根目录 + 我们明确登记过的文件夹**才算数。
    //    boss在「研究」文件夹里建任务，只要那个文件夹在名单里就能显示。
    const folder = String(row.folder || '')
    if (!folder) return true                                       // 根目录的老规矩
    if (/^\\(Microsoft|Windows|QuarkUpdaterUser|Agent Activation Runtime)/i.test(folder)) return false
    // 白名单：我们自己建的文件夹（在「哨兵系统\监控文件夹.json」里登记）
    if (!ourFolders().has(folder.replace(/^\\/, ''))) return false
    return true
  }

  /**
   * 我们自己建的计划任务文件夹名单。
   *
   * 为什么要有这个（2026-10-20 boss看到 98 条混进来后要求）：
   *   改成递归读所有文件夹之后，微软系统那 94 条也读进来了。
   *   只靠「路径黑名单」不保险——微软改个文件夹名就漏一条。
   *   所以加一份**白名单**：只有这里登记过的文件夹（非根目录）才显示。
   *
   * boss在 Windows 计划任务里新建了「研究」之类的文件夹后，
   *   把文件夹名加进 `哨兵系统\监控文件夹.json` 就能被监控到。
   *
   * 格式：{ "folders": ["研究", "期权监控"] }   ← 写文件夹名，不带反斜杠
   */
  const OUR_FOLDER_FILE = () => join(dir, '监控文件夹.json')
  function ourFolders() {
    try {
      const d = readJson(OUR_FOLDER_FILE())
      const arr = (d && Array.isArray(d.folders)) ? d.folders : []
      return new Set(arr.map((x) => String(x).replace(/^\\/, '').replace(/\\+$/, '')))
    } catch {
      return new Set()
    }
  }

  /**
   * 「这条 Windows 计划任务是不是某个哨兵任务留下的分身？」
   *
   * ⚠️ boss 2026-10-22 23:50 定的（排查报告第五节的显示层误导）：
   *   现行脚本页里混着一堆哨兵任务的名字，**看着像哨兵任务表被搬进来了**。
   *   真因：那些是**哨兵任务在 Windows 侧留下的分身**（今天为了省模型调用／防双写，
   *   先后把 6 条任务搬成 Windows 计划任务；后来因撞 F1 规矩回滚，
   *   **只停用没删**，分身就留在 Windows 里了）。
   *
   * 【判据必须是「跑的是同一个脚本」，不是「名字像」】
   *   ⚠️ 为什么不能用名字匹配：
   *     实测两个反例（10-22 23:50 查实）：
   *       · 哨兵「夜间做梦·记忆沉淀」 vs Windows「GBrain 夜间做梦记忆沉淀」
   *         —— 名字不完全一样，但**跑的是同一个脚本** ⇒ 真是分身。
   *       · 哨兵「哨兵系统·每日巡检」 vs Windows「哨兵系统·自动备份」
   *         —— 名字都带「哨兵系统·」，但**跑的是两个不同的脚本** ⇒ 不是分身。
   *     按名字判会把后者也当成分身（假阳性）；按脚本判才准。
   *
   * 【怎么取哨兵侧要跑的脚本】
   *   哨兵任务清单里存的是**提示词**，命令写在提示词正文的代码块里
   *   （「在目录 X 下执行这条命令：``` 路径 ```」）。
   *   ⇒ 从提示词里**抽出脚本文件名**，跟 Windows 侧的动作参数比对。
   *
   * @returns {{isTwin:boolean, twinOf:string, twinEnabled:boolean, twinAt:string}}
   *   twinOf = 哨兵侧那条任务的名字（没找到就是空串）
   */
  function detectTwin(row, opts) {
    // ⚠️⚠️ 2026-10-23 20:00 加 `opts.onlyEnabled`（boss 19:44 问出来的真 bug）：
    //   **已停用的哨兵任务不再算分身。**
    //   起因：`TouzhenOptionsDataDaily_Backup`（Windows 侧，启用中）
    //     跑的是 `研究看板\workbench\update_options.bat` —— 也就是**期权监控项目自己的活**（刷新期权数据）。
    //     但哨兵侧的「期权数据日更」跑的是**同一个脚本**，而那条哨兵任务
    //     **2026-10-22 已被boss拍板停用**（Windows 侧留了备份腿）。
    //   ⇒ 原来只要「文件名撞上」就算分身 ⇒ **把一条常驻项目的活误杀了**。
    //   ⇒ 正确口径：**哨兵任务还启用着** ⇒ 它才是真分身；
    //      哨兵任务已停用 ⇒ Windows 侧那条是**自己的活**，该显示。
    //   ⚠️ 但「双跑闸门」那边**仍然要算已停用的**（双跑隐患要连停用的也报出来），
    //      所以做成参数，不是一刀切。
    const onlyEnabled = !!(opts && opts.onlyEnabled)
    const empty = { isTwin: false, twinOf: '', twinEnabled: false, twinAt: '' }
    try {
      const own = readOwnTasks()
      if (!own.length) return empty
      // Windows 侧这条任务的动作（命令行拼起来）
      const winCmd = String(row.cmd || '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (!winCmd) return empty
      // ⚠️ 2026-10-22 23:59：Windows 侧的动作可能是**一个 .bat 包着 .py**
      //   （例：今日项目进度清单 → daily_progress_list_runner.bat 里调 daily_progress_list_20261021.py）。
      //   只比 .bat 的文件名会漏掉这种「套娃」的分身
      //   ⇒ 把 .bat 里的内容也读出来，一并当成候选脚本名。
      const winFiles = new Set()
      const pushFile = (f) => {
        const base = String(f || '').split(/[\\/]/).pop().toLowerCase()
        if (base && base.length >= 5 && /\.(bat|cmd|py|ps1)$/.test(base)) winFiles.add(base)
      }
      for (const m of winCmd.match(/[^"\s]+\.(?:bat|cmd|py|ps1)/g) || []) pushFile(m)
      // .bat 里面提到的脚本也算（套娃情况）
      for (const wf of Array.from(winFiles)) {
        if (!/\.(bat|cmd)$/.test(wf)) continue
        try {
          // ⚠️ 2026-10-22 23:59 第四个坑：
          //   原来用 `replace(/^.*["']?/, '')` 想去掉前面的引号，
          //   但 `.*` 是**贪婪**的 ⇒ 把**整条路径都吃掉了**（abs 变成空串），
          //   于是 .bat 永远读不到 ⇒ 套娃的分身认不出来。
          //   → 只去掉首尾的引号，别动路径本身。
          const abs = winCmd.match(new RegExp('[^"\\s]*' + wf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))?.[0] || ''
          const clean = abs.replace(/^["']|["']$/g, '')
          if (!clean || !clean.includes(':')) continue
          const txt = readFileSync(clean, 'utf8')
          for (const m of txt.match(/[\w\u4e00-\u9fa5\-. ]+\.(?:py|bat|cmd|ps1)/g) || []) {
            pushFile(m.trim())
          }
        } catch { /* 读不到就跳过，不报错 */ }
      }
      if (!winFiles.size) return empty
      for (const t of own) {
        // ⚠️ 2026-10-23 20:00：**已停用的哨兵任务不算分身**（详见 detectTwin 开头的说明）
        if (onlyEnabled && t.enabled === false) continue
        // 哨兵侧要跑的脚本：从提示词里的代码块抽出来
        const prompt = String(t.prompt || '')
        const blocks = prompt.match(/```[a-z]*\r?\n([\s\S]*?)```/g) || []
        for (const blk of blocks) {
          const inner = blk.replace(/```[a-z]*\r?\n?/g, '').replace(/```/g, '').trim()
          if (!inner) continue
          // ⚠️ 2026-10-22 23:58 踩过坑：
          //   原来用 `[\w一-龥\-.\\\/]+` 这个字符类，**反斜杠在正则里被吃掉**，
          //   抽出来的是一整串路径（`...scriptsgbrain_health_runner.bat`），
          //   跟 Windows 侧带斜杠的命令行比不中 ⇒ 一条分身都认不出。
          //   → 改成「取最后一个 / 或 \ 之后的部分」，不写正则里的反斜杠。
          //
          // ⚠️ 2026-10-22 23:59 第二个坑：
          //   哨兵侧提示词里写的命令**常常是短名**（`python sched_daily_check.py`），
          //   Windows 侧是**全路径**（`...workbench\sched_daily_check.py`）。
          //   → 只比**文件名**（最后一段），不比整条路径。
          const files = inner.split(/[\r\n]+/)
          for (const line of files) {
            const cleaned = String(line).trim().replace(/^["'`]+|["'`]+$/g, '')
            if (!cleaned) continue
            // ⚠️ 2026-10-22 23:59 第三个坑：
            //   哨兵侧常写**短名 + 解释器**（`python sched_daily_check.py`），
            //   整行没有路径分隔符 ⇒ 原来「取最后一段」把**整行**当成了文件名
            //   （`python sched_daily_check.py`），跟 Windows 侧的
            //   `sched_daily_check.py` 比不中 ⇒ 漏认。
            //   → 改成：**扫出整行里所有像文件名的片段**，逐个比。
            const cands = cleaned.match(/[\w\u4e00-\u9fa5\-.]+\.(?:bat|cmd|py|ps1)/gi) || []
            for (const cand of cands) {
              const base = String(cand).split(/[\\/]/).pop().toLowerCase()
              if (!base || base.length < 5) continue
              // ⚠️ 2026-10-22 23:59 第五个坑：
              //   两边的写法可能一长一短（哨兵侧 `...daily_progress_list_20261021.py`、
              //   Windows 侧 .bat 里 `daily_progress_list_20261021.py`）。
              //   → 比分**文件名**（最后一段），不比整条路径。
              const baseNoExt = base.replace(/\.(bat|cmd|py|ps1)$/, '')
              let hit = winFiles.has(base)
              if (!hit) {
                // 再比一次：把 Windows 侧候选也去扩展名
                for (const wf of winFiles) {
                  if (wf.replace(/\.(bat|cmd|py|ps1)$/, '') === baseNoExt) { hit = true; break }
                }
              }
              if (hit) {
                return {
                  isTwin: true,
                  twinOf: String(t.id || t.title || ''),
                  twinEnabled: t.enabled !== false,
                  twinAt: String(t.at || ''),
                }
              }
            }
          }
        }
      }
    } catch { /* 认不出来就当不是分身，不报错 */ }
    return empty
  }

  /**
   * 这条 Windows 计划任务，是不是**我们常用项目**的活？
   *
   * ⚠️ 2026-10-23 11:20 加（boss 11:15 定的口径）：
   *   「这一页应该是监控我们**常驻项目**脚本的活，而不是任务，任务是在哨兵任务里面监控的。
   *     我们常驻的项目就像你说的研究工作台、数据库、期权监控、数据远控这些，
   *     基本上每天聊天对话就是围绕这些展开的」
   *   ⇒ 这一页 = **常用项目**的活；哨兵任务 ＋ 哨兵内务都不该在这儿。
   *
   * 【判据一：工作目录在 DSH 注册的工作区里 ⇒ 常用项目 ⇒ 留】
   *   「哪些是常用项目」**不靠我手搓名单** —— 直接读 DSH 自己的工作区注册表
   *   （`~/.dsh/storages/workspace.json`）。那个表就是「boss每天在聊哪些项目」的
   *   客观记录：会话挂在这个工作区下，就说明这个项目在用。
   *   实测（2026-10-23 11:2x）：研究 97 会话、管理 87、生活事情 2、default 1。
   *   ⚠️ 为什么用 DSH 的表而不是自己数聊天记录：
   *     ① 它**自动跟着boss的用法变**（新开一个工作区，这页自动认）；
   *     ② 它是**结构化**的（路径精确），比数日志里的关键词准。
   *
   * 【判据二：哨兵系统自己的目录 ⇒ 内部零件 ⇒ 拿掉】
   *   哨兵系统根目录 = 插件自己的 dir（`<WORKSPACE_ROOT>\管理\哨兵系统`）。
   *   工作目录**或脚本路径**在这个目录底下 ⇒ 哨兵内务（自动备份、巡检、
   *   渠道限流记账、向量库备份…）⇒ 拿掉。
   *   ⚠️ 必须用**真实路径前缀**比对，不能用简单 includes
   *     （`管理\哨兵系统` 会误伤 `管理\哨兵系统备份`）。
   *   ⚠️ 这条例外是**必须的**：`管理` 本身是个注册工作区，
   *     哨兵系统目录正好在它里面 —— 不额外排除的话，哨兵内务会被当成「常用项目」留下。
   *
   * 【判据三：哨兵任务（及其在 Windows 侧的分身）⇒ 拿掉】
   *   哨兵任务存在 `哨兵任务.json` 里，**不经过 Windows 计划任务**；
   *   它在 Windows 侧留下的分身 → 同样拿掉（启用停用都拿掉）。
   *   这是boss 10-20 就纠正过的：「现行脚本既然是只监控脚本，
   *   那么会话型任务怎么放进来了？」
   */
  /**
   * 这些脚本是**「内部组件自己的运维活」**，不属于任何业务项目
   * ⇒ 「现行脚本」页只放**常驻项目**的活（boss 11:15/11:38 口径），这些要拿掉。
   *
   * ⚠️ 2026-10-23 17:15 加（boss截图圈出来的）：
   *   boss圈了 `DSH·凭据体检` 和 `GBrain 向量库每日正规备份` 两条，问「为什么还有任务混进来」。
   *   这两条的性质：
   *   · `DSH·凭据体检` → 跑 `管理\scripts\dsh_cookie_guard_20261022.cmd`
   *     治的是 **DSH 桌面端启动崩溃**（cookie 攒到 71 颗撑破 16KB 请求头）⇒ **DSH 系统自身的运维**；
   *   · `GBrain 向量库每日正规备份` → 跑 `管理\gbrain-rag\gbrain_backup_runner.bat`
   *     是 **gbrain-rag 这个内部组件的备份** ⇒ **管理系统内务**。
   *   它们都不是「某个业务项目在跑的活」，而是**系统/组件在维护自己**。
   *
   * 【为什么不能用目录判据】
   *   · 耗时那两条（`耗时快照自动抢救`／`耗时预测回填与校准`）工作目录也是 `<WORKSPACE_ROOT>\管理`，
   *     跑的管理 scripts —— 但**boss 11:38 亲口确认它们算常驻项目、要留着**。
   *   ⇒ 只能**精确到脚本**（名单），不能按目录一刀切。
   *
   * 【名单怎么维护】
   *   新增内部组件的运维活时，往这里加一行；boss说「这个要留着」就删掉对应行。
   *   判据是**文件名**（不含路径）⇒ 改名就会漏，改名时要同步。
   */
  const INTERNAL_OPS_SCRIPTS = new Set([
    // DSH 桌面端自身的运维（凭据体检/清理，治启动崩溃）
    'dsh_cookie_guard_20261022.cmd',
    'check_dsh_cookies_20261022.py',
    // gbrain-rag 这个内部组件的备份
    'gbrain_backup_runner.bat',
    'gbrain_backup_daily.py',
    // gbrain-rag 的其他内部体检/维护
    'gbrain_health_runner.bat',
  ])

  /**
   * 这条 Windows 计划任务，是不是**「内部组件自己的运维活」**？
   * （命中 INTERNAL_OPS_SCRIPTS 名单 → 不属于常驻项目 → 这一页不显示）
   */
  function isInternalOpsScript(row) {
    const cmd = String(row.cmd || '')
    // 命令行里所有像文件名的片段（.bat/.cmd/.py/.ps1）
    const files = cmd.match(/[\w.\-一-龥]+\.(?:bat|cmd|py|ps1)/gi) || []
    for (const f of files) {
      const base = String(f).split(/[\\/]/).pop().toLowerCase()
      if (INTERNAL_OPS_SCRIPTS.has(base)) return true
    }
    // .bat 里再套一层（gbrain_backup_runner.bat → gbrain_backup_daily.py）
    for (const f of files) {
      const base = String(f).split(/[\\/]/).pop().toLowerCase()
      if (!/\.(bat|cmd)$/.test(base)) continue
      const abs = cmd.match(new RegExp('[^"\\s]*' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))?.[0] || ''
      const clean = abs.replace(/^["']|["']$/g, '')
      if (!clean || !clean.includes(':')) continue
      try {
        const txt = readFileSync(clean, 'utf8')
        for (const m of txt.match(/[\w.\-一-龥]+\.(?:py|bat|cmd|ps1)/gi) || []) {
          const inner = String(m).split(/[\\/]/).pop().toLowerCase()
          if (INTERNAL_OPS_SCRIPTS.has(inner)) return true
        }
      } catch { /* 读不到就跳过 */ }
    }
    return false
  }

  function isCommonProject(row) {
    // 判据三：哨兵任务分身 → 拿掉
    // ⚠️ 2026-10-23 20:00：**只认启用中的**哨兵任务（已停用的不算分身）
    //   —— 已停用的哨兵任务，它的脚本在 Windows 侧可能是**这个项目自己的活**
    //   （例：TouzhenOptionsDataDaily_Backup 跑 update_options.bat = 期权数据刷新，
    //     而哨兵侧「期权数据日更」已停用）⇒ 原来误杀了一条常驻项目的活。
    if (detectTwin(row, { onlyEnabled: true }).isTwin) return false
    // 判据二：哨兵系统内务 → 拿掉
    if (isSentinelInternal(row)) return false
    // 判据二之二：**内部组件自己的运维活** → 拿掉（boss 17:15 截图圈的）
    //   ⚠️ 精确到**脚本文件名**，不按目录 —— 否则会误伤「耗时」那两条
    //      （boss 11:38 确认它们算常驻项目、要留着）。
    if (isInternalOpsScript(row)) return false
    // 判据一：工作目录在 DSH 注册的工作区里 → 常用项目 → 留
    // ⚠️ 同样要**统一斜杠方向**（DSH 的工作区表里是 `<WORKSPACE_ROOT>\管理`，
    //    Windows 计划任务的工作目录也是反斜杠，但插件 config 里的路径可能是正斜杠）
    const norm = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
    const wd = norm(row.workdir)
    if (!wd) return false
    for (const w of listWorkspaces()) {
      const wp = norm(w.path)
      if (!wp) continue
      if (wd === wp || wd.startsWith(wp + '/')) return true
    }
    return false
  }

  /**
   * 这条 Windows 计划任务，是不是**哨兵系统自己的内务**？
   *
   * ⚠️ 2026-10-23 11:20 加（boss 11:15 定的口径）：
   *   「这一页应该是监控我们**常驻项目**脚本的活，而不是任务」
   *   ⇒ 哨兵系统**自己的零件**（自动备份、渠道限流记账、凭据体检…）
   *     也不该出现在「现行脚本」页 —— 它们归「哨兵任务」页管。
   *
   * 【判据：工作目录 / 脚本路径在哨兵系统根目录底下】
   *   哨兵系统根目录 = 插件自己的 dir（`<WORKSPACE_ROOT>\管理\哨兵系统`）。
   *   · 工作目录在这个目录底下 → 内务
   *   · 脚本路径在这个目录底下 → 内务（工作目录在别处、但跑的是哨兵自己的脚本）
   *
   * ⚠️ 必须是**真实路径前缀**比对，不能用简单 includes：
   *   `<WORKSPACE_ROOT>\管理\哨兵系统` 和 `<WORKSPACE_ROOT>\管理\哨兵系统备份` 前缀一样，
   *   includes 会把后者也误伤。
   */
  function isSentinelInternal(row) {
    const root = String(dir || '').replace(/[\\/]+$/, '').toLowerCase()
    if (!root) return false
    // ⚠️⚠️ 2026-10-23 12:00 修一个**真 bug**：**斜杠方向不一致** ⇒ 路径比对全部失效。
    //   · 插件配置 `dir`（cordis.patch.yml）写的是**正斜杠** `<WORKSPACE_ROOT>/管理/哨兵系统`
    //   · Windows 计划任务的工作目录是**反斜杠** `<WORKSPACE_ROOT>\管理\哨兵系统`
    //   两者字符串直接比**永远不相等** ⇒ 「哨兵内务」一条都识别不出来。
    //   （靠接口加诊断字段抓到的：12 条全显示 内部=False。）
    //   → 统一成**正斜杠**再比。
    const norm = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
    const rootN = norm(root)
    const under = (p) => {
      const s = norm(p)
      if (!s || !rootN) return false
      return s === rootN || s.startsWith(rootN + '/')
    }
    if (under(row.workdir)) return true
    // 脚本路径：从命令行里抽出所有带盘符的路径，逐个判
    const cmd = String(row.cmd || '')
    const paths = cmd.match(/[a-z]:[\\/][^"']*/g) || []
    for (const p of paths) {
      if (under(p.replace(/[\\/]+$/, ''))) return true
    }
    return false
  }

  /** 列出可编辑的任务（从系统实时读，不是从总账读）。 */
  async function listEditable() {
    // 走快路径（见 readTasksFast 的说明）：原来这条要 6-7 秒，现在 0.3 秒。
    let all
    try {
      all = await readTasksCached()
    } catch (e) {
      // ⚠️ 读不到就报错，绝不返回空清单（2026-10-19 修过一次的老问题）：
      //    之前这里 `if (!out) return []`，PowerShell 一旦出错，
      //    接口就安静地回「0 条任务」，界面上是一片空白，
      //    人根本看不出是坏了还是真没有任务。
      throw new Error('读任务清单失败：' + String(e?.message ?? e))
    }
    const rows = all.filter(isOursTask)
    // ⚠️⚠️ 2026-10-23 11:20：**「现行脚本」页只放常驻项目的活**（boss定的口径）。
    //
    //   boss 2026-10-23 11:15 原话：
    //   「这一页应该是监控我们常驻项目脚本的活，而不是任务，任务是在哨兵任务里面监控的。
    //     我们常驻的项目就像你说的研究工作台、数据库、期权监控、数据远控这些，
    //     基本上每天聊天对话就是围绕这些展开的」
    //
    //   【这一页该有的】＝ 我们**常驻项目**自己的活：
    //     研究看板/工作台、研究数据库、期权监控、手机远程（数据远控）、
    //     管理的耗时数据集等。
    //   【这一页不该有的】＝ ① 哨兵**任务**（那是「哨兵任务」页的活）
    //                      ② 哨兵系统**自己的内务**（自动备份、巡检、凭据体检…）
    //
    //   【我前两轮错在哪（记下来，别再犯）】
    //     第一轮：查出 8 条分身 → 给它们加「哨兵分身」徽章标注清楚
    //            ⇒ 那是给 bug 打补丁，不是修 bug（一个任务在两页同时出现，boss照样困惑）。
    //     第二轮：把已停用的分身拿掉了，但**自己加了一条例外**
    //            「启用的分身保留 + 标双跑风险」
    //            ⇒ **那条例外是我自己加的规则，不是boss的**。boss 11:15 的口径把它推翻了。
    //     第三轮（本轮）：两类**一律拿掉** —— 这一页放的是常驻项目的活，不是任务。
    //
    //   【判据用「工作目录 / 脚本路径」，不靠名字猜】
    //     · 哨兵系统的根目录 = 插件自己的 dir（`<WORKSPACE_ROOT>\管理\哨兵系统`）
    //     · 工作目录或脚本路径**在这个目录底下** ⇒ 哨兵内务 ⇒ 拿掉
    //     · 其余（研究看板 / 研究数据库 / 期权监控 / 手机远程 / 管理 scripts …）⇒ 常驻项目 ⇒ 留着
    //     ⚠️ 比对必须是**真实路径前缀**（规范化后判子路径），
    //        不能用简单 includes（`管理\哨兵系统` 会误伤 `管理\哨兵系统备份`）。
    const keptRows = []
    const droppedTasks = []
    for (const row of rows) {
      // 职责：这条任务是干什么的（boss 2026-10-20 定的「要写清楚这个任务是干什么的」）
      //   数据来自研究监控页的 TASK_CN（权威表，64 条），带哨兵侧的显式修正表
      const cn = taskCnName(row.id)
      row.cnName = cn || row.id
      row.role = taskRole(row.id, cn)
      // 认分身：这条 Windows 计划任务，是不是某个**启用中的**哨兵任务在 Windows 侧留下的分身？
      // ⚠️ 2026-10-23 20:00：只认启用中的（已停用的哨兵任务，它的脚本可能是这个项目自己的活）
      const twin = detectTwin(row, { onlyEnabled: true })
      row.isTwin = twin.isTwin
      row.twinOf = twin.twinOf
      row.twinEnabled = twin.twinEnabled
      row.twinAt = twin.twinAt
      // ★ 唯一的准入判据：**这是不是我们常用项目的活**（boss 2026-10-23 11:15 定的口径）
      //   isCommonProject() 内部含三条：
      //     ① 哨兵任务分身 → 拿掉
      //     ② 哨兵系统内务（哨兵系统目录下）→ 拿掉
      //     ③ 工作目录在 DSH 注册的工作区里 → 留（常用项目）
      //   ⚠️ 哨兵任务**本体**根本不在 Windows 计划任务里（它存在 哨兵任务.json），
      //      所以这一页从头到尾就没有「哨兵任务」，只有它们在 Windows 侧的分身。
      if (!isCommonProject(row)) {
        droppedTasks.push({
          id: row.id,
          twinOf: twin.isTwin ? twin.twinOf : '',
          why: twin.isTwin ? '哨兵任务分身' : (isSentinelInternal(row) ? '哨兵系统内务' : '不在常用工作区'),
        })
        continue
      }
      // 关联会话（boss 2026-10-20 提的：「如果有关联会话的话，也要显示出来」）
      row.sessions = taskSessions(row.id, cn)
      // 保活类没有固定时刻，标出来（界面上「下次运行」那列会显示 —）
      // ⚠️ 必须在删 _rep 之前算，否则重复间隔的判定就丢了
      row.keepAlive = (row.kind === 'Logon' || row.kind === 'Boot' || !!row._rep)
      delete row._comType
      delete row._rep
      keptRows.push(row)
    }
    rows.length = 0
    rows.push(...keptRows)

    /**
     * ⚠️ 这里**不再**把哨兵任务（会话型）并进这个列表（2026-10-20 boss纠正）。
     *
     * 原来我把 23 条哨兵任务也并进来，结果「现行脚本」页里混着一堆「会话型」任务，
     * boss原话：「现行脚本既然是只监控脚本，那么会话型任务怎么放进来了？」
     *
     * 两个页签的定位是**分开的**，不该混：
     *   · 现行脚本 = 只监控 **Windows 计划任务**（跑脚本/命令，不开会话）
     *   · 哨兵任务 = 只显示 **会话型任务**（到点开新会话跑提示词）
     *
     * 想看会话型任务，去「哨兵任务」页签；两边各有各的清单接口，互不掺和。
     */

    /**
     * 排序（boss 2026-10-20 定的四条规则）：
     *   ① 运行中的任务：置顶
     *   ② 运行完但没查看的：置顶（在①之后）
     *   ③ 已查看的：往后排
     *   ④ 待运行的：以定义的时间排序（只看时间，不看年月）
     *
     * 「运行完」= 今天跑过。
     * 「没查看」= **boss还没点进这次执行产生的那个会话**（boss 2026-10-20 原话：
     *   「每个任务执行完之后，应该有关联对话，要点进相关的新会话当中去，才算看过了」）。
     *   ⚠️ 所以「未查看」只对**有会话**的任务成立：
     *     · 哨兵任务（每次执行开一个新会话）→ 有会话，可以判
     *     · Windows 计划任务（跑脚本，不开会话）→ 没有会话可点，判不了
     *       —— 硬判成「未查看」的话，它会天天霸占置顶，永远挪不下去。
     *      所以这类任务一律按第 ④ 条（按时间）排。
     *
     * 第 ④ 条只看时分不看年月：所以排序键取「时:分」来比，
     * 跨月、跨年的任务也按同一套规则排。
     */
    const seen = readSeenMap()
    const today = todayStr()
    for (const row of rows) {
      const ranToday = String(row.lastRunFull || '').slice(0, 10) === today
      const seenAt = String(seen[row.id] || '')
      const seenToday = seenAt.slice(0, 10) === today
      // 只有「有会话可点」的任务才参与第 ② ③ 条
      const hasSession = row.kind === 'Sentinel' || !!row.sessionId
      row.ranToday = ranToday
      row.seen = seenToday
      row.hasSession = hasSession
      // 分组号：数字小的排前面
      //   0 = 运行中
      //   1 = 跑完了没看
      //   2 = 看过了
      //   3 = 待运行（今天没跑过）
      if (row.running) row.group = 0
      else if (hasSession && ranToday && !seenToday) row.group = 1
      else if (hasSession && seenToday) row.group = 2
      else row.group = 3
      // 排序用的时间键：只看时:分（第 ④ 条口径）
      const m = String(row.nextRunFull || '').match(/(\d{2}):(\d{2})$/)
      row.sortTime = m ? Number(m[1]) * 60 + Number(m[2]) : 99999
    }
    rows.sort((a, b) => {
      if (a.group !== b.group) return a.group - b.group
      if (a.sortTime !== b.sortTime) return a.sortTime - b.sortTime
      return String(a.id).localeCompare(String(b.id))
    })

    /**
     * boss打开面板 = 看到了这些任务 → 记成「已看」。
     *
     * ⚠️ 这里**不做**「打开面板就算看过」的自动记账（2026-10-20 boss否掉了这个理解）：
     *   boss原话：「每个任务执行完之后，应该有关联对话，要点进相关的新会话当中去，
     *   才算看过了」。所以「看过」= **点进了那次执行产生的会话**，
     *   打开面板本身不算。
     */

    // 把模型配置并进来：主模型、备选链、备选链的执行顺序说明
    const cfgs = listTaskConfigs()
    const gfb = globalFallbacks()
    for (const row of rows) {
      const c = cfgs[row.id] || {}
      // ⚠️ 2026-10-23 19:15：链的算法**只有一处**（taskModelChain），
      //   这里不再自己用 modelChain() 算一遍（那会把备用链第一位顶到链头）。
      const chain = taskModelChain({ id: row.id })
      row.model = c.model ? (normalizeModelRef(c.model) || {}).label || '' : ''
      row.modelProvider = c.model ? (normalizeModelRef(c.model) || {}).provider || '' : ''
      // 备选链是全局统一的，所有任务共用同一份
      row.fallbacks = gfb.map((x) => (x ? x.label : ''))
      row.modelChain = chain.map((x) => x.label)
      // ⚠️ 2026-10-22 00:50 加：把「这条任务实际会用哪个模型」显式说出来。
      //   起因：boss反馈「备用的模型没起作用」——查出来是**模型链没接进派发流程**，
      //   而界面上**看不出任何异常**（看着配了、其实没接）⇒ 典型的假绿。
      //   现在：usingDefault=true 就表示「这条走的是 DSH 默认模型，没走主模型」。
      const eff = effectiveChain(row.id)
      row.effectiveChain = eff.chain
      row.usingDefaultModel = eff.usingDefault
      row.defaultModelLabel = eff.defaultModel
      row.primaryModelLabel = eff.primaryLabel
      // ⚠️ 2026-10-23 18:5x：告诉前端「这条用的是全局主模型」（boss定的「主模型+5备用放一处」）
      row.globalPrimaryLabel = eff.globalPrimaryLabel
      row.hasFallbacks = eff.hasFallbacks
    }

    // 顺手把「存底记录」也带上：读一次目录就够，不必点开时再查。
    // 读不到不影响清单本身，存底那块留空即可（不拿错误拦住整个页面）。
    //
    // ⚠️ 用 Node 直接读目录，不用 PowerShell（2026-10-20 改）：
    //    这活儿就是「列个文件名 + 改时间」，为此现起一个 powershell.exe
    //    要付 1.8 秒的启动开销——比读目录本身贵 10 倍。
    try {
      const names = readdirSync(editLogDir).filter((n) => n.endsWith('.xml'))
      const all = names
        .map((n) => {
          let ms = 0
          try { ms = statSync(join(editLogDir, n)).mtimeMs } catch { return null }
          return { file: n, at: fmtLocal(ms) }
        })
        .filter(Boolean)
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, 200)
      for (const row of rows) {
        row.backups = all.filter((b) => b.file.indexOf(row.id) >= 0).slice(0, 20)
      }
    } catch {
      for (const row of rows) row.backups = []
    }

    return rows
  }

  /**
   * 读运行历史 —— 走**常驻 PowerShell 服务**（2026-10-20 boss：「一起搬」）。
   *
   * 为什么常驻（这一条走了三轮才走对）：
   *   ① 原来用 Get-WinEvent：474 条要 18 秒，加不加 StartTime 过滤都一样慢。
   *      不是数据多，是 cmdlet 本身的开销。
   *   ② 换成 .NET 的 EventLogReader：同样的数据只要 318 毫秒（快 50 倍）。
   *      但**每次查询都要现起一个 powershell.exe**，启动要 1.8 秒——
   *      启动开销成了大头，总耗时 2.2 秒。
   *   ③ 现在：起**一个常驻的 PowerShell 进程**（sentinel_history.ps1），
   *      启动一次（0.5 秒）就一直活着，之后每次查询写一行命令进去、
   *      等它吐一行 JSON。实测：首次 289 毫秒，第二次 81 毫秒。
   *
   * ⚠️ 服务脚本必须**纯 ASCII**（2026-10-20 踩到）：
   *    PowerShell 5 用 -File 跑含中文的脚本时，会按 ANSI 解析，
   *    中文字符串被截断 → 整段语法报错（`-$days` 被截成 `-days`）。
   *    加 BOM 也不行。所以脚本里一句中文都没有。
   */
  const historyService = { proc: null, busy: false }

  async function getHistoryService() {
    if (historyService.proc && !historyService.proc.killed) return historyService.proc
    const { spawn } = await import('node:child_process')
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HISTORY_SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    )
    // 服务死了就清掉，下次调用重新起
    proc.on('exit', () => { if (historyService.proc === proc) historyService.proc = null })
    proc.on('error', () => { if (historyService.proc === proc) historyService.proc = null })
    historyService.proc = proc
    return proc
  }

  async function runHistoryOnce(days, filterId) {
    const d = Math.min(Math.max(Number(days) || 3, 1), 14)
    const payload = { op: 'history', days: d }
    if (filterId) payload.task = String(filterId)
    let out
    try {
      const proc = await getHistoryService()
      out = await new Promise((resolve, reject) => {
        let buf = ''
        let done = false
        const cleanup = () => {
          clearTimeout(timer)
          proc.stdout.off('data', onData)
          proc.off('exit', onExit)
          proc.off('error', onExit)
        }
        const finish = (error, value) => {
          if (done) return
          done = true
          cleanup()
          if (error) reject(error); else resolve(value)
        }
        const timer = setTimeout(() => {
          finish(new Error('读运行历史超时'))
          try { proc.kill() } catch { /* 下次会重起 */ }
        }, 20000)
        const onExit = () => finish(new Error('读运行历史失败：服务进程退出了'))
        const onData = (chunk) => {
          buf += chunk.toString('utf8')
          const nl = buf.indexOf('\n')
          if (nl >= 0) finish(null, buf.slice(0, nl))
        }
        proc.stdout.on('data', onData)
        proc.once('exit', onExit)
        proc.once('error', onExit)
        proc.stdin.write(JSON.stringify(payload) + '\n', (e) => {
          if (e) finish(e)
        })
      })
    } catch (e) {
      throw new Error('读运行历史失败：' + String(e?.message ?? e))
    }
    if (!out) throw new Error('读运行历史失败：系统日志没返回内容')
    let data
    try { data = JSON.parse(out) } catch {
      throw new Error('读运行历史失败：返回内容不是合法 JSON')
    }
    if (!data || data.ok !== true) {
      throw new Error('读运行历史失败：' + String(data?.error ?? '服务返回异常'))
    }
    const rows = Array.isArray(data.rows) ? data.rows : [data.rows]
    return filterId ? rows.filter((r) => r && r.task === filterId) : rows
  }

  // 2026-11-19：同一个常驻服务一次只处理一条请求，避免并发拿到对方结果；
  // 失败也释放队列，超时/退出监听全部移除。
  historyService.queue = Promise.resolve()
  function runHistory(days, filterId) {
    const next = historyService.queue.then(
      () => runHistoryOnce(days, filterId),
      () => runHistoryOnce(days, filterId),
    )
    historyService.queue = next.catch(() => {})
    return next
  }

  // 所有路由登记在同一个 effect 里。
  //
  // 为什么必须这么写（2026-10-19 踩坑）：
  //   webServer.register() 返回一个「移除器」，丢掉它等于路由永不过期。
  //   于是停用插件再启用，新实例注册同名路由就撞车
  //   （duplicate exact route "/api/sentinel/status"），插件再也装不进去，
  //   只能重启 DSH。ctx.effect 会在插件停用时自动把这些移除器一并执行。
  /**
   * 可选的时间模式 —— 只放**已有权威数据源**能支撑的模式。
   *
   * boss要的是四种：正常日期 / 农历阴历 / 法定节假日 / A股交易日。
   * 现在只有两种能上：
   *   daily     每天        —— 系统原生，稳
   *   trade     A股交易日  —— 读现成日历（每年自动续期，真实数据）
   * 农历与法定节假日**暂时不给**：这台机器上没有任何权威数据源
   * （chinesecalendar / lunar_python 等农历库都没装，法定节假日年度安排也没抓到）。
   * 在没有数据的情况下给出这两个选项，等于「看着能选、实际按猜的跑」——
   * 该跑没跑是静默失败，比功能缺失危险得多。
   * 等补上数据源再开，届时代码里加一条 MODES 即可。
   */
  const MODES = [
    { id: 'daily', name: '每天', hint: '每天都跑', ready: true },
    { id: 'trade', name: 'A 股交易日', hint: '只在交易日跑（周一至周五且非法定休市）', ready: true },
    // ⚠️⚠️ 2026-12-02 修（boss报「所有任务定义时间频率出问题」的一条）：
    //   原来这里写 `ready:false`「暂无权威数据源，暂不可选」——
    //   **跟事实不符**：农历换算走的是本地库 lunarcalendar（实测已安装可跑，
    //   sentinel_daymodes.check_lunar 有完整判据，2026-02-17 正月初一 等样例全对）。
    //   ⇒ 结果是界面把一档**能用**的功能灰掉不让选，boss以为「没有这个选项」。
    //   现在改成可用，并把口径写清楚（本地算、不联网、只认平月）。
    { id: 'lunar', name: '农历（生日）', hint: '按农历几月几号跑（每年一次，公历日期每年都不一样）。本地算，不用联网', ready: true },
    // 法定节假日：已支持联网拉取（boss 2026-10-19 要求）。
    // 但只在真的拉到清单时才允许建任务；拉不到时前端会拦住并说明。
    { id: 'holiday', name: '法定节假日', hint: '需联网拉取放假安排，拉不到会拦着不建', ready: true },
    // ⚠️ 2026-10-22 加：「按月选日」（每月 1 号 / 每季 1 号 / 每年 1 月 1 日）
    //   boss 15:25 原话：「财务数据是每季度才更新一次的…每个月1号更新一次就行」
    //   纯本地计算、不用联网 → 跟 daily 一样稳。
    // ⚠️ 2026-11-06 加：多一个**选填的年份** —— 填了 = 只跑那一年（一次性），不填 = 每年都跑。
    { id: 'monthly', name: '按月选日（几月几号）', hint: '每月 1 号 / 每季 1 号 / 每年 1 月 1 日。填年份=只跑那一年。不用联网', ready: true },
    // ⚠️ 2026-10-24 加：「指定某一天」（只那一天跑一次）
    //   纯本地计算、不用联网 → 跟 daily 一样稳。
    { id: 'ondate', name: '指定某一天', hint: '就那一天跑一次（如「10 月 30 日回看验证」）。不用联网', ready: true },
    // ⚠️ 2026-10-24 补齐：下面两档后端一直缺，前端只能靠兜底列表显示。
    //   （补之前：接口返回的列表会把前端的兜底列表**整个替掉** ⇒ 这两档在
    //    「编辑已有任务」时可能选不到。）
    { id: 'once', name: '只做 1 次', hint: '只跑一次，跑完就不再排（仍留在清单里标「已跑完」）', ready: true },
    { id: 'weekly', name: '自定义（星期几）', hint: '按勾选的星期几跑。不用联网', ready: true },
    // ⚠️ 2026-12-02 加：「每隔 N 天」（boss原话「没有间隔多少天执行一次」）
    //   判据走锚点：(今天 - 算起那天) 能被 N 整除 ⇒ 跑。错过的节点不补（跟按月选日同口径）。
    { id: 'everyndays', name: '每隔 N 天', hint: '从「算起那天」起每 N 天跑一次（如每 3 天、每 10 天）。错过不补，下一个节点照常', ready: true },
  ]

  /**
   * 一条任务的完整详情：配置、运行情况、原件、存底历史、最近执行记录。
   * 点开某一行时用它。
   */
  async function taskDetail(id) {
    const name = String(id || '').trim()
    if (!name) throw new Error('缺任务名')
    const safe = name.replace(/'/g, "''")
    const script = String.raw`$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$t=Get-ScheduledTask -TaskName '__NAME__'
$i=Get-ScheduledTaskInfo -TaskName '__NAME__'
if(-not $i){ $i=Get-ScheduledTaskInfo -TaskName '__NAME__' -ErrorAction SilentlyContinue }
if(-not $t){ Write-Output '{"found":false}'; exit }
$a=@($t.Actions)[0]
$tr=@($t.Triggers)[0]
$at=''
$kind='触发型'
if($tr){
  $kind=$tr.CimClass.CimClassName -replace 'MSFT_Task','' -replace 'Trigger',''
  if($tr.StartBoundary){ $at=([datetime]$tr.StartBoundary).ToString('HH:mm') }
}
$lr=''; if($i -and $i.LastRunTime -and $i.LastRunTime.Year -gt 2000){ $lr=$i.LastRunTime.ToString('yyyy-MM-dd HH:mm:ss') }
$nr=''; if($i -and $i.NextRunTime -and $i.NextRunTime.Year -gt 2000){ $nr=$i.NextRunTime.ToString('yyyy-MM-dd HH:mm:ss') }
$obj=[pscustomobject]@{
  found=$true; id='__NAME__'; state=[string]$t.State; enabled=($t.State -ne 'Disabled')
  kind=$kind; at=$at; cmd=[string]($a.Execute + ' ' + $a.Arguments).Trim()
  workdir=[string]$a.WorkingDirectory; logon=[string]$t.Principal.LogonType
  runlevel=[string]$t.Principal.RunLevel; user=[string]$t.Principal.UserId
  lastRun=$lr; nextRun=$nr; lastResult=[string]$i.LastTaskResult
  actionCount=@($t.Actions).Count
}
$obj | ConvertTo-Json -Depth 3 -Compress
`
      // ⚠️ 用 replaceAll：JS 的 String.replace 只换**第一处**匹配，
      //   而这段脚本里 __NAME__ 出现三次（取任务、取信息、回填 id），
      //   只换第一处的结果是：查得到任务，但回显的名字还是占位符本身
      //   （2026-10-19 实测：详情页显示「任务名 __NAME__」）。
      .replaceAll('__NAME__', safe)

    const { out } = await ps(script, 25000)
    if (!out) throw new Error('读任务详情失败：系统没返回内容')
    let info
    try {
      info = JSON.parse(out)
    } catch {
      throw new Error('读任务详情失败：返回内容不是合法 JSON')
    }
    if (!info || !info.found) return { found: false, id: name }

    // 原件：任务当前定义的 XML
    let xml = ''
    try {
      const r = await ps(`Export-ScheduledTask -TaskName '${safe}'`, 20000)
      xml = r.out || ''
    } catch { xml = '' }

    // 存底历史：编辑留痕目录里这个任务名开头的文件
    let backups = []
    try {
      const files = await ps(
        `Get-ChildItem -LiteralPath '${editLogDir.replace(/'/g, "''")}' -Filter '*.xml' -ErrorAction SilentlyContinue |` +
        ` Where-Object { $_.Name -like '*__NAME__*' } | Sort-Object LastWriteTime -Descending |` +
        ` Select-Object -First 20 | ForEach-Object { $_.Name + '|' + $_.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss') }`
          .replaceAll('__NAME__', safe),
        20000,
      )
      backups = String(files.out || '').split('\n').filter(Boolean).map((line) => {
        const [n, t] = line.split('|')
        return { file: n, at: t || '' }
      })
    } catch { backups = [] }

    // 最近执行记录（这条任务自己的）
    let history = []
    try {
      history = await runHistory(3, name)
    } catch { history = [] }

    return { ...info, xml, backups, history }
  }

  /**
   * 建一条哨兵任务（**界面接口和 schedule_create 桥接层共用**）。
   *
   * ⛔ 为什么要抽成函数（2026-10-24 boss第 ③ 条拍板后）：
   *   「我们在创建的时候，就应该直接走『哨兵』的任务。」
   *   ⇒ AI 调 `schedule_create` 时，实际建出来的必须是**跟界面上建的一模一样**的任务。
   *   ⇒ 如果两边各写一套，迟早出现「界面上建的能跑、AI 建的跑不了」这种两套口径。
   *
   * @param {Object} payload {title, prompt, at, mode, runKind, weekdays, months, monthDays, onDate, cwd, fromScript, model}
   * @param {Object} [opts] {existingIds: string[]} 已有的任务名（判重）
   * @returns {Object} 建好的任务对象
   * @throws {Error} 参数不对 / 同名 / 日历读不到
   */
  async function createOwnSentinelTask(payload, opts) {
    const p = payload || {}
    const nm = String(p.title || '').trim()
    const prompt = String(p.prompt || '').trim()
    if (!nm) throw new Error('任务名不能空')
    if (!prompt) throw new Error('提示词不能空')
    // ⚠️ 乱码任务名/提示词直接拒收（根因见 looksLikeMojibake 注释）。
    if (looksLikeMojibake(nm) || looksLikeMojibake(prompt)) {
      throw new Error('任务名或提示词是乱码（中文变成了问号），已拒绝。'
        + '多半是用 PowerShell/命令行建任务时没按 UTF-8 发。')
    }
    const sched = normalizeSchedule(p)
    if (sched.error) throw new Error(sched.error)
    // 日期模式要**真的判得了**才让建：
    //   「看着能选、实际按猜的跑」比功能缺失危险得多——
    //   该跑没跑是静默失败，界面上一点都看不出来。
    if (sched.mode === 'holiday') {
      let h = null
      try { h = await holidayList(new Date().getFullYear(), false) } catch { h = null }
      if (!h || !h.ok) {
        throw new Error('法定节假日清单还没拿到，暂时不能建这个模式。请点上面的「重新算一次」')
      }
    }
    if (sched.mode === 'trade') {
      const cal = readJson(calendarFile)
      const days = cal && Array.isArray(cal.trade_dates) ? cal.trade_dates : []
      if (!days.length) {
        throw new Error('A股交易日历读不到，暂时不能建这个模式。请点上面的「现在重算」')
      }
    }
    const items = readOwnTasks()
    if (items.some((t) => t.id === nm)) {
      throw new Error('已经有同名任务了：' + nm)
    }
    // ⚠️ 2026-11-30 方案 A（boss拍板）：关键任务强制 needsCatchUp=true，
    //   哪怕建任务时点没过、哪怕跑完了一次，也永远保持「需要补跑」状态，
    //   由派发循环里的「关键任务跨天补漏」逻辑兜底（只要 lastRunDate 不是今天就补）。
    // ⚠️ 2026-11-06 16:06 boss拍板：**建之前先查重**。
    //   病根（今天一天撞出三组）：光靠「同名不许建」挡不住 ——
    //   重复的那些任务**名字不一样，但活是一样**（同一个脚本、同一时刻）。
    //   ⇒ 硬重复（同时刻 + 同脚本）**拒绝创建**；软相似（标题像）不拦，但要让调用方知道。
    const dupCheck = findSimilarTasks({
      title: nm, prompt, at: String(sched.at || p.at || '').trim(),
      times: Array.isArray(sched.times) ? sched.times : [],
      cwd: String(p.cwd || ''),
    }, items)
    if (dupCheck.hard.length) {
      throw new Error(
        '已经有几乎一样的任务在跑，先别重复建：\n'
        + describeSimilar(dupCheck).map((x) => '  · ' + x).join('\n')
        + '\n（判断依据：同一时刻 + 跑同一个脚本）\n'
        + '如果确实要建：换个任务名、或换个时刻、或改成跑不同的脚本。')
    }
    // ⚠️ 2026-11-20 新增：根据 cwd 解析工作区，用于显式记录 workspace 字段
    const rawCwd = String(p.cwd || ownTaskCwd)
    const ws = resolveWorkspaceFor(rawCwd)
    const CRITICAL_TASK_IDS = ['SentinelDailyCheck', 'SessionReviewNightly', 'TouzhenMorningStageA', 'TouzhenMorningStageC']
    const isCritical = CRITICAL_TASK_IDS.includes(nm) || CRITICAL_TASK_IDS.includes(String(p.cn_name || '').trim())
    const atMin = hm2min(sched.at)
    const nowMinNow = new Date().getHours() * 60 + new Date().getMinutes()
    const normalCatchUp = (sched.runKind === 'daily' && atMin !== null && nowMinNow >= atMin)
    const t = {
      id: nm,
      title: nm,
      prompt,
      at: sched.at,
      runKind: sched.runKind,
      mode: sched.mode,
      timeFrom: sched.timeFrom,
      timeTo: sched.timeTo,
      intervalMinutes: sched.intervalMinutes,
      skipLunch: sched.skipLunch,
      // ⚠️ 2026-11-19 新增：times 数组（一条任务自定义多个时间点）
      times: Array.isArray(sched.times) ? sched.times : [],
      // 日期模式各自要的字段（2026-10-21 23:15 加）
      //   ⚠️ 之前漏了 → 建出来的工作日/农历任务**没存下勾选的日子**，
      //      界面上显示「自定义（没选星期几）」、判据也永远判不出来。
      weekdays: Array.isArray(sched.weekdays) ? sched.weekdays : [],
      // 「按月选日」两个维度（2026-10-22 加）：几月 + 几号
      months: Array.isArray(sched.months) ? sched.months : [],
      monthDays: Array.isArray(sched.monthDays) ? sched.monthDays : [],
      // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
      year: sched.year || '',
      lunarMonth: sched.lunarMonth || 0,
      lunarDay: sched.lunarDay || 0,
      // ⚠️ 2026-10-24 加：「指定某一天」存哪一天
      onDate: sched.onDate || '',
      // ⚠️ 2026-12-02 加：「每隔 N 天」的两个字段（N + 算起那天）
      everyDays: sched.mode === 'everyndays' ? Number(sched.everyDays || 0) : 0,
      anchorDate: sched.mode === 'everyndays' ? String(sched.anchorDate || '') : '',
      enabled: p.enabled !== false,
      // ⚠️ 2026-11-11 新增：once 模式的 kind 分类
      kind: (sched.mode === 'once' && sched.kind) ? sched.kind : '',
      cwd: rawCwd,
      // ⚠️ 2026-11-20 新增：显式记录所属工作区（一级目录名：研究/管理/生活事情），
      //   用于列表筛选、统计、新建表单默认回填；展示时仍用 workspaceNameOf(t.cwd) 兜底。
      workspace: ws ? (ws.title || ws.path) : '',
      fromScript: String(p.fromScript || ''),
      // ⚠️ 2026-11-21 加：这条任务的结果推到哪一档通道（p0/p1/p2…，空＝不推）
      // ⚠️ 2026-11-30 改：支持多选（pushChannels 数组），兼容旧的 pushChannel 字符串。
      pushChannel: normalizeChannelName(p.pushChannel),
      pushChannels: Array.isArray(p.pushChannels)
        ? p.pushChannels.map(normalizeChannelName).filter(Boolean)
        : (p.pushChannel ? [normalizeChannelName(p.pushChannel)].filter(Boolean) : []),
      // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
      pushSummary: !!p.pushSummary,  // 默认 false（不选＝只推「任务名，任务已完成」）
      pushDetail: !!p.pushDetail,
      createdAt: fmtLocal(Date.now()),
      lastRunDate: '',
      lastRunAt: '',
      lastSessionId: '',
      // ⚠️ 建任务时今天的那个点已经过了 → 标记要补跑（boss 2026-10-20 踩到）。
      // ⚠️⚠️ 2026-11-30 方案 A（boss拍板）：关键任务强制 needsCatchUp=true，
      //   哪怕建任务时点没过、哪怕跑完了一次，也永远保持「需要补跑」状态，
      //   由派发循环里的「关键任务跨天补漏」逻辑兜底（只要 lastRunDate 不是今天就补）。
      needsCatchUp: isCritical ? true : normalCatchUp,
    }
    items.push(t)
    // 2026-10-21（并发覆盖修复）：新增走 additions 显式声明，
    //   不靠「内存里有、磁盘上没有」推断（那正是 11:39 事故的根因）
    // ⚠️ 2026-10-24 11:5x：标上「这是boss在界面上改的」（闸门判据）
    global.__sentinelWriteSource = 'ui'
    try {
      writeOwnTasks(items, { additions: [t] })
    } finally {
      global.__sentinelWriteSource = ''
    }
    // 模型（boss 2026-10-20：模型只在哨兵任务里配）
    if (p.model) {
      const m = await resolveModelRef(p.model)
      writeTaskConfig(nm, {
        id: nm,
        model: m
          ? { id: m.id, provider: m.provider, providerName: m.providerName,
              model: m.model, name: m.name, label: m.label }
          : '',
        updatedAt: new Date().toISOString(),
      })
    }
    // 软相似：附在返回对象上 ⇒ 界面和桥接层都能告诉调用方「可能跟谁撞了」
    try { t.similarTasks = dupCheck.soft.map((x) => x.id) } catch { /* 忽略 */ }
    return t
  }

  ctx.effect(() => {
    const disposers = []

    // ⚠️⚠️ 2026-10-24：**「新建任务默认走哨兵」闸门（boss拍板第 ② 条）**
    //
    //   规矩：新建任务默认走哨兵模式，不许再用 DSH 原生定时器。
    //
    //   **为什么必须有这道闸门（真实事故，不是设想）**：
    //     10-24 实测发现 DSH 原生 schedule.json 里躺着一条**活跃的**定时任务
    //     （每周五 20:00「上海公开活动」），而哨兵 32 条任务里**没有它**、
    //     哨兵基线里**也没有它** ⇒ **它在跑，但巡检看不见它**。
    //     根因：**原生那条路是通的**（AI 的 schedule_create 工具直接走它），
    //     而哨兵侧**一个拦截点都没有**。
    //
    //   **为什么用 guard 而不是 restrict/waterfall**：
    //     DSH 官方插件开发文档写明三档强度——restrict 只能减工具、
    //     guard 只能否决、waterfall 能改写；「越强的机制，越要保住别人贡献的东西」。
    //     ⇒ 用 **guard**：单调否决（不管谁先注册都拦得住）、只否决不改写、副作用最小。
    //
    //   **拦什么 / 放行什么**（口径写在 sentinel_route_guard.js 里，判据集中一处）：
    //     拦：schedule_create（新建）、schedule_update（改）
    //     放行：schedule_list（只读查询）、schedule_delete（清原生残留）
    //
    //   ⛔ **闸门挂不上不许拖垮插件** —— 挂不上就退化成「只能靠巡检发现」，
    //      绝不能让整个哨兵系统起不来。
    try {
      const toolsSvc = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null
      if (toolsSvc && typeof toolsSvc.guard === 'function') {
        const guard = makeGuard({
          // ⚠️ 2026-10-24 19:2x：把 tools 服务给 guard ——
          //   它要靠它分辨「这个 schedule_create 是不是哨兵自己的」
          //   （桥接层注册的工具同名 ⇒ 不分辨的话 guard 会把我们自己的也拦掉）。
          toolsSvc,
          onBlock: (info) => {
            try {
              const lg = (typeof ctx.get === 'function' ? ctx.get('logger') : null) || ctx.logger
              if (lg && typeof lg.warn === 'function') {
                lg.warn('[哨兵路由闸门] 已拦截原生定时器工具调用：' + info.toolName)
              }
            } catch { /* 留痕失败不拖垮拦截 */ }
          },
        })
        const disposeGuard = toolsSvc.guard(guard)
        if (typeof disposeGuard === 'function') disposers.push(disposeGuard)
      } else if (typeof ctx.logger !== 'undefined' && ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn('[哨兵路由闸门] 挂不上（tools 服务没有 guard 方法）——原生建任务这条路暂时没拦')
      }
    } catch (e) {
      try {
        const lg = (typeof ctx.get === 'function' ? ctx.get('logger') : null) || ctx.logger
        if (lg && typeof lg.warn === 'function') {
          lg.warn('[哨兵路由闸门] 挂载异常（不影响其它功能）：' + String(e && e.message ? e.message : e))
        }
      } catch { /* 连留痕都失败就算了 */ }
    }

    // ⚠️⚠️ 2026-10-24：**「schedule_create 接哨兵」桥接层**（boss第 ③ 条拍板）
    //
    //   boss原话：
    //     「我们之前让你把自动化任务从官方插件接到我们自己默认的『哨兵』里面。
    //       你不要再走之前的方案去修改官方文件了……
    //       所以，你应该想另外一条路：**我们在创建的时候，就应该直接走『哨兵』的任务**，
    //       而不是想着去修改官方的。」
    //
    //   **这一层做什么**：
    //     在**哨兵插件自己这层**注册一个**同名**工具 `schedule_create`，
    //     让 AI 调「建定时器」这个动作时，**实际建出来的是哨兵任务**。
    //     ⇒ AI 的调用习惯一个字不用改，但建出来的东西**落在哨兵任务表里**
    //       ⇒ 有记录、能巡检、跑没跑成看得到（原生那套不记这些）。
    //
    //   **⛔ 不修改官方任何文件**：app.asar 一个字节不动。
    //     DSH 的工具注册规则（查 dsh-tools 源码查实）：
    //       · 同一层同名 ⇒ 抛错「already registered」
    //       · **不同层同名 ⇒ 后注册的覆盖先注册的**（`inherited.set(name, definition)`）
    //     ⇒ 所以必须在**哨兵插件自己的 fiber 层**注册（用 `ctx.tools.register`），
    //       **不能**用 `ctx.inject(['schedule'], ...)` —— 那会进到官方那一层（同层 ⇒ 失败）。
    //       （这个坑是 19:2x 实测踩到的：第一次用 inject，工具描述还是官方原版。）
    //
    //   **⚠️ 两层防护的关系**：
    //     · 这一层（覆盖）＝ 「创建时直接走哨兵」（boss要的**正门**）
    //     · guard 那层（否决）＝ 兜底（万一覆盖没成功，至少拦住不让它漏进原生）
    //     ⇒ 两层都在，互为备份。
    //     ⚠️ **但它们会互相打架**（同名）⇒ guard 必须放行「哨兵自己的那个」
    //       （见 sentinel_route_guard.js 的 isSentinelBridgeTool）。
    //
    //   **⛔ 挂不上不许拖垮插件**：覆盖失败（同名冲突等）就只留 guard，
    //      绝不因为它让整个哨兵系统起不来。
    // ⛔ 2026-10-24 19:2x：guard 与桥接层**会互相打架** ——
    //   guard 拦的是「工具名 schedule_create」，
    //   而桥接层注册的工具**也叫 schedule_create** ⇒ guard 会把**我们自己的工具**也拦掉！
    //   ⇒ 必须让 guard **只拦「不是哨兵自己的那个」**。
    //   判据：看工具的**描述**——哨兵桥接层的描述里含「哨兵系统」三个字。
    //   （工具注册表拿不到"注册者"，但拿得到定义；描述是最可靠的区分标志。）
    let bridgeRegistered = false
    let bridgeError = ''
    let schemaAccepted = false
    let bridgeAgents = 0
    // ⚠️ 2026-11-06 13:0x：注册失败明细（**声明提前**——writeBridgeState 在它之前定义，
    //   在里面引用会踩 TDZ 报错）。用途：别再让"注册失败"被空 catch 静默吞掉。
    const bridgeFailures = []
    // ⚠️⚠️ 2026-10-28 21:5x：把「状态写盘」抽成函数（原是一段一次性代码）。
    //   病根：`agent/created` 钩子里注册成功后没法回写状态 ⇒
    //   `桥接层状态.json` 永远停在插件启动那一刻的结论 ⇒ 界面长期显示假红。
    //   ⇒ 现在任何时候都能重算并落盘（启动时、每次新 agent 注册后、探针调用时）。
    const writeBridgeState = () => {
      try {
        writeFileSync(join(dir, '桥接层状态.json'), JSON.stringify({
          checkedAt: fmtLocal(Date.now()),
          version: SENTINEL_VERSION,
          schemaAccepted: schemaAccepted,
          bridgeRegistered: bridgeRegistered,
          bridgeAgents: bridgeAgents,
          bridgeError: bridgeError,
          note: 'true = 「schedule_create」已被哨兵接管（建任务直接落哨兵）'
            + '；false = 没接管成功（此时只剩 guard 兜底：拦下原生建任务）'
            + '｜⚠️ 2026-10-28：此文件历史上只在插件启动时写一次，'
            + '而启动那一刻往往还没有 agent ⇒ 长期显示「没接管」的**假阴性**；'
            + '现改为每次新 agent 注册后 / 每次查探针时重写。'
            + '真实判据请看 `/api/sentinel/bridge-selftest` 的 agentWithSentinel 字段。',
          // ⚠️ 2026-11-06 13:0x：**失败明细也写进来**（别再靠猜为什么注册不上）。
          ...(Array.isArray(bridgeFailures) && bridgeFailures.length
            ? { bridgeFailures: bridgeFailures.slice(-10) }
            : {}),
        }, null, 2) + '\n', 'utf8')
      } catch { /* 状态文件写不上不影响功能 */ }
    }
    try {
      // ⚠️⚠️ 2026-10-24 19:2x **改**：注册层改对了。
      //
      //   **第一次为什么没成功（实测，不是猜）**：
      //     第一次写成 `ctx.inject(['schedule'], (scheduleCtx) => { scheduleCtx.tools.register(...) })`
      //     ⇒ 那个回调跑在**「schedule 服务解析出来」的那一层** ——
      //       也就是**官方 tool-schedule 插件注册工具的那一层** ⇒ **同层同名** ⇒ 抛错「already registered」
      //       ⇒ 覆盖失败，退回成 guard 拦截（能拦住，但工具描述还是官方原版）。
      //
      //   **正确做法**：在**哨兵插件自己的 fiber 层**注册 ——
      //     即用 `ctx.tools.register(...)`（本插件 ctx 自己的 tools 视图）。
      //     DSH 的规则：同层同名失败、**不同层同名后注册覆盖先注册** ⇒ 不同层才能覆盖。
      //
      //   ⚠️ 仍然**不改官方任何文件**（app.asar 一个字节不动）——
      //     用的全是 DSH 官方**提供的插件 API**。
      try {
        const toolsSvc = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null
        if (toolsSvc && typeof toolsSvc.register === 'function') {
          // ⚠️⚠️ 2026-10-24 20:3x：**先用临时名字真注册一次**（自证 schema 合法）。
          //   为什么不能只靠"注册 schedule_create 成功与否"来判断：
          //     若失败，**分不清是 schema 不合法还是同名冲突** ⇒ 又要靠重启试错。
          //   ⇒ 先用一次性名字注册：成功 = schema 合法（说明问题不在 schema）；
          //      失败 = 把 DSH 的原话错误带回来（不用重启就能看到）。
          let disposeProbe = null
          try {
            disposeProbe = toolsSvc.register({
              name: '__sentinel_schema_probe__',
              description: '哨兵桥接层 · schema 自检用的一次性工具（注册完立刻注销）',
              parameters: { title: { type: 'string', required: true, description: 'x' } },
              output: { schema: CREATE_OUTPUT_SCHEMA, render: (_a, v) => renderCreateResult(v) },
              async execute() { return { ok: true, text: 'probe' } },
            })
            schemaAccepted = true
          } catch (e) {
            bridgeError = 'schema 不合法：' + String(e && e.message ? e.message : e)
          } finally {
            if (typeof disposeProbe === 'function') { try { disposeProbe() } catch { /* 注销失败无害 */ } }
          }
          if (!schemaAccepted) {
            // schema 都不合法 ⇒ 别再试注册 schedule_create（必然也失败）
            throw new Error(bridgeError)
          }
          // ⚠️⚠️⚠️ 2026-10-24 21:4x **改：注册到 agent 层**（不是全局层）。
          //
          //   **为什么全局层不行（21:4x 实测定论，查 DSH 源码查实）**：
          //     · 官方 `tool-schedule` 把工具注册在 **agent 层**（每个 agent 一份）；
          //     · DSH 的查找规则（`dsh-tools` 的 `view(scope)`）：
          //       inherited（全局＋祖先层）先填，**然后 agent 自己那层最后覆盖**；
          //     · ⇒ 我在全局层注册同名工具 ⇒ **被 agent 层压住** ⇒
          //       全局视图里看到哨兵那个、agent 视图里看到官方那个 ⇒
          //       **真正执行时跑的是官方的** ⇒ 建到了原生定时器那边（漏网）。
          //     ⇒ 实测 21:4x：真调一次 `schedule_create` ⇒ 哨兵没多、原生多了一条 active。
          //
          //   **正解**：在**每个 agent 的 ctx** 上注册（`agent.ctx.tools.register`），
          //     跟官方同一个层 ⇒ **agent 层最后覆盖** ⇒ 哨兵那个赢。
          //
          //   **怎么做到**：DSH 有 `agent/created` 事件（官方团队插件就这么用）。
          //     ⇒ 监听它 ⇒ 对新 agent 往它的 ctx 注册一次。
          const bridgeToolDefinition = {
            name: 'schedule_create',
            description:
              '创建一条定时任务（哨兵系统）。\n'
              + '⚠️ 这条任务落在**哨兵系统**里，不是 DSH 原生定时器：\n'
              + '   跑没跑成、成没成功、错在哪，都能查得到（原生那套不记这些）。\n'
              + '可用时间条件：**daily**（每天几点）或 **weekly**（每周哪几天几点）。\n'
              + '不支持 after_seconds / every_seconds / at / cron —— '
              + '哨兵只有「每天几点」「每周哪几天几点」「区间」「间隔」「按月几号」「指定某一天」。',
            parameters: CREATE_PARAMETERS,
            output: {
              // ⚠️ 2026-10-24 20:1x：schema 根**必须是 object** ——
              //   写 `{ type: 'json' }` 会被 DSH 的注册器拒收（"unsupported JSON schema"），
              //   ⇒ 注册失败 ⇒ 覆盖没生效（工具描述还是官方原版）。
              //   详见 sentinel_schedule_bridge.js 里的说明。
              schema: CREATE_OUTPUT_SCHEMA,
              render: (_args, value) => renderCreateResult(value),
            },
            presentCall: (args) => ({ card: 'generic', kind: 'other', title: 'Create reminder' }),
          }
          // 注册函数：给一个 ctx（agent 的 ctx）注册一次
          // ⚠️⚠️ 2026-11-06 13:0x **重写**：cwd 取法整个换掉 + 注册位置自检。
          //
          //   **cwd 旧写法为什么必然错**（DSH 源码查实，不是猜）：
          //     · `targetCtx.meta.cwd` —— `meta.cwd` 是**建会话时的参数**
          //       （`sessions.create(id,{meta:{cwd}})`），只在建会话那一刻存在；
          //       **agent ctx 上从来没有 meta 这个字段**（DSH 报 "cannot get property meta without inject"）。
          //     · 往工具定义上挂 `_cwd` —— DSH 的 `tools.register` 会把用户定义
          //       **重新包装**成标准 tool 对象，**只保留白名单字段**
          //       （name/description/parameters/output/deferLoading/timeoutMs/presentCall…），
          //       自造的 `_cwd` 键**当场被丢掉** ⇒ execute 里 `this._cwd` 恒为 undefined。
          //
          //   **cwd 正解（execute 时现取，不做注册时快照）**：
          //     ⚠️⚠️ 13:1x 再踩了一次坑：**注册时闭包捕获 cwd 是错的**——
          //       插件启动时注册的 agent，其 cwd 是**那一刻**的；
          //       会话之后 cd / 换工作区，闭包里的值**不会更新** ⇒ 捕获到的是旧目录。
          //       ⇒ 必须**在 execute 里现取**（DSH 传进来的 exec.agent 就是当下的调用方）。
          //     取值顺序：
          //     ① `exec.agent.session.header.cwd` —— 实测（2026-11-06 读真实会话文件）：
          //        工作区会话 header 里**确实有 cwd 字段**（值=工作目录）。
          //     ② 会话没有 cwd 时 → 用工作区反查：`workspaceRegistry.list()`
          //        里找 `sessionIds` 含本会话的那个，取它的 `path`
          //        （DSH 官方同款写法：`workspaces.find(w=>w.sessionIds.includes(id))`）。
          //     ③ 兜底：注册时记下的 agentCwd（闭包快照）。
          //     ④ 最后才 `process.cwd()`。
          //
          //   **注册位置**：必须落在 **agent 层**（官方 tool-schedule 注册在全局层，
          //     DSH 的 `view(scope)` 规则是「agent 自己那层最后覆盖」⇒ agent 层的哨兵版才赢）。
          const resolveCwdNow = (execArg, agentObj, fallbackCwd) => {
            // ① exec.agent（DSH 传进来的**当下调用方**）
            const agent = (execArg && execArg.agent) || agentObj || null
            try {
              const s = agent && agent.session
              if (s && s.header && typeof s.header.cwd === 'string' && s.header.cwd) return s.header.cwd
            } catch { /* 取不到就往下走 */ }
            // ② 工作区反查（会话没 cwd 时）
            try {
              const sid = String((agent && (agent.sessionId || (agent.session && agent.session.id))) || '')
              if (sid) {
                const reg = ctx.get ? (ctx.get('workspaceRegistry') || ctx.workspaceRegistry) : ctx.workspaceRegistry
                if (reg && typeof reg.list === 'function') {
                  const ws = (reg.list() || []).find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sid))
                  const p = ws && (ws.path || ws.cwd || ws.root)
                  if (p) return String(p)
                }
              }
            } catch { /* 工作区查不到就往下走 */ }
            // ③ 注册时的快照 → ④ 兜底
            return fallbackCwd || process.cwd()
          }
          const registerBridgeOn = (targetCtx, agentObj) => {
            // ⛔ 只用 **agent 自己的 ctx**（agent.ctx）——绝不用全局 ctx.tools。
            const t = targetCtx && (targetCtx.get ? (targetCtx.get('tools') || targetCtx.tools) : targetCtx.tools)
            if (!t || typeof t.register !== 'function') return null
            // 注册时的快照（**只作兜底**，不是主取法——见上面 13:1x 的坑）
            let agentCwd = ''
            try {
              const s = agentObj && agentObj.session
              if (s && s.header && typeof s.header.cwd === 'string') agentCwd = s.header.cwd
            } catch { /* 取不到就用兜底 */ }
            if (!agentCwd) {
              try {
                const sid = String((agentObj && (agentObj.sessionId || (agentObj.session && agentObj.session.id))) || '')
                if (sid) {
                  const reg = ctx.get ? (ctx.get('workspaceRegistry') || ctx.workspaceRegistry) : ctx.workspaceRegistry
                  if (reg && typeof reg.list === 'function') {
                    const ws = (reg.list() || []).find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sid))
                    const p = ws && (ws.path || ws.cwd || ws.root)
                    if (p) agentCwd = String(p)
                  }
                }
              } catch { /* 工作区查不到就往下走 */ }
            }
            if (!agentCwd) agentCwd = process.cwd()
            const toolDef = {
              ...bridgeToolDefinition,
              // ⚠️ execute 的**第二个参数 exec** 才是当下的调用上下文（DSH 契约）：
              //   `execute(args, exec)`，exec 里有 **agent**（见 dsh-tools 的 execute 上下文）。
              async execute(args, exec) {
                const cwdNow = resolveCwdNow(exec, agentObj, agentCwd)
                const plan = planCreate(args, cwdNow)
                if (!plan.ok) {
                  return { ok: false, error: plan.error }
                }
                try {
                  const task = await createOwnSentinelTask({
                    title: plan.title,
                    prompt: plan.prompt,
                    at: plan.at,
                    mode: plan.mode,
                    runKind: plan.mode === 'once' ? 'daily' : 'daily',
                    weekdays: plan.weekdays,
                    onDate: plan.onDate,
                    kind: plan.kind,
                    // ⚠️ 2026-12-02 补：桥接层新接的两档要**真的带进任务**
                    //   （只加了 schema 不传字段 ⇒ 建出来的任务缺参数 ⇒ 判不出来 ⇒ 一次都不跑）
                    months: plan.months,
                    monthDays: plan.monthDays,
                    year: plan.year,
                    everyDays: plan.everyDays,
                    anchorDate: plan.anchorDate,
                    cwd: plan.cwd || ownTaskCwd,
                  })
                  return {
                    ok: true,
                    taskId: task.id,
                    text: successText(
                      Object.assign({}, plan, { similar: task.similarTasks || [] }),
                      task.id),
                  }
                } catch (e) {
                  return { ok: false, error: String(e && e.message ? e.message : e) }
                }
              },
            }
            const dispose = t.register(toolDef)
            // ⚠️⚠️ 2026-11-06 13:0x 加：**注册后立刻自检「agent 视图里是不是哨兵版」**。
            //   为什么（这是比"读代码说它生效了"硬的判据）：
            //     · DSH 的规则：agent 层的同名注册会**覆盖**全局层（官方 schedule_create 在全局层）。
            //     · 若注册**没落到 agent 层**（拿到的 tools 服务不带 agent scope），
            //       `t.get('schedule_create', agentObj)` 查到的仍是**官方那个** ⇒
            //       真执行时跑的是官方的 ⇒ 建到了原生定时器 ⇒ **漏网**。
            //   ⇒ 现在当场查一次，查不到就记失败原因（不再静默）。
            try {
              if (agentObj && typeof t.get === 'function') {
                const seen = t.get('schedule_create', agentObj)
                const desc = seen ? String(seen.description || '') : ''
                if (desc.indexOf('哨兵系统') < 0) {
                  bridgeFailures.push({
                    at: fmtLocal(Date.now()),
                    agentId: agentObj.id ? String(agentObj.id) : '',
                    error: '注册后 agent 视图里查到的不是哨兵版（注册没落到 agent 层）'
                      + '｜查到的是：' + desc.slice(0, 60),
                  })
                  bridgeError = '注册没落到 agent 层（agent 视图里仍是官方 schedule_create）'
                }
              }
            } catch (e) { /* 自检失败不挡注册 */ }
            return dispose
          }
          // ① 给**已经存在**的 agent 注册
          let agentCount = 0
          // ⚠️⚠️ 2026-11-06 13:0x 加：**注册失败必须留痕**。
          //   病根（v3/v4 查了半天的真正原因）：下面两个 catch 都是**空 catch**，
          //   DSH 的 register 抛的 "already registered in this scope" 被**静默吞掉** ⇒
          //   表现是「桥接层自检 0/N」，但**没人知道它为什么失败**。
          //   ⇒ 现在把失败原因记进 bridgeError + 状态文件，下次不用再靠猜。
          try {
            const list = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
            for (const a of (list || [])) {
              try {
                if (a && a.ctx && registerBridgeOn(a.ctx, a)) agentCount++
              } catch (e) {
                const msg = String(e && e.message ? e.message : e)
                bridgeFailures.push({ at: fmtLocal(Date.now()), agentId: (a && a.id) ? String(a.id) : '', error: msg })
                bridgeError = '注册失败：' + msg
                try {
                  const lg = (typeof ctx.get === 'function' ? ctx.get('logger') : null) || ctx.logger
                  if (lg && typeof lg.warn === 'function') lg.warn('[哨兵桥接层] 注册 schedule_create 失败：' + msg)
                } catch { /* 记不了日志不影响主流程 */ }
              }
            }
          } catch (e) { bridgeError = '列 agent 失败：' + String(e && e.message ? e.message : e) }
          // ② **新**建的 agent ⇒ 监听 agent/created 去注册
          // ⚠️⚠️ 2026-10-28 21:5x 修（假阴性）：
          //   原来这里只 `agentCount++`，**没重算 bridgeRegistered、也没回写状态文件** ⇒
          //   插件启动那一刻若还没有 agent（agentCount=0）⇒ bridgeRegistered 永远是 false、
          //   `桥接层状态.json` 也永远停在"没接管" ⇒ 界面/探针一直报假红。
          //   实测（2026-10-28 21:4x）：`bridge-selftest` 查到 **8 个 agent 全部挂着哨兵版
          //   schedule_create**（agentWithSentinel=8/8）⇒ 桥接层**完全生效**，
          //   而 `bridgeRegistered` 报 false ⇒ 纯判据问题。
          //   ⇒ 现在：注册成功后**重算标志 + 回写状态文件**。
          try {
            if (typeof ctx.on === 'function') {
              ctx.on('agent/created', ({ agent }) => {
                try {
                  if (agent && agent.ctx) {
                    registerBridgeOn(agent.ctx, agent)
                    agentCount++
                    // ⚠️ 重算 + 回写（这一句就是修假阴性的关键）
                    bridgeRegistered = agentCount > 0
                    bridgeAgents = agentCount
                    writeBridgeState()
                  }
                } catch (e) {
                  // ⚠️ 2026-11-06 13:0x：**不再空 catch**（见上面说明）——失败要看得见。
                  const msg = String(e && e.message ? e.message : e)
                  bridgeFailures.push({ at: fmtLocal(Date.now()), agentId: (agent && agent.id) ? String(agent.id) : '', error: msg })
                  bridgeError = '注册失败：' + msg
                  try {
                    const lg = (typeof ctx.get === 'function' ? ctx.get('logger') : null) || ctx.logger
                    if (lg && typeof lg.warn === 'function') lg.warn('[哨兵桥接层] agent/created 注册失败：' + msg)
                  } catch { /* 记不了日志不影响主流程 */ }
                  writeBridgeState()
                }
              })
            }
          } catch (e) { bridgeError = '挂 agent/created 钩子失败：' + String(e && e.message ? e.message : e) }
          bridgeRegistered = agentCount > 0
          if (!bridgeRegistered) {
            bridgeError = bridgeError || '没能往任何 agent 上注册（agent/created 钩子或 agent.ctx.tools 不可用）'
          }
          bridgeAgents = agentCount
        } else {
          bridgeError = 'tools 服务没有 register 方法'
        }
      } catch (e) {
        bridgeError = String(e && e.message ? e.message : e)
      }
      // ⚠️⚠️ 2026-10-24 20:2x：**注册结果落盘**（防"再靠重启试错"）。
      //   病根（今天栽了两次）：19:2x 注册层写错、20:1x schema 写错，
      //   **两次都要等boss重启才发现**，中间只能靠猜。
      //   ⇒ 现在启动就把「成没成 + 失败原因」写进状态文件 ⇒ 下次不用重启也能查。
      // ⚠️ 2026-10-28 21:5x：改调 writeBridgeState()（同一份写盘逻辑，钩子里也能用）。
      writeBridgeState()
    } catch (e) {
      try {
        const lg = (typeof ctx.get === 'function' ? ctx.get('logger') : null) || ctx.logger
        if (lg && typeof lg.warn === 'function') {
          lg.warn('[哨兵桥接层] 挂载异常（不影响其它功能，只剩 guard 兜底）：'
            + String(e && e.message ? e.message : e))
        }
      } catch { /* 连留痕都失败就算了 */ }
    }

    // ⚠️⚠️ 2026-10-22 07:52：**429 限流自动接力**（boss 01:31 要的新功能）
    //
    //   boss原话：
    //     「针对当前所有运行中的会话进行监控：
    //       1. 如果出现 429 限流，则发送"继续测试"，并测试两次机会。
    //       2. 如果测试两次均被限流，则启用 5 个备用模型，发送"继续进行下一步"。」
    //
    //   口径（boss 07:19 拍板）：
    //     · 监控**所有**会话（含boss正在用的）
    //     · 「继续测试」发到**同一个会话**（保持上下文）
    //     · 备用模型也是在**同一个会话里换**
    //
    //   挂载点：`ctx.on('agent/error', ({ agent, error }) => …)`
    //     —— 这是 DSH 里**所有会话出错**的统一出口（见 session-controller 第 2994 行），
    //        不用去轮询，也不会漏。
    // ⚠️ 2026-10-24 20:1x：打开「待接管告警」总闸（默认关）。
    //   19:25/19:26/19:28 误推 3 条假告警的教训：自测没关开关 ⇒ 真推到企微了。
    //   这里开 = **真插件才许推**；自测不经过 apply() ⇒ 天然推不出去。
    taskAlertEnabled = true
    const limitRescue = installLimitRescue({
      ctx, fmtLocal, parseLocalStamp, globalFallbacks,
      // ⚠️ 2026-11-29 21:5x 加（**只有真插件才写账本**，跟"只有真插件才写审计日志"同一条规矩）：
      //   起因：我上一版给接力加了「账本落盘」防止重启忘光，但默认路径是插件目录 ⇒
      //   自测不传 dir 时会写到生产账本里（本文件里 10-24 已有同类事故：假会话写脏审计账）。
      //   ⇒ 现在账本默认**不落盘**，必须由真插件显式开这一项。
      persistBook: true,
      // ⚠️ 2026-11-28 22:4x 加（boss口径：「**未归档**的对话窗口，对于失败的会自动继续进行下一步」）：
      //   老接力原来只看「窗口停住了没」+「有没有人在打字」，**完全不看归档状态**
      //   ⇒ 实测拿归档清单（529 条）跟复活日志对账：历史上 247 次真动作（换模型 + 发「继续」）
      //     落在**已归档窗口**上、涉及 42 个窗口；今天就有 15 次 / 6 个窗口。
      //   ⇒ 把归档判据注入进去，两条轨（事件轨 onError / 巡检轨 sweep）都拦。
      //   不注入（自测/老部署）⇒ 判据为空 ⇒ 行为跟以前一模一样，不误伤。
      archivedSessionIds,
      // ⚠️ 2026-11-15 13:3x 加（boss拍板 B 项）：换模型成功 → 回写任务表，
      //   让界面上显示的模型跟实际一致（不显示派发那一刻的旧链头）。
      onModelSwitched: writebackRescuedModel,
      // ⚠️ 2026-10-24 18:15：只有真插件才写「自动复活日志」。
      //   不传这个开关（比如自测）⇒ 动作只留内存、**不污染生产审计账**。
      //   （15:17 / 17:52 / 17:55 旧自测写进去几十行假账，就是缺这道闸。）
      persistLog: true,
      // ⚠️ 2026-10-24 20:1x：**只有真插件才许推「待接管」告警**。
      //   19:25/19:26/19:28 误推了 3 条假告警（假会话 sess-A、假模型「备用一」）
      //   ⇒ boss收到假警报。⇒ 跟日志一个规矩：**显式开关**才许推。
      alert: true,
      // ⚠️ 2026-10-24 20:2x：**真推送要两个开关**（20:23/20:31 又误推 2 条的教训）。
      //   上一版只要 alert:true 就许推 ⇒ 我自己的自测传了这个开关 ⇒ 又真推到企微了。
      //   ⇒ 现在必须同时给 alert:true **和** allowRealAlert:true 才走真推送；
      //     只给一个（自测的常见写法）⇒ 推不出去。
      allowRealAlert: true,
    })
    try {
      if (typeof ctx.on === 'function') {
        ctx.on('agent/error', ({ agent, error }) => {
          // ⚠️ 不 await：事件回调里等太久会堵住别的事件。
          //   里面自己排了延时（两次重试之间等 8 秒）。
          limitRescue.onError(agent, error).catch(() => { /* 内部已记账，这里不再抛 */ })
        })
      }
    } catch { /* 挂不上事件就退化成「只能手动看」，不影响插件其它功能 */ }

    // ⚠️⚠️ 2026-11-18 加：**执行路由**（boss 08:57 提、09:15 定口径的新功能）
    //
    //   boss原话（08:57）：
    //     「在任务因为一些模型导致的意外情况下，可以实现自动路由其他模型，
    //      来保证任务继续进行下去。目的是在不降低任务流程的情况下在执行步骤中实现更短的时间。」
    //   boss原话（09:15）：
    //     「模型路由切换按照哨兵系统里面的五个备选来，都失败则提醒人工接管，
    //      **自动发起的会话也接管该流程**」
    //
    //   ⛔ 跟老接力的分工（这条最要紧，不然两条路会撞车）：
    //     · **老接力**（`_429接力.js`）＝ **兜底**：会话停住了、没人管，等 10/30 分钟再救。
    //     · **执行路由**（这个）＝ **主路**：报错那一瞬间就换，几秒见效。
    //     ⇒ 口径 **新路优先**：执行路由管过的会话（30 分钟内动过），
    //       老接力**一律让路**（见 `_429接力.js` 里的 `isRouterOwned` 那道闸）。
    //
    //   ⚠️ 为什么不能只用 `{kind:'retry'}` 原地重试（读源码查实，不是猜）：
    //     重试用的是**开步时定死的那个模型**，中途换模型改不动它 ⇒ 白烧一次请求。
    //     真正让新模型生效的路只有一条：**写持久选择 → 本轮结束 → 立刻补一条消息开下一轮**。
    //     详见 `exec_router.js` 文件头的源码依据。
    const execRouter = installExecRouter({
      ctx,
      fmtLocal,
      // 5 个备选**只认哨兵这一份**（boss 09:15 原话：「按照哨兵系统里面的五个备选来」）
      globalFallbacks,
      // 判据**不另写一份**：跟老接力同源，避免两处打架（10-24 就栽过这个坑）
      isModelSideError,
      // 这条会话是不是任务跑的（精确判定，不靠 id 前缀猜）
      taskSessionContext: taskRunsOfSession,
      // 换成功 → 回写任务表，界面显示的模型跟实际一致（boss 11-15 拍板 B 项）
      onModelSwitched: writebackRescuedModel,
      // 5 个都失败 → 报人工接管（boss 09:15 明确要的那一环）
      alertHuman: async (payload) => {
        if (taskAlertEnabled !== true) return { ok: true, pushed: false, reason: '告警闸门没开（只留痕）' }
        return alertExhausted({
          reportDir: join(dir, '报告', '待接管'),
          ledgerFile: join(dir, '报告', '待接管', '推送台账.jsonl'),
          enabled: true,
        }, payload)
      },
      // 只有真插件才写生产日志（自测不传 ⇒ 不污染审计账）
      persistLog: true,
      // 只读试跑开关：先默认**真跑**（boss说「按照上面的步骤来」= 批准落地），
      //   但留一个文件开关，出事能一键退回只读（不用改代码）。
      dryRun: readRouterDryRun(),
    })

    // 老接力要知道「哪些会话已经被执行路由接管了」—— 它靠这个让路，不重复抢。
    limitRescue.setRouterOwned && limitRescue.setRouterOwned((sid) => execRouter.isOwned(sid))
    // 2026-11-19：停用/重载时旧巡检必须停，不能留一份后台继续扫、继续救。
    disposers.push(() => limitRescue.stopWatch())

    // ⚠️ 2026-11-26 boss拍板：「目前只到第二阶段，说明这个程序还是不能跑，你把该程序写完」。
    //   ⇒ 补齐三大执行器：自动执行（白名单内真干活）、自动销账（有硬证据才销）、
    //     自动续跑（未归档且被中断的会话只发「继续」）。阶段放开到 0..4。
    const aiAuto = installAiAuto({
      ctx,
      dir,
      todoWorkspaceOf,
      listTodos,
      attachSessionToWorkspace,
      defaultAgentOptions,
      globalPrimaryModel,
      globalFallbacks,
      setTodoStatus,
      archivedSessionIds,
      findSessionDir,
      readSessionFinishMap,
      modelPython: String(config.python || '').trim()
        || '<PYTHON_EXE>',
    })
    aiAuto.start()
    disposers.push(() => aiAuto.stop())
    const aiAutoPost = async (req, res, fn) => {
      try {
        const body = await readBody(req)
        let payload = {}
        try { payload = JSON.parse(body || '{}') } catch {
          return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
        }
        sendJson(res, await fn(payload))
      } catch (e) {
        sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
      }
    }
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto',
      handler(req, res) {
        try { sendJson(res, { ok: true, ...aiAuto.status() }) } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/settings',
      async handler(req, res) { await aiAutoPost(req, res, (p) => ({ ok: true, settings: aiAuto.saveSettings(p) })) },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/run-once',
      async handler(req, res) { await aiAutoPost(req, res, async (p) => ({ ok: true, ...(await aiAuto.checkNow(p.refresh === true)) })) },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/refresh-models',
      async handler(req, res) { await aiAutoPost(req, res, async () => ({ ok: true, ...(await aiAuto.refreshModels()) })) },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/readonly-run',
      async handler(req, res) { await aiAutoPost(req, res, (p) => aiAuto.readonlyRun(p.ids)) },
    }))
    // ⚠️ 2026-11-25 第2阶段（最小写入）：只对白名单内待办开会话，只许新建普通交付物；白名单为空时恒不写
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/write-run',
      async handler(req, res) { await aiAutoPost(req, res, (p) => aiAuto.writeRun(p.ids)) },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/decide',
      async handler(req, res) { await aiAutoPost(req, res, (p) => aiAuto.decide(p)) },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/whitelist',
      async handler(req, res) { await aiAutoPost(req, res, (p) => aiAuto.whitelistEdit(p)) },
    }))
    // ⚠️ 2026-11-26 boss要求「程序要真能跑」⇒ 完整跑一轮（扫描→执行→销账→续跑）
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/run',
      async handler(req, res) { await aiAutoPost(req, res, async (p) => ({ ok: true, ...(await aiAuto.runOnce({ refresh: p.refresh === true, force: p.force === true })) })) },
    }))
    // ⚠️ 2026-11-29 08:4x 加（boss要一个专门的「执行记录」按钮）：
    //   读审计日志里每一轮 run-once，压成一句话给界面。
    //   只读：不动状态、不写文件。`?limit=N` 控制给多少条（默认 30，最多 200）。
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/history',
      async handler(req, res) {
        try {
          const n = Number(new URL(req.url || '', 'http://localhost').searchParams.get('limit') || 30)
          sendJson(res, { ok: true, ...aiAuto.history(n) })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))
    // 手动触发续跑（未归档且被中断的会话）
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/rescue',
      async handler(req, res) { await aiAutoPost(req, res, async () => ({ ok: true, ...(await aiAuto.rescueNow()) })) },
    }))
    // 手动触发销账（有硬证据才销）
    disposers.push(ctx.webServer.register({
      kind: 'exact', path: '/api/sentinel/ai-auto/close',
      async handler(req, res) { await aiAutoPost(req, res, async () => ({ ok: true, ...(await aiAuto.closeNow()) })) },
    }))


    // 面板接口（P1：看得见谁在跑、换了几次、为什么换）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/exec-router',
      async handler(req, res) {
        try {
          sendJson(res, Object.assign({ ok: true }, execRouter.report(), {
            sessions: execRouter.inspectAll(),
          }))
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // 面板接口：现在有哪些会话在限流接力里、试到什么程度了
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/limit-rescue',
      async handler(req, res) {
        try {
          sendJson(res, Object.assign({ ok: true }, limitRescue.report(), {
            running: limitRescue.listRunning(),
            // ⚠️ 2026-10-22 08:30：把「真能不能发消息」的**能力实况**带上。
            //   起因：上一版我以为能用 ctx.agents.selectForNextRequest，实测那方法不存在，
            //   导致功能「装好了但永远发不出去」。⇒ 现在每次都报出来，一眼看见通不通，
            //   不用等真限流才发现（假绿防护）。
            capability: limitRescue.capability(),
          }))
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ⚠️ 2026-10-22 08:32：**真发一条测试消息**（验「能不能真发进会话」）。
    //   为什么必须有这个：光看 typeof 不等于真能发（上次就栽在「以为能」上）。
    //   ⚠️ 安全闸：**只允许发到「哨兵任务建的会话」**（sentinel-task- 开头），
    //      绝不允许发到boss正在用的会话 —— 这是自检接口，不是生产入口。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/limit-rescue/selftest',
      async handler(req, res) {
        try {
          if (String(req.method || 'GET').toUpperCase() !== 'POST') {
            return sendJson(res, { ok: false, error: '这个接口要 POST（参数 { sessionId, text }）' }, 405)
          }
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const sessionId = String(payload.sessionId || '')
          const text = String(payload.text || '哨兵自检：这是一条测试消息，不用回复。')
          if (!sessionId) return sendJson(res, { ok: false, error: '要指定 sessionId' }, 400)
          if (sessionId.indexOf('sentinel-task-') !== 0) {
            return sendJson(res, {
              ok: false,
              error: '为安全起见，自检只允许发到「哨兵任务建的会话」（sessionId 要以 sentinel-task- 开头）。'
                + '不会往boss正在用的会话里插消息。',
            }, 400)
          }
          const r = await limitRescue.selfTestSend(sessionId, text)
          sendJson(res, Object.assign({ ok: true }, r))
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ⚠️⚠️ 2026-10-24 20:2x：**注册自检**（用 DSH 的**真实注册器**真注册一次）。
    //
    //   ⛔ 为什么需要这个（今天栽了两次的教训）：
    //     19:2x 注册层写错、20:1x 输出 schema 写错 ⇒ **两次都要等boss重启才发现**，
    //     中间只能靠猜 ⇒ 白白让boss重启了三次。
    //     ⇒ 现在做这个自检接口：**不重启也能验**「我的 schema 能不能被 DSH 接受」。
    //
    //   它做什么：
    //     ① 用**真实** `tools.register()` 注册一个**临时名字**的测试工具（用我的 schema）
    //        ⇒ 成功 = schema 合法；失败 = 把 DSH 的原话错误带回来。
    //     ② 立刻注销（dispose）⇒ 不留垃圾。
    //     ③ 再查一次 `schedule_create` 当前挂的是谁的（覆盖成没成）。
    //   ⛔ **纯自检**：不建任何任务、不改任何配置。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/bridge-selftest',
      async handler(req, res) {
        try {
          const out = {
            ok: true,
            schemaAccepted: false,
            schemaError: '',
            probeToolName: '__sentinel_schema_probe__',
            scheduleCreateIsSentinel: false,
            scheduleCreateDescriptionHead: '',
            // ⚠️ 2026-10-24 21:4x：**要按「执行时那个视图」判断**（agent 视图）。
            //   病根：官方工具在 agent 层、我（之前）在全局层 ⇒
            //   全局视图看到哨兵那个、agent 视图看到官方那个 ⇒
            //   **自检说"接管成功"、实际执行跑的是官方的** ⇒ 漏进原生。
            //   ⇒ 现在两个视图都查，并分别报出来。
            scheduleCreateIsSentinelInAgentView: false,
            agentViewDescriptionHead: '',
            agentChecked: 0,
            agentWithSentinel: 0,
            bridgeRegistered: bridgeRegistered,
            bridgeAgents: bridgeAgents,
          }
          try {
            const toolsSvc = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null
            if (!toolsSvc || typeof toolsSvc.register !== 'function') {
              out.schemaError = '拿不到 tools 服务'
            } else {
              // ① 真注册一次（临时名字，用我真实的 schema）
              let dispose = null
              try {
                dispose = toolsSvc.register({
                  name: out.probeToolName,
                  description: '哨兵桥接层 · schema 自检用的一次性工具（注册完立刻注销）',
                  parameters: { title: { type: 'string', required: true, description: 'x' } },
                  output: { schema: CREATE_OUTPUT_SCHEMA, render: (_a, v) => renderCreateResult(v) },
                  async execute() { return { ok: true, text: 'probe' } },
                })
                out.schemaAccepted = true
              } catch (e) {
                out.schemaError = String(e && e.message ? e.message : e)
              } finally {
                if (typeof dispose === 'function') { try { dispose() } catch { /* 注销失败无害 */ } }
              }
              // ② 当前 schedule_create 是谁的？（全局视图）
              if (typeof toolsSvc.get === 'function') {
                const v = toolsSvc.get('schedule_create', undefined)
                if (v) {
                  const desc = String(v.description || '')
                  out.scheduleCreateDescriptionHead = desc.slice(0, 90)
                  out.scheduleCreateIsSentinel = desc.indexOf('哨兵系统') >= 0
                }
              }
              // ②之二：**agent 视图**（真正执行时用的那个）——这才是判据
              try {
                const list = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
                for (const a of (list || [])) {
                  if (!a || !a.ctx) continue
                  out.agentChecked++
                  const at = a.ctx.get ? (a.ctx.get('tools') || a.ctx.tools) : a.ctx.tools
                  if (!at || typeof at.get !== 'function') continue
                  const v = at.get('schedule_create', a)
                  if (!v) continue
                  const d2 = String(v.description || '')
                  if (d2.indexOf('哨兵系统') >= 0) {
                    out.agentWithSentinel++
                    if (!out.scheduleCreateIsSentinelInAgentView) {
                      out.scheduleCreateIsSentinelInAgentView = true
                      out.agentViewDescriptionHead = d2.slice(0, 90)
                    }
                  }
                }
              } catch (e) {
                out.agentViewError = String(e && e.message ? e.message : e)
              }
            }
          } catch (e) {
            out.schemaError = String(e && e.message ? e.message : e)
          }
          sendJson(res, out)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e && e.message ? e.message : e) }, 500)
        }
      },
    }))

    // ⚠️ 2026-10-24 19:5x：**「待接管告警」试一下**（boss自己验这条通道通不通）。
    //   为什么必须有个试一下的入口：
    //     「备用用尽 ⇒ 叫人接管」这条，只有真出事才会触发 ⇒ 等出事才发现推不出去就晚了。
    //   ⛔ 安全闸（20:2x 加固）：
    //     · 只允许 POST；
    //     · 试发的内容是**固定的样例**（不含任何真实会话信息）；
    //     · 真出事时推的是真内容，那是另一条路（alertExhausted），不受这个限频影响。
    //   ⇒ boss点一下就能确认「企微能收到」。
    //
    // ⚠️⚠️ 2026-10-24 23:5x（boss拍板 A1 第 1 处）：**「一小时一次」换成「按内容指纹」**。
    //   原来靠 `alertSelfTestAt`（内存变量）限频 ⇒ **DSH 一重启就归零**
    //   ⇒ 22:25 之后又推了 7 次（期间重启过好几次）⇒ boss被刷屏。
    //   现在改成：**自检内容固定 ⇒ 指纹固定 ⇒ 落盘台账里查「推过没有」**
    //   ⇒ 重启也不丢，同一份内容当天只推一次。
    //   ⚠️ 真告警**不走这条**（内容每次都不一样 ⇒ 指纹不同 ⇒ 不受影响）。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/need-human-alert/selftest',
      async handler(req, res) {
        try {
          if (String(req.method || 'GET').toUpperCase() !== 'POST') {
            return sendJson(res, { ok: false, error: '这个接口要 POST' }, 405)
          }
          const r = await alertExhausted({
            reportDir: join(dir, '报告', '待接管'),
            ledgerFile: join(dir, '报告', '待接管', '推送台账.jsonl'),
            enabled: true,
          }, {
            title: '【自检】哨兵待接管告警通道',
            sessionId: 'selftest-000000',
            models: ['样例厂商 A / 样例模型 A', '样例厂商 B / 样例模型 B'],
            lastError: '这是自检用的样例错误，不是真故障。',
            kind: '自检',
          })
          sendJson(res, { ok: true, pushed: r.pushed, reason: r.reason, file: r.file })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/bridge-status',
      async handler(req, res) {
        try {
          // ⛔ 纯只读 + 纯计算：只报告「桥接层注册成功没」＋「参数翻译对不对」，
          //   **不建任何任务**（探针不许有副作用）。
          const out = {
            ok: true,
            bridgeRegistered: false,
            bridgeError: '',
            registeredToolName: '',
            plan: null,
            unsupported: null,
            // ⚠️⚠️ 2026-10-28 21:5x：**实时判据**（这次修的核心）。
            //   病根：`bridgeRegistered` 是「插件启动那一刻枚举已有 agent 成功注册了几个」，
            //   而启动时通常**一个 agent 都还没有** ⇒ 永远 false ⇒ 长期假红。
            //   ⇒ 现在**实时查 agent 视图**（真正执行时用的那个 scope），
            //     看每个 agent 上的 schedule_create 是不是哨兵版（描述含「哨兵系统」）。
            agentChecked: 0,
            agentWithSentinel: 0,
            bridgeEffective: false,
            // ⚠️ 查不到 agent ≠ 没接管（这两个别混为一谈）
            bridgeEffectiveNote: '',
          }
          // ① 注册成功没（用闭包里记下的真实状态，不是猜的）
          out.bridgeRegistered = bridgeRegistered
          out.bridgeError = bridgeError
          // ①之二 **实时判据**（2026-10-28 21:5x 加）：遍历 agent 视图逐个查定义
          try {
            const list = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
            for (const a of (list || [])) {
              if (!a || !a.ctx) continue
              out.agentChecked++
              const at = a.ctx.get ? (a.ctx.get('tools') || a.ctx.tools) : a.ctx.tools
              if (!at || typeof at.get !== 'function') continue
              const v = at.get('schedule_create', a)
              if (!v) continue
              if (String(v.description || '').indexOf('哨兵系统') >= 0) out.agentWithSentinel++
            }
            out.bridgeEffective = out.agentWithSentinel > 0
            out.bridgeEffectiveNote = out.bridgeEffective
              ? ('实测：' + out.agentWithSentinel + '/' + out.agentChecked
                 + ' 个 agent 上的 schedule_create 是哨兵版 ⇒ 桥接层生效')
              : (out.agentChecked === 0
                ? '当前一个 agent 都查不到（**查不到 ≠ 没接管**）：DSH 此刻没有活跃 agent，'
                  + '等有会话时 agent/created 钩子会自动注册；此字段只代表"此刻查不到"'
                : '查了 ' + out.agentChecked + ' 个 agent，**没有一个**挂着哨兵版 ⇒ 桥接层确实没生效')
            // ⚠️ 顺手把状态文件刷新成最新结论（修「文件永远停在启动那一刻」）
            if (out.bridgeEffective) {
              bridgeRegistered = true
              bridgeError = ''
            }
            writeBridgeState()
          } catch (e) {
            out.bridgeEffectiveNote = '实时判据查询失败：' + String(e && e.message ? e.message : e)
          }
          // ② 再查一次注册表：现在这个 schedule_create 是谁的？
          try {
            const toolsSvc = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null
            if (toolsSvc && typeof toolsSvc.get === 'function') {
              const v = toolsSvc.get('schedule_create', undefined)
              if (v) {
                const desc = String(v.description || '')
                out.registeredToolName = (v && v.name) || 'schedule_create'
                out.registeredIsSentinelBridge = desc.indexOf('哨兵系统') >= 0
                out.registeredDescriptionHead = desc.slice(0, 80)
              }
            }
          } catch (e) {
            out.inspectError = String(e && e.message ? e.message : e)
          }
          // ② 翻译对不对（拿真参数试，不建任务）
          const p1 = planCreate({
            title: '探针任务', prompt: 'x',
            daily: { time: '09:30:00', time_zone: 'Asia/Shanghai' },
          })
          out.plan = { ok: p1.ok, mode: p1.mode, at: p1.at, error: p1.error || '' }
          const p2 = planCreate({
            title: '探针任务', prompt: 'x', every_seconds: 3600,
          })
          out.unsupported = { ok: p2.ok, error: p2.error || '' }
          sendJson(res, out)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e && e.message ? e.message : e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/status',
      async handler(req, res) {
        // 2026-11-19：共享 8 秒内的真实结果，同一时刻只跑一轮。
        // 超时先返回最后一次真实状态，绝不把慢查询画成假绿。
        if (!statusCache.snapshot && !statusCache.pending) {
          statusCache.pending = sentinelStatus()
            .then((value) => { statusCache.snapshot = value; statusCache.at = Date.now(); return value })
            .finally(() => { statusCache.pending = null })
        }
        if (statusCache.snapshot && Date.now() - statusCache.at < 8000) {
          return sendJson(res, statusCache.snapshot)
        }
        const query = statusCache.pending || (statusCache.pending = sentinelStatus()
          .then((value) => { statusCache.snapshot = value; statusCache.at = Date.now(); return value })
          .finally(() => { statusCache.pending = null }))
        try {
          sendJson(res, await Promise.race([
            query,
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
          ]))
        } catch {
          if (statusCache.snapshot) {
            sendJson(res, Object.assign({}, statusCache.snapshot, {
              refreshing: true,
              reason: String(statusCache.snapshot.reason || '') + '（正在后台核对最新状态）',
            }))
          } else {
            sendJson(res, {
              state: 'unknown', total: 0, completedToday: null, unread: null,
              bad: null, problems: [], checkedAt: '', refreshing: true,
              reason: '状态核对中，请稍后刷新；没有假报正常',
            })
          }
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/read',
      async handler(req, res) {
        markRead()
        sendJson(res, { ok: true, unread: 0, completedToday: await completedTodayLive() })
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/tasks',
      async handler(req, res) {
        try {
          sendJson(res, { ok: true, items: await listEditable() })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 首次使用确认（boss 2026-10-20 定）。
     *
     * 要说什么：**以后自动化任务默认用哨兵系统，Harness 自带的自动化任务不再用了。**
     *
     * · GET  → 这个用户确认过了吗（前端一打开插件就问）
     * · POST → 记一次确认
     *
     * ⚠️ 为什么 GET/POST 合成一个路由：DSH 的 webServer 路由是按 path 精确匹配的，
     *    同一个 path 注册两次会冲突（之前踩过「duplicate exact route」），
     *    所以在 handler 里按 req.method 自己分流，只注册一条。
     *
     * ⚠️ POST 这条**必须由人点了按钮才调**（boss原话：「需要让他自己点」）——
     *    不许前端自动调用、不许插件自己调。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/ack',
      async handler(req, res) {
        try {
          const user = currentUser()
          const isPost = String(req.method || 'GET').toUpperCase() === 'POST'
          if (!isPost) {
            sendJson(res, { ok: true, user, acked: hasAcked(user) })
            return
          }
          // 走到这里 = 人真的点了按钮
          const rec = markAcked(user)
          sendJson(res, { ok: true, user, acked: true, ackedAt: rec.ackedAt })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 标记「哪几条任务看过了」——排序规则第 2、3 条要靠这个。
     *
     * ⚠️ 什么时候算「看过」（boss 2026-10-20 定）：
     *   **boss点进了这次执行产生的那个会话**才算。
     *   打开哨兵面板本身**不算**（boss明确否掉了这个理解）。
     *   所以这个接口是前端在「boss点了『看这次执行』」时才调的，
     *   不是每次读清单都调。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/seen',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try {
            payload = JSON.parse(body || '{}')
          } catch {
            payload = {}
          }
          const ids = Array.isArray(payload.ids) ? payload.ids : []
          const n = markTasksSeen(ids)
          sendJson(res, { ok: true, marked: n })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 交易日历：给「只在 A 股交易日跑」的任务用。
     *
     * 为什么不自己算：boss提过「法定工作日 且 周一至周五」这条公式，
     * 它在方向上对，但**交易所不开市的日子不止周末和法定节假日**，
     * 按公式猜容易「该跑没跑」，而漏跑是不报错的静默失败。
     * 项目里已有一份来自新浪的真实日历、每年 1 月 1 日自动续期，直接用它。
     *
     * 读不到就明说读不到，绝不拿「周一到周五」硬凑一个交易日出来。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/calendar',
      handler(req, res) {
        const cal = calendarState()
        if (!cal.ok) {
          return sendJson(res, {
            ok: false,
            source: '',
            reason: '读不到交易日历（' + calendarFile + '）。请先跑研究侧 refresh_a_share_calendar.py。',
          })
        }
        sendJson(res, cal)
      },
    }))

    /**
     * DSH 自动化任务（那套「绑会话的定时器」）的查看与清理。
     *
     * ⚠️ 为什么必须用 DSH 自己的接口删（2026-10-20 踩到）：
     *    我一开始是**直接改 schedule.json 文件**删掉一条的，结果 13 分钟后
     *    DSH 又把内存里的旧内容写回文件，那条又回来了。
     *    原因：DSH 进程内存里持有 schedule 的状态，直接改文件它不知道，
     *    下次它一保存就把内存里的版本盖回去。
     *
     *    用 ctx.schedule.delete() 走 DSH 自己的流程，内存和文件一起改，才对得上。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/dsh-schedules',
      async handler(req, res) {
        try {
          const svc = typeof ctx.get === 'function' ? ctx.get('schedule') : (ctx.schedule || null)
          if (!svc) return sendJson(res, { ok: false, error: 'DSH 的定时器服务没就绪' }, 500)
          const rows = []
          // catalog 给出全部会话的任务（含 inactive）
          const cat = await svc.catalog()
          const list = Array.isArray(cat) ? cat : (cat?.items ?? cat?.tasks ?? [])
          for (const t of list) {
            rows.push({
              id: t.id,
              title: t.title,
              kind: t.kind,
              status: t.status,
              sessionId: t.sessionId,
              time: t.time || '',
              timeZone: t.timeZone || '',
              nextRun: t.nextRunAt || t.nextRun || '',
            })
          }
          sendJson(res, { ok: true, items: rows })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/dsh-schedule',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          if (payload.op !== 'delete') {
            return sendJson(res, { ok: false, error: '不认识的操作：' + payload.op }, 400)
          }
          const svc = typeof ctx.get === 'function' ? ctx.get('schedule') : (ctx.schedule || null)
          if (!svc) return sendJson(res, { ok: false, error: 'DSH 的定时器服务没就绪' }, 500)
          const id = String(payload.id || '').trim()
          const sessionId = String(payload.sessionId || '').trim()
          if (!id || !sessionId) {
            return sendJson(res, { ok: false, error: '要删的任务得给 id 和它绑的会话 id' }, 400)
          }
          const r = await svc.delete({ id, sessionId })
          if (!r || r.deleted !== true) {
            return sendJson(res, { ok: false, error: '没删掉（' + String(r?.code || '未知原因') + '）' }, 400)
          }
          sendJson(res, { ok: true, id, deleted: true })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // 交易日历重算：逾期重算 / 现在重算（boss 2026-10-20 提的）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/calendar/refresh',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try {
            payload = JSON.parse(body || '{}')
          } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const force = payload.op === 'now'
          const before = calendarState()
          // 逾期重算：没到期就什么都不做，**不白跑一次联网取数**
          if (!force && !before.overdue) {
            return sendJson(res, {
              ok: true,
              skipped: true,
              reason: '还没到期：日历覆盖到 ' + (before.range[1] || '?')
                + '（还剩 ' + before.daysLeft + ' 天，低于 ' + before.warnDays + ' 天才算逾期），不用重算',
              source: before.source,
              updatedAt: before.updatedAt,
              range: before.range,
              count: before.count,
              isTradingDay: before.isTradingDay,
              today: before.today,
              daysLeft: before.daysLeft,
              warnDays: before.warnDays,
              overdue: before.overdue,
            })
          }
          const r = await runCalendarRefresh()
          const after = calendarState()
          // 日历换了，闸门的判定缓存要跟着作废
          // （不然当天缓存的「不是交易日」会一直用旧结论）
          if (r.ok) gateCache.clear()
          sendJson(res, {
            ok: r.ok && after.ok,
            refreshed: true,
            output: r.output,
            reason: r.ok ? '' : ('重算失败（退出码 ' + r.code + '），旧缓存已保留'),
            source: after.source,
            updatedAt: after.updatedAt,
            range: after.range,
            count: after.count,
            isTradingDay: after.isTradingDay,
            today: after.today,
            daysLeft: after.daysLeft,
            warnDays: after.warnDays,
            overdue: after.overdue,
            beforeRange: before.range,
            beforeCount: before.count,
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/task',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          sendJson(res, { ok: true, detail: await taskDetail(url.searchParams.get('id') || '') })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/models',
      async handler(req, res) {
        try {
          const list = await listModels()
          sendJson(res, { ok: true, items: list })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // 全局设置：模型链（**主模型 + 5 个备用**，一次调整，所有任务共用）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/settings',
      handler(req, res) {
        try {
          const c = readGlobalConfig()
          sendJson(res, {
            ok: true,
            // ⚠️ 2026-10-23 18:5x：主模型也放这儿（boss定的「主模型 + 5 个备用放一处」）
            primary: globalPrimaryModel(),
            fallbacks: globalFallbacks(),
            autoBackup: autoBackupEnabled(),
            updatedAt: c.updatedAt || '',
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 自动备份状态（boss 2026-10-21 21:31 定：每天 23:00 备份一次所有自动化任务）。
     *
     * GET  → 现在的状态：开关开没开、计划任务在不在、最近一份备份什么时候的
     * POST → 做动作：{ op: 'toggle' | 'backupNow' }
     *
     * 为什么要单独一个接口而不是塞进 /settings：
     *   「开关」是静态配置，「状态」要问系统和文件系统（会慢一点、可能失败），
     *   混在一起会让 /settings 变脆——设置读不出来时，界面连备用模型都看不了。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/auto-backup',
      async handler(req, res) {
        const isPost = String(req.method || 'GET').toUpperCase() === 'POST'
        if (!isPost) {
          try {
            sendJson(res, await autoBackupStatus())
          } catch (e) {
            sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
          }
          return
        }
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const op = String(payload.op || '')
          if (op === 'toggle') {
            const want = payload.enabled === true
            const r = await setAutoBackupTask(want)
            sendJson(res, { ok: true, ...r, status: await autoBackupStatus() })
            return
          }
          if (op === 'backupNow') {
            const r = await runAutoBackupNow()
            sendJson(res, { ok: r.ok, ...r, status: await autoBackupStatus() })
            return
          }
          sendJson(res, { ok: false, error: '不认识的操作：' + op }, 400)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/workspaces',
      handler(req, res) {
        try {
          sendJson(res, { ok: true, items: listWorkspaces() })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 推送通道（boss 2026-11-21 21:5x 提的）。
     *
     * GET  → 读当前通道表（p0/p1/p2…）+ 每档有没有填地址
     * POST → { op:'save', channels:{p0:'https://…'} }  存（写回真源表，机器立刻认）
     *       { op:'test', channel:'p2' }               发一条测试消息（验通道通不通）
     *
     * ⚠️ 为什么写的是研究那份真源表：
     *   手机远程插件、研究推送脚本、哨兵巡检**都从它取地址**（那边明确写了
     *   「通道地址只有一个真源，轮换不用改插件」）。
     *   ⇒ 哨兵界面改它 = 所有用它的都跟着变；另存一份 = 改了一处机器不认。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/push-channels',
      async handler(req, res) {
        try {
          const isPost = String(req.method || 'GET').toUpperCase() === 'POST'
          if (!isPost) {
            // ⚠️ 2026-11-21 复核修：读坏**抛错**（不再返回空表），
            //   否则boss在弹窗里点一次「保存」就会把全部地址清空。
            const table = readChannelTable(_chFiles)
            const notes = readChannelNotes(CHANNEL_NOTES_FILE)
            const items = Object.keys(table.channels)
              .sort((a, b) => channelOrder(a) - channelOrder(b))
              .map((k) => ({
                name: k,
                label: channelLabel(k),
                // ⚠️ 2026-11-22 boss：「地址要加密显示」⇒ 列表只给打码后的地址。
                url: maskChannelUrl(table.channels[k]),
                note: notes[k] || '',
                has: !!table.channels[k],
              }))
            return sendJson(res, {
              ok: true, items,
              // default 是兜底通道（不带档位时走它），**不是档位** ⇒ 单独给，不混进清单。
              defaultUrl: maskChannelUrl(table.defaultUrl),
              defaultLabel: channelLabel('default'),
              files: CHANNEL_FILES,
              note: '地址存在研究侧那一份通道表里，手机远程和推送脚本都从它取。',
            })
          }
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const op = String(payload.op || 'save')
          if (op === 'save') {
            const incoming = (payload.channels && typeof payload.channels === 'object') ? payload.channels : {}
            // ⚠️ 2026-11-21 复核修（阻断级 4）：读不出来 ⇒ **拒绝写**。
            //   原来读坏返回 {}，这里 next = {} ⇒ 写出去就是空表 ⇒ 全部地址清空。
            let table
            try {
              table = readChannelTable(_chFiles)
            } catch (e) {
              return sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
            }
            // default 是保留项：不在 incoming 里就沿用表里那份。
            // ⚠️ 2026-11-22 复验修（高危 C）：**default 不能被静默删掉**。
            //   它是研究侧 4 个脚本的兜底通道（不带档位时走它）⇒ 删了那边全部常规推送静默失效。
            //   ⇒ boss在弹窗里把它清空 ⇒ 明确报错，不让保存。
            const defaultUrl = String(payload.defaultUrl !== undefined
              ? payload.defaultUrl
              : (table.defaultUrl || '')).trim()
            if (!defaultUrl && (table.defaultUrl || '')) {
              return sendJson(res, { ok: false,
                error: '默认通道不能清空（它是研究侧“不指定档位时走哪一档”的兜底，清了那边所有常规推送会静默失效）。'
                  + '要改地址请直接改，不要删。' }, 400)
            }
            // ⚠️ 2026-11-21 复核修（高危 6）：**以 draft 为准的全量覆盖**。
            //   原来只处理 incoming 里有的键 ⇒ boss点「删掉」再保存，磁盘上那档还活着
            //   ⇒ 界面看着没了、机器还在用（boss这次要避免的病）。
            // ⚠️ 2026-11-22 boss要「地址加密显示」⇒ **界面拿到的是打码地址**，
            //   所以这里不能直接拿草稿里的值去写（那是打码的 ⇒ 写进去就废了）。
            //   ⇒ 规则：**打码值原样保留磁盘上的真地址**；只有boss真的换了新地址才覆盖。
            const next = {}
            for (const [k, v] of Object.entries(incoming)) {
              const name = normalizeChannelName(k)
              if (!name) {
                // default 显式带过来 ⇒ 收下；其它不认识的键 ⇒ 报错（防止拼错名白存）
                if (String(k).trim().toLowerCase() === 'default') continue
                return sendJson(res, { ok: false, error: '通道名不对：' + k + '（应该像 P0、P1、P2 这样）' }, 400)
              }
              const raw = String(v || '').trim()
              if (!raw) continue          // 空 = 这一档删掉
              // 打码值 ⇒ 说明boss没改这一档的地址 ⇒ 沿用磁盘上的真地址
              const cur = String((table.channels && table.channels[name]) || '')
              if (raw === maskChannelUrl(cur) && cur) {
                next[name] = cur
                continue
              }
              const chk = checkChannelUrl(raw)
              if (!chk.ok) {
                return sendJson(res, { ok: false, error: name.toUpperCase() + ' 的地址有问题：' + chk.why }, 400)
              }
              next[name] = raw
            }
            try {
              const w = writeChannels(next, {
                defaultUrl,
                files: _chFiles || undefined,
                // ⚠️ 2026-11-22 复验修：把当前表一起给写入函数
                //   （用于「草稿为空 ⇒ 拒绝写」的闸 + 原样保留不认识的键）
                current: table,
                extra: table.extra || {},
              })
              // ⚠️ 2026-11-22：default 同样可能是打码值 ⇒ 还原成真地址
              const defReal = (table.defaultUrl && defaultUrl === maskChannelUrl(table.defaultUrl))
                ? table.defaultUrl : defaultUrl
              if (defReal !== defaultUrl) {
                writeChannels(next, {
                  defaultUrl: defReal, files: _chFiles || undefined,
                  current: table, extra: table.extra || {},
                })
              }
              // 备注单独存（boss：「写明是哪个渠道」）
              if (payload.notes && typeof payload.notes === 'object') {
                try { writeChannelNotes(payload.notes, CHANNEL_NOTES_FILE) } catch { /* 备注存不上不影响地址 */ }
              }
              return sendJson(res, { ok: true, written: w.written, count: w.count })
            } catch (e) {
              return sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
            }
          }
          // ⚠️ 2026-11-22 boss：「地址要加密显示」⇒ 但**boss要能核对** ⇒ 给一条
          //   「显示完整地址」的动作（**boss主动点**才给明文，不是默认就摊开）。
          if (op === 'reveal') {
            const name = normalizeChannelName(payload.channel)
            if (!name) return sendJson(res, { ok: false, error: '通道名不对' }, 400)
            const table = readChannelTable(_chFiles)
            const url = name === 'default' ? table.defaultUrl : (table.channels || {})[name]
            if (!url) return sendJson(res, { ok: false, error: '这一档还没填地址' }, 400)
            return sendJson(res, { ok: true, channel: name, url })
          }
          // 单独存备注（不改地址）
          if (op === 'notes') {
            try {
              const n = writeChannelNotes(payload.notes || {}, CHANNEL_NOTES_FILE)
              return sendJson(res, { ok: true, count: n.count })
            } catch (e) {
              return sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
            }
          }
          if (op === 'test') {
            const name = normalizeChannelName(payload.channel)
            if (!name) return sendJson(res, { ok: false, error: '通道名不对' }, 400)
            const r = await pushTaskResult({
              channel: name,
              title: '哨兵系统 · 通道测试',
              text: '这是一条**通道测试**消息。\n\n看到它说明 ' + name.toUpperCase()
                + ' 这个通道是通的；以后指定这个通道的任务，结果会推到这里。',
              channelsFile: _chFiles || undefined,
              reportDir: join(dir, '报告', '推送测试'),
              ledgerFile: join(dir, '报告', '推送测试', '推送台账.jsonl'),
            })
            return sendJson(res, r)
          }
          return sendJson(res, { ok: false, error: '不认识的操作：' + op }, 400)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 定时关机（boss 2026-10-21 22:03 定）。
     *
     * GET  → 查状态（开关 / 演练还是真关 / 今天会不会关 / 还有几分钟 / 有哪些问题）
     * POST → 做动作：
     *   { op:'save',    ...配置 }        改配置（时刻/模式/频次/绑定任务/演练开关）
     *   { op:'cancel' }                 取消一次待执行的关机
     *   { op:'testNotify' }             只发一条通知（验通道通不通，不关机）
     *   { op:'dryRunNow' }              立刻走一遍演练（发通知 + 走倒计时，不关机）
     *
     * ⚠️ 关机是不可逆动作，所以：
     *   · 默认关闭
     *   · 默认演练模式（只发通知不真关）
     *   · 真关机要boss在界面上明确把演练开关关掉
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/shutdown',
      async handler(req, res) {
        const isPost = String(req.method || 'GET').toUpperCase() === 'POST'
        if (!isPost) {
          try {
            sendJson(res, await shutdownStatus())
          } catch (e) {
            sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
          }
          return
        }
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const op = String(payload.op || '')

          // ⚠️⚠️ 2026-10-22 01:05 加：**试跑**（boss 00:55 事故的直接补救）
          //
          //   事故经过：我为了测「提前 10 分钟提醒」这个功能，
          //   **去改了生产配置的时刻**（改成 00:55）→ 到点真的关了机 →
          //   反复开关机，boss的工作被打断。
          //   ⇒ 教训：**验功能不能碰生产配置**。
          //
          //   现在的规矩：
          //   · 「试跑」**不改任何生产配置**（不写全局配置、不写状态文件）
          //   · 「试跑」**永远不真关机**（不调 shutdown）
          //   · 它只把「按你给的设置，到点会发生什么」演一遍给你看
          //   ⇒ boss要自己手动设一个来测时，就在界面上设，**别让 AI 动生产配置**。
          if (op === 'dryRunCheck') {
            try {
              // 用传进来的参数**在内存里**算，不落盘
              const probe = {
                enabled: true,
                dryRun: true,
                mode: String(payload.mode || 'time'),
                at: String(payload.at || ''),
                freq: String(payload.freq || 'once'),
                weekdays: Array.isArray(payload.weekdays) ? payload.weekdays : [],
                taskId: String(payload.taskId || ''),
                afterMinutes: Number(payload.afterMinutes || 10),
              }
              const now = new Date()
              const out = {
                ok: true,
                probe,
                steps: [],
                wouldShutdown: false,
                note: '这是试跑：没有改任何设置，也没有关机。',
              }
              // 第一步：频次判定
              const freq = await shutdownFreqAllows(probe, now)
              out.steps.push('① 频次「' + probe.freq + '」：' + freq.reason
                + (freq.error ? '（判不出来）' : (freq.run ? ' → 这次会执行' : ' → 这次不执行')))
              // 第二步：时刻判定
              if (probe.mode === 'time') {
                const slot = shutdownSlotFor(probe, now)
                const at = hm2min(probe.at)
                if (at === null) {
                  out.steps.push('② 时刻：没填或格式不对')
                } else {
                  const nowMin = now.getHours() * 60 + now.getMinutes()
                  let diff = at - nowMin
                  if (diff < 0) diff += 24 * 60
                  out.steps.push('② 时刻：' + min2hm(at) + '（还有 ' + diff + ' 分钟）')
                  const nslot = shutdownNotifySlotFor(probe, now)
                  out.steps.push('③ 提前提醒：' + (nslot !== null
                    ? '**这一轮就会发提醒**（提前 ' + SHUTDOWN_NOTIFY_LEAD_MIN + ' 分钟）'
                    : '还没到提醒点（' + min2hm(at) + ' 前 ' + SHUTDOWN_NOTIFY_LEAD_MIN + ' 分钟会提醒）'))
                  out.wouldShutdown = freq.run
                }
              } else {
                out.steps.push('② 模式二：等「' + (probe.taskId || '（没选任务）') + '」跑完，'
                  + '然后倒计时 ' + probe.afterMinutes + ' 分钟')
                out.steps.push('③ 跑完后会先发一次提醒，再真关机')
                out.wouldShutdown = freq.run && !!probe.taskId
              }
              if (freq.run) {
                out.steps.push('④ 最终：到点会**发出关机命令**（真关机）'
                  + '（boss手动在界面上设、且把演练开关关掉才会这样）')
              } else {
                out.steps.push('④ 最终：今天不会执行')
              }
              sendJson(res, out)
            } catch (e) {
              sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
            }
            return
          }

          if (op === 'save') {
            // 校验：时刻格式、星期几、绑定任务
            const patch = {}
            if (typeof payload.enabled === 'boolean') patch.enabled = payload.enabled
            if (typeof payload.dryRun === 'boolean') patch.dryRun = payload.dryRun
            if (payload.mode) {
              const m = String(payload.mode)
              if (m !== 'time' && m !== 'task') {
                return sendJson(res, { ok: false, error: '模式不对：' + m }, 400)
              }
              patch.mode = m
            }
            if (payload.at !== undefined) {
              const at = String(payload.at || '').trim()
              if (at && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(at)) {
                return sendJson(res, { ok: false, error: '时刻格式不对，要 HH:mm' }, 400)
              }
              patch.at = at
            }
            if (payload.freq) {
              const f = String(payload.freq)
              if (['once', 'daily', 'weekly', 'workday'].indexOf(f) < 0) {
                return sendJson(res, { ok: false, error: '频次不对：' + f }, 400)
              }
              patch.freq = f
            }
            if (payload.weekdays !== undefined) {
              const ws = Array.isArray(payload.weekdays) ? payload.weekdays : []
              const clean = ws.map((x) => Number(x)).filter((x) => x >= 1 && x <= 7)
              patch.weekdays = Array.from(new Set(clean)).sort()
            }
            if (payload.taskId !== undefined) {
              const t = String(payload.taskId || '').trim()
              if (t) {
                const exists = readOwnTasks().some((x) => x.id === t)
                if (!exists) {
                  return sendJson(res, { ok: false, error: '哨兵任务里没有「' + t + '」这条' }, 400)
                }
              }
              patch.taskId = t
            }
            if (payload.afterMinutes !== undefined) {
              const n = Number(payload.afterMinutes)
              if (!Number.isFinite(n) || n < 1 || n > 120) {
                return sendJson(res, { ok: false, error: '延后分钟数要在 1-120 之间' }, 400)
              }
              patch.afterMinutes = n
            }

            // ⚠️⚠️ 2026-10-22 01:10 加硬闸（boss 00:55 事故的直接补救）：
            //   「从演练切到真关机」这一步**必须显式确认**。
            //   事故原因：为了测一个功能去改生产配置的时刻 → 到点真的关了机。
            //   ⇒ 现在：dryRun 从 true 变成 false（或者打开总开关且要真关机），
            //      必须同时带 confirmRealShutdown=true，否则**拒收**。
            const curCfg = readShutdownConfig()
            const wantReal = patch.dryRun === false
            const wasReal = curCfg.dryRun === false
            if (wantReal && !wasReal && payload.confirmRealShutdown !== true) {
              return sendJson(res, {
                ok: false,
                error: '这一步会打开「真关机」（到点直接关电脑，不可撤销）。'
                  + '要继续请再点一次「确定要真关机」，或者先用「试跑」看看会发生什么。',
                needConfirm: true,
              }, 400)
            }

            const saved = writeShutdownConfig(patch)
            // 改了配置，之前排好的那一次要作废（免得旧配置突然生效）
            const st = readShutdownState()
            if (st.phase === 'armed' || st.phase === 'notified' || st.phase === 'countdown' || st.phase === 'watching') {
              writeShutdownState(Object.assign({}, st, {
                phase: 'idle', lastResult: '配置改了，之前排的那次已作废', lastAt: fmtLocal(Date.now()),
              }))
            }
            sendJson(res, { ok: true, config: saved, status: await shutdownStatus() })
            return
          }

          if (op === 'cancel') {
            const r = await cancelShutdown()
            sendJson(res, { ok: true, ...r, status: await shutdownStatus() })
            return
          }

          if (op === 'testNotify') {
            const n = await notifyShutdown('哨兵系统 · 通知测试',
              '这是一条测试通知。看到即代表通知通道可用（演练模式，不关机）。')
            sendJson(res, { ok: true, notified: n.sent, error: n.error || '', status: await shutdownStatus() })
            return
          }

          if (op === 'dryRunNow') {
            // 立刻走一遍演练：发通知 + 走完倒计时流程，但**不关机**
            const cfg = readShutdownConfig()
            const before = readShutdownState()
            const r = await doShutdown('哨兵系统 · 演练（不关机）')
            writeShutdownState(Object.assign({}, before, {
              phase: 'dryrun', lastAt: fmtLocal(Date.now()),
              lastResult: '演练跑完：只发了通知，电脑没有关',
            }))
            sendJson(res, { ok: true, dryRun: true, notified: r.notified, status: await shutdownStatus() })
            return
          }

          sendJson(res, { ok: false, error: '不认识的操作：' + op }, 400)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    /** 模式二要绑的哨兵任务清单。 */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/shutdown-tasks',
      handler(req, res) {
        try {
          sendJson(res, { ok: true, items: shutdownTaskOptions() })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/holiday',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const year = url.searchParams.get('year') || String(new Date().getFullYear())
          // 默认只读本地；refresh=1 才强制重算一次
          const refresh = url.searchParams.get('refresh') === '1'
          sendJson(res, await holidayList(year, refresh))
        } catch (e) {
          sendJson(res, { ok: false, reason: String(e?.message ?? e) })
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/day-modes',
      handler(req, res) {
        // 日期模式清单 + 放假数据状态（界面提示用）
        //   ⚠️ boss 2026-10-21 22:45 定的：过 12/30 要提示重新联网拉取
        try {
          sendJson(res, Object.assign({
            ok: true,
            modes: [
              { id: 'daily', name: '每天', hint: '每天都跑。上面选的时刻就是每天的跑点。' },
              { id: 'once', name: '只做 1 次', hint: '只跑一次，跑完就不再排（仍留在清单里，标成「已跑完」）' },
              { id: 'trade', name: 'A 股交易日', hint: '只在交易日跑（周一至周五且交易所不开市）' },
              { id: 'holiday', name: '法定节假日', hint: '只在法定工作日跑（周和补班日跑；放假的日子不跑）。数据要联网拉' },
              { id: 'weekly', name: '自定义（星期几）', hint: '按你勾的星期几跑' },
              // ⚠️ 2026-10-22 加：「按月选日」（每月 1 号 / 每季 1 号 / 每年 1 月 1 日）
              //   boss 15:25 原话：「财务数据是每季度才更新一次的…每个月1号更新一次就行，不需要每天都更新」
              //   ⚠️ 这份清单原来只列 6 档 → 加了新模式忘了同步它，
              //      自测当场抓到（界面上选不到新档 = 功能等于没做）。
              { id: 'monthly', name: '按月选日（几月几号）', hint: '每月 1 号 / 每季 1 号 / 每年 1 月 1 日。填年份=只跑那一年。不用联网' },
              { id: 'lunar', name: '农历（生日）', hint: '按农历几月几号跑（每年一次，公历日期每年都不一样）。不用联网' },
              // ⚠️ 2026-12-02 补：这一份清单之前只列 7 档，漏了 ondate / everyndays
              //   （跟 /api/sentinel/modes 那两份口径不一致）。现在补齐，两份保持一致。
              { id: 'ondate', name: '指定某一天', hint: '就那一天跑一次（如「10 月 30 日回看验证」）。不用联网' },
              { id: 'everyndays', name: '每隔 N 天', hint: '从「算起那天」起每 N 天跑一次。错过不补，下一个节点照常' },
            ],
          }, holidayDataState()))
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/recycle',
      handler(req, res) {
        try {
          const items = listRecycle()
          // ⚠️ 2026-10-24 00:5x：补一个 `workspace`（界面「工作区」列要用）。
          //   从原件 XML 里读，读不到就是空串（界面显示「—」）。
          sendJson(res, {
            ok: true,
            keepDays: KEEP_DAYS,
            items: items.map((it) => ({ ...it, workspace: recycleWorkspace(it) })),
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 流程监控 · 读各流程的体检产物（boss 2026-10-29 12:5x 拍板 A 方案）。
     *
     * ## boss要什么
     * 「把整个晨报的流程纳入在监控里面，确保它能够正确运行……在哨兵系统的 tab 页里面，
     *   待办事项后面加一个流程监控」。另加一句：「二级栏目里面可以考虑到后面还会有
     *   监控其他流程的项目，目前因为晨报是我们最重的一个项目。但是后面还会有其他的」
     *
     * ## 设计口径（关键，别改坏扩展性）
     * **本接口只做「读 + 归一」，不跑脚本、不重算判据。**
     *   判据永远在体检脚本里（单一真源）——页面说好、巡检说坏这种两套口径打架不会再出现。
     *
     * **二级栏目 = `pipelines` 数组的每一项**：
     *   · 现在只有「晨报系统」一组（读 `晨报链体检_<日期>.json`）
     *   · 以后加研报/公告等流程，只要那个流程的脚本也落一份
     *     `{ id, name, desc, total, passed, failed, pending, ok, stages[] }` 的 JSON，
     *     放进 `PIPELINE_DIRS` 里登记一下目录即可，**前端一行不用改**。
     *
     * ## 数据来源
     *   ① `晨报链体检_<日期>.json`（check_morning_chain_20261029.py 每天 15:40 落）
     *   ② 兜底：如果没有 JSON，就现场解析同名 `.md`（老版本产物只有 MD）
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/pipeline',
      async handler(req, res) {
        try {
          const GEN = new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const dateStr = String(GEN.getFullYear()) + pad(GEN.getMonth() + 1) + pad(GEN.getDate())

          // ── 流程产物登记表：以后加新流程，往这里加一行 ──────────────
          //   dir     = 产物目录
          //   prefix  = 文件名前缀（<prefix>_<日期>.json / .md）
          //   id/name/desc = 二级栏目显示名
          const PIPELINE_DIRS = [
            {
              id: 'morning',
              name: '晨报系统',
              desc: '采集→判读→出稿→校验→推送→归档→录入→后处理（10 环节）',
              dir: '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\outputs\\晨报链体检',
              prefix: '晨报链体检',
            },
            // 以后加（示例，注释状态别启用）：
            // { id: 'research', name: '研报消化', desc: '...', dir: '...', prefix: '研报体检' },
          ]

          /** 读一个流程的最新 JSON（优先今天，其次目录里最新一份）。 */
          function readPipeline(p) {
            const candidates = []
            const todayJson = p.prefix + '_' + dateStr + '.json'
            candidates.push({ path: join(p.dir, todayJson), today: true })
            // 目录里按名倒序找最新 .json（容忍今天还没跑、看昨天的）
            try {
              const files = readdirSync(p.dir)
                .filter((f) => f.startsWith(p.prefix + '_') && f.endsWith('.json'))
                .sort()
                .reverse()
              for (const f of files.slice(0, 3)) {
                candidates.push({ path: join(p.dir, f), today: (f === todayJson) })
              }
            } catch { /* 目录不存在就只靠今天那份 */ }

            for (const c of candidates) {
              try {
                if (!existsSync(c.path)) continue
                const obj = JSON.parse(readFileSync(c.path, 'utf8'))
                // 兼容「单流程对象」和「{pipelines:[...]}」两种写法
                if (obj && Array.isArray(obj.pipelines)) {
                  for (const rec of obj.pipelines) {
                    if (String(rec.id || '') === p.id) {
                      return { ...rec, isToday: c.today, source: c.path }
                    }
                  }
                  continue
                }
                if (obj && Array.isArray(obj.stages)) {
                  return {
                    id: obj.id || p.id,
                    name: obj.name || p.name,
                    desc: obj.desc || p.desc,
                    total: obj.total ?? obj.stages.length,
                    passed: obj.passed ?? obj.stages.filter((s) => s.state === 'ok').length,
                    failed: obj.failed ?? obj.stages.filter((s) => s.state === 'bad').length,
                    pending: obj.pending ?? obj.stages.filter((s) => s.state === 'pending').length,
                    ok: obj.ok === true,
                    stages: obj.stages,
                    generated_at: obj.generated_at || '',
                    isToday: c.today,
                    source: c.path,
                  }
                }
              } catch { /* 这份坏了就看下一份 */ }
            }
            return {
              id: p.id, name: p.name, desc: p.desc,
              total: 0, passed: 0, failed: 0, pending: 0, ok: null, stages: [],
              isToday: false, source: '',
              missing: true,
              note: '今天/最近没有体检产物（脚本没跑或路径不对）',
            }
          }

          const pipelines = PIPELINE_DIRS.map(readPipeline)

          // 顶层汇总：只要有一组不 ok 或缺失，整体就不是全绿
          const anyBad = pipelines.some((x) => x.ok === false || x.missing === true)
          const anyStale = pipelines.some((x) => x.missing !== true && x.isToday !== true)
          const allOk = pipelines.every((x) => x.ok === true && x.isToday === true)

          sendJson(res, {
            ok: true,
            generated_at: GEN.getFullYear() + '-' + pad(GEN.getMonth() + 1) + '-' + pad(GEN.getDate())
              + ' ' + pad(GEN.getHours()) + ':' + pad(GEN.getMinutes()) + ':' + pad(GEN.getSeconds()),
            state: (allOk ? 'ok' : (anyBad ? 'bad' : 'warn')),
            pipelines,
            hint: '判据在体检脚本里，本页只做展示；异常告警走已有的四层兜底（企微），不在这里重复推。',
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 待办事项 · 读清单（boss 2026-10-24 09:43 拍板）。
     *
     * 返回：按四象限分组的组 + 组内三层排序。
     * `?includeDone=1` 时把已完成的也带上（boss要回看/撤销时用）。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/todo',
      handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const includeDone = url.searchParams.get('includeDone') === '1'
          sendJson(res, { ok: true, ...listTodos({ includeDone }) })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 待办事项 · 加一条（哨兵界面自己用）。
     *
     * ⚠️ 与下面 `/api/todo/add` **是同一套逻辑**，只是路径不同：
     *   · `/api/sentinel/todo-add` —— 哨兵界面前端用（跟其它哨兵接口同一前缀）
     *   · `/api/todo/add`          —— `todo_bridge.py` 探测用（它的第一个候选路径）
     *   ⇒ 两个路径共用 `addTodo()`，**不写两套逻辑**。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/todo-add',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const title = payload.title || payload.task || payload.name || ''
          const r = addTodo({
            title,
            desc: payload.desc || payload.note || payload.description || '',
            detail: payload.detail || payload.content || payload.body || '',
            meta: payload.meta || {},
            kind: payload.kind || 'decide',
            urgent: payload.urgent === true,
            important: payload.important === true,
            dueAt: payload.dueAt || '',
            source: payload.source || 'sentinel',
            workspace: payload.workspace || '',
          })
          if (!r.ok) return sendJson(res, r, 400)
          sendJson(res, { ok: true, item: r.item })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    /**
     * 待办事项 · 加一条。
     *
     * ⚠️ 这个路径**故意与 `todo_bridge.py` 的第一个候选一致**（`/api/todo/add`）——
     *   那个适配层（10-20 boss定的「后面我会写一个待办事项的插件」）会依次探测
     *   `/api/todo/add` → `/api/todos/add` → …；我们实现第一个，它就自动接上，
     *   **不用改它的任何逻辑**。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/todo/add',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          // ⚠️ `todo_bridge.py` 发的字段是一堆别名（title/task/name/desc/…），
          //   这里按「先取 title，再退回 task/name」认，**不改适配层的现有逻辑**。
          const title = payload.title || payload.task || payload.name || ''
          const r = addTodo({
            title,
            desc: payload.desc || payload.note || payload.description || '',
            detail: payload.detail || payload.content || payload.body || '',
            meta: payload.meta || {},
            kind: payload.kind || 'decide',
            urgent: payload.urgent === true,
            important: payload.important === true,
            dueAt: payload.dueAt || '',
            source: payload.source || 'todo_bridge',
            workspace: payload.workspace || '',
          })
          if (!r.ok) return sendJson(res, r, 400)
          sendJson(res, { ok: true, item: r.item })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    /**
     * 待办事项 · 改状态（boss 09:43：「悬浮窗的设置状态可以改」）。
     *
     * status: pending / done / shelved / deleted
     * ⚠️ `done` 的语义＝**列表里消失、台账里留档**（可撤销），不是物理删除。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/todo-state',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const r = setTodoStatus(payload.id, payload.status, payload.patch)
          if (!r.ok) return sendJson(res, r, 400)
          sendJson(res, { ok: true, item: r.item })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    /**
     * 永久删除任务回收站里的一条（boss 2026-10-24 要的「删除」）。
     * ⚠️ 不可逆：原件一起删掉。前端必须先「二次确认」再调这里。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/recycle-purge',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const r = await purgeFromRecycle(payload.id)
          sendJson(res, { ok: true, ...r })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/restore',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const r = await restoreFromRecycle(payload.id)
          sendJson(res, { ok: true, ...r })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/modes',
      handler(req, res) {
        sendJson(res, { ok: true, modes: MODES })
      },
    }))

    // 回显：把客户端发来的原文原样退回，用来定位编码在哪一层丢的
    // （2026-10-19 查中文路径问题时的探针；留着，以后再遇编码问题先用它二分）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/echo',
      async handler(req, res) {
        const body = await readBody(req)
        let parsed = {}
        try { parsed = JSON.parse(body || '{}') } catch { parsed = { parseError: true } }
        // 逐层回显：请求体原文 → 解析后的字段 → 送进 PowerShell 之后的样子
        const wd = String(parsed.workdir || '')
        const psStr = (s) => "'" + String(s).replace(/'/g, "''") + "'"
        const round = await psFile(
          `$wdText = ${psStr(wd)}\nWrite-Output ("PS=[" + $wdText + "]")`,
          15000,
        ).catch((e) => ({ out: 'ERR ' + String(e).slice(0, 120) }))
        sendJson(res, {
          ok: true, len: body.length, body,
          bodyCodes: Array.from(body.slice(0, 40)).map((c) => c.charCodeAt(0)).join(','),
          parsedWorkdir: wd,
          parsedKeys: Object.keys(parsed).join(','),
          psRoundTrip: round.out || '',
        })
      },
    }))

    // 标记「这次跑完了，我看过了」——排序里「未读」就靠它区分
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-run-seen',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const n = markRunSeen(String(payload.sessionId || ''))
          sendJson(res, { ok: true, marked: n })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 删会话的公共动作（2026-10-27 18:0x 加）──────────────────────────
    //
    //   ⚠️⚠️ 病根（boss 2026-10-27 17:5x 报：「在哨兵任务里面删除了历史会话，
    //     它现在又回到了左边的窗口工作区的会话栏」）：
    //
    //     原来这个删除只做两件事：送回收站 + `unarchiveSession`（取消归档）。
    //     而 DSH 里 `unarchiveSession` 的语义是「**取消归档＝放回原来的位置**」——
    //     工作区的归属一直没动过 ⇒ 删完它就**回到原来那个工作区的侧栏**，
    //     点开是空的（文件已经在回收站）。
    //
    //     资料库插件 2026-10-26 修过**同一个病根**（先 detach 摘归属、再 unarchive），
    //     但那次修复**只落在资料库那一个插件文件里**，哨兵这个删除接口还是老写法
    //     ⇒ 同一个病，两处犯：资料库那边好了，哨兵这边照犯。
    //
    //   ⇒ 这里把资料库那套补齐（**顺序不能反**）：
    //     ① 摘工作区归属（detach）→ 摘完没有归属了，后面的 unarchive 才没有位置可回
    //     ② 取消归档（unarchive）
    //     ③ 清投影缓存 + 空壳目录（不清 → 跑到「未分组」变成点不开的空壳）
    //     ④ 通知 DSH「这条没了」（api-session/removed 广播）
    //     全部走服务层，**不手改 workspace.json**（手改 Host 内存不跟，界面反而读不到）。
    //
    //   实测依据（2026-10-27 17:52 boss批量删的 25 条）：
    //     回收站里 25 个 session.v4.jsonl.zstd（原路径都在研究下的哨兵任务会话），
    //     但账本里这 25 个 id 仍挂在「研究」工作区下 ⇒ 左栏冒出来的就是它们。

    /**
     * 把会话从它挂着的**所有工作区**里摘掉（走 DSH 服务层）。
     * 摘掉之后它就没有归属了 ⇒ 后面再 unarchive，它没有位置可回 ⇒ 不会回到左栏。
     */
    async function detachSessionFromWorkspaces(sessionId) {
      const id = String(sessionId || '').trim()
      const out = { detached: 0, owned: [], error: '' }
      if (!id) return out
      try {
        const reg = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
        if (!reg || typeof reg.list !== 'function') {
          out.error = '拿不到工作区登记服务'
          return out
        }
        for (const ws of (reg.list() || [])) {
          if (!ws || typeof ws.detachSession !== 'function') continue
          // 记一下它原来挂在哪个工作区下（ws.sessionIds 是过滤后的显示值，
          // 原始归属看 ws.record.sessionIds —— 只读，不改）。
          let owned = false
          try {
            owned = !!(ws.record && Array.isArray(ws.record.sessionIds) && ws.record.sessionIds.includes(id))
          } catch { owned = false }
          try {
            // 不属于这个工作区时它是个安全的空操作（账本自己会跳过），
            // 所以每个工作区都调一遍，不用先筛。
            await ws.detachSession(id)
            if (owned) { out.detached++; out.owned.push(String(ws.title || ws.path || ws.id || '')) }
          } catch (e) {
            out.error = out.error || ('摘归属失败：' + String((e && e.message) || e))
          }
        }
      } catch (e) {
        out.error = out.error || String((e && e.message) || e)
      }
      return out
    }

    /** 投影缓存里这个会话的那份 json 的路径（各处口径统一，别各写各的）。 */
    function sessionProjcacheFile(sessionId) {
      const id = String(sessionId || '').trim()
      if (!id) return ''
      return join(process.env.USERPROFILE || process.env.HOME || '',
        '.dsh', 'storages', 'session_projcache', 'sessions', id + '.json')
    }

    /** 清掉会话在**投影缓存**里的残留（不清 → 跑到「未分组」变成点不开的空壳）。 */
    function clearSessionProjcache(sessionId) {
      const id = String(sessionId || '').trim()
      if (!id) return 'none'
      try {
        const src = sessionProjcacheFile(id)
        if (!existsSync(src)) return 'none'
        unlinkSync(src)
        return 'cleared'
      } catch (e) {
        return 'error: ' + String((e && e.message) || e)
      }
    }

    /** 通知 DSH 和客户端「这个会话已经没了」（把界面名单里的旧条目摘掉）。 */
    function notifySessionRemoved(sessionId) {
      const id = String(sessionId || '').trim()
      if (!id) return false
      try {
        ctx.emit('api-session/removed', id)
        return true
      } catch { return false }
    }

    /** 会话文件在不在（磁盘判据：会话本体还在不在）。 */
    function sessionFileExists(sessionId) {
      const id = String(sessionId || '').trim()
      if (!id) return false
      try {
        const dir = findSessionDir(id)
        return !!(dir && existsSync(join(dir, 'session.v4.jsonl.zstd')))
      } catch { return false }
    }

    /** 会话最近还在动吗（投影缓存里的 lastPromptAt）——刚跑过的别当幽灵清掉。 */
    function sessionRecentlyActive(sessionId, withinMs) {
      const id = String(sessionId || '').trim()
      if (!id) return false
      try {
        const f = sessionProjcacheFile(id)
        if (!existsSync(f)) return false
        const j = JSON.parse(readFileSync(f, 'utf8'))
        const lp = Number(j?.record?.rows?.sessionListMetadata?.val?.lastPromptAt || NaN)
        if (!Number.isFinite(lp)) return false
        return (Date.now() - lp) < (withinMs || 30 * 60 * 1000)
      } catch { return false }
    }

    // ── 删掉一条运行记录（boss 2026-10-21 20:0x 要的）──────────────
    //
    //   boss：「在每个会话后面加一个『删除』按钮」「在里面增加一个『批量删除』的操作」
    //
    //   【删什么】
    //     ① 任务清单里那次运行的 `runs[]` 记录（**主目标**）
    //     ② 那次的会话文件 → **送 Windows 回收站**（不是硬删，留还原窗口）
    //
    //   【⚠️ 删除双闸门（AGENTS 铁律，凡删先走）】
    //     ① 删前查引用：这次运行的会话是不是**这条任务最新的那次**？
    //        是的话，`lastSessionId` 也要一起清（否则留个空指针）
    //     ② 先送回收站，不硬删
    //
    //   【不删什么】
    //     · 任务本身（任务还会照常跑）
    //     · 别的运行记录
    //     · 那次跑出来的产物文件（那在研究/管理各目录里，不归哨兵管）
    //
    //   参数：`{ ids: ['sessionId1', 'sessionId2', ...] }`（支持批量）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-run-delete',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const ids = Array.isArray(payload.ids) ? payload.ids.map((x) => String(x || '')).filter(Boolean)
            : (payload.sessionId ? [String(payload.sessionId)] : [])
          // ⚠️ 2026-10-22 补：**没有 sessionId 的运行记录也能删**。
          //   boss 10-22 17:0x 报：「历史完成里有两条没有删除按钮，不能删除」。
          //   根因：原来删除**只认 sessionId** ——
          //     · 前端：没有 sessionId 的行直接渲染成「—」，不给按钮（client.js 3826 行）
          //     · 后端：ids 里全是会话 id，没会话的记录压根匹配不上（这里 6238 行）
          //   而「没留下会话」的记录真实存在（早期回填的流水、失败那轮没开会话），
          //   它们在清单里就**永远删不掉** —— boss看到的就是「删不掉」。
          //   ⇒ 加一个「按 任务+时间 定位」的通道：params 传 { task, at }。
          const keys = Array.isArray(payload.keys) ? payload.keys.map((x) => String(x || '')).filter(Boolean) : []
          if (!ids.length && !keys.length) {
            return sendJson(res, { ok: false, error: '没给要删的会话 id 或记录定位（任务+时间）' }, 400)
          }

          const wanted = new Set(ids)
          const wantedKeys = new Set(keys)
          const removedRuns = []      // 删掉的运行记录
          const recycled = []         // 送进回收站的会话文件
          const failed = []

          // ① 从任务清单里摘掉这些运行记录
          const tasks = readOwnTasks()
          for (const t of tasks) {
            const runs = Array.isArray(t.runs) ? t.runs : []
            const keep = []
            for (const r of runs) {
              const sid = String(r?.sessionId || '')
              const at = String(r?.at || '')
              // 「任务+时间」定位键（前端 rowKey 的同款口径：没有会话 id 时用 at|task）
              const key = sid || (at + '|' + String(t.id || ''))
              const hit = (sid && wanted.has(sid)) || wantedKeys.has(key)
              if (hit) {
                removedRuns.push({ task: t.id, at, sessionId: sid })
              } else keep.push(r)
            }
            if (keep.length !== runs.length) {
              // ⚠️ 双闸门①：如果这条任务的最新会话正好被删，`lastSessionId` 也要清
              const lastSid = String(t.lastSessionId || '')
              const patch = { runs: keep }
              if (lastSid && wanted.has(lastSid)) patch.lastSessionId = ''
              // ⚠️⚠️ 2026-10-22 修（boss 17:0x 报「删不掉」的根因之二）：
              //   原来这里是 `writeOwnTasks({ patches: [{ id: t.id, ...patch }] })`，
              //   **两处都错**：
              //     ① 第一个参数漏了（writeOwnTasks 的签名是 (items, opts)）
              //     ② patches 传的是**数组**，而 writeOwnTasks 要的是**对象**
              //        （`{ [id]: fields }`，见它自己的 ② 打补丁那段）
              //   ⇒ 补丁**根本没打上** → 接口回报「删掉了 N 条」，清单里那条**还在**。
              //   这是**删除功能从 2026-10-21 建起来就有的 bug**，一直没人发现
              //   （因为boss当时删的都是有会话的记录，而那几条的会话文件回收站那步会报错，
              //    看起来像「删了」；运行记录其实压根没删掉）。
              await writeOwnTasks(tasks, { patches: { [t.id]: patch } })
            }
          }

          // ②⚠️ 先摘工作区归属（2026-10-27 补）——
          //   **必须在送回收站之前**：DSH 的「取消归档」语义是「放回原来的位置」，
          //   归属没摘掉的话，删完它就回到原来那个工作区的左栏（boss 10-27 17:5x 报）。
          //   资料库插件 10-26 修过同一个病根（detachFromLedger），那边好了，
          //   这边今天照犯 ⇒ 这次把两边合成一套。
          const detached = []
          for (const sid of ids) {
            const r = await detachSessionFromWorkspaces(sid)
            detached.push({ sessionId: sid, detached: r.detached, owned: r.owned, error: r.error })
            if (r.error) failed.push({ sessionId: sid, error: '摘工作区归属失败：' + r.error })
          }

          // ③ 会话文件送回收站（可还原）
          for (const sid of ids) {
            const dir = findSessionDir(sid)
            if (!dir) { failed.push({ sessionId: sid, error: '会话文件已经不在了' }); continue }
            const f = join(dir, 'session.v4.jsonl.zstd')
            if (!existsSync(f)) { failed.push({ sessionId: sid, error: '会话文件不在' }); continue }
            try {
              // 用 PowerShell 的回收站 API（跟资料库插件同一套做法）
              const safe = f.replace(/'/g, "''")
              const { out } = await ps(
                `Add-Type -AssemblyName Microsoft.VisualBasic;` +
                `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${safe}', ` +
                `[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, ` +
                `[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin);` +
                `Write-Output 'RECYCLED'`,
                25000,
              )
              if ((out || '').indexOf('RECYCLED') >= 0) {
                recycled.push(sid)
                // 空目录也清掉（DSH 不需要它）
                try {
                  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true })
                } catch { /* 清不掉无所谓 */ }
              } else {
                failed.push({ sessionId: sid, error: '送回收站没成功' })
              }
            } catch (e) {
              failed.push({ sessionId: sid, error: String(e?.message ?? e) })
            }
          }

          // ④ 从归档清单里拿掉（**在摘归属之后**——摘完它没有位置可回，取消归档也就回不去）
          try {
            const reg = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
            if (reg && typeof reg.unarchiveSession === 'function') {
              for (const sid of recycled) {
                try { await reg.unarchiveSession(sid) } catch { /* 拿不掉不算失败 */ }
              }
            }
          } catch { /* 没这服务就算了 */ }

          // ⑤ 清投影缓存 + 通知 DSH（2026-10-27 补：资料库 10-26/10-27 两次踩到）
          //    · 投影缓存不清 → 它跑到「未分组」变成点不开的空壳
          //    · 不发移除广播 → 客户端名单还挂着，看着像「又回来了」
          const projcache = []
          const notified = []
          for (const sid of ids) {
            projcache.push({ sessionId: sid, cache: clearSessionProjcache(sid) })
            if (notifySessionRemoved(sid)) notified.push(sid)
          }

          sendJson(res, {
            ok: true,
            removedRuns: removedRuns.length,
            recycled: recycled.length,
            failed,
            detail: { removedRuns, recycled, detached, projcache, notified },
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 清「幽灵会话」：账本里挂着、磁盘上文件已经没了的会话 ──────────
    //
    //   这就是boss 2026-10-27 17:5x 看到的「删了又回到左栏」的残留：
    //     10-21 建的那个删除接口只删文件 + 取消归档，**没摘工作区归属**
    //     ⇒ 那批会话的文件进了回收站，账本里还挂着 ⇒ 左栏冒出来一批点不开的空条目。
    //     （今天实测：17:52 删的 25 条，回收站里 25 个文件，账本里 25 个 id 还挂着。）
    //
    //   判据（三个都要满足才算幽灵，宁可漏不可错）：
    //     ① 工作区账本里挂着它
    //     ② 磁盘上会话文件**已经不在**（findSessionDir 找不到）
    //     ③ 它最近没在动（投影缓存里的 lastPromptAt 超过 30 分钟 ⇒ 不是正在跑的）
    //   默认**只查不改**（dryRun），确认清单后再传 { dryRun: false } 真清。
    //   清理走服务层（detach + 清缓存 + 发移除广播），**不手改 workspace.json**。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-ghost-cleanup',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const dryRun = payload.dryRun !== false
          const onlySentinel = payload.onlySentinel !== false
          const reg = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
          if (!reg || typeof reg.list !== 'function') {
            return sendJson(res, { ok: false, error: '拿不到工作区登记服务' }, 500)
          }
          // 归档清单里的先不碰（归档页那条路另有流程）
          const archived = new Set()
          try {
            const reg2 = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
            const raw = typeof reg2?.archivedSessionIds === 'function'
              ? reg2.archivedSessionIds()
              : reg2?.archivedSessionIds
            for (const x of (raw || [])) archived.add(String(x))
          } catch { /* 拿不到就当没有 */ }

          const ghosts = []
          const skipped = []
          const seen = new Set()
          for (const ws of (reg.list() || [])) {
            const rawIds = (ws.record && Array.isArray(ws.record.sessionIds))
              ? ws.record.sessionIds
              : (Array.isArray(ws.sessionIds) ? ws.sessionIds : [])
            for (const sid0 of rawIds) {
              const sid = String(sid0)
              if (!sid || seen.has(sid)) continue
              seen.add(sid)
              if (onlySentinel && sid.indexOf('sentinel-task-') !== 0) continue
              if (archived.has(sid)) { skipped.push({ sessionId: sid, why: '在归档清单里，走归档那条路' }); continue }
              if (sessionFileExists(sid)) continue
              if (sessionRecentlyActive(sid, 30 * 60 * 1000)) {
                skipped.push({ sessionId: sid, why: '最近 30 分钟还在动，可能正在跑' })
                continue
              }
              ghosts.push({ sessionId: sid, workspace: String(ws.title || ws.path || ws.id || '') })
            }
          }

          if (dryRun) {
            return sendJson(res, {
              ok: true, dryRun: true, count: ghosts.length, ghosts, skipped,
              note: '只查不改；确认无误后传 { dryRun: false } 真清',
            })
          }

          const cleaned = []
          for (const g of ghosts) {
            const r = await detachSessionFromWorkspaces(g.sessionId)
            const cache = clearSessionProjcache(g.sessionId)
            const notified = notifySessionRemoved(g.sessionId)
            cleaned.push({
              ...g, detached: r.detached, owned: r.owned, cache, notified,
              error: r.error || '',
            })
          }
          sendJson(res, { ok: true, dryRun: false, count: cleaned.length, cleaned, skipped })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 还原一个被归档的会话（boss 2026-10-21 17:1x 提的）──────────
    //
    //   boss原话：「这一条我打不开，是因为我们把会话归档了所以打不开吗？」
    //   → **是**。DSH 里归档的会话**打不开**（必须先取消归档才能打开）——
    //     这是 DSH 的规矩，资料库插件也是这么绕的（restoreSession → reg.unarchiveSession）。
    //
    //   所以「历史完成」里那些被归档的记录，**光显示出来没用**（点不开），
    //   得给一个「还原并打开」的入口。
    //
    //   ⚠️ 走服务层（reg.unarchiveSession），**不手改登记表**：
    //     手改的话 Host 内存里的账本没跟着变，界面反而读不到（资料库 20:00 实测踩过）。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-unarchive',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const sid = String(payload.sessionId || '').trim()
          if (!sid) return sendJson(res, { ok: false, error: '没给会话 id' }, 400)
          const reg = ctx.get ? ctx.get('workspaceRegistry') : null
          if (!reg || typeof reg.unarchiveSession !== 'function') {
            return sendJson(res, { ok: false, error: '这个环境没有工作区登记服务，还原不了' }, 400)
          }
          // ⚠️⚠️ 2026-10-21 17:3x 加这道校验（实测发现的坑）：
          //   `unarchiveSession(不存在的id)` **不报错**，直接返回成功 →
          //   接口会对一个**根本没归档过**的会话报「还原好了」= **假成功**。
          //   后果：界面以为还原了，其实会话还是打不开（而且白记一笔"已看"）。
          //   → 先查它**到底在不在归档清单里**，不在就如实说。
          if (!archivedSessionIds().has(sid)) {
            return sendJson(res, {
              ok: false,
              error: '这个会话不在归档清单里（没归档过，或者已经还原过了）',
            }, 400)
          }
          await reg.unarchiveSession(sid)

          // ⚠️⚠️ 还原完**还不够**：还得把它**挂回工作区**，否则照样打不开。
          //
          //   实测（17:3x）：`unarchiveSession` 只把会话从**归档清单**里拿掉，
          //   **不会自动挂回工作区** → 它变成「没归档、但也不在任何工作区下」的状态。
          //   而 DSH 打开会话的条件是（从 app.asar 读出来的）：
          //     `reusable = 不在归档清单 && (工作区 === undefined || 工作区.sessionIds 包含它)`
          //   → 不挂回工作区 = **打不开**。
          //
          //   挂回哪个工作区：按 cwd 找**一级**工作区（boss 10-21 定的规矩）。
          //   ⚠️ attachSession 要求「会话的 cwd 精确等于工作区路径」，
          //   而老会话的 cwd 是**二级目录**（如 研究\核心资产\研究数据库\scripts）
          //   → 挂不上去。这种**如实报出来**，不假装成功。
          let attached = ''
          let attachNote = ''
          try {
            const sids = []
            const hdr = readSessionHeaderCwd(sid)
            if (hdr) {
              const ws = resolveWorkspaceFor(hdr) || await workspaceForPath(hdr)
              if (ws && !ws.error && typeof ws.attachSession === 'function') {
                await ws.attachSession(sid)
                attached = String(ws.path || ws.title || '')
              } else {
                attachNote = '这个会话的工作目录（' + hdr + '）跟现役工作区对不上，挂不回去'
              }
            } else {
              attachNote = '读不到这个会话的工作目录'
            }
          } catch (e) {
            attachNote = '挂回工作区失败：' + String(e?.message ?? e)
          }

          // 还原了 → 这一条**算boss看过了**（他明确要看它）
          markRunSeen(sid)
          sendJson(res, {
            ok: true, sessionId: sid, restored: true,
            attached, attachNote,
            // 挂不回去 → boss还是打不开，要**明说**，不能报个"好了"就完事
            openable: !!attached,
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 只把会话挂回工作区（不改目录、不还原）—— 用来验证 header 改动生效没 ──
    //
    //   2026-10-21 19:2x 加：改完会话 header 的 cwd 之后，要验证「DSH 认不认新 cwd」，
    //   唯一可靠的办法就是**真去 attach 一次**（attachSession 会读 header 校验 cwd）。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-attach-only',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const sid = String(payload.sessionId || '').trim()
          if (!sid) return sendJson(res, { ok: false, error: '没给会话 id' }, 400)
          const cwd = readSessionHeaderCwd(sid)
          if (!cwd) return sendJson(res, { ok: false, error: '读不到会话的 cwd' }, 404)
          const ws = resolveWorkspaceFor(cwd) || await workspaceForPath(cwd)
          if (!ws || ws.error) {
            return sendJson(res, { ok: false, error: '找不到对应的工作区', cwd }, 400)
          }
          await ws.attachSession(sid)
          sendJson(res, { ok: true, sessionId: sid, cwd, workspace: String(ws.path || '') })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 「打不开会话」的诊断落盘（2026-10-26 15:0x 加）──────────────
    //
    //   为什么单独开一个落盘接口：boss报「红字一闪就消失，我拿不到诊断」。
    //     · 诊断只打在界面红字上 ⇒ 依赖boss看得见、来得及截屏，**这条路不可靠**
    //     · 而且前端有 bug：报错后紧跟 setTick 触发重新加载，
    //       加载 effect 里 setErr(null) 把刚写的错误**冲掉了** ⇒ 一闪就没
    //   ⇒ 改成前端把诊断 POST 到这里**落盘**，assistant直接读文件，
    //     不再靠boss的眼睛当传感器。
    //
    //   纯诊断文件，不参与任何判据；写不进也不影响主流程。
    const openDiagFile = join(dir, '打开会话诊断.jsonl')
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/open-diag',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = { raw: String(body || '').slice(0, 2000) } }
          const line = JSON.stringify({
            at: fmtLocal(Date.now()),
            sessionId: String(payload.sessionId || ''),
            err: String(payload.err || '').slice(0, 4000),
            diag: payload.diag || null,
          }) + '\n'
          try { appendFileSync(openDiagFile, line, 'utf8') } catch { /* 写不进不影响主流程 */ }
          sendJson(res, { ok: true, file: openDiagFile })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── ⛔ 这个接口已停用（2026-10-21 20:0x，留着是为了明确拒绝）──────
    //
    //   历史：boss 18:2x 提「二级目录改一级」，我做了这个接口，
    //   想用 `ctx.agents.create({sessionId:已有id})` 复用会话改目录。
    //
    //   ⛔ **这条路是死的，而且危险**：
    //     ① `agents.create({sessionId:已有})` → 报 `already exists`，根本走不通
    //     ② 后来我改去**手改会话文件 header 的 cwd** → **把 7 条会话改坏了**：
    //        DSH 要求「header 的 cwd」跟「文件实际所在目录名」对应，只改一边就判损坏，
    //        而且**一条坏文件会让整个会话列表都读不出来**。
    //        19:1x 改坏 → 20:00 全部回滚 → 零数据损失。
    //        完整记录见 `文档总纲.md` 的「二·十三」。
    //
    //   ✅ **正确做法**：DSH 内置工具 `working_directory({cd})`，
    //      它往会话**追加一条 `working-directory/change` 事件**，不是改 header。
    //
    //   boss 20:0x 定：那 7 条**不折腾了**（方案 B）—— 它们是早期会话，内容已看过，
    //   新任务重跑会产出新会话（cwd 已经是一级）。
    //
    //   → 这个接口**保持停用**，调它直接返回"已停用 + 原因"，
    //     免得以后有人（包括我）又以为它能用。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-set-cwd',
      async handler(req, res) {
        sendJson(res, {
          ok: false,
          disabled: true,
          error: '这个接口已停用：改会话工作目录不能手改会话文件（会把会话改坏）。'
            + '正确做法是用 DSH 官方工具 working_directory，它追加 working-directory/change 事件。'
            + '详见 文档总纲.md 的「二·十三」。',
        }, 410)
      },
    }))

    // ── 单条哨兵任务的详情（点开那一行时取）────────────────────
    // boss 2026-10-20：「所有的任务，现在都不能打开看到详细内容，也不能够做编辑」。
    // 所以详情要一次给全：提示词全文、触发方式、日型、目录、上次跑的情况、跑过几次。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-task-detail',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const id = String(url.searchParams.get('id') || '')
          const items = readOwnTasks()
          const t = items.find((x) => x.id === id)
          if (!t) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 404)
          const cfgs = listTaskConfigs()
          const gfb = globalFallbacks()
          const cfg = cfgs[t.id] || {}
          const now = new Date()
          sendJson(res, {
            ok: true,
            item: {
              ...t,
              nextRun: ownNextRun(t, now),
              scheduleText: ownScheduleText(t),
              modeText: ownModeText(t),
              // 跑过几次（历史流水）
              runCount: Array.isArray(t.runs) ? t.runs.length : 0,
              runs: (Array.isArray(t.runs) ? t.runs : []).slice().reverse(),
              // 模型
              model: cfg.model ? (normalizeModelRef(cfg.model) || {}).label || '' : '',
              modelId: cfg.model ? (normalizeModelRef(cfg.model) || {}).id || '' : '',
              fallbacks: gfb.map((x) => (x ? x.label : '')),
            },
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 给已跑过的会话改名（boss 2026-10-21 第 3 点）──────────────
    // 场景：任务已经跑过了，标题是 DSH 从提示词开头自动截的（「**现在立刻执行…」」），
    //   跟任务名对不上。改任务名不会自动改**已经跑出来**的那些会话的标题，
    //   所以要有一个「把这条任务跑过的会话都改成任务名」的入口。
    //
    // ⚠️ 改不了的不硬来：会话可能已经不在内存里（跑完被回收），
    //   那就如实报「改名失败几条」，不假装全改好了。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-rename-sessions',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { payload = {} }
          const id = String(payload.id || '')
          const items = readOwnTasks()
          const t = items.find((x) => x.id === id)
          if (!t) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 400)
          const wanted = String(payload.title || t.title || t.id || '').trim()
          if (!wanted) return sendJson(res, { ok: false, error: '新名字是空的' }, 400)

          // ⚠️ 标题服务是**退路**，不是必需（2026-10-21 真机查实）：
          //   DSH 自己的会话改名走的是 `sessions.using(...)` → `binding.session.rename()`，
          //   **不依赖 sessionTitle 服务**。
          //   所以这里**不能**因为没有标题服务就拒掉 —— 那会把能改的场景说成不能改。
          const titles = (typeof ctx.get === 'function' ? ctx.get('sessionTitle') : null) || null
          // ⚠️⚠️ 这里**必须用 ctx.get('sessions')**，不能写 ctx.sessions（2026-10-21 真机抓到）。
          //
          //   `sessions` 是**注入式服务**，插件没在 inject 里声明它，
          //   所以直接访问 `ctx.sessions` 会抛：
          //     "cannot get property \"sessions\" without inject"
          //   → 整个改名接口 500。
          //   正确拿法：`ctx.get('sessions')`（本文件第 908、3652 行也是这么拿的）。
          const sessions = (typeof ctx.get === 'function' ? ctx.get('sessions') : null) || null
          if (!sessions || typeof sessions.using !== 'function') {
            return sendJson(res, { ok: false, error: '拿不到会话列表服务' }, 400)
          }

          // 这条任务跑过哪些会话（用流水里记的 sessionId）
          const ids = []
          if (t.lastSessionId) ids.push(String(t.lastSessionId))
          for (const r of (Array.isArray(t.runs) ? t.runs : [])) {
            const sid = String(r?.sessionId || '')
            if (sid && !ids.includes(sid)) ids.push(sid)
          }

          let renamed = 0
          const failed = []
          for (const sid of ids) {
            try {
              // ⚠️⚠️ 用 DSH **官方**的改名路（2026-10-21 真机抓到的关键差别）：
              //
              //   `sessions.using(sessionId, {source}, (ref) => ref.binding.session.rename(title))`
              //   —— 这是 DSH 自己给「重命名会话」功能用的那条路。
              //
              //   为什么不能用 `sessions.get(sid)`：
              //     `get` 只查**当前活着的会话表**（实测活表里只有 13 个），
              //     跑完被回收的旧会话**磁盘上有、投影也在，但不在活表里** →
              //     get 返回空 → 一律报「会话已经不在了」（**其实它在，只是没载入**）。
              //     `using` 走的是 `manager.get(id).open()` → **会把磁盘上的会话打开载入**，
              //     所以旧会话也改得了。
              //
              //   两条路的改名动作不同：
              //     · using → `ref.binding.session.rename(title)`（会话自己的改名）
              //     · 另一条 → `ctx.get('sessionTitle').rename(session, title)`（标题服务）
              //   这里**先试 using 的官方路**（能开旧会话），失败再退回标题服务那条。
              let done = false
              try {
                const r = await sessions.using(sid, { source: 'workspaceOperation' }, async (ref) => {
                  await ref.binding.session.rename(wanted)
                  return true
                })
                if (r && r.ok !== false) { renamed++; done = true }
              } catch (e) {
                // 走官方路失败 → 记一笔，继续试下一条路
                const why = String(e?.message ?? e)
                if (!done) {
                  // 退路：标题服务直接改名（对**还活着**的会话有效）
                  try {
                    const session = typeof sessions.get === 'function' ? sessions.get(sid) : null
                    if (session && titles && typeof titles.rename === 'function') {
                      const accepted = titles.rename(session, wanted)
                      renamed++
                      if (accepted && accepted.title) t.sessionTitle = String(accepted.title)
                      done = true
                    } else if (!session) {
                      failed.push({ sessionId: sid, why: '打不开这个会话：' + why })
                      continue
                    }
                  } catch (e2) {
                    failed.push({ sessionId: sid, why: String(e2?.message ?? e2) })
                    continue
                  }
                }
              }
              if (done) continue
            } catch (e) {
              failed.push({ sessionId: sid, why: String(e?.message ?? e) })
            }
          }
          // 2026-10-21：改精确补丁写（并发覆盖修复）——只写 sessionTitle 这一个字段，
          //   不把「本轮开头读的整份快照」盖回去
          const _titlePatches = {}
          if (t.sessionTitle !== undefined) _titlePatches[t.id] = { sessionTitle: t.sessionTitle }
          writeOwnTasks(items, { patches: _titlePatches })
          sendJson(res, { ok: true, renamed, failed, total: ids.length, title: wanted })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 自检（只读）：报告「现在跑的是哪份代码、代码里有没有新东西」────────
    // 为什么要有（2026-10-21 boss重启后我没法确认新代码有没有真上）：
    //   页面端在浏览器里，主机端在内存里，**光看磁盘上的文件不算数**。
    //   这个接口从**正在跑的这一份**代码里读出标记，
    //   所以「boss重启后到底生效没有」一条命令就能问出来。
    //
    //   ⚠️ 只读：不改任何东西。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/selfcheck',
      async handler(req, res) {
        try {
          // 这几段标记是「这一轮改动的证据」，跑的就是带标记的那份
          const marks = {
            // ① 历史排序四层（sortHistoryRows）
            sortHistoryRows: /function sortHistoryRows/.test(SELF_SOURCE),
            // ② 会话改名（sessionTitle.rename）
            sessionRename: /sessionTitle/.test(SELF_SOURCE) && /own-rename-sessions/.test(SELF_SOURCE),
            // ③ 改时刻后重算补跑标记
            catchUpRecalc: /改时刻.*重算|needsCatchUp = \(at !== null/.test(SELF_SOURCE),
            // ④ 只用 ctx.get('sessions')（不许再写 ctx.sessions）
            //    ⚠️ 判据要**剔掉注释**再匹配 —— 注释里写着「不能写 ctx.sessions」是提醒，
            //    不是违规。2026-10-21 第一次跑这个接口时就是**误报 False**
            //    （源码里 5 处 ctx.sessions 全在注释里，真代码一处没有）。
            noDirectCtxSessions: !/ctx\.sessions\b/.test(stripComments(SELF_SOURCE)),
            // ⑤ 合并写（2026-10-21 加·修并发覆盖）：写回只按 patches/additions/removedIds
            //    显式声明的内容改，不再用「内存 vs 磁盘不同就覆盖」推断。
            //    这一项用来问「跑着的这份到底是不是修过的那份」（改了没重启一眼看出）。
            //    ⚠️ 判据要**抠函数体**再匹配：光看全文会被上面那段说明注释里的词误导
            //    （2026-10-21 第一次跑就误报 False —— 注释里还留着第一版的旧描述）。
            mergeWrite: (() => {
              try {
                const i = SELF_SOURCE.indexOf('function writeOwnTasks')
                if (i < 0) return false
                const body = SELF_SOURCE.slice(i, i + 4000)
                // 三个能力都在 + 明确没有「按差异推断」的老逻辑
                return /patches/.test(body) && /additions/.test(body) &&
                  /removedIds/.test(body) && !/if \(!same\) out\[k\] = a/.test(body)
              } catch { return false }
            })(),
            // ⑥ 补跑（2026-10-21 18:5x 加·修「派发吞任务」）：
            //    每天型任务「点过了、今天还没跑」→ 下一个轮次补跑。
            //    修之前：派发轮次串行（等整个会话跑完）＋ 90 秒到点窗口
            //    → 上一条跑得久，后面那条的窗口悄悄过期 → 那条永远等不到。
            //    这一项用来问「跑着的这份到底有没有这个修复」（改了没重载一眼看出）。
            catchUpFix: (() => {
              try {
                const i = SELF_SOURCE.indexOf('function ownTaskDue')
                if (i < 0) return false
                // ⚠️ 2026-12-02 07:1x 修：窗口原来写死 3000 字。
                //   实测这次修跨天补漏加了一段注释，把 `kind !== 'daily'` 那句
                //   挤到了 4124 字处 ⇒ 自检**误报 false**（代码其实好的）。
                //   病根：判据看的是「字数窗口」而不是「函数到哪里结束」。
                //   改法：从函数起点截到下一个顶层函数声明为止（比数数靠谱），
                //     并留 12000 字上限兜底。
                const rest = SELF_SOURCE.slice(i + 10)
                const m = rest.match(/\n {2}(?:async )?function \w+/)
                const end = m && m.index > 0 ? i + 10 + m.index : i + 12000
                const body = SELF_SOURCE.slice(i, Math.min(end, i + 12000))
                // 补跑分支在 ownTaskDue 里，且明确限定「每天型」
                return /今天还没跑|nowMin < at/.test(body) && /kind !== 'daily'/.test(body)
              } catch { return false }
            })(),
            // ⚠️ 2026-12-02 07:1x 新增：**跨天补漏不抢跑**（boss报「昨天说修好了今天又提前跑」）
            //   判据：早上那段补漏必须带 slotAlreadyPassed 这道闸。
            //   用来问「boss重启后，这次修的到底生效没有」。
            catchUpNoSteal: (() => {
              try { return /slotAlreadyPassed/.test(SELF_SOURCE) } catch { return false }
            })(),
            // ⚠️ 2026-12-02 07:1x 新增：**僵尸 running 体检**
            //   用来问「卡住的'正在跑'会不会被自动复位」这项修复生效没有。
            reapStaleRunning: (() => {
              try {
                return /function reapStaleRunning\(/.test(SELF_SOURCE)
                  && /reapStaleRunning\(\)/.test(SELF_SOURCE)
              } catch { return false }
            })(),
            // ⑦ 产出物校验（2026-10-24 19:1x 加）
            //   用途：boss重启后「这条判据生效没有」要能**一条命令问出来**，
            //   而不是去比对进程启动时间 + 磁盘文件（那是推断，不是问运行中的代码）。
            //   病灶背景：10-24 晨报断供被记成 ok=true（假绿）⇒ 加了产出物校验；
            //   但 15:0x 只接了调度器那条路、手动跑那条路漏了 ⇒ 17:4x 抽共用函数补上。
            //   ⚠️ outputCheckBoth 必须单独一项 —— 否则「只接了一半」查不出来。
            outputCheck: /function checkExpectedOutputs\(/.test(SELF_SOURCE),
            // ⚠️⚠️ 2026-10-28 12:2x 修（自检判据过时，实测查出来的）：
            //   原来找的是 `verifyRunOutcome(t, sid)`（**旧的两参数写法**），
            //   但 10-27 23:5x 判据改成「产物优先」后，调用都加了第三个参数
            //   （`sessionOk`）⇒ **旧正则匹配不上 ⇒ 自检报 false**。
            //   ⇒ 事实：新代码**已经在跑**（boss 10-22 重启于 10:01，晚于 00:23 的改动），
            //     是**自检自己的判据漂了** ⇒ 假红（跟今天治的是同一类病）。
            //   ⇒ 修法：正则改成**认带 sessionOk 的新写法**。
            outputCheckBoth: /function verifyRunOutcome\(/.test(SELF_SOURCE)
              && /verifyRunOutcome\(t, sid, true\)/.test(SELF_SOURCE)
              && /verifyRunOutcome\(t, sid \|\| sid0, true\)/.test(SELF_SOURCE),
            // ⚠️ 2026-10-28 12:2x 加：本次「判最终成果」改造的四个新标记
            //   （boss要能一条命令问出「新判据生效没有」）
            outcomeByArtifact: /artifactOnly/.test(SELF_SOURCE),
            outcomeToolTrace: /工具真跑过/.test(SELF_SOURCE),
            outcomeDbCheck: /function checkExpectedDb\(/.test(SELF_SOURCE),
            outcomeKeepSession: /__sentinelKeepSession/.test(SELF_SOURCE),
            // ⚠️ 2026-10-30（boss拍板 A）：**补跑对账闸**
            //   （「派发记账」与「跑成记账」拆成两个字段 + 补跑前先对账，防重复投递）
            reconcileGuard: /function decideDispatchReconcile/.test(SELF_SOURCE)
              && /function reconcileDispatchedRun/.test(SELF_SOURCE)
              && /lastDispatchSid/.test(SELF_SOURCE),
          }
          sendJson(res, {
            ok: true,
            marks,
            // 跑着的这份代码是从哪个文件加载的
            sourceFile: SELF_FILE,
            // 磁盘上那份文件的修改时间（跟上面分开报，别混）
            diskModifiedAt: SELF_DISK_MTIME,
            pluginVersion: SENTINEL_VERSION,
            checkedAt: fmtLocal(Date.now()),
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 探针（只读）：把要用到的 DSH 服务的真实结构原样打出来 ──
    // 规矩：碰不熟的 API 先探针、后写码（AGENTS 里的新规矩，2026-10-20 boss定的）。
    // 留着这个接口，以后换 DSH 版本、排查新问题直接打一遍，别再靠猜。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/probe',
      async handler(req, res) {
        const out = {}
        const name = String(new URL(req.url || '', 'http://localhost').searchParams.get('name') || '')
        const probe = async (label, fn) => {
          try {
            const v = await fn()
            out[label] = {
              ok: true,
              type: Array.isArray(v) ? 'array' : typeof v,
              length: Array.isArray(v) ? v.length : undefined,
              // 只取前 2 条的结构（键名 + 值的类型），不加工
              sample: Array.isArray(v) ? v.slice(0, 2).map((x) => shapeOf(x)) : shapeOf(v),
              keys: v && !Array.isArray(v) && typeof v === 'object' ? Object.keys(v).slice(0, 30) : undefined,
            }
          } catch (e) {
            out[label] = { ok: false, error: String(e?.message ?? e) }
          }
        }
        await probe('sessionPersistence.list', async () => {
          const s = ctx.get('sessionPersistence') || ctx.sessionPersistence
          return s && typeof s.list === 'function' ? s.list() : null
        })
        await probe('sessionQuery.listSessions', async () => {
          const s = ctx.get('sessionQuery') || ctx.sessionQuery
          return s && typeof s.listSessions === 'function' ? s.listSessions() : null
        })
        await probe('sessions.list', async () => {
          // ⚠️ 只能走 ctx.get —— 直接写 ctx.sessions 会抛
          //    "cannot get property \"sessions\" without inject"（2026-10-21 真机抓到的 500）
          const s = ctx.get('sessions')
          return s && typeof s.list === 'function' ? s.list() : null
        })
        await probe('workspaceRegistry.list', async () => {
          const r = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
          return r && typeof r.list === 'function' ? r.list() : null
        })
        // 专查：带 sentinel-task- 前缀的会话在各来源里分别有多少
        const counts = {}
        for (const src of ['sessionPersistence.list', 'sessionQuery.listSessions', 'sessions.list']) {
          const got = out[src]
          counts[src] = got && got.ok ? (got.sample ? 'ok(len=' + got.length + ')' : 'ok') : 'err'
        }
        out.counts = counts
        // 磁盘上有、但 DSH 索引里没有的会话（这类最容易被漏掉）
        try {
          const store = ctx.get('sessionPersistence') || ctx.sessionPersistence
          const known = new Set()
          if (store && typeof store.list === 'function') {
            for (const snap of (await store.list()) || []) known.add(String(snap?.header?.id || ''))
          }
          const liveIds = new Set()
          // ⚠️ 同上：只能走 ctx.get，不能写 ctx.sessions
          const live = ctx.get('sessions')
          if (live && typeof live.list === 'function') {
            for (const s of live.list() || []) liveIds.add(String(s?.id || ''))
          }
          // 扫描磁盘上的会话目录（只统计名字带 sentinel-task- 的）
          const { readdirSync, existsSync, statSync } = await import('node:fs')
          const { join: pjoin } = await import('node:path')
          const home = process.env.USERPROFILE || process.env.HOME || ''
          const root = pjoin(home, '.dsh', 'sessions')
          const onDisk = []
          if (existsSync(root)) {
            for (const wsDir of readdirSync(root)) {
              const wsPath = pjoin(root, wsDir)
              try { if (!statSync(wsPath).isDirectory()) continue } catch { continue }
              for (const sidDir of readdirSync(wsPath)) {
                if (sidDir.indexOf('sentinel-task-') !== 0) continue
                onDisk.push({ id: sidDir, ws: wsDir, inStore: known.has(sidDir), inLive: liveIds.has(sidDir) })
              }
            }
          }
          out.sentinelOnDisk = {
            total: onDisk.length,
            notInStore: onDisk.filter((x) => !x.inStore).map((x) => x.id + '@' + x.ws),
            sample: onDisk.slice(0, 3),
          }
        } catch (e) {
          out.sentinelOnDisk = { error: String(e?.message ?? e) }
        }
        // ⚠️️ 2026-10-26 13:2x 加（boss报的「看过了还标未读、且没有还原并打开」）：
        //   把**内存里那份归档清单**跟**磁盘上那份**摆在一起比给boss看。
        //   为什么单独加这一项：归档判据原来只读盘，而 DSH 打开会话判的是内存
        //   → 两者不一致时，界面就会「不给还原并打开、还算未读、点了又报错」。
        //   纯只读，不改任何东西。
        try {
          const reg2 = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
          const rawLive = typeof reg2?.archivedSessionIds === 'function'
            ? reg2.archivedSessionIds() : reg2?.archivedSessionIds
          const liveArr = Array.isArray(rawLive) ? rawLive.map((x) => String(x || '')) : null
          const wsr2 = join(process.env.USERPROFILE || process.env.HOME || '',
            '.dsh', 'storages', 'workspace.json')
          const diskArr = ((readJson(wsr2)?.global?.archivedSessionIds) || []).map((x) => String(x || ''))
          const liveSet = new Set(liveArr || [])
          const diskSet = new Set(diskArr)
          out.archiveCompare = {
            liveAvailable: !!liveArr,
            liveCount: liveArr ? liveArr.length : -1,
            diskCount: diskArr.length,
            // 内存说归档了、盘上没有 ⇒ 哨兵（读盘）判成「没归档」⇒ 不给还原并打开 + 算未读
            inLiveNotDisk: (liveArr || []).filter((x) => x && !diskSet.has(x)),
            // 盘上说归档了、内存没有 ⇒ 哨兵判「已归档」但 DSH 其实打得开
            inDiskNotLive: diskArr.filter((x) => x && !liveSet.has(x)),
          }
        } catch (e) {
          out.archiveCompare = { error: String(e?.message ?? e) }
        }
        // ⚠️ 2026-10-26 14:0x 加：**只读**问一遍「这条会话现在能不能归档、不能的话卡在哪道闸」。
        //   背景：boss报「看过了才归档，哨兵还标未读」，实测这条会话**没归档上**
        //   （内存/磁盘 445=445、零差异，盘上 16 份备份里从来没有它）。
        //   DSH 的 `archiveSession` 只有两道会拒绝的闸（从 app.asar 扒的）：
        //     ① sessionKnown(id)  —— 不认识这条会话就抛 UnknownSession
        //     ② workspace/session-activity 瀑布 —— **还有人报它活跃**就抛 ActiveSession
        //   这两道都**只问不写**（waterfall 是查询，不改状态），所以能安全探。
        //   ⚠️ 这个探针**不会真的归档**（归档是改boss资产，得boss自己点）。
        try {
          const sidQ = String(new URL(req.url || '', 'http://localhost').searchParams.get('sessionId') || '')
          if (sidQ) {
            const reg3 = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
            const one = {
              sessionId: sidQ,
              // ① 认不认识（先问内存，再问持久化）
              knownLive: (() => { try { return ctx.get('sessions')?.get(sidQ) !== undefined } catch { return 'err' } })(),
              knownPersisted: (() => {
                try {
                  const s = ctx.get('sessionPersistence') || ctx.sessionPersistence
                  return s && typeof s.has === 'function' ? s.has(sidQ) : 'no has()'
                } catch (e) { return 'err:' + String(e?.message ?? e) }
              })(),
              sessionKnown: (() => {
                try { return typeof reg3?.sessionKnown === 'function' ? reg3.sessionKnown(sidQ) : 'no method' } catch (e) { return 'err:' + String(e?.message ?? e) }
              })(),
              // ② 有没有被当成还在活动（这道闸就是「跑完那一刻归档会被拒」的嫌疑）
              activity: (() => {
                try {
                  return ctx.waterfall
                    ? ctx.waterfall('workspace/session-activity', { sessionId: sidQ }, () => Promise.resolve([]))
                    : 'no waterfall'
                } catch (e) { return 'err:' + String(e?.message ?? e) }
              })(),
              alreadyArchived: archivedSessionIds().has(sidQ),
            }
            // activity 是 Promise，等它一下再回
            if (one.activity && typeof one.activity.then === 'function') {
              try { one.activity = await Promise.race([one.activity, new Promise((r) => setTimeout(() => r('timeout'), 3000))]) } catch (e) { one.activity = 'throw:' + String(e?.message ?? e) }
            }
            out.archiveGate = one
          } else {
            out.archiveGate = { note: '带 ?sessionId=xxx 才探这一条的归档闸门' }
          }
        } catch (e) {
          out.archiveGate = { error: String(e?.message ?? e) }
        }
        out.note = 'sample 只取前 2 条的结构；磁盘与会话索引的差异见 sentinelOnDisk；归档清单内存/磁盘差异见 archiveCompare；单条能否归档见 archiveGate(?sessionId=)'
        sendJson(res, { ok: true, probe: name || 'all', out })
      },
    }))

    // 清理：为挂历史会话而**临时建**的工作区（boss 2026-10-21 00:15 反馈「多了 3 个工作区」；
    // 2026-10-21 08:5x 又反馈「只关联一级目录，不要二级」）
    //
    // 为什么要撤：DSH 的规矩是「会话在哪个目录，那个目录就是一个工作区」，
    //   所以想把子目录里的会话挂上去，就得给那个子目录建工作区。
    //   但那会在boss天天用的工作区列表里多出他不认识的条目 —— **净负担**。
    //   撤掉之后：这些老会话回到「未分组」（看不见），
    //   但**以后这些任务重跑会产出新会话**（cwd 已经对齐到一级工作区），
    //   新会话自动挂在「研究」下面 —— 那才是正路。
    //
    // ⚠️⚠️ 判据改成**按路径**判（2026-10-21 改）：
    //   原来按**标题**判（keep 集合里没有就删）→ boss要是自己建了个叫「缠论」的
    //   二级工作区，也会被误删。**按路径判才准**：
    //   凡是 <WORKSPACE_ROOT> 下面的**二级及更深**的工作区 → 都是碎片，要撤；
    //   一级目录的（研究/生活事情/管理）→ boss的，不动。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-ws-cleanup',
      async handler(req, res) {
        try {
          const reg = ctx.get('workspaceRegistry') || ctx.workspaceRegistry
          if (!reg) return sendJson(res, { ok: false, error: '拿不到工作区登记处' }, 500)
          const removed = []
          const kept = []
          for (const w of reg.list() || []) {
            const path = String(w.path || '')
            const title = String(w.title || '')
            // ① <WORKSPACE_ROOT> 下的**二级及更深** → 碎片（boss 2026-10-21 定：一级目录才留）
            //    判法：先取它的一级目录，一级目录 ≠ 它自己 → 就是碎片
            const first = firstLevelUnderDeepseek(path)
            const isDeepJunk = !!first
              && first.replace(/\\/g, '/').toLowerCase() !== path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
            // ② 只删「只有哨兵任务会话」的工作区（别误伤boss自己的）
            const ids = w.sessionIds || []
            const onlySentinel = ids.length > 0 && ids.every((x) => String(x).indexOf('sentinel-task-') === 0)
            if (isDeepJunk && onlySentinel) {
              try {
                await reg.deleteKnown(w.id)
                removed.push(title || path)
              } catch (e) {
                return sendJson(res, { ok: false, error: '删工作区「' + title + '」失败：' + String(e?.message ?? e) }, 500)
              }
              continue
            }
            // ③ 不是碎片的，但标题在旧 keep 名单里的（历史遗留）→ 保留并记一笔
            kept.push({ title: title || path, path, isDeep: isDeepJunk, onlySentinel })
          }
          sendJson(res, {
            ok: true, removed, kept,
            note: '只删 <WORKSPACE_ROOT> 下二级及更深、且只含哨兵任务会话的工作区；一级目录（研究/生活事情/管理）一律不动',
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // 补挂：把没挂工作区的哨兵任务会话挂上去（boss 2026-10-20 22:55 要的）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-attach',
      async handler(req, res) {
        try {
          const r = await attachOwnSessions()
          if (!r.ok) return sendJson(res, r, 500)
          sendJson(res, r)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 哨兵任务自己的运行历史 ────────────────────────────────────
    // boss 2026-10-20 定：「历史完成里面应该只有哨兵任务的记录，其他的都不显示」。
    // 所以这一页的数据源是**哨兵系统自己记的流水**（每次开新会话跑一遍记一条），
    // Windows 计划任务那套运行日志（现行脚本那边的）不在这儿出现。
    //
    // ⚠️ 2026-10-21 01:10 boss重申排序规则（见下面的 sortHistoryRows）：
    //   ① 先按时间顺序排（新的在上面）
    //   ② 跑通（完成）的优先向上
    //   ③ 有异常的排最上面
    //   ④ 点开看过的就沉下去
    // 原来只有「按时间倒序」一条，其余三条没实现。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-history',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const days = Math.min(Math.max(Number(url.searchParams.get('days') || 7), 1), 90)
          const items = readOwnTasks()
          const since = Date.now() - days * 86400000
          // 任务当前状态（异常 = 这条任务现在还挂着错）
          const taskState = new Map()
          for (const t of items) {
            taskState.set(String(t.id || ''), {
              lastError: String(t.lastError || ''),
              running: t.running === true,
            })
          }
          // 「哪些那次会话看过了」——点过「看这次」就记一笔
          const seen = seenRunIds()
          // ⚠️⚠️ 2026-10-21 11:5x：会话还在不在（boss：
          //   「在'历史完成'里面，已经删除掉的会话，你也要考虑同步把它剔除。
          //     否则在没有删除的地方，它会一直都在上面。」）
          //
          //   探针实测（哨兵会话存活判据探针_20261021.mjs）查清了三种状态：
          //     · 22 条哨兵流水里，**磁盘上全都在**（session.v4.jsonl.zstd 都在）→ 都能打开
          //     · 但其中 **6 条不在 DSH 工作区登记表里** → 它们是**被归档**的
          //       （DSH 的 archivedSessionIds 里有，工作区 sessionIds 里没有）
          //     · 「活表」(sessions.list) 只有 24 条 → 活表**不能**当判据
          //        （跑完被回收的旧会话不在活表里，但照样能打开）
          //
          //   ⚠️⚠️ 2026-10-21 17:1x 改（boss指出的 bug）：
          //   原来归档的会话**直接 `continue` 剔掉** → 结果：
          //     · 状态栏 +N 数得到它（unread 那边没剔）→ **状态栏 +2、历史页只有 1 条**
          //     · 而且boss想看也**没入口**（归档会话在 DSH 里打不开）
          //   现在：**不再剔除，改成标记 `archived: true` 返回**：
          //     · 界面上照常显示，但标成「已归档」，给一个**「还原并打开」**的按钮
          //     · 状态栏的 unread 那边**同步把归档的剔掉** → 两处数字对得上
          //     · boss点「还原并打开」→ 调 /own-unarchive 还原 → 就能打开看了
          //   ⚠️ **归档 ≠ 已读**（boss纠正的）：36 个归档会话里只有 13 个是点过「看这次」的，
          //     剩下 23 个是收走了但没看 —— 所以归档**不能**当已读用。
          const gone = goneSessionIds()
          // ⚠️ 2026-10-23 23:40：**先批量问清楚每条会话的真结束原因**（completed / aborted…）
          //   —— boss 22:2x 的口径：「没跑完的不该进『历史完成』，进了就应该是跑完的」。
          const _sids = []
          for (const t of items) {
            for (const r of (Array.isArray(t.runs) ? t.runs : [])) {
              const s = String(r?.sessionId || '')
              if (s && r?.ok === true) _sids.push(s)
            }
          }
          const finishMap = await readSessionFinishMap(_sids)
          const rows = []
          // ⚠️ 2026-11-06 00:4x：补编号时用「先到先得」，一个会话只能配给一行。
          const usedSids = new Set()
          for (const t of items) {
            const runs = Array.isArray(t.runs) ? t.runs : []
            const st = taskState.get(String(t.id || '')) || { lastError: '', running: false }
            for (const r of runs) {
              const at = String(r?.at || '')
              // 'yyyy-MM-dd HH:mm:ss' → 当天几点（本地时区）
              const ms = Date.parse(at.replace(' ', 'T'))
              if (!Number.isFinite(ms) || ms < since) continue
              const origSid = String(r?.sessionId || '')
              // ⚠️⚠️ 2026-11-06 00:4x 修（boss报「历史完成里大量显示未读」的根因）：
              //   没记下编号的运行（11-04 / 11-05 模型大面积限流那次）⇒ 界面判「未读」时
              //   「没看过」恒真 ⇒ 挂黄标；而且**没有「看这次」按钮**（没编号可点）
              //   ⇒ boss看不了、消不掉、也删不掉。
              //   ⇒ 这里按「时间窗 + 会话标题（= 任务名）」把编号补回来（见 backfillSessionId）。
              //   ⇒ 补不回就当没有：界面标「没开会话」，**不再挂假未读**。
              const sid = origSid || backfillSessionId(t.title || t.id || '', at, usedSids)
              if (sid) usedSids.add(sid)
              const _seen = !!sid && (seen.has(sid) || sessionTouchedAfter(sid, at))
              const _archived = !!sid && gone.has(sid)
              // ⚠️ 2026-10-28 16:1x 拍板 A 的口径**保持不变**：用**原始编号**判「跑完没」
              //   （原始编号为空 + ok=true ⇒ 按「跑通」显示；补回来的编号不改变这个判定）。
              const _finished = (r?.ok === true)
                ? (origSid ? sessionReallyFinished(origSid, finishMap) : true)
                : false
              // ⛔ 「未读」的**唯一事实源放在后端**（前端以前自己拼条件，容易和这儿对不上）。
              //   口径：跑通 + 真跑完 + 没看过 + 没归档 + **有会话可看**。
              const _unread = !!(r?.ok === true && _finished && !_seen && !_archived && !!sid)
              rows.push({
                task: String(t.id || ''),
                title: String(t.title || t.id || ''),
                // ⚠️ 2026-10-24 00:5x：界面上「任务」列后面要一列「工作区」
                //   （口径 = <WORKSPACE_ROOT> 一级目录；读不到就空串，界面显示「—」）
                workspace: workspaceNameOf(t.cwd),
                workspacePath: firstLevelUnderDeepseek(t.cwd) || '',
                at,
                ok: r?.ok === true,
                sessionId: sid,
                error: String(r?.error || ''),
                // 这次看没看过（点「看这次」就消掉）
                // 看没看过：① 点过「看这次」记过账 → 看过
                //            ② **或者** 会话文件在跑完之后又被写过（boss在左边点开过）
                //               —— DSH 不记「打开过」，只能靠 mtime 近似判（见 sessionTouchedAfter）
                seen: _seen,
                // ⚠️ 这条会话**被归档了**（boss在 DSH 里收走的）
                //   → 它在 DSH 里**打不开**，界面要给「还原并打开」的入口
                //   → 而且**不算「未读」**（归档 ≠ 已读）
                archived: _archived,
                // ⚠️⚠️ 2026-10-23 22:55 加（boss 22:2x 报「没跑完也进了历史完成、还亮黄灯」）：
                //   这条**真的跑完了**吗？—— 查会话日志的 `turn/end` 结束原因。
                //   `completed` = 真跑完；`aborted/…` = 被中断 ⇒ **没跑完**。
                //   ⚠️ boss的口径（22:2x 原话）：「如果任务没跑完，是不应该进入『历史完成』的；
                //     如果进入了『历史完成』，那就应该是跑完的」⇒ 界面据此区分显示。
                //   ⚠️ 读不到（会话文件没了）⇒ finished=false（保守：宁可标"没跑完"也不假绿）。
                // ⚠️⚠️ 2026-10-28 16:1x 改（boss拍板选 A）：**ok=true 已经过产物/库判据验证**，
                //   ⇒ 没会话 ID 时**不再**按「没跑完」标（10-28 实测三条任务产物齐、模型没回话，
                //     系统记 ok=true 但 sid 为空 ⇒ 历史页误标「未跑完」⇒ boss以为活没干成）。
                //   ⇒ 判据：有 sid 才翻会话日志；无 sid 但 ok=true ⇒ 直接按「跑通」显示。
                finished: _finished,
                // ⚠️ 2026-11-06 01:2x 修正：灰标表示的是「**最终还是没有可看的对话**」，
                //   不是「记账时漏了编号」—— 11-04/05 那批行虽然原始没编号，
                //   但已按「时间窗 + 会话标题」补回，照样能点开看 ⇒ 不该再挂「没开会话」。
                noSession: !sid,
                // ⚠️ 2026-11-06：后端算好的「未读」结论 —— 前端直接用，别再自己拼条件。
                unread: _unread,
                // ⚠️ 2026-10-23 23:45：给界面**「为什么这么判」**（boss 22:46 问「到底是什么问题导致失败」）
                //   why = 判定依据（工具没返回 / 模型没正文）；reason = 会话收尾方式（只作参考）
                endReason: (r?.ok === true) ? ((finishMap[String(origSid || '')] || {}).why || '') : '',
                endKind: (r?.ok === true) ? ((finishMap[String(origSid || '')] || {}).reason || '') : '',
                // 这条任务**现在**还挂着错（不只是这次跑失败）
                taskError: st.lastError,
                running: st.running,
              })
            }
          }
          // 排序：见 sortHistoryRows
          const sorted = sortHistoryRows(rows)
          sendJson(res, { ok: true, rows: sorted, total: sorted.length, days })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))



    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/history',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const days = url.searchParams.get('days')
          const id = url.searchParams.get('id')
          sendJson(res, { ok: true, rows: await runHistory(days, id || '') })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // 改任务：只接受这两个操作，其余一律拒绝。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/edit',
      async handler(req, res) {
        const body = await readBody(req)
        let payload = {}
        try {
          payload = JSON.parse(body || '{}')
        } catch {
          return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
        }
        if (payload.dryRun) {
          // 演练：只回将要做什么，不真改
          return sendJson(res, { ok: true, dryRun: true, plan: payload })
        }
        try {
          // 批量开/停走专用通道：一次 PowerShell 处理完，不用前端循环调单条
          if (payload.op === 'batchToggle') {
            const r = await batchToggle(payload.ids, payload.enabled === true)
            return sendJson(res, { ok: true, ...r })
          }
          // 批量删除：先取原件 → 进回收站 → 再删
          if (payload.op === 'batchDelete') {
            const r = await batchDelete(payload.ids)
            return sendJson(res, { ok: true, ...r })
          }
          // 改主模型（单条或批量）：只改这一条的主模型，
          // 备选链是全局统一的那一份，不跟着变（boss 2026-10-20 定的）
          if (payload.op === 'setModel') {
            const ids = (Array.isArray(payload.ids) ? payload.ids : [payload.id])
              .filter((x) => String(x || '').trim())
            if (!ids.length) throw new Error('没有选中任何任务')
            const model = await resolveModelRef(payload.model)
            for (const id of ids) {
              writeTaskConfig(id, {
                id,
                model: model
                  ? { id: model.id, provider: model.provider, providerName: model.providerName,
                      model: model.model, name: model.name, label: model.label }
                  : '',
                updatedAt: new Date().toISOString(),
              })
            }
            // ⚠️ 2026-10-23 19:15：用**统一**的链算法（跟派发同口径）
            const chain = taskModelChain({ id: ids[0] })
            return sendJson(res, {
              ok: true, count: ids.length,
              model: model ? model.label : '',
              chain: chain.map((x) => x.label),
            })
          }
          // 改全局模型链：**主模型 + 5 个备用**（boss 2026-10-23 18:5x 定「放一处」）
          //   主模型可空（空 = 沿用 DSH 默认模型，老行为不变）
          if (payload.op === 'setGlobalFallbacks') {
            const arr = Array.isArray(payload.fallbacks) ? payload.fallbacks : []
            // ⚠️⚠️ 2026-11-22 14:2x boss原话：「备选模型的位置设置好之后就应该是固定位置，
            //   不要每次一保存就把备选 4、5 切到 1、2 往前切，不允许这么做。」
            //   ⇒ 前端传 5 个槽位（空槽 = null），这里**按槽位原样存**，
            //     空槽存 null 占位、一个都不删、一个都不前移。
            const picked = []
            for (let i = 0; i < 5; i++) {
              const v = arr[i]
              if (!v) { picked.push(null); continue }
              const r = await resolveModelRef(v)
              // ⚠️ 2026-10-23 19:35：**不删重复的**（boss选的位置是他的选择，不是 bug）。
              //   同一个模型选两次就让他选两次 —— 链里会去重，界面位置也跟boss选的一致。
              picked.push(r || null)
            }
            // 主模型：允许空（空 = 用 DSH 默认模型）
            let primary = null
            if (payload.primary) {
              const pr = await resolveModelRef(payload.primary)
              if (pr) {
                // ⚠️⚠️ 2026-10-23 19:35 修一个**真 bug**（boss 19:2x 报「第 5 个模型写入不了、保存不了」）：
                //   原来这里做的是「主模型跟备用重复 ⇒ **把那个备用 splice 掉**」。
                //   ⇒ boss在「主模型」和「备选 5」里选了同一个模型（很自然），
                //      **第 5 个备用就被悄悄删了** ⇒ 界面上「第 5 个写不进去、保存不了」。
                //   ⇒ **正确做法：保留boss选的 5 个备用，一个都不删**。
                //      主模型跟备用重复时，**在链里去重**即可（同一个模型在链里出现一次就够了），
                //      但**不能动boss选的位置** —— 那是他的选择，不是 bug。
                primary = {
                  id: pr.id, provider: pr.provider, providerName: pr.providerName,
                  model: pr.model, name: pr.name, label: pr.label,
                }
              }
            }
            // 空槽位保留为 null —— 位置固定，不压缩（boss 2026-11-22 定）
            const cfg = { fallbacks: picked.map((x) => (x ? {
              id: x.id, provider: x.provider, providerName: x.providerName,
              model: x.model, name: x.name, label: x.label,
            } : null)) }
            if (primary) cfg.primary = primary
            cfg.updatedAt = new Date().toISOString()
            // ⚠️ 2026-10-23 20:55：标上「这是boss在界面上改的」（写留痕用）
            //   ⇒ 闸门据此区分「boss自己改的」vs「AI 直接写文件改的」。
            global.__sentinelWriteSource = 'ui'
            try {
              writeGlobalConfig(cfg)
            } finally {
              global.__sentinelWriteSource = ''
            }
            const items = picked.map((x) => (x ? {
              id: x.id, provider: x.provider, providerName: x.providerName,
              model: x.model, name: x.name, label: x.label,
            } : null))
            return sendJson(res, {
              ok: true,
              count: picked.filter(Boolean).length,
              primary: primary ? primary.label : '',
              primaryItem: primary,
              fallbacks: items.map((x) => (x ? x.label : '')),
              items,
            })
          }
          const result = await applyEdit(payload.id, payload.op, payload)
          sendJson(res, { ok: true, ...result })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
        }
      },
    }))

    /**
     * 监控文件夹名单（我们自己建的计划任务文件夹）。
     *
     * GET  → 看当前登记了哪些 + 系统里实际存在哪些文件夹（方便对名字）
     * POST → 登记/取消登记一个文件夹
     *
     * 为什么需要这个（2026-10-20 boss看到 98 条混进来后要求）：
     *   改成递归读所有文件夹后，微软系统那 94 条也读进来了。
     *   靠「路径黑名单」不保险（微软改个文件夹名就漏一条），
     *   所以用白名单：**只有登记过的文件夹，里面的任务才显示**。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/folders',
      async handler(req, res) {
        try {
          const isPost = String(req.method || 'GET').toUpperCase() === 'POST'
          if (!isPost) {
            // 系统里实际存在的非根目录文件夹（给boss对名字用）
            let actual = []
            try {
              const rows = readTasksCached ? await readTasksCached() : []
              actual = [...new Set(rows
                .map((r) => String(r.folder || ''))
                .filter((f) => f && !/^\\(Microsoft|Windows|QuarkUpdaterUser|Agent Activation Runtime)/i.test(f)))]
            } catch { /* 读不到就空着 */ }
            return sendJson(res, {
              ok: true,
              folders: [...ourFolders()],
              actual,
            })
          }
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch { /* 解析不了就用空 */ }
          const name = String(payload.folder || payload.name || '').replace(/^\\/, '').replace(/\\+$/, '')
          if (!name) return sendJson(res, { ok: false, error: '没给文件夹名' }, 400)
          const cur = readJson(OUR_FOLDER_FILE()) || {}
          const list = Array.isArray(cur.folders) ? cur.folders.slice() : []
          const want = payload.remove ? false : true
          const idx = list.indexOf(name)
          if (want && idx < 0) list.push(name)
          if (!want && idx >= 0) list.splice(idx, 1)
          writeFileSync(OUR_FOLDER_FILE(), JSON.stringify({
            ...cur,
            folders: list,
            updatedAt: fmtLocal(Date.now()),
          }, null, 2) + '\n', 'utf8')
          return sendJson(res, { ok: true, folders: list })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    /**
     * 历史脚本清单（建哨兵任务时选来源用）。
     * 附带每个脚本的**参考时刻**——从回收站的 XML 里取（StartBoundary），
     * 回收站过期后就没了，所以只作参考。
     */
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/script-catalog',
      async handler(req, res) {
        try {
          const list = readNameMap()
          // 参考时刻：从回收站 XML 里挖 StartBoundary（挖不到就空着）
          const atOf = {}
          try {
            for (const fn of readdirSync(RECYCLE_DIR)) {
              if (!fn.endsWith('.xml') || fn.startsWith('ZZ')) continue
              const m = fn.match(/^[\dT:-]+_(.+)\.xml$/)
              if (!m) continue
              const x = readFileSync(join(RECYCLE_DIR, fn), 'utf8')
              const sb = x.match(/<StartBoundary>([^<]+)<\/StartBoundary>/)
              if (sb) atOf[m[1]] = sb[1]
            }
          } catch { /* 回收站读不到就只给职责，参考时刻留空 */ }
          sendJson(res, {
            ok: true,
            items: list.map((x) => ({
              ...x,
              refAt: atOf[x.name] || '',
            })),
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 哨兵自己的任务：清单 / 增删改 / 手动触发 ────────────────────
    // ⚠️⚠️ 2026-10-24 22:5x：**任务搜索**（boss：「新建哨兵任务后面增加一个自定义搜索，
    //   支持精确跟模糊搜索」）。
    //
    //   ⛔ **为什么搜索在后端做、而不是前端自己筛**：
    //     哨兵系统最忌讳**两套口径**（同一个问题两个地方各判一次，改一处忘一处就打架）。
    //     判据只写一份（`sentinel_search.js`）⇒ 后端用它、前端拿它的结果。
    //   ⇒ 这个接口返回**命中/未命中**，前端只负责按结果渲染。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/search',
      async handler(req, res) {
        try {
          const url = new URL(req.url || '', 'http://localhost')
          const q = String(url.searchParams.get('q') || '')
          const exact = url.searchParams.get('exact') === '1' || url.searchParams.get('exact') === 'true'
          const items = readOwnTasks()
          const hits = filterTasks(items, q, { exact })
          const ids = hits.map((t) => t.id)
          // 附带「命中在哪」⇒ 界面上能告诉boss「为什么这条被搜出来了」
          const where = {}
          for (const t of hits) {
            const w = matchWhere(t, q, { exact })
            if (w) where[t.id] = w
          }
          sendJson(res, {
            ok: true,
            query: q,
            exact,
            total: items.length,
            matched: hits.length,
            ids,
            where,
          })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-tasks',
      async handler(req, res) {
        try {
          const items = readOwnTasks()
          const cfgs = listTaskConfigs()
          const gfb = globalFallbacks()
          // 顺带算一下每条的下次运行时刻
          //   （每天型：今天该跑的时刻，已过就顺延到明天
          //     区间/间隔型：下一个时点，今天没有了就顺延到明天第一个）
          const now = new Date()
          const out = items.map((t) => {
            const next = ownNextRun(t, now)
            // 模型（boss 2026-10-20 定：模型只在哨兵任务里配，脚本那边不管）
            //   主模型存任务配置目录里，备用链是全局统一的那一份（跟 Windows 任务同机制）
            const cfg = cfgs[t.id] || {}
            // ⚠️ 2026-10-23 19:15：链的算法**只有一处**（taskModelChain）——
            //   这里不再自己用 modelChain() 算（那会把备用链第一位顶到链头）。
            const chain = taskModelChain({ id: t.id })
            // ⚠️ 2026-10-21 23:40 加：乱码任务在**读清单时**就标出来。
            //   为什么不等到调度器跑的时候才标：调度器 20 秒一轮，
            //   boss打开面板看到的是「这条任务还挂着、但看不出为什么不动」——
            //   **当场标出来**才能一眼看见「这条是坏的、别等它」。
            const garbled = looksLikeMojibake(t.id) || looksLikeMojibake(t.title) || looksLikeMojibake(t.prompt)
            // ⚠️ 2026-10-23 19:05：实际链**只算一次**（显示侧与执行侧同口径）
            const eff = effectiveChain(t.id)
            return {
              ...t,
              nextRun: next,
              // ⚠️ 2026-10-24 00:5x 加：界面上「任务」列后面那一列「工作区」。
              //   口径 = <WORKSPACE_ROOT> 的**一级目录**（研究 / 管理 / 生活事情），
              //   不是二级目录名（boss 2026-10-21 定的「工作区只关联一级目录」）。
              //   cwd 不在 <WORKSPACE_ROOT> 下面 ⇒ 空串（界面显示「—」），不猜。
              workspace: workspaceNameOf(t.cwd),
              workspacePath: firstLevelUnderDeepseek(t.cwd) || '',
              // ⚠️ 2026-11-21 加：这条任务的**推送通道**（P0/P1…PN，空＝不推）。
              // ⚠️ 2026-11-30 改：支持多选（pushChannels 数组），兼容旧的 pushChannel 字符串。
              pushChannel: normalizeChannelName(t.pushChannel),
              pushChannelLabel: channelLabel(t.pushChannel),
              // 多选通道：优先读 pushChannels 数组，没有就用旧的 pushChannel 兜底
              pushChannels: Array.isArray(t.pushChannels)
                ? t.pushChannels.map(normalizeChannelName).filter(Boolean)
                : (t.pushChannel ? [normalizeChannelName(t.pushChannel)].filter(Boolean) : []),
              // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
              pushSummary: !!t.pushSummary,  // 默认 false（不选＝只推「任务名，任务已完成」）
              pushDetail: !!t.pushDetail,            // 默认 false
              // 触发方式与日型：给人看的说法，界面直接显示
              scheduleText: ownScheduleText(t),
              modeText: ownModeText(t),
              // 排序用的两个标记（boss 2026-10-20 要的排序规则）
              //   ranToday：今天跑过（有产出的）
              //   unread  ：今天跑完、但boss还没点开看过 → 排最上面
              ranToday: String(t.lastRunDate || '') === todayStr(),
              unread: String(t.lastRunDate || '') === todayStr() && !hasSeenRun(t),
              runCount: Array.isArray(t.runs) ? t.runs.length : 0,
              model: cfg.model ? (normalizeModelRef(cfg.model) || {}).label || '' : '',
              modelId: cfg.model ? (normalizeModelRef(cfg.model) || {}).id || '' : '',
              fallbacks: gfb.map((x) => (x ? x.label : '')),
              modelChain: chain.map((x) => x.label),
              // ⚠️ 2026-10-22 00:52 加：把「这条实际会用哪个模型」显式说出来。
              //   起因：boss反馈「备用的模型没起作用」——查出来是**模型链没接进派发流程**，
              //   而界面上**看不出任何异常**（看着配了、其实没接）⇒ 典型的假绿。
              //   usingDefaultModel=true = 这条走的是 DSH 默认模型，没走主模型。
              // ⚠️⚠️ 2026-10-23 19:05：**统一用 `effectiveChain()`**，不再这儿自己算一遍。
              //   原来这儿自己算 `usingDefaultModel` / `primaryModelLabel`，
              //   跟执行侧（`taskModelChain`）**不同口径** ⇒
              //   加了「全局主模型」之后，界面显示的链 ≠ 实际跑的链（假绿）。
              //   ⇒ 一处算、两边用。
              effectiveChain: eff.chain,
              usingDefaultModel: eff.usingDefault,
              defaultModelLabel: eff.defaultModel,
              primaryModelLabel: eff.primaryLabel,
              // ⚠️ 2026-10-23 18:5x：全局主模型标签（前端要显示「用的是全局主模型 X」）
              globalPrimaryLabel: eff.globalPrimaryLabel,
              // 上次实际用了哪个模型（跑完才知道）
              lastUsedModel: String(t.lastUsedModel || ''),
              modelTried: Array.isArray(t.modelTried) ? t.modelTried : [],
              // 乱码标记：界面据此把这条标成坏的
              garbled: garbled,
              lastError: garbled ? GARBLED_TASK_ERROR : t.lastError,
            }
          })
          sendJson(res, { ok: true, items: sortOwnTasks(out), version: SENTINEL_VERSION })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── ⚡ 合集：查询 + 增删改（boss 2026-11-03：相关任务放一起方便查询，支持手动编辑/新建）──
    //   GET  /api/sentinel/collections → { ok, collections, assignedIds }
    //        collections = [ { id, name, taskIds } ]；assignedIds = 已进合集的任务 id（前端用它把
    //        「没合集的」筛出来留一级平铺）。
    //   POST /api/sentinel/collections → { op, ... }：
    //        create   { name }                       → 新建空合集
    //        rename   { id, name }                   → 改合集名
    //        delete   { id }                         → 删合集（任务不删，只是回到一级平铺）
    //        addTask  { id, taskId }                 → 任务加入合集（先从别的合集摘掉，避免重复）
    //        removeTask { id, taskId }               → 从合集移出任务（回到一级平铺）
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/collections',
      async handler(req, res) {
        try {
          if (String(req.method || 'GET').toUpperCase() === 'POST') {
            const body = await readBody(req)
            let p = {}
            try { p = JSON.parse(body || '{}') } catch {
              return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
            }
            const cols = readCollections()
            const op = String(p.op || '')
            // 工具：找合集
            const find = (id) => cols.find((c) => String(c.id) === String(id))
            // 工具：把某任务从所有合集摘掉（保证一个任务只在一个合集）
            const detachEverywhere = (taskId) => {
              for (const c of cols) {
                c.taskIds = (c.taskIds || []).filter((x) => String(x) !== String(taskId))
              }
            }
            if (op === 'create') {
              const name = String(p.name || '').trim()
              if (!name) return sendJson(res, { ok: false, error: '合集名不能为空' }, 400)
              const id = 'col-' + Date.now().toString(36)
              // ⚡ 每建一个合集自动配一色（按当前合集数轮换色板），存进合集、跟合集走
              cols.push({ id, name, color: collectionColorAt(cols.length), taskIds: [] })
              writeCollections(cols)
              return sendJson(res, { ok: true, id, collections: cols })
            }
            if (op === 'rename') {
              const c = find(p.id)
              if (!c) return sendJson(res, { ok: false, error: '找不到这个合集' }, 404)
              const name = String(p.name || '').trim()
              if (!name) return sendJson(res, { ok: false, error: '合集名不能为空' }, 400)
              c.name = name
              writeCollections(cols)
              return sendJson(res, { ok: true, collections: cols })
            }
            if (op === 'delete') {
              const idx = cols.findIndex((c) => String(c.id) === String(p.id))
              if (idx < 0) return sendJson(res, { ok: false, error: '找不到这个合集' }, 404)
              cols.splice(idx, 1)   // 只删合集，taskIds 里的任务回到一级平铺（不删任务本身）
              writeCollections(cols)
              return sendJson(res, { ok: true, collections: cols })
            }
            if (op === 'addTask') {
              const c = find(p.id)
              const taskId = String(p.taskId || '')
              if (!c) return sendJson(res, { ok: false, error: '找不到这个合集' }, 404)
              if (!taskId) return sendJson(res, { ok: false, error: '缺 taskId' }, 400)
              detachEverywhere(taskId)            // 先从别的合集摘掉（一个任务只在一个合集）
              c.taskIds = c.taskIds || []
              if (!c.taskIds.some((x) => String(x) === taskId)) c.taskIds.push(taskId)
              writeCollections(cols)
              return sendJson(res, { ok: true, collections: cols })
            }
            if (op === 'removeTask') {
              const c = find(p.id)
              const taskId = String(p.taskId || '')
              if (!c) return sendJson(res, { ok: false, error: '找不到这个合集' }, 404)
              c.taskIds = (c.taskIds || []).filter((x) => String(x) !== taskId)
              writeCollections(cols)
              return sendJson(res, { ok: true, collections: cols })
            }
            return sendJson(res, { ok: false, error: '不认识的操作：' + op }, 400)
          }
          // GET：返回合集 + 已进合集的任务 id 集合
          const cols = readCollections()
          const assignedIds = []
          for (const c of cols) for (const x of (c.taskIds || [])) assignedIds.push(String(x))
          sendJson(res, { ok: true, collections: cols, assignedIds })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/own-task',
      async handler(req, res) {
        try {
          const body = await readBody(req)
          let payload = {}
          try { payload = JSON.parse(body || '{}') } catch {
            return sendJson(res, { ok: false, error: '请求格式不对' }, 400)
          }
          const op = String(payload.op || '')
          const items = readOwnTasks()

          if (op === 'create') {
            const nm = String(payload.title || '').trim()
            if (!nm) return sendJson(res, { ok: false, error: '任务名不能空' }, 400)
            const prompt = String(payload.prompt || '').trim()
            if (!prompt) return sendJson(res, { ok: false, error: '提示词不能空' }, 400)
            // ⚠️ 2026-10-24：建任务逻辑抽成 createOwnSentinelTask，
            //   **界面接口和 schedule_create 桥接层共用同一个** ⇒ 两边口径永远一致。
            //   （boss第 ③ 条：「我们在创建的时候，就应该直接走哨兵的任务」）
            try {
              const t = await createOwnSentinelTask({
                title: nm,
                prompt,
                at: payload.at,
                times: payload.times,
                runKind: payload.runKind,
                mode: payload.mode,
                timeFrom: payload.timeFrom,
                timeTo: payload.timeTo,
                intervalMinutes: payload.intervalMinutes,
                skipLunch: payload.skipLunch,
                weekdays: payload.weekdays,
                months: payload.months,
                monthDays: payload.monthDays,
                // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
                year: payload.year,
                lunarMonth: payload.lunarMonth,
                lunarDay: payload.lunarDay,
                onDate: payload.onDate,
                // ⚠️ 2026-12-02 加：「每隔 N 天」（N + 算起那天）
                everyDays: payload.everyDays,
                anchorDate: payload.anchorDate,
                kind: payload.kind,
                cwd: payload.cwd,
                fromScript: payload.fromScript,
                model: payload.model,
                enabled: payload.enabled,
                // ⚠️ 2026-11-21 加：建任务时就能指定推送通道（P0/P1…PN，空＝不推）
                // ⚠️ 2026-11-30 改：支持多选（pushChannels 数组）
                pushChannel: normalizeChannelName(payload.pushChannel),
                pushChannels: Array.isArray(payload.pushChannels) ? payload.pushChannels : [],
                // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
                pushSummary: !!payload.pushSummary,  // 默认 false
                pushDetail: !!payload.pushDetail,
              })
              return sendJson(res, { ok: true, item: t })
            } catch (e) {
              return sendJson(res, { ok: false, error: String(e?.message ?? e) }, 400)
            }
          }

          if (op === 'delete') {
            const id = String(payload.id || '')
            const n = items.length
            const kept = items.filter((t) => t.id !== id)
            if (kept.length === n) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 400)
            // 2026-10-21：显式声明删除（合并写默认**保留**磁盘上没有的条目，
            //   否则「读的时候刚好漏了一条」会被误当成删除）
            // ⚠️ 2026-10-24 11:5x：标上「这是boss在界面上改的」（闸门判据）
            global.__sentinelWriteSource = 'ui'
            try {
              writeOwnTasks(kept, { removedIds: [id] })
            } finally {
              global.__sentinelWriteSource = ''
            }
            // ⚠️ 2026-11-11：删任务那一刻把基线里那一条也划掉（治「删除后天天假红」的洞）。
            //   不做的话，基线账还记着这条 ⇒ 巡检天天报「任务没了」= 红灯（本次 11-11 就是这病）。
            //   只覆盖界面正常删除；外部偷偷删的仍由巡检抓（见 removeOwnBaselineEntry 说明）。
            removeOwnBaselineEntry(id)
            return sendJson(res, { ok: true, deleted: id })
          }

          if (op === 'toggle') {
            const id = String(payload.id || '')
            const t = items.find((x) => x.id === id)
            if (!t) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 400)
            t.enabled = payload.enabled === true
            // 2026-10-21：精确补丁写（并发覆盖修复）
            // ⚠️ 2026-10-24 11:5x：标上「这是boss在界面上改的」——
            //   闸门据此判「不是 AI 擅自动的」（见 writeOwnTasks 里的说明）。
            global.__sentinelWriteSource = 'ui'
            try {
              writeOwnTasks(items, { patches: { [id]: { enabled: t.enabled } } })
            } finally {
              global.__sentinelWriteSource = ''
            }
            // ⚠️ 2026-10-23 13:15：**启用/停用也要同步基线**（同上，理由见 update 分支）。
            //   不做的话，界面上把任务停一下，巡检就报「被停了」——也是假警报。
            syncOwnBaselineEntry(id)
            return sendJson(res, { ok: true, id, enabled: t.enabled })
          }

          if (op === 'update') {
            const id = String(payload.id || '')
            const t = items.find((x) => x.id === id)
            if (!t) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 400)
            if (payload.prompt !== undefined) t.prompt = String(payload.prompt)
            // 触发方式 / 日型也能改（boss 2026-10-20：这三样是任务的一部分，不该只能建时定）
            // 2026-10-21：merged 提到块外声明 —— 下面写回时要用它（块级 const 出了块就没了）
            let merged = null
            if (payload.runKind !== undefined || payload.mode !== undefined
              || payload.at !== undefined || payload.timeFrom !== undefined
              || payload.timeTo !== undefined || payload.intervalMinutes !== undefined
              || payload.skipLunch !== undefined || payload.times !== undefined
              // ⚠️ 2026-11-06 加：**year 也要算「这次改动了」**
              //   原来这个 if 只看触发相关字段 ⇒ 只传 year（不带 at/mode）时
              //   **整块被跳过** ⇒ 年份改了不生效（实测：传 year=2027，磁盘上还是 2026）。
              //   界面保存时前端总会把 at/mode 全带上，所以界面路径没露馅；
              //   但 API 直调（AI 建任务、别的调用方）会踩这个坑。
              || payload.year !== undefined
              // ⚠️⚠️ 2026-12-02 修（boss报「只能选一天、改不动」的病根之一）：
              //   **日期模式自己的字段一个都不在条件里** ⇒ 只改「几月几号 / 星期几 / 农历 /
              //   指定某天 / 每隔 N 天」时，整块 normalizeSchedule **根本不执行**
              //   ⇒ 改了半天不生效（而且接口回 ok:true，看着像成功）。
              //   界面保存恰好每次都带 at/mode，所以这条只在**直调接口**时露馅——
              //   而「用 AI 建/改任务」走的正是直调接口。
              || payload.weekdays !== undefined || payload.months !== undefined
              || payload.monthDays !== undefined || payload.lunarMonth !== undefined
              || payload.lunarDay !== undefined || payload.onDate !== undefined
              || payload.everyDays !== undefined || payload.anchorDate !== undefined) {
              // ⚠️ 区间的起点只有一个（boss 2026-10-20 验收时抓到的 bug）：
              //   界面上「区间从几点开始」这个框，提交时传的是 `at`；
              //   而 normalizeSchedule 里区间优先取 `timeFrom`（老值），
              //   结果**改起点根本没生效**——存回去还是老的那个时间。
              //
              //   修法：区间模式下，`at` 就是区间起点（前端只传 at 就行），
              //   只有前端明确传了 `timeFrom` 才用它。
              const wantKind = payload.runKind !== undefined ? payload.runKind : kindOf(t)
              const wantTimeFrom = payload.timeFrom !== undefined
                ? payload.timeFrom
                : (wantKind === 'range' && payload.at !== undefined ? payload.at : t.timeFrom)
              merged = normalizeSchedule({
                runKind: wantKind,
                mode: payload.mode !== undefined ? payload.mode : modeOf(t),
                at: payload.at !== undefined ? payload.at : t.at,
                times: payload.times !== undefined ? payload.times : t.times,
                timeFrom: wantTimeFrom,
                timeTo: payload.timeTo !== undefined ? payload.timeTo : t.timeTo,
                intervalMinutes: payload.intervalMinutes !== undefined ? payload.intervalMinutes : t.intervalMinutes,
                skipLunch: payload.skipLunch !== undefined ? payload.skipLunch : t.skipLunch,
                // 日期模式各自要的字段（2026-10-21 23:10 加）
                weekdays: payload.weekdays !== undefined ? payload.weekdays : t.weekdays,
                // 「按月选日」两个维度（2026-10-22 加）
                months: payload.months !== undefined ? payload.months : t.months,
                monthDays: payload.monthDays !== undefined ? payload.monthDays : t.monthDays,
                // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
                year: payload.year !== undefined ? payload.year : t.year,
                lunarMonth: payload.lunarMonth !== undefined ? payload.lunarMonth : t.lunarMonth,
                lunarDay: payload.lunarDay !== undefined ? payload.lunarDay : t.lunarDay,
                // ⚠️ 2026-10-24 加：「指定某一天」也能改
                onDate: payload.onDate !== undefined ? payload.onDate : t.onDate,
                // ⚠️ 2026-12-02 加：「每隔 N 天」也能改
                everyDays: payload.everyDays !== undefined ? payload.everyDays : t.everyDays,
                anchorDate: payload.anchorDate !== undefined ? payload.anchorDate : t.anchorDate,
              })
              if (merged.error) return sendJson(res, { ok: false, error: merged.error }, 400)
              Object.assign(t, merged)
            }
            if (payload.title !== undefined) t.title = String(payload.title)
            if (payload.enabled !== undefined) t.enabled = payload.enabled === true
            // ⚠️ 2026-11-21 加：**推送通道**（P0/P1…PN，空＝不推）。
            // ⚠️ 2026-11-30 改：支持多选（pushChannels 数组），兼容旧的 pushChannel 字符串。
            if (payload.pushChannels !== undefined) {
              const arr = Array.isArray(payload.pushChannels) ? payload.pushChannels : []
              const cleaned = arr.map(normalizeChannelName).filter(Boolean)
              // ⚠️ 2026-11-30 去重：两个通道不能选同一个
              const seen = new Set()
              for (const c of cleaned) {
                if (seen.has(c)) {
                  return sendJson(res, { ok: false, error: '两个推送通道不能选同一个地址' }, 400)
                }
                seen.add(c)
              }
              t.pushChannels = cleaned
              t.pushChannel = cleaned[0] || ''  // 同步主通道（兼容旧读取路径）
            }
            if (payload.pushChannel !== undefined && payload.pushChannels === undefined) {
              const ch = normalizeChannelName(payload.pushChannel)
              if (payload.pushChannel && !ch) {
                return sendJson(res, { ok: false, error: '推送通道名不对（应该像 P0、P1、P2 这样）' }, 400)
              }
              t.pushChannel = ch || ''
              t.pushChannels = ch ? [ch] : []
            }
            // ⚠️ 2026-11-30 加：**推送内容类型**（摘要 / MD 详细文档）
            //   pushSummary: 默认 false（不选＝只推「任务名，任务已完成」）
            //   pushDetail:  默认 false（不推 MD 文档）
            if (payload.pushSummary !== undefined) t.pushSummary = !!payload.pushSummary
            if (payload.pushDetail !== undefined) t.pushDetail = !!payload.pushDetail
            if (payload.fromScript !== undefined) t.fromScript = String(payload.fromScript)
            // 工作目录也能改（boss 2026-10-20：任务详情里要能改）
            if (payload.cwd !== undefined) {
              t.cwd = String(payload.cwd || ownTaskCwd)
              // ⚠️ 2026-11-20 新增：cwd 变了时同步更新 workspace 字段
              const ws = resolveWorkspaceFor(t.cwd)
              t.workspace = ws ? (ws.title || ws.path) : ''
            }
            // ⚠️ 2026-10-21 23:10：「只做 1 次」型任务改了时刻 → 清掉 onceDate。
            //   不清的话它永远记着「已经跑过了」，boss改完也不会再跑。
            //   （boss改这条任务 = 让他再跑一次的意思）
            if (modeOf(t) === 'once' && (payload.at !== undefined || payload.runKind !== undefined)) {
              t.onceDate = ''
            }
            // ⚠️ 改了时刻，「今天那个点已经过了要补跑」这个标记必须**跟着重算**（2026-10-21 补）。
            //   原来不重算 → 改时刻后要么白补跑一次，要么该补的不补。
            //   判据跟建任务时同一套：每天型 + 今天的点已经过了 + 今天还没跑过。
            if (payload.at !== undefined && kindOf(t) === 'daily') {
              const at = hm2min(t.at)
              const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
              t.needsCatchUp = (at !== null && nowMin >= at
                && String(t.lastRunDate || '') !== todayStr())
            }
            // 2026-10-21（并发覆盖修复）：只把本分支**实际改过**的字段写回，
            //   不把「本轮开头读的整份快照」盖回去（别人同时改的字段会被无声抹掉）。
            const _updPatch = {}
            if (payload.prompt !== undefined) _updPatch.prompt = t.prompt
            if (payload.runKind !== undefined || payload.mode !== undefined ||
              payload.at !== undefined || payload.timeFrom !== undefined ||
              payload.timeTo !== undefined || payload.intervalMinutes !== undefined ||
              // ⚠️ 2026-11-19 新增：times 字段同理
              payload.times !== undefined ||
              // ⚠️ 2026-11-06 加：year 同理（跟上面那个 if 条件保持一致，漏一处就写不回磁盘）
              payload.skipLunch !== undefined || payload.year !== undefined) {
              for (const k of Object.keys(merged)) _updPatch[k] = merged[k]
            }
            if (payload.title !== undefined) _updPatch.title = t.title
            if (payload.enabled !== undefined) _updPatch.enabled = t.enabled
            if (payload.pushChannel !== undefined) _updPatch.pushChannel = t.pushChannel
            if (payload.pushChannels !== undefined) _updPatch.pushChannels = t.pushChannels
            if (payload.pushSummary !== undefined) _updPatch.pushSummary = t.pushSummary
            if (payload.pushDetail !== undefined) _updPatch.pushDetail = t.pushDetail
            if (payload.fromScript !== undefined) _updPatch.fromScript = t.fromScript
            if (payload.cwd !== undefined) {
              _updPatch.cwd = t.cwd
              const ws = resolveWorkspaceFor(t.cwd)
              _updPatch.workspace = ws ? (ws.title || ws.path) : ''
            }
            if (payload.at !== undefined) _updPatch.needsCatchUp = t.needsCatchUp
            // ⚠️ 2026-11-19 新增：times 字段可更新
            if (payload.times !== undefined) _updPatch.times = Array.isArray(payload.times) ? payload.times : []
            // ⚠️ 2026-11-11 新增：once 模式的 kind 字段可更新
            if (payload.kind !== undefined && modeOf(t) === 'once') {
              const validKinds = ['invest', 'research', 'ops', 'maintenance', 'other']
              const k = String(payload.kind || '').trim().toLowerCase()
              if (k && validKinds.indexOf(k) >= 0) {
                _updPatch.kind = k
              }
            }
            // 「1次」型改了时刻 → onceDate 一起清掉（见上面那段说明）
            if (modeOf(t) === 'once' && (payload.at !== undefined || payload.runKind !== undefined)) {
              _updPatch.onceDate = ''
            }
            // ⚠️ 2026-10-24 11:5x：标上「这是boss在界面上改的」（闸门判据，见 writeOwnTasks 说明）
            global.__sentinelWriteSource = 'ui'
            try {
              writeOwnTasks(items, { patches: { [id]: _updPatch } })
            } finally {
              global.__sentinelWriteSource = ''
            }
            // ⚠️ 2026-10-23 13:15：**改完任务，把基线里那一条同步掉**。
            //   不做的话，界面改一次时刻，巡检就报一次「时刻变了」——**每次都是假警报**
            //   （实测 10-22 编排改期改了 8 条 → 10-23 09:00 巡检全报出来了；
            //     boss 13:06 拍板「日K更新我们已经改为 15:10」⇒ 那个变更本来就对，
            //     是基线没跟上 ⇒ 我的 bug）。
            //   ⇒ 同步后，巡检只报**没经界面改动**的变更（真·被人手改了生产配置）。
            syncOwnBaselineEntry(id)
            // 改模型（主模型；备用链是全局统一的那份，不跟着变）
            if (payload.model !== undefined) {
              const m = await resolveModelRef(payload.model)
              // ⚠️ 2026-10-24 11:5x：标上「这是boss在界面上改的」（闸门判据）
              global.__sentinelWriteSource = 'ui'
              try {
                writeTaskConfig(id, {
                  id,
                  model: m
                    ? { id: m.id, provider: m.provider, providerName: m.providerName,
                        model: m.model, name: m.name, label: m.label }
                    : '',
                  updatedAt: new Date().toISOString(),
                })
              } finally {
                global.__sentinelWriteSource = ''
              }
            }
            return sendJson(res, { ok: true, item: t })
          }

          if (op === 'runNow') {
            const id = String(payload.id || '')
            const t = items.find((x) => x.id === id)
            if (!t) return sendJson(res, { ok: false, error: '没有这条任务：' + id }, 400)
            // 2026-11-19：按钮禁用不是互斥。双击/两个浏览器同时点，也只许启动一份。
            if (t.running === true) {
              return sendJson(res, { ok: false, alreadyRunning: true,
                error: '这条任务已经在执行，请等它跑完后再启动' }, 409)
            }
            t.running = true
            // 手动触发：不等时刻，立刻开新会话跑一遍
            //
            // ⚠️ 2026-10-20 补：这里原来没有 try/catch，失败时异常直接抛给接口，
            //    **lastError 记不上**——结果手动跑失败的任务在界面上看不出失败，
            //    红灯也不会亮。现在跟调度器那条路一样记 lastError。
            //
            // ⚠️⚠️ 2026-10-20 23:15 再补：改成**立即返回、后台跑**。
            //   原来在这儿 `await runOwnTask(t)`，调用方（界面）得一直等着。
            //   但有些活是真要跑十几分钟（「每日会话总结」实测 15 分钟+），
            //   等下去必然超时（实测 900 秒超时，界面那边直接报错，
            //   任务其实还在跑、也跑成功了）。
            //
            //   现在：接口立刻回「已经开始了」，任务在后台跑完自己记账。
            //   界面过一会儿刷新就能看到结果（跟 Windows 那边「立刻跑」一个观感）。
            const sid0 = 'sentinel-task-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
            t.lastRunDate = todayStr()
            t.lastRunAt = fmtLocal(Date.now())
            t.lastSessionId = sid0
            t.lastError = ''
            t.needsCatchUp = false          // 手动跑过了，不用再补
            // 2026-10-21：改精确补丁写（并发覆盖修复）——只写这条任务的这几个字段，
            //   不把「本轮开头读的整份快照」盖回去（别人同时改的字段会被无声抹掉）
            writeOwnTasks(items, { patches: { [t.id]: {
              lastRunDate: t.lastRunDate, lastRunAt: t.lastRunAt, lastSessionId: sid0,
              lastError: '', running: true, needsCatchUp: false,
            } } })
            // 后台跑（不 await，错误自己接住）
            ;(async () => {
              try {
                // ⚠️ 2026-10-22 01:12：改用带链的版本（主模型 → 备用1 → 备用2…），
                //   并记下「实际用了哪个模型」「试过哪些」——手动跑也要走同一套。
                const _run = await runOwnTaskWithChain(t, sid0)
                const sid = _run.sessionId
                t.lastSessionId = sid || sid0
                t.lastUsedModel = String(_run.modelUsed || '')
                t.modelTried = Array.isArray(_run.modelTried) ? _run.modelTried : []
                // ⚠️⚠️ 2026-10-24 17:4x 补：**手动跑也要过产出物校验**
                //   （15:0x 只接了调度器那条路 ⇒ 手动跑仍是假绿，这是我的漏）
                // ⚠️ 2026-10-27 23:5x：会话这步已经成功了 ⇒ sessionOk=true
                //   （产物不在 ⇒ 判失败；产物在 ⇒ 判成功）
                const _vrManual = verifyRunOutcome(t, sid || sid0, true)
                if (_vrManual.ok) {
                  t.lastError = ''
                  recordRun(t, true, sid || sid0, '')
                  // ⚠️ 2026-10-24：跑成功了 ⇒ 把巡检之前写下的「该跑没跑」误报撤掉
                  try { healMissedStatus(t.id) } catch { /* 自愈失败不影响跑 */ }
                } else {
                  t.lastError = _vrManual.msg
                  recordRun(t, false, sid || sid0, _vrManual.msg)
                }
              } catch (e) {
                t.lastError = String(e?.message ?? e)
                // ⚠️⚠️ 2026-10-27 23:5x：**会话没成，先查产物 —— 产物在就算成功**
                //   （跟调度器那条路同一个口径：boss 23:4x「判的是最终成果，不是模型会话」）。
                const _vrManualCatch = verifyRunOutcome(t, sid0, false)
                if (_vrManualCatch.ok) {
                  t.lastError = ''
                  t.lastInterrupt = t.lastInterrupt || 'error'
                  t.lastInterruptAt = t.lastInterruptAt || fmtLocal(Date.now())
                  t.lastInterruptNote = _vrManualCatch.note
                    || ('这次会话本身没跑成，但**产物已出来** ⇒ 按「判最终成果」记成功。')
                  // ⚠️ 2026-11-06 00:4x：sid0 是**开跑前就生成**的编号，会话可能压根没建出来
                  //   ⇒ 记流水前验一下文件在不在（不在就不记，别给点不开的假编号）。
                  recordRun(t, true, sessionFileExists(sid0) ? sid0 : '', '')
                  try { healMissedStatus(t.id) } catch { /* 自愈失败不影响跑 */ }
                  console.log('[sentinel][产物优先] ' + (t?.id || '?')
                    + ' 手动跑：会话没成但产物齐 ⇒ 记成功（不染红）')
                } else {
                  // ⚠️ 2026-11-06 00:4x：同上，编号要验过文件在不在才记。
                  recordRun(t, false, sessionFileExists(sid0) ? sid0 : '', t.lastError)
                }
                // ⚠️ 2026-10-24 19:4x：**备用用尽 ⇒ 叫人工接管**（手动跑这条路也要叫）。
                try {
                  if (e && e.sentinelNeedHuman) await alertTaskNeedHuman(t, e)
                } catch { /* 报警失败不影响记账 */ }
              } finally {
                // ⚠️⚠️ 2026-11-21 boss拍板：手动跑**也要按指定通道推结果**。
                //   ⚠️ 2026-11-21 复核修（阻断级 1）：原来这段写在 **catch 块里**、
                //     引用了 try 块里的 `const sid` ⇒ catch 看不到 ⇒ ReferenceError
                //     ⇒ 被空 catch 吞掉 ⇒ **手动跑永远不推**（而且 try 成功路径里根本没推）。
                //   ⇒ 提到 **finally**（try/catch 都跑完）里，用 sid0 兜底，
                //     成功失败都推一次，格式与定时派发那条路完全一致。
                try {
                  pushTaskRunResult(
                    t,
                    String(t.lastSessionId || sid0 || ''),
                    t.lastError === '',
                    '',
                    t.lastError,
                  )
                } catch { /* 推送失败不拖垮任务 */ }
                t.running = false
                const cur = readOwnTasks()
                const one = cur.find((x) => x.id === id)
                if (one) {
                  one.lastError = t.lastError
                  one.lastRunDate = t.lastRunDate
                  one.lastRunAt = t.lastRunAt
                  one.lastSessionId = t.lastSessionId
                  one.running = false
                  one.runs = t.runs
                  // ⚠️ 2026-10-22 01:12：模型信息也要写回（界面上要看）
                  one.lastUsedModel = t.lastUsedModel
                  one.modelTried = t.modelTried
                  // ⚠️⚠️ 2026-10-21 补：这两个也得写回。
                  //   原来只写上面 5 个字段 → **lastAttach（挂在哪个工作区）和
                  //   sessionTitle（会话标题）丢在内存里没落盘**，
                  //   结果任务清单上那两栏永远是空的（boss看「上次挂到哪」看不到）。
                  //   挂到哪、改没改名，**都是任务跑完的事实，应该记在任务上**。
                  if (t.lastAttach !== undefined) one.lastAttach = t.lastAttach
                  if (t.sessionTitle !== undefined) one.sessionTitle = t.sessionTitle
                  // 2026-10-21（并发覆盖修复）：改精确补丁写——只写这条任务的这几个字段，
                  //   其余任务在磁盘上的内容一律不碰
                  const _runPatch = {
                    lastError: one.lastError, lastRunDate: one.lastRunDate,
                    lastRunAt: one.lastRunAt, lastSessionId: one.lastSessionId,
                    running: false, runs: one.runs,
                  }
                  if (one.lastAttach !== undefined) _runPatch.lastAttach = one.lastAttach
                  if (one.sessionTitle !== undefined) _runPatch.sessionTitle = one.sessionTitle
                  // ⚠️ 2026-10-22 01:12：模型信息也要落盘（界面上要看「实际用了哪个模型」）
                  if (one.lastUsedModel !== undefined) _runPatch.lastUsedModel = one.lastUsedModel
                  if (one.modelTried !== undefined) _runPatch.modelTried = one.modelTried
                  writeOwnTasks(cur, { patches: { [id]: _runPatch } })
                }
              }
            })()
            return sendJson(res, { ok: true, id, sessionId: sid0, started: true })
          }

          return sendJson(res, { ok: false, error: '不认识的操作：' + op }, 400)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ── 调度器：到点开新会话重跑 ─────────────────────────────────────
    // boss 2026-10-20 定：「任务就是任务，每次执行相当于重新开一个窗口」。
    // 所以这里到点开一个新会话，把固定提示词投进去跑一遍。
    // ── 派发队列（2026-12-02 16:5x 加：把「算到点」和「真去跑」拆开）──────────
    //
    // 【为什么必须拆（boss报「交易时段选了两次触发，复查一下」的根因）】
    //   原来这一段是 `await Promise.all(workers)` —— 等的是**整个会话跑完**
    //   （哨兵任务一次跑 20~50 分钟很正常，实测有跑 3~5 小时的）。
    //   这期间 `dispatching` 恒为 true ⇒ 20 秒一轮的 tick **全部被跳过**
    //   ⇒ 这段时间里到点的任务**一个都没人看**，而且不报错、不留痕。
    //   危害面不只是「同一条任务的第二次触发」：**所有任务**在这段时间里的时点都会丢。
    //
    // 【改法】
    //   · tick 只做「算 due → 排进队列」就返回（几十毫秒级），tick 节奏不再被任务时长绑架；
    //   · 真正跑在后台按并发上限 3 消化，每条任务跑完自己把补丁落盘；
    //   · 同一任务的时点在它还在跑时到了 ⇒ 记进 _pendingSlot，它跑完**立刻补投**
    //     （boss要的「两次触发」就是这条：第二次不再被前一次跑太久挤掉）。
    const _inFlight = new Set()          // 正在跑的任务 id（同一任务不并发两份）
    const _runQ = []                     // 等并发名额的活
    // ⚠️ 2026-12-02：**排着队还没开跑**的任务也要算「占着」。
    //   不加这个集合的话：它在队列里等名额时 running 还是 false ⇒
    //   下一轮 tick 会把同一个时点**再排一次** ⇒ 名额一到就双跑。
    const _queued = new Set()
    const _pendingSlot = new Map()       // taskId → 「今天到点了、但当时它还在跑」的时点键
    let _activeRuns = 0
    // 并发上限：3（原来写在 tick 里，现在抬到这一层给队列用；数值一个字没改）
    const MAX_DISPATCH_CONCURRENCY = 3
    let _runOneRef = null                // 每个 tick 复用的 _runOne（闭包里只用 apply 作用域的东西）
    // 待发时点最多迟到多久还算数：超过就不补 —— 免得半夜把白天的活补跑一遍（那是另一种错）
    const PENDING_GRACE_MIN = 45

    /** 把队列里的活按并发上限放出去（不阻塞调用方）。 */
    function _pumpRuns() {
      try {
        while (_activeRuns < MAX_DISPATCH_CONCURRENCY && _runQ.length) {
          const one = _runQ.shift()
          if (!one) break
          const id = String(one.t && one.t.id)
          if (!id) continue
          if (_inFlight.has(id)) {           // 同一任务已在跑：不并发，记成待发
            _queued.delete(id)
            _pendingSlot.set(id, String(one.slotKey || ''))
            continue
          }
          _launchRun(one)
        }
      } catch (e) {
        console.warn('[sentinel][派发队列] 放出失败：' + String(e && e.message ? e.message : e))
      }
    }

    /** 真正跑一条任务：跑完自己落盘，然后腾名额、看有没有待发时点。 */
    function _launchRun(one) {
      const id = String(one.t && one.t.id)
      if (!_runOneRef || !id) return
      _queued.delete(id)
      _activeRuns += 1
      _inFlight.add(id)
      Promise.resolve()
        .then(() => _runOneRef(one))
        .then((patch) => {
          if (!patch) return
          try { writeOwnTasks(readOwnTasks(), { patches: { [id]: patch } }) } catch (e) {
            console.warn('[sentinel][派发] ' + id + ' 结果没落盘：' + String(e && e.message ? e.message : e))
          }
        })
        .catch((e) => {
          console.warn('[sentinel][派发] ' + id + ' 跑挂了：' + String(e && e.message ? e.message : e))
        })
        .finally(() => {
          _activeRuns = Math.max(0, _activeRuns - 1)
          _inFlight.delete(id)
          try { _firePendingIfAny(id) } catch { /* 待发补投失败不拦后续 */ }
          _pumpRuns()
        })
    }

    /**
     * 任务跑完了：它在跑的时候有没有到点却没发的时点？有就立刻补投一次。
     *
     * ⚠️ 三条闸（宁可不补，也不补错）：
     *   ① 别太晚：时点已经过了 PENDING_GRACE_MIN 分钟以上 ⇒ 不补（避免半夜补白天的活）；
     *   ② 这个时点今天已经跑过（lastSlot 相同）⇒ 不补；
     *   ③ 日期模式闸门说不该跑（例如今天是周末、任务只在交易日跑）⇒ 不补。
     */
    function _firePendingIfAny(taskId) {
      const id = String(taskId || '')
      if (!id) return
      const key = _pendingSlot.get(id)
      if (!key) return
      _pendingSlot.delete(id)
      const slotMin = hm2min(String(key).slice(11))
      if (slotMin === null) return
      const now = new Date()
      const nowMin = now.getHours() * 60 + now.getMinutes()
      if (nowMin - slotMin > PENDING_GRACE_MIN) {
        console.log('[sentinel][待发] ' + id + ' 的 ' + key + ' 迟到超过 ' + PENDING_GRACE_MIN + ' 分钟，不补投')
        return
      }
      const fresh = readOwnTasks().find((x) => String(x.id) === id)
      if (!fresh || fresh.enabled === false) return
      if (String(fresh.lastSlot || '') === key) return
      gateCheck(modeOf(fresh), gateOptsFor(fresh)).then((g) => {
        if (!g || g.error || g.run !== true) {
          console.log('[sentinel][待发] ' + id + ' 的 ' + key + ' 过闸门没过（'
            + String((g && (g.error || g.reason)) || '闸门没给结论') + '），不补投')
          return
        }
        _runQ.push({ t: fresh, slotKey: key })
        _queued.add(id)
        _pumpRuns()
        console.log('[sentinel][待发] ' + id + ' 的 ' + key + ' 已补投（前一趟刚跑完）')
      }).catch(() => { /* 闸门异常不补 */ })
    }

    let dispatching = false
    let _hbWatchTick = 0   // 心跳看门狗节流计数（每 30 轮查一次 ≈ 10 分钟）
    const dispatchTimer = setInterval(async () => {
      // ⚠️⚠️ 2026-12-01 加（派发心跳 · 治静默失效）：
      //   病根（实测）：11-27 午后 ~ 11-30 21:04 派发停了约 3 天，
      //     巡检脚本照跑、面板不报，全程没人知道「活没人派」。
      //   改法：派发循环每轮刷新一份心跳文件（哨兵系统\派发心跳.json），
      //     由看门狗脚本（哨兵派发心跳看门狗_20261201.py，计划任务 10 分钟一轮）
      //     判「心跳超过 10 分钟没更新 = 派发循环死了」⇒ 推企微。
      //   为什么写在 early-return 之前：正在跑一轮时后续 tick 会被跳过，
      //     但只要回调还在被调用（事件循环活着），心跳就一直在刷新——
      //     正好把「死了」和「只是忙」区分开。
      //   覆盖局限（如实记）：只判「定时器/事件循环死了」；单轮 await 卡死
      //     （dispatching 永远 true、回调照常触发）它抓不到，那由每日巡检的
      //     「该跑没跑」判据兜底，两层互补不互替。
      try {
        const _hb = { lastTickAt: fmtLocal(Date.now()), lastTickMs: Date.now() }
        writeFileSync(join(dirname(SELF_FILE), '..', '派发心跳.json'), JSON.stringify(_hb, null, 2), 'utf8')
      } catch (_he) { /* 心跳写失败不能影响派发本身（如实记：写失败=这轮没心跳，看门狗会报） */ }
      // 派发心跳看门狗（插件内半份）：每 30 轮（约 10 分钟）查一次新鲜度。
      //   管「插件活着、派发内部卡死」；插件整个进程死了由 Windows 计划任务半份管。
      //   ⚠️ 看门狗自己不能挂——包 try/catch，它抛错不能连累派发。
      try {
        _hbWatchTick = (_hbWatchTick || 0) + 1
        if (_hbWatchTick % 30 === 0) {
          const _w = await checkDispatchHeartbeat({ selfFile: SELF_FILE })
          if (_w.pushed) console.log('[心跳看门狗] 已推：' + _w.detail)
        }
      } catch (_we) { /* 看门狗异常只记不抛 */ }
      // ⚠️⚠️ 2026-12-02 07:0x 加（**治「running 永远卡住」**·boss报「任务不按时间执行」的第二根因）
      //
      //   【现场】12-02 实测：K线日更 / 同花顺每日选股推送 / 涨停板归因分析
      //     三条从 12-01 15:10:12 起 running=true 一直卡着，卡了 946 分钟还没复位。
      //
      //   【病根】`ownTaskDue` 最顶上有一条 `if (t.running === true) return null`
      //     —— 它的本意是「已经在跑就别再起一份，防重复执行」。
      //     但复位 running 只有一条路：派发循环里 `_runOne` 的收尾（成功 / 失败各一处）。
      //     ⇒ 只要派发那一轮没走到收尾（进程重启、会话被归档、模型链整个挂死、
      //       `await runOwnTaskWithChain` 永不返回），**running 就永久是 true**
      //       ⇒ 这条任务**从此再也不会被派发，而且一声不吭**。
      //     实测这三条正是如此：它们的会话已经被归档（自动复活日志里
      //       `skip-archived`），不会再有结果回来，但任务表里 running 还挂着。
      //
      //   【改法】每轮派发前先做一次「僵尸 running 体检」：
      //     判据（三个都要满足，宁可漏放不可错放）：
      //       ① running === true
      //       ② 它的会话**已经不在了**（目录没了 / 已归档 / 30 分钟没动静）
      //       ③ 或者 runningSince 已经超过 STALE_RUNNING_MIN 分钟
      //     ⇒ 认定「这轮早就死了」，把 running 复位成 false，并记一笔原因（面板可见）。
      //   ⚠️ 为什么不能只看时间：夜间做梦实测跑过 51 分钟、交易日历续期 42 分钟，
      //     正常的长任务不能被误杀。所以「会话还在动」的一律放过。
      try {
        const _reaped = reapStaleRunning()
        if (_reaped.length) {
          console.log('[哨兵][僵尸running] 已复位 ' + _reaped.length + ' 条：' + _reaped.join('、'))
        }
      } catch (_re) { /* 体检异常不能连累派发本身 */ }
      if (dispatching) return           // 上一轮还没跑完就跳过，别叠着跑
      dispatching = true
      try {
        const items = readOwnTasks()
        const now = new Date()
        const due = []
        let dirty = false
        // 2026-10-21 改（并发覆盖修复配套）：本轮要写回磁盘的**精确字段**。
        //   原来是把整个 items 快照写回去 —— 那个快照是本轮开头读的，
        //   别的会话在这 20 秒里改的东西会被无声盖掉（11:39 实测事故）。
        //   现在只把「本轮真正改过的字段」按 id 打补丁，别人的改动一律不碰。
        const patches = {}
        for (const t of items) {
          // ⚠️ 2026-12-02 16:5x 加：**正在跑的任务也要看一眼时点**。
          //   boss要复查的「交易时段选了两次触发」正是这里：
          //   第一次还在跑（会话没结束），第二次的时点到了 ⇒ 原来的代码
          //   直接 `if (t.running) return null` 挡掉，90 秒窗口一过**当天就没了**。
          //   现在：记进 _pendingSlot，它跑完立刻补投（见 _firePendingIfAny）。
          const _id0 = String(t && t.id)
          if (_id0 && (_inFlight.has(_id0) || _queued.has(_id0) || t.running === true)) {
            const s2 = ownSlotDue(t, now)
            if (s2 !== null) {
              const k2 = todayStr() + ' ' + min2hm(s2)
              if (String(t.lastSlot || '') !== k2 && !_queued.has(_id0)) _pendingSlot.set(_id0, k2)
            }
            continue
          }
          const slot = ownTaskDue(t, now)
          if (slot === null) continue
          const slotKey = todayStr() + ' ' + min2hm(slot)
          // 同一个时点只判一次（闸门问一次就够，别每轮都去问一遍）
          if (String(t.lastSkipSlot || '') === slotKey) continue
          // 日期模式闸门：今天到底该不该跑
          const g = await gateCheck(modeOf(t), gateOptsFor(t))
          if (g.error) {
            // 判不出来 = 真故障（日历读不到）：不跑，但红灯要亮
            // ——悄悄跳过是「假绿」，该跑的没跑却没人知道，比跑错更可怕
            if (String(t.lastError || '') !== g.error) {
              t.lastError = g.error
              patches[t.id] = Object.assign({}, patches[t.id], { lastError: g.error })
              dirty = true
            }
            continue
          }
          if (!g.run) {
            // 今天不满足模式（正常跳过，不是错）
            if (String(t.lastSkip || '') !== g.reason || String(t.lastSkipSlot || '') !== slotKey) {
              t.lastSkip = g.reason
              t.lastSkipAt = fmtLocal(Date.now())
              t.lastSkipSlot = slotKey
              patches[t.id] = Object.assign({}, patches[t.id], {
                lastSkip: g.reason, lastSkipAt: t.lastSkipAt, lastSkipSlot: slotKey,
              })
              dirty = true
            }
            continue
          }
          due.push({ t, slotKey })
        }
        // ⚠️⚠️ 2026-10-23 23:30 改（boss 22:46 让我查失败原因，查出来的根因）：
        //   原来这里是 **串行** 的：`for (const one of due) { await runOwnTaskWithChain(t) }`
        //   ⇒ **一个任务卡住，后面全部堵在队列里**。
        //   【实测证据（10-22）】财务数据月更(到点10:10) 实际 **14:41** 才跑（晚 4.5 小时）、
        //     产业链研究排期(09:40) **14:40** 才跑（晚 5 小时）——
        //     起因是 12:15 那个会话**跑了 5 小时**（撞 token 上限）把队列堵住，
        //     到 14:40 才一起放出来，**互相抢**，其中两条几秒就断了、一次工具都没调
        //     （`aborted/user` 和 `aborted/disposed`）—— 就是boss看到的那两条。
        //   ⇒ 改成**并行**（并发上限 MAX_DISPATCH_CONCURRENCY），一个卡住不堵别人。
        //   ⚠️ 并行下共享的 `items` / `patches` 会竞态 ⇒
        //     **每条任务算自己的 patch**（局部 myPatch），最后**合并**再落盘。
        const _runOne = async (one) => {
          const t = one.t
          const myPatch = {}          // ← 这条任务自己的 patch（不碰共享的 patches）
          try {
            // ⚠️⚠️ 2026-10-27 07:5x 加（重复投递去重锁）：
            //   病根（10-26 实测 7 组重复投递，间隔 30~90 秒）：
            //     · 原来 lastSlot 只在跑成/跑败**之后**写（10238 / 10306 行）；
            //     · 若 followup 成功但 whenIdle 因限流等抛错，runOwnTaskWithChain
            //       误判"失败"→ 换备用模型 → 用**新 sessionId**（2453 行）再投递一次；
            //     · 第一次的会话**已经在跑**（followup 已投），第二个又开一个 ⇒ 重复。
            //   ⇒ 现在**投递前**就把 lastSlot 落盘：这个 slot 今天只投一次，无论成败。
            //   ⚠️ 副作用：若投递前进程崩溃，这个 slot 今天不会投（漏跑）。
            //     → 漏跑有哨兵巡检兜底（own_missed_today 会报），
            //       重复投递却**没有**巡检兜底 ⇒ 宁可漏一次也不双跑。
            const _dupKey = String(one.slotKey || '')
            // ⛔ 2026-10-30（boss拍板 A·第 1 步）：**「派发记账」与「跑成记账」拆成两个字段**。
            //   · lastSlot / lastDispatchAt / lastDispatchSid = 派发记账（**投之前**就落盘 ⇒ 进程崩了也不丢）
            //   · lastRunDate / lastRunAt                  = 跑成记账（跑完才写）
            //   为什么多记一个 sid：进程崩在「投递后、记账前」时，任务表里只剩「投过」的痕迹；
            //   补跑时靠这个 sid 回去看「那次到底跑成没有」⇒ 不再重复投递（10-29 实测 4 组）。
            //   ⚠️ 会话 id 在这里就生成好（跟手动跑那条路同款）——**派发前**必须能写进任务表。
            const _preSid = 'sentinel-task-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
            if (_dupKey) {
              t.lastSlot = _dupKey
              t.lastDispatchAt = Date.now()
              t.lastDispatchSid = _preSid
              try {
                writeOwnTasks(readOwnTasks(), { patches: { [t.id]: {
                  lastSlot: _dupKey,
                  lastDispatchAt: t.lastDispatchAt,
                  lastDispatchSid: _preSid,
                } } })
              } catch (_le) {
                // 2026-11-19：派发凭据没落盘就不能执行，否则重启后会当成没投过再跑一遍。
                t.lastError = '派发记录没有保存成功，本次没有启动；请检查任务清单是否可写。'
                throw new Error(t.lastError)
              }
            }
            // ⚠️⚠️ 2026-10-27 09:3x 加（重复投递 · **第二道锁**）：
            //   第一道锁（上面这段「投递前就落 lastSlot」）只挡住**派发器把同一个时点再投一遍**。
            //   实测（10-26/10-27 扫出 5 组重复）真正造成双跑的是另一条路：
            //   **模型链换备用模型 ⇒ 另起一个新会话 id 再投一遍**（见 runOwnTaskWithChain 2451 行）。
            //   这个 guard 记的是「本时点已经有一条会话把提示词投进去了」，
            //   链里要换模型时先看它 ⇒ 已经投递过就**不再另起会话**。
            //   代价（明说）：真没干成的那次会被记成「已投递、未确认完成」，交巡检判活
            //   （boss 10-27 定的口径：宁可漏一次也不双跑）。
            //   ⚠️ 没有时点（slotKey 为空）就不设 guard ⇒ 那种情况下的模型链照旧能换模型。
            const _slotGuard = _dupKey
              ? { slotKey: _dupKey, deliveredSid: '', deliveredAt: 0 }
              : null
            t.__sentinelSlotGuard = _slotGuard
            // ⚠️ 2026-10-22 00:52：用带链的版本（主模型 → 备用1 → 备用2…）
            const _run = await runOwnTaskWithChain(t, _preSid)
            const sid = _run.sessionId
            // 记下「这次实际用了哪个模型」「试过哪些」——界面上要看得到
            t.lastUsedModel = String(_run.modelUsed || '')
            t.modelTried = Array.isArray(_run.modelTried) ? _run.modelTried : []
            t.lastRunDate = todayStr()
            t.lastRunAt = fmtLocal(Date.now())
            t.lastSlot = one.slotKey
            t.lastSessionId = sid
            t.lastError = ''
            t.lastSkip = ''
            t.lastSkipSlot = ''
            t.needsCatchUp = false          // 补跑完了（或正常跑过了），清标记
            // ⚠️⚠️ 2026-10-24 15:0x 新增：**产出物校验**（治假绿）
            //   病灶：10-24「晨报·判读」会话 aborted、稿子没出，哨兵照样记 ok=true
            //   ⇒ 晨报断供一整天没人知道。
            //   判据：任务表里配了 `expectFiles` 的，跑完必须**真的产出那个文件**
            //   （且是今天写的）才算成功；没配的任务行为完全不变。
            // ⚠️ 2026-10-27 23:5x：会话这步成功了 ⇒ sessionOk=true
            //   （产物不在 ⇒ 判失败 = 假绿被拦住；产物在 ⇒ 判成功）
            const _vr = verifyRunOutcome(t, sid, true)
            if (_vr.ok) {
              recordRun(t, true, sid, '')
              // ⚠️ 2026-10-27 23:5x：产物齐但会话那步没成 ⇒ 留一笔痕（boss 10-23 定的
              //   「中断要写进任务里」那套做法），但**不判失败**（判最终成果）。
              if (_vr.artifactOnly) {
                t.lastInterrupt = t.lastInterrupt || 'error'
                t.lastInterruptAt = t.lastInterruptAt || fmtLocal(Date.now())
                t.lastInterruptNote = _vr.note || '会话没成但产物齐 ⇒ 按产物记成功'
              }
            } else {
              recordRun(t, false, sid, _vr.msg)
              t.lastError = _vr.msg
            }
            // ⚠️⚠️ 2026-11-21 boss拍板：**每条任务可指定推送通道**（P0/P1…PN）。
            //   这条任务跑完（成功或失败）→ 把结果推到它指定的那一档通道。
            //   ⚠️ 放在「判定完结果」之后：结果先定下来，推的才是真的。
            //   ⚠️ 手动跑那条路也调同一个函数 ⇒ 两条路行为一致。
            try { pushTaskRunResult(t, sid, _vr.ok === true, _vr.note, t.lastError) } catch { /* 推送失败不拖垮任务 */ }
            // ⚠️ 2026-10-24：跑成功了 ⇒ 把巡检之前写下的「该跑没跑」误报撤掉
            //   （否则灯要红到明天 —— 09:36 那次误报就是这么挂了一上午）
            try { healMissedStatus(t.id) } catch { /* 自愈失败不影响跑 */ }
            // ⚠️ 2026-10-21 22:28：记下「本次会话是什么时候完成的」。
            //    定时关机模式二靠这个算「跑完后的 10 分钟从哪一刻起算」——
            //    用跑完那一刻（不是会话创建那一刻）才准：
            //    一个任务跑 3 小时，差的就是这 3 小时。
            t.lastDoneAt = fmtLocal(Date.now())
            // ⚠️ 2026-10-21 22:42：「1次」型任务跑完 → 记下今天跑过了。
            //    派发器下一次算 slot 时会看到 onceDate === 今天 → 不再排它。
            //    （**不置 enabled=false**——那会让它从清单里消失，boss看不到它跑没跑）
            const _oncePatch = {}
            if (modeOf(t) === 'once') {
              t.onceDate = todayStr()
              _oncePatch.onceDate = t.onceDate
            }
            // ⚠️ 2026-10-23 23:30：写进**自己的** myPatch（不直接写共享的 patches）
            Object.assign(myPatch, {
              lastRunDate: t.lastRunDate, lastRunAt: t.lastRunAt, lastSlot: t.lastSlot,
              lastSessionId: t.lastSessionId, lastError: '', lastSkip: '', lastSkipSlot: '',
              needsCatchUp: false, runs: t.runs, lastDoneAt: t.lastDoneAt,
              // ⚠️ 2026-10-22 00:52：把「实际用了哪个模型」也落盘（界面上要看得到）
              lastUsedModel: t.lastUsedModel, modelTried: t.modelTried,
              // ⚠️ 2026-10-23 23:25：**中断要写进任务里**（boss 22:46 原话：
              //   「你应该在哨兵任务里面写中断吧」）
              //   中断本身**不算失败**（活干成了就是成功），但要**留痕**，
              //   免得下次看到"reason 不是 completed"又要重新查一遍。
              lastInterrupt: t.lastInterrupt || '',
              lastInterruptAt: t.lastInterruptAt || '',
              lastInterruptNote: t.lastInterruptNote || '',
              // ⚠️⚠️ 2026-10-22 08:30 修（boss拍板「Bug是要修的」）：
              //   这里原来**没有 running 字段** —— 派发时 runOwnTaskOnce 把
              //   `running: true` 写进了磁盘，跑完这条路径**没人把它写回 false**，
              //   于是任务跑成功了却永远显示「正在跑」。
              //   实测 2026-10-22：31 条任务里 **6 条卡在 running:true（19%）**，
              //   全是当天自动派发跑成功的（02:40 做梦／04:00 备份／05:00 探针／
              //   06:00 体检／07:00 一次性验证／07:30 技能台账）。
              //   危害不只是显示：插件按 `if (row.running) row.group = 0` 分组
              //   （0=运行中／1=跑通未看／2=已看／3=待运行）→ 跑成功的任务全被归进
              //   「运行中」层，boss定的三层排序被打乱，「跑通未看」那层被抽空。
              //   → 跑完必须显式写回 false（跟手动跑那条路径对齐）。
              running: false,
            }, _oncePatch)
          } catch (e) {
            t.lastError = String(e?.message ?? e)
            // ⚠️ 2026-10-27 09:3x：被去重锁挡下的那次，把会话 id 一起记上
            //   （不然事后查不到「那次到底投到哪个会话去了」）。
            // ⚠️⚠️ 2026-11-06 00:4x 修（boss报「历史完成里大量显示未读」的根因之一）：
            //   这条分支原来**永远拿不到会话编号**（插件全文只有一处读 `e.sentinelSessionId`，
            //   却**没有任何一处**给异常挂过这个字段）⇒ 流水里记成「跑成了、但没编号」
            //   ⇒ 界面判「未读」时「没看过」恒真 ⇒ 挂黄标、又没有「看这次」按钮 ⇒ boss消不掉。
            //   ⇒ 现在：从任务表里取本次的会话编号（开跑时写进去的），
            //   并且**验会话文件真的在**（不在就不记——宁可让界面标「没开会话」，
            //   也别给一个点不开的假编号）。
            const _sidRaw = String(e?.sentinelSessionId || t.__sentinelLastSessionId || t.runningSessionId || '')
            const _sid0 = sessionFileExists(_sidRaw) ? _sidRaw : ''
            // ⚠️⚠️ 2026-10-27 23:5x：**会话那步失败了，先查产物 —— 产物在就算成功**。
            //   病灶（10-27 晚实测）：模型哑了 ⇒ 会话判失败 ⇒ 七条全记成失败
            //   ⇒ 哨兵报「该跑没跑」⇒ 全机红灯。**但脚本其实全跑完了、产物也出来了**
            //   （护栏巡检 20:52 出了告警文件、每日备份 21:31 出了快照）。
            //   ⇒ boss 23:4x 定的口径：「**某一个两个模型的失败不影响最终的成果，
            //     我们判的是最终成果的路径呀**」⇒ 产物在 ⇒ 记成功。
            const _errReason = t.lastError
            const _vrCatch = verifyRunOutcome(t, _sid0, false)
            if (_vrCatch.ok) {
              // 产物齐 ⇒ 记成功（模型没成不算没干成），但把「会话没成」留痕。
              t.lastError = ''
              t.lastRunDate = todayStr()
              t.lastRunAt = fmtLocal(Date.now())
              t.lastDoneAt = fmtLocal(Date.now())
              t.needsCatchUp = false
              t.lastInterrupt = t.lastInterrupt || 'error'
              t.lastInterruptAt = t.lastInterruptAt || fmtLocal(Date.now())
              t.lastInterruptNote = _vrCatch.note
                || ('这次会话本身没跑成（' + (_errReason || '模型没回话') + '），但**产物已出来** ⇒ 按「判最终成果」记成功。')
              recordRun(t, true, _sid0, '')
              Object.assign(myPatch, {
                lastRunDate: t.lastRunDate, lastRunAt: t.lastRunAt, lastDoneAt: t.lastDoneAt,
                lastError: '', lastSlot: one.slotKey, lastSkip: '', lastSkipSlot: '',
                needsCatchUp: false, runs: t.runs, running: false,
                lastInterrupt: t.lastInterrupt, lastInterruptAt: t.lastInterruptAt,
                lastInterruptNote: t.lastInterruptNote,
              })
              // ⚠️ 跑成功了 ⇒ 把巡检之前写下的「该跑没跑」误报撤掉
              try { healMissedStatus(t.id) } catch { /* 自愈失败不影响跑 */ }
              console.log('[sentinel][产物优先] ' + (t?.id || '?')
                + ' 会话没成但产物齐 ⇒ 记成功（不染红）')
              // ⚠️⚠️ 2026-11-21 复核修（阻断级 2）：这条路原来**直接 return，一次都不推**
              //   ⇒ 「会话没成但产物齐」的场景boss完全收不到消息。
              //   ⇒ 现在也推一条（按产物判成功，所以推的是**成功**）。
              try {
                pushTaskRunResult(t, _sid0, true,
                  '会话没成但产物齐 ⇒ 按产物记成功', '')
              } catch { /* 推送失败不拖垮任务 */ }
              return myPatch
            }
            recordRun(t, false, _sid0, t.lastError)
            // ⚠️⚠️ 2026-11-21 boss拍板：失败**也要按指定通道推**（boss要知道活没干成）。
            //   这条是「会话彻底失败」的路（模型没回话、产物也没有）。
            //   ⚠️ 与上面「产物齐但会话没成」那条**刻意分开**：
            //     那条按产物判成功（不推失败），这条是真的失败 ⇒ 推。
            try { pushTaskRunResult(t, _sid0, false, '', t.lastError) } catch { /* 推送失败不拖垮任务 */ }
            // ⚠️ 2026-10-21 18:5x 补：失败也**要记 lastSlot**。
            //   否则每天型的补跑逻辑（点过了、今天没跑 → 补）会把这条**每 20 秒重试一次**，
            //   一条跑不通的任务能刷出几百个会话、几百条流水。
            //   lastSlot = 「这个时点已经试过了」→ 今天不再补；明天到点照常再试。
            // ⚠️ 2026-10-27 14:3x 补：**今天已经失败过一轮 → 当天不再补跑**（boss定的口径）：
            //   原来每天型失败后 `lastRunDate` 不更新，`ownSlotDue` 只看它 → 继续补跑。
            //   boss：「没有让你再跑一轮，你就每个模型试一次」—— 一轮里主模型+5备用各试一次，
            //   都不行推企微，**当天停手**；明天到点照常再试。
            t.lastSlot = one.slotKey
            t.lastFailDate = todayStr()
            myPatch.lastError = t.lastError
            myPatch.lastSlot = t.lastSlot
            myPatch.lastFailDate = t.lastFailDate
            myPatch.runs = t.runs
            // ⚠️ 2026-10-23 23:25：失败也把中断原因写进任务里（留痕）
            myPatch.lastInterrupt = t.lastInterrupt || ''
            myPatch.lastInterruptAt = t.lastInterruptAt || ''
            myPatch.lastInterruptNote = t.lastInterruptNote || (t.lastError || '')
            // ⚠️ 2026-10-24 19:4x：**备用模型用尽 ⇒ 叫人工接管**（boss 19:2x 定的口径）。
            //   「所有的模型切换只是允许用我们的备用模型；如果 5 个备用都跑不完，
            //     那就暂停报错，然后由人来接管。」
            //   原来这里只 recordRun(false) ⇒ 界面记个错、企微不响 ⇒ boss不知道要接管。
            //   现在：带 sentinelNeedHuman 标记的失败 → 推企微告警（内容脱敏）。
            try {
              if (e && e.sentinelNeedHuman) {
                await alertTaskNeedHuman(t, e)
              }
            } catch { /* 报警失败不影响任务本身的记账 */ }
            // ⚠️ 2026-10-22 08:30：失败也必须复位 running（同一个 bug 的另一半）。
            //   失败不复位 = 失败的任务永远显示「正在跑」，
            //   比成功不复位更误导（boss会以为它还在重试）。
            myPatch.running = false
          }
          // ⚠️ 2026-10-27 09:3x：本次派发的 guard 用完就清掉
          //   （留着的话，下次派发同一条任务时会被误判成「已经投递过」⇒ 换不了备用模型）。
          try { t.__sentinelSlotGuard = null } catch { /* 清不掉也不拦 */ }
          return myPatch
        }
        // ⚠️⚠️ 2026-12-02 16:5x：把 `_runOne` 交给队列（队列在 tick 之外活着）。
        //   为什么用「引用上一份」而不是把 _runOne 整体搬出 tick：
        //   _runOne 只依赖 apply 作用域里的东西 + 参数 one，同一次 tick 里定义的这份
        //   跟下一份**行为完全一样**。搬出去动静太大（要连带搬 myPatch/局部变量），
        //   改动面越大越容易在几千行的文件里带出新坑。
        _runOneRef = _runOne
        // ⚠️ 并行派发：一条卡住不堵别人（boss 22:46 查出来的根因）
        // ⚠️ 2026-12-02 16:5x 再改：**不再 await 整批跑完**。
        //   原来这里 `await Promise.all(workers)` ⇒ tick 被任务时长绑住，
        //   最长的一次实测堵了 5 小时（同期所有任务的时点全丢，而且不报错）。
        //   现在：排进队列就返回，tick 恢复 20 秒一轮。
        for (const one of due) {
          const _id = String(one.t && one.t.id)
          if (!_id) continue
          if (_inFlight.has(_id) || _queued.has(_id)) {
            // 已经在跑 / 已经排队：这个时点记下来，等它跑完补投（boss要的「两次触发」）
            if (!_queued.has(_id)) _pendingSlot.set(_id, String(one.slotKey || ''))
            continue
          }
          _runQ.push(one)
          _queued.add(_id)
        }
        _pumpRuns()
        // ⚠️ 注意：这里**只写**「跳过 / 闸门故障 / 僵尸 running」这类即时补丁。
        //   跑成 / 跑败的补丁已经改成「每条任务跑完自己落盘」（见 _launchRun），
        //   不再靠这一行统一写 —— 因为现在不等它们跑完了。
        if (dirty) writeOwnTasks(items, { patches })
      } catch {
        /* 调度循环自己不能挂：挂了就再也不会触发任务 */
      } finally {
        dispatching = false
      }
    }, DISPATCH_POLL_MS)
    if (typeof dispatchTimer.unref === 'function') dispatchTimer.unref()

    // ── 定时关机：也挂在同一个轮询节奏上，但**独立 try/catch** ──
    //
    // 为什么独立：关机逻辑万一出错（比如某个文件读不到），
    // 绝不能把「派发哨兵任务」一起带崩——那会让所有自动化任务停摆。
    //
    // 为什么挂同一个间隔（20 秒）而不是另开一个定时器：
    //   少一个进程、少一处失联风险；20 秒的粒度对「到点关机」完全够用
    //   （提醒提前 10 分钟，倒计时也按分钟走）。
    let shutdownTicking = false
    // ⚠️ 2026-10-22 01:30 加：**测试钩子**。
    //   为什么需要：判定逻辑跑在 20 秒的定时器里，自测没法驱动它
    //   （等 20 秒太慢，而且真关机模式下会真的关机器）。
    //   ⇒ 暴露一个接口让自测**手动跑一轮判定**。
    //   ⛔ 安全闸：只在**演练模式**下才允许手动触发
    //      （真关机模式一律拒）——这样自测永远不会碰到真关机那条路。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/shutdown-tick',
      async handler(req, res) {
        try {
          const cfg = readShutdownConfig()
          if (cfg.dryRun !== true) {
            return sendJson(res, {
              ok: false,
              error: '这个接口只允许在演练模式下手动触发（避免误触发真关机）',
            }, 400)
          }
          const r = await shutdownTick(new Date())
          sendJson(res, { ok: true, acted: r.acted, note: r.note, state: readShutdownState() })
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ⚠️⚠️ 2026-11-06 12:45 加：**agent ctx 真实结构探针**（只读，纯诊断）。
    //
    //   **为什么需要**（病根，别再重复踩）：
    //     ① boss要求验「cwd 自动捕获」——要拿到调用会话的工作目录；
    //     ② 代码里取的是 `agent.ctx.meta.cwd`，**但这个字段到底存不存在、叫什么，
    //        从来没有探针证据**（DSH 的 dsh-session 里 meta.cwd 是**建会话参数**，
    //        工具 execute 时的 this 指向 agent ctx —— 两者是不是同一个东西，没验过）；
    //     ③ 桥接层自检报「6 个 agent、0 个挂上哨兵版」⇒ **注册这步就没成功**，
    //        比 cwd 更靠前 ⇒ 必须先看清 agent ctx 上到底有什么。
    //   ⇒ 规矩：**碰不熟的 API 先探针、后写码**。
    //
    //   ⛔ 纯只读：只回**键名和值的类型/长度**，不建任务、不改任何配置。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/agent-ctx-probe',
      async handler(req, res) {
        try {
          const out = { ok: true, at: fmtLocal(Date.now()), agents: [] }
          // ⓪ 工作区注册表：workspace 对象上有哪些字段（sessionIds / path 之类）
          try {
            const reg = ctx.get ? (ctx.get('workspaceRegistry') || ctx.workspaceRegistry) : ctx.workspaceRegistry
            out.hasWorkspaceRegistry = !!reg
            if (reg && typeof reg.list === 'function') {
              const ws = reg.list() || []
              out.workspaceCount = ws.length
              out.workspaceSample = ws.slice(0, 3).map((w) => {
                const o = {}
                try { o.keys = Object.keys(w).slice(0, 20) } catch { o.keys = [] }
                for (const k of ['id', 'title', 'path', 'cwd', 'root', 'dir']) {
                  if (w[k] !== undefined) o[k] = typeof w[k] === 'string' ? w[k] : String(w[k])
                }
                try { o.sessionIdsSample = Array.isArray(w.sessionIds) ? w.sessionIds.slice(0, 3) : null } catch { /* 忽略 */ }
                return o
              })
            }
          } catch (e) { out.workspaceError = String(e && e.message ? e.message : e) }
          const list = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
          for (const a of (list || [])) {
            const info = { hasCtx: !!(a && a.ctx), agentKeys: [] }
            try { info.agentKeys = a ? Object.keys(a).slice(0, 30) : [] } catch { /* getter 抛了就跳过 */ }
            // ⓐ agent 自己的 id / sessionId（**这是查工作区的钥匙**）
            try {
              if (a) {
                info.agentId = a.id ? String(a.id) : ''
                info.agentSessionId = a.sessionId ? String(a.sessionId) : ''
                // session 对象里就有 cwd（DSH 的 session.cwd）
                const s = a.session
                if (s) {
                  info.hasSessionObj = true
                  info.sessionCwd = typeof s.cwd === 'string' ? s.cwd : ''
                  info.sessionOrigin = s.origin ? String(s.origin) : ''
                  try {
                    if (s.header) {
                      info.sessionHeaderCwd = typeof s.header.cwd === 'string' ? s.header.cwd : ''
                      info.sessionHeaderId = s.header.id ? String(s.header.id) : ''
                    }
                  } catch { /* 忽略 */ }
                }
              }
            } catch (e) { info.agentIdError = String(e && e.message ? e.message : e) }
            // ⓑ **正解候选**：agent → sessionId → workspace → path
            try {
              const reg = ctx.get ? (ctx.get('workspaceRegistry') || ctx.workspaceRegistry) : ctx.workspaceRegistry
              if (reg && typeof reg.list === 'function') {
                const sid = info.agentSessionId || (info.sessionHeaderId || '')
                const ws = (reg.list() || []).find((w) => Array.isArray(w.sessionIds) && sid && w.sessionIds.includes(sid))
                info.workspaceMatch = ws ? { id: ws.id, title: ws.title, path: ws.path, cwd: ws.cwd, root: ws.root } : null
              }
            } catch (e) { info.workspaceMatchError = String(e && e.message ? e.message : e) }
            if (a && a.ctx) {
              const actx = a.ctx
              // ① agent ctx 自己有哪些键
              try { info.ctxKeys = Object.keys(actx).slice(0, 40) } catch { info.ctxKeys = [] }
              // ② meta 到底有没有、里面是什么（**只回键名和值的类型**）
              try {
                info.hasMeta = !!(actx.meta)
                if (actx.meta && typeof actx.meta === 'object') {
                  info.metaKeys = Object.keys(actx.meta).slice(0, 30)
                  const m = actx.meta
                  info.metaCwd = (typeof m.cwd === 'string') ? m.cwd : (m.cwd ? String(m.cwd) : '')
                  info.metaCwdType = typeof m.cwd
                }
              } catch (e) { info.metaError = String(e && e.message ? e.message : e) }
              // ③ 会不会 cwd 挂在别的常见位置
              try {
                info.cwdCandidates = {}
                for (const k of ['cwd', 'workingDirectory', 'workdir', 'dir', 'root']) {
                  if (actx[k] !== undefined) info.cwdCandidates[k] = typeof actx[k] === 'string' ? actx[k] : String(actx[k])
                }
              } catch { /* 忽略 */ }
              // ④ tools 视图：agent 层拿到的是不是哨兵那个
              try {
                const at = actx.get ? (actx.get('tools') || actx.tools) : actx.tools
                info.hasTools = !!at
                info.toolsHasRegister = !!(at && typeof at.register === 'function')
                info.toolsHasGet = !!(at && typeof at.get === 'function')
                if (at && typeof at.get === 'function') {
                  const v = at.get('schedule_create', a)
                  info.scheduleCreateFound = !!v
                  info.scheduleCreateDescHead = v ? String(v.description || '').slice(0, 90) : ''
                  info.scheduleCreateIsSentinel = v ? (String(v.description || '').indexOf('哨兵系统') >= 0) : false
                  // ⛔ 看工具对象上有没有我们自己挂的 _cwd（挂上了就是注册成功了）
                  info.toolHasCwdKey = v ? ('_cwd' in v) : false
                  info.toolCwdValue = (v && v._cwd) ? String(v._cwd) : ''
                }
              } catch (e) { info.toolsError = String(e && e.message ? e.message : e) }
            }
            out.agents.push(info)
            if (out.agents.length >= 8) break
          }
          out.agentTotal = (list || []).length
          // ⑤ 顺带看一眼进程 cwd（兜底值长什么样：Windows 上是反斜杠）
          try { out.processCwd = process.cwd() } catch { /* 忽略 */ }
          sendJson(res, out)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))

    // ⚠️ 2026-10-24 加：**「新建任务默认走哨兵」闸门 · 状态自检**（只读）。
    //
    //   为什么要有这个接口：
    //     规矩是「**不能只靠读代码说它生效了**」——闸门挂没挂上、真的拦不拦，
    //     要能当场验。所以这个接口返回三件事：
    //       ① tools 服务取到了吗（取不到 = 闸门挂不上）
    //       ② guard 挂上了吗（有没有 register 成功）
    //       ③ **拿真工具名试一遍**（拦的返回理由、放行的返回放行）
    //
    //   ⛔ 纯只读：不建任务、不删任务、不碰原生任务。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/route-guard-status',
      async handler(req, res) {
        try {
          const toolsSvc = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null
          const out = {
            ok: true,
            toolsServiceFound: !!toolsSvc,
            hasGuardMethod: !!(toolsSvc && typeof toolsSvc.guard === 'function'),
            guardRegistered: false,
            probe: [],
          }
          // ①② 能不能挂 / 挂没挂上
          if (toolsSvc && typeof toolsSvc.guard === 'function') {
            // 挂一个**只用来探针**的 guard：不否决任何东西，只标记自己被调过。
            // ⛔ 它只在探针期间存在，探针完立刻注销。
            let probeHit = false
            const probeGuard = (exec) => {
              if (exec && exec.name === '__sentinel_route_guard_probe__') probeHit = true
              return undefined
            }
            let disposeProbe = null
            try {
              disposeProbe = toolsSvc.guard(probeGuard)
              out.guardRegistered = true
              // ③ 真的调一次判定逻辑（不经过 DSH，直接调闸门模块的判据）
              // ⚠️⚠️ 2026-10-28 21:5x 修（探针假红）：
              //   原来传的是**光秃秃的 `{ name }`**（没有 agent scope）⇒
              //   `isSentinelBridgeTool` 退回查**全局视图**，而官方工具注册在 agent 层、
              //   全局视图里 schedule_create 是**官方那个** ⇒ 描述不含「哨兵系统」
              //   ⇒ 探针报 `blocked: true` ⇒ **误导成"AI 建任务会被拦"**。
              //   而真实执行时 guard 拿到的是**带 `exec.agent` 的** exec ⇒ 用 agent scope 查
              //   ⇒ 查到哨兵那个 ⇒ **放行**（实测：8/8 agent 上都是哨兵版）。
              //   ⇒ 现在探针**带 agent scope** 重测，并把两种口径都报出来。
              const g = makeGuard()
              const gScoped = makeGuard({ toolsSvc })
              // 找一个真实 agent 当 scope（执行时的那个 view）
              let scopeAgent = null
              try {
                const alist = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
                for (const a of (alist || [])) { if (a && a.ctx) { scopeAgent = a; break } }
              } catch { /* 拿不到就退回无 scope */ }
              out.scopeAgentFound = !!scopeAgent
              for (const name of ['schedule_create', 'schedule_update', 'schedule_list', 'schedule_delete', 'pwsh']) {
                const reason = g({ name })
                const reasonScoped = gScoped({ name, agent: scopeAgent })
                out.probe.push({
                  tool: name,
                  blocked: typeof reason === 'string',
                  reasonHead: typeof reason === 'string' ? reason.slice(0, 40) : '',
                  // ⚠️ 执行时口径（带 agent scope）——**这个才是真的**
                  blockedInExecutionScope: typeof reasonScoped === 'string',
                })
              }
            } catch (e) {
              out.guardError = String(e && e.message ? e.message : e)
            } finally {
              if (typeof disposeProbe === 'function') {
                try { disposeProbe() } catch { /* 注销失败无害 */ }
              }
            }
            out.probeGuardReachable = probeHit
          }
          sendJson(res, out)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e && e.message ? e.message : e) }, 500)
        }
      },
    }))

    // ⚠️ 2026-10-22 01:40 加：**Host 能力探针**（只读诊断）。
    //
    //   为什么需要：boss要「监控运行中的会话，遇 429 自动重发」，
    //   但插件到底能不能 ①列会话 ②读 429 ③往已有会话发消息，
    //   这三件事我没把握（规矩：**先探针后写码**，不能凭猜）。
    //   DSH 的代码在 asar 包里搜不到，所以直接问运行中的实例。
    //
    //   ⛔ 纯只读：只回方法名/字段名，不调用任何会改数据的东西。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/api/sentinel/probe-host',
      async handler(req, res) {
        try {
          const out = { ok: true, services: {}, agents: {}, hints: [] }
          // ① ctx.get 有哪几个服务可用
          const names = ['agents', 'sessions', 'sessionQuery', 'sessionPersistence', 'llm',
            'workspaceRegistry', 'sessionTitle', 'agentPresets', 'agentDefaultModel',
            'webServer', 'schedule', 'logger',
            // ⚠️ 2026-10-24 加：'tools' —— 「新建任务默认走哨兵」闸门就挂在它身上。
            //   放进探针是为了**能验它挂上了没有**（不能只靠读代码说它生效了）。
            'tools',
            // ⚠️ 2026-10-22 07:50 加：429 接力靠它发消息/换模型
            'sessionController', 'fileUploads', 'messages']
          for (const n of names) {
            let v = null
            try { v = typeof ctx.get === 'function' ? ctx.get(n) : (ctx[n] || null) } catch { v = null }
            out.services[n] = v
              ? { has: true, keys: Object.keys(v).slice(0, 40), type: typeof v }
              : { has: false }
          }
          // ② ctx.agents 具体有哪些方法（这是「往已有会话发消息」的关键）
          try {
            const ag = ctx.agents || (typeof ctx.get === 'function' ? ctx.get('agents') : null)
            if (ag) {
              out.agents.keys = Object.keys(ag)
              out.agents.proto = Object.getOwnPropertyNames(Object.getPrototypeOf(ag) || {})
              for (const k of out.agents.keys.concat(out.agents.proto || [])) {
                try {
                  if (typeof ag[k] === 'function') {
                    out.agents[k] = String(ag[k]).slice(0, 300)
                  }
                } catch { /* 有些 getter 会抛，忽略 */ }
              }
            }
          } catch (e) {
            out.agents.error = String(e?.message ?? e)
          }
          // ③ 顶层 ctx 上有哪些键（可能有直接挂的 API）
          try {
            out.ctxTopKeys = Object.keys(ctx).slice(0, 60)
          } catch { /* 忽略 */ }
          sendJson(res, out)
        } catch (e) {
          sendJson(res, { ok: false, error: String(e?.message ?? e) }, 500)
        }
      },
    }))
    const shutdownTimer = setInterval(async () => {
      if (shutdownTicking) return
      shutdownTicking = true
      try {
        await shutdownTick(new Date())
      } catch (e) {
        // ⚠️ 关机这一环出错必须留痕（不能静默——「以为定了、其实没定」最坏）
        try {
          const st = readShutdownState()
          writeShutdownState(Object.assign({}, st, {
            phase: 'failed',
            lastError: String(e?.message ?? e),
            lastAt: fmtLocal(Date.now()),
            lastResult: '关机判定出错：' + String(e?.message ?? e),
          }))
        } catch { /* 连留痕都失败就算了，不能再抛 */ }
      } finally {
        shutdownTicking = false
      }
    }, DISPATCH_POLL_MS)
    if (typeof shutdownTimer.unref === 'function') shutdownTimer.unref()

    return () => {
      try { clearInterval(dispatchTimer) } catch { /* 清不掉也无所谓 */ }
      try { clearInterval(shutdownTimer) } catch { /* 同上 */ }
      // ⚠️ 常驻的历史服务进程要杀掉（2026-10-20 修）：
      //    插件重载时这个函数会跑，historyService.proc 变量随插件实例一起没了，
      //    但**子进程还活着**——每次热重载就多留一个孤儿 PowerShell。
      //    实测重载 4 次就攒了 4 个常驻进程，白占内存。
      try {
        if (historyService.proc && !historyService.proc.killed) {
          historyService.proc.kill()
        }
      } catch { /* 杀不掉也无所谓，它自己会退出 */ }
      historyService.proc = null
      for (const dispose of disposers) {
        try { dispose() } catch { /* 一个卸不掉不该拖垮其它 */ }
      }
    }
  })
}
