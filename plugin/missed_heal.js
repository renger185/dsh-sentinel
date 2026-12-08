/**
 * 「该跑没跑」误报的自愈（2026-10-24）。
 *
 * 单独一个文件的原因：这段逻辑**必须能被自测直接调**（不用把整个插件拉起来）。
 * 病根与口径见 `plugin/index.js` 里 `healMissedStatus()` 的注释，这里只放实现。
 *
 * 规则（只做这一件事，多一件都不做）：
 *   · 只在「这条任务**后来跑成功了**」时调用；
 *   · 只删 `own_problems` 里 `kind = 该跑没跑` 且 `id` 正好是这条的**那一条**；
 *   · `own_missed_today` 与 `bad` 各减删掉的条数（每条漏跑本来各贡献 1）；
 *   · 别的任何问题（Windows 侧异常、别的任务的漏跑）**一律不碰**；
 *   · 文件读不到 / 没有这条 → 返回 0，不报错（自愈失败不该影响任务本身）。
 */
import { readFileSync, writeFileSync } from 'node:fs'

/**
 * @param {string} statusFile 哨兵状态.json 路径
 * @param {string} taskId     任务名（哨兵任务 id）
 * @param {string} nowText    当前时间文本（调用方给，便于测试与统一格式）
 * @returns {number} 撤掉了几条（0 = 本来就没有）
 */
export function healMissedInStatusFile(statusFile, taskId, nowText) {
  const id = String(taskId || '').trim()
  if (!id) return 0
  let st = null
  try {
    st = JSON.parse(readFileSync(statusFile, 'utf8'))
  } catch {
    return 0
  }
  if (!st || !Array.isArray(st.own_problems)) return 0
  const before = st.own_problems.length
  const kept = st.own_problems.filter(
    (p) => !(p && String(p.kind || '') === '该跑没跑' && String(p.id || '') === id),
  )
  const cleared = before - kept.length
  if (!cleared) return 0
  st.own_problems = kept
  st.own_missed_today = Math.max(0, Number(st.own_missed_today || 0) - cleared)
  st.bad = Math.max(0, Number(st.bad || 0) - cleared)
  st.self_healed_at = String(nowText || new Date().toISOString())
  st.self_healed_note = '任务「' + id + '」后来跑成功了，撤掉它的「该跑没跑」误报'
  try {
    writeFileSync(statusFile, JSON.stringify(st, null, 2) + '\n', 'utf8')
  } catch {
    return 0
  }
  return cleared
}
