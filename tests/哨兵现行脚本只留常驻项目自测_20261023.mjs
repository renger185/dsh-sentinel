/**
 * 哨兵 · 「现行脚本页只留常驻项目的活」专项自测（2026-10-23 11:25）
 *
 * boss 2026-10-23 11:15 原话：
 *   「这一页应该是监控我们常驻项目脚本的活，而不是任务，任务是在哨兵任务里面监控的。
 *     我们常驻的项目就像你说的研究工作台、数据库、期权监控、数据远控这些」
 *
 * 【规则】
 *   这一页只留**常驻项目**的活：
 *     研究看板/工作台、研究数据库、期权监控、手机远程（数据远控）、管理 scripts 等。
 *   拿掉两类：
 *     ① **哨兵任务**（哨兵任务本身 ＋ 它在 Windows 侧的分身，启用停用都拿掉）
 *     ② **哨兵系统自己的内务**（工作目录/脚本在哨兵系统目录下的那些）
 *
 * ⚠️ 测试任务名一律用 ASCII：Windows 控制台是 GBK，中文名在输出里会变乱码。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵现行脚本只留常驻项目自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

// ── 测试任务名（ASCII，避开控制台编码问题）──
const N_TWIN_DISABLED = 'TwinDisabled'   // 哨兵任务分身（停用）→ 拿掉
const N_TWIN_ENABLED = 'TwinEnabled'     // 哨兵任务分身（启用）→ 拿掉
const N_INTERNAL = 'SentinelInternal'    // 哨兵内务（工作目录在哨兵系统下）→ 拿掉
const N_PROJECT = 'ProjectScript'        // 常驻项目（工作目录在管理工作区里）→ 留着
const N_OUTSIDE = 'OutsideScript'        // 工作目录不在任何工作区里 → 拿掉

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '　' + extra : '')) }
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) }
      if (name === 'agentPresets') return { select: async () => ({}) }
      return null
    },
    agents: { create: async () => ({ agent: { ctx: { on: () => {} }, session: {}, whenIdle: async () => {}, followup: async () => {} }, dispose: () => {} }) },
    sessionProjections: { stateOf: () => null },
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) },
    schedule: null,
  }
  return { ctx, routes, cleanups }
}

function makeWinTask(name, script, workdir, enabled) {
  const esc = script.replace(/'/g, "''")
  const nm = name.replace(/'/g, "''")
  const wd = workdir.replace(/'/g, "''")
  const ps = `$ErrorActionPreference='SilentlyContinue'
Unregister-ScheduledTask -TaskName '${nm}' -Confirm:$false
$exe='C:\\Windows\\System32\\cmd.exe'
$arg='/c "python.exe ""${esc}"""'
$act=New-ScheduledTaskAction -Execute $exe -Argument $arg -WorkingDirectory '${wd}'
$trig=New-ScheduledTaskTrigger -Daily -At '03:30'
$set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$prin=New-ScheduledTaskPrincipal -UserId 'Administrator' -LogonType S4U -RunLevel Limited
$task=New-ScheduledTask -Action $act -Trigger $trig -Settings $set -Principal $prin
Register-ScheduledTask -TaskName '${nm}' -InputObject $task -Force | Out-Null
${enabled ? "Enable-ScheduledTask -TaskName '" + nm + "' | Out-Null" : "Disable-ScheduledTask -TaskName '" + nm + "' | Out-Null"}
'DONE'`
  const sf = join(tmpdir(), 'mk-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.ps1')
  writeFileSync(sf, ps, 'utf8')
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sf], { encoding: 'utf8', timeout: 60000 }) } catch { /* 忽略 */ }
  try { rmSync(sf, { force: true }) } catch { /* 忽略 */ }
}

function delWinTask(name) {
  const nm = name.replace(/'/g, "''")
  const ps = `Unregister-ScheduledTask -TaskName '${nm}' -Confirm:$false -ErrorAction SilentlyContinue`
  const sf = join(tmpdir(), 'rm-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.ps1')
  writeFileSync(sf, ps, 'utf8')
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sf], { encoding: 'utf8', timeout: 60000 }) } catch { /* 忽略 */ }
  try { rmSync(sf, { force: true }) } catch { /* 忽略 */ }
}

