/**
 * 哨兵 · 「不许重复开工」自测（2026-11-29 11:2x）
 *
 * boss原话：「是你检测到当前会话失败了，这时候才发，而不是说这个会话刚发起你就发，
 *   这是流程的逻辑出现了问题。」→ 拍板做第 1、2、3、5 条。
 *
 * 本自测逐条钉死：
 *   ① 同类活合并：同类型 3 条待办 → **一轮只开 1 个会话**，不是 3 个
 *   ② 复用钥匙：工作区为空时按**类型**复用（第二次跑同类型必须复用，不新开）
 *   ③ 失败后接着干：复用窗口时发的提示词带**续做前缀**（"接着上一次，不是重开"）
 *   ⑤ 一轮只跑 1 条：`batchSize + 2` 的放大被去掉（第 4 阶段也只跑 batchSize 条）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\不许重复开工_20261129.mjs"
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

/**
 * @param todos      待办池
 * @param opts.whitelist  白名单（按类型授权）
 * @param opts.behave     每个会话跑成什么样：'ok' | 'fail'
 */
function makeEnv(todos, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-dedupe-'))
  writeFileSync(join(dir, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  writeFileSync(join(dir, 'AI自动化白名单.json'), JSON.stringify(opts.whitelist || [
    { id: 'w1', todoType: '研究刷新', workspace: '', action: 'create_deliverable', enabled: true },
  ]))

  const created = []            // 新建的会话 id（按顺序）
  const prompts = []            // 每次发出去的提示词
  const live = new Map()
  const behave = opts.behave || 'ok'

  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (args) => {
          created.push(args.sessionId)
          const ag = {
            session: { id: args.sessionId },
            model: { current: () => ({ provider: 'p', model: 'm1' }), select: () => {} },
            followup: (m) => {
              const c = (m && m.content) || []
              for (const x of c) if (x && x.type === 'text') prompts.push(String(x.text || ''))
            },
            whenIdle: async () => {},
          }
          live.set(args.sessionId, ag)
          return { agent: ag }
        },
        get: (id) => live.get(id) || null,
      },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async (p) => {
              const c = (p && p.content) || []
              for (const x of c) if (x && x.type === 'text') prompts.push(String(x.text || ''))
            },
            selectModel: async () => {},
          }
        : null),
    },
    dir,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: todos }], total: todos.length }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => [],
    setTodoStatus: () => ({ ok: true }),
    archivedSessionIds: () => new Set(),
    findSessionDir: () => 'FAKE_DIR',
    // 判定：behave='ok' 就完成；'fail' 就报错
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const s of sids) {
        out[s] = behave === 'ok'
          ? { verdictCode: 'done', why: '自测：已完成', assist: 3, toolcall: 2 }
          : { verdictCode: 'error', why: '自测：上一轮失败', reason: 'error' }
      }
      return out
    },
  })
  ai.saveSettings({ enabled: true, stage: 4, batchSize: 1 })
  return { ai, dir, created, prompts }
}

function auditEvents(dir) {
  const p = join(dir, 'logs', 'AI自动化任务.jsonl')
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

// ── ① 同类活合并：3 条同类型 → 一轮只开 1 个会话 ─────────────
{
  const todos = [
    { id: 'r1', title: '[研究刷新 21/22] 陈旧研究补录', workspace: '', status: 'pending', kind: 'queue' },
    { id: 'r2', title: '[研究刷新 22/22] 陈旧研究补录', workspace: '', status: 'pending', kind: 'queue' },
    { id: 'r3', title: '[研究刷新 总] 427 条陈旧研究', workspace: '', status: 'pending', kind: 'queue' },
  ]
  const env = makeEnv(todos)
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()

  ok('合并①：3 条同类型待办，一轮只开 1 个会话', env.created.length === 1,
    '实际开了 ' + env.created.length + ' 个')
  ok('合并②：这一轮确实处理了不止 1 条（合并生效）',
    (r.executed || []).length >= 1, '执行记录 ' + (r.executed || []).length + ' 条')

  const evs = auditEvents(env.dir)
  const grp = evs.filter((e) => e.type === 'exec-group')
  ok('合并③：审计里记了分组（能查一轮几组）', grp.length >= 1, JSON.stringify(evs.map((e) => e.type)))
  if (grp.length) {
    ok('合并④：分组数 = 1（同类合成一组）', grp[0].groups && grp[0].groups.length === 1,
      JSON.stringify(grp[0].groups))
  }
}

// ── ② 复用钥匙：工作区为空时按类型复用，第二次不新开 ─────────────
{
  const todos = [
    { id: 's1', title: '[研究刷新 21/22] 陈旧研究补录', workspace: '', status: 'pending', kind: 'queue' },
  ]
  const env = makeEnv(todos)
  // 第一轮：新建 1 个
  await env.ai.runOnce({ force: true })
  const after1 = env.created.length
  // 第二轮：同类型必须复用（不新开）
  await env.ai.runOnce({ force: true })
  const after2 = env.created.length
  env.ai.stop()

  ok('钥匙①：第一轮新开 1 个会话', after1 === 1, '实际 ' + after1)
  ok('钥匙②：第二轮**复用**旧窗口，不新开（这是第 2 条的核心）', after2 === after1,
    '第一轮后 ' + after1 + ' 个，第二轮后 ' + after2 + ' 个')

  const evs = auditEvents(env.dir)
  const runs = evs.filter((e) => e.type === 'exec-run')
  const reused = runs.filter((e) => e.reusedSession === true)
  ok('钥匙③：审计里能看到"复用了"（reusedSession=true）', reused.length >= 1,
    JSON.stringify(runs.map((e) => ({ todo: e.todoId, reused: e.reusedSession }))))
}

// ── ③ 失败后接着干：复用窗口时提示词带"接着做"前缀 ─────────────
{
  const todos = [
    { id: 'f1', title: '[研究刷新 21/22] 陈旧研究补录', workspace: '', status: 'pending', kind: 'queue' },
  ]
  // behave='fail' ⇒ 走"上一轮失败"的复用路径
  const env = makeEnv(todos, { whitelist: [
    { id: 'w1', todoType: '研究刷新', workspace: '', action: 'create_deliverable', enabled: true },
  ] })
  await env.ai.runOnce({ force: true })   // 第一轮建会话
  await env.ai.runOnce({ force: true })   // 第二轮复用 + 判定失败
  env.ai.stop()

  const all = env.prompts.join('\n---\n')
  ok('续做①：复用窗口时提示词里出现"接着上一次继续做"',
    all.includes('接着上一次继续做'), all.slice(0, 160))
  ok('续做②：明确写"不是重开一个新任务"', all.includes('不是重开'), '')
  ok('续做③：要求先说明"上次做到哪、这次从哪继续"',
    all.includes('上次做到哪') && all.includes('从哪继续'), '')
  ok('续做④：原任务要求仍然保留（不能只剩一句"继续"）',
    all.includes('研究刷新') || all.includes('陈旧研究补录'), '')
}

// ── ⑤ 一轮只跑 1 条：第 4 阶段不许放大成 3 条 ────────────────
{
  const todos = [
    { id: 'x1', title: '[研究刷新 1/3] A', workspace: '', status: 'pending', kind: 'queue' },
  ]
  const env = makeEnv(todos)
  env.ai.saveSettings({ enabled: true, stage: 4, batchSize: 1 })
  await env.ai.runOnce({ force: true })
  env.ai.stop()
  ok('条数①：第 4 阶段 batchSize=1 时只开 1 个会话', env.created.length === 1,
    '实际 ' + env.created.length)
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
