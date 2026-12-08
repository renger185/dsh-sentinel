/**
 * 哨兵任务的「红 / 不红」判定（2026-10-24 重构，按boss口径）。
 *
 * boss原话（2026-10-24 10:22，两次强调）：
 *   「为什么是在任务中跟跑成功的时候撤掉，而不是在任务中断的时候预警呢？
 *    对，应该是**任务中断超过 30 分钟以上才预警**；
 *    如果说任务继续恢复了，那就不应该再报红灯了。
 *    所以说你从逻辑上面的话，应该是判断就出现了漏洞跟问题。」
 *
 * 【口径（就这一条，好懂）】
 *   红灯 = 这条任务**该干没干、或干到一半停住，超过 30 分钟还没恢复**。
 *   一旦恢复（跑完了 / 又在动了）⇒ **自动不红**（每 10 秒重算一次，不靠"事后撤掉"；
 *   2026-10-26 15:3x boss拍板：30 秒 → 10 秒，前端 client.js POLL_MS=10000 已同步）。
 *
 * 【两种"中断"】
 *   ① 没跑起来：到点超 30 分钟了，今天既没跑完、也不在跑。
 *   ② 卡住：正在跑，但**连续 30 分钟没有任何动静**（会话日志不再增长）。
 *      ⚠️ 光看"跑了多久"不行 —— 实测有正常长任务：夜间做梦 51 分钟、
 *         交易日历年度续期 42 分钟、定时任务存活巡检 33 分钟。
 *         它们一直在动，不该红。所以判"静默多久"，不判"总时长"。
 *
 * 【为什么放在纯函数里】
 *   这段逻辑最容易错（今天已经错一次：把"正在跑"当"没跑"，全机红了一上午）。
 *   抽出来才能拿假数据把每种情况都钉死（见 tests\哨兵红灯判据自测_20261024.mjs）。
 */

/** 'yyyy-MM-dd HH:mm:ss' → 毫秒（本地时区）；解析不了返回 NaN */
function parseLocal(s) {
  const t = Date.parse(String(s || '').replace(' ', 'T'))
  return Number.isFinite(t) ? t : NaN
}

/** 本地日期串 'yyyy-MM-dd' */
function dateStr(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

/** 'HH:mm' → 当天第几分钟；不合法返回 NaN */
function hm2min(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return NaN
  const h = Number(m[1]); const mi = Number(m[2])
  if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return NaN
  return h * 60 + mi
}

/**
 * 判出「该报红灯」的哨兵任务。
 *
 * @param {Array} tasks 哨兵任务.json 的 items
 * @param {number} nowMs 当前毫秒
 * @param {Object} [opts]
 * @param {number} [opts.graceMin=30]   到点后宽限多少分钟才判「没跑起来」
 * @param {number} [opts.silentMin=30]  正在跑的任务静默多少分钟才判「卡住」
 * @param {(t:Object)=>number} [opts.lastActivityOf] 取这条任务当前那次会话的最后活动时间（毫秒）
 * @returns {Array<{id:string, kind:string, minutes:number, detail:string}>}
 */
export function judgeSentinelRed(tasks, nowMs, opts = {}) {
  const graceMin = Number.isFinite(opts.graceMin) ? opts.graceMin : 30
  const silentMin = Number.isFinite(opts.silentMin) ? opts.silentMin : 30
  const lastActivityOf = typeof opts.lastActivityOf === 'function' ? opts.lastActivityOf : null
  const now = Number.isFinite(nowMs) ? nowMs : Date.now()
  const today = dateStr(now)
  const nowMin = new Date(now).getHours() * 60 + new Date(now).getMinutes()
  const out = []

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || !t.id) continue
    if (t.enabled === false) continue
    const id = String(t.id)
    const running = t.running === true

    // ── ⚠️ 2026-11-11 新增：**非「每天」的日期模式不按「每天该跑」判红灯** ─────────
    //   病根（boss 2026-11-11 20:0x 报「重启了还是亮红灯」）：
    //     一次性 / 指定某一天的任务（mode=once / ondate）**runKind 也标着 daily**，
    //     下面那段「① 没跑起来」只看 runKind ⇒ 把「定在 2026-11-20 才跑」的一次性任务
    //     当成「每天 09:00 该跑」，今天没跑就报「没跑起来」染红灯（误报提前 9 天）。
    //   修法：日期模式不是 daily 的，一律不进「没跑起来」那道判据：
    //     · once   = 只跑一次，跑不跑由 onceDate 闸门管，不该天天盯 ⇒ 跳过
    //     · ondate = 指定某一天，只有那一天才算「该跑」，其它日子跳过
    //     · weekly/monthly/lunar/trade/holiday 等本就不是每天，runKind 也不是 daily，
    //       原本就会被下面 `kind !== 'daily'` 挡住，这里再挡一道更稳（双保险）。
    const _mode = String(t.mode || 'daily')
    if (_mode === 'once') continue
    if (_mode === 'ondate') {
      const want = String(t.onDate || '').trim()
      if (!want || want !== today) continue   // 今天不是指定的那一天 ⇒ 正常，不算中断
    }

    // ── ② 正在跑：看「静默多久」，不看「跑了多久」─────────────────
    if (running) {
      const since = parseLocal(t.runningSince)
      let act = NaN
      if (lastActivityOf) {
        try { act = Number(lastActivityOf(t)) } catch { act = NaN }
      }
      const base = Math.max(
        Number.isFinite(act) ? act : 0,
        Number.isFinite(since) ? since : 0,
      )
      if (!Number.isFinite(base) || base <= 0) continue   // 啥都不知道 → 不报（宁可漏报不误报）
      const silent = Math.round((now - base) / 60000)
      if (silent >= silentMin) {
        out.push({
          id, kind: '中断（卡住）', minutes: silent,
          detail: '正在跑，但已经 ' + silent + ' 分钟没有任何动静（超过 ' + silentMin + ' 分钟判中断）',
        })
      }
      continue   // 在跑就不再按「没跑起来」判
    }

    // ── ① 没跑起来：只看「每天型」，到点超过宽限还没跑完 ────────────
    const kind = String(t.runKind || 'daily')
    if (kind !== 'daily') continue
    const at = hm2min(t.at)
    if (!Number.isFinite(at)) continue
    const lateMin = nowMin - at
    if (lateMin < graceMin) continue                      // 还没到宽限线
    if (String(t.lastRunDate || '') === today) continue    // 今天已经跑完了 → 恢复
    // 闸门说过「今天不跑」（交易日/节假日/周五…）→ 正常跳过，不算中断
    const slotKey = today + ' ' + String(t.at || '').trim()
    if (String(t.lastSkipSlot || '') === slotKey) continue
    out.push({
      id, kind: '没跑起来', minutes: lateMin,
      detail: '到点 ' + String(t.at || '') + '，已经过了 ' + lateMin + ' 分钟还没跑（超过 ' + graceMin + ' 分钟判中断）',
    })
  }
  return out
}
