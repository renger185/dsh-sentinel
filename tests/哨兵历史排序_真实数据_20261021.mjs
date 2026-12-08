/**
 * 哨兵系统 · 「历史完成」排序 · 用真实生产数据验（2026-10-21）
 *
 * 干什么：把生产的 哨兵任务.json / 哨兵已读.json **复制**到临时目录（生产一字节不动），
 *        起插件问真接口，看真实那 13 条记录排成什么样。
 *
 * ⚠️ 只读生产、只写临时目录；跑完即删。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵历史排序_真实数据_20261021.mjs"
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

const dir = mkdtempSync(join(tmpdir(), 'sentinel_real_'))
for (const f of ['run_custom_task.py', 'sentinel_holidays.py']) {
  copyFileSync(join(SRC, f), join(dir, f))
}
copyFileSync(join(SRC, '哨兵任务.json'), join(dir, '哨兵任务.json'))
if (existsSync(join(SRC, '哨兵已读.json'))) {
  copyFileSync(join(SRC, '哨兵已读.json'), join(dir, '哨兵已读.json'))
} else {
  writeFileSync(join(dir, '哨兵已读.json'), JSON.stringify({ runs: [] }, null, 2), 'utf8')
}
writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
mkdirSync(join(dir, '任务配置'), { recursive: true })
const calFile = join(dir, 'a_share_calendar.json')
writeFileSync(calFile, JSON.stringify({ source: '测试源', trade_dates: [] }), 'utf8')

const routes = new Map()
const cleanups = []
const ctx = {
  webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
  get() { return null }, agents: {}, sessionProjections: {},
  agentDefaultModel: { currentSelection: () => null }, schedule: null,
}
const { apply } = await import(pathToFileURL(PLUGIN).href)
apply(ctx, { dir, python: PYTHON, calendarFile: calFile, taskCwd: '<WORKSPACE_ROOT>/管理' })

try {
  const route = routes.get('/api/sentinel/own-history')
  const res = { code: 0, body: null }
  res.writeHead = (c) => { res.code = c }
  res.end = (s) => { res.body = s ? JSON.parse(s) : null }
  await route.handler({ url: '/api/sentinel/own-history?days=7' }, res)

  const rows = (res.body && res.body.rows) || []
  console.log('真实数据 ' + rows.length + ' 条，排出来是这样：')
  console.log('')
  console.log('  位置  状态            完成时间             任务')
  rows.forEach((r, i) => {
    const g = (!r.ok || r.taskError) ? '异常' : (r.seen ? '已看' : '未看')
    console.log('  ' + String(i + 1).padStart(3) + '   ' + g.padEnd(4) + '（' +
      (r.ok ? '跑通' : '失败') + '）  ' + r.at + '  ' + r.title)
  })

  // 判据 1：异常全在最上面（连续的一段），且排在未看/已看之前
  const firstNonBad = rows.findIndex((r) => r.ok && !r.taskError)
  const badCount = rows.filter((r) => !r.ok || r.taskError).length
  const badAllFirst = firstNonBad === -1 || rows.slice(0, badCount).every((r) => !r.ok || r.taskError)
  console.log('')
  console.log((badAllFirst ? '✅' : '❌') + ' 异常（' + badCount + ' 条）都排在最上面')

  // 判据 2：异常层内部按时间倒序
  const badAt = rows.slice(0, badCount).map((r) => r.at)
  const badSorted = badAt.every((v, i) => i === 0 || badAt[i - 1] >= v)
  console.log((badSorted ? '✅' : '❌') + ' 异常层内部按时间倒序（新的在上）')

  // 判据 3：非异常层内部按时间倒序
  const restAt = rows.slice(badCount).map((r) => r.at)
  const restSorted = restAt.every((v, i) => i === 0 || restAt[i - 1] >= v)
  console.log((restSorted ? '✅' : '❌') + ' 其余层内部按时间倒序（新的在上）')

  // 判据 4：已看的一定在未看后面
  const seenIdx = rows.map((r, i) => (r.seen ? i : -1)).filter((i) => i >= 0)
  const unreadIdx = rows.map((r, i) => (!r.seen && r.ok && !r.taskError ? i : -1)).filter((i) => i >= 0)
  const seenAfter = !seenIdx.length || !unreadIdx.length
    || Math.max(...seenIdx) > Math.min(...unreadIdx)
  console.log((seenAfter ? '✅' : '❌') + ' 已看的排在未看的后面（看完就沉下去）')
  console.log('   已看 ' + seenIdx.length + ' 条 / 未看 ' + unreadIdx.length + ' 条')
} finally {
  for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
  rmSync(dir, { recursive: true, force: true })
}
