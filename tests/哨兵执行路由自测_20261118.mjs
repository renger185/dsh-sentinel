/**
 * 哨兵 · 执行路由自测（2026-11-18）
 *
 * 不重写判据、不复制逻辑：**直接 import 生产模块**跑。
 * ⇒ 改了生产代码，这份自测跟着变；生产代码没变，自测一定过。
 *
 * 覆盖两块：
 *   ① `exec_router_judge.js`  纯判据（谁该换、换谁、什么时候叫人）
 *   ② `exec_router.js`        接线（报错 → 换模型 → 补消息，顺序和闸门对不对）
 *
 * ⚠️ 这个自测**不许**碰真会话、不许写生产日志、不许推企微：
 *   exec_router 的 persistLog 不传、alertHuman 传假函数。
 *
 * 跑法：node --experimental-vm-modules 不需要，直接 node 即可（纯 .mjs）
 *   & $node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵执行路由自测_20261118.mjs"
 */
import {
  classifySessionKind, isRouteableFailure, judgeRouteAttempt,
  pickRouteModel, judgeNeedHuman,
} from '../plugin/exec_router_judge.js'
import { installExecRouter } from '../plugin/exec_router.js'

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, detail) {
  if (cond) { pass += 1 }
  else { fail += 1; failures.push(name + (detail ? ' :: ' + detail : '')) }
}

function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), '期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual))
}

// ══════════════════════════════════════════════════════════
// 第一部分：会话来源判定（谁允许被自动路由）
// ══════════════════════════════════════════════════════════
console.log('\n【一】会话来源判定')

eq('哨兵任务流水命中 → 任务会话',
  classifySessionKind('sess-A', { taskRuns: [{ sessionId: 'sess-A' }] }).kind, 'task')

ok('哨兵任务流水命中 → 允许路由',
  classifySessionKind('sess-A', { taskRuns: [{ sessionId: 'sess-A' }] }).auto === true)

eq('哨兵任务前缀 → 任务会话',
  classifySessionKind('sentinel-task-123-abc').kind, 'task')

eq('DSH 定时任务前缀 → 定时任务会话',
  classifySessionKind('session-schedule-deadbeef').kind, 'schedule')

ok('DSH 定时任务会话 → 允许路由（boss 11-18「自动发起的会话也接管」）',
  classifySessionKind('session-schedule-deadbeef').auto === true)

eq('会话头写 origin=subagent → 子代理',
  classifySessionKind('session-xyz', { header: { origin: 'subagent' } }).kind, 'subagent')

ok('子代理 → 允许路由',
  classifySessionKind('session-xyz', { header: { origin: 'subagent' } }).auto === true)

eq('会话头有 parentSession → 子代理',
  classifySessionKind('session-xyz', { header: { parentSession: 'session-p' } }).kind, 'subagent')

eq('普通会话 → 人工会话',
  classifySessionKind('session-f1b82aaa-e5b2').kind, 'manual')

// ⚠️ 2026-11-26 23:5x 改断言（跟随用户 11-24 新口径）：
//   原来这条断的是boss 10-25 的铁律「人工会话一律不碰」。
//   用户 2026-11-24 已明确覆盖：「人工会话现在也由哨兵系统处理。
//   后续如果我们人工开启会话，不需要你来处理的话，我会单独说明。」
//   ⇒ 现行口径是**默认允许**，想排除必须显式传 allowManual:false。
//   旧断言没跟着改，所以这份自测一直红着（也是「路由失效没人发现」的原因之一）。
ok('人工会话 → 默认允许自动路由（用户 11-24 新口径，覆盖 10-25 铁律）',
  classifySessionKind('session-f1b82aaa-e5b2').auto === true)

ok('人工会话 + 显式 allowManual=false → 才排除（用户单独说明「这次不用」时）',
  classifySessionKind('session-f1b82aaa-e5b2', { allowManual: false }).auto === false)

eq('空 id → 当人工处理（不碰）', classifySessionKind('').kind, 'manual')

// ══════════════════════════════════════════════════════════
// 第二部分：错误归类（换了能好才换）
// ══════════════════════════════════════════════════════════
console.log('\n【二】错误归类')

const fakeJudge = (text) => /429|rate limit|quota|用量上限/i.test(String(text || ''))

