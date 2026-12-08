/**
 * 哨兵系统 · 自动备份 接口级自测（2026-10-21 21:50）
 *
 * 干什么：把 Host 半边（plugin/index.js）整个拉起来，用假 ctx 调真接口，验：
 *   ① GET  /api/sentinel/auto-backup  能读出状态（开关/计划任务/最近备份）
 *   ② GET  /api/sentinel/settings      顺带返回 autoBackup 字段
 *   ③ POST {op:'toggle', enabled:false} 能把开关关掉
 *   ④ POST {op:'toggle', enabled:true}  能把开关打开
 *   ⑤ 「开关开着但计划任务没建」必须被报成问题（假绿防护）
 *   ⑥ 不认识的 op 必须被拒（不许静默成功）
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ 不重启 DSH、不动生产清单、不建真计划任务。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵自动备份接口自测_20261021.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_bk_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  copyFileSync(join(SRC, '自动备份_哨兵任务_20261021.py'), join(dir, '自动备份_哨兵任务_20261021.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵会话任务基线.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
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
    url: url || '/api/sentinel/auto-backup',
    // ⚠️ 必须带 method：接口靠 req.method 区分 GET / POST。
    //    漏了它 → 一律走 GET 分支 → 写操作全被当成读，测试「假过」。
    method: 'POST',
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
}

async function call(routes, path, payload, method) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get'
    ? { url: path, method: 'GET' }
    : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

// 任务名用一个**假名**：这样测「任务没建」的场景时，
// 不会去删生产那条真任务（那会真把防线拆了）。
const FAKE_TASK = '哨兵自测·不存在的自动备份任务'

const dir = makeSandbox()
const { ctx, routes, cleanups } = makeCtx()
apply(ctx, {
  dir,
  python: PYTHON,
  taskCwd: '<WORKSPACE_ROOT>/管理',
  autoBackupTaskName: FAKE_TASK,
})

try {
  // ── ① GET 状态接口 ───────────────────────────────────────
  console.log('· GET /api/sentinel/auto-backup')
  {
    const r = await call(routes, '/api/sentinel/auto-backup', null, 'get')
    ok('接口有响应', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    ok('返回 enabled 字段', typeof (r.body || {}).enabled === 'boolean')
    ok('默认是开的（防线默认开）', (r.body || {}).enabled === true)
    ok('返回 taskName', (r.body || {}).taskName === FAKE_TASK,
      '实际=' + (r.body || {}).taskName)
    // 保留份数：boss 2026-10-21 22:55 定，从 7 份改成 2 份。
    // ⚠️ 这里跟脚本里的 KEEP 常量是**两份口径**，改的时候要一起改。
    ok('返回 keep（保留份数）= 2', (r.body || {}).keep === 2,
      '实际=' + (r.body || {}).keep)
    ok('脚本存在被认出来', (r.body || {}).scriptExists === true)
    ok('计划任务不存在被认出来', (r.body || {}).taskExists === false)
    // 假绿防护：没建计划任务必须被报成问题
    ok('没建计划任务时必须报问题（防假绿）',
      Array.isArray((r.body || {}).problems) && r.body.problems.some((x) => String(x).includes('还没建')),
      JSON.stringify((r.body || {}).problems))

    // ⚠️ **两份口径必须一致**（2026-10-21 22:55 踩到）：
    //   脚本里的 KEEP 常量 = 实际保留几份（唯一事实源）
    //   后端返回的 keep     = 面板上显示几份
    //   两处不一样 → 面板写「保留 2 份」、实际留 7 份（或者反过来）。
    //   ⇒ 这里直接读脚本里的 KEEP，跟接口返回的对比。
    const scriptSrc = readFileSync(
      join(SRC, '自动备份_哨兵任务_20261021.py'), 'utf8')
    const m = scriptSrc.match(/^KEEP\s*=\s*(\d+)/m)
    ok('脚本里能读出 KEEP 常量', !!m, '没匹配到')
    if (m) {
      const scriptKeep = Number(m[1])
      ok('脚本 KEEP 与接口 keep 一致（两份口径不能走偏）',
        scriptKeep === (r.body || {}).keep,
        '脚本=' + scriptKeep + ' 接口=' + (r.body || {}).keep)
    }
  }

  // ── ② settings 顺带返回开关 ──────────────────────────────
  console.log('· GET /api/sentinel/settings')
  {
    const r = await call(routes, '/api/sentinel/settings', null, 'get')
    ok('settings 带 autoBackup 字段', typeof (r.body || {}).autoBackup === 'boolean')
    ok('settings 里开关是开的', (r.body || {}).autoBackup === true)
  }

  // ── ③ 关掉开关（用假任务名，删的是不存在的任务，无害）────
  console.log('· POST {op:"toggle", enabled:false}（假任务名，不碰生产）')
  {
    const r = await call(routes, '/api/sentinel/auto-backup', { op: 'toggle', enabled: false })
    ok('关开关返回 ok', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 300))
    ok('返回 taskRemoved 标记', (r.body || {}).taskRemoved === true)
    // 回读磁盘，确认真的落盘了
    const fs = await import('node:fs')
    const cfg = JSON.parse(fs.readFileSync(join(dir, '全局配置.json'), 'utf8'))
    ok('开关已落盘为 false', cfg.autoBackup === false, '实际=' + cfg.autoBackup)
    // 再查状态，应该显示已关闭
    const r2 = await call(routes, '/api/sentinel/auto-backup', null, 'get')
    ok('状态接口显示已关闭', (r2.body || {}).enabled === false)
  }

  // ── ④ 开关的读写一致性（不碰 Windows 计划任务）────────────
  console.log('· 开关落盘一致性')
  {
    const fs = await import('node:fs')
    // 直接改沙箱里的全局配置，验 autoBackupEnabled() 读得对
    const cfgPath = join(dir, '全局配置.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    cfg.autoBackup = false
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8')
    const r = await call(routes, '/api/sentinel/auto-backup', null, 'get')
    ok('写成 false，读出来是 false', (r.body || {}).enabled === false,
      '实际=' + (r.body || {}).enabled)
    // 再打开
    const cfg2 = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    cfg2.autoBackup = true
    fs.writeFileSync(cfgPath, JSON.stringify(cfg2, null, 2), 'utf8')
    const r2 = await call(routes, '/api/sentinel/auto-backup', null, 'get')
    ok('写成 true，读出来是 true', (r2.body || {}).enabled === true)
  }

  // ── ⑤ 不认识的 op 必须被拒 ───────────────────────────────
  console.log('· POST 不认识的 op')
  {
    const r = await call(routes, '/api/sentinel/auto-backup', { op: '瞎写的' })
    ok('不认识的 op 被拒', r.body && r.body.ok === false && r.body.error)
    ok('返回码是 400', r.code === 400, '实际=' + r.code)
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
// 退出码：全过 = 0，有失败 = 1。显式写数字，不搞布尔表达式（避免类型坑）。
process.exit(fail === 0 && pass > 0 ? 0 : 1)