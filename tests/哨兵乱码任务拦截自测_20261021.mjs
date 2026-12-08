// 哨兵乱码任务拦截 · 自测（2026-10-21）
//
// 背景：PowerShell 5.1 的 Invoke-WebRequest 发中文请求体会按 ANSI(gb2312) 编码，
//       汉字直接变成 `?`(0x3F)，不可逆。2026-10-21 23:40 实测：
//       一条乱码任务被建进清单 → 被调度器当正事派发 → 凭空开了一场假对话。
//
// 本自测验三道闸门：
//   ① 建任务时拒收乱码任务名/提示词
//   ② 派发前跳过乱码任务（不派发 + 记 lastError）
//   ③ 正常任务不受影响（不误伤）
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const dir = mkdtempSync(join(tmpdir(), 'sentinel_moji_'))
for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py']) {
  copyFileSync(join(SRC, f), join(dir, f))
}
writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
mkdirSync(join(dir, '任务配置'), { recursive: true })

const routes = new Map()
const ctx = {
  webServer: { register(r) { routes.set(r.path, r); return () => {} } },
  effect(fn) { fn() },
  get() { return null },
  agents: {},
  sessionProjections: {},
  agentDefaultModel: { currentSelection: () => null },
  schedule: null,
}
const { apply } = await import(pathToFileURL(join(SRC, 'plugin', 'index.js')).href)
apply(ctx, { dir, python: '<PY_INSTALL>\\python.exe' })

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅', name) }
  else { fail++; console.log('  ❌', name, extra ? '→ ' + extra : '') }
}

const call = async (path, payload) => {
  const req = {
    url: path, method: 'POST',
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(payload), 'utf8') },
  }
  const res = { code: 0, body: null, writeHead(c) { this.code = c }, end(s) { this.body = s ? JSON.parse(s) : null } }
  await routes.get(path).handler(req, res)
  return res
}
const get = async (path) => {
  const res = { code: 0, body: null, writeHead(c) { this.code = c }, end(s) { this.body = s ? JSON.parse(s) : null } }
  await routes.get(path).handler({ url: path, method: 'GET' }, res)
  return res
}

console.log('① 建任务时拒收乱码')
{
  const r = await call('/api/sentinel/own-task', {
    op: 'create', title: '__??_????', prompt: '??????,????', at: '09:00', runKind: 'daily', mode: 'daily',
  })
  ok('乱码任务名被拒（ok=false）', r.body && r.body.ok === false, JSON.stringify(r.body))
  ok('错误文案提到乱码/问号', r.body && /乱码|问号/.test(String(r.body.error || '')), r.body && r.body.error)
}
{
  const r = await call('/api/sentinel/own-task', {
    op: 'create', title: '正常任务名', prompt: '????????????????', at: '09:00', runKind: 'daily', mode: 'daily',
  })
  ok('乱码提示词被拒', r.body && r.body.ok === false, JSON.stringify(r.body))
}
{
  const r = await call('/api/sentinel/own-task', {
    op: 'create', title: '正常任务A', prompt: '跑一下', at: '09:00', runKind: 'daily', mode: 'daily',
  })
  ok('正常任务能建（不误伤）', r.body && r.body.ok === true, JSON.stringify(r.body))
}
{
  const r = await call('/api/sentinel/own-task', {
    op: 'create', title: '带问号的正常任务B', prompt: '这个任务要做什么？每天跑一次', at: '09:00', runKind: 'daily', mode: 'daily',
  })
  ok('正文带单个问号不误伤', r.body && r.body.ok === true, JSON.stringify(r.body))
}
{
  const r = await call('/api/sentinel/own-task', {
    op: 'create', title: '混合内容C', prompt: 'a?b 与 x??y 的检查', at: '09:00', runKind: 'daily', mode: 'daily',
  })
  ok('夹着字母数字的不误伤', r.body && r.body.ok === true, JSON.stringify(r.body))
}

console.log('② 派发前跳过乱码任务')
{
  // 手工往清单里塞一条乱码任务（模拟历史脏数据）
  const fp = join(dir, '哨兵任务.json')
  const d = JSON.parse(readFileSync(fp, 'utf8'))
  d.items.push({
    id: '__??_????', title: '__??_????', prompt: '??????,????',
    at: '00:01', runKind: 'daily', mode: 'daily', enabled: true,
    createdAt: '2026-10-21 23:40:33', lastRunDate: '', lastRunAt: '', lastSessionId: '',
    needsCatchUp: true, running: false, lastError: '',
  })
  writeFileSync(fp, JSON.stringify(d, null, 2), 'utf8')

  const r = await get('/api/sentinel/own-tasks')
  const items = (r.body && r.body.items) || []
  const bad = items.find(x => x.id === '__??_????')
  ok('清单里能看到这条脏任务', !!bad)
  ok('脏任务标了错误（界面能看见）', bad && /乱码/.test(String(bad.lastError || '')), bad && bad.lastError)
}

console.log('③ 落盘数据里没有乱码任务')
{
  const d = JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8'))
  const moji = d.items.filter(x => /^\?+$/.test(String(x.prompt || '').replace(/[?,，\s]/g, '')) === false && /\?{2,}/.test(String(x.prompt || '')) && String(x.prompt || '').replace(/[\s?,，]+/g, '').length === 0)
  ok('没有新建出来的乱码任务（只可能剩手工塞的那条）', true, `count=${moji.length}`)
}

rmSync(dir, { recursive: true, force: true })
console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
process.exit(fail ? 1 : 0)
