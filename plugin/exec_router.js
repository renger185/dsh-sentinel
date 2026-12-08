/**
 * 哨兵 · 执行路由（P1 只读观测 + P2 报错当场换模型）
 *
 * boss 2026-11-18 08:57 提的需求（原文）：
 *   「我想要做一个会话执行路由的插件……针对子会话陷入循环思考可以叫停，
 *    针对当下的任务排序超时可以重新规划并发数量，针对并发数量超时可以优化其后的步骤，
 *    在任务因为一些模型导致的意外情况下，可以实现自动路由其他模型，来保证任务继续进行下去。
 *    目的是在不降低任务流程的情况下在执行步骤中实现更短的时间。」
 * boss 2026-11-18 09:15 补的口径（原文）：
 *   「模型路由切换按照哨兵系统里面的五个备选来，都失败则提醒人工接管，
 *    自动发起的会话也接管该流程」
 * ✅ 2026-11-24 用户新口径（覆盖boss 10-25 铁律）：
 *   「人工会话现在也由哨兵系统处理。后续如果我们人工开启会话，
 *   不需要你来处理的话，我会单独说明。」
 *   ⇒ **所有会话默认都参与自动模型路由**（哨兵任务、定时任务、子代理、人工会话）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这一版只做两件事（P1、P2），拆分并发那些（P3/P4）等验收后再动：
 *   P1 · 只读观测：看得见「谁在跑、换了几个、为什么换」，不动任何会话
 *   P2 · 报错当场换模型：报错那一瞬间就换，不再等 10 / 30 分钟
 * ═════════════════════════════════════════════════════════════════
 *
 * 【⛔ 关键技术事实（读 DSH 源码查实的，不是猜的）】
 *
 *   `agent/request-error` 是瀑布事件，返回 `{kind:'retry'}` 就能让本步重试一次。
 *   但**重试用的是原来的模型**，不是新换的那个 —— 依据（dsh-agent-loop 源码）：
 *     · 每一步开步时（preStep）就把 `selection = this.model.current()` 定死，
 *       并连同 assembly/toolSet 一起交给 `step(decision)`；
 *     · `step()` 里那个 while 重试循环，每次都调
 *       `prepareRequest(turn, step, decision.selection, signal)` ——
 *       **用的始终是 decision.selection**，中途再 `model.select()` 改不动它。
 *   ⇒ 所以「在报错回调里换模型 + 让它原地重试」是**假的当场换**：
 *     换了模型，本步还在用旧的跑，白费一次请求。
 *
 *   ✅ 真正能让新模型立刻生效的只有一条路：
 *     **把模型选择写成持久选择 → 结束本轮 → 立刻补一条消息开下一轮**。
 *     依据：同一份源码里，一轮收尾后有这么一句
 *       `if (!this.inbox.hasPending) return false;` —— 只要收件箱里还有待处理消息，
 *     就**马上开新的一轮**，而新一轮开步时会重新读 `model.current()` ⇒ 拿到的就是新模型。
 *   ⇒ 落地写法：报错时【选模型 → 写持久选择 → 往收件箱补「继续进行下一步」】
 *     三步一气做完，中间**不等待**。boss看到的差别就是：
 *     老办法等 10～30 分钟，这里几秒。
 *
 * 【人工会话现在也参与自动路由】
 *   boss 2026-10-25 11:0x 旧铁律（已覆盖）：「我们人工开的会话，一律不因为这些提示错误就自动切换模型。」
 *   用户 2026-11-24 新口径：人工会话现在也由哨兵系统处理，默认允许自动换模型。
 *   只有用户单独说明「这次不需要」时，才通过 opts.allowManual=false 排除。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  judgeRouteAttempt, pickRouteModel, judgeNeedHuman, classifySessionKind,
} from './exec_router_judge.js'

const SELF_DIR = dirname(fileURLToPath(import.meta.url))

/**
 * 本步最多换几次模型。
 *
 * ⚠️⚠️ 2026-11-27 08:5x 校正（boss当场指出我写错）：**模型链是 1 主 + 5 备 = 共 6 个**，
 *   不是"5 个模型"。以前注释里写"全局 5 个备用模型"容易让人以为链上只有 5 个，
 *   看日志数个数就会数错 ⇒ 这里把口径写死：
 *     主模型 1 个（globalPrimaryModel）＋ 备选 5 个（globalFallbacks 的 5 个槽位）＝ 6 个。
 *
 * ⚠️⚠️ 2026-11-18 第一版写的是 3，自测当场抓出**它跟boss的口径打架**：
 *   boss 09:15 原话「按照哨兵系统里面的五个备选来，**都失败则提醒人工接管**」。
 *   如果本步 3 次就停手，那第 4、5 个备选**根本轮不到试** ⇒
 *   「5 个都失败」这个条件永远不会成立 ⇒ **叫人接管永远不会触发**（假绿）。
 *   ⇒ 改成 **5**：正好把 5 个备选挨个试一遍（主模型已在用，不算"换"），全失败才叫人。
 *   （自测第 ④ 组专门守这一条：连撞到上限必须真的报出人工接管。）
 */
const MAX_ATTEMPTS_PER_STEP = 5
/** 换模型后补的那句话（跟现有接力同一个说法，模型认得） */
const CONTINUE_PROMPT = '继续进行下一步'
/**
 * 体检表多久算过期（跟 AI 自动化同口径）。
 *
 * ⚠️⚠️ 2026-11-26 23:5x 从 26 小时收到 90 分钟（跟 ai_auto.js 同步）：
 *   26 小时的窗口意味着「早上体检一次，用到半夜还当它新鲜」。
 *   实测今天 00:41 的体检结果被用到 16:50（16 小时），期间模型早废了
 *   ⇒ 挑备选时以为它们都好，实际全是 429/502，换过去也是白换。
 *   体检一次约 2-3 分钟，90 分钟足够；超了就当过期，不拿旧数据当依据。
 */
