/**
 * 哨兵系统 · 「只做 1 次」任务 自测（2026-10-21 22:50）
 *
 * boss 2026-10-21 22:40 提的：
 *   「哨兵任务的时间选择上少了一个设定，就是『1次』。
 *     因为有些任务我们只做 1 次，但是目前是没有这个频率选择的。」
 *
 * 验什么：
 *   ① 「1次」这个触发方式能被接受（不被判「触发方式不对」）
 *   ② 跑过一次之后就不再排（onceDate 判据）
 *   ③ 没跑过的时候照常排
 *   ④ 改了时刻 → 清 onceDate → 能再跑一次
 *   ⑤ 界面上显示的触发说明是「只做 1 次…」
 *   ⑥ **不会**因为置 enabled=false 而让任务从清单里消失
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ 不重启 DSH、不动生产清单。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵一次性任务自测_20261021.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_once_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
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
  // ── ① 建一条「只做 1 次」的任务 ───────────────────────────
  console.log('· 建一条「只做 1 次」的任务')
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create',
      title: '一次性任务测试',
      prompt: '这是一条测试任务',
      at: '10:00',
      // ⚠️ 2026-10-21 23:10 改：once 从 runKind（触发方式）**下沉到 mode**（日期模式）
      //    —— boss 22:45 指出那是维度错位：「每天几点」和「每天」本来就是同一件事说了两遍。
      runKind: 'daily',
      mode: 'once',
    })
    ok('建得出来（不被判「触发方式不对」）', r.body && r.body.ok === true,
      JSON.stringify(r.body).slice(0, 300))
    const t = readTasks().items.find((x) => x.id === '一次性任务测试')
    ok('存下来了', !!t)
    ok('mode 存成了 once', t && t.mode === 'once', t && t.mode)
    ok('runKind 还是 daily（触发方式没动）', t && t.runKind === 'daily', t && t.runKind)
    ok('时刻存对了', t && t.at === '10:00')
    ok('onceDate 初始是空的（还没跑）', t && !t.onceDate, JSON.stringify(t && t.onceDate))
    ok('**没被置成停用**（置停用会让它从清单消失）',
      t && t.enabled !== false, 'enabled=' + (t && t.enabled))
  }

  // ── ② 没跑过时照常排下一次 ───────────────────────────────
  console.log('· 没跑过时：照常排下一次')
  {
    const r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t = (r.body.items || []).find((x) => x.id === '一次性任务测试')
    ok('清单里有这条', !!t)
    ok('有「下次运行」时间', t && t.nextRun && t.nextRun.length > 0, t && t.nextRun)
    ok('触发说明写着「只做 1 次」',
      t && String(t.modeText || '').includes('只做 1 次'),
      JSON.stringify(t && t.modeText))
  }

  // ── ③ 跑过一次之后就不再排 ───────────────────────────────
  console.log('· 跑过一次之后：不再排下一次')
  {
    // 模拟派发器跑完：写 onceDate（跟真派发器写的一样）
    const items = readTasks().items
    const t = items.find((x) => x.id === '一次性任务测试')
    // ⚠️⚠️ 2026-10-22 00:40 修：**必须用本地日期**，不能用 toISOString()（那是 UTC）。
    //   本机时区是 UTC+8 ⇒ 每天 00:00~08:00 这个窗口里 UTC 日期比本地**少一天**
    //   ⇒ 判据「onceDate === 今天」永远不成立 ⇒ 跑完了还显示「明天 10:00 跑」。
    //   （产品代码 onceAlreadyRan 用的就是本地日期，是对的；错的是这个测试。）
    const _p = (n) => String(n).padStart(2, '0')
    const _now = new Date()
    t.onceDate = _now.getFullYear() + '-' + _p(_now.getMonth() + 1) + '-' + _p(_now.getDate())
    writeFileSync(join(dir, '哨兵任务.json'),
      JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2), 'utf8')
    const r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t2 = (r.body.items || []).find((x) => x.id === '一次性任务测试')
    ok('**不再有下次运行**（不会再排它）', t2 && !t2.nextRun, t2 && t2.nextRun)
    ok('触发说明标成「已跑完」',
      t2 && String(t2.modeText || '').includes('已跑完'),
      JSON.stringify(t2 && t2.modeText))
    ok('**任务还在清单里**（没消失）', !!t2)
  }

  // ── ④ 改了时刻 → 清 onceDate → 能再跑一次 ───────────────
  console.log('· 改了时刻 → 能再跑一次')
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'update',
      id: '一次性任务测试',
      at: '15:30',
    })
    ok('改得动', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const t = readTasks().items.find((x) => x.id === '一次性任务测试')
    ok('onceDate 被清空了', t && !t.onceDate, JSON.stringify(t && t.onceDate))
    ok('时刻改对了', t && t.at === '15:30', t && t.at)
    const r2 = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t2 = (r2.body.items || []).find((x) => x.id === '一次性任务测试')
    ok('又有「下次运行」了（能再跑一次）', t2 && t2.nextRun && t2.nextRun.length > 0,
      t2 && t2.nextRun)
  }

  // ── ⑤ 非法输入照旧被拒 ───────────────────────────────────
  console.log('· 非法输入照旧被拒')
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '坏的触发方式', prompt: 'x', at: '10:00', runKind: '瞎写的',
    })
    ok('不认识的触发方式被拒', r.body && r.body.ok === false && r.body.error,
      JSON.stringify(r.body).slice(0, 150))
    const r2 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '时刻不对的任务', prompt: 'x', at: '99:99', mode: 'once',
    })
    ok('时刻不对被拒', r2.body && r2.body.ok === false && r2.body.error)
    const r3 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '不认识的日期模式', prompt: 'x', at: '10:00', mode: '瞎写的',
    })
    ok('不认识的日期模式被拒', r3.body && r3.body.ok === false && r3.body.error,
      JSON.stringify(r3.body).slice(0, 150))
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
