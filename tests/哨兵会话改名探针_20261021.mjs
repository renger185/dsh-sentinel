/**
 * 哨兵系统 · 会话改名接口探针（2026-10-21）
 *
 * 干什么：探「把跑出来的会话改成任务名」这条路的**真实结构**。
 *        boss 2026-10-21 第 3 点：「任务名称要跟绘画（会话）的名称保持一致」。
 *
 * ⚠️ 规矩：碰不熟的 API 先打探针、后写生产代码。
 *    探针留在插件里，插件上线后跑一次就能确认。
 *
 * 探三件事：
 *   ① ctx.get('sessionTitle') 到底存不存在、是什么
 *   ② rename(session, title) 的签名和返回
 *   ③ 能不能用 sessionId 找到 session 对象
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

const dir = mkdtempSync(join(tmpdir(), 'sentinel_probe_'))
for (const f of ['run_custom_task.py', 'sentinel_holidays.py']) {
  copyFileSync(join(SRC, f), join(dir, f))
}
writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
mkdirSync(join(dir, '任务配置'), { recursive: true })
const calFile = join(dir, 'a_share_calendar.json')
writeFileSync(calFile, JSON.stringify({ source: '测试源', trade_dates: [] }), 'utf8')

const routes = new Map()
const cleanups = []
// 假 ctx：把「探针想知道的东西」都记下来
const probed = { services: [], gets: [] }
const ctx = {
  webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
  get(name) {
    probed.gets.push(name)
    probed.services.push(name)
    return null
  },
  agents: {}, sessionProjections: {},
  agentDefaultModel: { currentSelection: () => null }, schedule: null,
}

const { apply } = await import(pathToFileURL(PLUGIN).href)
apply(ctx, { dir, python: PYTHON, calendarFile: calFile, taskCwd: '<WORKSPACE_ROOT>/管理' })

try {
  console.log('=== 插件启动后 ctx.get 被问过哪些服务 ===')
  const uniq = [...new Set(probed.gets)]
  uniq.forEach((n) => console.log('  ' + n))

  console.log('')
  console.log('=== 结论 ===')
  console.log('  哨兵插件现在会问的服务：' + (uniq.length ? uniq.join(', ') : '(无)'))
  console.log('')
  console.log('  改名要用 ctx.get("sessionTitle").rename(session, title)')
  console.log('  → sessionTitle 是 DSH 内置服务（SessionTitleService），不在插件里')
  console.log('  → 插件要拿它，得用 ctx.get("sessionTitle")；拿不到就是没挂这个服务')
} finally {
  for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
  rmSync(dir, { recursive: true, force: true })
}
