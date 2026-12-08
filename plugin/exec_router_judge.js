/**
 * 哨兵 · 执行路由判据（纯函数，2026-11-18）
 *
 * boss 2026-11-18 08:57 原话：
 *   「针对当下任务排序超时可以重新规划并发数量，针对并发数量超时可以优化其后的步骤，
 *    在任务因为一些模型导致的意外情况下，可以实现自动路由其他模型，来保证任务继续进行下去。
 *    目的是在不降低任务流程的情况下在执行步骤中实现更短的时间。」
 * boss 2026-11-18 09:15 补的口径：
 *   「模型路由切换按照哨兵系统里面的五个备选来，都失败则提醒人工接管，
 *    **自动发起的会话也接管该流程**」
 *
 * 为什么判据单独成文件、且只放纯函数：
 *   跟 rescue_watch.js 同一个理由 —— 「该碰谁 / 不该碰谁」这段最容易判错，
 *   判错了要么打断boss正在写的会话，要么把别人的活重复干一遍。
 *   抽出来才能拿假数据把每种情况钉死（见 tests\哨兵执行路由自测_20261118.mjs）。
 */

/** 会话来源分类 */
export const KIND_TASK = 'task'            // 哨兵任务派发的会话
export const KIND_SCHEDULE = 'schedule'    // DSH 原生定时任务开的会话
export const KIND_SUBAGENT = 'subagent'    // 子代理（父会话派生）
export const KIND_MANUAL = 'manual'        // boss人工开的会话

/**
 * 这条会话是不是「允许被自动路由」的那一类。
 *
 * ⛔⛔ 2026-12-02 23:3x boss拍板 B（**覆盖 11-24 的旧口径**）：
 *   「人工会话不要再自动插话，只对哨兵任务 / 定时任务 / 子代理生效。」
 *   【为什么要改】实测：boss在研究会话里聊天，模型上游断流（ECONNRESET），
 *     执行路由当场换模型并往会话里补了一句「继续进行下一步」
 *     ⇒ boss看到"自己没说话、上面却冒出一句继续"，非常突兀。
 *   ⇒ 现在：人工会话**一律不自动换模型、不插话**（只在记录里留痕，由boss自己决定）。
 *   ⚠️ 11-24 旧口径「人工会话也由哨兵处理」到此作废；要恢复只能由调用方显式传 allowManual:true。
 *
 * ⚠️ 为什么「只靠 id 前缀」不够（10-25 实测踩过）：
 *   自测里的假 id（sess-A）也代表任务会话 ⇒ 单看前缀会把它们误判。
 *   ⇒ 优先用任务流水精确判定（opts.taskRuns），前缀只作兜底。
 *
 * @param {string} sessionId  会话 id
 * @param {Object} [opts]
 * @param {Array}  [opts.taskRuns]         哨兵任务的 runs 数组（精确判定用）
 * @param {string} [opts.runningSessionId] 当前正在跑的会话 id
 * @param {string} [opts.lastSessionId]    上次跑完的会话 id
 * @param {boolean}[opts.originSubagent]   会话头 origin === 'subagent'
 * @param {Object} [opts.header]           会话头（能读到 parentSession / origin 时更好）
 * @param {boolean}[opts.allowManual]      true = 人工会话也允许（**默认 false**，见下）
 * @returns {{kind:string, auto:boolean, why:string}}
 */
export function classifySessionKind(sessionId, opts = {}) {
  const id = String(sessionId || '')
  const o = opts || {}
  // ⛔ 2026-12-02 B：人工会话默认**不参与**自动路由（必须显式传 true 才放行）
  const allowManual = o.allowManual === true
  if (!id) return { kind: KIND_MANUAL, auto: allowManual, why: '认不出会话 id' + (allowManual ? '，按配置允许路由' : '，当人工会话处理（不碰）') }

  // ① 精确判定：哨兵任务流水里能查到这条会话
  const runs = Array.isArray(o.taskRuns) ? o.taskRuns : []
  for (const r of runs) {
    if (String((r && r.sessionId) || '') === id) {
      return { kind: KIND_TASK, auto: true, why: '哨兵任务流水里有这条会话' }
    }
  }
  if (String(o.runningSessionId || '') === id) return { kind: KIND_TASK, auto: true, why: '这是某条任务正在跑的那次会话' }
  if (String(o.lastSessionId || '') === id) return { kind: KIND_TASK, auto: true, why: '这是某条任务上次跑的那次会话' }

  // ② 前缀兜底
  if (id.indexOf('sentinel-task-') === 0) return { kind: KIND_TASK, auto: true, why: '会话 id 是哨兵任务格式' }
  if (id.indexOf('session-schedule-') === 0) return { kind: KIND_SCHEDULE, auto: true, why: '会话 id 是 DSH 定时任务格式' }

  // ③ 子代理：会话头写着 origin=subagent，或有 parentSession
  const h = (o.header && typeof o.header === 'object') ? o.header : {}
  if (o.originSubagent === true || String(h.origin || '') === 'subagent' || h.parentSession) {
    return { kind: KIND_SUBAGENT, auto: true, why: '这是子代理会话（父会话派生出来的）' }
  }

  // ④ 人工会话：⛔ 2026-12-02 B 起**默认不碰**（boss：人工会话不要自动插话）
  return { kind: KIND_MANUAL, auto: allowManual, why: allowManual ? '人工会话（显式允许才路由）' : '人工开的会话（不自动换模型、不插话）' }
}

