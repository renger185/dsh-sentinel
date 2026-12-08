/**
 * 哨兵「历史完成」删除按钮 · 自测（2026-10-22）
 *
 * boss 2026-10-22 17:0x 报的：
 *   「这两个没有删除按钮，不能删除是怎么回事？」（截图里两条失败的记录，会话列是「—」）
 *
 * 根因（两条都真实存在，不是猜）：
 *   ① 前端：没有 sessionId 的行直接渲染成「—」，不给按钮（client.js）
 *   ② 后端：删除接口只认 sessionId，没会话的记录压根匹配不上 → **永远删不掉**
 *
 * 修法：
 *   · 后端加「按 任务+时间 定位」通道（params.keys）
 *   · 前端：没会话的行照样给删除按钮；批量删除的计数和提交也含这类记录
 *
 * ⚠️ 不碰生产数据：所有写操作落在临时目录里，跑完就删。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵历史删除按钮自测_20261022.mjs"
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

/**
 * ⚠️ 2026-10-29 修：造数据的**时间原来写死**（2026-10-22），而查询窗口是「近 7 天」。
 *   ⇒ 一到 10-29，这条数据掉出窗口了 ⇒ 接口回 0 条 ⇒ 自测 4 条假失败。
 *   判据不清就会变成「天天红」，久了没人敢看 ⇒ 改成**相对当下**（现在减 2 小时），
 *   窗口多长都罩得住（7 天窗口内肯定在）。
 */
function atAgo(hours) {
  const d = new Date(Date.now() - hours * 3600000)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}
const AT_WITH_SID = atAgo(3)      // 有会话那条
const AT_NO_SID = atAgo(2)        // 没会话那条（boss截图那两条）
const KEY_NO_SID = AT_NO_SID + '|没会话的任务'

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_del_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py', '法定节假日.json']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  // 造两条任务：一条的运行记录**有**会话 id，一条的**没有**（模拟boss截图那两条）
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({
    items: [
      {
        id: '有会话的任务', title: '有会话的任务', prompt: 'p', at: '09:00',
        runKind: 'daily', mode: 'daily', enabled: true, cwd: '<WORKSPACE_ROOT>/管理',
        lastSessionId: 'sess-A', lastRunDate: '', lastRunAt: '',
        runs: [
          { at: AT_WITH_SID, ok: true, sessionId: 'sess-A', error: '' },
        ],
      },
      {
        id: '没会话的任务', title: '没会话的任务', prompt: 'p', at: '10:00',
        runKind: 'daily', mode: 'daily', enabled: true, cwd: '<WORKSPACE_ROOT>/管理',
        lastSessionId: '', lastRunDate: '', lastRunAt: '',
        runs: [
          { at: AT_NO_SID, ok: false, sessionId: '', error: '会话开成了，但这一轮没跑出内容' },
        ],
      },
    ],
  }, null, 2), 'utf8')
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
apply(ctx, { dir, python: '<PY_INSTALL>\\python.exe', taskCwd: '<WORKSPACE_ROOT>/管理' })
const readTasks = () => JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8'))

try {
  console.log('· ① 历史接口：没会话的记录也在列表里（boss截图那两条）')
  {
    const r = await call(routes, '/api/sentinel/own-history?days=7', null, 'get')
    ok('接口有响应', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 150))
    const rows = r.body.rows || []
    ok('有 2 条记录', rows.length === 2, '实际=' + rows.length)
    const noSid = rows.filter((x) => !x.sessionId)
    ok('其中 1 条没有会话 id', noSid.length === 1, '实际=' + noSid.length)
    ok('没会话那条的 task 是「没会话的任务」',
      noSid[0] && noSid[0].task === '没会话的任务', JSON.stringify(noSid[0]))
    ok('没会话那条的 at 是造数据时的时间（' + AT_NO_SID + '）',
      noSid[0] && noSid[0].at === AT_NO_SID, JSON.stringify(noSid[0] && noSid[0].at))
  }

  console.log('\n· ② 前端：没会话的行也要给删除按钮（不再渲染成「—」）')
  {
    const src = readFileSync(PLUGIN, 'utf8')
    const client = readFileSync(join(SRC, 'plugin', 'client.js'), 'utf8')
    ok('前端去掉了「!s.sessionId 就渲染成 —」的分支',
      !/!s\.sessionId\s*\n\s*\?\s*h\('span', \{ style: \{ fontSize: 11, opacity: 0\.35 \} \}, '—'\)/.test(client))
    ok('前端调 deleteRuns 时会带上 keys（没会话的行）',
      /deleteRuns\(\s*s\.sessionId \? \[s\.sessionId\] : \[\],\s*s\.sessionId \? \[\] : \[rowKey\(s\)\]\)/.test(client))
    ok('批量删除计数含没会话的记录（pickedCount）',
      /const pickedCount = \(\) =>/.test(client))
    ok('批量删除提交时带上 keys',
      /deleteRuns\(p\.sids, p\.keys\)/.test(client))
    ok('后端支持 keys 通道',
      /payload\.keys/.test(src) && /wantedKeys\.has\(key\)/.test(src))
    ok('后端没会话的记录用「时间|任务」定位',
      /const key = sid \|\| \(at \+ '\|' \+ String\(t\.id \|\| ''\)\)/.test(src))
  }

  console.log('\n· ③ 真删：没会话的记录能被删掉（沙箱里跑，不碰生产）')
  {
    const before = readTasks().items.find((x) => x.id === '没会话的任务')
    ok('删之前那条记录还在', before && before.runs.length === 1)
    const r = await call(routes, '/api/sentinel/own-run-delete', {
      ids: [],
      keys: [KEY_NO_SID],
    })
    ok('接口返回 ok', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 250))
    ok('报告删掉了 1 条运行记录', r.body.removedRuns === 1, JSON.stringify(r.body.removedRuns))
    const after = readTasks().items.find((x) => x.id === '没会话的任务')
    ok('清单里那条记录真没了', after && after.runs.length === 0, JSON.stringify(after && after.runs))
    const other = readTasks().items.find((x) => x.id === '有会话的任务')
    ok('别的任务没被动到', other && other.runs.length === 1, JSON.stringify(other && other.runs))
  }

  console.log('\n· ④ 边界：没给任何定位信息要报错（不是静默成功）')
  {
    const r = await call(routes, '/api/sentinel/own-run-delete', { ids: [], keys: [] })
    ok('空请求被拒（400）', r.code === 400 && r.body.ok === false, JSON.stringify(r.body).slice(0, 150))
  }

  console.log('\n· ⑤ 有会话的老路仍然能用（别修坏）')
  {
    const r = await call(routes, '/api/sentinel/own-run-delete', { ids: ['sess-A'] })
    ok('按会话 id 删：接口 ok', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    ok('按会话 id 删：删掉 1 条', r.body.removedRuns === 1, JSON.stringify(r.body.removedRuns))
    const t = readTasks().items.find((x) => x.id === '有会话的任务')
    ok('按会话 id 删：清单里真没了', t && t.runs.length === 0)
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
