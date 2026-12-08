/**
 * 哨兵系统 · 派发心跳看门狗（插件内半份 · 2026-12-01）
 *
 * 干什么：派发循环每 20 秒刷一次「派发心跳.json」；本模块每约 10 分钟查一次新鲜度，
 *        超过 10 分钟没更新 = 派发循环内部卡死 ⇒ 推企微 p2（去重，恢复也推一条）。
 *
 * 为什么是两半：
 *   · 本半份活在插件进程里 —— 插件活着但派发内部卡死（timer 死了/await 卡住）时它抓得到；
 *     但插件**整个进程死了**它也一起死，抓不到自己死。
 *   · Windows 计划任务半份（scripts\哨兵派发心跳看门狗_20261201.py）活在插件外 ——
 *     插件整个死了它还活着，正好补上这个盲区。
 *   两份共用同一份心跳文件与同一份告警状态文件，判据一致、互不重复（状态里去重）。
 *
 * 口径：管理 · 哨兵系统（配套 11-27~11-30 派发停摆 3 天的静默失效事故）
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { readChannelTable, sendWebhook, CHANNEL_FILES } from './push_channel.js'

/** 心跳超过这么多分钟没更新 = 派发循环死了（派发轮询 20 秒，10 分钟 = 30 倍余量） */
export const HEARTBEAT_STALE_MIN = 10
/** 同一故障每小时最多重推一条，防刷屏 */
export const REALERT_MIN = 60

/** 本地时间格式化（YYYY-MM-DD HH:mm:ss） */
function fmtLocal(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/**
 * 纯函数判据：给定心跳年龄（分钟，null=文件不在/读不出）与告警状态，判该干什么。
 *   kind: 'baseline'（冷启动只记基线不报）/'alert'（推告警）/'silent'（故障持续中未到重推间隔）
 *         /'recover'（恢复了推一条）/'ok'（一切正常）
 * 状态文件字段与 Python 半份**必须同构**：everSeen / alerting / lastAlertAtMs（毫秒时间戳）。
 */
export function decideHeartbeat(ageMin, st, nowMs) {
  const state = st || {}
  const fault = ageMin === null || ageMin > HEARTBEAT_STALE_MIN
  const neverSeen = !state.everSeen
  if (fault && neverSeen) return { kind: 'baseline' }
  if (fault) {
    const last = state.lastAlertAtMs
    const shouldAlert = !state.alerting || !last || (nowMs - last) >= REALERT_MIN * 60000
    return { kind: shouldAlert ? 'alert' : 'silent' }
  }
  if (state.alerting) return { kind: 'recover' }
  return { kind: 'ok' }
}

/**
 * 主入口：读心跳 → 判 → 推 → 写状态。返回 { kind, ageMin, detail, pushed }。
 * push 走 push_channel 的 sendWebhook（p2 档），本模块不自己拼 webhook。
 */
export async function checkDispatchHeartbeat({ selfFile, nowMs = Date.now() }) {
  const root = join(dirname(selfFile), '..')
  const hbPath = join(root, '派发心跳.json')
  const statePath = join(root, '派发心跳告警状态.json')

  let ageMin = null
  let detail = '心跳文件不存在（派发循环可能没起来）'
  if (existsSync(hbPath)) {
    try {
      const hb = JSON.parse(readFileSync(hbPath, 'utf8'))
      if (hb && hb.lastTickMs) {
        ageMin = (nowMs - hb.lastTickMs) / 60000
        detail = `心跳最后更新 ${ageMin.toFixed(1)} 分钟前`
      } else {
        detail = '心跳文件里没有时间戳（格式坏了）'
      }
    } catch {
      detail = '心跳文件读不出来'
    }
  }

  let st = {}
  try { st = JSON.parse(readFileSync(statePath, 'utf8')) || {} } catch { /* 首次运行无状态 */ }

  const d = decideHeartbeat(ageMin, st, nowMs)
  let pushed = false

  if (d.kind === 'alert') {
    const table = readChannelTable(undefined, CHANNEL_FILES)
    const url = table && table.p2
    if (url) {
      await sendWebhook(url, '哨兵告警·派发心跳',
        `【哨兵告警·派发心跳】${detail}\n` +
        `⇒ 派发循环疑似停了/死了（心跳应每 20 秒刷一次，${HEARTBEAT_STALE_MIN} 分钟没更新即判故障）。\n` +
        `该到点的任务没人派，去面板看「哨兵任务」最近运行时间是否集体不动。\n` +
        `时间：${fmtLocal(nowMs)}`)
      pushed = true
    }
    st = { everSeen: true, alerting: true, lastAlertAtMs: nowMs }
  } else if (d.kind === 'recover') {
    const table = readChannelTable(undefined, CHANNEL_FILES)
    const url = table && table.p2
    if (url) {
      await sendWebhook(url, '哨兵恢复·派发心跳',
        `【哨兵恢复】派发心跳已恢复刷新（${detail}）。刚才是派发循环停了，现已恢复。时间：${fmtLocal(nowMs)}`)
      pushed = true
    }
    st = { everSeen: true, alerting: false, lastAlertAtMs: null }
  } else if (d.kind === 'baseline') {
    st = { everSeen: true }  // 冷启动基线：从下一轮起，文件还不在/还超时 = 真故障
  }

  try { writeFileSync(statePath, JSON.stringify(st, null, 2), 'utf8') } catch { /* 状态写失败不影响判定结果返回 */ }

  return { kind: d.kind, ageMin, detail, pushed }
}
