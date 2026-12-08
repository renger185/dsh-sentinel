/**
 * 哨兵 · 「会话自动复活」判据（纯函数，2026-10-24 14:40）
 *
 * boss 2026-10-24 12:22 / 14:27 两次交办的口径：
 *   ① 不是**手动中断**的会话，停住以后等一段时间，换一个能用的备用模型，发「继续进行下一步」；
 *   ② 等待时间：**第一次 10 分钟，之后每次 30 分钟**（boss 14:27 选 C）；
 *   ③ **只碰没人在用的会话**（boss 14:27 选 B：正在跑 / 刚被人动过的一律不碰）；
 *   ④ 换之前先看体检表，**只换体检合格的**（boss 14:27 选 A）。
 *
 * 为什么单独成文件、且只放纯函数：
 *   这段最容易判错（手动停的当成失败、正在跑的去插话都会挨骂），
 *   抽出来才能拿假数据把每种情况钉死（见 tests\哨兵自动复活判据自测_20261024.mjs）。
 */

/** 收尾分类：这几种一律不碰 */
export const END_OK = 'ok'                 // 正常跑完
export const END_MANUAL = 'manual'         // boss手动停
export const END_CHILD = 'child'           // 子任务被父任务取消（连带收尾）
export const END_CLOSED = 'closed'         // 哨兵自己释放句柄（正常收尾）
export const END_UNKNOWN = 'unknown'       // 认不准 → 不碰（宁可漏报不误报）
export const END_RESCUABLE = 'rescuable'   // 真失败 / 被挡 / 被打断 → 该救

/**
 * 这条会话是不是「人工开的」。
 *
 * ✅ 2026-11-24 用户新口径（覆盖boss 10-25 铁律）：
 *   「人工会话现在也由哨兵系统处理。后续如果我们人工开启会话，
 *   不需要你来处理的话，我会单独说明。」
 *   ⇒ **默认不再以「是不是人工会话」来决定能不能换模型**。
 *   判据改为：**只要不是显式传 allowManual=false，就允许自动换模型**。
 *   这个函数保留给外部调用（只做「识别是不是人工会话」的纯查询），
 *   不再直接决定「能不能换模型」——那由 judgeAutoSwitch 根据 allowManual 决定。
 *
 * ⚠️ 两种识别方式（保留原逻辑，供外部查询用）：
 *   ① 任务流水里的会话 id（最可靠）
 *   ② id 前缀（兜底）
 *
 * @param {string} sessionId 会话 id
 * @param {Object} [opts]
 * @param {Array} [opts.taskRuns] 哨兵任务的 runs 数组（用来精确判定）
 * @param {string} [opts.runningSessionId] 当前正在跑的会话 id
 * @param {string} [opts.lastSessionId] 上次跑完的会话 id
 * @returns {boolean} true = 人工开的会话
 */
export function isManualSession(sessionId, opts = {}) {
  const id = String(sessionId || '')
  if (!id) return true          // 认不出会话 id ⇒ 当成人工会话
  const o = opts || {}
  // ① 任务流水里能查到这条会话 ⇒ 它是哨兵任务跑的（精确判定，优先）
  const runs = Array.isArray(o.taskRuns) ? o.taskRuns : []
  for (const r of runs) {
    if (String((r && r.sessionId) || '') === id) return false
  }
  if (String(o.runningSessionId || '') === id) return false
  if (String(o.lastSessionId || '') === id) return false
  // ② 兜底：id 前缀（生产里任务会话一律是这个格式）
  return id.indexOf('sentinel-task-') !== 0
}

/**
 * 这条会话**允许**自动换模型吗（429 接力 / 巡检轨）。
 *
 * ✅ 2026-11-24 用户新口径（覆盖boss 10-25 铁律）：
 *   「人工会话现在也由哨兵系统处理。后续如果我们人工开启会话，
 *   不需要你来处理的话，我会单独说明。」
 *   ⇒ **默认允许人工会话参与自动换模型**（allowManual 默认 true）。
 *   只有用户显式传 allowManual=false 时才排除人工会话。
 *
 * @param {string} sessionId 会话 id
 * @param {Object} [opts]
 * @param {boolean} [opts.allowManual] true = 允许人工会话也参与（默认 true，用户可显式传 false 排除）
 * @param {Array} [opts.taskRuns] 哨兵任务的 runs（用来精确判定是不是任务会话）
 * @param {string} [opts.runningSessionId] 当前正在跑的会话 id
 * @param {string} [opts.lastSessionId] 上次跑完的会话 id
 * @returns {{allow: boolean, why: string}}
 */
