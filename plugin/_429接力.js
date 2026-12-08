/**
 * 哨兵 · 模型故障自动复活（2026-10-24 14:45 大改）
 *
 * boss 2026-10-22 01:31 定的原需求：
 *   「针对当前所有运行中的会话进行监控：
 *     1. 如果出现 429 限流，则发送"继续测试"，并测试两次机会。
 *     2. 如果测试两次均被限流，则启用 5 个备用模型，发送"继续进行下一步"。」
 *
 * boss 2026-10-24 12:22 / 14:27 的三条新口径（这次补上）：
 *   ① **不是手动中断的**会话，停住以后等一段时间 → 换一个能用的备用 → 发「继续进行下一步」；
 *   ② 等待时间：**第一次 10 分钟，之后每次 30 分钟**（14:27 选 C）；
 *   ③ **只碰没人在用的会话**（14:27 选 B）：正在跑的、刚被人动过的，一律不碰；
 *   ④ 换之前先看体检表，**只换体检合格的**（14:27 选 A）。
 *   ⑤ 紫点口径不动（14:27 选 A）：备用链全坏才闪。
 *
 * 为什么要大改（10-24 下午实测，近 48 小时的真实账）：
 *   · 350 轮收尾里 17 次模型报错；老判据只认 13 次；
 *   · 真正动手只有 4 次；10-23 18:41 连撞 3 个死模型后，栽在一个不认识的
 *     `openai_error` 上停手，18:50 boss手动换才恢复；
 *   · 会话「悄悄停住」（blocked / interrupted / 半路断掉）老代码完全看不见。
 *   ⇒ 这次补四件事：判据补漏、换前体检、巡检轨、动作落盘。
 *
 * 设计原则（没变）：
 *   ① **宁可报错不静默失败**：发不出去就把原因记下来，面板上能看见（假绿比红灯危险）
 *   ② **只认"换了能好"的错**：脚本错、参数错换了也一样，不白烧额度
 *   ③ **每个会话独立记账**：A 会话限流不影响 B 会话
 *   ④ **试完就停手**：两次重试 + 备用链都试过还不行，不再动作
 *   ⑤ **不碰人**：正在跑的、刚被人动过的会话，一个字节都不插
 */
import {
  appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync,
  readdirSync, statSync, writeFileSync, renameSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyEnd, judgeRescue, pickRescueModel, isModelSideError, judgeTaskGuard, judgeAutoSwitch, judgeAccountFault } from './rescue_watch.js'
import { alertExhausted } from './rescue_alert.js'

/**
 * ⚠️ 2026-10-24 15:05：zstd 改成**可选**加载。
 *
 * 为什么：Host 是跑在 Electron 里的，Node 版本跟着 Electron 走；
 *   `zstdDecompressSync` 要 Node 22.15+（Electron 36+）才有。
 *   如果这里用静态 import 而运行时没有 → **整个插件加载失败**（面板全挂），
 *   比"读不到尾巴"严重得多。
 * ⇒ 拿不到就退化成「只听实时事件」：新发生的失败照样能救，只是重启前的老账看不到。
 */
let zstdDecompressSync = null
try {
  const z = await import('node:zlib')
  if (z && typeof z.zstdDecompressSync === 'function') zstdDecompressSync = z.zstdDecompressSync
} catch { /* 这个运行时没有 zstd → 走"只听实时事件"那条路 */ }

/** 限流重试的规矩（boss定的：「两次机会」） */
const LIMIT_RETRY_MAX = 2
const LIMIT_RETRY_PROMPT = '继续测试'
const LIMIT_FALLBACK_PROMPT = '继续进行下一步'
/** 两次重试之间等多久（给限流一点恢复时间；立刻发大概率还是限流） */
const LIMIT_RETRY_GAP_MS = 8000
/** 同一个会话的重试记录多久清一次 */
const LIMIT_STATE_TTL_MS = 30 * 60 * 1000
/** 巡检间隔（boss要「定期扫描所有会话窗口」；2 分钟够快也不烦） */
const WATCH_INTERVAL_MS = 2 * 60 * 1000
/** 一个会话一轮故障最多换几次模型 */
const WATCH_MAX_ATTEMPTS = 5
/** 换模型后的冷却时间（避免连环换、把额度烧光） */
const WATCH_COOLDOWN_MIN = 30
/** 「刚被人动过」的判定窗口 */
const HUMAN_QUIET_MIN = 10
/** 体检结果多久算过期（跟插件里紫点判据同口径：26 小时） */
const HEALTH_STALE_MS = 26 * 3600 * 1000
/** 动作日志留几天 */
const LOG_KEEP_DAYS = 7

