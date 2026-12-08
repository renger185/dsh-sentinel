/**
 * 哨兵 · 3 条待定任务 · 查会话里模型到底调没调工具（2026-10-21 15:05）
 *
 * 为什么还要查这一层：
 *   「产物足迹」是**结果**判据，但有 3 条任务的结果看不出来：
 *     ① 夜间·知识库增量同步 02:16 —— 产物被 09:24 那次覆盖了，看不出 02:16 那次
 *     ② 备份治理 04:01 —— **只删不产**，今天没有可删的（只剩 5 个），跑了但没痕迹
 *     ③ 晨报·0750 08:31 —— 产物被 11:35 那次覆盖了
 *   → 查**会话投影**（模型有没有真调工具、有没有真回复）—— 这是「过程」判据。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.USERPROFILE
const DIR = join(HOME, '.dsh', 'storages', 'session_projcache', 'sessions')

const TARGETS = [
  ['夜间·知识库增量同步', 'sentinel-task-1792518176861-y7xies'],
  ['备份治理', 'sentinel-task-1792526418395-e86ubl'],
  ['晨报·0750', 'sentinel-task-1792540207607-xclzhl'],
]

function readProj(sid) {
  try {
    const j = JSON.parse(readFileSync(join(DIR, sid + '.json'), 'utf8'))
    const rec = j.record || {}
    const rows = rec.rows || {}
    const tu = (rows.turnOutline || {}).val
    const turns = (tu && Array.isArray(tu.turns)) ? tu.turns : []
    const stats = (rows.sessionStats || {}).val || {}
    const usage = (rows.tokenUsage || {}).val || {}
    return {
      turns: turns.length,
      answered: turns.filter((t) => String(t.response || '').trim().length > 0).length,
      toolMs: Number(stats.toolMs || 0),
      steps: Number(stats.steps || 0),
      llmMs: Number(stats.llmMs || 0),
      tokens: ((usage.totals || {}).outputTokens || 0) + ((usage.totals || {}).uncachedInputTokens || 0),
    }
  } catch (e) {
    return null
  }
}

console.log('任务'.padEnd(22) + '轮次  有回复  工具耗时ms  步数  产出token  判定')
console.log('-'.repeat(92))
for (const [name, sid] of TARGETS) {
  const p = readProj(sid)
  if (!p) { console.log(name.padEnd(22) + '（会话投影读不到）'); continue }
  // 判据：① 有回复 ② 工具真跑过（toolMs>0 或 steps>turns）→ 才是真干了
  const didWork = p.answered > 0 && (p.toolMs > 0 || p.steps > p.turns)
  console.log(name.padEnd(22)
    + String(p.turns).padEnd(6)
    + String(p.answered).padEnd(7)
    + String(p.toolMs).padEnd(10)
    + String(p.steps).padEnd(7)
    + String(p.tokens).padEnd(11)
    + (didWork ? '✅ 干了活' : '❌ 疑似只说没做'))
}
console.log('')
console.log('判据来源：会话投影的 turnOutline（有轮次/回复）＋ sessionStats（toolMs 工具耗时、steps 步数）')
console.log('· toolMs>0 或 steps>轮数 → 模型**真调了工具**（跑脚本了）')
console.log('· 光有回复、没工具痕迹 → 「只说没做」（10-21 踩过的假绿）')