ok('429 状态码 → 该换', isRouteableFailure({ status: 429, message: 'x' }, fakeJudge) === true)
ok('401 → 该换', isRouteableFailure({ status: 401 }, fakeJudge) === true)
ok('503 → 该换', isRouteableFailure({ status: 503 }, fakeJudge) === true)
ok('code=rate_limit → 该换', isRouteableFailure({ code: 'rate_limit' }, fakeJudge) === true)
ok('文本含限流 → 该换', isRouteableFailure({ message: 'HTTP 429 Too Many Requests' }, fakeJudge) === true)
ok('脚本错 → 不该换（白烧额度）', isRouteableFailure({ message: 'ENOENT: no such file' }, fakeJudge) === false)
ok('空 failure → 不该换', isRouteableFailure({}, fakeJudge) === false)

// ══════════════════════════════════════════════════════════
// 第三部分：该不该这一次就换
// ══════════════════════════════════════════════════════════
console.log('\n【三】该不该这一次就换')

const taskInfo = { taskRuns: [{ sessionId: 'sentinel-task-1-a' }] }

eq('任务会话 + 模型错 → switch',
  judgeRouteAttempt({
    sessionId: 'sentinel-task-1-a', failure: { status: 429 },
    attemptsThisStep: 0, sessionInfo: taskInfo, isModelSideError: fakeJudge,
  }).act, 'switch')

// ⚠️ 2026-11-26 23:5x 改断言（跟随用户 11-24 新口径）：
//   人工会话现在**默认也换**；只有显式 allowManual:false 才 skip。
eq('人工会话 + 模型错 → switch（用户 11-24 新口径）',
  judgeRouteAttempt({
    sessionId: 'session-manual-1', failure: { status: 429 },
    attemptsThisStep: 0, sessionInfo: {}, isModelSideError: fakeJudge,
  }).act, 'switch')

eq('人工会话 + 显式排除 → skip',
  judgeRouteAttempt({
    sessionId: 'session-manual-1', failure: { status: 429 },
    attemptsThisStep: 0, sessionInfo: { allowManual: false }, isModelSideError: fakeJudge,
  }).act, 'skip')

eq('任务会话 + 非模型错 → skip',
  judgeRouteAttempt({
    sessionId: 'sentinel-task-1-a', failure: { message: 'ENOENT' },
    attemptsThisStep: 0, sessionInfo: taskInfo, isModelSideError: fakeJudge,
  }).act, 'skip')

eq('本步已换 3 次 → giveup',
  judgeRouteAttempt({
    sessionId: 'sentinel-task-1-a', failure: { status: 429 },
    attemptsThisStep: 3, maxAttemptsPerStep: 3, sessionInfo: taskInfo, isModelSideError: fakeJudge,
  }).act, 'giveup')

eq('本步换 2 次（还没到 3）→ 还能换',
  judgeRouteAttempt({
    sessionId: 'sentinel-task-1-a', failure: { status: 429 },
    attemptsThisStep: 2, maxAttemptsPerStep: 3, sessionInfo: taskInfo, isModelSideError: fakeJudge,
  }).act, 'switch')

// ══════════════════════════════════════════════════════════
// 第四部分：挑哪个备用（boss 11-18：只认哨兵那 5 个）
// ══════════════════════════════════════════════════════════
console.log('\n【四】挑备用模型')

const FBS5 = [
  { id: 'p1::m1', provider: 'p1', model: 'm1', label: '渠道一 / 模型一' },
  { id: 'p2::m2', provider: 'p2', model: 'm2', label: '渠道二 / 模型二' },
  { id: 'p3::m3', provider: 'p3', model: 'm3', label: '渠道三 / 模型三' },
  { id: 'p4::m4', provider: 'p4', model: 'm4', label: '渠道四 / 模型四' },
  { id: 'p5::m5', provider: 'p5', model: 'm5', label: '渠道五 / 模型五' },
]

eq('第一个可用就是备选一',
  pickRouteModel(FBS5, { currentId: '' }).ref.label, '渠道一 / 模型一')

eq('跳过当前正在用的那个',
  pickRouteModel(FBS5, { currentId: 'p1/m1' }).ref.label, '渠道二 / 模型二')

