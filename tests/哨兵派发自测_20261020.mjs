/**
 * 哨兵系统 · 派发自测（2026-10-20）
 *
 * 干什么：把 Host 半边拉起来，**等它自己那一轮派发**（20 秒一轮），
 *        验两件最容易出静默失败的事：
 *          ① 「只在交易日跑」的任务，今天不是交易日 → **不跑**，并记下跳过原因
 *          ② 「每天」的任务到点 → **真跑**（开新会话、投提示词、记成功）
 *
 * 为什么非测不可：
 *   该跑没跑是**静默失败**——不报错、不亮红灯，界面上看着一切正常。
 *   所以「不跑」这件事必须留下痕迹（lastSkip），「跑」必须真的发生。
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵派发自测_20261020.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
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

const dir = mkdtempSync(join(tmpdir(), 'sentinel_dispatch_'))
copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
copyFileSync(join(SRC, '法定节假日.json'), join(dir, '法定节假日.json'))
writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
mkdirSync(join(dir, '任务配置'), { recursive: true })
// 日历里**故意不含今天** → 今天不是交易日
// ⚠️ 必须**动态**排除今天（2026-10-20 踩过：写死 '2026-10-21'，
//    那天凌晨跑测试时 10-21 正好在清单里 → 闸门放行 → 「非交易日不跑」没测到）
{
  const p2 = (n) => String(n).padStart(2, '0')
  const now = new Date()
  const today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`
  const other = '2026-01-02'
  writeFileSync(join(dir, 'a_share_calendar.json'), JSON.stringify({
    source: '测试源',
    range: ['2026-01-01', '2026-12-31'],
    trade_dates: [other],          // 只有别的日子，**没有今天** → 今天不是交易日
  }), 'utf8')
}

// ⚠️ 闸门脚本里的日历路径是写死的（生产那份）。
//    测试要自己那份「今天不是交易日」的日历，
//    所以把沙箱里那份脚本的 CALENDAR 改指到沙箱日历上——
//    改的是**沙箱副本**，生产脚本一个字没动。
{
  const p = join(dir, 'run_custom_task.py')
  const txt = readFileSync(p, 'utf8')
  const patched = txt.replace(/^CALENDAR\s*=.*$/m,
    'CALENDAR = r"' + join(dir, 'a_share_calendar.json') + '"')
  if (patched === txt) {
    console.error('❌ 没能把闸门脚本的日历路径改到沙箱，测试不能信')
    process.exit(2)
  }
  writeFileSync(p, patched, 'utf8')
}

const tasksFile = join(dir, '哨兵任务.json')
writeFileSync(tasksFile, JSON.stringify({ items: [] }, null, 2), 'utf8')

const created = []
const followups = []
const routes = new Map()
const cleanups = []
const ctx = {
  webServer: {
    register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
  },
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
  get() { return null },
  agents: {
    create: async (opts) => {
      created.push(opts)
      const agent = {
        session: { id: opts.sessionId },
        ctx: { on() { } },
        followup(p) { followups.push(p) },
        whenIdle: async () => { },
      }
      return { agent, dispose() { } }
    },
  },
  // 假装这轮真的跑出了内容（否则插件会判「没跑出内容」当失败）
  // ⚠️ sessionStats 里要有工具痕迹：判据是「调过工具才算真干活」
  sessionProjections: {
    stateOf: (session, key) => {
      if (key === 'sessionStats') return { val: { toolMs: 1234, steps: 2, turns: 1 } }
      if (key === 'tokenUsage') return { totals: { uncachedInputTokens: 100, outputTokens: 50 } }
      return { turns: [{ response: '好' }] }
    },
  },
  agentDefaultModel: { currentSelection: () => null },
  schedule: null,
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}
async function call(path, payload) {
  const route = routes.get(path)
  const res = makeRes()
  const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
  const req = {
    url: path,
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
  await route.handler(req, res)
  return res
}

// 下一分钟当触发点（派发器 20 秒一轮，90 秒的窗口里必定撞上一轮）
const d = new Date(Date.now() + 60 * 1000)
const at = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')

const { apply } = await import(pathToFileURL(PLUGIN).href)
apply(ctx, {
  dir,
  python: PYTHON,
  calendarFile: join(dir, 'a_share_calendar.json'),
  taskCwd: '<WORKSPACE_ROOT>/管理',
})

try {
  let r = await call('/api/sentinel/own-task', {
    op: 'create', title: '派发·交易日', prompt: '跑一下', at, mode: 'trade',
  })
  ok('交易日任务建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))

  r = await call('/api/sentinel/own-task', {
    op: 'create', title: '派发·每天', prompt: '跑一下', at, mode: 'daily',
  })
  ok('每天任务建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))

  console.log('  … 等派发器自己跑一轮（触发点 ' + at + '，最多等 120 秒）')
  const deadline = Date.now() + 120000
  let items = []
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 2000))
    try {
      items = (JSON.parse(readFileSync(tasksFile, 'utf8')).items) || []
    } catch { items = [] }
    const t = items.find((x) => x.id === '派发·每天')
    if (t && t.lastSessionId) break
  }

  const trade = items.find((x) => x.id === '派发·交易日') || {}
  const daily = items.find((x) => x.id === '派发·每天') || {}

  ok('每天型任务到点真跑了（有会话 id）', !!daily.lastSessionId, JSON.stringify(daily))
  ok('每天型任务记了运行时间', !!daily.lastRunAt, JSON.stringify(daily))
  ok('每天型任务没报错', !daily.lastError, daily.lastError)
  ok('真的开了一个新会话', created.length >= 1 && String(created[0].sessionId).startsWith('sentinel-task-'),
    created.length ? created[0].sessionId : '一个都没开')
  ok('提示词真的投进去了', followups.length >= 1
    && String((followups[0].content || [])[0]?.text || '').includes('跑一下'))

  // ⚠️⚠️ 消息必须带 role（2026-10-20 22:55 抓到的真凶）：
  //   原来传的是裸对象 { content, source } —— **没有 role**。
  //   DSH 官方建消息函数会补 role:'user' 和唯一 id；我们绕过它直接传裸对象，
  //   模型收到一条「没有角色」的消息 → 当成上下文而不是用户指令 →
  //   回一句「没带具体指令」→ **啥也不干，但系统记成"跑通"**（假绿）。
  ok('投进去的消息带 role: user（缺了模型就不当指令）',
    followups.length >= 1 && followups[0].role === 'user',
    JSON.stringify(followups[0] && { role: followups[0].role, id: followups[0].id }))
  ok('投进去的消息有唯一 id', followups.length >= 1 && !!followups[0].id,
    JSON.stringify(followups[0] && followups[0].id))
  ok('source 标成用户来源', followups.length >= 1 && followups[0].source?.kind === 'user',
    JSON.stringify(followups[0] && followups[0].source))

  ok('交易日型任务今天不是交易日 → 没跑', !trade.lastSessionId, JSON.stringify(trade))
  ok('交易日型任务记了跳过原因', String(trade.lastSkip || '').includes('交易日'),
    'lastSkip=' + trade.lastSkip)
  ok('交易日型任务没报成错（正常跳过不算故障）', !trade.lastError, trade.lastError)

  // 跑过要留下流水（boss 2026-10-20：历史完成里显示的就是这份）
  ok('每天型任务记进流水了', Array.isArray(daily.runs) && daily.runs.length === 1,
    JSON.stringify(daily.runs))
  ok('流水里记的是「跑通」', daily.runs && daily.runs[0].ok === true, JSON.stringify(daily.runs))
  ok('流水里带那次会话 id', daily.runs && daily.runs[0].sessionId === daily.lastSessionId,
    JSON.stringify(daily.runs))
  ok('被跳过的不是一次运行（不记流水）', !(trade.runs && trade.runs.length),
    JSON.stringify(trade.runs))

  // 建任务时今天的点已经过了 → 下一个轮次要补跑
  // （boss 2026-10-20 踩到：「缠论买点·主池」定 16:00，任务 16:02 才建，当天没跑）
  {
    // ⚠️ 必须取「**今天**已经过去的那个时刻」。
    //    原来用 now-30min，跨午夜时那落在**昨天**的点上 →
    //    「今天的 23:35」其实还没到 → 不该补跑 → 测试假设错了。
    const now = new Date()
    const p2 = (n) => String(n).padStart(2, '0')
    const todayPast = now.getHours() * 60 + now.getMinutes() > 30
      ? [now.getHours(), now.getMinutes() - 5]          // 同一天，早 5 分钟
      : [0, 0]                                          // 凌晨：今天的 00:00 已过
    const atPast = p2(todayPast[0]) + ':' + p2(todayPast[1])
    const r2 = await call('/api/sentinel/own-task', {
      op: 'create', title: '派发·补跑', prompt: '跑一下', at: atPast, mode: 'daily',
    })
    ok('点已过的任务建得出来', r2.body && r2.body.ok === true, JSON.stringify(r2.body))
    ok('建的时候标了「要补跑」', r2.body && r2.body.item && r2.body.item.needsCatchUp === true,
      JSON.stringify(r2.body && r2.body.item))

    console.log('  … 等补跑那一轮（最多等 120 秒）')
    const deadline2 = Date.now() + 120000
    let items2 = []
    while (Date.now() < deadline2) {
      await new Promise((res) => setTimeout(res, 2000))
      try {
        items2 = (JSON.parse(readFileSync(tasksFile, 'utf8')).items) || []
      } catch { items2 = [] }
      const t = items2.find((x) => x.id === '派发·补跑')
      if (t && t.lastSessionId) break
    }
    const cu = items2.find((x) => x.id === '派发·补跑') || {}
    ok('点已过的任务补跑了（真开了会话）', !!cu.lastSessionId, JSON.stringify(cu))
    ok('补跑完清掉补跑标记', cu.needsCatchUp === false, JSON.stringify(cu))
  }

  // 历史接口：只吐哨兵任务的记录
  const route = routes.get('/api/sentinel/own-history')
  const res = makeRes()
  await route.handler({ url: '/api/sentinel/own-history?days=7' }, res)
  const rows = (res.body && res.body.rows) || []
  ok('历史接口有记录', rows.length >= 1, JSON.stringify(res.body))
  ok('历史接口里只有哨兵任务（没有 Windows 脚本任务）',
    rows.every((x) => String(x.task || '').indexOf('派发·') === 0),
    JSON.stringify(rows.map((x) => x.task)))
  ok('历史接口里那条记的是跑通', rows.some((x) => x.task === '派发·每天' && x.ok === true),
    JSON.stringify(rows))
} finally {
  for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
  rmSync(dir, { recursive: true, force: true })
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
