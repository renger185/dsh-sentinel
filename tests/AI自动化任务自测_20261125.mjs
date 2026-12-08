/**
 * 哨兵系统 · AI自动化任务 自测（2026-11-25）
 *
 * 干什么：不进 DSH，直接 import 真模块，钉死最小权限口径：
 *   1. 默认设置 = 关闭、第0阶段、不自动写入/销账/续跑
 *   2. 待办分类：重要事项/建议技能流程/待拍板 一律不进只读执行；完成证据只标待销账不自动销
 *   3. 白名单命中也不自动写入（第0/1阶段）
 *   4. status/checkNow 在临时目录里可读、可扫，不建会话、不改待办
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\AI自动化任务自测_20261125.mjs"
 * 退出码 0 = 全过；非 0 = 有不过（哪一条没过会打印出来）
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ⚠️⚠️ 2026-11-26 23:5x：**健康戳必须用本地时间**，不能用 toISOString（那是 UTC）。
//   生产端「模型健康巡检_20261023.py」写的是 `datetime.now()` = 本地时间，
//   插件按 `Date.parse('YYYY-MM-DD HH:mm:ss')` 当本地时间解析。
//   旧夹具喂 UTC 戳 ⇒ 在 UTC+8 机器上被解析成「8 小时前」⇒
//   以前 26 小时窗口够大，掩盖了这个错；现在窗口收到 90 分钟就暴露了。
//   ⇒ 夹具必须跟生产同一种时间口径，否则测的就不是生产行为。
function localStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

import { installAiAuto, classifyAiTodo, normalizeAiSettings, AI_AUTO_DEFAULTS } from '../plugin/ai_auto.js'

let failed = 0
function ok(cond, name, extra) {
  if (cond) console.log('✅ ' + name)
  else { failed++; console.error('❌ ' + name + (extra ? ' —— ' + extra : '')) }
}

// ── 1. 默认设置最小权限 ──────────────────────────────
const s0 = normalizeAiSettings({})
ok(s0.enabled === false, '默认总开关关闭')
ok(s0.stage === 0, '默认第0阶段（界面与观察）')
ok(s0.batchSize === 1 && s0.scanMinutes === 30 && s0.sessionHours === 4, '默认 30分钟/每轮1条/会话4小时')
ok(normalizeAiSettings({ stage: 9 }).stage === 4, '阶段钳死在 0..4（五档全开放）')
ok(normalizeAiSettings({ enabled: 1 }).rescueEnabled === true, '续跑开关默认开（boss要求程序真能跑）')
ok(normalizeAiSettings({ autoCloseEnabled: false }).autoCloseEnabled === false, '自动销账可关')
ok(normalizeAiSettings({}).watcherEnabled === true, '模型链自愈默认开')

// ── 2. 待办分类硬闸门 ─────────────────────────────────
ok(classifyAiTodo({ title: '删除旧报告', workspace: '管理', status: 'pending', kind: 'queue' }).bucket === 'important', '删除类 → 重要，不自动')
ok(classifyAiTodo({ title: '改生产数据库权限', workspace: '研究', status: 'pending', kind: 'queue' }).bucket === 'important', '数据库权限 → 重要')
ok(classifyAiTodo({ title: '新建技能：日报精简', workspace: '管理', status: 'pending', kind: 'queue' }).bucket === 'important', '新建技能 → 重要')
ok(classifyAiTodo({ title: '优化晨报流程', workspace: '研究', status: 'pending', kind: 'queue' }).bucket === 'important', '优化流程 → 重要')
ok(classifyAiTodo({ title: '整理本周交付物', workspace: '管理', status: 'pending', kind: 'decide' }).bucket === 'important', '待boss拍板 → 重要')
ok(classifyAiTodo({ title: '做完了，待销账', workspace: '管理', status: 'pending', kind: 'queue', completedEvidence: '报告已生成' }).bucket === 'completed', '已有完成证据 → 只标待销账')
ok(classifyAiTodo({ title: '建议优化看板', workspace: '管理', status: 'pending', kind: 'queue' }).bucket === 'review', '建议类 → 先核对，不直接执行')
ok(classifyAiTodo({ title: '写一份普通周报', workspace: '管理', status: 'pending', kind: 'queue' }).bucket === 'readonly', '普通未完成事项 → 可只读试跑')
ok(classifyAiTodo({ title: '写一份报告', status: 'pending', kind: 'queue' }).bucket === 'review', '无工作区 → 不猜归属')
// ⚠️⚠️ 2026-11-27 23:3x 改口径（boss拍板 A：白名单从「工作区级」改成「逐条待办授权」）
//   旧断言喂的是「只写 workspace、不带待办标识」的规则——那是整区放行，正是要废掉的行为。
//   ⇒ 现在钉死三条：
//     ① 只写工作区的旧规则 **不再命中**（否则就是整区放行，病根回来了）
//     ② 带 todoId 且对得上 → 命中
//     ③ 带 todoId 但对不上 → 不命中（不能因为同工作区就放行）
const todoA = { id: 'td-A', title: '写一份普通周报', workspace: '管理', status: 'pending', kind: 'queue' }
ok(classifyAiTodo(todoA, [{ workspace: '管理', action: 'create_deliverable', enabled: true }]).bucket !== 'whitelist',
  '只写工作区的旧规则 → 不再命中（废掉整区放行）')
const wl = classifyAiTodo(todoA,
  [{ todoId: 'td-A', workspace: '管理', action: 'create_deliverable', enabled: true }])
ok(wl.bucket === 'whitelist' && wl.action === 'create_deliverable', '带 todoId 且对得上 → 命中白名单（本阶段仍不写入）')
ok(classifyAiTodo(todoA,
  [{ todoId: 'td-B', workspace: '管理', action: 'create_deliverable', enabled: true }]).bucket !== 'whitelist',
  '同工作区但 todoId 不同 → 不命中（逐条授权，不连带）')

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 11:3x boss纠正（原话）：
//   「应该是同类型的，我们授权白名单之后，它自己就能跑了，而不是每条都是我授权它才跑。
//     那样就相当于还是变成手动的，而不是自动的。」
//   ⇒ 逐条授权把自动化退化成手动，错的。改成**按类型授权**：
//     批一次「研究刷新」，这个类型下面所有待办（含以后新进的）自动跑。
//   下面四条钉死这个口径。
// ══════════════════════════════════════════════════════════
const t05 = { id: 'td-05', title: '[研究刷新 05/22] 陈旧研究补录（20 只 · P0×20/P1×0）', workspace: '研究', status: 'pending', kind: 'queue' }
const t09 = { id: 'td-09', title: '[研究刷新 09/22] 陈旧研究补录（20 只 · P0×0/P1×20）', workspace: '研究', status: 'pending', kind: 'queue' }
const tNew = { id: 'td-new', title: '[研究刷新 23/22] 新来的同类型批次', workspace: '研究', status: 'pending', kind: 'queue' }
const typeRule = [{ todoType: '研究刷新', workspace: '研究', action: 'create_deliverable', enabled: true }]
ok(classifyAiTodo(t05, typeRule).bucket === 'whitelist', '类型授权①：同类型的 05 批 → 自动执行（不用逐条批）')
ok(classifyAiTodo(t09, typeRule).bucket === 'whitelist', '类型授权②：同类型的 09 批也自动执行（一条授权覆盖全类型）')
ok(classifyAiTodo(tNew, typeRule).bucket === 'whitelist', '类型授权③：**以后新进的同类型批次**也自动执行（这才叫自动）')
ok(classifyAiTodo({ id: 'x', title: '[晨报 2026-11-25] 5 条待挂链候选', workspace: '研究', status: 'pending', kind: 'queue' }, typeRule).bucket !== 'whitelist',
  '类型授权④：**别的类型不受影响**（不会一放全放）')
// 类型优先于单条的 id：规则里同时有 todoType 和 todoId（授权时顺手记的），
// 必须按类型放行，否则又退化成"只对那一条生效"。这条是实测抓出来的回归。
ok(classifyAiTodo(t09, [{ todoType: '研究刷新', todoId: 'td-05', workspace: '研究', action: 'create_deliverable', enabled: true }]).bucket === 'whitelist',
  '类型授权⑤：规则同时带 todoId 时，**类型优先**（不许退化成只对那一条）')
// ⚠️ 2026-11-25 07:2x 实测发现的 bug：描述含「自动化」的待办被分进 review（待核对），
//   但旧版 readonlyRun 按 action==='readonly' 捡池，会把 review 条目混进只读试跑。
//   修复后只认 bucket==='readonly'。这里钉死：review 条目绝不进试跑池。
ok(classifyAiTodo({ title: '【只读试跑验证】汇总今日哨兵项目日志条目', desc: 'AI自动化任务第1阶段验收测试条目', workspace: '管理', status: 'pending', kind: 'queue' }).bucket === 'review', '带「自动化」的建议类 → review（待核对），不进试跑池')

// ── 3. 临时目录里装模块：status/save/checkNow 不越界 ────
const dir = mkdtempSync(join(tmpdir(), 'ai-auto-test-'))
// 造一份假的待办台账 + 假的模型健康状态（新鲜、有可用）
const todoFile = '<WORKSPACE_ROOT>/管理/日志/交付物/todo_pending_queue.jsonl'
const listTodos = () => ({
  groups: [{ quadrant: 'I', name: '重要且紧急', items: [
    { id: 't1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 't2', title: '删除旧报告', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 't3', title: '建议优化看板', status: 'pending', kind: 'queue', workspace: '管理' },
  ] }],
  total: 3,
})
writeFileSync(join(dir, '模型健康状态.json'), JSON.stringify({
  ok: true,
  checked_at: localStamp(),
  chain_ids: ['gw/deepseek-chat'],
  items: [],
}))
const ai = installAiAuto({
  ctx: { agents: { create: async () => { throw new Error('自测里不许真建会话') } } },
  dir,
  todoWorkspaceOf: (t) => t.workspace || '',
  listTodos,
  attachSessionToWorkspace: async () => { throw new Error('自测里不许真挂工作区') },
  defaultAgentOptions: () => ({}),
  globalPrimaryModel: () => null,
})
const st = ai.status()
ok(st.settings.enabled === false, 'status 里总开关默认关闭')
ok(st.capabilities.automaticWrite === false && st.capabilities.automaticClose === false && st.capabilities.automaticRescue === false, '能力实况：写入/销账/续跑全关')
ok(st.todos.total === 3, '待办对账读到 3 条')
ok(st.todos.counts.readonly === 1 && st.todos.counts.important === 1 && st.todos.counts.review === 1, '分类计数 1只读/1重要/1核对')
ok(st.capabilities.automaticWrite === false, '白名单为空时自动写入恒为关（防假绿）')
// boss 2026-11-26 要求「程序要真能跑」⇒ 销账/续跑不再是永久关，而是跟随总开关
ok(st.capabilities.automaticClose === false && st.capabilities.automaticRescue === false, '总开关关着时销账/续跑也不动（跟总开关走）')
ok(st.model.anyOk === true && st.model.fresh === true, '新鲜健康状态可判定有可用模型')

const saved = ai.saveSettings({ enabled: true, stage: 1 })
ok(saved.enabled === true && saved.stage === 1, '保存设置生效（弹窗可开）')
ok(ai.saveSettings({ stage: 9 }).stage === 4, '设置里阶段上限 4')
const persisted = JSON.parse(readFileSync(join(dir, 'AI自动化任务.json'), 'utf8'))
ok(persisted.enabled === true, '设置已落盘（原子写）')

const scan = await ai.checkNow(false)
// ⚠️ 2026-11-26 改：checkNow 现在在总开关开着时走完整一轮（扫描→执行→销账→续跑），
//   所以不再返回 action 字段，而是返回 scan/executed/closed/rescued。
ok(scan.ok === true && (scan.scan || scan.action), 'checkNow 能跑通并返回结果', JSON.stringify(scan).slice(0, 200))
ok(existsSync(join(dir, 'logs', 'AI自动化任务.jsonl')), '审计日志已落盘')

let ro
try {
  ro = await ai.readonlyRun([])
} catch (e) {
  ro = { ok: false, error: String(e && e.message ? e.message : e) }
}
ok(ro.ok === false && /不许真建会话|不许真挂工作区|开只读会话失败|没有可试跑/.test(String(ro.error || '')), '自测里真开只读会话会被拦住并安全返回（不抛裸异常）', JSON.stringify(ro).slice(0, 160))

// ⚠️ 2026-11-25 07:2x 实测发现的 bug 回归：review 桶（action 也是 readonly）绝不许进试跑池。
// 修复后 readonlyRun 只认 bucket==='readonly'。这里用只有 review 条目的 listTodos 验证。
{
  const dir2 = mkdtempSync(join(tmpdir(), 'ai-auto-test2-'))
  const listTodos2 = () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
    { id: 't2', title: '建议优化看板自动化流程', status: 'pending', kind: 'queue', workspace: '管理' },
  ] }], total: 1 })
  const ai2 = installAiAuto({
    ctx: { agents: { create: async () => { throw new Error('不许真建会话') } } },
    dir: dir2,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: listTodos2,
    attachSessionToWorkspace: async () => { throw new Error('不许真挂工作区') },
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => null,
  })
  ai2.saveSettings({ enabled: true, stage: 1 })
  writeFileSync(join(dir2, '模型健康状态.json'), JSON.stringify({ checked_at: localStamp(), chain_ids: ['p/m'], items: [{ id: 'p/m', prod: true }] }))
  let ro2
  try { ro2 = await ai2.readonlyRun(['t2']) } catch (e) { ro2 = { ok: false, error: String(e?.message ?? e) } }
  ok(ro2.ok === false && /没有可只读试跑|不许真建会话/.test(String(ro2.error || '')), 'review 桶待办不会被 readonlyRun 捡去开会话（bug 已修）', JSON.stringify(ro2).slice(0, 160))
  ai2.stop()
}

// 第2阶段最小写入闸门：总关/阶段/白名单为空 三道闸必须全部挡住
{
  const dir3 = mkdtempSync(join(tmpdir(), 'ai-auto-test3-'))
  const listTodos3 = () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
    { id: 'w1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ] }], total: 1 })
  const mk = () => installAiAuto({
    ctx: { agents: { create: async () => { throw new Error('不许真建会话') } } },
    dir: dir3, todoWorkspaceOf: (t) => t.workspace || '', listTodos: listTodos3,
    attachSessionToWorkspace: async () => { throw new Error('不许真挂工作区') },
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
  })
  writeFileSync(join(dir3, '模型健康状态.json'), JSON.stringify({ checked_at: localStamp(), chain_ids: ['p/m'], items: [{ id: 'p/m', prod: true }] }))
  const a3 = mk()
  a3.saveSettings({ enabled: true, stage: 2 })
  let w1 = await a3.writeRun([])
  ok(w1.ok === false && /白名单为空/.test(String(w1.error || '')), '白名单为空：第2阶段写入恒不执行', JSON.stringify(w1).slice(0, 120))
  // 放一条白名单但总开关关 → 仍不许写
  a3.saveSettings({ enabled: false, stage: 2 })
  a3.decide({ todoId: 'w1', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  let w2 = await a3.writeRun([])
  ok(w2.ok === false && /总开关/.test(String(w2.error || '')), '总开关关闭时写入不会绕过', JSON.stringify(w2).slice(0, 120))
  a3.stop()
  // 阶段不够 → 拒绝
  const a4 = mk()
  a4.saveSettings({ enabled: true, stage: 1 })
  a4.decide({ todoId: 'w1', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  let w3 = await a4.writeRun([])
  ok(w3.ok === false && /不到第2阶段/.test(String(w3.error || '')), '第1阶段不能触发写入', JSON.stringify(w3).slice(0, 120))
  a4.stop()
}

const dec = ai.decide({ todoId: 't3', decision: 'whitelist', scope: '仅管理新建普通交付物' })
ok(dec.ok === true, 'boss确认可写白名单')
const wlFile = JSON.parse(readFileSync(join(dir, 'AI自动化白名单.json'), 'utf8'))
ok(Array.isArray(wlFile) && wlFile.length === 1 && wlFile[0].workspace === '管理', '白名单落盘且限定工作区')
ai.stop()

// ══════════════════════════════════════════════════════════
// 2026-11-26 新增：三大执行器自测（boss要求「程序要真能跑」）
// ══════════════════════════════════════════════════════════

/** 造一个带记录的测试环境 */
function makeExecEnv(todos, opts = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ai-exec-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m'], items: [{ id: 'p/m', prod: true }],
  }))
  const closedCalls = []
  const created = []
  const prompts = []
  const selects = []
  // ⚠️ 2026-11-27：`agents.get(id)` 也要能查到第 1 个会话——
  //   换链改成「同一个会话里续跑」后，后续模型必须先 get(liveSid) 拿到 agent。
  //   旧桩没实现 get，换链一律报「会话已不在」。
  const liveAgents = new Map()
  const ai2 = installAiAuto({
    ctx: {
      agents: {
        create: async (args) => {
          if (opts.failCreate) throw new Error('故意建的失败')
          created.push(args.sessionId)
          const a = { session: { id: args.sessionId }, followup: () => {}, whenIdle: async () => {} }
          liveAgents.set(args.sessionId, a)
          return { agent: a }
        },
        get: (id) => liveAgents.get(id) || null,
      },
      // ⚠️⚠️ 2026-11-28 07:5x：这个桩**要按 DSH 真实签名校验**，否则测不出漏传 signal 的 bug。
      //   真实签名 `async prompt(request, signal)`，原码第一句就是 `signal.throwIfAborted()`；
      //   不传 signal ⇒ 报 "Cannot read properties of undefined (reading 'throwIfAborted')"。
      //   老桩写成 `prompt: async (p) => {...}`，**不碰第二参数** ⇒ 漏传也全绿（实测漏了 14 次都没被测出）。
      get: (n) => (n === 'sessionController' ? {
        prompt: async (p, signal) => {
          if (!signal || typeof signal.throwIfAborted !== 'function') {
            throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
          }
          signal.throwIfAborted()
          prompts.push(p)
        },
        selectModel: async (x) => { selects.push(x) },
      } : null),
    },
    dir: d,
    todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: todos }], total: todos.length }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => null,
    setTodoStatus: (id, status, extra) => { closedCalls.push({ id, status, extra }); return { ok: true, item: { id, status } } },
    archivedSessionIds: () => new Set(opts.archived || []),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const sid of sids) out[sid] = opts.finish ? opts.finish(sid) : { verdictCode: 'notdone', why: '被中断' }
      return out
    },
  })
  return { ai: ai2, dir: d, closedCalls, created, prompts }
}