eq('跳过本步试过的（连跳两个）',
  pickRouteModel(FBS5, { currentId: 'p1/m1', usedIds: new Set(['p2/m2', 'p3::m3']) }).ref.label, '渠道四 / 模型四')

eq('跳过体检说坏的',
  pickRouteModel(FBS5, { badIds: new Set(['p1/m1', 'p2/m2']) }).ref.label, '渠道三 / 模型三')

const noneLeft = pickRouteModel(FBS5, {
  usedIds: new Set(['p1/m1', 'p2/m2', 'p3/m3', 'p4/m4', 'p5/m5']),
})
ok('5 个全试过 → 挑不出来', noneLeft.ref === null)
ok('5 个全试过 → 理由写明「都试过了」', /都试过了/.test(noneLeft.why), noneLeft.why)

const allBad = pickRouteModel(FBS5, { badIds: new Set(['p1/m1', 'p2/m2', 'p3/m3', 'p4/m4', 'p5/m5']) })
ok('体检全坏 → 挑不出来', allBad.ref === null)
ok('体检全坏 → 理由写明是体检', /体检/.test(allBad.why), allBad.why)

const empty = pickRouteModel([], {})
ok('备用链是空的 → 挑不出来', empty.ref === null)
ok('备用链是空的 → 理由写明', /一个备用模型都没有/.test(empty.why), empty.why)

// ══════════════════════════════════════════════════════════
// 第五部分：什么时候报人工接管
// ══════════════════════════════════════════════════════════
console.log('\n【五】何时报人工接管')

ok('试了 1/5 → 不叫人', judgeNeedHuman({ tried: 1, total: 5 }).alert === false)
ok('试了 4/5 → 不叫人', judgeNeedHuman({ tried: 4, total: 5 }).alert === false)
ok('试了 5/5 → 叫人（boss 11-18 原话：都失败则提醒人工接管）', judgeNeedHuman({ tried: 5, total: 5 }).alert === true)
ok('体检全坏 → 叫人', judgeNeedHuman({ tried: 0, total: 5, allBad: true }).alert === true)
ok('没配备用 → 不算用尽', judgeNeedHuman({ tried: 0, total: 0 }).alert === false)

// ══════════════════════════════════════════════════════════
// 第六部分：接线 —— 报错真的会「换模型 + 补消息」
// ══════════════════════════════════════════════════════════
console.log('\n【六】接线（假会话，不碰生产）')

/** 造一个假 agent / 假 ctx，记录它收到什么 */
function makeHarness(opts = {}) {
  const seen = {
    selectModel: [], followup: [], alerts: [], switched: [],
    handlers: {},
  }
  const agent = {
    id: opts.sessionId || 'sentinel-task-9-x',
    status: 'running',
    session: {
      title: '假任务会话',
      // ⚠️ 2026-11-26 23:5x：出生时间要能"喂"，否则第八部分没法测三种情况。
      //   · createdAgoMs 给了 ⇒ 头里写 createdAt = 现在 - N 毫秒
      //   · noCreatedAt:true ⇒ 头里什么都不写（生产最常见：取不到出生时间）
      header: Object.assign(
        {},
        opts.noCreatedAt ? {} : (Number.isFinite(opts.createdAgoMs) ? { createdAt: Date.now() - opts.createdAgoMs } : {}),
        opts.header || {},
      ),
    },
    followup(m) { seen.followup.push(m) },
  }
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async selectModel(req) {
            if (opts.selectFails) throw new Error('selectModel 故意失败')
            seen.selectModel.push(req)
          },
        }
      }
      return null
    },
    on(evt, fn) { seen.handlers[evt] = fn },
    agents: { list: () => [agent] },
  }
  const router = installExecRouter({
    ctx,
    globalFallbacks: () => (opts.fallbacks || FBS5),
    isModelSideError: fakeJudge,
    taskSessionContext: () => (opts.taskInfo || { runs: [], runningSessionId: '', lastSessionId: '' }),
    onModelSwitched: async (info) => { seen.switched.push(info) },
    alertHuman: async (payload) => { seen.alerts.push(payload); return { pushed: false, reason: '自测不推' } },
    fmtLocal: (ms) => new Date(ms).toISOString(),
    // ⚠️ 故意不传 persistLog ⇒ 不写生产日志
    dryRun: opts.dryRun === true,
  })

  // ⚠️⚠️ 2026-11-26 23:5x 修（这份自测从 11-23 加暖机闸门起就一直失败，没人跑过）：
  //   11-23 给执行路由加了「会话出生未满 60 秒不切模型」的暖机闸门，
  //   而这份自测是直接调 onRequestError 的，等于「刚出生那一刻报错」⇒ 全被挡成 warmup。
  //   ⇒ 那是**测试没跟上判据**，不是判据错：真实会话报错通常发生在跑了一会儿之后。
  //   修法：harness 里先喂一条「已产出正文」事件，把会话标记成「已经在干活」，
  //   这跟真实场景一致（真会话报错时几乎都已经产出过东西）。
  //   顺带：暖机闸门本身的正反两面另开第【七】部分专门钉。
  if (opts.warmup !== true) {
    const sid = opts.sessionId || 'sentinel-task-9-x'
    seen.handlers['session/event']({ id: sid, header: opts.header || {} }, { type: 'assistant/message', data: {} })
  }
  return { agent, ctx, router, seen }
}

