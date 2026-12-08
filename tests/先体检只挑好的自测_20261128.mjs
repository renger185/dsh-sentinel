/**
 * 哨兵 · AI 自动化「先体检、只挑好的、全坏就停手」自测（2026-11-28 23:3x）
 *
 * boss 2026-11-28 23:16 重申的口径（原话拆成三条判据）：
 *   ① **顺序**：开始执行任务之前先检查 6 个模型（1 主 + 5 备）能不能连；
 *      只有判出"能用"才许触发任务。**不是**"先决定干活、干的时候再挑模型"。
 *   ② **只挑好的**：假设 6 个里只有 2、3、5 是好的，执行时**直接选 2、3、5**，
 *      **不许**从 1 撞到 6 挨个试；顺序仍按链上先后（2 在前、5 在后）。
 *   ③ **全坏就等**：6 个全异常 ⇒ 本轮一个任务都不触发，等下一个 30 分钟。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\先体检只挑好的自测_20261128.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { installAiAuto } from '../plugin/ai_auto.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

function localStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

// 6 个模型的链：1 主 + 5 备（跟生产同构，id 用 m1..m6 便于断言）
const PRIMARY = { provider: 'p', model: 'm1' }
const FALLBACKS = [
  { provider: 'p', model: 'm2' },
  { provider: 'p', model: 'm3' },
  { provider: 'p', model: 'm4' },
  { provider: 'p', model: 'm5' },
  { provider: 'p', model: 'm6' },
]
const ALL_IDS = ['p/m1', 'p/m2', 'p/m3', 'p/m4', 'p/m5', 'p/m6']

/**
 * @param {string[]} badIds  体检判定"坏"的那些（provider/model）
 * @param {object}  opts     { freshMinutes: 体检多久之前做的 }
 */
function makeEnv(badIds = [], opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-auto-health-'))
  const created = []          // 建了几个会话（全坏时必须是 0）
  const agentOptions = []     // 每个会话用的是哪个模型
  const prompts = []
  const ageMin = Number.isFinite(opts.freshMinutes) ? opts.freshMinutes : 0
  const checkedAt = new Date(Date.now() - ageMin * 60 * 1000)
  // 体检结果：items 里只放"坏的"（跟生产脚本一致），prod 那条不算网关模型
  writeFileSync(join(dir, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp.call(null) && (function () {
      const d = checkedAt
      const p = (n) => String(n).padStart(2, '0')
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
        + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
    })(),
    ok: true,
    chain_ids: ALL_IDS,
    items: badIds.map((id) => ({ id, state: 'HTTP_502', prod: false, on_chain: true })),
  }))

  const live = new Map()
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (args) => {
          created.push(args.sessionId)
          agentOptions.push(args.agentOptions || {})
          const a = {
            session: { id: args.sessionId },
            model: { current: () => ({ provider: 'p', model: 'm1' }), select: () => {} },
            followup: () => {},
            whenIdle: async () => {},
          }
          live.set(args.sessionId, a)
          return { agent: a }
        },
        get: (id) => live.get(id) || null,
      },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async (p, signal) => {
              if (!signal || typeof signal.throwIfAborted !== 'function') {
                throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
              }
              signal.throwIfAborted()
              prompts.push(p)
            },
            selectModel: async () => {},
          }
        : null),
    },
    dir,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'td-H', title: '[体检自测] 一条普通待办', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => PRIMARY,
    globalFallbacks: () => FALLBACKS,
    setTodoStatus: () => ({ ok: true }),
    archivedSessionIds: () => new Set(),
    findSessionDir: () => 'FAKE_DIR',
    // 会话判定：一律「没跑完」⇒ 让执行器走完换链全程，好观察它试了哪几个
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const s of sids) out[s] = { verdictCode: 'notdone', reason: 'error', why: '自测：一直失败', assist: 0, toolcall: 0 }
      return out
    },
  })
  ai.saveSettings({ enabled: true, stage: 4 })
  ai.decide({ todoId: 'td-H', decision: 'whitelist', scope: '体检自测' })
  return { ai, dir, created, agentOptions, prompts }
}

