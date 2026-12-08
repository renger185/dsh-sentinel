/**
 * 哨兵 · 429 限流自动接力 自测（2026-10-22 08:00）
 *
 * boss 2026-10-22 01:31 定的需求：
 *   1. 出现 429 限流 → 发送「继续测试」，**两次机会**
 *   2. 两次都被限流 → 启用 5 个备用模型，发送「继续进行下一步」
 *
 * 这个自测验的是**行为对不对**，不是「代码有没有跑」：
 *   ① 第 1 次限流 → 发「继续测试」
 *   ② 第 2 次限流 → 再发「继续测试」（这就是「两次机会」）
 *   ③ 第 3 次限流 → 换备用模型 + 发「继续进行下一步」
 *   ④ 备用模型**依次**用（第 1 个、第 2 个…），不是每次都第 1 个
 *   ⑤ 5 个用完 → **停手**（不硬重试烧额度）
 *   ⑥ **非限流错误不动作**（脚本错、参数错不换模型）
 *   ⑦ 发不出去要**记账**，不能静默（假绿比红灯危险）
 *   ⑧ 每个会话**独立记账**（A 的重试不影响 B）
 *
 * ⚠️ 全程不碰真会话：假 agent、假 ctx，跑完就扔。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵429接力自测_20261022.mjs"
 * 退出码 0 = 全过
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'

// ⚠️ 2026-11-30：11-23 加了「体检全坏就不撞死模型（skip-all-bad）」分支后，
//   本自测读生产体检文件时，若当天 fallback 全坏且新鲜 ⇒ 10 条红（全卡在换模型前）。
//   注入一份临时「备用健康」体检文件，让本自测只测接力行为、不受真实体检状态影响。
const healthTmpDir = mkdtempSync(join(tmpdir(), '哨兵接力体检自测_'))
const healthFile = join(healthTmpDir, '模型健康状态.json')
writeFileSync(healthFile, JSON.stringify({
  checked_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
  ok: true, fallback_total: 5, fallback_bad: 0, items: [],
}), 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const { installLimitRescue } = await import(pathToFileURL(join(SRC, 'plugin', '_429接力.js')).href)

// ── 假 agent：记下所有"发进来的消息"和"模型变化" ──────────
function makeAgent(id, opts) {
  const o = opts || {}
  const a = {
    id,
    status: o.status || 'running',
    session: { title: o.title || '' },
    sent: [],
    followup(message) {
      if (o.followupThrows) throw new Error(o.followupThrows)
      a.sent.push(message)
    },
  }
  return a
}

// ── 假 ctx ────────────────────────────────────────────────
// ⚠️ 2026-10-22 07:45 改：真实入口是 `ctx.get('sessionController')`，
//   它有 prompt()（发消息）和 selectModel()（换模型）两个对外接口。
//   自测必须走这条路，否则测的是「不存在的方法」。
function makeCtx(fallbacks, agentsList, opts) {
  const o = opts || {}
  const switched = []
  const prompts = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async prompt(request, signal) {
            if (signal && typeof signal.throwIfAborted === 'function') signal.throwIfAborted()
            if (o.promptThrows) throw new Error(o.promptThrows)
            // 把文本拼出来（content 是 parts 数组），记到对应 agent 的 sent 里，
            // 这样测试断言还是看 agent.sent，跟以前一样直观
            const text = (request.content || []).map((p) => String(p.text || '')).join('')
            const ag = (agentsList || []).find((a) => a.id === request.sessionId)
            if (ag) ag.sent.push({ content: text, via: 'sessionController.prompt' })
            prompts.push(request)
            return { accepted: true }
          },
          async selectModel(request) {
            if (o.selectThrows) throw new Error(o.selectThrows)
            switched.push(request)
            return { selected: { provider: request.provider, model: request.model } }
          },
        }
      }
      if (name === 'llm') {
        if (o.noCreateUserMessage) return null   // 测「两条路都断」
        return {
          createUserMessage({ content, source }) {
            return { id: 'msg-' + Math.random().toString(36).slice(2, 8), content, source }
          },
        }
      }
      return null
    },
    agents: {
      list() { return agentsList || [] },
    },
  }
  return { ctx, switched, prompts }
}

const FB = [
  { id: 'fb1', provider: 'p1', model: 'm1', label: '备用一' },
  { id: 'fb2', provider: 'p2', model: 'm2', label: '备用二' },
  { id: 'fb3', provider: 'p3', model: 'm3', label: '备用三' },
  { id: 'fb4', provider: 'p4', model: 'm4', label: '备用四' },
  { id: 'fb5', provider: 'p5', model: 'm5', label: '备用五' },
]

const LIMIT_ERR = () => new Error('429 Too Many Requests: rate limit exceeded')
const OTHER_ERR = () => new Error('脚本不存在：<示例缺失脚本>')

// ⚠️ 2026-10-25 改：会话 id 换成**生产格式**（哨兵派发的任务会话一律是这个格式）。
//   为什么必须改（不是"改测试凑过"，是**前提变了**）：
//     boss 10-25 11:0x 定了新规矩：「**人工开的会话，一律不因为这些提示错误就自动切换模型**」。
//     ⇒ 429 接力的适用面从"任何会话"收窄到"**哨兵任务派发的会话**"。
//     ⇒ 这个自测原本用 `sess-A`（一个随意 id）代表任务会话 ⇒ 现在会被判成"人工会话" ⇒ 全红。
//   ⇒ 改成生产格式（`sentinel-task-<时间戳>-<随机>`，见 index.js 的两处生成点），
//     **测的仍是同一个机制**，只是与生产一致了。
//   ⇒ 另外补了一条「人工会话不许被换模型」的新用例（见 ⑩）。
const TASK_SESS_A = 'sentinel-task-1700000000000-aaaaaa'
const TASK_SESS_B = 'sentinel-task-1700000000001-bbbbbb'
// 人工开的会话（boss自己点的、他测模型时开的）—— 不该被自动切换模型
const MANUAL_SESS = 'session-4e7214ca-3423-4c05-b2c4-71af426d40c0'

function install(extra) {
  const agent = makeAgent(TASK_SESS_A, extra)
  const { ctx, switched } = makeCtx(FB, [agent], extra)
  const r = installLimitRescue({
    ctx,
    globalFallbacks: () => FB,
    retryGapMs: 5,      // 自测不等 8 秒
    healthFile,         // 隔离体检：测接力行为，不读生产体检状态
    ...(extra && extra.deps || {}),
  })
  return { r, agent, ctx, switched }
}

try {
  // ── ① 第 1 次限流 → 发「继续测试」──────────────────────
  console.log('· ① 第 1 次限流 → 发「继续测试」')
  {
    const { r, agent, switched } = install()
    await r.onError(agent, LIMIT_ERR())
    ok('发了 1 条消息', agent.sent.length === 1, '实际=' + agent.sent.length)
    ok('内容就是「继续测试」', agent.sent[0] && agent.sent[0].content === '继续测试',
      JSON.stringify(agent.sent[0]))
    ok('**没有换模型**（还不到换的时候）', switched.length === 0, '换了 ' + switched.length + ' 次')
  }

  // ── ② 第 2 次限流 → 再发「继续测试」（两次机会用完）────
  console.log('· ② 第 2 次限流 → 再发「继续测试」')
  {
    const { r, agent, switched } = install()
    await r.onError(agent, LIMIT_ERR())
    await r.onError(agent, LIMIT_ERR())
    ok('发了 2 条消息', agent.sent.length === 2, '实际=' + agent.sent.length)
    ok('两条都是「继续测试」',
      agent.sent.every((m) => m.content === '继续测试'),
      agent.sent.map((m) => m.content).join(' / '))
    ok('**还是没换模型**', switched.length === 0, '换了 ' + switched.length + ' 次')
    const rep = r.report()
    ok('记账显示：重试 2/2',
      rep.items[0] && rep.items[0].retries === 2,
      JSON.stringify(rep.items[0] && rep.items[0].retries))
  }

  // ── ③ 第 3 次限流 → 换备用模型 + 发「继续进行下一步」───
  console.log('· ③ 第 3 次限流 → 换备用模型 + 发「继续进行下一步」')
  {
    const { r, agent, switched } = install()
    await r.onError(agent, LIMIT_ERR())
    await r.onError(agent, LIMIT_ERR())
    await r.onError(agent, LIMIT_ERR())
    ok('发了 3 条消息（2 条继续测试 + 1 条下一步）', agent.sent.length === 3,
      '实际=' + agent.sent.length)
    ok('第 3 条是「继续进行下一步」', agent.sent[2] && agent.sent[2].content === '继续进行下一步',
      JSON.stringify(agent.sent[2] && agent.sent[2].content))
    ok('**换了 1 次模型**', switched.length === 1, '实际=' + switched.length)
    ok('换的是第 1 个备用模型',
      switched[0] && switched[0].model === 'm1',
      JSON.stringify(switched[0] && switched[0].model))
  }

  // ── ④ 备用模型依次用（不是每次都第 1 个）───────────────
  console.log('· ④ 备用模型依次用')
  {
    const { r, agent, switched } = install()
    // 5 次限流：前 2 次「继续测试」，后面每次换一个备用模型
    for (let i = 0; i < 7; i++) await r.onError(agent, LIMIT_ERR())
    ok('换了 5 次模型（5 个备用都用上了）', switched.length === 5,
      '实际=' + switched.length)
    const models = switched.map((x) => x.model).join(',')
    ok('依次是 m1,m2,m3,m4,m5', models === 'm1,m2,m3,m4,m5', models)
    const nextSteps = agent.sent.filter((m) => m.content === '继续进行下一步').length
    ok('发了 5 条「继续进行下一步」', nextSteps === 5, '实际=' + nextSteps)
  }

  // ── ⑤ 5 个用完 → 停手 ──────────────────────────────────
  console.log('· ⑤ 备用模型用完 → 停手（不硬重试烧额度）')
  {
    const { r, agent, switched } = install()
    for (let i = 0; i < 20; i++) await r.onError(agent, LIMIT_ERR())
    ok('模型最多只换 5 次（不会无限换）', switched.length === 5, '实际=' + switched.length)
    ok('消息最多 7 条（2 重试 + 5 备用）', agent.sent.length === 7, '实际=' + agent.sent.length)
    const rep = r.report()
    const hasExhausted = (rep.items[0].log || []).some((l) => l.kind === 'exhausted')
    ok('记了「都试过了、停手」这条账', hasExhausted,
      JSON.stringify((rep.items[0].log || []).map((l) => l.kind)))
  }

  // ── ⑥ 非限流错误不动作 ─────────────────────────────────
  console.log('· ⑥ 非限流错误不动作（脚本错不换模型）')
  {
    const { r, agent, switched } = install()
    await r.onError(agent, OTHER_ERR())
    ok('**一条消息都没发**', agent.sent.length === 0, '实际=' + agent.sent.length)
    ok('**没换模型**', switched.length === 0)
    const rep = r.report()
    ok('也没记账（不算限流事件）', rep.items.length === 0,
      JSON.stringify(rep.items.map((x) => x.sessionId)))
  }

  // ── ⑦ 发不出去要记账，不能静默 ──────────────────────────
  console.log('· ⑦ 发不出去要记账（不静默失败）')
  {
    // 两条路都断掉：sessionController.prompt 抛错 + followup 也抛错 + 没有 createUserMessage 可用
    // ⚠️ 2026-10-24 17:40 改：`_429接力.js` 现在**优先用普通消息对象 followup**
    //   （哨兵派发任务每天在跑的那种写法）。不把 followup 也堵死，这条用例就测不到"发不出去"。
    const { r, agent } = install({
      promptThrows: '模拟：sessionController.prompt 报错',
      followupThrows: '模拟：followup 报错',
      noCreateUserMessage: true,
    })
    await r.onError(agent, LIMIT_ERR())
    const rep = r.report()
    const log = (rep.items[0] && rep.items[0].log) || []
    const failed = log.filter((l) => l.kind === 'send-failed')
    ok('**记了「发送失败」这条账**', failed.length >= 1,
      JSON.stringify(log.map((l) => l.kind)))
    ok('失败原因写清了', failed[0] && /followup|发不进去|模拟/.test(failed[0].detail),
      failed[0] ? failed[0].detail : '')
  }

  // ── ⑧ 每个会话独立记账 ─────────────────────────────────
  console.log('· ⑧ 每个会话独立记账（A 的重试不影响 B）')
  {
    const agentA = makeAgent(TASK_SESS_A)
    const agentB = makeAgent(TASK_SESS_B)
    const { ctx } = makeCtx(FB, [agentA, agentB])
    const r = installLimitRescue({
      ctx, globalFallbacks: () => FB, retryGapMs: 5,
    })
    await r.onError(agentA, LIMIT_ERR())
    await r.onError(agentA, LIMIT_ERR())
    await r.onError(agentB, LIMIT_ERR())
    const rep = r.report()
    const a = rep.items.find((x) => x.sessionId === TASK_SESS_A)
    const b = rep.items.find((x) => x.sessionId === TASK_SESS_B)
    ok('A 记了 2 次重试', a && a.retries === 2, 'A 实际=' + (a && a.retries))
    ok('B 只记了 1 次重试（没被 A 影响）', b && b.retries === 1, 'B 实际=' + (b && b.retries))
    ok('两个会话都发到了各自的 agent',
      agentA.sent.length === 2 && agentB.sent.length === 1,
      'A=' + agentA.sent.length + ' B=' + agentB.sent.length)
  }

  // ── ⑨ 各种限流写法都能认出来 ────────────────────────────
  console.log('· ⑨ 各种限流写法都能认出来')
  {
    const CASES = [
      ['429 Too Many Requests', true],
      ['rate limit exceeded', true],
      ['quota exceeded for today', true],
      ['请求过于频繁，请稍后重试', true],
      ['触发限流了', true],
      ['脚本不存在', false],
      ['参数错误：at 格式不对', false],
      ['', false],
    ]
    let bad = []
    for (const [txt, expect] of CASES) {
      const { r, agent } = install()
      await r.onError(agent, new Error(txt))
      const got = agent.sent.length > 0
      if (got !== expect) bad.push(txt + '（期望' + expect + '，实际' + got + '）')
    }
    ok('8 种写法判定全对', bad.length === 0, bad.join('；'))
  }

  // ── ⑩ 人工开的会话：**默认也参与**自动换模型（用户 11-24 新口径，覆盖boss 10-25 铁律）────
  //   ⚠️ 2026-11-26 23:5x 改断言（跟随现行口径）：
  //     原来这组断的是boss 10-25 11:0x 的铁律「人工会话一律不切模型」。
  //     用户 2026-11-24 已明确覆盖：「人工会话现在也由哨兵系统处理。
  //     后续如果我们人工开启会话，不需要你来处理的话，我会单独说明。」
  //     ⇒ 现行口径：默认参与；只有显式 allowManual:false 才排除。
  //     旧断言没跟着改 ⇒ 这条自测一直红着（跟执行路由那份同一个毛病）。
  console.log('· ⑩ 人工开的会话默认参与接力换模型（用户 11-24 新口径）')
  {
    const { ctx, switched } = makeCtx(FB, [])
    const r = installLimitRescue({
      ctx, globalFallbacks: () => FB, retryGapMs: 5,
    })
    const agent = makeAgent(MANUAL_SESS)
    ctx.agents = ctx.agents || {}
    await r.onError(agent, LIMIT_ERR())
    const rep = r.report()
    const it = rep.items.find((x) => x.sessionId === MANUAL_SESS)
    ok('人工会话：留了痕（能查到它被处理过）', !!it,
      JSON.stringify(rep.items.map((x) => x.sessionId)))
    ok('人工会话：痕里记下了这是限流 + 已处理',
      !!it && (it.log || []).some((l) => /limit|sent|switch/i.test(String(l.kind || ''))),
      JSON.stringify((it && it.log) || []).slice(0, 200))
  }

  // ── ⑪ 人工会话 + 显式排除 ⇒ 一个字节都不动（用户单独说明「这次不用」时）────
  console.log('· ⑪ 人工会话被显式排除时不参与')
  {
    const { ctx } = makeCtx(FB, [])
    const r = installLimitRescue({
      ctx, globalFallbacks: () => FB, retryGapMs: 5,
      // 显式排除：这是用户「单独说明这次不需要」的唯一入口
      allowManual: false,
    })
    const agent = makeAgent(MANUAL_SESS)
    await r.onError(agent, LIMIT_ERR())
    ok('显式排除的人工会话：一条消息都没发', agent.sent.length === 0, '实际=' + agent.sent.length)
  }
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e));
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 8).join('\n'));
}

rmSync(healthTmpDir, { recursive: true, force: true })

console.log('');
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条');
process.exit(fail === 0 && pass > 0 ? 0 : 1);
