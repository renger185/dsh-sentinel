/**
 * 哨兵 · 「空转必须说清原因」自测（2026-11-29 00:5x）
 *
 * 起因（boss原话）：「你不是说 00:37 吗？为什么过了也没有任何反应」
 *
 *   现场：00:37:39 那轮**实跑**（耗时 7 毫秒）、执行 0 条，但 `notes: []`
 *     ⇒ 日志里一句"为什么没干活"都没写 ⇒ boss从界面上看就是"没反应"。
 *   根因：白名单只授权了「研究刷新」，而待办池 7 条都不是这个类型
 *     （2 晨报 / 2 禁区 / 3 拍板类）⇒ 一条都命中不了。
 *     代码原来只在"白名单整个为空"时写提示 ⇒ **"白名单有但没命中"这条路是哑的**。
 *
 * 本自测钉死三件事：
 *   ① 白名单非空、但池子里没有该类型 ⇒ **notes 必须写明**：授权了哪些类型、池里有哪些类型
 *   ② 同一条信息也进审计（`idle-no-match`），能事后查
 *   ③ 反向对照：池子里**真有**该类型 ⇒ 不许报"没有可执行项"，要真的去执行
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\空转要说清原因_20261129.mjs"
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
 * @param items       待办池（每条 {id,title,workspace,status,kind}）
 * @param whitelist   要写进白名单的规则
 */
function makeEnv(items, whitelist) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-auto-idle-'))
  writeFileSync(join(dir, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  writeFileSync(join(dir, 'AI自动化白名单.json'), JSON.stringify(whitelist))

  const created = []
  const live = new Map()
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (args) => {
          created.push(args.sessionId)
          const a = { session: { id: args.sessionId }, model: { current: () => null, select: () => {} },
            followup: () => {}, whenIdle: async () => {} }
          live.set(args.sessionId, a)
          return { agent: a }
        },
        get: (id) => live.get(id) || null,
      },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async (p, signal) => {
              if (!signal || typeof signal.throwIfAborted !== 'function') throw new Error('缺 signal')
              signal.throwIfAborted()
            },
            selectModel: async () => {},
          }
        : null),
    },
    dir,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items }], total: items.length }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => [],
    setTodoStatus: () => ({ ok: true }),
    archivedSessionIds: () => new Set(),
    findSessionDir: () => 'FAKE_DIR',
    // 一律判「已完成」⇒ 让执行器走完并记成功，便于观察"有没有真去执行"
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const s of sids) out[s] = { verdictCode: 'done', why: '自测：已完成', assist: 5, toolcall: 3 }
      return out
    },
  })
  ai.saveSettings({ enabled: true, stage: 4 })
  return { ai, dir, created }
}

function auditEvents(dir) {
  const p = join(dir, 'logs', 'AI自动化任务.jsonl')
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

// ── ① 白名单有「研究刷新」，池子里却没有这个类型 ⇒ 必须写明原因 ──
{
  const items = [
    { id: 'a1', title: '[晨报 2026-11-25] 5 条待挂链候选', workspace: '研究', status: 'pending', kind: 'queue' },
    { id: 'a2', title: 'C6 跑道阈值要不要改', workspace: '研究', status: 'pending', kind: 'decide' },
  ]
  const wl = [{ id: 'w1', todoType: '研究刷新', workspace: '研究', action: 'create_deliverable', enabled: true }]
  const env = makeEnv(items, wl)
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()

  const noteText = (r.notes || []).join(' ')
  ok('空转①：没有可执行项时，notes 不再是空的', (r.notes || []).length > 0, JSON.stringify(r.notes))
  ok('空转②：notes 写明了"白名单授权了哪个类型"', noteText.includes('研究刷新'), noteText)
  ok('空转③：notes 写明了"池子里现有哪种类型"', noteText.includes('晨报'), noteText)
  ok('空转④：notes 点出"没有该类型"这件事', /没有该类型|没有可执行项/.test(noteText), noteText)
  ok('空转⑤：本轮确实没执行', (r.executed || []).length === 0 && env.created.length === 0,
    '执行 ' + (r.executed || []).length + ' / 开会话 ' + env.created.length)

  const evs = auditEvents(env.dir)
  const idle = evs.filter((e) => e.type === 'idle-no-match')
  ok('空转⑥：审计里记了 idle-no-match（能事后查）', idle.length === 1, JSON.stringify(evs.map((e) => e.type)))
  if (idle.length) {
    ok('空转⑦：审计里带了白名单类型与池内类型',
      JSON.stringify(idle[0].whitelistTypes || []).includes('研究刷新')
      && JSON.stringify(idle[0].poolTypes || []).includes('晨报'),
      JSON.stringify(idle[0]))
  }
}

// ── ② 反向对照：池子里真有「研究刷新」⇒ 不许报空转，要真去执行 ──
{
  const items = [
    { id: 'b1', title: '[研究刷新 05/22] 陈旧研究补录', workspace: '研究', status: 'pending', kind: 'queue' },
  ]
  const wl = [{ id: 'w2', todoType: '研究刷新', workspace: '研究', action: 'create_deliverable', enabled: true }]
  const env = makeEnv(items, wl)
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()

  const noteText = (r.notes || []).join(' ')
  ok('反向①：类型对得上时，不许报"没有可执行项"',
    !/没有可执行项/.test(noteText), noteText)
  ok('反向②：类型对得上时，真的开了会话去干活', env.created.length === 1, '开了 ' + env.created.length + ' 个')
  ok('反向③：执行记录里有这一条', (r.executed || []).length === 1, JSON.stringify(r.executed).slice(0, 200))
  const evs = auditEvents(env.dir)
  ok('反向④：此时不该有 idle-no-match', !evs.some((e) => e.type === 'idle-no-match'),
    JSON.stringify(evs.map((e) => e.type)))
}

// ── ③ 白名单整个为空 ⇒ 仍走原来那条提示（不许被新逻辑顶掉） ──
{
  const items = [
    { id: 'c1', title: '写一份普通周报', workspace: '管理', status: 'pending', kind: 'queue' },
  ]
  const env = makeEnv(items, [])
  const r = await env.ai.runOnce({ force: false })
  env.ai.stop()
  const noteText = (r.notes || []).join(' ')
  ok('空白名单①：仍写"白名单为空"这条原提示', noteText.includes('白名单为空'), noteText)
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
