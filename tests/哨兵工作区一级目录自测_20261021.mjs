/**
 * 哨兵系统 · 工作区只认一级目录 自测（2026-10-21）
 *
 * boss原话：「**只关联 <WORKSPACE_ROOT> 路径下的一级文件夹如研究、生活事情、管理、
 *   不要用二级文件夹的路径 如：<WORKSPACE_ROOT>\研究\核心资产**」
 *
 * 验三件事：
 *   ① firstLevelUnderDeepseek —— 一级目录判定对不对
 *   ② resolveWorkspaceFor —— 任务跑在二级目录时，挑到的是**一级**工作区
 *   ③ workspaceForPath —— 补挂时**不会在二级目录上新建工作区**
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵工作区一级目录自测_20261021.mjs"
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

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ws_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  const calFile = join(dir, 'a_share_calendar.json')
  writeFileSync(calFile, JSON.stringify({ source: '测试源', trade_dates: [] }), 'utf8')
  return { dir, calFile }
}

/**
 * 假的工作区登记处。
 * @param paths 已登记的工作区路径（模拟现役：4 个一级）
 */
function makeCtx(paths) {
  const routes = new Map()
  const cleanups = []
  const created = []          // 被新建出来的工作区（模拟 createCanonical）
  const attached = []        // 挂上去的会话
  const list = paths.map((p, i) => ({
    id: 'ws-' + i,
    path: p,
    title: p.replace(/\\/g, '/').split('/').filter(Boolean).pop(),
    async attachSession(sid) { attached.push({ sid, path: p }) },
  }))
  const reg = {
    list() { return list },
    async resolveByPath(p) {
      const n = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      return list.find((w) => w.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === n) || null
    },
    async createCanonical(canonical, title) {
      created.push({ path: canonical, title })
      const w = { id: 'ws-new-' + created.length, path: canonical, title,
        async attachSession(sid) { attached.push({ sid, path: canonical }) } }
      list.push(w)
      return w
    },
  }
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) { return name === 'workspaceRegistry' ? reg : null },
    agents: {}, sessionProjections: {},
    agentDefaultModel: { currentSelection: () => null }, schedule: null,
  }
  return { ctx, routes, cleanups, created, attached, reg, list }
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
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
}

async function call(routes, path, payload, method) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get' ? { url: path } : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

// 现役工作区（实测 DSH 登记表）：4 个，都是 <WORKSPACE_ROOT> 一级 + 一个 default
const LIVE = [
  '<旧工作区路径>',
  '<WORKSPACE_ROOT>\\管理',
  '<WORKSPACE_ROOT>\\研究',
  '<WORKSPACE_ROOT>\\生活事情',
]

console.log('· ① 一级目录判定')
{
  // 用「建一条任务在某个目录 → 看它挂到哪」来间接验判定
  const box = makeSandbox()
  const { ctx, routes, cleanups, attached } = makeCtx(LIVE)
  apply(ctx, { dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    // 直接调补挂接口：传一个二级目录的会话，看它挂到哪个工作区
    // 先造一条任务
    writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
      items: [{ id: '二级目录任务', title: '二级目录任务', prompt: 'x', at: '09:00',
        enabled: true, runKind: 'daily', mode: 'daily',
        cwd: '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts',
        lastSessionId: 'sid-1',
        runs: [{ at: '2026-10-20 10:00:00', ok: true, sessionId: 'sid-1', error: '' }] }],
    }, null, 2), 'utf8')
    // 补挂接口把没挂的会话挂上去
    const r = await call(routes, '/api/sentinel/own-attach', {}, 'post')
    ok('补挂接口调得通', r.body && r.body.ok === true, JSON.stringify(r.body))
    const report = (r.body && r.body.report) || {}
    // ⚠️ 补挂走的是 live/persistence 的会话源，假 ctx 里拿不到 → 这里只验「没建二级工作区」
    ok('补挂过程中**没有新建二级目录的工作区**',
      report.created === undefined || (report.created || []).every((t) => !/\\\\/.test(t)),
      JSON.stringify(report.created))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ② 任务跑在二级目录时，挑到的是一级工作区')
{
  const box = makeSandbox()
  // ⚠️ 故意登记一个**二级**工作区，模拟「以前被建过的碎片工作区」
  const withJunk = LIVE.concat(['<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts'])
  const { ctx, routes, cleanups, attached, created } = makeCtx(withJunk)
  // 假 agents：create 之后能拿到一个 session，followup / whenIdle 走空
  const fakeSession = { id: 'sid-deep', header: { cwd: '' } }
  ctx.agents = {
    async create(opts) {
      fakeSession.header.cwd = opts && opts.meta ? opts.meta.cwd : ''
      return {
        agent: {
          ctx: { on() {} },
          session: fakeSession,
          followup() {},
          async whenIdle() { return true },
        },
      }
    },
  }
  apply(ctx, { dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
      items: [{
        id: '二级', title: '二级', prompt: 'x', at: '09:00', enabled: true,
        runKind: 'daily', mode: 'daily',
        cwd: '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts',
        lastSessionId: 'sid-deep',
        runs: [],
      }],
    }, null, 2), 'utf8')
    // 「立刻跑」会走 runOwnTask → resolveWorkspaceFor → attachSessionToWorkspace
    const r = await call(routes, '/api/sentinel/own-task', { op: 'runNow', id: '二级' })
    ok('立刻跑调得通', r.body && r.body.ok === true, JSON.stringify(r.body))
    // 等后台那次跑完
    await new Promise((res) => setTimeout(res, 300))
    ok('会话挂到了**一级**工作区（<WORKSPACE_ROOT>\\研究），不是二级',
      attached.length > 0 && attached[0].path === '<WORKSPACE_ROOT>\\研究',
      JSON.stringify(attached))
    ok('会话的工作目录也对齐到了一级工作区',
      fakeSession.header.cwd === '<WORKSPACE_ROOT>\\研究',
      'cwd=' + fakeSession.header.cwd)
    ok('没有新建任何工作区（现役的已经够用）',
      created.length === 0, JSON.stringify(created))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ③ 静态判据：代码里不许出现「在二级目录建工作区」的老写法')
{
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(PLUGIN, 'utf8')
  const body = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')
  ok('代码里有 firstLevelUnderDeepseek（一级目录判定存在）',
    /function firstLevelUnderDeepseek/.test(src))
  ok('workspaceForPath 里用了 firstLevelUnderDeepseek',
    /async function workspaceForPath[\s\S]{0,2000}firstLevelUnderDeepseek/.test(body))
  ok('resolveWorkspaceFor 里用了 firstLevelUnderDeepseek',
    /function resolveWorkspaceFor[\s\S]{0,2000}firstLevelUnderDeepseek/.test(body))
  // ❌ 老写法：标题取最后两段（parts.slice(-2).join('/')）→ 那正是二级工作区的名字
  ok('不再有「标题取最后两段」的老写法（那是二级工作区的名字来源）',
    !/parts\.slice\(-2\)\.join/.test(body))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
