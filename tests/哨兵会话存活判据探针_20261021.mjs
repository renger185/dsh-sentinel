/**
 * 哨兵系统 · 会话存活判据探针（2026-10-21）
 *
 * 干什么：boss说「在'历史完成'里面，已经删除掉的会话，你也要考虑同步把它剔除」。
 *   「删掉了」到底对应 DSH 哪个状态？**归档**？**真删**？**只是不在活表里**？
 *   —— 三种状态对应三种判据，**判错就会误删还能用的记录**。
 *   所以先探清楚，不猜。
 *
 * 怎么跑：node 本文件（纯只读，只打 DSH 的接口和磁盘）
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.USERPROFILE
const B = 'http://127.0.0.1:52573/api/sentinel'

const j = JSON.parse(await (await fetch(B + '/probe')).text())
const o = j.out || {}

// 哨兵流水里记的 sessionId
const tasks = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8'))
const flow = []
for (const t of tasks.items || []) {
  for (const r of t.runs || []) if (r.sessionId) flow.push({ sid: r.sessionId, task: t.title, at: r.at })
}

// DSH 工作区登记表
const ws = JSON.parse(readFileSync(join(HOME, '.dsh', 'storages', 'workspace.json'), 'utf8'))
const archived = new Set(ws.global?.archivedSessionIds || [])
const inWs = new Set()
for (const x of Object.values(ws.tables?.workspaces || {})) for (const s of x.sessionIds || []) inWs.add(s)

// 磁盘会话目录
const fs = await import('node:fs')
const path = await import('node:path')
const sessDir = join(HOME, '.dsh', 'sessions')
const onDisk = new Set()
for (const wsDir of fs.readdirSync(sessDir)) {
  const d = path.join(sessDir, wsDir)
  try { if (!fs.statSync(d).isDirectory()) continue } catch { continue }
  for (const sid of fs.readdirSync(d)) onDisk.add(sid)
}

console.log('=== 三个来源的规模 ===')
console.log('  哨兵流水里的 sessionId : ' + flow.length)
console.log('  DSH 工作区登记表里的会话: ' + inWs.size)
console.log('  其中被归档的          : ' + archived.size)
console.log('  磁盘会话目录里的      : ' + onDisk.size)
console.log('  sessionPersistence    : ' + (o['sessionPersistence.list']?.length ?? '?'))
console.log('  sessionQuery          : ' + (o['sessionQuery.listSessions']?.length ?? '?'))
console.log('  sessions.list（活的） : ' + (o['sessions.list']?.length ?? '?'))
console.log('')

console.log('=== 逐条看哨兵流水里那 22 条的状态 ===')
console.log('会话'.padEnd(42) + '在活表  在工作区  已归档  在磁盘')
const stat = { live: 0, ws: 0, arch: 0, disk: 0, neither: 0 }
for (const f of flow) {
  const live = (o['sessions.list']?.length ?? 0) > 0 ? '?' : '?'
  console.log(f.sid.padEnd(42)
    + String(inWs.has(f.sid) ? '是' : '否').padEnd(8)
    + String(inWs.has(f.sid) ? '是' : '否').padEnd(9)
    + String(archived.has(f.sid) ? '是' : '否').padEnd(8)
    + String(onDisk.has(f.sid) ? '是' : '否'))
  if (inWs.has(f.sid)) stat.ws++
  if (archived.has(f.sid)) stat.arch++
  if (onDisk.has(f.sid)) stat.disk++
  if (!inWs.has(f.sid) && !onDisk.has(f.sid)) stat.neither++
}
console.log('')
console.log('统计：在工作区 ' + stat.ws + ' ／ 已归档 ' + stat.arch + ' ／ 在磁盘 ' + stat.disk + ' ／ 两边都没有 ' + stat.neither)
console.log('')
console.log('=== 结论 ===')
console.log('「不在工作区登记表」= ' + (flow.length - stat.ws) + ' 条（这批就是boss说的"删掉了的"？）')
console.log('「磁盘上还在不在」  = ' + (flow.length - stat.disk) + ' 条真的没了')
console.log('')
console.log('⚠️ 判据要用哪个，看这组数：')
console.log('  · 用「不在工作区登记表」判 → 剔 ' + (flow.length - stat.ws) + ' 条（但那些在磁盘上还在，还能打开）')
console.log('  · 用「磁盘上不在」判    → 剔 ' + (flow.length - stat.disk) + ' 条（真没了的）')