/**
 * 这个错误「是不是换了模型就能好」。
 *
 * ⚠️ 判据**不在这里重写一份**：直接复用 rescue_watch.isModelSideError，
 *   避免又出现「两处各写一份、改一边忘一边」（10-24 就栽过：近 48 小时 17 次失败，
 *   派发链只认出 3 次）。这个函数只是为了给执行路由一个**稳定的名字**。
 *
 * @param {Function} isModelSideError rescue_watch 里那个判据
 * @param {Object} failure LlmFailure（{message, code, status}）
 * @returns {boolean}
 */
export function isRouteableFailure(failure, isModelSideError) {
  const f = failure || {}
  const code = String(f.code || '').toLowerCase()
  // 先把结构化字段看一遍（比翻文本可靠）
  const status = Number(f.status) || 0
  if (status === 401 || status === 403 || status === 429) return true
  if (status >= 500 && status <= 599) return true
  if (code && /rate|quota|limit|auth|unauthor|forbidden|unavailable|overload|capacity|timeout/.test(code)) return true
  // ⚠️⚠️ 2026-11-26 23:4x 补（boss：「所有会话失败时自动路由，今天一直没实现」）。
  //   今天 9 个「一次都没换模型」的失败会话，错误码是 TRANSPORT / STREAM_CUT。
  //   这两个都是**上游侧断了**（连接重置 / 流没读完），换一家模型立刻好，
  //   但旧正则里没有它们 ⇒ 落到下面的文本兜底 ⇒ 文本里也没有 ⇒ 判「不是模型侧的」⇒ 不换。
  //   ⇒ 这里显式认下来。注意只看**码**，不看 message：脚本错/参数错的码不会被放进这个名单。
  if (/^(transport|stream_cut|streamcut|network|econnreset|econnrefused|etimedout|socket_hang_up|timeout)$/.test(code)) return true
  // 再退回文本判据（跟现状完全同源）
  if (typeof isModelSideError === 'function') {
    return isModelSideError([f.message, f.code].filter(Boolean).join(' | '))
  }
  return false
}

/**
 * 这一次报错，该走哪条路。
 *
 * 三层判定，顺序不能换：
 *   ① 不是模型侧的错（脚本错、参数错）⇒ 换模型也没用，不白烧额度
 *   ② 是人工会话 ⇒ 一律不碰（boss 10-25 铁律）
 *   ③ 本步已经换过 =N 次 ⇒ 停手，报人工接管
 *
 * @param {Object} p
 * @param {string} p.sessionId
 * @param {Object} p.failure            LlmFailure
 * @param {number} [p.attemptsThisStep] 本步已经换过几次
 * @param {number} [p.maxAttemptsPerStep=5]  默认 = 5（正好把 5 个备选挨个试一遍）
 * @param {Object} [p.sessionInfo]      见 classifySessionKind 的 opts
 * @param {Function} [p.isModelSideError]
 * @returns {{act:'switch'|'skip'|'giveup', why:string, kind:string}}
 */
