/**
 * 哨兵 · 「现行脚本页不许有哨兵任务」专项自测（2026-10-23 01:25）
 *
 * boss 2026-10-23 01:03 原话：
 *   「按照我们之前的观点，哨兵任务是不应该出现在线性脚本里面的，
 *     那你现在一个任务同时出现两个里面。因为线性脚本主要是帮我们盯现在正在运行的脚本的，
 *     所以明显这是一个 bug。上次我们就说了，不知道你为什么还是没找到问题。」
 *
 * 【规则】
 *   ① 已停用的哨兵任务分身 → **从「现行脚本」页彻底拿掉**（它不在跑，且跟哨兵侧重名）
 *   ② 被启用的分身 → **必须显示**，并标成「双跑风险」（它真的在跑，且两边撞车）
 *      —— 藏起来才是真危险（boss治过的「假绿」）
 *
 * ⚠️ 测试任务名**一律用 ASCII**：Windows 控制台是 GBK，
 *    中文名在输出里会变成乱码 ⇒ 拿乱码去比对必然失败（不是逻辑问题）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵现行脚本不含哨兵任务自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

// ── 测试用的任务名（全部 ASCII，避开控制台编码问题）──
const N_TWIN_OFF = 'TwinDisabled'   // 已停用的分身
const N_TWIN_ON = 'TwinEnabled'     // 启用的分身（双跑风险）
const N_REAL = 'RealScript'         // 真脚本
const N_OWN = 'OwnTaskOnly'         // 只有哨兵侧、Windows 侧没有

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

function makeWinTask(name, script, enabled, workdir) {
  const esc = script.replace(/'/g, "''")
  const nm = name.replace(/'/g, "''")
  // ⚠️ 2026-10-24 15:02 补：**必须设工作目录**。
  //   后端「现行脚本」页的判据（boss 10-23 11:15 口径）：
  //   「工作目录在 DSH 注册的工作区里」⇒ 常用项目 ⇒ 留；没有工作目录 ⇒ 拿掉。
  //   ⇒ 原来这个测试造的任务**没设工作目录** ⇒ 连"真脚本"都被判掉
  //     ⇒ 断言「真脚本还在」失败（**是测试造数据不完整，不是后端坏了**）。
  const wd = String(workdir || '<WORKSPACE_ROOT>\\管理').replace(/'/g, "''")
  // ⚠️ 2026-10-24 15:20：python 用**完整路径**（跟生产任务一致）。
  //   生产里的任务命令行是 `<PYTHON_EXE> "脚本"`；
  //   原来测试写的是裸 `python.exe` ⇒ 路径判据/脚本名抽取都跟真任务不一样。
  const py = '<PY_INSTALL>\\python.exe'
  const ps = `$ErrorActionPreference='SilentlyContinue'
Unregister-ScheduledTask -TaskName '${nm}' -Confirm:$false
$exe='C:\\Windows\\System32\\cmd.exe'
$arg='/c ""${py} ""${esc}"""'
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
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-filter-'))
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  // ⚠️ 2026-10-24 15:10 补：**造一份工作区表**。
  //   后端「现行脚本」页的判据（boss 10-23 11:15 口径）：
  //   「**工作目录在 DSH 注册的工作区里**」⇒ 常用项目 ⇒ 留。
  //   而 `listWorkspaces()` 读的是 `config.workspaceFile`（默认 `~/.dsh/storages/workspace.json`）
  //   ⇒ **测试环境里读不到真实工作区表**（测试用的是 mock ctx）
  //   ⇒ 兜底只加「哨兵系统目录」⇒ 造的「真脚本」（工作目录 `<WORKSPACE_ROOT>\管理`）被过滤掉
  //   ⇒ 断言「真脚本还在」失败（**是测试环境缺依赖，不是后端坏了**）。
  //   ⇒ 这里显式造一份，登记「管理」工作区。
  const wsFile = join(dir, 'workspace.json')
  writeFileSync(wsFile, JSON.stringify({
    tables: {
      workspaces: {
        'ws-test-zongwu': { path: '<WORKSPACE_ROOT>\\管理', title: '管理' },
      },
    },
  }, null, 2), 'utf8')
  // 哨兵任务清单：① 分身甲（Windows 侧有停用分身）② 分身乙（Windows 侧有启用分身）③ 只有哨兵侧的一条
  // ⚠️ 脚本路径跟 Windows 侧**一致**（都在 `<WORKSPACE_ROOT>\管理\tests\`）——
  //   `detectTwin` 靠「跑的是同一个脚本」判分身，路径不一致就认不出来了。
  //   ⚠️ 且**不能放在哨兵系统目录下**（那是「哨兵内务」，会被这一页拿掉）。
  const SCRIPT_DIR = '<WORKSPACE_ROOT>\\管理\\tests'
  const tasks = {
    updatedAt: '2026-10-23 01:00:00',
    items: [
      { id: 'OwnTwinA', title: 'OwnTwinA', enabled: true, at: '03:00',
        prompt: 'test\n```\npython ' + SCRIPT_DIR + '\\f_twin_a.py\n```\n' },
      { id: 'OwnTwinB', title: 'OwnTwinB', enabled: true, at: '04:00',
        prompt: 'test\n```\npython ' + SCRIPT_DIR + '\\f_twin_b.py\n```\n' },
      { id: N_OWN, title: N_OWN, enabled: true, at: '05:00',
        prompt: 'test\n```\npython ' + SCRIPT_DIR + '\\f_own_only.py\n```\n' },
    ],
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify(tasks, null, 2), 'utf8')
  // ⚠️ 2026-10-24 15:25 修：**脚本路径必须放在「工作区里、但不在哨兵系统目录下」**。
  //   后端判据二之二（`isSentinelInternal`）：**脚本路径在哨兵系统根目录底下** ⇒
  //   算「哨兵系统自己的内务」⇒ 这一页不显示。
  //   原来测试把脚本放在 `哨兵系统\tests\` ⇒ 连「真脚本」都被判成内务拿掉
  //   ⇒ 断言「真脚本还在」失败（**是测试造数据不合口径，不是后端坏了**）。
  //   ⇒ 改放 `<WORKSPACE_ROOT>\管理\tests\`（管理工作区里、哨兵系统外）。
  makeWinTask(N_TWIN_OFF, SCRIPT_DIR + '\\f_twin_a.py', false)  // 停用
  makeWinTask(N_TWIN_ON, SCRIPT_DIR + '\\f_twin_b.py', true)    // 启用
  makeWinTask(N_REAL, SCRIPT_DIR + '\\f_real_c.py', true)
  const { ctx, routes, cleanups } = makeCtx()
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  // ⚠️ workspaceFile 指到上面造的那份（让「工作目录在工作区里」这条判据能成立）
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理', workspaceFile: wsFile })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    for (const n of [N_TWIN_OFF, N_TWIN_ON, N_REAL]) delWinTask(n)
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('=== 哨兵 · 「现行脚本页不含哨兵任务」专项自测 ===')
console.log('')

await withSentinel(async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/tasks').handler({ url: '/api/sentinel/tasks', method: 'GET' }, res)
  const items = (res.body && res.body.items) || []
  const ids = items.map((x) => x.id)
  console.log('接口返回 ' + items.length + ' 条')
  console.log('  含 ' + N_TWIN_OFF + ' ? ' + ids.includes(N_TWIN_OFF))
  console.log('  含 ' + N_TWIN_ON + ' ? ' + ids.includes(N_TWIN_ON))
  console.log('  含 ' + N_REAL + ' ? ' + ids.includes(N_REAL))
  console.log('')

  ok('[1] 已停用的哨兵任务分身**不在这一页**（boss 01:03 定的规矩）',
    !ids.includes(N_TWIN_OFF))
  ok('[2] 真脚本还在（没误伤）', ids.includes(N_REAL))
  // ⚠️ 2026-10-24 15:05 **断言按boss 10-23 11:15 的新口径改了**：
  //   boss原话：「这一页应该是监控我们常驻项目脚本的活，而不是任务，任务是在哨兵任务里面监控的。」
  //   ⇒ **分身（启用的也���）一律拿掉**（后端 `index.js`：
  //   `if (detectTwin(row, { onlyEnabled: true }).isTwin) return false`）。
  //   ⇒ 原来这个测试断言「被启用的分身**仍显示**」是**旧口径**（我第一、二轮自己加的规则），
  //     boss 11:15 已经推翻了 ⇒ **测试断言过时，不是后端坏了**。
  ok('[3] 被启用的分身**也不在这一页**（boss 10-23 11:15：这一页只放常驻项目的活）',
    !ids.includes(N_TWIN_ON))
  ok('[4] 这一页没有任何一行是哨兵任务本体，也没有分身',
    !ids.includes(N_OWN) && !ids.includes('OwnTwinA') && !ids.includes('OwnTwinB'))
  ok('[5] 这一页只剩常驻项目的活（真脚本在、分身不在、本体不在）',
    ids.includes(N_REAL) && !ids.includes(N_TWIN_ON) && !ids.includes(N_OWN))
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