// ① 正常换：任务会话 + 429 ⇒ 换模 + 补「继续进行下一步」
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429, message: 'rate limit' } })
  eq('任务会话报错 → 动作是 switch', r.act, 'switch')
  ok('任务会话报错 → 真调了换模型', h.seen.selectModel.length === 1, JSON.stringify(h.seen.selectModel))
  eq('换到的是备选一', h.seen.selectModel[0].model, 'm1')
  ok('换完补了一条消息（让下一轮立刻开跑）', h.seen.followup.length === 1)
  eq('补的那句话就是「继续进行下一步」', h.seen.followup[0].content[0].text, '继续进行下一步')
  ok('补的消息带 role=user（少了角色模型会当闲聊）', h.seen.followup[0].role === 'user')
  ok('回写了任务表（界面显示要跟实际一致）', h.seen.switched.length === 1)
  ok('没误报人工接管', h.seen.alerts.length === 0)
}

// ② 人工会话：用户 11-24 新口径 ⇒ 默认也路由（覆盖boss 10-25 铁律）
{
  const h = makeHarness({ sessionId: 'session-manual-abc' })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('人工会话（默认）→ switch（用户 11-24 新口径）', r.act, 'switch')
  ok('人工会话（默认）→ 换了模型', h.seen.selectModel.length === 1)
  ok('人工会话（默认）→ 没误报接管', h.seen.alerts.length === 0)
}

// ③ 非模型错：不换
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  const r = await h.router.onRequestError(h.agent, { failure: { message: 'ENOENT no such file' } })
  eq('脚本错 → skip', r.act, 'skip')
  ok('脚本错 → 没换模型', h.seen.selectModel.length === 0)
}

// ④ 5 个全试完 ⇒ 报人工接管
// ⚠️ 为什么是撞 6 次而不是 5 次（自测第一版就在这里写错了）：
//   第 1～5 次报错，是把 5 个备选**依次换上**；第 5 个刚换上时它还没失败，
//   所以「5 个都失败」这个事实，只有**再撞第 6 次错误**才能确认。
//   ⇒ 撞 6 次才报人手，这才是对的；第 5 次就报等于诬告第 5 个模型。
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  for (let i = 0; i < 6; i += 1) {
    await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  }
  ok('5 个备选全失败（撞第 6 次）→ 报人工接管', h.seen.alerts.length >= 1, '实际 ' + h.seen.alerts.length)
  ok('只报一次（不刷屏）', h.seen.alerts.length <= 1, '实际 ' + h.seen.alerts.length)
  ok('报的内容里带试过的模型', Array.isArray(h.seen.alerts[0] && h.seen.alerts[0].models))
  ok('试过的模型是 5 个（不是 1、2 个就报）',
    (h.seen.alerts[0] && h.seen.alerts[0].models ? h.seen.alerts[0].models.length : 0) === 5,
    JSON.stringify(h.seen.alerts[0] && h.seen.alerts[0].models))
  ok('报的内容里带错误信息', typeof (h.seen.alerts[0] && h.seen.alerts[0].lastError) === 'string')
}

// ⑤ 真的 5 个都换了，看是不是正好 5 次换模
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  for (let i = 0; i < 6; i += 1) {
    await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  }
  ok('每条备用只会被换到一次（5 个封顶）', h.seen.selectModel.length <= 5,
    '实际换了 ' + h.seen.selectModel.length + ' 次')
}

