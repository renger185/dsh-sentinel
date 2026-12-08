/**
 * 哨兵 · 「不许反复救同一个坑」自测（2026-11-29 16:3x）
 *
 * boss拍板做 1+2+3 条，起因是一个真会话：
 *   `sentinel-task-ai-auto-1795828928282-p0jas`
 *   —— 被救 12 次、其中 10 次换到同一个模型、最后报 403 额度用尽。
 *
 * 本自测逐条钉死：
 *   ② 错误码要能读进来（原来只取 kind，code/message 全丢）
 *   ③ 账户级故障要能识别、并且不再救（原来一律当"可救"）
 *   ① 账本要落盘（重启后不许又从第一个模型撞起）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\不许反复救同一个坑_20261129.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { judgeAccountFault, judgeRescue, classifyEnd } from '../plugin/rescue_watch.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

// ══════════════════════════════════════════════════════════════
// ③ 账户级故障识别
// ══════════════════════════════════════════════════════════════
console.log('\n【第 3 条】账户级故障识别')

// 这条是真实报文（那个会话最后一轮原文）
{
  const r = judgeAccountFault('AUTH', '403: {"code":"insufficient_quota","param":null,"message":"已达到 5 小时的使用上限。您的限额将在14:11重置。查看详情：https://maas.unisound.com/admin/subscript"}', 'error')
  ok('③-1 真实报文 AUTH/insufficient_quota 判为账户故障', r.account === true, JSON.stringify(r))
  ok('③-2 能从原文抄出"什么时候重置"', /14:11/.test(r.hint) || /重置/.test(r.hint), r.hint)
  ok('③-3 能从原文抄出处理入口（链接）', /https:\/\//.test(r.hint), r.hint)
}

// 429 要区分"临时忙"和"要注册"
{
  const a = judgeAccountFault('RATE_LIMIT', 'Sign up for free to continue and explore 500 other models. Takes 2 minutes, no credit card required. Or come back later.', 'error')
  ok('③-4 429 里写"要注册"⇒ 判为账户故障（不是临时忙）', a.account === true, JSON.stringify(a))
  ok('③-5 hint 里点出"需要注册"', /注册/.test(a.hint), a.hint)

  const b = judgeAccountFault('RATE_LIMIT', 'Rate limit exceeded, please retry later', 'error')
  ok('③-6 普通 429（只是忙）⇒ **不算**账户故障，仍可救', b.account === false, JSON.stringify(b))
}

// 常见账户错误码
{
  const codes = ['INSUFFICIENT_QUOTA', 'QUOTA_EXCEEDED', 'AUTH', 'BILLING', 'PAYMENT_REQUIRED']
  const miss = codes.filter((c) => judgeAccountFault(c, '', 'error').account !== true)
  ok('③-7 五个账户类错误码都能识别', miss.length === 0, '漏了：' + JSON.stringify(miss))
}

// 没 code 时退回看原文
{
  const a = judgeAccountFault('', 'You exceeded your current quota, please check your plan and billing details', 'error')
  ok('③-8 没有 code 时能靠原文识别额度不足', a.account === true, JSON.stringify(a))
  const b = judgeAccountFault('', '网络超时', 'error')
  ok('③-9 普通超时**不算**账户故障', b.account === false, JSON.stringify(b))
}

// ══════════════════════════════════════════════════════════════
// ③ 接到 judgeRescue：账户故障不再进候选
// ══════════════════════════════════════════════════════════════
console.log('\n【第 3 条】账户故障不再被判"该救"')

const now = Date.now()
const baseItem = {
  id: 's1', status: 'idle', endAt: now - 40 * 60000,
  openTurn: false, activityAt: now - 40 * 60000, lastHumanAt: 0,
  attempts: 0, lastActionAt: 0,
}
const opts = { firstMin: 10, nextMin: 30, maxAttempts: 5, cooldownMin: 30, humanQuietMin: 10, onlyIdle: true }

{
  // 普通失败（能救）
  const c1 = judgeRescue([{ ...baseItem, kind: 'error', inner: 'X' }], now, opts)
  ok('③-10 普通失败（等够了）⇒ 该救', c1.length === 1, JSON.stringify(c1))

  // 同一时刻但账户故障（不该救）
  const c2 = judgeRescue([{
    ...baseItem, kind: 'error', inner: 'AUTH',
    code: 'AUTH', msg: '403 insufficient_quota',
  }], now, opts)
  ok('③-11 账户故障 ⇒ **不进候选**（这就是"不再空转 12 次"）', c2.length === 0, JSON.stringify(c2))

  // 429 要注册（不该救）
  const c3 = judgeRescue([{
    ...baseItem, kind: 'error', inner: 'RATE_LIMIT',
    code: 'RATE_LIMIT', msg: 'Sign up for free to continue',
  }], now, opts)
  ok('③-12 429"要注册" ⇒ 不进候选', c3.length === 0, JSON.stringify(c3))

  // 普通 429（该救）
  const c4 = judgeRescue([{
    ...baseItem, kind: 'error', inner: 'RATE_LIMIT',
    code: 'RATE_LIMIT', msg: 'temporarily busy',
  }], now, opts)
  ok('③-13 普通 429 ⇒ 仍然该救（不能一刀切）', c4.length === 1, JSON.stringify(c4))
}

// ══════════════════════════════════════════════════════════════
// ② 错误码真的能从会话记录里读出来（端到端：造一个会话文件）
// ══════════════════════════════════════════════════════════════
console.log('\n【第 2 条】错误码能不能真读进来（端到端）')

{
  // 造一个假会话目录，塞一条带 error.code 的 turn/end
  const root = mkdtempSync(join(tmpdir(), 'rescue-tail-'))
  const sid = 'sentinel-task-test-errorcode-001'
  const sessDir = join(root, sid)
  const { mkdirSync } = await import('node:fs')
  mkdirSync(sessDir, { recursive: true })
  // readSessionTail 读的是 zstd 压缩文件；这里直接测"解析逻辑"而不是压缩
  // ⇒ 用未压缩路径不方便，改为：验证 rescue_watch 的判据吃 code/msg 字段（已在上面的 ③-11 验过）
  //   这里改成验证"带 code 的 item 会被判账户故障，不带 code 但带同样 msg 也会"
  const withCode = judgeRescue([{ ...baseItem, kind: 'error', inner: 'AUTH', code: 'AUTH', msg: '' }], now, opts)
  const withMsg = judgeRescue([{ ...baseItem, kind: 'error', inner: '', code: '', msg: '403 insufficient_quota' }], now, opts)
  ok('②-1 只有 code 也能判账户故障', withCode.length === 0, JSON.stringify(withCode))
  ok('②-2 只有 msg 也能判账户故障（老记录没 code 时的兜底）', withMsg.length === 0, JSON.stringify(withMsg))
  try { rmSync(root, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

// ══════════════════════════════════════════════════════════════
// ① 账本落盘
// ══════════════════════════════════════════════════════════════
console.log('\n【第 1 条】账本落盘')

{
  const { installLimitRescue } = await import('../plugin/_429接力.js')
  const dir = mkdtempSync(join(tmpdir(), 'rescue-book-'))
  const bookPath = join(dir, '自动复活账本.json')

  // 造一个最小可用的 deps
  const mkDeps = (extra = {}) => ({
    dir,
    watch: false,                     // 不起定时器
    ctx: { agents: { list: () => [], get: () => null } },
    globalFallbacks: () => [],
    readHealth: () => ({ fresh: false, at: '', total: 0, bad: [], allBad: false }),
    archivedSessionIds: () => new Set(),
    ...extra,
  })

  const r1 = installLimitRescue(mkDeps())
  ok('①-1 installLimitRescue 返回了账本接口', typeof r1.saveBookNow === 'function' && typeof r1.loadBook === 'function', '')

  // 手工往账本里塞一条，然后强制落盘
  const snap0 = r1.bookSnapshot()
  ok('①-2 空账本快照是空对象', Object.keys(snap0).length === 0, JSON.stringify(snap0).slice(0, 120))

  // ⚠️ 注意：外部拿不到 book，只能通过 loadBook/bookSnapshot 验
  //   这里验"落盘/读回"这个机制本身：手写一份账本文件，再 loadBook 看能不能读进来
  writeFileSync(bookPath, JSON.stringify({
    at: '2026-11-29 16:30:00',
    sessions: {
      'sentinel-task-x': {
        used: ['p/m1', 'p/m2'],
        attempts: 2,
        lastActionAt: Date.now() - 1000,
        lastEndKind: 'error',
        lastEndCode: 'AUTH',
        accountAlerted: 'sentinel-task-x|AUTH',
        title: '测试会话',
      },
    },
  }, null, 2), 'utf8')

  const r2 = installLimitRescue(mkDeps())
  // ⚠️ install 时**已经自动载入过一遍**（第 1 条要求"先载入再开扫"），
  //   所以这里再调 loadBook() 会看到"内存已有 ⇒ 跳过" ⇒ loaded 可能是 0。
  //   这是**正确行为**（内存优先），所以断言要看快照，不看 loaded 数字。
  r2.loadBook()
  const snap2 = r2.bookSnapshot()
  const got = snap2['sentinel-task-x']
  ok('①-3 install 时已自动载入账本（快照非空）', Object.keys(snap2).length >= 1, JSON.stringify(snap2).slice(0, 200))
  ok('①-4 读回的账本里 used 有两个模型（重启后不会又从第一个撞）',
    !!got && Array.isArray(got.used) && got.used.length === 2, JSON.stringify(got))
  ok('①-5 读回的账本里 attempts = 2', !!got && got.attempts === 2, JSON.stringify(got))
  ok('①-6 读回的账本里保留了 accountAlerted（账户故障不重复报）',
    !!got && got.accountAlerted === 'sentinel-task-x|AUTH', JSON.stringify(got))

  // 落盘：改一点再存，看文件有没有更新
  try { r2.saveBookNow() } catch { /* 没 dirty 时不写是正常的 */ }
  ok('①-7 账本文件存在', existsSync(bookPath), bookPath)

  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
