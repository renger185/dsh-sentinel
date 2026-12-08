/**
 * 哨兵系统 · 模型链 自测（2026-10-22 01:05）
 *
 * boss 2026-10-22 00:19 反馈：
 *   「今天下午定时任务的会话当中，这些备用的模型并没有起作用」
 *
 * 根因（实测查实，见 技术文档_备用模型失效诊断_20261022.md）：
 *   `modelChain()` **只用来在界面上显示**，派发时压根没调用它
 *   ⇒ 所有哨兵任务都用 DSH 默认模型跑，主模型和 5 个备用**一次都没生效过**。
 *
 * 这个自测验四件事（走 runNow 真实派发路径）：
 *   ① 派发时**真的**用主模型（不是 DSH 默认模型）
 *   ② **只有限流类错误才换下一个**（boss 00:50 拍板的口径）
 *   ③ 其他错误（脚本错/参数错）**不换**——换了也是同样的错
 *   ④ 链走完还限流 → 报错要说清「试过哪些模型」
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵模型链自测_20261022.mjs"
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

const FALLBACKS = [
  { id: 'fb1::m1', provider: 'fb1', providerName: 'FB1', model: 'm1', name: 'M1', label: 'FB1 / M1' },
  { id: 'fb2::m2', provider: 'fb2', providerName: 'FB2', model: 'm2', name: 'M2', label: 'FB2 / M2' },
]
const PRIMARY = { id: 'main::p1', provider: 'main', providerName: 'MAIN', model: 'p1', name: 'P1', label: 'MAIN / P1' }

// 假 agent：模拟「跑通了」
function fakeAgentOk(sid) {
  return {
    agent: {
      ctx: { on: () => {} },
      session: { id: sid },
      whenIdle: async () => {},
      followup: async () => {},
    },
    dispose: () => {},
  }
}

function makeSandbox(fallbacks, primary) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_mc_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py']) {
    copyFileSync(join(SRC, f), join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({
    fallbacks, autoBackup: false,
  }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  for (const [name, m] of Object.entries(primary || {})) {
    writeFileSync(join(dir, '任务配置', name + '.json'),
      JSON.stringify({ id: name, model: m }, null, 2), 'utf8')
  }
  return dir
}

function makeCtx(createImpl) {
  const routes = new Map()
  const cleanups = []
  const created = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) {
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) }
      }
      if (name === 'agentPresets') {
        return { select: async () => ({}), recompose: async () => ({}) }
      }
      return null
    },
    agents: {
      create: async (params) => {
        created.push({
          sessionId: params.sessionId,
          agentOptions: params.agentOptions,
        })
        return createImpl(params, created.length)
      },
    },
    sessionProjections: {
      // 模拟「这一轮真的跑过」：有工具痕迹 + 有回复
      stateOf: (session, key) => {
        if (key === 'turnOutline') return { turns: [{ response: '好的，已完成' }] }
        if (key === 'sessionStats') return { val: { toolMs: 12, steps: 3 } }
        if (key === 'tokenUsage') return { val: { totals: { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 0 } } }
        return null
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) },
    schedule: null,
  }
  return { ctx, routes, cleanups, created }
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 跑一条任务（建 → 手动触发 → 等它跑完） */
async function runTask(routes, dir, title, model) {
  await call(routes, '/api/sentinel/own-task', {
    op: 'create', title, prompt: '跑一下这个', at: '09:00',
    runKind: 'daily', mode: 'daily', ...(model ? { model } : {}),
  })
  await call(routes, '/api/sentinel/own-task', { op: 'runNow', id: title })
  // runNow 是后台跑（不 await），轮询等它落账。
  // ⚠️ 等待窗口要够长：链走完 3 个模型 = 中间等 2 次 10 秒 = **20 秒**以上。
  //    原来只等 18 秒 → 场景④（链走完）会误判成「没跑完」。
  for (let i = 0; i < 150; i++) {
    await sleep(300)
    const items = JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8')).items || []
    const t = items.find((x) => x.id === title)
    if (t && t.running === false && t.lastRunAt) return t
  }
  return null
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

async function scenario(name, primary, createImpl, check) {
  console.log('· ' + name)
  const dir = makeSandbox(FALLBACKS, primary)
  const { ctx, routes, cleanups, created } = makeCtx(createImpl)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    await check({ routes, created, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

try {
  // ── ① 派发时用主模型，不是 DSH 默认模型 ─────────────────────
  await scenario(
    '① 派发时真的用主模型（不是 DSH 默认模型）',
    { 'T1': PRIMARY },
    async (params) => fakeAgentOk(params.sessionId),
    async ({ routes, created, dir }) => {
      const t = await runTask(routes, dir, 'T1', PRIMARY)
      ok('任务跑完了', !!t && t.lastError === '', t ? t.lastError : '没跑完')
      ok('create 被调了 1 次', created.length === 1, '实际=' + created.length)
      const ao = created[0] && created[0].agentOptions
      ok('传给 DSH 的就是主模型', ao && ao.model === 'p1' && ao.provider === 'main',
        JSON.stringify(ao))
      ok('**不是** DSH 默认模型', !(ao && ao.model === 'default-model'), JSON.stringify(ao))
      ok('记下了「实际用了哪个模型」', t && t.lastUsedModel === 'MAIN / P1',
        t ? String(t.lastUsedModel) : '(没记)')
    },
  )

  // ── ② 限流 → 等 10 秒 → 换下一个 ──────────────────────────
  await scenario(
    '② 限流才换下一个模型（boss 00:50 定的口径）',
    { 'T2': PRIMARY },
    async (params, n) => {
      if (n === 1) throw new Error('429 Too Many Requests: 触发限流，请稍后重试')
      return fakeAgentOk(params.sessionId)
    },
    async ({ routes, created, dir }) => {
      const t0 = Date.now()
      const t = await runTask(routes, dir, 'T2', PRIMARY)
      const spent = Date.now() - t0
      ok('限流后换到备用模型并跑成了', !!t && t.lastError === '', t ? t.lastError : '没跑完')
      ok('create 被调了 2 次（主模型 + 备用1）', created.length === 2, '实际=' + created.length)
      ok('第一次用主模型', created[0] && created[0].agentOptions.model === 'p1',
        JSON.stringify(created[0] && created[0].agentOptions))
      ok('第二次用备用1', created[1] && created[1].agentOptions.model === 'm1',
        JSON.stringify(created[1] && created[1].agentOptions))
      ok('**换了之前等了 10 秒**（boss 10-19 定的）', spent >= 10000, '实际=' + spent + 'ms')
      ok('记下了试过哪些模型', t && Array.isArray(t.modelTried) && t.modelTried.length === 2,
        t ? JSON.stringify(t.modelTried) : '(没记)')
      // ⚠️ 2026-10-22 01:25 加：换模型必须换会话 id
      //   （同一个 id 第二次 create 会报「会话已存在」→ 那不是限流 → 链走不下去）
      ok('**换模型时换了会话 id**',
        created[0].sessionId !== created[1].sessionId,
        created[0].sessionId + ' vs ' + created[1].sessionId)
    },
  )

  // ── ③ 非限流错误不换 ───────────────────────────────────────
  await scenario(
    '③ 非限流错误不换模型（换了也是同样的错）',
    { 'T3': PRIMARY },
    async () => { throw new Error('脚本不存在：<示例缺失脚本>') },
    async ({ routes, created, dir }) => {
      const t = await runTask(routes, dir, 'T3', PRIMARY)
      ok('任务确实失败了', !!t && t.lastError !== '', t ? 'lastError=' + t.lastError : '没跑完')
      ok('**只调了 1 次**（没换模型）', created.length === 1, '实际=' + created.length)
      ok('错误里说的是真错误（不是限流）', t && !/限流|429/.test(t.lastError),
        t ? t.lastError : '')
    },
  )

  // ── ④ 链走完还限流 → 报错说清试过哪些 ──────────────────────
  await scenario(
    '④ 链走完还限流 → 报错说清「试过哪些模型」',
    { 'T4': PRIMARY },
    async () => { throw new Error('429 rate limit exceeded') },
    async ({ routes, created, dir }) => {
      const t = await runTask(routes, dir, 'T4', PRIMARY)
      ok('任务失败了', !!t && t.lastError !== '')
      ok('**3 个模型都试过了**（主 + 备用1 + 备用2）', created.length === 3, '实际=' + created.length)
      ok('报错里说清了试过哪些',
        t && /试过\s*3\s*个模型/.test(t.lastError), t ? t.lastError : '')
      ok('**换模型时换了会话 id**（同一个 id 第二次 create 会报「会话已存在」）',
        new Set(created.map((c) => c.sessionId)).size === 3,
        created.map((c) => c.sessionId).join(' | '))
    },
  )

  // ── ⑤ 没配主模型的老任务：行为不变（用 DSH 默认模型）───────
  await scenario(
    '⑤ 没配主模型的老任务：行为不变（仍用 DSH 默认模型）',
    {},
    async (params) => fakeAgentOk(params.sessionId),
    async ({ routes, created, dir }) => {
      const t = await runTask(routes, dir, 'T5', null)
      ok('任务跑完了', !!t && t.lastError === '', t ? t.lastError : '没跑完')
      const ao = created[0] && created[0].agentOptions
      ok('用的是 DSH 默认模型（老行为没变）',
        ao && ao.model === 'default-model', JSON.stringify(ao))
      ok('界面能看出「这条走的是默认模型」',
        t && t.lastUsedModel === 'dsh-default / default-model',
        t ? String(t.lastUsedModel) : '(没记)')
    },
  )
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e))
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 6).join('\n'))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