export function judgeAutoSwitch(sessionId, opts = {}) {
  // ⛔ 2026-12-02 23:3x boss拍板 B：人工会话**默认不碰**（必须显式传 allowManual:true 才放行）
  //   旧口径（11-24「人工会话也由哨兵处理」）到此作废。
  const allowManual = opts.allowManual === true
  if (allowManual) {
    if (isManualSession(sessionId, opts)) {
      return { allow: true, why: '人工会话（显式允许接力换模型）' }
    }
    return { allow: true, why: '哨兵任务/定时/子代理会话，允许接力换模型' }
  }
  if (isManualSession(sessionId, opts)) {
    return { allow: false, why: '人工开的会话（不自动换模型、不插话）' }
  }
  return { allow: true, why: '哨兵任务会话，允许接力换模型' }
}

/**
 * 这个错「换了模型能不能好」。
 *
 * ⚠️ 2026-10-24 15:30：**判据统一到这一份**。
 *   起因：会话接力（`_429接力.js`）和定时任务派发链（`index.js` 的 isRateLimitError）
 *   各写一份，改一边忘一边 ⇒ 近 48 小时 17 次模型失败里，派发链只认 3 次
 *   （401 / 模型名不认识都不换备胎）。
 *   ⇒ 现在两处都调这里，**只此一份**，不会再漂。
 *
 * 口径（boss 10-22 定的本意，没变）：**换了能好才换**。
 *   · 认：限流 / 配额 / 凭证失效 / 模型名不被识别 / 网关无可用出口 / 5xx / 空回复
 *   · 不认：脚本不存在、参数错、工具调用失败 —— 换了模型还是同样的错，白烧额度
 */
export function isModelSideError(text) {
  const s = String(text || '').toLowerCase()
  if (!s) return false
  const keys = [
    // ① 限流 / 配额（boss 10-22 原口径，一个字没删）
    '429', 'too many requests', 'rate limit', 'ratelimit', 'rate_limit',
    'quota', 'exceeded', 'overloaded', 'capacity',
    '限流', '配额', '超出额度', '并发超限', '请求过于频繁', '稍后重试',
    // ⚠️ 2026-10-27 13:5x boss定的口径：「一个模型报错里"用量上限／升级套餐／购买积分"
    //    这类词就换下一个，我们有备用的」—— 这类是**额度用尽**，同样该换模型。
    //    原来漏了这些中文写法（今天的报错原文是「已达到 Token Plan 用量上限：请升级
    //    Token Plan 套餐或购买积分补充用量」），只能靠 429 蹭到，改一处两边都生效。
    '用量上限', '用量已达', '用量已尽', '购买积分', '补充用量', 'token plan', 'token_plan',
    // ② 模型侧不可用（10-24 09:15 扩）
    'unknown model', 'invalid access token',
    'http 401', 'http 403', 'unauthorized', 'forbidden',
    'no eligible anonymous exit', 'no available channel',
    'model not found', 'model_not_found',
    // ③ 上游服务端错
    'http 500', 'http 502', 'http 503', 'http 504',
    'bad gateway', 'service unavailable',
    // ④ 10-24 14:45 补的 4 个真实漏网
    'free usage limit', 'openai_error', 'no adapter registered', '未返回任何内容块',
    // ⚠️⚠️ 2026-11-26 23:4x 补（boss：「所有会话失败时自动路由，今天一直没实现」）。
    //   实测今天 15 个失败会话里 9 个一次都没换过模型，根因就在这张表漏了两类**最该换**的错：
    //     · TRANSPORT   连接被重置 / fetch failed / socket hang up —— 网关或上游断了，换一家立刻好
    //     · STREAM_CUT  流没读完就被切断 —— 同样是上游侧，换一家立刻好
    //   ⇒ 这两个都是「换模型就能好」的典型，却因为不在表里被判「不是模型侧的」⇒ 不换。
    //   补码值本身（大写）和常见文本写法，两边都能命中。
    'transport', 'stream_cut', 'stream cut', 'stream closed', 'stream interrupted',
    'fetch failed', 'econnreset', 'econnrefused', 'socket hang up', 'etimedout',
    'network error', 'connection reset', 'connection closed', 'network request failed',
    '连接被重置', '连接中断', '网络异常', '流被中断', '连接失败',
    // ⚠️ 2026-11-26 23:4x 补：402 = 余额不足，也是「这一家不能用了」，换一家就能继续。
    'http 402', 'insufficient balance', '余额不足', 'endpoint_moved', '接口地址已更换',
  ]
  return keys.some((k) => s.includes(k))
}

