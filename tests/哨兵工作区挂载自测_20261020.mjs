/**
 * 哨兵系统 · 工作区挂载自测（2026-10-20）
 *
 * 背景：boss发现「下午执行了两个任务，但都没有在新的会话窗口看到它们」。
 * 查实的原因：哨兵任务用 ctx.agents.create() 直接建会话，
 * **从没调用 workspace.attachSession()** —— DSH 左侧的会话是按工作区分组显示的，
 * 不挂工作区的会话落在「未分组」里，boss在左侧的工作区下面看不到。
 *
 * 这个自测验三件事：
 *   ① 派发时**真的**调了 attachSession（没挂 = 白干）
 *   ② 会话的 cwd 被对齐到**所属工作区**（DSH 挂会话时要求两者相等）
 *   ③ 任务跑在**子目录**时，也能找到该挂的工作区（往上收最近的一层）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵工作区挂载自测_20261020.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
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

const dir = mkdtempSync(join(tmpdir(), 'sentinel_ws_'))
copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
copyFileSync(join(SRC, '法定节假日.json'), join(dir, '法定节假日.json'))
writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
mkdirSync(join(dir, '任务配置'), { recursive: true })
writeFileSync(join(dir, 'a_share_calendar.json'), JSON.stringify({
  source: '测试源', range: ['2026-01-01', '2026-12-31'],
  trade_dates: ['2026-10-19', '2026-10-20', '2026-10-21'],
}), 'utf8')

// ── 假的工作区登记处（模仿 DSH 的 workspaceRegistry）────────────────
const WORKSPACES = [
  { id: 'ws-touzhen', title: '研究', path: '<WORKSPACE_ROOT>/研究', sessionIds: [] },
  { id: 'ws-zongwu', title: '管理', path: '<WORKSPACE_ROOT>/管理', sessionIds: [] },
]
const attached = []
for (const w of WORKSPACES) {
  w.attachSession = async (sid) => {
    // DSH 的真实校验：会话的 cwd 必须正好等于工作区路径
    const cwd = String(createdCwd.get(sid) || '')
    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (norm(cwd) !== norm(w.path)) {
      throw new Error("cannot attach session '" + sid + "' to workspace '" + w.path
        + "': its cwd resolves to '" + cwd + "'")
    }
    if (!w.sessionIds.includes(sid)) w.sessionIds.unshift(sid)
    attached.push({ sid, ws: w.title, path: w.path })
  }
}
const createdCwd = new Map()

const routes = new Map()
const cleanups = []
const ctx = {
  webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
  get(name) {
    if (name === 'workspaceRegistry') {
      return {
        list() { return WORKSPACES },
        get(id) { return WORKSPACES.find((w) => w.id === id) },
      }
    }
    return null
  },
  agents: {
    create: async (opts) => {
      createdCwd.set(opts.sessionId, String(opts.meta?.cwd || ''))
      const agent = {
        session: { id: opts.sessionId },
        ctx: { on() { } },
        followup() { },
        whenIdle: async () => { },
      }
      return { agent, dispose() { } }
    },
  },
  sessionProjections: { stateOf: () => ({ turns: [{ response: '好' }] }) },
  agentDefaultModel: { currentSelection: () => null },
  schedule: null,
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}
async function call(path, payload) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
  await route.handler({
    url: path,
    [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)
apply(ctx, {
  dir,
  python: PYTHON,
  calendarFile: join(dir, 'a_share_calendar.json'),
  taskCwd: '<WORKSPACE_ROOT>/管理',
})

try {
  console.log('· ① 任务跑在工作区本身（管理）')
  let r = await call('/api/sentinel/own-task', {
    op: 'create', title: '挂载·管理', prompt: '跑一下', at: '03:17',
    cwd: '<WORKSPACE_ROOT>/管理',
  })
  ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))
  r = await call('/api/sentinel/own-task', { op: 'runNow', id: '挂载·管理' })
  ok('手动跑没报错', r.body && r.body.ok === true, JSON.stringify(r.body))
  ok('真的调了 attachSession（挂了工作区）', attached.length >= 1, JSON.stringify(attached))
  const a1 = attached.find((x) => x.sid === r.body.sessionId)
  ok('挂到了「管理」这个工作区', a1 && a1.ws === '管理', JSON.stringify(a1))
  ok('会话的 cwd 对齐到了工作区路径',
    a1 && String(createdCwd.get(a1.sid)).replace(/\\/g, '/').toLowerCase() === 'e:/deepseek/管理',
    createdCwd.get(a1.sid))

  console.log('· ② 任务跑在子目录（缠论分析\\脚本）→ 要往上找到「研究」')
  attached.length = 0
  r = await call('/api/sentinel/own-task', {
    op: 'create', title: '挂载·子目录', prompt: '跑一下', at: '03:17',
    cwd: '<WORKSPACE_ROOT>/研究/核心资产/缠论分析/脚本',
  })
  ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))
  r = await call('/api/sentinel/own-task', { op: 'runNow', id: '挂载·子目录' })
  ok('手动跑没报错', r.body && r.body.ok === true, JSON.stringify(r.body))
  const a2 = attached.find((x) => x.sid === r.body.sessionId)
  ok('挂到了「研究」这个工作区（往上找的那层）', a2 && a2.ws === '研究', JSON.stringify(a2))
  ok('会话的 cwd 跟着工作区走（DSH 挂会话要求两者相等）',
    a2 && String(createdCwd.get(a2.sid)).replace(/\\/g, '/').toLowerCase() === 'e:/deepseek/研究',
    createdCwd.get(a2.sid))

  console.log('· ③ 目录不属于任何工作区 → 挂不上，但**不能拦住任务**')
  attached.length = 0
  r = await call('/api/sentinel/own-task', {
    op: 'create', title: '挂载·野目录', prompt: '跑一下', at: '03:17',
    cwd: '<示例目录>',
  })
  ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))
  r = await call('/api/sentinel/own-task', { op: 'runNow', id: '挂载·野目录' })
  ok('手动跑照样成功（挂不上不拦任务）', r.body && r.body.ok === true, JSON.stringify(r.body))
  ok('确实没挂上（诚实：没有工作区可挂）', attached.length === 0, JSON.stringify(attached))
} finally {
  for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
  rmSync(dir, { recursive: true, force: true })
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
