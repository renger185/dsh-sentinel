/**
 * 哨兵派发心跳看门狗 · 判据自测（2026-12-01）
 * 钉死 decideHeartbeat 纯函数的六条路径：基线 / 告警 / 去重静默 / 恢复 / 正常 / 阈值边界。
 * 跑法：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵派发心跳看门狗自测_20261201.mjs"
 */
import assert from 'node:assert/strict'
import { decideHeartbeat, HEARTBEAT_STALE_MIN, REALERT_MIN } from '../plugin/dispatch_heartbeat_watch.js'

const now = 1_000_000_000_000 // 固定「现在」（毫秒）
let n = 0
const t = (name, cond) => { n++; assert.ok(cond, `失败：${name}`) }

// 1) 冷启动：没状态 + 心跳文件不在 ⇒ 只记基线不报
t('冷启动·文件不在 → baseline', decideHeartbeat(null, {}, now).kind === 'baseline')
t('冷启动·文件不在·空状态 → baseline', decideHeartbeat(null, null, now).kind === 'baseline')
// 2) 冷启动：没状态 + 心跳已超时 ⇒ 仍只记基线（防开机误报）
t('冷启动·超时 → baseline', decideHeartbeat(99, {}, now).kind === 'baseline')

// 3) 见过基线后：文件不在 ⇒ 告警
t('见过后·文件不在 → alert', decideHeartbeat(null, { everSeen: true }, now).kind === 'alert')
// 4) 超时（11 分钟 > 10 分钟阈值）⇒ 告警
t('超时11分 → alert', decideHeartbeat(11, { everSeen: true }, now).kind === 'alert')
// 5) 阈值边界：正好 10 分钟不算超时（> 才算）
t('正好10分 → 不算故障', decideHeartbeat(HEARTBEAT_STALE_MIN, { everSeen: true }, now).kind === 'ok')

// 6) 故障持续中：刚推过（30 分钟前 < 60 分钟重推间隔）⇒ 静默
t('去重·30分前推过 → silent', decideHeartbeat(11, { everSeen: true, alerting: true, lastAlertAtMs: now - 30 * 60000 }, now).kind === 'silent')
// 7) 去重到期：61 分钟前 ⇒ 再推一条
t('去重到期·61分 → alert', decideHeartbeat(11, { everSeen: true, alerting: true, lastAlertAtMs: now - 61 * 60000 }, now).kind === 'alert')

// 8) 恢复：心跳新鲜 + 之前在告警 ⇒ 推恢复
t('恢复 → recover', decideHeartbeat(1, { everSeen: true, alerting: true, lastAlertAtMs: now - 99999 }, now).kind === 'recover')
// 9) 正常：心跳新鲜 + 没在告警 ⇒ ok
t('正常 → ok', decideHeartbeat(0.5, { everSeen: true }, now).kind === 'ok')
t('正常·1分 → ok', decideHeartbeat(1, { everSeen: true }, now).kind === 'ok')

// 10) 常量口径：阈值 10 分钟、重推间隔 60 分钟
t('阈值=10分钟', HEARTBEAT_STALE_MIN === 10)
t('重推间隔=60分钟', REALERT_MIN === 60)

console.log(`自测通过：${n} 条断言全绿`)
