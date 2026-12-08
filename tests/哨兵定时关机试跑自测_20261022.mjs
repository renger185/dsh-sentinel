/**
 * 哨兵系统 · 定时关机「试跑」自测（2026-10-22 01:25）
 *
 * 为什么有这个自测（boss 00:55 事故的直接补救）：
 *   我为了测「提前 10 分钟提醒」这个功能，**去改了生产配置的时刻**（改成 00:55）
 *   → 到点真的关了机 → 反复开关机，打断boss工作。
 *   ⇒ 教训：**验功能不能碰生产配置**。
 *   ⇒ 补救：加「试跑」操作 —— 不改任何设置、不关机，只演一遍判定流程。
 *
 * 这个自测验三件事：
 *   ① 试跑**不写**全局配置（配置一个字都不许变）
 *   ② 试跑**不写**关机状态文件
 *   ③ 从演练切到真关机时，**没带确认标记要被拒**
 *   ④ 试跑结果要说清「到点会发生什么」
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ **本自测永远不真关机**（试跑接口本身就不调 shutdown）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵定时关机试跑自测_20261022.mjs"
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

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_sdprobe_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py']) {
    copyFileSync(join(SRC, f), join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({
    fallbacks: [], autoBackup: false,
    // ⚠️ 故意放一个「真关机 + 有时刻」的配置 ——
    //   试跑如果**误写**配置，这里就会变 → 自测能抓到。
    shutdown: { enabled: true, dryRun: false, mode: 'time', at: '23:30', freq: 'daily' },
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

const dir = makeSandbox()
const { ctx, routes, cleanups } = makeCtx()
apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })

const CFG = join(dir, '全局配置.json')
const STATE = join(dir, '哨兵关机状态.json')
const cfgBefore = readFileSync(CFG, 'utf8')

try {
  // ── ① 试跑不写配置 ───────────────────────────────────────
  console.log('· ① 试跑不改任何配置')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'dryRunCheck', mode: 'time', at: '15:45', freq: 'daily', enabled: true,
    })
    ok('试跑返回 ok', r && r.ok === true, JSON.stringify(r).slice(0, 200))
    const cfgAfter = readFileSync(CFG, 'utf8')
    ok('**全局配置一个字都没变**', cfgBefore === cfgAfter,
      '变了：' + (cfgBefore === cfgAfter ? '' : JSON.stringify(cfgAfter).slice(0, 120)))
    ok('**没有写关机状态文件**', !existsSync(STATE))
    ok('结果里说了「没改设置、没关机」',
      r && /没有改任何设置/.test(String(r.note || '')) && /也没有关机/.test(String(r.note || '')),
      r ? r.note : '')
    ok('结果里有分步说明', r && Array.isArray(r.steps) && r.steps.length >= 3,
      r ? 'steps=' + (r.steps || []).length : '')
  }

  // ── ② 试跑不改模式二的配置 ─────────────────────────────────
  console.log('· ② 试跑模式二也不改配置')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'dryRunCheck', mode: 'task', taskId: '随便一个', afterMinutes: 7, freq: 'weekly', weekdays: [1, 3],
    })
    ok('试跑返回 ok', r && r.ok === true)
    ok('**全局配置还是没变**', cfgBefore === readFileSync(CFG, 'utf8'))
    ok('**没写状态文件**', !existsSync(STATE))
    ok('说了模式二会怎么走',
      r && (r.steps || []).some((s) => String(s).includes('倒计时')),
      JSON.stringify(r && r.steps))
  }

  // ── ③ 切真关机必须确认 ───────────────────────────────────
  console.log('· ③ 从演练切真关机：没确认要被拒')
  {
    // 先把沙箱配置改成演练模式（模拟boss当前在演练）
    const cfg = JSON.parse(cfgBefore)
    cfg.shutdown.dryRun = true
    writeFileSync(CFG, JSON.stringify(cfg, null, 2), 'utf8')

    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'save', enabled: true, dryRun: false, mode: 'time', at: '23:30', freq: 'daily',
    })
    ok('没带确认标记 → **被拒**', r && r.ok === false, JSON.stringify(r).slice(0, 200))
    ok('拒的提示里说了「真关机」', r && String(r.error || '').includes('真关机'), r ? r.error : '')
    ok('返回了 needConfirm 标记', r && r.needConfirm === true)
    // 配置必须没变
    const now = JSON.parse(readFileSync(CFG, 'utf8'))
    ok('**配置没被改掉**（还是演练模式）', now.shutdown.dryRun === true,
      'dryRun=' + now.shutdown.dryRun)
  }

  // ── ④ 带确认标记就放行 ───────────────────────────────────
  console.log('· ④ 带了确认标记 → 放行')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'save', enabled: true, dryRun: false, mode: 'time', at: '23:30', freq: 'daily',
      confirmRealShutdown: true,
    })
    ok('放行', r && r.ok === true, JSON.stringify(r).slice(0, 200))
    const now = JSON.parse(readFileSync(CFG, 'utf8'))
    ok('配置改成了真关机', now.shutdown.dryRun === false)
  }

  // ── ⑤ 演练 → 真关机之外的情况不拦（不误伤）───────────────
  console.log('· ⑤ 改别的设置不该被拦')
  {
    const r = await call(routes, '/api/sentinel/shutdown', {
      op: 'save', at: '21:15', freq: 'weekly', weekdays: [2, 4],
    })
    ok('改时刻/频次没被拦', r && r.ok === true, JSON.stringify(r).slice(0, 200))
  }
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e));
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 6).join('\n'));
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
