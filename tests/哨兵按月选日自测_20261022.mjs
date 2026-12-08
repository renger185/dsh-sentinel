/**
 * 哨兵系统 · 「按月选日」日期模式 自测（2026-10-22）
 *
 * boss 2026-10-22 15:25 原话：
 *   「而像是财务数据是每季度才更新一次的，所以你应该是每个季度的一号才更新，
 *     当然有些个股是提前发布的可能需要每个月1号更新一次就行，不需要每天都更新。」
 * ⇒ 需要一档能表达「每月几号」「每季几号」的日期模式。
 *
 * 验什么：
 *   ① Python 判据 check_monthly（**唯一事实源**）：11 组
 *   ② 闸门 run_custom_task.py --check（派发器实际问的那条）：4 组
 *   ③ 插件接口：建得出来、存得对、说明对、空选被拒：6 组
 *   ④ 判据单一性（界面/派发器/闸门都问同一处）：4 组
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵按月选日自测_20261022.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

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
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_mo_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py', '法定节假日.json']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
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
    get() { return null },
    agents: {}, sessionProjections: {},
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
    url: url || '/api/sentinel/own-task',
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
const readTasks = () => JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8'))

try {
  // ── ① Python 判据（唯一事实源）────────────────────────────
  console.log('· ① Python 判据 check_monthly')
  {
    const cases = [
      ['每月1号-命中', '2026-11-01', [], [1], true],
      ['每月1号-不命中', '2026-11-02', [], [1], false],
      ['每季1号-10月1日', '2026-10-01', [1, 4, 7, 10], [1], true],
      ['每季1号-11月1日', '2026-11-01', [1, 4, 7, 10], [1], false],
      ['每季1号-次年1月1日', '2027-01-01', [1, 4, 7, 10], [1], true],
      ['每年1月1日-命中', '2027-01-01', [1], [1], true],
      ['每年1月1日-2月1日', '2027-02-01', [1], [1], false],
      ['每月15号-命中', '2026-11-15', [], [15], true],
      ['每月15号-14号', '2026-11-14', [], [15], false],
      ['每月5号15号-5号', '2026-11-05', [], [5, 15], true],
      ['空选=每天都跑', '2026-11-01', [], [], true],
    ]
    const code = `
import sys, json, datetime
sys.path.insert(0, r'${dir.replace(/\\/g, '\\\\')}')
import sentinel_daymodes as m
cases = json.loads(r'''${JSON.stringify(cases)}''')
out = []
for name, ds, ms, dys, want in cases:
    run, reason = m.check_monthly(datetime.date.fromisoformat(ds), ms, dys)
    out.append([name, run, reason])
print(json.dumps(out, ensure_ascii=False))
`
    const out = JSON.parse(execFileSync(PYTHON, ['-X', 'utf8', '-c', code], { encoding: 'utf8', timeout: 60000 }).trim().split(/\r?\n/).pop())
    cases.forEach((c, i) => {
      ok(c[0], out[i][1] === c[4], 'want=' + JSON.stringify(c[4]) + ' got=' + JSON.stringify(out[i][1]))
    })
    ok('空选=每天都跑（2026-10-28 boss定：两样都不选 = 每天算）', out[out.length - 1][1] === true)
  }

  // ── ② 闸门（派发器实际问的那条路）──────────────────────────
  console.log('· ② 闸门 run_custom_task.py --check')
  {
    const gate = (mode, extra) => {
      const args = [join(SRC, 'run_custom_task.py'), '--check', mode].concat(extra || [])
      return JSON.parse(String(execFileSync(PYTHON, ['-X', 'utf8', ...args], { encoding: 'utf8', timeout: 60000 })).trim())
    }
    const g1 = gate('monthly', ['monthDays=1'])
    ok('每月1号 · 今天不是1号 → run=false', g1.run === false, JSON.stringify(g1))
    ok('每月1号 · ok=true（判出来了，不是故障）', g1.ok === true, JSON.stringify(g1))
    ok('每月1号 · 说明里带「几号」', /号/.test(g1.reason || ''), g1.reason)

    const g2 = gate('monthly', ['months=1,4,7,10', 'monthDays=1'])
    ok('每季1号 · 今天10月22日 → run=false', g2.run === false, JSON.stringify(g2))
    ok('每季1号 · ok=true', g2.ok === true, JSON.stringify(g2))

    const g3 = gate('monthly', [])
    ok('空选 → ok=true（每天都跑，不是故障）', g3.ok === true, JSON.stringify(g3))
    ok('空选 → run=true（boss 2026-10-28 定：两空=每天）', g3.run === true, JSON.stringify(g3))

    const today = new Date()
    const dom = String(today.getDate())
    const g4 = gate('monthly', ['monthDays=' + dom])
    ok('每月' + dom + '号 · 今天正好' + dom + '号 → run=true', g4.run === true, JSON.stringify(g4))
  }

  // ── ③ 插件接口：建得出来 / 存得对 / 说明对 / 空选被拒 ─────
  console.log('· ③ 插件接口（建任务 → 存字段 → 说明文案）')
  {
    // ③-1 日期模式清单接口应报出 7 档
    const dm = await call(routes, '/api/sentinel/day-modes', null, 'get')
    const ids = (dm.body.modes || []).map((m) => m.id)
    ok('日期模式清单接口有响应', dm.body && dm.body.ok === true, JSON.stringify(dm.body).slice(0, 200))
    ok('档位齐全（2026-12-02 起九档：含 ondate / everyndays）', ids.length === 9
      && ['monthly', 'ondate', 'everyndays'].every((x) => ids.includes(x)), JSON.stringify(ids))
    ok('七档含 monthly', ids.includes('monthly'), JSON.stringify(ids))
    ok('每档都有说明', (dm.body.modes || []).every((m) => !!m.hint && m.hint.length > 4))

    // ③-2 每季1号：建得出来、存得对
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '每季1号刷新', prompt: 'p', at: '10:20',
      runKind: 'daily', mode: 'monthly', months: [1, 4, 7, 10], monthDays: [1],
    })
    ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const t = readTasks().items.find((x) => x.id === '每季1号刷新')
    ok('mode 存成 monthly', t && t.mode === 'monthly')
    ok('months 存对了 [1,4,7,10]', t && JSON.stringify(t.months) === '[1,4,7,10]', JSON.stringify(t && t.months))
    ok('monthDays 存对了 [1]', t && JSON.stringify(t.monthDays) === '[1]', JSON.stringify(t && t.monthDays))
    const r2 = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t2 = (r2.body.items || []).find((x) => x.id === '每季1号刷新')
    ok('说明写出月份和几号', t2 && /1月/.test(String(t2.modeText)) && /号/.test(String(t2.modeText)),
      JSON.stringify(t2 && t2.modeText))

    // ③-3 每月1号：months 空也允许
    const r3 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '每月1号刷新', prompt: 'p', at: '10:20',
      runKind: 'daily', mode: 'monthly', months: [], monthDays: [1],
    })
    ok('每月1号建得出来（months 空）', r3.body && r3.body.ok === true, JSON.stringify(r3.body).slice(0, 150))
    const t3 = readTasks().items.find((x) => x.id === '每月1号刷新')
    ok('months 是空数组', t3 && Array.isArray(t3.months) && t3.months.length === 0)

    // ③-4 空选 = 每天都跑（2026-10-28 boss定：不再拦，两样都不选=每天）
    const r4 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '空选测试', prompt: 'p', at: '10:20',
      runKind: 'daily', mode: 'monthly', months: [], monthDays: [],
    })
    ok('空选能建（两样都不选=每天都跑）',
      r4.body && r4.body.ok === true
        && Array.isArray(r4.body.item.months) && r4.body.item.months.length === 0
        && Array.isArray(r4.body.item.monthDays) && r4.body.item.monthDays.length === 0,
      JSON.stringify(r4.body).slice(0, 150))

    // ③-5 非法月份/几号要被拒
    const r5 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '非法月', prompt: 'p', at: '10:20',
      runKind: 'daily', mode: 'monthly', months: [13], monthDays: [32],
    })
    ok('非法月份/几号被拒', r5.body && r5.body.ok === false && !!r5.body.error,
      JSON.stringify(r5.body).slice(0, 150))

    // ③-6 能改（改参数、模式能跟着改）
    const r6 = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '每季1号刷新', mode: 'monthly', months: [1], monthDays: [1], at: '11:00',
    })
    ok('改得动（模式参数 + 时刻一起改）', r6.body && r6.body.ok === true, JSON.stringify(r6.body).slice(0, 150))
    const t6 = readTasks().items.find((x) => x.id === '每季1号刷新')
    ok('改后 months 变成 [1]', t6 && JSON.stringify(t6.months) === '[1]', JSON.stringify(t6 && t6.months))
    ok('改后 at 变成 11:00', t6 && t6.at === '11:00', t6 && t6.at)
  }

  // ── ④ 判据单一性 ──────────────────────────────────────────
  console.log('· ④ 判据单一性（不许两套口径）')
  {
    const idx = readFileSync(PLUGIN, 'utf8')
    const dm = readFileSync(join(SRC, 'sentinel_daymodes.py'), 'utf8')
    const gatePy = readFileSync(join(SRC, 'run_custom_task.py'), 'utf8')
    ok('判据写在 sentinel_daymodes.py 一处', /def check_monthly/.test(dm))
    ok('闸门只调它，不重写一遍', /sentinel_daymodes\.check_monthly/.test(gatePy))
    ok('派发器把 months 传给闸门', /months=/.test(idx))
    ok('派发器把 monthDays 传给闸门', /monthDays=/.test(idx))
    ok('gateOptsFor 传 months', /o\.months\s*=/.test(idx))
    ok('gateOptsFor 传 monthDays', /o\.monthDays\s*=/.test(idx))
    ok('SCHEDULE_MODES 含 monthly', /'monthly'/.test(idx))
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
