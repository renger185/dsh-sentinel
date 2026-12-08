/**
 * 哨兵系统 · 定时关机 接口级自测（2026-10-21 22:20）
 *
 * 干什么：把 Host 半边（plugin/index.js）整个拉起来，用假 ctx 调真接口，验：
 *   ① GET  /api/sentinel/shutdown  能读出状态
 *   ② 默认是「关闭」+「演练模式」（boss 22:10 定的底线）
 *   ③ POST save 能存配置（时刻/模式/频次/星期几/绑定任务/演练开关）
 *   ④ 非法时刻、非法频次、超范围分钟数、绑定不存在的任务 → 全部被拒
 *   ⑤ POST cancel 能取消
 *   ⑥ 不认识的 op 必须被拒
 *   ⑦ ⚠️ **绝不能真关机**：整个自测跑完，电脑必须还开着
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ 不重启 DSH、不动生产清单、不建真计划任务。
 * ⚠️ **不真关机**——演练模式全程生效（默认就是演练）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵定时关机接口自测_20261021.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs'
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

// ── 临时目录 ────────────────────────────────────────────────
function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_sd_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({
    items: [
      { id: '测试任务A', title: '测试任务A', at: '10:00', enabled: true, mode: 'daily' },
      { id: '测试任务B', title: '测试任务B', at: '11:00', enabled: true, mode: 'daily' },
    ],
  }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  mkdirSync(join(dir, '备份', '自动备份'), { recursive: true })
  return dir
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: {
      register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
    },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get() { return null },
    agents: {},
    sessionProjections: {},
    agentDefaultModel: { currentSelection: () => null },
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

function makeReq(payload, url) {
  const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
  return {
    url: url || '/api/sentinel/shutdown',
    method: 'POST',
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
}

async function call(routes, path, payload, method) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get' ? { url: path, method: 'GET' } : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

const dir = makeSandbox()
const { ctx, routes, cleanups } = makeCtx()
apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })

try {
  // ── ① GET 状态 + ② 默认值（boss 22:10 定的底线）──────────
  console.log('· GET /api/sentinel/shutdown（默认值检查）')
  {
    const r = await call(routes, '/api/sentinel/shutdown', null, 'get')
    ok('接口有响应', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    ok('默认是关闭的（boss 22:10 定）', (r.body || {}).enabled === false,
      '实际=' + (r.body || {}).enabled)
    ok('默认是演练模式（只发通知不关机）', (r.body || {}).dryRun === true,
      '实际=' + (r.body || {}).dryRun)
    ok('默认模式是到点关机', (r.body || {}).mode === 'time')
    ok('默认延后 10 分钟', (r.body || {}).afterMinutes === 10)
    ok('关闭时要报出问题（别静默）',
      Array.isArray((r.body || {}).problems) && r.body.problems.length > 0)
  }

  // ── ③ 保存配置 ───────────────────────────────────────────
  console.log('· POST {op:"save"}')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'save', enabled: true, dryRun: true, mode: 'time', at: '23:30', freq: 'daily',
    })
    ok('保存返回 ok', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const cfg = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
    ok('配置落盘了', !!(cfg.shutdown), JSON.stringify(cfg.shutdown))
    ok('时刻存对了', cfg.shutdown && cfg.shutdown.at === '23:30', JSON.stringify(cfg.shutdown))
    ok('开关存对了', cfg.shutdown && cfg.shutdown.enabled === true)
    ok('演练开关存对了', cfg.shutdown && cfg.shutdown.dryRun === true)
  }

  console.log('· POST {op:"save"} 模式二 + 自定义星期几')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'save', mode: 'task', taskId: '测试任务A', afterMinutes: 15, freq: 'weekly', weekdays: [1, 3, 5],
    })
    ok('保存返回 ok', r.body && r.body.ok === true)
    const cfg = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
    ok('绑的任务存对了', cfg.shutdown && cfg.shutdown.taskId === '测试任务A')
    ok('延后分钟数存对了', cfg.shutdown && cfg.shutdown.afterMinutes === 15)
    ok('星期几存对了', cfg.shutdown && JSON.stringify(cfg.shutdown.weekdays) === '[1,3,5]',
      JSON.stringify(cfg.shutdown && cfg.shutdown.weekdays))
  }

  // ── ④ 非法输入必须被拒 ───────────────────────────────────
  console.log('· 非法输入必须被拒')
  {
    const cases = [
      [{ op: 'save', at: '25:00' }, '时刻格式不对'],
      [{ op: 'save', at: 'abc' }, '时刻不是数字'],
      [{ op: 'save', freq: '瞎写的' }, '频次不对'],
      [{ op: 'save', mode: '瞎写的' }, '模式不对'],
      [{ op: 'save', afterMinutes: 999 }, '延后分钟数超范围'],
      [{ op: 'save', afterMinutes: 0 }, '延后分钟数为 0'],
      [{ op: 'save', taskId: '不存在的任务' }, '绑定不存在的任务'],
    ]
    for (const [payload, why] of cases) {
      const r = await call(routes, '/api/sentinel/shutdown', payload)
      ok('被拒：' + why, r.body && r.body.ok === false && r.body.error,
        '实际=' + JSON.stringify(r.body).slice(0, 120))
    }
  }

  // ── ⑤ 取消 ───────────────────────────────────────────────
  console.log('· POST {op:"cancel"}')
  {
    const r = await call(routes, '/api/sentinel/shutdown', { op: 'cancel' })
    ok('取消返回 ok', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const stf = join(dir, '哨兵关机状态.json')
    ok('状态文件写了「已取消」', existsSync(stf))
    if (existsSync(stf)) {
      const s = JSON.parse(readFileSync(stf, 'utf8'))
      ok('phase = cancelled', s.phase === 'cancelled', JSON.stringify(s))
    }
  }

  // ── ⑥ 不认识的 op ─────────────────────────────────────────
  console.log('· POST 不认识的 op')
  {
    const r = await call(routes, '/api/sentinel/shutdown', { op: '瞎写的' })
    ok('不认识的 op 被拒', r.body && r.body.ok === false && r.body.error)
    ok('返回码是 400', r.code === 400, '实际=' + r.code)
  }

  // ── ⑦ 任务清单接口 ───────────────────────────────────────
  console.log('· GET /api/sentinel/shutdown-tasks')
  {
    const r = await call(routes, '/api/sentinel/shutdown-tasks', null, 'get')
    ok('接口有响应', r.body && r.body.ok === true)
    ok('列出了哨兵任务', Array.isArray(r.body.items) && r.body.items.length === 2,
      '实际=' + ((r.body.items || []).length))
    ok('带上了任务名', (r.body.items || [])[0] && (r.body.items[0].id === '测试任务A'))
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

// ── ⑧ ⚠️ 底线检查：绝不能真关机 ─────────────────────────────
console.log('· 底线检查：绝不能真关机')
{
  const { execFileSync } = await import('node:child_process')
  let aborted = false
  try {
    // shutdown /a 没有待关机时返回 1116；有的话会真的取消
    const out = execFileSync('shutdown.exe', ['/a'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (String(out).includes('no shutdown')) aborted = true
  } catch (e) {
    const s = String(e?.stderr || '') + String(e?.stdout || '') + String(e?.message || '')
    if (s.includes('1116') || s.includes('no shutdown')) aborted = true
  }
  ok('系统里没有待关机的计划（自测没有触发真关机）', aborted,
    'shutdown /a 的返回说明有东西在等着关机')
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
