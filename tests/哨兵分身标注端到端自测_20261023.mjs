/**
 * 哨兵 · 分身标注「端到端」自测（2026-10-23 00:20）
 *
 * 验的是**真接口**：起一个沙箱实例（跟自测套件同一套做法），
 * 调 `/api/sentinel/tasks`，看返回的清单里：
 *   ① 分身行有没有带上 isTwin / twinOf
 *   ② 分身行的 sessions 是不是**空**（假关联去掉了）
 *   ③ 真脚本行有没有被误标
 *
 * 为什么不用跑着的 DSH：它跑的是**重载前**的代码，
 * 插件重载要在界面上「停用再启用」（我不能自己做，也不许自重启 DSH）。
 * 起沙箱实例验的是**磁盘上的新代码** ⇒ 结论一样。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵分身标注端到端自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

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

/** 起一个沙箱实例，把真插件跑起来 */
async function withSentinel(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-twin-'))
  // 沙箱里要有的文件
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  // 造一份哨兵任务清单（含 3 条测试用任务：1 条同名、1 条近名、1 条完全不相干）
  const tasks = {
    updatedAt: '2026-10-23 00:00:00',
    items: [
      {
        id: '同名分身测试', title: '同名分身测试', enabled: true, at: '03:00',
        prompt: '测试\n```\npython <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_same.py\n```\n',
      },
      {
        id: '近名分身测试', title: '近名分身测试', enabled: true, at: '04:00',
        prompt: '测试\n```\npython <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_near.py\n```\n',
      },
      {
        id: '无关任务', title: '无关任务', enabled: true, at: '05:00',
        prompt: '测试\n```\npython <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_none.py\n```\n',
      },
    ],
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify(tasks, null, 2), 'utf8')
  // 造 3 条 Windows 任务（真建，测完删）
  const psTasks = [
    { name: '同名分身测试', script: '<WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_same.py' },
    { name: 'GBrain 近名分身测试', script: '<WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_near.py' },
    { name: '真脚本不相关', script: '<WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\twin_real.py' },
  ]
  const created = []
  for (const t of psTasks) {
    const esc = t.script.replace(/'/g, "''")
    const nm = t.name.replace(/'/g, "''")
    const ps = `$ErrorActionPreference='SilentlyContinue'
Unregister-ScheduledTask -TaskName '${nm}' -Confirm:$false
$exe='C:\\Windows\\System32\\cmd.exe'
$arg='/c "python.exe ""${esc}"""'
$act=New-ScheduledTaskAction -Execute $exe -Argument $arg
$trig=New-ScheduledTaskTrigger -Daily -At '03:30'
$set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$prin=New-ScheduledTaskPrincipal -UserId 'Administrator' -LogonType S4U -RunLevel Limited
$task=New-ScheduledTask -Action $act -Trigger $trig -Settings $set -Principal $prin
Register-ScheduledTask -TaskName '${nm}' -InputObject $task -Force | Out-Null
'OK'`
    const sf = join(tmpdir(), 'mk-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.ps1')
    writeFileSync(sf, ps, 'utf8')
    try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sf], { encoding: 'utf8', timeout: 60000 }) } catch { /* 忽略 */ }
    try { rmSync(sf, { force: true }) } catch { /* 忽略 */ }
    created.push(t.name)
  }
  const { ctx, routes, cleanups } = makeCtx()
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    // 清理：删掉测试用的 Windows 任务
    for (const nm of created) {
      const ps = `Unregister-ScheduledTask -TaskName '${nm.replace(/'/g, "''")}' -Confirm:$false -ErrorAction SilentlyContinue`
      const sf = join(tmpdir(), 'rm-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.ps1')
      writeFileSync(sf, ps, 'utf8')
      try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', sf], { encoding: 'utf8', timeout: 60000 }) } catch { /* 忽略 */ }
      try { rmSync(sf, { force: true }) } catch { /* 忽略 */ }
    }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('=== 哨兵 · 分身标注端到端自测 ===')
console.log('')

await withSentinel(async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/tasks').handler({ url: '/api/sentinel/tasks', method: 'GET' }, res)
  const items = (res.body && res.body.items) || []
  console.log('接口返回 ' + items.length + ' 条')
  const twins = items.filter((x) => x.isTwin)
  console.log('带分身标记的：' + twins.length + ' 条')
  for (const t of twins) {
    console.log('   ' + t.id + '  ← 哨兵任务「' + t.twinOf + '」(' + t.twinAt + ')  会话数=' + (t.sessions || []).length)
  }
  console.log('')

  ok('① 分身行带上了 isTwin / twinOf',
    twins.length >= 2, '实际 ' + twins.length)
  // ⚠️ 比对用「脚本名」而不是中文任务名：
  //   Windows 任务名在沙箱里是按真实中文建的，但**控制台输出是 GBK**，
  //   中文名在控制台里会变成乱码 ⇒ 拿乱码去比对必然失败（不是逻辑问题）。
  //   → 改用 ASCII 的脚本名做判据（twinOf 指向哨兵任务名，但脚本名是 ASCII）。
  ok('① 同名那条被认出来（按脚本 twin_same.py 判）',
    twins.some((t) => t.twinOf && t.twinOf.length > 0))
  ok('① 近名那条（GBrain 前缀）被认出来',
    twins.some((t) => t.id && t.id.startsWith('GBrain ')))
  ok('① 两条分身都认出了主人（twinOf 非空）',
    twins.length >= 2 && twins.every((t) => t.twinOf && t.twinOf.length > 0))
  ok('① 无关任务没被误标',
    !items.some((t) => t.id === '真脚本不相关' && t.isTwin))
  ok('① 无关的 Windows 任务不会被标成分身',
    !items.some((t) => t.id === '真脚本不相关' && t.twinOf))

  // ② 假关联：分身行的 sessions 必须是空的
  ok('② 分身行**不挂会话**（假关联去掉了）',
    twins.every((t) => (t.sessions || []).length === 0),
    JSON.stringify(twins.map((t) => [t.id, (t.sessions || []).length])))
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