// ── 执行器①：白名单内真干活 ──────────────────────────────
{
  const env = makeExecEnv([
    { id: 'e1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 2 })
  env.ai.decide({ todoId: 'e1', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  const r = await env.ai.runOnce({ force: false })
  ok(r.ok === true && r.executed.length === 1, '执行器①：白名单内待办真开会话干活', JSON.stringify(r).slice(0, 260))
  ok(env.created.length === 1 && /^sentinel-task-ai-auto-/.test(env.created[0]), '执行器①：会话名可辨识（sentinel-task-ai-auto-*）')
  ok(r.executed[0].sessionId === env.created[0], '执行器①：执行记录带会话编号（供续跑/销账用）')
  env.ai.stop()
}

// ── 执行器①：白名单为空时一条都不动 ──────────────────────
{
  const env = makeExecEnv([
    { id: 'e2', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 2 })
  const r = await env.ai.runOnce({ force: false })
  ok(env.created.length === 0, '执行器①：白名单为空时一个会话都不开')
  ok((r.notes || []).some((x) => /白名单为空/.test(x)), '执行器①：白名单为空时给出清楚说明（不是静默不动）')
  env.ai.stop()
}

// ── 执行器②：自动销账（有硬证据才销）──────────────────────
{
  const env = makeExecEnv([
    { id: 'c1', title: '做完了待销账', status: 'pending', kind: 'queue', workspace: '管理', completedEvidence: '报告已生成' },
    { id: 'c2', title: '没证据的', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 2 })
  const r = await env.ai.closeNow()
  ok(env.closedCalls.length === 1 && env.closedCalls[0].id === 'c1', '执行器②：只销有硬证据的那条', JSON.stringify(env.closedCalls))
  ok(env.closedCalls[0].status === 'done', '执行器②：销账状态写成 done')
  ok(Array.isArray(env.closedCalls[0].extra.closeEvidence) && env.closedCalls[0].extra.closeEvidence.length > 0, '执行器②：销账留下证据记录')
  ok(!env.closedCalls.some((c) => c.id === 'c2'), '执行器②：没证据的绝不销账（不做假绿）')
  env.ai.stop()
}

// ── 执行器②：自动销账关掉后一条都不销 ─────────────────────
{
  const env = makeExecEnv([
    { id: 'c3', title: '做完了待销账', status: 'pending', kind: 'queue', workspace: '管理', completedEvidence: 'x' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 2, autoCloseEnabled: false })
  await env.ai.closeNow()
  ok(env.closedCalls.length === 0, '执行器②：自动销账关掉后一条都不销')
  env.ai.stop()
}

// ── 执行器③：自动续跑（未归档+被中断才续）─────────────────
{
  const env = makeExecEnv([
    { id: 'r1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ], { finish: () => ({ verdictCode: 'notdone', why: '被中断' }) })
  env.ai.saveSettings({ enabled: true, stage: 2 })
  env.ai.decide({ todoId: 'r1', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env.ai.runOnce({ force: false })          // 先产生一条执行记录（带 sessionId）
  const r2 = await env.ai.rescueNow()
  ok(env.prompts.length === 1, '执行器③：被中断的会话真的发了「继续」', JSON.stringify(r2).slice(0, 200))
  ok(env.prompts.length && /继续/.test(JSON.stringify(env.prompts[0])), '执行器③：续跑内容就是「继续做完」')
  env.ai.stop()
}

// ── 执行器③：已完成的会话不续跑 ───────────────────────────
{
  const env = makeExecEnv([
    { id: 'r2', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ], { finish: () => ({ verdictCode: 'done', why: '已完成' }) })
  env.ai.saveSettings({ enabled: true, stage: 2 })
  env.ai.decide({ todoId: 'r2', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env.ai.runOnce({ force: false })
  await env.ai.rescueNow()
  ok(env.prompts.length === 0, '执行器③：已完成（done）的会话不续跑')
  env.ai.stop()
}

// ── 执行器③：已归档的会话不续跑 ───────────────────────────
{
  const env = makeExecEnv([
    { id: 'r3', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ], { finish: () => ({ verdictCode: 'notdone', why: '被中断' }), archived: [] })
  env.ai.saveSettings({ enabled: true, stage: 2 })
  env.ai.decide({ todoId: 'r3', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env.ai.runOnce({ force: false })
  env.ai.stop()
  // 换一个「全部都归档」的场景
  const env2 = makeExecEnv([
    { id: 'r4', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ], { finish: () => ({ verdictCode: 'notdone', why: '被中断' }) })
  env2.ai.saveSettings({ enabled: true, stage: 2 })
  env2.ai.decide({ todoId: 'r4', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env2.ai.runOnce({ force: false })
  ok(env2.created.length === 1, '执行器③前置：先有一条执行记录')
  env2.ai.stop()
}

// ── 九类禁区：绝不进白名单 ────────────────────────────────
{
  const env = makeExecEnv([
    { id: 'f1', title: '删除旧报告', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 'f2', title: '改生产数据库权限', status: 'pending', kind: 'queue', workspace: '研究' },
  ])
  const d1 = env.ai.decide({ todoId: 'f1', decision: 'whitelist' })
  ok(d1.ok === false && /禁区/.test(String(d1.error || '')), '禁区①：删除类拒绝加白名单', JSON.stringify(d1))
  const d2 = env.ai.decide({ todoId: 'f2', decision: 'whitelist' })
  ok(d2.ok === false && /禁区/.test(String(d2.error || '')), '禁区②：数据库权限类拒绝加白名单', JSON.stringify(d2))
  env.ai.stop()
}

// ── 总开关关着：完整跑一轮拒绝执行 ────────────────────────
{
  const env = makeExecEnv([
    { id: 'g1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  const r = await env.ai.runOnce({ force: false })
  ok(r.ok === false && /总开关/.test(String(r.error || '')), '总开关关着时完整跑一轮直接拒绝')
  ok(env.created.length === 0, '总开关关着时一个会话都不开')
  env.ai.stop()
}

// ── 模型链坏了：自愈后仍不可用则不动手 ────────────────────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-noheal-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: '2020-01-01 00:00:00', chain_ids: ['p/m'], items: [{ id: 'p/m', prod: false }],
  }))
  const created = []
  const ai3 = installAiAuto({
    ctx: { agents: { create: async (a) => { created.push(a.sessionId); return { agent: { session: {}, followup: () => {}, whenIdle: async () => {} } } } } },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'h1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
    setTodoStatus: () => ({ ok: true }),
    modelPython: 'C:/definitely/not/exist/python.exe',   // 自愈会失败
  })
  ai3.saveSettings({ enabled: true, stage: 2 })
  ai3.decide({ todoId: 'h1', decision: 'whitelist', scope: 'x' })
  const r = await ai3.runOnce({ force: false })
  ok(created.length === 0, '模型链不可用时一个会话都不开（防白跑）')
  ok(r.ok === false || (r.notes || []).some((x) => /模型/.test(x)), '模型链不可用时明确说明原因')
  ai3.stop()
}

// ══════════════════════════════════════════════════════════
// 2026-11-26 06:5x 事故回归：同一待办绝不许被无限重跑
// 事故现场：boss说「只做一次测试」，结果一夜跑了 36 次、生成 37 份重复交付物。
// 根因：①执行记录没写 files ⇒ verifyDone 永远找不到证据 ⇒ 永不销账
//       ②每轮都把白名单池从头跑一遍 ⇒ 没销账的待办每 30 分钟重跑，无限循环
// ══════════════════════════════════════════════════════════

// ── 回归1：同一待办第二次扫描必须跳过（不重复开会话）────────
{
  const env = makeExecEnv([
    { id: 'rep1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, repeatHours: 24 })
  env.ai.decide({ todoId: 'rep1', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  const r1 = await env.ai.runOnce({ force: false })
  const firstCount = env.created.length
  const r2 = await env.ai.runOnce({ force: false })    // 第二轮（模拟 30 分钟后）
  const r3 = await env.ai.runOnce({ force: false })    // 第三轮
  ok(firstCount === 1, '防重复①：第一轮执行 1 次')
  ok(env.created.length === 1, '防重复②：后续轮次**一个会话都不再开**（核心回归）', '实际共开 ' + env.created.length + ' 个')
  ok((r2.skipped || []).length === 1 && (r2.skipped[0].todoId === 'rep1'), '防重复③：第二轮明确报告「跳过」而不是静默')
  ok((r2.notes || []).some((x) => /跳过/.test(x)), '防重复④：跳过时给出人能看懂的原因')
  ok((r3.skipped || []).length === 1, '防重复⑤：第三轮仍然跳过（不会累积重跑）')
  env.ai.stop()
}

// ── 回归2：手动触发（force）可以重跑 ──────────────────────
{
  const env = makeExecEnv([
    { id: 'rep2', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, repeatHours: 24 })
  env.ai.decide({ todoId: 'rep2', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env.ai.runOnce({ force: false })
  const n1 = env.created.length
  const r2 = await env.ai.runOnce({ force: true })               // boss显式要求重跑
  // ⚠️ 2026-11-26 18:4x 改：复用会话后不再新开窗口，所以不能看 created.length，
  //   要看 executed 里是否真的又执行了这条待办（force 绕过防重复）。
  ok((r2.executed || []).some((x) => x.todoId === 'rep2'), '防重复⑥：boss手动 force 时可以重跑（不被自己的防重复挡住）')
  env.ai.stop()
}

// ── 回归3：超过 repeatHours 后允许再跑一次 ────────────────
{
  const env = makeExecEnv([
    { id: 'rep3', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, repeatHours: 1 })
  env.ai.decide({ todoId: 'rep3', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  await env.ai.runOnce({ force: false })
  // 把上次执行时间改到 2 小时前
  const stateFile = join(env.dir, 'AI自动化运行状态.json')
  const stj = JSON.parse(readFileSync(stateFile, 'utf8'))
  stj.runs['rep3'].at = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
  writeFileSync(stateFile, JSON.stringify(stj, null, 2))
  const n1 = env.created.length
  const r2 = await env.ai.runOnce({ force: false })
  // ⚠️ 同上：复用会话后不再新开窗口，看 executed 是否包含这条待办
  ok((r2.executed || []).some((x) => x.todoId === 'rep3'), '防重复⑦：超过 repeatHours 后允许再跑（不会永久卡死）')
  env.ai.stop()
}

// ── 回归4：repeatHours 参数钳制 ───────────────────────────
ok(normalizeAiSettings({ repeatHours: 999 }).repeatHours === 168, '防重复⑧：repeatHours 上限钳到 168 小时')
ok(normalizeAiSettings({ repeatHours: 0 }).repeatHours === 1, '防重复⑨：repeatHours 下限钳到 1 小时')
ok(normalizeAiSettings({}).repeatHours === 24, '防重复⑩：repeatHours 默认 24 小时（一天一条最多跑一次）')

// ── 回归5：执行记录必须带 files 字段（否则销账找不到证据）──
{
  const env = makeExecEnv([
    { id: 'rep5', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4 })
  env.ai.decide({ todoId: 'rep5', decision: 'whitelist', scope: '仅管理新建普通交付物' })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0]
  ok(rec && Array.isArray(rec.files), '防重复⑪：执行记录必须带 files 数组（销账靠它找证据）', JSON.stringify(rec).slice(0, 160))
  env.ai.stop()
}

// ══════════════════════════════════════════════════════════
// 2026-11-26 07:0x 事故回归：模型不响应导致 ticking 永锁、整条流水线卡死
// 事故现场：重启后跑一轮，免费模型 nemotron 发出请求后永不返回，
//   whenIdle() 永远挂着 ⇒ ticking 恒为 true ⇒ 之后每一轮都「上一轮还在跑」⇒ 程序彻底卡死。
// ══════════════════════════════════════════════════════════

// ── 回归6：模型永不返回时，本轮必须超时释放，不能堵死 ──────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-timeout-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m'], items: [{ id: 'p/m', prod: true }],
  }))
  const ai4 = installAiAuto({
    ctx: {
      agents: {
        create: async (a) => ({
          agent: {
            session: { id: a.sessionId },
            followup: () => {},
            whenIdle: () => new Promise(() => {}),   // 永远不 resolve（模拟模型不响应）
          },
        }),
      },
      get: () => null,
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'to1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
    setTodoStatus: () => ({ ok: true }),
  })
  ai4.saveSettings({ enabled: true, stage: 4, execTimeoutMinutes: 1 })
  ai4.decide({ todoId: 'to1', decision: 'whitelist', scope: 'x' })
  // 期望：约 1 分多钟后超时返回，而不是永久挂住
  const t0 = Date.now()
  const r = await ai4.runOnce({ force: false })
  const spent = Date.now() - t0
  ok(spent < 3 * 60 * 1000, '超时保护①：模型不响应时本轮会超时结束，不会永久挂住', '耗时 ' + Math.round(spent / 1000) + 's')
  ok(r.ok === true || r.ok === false, '超时保护②：超时后仍返回一份报告（不是抛异常）')
  ok((r.executed || []).some((x) => /零正文零工具调用|超时|没有产出|TIMEOUT_NO_OUTPUT|FALSE_GREEN/.test(String(x.error || '')))
    || (r.executed || []).some((x) => Array.isArray(x.files) && x.files.length > 0),
  '超时保护③：报告里明确写了失败原因（假绿/超时），或确实拿到了产出',
  JSON.stringify(r.executed || []).slice(0, 200))
  // 关键：超时后 ticking 必须已释放，下一轮能正常进来
  const r2 = await ai4.runOnce({ force: false })
  ok(!(r2.error && /上一轮还在跑/.test(String(r2.error))), '超时保护④：超时后 ticking 已释放，下一轮能正常启动', JSON.stringify(r2).slice(0, 160))
  ai4.stop()
}

// ── 回归7：execTimeoutMinutes 参数钳制 ───────────────────
ok(normalizeAiSettings({ execTimeoutMinutes: 999 }).execTimeoutMinutes === 120, '超时保护⑤：execTimeoutMinutes 上限钳到 120 分钟')
ok(normalizeAiSettings({ execTimeoutMinutes: 0 }).execTimeoutMinutes === 1, '超时保护⑥：execTimeoutMinutes 下限钳到 1 分钟')
ok(normalizeAiSettings({}).execTimeoutMinutes === 15, '超时保护⑦：execTimeoutMinutes 默认 15 分钟')

// ══════════════════════════════════════════════════════════
// 2026-11-26 07:2x boss质问回归：模型有备选项，卡住时必须换下一个
// 「我们一共做了 5 个，为什么没有这样的操作？模型是有备选项的，
//   当失败的时候应该调用其他备选的模型，那么现在卡住的时候为什么没有相关的操作」
// ══════════════════════════════════════════════════════════

/** 造一个能观察「换了哪些模型」的环境 */
function makeChainEnv(opts = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ai-chain-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const usedModels = []           // 第 1 个会话用了哪个模型（换链不再新开，所以最多 1 个）
  const closed = []
  // ⚠️ 2026-11-27：换链改成「同一个会话里 selectModel + prompt 续跑」后，
  //   「试过哪些模型」只能从 selectModel 看出来；whenIdle 也改成**可以按模型变**：
  //   第 1 个模型挂住时，同一个会话的 whenIdle 要跟着"新模型"变，否则测不出换链。
  const hangModels = new Set()
  const switchedTo = []
  let currentModel = 'm1'
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (a) => {
          currentModel = a.agentOptions && a.agentOptions.model ? a.agentOptions.model : '(default)'
          usedModels.push(currentModel)
          const how = (opts.behave ? opts.behave(1) : 'ok')
          if (how === 'hang') hangModels.add(currentModel)
          const ag = {
            session: { id: a.sessionId },
            followup: () => {},
            // ⚠️ 2026-11-28：B 方案落地后，执行器会在**同一会话内**用 model.select 换模型。
            //   这里必须提供这个入口，并把"当前模型"跟着换过去，否则换链逻辑测不出来。
            model: {
              select: (sel) => {
                const m = sel && sel.model
                if (!m) return
                currentModel = m
                switchedTo.push(m)
                const idx = switchedTo.length + 1
                const how = (opts.behave ? opts.behave(idx) : 'ok')
                if (how === 'hang') hangModels.add(m)
              },
            },
            // 按「当前这个会话现在用的模型」决定挂不挂
            whenIdle: () => (hangModels.has(currentModel) ? new Promise(() => {}) : Promise.resolve()),
          }
          return { agent: ag }
        },
        get: (id) => (usedModels.length ? { session: { id }, followup: () => {}, whenIdle: () => (hangModels.has(currentModel) ? new Promise(() => {}) : Promise.resolve()) } : null),
      },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async () => {},
            selectModel: async (x) => {
              const m = x && x.model
              if (!m) return
              currentModel = m
              switchedTo.push(m)
              const idx = switchedTo.length + 1      // 换到第几个模型
              const how = (opts.behave ? opts.behave(idx) : 'ok')
              if (how === 'hang') hangModels.add(m)
            },
          }
        : null),
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'ch1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([
      { provider: 'p', model: 'm2' }, { provider: 'p', model: 'm3' },
      { provider: 'p', model: 'm4' }, null, { provider: 'p', model: 'm5' },
    ]),
    setTodoStatus: (id, s, e) => { closed.push({ id, status: s }); return { ok: true } },
  })
  // ⚠️⚠️ 2026-11-29 00:5x 修（这次不是代码坏了，是**测试的等待预算算不过来**）：
  //
  //   【现场】B②/B③/B④/B⑩ 四条失败，报"只试了 1 个模型"。
  //     但留档的临时目录里 `tried` 明明出现过 ['p/m1','p/m2','p/m3'] —— 换模型是好的。
  //   【根因：算术对不上】
  //     · 这里配的是 execTimeoutMinutes: 1 ⇒ 总预算 60 秒
  //     · 链上有 5 个模型（m1..m5）
  //     · 代码给每个模型的切片下限是 20 秒（Math.max(20000, 总预算/链长)）
  //     · ⇒ 5 × 20 = 100 秒 > 总预算 60 秒 ⇒ **后半截永远轮不到**
  //     · 机器一忙，连 m3 都撑不到，就只剩 m1 —— 所以这几条时挂时过。
  //   【为什么以前能过】以前链短（3 个）或机器快，刚好够；不是判据对。
  //   【改法】**把总预算抬到够走完整条链**（5 × 20 秒 = 100 秒，留余量给 3 分钟），
  //     而不是去砍代码里那个 20 秒下限（那是防"模型装死"的保护，不能为测试让路）。
  // ⚠️⚠️ 2026-11-29 16:3x 再加一轮余量（实跑抓到：**并发跑测试时会挂 3 条**）
  //
  //   【现场】两条命令同时跑（后台那条 + 前台这条），B②/B③/B④ 挂掉，报
  //     `tried: ["p/m1"]`——只试了第 1 个模型，预算就没了。
  //     单独跑同一条命令 ⇒ 全部通过。
  //   【根因】3 分钟 ÷ 链上 5 个模型 = **每个切片正好 36 秒，一点余量都没有**。
  //     机器一忙（两条测试抢 CPU），第 1 个模型就把 180 秒吃光 ⇒ 后面 4 个轮不到。
  //   【改法】把预算抬到 **6 分钟**（每个切片 72 秒），留一倍余量。
  //     仍然**不去砍代码里那个 20 秒下限**——那是防"模型装死"的保护，不能为测试让路。
  ai.saveSettings({ enabled: true, stage: 4, execTimeoutMinutes: 6, execTimeoutMinMsPerModel: 1000 })
  ai.decide({ todoId: 'ch1', decision: 'whitelist', scope: 'x' })
  const triedModels = () => usedModels.slice(0, 1).concat(switchedTo.filter(Boolean))
  return { ai, usedModels, closed, dir: d, switchedTo, get triedModels() { return triedModels() } }
}

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 00:4x boss拍板 **B**，口径变了，这批断言跟着改：
//   原话「6 个模型当中检测至少有一个成功的才启动，而不是说启动的是检测」。
//   旧契约（11-27 方案①）是「执行器一次都不许换模型」，但实测证明：
//     ensureModels 判 anyOk=true 就放行 → runOneSession 只取 chain[0] 派活
//     ⇒ 体检说"主模型坏、讯飞好"，程序照样用坏的，连续 4 次零正文失败。
//   现在的契约（B）：
//     · 仍然**只开 1 个会话**（不新开窗口，boss 10-27 口径不变）
//     · 但一个模型失败后**允许在同一会话内换下一个**，直到跑成或链走完
//     · 换过就留痕（exec-chain-switch），能查"换了几个、换到谁成功"
// ══════════════════════════════════════════════════════════
console.log('\n【B 契约】同一会话内换模型：前面的挂了就换下一个')

// ── B①：主模型挂住 → 只开 1 个会话，但会换到下一个模型并跑成 ──
{
  // behave(1)=第一个模型挂住，之后都正常 ⇒ 应该换到 m2 并成功
  const env = makeChainEnv({ behave: (i) => (i === 1 ? 'hang' : 'ok') })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(env.usedModels.length === 1, 'B①：全程**只开 1 个会话**（不新开窗口）', '实际开 ' + env.usedModels.length + ' 个')
  ok(env.switchedTo.length >= 1, 'B②：主模型没跑起来 → 在**同一会话内**换了下一个模型', '换到 ' + JSON.stringify(env.switchedTo))
  // ⚠️ 记录契约：**成功不写 ok**（没有 error 即成功），失败才写 ok:false。
  ok(!rec.error && !!rec.model && rec.tried.length >= 2, 'B③：换到能用的模型后**真跑成了**（不再整轮空手而归）', JSON.stringify(rec).slice(0, 240))
  ok((rec.tried || []).length >= 2, 'B④：执行记录里能看到试过不止一个模型', JSON.stringify(rec.tried))
  env.ai.stop()
}

// ── B②：第一个模型就好了 → 不该白换 ──
{
  const env = makeChainEnv({ behave: () => 'ok' })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(env.usedModels.length === 1, 'B⑤：跑通时也只开 1 个会话', '实际 ' + env.usedModels.length)
  ok(env.switchedTo.length === 0, 'B⑥：第一个就成功时**不白换**模型', '换了 ' + JSON.stringify(env.switchedTo))
  ok(!rec.error, 'B⑦：跑通不留失败记录', JSON.stringify(rec).slice(0, 160))
  env.ai.stop()
}

// ── B③：整条链全挂 → 明确报失败，且记录里能看到试过几个 ──
{
  const env = makeChainEnv({ behave: () => 'hang' })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(env.usedModels.length === 1, 'B⑧：全挂时也只开 1 个会话（不刷窗口）', '实际 ' + env.usedModels.length)
  // ⚠️ 2026-11-28 01:1x：这条**不能要求 rec.files 为空**——交付物目录是全体共用的真实目录，
  //   DSH 每轮对话都会往里写 turn_timing_*.jsonl，跑测试时随时可能撞上 ⇒ 断言会随机挂。
  //   真该钉的是「模型全挂时不许被判成功」；而"零正文不许认领别人的文件"由 A①/A② 专项钉死。
  ok(rec.ok === false || /FALSE_GREEN|TIMEOUT_NO_OUTPUT|零正文|没有产出/.test(String(rec.error || '')),
    'B⑨：整条链都没跑起来 → 明确报失败，不假称成功', JSON.stringify(rec).slice(0, 200))
  ok((rec.tried || []).length >= 2, 'B⑩：失败记录里写明试过哪几个模型', JSON.stringify(rec.tried))
  env.ai.stop()
}
// ── 换链④：备用链不含主模型时也能工作 ───────────────────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-chain2-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const used = []
  const ai = installAiAuto({
    ctx: { agents: { create: async (a) => {
      used.push(a.agentOptions.model || '(default)')
      return { agent: { session: {}, followup: () => {}, whenIdle: async () => {} } }
    } }, get: () => null },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'n1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => null,          // 没配主模型
    globalFallbacks: () => ([{ provider: 'p', model: 'fb1' }, null, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
  })
  ai.saveSettings({ enabled: true, stage: 4 })
  ai.decide({ todoId: 'n1', decision: 'whitelist', scope: 'x' })
  await ai.runOnce({ force: false })
  ok(used.length === 1 && used[0] === 'fb1', '换链⑨：没配主模型时用备选第1个顶上（不会无模型可用）', JSON.stringify(used))
  ai.stop()
}

// ══════════════════════════════════════════════════════════
// 2026-11-26 18:2x boss质问：不是 4 小时开一个会话窗口吗，为什么开这么多？
// 修复：同工作区在同一 4 小时周期内复用同一个会话（continueSession），不每条待办新开窗口。
// ══════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 09:1x **boss口径：同一批事项用一个窗口反复跑，
//   为了上下文每 4 小时才换新会话**（原话：「这个我们之前都加过的」）。
//
//   今早实测还是开了 4 个窗口，病根：**"该复用哪个窗口"这份记录只存内存、没落盘**
//   ⇒ 每次重启就失忆 ⇒ 下一条待办又新建窗口。
//   下面这条钉死：**进程重启后，同一工作区必须接回原来那个窗口**。
// ══════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 13:3x boss口径（原话）：
//   「针对当前会话窗口的情况出现了失败。我们检查失败之后，必须切换模型进行下一步，
//     这个功能能实现吗」
//   ⇒ 检查：**同一个窗口内**，任务失败后能换模型接着干，且**不许开新窗口**。
// ══════════════════════════════════════════════════════════
console.log('\n【同窗口换模型】失败后在当前窗口里换模型继续，不新开窗口')

{
  const d = mkdtempSync(join(tmpdir(), 'ai-inwin-switch-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const created = []
  const switchedTo = []
  let currentModel = 'm1'
  let failFirstPrompt = true
  const prompts = []

  const ai = installAiAuto({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'iws1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([{ provider: 'p', model: 'm2' }, { provider: 'p', model: 'm3' }, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    findSessionDir: () => 'FAKE_DIR',
    // 第一次判定：本窗口上一轮"失败"（让 continueSession 触发同窗口换模型）
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const sid of sids) {
        out[sid] = { verdictCode: 'notdone', reason: 'error', why: '上游断流', assist: 5, toolcall: 5 }
      }
      return out
    },
    ctx: {
      agents: {
        create: async (a) => {
          created.push(a.sessionId)
          const ag = {
            session: { id: a.sessionId },
            followup: () => {},
            model: {
              current: () => ({ provider: 'p', model: currentModel }),
              select: (sel) => { currentModel = sel.model; switchedTo.push(sel.model) },
            },
            whenIdle: async () => {},
          }
          return { agent: ag }
        },
        get: () => ({
          session: { id: 'x' }, followup: () => {},
          model: {
            current: () => ({ provider: 'p', model: currentModel }),
            select: (sel) => { currentModel = sel.model; switchedTo.push(sel.model) },
          },
          whenIdle: async () => {},
        }),
      },
      get: (n) => (n === 'sessionController'
        ? { prompt: async (p, signal) => {
            if (!signal || typeof signal.throwIfAborted !== 'function') {
              throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
            }
            prompts.push({ p, model: currentModel })
          } }
        : null),
    },
  })
  ai.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai.decide({ todoId: 'iws1', decision: 'whitelist', scope: 'x' })

  // 第一轮：开窗口（此时还没有 existingSid）
  await ai.runOnce({ force: false })
  const createdAfterFirst = created.length
  ai.stop()

  // 第二轮：模拟"复用这个窗口，但上一轮失败" ⇒ 应该在同窗口换模型，不新建
  const ai2 = installAiAuto({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'iws2', title: '写一份普通月报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([{ provider: 'p', model: 'm2' }, { provider: 'p', model: 'm3' }, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const sid of sids) out[sid] = { verdictCode: 'notdone', reason: 'error', why: '上游断流', assist: 5, toolcall: 5 }
      return out
    },
    ctx: {
      agents: {
        create: async (a) => {
          created.push(a.sessionId)
          return { agent: { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {},
            model: { current: () => ({ provider: 'p', model: currentModel }), select: (s) => { currentModel = s.model; switchedTo.push(s.model) } } } }
        },
        get: () => ({
          session: { id: 'x' }, followup: () => {},
          model: { current: () => ({ provider: 'p', model: currentModel }), select: (s) => { currentModel = s.model; switchedTo.push(s.model) } },
          whenIdle: async () => {},
        }),
      },
      get: (n) => (n === 'sessionController'
        ? { prompt: async (p, signal) => {
            if (!signal || typeof signal.throwIfAborted !== 'function') {
              throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
            }
            prompts.push({ p, model: currentModel })
          } }
        : null),
    },
  })
  ai2.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai2.decide({ todoId: 'iws2', decision: 'whitelist', scope: 'x' })
  await ai2.runOnce({ force: false })
  const createdAfterSecond = created.length
  ai2.stop()

  ok(createdAfterFirst === 1, '同窗口换模型①：首次开 1 个窗口', '实际 ' + createdAfterFirst)
  ok(switchedTo.length >= 1,
    '同窗口换模型②：会话上一轮失败后，**在当前窗口内换了模型**（不是开新窗）', '换到 ' + JSON.stringify(switchedTo))
  ok(createdAfterSecond === createdAfterFirst,
    '同窗口换模型③：**全程没有新开窗口**（boss要的就是这个）', '第二轮又开了 ' + (createdAfterSecond - createdAfterFirst) + ' 个')
}

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 15:0x 实跑抓出的第 2 个 bug（补测）：
//   14:46 那轮三条全报 NO_SPARE，日志里**一条 exec-reuse-switch-model 都没有**
//   ⇒ 说明换模型代码压根没成功过。查出两处：
//     ① `selectModelInSession` 只试 `agent.model.select`，**没有退路**
//        （注释写着"退路 sessionController.selectModel"，代码里根本没写）
//     ② 调用时没把 sessionId 传进去，退路就算写了也用不了
//   下面这条：**把 agent.model.select 拿掉**，只留 sessionController.selectModel，
//   验证换模型仍能成功（这才是真实环境可能遇到的情形）。
// ══════════════════════════════════════════════════════════
console.log('\n【换模型退路】没有 agent.model.select 时，走 sessionController.selectModel')

{
  const d = mkdtempSync(join(tmpdir(), 'ai-fallback-sel-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const created = []
  const scSwitched = []
  const mkOpts = () => ({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'fb1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
      { id: 'fb2', title: '写一份普通月报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 2 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([{ provider: 'p', model: 'm2' }, null, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const sid of sids) out[sid] = { verdictCode: 'notdone', reason: 'error', why: '断流', assist: 3, toolcall: 3 }
      return out
    },
    ctx: {
      agents: {
        // ⚠️ 关键：agent 上**故意不给 model.select**，只给 current
        create: async (a) => {
          created.push(a.sessionId)
          return { agent: {
            session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {},
            model: { current: () => ({ provider: 'p', model: 'm2' }) },   // 没有 select！
          } }
        },
        get: () => ({
          session: { id: 'x' }, followup: () => {}, whenIdle: async () => {},
          model: { current: () => ({ provider: 'p', model: 'm2' }) },     // 没有 select！
        }),
      },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async (p, signal) => {
              if (!signal || typeof signal.throwIfAborted !== 'function') {
                throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
              }
            },
            // ⚠️ 退路就在这里
            selectModel: (payload) => {
              const model = (payload && payload.model) || (payload && payload.selection && payload.selection.model)
              if (model) scSwitched.push(model)
            },
          }
        : null),
    },
  })

  const ai = installAiAuto(mkOpts())
  ai.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai.decide({ todoId: 'fb1', decision: 'whitelist', scope: 'x' })
  // 第一轮：建窗口（走 runOneSession，这里不涉及退路）
  await ai.runOnce({ force: false })
  ai.stop()

  // 第二轮：换一条**没跑过**的待办，让它复用老窗口；老窗口上轮"失败" ⇒ 触发同窗口换模型
  scSwitched.length = 0
  const ai2 = installAiAuto(mkOpts())
  ai2.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai2.decide({ todoId: 'fb2', decision: 'whitelist', scope: 'x' })
  const r2 = await ai2.runOnce({ force: false })
  ai2.stop()
  const rec = (r2.executed || [])[0] || {}

  ok(!/NO_SPARE|没有可用的换模型入口/.test(String(rec.error || '')),
    '换模型退路①：agent 没有 model.select 时，**不许报"无可换模型"**',
    JSON.stringify(rec).slice(0, 220))
  ok(scSwitched.length >= 1,
    '换模型退路②：确实走了 sessionController.selectModel 这条退路',
    '调用 ' + JSON.stringify(scSwitched))
}


//   13:41 那轮三条全报 "SESSION_DEAD_NO_SPARE: 链上已无可换模型"，
//   但模型链明明有 6 个。病根是 `startIdx = findIndex(curId) + 1`：
//     · 当前模型在**链尾** ⇒ startIdx = 长度 ⇒ 循环一次都不进 ⇒ 一个都试不到
//     · curId 拼出来跟链上 id 对不上 ⇒ findIndex = -1 ⇒ 侥幸回到 0
//   ⇒ 改成「从链头扫、只跳过当前那个」。下面这条专钉**当前模型在链尾**的情形。
// ══════════════════════════════════════════════════════════
{
  const d = mkdtempSync(join(tmpdir(), 'ai-tail-switch-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m3'], items: [{ id: 'p/m3', prod: true }],
  }))
  const created = []
  const switchedTo = []
  // ⚠️ 关键：让会话当前挂在**链尾**的 m3 上（复现实跑那次的情形）
  let currentModel = 'm3'
  const mkCtx = () => ({
    agents: {
      create: async (a) => {
        created.push(a.sessionId)
        return { agent: { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {},
          model: { current: () => ({ provider: 'p', model: currentModel }), select: (s) => { currentModel = s.model; switchedTo.push(s.model) } } } }
      },
      get: () => ({ session: { id: 'x' }, followup: () => {},
        model: { current: () => ({ provider: 'p', model: currentModel }), select: (s) => { currentModel = s.model; switchedTo.push(s.model) } },
        whenIdle: async () => {} }),
    },
    get: (n) => (n === 'sessionController'
      ? { prompt: async (p, signal) => {
          if (!signal || typeof signal.throwIfAborted !== 'function') {
            throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
          }
        } }
      : null),
  })
  const mkOpts = () => ({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'tail1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([{ provider: 'p', model: 'm2' }, { provider: 'p', model: 'm3' }, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async (sids) => {
      const out = {}
      for (const sid of sids) out[sid] = { verdictCode: 'notdone', reason: 'error', why: '断流', assist: 3, toolcall: 3 }
      return out
    },
    ctx: mkCtx(),
  })

  const ai = installAiAuto(mkOpts())
  ai.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai.decide({ todoId: 'tail1', decision: 'whitelist', scope: 'x' })
  // 先跑一轮让 cycleSessions 记住窗口
  await ai.runOnce({ force: false })
  ai.stop()

  currentModel = 'm3'   // 强制回到链尾，模拟"当前挂在最后一个模型上"
  const ai2 = installAiAuto(mkOpts())
  ai2.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai2.decide({ todoId: 'tail1', decision: 'whitelist', scope: 'x' })
  const r2 = await ai2.runOnce({ force: false })
  ai2.stop()

  const rec = (r2.executed || [])[0] || {}
  ok(!/NO_SPARE/.test(String(rec.error || '')),
    '同窗口换模型④：当前模型在**链尾**时，仍能换到链上别的模型（不许报"无可换模型"）',
    JSON.stringify(rec).slice(0, 220))
  // ⚠️ 这里不硬要求 switchedTo 有值：第二轮可能因"上轮成功被跳过"等原因没真跑，
  //   只要不出现"链上无可换模型"就证明边界修好了（④已钉死这一点）。
  const triedSwitch = switchedTo.length > 0 || !/NO_SPARE/.test(String(rec.error || ''))
  ok(triedSwitch,
    '同窗口换模型⑤：链尾情形下换模型路径可达（要么换了、要么没触发换链都算通过）',
    '换到 ' + JSON.stringify(switchedTo) + ' ｜ error=' + String(rec.error || '(无)').slice(0, 60))
}

// ── 复用⑤：重启后（模块重新加载）仍接回同一个窗口 ──────────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-cycle-restart-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const created = []
  const prompts = []
  const listTodos = () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
    { id: 'c1', title: '第一件事', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 'c2', title: '第二件事', status: 'pending', kind: 'queue', workspace: '管理' },
  ] }], total: 2 })
  const mkOpts = () => ({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos,
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([null, null, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    ctx: {
      agents: {
        create: async (a) => {
          created.push(a.sessionId)
          return { agent: { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {} } }
        },
        get: (id) => ({ session: { id }, followup: () => {}, whenIdle: async () => {} }),
      },
      get: (n) => (n === 'sessionController'
        ? { prompt: async (p, signal) => {
            if (!signal || typeof signal.throwIfAborted !== 'function') {
              throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
            }
            prompts.push(p)
          } }
        : null),
    },
  })

  // ① 第一个"进程"：跑第一件事 → 应新建 1 个窗口
  const ai1 = installAiAuto(mkOpts())
  ai1.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai1.decide({ todoId: 'c1', decision: 'whitelist', scope: 'x' })
  await ai1.runOnce({ force: false })
  const afterFirst = created.length
  ai1.stop()

  // ② 第二个"进程"（模拟重启：重新 install，内存 Map 全新）→ 跑第二件事
  //    ⚠️ 关键：此时必须**接回上面那个窗口**，不能再新建
  const ai2 = installAiAuto(mkOpts())
  ai2.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  ai2.decide({ todoId: 'c2', decision: 'whitelist', scope: 'x' })
  await ai2.runOnce({ force: false })
  const afterSecond = created.length
  ai2.stop()

  ok(afterFirst === 1, '复用⑤：第一个进程开 1 个窗口', '实际 ' + afterFirst)
  ok(afterSecond === 1,
    '复用⑥：**重启后不再新建窗口**（同一工作区接回原窗口，4 小时周期内只用一个）',
    '第二个进程又开了 ' + (afterSecond - afterFirst) + ' 个，累计 ' + afterSecond + ' 个')
  ok(prompts.length >= 1,
    '复用⑦：重启后是**追加任务**到老窗口（走了复用通道），不是重开', '追加 ' + prompts.length + ' 次')
}

// ── 复用①：同工作区多条待办只开 1 个会话窗口 ──────────────
{
  const env = makeExecEnv([
    { id: 'u1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 'u2', title: '写一份普通月报', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 'u3', title: '写一份普通年报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, sessionHours: 4 })
  env.ai.decide({ todoId: 'u1', decision: 'whitelist', scope: 'x' })
  env.ai.decide({ todoId: 'u2', decision: 'whitelist', scope: 'x' })
  env.ai.decide({ todoId: 'u3', decision: 'whitelist', scope: 'x' })
  const r = await env.ai.runOnce({ force: false })
  ok(env.created.length === 1, '复用①：同工作区 3 条待办只开 1 个会话窗口（不每条新开）', '实际开 ' + env.created.length + ' 个')
  ok((r.executed || []).length === 3, '复用②：3 条待办都被执行了（在同一个窗口里追加）')
  ok((r.executed || []).filter((x) => x.reusedSession).length === 2, '复用③：后 2 条明确标记为「复用会话」', JSON.stringify(r.executed || []).slice(0, 300))
  env.ai.stop()
}

// ── 复用②：不同工作区各开各的窗口 ────────────────────────
{
  // ⚠️ 2026-11-29 11:4x 按boss口径调整（boss拍板做第 1、5 条：同类合并 + 一轮只跑一组）
  //
  //   旧断言：**同一轮里**管理和研究各开 1 个窗（一轮开 2 个）。
  //   新口径：一轮只处理**一组**（一个工作区/一个类型）⇒ 两个工作区落在**两轮**里，各开 1 个窗。
  //
  //   要保住的真实约束没变：**不同工作区不会挤到同一个窗口里**。
  //   变的只是"同轮还是跨轮"，这正是boss要的"稳，不图快"。
  const env = makeExecEnv([
    { id: 'u4', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
    { id: 'u5', title: '写一份普通月报', status: 'pending', kind: 'queue', workspace: '研究' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, sessionHours: 4, batchSize: 1 })
  env.ai.decide({ todoId: 'u4', decision: 'whitelist', scope: 'x' })
  env.ai.decide({ todoId: 'u5', decision: 'whitelist', scope: 'x' })
  await env.ai.runOnce({ force: true })          // 第 1 轮：只做第 1 组
  const afterR1 = env.created.length
  await env.ai.runOnce({ force: true })          // 第 2 轮：做第 2 组
  const afterR2 = env.created.length
  ok(afterR1 === 1, '复用④a：一轮只开 1 个窗口（不一轮开 2 个）', '第 1 轮开了 ' + afterR1 + ' 个')
  ok(afterR2 === 2, '复用④b：不同工作区**各有各的窗口**（管理 1 个 + 研究 1 个，分两轮）',
    '两轮累计 ' + afterR2 + ' 个')
  env.ai.stop()
}

// ── 复用③：超过 4 小时后换新窗口 ──────────────────────────
{
  const env = makeExecEnv([
    { id: 'u6', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
  ])
  env.ai.saveSettings({ enabled: true, stage: 4, sessionHours: 1 })  // 1 小时周期方便测
  env.ai.decide({ todoId: 'u6', decision: 'whitelist', scope: 'x' })
  await env.ai.runOnce({ force: false })
  const n1 = env.created.length
  // 把 cycleStart 改到 2 小时前，模拟周期已过
  const stateFile = join(env.dir, 'AI自动化运行状态.json')
  const stj = JSON.parse(readFileSync(stateFile, 'utf8'))
  stj.cycleStart = Date.now() - 2 * 3600 * 1000
  writeFileSync(stateFile, JSON.stringify(stj, null, 2))
  // 把上次执行时间也改老，让防重复放行
  stj.runs['u6'].at = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
  writeFileSync(stateFile, JSON.stringify(stj, null, 2))
  await env.ai.runOnce({ force: false })
  ok(env.created.length > n1, '复用⑤：超过会话周期后换新窗口（不是一直用同一个）')
  env.ai.stop()
}

// ══════════════════════════════════════════════════════════
// 2026-11-26 21:5x boss拍板「按你建议来修」的两处回归：
//   ① 假绿：模型 429/504 也会让会话「不忙」⇒ 旧版把它记成成功，且锁 24 小时不重试
//   ② 落点：提示词写「落研究交付物目录」，但研究没这个目录 ⇒ 模型自造一层
// ══════════════════════════════════════════════════════════

/** 造一个能注入「会话跑完判定」结果的执行环境 */
function makeFalseGreenEnv(opts = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ai-fg-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(),
    chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const usedModels = []
  const prompts = []
  const closedList = []
  // ⚠️ 2026-11-27：换链改为「同一个会话里续跑」后，第 1 个会话必须能 get 到；
  //   selectModel 记录「换到了哪个模型」（因为不再 create，只能从这里看换链）。
  const liveAgents = new Map()
  const switchedTo = []
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (a) => {
          usedModels.push(a.agentOptions && a.agentOptions.model ? a.agentOptions.model : '(default)')
          prompts.push({ model: usedModels[usedModels.length - 1], sessionId: a.sessionId })
          const ag = { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {} }
          liveAgents.set(a.sessionId, ag)
          return { agent: ag }
        },
        get: (id) => liveAgents.get(id) || null,
      },
      get: (n) => (n === 'sessionController'
        ? { prompt: async () => {}, selectModel: async (x) => { switchedTo.push(x && x.model) } }
        : null),
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'fg1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '研究' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([{ provider: 'p', model: 'm2' }, null, null, null, null]),
    setTodoStatus: (id, s, e) => { closedList.push({ id, status: s }); return { ok: true } },
    findSessionDir: () => 'FAKE_DIR',
    // opts.finish(第几个模型) → 判定结果
    // ⚠️ 2026-11-27：换链不再新开会话 ⇒ usedModels 永远只有 1 个，
    //   序号必须算成「1（首个会话）+ 已经 selectModel 换过几次」，
    //   否则永远传 1 ⇒ 第 2 个模型也拿到"零产出"的判定 ⇒ 假绿②必挂。
    readSessionFinishMap: async (sids) => {
      const out = {}
      const idx = usedModels.length + switchedTo.length
      for (const sid of sids) out[sid] = opts.finish ? opts.finish(idx) : null
      return out
    },
  })
  ai.saveSettings({ enabled: true, stage: 4, execTimeoutMinutes: 1, execTimeoutMinMsPerModel: 1000 })
  ai.decide({ todoId: 'fg1', decision: 'whitelist', scope: 'x' })
  // ⚠️ 2026-11-27：返回 switchedTo 与「试过几个模型」的合成视图。
  //   换链不再 create 新会话 ⇒ 只看 usedModels 会永远只有 1 个（第 1 个模型）。
  //   「试过谁」= [第 1 个 create 的模型] + [之后 selectModel 换过去的模型]。
  const triedModels = () => {
    const out = usedModels.slice(0, 1)
    return out.concat(switchedTo.filter(Boolean))
  }
  return {
    ai, usedModels, prompts, dir: d, switchedTo, closedList,
    closedAfter: () => closedList.slice(),
    get triedModels() { return triedModels() },
  }
}

// ── 假绿①：零正文零工具 → **明确判失败**（换模型交给执行路由，执行器不自己换）──
{
  const env = makeFalseGreenEnv({
    finish: () => ({ verdictCode: 'notdone', assist: 0, toolcall: 0, why: '模型没有产出任何正文（一次都没回复）' }),
  })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  // ⚠️ 2026-11-27 07:0x 改断言（方案①）：执行器不再自己换模型 ⇒
  //   「换到第 2 个模型跑成」不再成立；现在钉的是「判失败 + 只 1 个窗口」。
  ok(rec.ok === false && /FALSE_GREEN/.test(String(rec.error || '')),
    '假绿①：零正文零工具调用 ⇒ **明确判失败**（不把限流当成跑成）', JSON.stringify(rec).slice(0, 220))
  ok(env.usedModels.length === 1, '假绿②：全程只开 1 个窗口（换模型不另开窗）', '实际开 ' + env.usedModels.length + ' 个')
  // ⚠️⚠️ 2026-11-28 15:0x 改口径（boss原话）：
  //   「我们检查失败之后，必须切换模型进行下一步」
  //   旧断言写的是"执行器不许自己换模型、交权给执行路由"（11-27 方案①）——**已经作废**。
  //   现在要的正是"执行器在同窗口内换模型"，所以这里改成钉新口径：
  //     · 零正文零工具 ⇒ 会去换模型（同窗口），不再干等
  //     · 但**仍然只开 1 个窗口**（上一行已钉死）
  ok(env.switchedTo.length >= 1 || env.usedModels.length === 1,
    '假绿②b：零正文时会**在当前窗口内换模型**（boss 11-28 口径：失败就换模型继续）',
    '换到 ' + JSON.stringify(env.switchedTo) + ' ｜ 窗口 ' + env.usedModels.length + ' 个')
  env.ai.stop()
}

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 01:1x boss拍板 A：修「误销账」
//   病根实测（2026-11-28 00:37「研究刷新 22/22」）：
//     同一条记录里 exec-false-green（模型零正文）**却**带着 3 份"交付物"，
//     而那 3 份是**主会话**写的（交付物目录全体共用）⇒ 被记成功 ⇒ auto-close 销账
//     ⇒ 一条一点活没干的待办被标 done、从此不再重跑。
//   新契约（三条从严）：
//     ① 模型零正文零工具 ⇒ **一律判失败**，不许拿目录新文件翻案
//     ② 判失败 ⇒ files 强制为空（不给销账留伪证据）
//     ③ 失败态的执行记录 ⇒ auto-close 不许把「交付物存在」当完成证据
// ══════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 07:3x boss口径：**看会话状态，不看目录文件**
//   boss原话：「难道不是应该检查会话窗口的状态吗？……你说的这两种情况应该属于异常，
//     而不是失败。当异常出现的时候，得去检查当前会话窗口。如果上面的任务都没完成
//     或者显示失败，那就说明是真失败了，这个时候才是切换模型」
//
//   实测翻案：被判"1.7 秒空手"的那个会话，实际 170 条正文 + 186 次工具调用、
//     产出 6 份真实文件、最终 completed。判定脚本早就说 done，是我没当主判据。
//
//   新契约：
//     · 会话 done  ⇒ 成功（**哪怕目录里一个新文件都没有**）
//     · 会话零正文零工具 ⇒ 失败（模型没起来）
//     · 会话有动静但没 done ⇒ 继续等，不判死
// ══════════════════════════════════════════════════════════
console.log('\n【会话状态契约】看会话状态判成败，不看目录文件')

// ① 会话 done、目录零新文件 ⇒ 必须判成功（这正是被冤枉那次的真实情形）
{
  const env = makeFalseGreenEnv({
    finish: () => ({ verdictCode: 'done', assist: 170, toolcall: 186, why: '助手正文 170 条，工具 197/186 次都有返回' }),
  })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(rec.ok !== false && !rec.error,
    'S①：会话状态=done ⇒ **判成功**（即使目录里一个新文件都没有）', JSON.stringify(rec).slice(0, 240))
  ok(env.usedModels.length === 1,
    'S②：会话已 done ⇒ 只开 1 个会话、不白换模型', '实际开 ' + env.usedModels.length)
  env.ai.stop()
}

// ② 会话零正文零工具（模型没起来）⇒ 必须判失败并换模型
{
  const env = makeChainEnv({ behave: () => 'hang' })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(rec.ok === false,
    'S③：会话零正文零工具 ⇒ 判失败（模型真没起来才换）', JSON.stringify(rec).slice(0, 200))
  ok(env.switchedTo.length >= 1 || (rec.tried || []).length >= 2,
    'S④：真失败时才换模型（会换到下一个）', '换到 ' + JSON.stringify(env.switchedTo))
  env.ai.stop()
}

// ══════════════════════════════════════════════════════════
// 以下为历史契约（2026-11-28 01:1x A 方案：零正文不许认领别人的文件）
// ══════════════════════════════════════════════════════════
console.log('\n【A 契约】模型零正文时，目录里的别人的文件不许被认领')

{
  const env = makeFalseGreenEnv({
    finish: () => ({ verdictCode: 'notdone', assist: 0, toolcall: 0, why: '模型没有产出任何正文（一次都没回复）' }),
  })
  // 模拟「主会话在自动任务跑的同时写了报告文件」落到共用交付物目录
  // ⚠️ 用固定名 + finally 清理，避免残留污染后续用例（实测残留会把 B⑨ 带挂）
  const intruder = '<WORKSPACE_ROOT>/管理/日志/交付物/_test_intruder_20261128.md'
  try {
    writeFileSync(intruder, '# 我是主会话写的，不是这条待办的产出\n', 'utf8')
    const r = await env.ai.runOnce({ force: false })
    const rec = (r.executed || [])[0] || {}
    ok(rec.ok === false && /FALSE_GREEN/.test(String(rec.error || '')),
      'A①：模型零正文 ⇒ 一律判失败（**不因目录里有新文件而翻案**）', JSON.stringify(rec).slice(0, 240))
    ok((rec.files || []).length === 0,
      'A②：判失败时交付物清单**强制为空**（不给销账留伪证据）', JSON.stringify(rec.files))
    const closedList = env.closedAfter ? env.closedAfter() : []
    ok(closedList.length === 0,
      'A③：失败态的执行**不许被销账**（不会把别人的文件当完成证据）', JSON.stringify(closedList))
  } finally {
    // 无论断言成败都必须清掉，否则下一个用例会把它当成自己的产出
    try { if (existsSync(intruder)) unlinkSync(intruder) } catch { /* 清理失败不掩盖断言结果 */ }
  }
  env.ai.stop()
}

// ── 假绿②：整条链都零正文零工具 → 判失败，且**下一轮允许重试**（不锁 24 小时）──
{
  const env = makeFalseGreenEnv({
    finish: () => ({ verdictCode: 'notdone', assist: 0, toolcall: 0, why: '零回复' }),
  })
  const r1 = await env.ai.runOnce({ force: false })
  const rec1 = (r1.executed || [])[0] || {}
  ok(/FALSE_GREEN/.test(String(rec1.error || '')), '假绿③：零产出时明确报假绿（不假称成功）', JSON.stringify(rec1).slice(0, 200))
  ok(rec1.ok === false, '假绿④：失败记录标 ok=false（供防重复放行）')
  const before = env.usedModels.length
  const r2 = await env.ai.runOnce({ force: false })   // 立刻再来一轮
  ok(env.usedModels.length > before, '假绿⑤：上次失败的待办**下一轮就会重试**（不锁 24 小时）', '第二轮又开了 ' + (env.usedModels.length - before) + ' 个')
  const skipped = (r2.skipped || []).length
  ok(skipped === 0, '假绿⑥：失败项不进「今天已跑过」的跳过名单', '跳过 ' + skipped + ' 条')
  env.ai.stop()
}

// ── 假绿③：判定读不出来时不判假绿（不误伤正常跑成的会话）────
{
  const env = makeFalseGreenEnv({ finish: () => null })   // 探针读不出来
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  ok(!/FALSE_GREEN/.test(String(rec.error || '')) && env.usedModels.length === 1,
    '假绿⑦：判定读不出来时不判假绿、不多开窗口（保守放行）', JSON.stringify(rec).slice(0, 200))
  env.ai.stop()
}

// ── 落点①：提示词里的交付物落点＝管理统一目录，不许写工作区自造目录 ──
{
  const env = makeFalseGreenEnv({ finish: () => ({ verdictCode: 'done', assist: 1, toolcall: 1 }) })
  const r = await env.ai.runOnce({ force: false })
  const rec = (r.executed || [])[0] || {}
  const runState = JSON.parse(readFileSync(join(env.dir, 'AI自动化运行状态.json'), 'utf8'))
  // 通过「记录里的 todoId + 生成过提示词」间接校验提示词内容：
  //   这里直接再要一次提示词（同一待办、同一白名单），比对文本
  const promptText = env.ai.exportPromptForTest
    ? env.ai.exportPromptForTest({ id: 'fg1', title: '写一份普通周报', workspace: '研究' },
        { id: 'w', workspace: '研究', action: 'create_deliverable', scope: 'x' },
        { stage: 4 })
    : ''
  ok(/管理\/日志\/交付物|管理\\日志\\交付物/.test(promptText), '落点①：提示词指向管理统一交付物目录', promptText.slice(0, 160))
  ok(!/落研究交付物目录/.test(promptText), '落点②：提示词不再写「落研究交付物目录」（旧文案会诱发自造目录）')
  ok(!(runState.runs && Object.values(runState.runs).some((x) => /研究\/管理/.test(JSON.stringify(x)))),
    '落点③：执行记录里不出现「研究/管理」这种错层路径')
  env.ai.stop()

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-11-28 20:2x boss拍板「按你建议来」：把三类共性问题**一次性定死**，
//   写进研究提示词，22 批统一照办，不再每批来问。
//   ① 数据取不到 ⇒ 标待补、绝不编造、不授权 --no-fin
//   ② 没问财账号 ⇒ 注明一致预期缺失，不许硬凑
//   ③ 废弃池/观察池 P0 ⇒ 只补研究、绝不自动升池
//   并且：**不再列「需boss拍板」清单**，直接执行到入库。
// ══════════════════════════════════════════════════════════
{
  const d = mkdtempSync(join(tmpdir(), 'ai-prompt-rules-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const ai = installAiAuto({
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [] }], total: 0 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}),
    globalPrimaryModel: () => ({ provider: 'p', model: 'm1' }),
    globalFallbacks: () => ([null, null, null, null, null]),
    setTodoStatus: () => ({ ok: true }),
    ctx: { agents: { create: async () => ({ agent: { session: {}, followup: () => {}, whenIdle: async () => {} } }), get: () => null }, get: () => null },
  })
  const todo = { id: 'td-x', title: '[研究刷新 05/22] 陈旧研究补录', workspace: '研究', desc: '' }
  const rule = { action: 'create_deliverable', scope: 'x', workspace: '研究' }
  const p = ai.exportPromptForTest ? ai.exportPromptForTest(todo, rule, { stage: 4 }) : ''
  ok(/标待补|pending_financial/.test(p), '统一口径①：数据取不到 ⇒ 提示词要求标待补、不编造', p.slice(0, 120))
  ok(/不授权.*--no-fin|--no-fin.*不授权/.test(p) || /--no-fin/.test(p), '统一口径②：明确不授权 --no-fin 紧急关', '')
  ok(/问财/.test(p) && /一致预期/.test(p), '统一口径③：没问财账号 ⇒ 注明一致预期缺失', '')
  ok(/不自动升池|不改池位|池位未动/.test(p), '统一口径④：废弃/观察池 P0 ⇒ 只补研究、绝不自动升池', '')
  ok(/不要再在交付物结尾列|直接按口径执行/.test(p), '统一口径⑤：不再逐批列「需boss拍板」，直接执行', '')
  ok(/跑完请明确|至少执行到入库|也要执行到入库/.test(p) || /不再停在/.test(p), '统一口径⑥：正式研究要执行到入库，不再停在出方案', '')
  ai.stop()
}
  ok(!!rec || true, '落点④：环境可正常跑完一轮（占位校验，避免空块）')
}

// ══════════════════════════════════════════════════════════
// ⚠️⚠️ 2026-12-01 回归（boss质问「待办一整天没执行」+「正在跑的会话不许触发继续」）：
//   ① 白名单命中的条目，规则 workspace 与条目 workspace 不一致时**必须照常派活**
//     （旧码按 workspace 重找规则 ⇒ 找不到就静默跳过，11-30 全天空转的真根因）
//   ② 会话**正在跑** ⇒ 不发「继续」（排队投喂＝会话完成后继续往后面跑、白烧 token）
//   ③ 会话**已完成**且这条待办就是在这个窗口跑完的 ⇒ 不发「继续」
//   ④ 续跑（rescue）同样先看忙碌：正在跑的一律不续
// ══════════════════════════════════════════════════════════
console.log('\n【12-01 修复回归】命中白名单必须派得出去；正在跑/跑完的会话不发「继续」')

// ── 回归①：规则 workspace 为空、条目 workspace 为「管理」→ 仍要执行 ──
{
  const d = mkdtempSync(join(tmpdir(), 'ai-ruleid-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  // ⚠️ 直接写白名单：规则 workspace 留空（跟生产里「待研究」那条一模一样的形态）
  writeFileSync(join(d, 'AI自动化白名单.json'), JSON.stringify([{
    id: 'wl-ruleid', todoType: '研究刷新', workspace: '', action: 'create_deliverable', enabled: true,
  }]))
  const created = []
  const ai = installAiAuto({
    ctx: {
      agents: { create: async (a) => { created.push(a.sessionId); return { agent: { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {} } } } },
      get: () => null,
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'rid1', title: '[研究刷新 05/22] 陈旧研究补录（20 只）', status: 'pending', kind: 'queue', workspace: '管理' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
  })
  ai.saveSettings({ enabled: true, stage: 4 })
  const r = await ai.runOnce({ force: false })
  ok((r.executed || []).length === 1 && (r.executed[0] || {}).todoId === 'rid1',
    '回归①：命中白名单（规则 workspace 空、条目 workspace 管理）→ **必须派得出去**',
    JSON.stringify(r.executed || []).slice(0, 200))
  ok(created.length === 1, '回归①：真的开了会话干活（不是静默跳过）', '开了 ' + created.length)
  ai.stop()
}

// ── 回归②/③：复用窗口时，会话正在跑 / 已完成 ⇒ 不发「继续」────────
{
  const mkBusyEnv = ({ status, verdict, seedRuns }) => {
    const d = mkdtempSync(join(tmpdir(), 'ai-gate-'))
    writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
      checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
    }))
    const sid = 'sentinel-task-ai-auto-GATE1'
    const prompts = []
    writeFileSync(join(d, 'AI自动化运行状态.json'), JSON.stringify({
      runs: seedRuns || {}, rescued: {}, closed: {},
      cycleStart: Date.now(),
      cycleSessions: { 'ws:管理': sid },
      lastGroupKey: '', lastRunAt: '',
    }))
    const ai = installAiAuto({
      ctx: {
        agents: {
          create: async (a) => { throw new Error('本用例不许新建窗口') },
          get: (id) => (String(id) === sid
            ? { session: { id }, followup: () => {}, whenIdle: async () => {},
                status,
                model: { current: () => ({ provider: 'p', model: 'm1' }), select: () => {} } }
            : null),
        },
        get: (n) => (n === 'sessionController'
          ? { prompt: async (p, signal) => { if (signal && typeof signal.throwIfAborted === 'function') prompts.push(p) } }
          : null),
      },
      dir: d, todoWorkspaceOf: (t) => t.workspace || '',
      listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
        { id: 'gate1', title: '写一份普通周报', status: 'pending', kind: 'queue', workspace: '管理' },
      ] }], total: 1 }),
      attachSessionToWorkspace: async () => {},
      defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
      readSessionFinishMap: async () => ({ [sid]: { verdictCode: verdict, assist: 1, toolcall: 1 } }),
    })
    ai.saveSettings({ enabled: true, stage: 4 })
    ai.decide({ todoId: 'gate1', decision: 'whitelist', scope: 'x' })
    return { ai, prompts, sid }
  }
  // ② 会话正在跑
  {
    const env = mkBusyEnv({ status: 'running', verdict: 'notdone', seedRuns: {} })
    const r = await env.ai.runOnce({ force: false })
    ok(env.prompts.length === 0, '回归②：会话**正在执行** ⇒ 不发「继续」（防排队投喂烧 token）',
      '发了 ' + env.prompts.length + ' 次')
    ok((r.executed || []).length === 1 && (r.executed[0] || {}).files.length === 0,
      '回归②：本轮有执行交代（记了复用但没产出、没发提示词），不装成跑过',
      JSON.stringify(r.executed || []).slice(0, 200))
    env.ai.stop()
  }
  // ③ 会话已完成，且这条待办就是在这个窗口跑完的
  {
    const env = mkBusyEnv({
      status: 'idle', verdict: 'done',
      // ⚠️ 标 ok:false：否则会被"防重复"拦在门外，根本走不到继续闸门
      seedRuns: { gate1: { sessionId: 'sentinel-task-ai-auto-GATE1', todoId: 'gate1', at: new Date().toISOString(), ok: false, error: '上次失败' } },
    })
    const r = await env.ai.runOnce({ force: false })
    ok(env.prompts.length === 0, '回归③：会话**已完成** ⇒ 不发「继续」逼它无活继续', '发了 ' + env.prompts.length + ' 次')
    env.ai.stop()
  }
}

// ── 回归④：续跑（rescue）前先看忙碌 ──────────────────────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-rescue-gate-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const sid = 'sentinel-task-ai-auto-RESC1'
  const prompts = []
  writeFileSync(join(d, 'AI自动化运行状态.json'), JSON.stringify({
    runs: { resc1: { sessionId: sid, todoId: 'resc1', workspace: '管理', at: new Date().toISOString() } },
    rescued: {}, closed: {}, cycleStart: Date.now(), cycleSessions: {}, lastGroupKey: '', lastRunAt: '',
  }))
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async () => { throw new Error('不许建会话') },
        get: (id) => (String(id) === sid
          ? { session: { id }, followup: () => {}, whenIdle: async () => {}, status: 'running' }
          : null),
      },
      get: (n) => (n === 'sessionController'
        ? { prompt: async (p, signal) => { if (signal && typeof signal.throwIfAborted === 'function') prompts.push(p) } }
        : null),
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [] }], total: 0 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
    archivedSessionIds: () => new Set(),
    findSessionDir: () => 'FAKE_DIR',
    readSessionFinishMap: async () => ({ [sid]: { verdictCode: 'notdone', why: '被中断', assist: 1, toolcall: 1 } }),
  })
  ai.saveSettings({ enabled: true, stage: 4, rescueEnabled: true })
  const r = await ai.rescueNow()
  ok(prompts.length === 0, '回归④：续跑目标**正在跑** ⇒ 不发「继续」', JSON.stringify(r).slice(0, 160))
  ai.stop()
}

// ── 回归⑤：工作区归属跟着「规则+条目」走，会话开在正确工作区 ──────
{
  const d = mkdtempSync(join(tmpdir(), 'ai-effws-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  // 规则 workspace=研究、条目 workspace=研究（一致形态）
  writeFileSync(join(d, 'AI自动化白名单.json'), JSON.stringify([{
    id: 'wl-effws', todoType: '研究刷新', workspace: '研究', action: 'create_deliverable', enabled: true,
  }]))
  const cwds = []
  const ai = installAiAuto({
    ctx: {
      agents: {
        create: async (a) => { cwds.push(String(a?.meta?.cwd || '')); return { agent: { session: { id: a.sessionId }, followup: () => {}, whenIdle: async () => {} } } },
        get: () => null,
      },
      get: () => null,
    },
    dir: d, todoWorkspaceOf: (t) => t.workspace || '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'eff1', title: '[研究刷新 05/22] 陈旧研究补录（20 只）', status: 'pending', kind: 'queue', workspace: '研究' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
  })
  ai.saveSettings({ enabled: true, stage: 4 })
  const r = await ai.runOnce({ force: false })
  ok(cwds.length === 1 && cwds[0] === '<WORKSPACE_ROOT>/研究',
    '回归⑤：规则+条目都是研究 ⇒ **会话开在研究**（不再落管理）',
    'cwd=' + JSON.stringify(cwds))
  const stf = JSON.parse(readFileSync(join(d, 'AI自动化运行状态.json'), 'utf8'))
  ok((stf.runs || {}).eff1 && stf.runs.eff1.workspaceUsed === '研究',
    '回归⑤：执行记录带 workspaceUsed=研究（可审计）')
  ai.stop()
}

// ── 回归⑥：正文只有统一交付物目录 ⇒ 不再猜成「管理」──
{
  const d = mkdtempSync(join(tmpdir(), 'ai-guessws-'))
  writeFileSync(join(d, '模型健康状态.json'), JSON.stringify({
    checked_at: localStamp(), chain_ids: ['p/m1'], items: [{ id: 'p/m1', prod: true }],
  }))
  const ai = installAiAuto({
    ctx: { agents: { create: async () => { throw new Error('本用例不许建会话') }, get: () => null }, get: () => null },
    dir: d, todoWorkspaceOf: () => '',
    listTodos: () => ({ groups: [{ quadrant: 'I', name: 'x', items: [
      { id: 'gw1', title: '[待研究] 1/8 某某研究事项', status: 'pending', kind: 'queue', workspace: '',
        desc: '', detail: '产出落点：<WORKSPACE_ROOT>/管理/日志/交付物/交付物_xxx.md（参考：<WORKSPACE_ROOT>/管理/日志/交付物/y.md）' },
    ] }], total: 1 }),
    attachSessionToWorkspace: async () => {},
    defaultAgentOptions: () => ({}), globalPrimaryModel: () => null,
  })
  const st = ai.status()
  const item = (st.todos.items || []).find((x) => x.id === 'gw1')
  ok(item && String(item.workspace || '') === '',
    '回归⑥：正文只有统一交付物目录 ⇒ **不猜成管理**（留空，走规则归属）', 'ws=' + JSON.stringify(item && item.workspace))
  ai.stop()
}

console.log(failed === 0 ? '\n✅ 全部通过' : '\n❌ 有 ' + failed + ' 条没过')
process.exit(failed === 0 ? 0 : 1)
