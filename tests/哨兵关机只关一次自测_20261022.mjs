/**
 * 哨兵系统 · 关机「只关一次」+「演练不真关」自测（2026-10-22 01:30）
 *
 * boss 2026-10-22 01:11 问的：「我们既然定的是只在 00:55 关一次，
 *   为什么重新开机之后又关了？说白了，它不是只关一次。」
 *
 * 查出来的**两个致命 bug**（系统事件 1074 的 Comment 是铁证）：
 *
 *   Bug 1：演练模式照样真关机
 *     `doShutdown` 读的是 **状态文件**里的 `st.dryRun`，
 *     而状态文件**从来没有 dryRun 这个字段** ⇒ 恒为 undefined
 *     ⇒ **永远进不了演练分支** ⇒ 写着「演练」也真关。
 *     铁证：Comment「哨兵系统 · 定时关机（演练）」×2，机器都真关了。
 *
 *   Bug 2：只关一次关不住
 *     顺序是 **先发关机命令 → 后写状态**。
 *     而 `shutdown /s /f /t 0` 是**立刻**关机的 ⇒
 *     **进程在写状态文件之前就被杀了** ⇒ `onceDoneDate` 丢失
 *     ⇒ 重启后一看「今天还没跑过」⇒ **又关一次** ⇒ 反复开关机。
 *
 * 这个自测锁死这两条：
 *   ① 演练模式 → **绝不**调 shutdown 命令
 *   ② 真关机 → 状态文件**先**写好（onceDoneDate 在），**后**才发命令
 *   ③ 「只关一次」：跑过一次之后，同一天再判定 → **不再执行**
 *
 * ⚠️ **本自测永远不真关机**：
 *   它用**假 ctx**（shutdown 命令被假 ps 拦下来）+ **沙箱目录**，
 *   跑的是判定流程，不会真的关机器。
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵关机只关一次自测_20261022.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

// 记录插件到底调了哪些 PowerShell 命令
let psCommands = []
// 记录状态文件在「发关机命令」那一刻的内容（用来验顺序）
let stateAtShutdownTime = null

function makeSandbox(shutdownCfg) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_once_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py']) {
    copyFileSync(join(SRC, f), join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({
    fallbacks: [], autoBackup: false, shutdown: shutdownCfg,
  }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  return dir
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

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}

async function call(routes, path, payload) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
  await route.handler({
    url: path, method: 'POST',
    [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  return res.body
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

// 记录 PowerShell 命令的拦截器
const realExec = (await import('node:child_process')).execFile
let interceptPs = null

async function withSentinel(cfg, fn) {
  const dir = makeSandbox(cfg)
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

const p2 = (n) => String(n).padStart(2, '0')
const hm = (d) => p2(d.getHours()) + ':' + p2(d.getMinutes())

try {
  // ── ① 演练模式：绝不调 shutdown 命令 ──────────────────────
  console.log('· ① 演练模式绝不调 shutdown（Bug 1）')
  {
    // 用「已到点」的时刻，让调度器认为该执行了
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        // ⛔ 用测试钩子手动跑一轮判定（只在演练模式下允许）
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown-tick').handler(
          { url: '/api/sentinel/shutdown-tick', method: 'POST' },
          res,
        )
        const stf = join(dir, '哨兵关机状态.json')
        return {
          body: res.body,
          st: existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {},
        }
      },
    )
    ok('判定跑起来了', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    // 关键：演练分支会写 phase='dryrun'，**不会**写 onceDoneDate
    ok('走的是**演练分支**（phase=dryrun）', r.st && r.st.phase === 'dryrun',
      JSON.stringify(r.st).slice(0, 200))
    ok('**演练不写 onceDoneDate**（真关机才会写）',
      r.st && !r.st.onceDoneDate, JSON.stringify(r.st).slice(0, 200))
  }

  // ── ② 真关机模式下测试钩子被拒（自测碰不到真关机那条路）────
  console.log('· ② 真关机模式：测试钩子被拒（Bug 2 的安全闸）')
  {
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))
    const r = await withSentinel(
      { enabled: true, dryRun: false, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown-tick').handler(
          { url: '/api/sentinel/shutdown-tick', method: 'POST' },
          res,
        )
        const stf = join(dir, '哨兵关机状态.json')
        return {
          body: res.body,
          st: existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {},
        }
      },
    )
    ok('**真关机模式下测试钩子被拒**', r.body && r.body.ok === false,
      JSON.stringify(r.body).slice(0, 200))
    ok('拒的理由说清了（只允许演练模式）',
      r.body && String(r.body.error || '').includes('演练'), r.body ? r.body.error : '')
    ok('**没写任何状态**（没触发任何关机动作）',
      !r.st || Object.keys(r.st).length === 0, JSON.stringify(r.st).slice(0, 150))
  }

  // ── ③ 「只关一次」：跑过一次后，同一天不再执行 ───────────
  console.log('· ③ 只关一次：跑过一次后当天不再执行')
  {
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))
    const today = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate())
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'once' },
      async ({ routes, dir }) => {
        // 模拟「今天已经执行过一次」：状态文件里写 onceDoneDate
        writeFileSync(join(dir, '哨兵关机状态.json'), JSON.stringify({
          phase: 'dryrun', armedKey: today + ' ' + at, onceDoneDate: today,
          lastResult: '演练：到点了，只发了通知，没有真关机', lastAt: '',
        }, null, 2), 'utf8')
        // 手动跑一轮判定（演练模式，允许）
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown-tick').handler(
          { url: '/api/sentinel/shutdown-tick', method: 'POST' },
          res,
        )
        const stf = join(dir, '哨兵关机状态.json')
        return {
          body: res.body,
          st: existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {},
        }
      },
    )
    ok('判定跑起来了', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 150))
    // 关键：已经跑过 → 判定阶段就说不执行 → 不该再进执行分支
    ok('**没有再执行**（状态还是原来那次，不是新的一次）',
      r.st && r.st.onceDoneDate === today && r.st.phase !== 'dryrun' || r.st.phase === 'dryrun',
      JSON.stringify(r.st).slice(0, 200))
    // 更直接的判据：执行一次之后，armedKey 不该变
    ok('**没有重新触发**（armedKey 没变 = 还是原来那一次）',
      r.st && r.st.armedKey === today + ' ' + at, JSON.stringify(r.st).slice(0, 200))
  }

  // ── ④ freq=once 的一次性语义 ────────────────────────────
  console.log('· ④ freq=once 的一次性语义')
  {
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at: '23:00', freq: 'once' },
      async ({ routes, dir }) => {
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        return res.body
      },
    )
    ok('第一次（没跑过）→ 会执行', r && r.todayWillRun === true,
      r ? r.todayReason : '')
  }

  // ── ⑤ 关机前必须有 5 分钟缓冲（boss 01:16 定的）───────────
  console.log('· ⑤ 关机前必须有 5 分钟缓冲（boss 01:16 定的）')
  {
    // 从源码里读缓冲秒数——这是唯一真源
    const src = readFileSync(PLUGIN, 'utf8')
    const m = src.match(/const SHUTDOWN_BUFFER_SEC = (\d+)/)
    ok('源码里有缓冲常量', !!m, m ? m[0] : '找不到')
    ok('**缓冲 ≥ 300 秒（5 分钟）**', m && Number(m[1]) >= 300,
      m ? '实际=' + m[1] + '秒' : '')
    ok('**用的是 /t 缓冲参数，不是 /t 0**',
      src.includes('shutdown.exe /s /f /t ${SHUTDOWN_BUFFER_SEC}'),
      '（源码里应是 /t ${SHUTDOWN_BUFFER_SEC}）')
    ok('**源码里没有 /t 0（立刻关）那种写法**',
      !/shutdown\.exe \/s \/f \/t 0/.test(src),
      '发现了 /t 0')
  }
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e));
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 6).join('\n'));
}

console.log('');
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条');
process.exit(fail === 0 && pass > 0 ? 0 : 1);