// ⑥ 跑通后计数清零（不然明天撞一次错就被误判「已换 3 次」）
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  h.router.onTurnOk('sentinel-task-9-x')
  const r2 = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('清零后还能继续换（没被算成换过 3 次）', r2.act, 'switch')
}

// ⑦ 只读试跑：判据全跑，动作一个不做
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x', dryRun: true })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('只读模式 → dry-run', r.act, 'dry-run')
  ok('只读模式 → 没真换模型', h.seen.selectModel.length === 0)
  ok('只读模式 → 没插消息', h.seen.followup.length === 0)
}

// ⑧ 换模型那步自己失败 ⇒ 不许假装成功
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x', selectFails: true })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('换模失败 → switch-failed', r.act, 'switch-failed')
  ok('换模失败 → 不插消息（没换成还插话会乱）', h.seen.followup.length === 0)
}

// ⑨ 子代理会话也要接管（boss 11-18 明确要求）
{
  const h = makeHarness({
    sessionId: 'session-sub-1',
    header: { origin: 'subagent', parentSession: 'session-parent' },
  })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('子代理会话报错 → 照样 switch', r.act, 'switch')
  ok('子代理会话 → 真换了模型', h.seen.selectModel.length === 1)
}

// ⑩ DSH 定时任务会话也要接管
{
  const h = makeHarness({ sessionId: 'session-schedule-abc123' })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  eq('定时任务会话报错 → 照样 switch', r.act, 'switch')
}

// ⑪ 事件真的挂上了（不是写完就忘）
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  ok('挂上了 agent/request-error', typeof h.seen.handlers['agent/request-error'] === 'function')
  ok('挂上了 session/event', typeof h.seen.handlers['session/event'] === 'function')
}

// ⑫ 面板报得出东西
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  const rep = h.router.report()
  ok('面板有版本号', typeof rep.version === 'string' && rep.version.length > 0)
  ok('面板记了「报错看过 1 次」', rep.stats.errorsSeen === 1)
  ok('面板记了「成功换过 1 次」', rep.stats.switchOk === 1)
  ok('面板能看到这条会话', rep.items.length === 1)
}

// ⑬ isOwned：让老接力判断要不要让路
{
  const h = makeHarness({ sessionId: 'sentinel-task-9-x' })
  ok('没动过 → 老接力不用让路', h.router.isOwned('sentinel-task-9-x') === false)
  await h.router.onRequestError(h.agent, { failure: { status: 429 } })
  ok('刚换过 → 老接力要让路', h.router.isOwned('sentinel-task-9-x') === true)
  ok('别的会话 → 不受影响', h.router.isOwned('sentinel-task-other') === false)
}

// ══════════════════════════════════════════════════════════
// 第七部分：暖机闸门正反两面（2026-11-26 boss：「自动路由今天一直没实现」）
// ══════════════════════════════════════════════════════════
console.log('\n【七】暖机闸门（刚派发 vs 已在干活）')

// ① 刚派发、零产出 → 不切（防 turn 0 假触发，这是 11-23 加它的本意）
// ⚠️ 2026-11-26 23:5x：必须显式给「刚创建几秒」，否则出生时间未知 ⇒ 不按暖机拦（见第八部分）
{
  const h = makeHarness({ sessionId: 'sentinel-task-w1', warmup: true, createdAgoMs: 3000 })
  const r = await h.router.onRequestError(h.agent, { failure: { code: 'TRANSPORT', message: 'fetch failed' } })
  eq('暖机①：刚派发且零产出 → skip（不切模型）', r.act, 'skip')
  ok('暖机②：刚派发且零产出 → 真没换模型', h.seen.selectModel.length === 0)
}

// ② 已产出正文 → 必须切（这就是今天 20:40/20:50/21:02 那 3 个长任务白死的根因）
{
  const h = makeHarness({ sessionId: 'sentinel-task-w2' })   // 默认已喂「已产出正文」
  const r = await h.router.onRequestError(h.agent, { failure: { code: 'TRANSPORT', message: 'fetch failed' } })
  eq('暖机③：已产出正文的长任务报错 → **switch**（不再被"刚派发"挡住）', r.act, 'switch')
  ok('暖机④：已产出正文的长任务 → 真换了模型', h.seen.selectModel.length === 1)
}

