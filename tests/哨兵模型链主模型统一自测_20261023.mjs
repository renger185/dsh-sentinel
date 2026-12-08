/**
 * 哨兵 · 「主模型 + 5 个备用放一处」自测（2026-10-23 19:05）
 *
 * boss 2026-10-23 18:5x 定：
 *   「我建议你最好是放在备选模型一块儿里面。
 *     一个主模型，后面 5 个备用模型，全部都放在里面」
 *
 * 【背景】
 *   原来主模型在 DSH「设置」里改、备用链在哨兵插件面板里改 ⇒ **两处分开** ⇒ 极易配错
 *   （boss 18:4x 就问「主模型在哪儿设置」）。
 *   ⇒ 现在：主模型 + 5 个备用，都在「模型链（全局）」这一个面板里。
 *
 * 【链的第一位的优先级（改完的口径）】
 *   **全局主模型** → 任务自己配的主模型 → DSH 默认模型 → 备用链
 *   · 设了全局主模型 ⇒ 所有任务都以它为主模型（比 DSH 默认模型优先）
 *   · 没设全局主模型 ⇒ **行为跟以前完全一样**（用 DSH 默认模型），不改老任务的表现
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵模型链主模型统一自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '　' + extra : '')) }
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}

function makeCtx(defaultModel) {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => defaultModel }
      if (name === 'agentPresets') return { select: async () => ({}) }
      return null
    },
    agents: { create: async () => ({ agent: { ctx: { on: () => {} }, session: {}, whenIdle: async () => {}, followup: async () => {} }, dispose: () => {} }) },
    sessionProjections: { stateOf: () => null },
    agentDefaultModel: { currentSelection: () => defaultModel },
    schedule: null,
  }
  return { ctx, routes, cleanups }
}

const DSH_DEFAULT = { provider: 'dsh-default', model: 'default-model' }

async function withSentinel(cfg, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-chain-'))
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({
    items: [{ id: 'T1', title: 'T1', enabled: true, at: '11:30', mode: 'daily',
              cwd: '<WORKSPACE_ROOT>\\管理', prompt: 'x' }],
  }, null, 2), 'utf8')
  // 全局配置：主模型 + 3 个备用
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify(cfg, null, 2), 'utf8')
  const { ctx, routes, cleanups } = makeCtx(DSH_DEFAULT)
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

const F1 = { id: 'p1::m1', provider: 'p1', providerName: 'P1', model: 'm1', name: 'M1', label: 'P1 / M1' }
const F2 = { id: 'p2::m2', provider: 'p2', providerName: 'P2', model: 'm2', name: 'M2', label: 'P2 / M2' }
const F3 = { id: 'p3::m3', provider: 'p3', providerName: 'P3', model: 'm3', name: 'M3', label: 'P3 / M3' }
const PRIM = { id: 'gp::gm', provider: 'gp', providerName: 'GP', model: 'gm', name: 'GM', label: 'GP / GM' }

console.log('=== 哨兵 · 「主模型 + 5 个备用放一处」自测 ===')
console.log('')

// ── ① 没设全局主模型 ⇒ 行为跟以前完全一样（第一位是 DSH 默认模型）──
await withSentinel({ fallbacks: [F1, F2, F3] }, async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/own-tasks').handler({ url: '/api/sentinel/own-tasks', method: 'GET' }, res)
  const t = res.body.items[0]
  ok('① 没设全局主模型 ⇒ 第一位仍是 DSH 默认模型',
    t.effectiveChain[0] === 'dsh-default / default-model', t.effectiveChain.join(' → '))
  ok('① 后面的备用链照旧跟在那',
    t.effectiveChain.slice(1).join('|') === 'P1 / M1|P2 / M2|P3 / M3', t.effectiveChain.join(' → '))
  ok('① 标记为「走默认模型」', t.usingDefaultModel === true)
  // ⚠️⚠️ 2026-10-23 19:15 补（boss 18:5x 那个改动把它暴露出来的真 bug）：
  //   原来 modelChain() 在没配主模型时**整个返回备用链** ⇒ 备用链第一位顶到链头、
  //   DSH 默认模型被挤到后面 ⇒ 显示侧说「走默认模型」而执行侧拿备用当主模型（**假绿**）。
  ok('①⭐ 第一位**不是**备用链的第一位（这是刚才那个假绿 bug）',
    t.effectiveChain[0] !== 'P1 / M1', t.effectiveChain.join(' → '))
  ok('①⭐ 备用链第一位出现在第二位',
    t.effectiveChain[1] === 'P1 / M1', t.effectiveChain.join(' → '))
})

// ── ② 设了全局主模型 ⇒ 第一位是它，且所有任务共用 ──
await withSentinel({ primary: PRIM, fallbacks: [F1, F2, F3] }, async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/own-tasks').handler({ url: '/api/sentinel/own-tasks', method: 'GET' }, res)
  const t = res.body.items[0]
  ok('② 设了全局主模型 ⇒ 第一位是它', t.effectiveChain[0] === 'GP / GM', t.effectiveChain.join(' → '))
  ok('② 备用链紧跟其后',
    t.effectiveChain.slice(1).join('|') === 'P1 / M1|P2 / M2|P3 / M3', t.effectiveChain.join(' → '))
  ok('② 不再标记为「走默认模型」', t.usingDefaultModel === false)
  ok('② 全局主模型标签传给前端', t.globalPrimaryLabel === 'GP / GM', t.globalPrimaryLabel)
})

// ── ③ settings 接口要能读出主模型 ──
await withSentinel({ primary: PRIM, fallbacks: [F1, F2] }, async ({ routes }) => {
  const res = makeRes()
  await routes.get('/api/sentinel/settings').handler({ url: '/api/sentinel/settings', method: 'GET' }, res)
  ok('③ settings 接口返回主模型', res.body.primary && res.body.primary.id === 'gp::gm',
    JSON.stringify(res.body.primary))
  ok('③ settings 接口仍返回备用链', (res.body.fallbacks || []).length === 2)
})

// ── ④ 保存：能存主模型 ──
await withSentinel({ fallbacks: [F1] }, async ({ routes, dir }) => {
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify({
    op: 'setGlobalFallbacks', primary: PRIM, fallbacks: [F1, F2],
  }), 'utf8')
  await routes.get('/api/sentinel/edit').handler({
    url: '/api/sentinel/edit', method: 'POST', [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  ok('④ 保存主模型成功', res.body.ok === true, JSON.stringify(res.body).slice(0, 200))
  const saved = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
  ok('④ 主模型真落盘了', saved.primary && saved.primary.id === 'gp::gm', JSON.stringify(saved.primary))
  ok('④ 备用链也落盘了', (saved.fallbacks || []).length === 2)
})

// ── ⑤ 主模型跟备用重复 ⇒ **5 个备用一个都不能少**（boss 19:2x 报的真 bug）──
//   ⭐ 2026-10-23 19:35：原来这里做的是「主模型跟备用重复 ⇒ 把那个备用 splice 掉」
//      ⇒ boss在「主模型」和「备选 5」选了同一个，**第 5 个被悄悄删了**
//      ⇒ 界面上「第 5 个模型写入不了、保存不了」。
//      ⇒ 现在：**保留boss选的 5 个，一个都不删**（链里去重即可）。
await withSentinel({ fallbacks: [F1] }, async ({ routes, dir }) => {
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify({
    op: 'setGlobalFallbacks', primary: F1, fallbacks: [F1, F2],
  }), 'utf8')
  await routes.get('/api/sentinel/edit').handler({
    url: '/api/sentinel/edit', method: 'POST', [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  const saved = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
  ok('⑤ 主模型跟备用重复 ⇒ **备用一个都不删**（boss选的位置是他的选择）',
    (saved.fallbacks || []).length === 2,
    '实际 %d 个：%s' % (saved.fallbacks || []).length,
    (saved.fallbacks || []).map((x) => x.id).join(','))
  ok('⑤ 主模型照样存下来了',
    saved.primary && saved.primary.id === 'gp::gm' || saved.primary && saved.primary.id === 'p1::m1',
    JSON.stringify(saved.primary))
})

// ── ⑤之二 同一个模型选两次 ⇒ 也保留（不悄悄丢）──
await withSentinel({ fallbacks: [F1] }, async ({ routes, dir }) => {
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify({
    op: 'setGlobalFallbacks', fallbacks: [F1, F1, F2, F2, F3, F3],
  }), 'utf8')
  await routes.get('/api/sentinel/edit').handler({
    url: '/api/sentinel/edit', method: 'POST', [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  const saved = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
  ok('⑤之二 同一个模型选两次 ⇒ 也保留（最多 5 个）',
    (saved.fallbacks || []).length === 5, '实际 %d 个' % (saved.fallbacks || []).length)
})

// ── ⑥ 主模型留空 ⇒ 沿用 DSH 默认模型（老行为不变）──
await withSentinel({ fallbacks: [F1] }, async ({ routes, dir }) => {
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify({
    op: 'setGlobalFallbacks', primary: null, fallbacks: [F1],
  }), 'utf8')
  await routes.get('/api/sentinel/edit').handler({
    url: '/api/sentinel/edit', method: 'POST', [Symbol.asyncIterator]: async function* () { yield buf },
  }, res)
  const saved = JSON.parse(readFileSync(join(dir, '全局配置.json'), 'utf8'))
  ok('⑥ 主模型留空 ⇒ 不写 primary 字段', !saved.primary, JSON.stringify(saved.primary))
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