export function judgeRouteAttempt(p) {
  const o = p || {}
  // ⚠️ 默认 5 不是随手写的：boss 11-18 原话「5 个备选都失败则提醒人工接管」——
  //   上限小于 5 就永远试不完，那不是「都被禁」，是「自己提前放弃了」（假绿）。
  const max = Number.isFinite(o.maxAttemptsPerStep) ? o.maxAttemptsPerStep : 5
  const attempts = Number(o.attemptsThisStep) || 0

  // ① 换了也没用的错
  if (!isRouteableFailure(o.failure, o.isModelSideError)) {
    return { act: 'skip', why: '这个错不是模型侧的（换了模型还是同样的错，不白烧额度）', kind: '' }
  }

  // ② 是谁开的会话
  const cls = classifySessionKind(o.sessionId, o.sessionInfo || {})
  if (!cls.auto) {
    return { act: 'skip', why: cls.why, kind: cls.kind }
  }

  // ③ 本步换了几次
  if (attempts >= max) {
    return { act: 'giveup', why: '本步已经换过 ' + attempts + ' 次，停手等人工接管', kind: cls.kind }
  }

  return { act: 'switch', why: cls.why, kind: cls.kind }
}

/**
 * 换模型时怎么排队（boss 2026-11-18：「按照哨兵系统里面的五个备选来」）。
 *
 * ⚠️ 只重排、不新增来源：候选**只来自哨兵全局配置的 5 个备用**
 *   （`全局配置.json` 的 fallbacks，通过 index.js 的 globalFallbacks() 拿）。
 *   机体检表说坏的跳过（跟巡检轨同口径：不往死模型上撞）。
 *
 * 挑完一个都没有 ⇒ 返回 null ⇒ 调用方报「人工接管」（boss明确要的那一环）。
 *
 * @param {Array} fallbacks          全局 5 个备用（[{id, provider, model, label}]）
 * @param {Object} ctx
 * @param {string} [ctx.currentId]   现在用的模型（provider/model）
 * @param {Set}    [ctx.usedIds]     本步已经试过的
 * @param {Set}    [ctx.badIds]      体检说坏的（provider/model）
 * @returns {{ref:Object|null, why:string}}
 */
export function pickRouteModel(fallbacks, ctx = {}) {
  const list = Array.isArray(fallbacks) ? fallbacks : []
  if (!list.length) return { ref: null, why: '全局配置里一个备用模型都没有（5 个备选是空的）' }
  const used = ctx.usedIds instanceof Set ? ctx.usedIds : new Set()
  const bad = ctx.badIds instanceof Set ? ctx.badIds : new Set()
  const cur = String(ctx.currentId || '')

  const keysOf = (f) => {
    const out = []
    if (!f) return out
    if (f.id) out.push(String(f.id))
    if (f.provider && f.model) out.push(f.provider + '/' + f.model)
    if (!out.length && f.model) out.push(String(f.model))
    return out
  }

  for (const f of list) {
    if (!f || !f.model) continue
    const keys = keysOf(f)
    if (cur && keys.indexOf(cur) >= 0) continue          // 现在就是这个，换了白换
    if (keys.some((k) => used.has(k))) continue          // 本步试过
    if (bad.has(f.provider + '/' + f.model)) continue    // 体检说坏的
    return { ref: f, why: '' }
  }

  const allBad = list.every((f) => !f || !f.model || bad.has(f.provider + '/' + f.model))
  if (allBad) return { ref: null, why: '5 个备选的体检结果全是坏的（等体检恢复再换，不往死模型上撞）' }
  if (used.size > 0) return { ref: null, why: '5 个备用都试过了，全都没成' }
  return { ref: null, why: '挑不出可用的备用模型' }
}

/**
 * 这条会话该不该「报人工接管」——只在一种情况下报：备用用尽。
 *
 * ⚠️ 为什么要单列这一条（现有 429 接力已经踩过的坑）：
 *   挑不出模型 ≠ 出事。可能只是「还没换过」，得等下一轮。
 *   只有「试过、而且全试完了」才是真的需要人。
 *
 * @param {Object} p
 * @param {number} p.tried        这次已经试过几个
 * @param {number} p.total        全局备用一共几个
 * @param {boolean} p.allBad      体检说全坏
 * @returns {{alert:boolean, why:string}}
 */
export function judgeNeedHuman(p) {
  const o = p || {}
  const tried = Number(o.tried) || 0
  const total = Number(o.total) || 0
  if (total <= 0) return { alert: false, why: '没配备用模型，不算"备用用尽"' }
  if (o.allBad === true) return { alert: true, why: '5 个备选的体检结果全坏了' }
  if (tried >= total) return { alert: true, why: '5 个备用挨个试过，全都失败' }
  return { alert: false, why: '还有没试过的备用（' + tried + '/' + total + '）' }
}