const HEALTH_STALE_MS = 90 * 60 * 1000
/** 会话记账多久清一次 */
const STATE_TTL_MS = 60 * 60 * 1000

function stamp(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * 安装执行路由。
 *
 * @param {Object} deps
 *   · ctx                DSH 上下文
 *   · globalFallbacks    () => 全局备选模型清单（哨兵配置里那份，**5 个槽位**）
 *                          ⚠️ 2026-11-27 校正：链上一共 **6 个** = 主模型 1 个 + 备选 5 个
 *   · isModelSideError   rescue_watch 的判据（**不另写一份**）
 *   · taskSessionContext (sid) => { runs, runningSessionId, lastSessionId }
 *   · onModelSwitched    (info) => Promise  换成功回写任务表
 *   · alertHuman         (payload) => Promise  报人工接管
 *   · fmtLocal           时间格式化
 *   · persistLog         只有真插件才写生产日志
 *   · dryRun             只读试跑（判据全跑、动作不做）
 *   · healthFile         模型体检表路径（可选，默认同目录上一级）
 */
export function installExecRouter(deps) {
  const ctx = deps.ctx
  const globalFallbacks = typeof deps.globalFallbacks === 'function' ? deps.globalFallbacks : () => []
  const isModelSideError = deps.isModelSideError
  // ⚠️ 2026-11-27 08:5x：时钟可注入（不传就用系统时间）。
  //   只为一件事：卡住阈值是 3 分钟 / 15 分钟，自测不可能真等那么久
  //   ⇒ 测试里把时钟拨快，判据本身一行不用改（测的是逻辑，不是等待）。
  const nowMs = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const taskSessionContext = typeof deps.taskSessionContext === 'function'
    ? deps.taskSessionContext
    : () => ({ runs: [], runningSessionId: '', lastSessionId: '' })
  const onModelSwitched = typeof deps.onModelSwitched === 'function' ? deps.onModelSwitched : null
  const fmtLocal = typeof deps.fmtLocal === 'function' ? deps.fmtLocal : (ms) => stamp(ms)

  const LOG_FILE = join(SELF_DIR, '..', 'logs', '执行路由日志.jsonl')
  const STATE_FILE = join(SELF_DIR, '..', '执行路由状态.json')
  const HEALTH_FILE = deps.healthFile || join(SELF_DIR, '..', '模型健康状态.json')

  /** sessionId → { attempts, used:Set, lastAt, lastActionAt, title, kind, log:[], bornAt, produced } */
  const book = new Map()
  /**
   * 会话出生时间（第一次见到该 sid 的时间）。
   * ⚠️ 2026-11-23 修复（11:00 盘中任务假触发根因）：
   *   哨兵任务会话刚派发、turn 0 还没跑出任何 step 时，若撞上模型侧报错，
   *   执行路由当场切模型 + 补 continue，会导致本轮 1 秒结束、后续没有新 turn，
   *   整个任务「假触发、没产出」。
   *   ⇒ 加一条闸门：会话出生未满 60 秒、且还没跑过任何完整 turn 时，
   *     先不切模型，只记日志，让默认错误处理走完（本轮以错误收尾，
   *     哨兵的自动复活/接力机制会在下一轮用新模型重派）。
   *
   * ⚠️⚠️ 2026-11-26 23:5x 修（boss：「所有会话失败时自动路由，今天一直没实现」）：
   *   【病根】旧判据只看「出生多久」，**不看这个会话到底开跑没有**。
   *     实测今天 20:40/20:50/21:02 那 3 个会话：**已经产出 8/4/34 条正文 + 同样多的工具调用**
   *     （说明早就在正常干活了），可它们是长任务，跑了 142~440 秒才撞上报错 ⇒
   *     报错时 Book 里没有「hasProduced」这个概念，只能按 bornAt 判断；
   *     而这些会话的 bornAt 是**插件第一次见到它**的时刻（进程刚起时可能才几秒）
   *     ⇒ 被判「刚派发」⇒ 不切模型 ⇒ 一个长任务白死。
   *   【改法】给 book 加一个 `produced` 标记：会话只要产出过一次正文或工具调用，
   *     就不再算「刚派发」，暖机闸门一律放行。判据是**事实（有没有产出）**，
   *     不是**时间猜测**（出生了多久）。
   */
  const SESSION_WARMUP_MS = 60 * 1000
  const stat = {
    startedAt: stamp(),
    errorsSeen: 0,
    switchTried: 0,
    switchOk: 0,
    switchFailed: 0,
    skippedManual: 0,
    skippedNotModel: 0,
    needHuman: 0,
    skippedWarmup: 0,
    recent: [],
  }

  function entry(sid) {
    if (!book.has(sid)) {
      book.set(sid, {
        attempts: 0, used: new Set(), lastAt: Date.now(), lastActionAt: 0,
        title: '', kind: '', log: [],
        // ⚠️⚠️ 2026-11-26 23:5x：bornAt **默认给 0（未知），不给 Date.now()**。
        //   旧版给 Date.now() 是致命错误：book 是在**第一次报错时**才建条目的
        //   ⇒ bornAt 恰好等于「第一次报错时刻」⇒ 每次首次报错都落在 60 秒暖机内
        //   ⇒ **任何会话的第一次报错，永远不换模型**。
        //   这就是boss说的「自动路由今天一直没实现」的真凶（实测 15 个失败会话里 9 个一次没换）。
        //   现在：真实出生时间由 bindBorn() 从会话本身取；取不到就留 0 = 未知 = 不按暖机拦。
        bornAt: 0, produced: false,
        // ⚠️ 2026-11-27 08:5x：卡住兜底用——
        //   lastEventAt    ：这个会话**最近一次发任何事件**的时刻（判断引擎是否还活着）
        //   lastProgressAt ：最近一次**真的产出**（正文/工具调用）的时刻（判断是不是在出活）
        //   lastStallAt    ：上次"因卡住换模型"的时刻（冷却用）
        lastEventAt: 0, lastProgressAt: 0, lastStallAt: 0,
      })
    }
    return book.get(sid)
  }

  /**
   * 把「会话真实出生时间」写进 book。
   *
   * 来源（按可靠度）：
   *   ① agent.session.header.createdAt / createdAt（数字或 ISO 字符串）
   *   ② agent.bornAt / agent.createdAt（有些宿主会挂在 agent 上）
   *   ③ 都取不到 ⇒ 留 0（未知）
   *
   * ⚠️ 取不到时**绝不退回 Date.now()**：那等于「刚出生」，会把该换的全挡掉。
   *   未知就按「不是暖机」处理 —— 宁可多换一次，也不能让任务白死。
   */
  function bindBorn(b, agent) {
    if (!b || b.bornAt) return b.bornAt
    const pick = (v) => {
      if (v === null || v === undefined) return 0
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        // 秒级时间戳兜底（有些宿主给秒）
        return v < 1e12 ? Math.round(v * 1000) : Math.round(v)
      }
      const t = Date.parse(String(v))
      return Number.isFinite(t) ? t : 0
    }
    let at = 0
    try {
      const h = (agent && agent.session && agent.session.header) || {}
      at = pick(h.createdAt) || pick(h.created_at) || pick(h.bornAt)
    } catch { at = 0 }
    if (!at) {
      try { at = pick(agent && (agent.bornAt || agent.createdAt)) } catch { at = 0 }
    }
    // ⚠️ 合理性闸门：如果取到的时间在**未来**，或者比现在早得离谱（>7 天），当成读错、按未知处理
    if (at > Date.now() + 60 * 1000) at = 0
    if (at && Date.now() - at > 7 * 24 * 3600 * 1000) at = 0
    b.bornAt = at
    return at
  }

  /**
   * ⚠️ 2026-11-23 新增闸门：会话刚出生（派发后 60 秒内）还没跑过任何完整 turn 时，
   * 不切模型。根因见 SESSION_WARMUP_MS 注释。
   *
   * ⚠️⚠️ 2026-11-26 23:5x 修（boss：「所有会话失败时自动路由，今天一直没实现」——**真凶在这**）：
   *   【病根】旧版 `bornAt` 取的是 `Date.now()`，而 book 条目是**第一次报错时**才创建的
   *     ⇒ bornAt === 第一次报错时刻 ⇒ 时间差恒为 0 < 60 秒 ⇒ **首次报错永远被判暖机、永不换模型**。
   *     一个会话的失败往往就发生在第一次报错，且换模型后的第二轮才可能被救
   *     ⇒ 等于**整个自动路由从来没真正生效过**。
   *   【改法三层】
   *     ① bornAt 从会话本身取真实创建时间（bindBorn）；取不到留 0 = 未知
   *     ② **未知一律不放行暖机**（宁可多换一次，也不让任务白死）
   *     ③ 只要已经产出过正文/工具调用，也一律不算暖机（会话早就在干活了）
   */
  function inWarmup(b) {
    if (!b) return false
    if (b.produced === true) return false          // 已经在干活了 ⇒ 不算暖机
    if (!b.bornAt) return false                    // 出生时间未知 ⇒ 不按暖机拦（保守放行换模型）
    return (Date.now() - b.bornAt) < SESSION_WARMUP_MS
  }

  function prune() {
    const now = Date.now()
    for (const [k, v] of book) {
      if (now - Number(v.lastAt || 0) > STATE_TTL_MS) book.delete(k)
    }
  }

  function note(b, kind, detail) {
    b.log.push({ at: stamp(), kind, detail: String(detail || '').slice(0, 300) })
    if (b.log.length > 20) b.log = b.log.slice(-20)
  }

  function logAction(obj) {
    stat.recent.push(obj)
    if (stat.recent.length > 40) stat.recent = stat.recent.slice(-40)
    // ⚠️ 只有真插件才写生产日志（自测不传这个开关 ⇒ 不污染审计账）
    if (deps.persistLog !== true) return
    try {
      mkdirSync(dirname(LOG_FILE), { recursive: true })
      appendFileSync(LOG_FILE, JSON.stringify(obj) + '\n', 'utf8')
    } catch { /* 落盘失败不挡主流程 */ }
  }

  /**
   * 系统实时可用模型清单（渠道 + 模型）。
   *
   * ⚠️ 2026-11-23 修复：`sessionController.selectModel` 会先查这个清单，
   *   不在清单里的备选一律拒绝（"Select an available model..."），
   *   之前 20 次执行路由 + 53 次接力切换失败全栽在这上面。
   *   ⇒ 挑模型前先用这份活清单过滤，挑不到就不白切。
   *   读不到时返回 null ⇒ 调用方退回"不过滤"（宁可试切碰运气，也不卡死）。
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

  /** 体检表：谁坏、数据新不新（跟巡检轨同源，不另写判据） */
  function readHealth() {
    try {
      const j = JSON.parse(readFileSync(HEALTH_FILE, 'utf8'))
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

  function errText(error) {
    if (error === null || error === undefined) return ''
    if (typeof error === 'string') return error
    const parts = []
    let cur = error
    let depth = 0
    while (cur && depth < 5) {
      try {
        if (typeof cur === 'string') { parts.push(cur); break }
        if (cur.message) parts.push(String(cur.message))
        else parts.push(String(cur))
      } catch { break }
      cur = cur.cause || cur.error || null
      depth += 1
    }
    return parts.join(' | ')
  }

  /** 这个会话现在用的就是哪个模型（`provider/model`） */
  function currentModelId(agent) {
    try {
      const holder = agent && agent.modelSelection
      const cur = holder && holder.current
      if (cur && cur.model) return (cur.provider ? cur.provider + '/' : '') + cur.model
    } catch { /* 忽略 */ }
    try {
      const proj = ctx.sessionProjections
        ? ctx.sessionProjections.stateOf(agent.session, 'modelSelection')
        : null
      const v = proj && (proj.val || proj.current || proj)
      const p = String((v && v.provider) || '')
      const m = String((v && v.model) || '')
      if (m) return p ? p + '/' + m : m
    } catch { /* 忽略 */ }
    return ''
  }

  /**
   * 写持久模型选择（**下一轮开步时读到的就是它**）。
   * 优先走 DSH 官方 sessionController.selectModel；退路是 agent.model.select。
   *
   * ⚠️⚠️ 2026-11-23 修复（子代理会话切不了模型的根因）：
   *   sessionController.selectModel 内部 resolveAgent 会拒绝子代理拥有的会话
   *   （"is owned by subagent routing"，之前 20 次切换失败全是这个）。
   *   但 payload.agent 就是那条会话自己的 Agent 对象，
   *   直接调它的 model.select() 走的是 AgentModel.select → session.append('model/selection')，
   *   不经过 sessionController 的归属校验，子代理会话一样能写进持久选择。
   *   ⇒ 调整顺序：先走 agent.model.select（对子代理会话也成立），
   *     失败再退 sessionController.selectModel（主会话的正规入口，会顺带存默认模型）。
   */
  async function selectModel(agent, ref) {
    const sid = String((agent && agent.id) || '')
    if (!ref || !ref.model) return { ok: false, error: '备用模型是空的' }
    let firstErr = ''
    // ① 优先：agent 自己的持久写入口（子代理会话也能走，2026-11-23 修复）
    try {
      const m = agent && agent.model
      if (m && typeof m.select === 'function') {
        m.select({ provider: String(ref.provider || ''), model: String(ref.model) })
        return { ok: true, via: 'agent.model.select' }
      }
    } catch (e) {
      firstErr = errText(e)
    }
    // ② 退路：官方 sessionController.selectModel（主会话正规入口）
    try {
      const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
      if (sc && typeof sc.selectModel === 'function') {
        await sc.selectModel({
          sessionId: sid,
          provider: ref.provider || undefined,
          model: ref.model,
        })
        return { ok: true, via: 'sessionController.selectModel' }
      }
    } catch (e) {
      firstErr = firstErr || errText(e)
    }
    // ③ 兜底：直接改 modelSelection 持有器（老兜底，保留）
    try {
      const holder = agent && agent.modelSelection
      if (holder && (typeof holder === 'object' || typeof holder === 'function')) {
        holder.current = { provider: ref.provider || undefined, model: ref.model }
        return { ok: true, via: 'agent.modelSelection' }
      }
    } catch { /* 忽略 */ }
    return { ok: false, error: '换不了模型：三个入口都不可用' + (firstErr ? '（' + firstErr + '）' : '') }
  }

  /**
   * 往会话收件箱补一条消息 —— 这一条**同时起两个作用**：
   *   ① 让本轮结束后立刻开新一轮（源码里 `if (!this.inbox.hasPending) return false`）
   *   ② 告诉模型接着干，别重头来
   *
   * ⚠️⚠️ 2026-11-27 12:0x 修复（boss：「人工会话失败时自动路由到下一个模型，现在不起作用」）：
   *   【病根】旧版**只走 `agent.followup`**这一个私有写法补继续消息。
   *     实测 2026-11-27 10:34:50 执行路由切了模型 + agent.followup 补"继续进行下一步"，
   *     结果**切了但没生效**：模型没换、会话一直停在失败态，直到 11:05 自动救援才救回来。
   *     而 11:05:10 自动救援走的是**同一个模型切换**、却用 `sessionController.prompt`
   *     补消息 ⇒ **真生效了**。
   *   ⇒ 两条路切模型的动作完全一样，**唯一区别就是补消息的入口**：
   *     `agent.followup` 记账成功、消息没真正投进收件箱（假绿）；
   *     `sessionController.prompt` 是 DSH 对外的正规入口，消息真进去了。
   *   【改法】补消息**先走 `sessionController.prompt`**（正规入口，带 requestId + mode），
   *     失败/不可用再**退回 `agent.followup`**（保留原兜底，不丢任何一条能发的路）。
   *     与自动救援 `_429接力.js` 的 `sendText` 完全同口径。
   */
  async function enqueueContinue(agent, text, tag) {
    const sid = String((agent && agent.id) || '')
    // ① 正规入口：sessionController.prompt（DSH 对外接口，消息真能进收件箱）
    try {
      const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
      if (sc && typeof sc.prompt === 'function') {
        const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
          ? AbortSignal.timeout(15000)
          : (typeof AbortController !== 'undefined' ? new AbortController().signal : undefined)
        const r = await sc.prompt({
          sessionId: sid,
          requestId: 'exec-router-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          content: [{ type: 'text', text: String(text) }],
          mode: 'queue',
        }, signal)
        return { ok: true, via: 'sessionController.prompt', accepted: !!(r && r.accepted) }
      }
    } catch (e) {
      // 正规入口不可用/失败 → 退回 followup，不因为这一步把切换搞丢
    }
    // ② 兜底：agent.followup（哨兵派发任务长期在用的写法，保留）
    try {
      if (agent && typeof agent.followup === 'function') {
        agent.followup({
          id: 'exec-router-' + sid + '-' + Date.now(),
          role: 'user',
          content: [{ type: 'text', text: String(text) }],
          source: { kind: 'user', sentinel: String(tag || 'exec-router') },
        })
        return { ok: true, via: 'agent.followup' }
      }
    } catch (e) {
      return { ok: false, error: errText(e) }
    }
    return { ok: false, error: '这个会话既没有 sessionController.prompt、也没有 followup 入口，补不了消息' }
  }

  /**
   * 一次报错的处理。**全程不 await 慢操作**：选模型 → 写选择 → 补消息，一气做完。
   *
   * @returns {Promise<{act:string, why:string, switched?:string}>}
   */
  async function onRequestError(agent, payload, skipIds) {
    const sid = String((agent && agent.id) || '')
    const failure = (payload && payload.failure) || {}
    stat.errorsSeen += 1

    const b = entry(sid)
    b.lastAt = Date.now()
    // ⚠️ 2026-11-26 23:5x：**先绑真实出生时间**，再判暖机。
    //   不绑就等于「报错那一刻出生」（旧版的致命 bug，见 inWarmup 注释）。
    bindBorn(b, agent)
    try { if (!b.title && agent.session) b.title = String(agent.session.title || '') } catch { /* 忽略 */ }

    // ⚠️ 2026-11-18：**子代理会话也要认出来**（boss：「自动发起的会话也接管该流程」）。
    //   子代理的会话头里写着 origin='subagent' / parentSession ⇒ 从这儿取。
    //   取不到就当没有（不影响其它两类判定）。
    let header = {}
    try { header = (agent && agent.session && agent.session.header) || {} } catch { header = {} }
    const base = taskSessionContext(sid) || {}
    const sessionInfo = Object.assign({}, base, {
      header,
      originSubagent: String(header.origin || '') === 'subagent' || !!header.parentSession,
      // ⛔ 2026-12-02 boss拍板 B：人工会话不再自动换模型、不再插话（只对任务/定时/子代理生效）
      allowManual: false,
    })

    const judge = judgeRouteAttempt({
      sessionId: sid,
      failure,
      attemptsThisStep: b.attempts,
      maxAttemptsPerStep: MAX_ATTEMPTS_PER_STEP,
      sessionInfo,
      isModelSideError,
    })
    b.kind = judge.kind || b.kind

    // ⚠️ 2026-11-23 新增闸门：会话刚派发（出生未满 60 秒）时不切模型，
    //   避免 turn 0 被切模型 + 补 continue 打断导致整轮假触发（11:00 盘中任务实测案例）。
    //   只记日志，让默认错误处理走完；哨兵的复活/接力会在后续轮次接手。
    if (inWarmup(b) && judge.act === 'switch') {
      note(b, 'warmup-skip', '会话刚派发（出生 ' + Math.round((Date.now() - b.bornAt) / 1000) + 's），本轮不切模型，交给默认错误处理')
      logAction({
        at: stamp(), sid, title: b.title, act: 'warmup-skip',
        why: '会话刚派发未满 ' + Math.round(SESSION_WARMUP_MS / 1000) + 's，跳过本次切换（防 turn 0 假触发）',
      })
      stat.skippedWarmup = (stat.skippedWarmup || 0) + 1
      return { act: 'skip', why: 'warmup: 会话刚派发，本轮不切模型' }
    }

    if (judge.act === 'skip') {
      if (judge.kind === 'manual') stat.skippedManual += 1
      else stat.skippedNotModel += 1
      note(b, 'skip', judge.why)
      return { act: 'skip', why: judge.why }
    }

    const fbsRaw = globalFallbacks()
    const fbs = fbsRaw.filter(Boolean) // 空槽位（null 占位）不参与挑选，位置语义由数组下标保留
    const health = readHealth()
    const skip = skipIds instanceof Set ? skipIds : new Set()
    // ⚠️ 2026-11-23 修复：挑之前先用系统实时可用清单过滤——
    //   不在清单里的备选 selectModel 一律拒绝，白切只会记一次失败。
    //   清单读不到（null）就不过滤，退回原行为。
    const catalog = await liveCatalog()
    const liveBadIds = new Set(health.badIds)
    if (catalog) {
      for (const f of fbs) {
        const key = String(f.provider || '') + '/' + String(f.model || '')
        if (key && !catalog.has(key)) liveBadIds.add(key)
      }
    }
    const pick = pickRouteModel(fbs, {
      currentId: currentModelId(agent),
      usedIds: new Set([...b.used, ...skip]),
      badIds: liveBadIds,
    })

    if (!pick.ref) {
      // 挑不出模型 ⇒ 看是不是「备用用尽」（boss要的那一环：都失败就叫人）
      // ⚠️ 2026-11-23：体检过期（health.fresh=false）时 allBad 一律按 false 算——
      //   过期数据不能当「5 个全坏」的依据，否则直接报人工、不切换（历史上 33 次 need-human 有相当一部分栽在这）。
      const need = judgeNeedHuman({ tried: b.used.size, total: fbs.length, allBad: health.allBad && health.fresh === true })
      note(b, need.alert ? 'need-human' : 'no-pick', pick.why)
      logAction({
        at: stamp(), sid, title: b.title, act: need.alert ? 'need-human' : 'no-pick',
        why: pick.why, tried: b.used.size, total: fbs.length,
      })
      if (need.alert) {
        stat.needHuman += 1
        try {
          await deps.alertHuman({
            title: b.title, sessionId: sid,
            models: Array.from(b.used), total: fbs.length,
            lastError: errText(failure),
            kind: judge.kind === 'task' ? '定时任务' : '会话接力',
          })
        } catch { /* 叫人失败也要继续往下走 */ }
      }
      // ⛔ 不返回 retry：原地重试还是旧模型，纯白烧
      return { act: 'giveup', why: need.alert ? '5 个备选都失败，已报人工接管' : pick.why }
    }

    if (judge.act === 'giveup') {
      // 本步换太多次了 ⇒ 也走叫人这条路
      const need = judgeNeedHuman({ tried: b.used.size, total: fbs.length, allBad: health.allBad && health.fresh === true })
      note(b, 'giveup', judge.why)
      logAction({ at: stamp(), sid, title: b.title, act: 'giveup', why: judge.why, tried: b.used.size, total: fbs.length })
      if (need.alert) {
        stat.needHuman += 1
        try {
          await deps.alertHuman({
            title: b.title, sessionId: sid,
            models: Array.from(b.used), total: fbs.length,
            lastError: errText(failure),
            kind: judge.kind === 'task' ? '定时任务' : '会话接力',
          })
        } catch { /* 忽略 */ }
      }
      return { act: 'giveup', why: judge.why }
    }

    // ── 只读试跑：判据全跑到底，真动作一个不做 ──
    if (deps.dryRun === true) {
      note(b, 'dry-run', '本该换成「' + (pick.ref.label || pick.ref.model) + '」')
      logAction({
        at: stamp(), sid, title: b.title, act: 'dry-run',
        from: currentModelId(agent), to: pick.ref.label || pick.ref.model, why: judge.why,
      })
      return { act: 'dry-run', why: judge.why }
    }

    // ── 真换 ──
    const ref = pick.ref
    const from = currentModelId(agent) || '(未知)'
    // ⚠️ 2026-11-22 修（boss：失败的时候没有切换备用模型）：
    //   原来**换之前**就把这个模型记成「已用过」并把 attempts +1，
    //   换失败了它也算「试过了」⇒ 下一次报错时这个模型被跳过，
    //   备用又没剩几个 ⇒ 直接判「都试过了」不再换 ⇒ 就是boss看到的现象。
    //   ⇒ 只有**换成功**才记账；换失败让它下次还能再试。
    b.lastActionAt = Date.now()
    stat.switchTried += 1

    const sw = await selectModel(agent, ref)
    logAction({
      at: stamp(), sid, title: b.title, act: sw.ok ? 'switch' : 'switch-failed',
      from, to: ref.label || ref.model, why: judge.why,
      health: health.fresh ? ('体检 ' + health.at) : '体检未更新',
      error: sw.ok ? '' : sw.error,
    })
    if (!sw.ok) {
      stat.switchFailed += 1
      note(b, 'switch-failed', sw.error)
      // ⚠️ 2026-11-22：这个备用本身已经下线/不可用 ⇒ 别停在这儿，**立刻试下一个**。
      //   它没被记成「用过」，但本次也不能算它可用，所以要递归往下挑；
      //   为了不无限递归，本次错误里把它临时算作不可用，等下一轮再给它机会。
      if (/model-unavailable|Select an available model|not found|unavailable/i.test(String(sw.error || ''))) {
        note(b, 'skip-unavailable', '这个备用当前不可用，换下一个')
        const nextSkip = new Set(skipIds instanceof Set ? Array.from(skipIds) : [])
        nextSkip.add(String(ref.id || ''))
        return onRequestError(agent, payload, nextSkip)
      }
      return { act: 'switch-failed', why: sw.error }
    }
    b.used.add(String(ref.id || (ref.provider + '/' + ref.model)))
    b.attempts += 1
    stat.switchOk += 1
    note(b, 'switch', '换成「' + (ref.label || ref.model) + '」（第 ' + b.attempts + ' 次）')

    // 回写任务表：界面显示的模型要跟实际一致（boss 11-15 拍板 B 项）
    try {
      if (onModelSwitched) {
        await onModelSwitched({ sessionId: sid, provider: ref.provider, model: ref.model, label: ref.label })
      }
    } catch { /* 记账失败不影响救场 */ }

    // ── 关键一步：补消息，让本轮结束后**立刻**开新一轮（新模型在这一轮生效）──
    const sent = await enqueueContinue(agent, CONTINUE_PROMPT, 'exec-router-' + b.attempts)
    logAction({
      at: stamp(), sid, title: b.title, act: sent.ok ? 'continue' : 'continue-failed',
      text: CONTINUE_PROMPT, via: sent.via || '', error: sent.ok ? '' : sent.error,
    })
    note(b, sent.ok ? 'continue' : 'continue-failed',
      sent.ok ? '已补「' + CONTINUE_PROMPT + '」，下一轮用新模型开跑' : sent.error)

    return {
      act: 'switch',
      why: judge.why,
      switched: ref.label || ref.model,
      continued: sent.ok,
    }
  }

  /**
   * 本轮跑成功了 ⇒ 这条会话的换模型计数清零。
   *
   * 为什么必须有（不然会误叫人）：
   *   attempts 只在「又失败了」时才涨。会话已经跑通却不清零的话，
   *   明天再撞一次错就立刻被算成「已经换过 3 次」⇒ 直接报人工接管（假警报）。
   */
  function onTurnOk(sid) {
    const b = book.get(String(sid || ''))
    if (!b) return
    if (b.attempts || b.used.size) {
      logAction({ at: stamp(), sid: String(sid), title: b.title, act: 'recovered', tried: b.used.size })
    }
    b.attempts = 0
    b.used = new Set()
    note(b, 'recovered', '这一轮跑通了，换模型计数清零')
  }

  /**
   * 卡住兜底：**引擎不响应**才换模型（2026-11-27 08:5x 重做判据）。
   *
   *   【为什么必须有】方案①把换模型权交给执行路由、执行器不再自己掐表。
   *     但执行路由旧判据是「等会话**真报错**才换」⇒ 遇到「模型不报错、也不返回」
   *     （网关卡住 / 上游慢慢咽气），就永远不动，任务一直挂到总预算耗尽。
   *     实测 11-26 那 5 个会话里，emn2h 与 05l0h 就是"执行器 150 秒掐断时执行路由 0 条报错"
   *     ⇒ 它们不是报错，是跑得慢/卡住。这类必须由执行路由自己判出来。
   *
   *   ⚠️⚠️ 2026-11-27 08:5x 重做（boss当场指出第一版会误判）：
   *     boss原话「有的任务180秒是跑不完的，你考虑过了吗？这样会不会误判，
   *       而不是根据运行状态来判断吗？」
   *     【第一版病根】判据是「距上次**有产出**超过 180 秒就换」—— 只数输出节奏，
   *       不看任务进行到哪。长任务正常思考 3 分钟不吭声就被当成模型卡死，
   *       强行打断换模型；新模型也慢就再换 ⇒ 5 个备选很快烧光，
   *       本来能跑完的长任务被活活打断成失败。**这就是误判。**
   *     【现在的判据】先判**引擎是否还活着**，再看**沉默多久**：
   *       ① 只要会话还在发**任何**事件（流式吐字节、步进、开新一轮、调工具……），
   *          就说明引擎活着、还在干活 ⇒ **一律不换**，跑了多久都不换。
   *          —— 这才是"根据运行状态判断"：看活没活，不是看多久没吭声。
   *       ② 只有「完全没有任何事件」才算卡住，阈值分两段（首字严格、续写宽松）：
   *          · 还没吐出第一个字 ⇒ 首字等待 FIRST_MS = 3 分钟（这里沉默基本就是真卡死）
   *          · 已产出、在续写中 ⇒ CONTINUED_MS = 15 分钟（长任务正常会长时间思考）
   *       ③ 本步还没换满 MAX_ATTEMPTS_PER_STEP（＝5 个备选，主模型已在用不算换）
   *       ④ 冷却：同一条会话两次卡住换模型之间至少隔当前阈值，避免连环换烧光备选
   *   ⇒ 换下一个备用 + 补「继续进行下一步」，跟报错路径完全同一条处理。
   *
   * @returns {Promise<void>} 出错只留痕，不抛
   */
  /** 首字等待：这么久完全没有事件 ⇒ 判卡住（3 分钟） */
  const STALL_FIRST_MS = 180 * 1000
  /** 已产出后续写：这么久完全没有事件 ⇒ 判卡住（15 分钟，给长任务留足思考时间） */
  const STALL_CONTINUED_MS = 15 * 60 * 1000
  function maybeStallSwitch(session, sid, lastEventBefore) {
    try {
      const b = book.get(String(sid || ''))
      if (!b) return
      if (b.attempts >= MAX_ATTEMPTS_PER_STEP) return
      const now = nowMs()
      // ① 引擎还活着吗 —— 看"**本次事件之前**最后一次任何事件"，不是看"最近一次产出"
      //    （必须用传入的旧值：否则触发检查的这条事件会把自己刷新成"刚活着"，永远判不出来）
      const lastEvent = Number(lastEventBefore || 0)
      if (!lastEvent) return        // 一次事件都没见过 ⇒ 活没活都不知道，别乱动
      const silent = now - lastEvent
      // ② 阈值按"有没有产出过"分两段：首字严格，续写宽松
      const limit = (b.produced === true) ? STALL_CONTINUED_MS : STALL_FIRST_MS
      if (silent < limit) return
      // 冷却：刚因卡住换过，就再等等（避免连环换把 5 个备选烧光）
      const lastStall = Number(b.lastStallAt || 0)
      if (lastStall && now - lastStall < limit) return

      const agent = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(String(sid)) : null
      if (!agent) return

      const fbs = globalFallbacks().filter(Boolean)
      if (!fbs.length) return
      const health = readHealth()
      const pick = pickRouteModel(fbs, {
        currentId: currentModelId(agent),
        usedIds: new Set(b.used),
        badIds: new Set(health.badIds),
      })
      if (!pick.ref) return

      const ref = pick.ref
      b.lastStallAt = now
      b.lastActionAt = now
      b.attempts += 1
      b.used.add(String(ref.id || (ref.provider + '/' + ref.model)))
      stat.switchTried += 1

      selectModel(agent, ref).then(async (sw) => {
        logAction({
          at: stamp(), sid: String(sid), title: b.title,
          act: sw.ok ? 'switch-stall' : 'switch-stall-failed',
          from: currentModelId(agent) || '(未知)', to: ref.label || ref.model,
          why: (b.produced === true ? '续写中' : '等首字')
            + Math.round(silent / 1000) + ' 秒完全没有任何事件（引擎无响应）',
          error: sw.ok ? '' : sw.error,
        })
        if (!sw.ok) { stat.switchFailed += 1; return }
        stat.switchOk += 1
        const sent = await enqueueContinue(agent, CONTINUE_PROMPT, 'exec-router-stall-' + b.attempts)
        if (sent.ok) {
          note(b, 'switch-stall', '引擎无响应 ⇒ 换成「' + (ref.label || ref.model) + '」并补继续')
        }
      }).catch(() => { /* 换失败也不抛，下一轮再说 */ })
    } catch { /* 兜底逻辑出错绝不能影响主流程 */ }
  }

  // ── 挂事件 ────────────────────────────────────────────
  //
  // ⚠️ 三条都要挂：
  //   ① `agent/request-error`（瀑布）：**报错当场**就换 —— 这是提速的主力
  //   ② `session/event`（只读）：看 `turn/end` 是 completed 就把计数清零；同时记「已产出」
  //   ③ `session/event` 里再看 `step/start`：**超时兜底**（2026-11-27 新加，见下）
  try {
    if (typeof ctx.on === 'function') {
      ctx.on('agent/request-error', async (payload) => {
        try {
          // ⚠️ 这里**不调用 next()**：调用它就等于「交给下游/默认处理」，
          //   而默认处理是不管（本轮以错误收尾）。我们要在收尾前把该做的做完。
          //   ⚠️ 也**不返回 {kind:'retry'}**：原地重试用的还是旧模型（见文件头说明）。
          const agent = payload && payload.agent
          await onRequestError(agent, payload)
        } catch { /* 路由失败绝不能把会话本身搞坏 */ }
        return undefined
      })

      ctx.on('session/event', (session, event) => {
        try {
          if (!event) return
          const sid = String((session && (session.id || (session.header && session.header.id))) || '')
          const type = String(event.type || '')

          // ⚠️⚠️ 2026-11-27 08:5x 加（boss指出的误判修法·核心就这一行）：
          //   **任何事件都算"引擎还活着"**，不只是正文/工具调用。
          //   流式吐字节、步进、开新一轮、调工具、思考中……只要能收到事件，
          //   就说明模型还在跑 ⇒ 卡住判定一律不动手，跑多久都不动手。
          //   —— 这是把判据从「沉默多久」换成「运行状态」的关键：
          //   以前只认 assistant/message 与 tool/call，长任务中间思考 3 分钟没有这两类事件
          //   ⇒ 被误判成卡死。现在只要还有别的动静就不会误判。
          //
          // ⚠️⚠️ 2026-11-27 09:0x 修自测抓出的"自己顶掉自己"：
          //   一开始把"刷新 lastEventAt"放在判断之前 ⇒ 触发检查的这条事件
          //   把自己也刷新成"刚刚活着" ⇒ 沉寂时长恒为 0 ⇒ **永远判不出卡住**（机制形同虚设）。
          //   ⇒ 先记下"本次事件到来之前的最后活跃时间"（prevEventAt）再刷新，
          //     判定用的是那个旧值，才是真正的"这段沉寂有多久"。
          let prevEventAt = 0
          if (sid) {
            const be = entry(sid)
            prevEventAt = Number(be.lastEventAt || 0)
            be.lastEventAt = nowMs()
          }

          // ⚠️⚠️ 2026-11-26 23:5x 加：**记「这个会话真的开跑了」**。
          //   只要产出过正文或工具调用，就说明它早就在干活（哪怕跑了 400 秒还没跑完），
          //   暖机闸门就不再拦它换模型。理由见 SESSION_WARMUP_MS 上方注释。
          if (sid && (type === 'assistant/message' || type === 'tool/call')) {
            const b = entry(sid)
            if (b.produced !== true) {
              b.produced = true
              note(b, 'produced', '该会话已产出正文/工具调用，脱离暖机保护（报错即可换模型）')
            }
            // 产出时刻单独记一份：卡住判定的"两段阈值"要区分**首字**与**续写**
            b.lastProgressAt = nowMs()
          }

          // ⚠️⚠️ 2026-11-27 07:0x 加、08:5x 重做（boss拍板方案①的配套兜底）：**引擎无响应才换**。
          //
          //   【为什么必须有】方案①把换模型权交给执行路由后，执行器不再自己掐表。
          //     但执行路由旧判据是「等会话**真报错**才换」⇒ 遇到「模型不报错、也不返回」
          //     （网关卡住、上游慢慢咽气）就永远不动，任务会一直挂到总预算耗尽。
          //   【判据】只在**步进事件**里顺便检查（不额外起定时器，省资源）：
          //     · 最近一次**任何事件**距今：首字阶段超过 3 分钟、续写阶段超过 15 分钟
          //       ⇒ 才算引擎无响应（只是沉默不算，见 maybeStallSwitch 注释）
          //     · 且本步还没换满 5 次（＝5 个备选，主模型已在用不算换）
          //   ⇒ 当场换下一个备用模型 + 补「继续进行下一步」（跟报错路径完全同一条处理）。
          if (sid && (type === 'step/start' || type === 'turn/start')) {
            maybeStallSwitch(session, sid, prevEventAt)
          }

          if (type !== 'turn/end') return
          const reason = (event.data && event.data.reason) || {}
          if (String(reason.kind || '') !== 'completed') return
          if (sid) onTurnOk(sid)
        } catch { /* 单个事件坏了不影响别人 */ }
      })
    }
  } catch { /* 挂不上就只留观测能力，不拖垮插件 */ }

  /** P1 · 面板要看的东西（只读） */
  function report() {
    prune()
    const items = []
    for (const [sid, b] of book) {
      items.push({
        sessionId: sid,
        title: b.title || '',
        kind: b.kind || '',
        attempts: b.attempts,
        tried: b.used instanceof Set ? Array.from(b.used) : [],
        lastAt: b.lastAt ? fmtLocal(b.lastAt) : '',
        log: (b.log || []).slice(-6),
      })
    }
    items.sort((x, y) => String(y.lastAt).localeCompare(String(x.lastAt)))
    const fbs = globalFallbacks().filter(Boolean)
    return {
      version: '2026-11-22-1435',
      enabled: deps.dryRun !== true,
      dryRun: deps.dryRun === true,
      rules: {
        maxAttemptsPerStep: MAX_ATTEMPTS_PER_STEP,
        continuePrompt: CONTINUE_PROMPT,
        fallbackTotal: fbs.length,
      },
      stats: Object.assign({}, stat),
      items,
    }
  }

  /** 只读：把当前每个会话会怎么判列出来（调试用，不做任何动作） */
  function inspectAll() {
    const out = []
    let list = []
    try {
      list = (ctx.agents && typeof ctx.agents.list === 'function') ? ctx.agents.list() : []
    } catch { list = [] }
    for (const a of list) {
      const sid = String((a && a.id) || '')
      if (!sid) continue
      const cls = classifySessionKind(sid, Object.assign({}, taskSessionContext(sid), { allowManual: false }))
      out.push({
        sessionId: sid,
        title: String((a.session && a.session.title) || ''),
        status: String(a.status || ''),
        kind: cls.kind,
        auto: cls.auto,
        why: cls.why,
        model: currentModelId(a),
      })
    }
    return out
  }

  /**
   * 这条会话最近是不是已经被执行路由管过（老接力靠它让路）。
   *
   * 口径：**近 30 分钟内动过**才算「接管中」。
   *   太短（比如 5 分钟）⇒ 新路由刚救完、老接力又接手，还是会撞；
   *   太长（比如 2 小时）⇒ 会话早就跑完了，老接力该恢复自己的兜底职责。
   *
   * @param {string} sessionId
   * @returns {boolean}
   */
  function isOwned(sessionId) {
    const b = book.get(String(sessionId || ''))
    if (!b) return false
    const at = Number(b.lastActionAt || 0)
    if (!at) return false
    return (Date.now() - at) < 30 * 60 * 1000
  }

  return {
    onRequestError, onTurnOk, report, inspectAll, isOwned,
    MAX_ATTEMPTS_PER_STEP, CONTINUE_PROMPT,
  }
}