/**
 * 定时任务的会话要不要「跳过不救」。
 *
 * 为什么要单独判（boss 15:24 说「B 也做」，把哨兵任务会话也包进来）：
 *   定时任务那边有自己的派发链（一条失败就**换新会话**重跑）。
 *   如果派发链已经重跑成功了，旧会话还躺在那里是「历史」，再去救就是**重复干活**。
 *
 * @param {Object} info
 *   · running     这个任务现在正在跑（running=true）
 *   · matchedOk   这个会话在任务流水里已经被记成成功（ok=true）
 *   · newestRunAt 这条任务**最新一次**跑的时刻（毫秒；0=不知道）
 * @param {number} endAt 这个会话最后一轮收尾的时刻（毫秒）
 * @returns {{allow:boolean, why:string}}
 */
export function judgeTaskGuard(info, endAt) {
  const i = info || {}
  if (i.running === true) return { allow: false, why: '任务正在跑（有人在用）' }
  if (i.matchedOk === true) return { allow: false, why: '这条会话在任务流水里已经算成功了（不重复干）' }
  const newest = Number(i.newestRunAt) || 0
  const ended = Number(endAt) || 0
  if (newest > 0 && ended > 0 && newest > ended + 60 * 1000) {
    return { allow: false, why: '这条任务之后又跑过一次（这条是旧会话）' }
  }
  return { allow: true, why: '' }
}

/**
 * 把「最后一轮的收尾」分成「该救 / 不该救」。
 *
 * @param {string} kind       turn/end 的 reason.kind（completed / error / aborted / blocked / interrupted …）
 * @param {string} [inner]    reason.reason.kind（aborted 时才有：user / parent / disposed …）
 * @returns {string} 上面那六个常量之一
 */
export function classifyEnd(kind, inner) {
  const k = String(kind || '').toLowerCase()
  const i = String(inner || '').toLowerCase()
  if (!k) return END_UNKNOWN
  if (k === 'completed') return END_OK
  if (k === 'error' || k === 'blocked' || k === 'interrupted') return END_RESCUABLE
  if (k === 'aborted') {
    if (i === 'user') return END_MANUAL
    if (i === 'parent') return END_CHILD
    if (i === 'disposed') return END_CLOSED
    return END_UNKNOWN
  }
  return END_UNKNOWN
}

/**
 * 这一次该等几分钟。
 * boss 14:27 选 C：**第一次 10 分钟，之后每次 30 分钟**。
 */
export function graceMinutes(attempts, opts = {}) {
  const first = Number.isFinite(opts.firstMin) ? opts.firstMin : 10
  const next = Number.isFinite(opts.nextMin) ? opts.nextMin : 30
  return Number(attempts) > 0 ? next : first
}

/**
 * ⚠️⚠️ 2026-11-29 16:1x 新增（boss拍板做第 3 条）
 *
 * 判断「这个失败是不是**账户层面的故障**」——这种故障换模型/发"继续"都治不好，
 * 该**停手报人**，不该每 30 分钟再试一次。
 *
 * 【为什么要它】实测 `sentinel-task-ai-auto-1795828928282-p0jas`：
 *   同一会话被救了 **12 次**，最后报的是
 *   `AUTH / insufficient_quota`「已达到 5 小时的使用上限」，
 *   期间还有一堆 `RATE_LIMIT / 429`（"Sign up for free to continue…"，要注册）。
 *   这些都是**账户额度/资质**问题，发 100 次"继续进行下一步"也变不了。
 *
 * 【判据从哪来】优先看错误码（code），其次看报错原文（msg）。
 *   没拿到 code 就退回看原文关键词——因为老记录里可能没存 code。
 *
 * @returns {{account:boolean, kind:string, why:string, hint:string}}
 *   account=true 表示"账户级故障，别救了，报人"
 */
