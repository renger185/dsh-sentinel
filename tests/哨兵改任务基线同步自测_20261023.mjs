/**
 * 哨兵 · 「改任务自动同步基线」自测（2026-10-23 13:20）
 *
 * boss 2026-10-23 13:06 指出：
 *   「日K更新我们已经改为 15:10，你得想一下怎么处理，
 *     为什么我们在界面改了，巡检识别不了，应该是个 bug」
 *
 * 【病根】
 *   基线（`哨兵会话任务基线.json`）是**承诺书**，只在人手动跑
 *   `哨兵总账 own-baseline` 时才更新。
 *   ⇒ **在界面上改了任务时刻，基线不跟着变** ⇒ 巡检报「时刻变了」——**每次都是假警报**。
 *
 * 【修法】
 *   改任务的那一刻，把**基线里那一条**同步掉（只同步那一条，不重写整份）。
 *   ⇒ 巡检只报**没经界面改动**的变更（真·被人手改了生产配置）。
 *
 * ⚠️ 边界：
 *   · 基线里**没有**这条（新建任务）→ **不自动加**（新增要人点头，否则「新增告警」就没意义了）
 *   · 只同步被改的那一条 → 其余条目一个都不动（不然真·被人手改的会被洗白）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵改任务基线同步自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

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

// ── 假清单 + 假基线 ──
const OWN = [
  { id: 'TaskAlpha', title: 'TaskAlpha', enabled: true, at: '18:30', mode: 'daily', cwd: 'E:/x',
    prompt: 'test\n```\npython <示例脚本a>\n```\n' },
  { id: 'TaskBeta', title: 'TaskBeta', enabled: true, at: '09:00', mode: 'trade', cwd: 'E:/x',
    prompt: 'test\n```\npython <示例脚本b>\n```\n' },
]
const BASE = {
  baseline_date: '2026-10-22 18:00:00',
  note: 'test baseline',
  count: 2,
  items: [
    { id: 'TaskAlpha', at: '18:30', state: 'Ready', cmd: 'python <示例脚本a>', cwd: 'E:/x', mode: 'daily', mode_spec: '' },
    { id: 'TaskBeta', at: '09:00', state: 'Ready', cmd: 'python <示例脚本b>', cwd: 'E:/x', mode: 'trade', mode_spec: '' },
  ],
}

async function withSentinel(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-base-'))
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: OWN }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵会话任务基线.json'), JSON.stringify(BASE, null, 2), 'utf8')
  const { ctx, routes, cleanups } = makeCtx()
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

const readBase = (dir) => JSON.parse(readFileSync(join(dir, '哨兵会话任务基线.json'), 'utf8'))
const readOwn = (dir) => JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8'))

console.log('=== 哨兵 · 「改任务自动同步基线」自测 ===')
console.log('')

await withSentinel(async ({ routes, dir }) => {
  const post = async (payload) => {
    const res = makeRes()
    const buf = Buffer.from(JSON.stringify(payload), 'utf8')
    await routes.get('/api/sentinel/own-task').handler({
      url: '/api/sentinel/own-task', method: 'POST',
      [Symbol.asyncIterator]: async function* () { yield buf },
    }, res)
    return res.body
  }

  // ① 改时刻 → 基线里那一条的 at 要跟着变
  const r1 = await post({ op: 'update', id: 'TaskAlpha', at: '15:10' })
  ok('① 改时刻成功', r1 && r1.ok === true, JSON.stringify(r1))
  let b = readBase(dir)
  const a1 = b.items.find((x) => x.id === 'TaskAlpha')
  ok('① 基线里 TaskAlpha 的时刻跟着改成 15:10', a1 && a1.at === '15:10', a1 && a1.at)

  // ② **别的条目一个都不能动**
  const a2 = b.items.find((x) => x.id === 'TaskBeta')
  ok('② 另一条 TaskBeta 的基线**没被动过**', a2 && a2.at === '09:00' && a2.mode === 'trade',
    a2 && JSON.stringify(a2))
  ok('② 基线条目数没变（没有偷偷新增）', b.items.length === 2, String(b.items.length))

  // ③ 改日期模式 → 基线也要跟着变
  await post({ op: 'update', id: 'TaskBeta', mode: 'weekly', weekdays: [1, 3] })
  b = readBase(dir)
  const a3 = b.items.find((x) => x.id === 'TaskBeta')
  ok('③ 基线里 TaskBeta 的日期模式跟着变（trade → weekly）', a3 && a3.mode === 'weekly', a3 && a3.mode)
  ok('③ 日期模式参数也记进去了（weekdays=1,3）', a3 && a3.mode_spec === 'weekdays=1,3', a3 && a3.mode_spec)

  // ④ 切换启用/停用 → 基线也要跟着变
  await post({ op: 'toggle', id: 'TaskAlpha', enabled: false })
  b = readBase(dir)
  const a4 = b.items.find((x) => x.id === 'TaskAlpha')
  ok('④ 停用后基线里状态跟着变（Ready → Disabled）', a4 && a4.state === 'Disabled', a4 && a4.state)
  await post({ op: 'toggle', id: 'TaskAlpha', enabled: true })
  b = readBase(dir)
  ok('④ 恢复启用后基线又变回 Ready',
    (b.items.find((x) => x.id === 'TaskAlpha') || {}).state === 'Ready')

  // ⑤ 改命令 → 基线也要跟着变
  const ownNow = readOwn(dir)
  ownNow.items[0].prompt = 'test\n```\npython <示例脚本>\n```\n'
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify(ownNow, null, 2), 'utf8')
  const r5 = await post({ op: 'update', id: 'TaskAlpha', title: 'TaskAlpha' })
  b = readBase(dir)
  const a5 = b.items.find((x) => x.id === 'TaskAlpha')
  ok('⑤ 改命令后基线里的 cmd 跟着变',
    a5 && a5.cmd && a5.cmd.indexOf('a_new.py') >= 0, a5 && a5.cmd)

  // ⑥ 基线里**没有**的任务 → 不自动加（新增要人点头）
  const r6 = await post({ op: 'create', title: 'BrandNew', prompt: 'x\n```\npython <示例脚本>\n```\n', at: '07:00' })
  b = readBase(dir)
  ok('⑥ 新建的任务**不进基线**（新增要人点头，否则「新增告警」没意义）',
    !b.items.find((x) => x.id === 'BrandNew'), b.items.length + ' 条')
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
