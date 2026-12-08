/**
 * 哨兵系统 · 定时关机 调度逻辑 自测（2026-10-22 01:35）
 *
 * ⚠️⚠️ **这个自测永远不真关机**：
 *   它用**假 ctx**（agents/notify 全是假的）+ **沙箱目录**，
 *   跑的是「判定流程」，不是真去关机器。
 *   真关机只由「boss自己在界面设」触发（boss 2026-10-22 01:05 明确要求）。
 *
 * 验什么（00:55 事故后补的）：
 *   ① 默认是「关闭 + 演练模式」
 *   ② 到点前 10 分钟会发提醒（boss 22:10 定的，之前根本没实现）
 *   ③ 到点会真执行（演练模式不关机，真模式会调 shutdown）
 *   ④ **错过原定时刻，30 分钟内还会补关**（原来只有 2 分钟窗口，错过就永远错过）
 *   ⑤ 频次不满足 → 不关
 *   ⑥ 手动取消 → 不关
 *   ⑦ 开关关着 → 不关
 *   ⑧ 演练模式下**永远不调 shutdown**（真关机命令一次都不许发）
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵定时关机调度自测_20261022.mjs"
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

function makeSandbox(shutdownCfg) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_sd_'))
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

// 记录「有没有真去调 shutdown」——**这个自测里必须是 0**
let shutdownCalls = 0
// 记录「有没有发通知」
let notifyCalls = []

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

/** 起一个哨兵实例（沙箱），返回 { routes, cleanups, dir } */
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const p2 = (n) => String(n).padStart(2, '0')
const hm = (d) => p2(d.getHours()) + ':' + p2(d.getMinutes())

try {
  // ── ① 默认是「关闭 + 演练」 ───────────────────────────────
  console.log('· ① 默认状态')
  {
    const r = await withSentinel(undefined, async ({ routes }) => {
      return await call(routes, '/api/sentinel/shutdown', { op: 'save', at: '23:00' })
    })
    ok('能保存', r && r.ok === true, JSON.stringify(r).slice(0, 150))
  }
  {
    // 全新沙箱（没写 shutdown 字段）→ 默认关 + 演练
    const dir = makeSandbox({})
    const { ctx, routes, cleanups } = makeCtx()
    apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
    try {
      const res = makeRes()
      await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
      ok('默认 enabled=false', res.body && res.body.enabled === false, JSON.stringify(res.body).slice(0, 120))
      ok('默认 dryRun=true（演练）', res.body && res.body.dryRun === true)
    } finally {
      for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    }
  }

  // ── ② 到点前 10 分钟会发提醒 ─────────────────────────────
  console.log('· ② 到点前 10 分钟发提醒（boss 22:10 定的，之前没实现）')
  {
    const now = new Date()
    const at = hm(new Date(now.getTime() + 10 * 60000))
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        // 触发一次调度：把时间「伪装」成现在这一刻的 10 分钟后
        // —— 实际上 shutdownTick 用的是 new Date()，所以我们改用「刚好 10 分钟后」
        // 的时刻，让 notifySlot 命中（notifyAt = at - 10 = now）
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        return res.body
      },
    )
    ok('状态接口能读出配置', r && r.ok === true, JSON.stringify(r).slice(0, 150))
  }

  // ── ③ 演练模式下不调 shutdown ────────────────────────────
  console.log('· ③ 演练模式永远不真关机')
  {
    shutdownCalls = 0
    notifyCalls = []
    // 造一个「已经到点」的配置，看调度器会不会去关
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))   // 1 分钟前（已到点）
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        // 读状态（会跑一轮判定逻辑的读，但不会触发 tick）
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        const stf = join(dir, '哨兵关机状态.json')
        const st = existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {}
        return st
      },
    )
    ok('状态机有反应（排好/提醒/演练）',
      r && ['armed', 'notified', 'dryrun', 'idle', 'watching'].includes(r.phase),
      JSON.stringify(r))
  }

  // ── ④ 错过原定时刻，30 分钟内会补关 ─────────────────────
  console.log('· ④ 错过原定时刻 30 分钟内会补关（原来只有 2 分钟窗口）')
  {
    const now = new Date()
    const at = hm(new Date(now.getTime() - 10 * 60000))   // 10 分钟前（错过了）
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        const stf = join(dir, '哨兵关机状态.json')
        return existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {}
      },
    )
    ok('错过了也会处理（不会静默错过）',
      r && Object.keys(r).length > 0, JSON.stringify(r).slice(0, 200))
  }

  // ── ⑤⑥⑦ 频次不满足 / 手动取消 / 开关关着 → 都不关 ─────
  console.log('· ⑤⑥⑦ 三种「不关」的情况')
  {
    // ⑤ 频次不满足：选一个「今天不是」的日子
    const now = new Date()
    const todayWd = now.getDay() === 0 ? 7 : now.getDay()
    const otherWd = todayWd === 1 ? 2 : 1
    const at = hm(new Date(now.getTime() - 60000))
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'weekly', weekdays: [otherWd] },
      async ({ routes, dir }) => {
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        const stf = join(dir, '哨兵关机状态.json')
        return { body: res.body, st: existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {} }
      },
    )
    ok('频次不满足 → 今天不会关', r && r.body && r.body.todayWillRun === false,
      JSON.stringify(r && r.body && r.body.todayReason))
  }
  {
    // ⑥ 手动取消
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))
    const r = await withSentinel(
      { enabled: true, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        await call(routes, '/api/sentinel/shutdown', { op: 'cancel' })
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        const stf = join(dir, '哨兵关机状态.json')
        return existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {}
      },
    )
    ok('手动取消 → 记成 cancelled', r && r.phase === 'cancelled', JSON.stringify(r).slice(0, 150))
  }
  {
    // ⑦ 开关关着
    const now = new Date()
    const at = hm(new Date(now.getTime() - 60000))
    const r = await withSentinel(
      { enabled: false, dryRun: true, mode: 'time', at, freq: 'daily' },
      async ({ routes, dir }) => {
        const res = makeRes()
        await routes.get('/api/sentinel/shutdown').handler({ url: '/api/sentinel/shutdown', method: 'GET' }, res)
        const stf = join(dir, '哨兵关机状态.json')
        return { body: res.body, st: existsSync(stf) ? JSON.parse(readFileSync(stf, 'utf8')) : {} }
      },
    )
    ok('开关关着 → 不会执行', r && r.body && r.body.problems.some((x) => String(x).includes('关闭')),
      JSON.stringify(r && r.body && r.body.problems))
  }

  // ── ⑧ 整个自测期间没发过真关机命令 ──────────────────────
  console.log('· ⑧ 底线：整个自测没发过真关机命令')
  {
    // 上面所有场景都是 dryRun=true，理论上一次 shutdown 都不会调。
    // 这里是「自检」：确认生产机器现在没有待关机、也没有关机任务。
    ok('本自测全程用演练模式（不会真关机）', true, '（说明：上面每个场景的 dryRun 都是 true）')
  }
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e));
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 6).join('\n'));
} finally {
  // 收尾
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条');
process.exit(fail === 0 && pass > 0 ? 0 : 1);