export function judgeAccountFault(code, msg, kind) {
  const c = String(code || '').toUpperCase()
  const m = String(msg || '')
  const k = String(kind || '').toLowerCase()

  // ① 明确的账户类错误码（最可靠）
  const ACCOUNT_CODES = [
    'INSUFFICIENT_QUOTA', 'QUOTA_EXCEEDED', 'AUTH', 'AUTHENTICATION', 'PERMISSION',
    'BILLING', 'PAYMENT_REQUIRED', 'ACCOUNT_DEACTIVATED', 'NO_CREDIT',
  ]
  if (ACCOUNT_CODES.indexOf(c) >= 0) {
    return {
      account: true, kind: c,
      why: '账户级故障（错误码 ' + c + '），换模型和发"继续"都治不好',
      hint: accountHint(m),
    }
  }

  // ② 限流：要区分"临时抖动"和"要你注册/充值"
  //    429 有两种：真忙（等一会儿会好）和 免费额度用完（要注册）
  if (c === 'RATE_LIMIT' || c === 'RATE_LIMITED' || c === 'TOO_MANY_REQUESTS') {
    if (/sign\s*up|register|no credit card|upgrade|subscribe|free to continue/i.test(m)) {
      return {
        account: true, kind: 'RATE_LIMIT_SIGNUP',
        why: '限流原因是"要注册/升级"（不是临时忙），发"继续"没用',
        hint: accountHint(m),
      }
    }
    return { account: false, kind: 'RATE_LIMIT', why: '临时限流，等一会儿可能恢复', hint: '' }
  }

  // ③ 没拿到 code（老记录）或 code 不认识 → 退回看原文
  if (/insufficient_quota|exceeded your current quota|billing|payment required/i.test(m)) {
    return { account: true, kind: 'QUOTA_BY_TEXT', why: '报错原文显示额度不足', hint: accountHint(m) }
  }
  if (/sign\s*up for free|no credit card required/i.test(m)) {
    return { account: true, kind: 'SIGNUP_BY_TEXT', why: '报错原文要求注册', hint: accountHint(m) }
  }
  if (/已达到\s*\d+\s*小时的使用上限|使用上限|限额将在/i.test(m)) {
    return { account: true, kind: 'LIMIT_BY_TEXT', why: '报错原文显示已达使用上限', hint: accountHint(m) }
  }
  if (/\b40[13]\b/.test(m) && /quota|limit|auth|permission/i.test(m)) {
    return { account: true, kind: 'HTTP40X_BY_TEXT', why: '报错原文含 401/403 且与额度/权限有关', hint: accountHint(m) }
  }

  return { account: false, kind: '', why: '', hint: '' }
}