const SELF_DIR = dirname(fileURLToPath(import.meta.url))
const HEALTH_FILE = join(SELF_DIR, '..', '模型健康状态.json')
const LOG_FILE = join(SELF_DIR, '..', 'logs', '自动复活日志.jsonl')
/** 「待人工接管」告警落盘目录（内容脱敏后才推企微） */
const ALERT_DIR = join(SELF_DIR, '..', '报告', '待接管')
const SESS_ROOT = join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions')
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** 本机时间文本（跟插件里 fmtLocal 同格式） */
function stamp(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * 安装这套功能。
 *
 * @param deps.ctx             DSH 的 ctx（拿 agents 服务、注册事件）
 * @param deps.fmtLocal        时间格式化（插件里现成的）
 * @param deps.parseLocalStamp 时间字符串转毫秒（插件里现成的）
 * @param deps.globalFallbacks 全局那 5 个备用模型（插件里现成的）
 */
export function installLimitRescue(deps) {
  const ctx = deps.ctx
  const fmtLocal = deps.fmtLocal || stamp
  const parseLocalStamp = deps.parseLocalStamp || ((s) => {
    const t = Date.parse(String(s || '').replace(' ', 'T'))
    return Number.isFinite(t) ? t : 0
  })
  const globalFallbacks = deps.globalFallbacks || (() => [])
  // ⚠️ 2026-11-15 13:3x 加（boss拍板 B 项：界面显示的模型必须跟实际一致）：
  //   每次**换模型成功**后把「实际换到谁」回调给插件本体，
  //   由它回写到任务表（lastUsedModel / modelTried），
  //   否则界面永远显示派发那一刻的链头，救场换的模型看不见。
  const onModelSwitched = typeof deps.onModelSwitched === 'function' ? deps.onModelSwitched : null
  const retryGapMs = Number.isFinite(deps.retryGapMs) ? deps.retryGapMs : LIMIT_RETRY_GAP_MS
  const watchMs = Number.isFinite(deps.watchIntervalMs) ? deps.watchIntervalMs : WATCH_INTERVAL_MS
  // ⚠️⚠️ 2026-11-18：**「哪些会话已被执行路由接管」的判据是外部注入的**（可后设）。
  //
  //   为什么不在 install 时一次性传死：
  //     `installLimitRescue()` 在 index.js 里**先于**执行路由安装
  //     （老代码顺序没动，免得牵一发动全身）⇒ 装的时候还拿不到执行路由的句柄。
  //   ⇒ 提供 `setRouterOwned(fn)`，index.js 装完执行路由后回填一下即可。
  //     没回填（老部署 / 自测）⇒ 判据为空 ⇒ 老接力行为**跟以前一模一样**。
  let routerOwnedCheck = typeof deps.isRouterOwned === 'function' ? deps.isRouterOwned : null

  /**
   * ⚠️⚠️ 2026-11-28 22:4x 加：**已归档的窗口一律不碰**（boss口径，原话）：
   *   「未归档的对话窗口，对于失败的会自动继续进行下一步」
   *   ⇒ 归档＝boss把这件事收起来了，**不是"没人管"**。
   *
   *   【病根】旧版巡检只看「窗口停住了没」+「有没有人在打字」，**完全不看归档状态**
   *     ⇒ 实测拿归档清单（529 条）跟复活日志对账：
   *       历史上一共 247 次真动作（换模型 + 发「继续进行下一步」）落在**已归档窗口**上，
   *       涉及 42 个窗口；今天（11-28）就有 15 次、6 个窗口。
   *       其中 `session-4d256e79…` 被每 10 分钟换一次模型、发一次「继续」，
   *       连发 3 次——它的最后一轮其实是模型报错（error），不是boss要它继续的活。
   *
   *   【改法】判据接一层 `archivedSessionIds`（index.js 已有这个函数，注入进来即可）。
   *     没注入（自测/老部署）⇒ 这条判据为空，行为跟以前一样，不会误伤。
   */
  const archivedIdsFn = typeof deps.archivedSessionIds === 'function' ? deps.archivedSessionIds : null
  function isArchived(sessionId) {
    if (!archivedIdsFn) return false
    try {
      const set = archivedIdsFn()
      if (!set || typeof set.has !== 'function') return false
      return set.has(String(sessionId || '')) === true
    } catch { return false }
  }

  /** 这条会话是不是已经被执行路由接管了（接管了就轮不到老接力）。 */
  function routedByExecRouter(sessionId) {
    if (!routerOwnedCheck) return false
    try {
      return routerOwnedCheck(String(sessionId || '')) === true
    } catch {
      return false
    }
  }

  /** 回填「执行路由接管了谁」的判据（index.js 装完执行路由后调一次）。 */
  function setRouterOwned(fn) {
    routerOwnedCheck = typeof fn === 'function' ? fn : null
  }

  /** sessionId → { retries, fallbackIndex, attempts, lastAt, lastActionAt, used, lastEndKind, lastEndAt, log, title } */
  const book = new Map()

  // ════════════════════════════════════════════════════════════════════
  // ⚠️⚠️ 2026-11-29 16:2x 加（boss拍板做第 1 条：账本落盘）
  //
  //   【病根】`book` 是**纯内存 Map**，代码里 `saveState` 出现 **0 次**。
  //     `b.used`（这个会话已经试过哪几个模型）是"避免重复换同一个模型"的唯一依据，
  //     但它只在内存里 —— **进程一重启就忘光**。
  //
  //   【实测证据】`sentinel-task-ai-auto-1795828928282-p0jas`：
  //     被换模型 **12 次**，其中 **10 次换到同一个模型**（Kilo ERNIE-5.5），
  //     不是"轮换备用链"，而是"每次重启后又从链上第一个挑"。
  //     当天 DSH 重启 5 次 ⇒ 就撞了 5 次以上同一个坑。
  //
  //   【改法】把每个会话的关键记账落盘到 `自动复活账本.json`：
  //     used（已试过模型）/ attempts（救了几次）/ lastActionAt（上次救的时刻）/
  //     lastEndKind / lastEndCode / accountAlerted（账户故障是否已报过）
  //   读：install 时载入（跟磁盘合并，内存优先）；写：每次记账后**节流落盘**（最多 3 秒一次）。
  //   为什么不每次立刻写：巡检每 2 分钟一轮、一轮可能动好几个会话，频繁写盘没必要。
  // ════════════════════════════════════════════════════════════════════
  // ⚠️⚠️ 2026-11-29 21:5x 修（我自己埋的隐患，必须修）
  //
  //   【隐患】上一版写的是：
  //     `join((deps && deps.dir) ? deps.dir : join(SELF_DIR,'..'), '自动复活账本.json')`
  //   ⇒ **自测不传 dir 时，账本会写到生产目录**。
  //     实测证据：`tests\哨兵429接力自测_20261022.mjs` 等 5 个自测调
  //     `installLimitRescue({ctx, globalFallbacks, retryGapMs})` **都没传 dir**
  //     ⇒ 跑一次自测就往生产账本里写假会话。
  //
  //   【为什么这条特别危险】本文件里早有同样的前车之鉴（10-24 那次）：
  //     有人跑旧自测（假会话 sess-A / 假模型「备用一」），把几十行假动作写进了
  //     `logs\自动复活日志.jsonl` ⇒ 审计账污染。
  //     当时的修法是「**只有真插件才写生产日志**」（`persistLog: true` 由 index.js 传）。
  //   ⇒ 账本必须守**同一条规矩**：跟日志一样，只有真插件才落盘。
  //
  //   【改法】三档：
  //     · 传了 `deps.dir`（自测）      ⇒ 落到那个目录（隔离，随便写）
  //     · 传了 `deps.persistBook:true`（真插件）⇒ 落生产目录
  //     · 两者都没有（老自测/误用）    ⇒ **不落盘**（只在内存，绝不污染生产）
  const bookDir = (deps && deps.dir)
    ? String(deps.dir)
    : (deps && deps.persistBook === true ? join(SELF_DIR, '..') : '')
  const BOOK_FILE = bookDir ? join(bookDir, '自动复活账本.json') : ''
  const BOOK_PERSIST = !!BOOK_FILE
  const BOOK_KEEP_MS = 7 * 24 * 3600 * 1000   // 账本保留 7 天
  let bookDirty = false
  let bookSaveTimer = null

  /** 把账本里"该留"的字段摘出来（Set 转数组，Map 不存） */
  function bookSnapshot() {
    const out = {}
    const now = Date.now()
    for (const [sid, b] of book.entries()) {
      if (!b) continue
      // 什么都没记过的会话不用存（省空间）
      const used = (b.used instanceof Set) ? Array.from(b.used) : (Array.isArray(b.used) ? b.used : [])
      if (!used.length && !b.attempts && !b.lastActionAt && !b.accountAlerted) continue
      // 太老的不要
      const t = Number(b.lastActionAt) || 0
      if (t && now - t > BOOK_KEEP_MS) continue
      out[sid] = {
        used,
        attempts: Number(b.attempts) || 0,
        lastActionAt: Number(b.lastActionAt) || 0,
        lastEndKind: String(b.lastEndKind || ''),
        lastEndCode: String(b.lastEndCode || ''),
        accountAlerted: String(b.accountAlerted || ''),
        title: String(b.title || ''),
        at: fmtLocal(now),
      }
    }
    return out
  }

  /** 立刻落盘（原子替换，失败只留痕不抛） */
  function saveBookNow() {
    if (!bookDirty) return
    // ⚠️ 2026-11-29 21:5x：没落盘资格（自测又没传 dir / 老部署）⇒ 只在内存，绝不写生产
    if (!BOOK_PERSIST) { bookDirty = false; return }
    try {
      const data = { at: fmtLocal(Date.now()), sessions: bookSnapshot() }
      const tmp = BOOK_FILE + '.tmp'
      writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
      renameSync(tmp, BOOK_FILE)
      bookDirty = false
    } catch (e) {
      // 落盘失败不能影响救场；下次再试
      watch.lastError = '账本落盘失败：' + errText(e)
    }
  }

  /** 节流落盘：记账后调它，最多 3 秒写一次 */
  function markBookDirty() {
    bookDirty = true
    if (bookSaveTimer) return
    bookSaveTimer = setTimeout(() => {
      bookSaveTimer = null
      saveBookNow()
    }, 3000)
    if (bookSaveTimer && typeof bookSaveTimer.unref === 'function') bookSaveTimer.unref()
  }

  /** install 时把磁盘账本读回来（内存里已有的不覆盖） */
  function loadBook() {
    try {
      if (!BOOK_PERSIST) return { loaded: 0, skipped: '没落盘资格（自测且未传 dir）' }
      if (!existsSync(BOOK_FILE)) return { loaded: 0 }
      const raw = readFileSync(BOOK_FILE, 'utf8')
      const data = JSON.parse(raw)
      const sessions = (data && data.sessions) || {}
      let n = 0
      const now = Date.now()
      for (const [sid, v] of Object.entries(sessions)) {
        if (!v) continue
        const t = Number(v.lastActionAt) || 0
        if (t && now - t > BOOK_KEEP_MS) continue   // 太老的丢掉
        const b = entry(sid)
        // 内存里已经有的不覆盖（内存更新）
        const hasMem = (b.used instanceof Set && b.used.size > 0) || b.attempts > 0
        if (hasMem) continue
        b.used = new Set(Array.isArray(v.used) ? v.used : [])
        b.attempts = Number(v.attempts) || 0
        b.lastActionAt = Number(v.lastActionAt) || 0
        b.lastEndKind = String(v.lastEndKind || '')
        b.lastEndCode = String(v.lastEndCode || '')
        b.accountAlerted = String(v.accountAlerted || '')
        if (v.title) b.title = String(v.title)
        n += 1
      }
      return { loaded: n }
    } catch (e) {
      return { loaded: 0, error: errText(e) }
    }
  }

  const watch = {
    enabled: false, timer: null, kick: null, lastSweepAt: '', lastError: '',
    scanned: 0, candidates: [], recent: [], health: null,
    accountFaults: [], lastAccountNote: '', bookLoaded: 0,
  }

  // ── 实时兜底：从会话事件里记「每轮怎么收的尾」──────────
  //
  // ⚠️ 2026-10-24 15:05：这条不是主路（主路是读会话尾巴），
  //   是给「运行时没有 zstd」的情况兜底：那时至少**新发生的**失败还能救。
  //   两个入口都记，取**更新的那个**（见 inspect）。
  try {
    if (typeof ctx.on === 'function') {
      ctx.on('session/event', (session, event) => {
        try {
          const sid = String((session && (session.id || (session.header && session.header.id))) || '')
          if (!sid) return
          const t = String((event && event.type) || '')
          if (t !== 'turn/end' && t !== 'user/message') return
          const b = entry(sid)
          const at = Number(event.time) || Date.now()
          b.lastAt = fmtLocal(at)
          if (t === 'turn/end') {
            const r = (event.data && event.data.reason) || {}
            // ⚠️⚠️ 2026-11-29 16:1x 改（boss拍板做第 2 条：把错误码和报错原文一并取出来）
            //
            //   【病根】旧写法只取 kind，把 error.code / error.message 全丢了：
            //     `b.lastEndInner = String((r.reason && r.reason.kind) || '')`
            //   而且这行本身就取错了 —— turn/end 的 reason 就是 {kind, error}，
            //   **没有嵌套的 r.reason** ⇒ inner 永远取到空串。
            //   【后果】"账户额度用完(403/AUTH)" 和 "模型临时抖动" 在系统眼里一模一样，
            //   都被 `classifyEnd` 当成 "error ⇒ 可救" ⇒ 反复空转。
            //   【改法】把 code / message 一起读进来，存到 lastEndCode / lastEndMsg。
            b.lastEndKind = String(r.kind || '')
            b.lastEndInner = String((r.error && r.error.code) || (r.reason && r.reason.kind) || '')
            b.lastEndCode = String((r.error && r.error.code) || '')
            b.lastEndMsg = String((r.error && r.error.message) || '').slice(0, 300)
            b.lastEndAt = at
          } else {
            const src = (event.data && event.data.source) || {}
            if (String(src.kind || '') === 'user' && String(src.rpcId || '').indexOf('sentinel-') !== 0) {
              b.lastHumanAt = at
            }
          }
        } catch { /* 单个事件坏了不影响别人 */ }
      })
    }
  } catch { /* 挂不上就只靠读尾巴 */ }

  // ── 工具：错误转字符串（多路兜底）──────────────────────
  function errText(error) {
    if (error === null || error === undefined) return ''
    if (typeof error === 'string') return error
    const parts = []
    let cur = error
    let depth = 0
    while (cur && depth < 6) {
      try {
        if (typeof cur === 'string') { parts.push(cur); break }
        if (cur.message) parts.push(String(cur.message))
        else if (cur.error && cur.error.message) parts.push(String(cur.error.message))
        else parts.push(String(cur))
      } catch { break }
      cur = cur.cause || cur.error || null
      depth++
    }
    try {
      if (error.data) parts.push(JSON.stringify(error.data))
      if (error.details) parts.push(JSON.stringify(error.details))
    } catch { /* 忽略 */ }
    return parts.join(' | ')
  }

  // ── 工具：是不是「换了能好」的错 ───────────────────────
  /**
   * ⚠️ 2026-10-24 15:30：判据**统一到 `rescue_watch.isModelSideError`**。
   *   原来这里和定时任务派发链各写一份，改一边忘一边
   *   ⇒ 近 48 小时 17 次模型失败，派发链只认 3 次。现在只此一份。
   */
  const looksLikeRateLimit = isModelSideError

  // ── 工具：叫人（备用模型用尽 → 报人工接管）─────────────
  /**
   * boss 2026-10-24 19:2x 定的口径：
   *   「所有的模型切换只是允许用我们的备用模型，
   *     如果 5 个备用都跑不完，那就暂停报错，然后由人来接管。」
   *
   * ⚠️ 为什么要单独做这一步（这是 19:2x 才补上的缺口）：
   *   原来备用用尽只 `note(... 'exhausted')` 记一笔 ⇒ 面板不亮、企微不响、
   *   boss**根本不知道**要接管 —— 恰恰是最需要人介入的时候没人知道。
   *
   * ⚠️ 同一会话**只叫一次**（不重复刷屏）：叫过就记 `alerted`，等人来接管。
   *
   * ⚠️⚠️ 2026-10-24 20:1x **闸门焊死**（19:25/19:26/19:28 误推了 3 条假告警的教训）：
   *   旧自测（`哨兵429接力自测_20261022.mjs`）用的是**假会话 + 假模型**，
   *   但它**没关告警开关** ⇒ 真往企微推了 3 条「需要人工接管」⇒ **boss收到假警报**。
   *   ⇒ 现在：**必须显式 `alert: true` 才许推**（跟日志落盘一个规矩）。
   *   真插件在 index.js 里传 `alert: true`；自测一律不传 ⇒ 天然推不出去。
   */
  async function alertHuman(sessionId, b, kind) {
    if (b.alerted) return { ok: true, pushed: false, reason: '这个会话已经叫过人了，不重复叫' }
    // ⚠️ 20:1x 闸门：**默认不许推**。
    //   ⚠️⚠️ 2026-10-24 20:2x **改成要两个开关**（20:23/20:31 又误推了 2 条的教训）：
    //     上一版只要 `alert: true` 就许推 ⇒ 我自己的自测传了这个开关 ⇒ **又真推到企微了**。
    //     ⇒ 现在必须**同时**给 `alert: true` **和** `allowRealAlert: true` 才走真推送；
    //       只给一个（自测的常见写法）⇒ 推不出去。
    //       真插件（index.js）两个都给；自测一律用 `alertFn` 注入假推送。
    //   ⚠️ 19:25/19:26/19:28、20:23、20:31 误推的教训：
    //     旧自测用假会话跑接力，告警没关 ⇒ 真推到企微 ⇒ boss收到假警报。
    const canPush = deps.alert === true
      && deps.allowRealAlert === true
      && typeof deps.alertFn !== 'function'
    if (deps.alertFn && deps.allowRealAlert === true) {
      // ⚠️ 显式注入假推送 + 又开了真推送开关 ⇒ 以**真推送**为准（不许用假函数掩盖真告警）
    }
    const useInjected = typeof deps.alertFn === 'function' && deps.allowRealAlert !== true
    if (!canPush && !useInjected) {
      // 没开闸门 ⇒ **只留痕、不推**（自测、演练都走这条）
      note(sessionId, 'alert-skipped', '备用用尽（但告警闸门没开 ⇒ 只留痕，不推企微）')
      logAction({ at: stamp(), sid: sessionId, title: b.title, act: 'alert-skipped', kind: kind || '' })
      return { ok: true, pushed: false, reason: '告警闸门没开（只留痕）' }
    }
    // ⚠️ 2026-10-24 21:58：「已试完」要**说真话**（boss 21:57 问出来的）。
    //   ⚠️⚠️ **真 bug**：`b.used` 是 **Set**，但原来用 `Array.isArray(b.used)` 判断
    //   ⇒ Set 永远不是 Array ⇒ **恒为 false** ⇒ 「已试完」那栏**永远是空的**！
    //   （这就是 20:11/19:25 那几条告警里「已试完：（没记录到）」的真正原因。）
    //   ⇒ 现在按 Set / Array 两种形态都能取。
    const models = (b.used instanceof Set)
      ? Array.from(b.used)
      : (Array.isArray(b.used) ? b.used.slice() : [])
    const fbsAll = globalFallbacks()
    const payload = {
      title: b.title || '',
      sessionId: String(sessionId || ''),
      models: models.map((id) => {
        const f = fbsAll.find((x) => String(x.id) === String(id) || (x.provider + '/' + x.model) === String(id))
        return f ? f.label : String(id)
      }),
      total: fbsAll.length,
      lastError: (b.log || []).filter((l) => l.kind === 'limit').slice(-1)[0]?.detail || '',
      kind: kind || '会话接力',
    }
    // ⚠️ 2026-10-24 20:2x：留一个注入点（`deps.alertFn`）——
    //   自测要验「只叫一次」「叫人时机对不对」这些规则，
    //   但**不能真推企微**（19:25/20:23 的教训）⇒ 自测传假函数，真插件走真推送。
    //   ⚠️ 注入了假函数时**必须**同时没开 `allowRealAlert`（见上面的闸门判断）。
    const fn = (typeof deps.alertFn === 'function' && deps.allowRealAlert !== true)
      ? deps.alertFn
      : alertExhausted
    const r = await fn({
      reportDir: ALERT_DIR,
      ledgerFile: join(ALERT_DIR, '推送台账.jsonl'),
      enabled: true,
    }, payload)
    b.alerted = true
    b.alertAt = fmtLocal(Date.now())
    b.alertResult = r.reason
    logAction({
      at: stamp(), sid: sessionId, title: b.title, act: r.pushed ? 'alert-pushed' : 'alert-failed',
      kind: payload.kind, models: payload.models.join(' → '), error: r.pushed ? '' : r.reason,
    })
    note(sessionId, 'alerted', r.pushed ? '已推企微：需要人工接管' : '报警没推出去：' + r.reason)
    return r
  }

  // ── 工具：往已有会话追一条文本 ─────────────────────────
  //
  // ⚠️ 2026-10-24 10:25 已修正：mode 只能是 queue / steer（DSH 的真实 schema）。
  //   原来写 'followup' 是不存在的值 → 接口返回 accepted，消息却被撤回（假绿）。
  //   现在：断在半路的（有 turn 没 turn/end）用 **steer** 接管；正常失败收尾用 **queue**。
  async function sendText(agent, text, tag, mode) {
    const sessionId = String((agent && agent.id) || '')
    if (!sessionId) return { ok: false, via: '', error: '拿不到会话 id' }
    let promptErr = ''

    // ① 首选：sessionController.prompt（DSH 对外的正规入口）
    try {
      const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
      if (sc && typeof sc.prompt === 'function') {
        const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
          ? AbortSignal.timeout(15000)
          : new AbortController().signal
        const r = await sc.prompt({
          sessionId,
          requestId: 'sentinel-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          content: [{ type: 'text', text: String(text) }],
          mode: mode === 'steer' ? 'steer' : 'queue',
        }, signal)
        return { ok: true, via: 'sessionController.prompt', accepted: !!(r && r.accepted) }
      }
    } catch (e) {
      promptErr = errText(e)
    }

    // ② 退路：agent.followup
    //
    // ⚠️⚠️ 2026-10-24 17:05 **补上哨兵验证过的那种写法**（boss 16:34「去试一下」逼出来的）：
    //
    //   原来这里只认 `createUserMessage(...)` 造出来的消息对象 ——
    //   而那个函数**外部插件根本 import 不到**（本文件 10-22 的注释自己就写了），
    //   ⇒ 这条退路实机上等于不存在。
    //
    //   但哨兵**派发任务**一直用的是另一种写法（`index.js` 的 `runOwnTaskOnce`）：
    //     handle.agent.followup({
    //       id, role: 'user',
    //       content: [{ type: 'text', text }],
    //       source: { kind: 'user' },
    //     })
    //   **直接传普通对象，不依赖任何构造函数**，每天跑批都成功。
    //   ⇒ 现在也认这种写法，且**排在最前面**（它是唯一被真实跑批验证过的）。
    if (agent && typeof agent.followup === 'function') {
      // ②-1 哨兵验证过的写法：直接传普通消息对象
      try {
        agent.followup({
          id: 'sentinel-rescue-' + sessionId + '-' + Date.now(),
          role: 'user',
          content: [{ type: 'text', text: String(text) }],
          source: { kind: 'user' },
        })
        return { ok: true, via: 'agent.followup(plain)' }
      } catch (e) {
        promptErr = (promptErr ? promptErr + '；' : '') + 'followup(plain) ' + errText(e)
      }

      // ②-2 老写法：createUserMessage（若哪天 DSH 真把那个包开放出来）
      let createUserMessage = null
      try {
        const mod = await import('@deepseek-ai/dsh-llm')
        if (mod && typeof mod.createUserMessage === 'function') createUserMessage = mod.createUserMessage
      } catch { /* 拿不到 */ }
      if (!createUserMessage) {
        try {
          const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null
          if (llm && typeof llm.createUserMessage === 'function') createUserMessage = llm.createUserMessage
        } catch { /* 忽略 */ }
      }
      if (createUserMessage) {
        try {
          const message = createUserMessage({
            content: String(text),
            source: { kind: 'user', sentinel: String(tag || 'limit-rescue') },
          })
          agent.followup(message)
          return { ok: true, via: 'agent.followup' }
        } catch (e) {
          return { ok: false, via: 'agent.followup', error: errText(e) }
        }
      }
    }

    return {
      ok: false, via: '',
      error: '两条路都发不出去：'
        + (promptErr ? 'sessionController.prompt 失败（' + promptErr + '）；' : 'sessionController 不可用；')
        + 'agent.followup 也没有可用的消息构造函数',
    }
  }

  /**
   * 系统实时可用模型清单（渠道/模型 集合）。
   *
   * ⚠️ 2026-11-23 修复：sessionController.selectModel 会用这份清单校验，
   *   不在清单里的备选一律拒绝 —— 之前 53 次 watch-switch-failed 全是这个原因。
   *   挑模型前先用它过滤，避免白切。读不到返回 null ⇒ 不过滤（退回原行为）。
   */
  let _liveCatalogCache = { at: 0, set: null }
  async function liveCatalog() {
    const now = Date.now()
    if (_liveCatalogCache.set && now - _liveCatalogCache.at < 60000) return _liveCatalogCache.set
    try {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : (ctx.llm || null)
      if (!llm || typeof llm.listProviders !== 'function') return null
      const set = new Set()
      for (const p of llm.listProviders() || []) {
        let ms = []
        try { ms = (await llm.listModels(p.id)) || [] } catch { ms = [] }
        for (const m of ms) {
          if (m && m.id) set.add(String(p.id) + '/' + String(m.id))
        }
      }
      _liveCatalogCache = { at: now, set }
      return set
    } catch {
      return null
    }
  }

  /** 把实时清单里不可用的备选并进 badIds（体检 + 实时清单 双保险） */
  async function mergedBadIds(baseBadIds, fbs) {
    const out = new Set(baseBadIds instanceof Set ? baseBadIds : [])
    const catalog = await liveCatalog()
    if (catalog) {
      for (const f of fbs || []) {
        if (!f || !f.model) continue
        const key = String(f.provider || '') + '/' + String(f.model || '')
        if (key && !catalog.has(key)) out.add(key)
      }
    }
    return out
  }

  // ── 工具：换会话的模型（下一个请求生效）────────────────
  async function switchModel(agent, ref) {
    const sessionId = String((agent && agent.id) || '')
    if (!ref || !ref.model) return { ok: false, error: '备用模型是空的' }
    let selErr = ''
    // ⚠️⚠️ 2026-11-23 修复：优先走 agent.model.select ——
    //   sessionController.selectModel 内部会拒绝子代理拥有的会话
    //   （"is owned by subagent routing"），而 payload.agent 自己的 model.select
    //   直接写持久选择，子代理会话也能切换。
    try {
      const m = agent && agent.model
      if (m && typeof m.select === 'function') {
        m.select({ provider: String(ref.provider || ''), model: String(ref.model) })
        return { ok: true, via: 'agent.model.select' }
      }
    } catch (e) {
      selErr = errText(e)
    }
    try {
      const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
      if (sc && typeof sc.selectModel === 'function') {
        const r = await sc.selectModel({
          sessionId,
          provider: ref.provider || undefined,
          model: ref.model,
          ...(ref.reasoningEffort ? { reasoningEffort: ref.reasoningEffort } : {}),
        })
        return { ok: true, via: 'sessionController.selectModel', selected: (r && r.selected) || {} }
      }
    } catch (e) {
      selErr = selErr || errText(e)
    }
    try {
      // ⚠️ 2026-11-22：去掉 'current' in holder 这道闸门，拿到 holder 就写
      const holder = agent && agent.modelSelection
      if (holder && (typeof holder === 'object' || typeof holder === 'function')) {
        holder.current = { provider: ref.provider || undefined, model: ref.model }
        return { ok: true, via: 'agent.modelSelection' }
      }
    } catch { /* 忽略 */ }
    return {
      ok: false,
      error: '换不了模型：三个入口都不可用'
        + (selErr ? '（' + selErr + '）' : ''),
    }
  }

  // ── 体检表：谁坏、数据新不新 ───────────────────────────
  /**
   * boss 14:27 选 A：换之前先看体检表，只换体检合格的。
   * 读的是探针每 2 小时写的那份（雷达同源）；过期/读不到就如实标"未知"，
   * 这种时候不假装它健康，日志里会写明「体检未更新」。
   */
  function readHealth() {
    try {
      // ⚠️ 2026-11-30：自测隔离口。11-23 加了「体检全坏就不撞死模型」分支后，
      //   10-24 写的待接管告警自测跑在真实体检文件上（当天 fallback 全坏且新鲜）
      //   ⇒ 8 次全走 skip-all-bad，到不了 alert-skipped 断言 ⇒ 总闸假红。
      //   生产不传 healthFile，行为不变；自测传临时"健康"文件走完整链路。
      const healthFile = (deps && deps.healthFile) ? String(deps.healthFile) : HEALTH_FILE
      const j = JSON.parse(readFileSync(healthFile, 'utf8'))
      const at = Date.parse(String(j.checked_at || '').replace(' ', 'T'))
      const fresh = Number.isFinite(at) && (Date.now() - at <= HEALTH_STALE_MS) && j.ok !== false
      const badIds = new Set()
      for (const it of Array.isArray(j.items) ? j.items : []) {
        if (!it || it.prod) continue
        if (it.id) badIds.add(String(it.id))
      }
      const total = Number(j.fallback_total) || 0
      const bad = Number(j.fallback_bad) || 0
      return { fresh, at: j.checked_at || '', badIds, total, bad, allBad: fresh && total > 0 && bad >= total }
    } catch {
      return { fresh: false, at: '', badIds: new Set(), total: 0, bad: 0, allBad: false }
    }
  }

  // ── 定时任务流水：判断「这条任务会话还该不该救」──────
  //
  // boss 15:24 说「B 也做」：把哨兵任务开的会话也包进巡检。
  // 但不能瞎救 —— 派发链可能已经换了新会话重跑成功，旧会话再救就是重复干活。
  // 判据在 rescue_watch.judgeTaskGuard（纯函数，可单测）。
  const TASKS_FILE = join(SELF_DIR, '..', '哨兵任务.json')
  let tasksCache = { at: 0, items: [] }
  function readTasksCached() {
    if (Date.now() - tasksCache.at < 60000 && tasksCache.items.length) return tasksCache.items
    try {
      const j = JSON.parse(readFileSync(TASKS_FILE, 'utf8'))
      tasksCache = { at: Date.now(), items: Array.isArray(j.items) ? j.items : [] }
    } catch {
      tasksCache = { at: Date.now(), items: [] }
    }
    return tasksCache.items
  }

  function taskGuardFor(sid, endAt) {
    for (const t of readTasksCached()) {
      if (!t) continue
      const runs = Array.isArray(t.runs) ? t.runs : []
      const mine = runs.find((r) => String(r && r.sessionId || '') === sid)
      const isCurrent = String(t.runningSessionId || '') === sid || String(t.lastSessionId || '') === sid
      if (!mine && !isCurrent) continue
      let newestRunAt = 0
      for (const r of runs) {
        const ms = Date.parse(String((r && r.at) || '').replace(' ', 'T'))
        if (Number.isFinite(ms) && ms > newestRunAt) newestRunAt = ms
      }
      return judgeTaskGuard({ running: t.running === true, matchedOk: !!(mine && mine.ok), newestRunAt }, endAt)
    }
    return { allow: true, why: '' }
  }

  /**
   * 这条会话是不是「哨兵任务跑的」（**精确判定，不靠命名猜**）。
   *
   * ⚠️ 2026-10-25 加：给「人工会话不自动切模型」那道闸门提供**可靠依据**。
   *   哨兵任务每次跑都把会话 id 记进自己的 `runs` ⇒ 能精确问出
   *   「这条会话是不是任务跑的」⇒ **不用靠 id 前缀猜**。
   *   （前缀只是兜底：生产里任务会话一律 `sentinel-task-…`，
   *     但自测/别处的假 id 也可能代表任务会话 ⇒ 光看前缀会误伤。）
   *
   * @param {string} sid 会话 id
   * @returns {{isTask: boolean, runs: Array, runningSessionId: string, lastSessionId: string}}
   */
  function taskSessionContext(sid) {
    const out = { isTask: false, runs: [], runningSessionId: '', lastSessionId: '' }
    const id = String(sid || '')
    if (!id) return out
    for (const t of readTasksCached()) {
      if (!t) continue
      const runs = Array.isArray(t.runs) ? t.runs : []
      const hit = runs.some((r) => String((r && r.sessionId) || '') === id)
      const cur = String(t.runningSessionId || '') === id
      const last = String(t.lastSessionId || '') === id
      if (!hit && !cur && !last) continue
      out.isTask = true
      out.runs = runs
      out.runningSessionId = String(t.runningSessionId || '')
      out.lastSessionId = String(t.lastSessionId || '')
      break
    }
    return out
  }

  // ── 会话文件：只读尾巴，取「最后一轮怎么收的尾」──────
  //
  // ⚡ B2（性能优化·2026-11-03）：给 sid→目录 加**长期缓存**。
  //   病根：sessionDirOf 每查一个会话就把 `<DSH_HOME>\sessions` **整个根目录 readdirSync 一遍**
  //        （一层工作区目录，再逐个 existsSync 试 `工作区\sid\session.v4.jsonl.zstd`）。
  //        而一轮 sweep 会对**每个非 running 会话**都调一次 ⇒ 会话多时同一轮里反复扫根目录。
  //   改法：会话目录路径**一旦找到就固定不变**（`sessions\工作区\sid`，sid 是目录名、
  //        不会搬家）⇒ 查到一次就 Map 缓存，之后 O(1) 直接命中，不再重扫。
  //   ⚠️ 只缓存**查到的**（正结果）。查不到的不缓存 ⇒ 新会话下一轮照样能被发现，
  //        不会因为"缓存了'没有'"而永久漏掉。⚠️ 缓存随插件实例活，重启自然清空。
  const sessionDirCache = new Map()   // sid -> 目录绝对路径
  function sessionDirOf(sid) {
    const key = String(sid || '')
    if (!key) return ''
    if (sessionDirCache.has(key)) return sessionDirCache.get(key)
    try {
      for (const ws of readdirSync(SESS_ROOT)) {
        const d = join(SESS_ROOT, ws, key)
        if (existsSync(join(d, 'session.v4.jsonl.zstd'))) {
          sessionDirCache.set(key, d)
          return d
        }
      }
    } catch { /* 读不到就是没有 */ }
    return ''
  }

  /**
   * 读会话日志最后几帧（多帧 zstd，Node 一次只能解一帧 ⇒ 从尾部按魔数切）。
   * 尾部 512KB 够覆盖最近几轮，又不用每 2 分钟扫 7MB。
   */
  function readSessionTail(sid) {
    const dir = sessionDirOf(sid)
    if (!dir) return null
    const f = join(dir, 'session.v4.jsonl.zstd')
    let size = 0
    try { size = statSync(f).size } catch { return null }
    if (!size) return null

    // 从尾巴里按魔数切帧、逐帧解。窗口先小后大：
    //   尾部 512KB / 8 帧 → 一般够；找不到「最后一轮收尾」再放大到 4MB / 60 帧
    //   （长回合的 turn/start 可能落在更早的帧里）。
    function framesText(windowBytes, maxFrames) {
      if (!zstdDecompressSync) return ''
      const start = Math.max(0, size - windowBytes)
      const len = size - start
      const buf = Buffer.alloc(len)
      try {
        const fd = openSync(f, 'r')
        readSync(fd, buf, 0, len, start)
        closeSync(fd)
      } catch { return '' }
      const positions = []
      let i = buf.length
      while ((i = buf.lastIndexOf(ZSTD_MAGIC, i - 1)) >= 0 && positions.length < maxFrames) {
        positions.push(i)
        if (i === 0) break
      }
      positions.reverse()
      let text = ''
      for (const p of positions) {
        try { text += zstdDecompressSync(buf.subarray(p)).toString('utf8') } catch { /* 半截帧跳过 */ }
      }
      return text
    }

    let text = framesText(512 * 1024, 8)
    if (!text || text.indexOf('"turn/end"') < 0) {
      const bigger = framesText(4 * 1024 * 1024, 60)
      if (bigger) text = bigger
    }
    if (!text) return null
    const info = {
      mtime: 0, lastEndKind: '', lastEndInner: '', lastEndAt: 0, lastEndSeq: 0,
      lastStartSeq: 0, lastStartAt: 0, lastHumanAt: 0,
    }
    try { info.mtime = statSync(f).mtimeMs } catch { info.mtime = 0 }
    for (const ln of text.split('\n')) {
      const s = ln.trim()
      if (!s || s[0] !== '{') continue
      let o = null
      try { o = JSON.parse(s) } catch { continue }
      const t = String(o.type || '')
      const at = Number(o.time) || 0
      const seq = Number(o.seq) || 0
      const dd = o.data || {}
      if (t === 'turn/end') {
        const r = (dd.reason || {})
        // ⚠️⚠️ 2026-11-29 16:1x 同上（第 2 条）：这里也把 code / message 一并读进来。
        //   这是巡检轨主要用的那条路（从会话文件尾巴读），所以这处必须跟事件轨一致，
        //   否则"实时事件有错误码、读文件没有" ⇒ 行为两套。
        info.lastEndKind = String(r.kind || '')
        info.lastEndInner = String((r.error && r.error.code) || (r.reason && r.reason.kind) || '')
        info.lastEndCode = String((r.error && r.error.code) || '')
        info.lastEndMsg = String((r.error && r.error.message) || '').slice(0, 300)
        info.lastEndAt = at
        info.lastEndSeq = seq
      } else if (t === 'turn/start') {
        if (seq >= info.lastStartSeq) { info.lastStartSeq = seq; info.lastStartAt = at }
      } else if (t === 'user/message') {
        const src = (dd.source || {})
        if (String(src.kind || '') !== 'user') continue
        const rpc = String(src.rpcId || '')
        if (rpc.indexOf('sentinel-') === 0) continue
        let txt = ''
        try {
          const c = Array.isArray(dd.content) ? dd.content : []
          txt = c.map((x) => String((x && x.text) || '')).join('')
        } catch { /* 忽略 */ }
        // 运行时上下文 / 系统提醒这类"看起来像用户消息"的不算人发的
        if (/^(Time sampled|Current runtime context|<system-reminder>)/.test(txt)) continue
        info.lastHumanAt = at || info.lastHumanAt
      }
    }
    return info
  }

  // ── 动作日志（落盘，留 7 天）────────────────────────────
  function logAction(obj) {
    // 只读试跑：只记在内存里给面板看，**不写生产日志**（免得把试跑当成真动作）
    watch.recent.push(obj)
    if (watch.recent.length > 30) watch.recent = watch.recent.slice(-30)
    // ⚠️ 2026-10-24 18:15：**只有真插件才写生产日志**（`persistLog: true` 由 index.js 传）。
    //   起因：10-24 15:17 / 17:52 / 17:55 有人跑旧自测（假会话 sess-A / 假模型「备用一」），
    //   把几十行假动作写进了 `logs\自动复活日志.jsonl` ⇒ 审计账污染。
    //   上一版只挡 watch:false，但旧自测**没传 watch**，所以没挡住 ⇒ 改成**显式开关**。
    if (deps.dryRun || deps.persistLog !== true) return
    try {
      mkdirSync(dirname(LOG_FILE), { recursive: true })
      appendFileSync(LOG_FILE, JSON.stringify(obj) + '\n', 'utf8')
    } catch { /* 落盘失败不挡主流程 */ }
  }

  function pruneLog() {
    try {
      if (!existsSync(LOG_FILE)) return
      const keep = Date.now() - LOG_KEEP_DAYS * 86400 * 1000
      const lines = readFileSync(LOG_FILE, 'utf8').split('\n')
      const kept = lines.filter((ln) => {
        const s = ln.trim()
        if (!s) return false
        try {
          const o = JSON.parse(s)
          const t = Date.parse(String(o.at || '').replace(' ', 'T'))
          return !Number.isFinite(t) || t >= keep
        } catch { return false }
      })
      if (kept.length !== lines.length - 1) writeFileSync(LOG_FILE, kept.join('\n') + '\n', 'utf8')
    } catch { /* 清日志失败不挡主流程 */ }
  }

  // ── 记账 ───────────────────────────────────────────────
  function entry(sessionId) {
    if (!book.has(sessionId)) {
      book.set(sessionId, {
        retries: 0, fallbackIndex: 0, attempts: 0,
        lastAt: fmtLocal(Date.now()), lastActionAt: 0,
        used: new Set(), lastEndKind: '', lastEndAt: 0, lastEndInner: '', lastHumanAt: 0,
        alerted: false, alertAt: '', alertResult: '',
        log: [], title: '',
      })
    }
    return book.get(sessionId)
  }

  function note(sessionId, kind, detail) {
    const b = entry(sessionId)
    b.lastAt = fmtLocal(Date.now())
    b.log.push({ at: b.lastAt, kind, detail: String(detail || '').slice(0, 400) })
    if (b.log.length > 20) b.log = b.log.slice(-20)
  }

  function prune() {
    const now = Date.now()
    for (const [k, v] of book) {
      const t = parseLocalStamp(v.lastAt)
      if (t && now - t > LIMIT_STATE_TTL_MS) book.delete(k)
    }
  }

  /** 这个会话现在用的是哪个模型（`provider/model`） */
  function currentModelId(agent) {
    try {
      const proj = ctx.sessionProjections
        ? ctx.sessionProjections.stateOf(agent.session, 'modelSelection')
        : null
      const v = proj && (proj.val || proj.current || proj)
      const p = String((v && v.provider) || '')
      const m = String((v && v.model) || '')
      if (m) return p ? p + '/' + m : m
    } catch { /* 读不到就算了 */ }
    try {
      const holder = agent && agent.modelSelection
      const cur = holder && holder.current
      if (cur && cur.model) return (cur.provider ? cur.provider + '/' : '') + cur.model
    } catch { /* 忽略 */ }
    return ''
  }

  // ── 事件轨：处理一次会话报错 ───────────────────────────
  async function onError(agent, error) {
    const text = errText(error)
    if (!looksLikeRateLimit(text)) return
    const sessionId = String((agent && agent.id) || '')
    if (!sessionId) return

    // ✅ 2026-11-24 用户新口径：默认允许人工会话参与自动换模型（覆盖boss 10-25 铁律）。
    //   只有用户显式说明「这次不需要」时才传 allowManual=false。
    {
      const gate = judgeAutoSwitch(sessionId, Object.assign({}, taskSessionContext(sessionId), { allowManual: true }))
      if (!gate.allow) {
        const bb = entry(sessionId)
        try {
          if (!bb.title && agent.session) bb.title = String(agent.session.title || '')
        } catch { /* 忽略 */ }
        note(sessionId, 'manual-session', gate.why)
        logAction({ at: stamp(), sid: sessionId, title: bb.title, act: 'skip-manual-session', why: gate.why })
        return
      }
    }

    // ⚠️ 2026-11-28 22:4x 加：**归档的窗口不碰**（跟巡检轨同一道闸，只加一处等于没加）。
    //   boss口径：「未归档的对话窗口，对于失败的会自动继续进行下一步」⇒ 归档的不算。
    if (isArchived(sessionId)) {
      const b0 = entry(sessionId)
      note(sessionId, 'archived', '这个窗口已归档，不再自动继续')
      logAction({ at: stamp(), sid: sessionId, title: b0.title, act: 'skip-archived', why: '这个窗口已归档，不再自动继续' })
      return
    }

    // ⚠️⚠️ 2026-11-18：**执行路由已经接过这条会话 ⇒ 老接力让路**（见上面 routedByExecRouter 的说明）。
    //   不 await、不排队、不改计数 —— 纯粹让开，让新路由当场换。
    if (routedByExecRouter(sessionId)) {
      const b0 = entry(sessionId)
      note(sessionId, 'router-owned', '这条会话已由执行路由当场处理，老接力不再重复换模型')
      logAction({ at: stamp(), sid: sessionId, title: b0.title, act: 'skip-router-owned' })
      return
    }

    prune()
    const b = entry(sessionId)
    try {
      if (!b.title && agent.session) b.title = String(agent.session.title || '')
    } catch { /* 忽略 */ }
    b.lastEndKind = 'error'
    b.lastEndAt = Date.now()
    note(sessionId, 'limit', text.slice(0, 200))

    // ① 还有重试机会 → 发「继续测试」
    if (b.retries < LIMIT_RETRY_MAX) {
      b.retries += 1
      await new Promise((r) => setTimeout(r, retryGapMs))
      const sent = await sendText(agent, LIMIT_RETRY_PROMPT, 'retry-' + b.retries, 'queue')
      note(sessionId, sent.ok ? 'sent' : 'send-failed',
        sent.ok
          ? '第 ' + b.retries + '/' + LIMIT_RETRY_MAX + ' 次重试已发出「' + LIMIT_RETRY_PROMPT + '」'
          : '第 ' + b.retries + '/' + LIMIT_RETRY_MAX + ' 次重试没发出去：' + sent.error)
      if (!sent.ok) logAction({ at: stamp(), sid: sessionId, act: 'send-failed', text: LIMIT_RETRY_PROMPT, error: sent.error })
      return
    }

    // ② 两次都失败 → 换一个「体检合格」的备用模型 + 发「继续进行下一步」
    const st = readHealth()
    watch.health = { fresh: st.fresh, at: st.at, total: st.total, bad: st.bad }
    const fbs = globalFallbacks()
    if (!fbs.length) {
      note(sessionId, 'no-fallback', '两次都失败，但全局配置里一个备用模型都没有')
      logAction({ at: stamp(), sid: sessionId, act: 'no-fallback' })
      return
    }
    // ⚠️ 2026-11-23：体检过期（fresh=false）时不当"全坏"处理，否则会直接跳过切换
    if (st.allBad && st.fresh === true) {
      note(sessionId, 'all-bad', '备用链体检全坏，不往死模型上撞（等体检恢复）')
      logAction({ at: stamp(), sid: sessionId, act: 'skip-all-bad', health: st.at })
      return
    }
    if (b.attempts >= WATCH_MAX_ATTEMPTS) {
      note(sessionId, 'exhausted', '本轮已换过 ' + b.attempts + ' 次，停手（不硬重试，免得把额度烧光）')
      await alertHuman(sessionId, b, '会话接力')
      return
    }
    // ⚠️ 2026-11-23：挑之前把实时不可用的备选也算进 badIds，避免白切
    const pick = pickRescueModel(fbs, { badIds: await mergedBadIds(st.badIds, fbs), currentId: currentModelId(agent), usedIds: b.used })
    if (!pick.ref) {
      note(sessionId, 'no-pick', pick.why)
      logAction({ at: stamp(), sid: sessionId, act: 'no-pick', why: pick.why })
      // ⚠️ 2026-10-24 20:2x：挑不出模型 = **备用用尽/体检全坏** ⇒ **叫人接管**
      //   （boss 19:2x 的口径：5 个备用都跑不完 ⇒ 暂停报错 ⇒ 由人来接管）。
      //   ⚠️ 这里必须单独接：上面那条 `attempts >= MAX` 只在「换成功过」时才走到；
      //   实测自测里 switch 一直失败 ⇒ 一直走 no-pick ⇒ 永远叫不到人。
      await alertHuman(sessionId, b, '会话接力')
      return
    }
    const fb = pick.ref
    // ⚠️ 2026-10-24 21:58：**挑出来要换的就先记上**（不管换成功没成功）。
    //   原来只在换成功后才记 ⇒ 换模型那步自己失败时「已试完」是空的 ⇒ 告警正文在骗人。
    b.used.add(String(fb.id || (fb.provider + '/' + fb.model)))
    b.attempts += 1
    b.lastActionAt = Date.now()
    b.fallbackIndex = Math.max(b.fallbackIndex, fbs.indexOf(fb) + 1)
    // ⚠️ 2026-11-29 16:2x（第 1 条）：账本变了 ⇒ 标记待落盘（重启后才知道已经试过谁）
    markBookDirty()
    const from = currentModelId(agent) || '(未知)'
    const sw = await switchModel(agent, fb)
    note(sessionId, sw.ok ? 'switch' : 'switch-failed',
      sw.ok
        ? '两次失败 → 换成备用模型「' + fb.label + '」'
        : '两次失败 → 换「' + fb.label + '」失败：' + sw.error)
    logAction({
      at: stamp(), sid: sessionId, act: sw.ok ? 'switch' : 'switch-failed',
      from, to: fb.label, health: st.fresh ? ('体检 ' + st.at) : '体检未更新', error: sw.ok ? '' : sw.error,
    })
    if (!sw.ok) return
    // ⚠️ 2026-11-15 13:3x：换成功 ⇒ 把「实际用的模型」回传给插件本体记账
    //   （boss拍板 B 项：界面显示的模型必须跟实际一致）
    try {
      if (onModelSwitched) await onModelSwitched({ sessionId, provider: fb.provider, model: fb.model, label: fb.label })
    } catch { /* 记账失败不影响救场本身 */ }
    await new Promise((r) => setTimeout(r, retryGapMs))
    const sent = await sendText(agent, LIMIT_FALLBACK_PROMPT, 'fallback-' + b.attempts, 'queue')
    note(sessionId, sent.ok ? 'sent' : 'send-failed',
      sent.ok
        ? '已发出「' + LIMIT_FALLBACK_PROMPT + '」（备用模型 ' + b.attempts + '/' + WATCH_MAX_ATTEMPTS + '）'
        : '「' + LIMIT_FALLBACK_PROMPT + '」没发出去：' + sent.error)
    logAction({
      at: stamp(), sid: sessionId, act: sent.ok ? 'send' : 'send-failed',
      text: LIMIT_FALLBACK_PROMPT, via: sent.via || '', error: sent.ok ? '' : sent.error,
    })
  }

  /** 只读：把每个会话的判据输入列出来（调试 / 试跑用，不做任何动作） */
  function inspectAll() {
    const out = []
    for (const a of agentList()) {
      const sid = String((a && a.id) || '')
      if (!sid) continue
      const it = inspect(a)
      if (it) out.push(it)
    }
    return out
  }

  // ── 巡检轨：定期扫所有会话，把「停住又没人管」的救回来 ──
  function agentList() {
    try {
      return (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
    } catch { return [] }
  }

  /** 拼一个会话的判据输入（读尾巴 + 记账） */
  function inspect(agent) {
    const sid = String((agent && agent.id) || '')
    if (!sid) return null
    const b = entry(sid)
    const tail = readSessionTail(sid)
    let kind = ''
    let inner = ''
    let code = ''
    let msg = ''
    let endAt = 0
    let openTurn = false
    let activityAt = 0
    let lastHumanAt = 0
    if (tail) {
      kind = tail.lastEndKind
      inner = tail.lastEndInner
      code = tail.lastEndCode || ''
      msg = tail.lastEndMsg || ''
      endAt = tail.lastEndAt
      activityAt = tail.mtime || 0
      lastHumanAt = tail.lastHumanAt || 0
      openTurn = tail.lastStartSeq > tail.lastEndSeq && tail.lastStartAt > 0
      // 实时事件比尾巴新（写盘有延迟）→ 用新的那个
      if (b.lastEndAt > endAt) {
        kind = b.lastEndKind
        inner = b.lastEndInner
        code = b.lastEndCode || ''
        msg = b.lastEndMsg || ''
        endAt = b.lastEndAt
      }
      if (b.lastHumanAt > lastHumanAt) lastHumanAt = b.lastHumanAt
    } else {
      kind = b.lastEndKind
      inner = b.lastEndInner
      code = b.lastEndCode || ''
      msg = b.lastEndMsg || ''
      endAt = b.lastEndAt
      activityAt = b.lastEndAt
      lastHumanAt = b.lastHumanAt || 0
    }
    try {
      if (!b.title && agent.session) b.title = String(agent.session.title || '')
    } catch { /* 忽略 */ }
    return {
      id: sid,
      title: b.title || '',
      status: String((agent && agent.status) || ''),
      kind, inner, endAt, openTurn, activityAt, lastHumanAt,
      // ⚠️ 2026-11-29 16:1x（第 2 条）：把错误码与原文一并交给判据层，
      //   否则下游没法分辨"账户额度用完"和"模型临时抖动"。
      code, msg,
      attempts: b.attempts,
      lastActionAt: b.lastActionAt,
    }
  }

  /**
   * 一轮巡检：判出该救的 → 换模型 + 发「继续进行下一步」。
   * boss 14:27 选 B：**只碰没人在用的**（正在跑的 / 刚被人动过的都不碰）。
   */
  async function sweep() {
    const now = Date.now()
    watch.lastSweepAt = fmtLocal(now)
    watch.lastError = ''
    prune()
    pruneLog()
    const items = []
    for (const a of agentList()) {
      const sid = String((a && a.id) || '')
      if (!sid) continue
      // 正在跑的（有人在用）→ 连尾巴都不用读，直接标出来让判据跳过
      if (String((a && a.status) || '') === 'running') {
        items.push({
          id: sid, title: '', status: 'running', kind: '', inner: '',
          endAt: 0, openTurn: false, activityAt: 0, lastHumanAt: 0, attempts: 0, lastActionAt: 0,
        })
        continue
      }
      const it = inspect(a)
      if (!it) continue
      // ⚠️ 2026-11-28 22:4x 加：**归档的窗口不碰**（boss口径：只管"未归档"的窗口）。
      //   归档＝boss收起来了，不是"没人管"。实测历史上 247 次动作打在归档窗口上（42 个窗口）。
      if (isArchived(it.id)) {
        logAction({ at: stamp(), sid: it.id, title: it.title, act: 'skip-archived', why: '这个窗口已归档，不再自动继续' })
        continue
      }
      // ⛔⛔ 2026-12-02 23:3x boss拍板 B（覆盖 11-24 旧口径）：
      //   人工会话**不再自动继续、不再插话**；只对哨兵任务 / 定时任务 / 子代理生效。
      //   实测起因：boss在研究会话聊天，模型上游断流，接力 30 分钟后往会话里插「继续」，
      //   boss看到"自己没说话却冒出继续"。要恢复只能显式传 allowManual:true。
      {
        const gate = judgeAutoSwitch(it.id, Object.assign({}, taskSessionContext(it.id), { allowManual: false }))
        if (!gate.allow) {
          logAction({ at: stamp(), sid: it.id, title: it.title, act: 'skip-manual-session', why: gate.why })
          continue
        }
      }
      // ⚠️⚠️ 2026-11-18：巡检轨也要让路（跟 onError 那条同一道闸，漏一处就等于没做）。
      //   不跳过的话：新路由当场换好了，30 分钟后巡检又把它当成「停了」再救一次。
      if (routedByExecRouter(it.id)) {
        logAction({ at: stamp(), sid: it.id, title: it.title, act: 'skip-router-owned' })
        continue
      }
      // 定时任务的会话（boss 15:24 说「B 也做」）：
      //   派发链已经换新会话重跑成功 / 任务正在跑 / 之后又跑过一次 → 不救（防重复干活）
      if (sid.indexOf('sentinel-task-') === 0) {
        const g = taskGuardFor(sid, it.endAt)
        if (!g.allow) continue
      }
      items.push(it)
    }
    const st = readHealth()
    watch.health = { fresh: st.fresh, at: st.at, total: st.total, bad: st.bad }
    watch.scanned = items.length
    // ⚠️ 2026-11-23：体检过期时 allBad 一律按 false 算（readHealth 里 allBad 已带 fresh 判据，这里再兜一层）
    const allBadNow = st.allBad === true && st.fresh === true

    // 先做复位：看到正常收尾 / 手动收尾，就把本轮计数清零
    for (const it of items) {
      const b = entry(it.id)
      const cls = classifyEnd(it.kind, it.inner)
      const newer = Number(it.endAt) > Number(b.lastEndAt || 0)
      if (newer) { b.lastEndKind = it.kind; b.lastEndAt = it.endAt }
      if (cls === 'ok' || cls === 'manual') {
        if (b.attempts || b.used.size) {
          logAction({ at: stamp(), sid: it.id, act: 'recovered', why: cls === 'ok' ? '后来跑成功了' : '被手动接管' })
        }
        b.attempts = 0
        b.used = new Set()
        b.fallbackIndex = 0
        b.retries = 0
        // boss亲自接管 = 这件事翻篇了；下一次再坏，重新按「第一次 10 分钟」算
        if (cls === 'manual') b.lastActionAt = 0
      }
    }

    const skippedByModel = []
    const cands = judgeRescue(items, now, {
      firstMin: 10, nextMin: 30,
      maxAttempts: WATCH_MAX_ATTEMPTS,
      cooldownMin: WATCH_COOLDOWN_MIN,
      humanQuietMin: HUMAN_QUIET_MIN,
      onlyIdle: true,
      // ⚠️ 2026-12-02 23:3x：判据层会把"不是模型侧错误、不救"的记到这里，下面统一落账
      skipped: skippedByModel,
    })
    // 记一笔"为什么没救"（boss要能看见判据在干什么，而不是静静地不动）
    for (const sk of skippedByModel) {
      logAction({ at: stamp(), sid: sk.id, title: sk.title, act: 'skip-not-model-error', why: sk.why, msg: sk.msg })
    }

    // ⚠️⚠️ 2026-11-29 16:1x 加（boss拍板做第 3 条）：
    //   把"因为账户故障被跳过"的会话单独记一条账，并**给boss一句能看懂的话**。
    //   旧版这些会话只是"没进候选"，日志里看不出来 ⇒ boss会以为"哨兵没管"。
    //   实测那个会话被空转救了 12 次，最后报 403 额度用尽——以后这种只报一次。
    {
      const skipped = []
      for (const it of items) {
        const af = judgeAccountFault(it.code, it.msg, it.kind)
        if (!af.account) continue
        const b0 = entry(it.id)
        // 同一会话同一个故障只报一次（不然每 2 分钟刷一条，日志会被淹）
        const key = it.id + '|' + af.kind
        if (b0.accountAlerted === key) { skipped.push({ id: it.id, dup: true }); continue }
        b0.accountAlerted = key
        skipped.push({ id: it.id, kind: af.kind })
        logAction({
          at: stamp(), sid: it.id, title: b0.title || '',
          act: 'skip-account-fault',
          why: af.why, code: it.code || '', msg: (it.msg || '').slice(0, 200), hint: af.hint || '',
        })
        note(it.id, 'account-fault', af.why + (af.hint ? ('｜' + af.hint) : ''))
      }
      if (skipped.length) {
        watch.accountFaults = skipped.filter((x) => !x.dup).map((x) => ({ id: x.id, kind: x.kind }))
        watch.lastAccountNote = skipped.filter((x) => !x.dup).length + ' 个会话因账户故障停手（该充值/注册或等额度重置），详情见自动复活日志'
      } else {
        watch.accountFaults = []
      }
    }

    watch.candidates = cands.map((c) => ({
      id: c.id, why: c.why, minutes: c.minutes, attempt: c.attempt,
      title: (items.find((x) => x.id === c.id) || {}).title || '',
    }))
    if (!cands.length) return { ok: true, scanned: watch.scanned, acted: 0 }

    const fbs = globalFallbacks()
    let acted = 0
    for (const c of cands) {
      const agent = agentList().find((a) => String((a && a.id) || '') === c.id)
      if (!agent) continue
      if (String(agent.status || '') === 'running') continue   // 判完又开跑了 → 不碰
      if (allBadNow) {   // ⚠️ 2026-11-23：过期体检不当"全坏"用
        logAction({ at: stamp(), sid: c.id, act: 'skip-all-bad', why: c.why })
        continue
      }
      const b = entry(c.id)
      // ⚠️ 2026-11-23：巡检轨同样用实时清单过滤不可用备选
      const pick = pickRescueModel(fbs, { badIds: await mergedBadIds(st.badIds, fbs), currentId: currentModelId(agent), usedIds: b.used })
      if (!pick.ref) {
        logAction({ at: stamp(), sid: c.id, act: 'no-pick', why: pick.why })
        // ⚠️ 2026-10-24 19:3x：挑不出模型 = 备用都用尽了 ⇒ **叫人接管**（boss定的口径）。
        //   不叫 = 最需要人介入的时候没人知道（这正是原来缺的那一环）。
        if (String(pick.why || '').indexOf('都试过了') >= 0) {
          await alertHuman(c.id, b, '巡检接力')
        }
        continue
      }
      const fb = pick.ref
      const from = currentModelId(agent) || '(未知)'
      // 只读试跑：判据全跑、真动作不做（用来验「会不会误碰人」）
      if (deps.dryRun) {
        logAction({
          at: stamp(), sid: c.id, title: b.title, act: 'dry-run', why: c.why,
          minutes: c.minutes, from, to: fb.label,
          mode: c.openTurn ? 'steer' : 'queue',
        })
        continue
      }
      b.used.add(String(fb.id || (fb.provider + '/' + fb.model)))
      b.attempts = c.attempt
      b.lastActionAt = Date.now()
      // ⚠️ 2026-11-29 16:2x（第 1 条）：巡检轨同样要落盘
      markBookDirty()
      const sw = await switchModel(agent, fb)
      logAction({
        at: stamp(), sid: c.id, title: b.title, act: sw.ok ? 'watch-switch' : 'watch-switch-failed',
        why: c.why, minutes: c.minutes, from, to: fb.label,
        health: st.fresh ? ('体检 ' + st.at) : '体检未更新', error: sw.ok ? '' : sw.error,
      })
      if (!sw.ok) continue
      // ⚠️ 2026-11-15 13:3x：换成功 ⇒ 回传实际模型给插件本体记账（同boss拍板 B 项）
      try {
        if (onModelSwitched) await onModelSwitched({ sessionId: c.id, provider: fb.provider, model: fb.model, label: fb.label })
      } catch { /* 记账失败不影响救场 */ }
      await new Promise((r) => setTimeout(r, 1200))
      const sent = await sendText(agent, LIMIT_FALLBACK_PROMPT, 'watch-' + c.attempt, c.openTurn ? 'steer' : 'queue')
      logAction({
        at: stamp(), sid: c.id, title: b.title, act: sent.ok ? 'watch-send' : 'watch-send-failed',
        text: LIMIT_FALLBACK_PROMPT, via: sent.via || '', mode: c.openTurn ? 'steer' : 'queue',
        error: sent.ok ? '' : sent.error,
      })
      if (sent.ok) acted += 1
    }
    return { ok: true, scanned: watch.scanned, acted }
  }

  function startWatch() {
    if (watch.timer) return
    watch.enabled = true
    // ⚡ B2（性能优化·2026-11-03）：首扫从「启动后 20 秒」推迟到「启动后 60 秒」。
    //   病根：kick 定在 20 秒 ⇒ DSH 刚起、一堆会话要热身时，这一轮 sweep 就去
    //        逐个 readSessionTail（同步读 512KB~4MB 尾巴 + 解压 + 逐行解析）⇒
    //        「刚启动那阵卡一下」的主要来源。
    //   改法：延到 60 秒，避开启动最忙的窗口；正事的判活由 onError 事件**实时**兜着
    //        （限流/失败当场就触发，不靠 sweep），sweep 只是 2 分钟一轮的补漏巡检
    //        ⇒ 晚 40 秒开跑不影响任何故障的及时发现。
    //   之后仍每 2 分钟一轮（watchMs）不变。
    watch.kick = setTimeout(() => { sweep().catch((e) => { watch.lastError = errText(e) }) }, 60000)
    watch.timer = setInterval(() => {
      // 2026-11-19：一轮慢扫描没结束时不再叠加下一轮，避免同一会话被重复救援。
      if (watch.sweeping) return
      watch.sweeping = true
      sweep().catch((e) => { watch.lastError = errText(e) })
        .finally(() => { watch.sweeping = false })
    }, watchMs)
    try { if (watch.timer && typeof watch.timer.unref === 'function') watch.timer.unref() } catch { /* 忽略 */ }
    try { if (watch.kick && typeof watch.kick.unref === 'function') watch.kick.unref() } catch { /* 忽略 */ }
  }

  function stopWatch() {
    if (watch.timer) { clearInterval(watch.timer); watch.timer = null }
    if (watch.kick) { clearTimeout(watch.kick); watch.kick = null }
    watch.enabled = false
    // ⚠️ 2026-11-29 16:2x（第 1 条）：停机前把账本强制落盘，别丢最后的记账
    try { bookDirty = true; saveBookNow() } catch { /* 落盘失败不影响停机 */ }
    if (bookSaveTimer) { clearTimeout(bookSaveTimer); bookSaveTimer = null }
  }

  // ── 面板：当前哪些会话在接力里 ─────────────────────────
  function report() {
    prune()
    const items = []
    for (const [sid, b] of book) {
      items.push({
        sessionId: sid,
        title: b.title || '',
        retries: b.retries,
        fallbackIndex: b.fallbackIndex,
        attempts: b.attempts,
        lastAt: b.lastAt,
        lastActionAt: b.lastActionAt ? stamp(b.lastActionAt) : '',
        // ⚠️ 2026-10-24 19:3x：面板上要看得见「哪些在等人工接管」。
        alerted: b.alerted === true,
        alertAt: b.alertAt || '',
        alertResult: b.alertResult || '',
        needsHuman: b.alerted === true,
        log: (b.log || []).slice(-6),
      })
    }
    items.sort((x, y) => (x.lastAt < y.lastAt ? 1 : -1))
    return {
      retryMax: LIMIT_RETRY_MAX,
      gapMs: retryGapMs,
      fallbackCount: globalFallbacks().length,
      // 面板顶上一眼看到的：等人工接管的会话
      needHuman: items.filter((x) => x.needsHuman),
      items,
      watch: {
        enabled: watch.enabled,
        lastSweepAt: watch.lastSweepAt,
        lastError: watch.lastError,
        scanned: watch.scanned,
        candidates: watch.candidates,
        recent: (watch.recent || []).slice(-12),
        health: watch.health,
        // ⚠️ 2026-11-29 17:1x 补（第 1、3 条的可观测性）：
        //   账本到底载入了几个会话、有几个会话因账户故障停手，
        //   都要能在面板/接口上看到，否则"改了但看不见"等于没改。
        bookLoaded: Number(watch.bookLoaded) || 0,
        accountFaults: Array.isArray(watch.accountFaults) ? watch.accountFaults : [],
        lastAccountNote: String(watch.lastAccountNote || ''),
        rules: {
          firstMin: 10, nextMin: 30, maxAttempts: WATCH_MAX_ATTEMPTS,
          cooldownMin: WATCH_COOLDOWN_MIN, humanQuietMin: HUMAN_QUIET_MIN,
          onlyIdle: true, skipTaskSessions: false, taskGuard: true,
        },
      },
    }
  }

  /** 当前所有会话（含状态），给面板显示「在监控谁」 */
  function listRunning() {
    const out = []
    try {
      for (const a of agentList()) {
        try {
          out.push({
            id: String(a.id || ''),
            status: String(a.status || ''),
            title: String((a.session && a.session.title) || ''),
          })
        } catch { /* 忽略单个 */ }
      }
    } catch { /* 拿不到列表就空着 */ }
    return out
  }

  /** 能力实况：现在这个环境下，到底能不能发消息、能不能换模型 */
  function capability() {
    const out = { sendVia: '', switchVia: '', canSend: false, canSwitch: false, missing: [] }
    let sc = null
    try { sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null } catch { sc = null }
    if (sc) {
      if (typeof sc.prompt === 'function') { out.canSend = true; out.sendVia = 'sessionController.prompt' }
      else out.missing.push('sessionController.prompt')
      if (typeof sc.selectModel === 'function') { out.canSwitch = true; out.switchVia = 'sessionController.selectModel' }
      else out.missing.push('sessionController.selectModel')
    } else {
      out.missing.push('sessionController（整个服务拿不到）')
    }
    if (!out.canSend) {
      try {
        const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null
        if (llm && typeof llm.createUserMessage === 'function') {
          out.canSend = true
          out.sendVia = 'llm.createUserMessage + agent.followup'
        }
      } catch { /* 忽略 */ }
    }
    out.agentsHas = {
      list: !!(ctx.agents && typeof ctx.agents.list === 'function'),
      get: !!(ctx.agents && typeof ctx.agents.get === 'function'),
      selectForNextRequest: !!(ctx.agents && typeof ctx.agents.selectForNextRequest === 'function'),
      selectionFor: !!(ctx.agents && typeof ctx.agents.selectionFor === 'function'),
    }
    out.canWatch = out.agentsHas.list
    out.verdict = out.canSend && out.canSwitch
      ? '✅ 能发消息、能换模型——功能可用'
      : (out.canSend
        ? '⚠️ 能发消息，但**换不了模型**（备用模型那段不会生效）'
        : '❌ **发不了消息**——自动复活不会工作')
    return out
  }

  /** 真发一条测试消息（验「能不能真发进会话」） */
  async function selfTestSend(sessionId, text) {
    const sid = String(sessionId || '')
    if (sid.indexOf('sentinel-task-') !== 0) {
      return { ok: false, refused: true, error: '只允许发到哨兵任务建的会话' }
    }
    const agent = { id: sid, session: {} }
    const r = await sendText(agent, String(text || '哨兵自检'), 'self-test', 'queue')
    return {
      sessionId: sid,
      sent: r.ok,
      via: r.via || '',
      error: r.error || '',
      verdict: r.ok ? '✅ 真发出去了（消息已进该会话）' : '❌ 发不出去：' + r.error,
    }
  }

  // ⚠️ 2026-11-29 16:2x（第 1 条）：**先把账本从磁盘读回来**，再开巡检。
  //   顺序很重要：先载入再开扫，第一轮巡检就知道"这个会话已经试过哪几个模型"。
  try {
    const r0 = loadBook()
    watch.bookLoaded = r0.loaded || 0
    if (r0.error) watch.lastError = '账本读取失败：' + r0.error
  } catch { /* 读不到就当空账本，不影响救场 */ }

  // ⚠️ 2026-10-24 14:45：巡检轨**自己起来**（不依赖 index.js 再调一次）。
  //   为什么这样：boss这条要求（定期扫所有会话）是独立的，起不起不该由外面记不记得挂。
  //   自测传 `watch: false` 就不会起定时器。
  if (deps.watch !== false) startWatch()

  return {
    onError, report, listRunning, capability, selfTestSend,
    sweep, startWatch, stopWatch, inspectAll,
    // ⚠️ 2026-11-18：给执行路由让路用的（index.js 装完执行路由后回填一次）
    setRouterOwned,
    // ⚠️ 2026-11-29 16:2x（第 1 条）：账本读写给自测用 + 停机前强制落盘
    saveBookNow, loadBook, bookSnapshot,
    LIMIT_RETRY_MAX, LIMIT_RETRY_PROMPT, LIMIT_FALLBACK_PROMPT,
  }
}