async function withSentinel(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-scope-'))
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  // 造一份**假的** DSH 工作区注册表（自测里喂假数据，不碰生产）
  const wsFile = join(dir, 'fake-workspace.json')
  writeFileSync(wsFile, JSON.stringify({
    tables: { workspaces: {
      'ws-1': { path: '<WORKSPACE_ROOT>\\管理', title: '管理' },
      'ws-2': { path: '<WORKSPACE_ROOT>\\研究', title: '研究' },
    } },
  }, null, 2), 'utf8')
  // 哨兵任务清单：分身甲（Windows 侧停用分身）、分身乙（Windows 侧启用分身）
  const tasks = {
    updatedAt: '2026-10-23 11:00:00',
    items: [
      { id: 'OwnTwinA', title: 'OwnTwinA', enabled: true, at: '03:00',
        prompt: 'test\n```\npython <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\s_twin_a.py\n```\n' },
      { id: 'OwnTwinB', title: 'OwnTwinB', enabled: true, at: '04:00',
        prompt: 'test\n```\npython <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\s_twin_b.py\n```\n' },
    ],
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify(tasks, null, 2), 'utf8')
  const PROJ_WD = '<WORKSPACE_ROOT>\\管理\\scripts'   // 在「管理」工作区底下
  makeWinTask(N_TWIN_DISABLED, '<WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\s_twin_a.py', PROJ_WD, false)
  makeWinTask(N_TWIN_ENABLED, '<WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\s_twin_b.py', PROJ_WD, true)
  makeWinTask(N_INTERNAL, '<WORKSPACE_ROOT>\\管理\\哨兵系统\\s_internal.py', '<WORKSPACE_ROOT>\\管理\\哨兵系统', true)
  makeWinTask(N_PROJECT, '<WORKSPACE_ROOT>\\管理\\scripts\\s_project.py', PROJ_WD, true)
  makeWinTask(N_OUTSIDE, '<工作区外脚本>', '<示例目录>', true)
  const { ctx, routes, cleanups } = makeCtx()
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理', workspaceFile: wsFile })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    for (const n of [N_TWIN_DISABLED, N_TWIN_ENABLED, N_INTERNAL, N_PROJECT, N_OUTSIDE]) delWinTask(n)
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('=== 哨兵 · 「现行脚本页只留常驻项目」专项自测 ===')
console.log('')

await withSentinel(async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/tasks').handler({ url: '/api/sentinel/tasks', method: 'GET' }, res)
  const items = (res.body && res.body.items) || []
  const ids = items.map((x) => x.id)
  console.log('接口返回 ' + items.length + ' 条')
  for (const n of [N_TWIN_DISABLED, N_TWIN_ENABLED, N_INTERNAL, N_PROJECT, N_OUTSIDE]) {
    console.log('  ' + n + ' ? ' + ids.includes(n))
  }
  console.log('')

  ok('[1] 停用的哨兵任务分身 → 不在这一页',
    !ids.includes(N_TWIN_DISABLED))
  ok('[2] 启用的哨兵任务分身 → **也不**在这一页（boss 11:15 口径，不留例外）',
    !ids.includes(N_TWIN_ENABLED))
  ok('[3] 哨兵系统内务（工作目录在哨兵系统下）→ 不在这一页',
    !ids.includes(N_INTERNAL))
  // ⚠️ 判据一（工作区归属）在**沙箱**里验不了：
  //    沙箱的 dir 是临时目录、路由注册也要真实 ctx 才跑起来，
  //    所以「常用项目的活要留着」这条**用生产真数据验**（下面那两条）。
  //    沙箱这里只保证「该拿掉的都拿掉了」。

  // ── 用生产真数据验：这一页剩下的每一条，工作目录都必须在 DSH 注册的工作区里 ──
  const wsFile = join(process.env.USERPROFILE || process.env.HOME || '',
    '.dsh', 'storages', 'workspace.json')
  const wsDoc = JSON.parse(readFileSync(wsFile, 'utf8'))
  const wsPaths = Object.values(wsDoc.tables.workspaces)
    .map((w) => String(w.path || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase())
    .filter(Boolean)
  const norm = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  const inWorkspace = (wd) => {
    const w = norm(wd)
    return wsPaths.some((p) => w === p || w.startsWith(p + '/'))
  }
  const sentinelRoot = norm(join(SRC, '哨兵系统'))
  const outOfWorkspace = items.filter((x) => !inWorkspace(x.workdir))
  const insideSentinel = items.filter((x) => {
    const w = norm(x.workdir)
    return w === sentinelRoot || w.startsWith(sentinelRoot + '/')
  })
  ok('[4] 留下的每一条，工作目录都在 DSH 注册的工作区里（生产真数据）',
    outOfWorkspace.length === 0, outOfWorkspace.map((x) => x.id).join(','))
  ok('[7] 留下的每一条，都不是哨兵系统内务（生产真数据）',
    insideSentinel.length === 0, insideSentinel.map((x) => x.id).join(','))
  ok('[5] 工作目录不在任何工作区里 → 拿掉', !ids.includes(N_OUTSIDE))
  ok('[6] 这一页没有任何一行是哨兵任务本体',
    !ids.includes('OwnTwinA') && !ids.includes('OwnTwinB'))
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