/** 从报错原文里抄出"什么时候恢复 / 去哪处理"，直接给boss看 */
function accountHint(msg) {
  const s = String(msg || '')
  const bits = []
  const reset = s.match(/限额将在\s*([0-9:：\s]+)\s*重置/)
  if (reset) bits.push('额度将在 ' + reset[1].trim() + ' 重置')
  const url = s.match(/https?:\/\/[^\s"'）)]+/)
  if (url) bits.push('处理入口：' + url[0])
  if (/sign\s*up|register/i.test(s)) bits.push('需要注册账号')
  if (/no credit card/i.test(s)) bits.push('注册免费、不需要信用卡')
  return bits.join('；')
}

/**
 * 从备用链里挑一个「能换的」。
 *
 * @param {Array} fallbacks  备用链（每条 {id, provider, model, label}）
 * @param {Object} ctx
 * @param {Set<string>} [ctx.badIds]      体检坏掉的 id（`provider/model`）
 * @param {string} [ctx.currentId]        这个会话现在用的 id（换掉它没意义）
 * @param {Set<string>} [ctx.usedIds]     本轮已经换过的 id（不回头撞同一家）
 * @returns {{ref:Object|null, why:string}}
 */
export function pickRescueModel(fallbacks, ctx = {}) {
  const list = Array.isArray(fallbacks) ? fallbacks : []
  if (!list.length) return { ref: null, why: '备用链是空的' }
  const badIds = ctx.badIds instanceof Set ? ctx.badIds : new Set()
  const usedIds = ctx.usedIds instanceof Set ? ctx.usedIds : new Set()
  const currentId = String(ctx.currentId || '')
  // 一个模型有两个写法：`provider::model`（配置里的 id）和 `provider/model`（体检表里的 id）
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
    if (keys.indexOf(currentId) >= 0) continue          // 现在就是这个模型，换了也白换
    if (keys.some((k) => usedIds.has(k))) continue      // 本轮试过了
    if (badIds.has(f.provider + '/' + f.model)) continue   // 体检说它是坏的
    return { ref: f, why: '' }
  }
  // 一个都挑不出来 → 说清楚是哪一种「挑不出来」
  const allBad = list.every((f) => !f || !f.model || badIds.has(f.provider + '/' + f.model))
  if (allBad) return { ref: null, why: '备用链上的模型体检全是坏的（等体检恢复再换，不往死模型上撞）' }
  return { ref: null, why: '备用链都试过了（本轮不再重复）' }
}

/**
 * 判出这一轮该复活哪些会话。
 *
 * @param {Array} items 每个会话一条：
 *   { id, status, kind, inner, endAt, openTurn, activityAt, lastHumanAt, attempts, lastActionAt }
 *   · status      'running' / 'idle'（DSH 的 agent.status）
 *   · endAt       最后一轮**收尾**的时刻（毫秒）
 *   · openTurn    true = 有 turn/start 晚于最后一个 turn/end（跑着跑着断了）
 *   · activityAt  会话文件最后写入时刻（毫秒）——判「卡住多久没动静」
 *   · lastHumanAt 最后一次**人发的**消息时刻（0 = 尾巴里没看到，不当作刚用过）
 * @param {number} nowMs
 * @param {Object} [opts]
 *   firstMin=10  nextMin=30  maxAttempts=5  cooldownMin=30  humanQuietMin=10  onlyIdle=true
 * @returns {Array<{id, why, minutes, attempt, openTurn, steer}>}
 */
export function judgeRescue(items, nowMs, opts = {}) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now()
  const maxAttempts = Number.isFinite(opts.maxAttempts) ? opts.maxAttempts : 5
  const cooldownMin = Number.isFinite(opts.cooldownMin) ? opts.cooldownMin : 30
  const humanQuietMin = Number.isFinite(opts.humanQuietMin) ? opts.humanQuietMin : 10
  const onlyIdle = opts.onlyIdle !== false
  const out = []

  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.id) continue
    const id = String(it.id)
    // ② 只碰没人在用的
    if (onlyIdle && String(it.status || '') === 'running') continue
    // ① 手动停 / 正常收尾 / 子任务连带 / 认不准 → 一律不碰
    if (classifyEnd(it.kind, it.inner) !== END_RESCUABLE) continue
    // ⚠️⚠️ 2026-11-29 16:1x 加（boss拍板做第 3 条）：
    //   **账户级故障不救**，直接跳过（由 sweep 记一条"该充值/等重置"的账）。
    //   判据见 judgeAccountFault（优先看 code，其次看原文）。
    //   目的：不再对着"额度用完/要注册"空转 12 次。
    const af = judgeAccountFault(it.code, it.msg, it.kind)
    if (af.account) continue
    // ⚠️⚠️ 2026-12-02 23:3x 加（boss拍板 B 的必修项 · 判据统一）：
    //   **只有"模型侧错误"才救** —— 换了模型能好的才换。
    //   修前：只要收尾是 error/blocked/interrupted 就算可救 ⇒
    //     「脚本不存在」「参数写错」「工具调用失败」这种也被当成可救，
    //     换一次模型白烧一次额度，还会往会话里插一句「继续进行下一步」。
    //   判据复用 isModelSideError（跟执行路由、派发链**同一份**，不另写）。
    //   ⚠️ 不误伤两种情形：
    //     · openTurn（跑着跑着断了、没有收尾）没有报错原文 ⇒ 照旧救（那是"卡住"，不是"报错"）
    //     · 报错原文与错误码都读不到 ⇒ 也照旧救（宁可救，不许因为"看不见原因"就把活扔了）
    {
      const errText = [it.msg, it.code].filter(Boolean).join(' ').trim()
      if (!it.openTurn && errText && !isModelSideError(errText)) {
        // 留给调用方记一笔"为什么没救"，面板/记录里能看到
        if (Array.isArray(opts.skipped)) {
          opts.skipped.push({ id, title: it.title || '', why: '不是模型侧错误（换了模型也一样），不救', msg: errText.slice(0, 120) })
        }
        continue
      }
    }
    const attempts = Number(it.attempts) || 0
    if (attempts >= maxAttempts) continue
    // 刚被人动过（10 分钟内发过话）→ 不算「没人用」
    const humanAt = Number(it.lastHumanAt) || 0
    if (humanAt > 0 && now - humanAt < humanQuietMin * 60000) continue
    // 冷却：上一次换完还不满 30 分钟，不再动
    const lastAct = Number(it.lastActionAt) || 0
    if (lastAct > 0 && now - lastAct < cooldownMin * 60000) continue
    // ② 等够时间没有
    const base = it.openTurn ? Number(it.activityAt) : Number(it.endAt)
    if (!Number.isFinite(base) || base <= 0) continue
    const minutes = Math.round((now - base) / 60000)
    const need = graceMinutes(attempts, opts)
    if (minutes < need) continue
    out.push({
      id,
      why: it.openTurn ? '跑着跑着断了（没有收尾）' : '上一轮是失败收尾',
      minutes,
      attempt: attempts + 1,
      openTurn: !!it.openTurn,
      // 断在半路 → 要插队接管；正常失败收尾 → 排队接着做
      steer: !!it.openTurn,
    })
  }
  return out
}