function auditTypes(dir) {
  const p = join(dir, 'logs', 'AI自动化任务.jsonl')
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

// ── ① 全坏 ⇒ 一个会话都不许开 ────────────────────────────
{
  const env = makeEnv(ALL_IDS)
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()
  ok('全坏①：本轮 ok=false（明确停手）', r.ok === false, JSON.stringify(r).slice(0, 200))
  ok('全坏②：**一个会话都没建**', env.created.length === 0, '建了 ' + env.created.length + ' 个')
  ok('全坏③：说明里写明"等下一个"，不装没事',
    String((r.notes || []).join('')).indexOf('全异常') >= 0 || String((r.notes || []).join('')).indexOf('等下一个') >= 0,
    JSON.stringify(r.notes))
  const evs = auditTypes(env.dir)
  ok('全坏④：审计里记 run-abort', evs.some((e) => e.type === 'run-abort'), JSON.stringify(evs.map((e) => e.type)))
}

// ── ② 只有 2、3、5 好的 ⇒ 只用这三个，顺序 2→3→5 ──────────
{
  const env = makeEnv(['p/m1', 'p/m4', 'p/m6'])
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()
  const used = env.agentOptions.map((o) => String(o.provider || '') + '/' + String(o.model || ''))
  ok('只挑好的①：本轮确实开工了', r.ok === true && env.created.length >= 1, JSON.stringify(r).slice(0, 160))
  ok('只挑好的②：可用清单=2,3,5（按链上顺序）',
    JSON.stringify(r.usableModels) === JSON.stringify(['p/m2', 'p/m3', 'p/m5']), JSON.stringify(r.usableModels))
  ok('只挑好的③：跳过清单=1,4,6',
    JSON.stringify(r.skippedModels) === JSON.stringify(['p/m1', 'p/m4', 'p/m6']), JSON.stringify(r.skippedModels))
  ok('只挑好的④：**开窗用的是 2 号，不是 1 号**', used[0] === 'p/m2', '实际第一个用的是 ' + used[0])
  const evs = auditTypes(env.dir)
  const dispatched = evs.filter((e) => e.type === 'exec-dispatch').map((e) => String(e.model))
  ok('只挑好的⑤：派过的模型里**没有 1、4、6**',
    dispatched.every((m) => ['p/m2', 'p/m3', 'p/m5'].includes(m)), JSON.stringify(dispatched))
}

// ── ③ 体检过期（> 30 分钟）⇒ 先重检；重检脚本不可用则停手 ──
{
  const env = makeEnv([], { freshMinutes: 45 })   // 45 分钟前做的体检
  // 把重检脚本指到一个不存在的位置 ⇒ 重检必失败
  const ai2 = installAiAuto({
    ctx: env.ai.__ctxForTest || {},
    dir: env.dir,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'td-H', title: '[体检自测] 一条普通待办', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => PRIMARY,
    globalFallbacks: () => FALLBACKS,
    setTodoStatus: () => ({ ok: true }),
    archivedSessionIds: () => new Set(),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async () => ({}),
    modelPython: 'C:\\不存在的解释器\\python.exe',
    ctx: { agents: { list: () => [], get: () => null, create: async () => { throw new Error('不许建') } }, get: () => null },
  })
  ai2.saveSettings({ enabled: true, stage: 4 })
  const r2 = await ai2.runOnce({ force: false })
  ai2.stop()
  env.ai.stop()
  ok('过期①：体检 45 分钟前做的 ⇒ 判为过期、本轮不执行', r2.ok === false, JSON.stringify(r2).slice(0, 200))
  ok('过期②：说明里点出"过期/重检没成功"',
    String((r2.notes || []).join('')).indexOf('过期') >= 0, JSON.stringify(r2.notes))
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
// 显式退出（模块里有定时器，不 exit 会挂住）
process.exit(fail ? 1 : 0)