// ③ 已产出工具调用 → 也必须切
{
  const h = makeHarness({ sessionId: 'sentinel-task-w3', warmup: true, createdAgoMs: 3000 })
  h.seen.handlers['session/event']({ id: 'sentinel-task-w3', header: {} }, { type: 'tool/call', data: {} })
  const r = await h.router.onRequestError(h.agent, { failure: { code: 'STREAM_CUT', message: 'stream closed' } })
  eq('暖机⑤：已产出工具调用 → 流被打断时 **switch**', r.act, 'switch')
}

// ④ 上游断线类错误必须换；脚本错必须不换（boss第二条的直接判据）
{
  const upstream = [
    { code: 'TRANSPORT', message: 'fetch failed' },
    { code: 'STREAM_CUT', message: 'stream closed' },
    { code: 'SERVER', status: 502, message: 'bad gateway' },
    { code: 'RATE_LIMIT', status: 429, message: 'rate limit' },
  ]
  for (const f of upstream) {
    const h = makeHarness({ sessionId: 'sentinel-task-w4' })
    const r = await h.router.onRequestError(h.agent, { failure: f })
    eq('暖机⑥：上游错 ' + f.code + ' → switch', r.act, 'switch')
  }
  const own = [
    { code: 'ENOENT', message: 'spawn python.exe ENOENT' },
    { code: 'BAD_REQUEST', status: 400, message: 'invalid parameter' },
  ]
  for (const f of own) {
    const h = makeHarness({ sessionId: 'sentinel-task-w5' })
    const r = await h.router.onRequestError(h.agent, { failure: f })
    eq('暖机⑦：自身错 ' + f.code + ' → skip（不白烧额度）', r.act, 'skip')
  }
}

// ══════════════════════════════════════════════════════════
// 第八部分：bornAt 真凶回归（2026-11-26 boss：「自动路由今天一直没实现」）
//
// 病根：book 条目是**第一次报错时**才创建的，旧版 bornAt 取 Date.now()
//   ⇒ 时间差恒为 0 < 60 秒 ⇒ 首次报错永远判暖机 ⇒ 自动路由从来没真正生效。
//   这一组专门钉死「不许再有这种自欺欺人的出生时间」。
// ══════════════════════════════════════════════════════════
console.log('\n【八】bornAt 真凶回归（首次报错不许默认"刚派发"）')

// ① 没有任何出生信息（生产最常见）⇒ 必须换，不许挡
{
  const h = makeHarness({ sessionId: 'sentinel-task-b1', warmup: true, noCreatedAt: true })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429, message: 'rate limit' } })
  eq('bornAt①：出生未知 → switch（首次报错不再被默认挡掉）', r.act, 'switch')
  ok('bornAt②：出生未知 → 真换了模型', h.seen.selectModel.length === 1)
}

// ② 会话头说「刚创建 3 秒」⇒ 仍拦（闸门本意保留，防 turn 0 假触发）
{
  const h = makeHarness({
    sessionId: 'sentinel-task-b2', warmup: true,
    createdAgoMs: 3000,
  })
  const r = await h.router.onRequestError(h.agent, { failure: { status: 429, message: 'rate limit' } })
  eq('bornAt③：真·刚创建 3 秒 → skip（保留防假触发）', r.act, 'skip')
}

// ③ 会话头说「已经跑了 400 秒」⇒ 必须换（今天那 3 个长任务白死的场景）
{
  const h = makeHarness({
    sessionId: 'sentinel-task-b3', warmup: true,
    createdAgoMs: 400 * 1000,
  })
  const r = await h.router.onRequestError(h.agent, { failure: { code: 'TRANSPORT', message: 'fetch failed' } })
  eq('bornAt④：真·已跑 400 秒 → switch（长任务不再白死）', r.act, 'switch')
}

// ══════════════════════════════════════════════════════════
console.log('\n════════ 结果 ════════')
console.log('通过 ' + pass + ' ／ 失败 ' + fail + '（共 ' + (pass + fail) + ' 条）')
if (fail > 0) {
  console.log('\n失败明细：')
  for (const f of failures) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log('✅ 全部通过')
process.exit(0)
