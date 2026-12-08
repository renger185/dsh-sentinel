/**
 * 哨兵系统 · 「历史完成」排序自测（2026-10-21）
 *
 * 干什么：把 Host 半边（plugin/index.js）整个拉起来，用假 ctx 调真接口，
 *        验boss 2026-10-21 01:10 定的排序四条：
 *          ① 先按时间顺序排（新的在上面）
 *          ② 跑通的（完成的）优先向上
 *          ③ 有异常的排最上面
 *          ④ 点开看过的沉下去
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ 不重启 DSH、不动生产清单。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵历史排序自测_20261021.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

/**
 * ⚠️ 2026-10-29 修（这条自测原来一直是红的，根因不是产品坏，是**测试数据过期**）：
 *
 *   ① 这份自测写于 2026-10-21，**早于 10-23 的「会话跑完判定」**。
 *      ⇒ 现在的判据是：跑通的那次，要去会话文件里查「有没有真干完」；
 *        沙箱里的假会话 id 磁盘上根本不存在 ⇒ 一律判「没干成」
 *        ⇒ 排序全被推进「异常层」⇒ 「异常→未看→已看」那条断言必然红。
 *   ② 沙箱里也**没拷** `会话跑完判定_20261023.py` ⇒ 就算造出会话，判据工具也跑不起来。
 *
 *   ⇒ 修法（不改产品，只把测试数据修成「跟现行判据对得上」）：
 *     · 沙箱里补上判据脚本；
 *     · 造**真会话文件**（zstd 压缩的 jsonl），让判据判「干成了」；
 *     · 会话目录**放在临时 HOME 里**（把 USERPROFILE 指过去）——
 *       ⚠️ 绝不能写进真 `~/.dsh/sessions`（10-24 事故：测试假配置写进生产路径，
 *         一次就把 345 条会话的归属写没了）。
 *     · 日期改成**相对当下**（原来写死 2026-10-20，过几天掉出「近 30 天」窗口又红）。
 */
const FAKE_HOME = mkdtempSync(join(tmpdir(), 'sentinel_home_'))
// ⚠️ 必须在 import 插件**之前**改：插件在模块加载时就按 USERPROFILE 算好了
//   会话投影目录的路径（const SESS_CACHE_DIR = join(USERPROFILE, ...)）。
process.env.USERPROFILE = FAKE_HOME

/** 造一个「真干完了」的假会话文件（判据脚本会判 verdictCode=done）。 */
function makeFinishedSession(sid) {
  const wsDir = join(FAKE_HOME, '.dsh', 'sessions', '测试工作区')
  const dir = join(wsDir, sid)
  mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', seq: 1, data: {} },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'assistant/message', seq: 10, data: {
      turn: 1, step: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: '干完了' }] } } },
    { type: 'turn/end', seq: 90, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const raw = Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(raw))
  return dir
}

/** 'yyyy-MM-dd HH:mm:ss'（相对当下，daysAgo 天前） */
function atDaysAgo(daysAgo, hm) {
  const d = new Date(Date.now() - daysAgo * 86400000)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + hm
}

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

// ── 临时目录 ────────────────────────────────────────────────
function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_hist_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  // ⚠️ 2026-10-29 补：判据脚本必须一起拷进沙箱，否则「会话跑完判定」跑不起来
  //   ⇒ 所有跑通的记录都被判「没干成」⇒ 排序全挤进异常层。
  const judge = join(SRC, '会话跑完判定_20261023.py')
  if (existsSync(judge)) copyFileSync(judge, join(dir, '会话跑完判定_20261023.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  const calFile = join(dir, 'a_share_calendar.json')
  writeFileSync(calFile, JSON.stringify({
    source: '测试源', range: ['2026-01-01', '2026-12-31'],
    trade_dates: ['2026-10-19', '2026-10-20', '2026-10-21'],
  }), 'utf8')
  return { dir, calFile }
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: {
      register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
    },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get() { return null },
    agents: {},
    sessionProjections: {},
    agentDefaultModel: { currentSelection: () => null },
    schedule: null,
  }
  return { ctx, routes, cleanups }
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}

function makeReq(payload, url) {
  const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
  return {
    url: url || '/api/sentinel/own-task',
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
}

async function call(routes, path, payload, method) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get' ? { url: path } : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

/**
 * 造 4 条任务，覆盖排序要分辨的四种情况：
 *   甲·异常  —— 这次跑失败，且任务现在还挂着错
 *   乙·完成未看 —— 跑通了，但boss还没点开看
 *   丙·完成已看 —— 跑通了，而且看过了
 *   丁·任务现在挂着错（这次本身跑通了）
 *
 * ⚠️ 2026-10-29 改：日期改成**相对当下**（原来写死 2026-10-20，
 *   过几天就掉出「近 30 天」窗口 ⇒ 又变成假失败）。
 *   甲那次跑失败，本来就不需要会话文件；乙丙丁跑通 ⇒ 必须有真会话文件
 *   （否则被判「没干成」⇒ 全挤进异常层，排序断言必红）。
 */
function seedTasks(dir) {
  const AT_JIA = atDaysAgo(3, '20:00:00')
  const AT_YI = atDaysAgo(3, '17:00:00')
  const AT_BING = atDaysAgo(3, '18:00:00')
  const AT_DING = atDaysAgo(3, '21:00:00')
  makeFinishedSession('sid-jia')
  makeFinishedSession('sid-yi')
  makeFinishedSession('sid-bing')
  makeFinishedSession('sid-ding')
  const items = [
    {
      id: '甲·异常', title: '甲·异常', at: '03:00', prompt: '跑一下',
      runs: [{ at: AT_JIA, ok: false, sessionId: 'sid-jia', error: '炸了' }],
      lastError: '炸了', lastRunDate: AT_JIA.slice(0, 10), lastRunAt: AT_JIA,
    },
    {
      // ⚠️ 乙定在 17:00（比丙的 18:00 早）：
      //   看完之后乙跟丙同属「已看」层，同层按时间倒序 → 丙在前、乙在后，
      //   这样「看完就沉下去」才**看得见**（如果乙比丙新，沉没沉都看不出来）。
      id: '乙·完成未看', title: '乙·完成未看', at: '03:05', prompt: '跑一下',
      runs: [{ at: AT_YI, ok: true, sessionId: 'sid-yi', error: '' }],
      lastError: '', lastRunDate: AT_YI.slice(0, 10), lastRunAt: AT_YI,
    },
    {
      id: '丙·完成已看', title: '丙·完成已看', at: '03:10', prompt: '跑一下',
      runs: [{ at: AT_BING, ok: true, sessionId: 'sid-bing', error: '' }],
      lastError: '', lastRunDate: AT_BING.slice(0, 10), lastRunAt: AT_BING,
    },
    {
      id: '丁·任务还挂着错', title: '丁·任务还挂着错', at: '03:15', prompt: '跑一下',
      runs: [{ at: AT_DING, ok: true, sessionId: 'sid-ding', error: '' }],
      lastError: '上一次留的错', lastRunDate: AT_DING.slice(0, 10), lastRunAt: AT_DING,
    },
  ]
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items }, null, 2), 'utf8')
  // 「已看」清单：丙看过，乙没看
  writeFileSync(join(dir, '哨兵已读.json'),
    JSON.stringify({ read_at: '', tasks: {}, runs: ['sid-bing'] }, null, 2), 'utf8')
  return items
}

console.log('· 「历史完成」排序：boss 2026-10-21 定的四条')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  seedTasks(box.dir)
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-history?days=30', null, 'get')
    ok('接口通了', r.body && r.body.ok === true, JSON.stringify(r.body))
    const rows = (r.body && r.body.rows) || []

    ok('四条记录都在', rows.length === 4, '实际 ' + rows.length + ' 条')

    const order = rows.map((x) => x.task)
    // ⚠️ 判据说明：boss的规则是「先按时间顺序」，所以**同一层内**按时间倒序（新的在上）。
    //   甲(20:00 失败) 和 丁(21:00 任务还挂着错) 同属「异常」层 → 丁更新 → 丁在前。
    ok('排序 = 异常层(时间倒序) → 完成未看 → 完成已看',
      order[0] === '丁·任务还挂着错' && order[1] === '甲·异常'
      && order[2] === '乙·完成未看' && order[3] === '丙·完成已看',
      '实际顺序：' + order.join(' → '))

    // ① 时间顺序：同一层内新的在上面
    const bing = rows.find((x) => x.task === '丙·完成已看')
    ok('「看过的」那层里时间是新的在上（丙 18:00 沉在最后）',
      !!bing && bing.at === atDaysAgo(3, '18:00:00'), JSON.stringify(bing))

    // ② 标记带对了
    const yi = rows.find((x) => x.task === '乙·完成未看')
    const bing2 = rows.find((x) => x.task === '丙·完成已看')
    ok('「已看」标记：丙=true、乙=false',
      !!bing2 && bing2.seen === true && !!yi && yi.seen === false,
      JSON.stringify({ bing: bing2 && bing2.seen, yi: yi && yi.seen }))

    // ③ 异常：这次失败 OR 任务现在还挂着错，都算异常
    const jia = rows.find((x) => x.task === '甲·异常')
    const ding = rows.find((x) => x.task === '丁·任务还挂着错')
    ok('异常能认出来（这次失败 / 任务现在还挂着错）',
      !!jia && jia.taskError !== '' && !!ding && ding.taskError !== '',
      JSON.stringify({ jia: jia && jia.taskError, ding: ding && ding.taskError }))

    // ④ 点过「看这次」→ 记账 → 这条沉下去
    await call(routes, '/api/sentinel/own-run-seen', { sessionId: 'sid-yi' })
    const r2 = await call(routes, '/api/sentinel/own-history?days=30', null, 'get')
    const rows2 = (r2.body && r2.body.rows) || []
    const order2 = rows2.map((x) => x.task)
    const yi2 = rows2.find((x) => x.task === '乙·完成未看')
    ok('点「看这次」后这条标记成已看', !!yi2 && yi2.seen === true, JSON.stringify(yi2))
    // 乙(17:00) 看完后进「已看」层；丙(18:00) 较新 → 丙在前、乙在后
    ok('点「看这次」后它沉到「已看」那层（丙 18:00 在前、乙 17:00 在后）',
      order2.indexOf('丙·完成已看') < order2.indexOf('乙·完成未看'),
      '实际顺序：' + order2.join(' → '))

    // 异常永远在最上，不因为别的跑通就下沉
    ok('异常仍然在最上面', order2[0] === '甲·异常' || order2[0] === '丁·任务还挂着错',
      '实际顺序：' + order2.join(' → '))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· 同一层内按时间倒序（新的在上）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  // 同一条任务跑过三次，都是跑通未看 → 应按时间倒序
  // ⚠️ 2026-10-29：日期改相对当下；三次都要有真会话文件（否则判「没干成」进异常层）
  const AT1 = atDaysAgo(3, '10:00:00')
  const AT2 = atDaysAgo(3, '12:00:00')
  const AT3 = atDaysAgo(3, '11:00:00')
  makeFinishedSession('s1'); makeFinishedSession('s2'); makeFinishedSession('s3')
  const items = [{
    id: '多次', title: '多次', at: '03:00', prompt: '跑一下',
    runs: [
      { at: AT1, ok: true, sessionId: 's1', error: '' },
      { at: AT2, ok: true, sessionId: 's2', error: '' },
      { at: AT3, ok: true, sessionId: 's3', error: '' },
    ],
    lastError: '', lastRunDate: AT2.slice(0, 10), lastRunAt: AT2,
  }]
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({ items }, null, 2), 'utf8')
  writeFileSync(join(box.dir, '哨兵已读.json'), JSON.stringify({ runs: [] }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-history?days=30', null, 'get')
    const rows = (r.body && r.body.rows) || []
    const ats = rows.map((x) => x.at)
    ok('三次运行按 12:00 → 11:00 → 10:00 排',
      ats.length === 3 && ats[0] === AT2
      && ats[1] === AT3 && ats[2] === AT1,
      '实际：' + ats.join(' → '))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· 超过时间范围的记录不出现（不能把 30 天前的翻出来）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  const old = new Date(Date.now() - 40 * 86400000)
  const p = (n) => String(n).padStart(2, '0')
  const oldAt = old.getFullYear() + '-' + p(old.getMonth() + 1) + '-' + p(old.getDate())
    + ' 10:00:00'
  const items = [{
    id: '很久以前', title: '很久以前', at: '03:00', prompt: '跑一下',
    runs: [{ at: oldAt, ok: true, sessionId: 'old1', error: '' }],
    lastError: '', lastRunDate: '', lastRunAt: '',
  }]
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({ items }, null, 2), 'utf8')
  writeFileSync(join(box.dir, '哨兵已读.json'), JSON.stringify({ runs: [] }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-history?days=7', null, 'get')
    const rows = (r.body && r.body.rows) || []
    ok('7 天窗口外的记录不出现', rows.length === 0, '实际 ' + rows.length + ' 条')
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ⚠️ 状态栏的 unread：必须**逐条数**，不能看全局时间戳')
{
  // 2026-10-21 11:4x 修的真 bug：
  //   原来 unread = isReadToday() ? 0 : doneToday —— 只认一个**全局时间戳** read_at。
  //   今天**任何时候**写过一次 read_at（打开面板、点一次「补挂旧会话」…），
  //   **一整天都算「boss看过了」** → unread 永远 0 → 状态栏永远绿灯、没有 +N。
  //   实测：11:15 调了一次补挂接口 → read_at 被写 → 整天 unread=0（实际有 5 条真未读）。
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  const p = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const today = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  // ⚠️ 2026-10-29 补：unread 的判据是「跑通 **且** 真干成了 **且** 没看」。
  //   没有真会话文件 ⇒ 判「没干成」⇒ 不算未读 ⇒ 计数变 0（这条断言原来一直红）。
  makeFinishedSession('sid-A'); makeFinishedSession('sid-B'); makeFinishedSession('sid-C')
  const items = [
    {
      id: 'A', title: 'A', at: '03:00', prompt: 'x', lastError: '', lastRunDate: today, lastRunAt: today + ' 03:00:00',
      runs: [
        { at: today + ' 03:00:00', ok: true, sessionId: 'sid-A', error: '' },   // 未看 → 算未读
        { at: today + ' 04:00:00', ok: true, sessionId: 'sid-B', error: '' },   // 已看 → 不算
      ],
    },
    {
      id: 'B', title: 'B', at: '05:00', prompt: 'x', lastError: '', lastRunDate: today, lastRunAt: today + ' 05:00:00',
      runs: [
        { at: today + ' 05:00:00', ok: false, sessionId: '', error: '炸了' },      // 失败 → 不算「完成了没看」
        { at: today + ' 06:00:00', ok: true, sessionId: 'sid-C', error: '' },     // 未看 → 算未读
      ],
    },
  ]
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({ items }, null, 2), 'utf8')
  // ⚠️ 关键：**read_at 是今天的**（模拟「11:15 写过一次」那个场景）
  writeFileSync(join(box.dir, '哨兵已读.json'),
    JSON.stringify({ read_at: today + ' 11:15:30', tasks: {}, runs: ['sid-B'] }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('状态接口调得通', r.body && r.body.ok !== false, JSON.stringify(r.body).slice(0, 160))
    // 期望：sid-A 未看 → 1；sid-B 已看 → 不算；失败那条 → 不算；sid-C 未看 → 1 ⇒ 合计 2
    ok('unread 逐条数（今天 2 条跑通且没看过的）= 2',
      r.body && r.body.unread === 2,
      'unread=' + (r.body && r.body.unread) + '  read_at 是今天的（老逻辑会算 0）')
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ⚠️ 已归档的会话：显示 + 标记，且不算「未读」（boss 11:5x + 17:1x）')
{
  // boss 11:5x：「在'历史完成'里面，已经删除掉的会话，你也要考虑同步把它剔除。」
  // boss 17:1x 纠正了做过头的那版：
  //   「这一条我打不开，是因为我们把会话归档了所以打不开吗？」
  //   「我们在会话中已经阅读过了，为什么还是统计为未读？」
  // → 最终口径：
  //   ① 归档的记录**照样显示**（不删 —— boss还原归档后还得能看见）
  //   ② 但**标成「已归档」**，并给「还原并打开」入口（归档会话在 DSH 里打不开）
  //   ③ **不算「未读」**（归档 ≠ 已读；36 个归档里只有 13 个真点过「看这次」）
  //   ④ 状态栏的 +N **同步剔掉归档的** → 两处数字永远对得上
  //
  // ⚠️ 这里**测不了真归档**（归档表在 ~/.dsh/storages/workspace.json，是全局的，
  //    沙箱改不到也不能改）→ 只能验**反面**：
  //    「没被归档的记录**绝不能**被剔掉」。
  //    这条是第一版判据（「磁盘上没有 = 真没了」）踩的坑：
  //    沙箱里的会话当然不在真磁盘上 → 记录被全剔光（11 条里红 9 条）。
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  const p = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const today = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  const items = [{
    id: '正常', title: '正常', at: '03:00', prompt: 'x', lastError: '', lastRunDate: today, lastRunAt: today + ' 03:00:00',
    runs: [
      { at: today + ' 03:00:00', ok: true, sessionId: 'sid-keep-1', error: '' },
      { at: today + ' 04:00:00', ok: true, sessionId: 'sid-keep-2', error: '' },
    ],
  }]
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({ items }, null, 2), 'utf8')
  writeFileSync(join(box.dir, '哨兵已读.json'), JSON.stringify({ runs: [] }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-history?days=7', null, 'get')
    const rows = (r.body && r.body.rows) || []
    ok('没被归档的记录**一条都不能少**（第一版判据在这里全剔光了）',
      rows.length === 2, '实际 ' + rows.length + ' 条')
    ok('两条记录的会话 id 都还在',
      rows.length === 2 && rows.some((x) => x.sessionId === 'sid-keep-1')
        && rows.some((x) => x.sessionId === 'sid-keep-2'),
      JSON.stringify(rows.map((x) => x.sessionId)))
    // ⚠️ 每行都要带 archived 标记（前端靠它决定显示「还原并打开」）
    ok('每行都带 archived 标记（没归档的为 false）',
      rows.length === 2 && rows.every((x) => x.archived === false),
      JSON.stringify(rows.map((x) => x.archived)))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ⚠️ 归档 ≠ 已读：两处口径必须一致（boss 17:1x）')
{
  // boss原话：「状态栏哨兵显示有两条未读，但是历史完成里面只有 1 条，这是明显的 bug 吗？」
  //           「我们在会话中已经阅读过了，为什么还是统计为未读？」
  //
  // 根因：unread（状态栏 +N）没剔归档的，历史页却把归档的剔了 → 数字对不上。
  // 修法：两边**用同一条规则**（归档的都不算未读）。
  //
  // 这里用**源码判据**验（归档表在全局 workspace.json，沙箱改不到）：
  //   ① unreadRunsToday 里必须有「归档的不算」的排除
  //   ② sortHistoryRows 里归档的必须归到「已看」层
  //   ③ 历史接口不能再 `continue` 剔掉归档的（要返回 + 标 archived）
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const body = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')

  // ① unread 里排除归档
  const unreadFn = body.match(/function unreadRunsToday\(\)\s*\{[\s\S]*?\n  \}/)
  ok('unreadRunsToday 里排除了归档的会话',
    !!unreadFn && /gone\.has\(sid\)\)\s*continue/.test(unreadFn[0]),
    unreadFn ? '没找到 gone.has(sid) continue' : '没找到 unreadRunsToday 函数')

  // ② 排序里归档归到已看层
  //    ⚠️ 用**窗口**匹配而不是固定正则（第一版正则太死，代码格式一变就误报红）
  const sortIdx = body.indexOf('function sortHistoryRows(rows)')
  const sortWin = sortIdx >= 0 ? body.slice(sortIdx, sortIdx + 1200) : ''
  ok('sortHistoryRows 里归档的归到「已看」层（不算未读）',
    /if \(r\.archived\) return 2/.test(sortWin),
    sortWin ? '窗口里没找到 if (r.archived) return 2' : '没找到 sortHistoryRows')

  // ③ 历史接口不再 continue 剔掉归档的
  const histIdx = body.indexOf("path: '/api/sentinel/own-history'")
  const histWin = histIdx >= 0 ? body.slice(histIdx, histIdx + 4000) : ''
  ok('历史接口不再 continue 剔掉归档的（改成标 archived 返回）',
    !/gone\.has\(sid\)\)\s*continue/.test(histWin) && /archived:/.test(histWin),
    histWin ? '窗口里没看到 archived 标记' : '没找到历史接口')

  // ④ 有「还原并打开」的后端接口
  ok('有 /own-unarchive 接口（还原归档会话 → 才能打开）',
    /path: '\/api\/sentinel\/own-unarchive'/.test(body))
  // ⑤ 走服务层还原，不手改登记表
  ok('还原走服务层 unarchiveSession（不手改登记表）',
    /reg\.unarchiveSession/.test(body))
}

console.log('· ⚠️ 归档判据必须跟 DSH 对齐：只看归档清单（boss 18:4x 两个 bug 的同一根因）')
{
  // boss 18:4x 报的：
  //   ①「正常来讲，打开了应该跳到会话窗口里面，怎么变成了任务编辑里面」
  //   ②「我从左边状态栏已经点会话看过了，但是为什么历史里面显示还是未读」
  //
  // 同一个根因：我的归档判据多加了「且不在工作区」这半句，
  //   而 DSH 的真实判据是 `!archivedSessionIds.includes(id) && ...` → **只看清单**。
  //   实测 61 条会话「在归档清单里 + 也还挂在工作区下」→ 被我判成"没归档"。
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const body = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')

  // ① archivedSessionIds 不能再有「不在工作区」的过滤
  const fnIdx = body.indexOf('function archivedSessionIds()')
  const fnWin = fnIdx >= 0 ? body.slice(fnIdx, fnIdx + 900) : ''
  ok('archivedSessionIds 只看归档清单（不再要求「不在工作区」）',
    fnWin.length > 0 && !/inWs\.has\(id\)/.test(fnWin) && /archivedSessionIds/.test(fnWin),
    fnWin ? '窗口里还有 inWs 过滤' : '没找到 archivedSessionIds')

  // ② 历史页的 seen 要认「跑完之后会话文件被写过」
  const seenIdx = body.indexOf('seen: !!sid &&')
  const seenWin = seenIdx >= 0 ? body.slice(seenIdx, seenIdx + 400) : ''
  ok('历史页 seen 认「会话跑完后又被打开过」（sessionTouchedAfter）',
    /sessionTouchedAfter/.test(seenWin),
    seenWin ? '窗口里没看到 sessionTouchedAfter' : '没找到 seen: 那行')

  // ③ 状态栏 unread 用同一个判据（两处必须一致）
  const unreadIdx = body.indexOf('function unreadRunsToday()')
  const unreadWin = unreadIdx >= 0 ? body.slice(unreadIdx, unreadIdx + 1600) : ''
  ok('状态栏 unread 用同一个判据（sessionTouchedAfter）',
    /sessionTouchedAfter/.test(unreadWin),
    unreadWin ? '窗口里没看到 sessionTouchedAfter' : '没找到 unreadRunsToday')

  // ④ 有 sessionTouchedAfter 这个函数，且判据是「跑完之后又聊过」（lastPromptAt）
  //
  //    ⚠️ 判据演进（三版，前两版都有病根 —— 这里钉住最终版，防以后又绕回去）：
  //      ❌ 第一版：会话文件 mtime 晚于跑完 → **我自己改 header 也会让 mtime 变新**（误判）
  //      ❌ 第二版：跑完之后有没有新的 turn/start → **只打开不聊天时 DSH 什么都不写**（9 条误判）
  //      ✅ 现在：投影缓存 `sessionListMetadata.lastPromptAt`（DSH 自己维护的最后发消息时刻）
  const tIdx = body.indexOf('function sessionTouchedAfter(')
  const tWin = tIdx >= 0 ? body.slice(tIdx, tIdx + 2600) : ''
  ok('sessionTouchedAfter 用 lastPromptAt（DSH 自己维护的最后发消息时刻）',
    /lastPromptAt/.test(tWin),
    tWin ? '没看到 lastPromptAt' : '没找到 sessionTouchedAfter')
  ok('sessionTouchedAfter 不再用文件 mtime 判（那会被我改 header 误判）',
    !/statSync\(f\)\.mtimeMs/.test(tWin),
    tWin ? '窗口里还有 statSync(f).mtimeMs' : '没找到 sessionTouchedAfter')
  ok('sessionTouchedAfter 留了 2 分钟余量（防跑完那一刻自己的写入）',
    /2 \* 60 \* 1000/.test(tWin),
    tWin ? '没看到 2*60*1000' : '没找到 sessionTouchedAfter')

  // ⑤ 前端：没有会话的记录**不许跳任务编辑页**
  const cliSrc = readFileSync(join(SRC, 'plugin', 'client.js'), 'utf8')
  const cliBody = cliSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')
  const nameIdx = cliBody.indexOf('if (s.sessionId) {')
  const nameWin = nameIdx >= 0 ? cliBody.slice(nameIdx, nameIdx + 700) : ''
  ok('点任务名：没会话时**不跳任务编辑页**（boss 18:4x 明确说这是错的）',
    nameWin.length > 0 && !/if \(onOpenTask\) onOpenTask\(s\.task\)/.test(nameWin),
    nameWin ? '还残留 onOpenTask(s.task) 兜底' : '没找到 if (s.sessionId) {')
}

console.log('· ⛔ 改会话文件的 header 会把会话改坏（2026-10-21 19:1x 的事故，20:00 回滚）')
{
  // 事故经过：
  //   我手改 7 条会话 session.v4.jsonl.zstd 的**第 1 帧（header）的 cwd**，
  //   想改成一级目录。改完帧数、可解性都对，**但 DSH 判「会话文件损坏」** ——
  //   因为它要求「header 的 cwd」跟「文件实际所在目录名」对应，只改一边就对不上。
  //   而且**一条坏文件让整个会话列表都读不出来**（不是一条，是全部）。
  //
  // boss 20:0x 定：那 7 条不折腾了（方案 B）。
  //
  // 这条判据钉住两件事：
  //   ① `/own-set-cwd` 必须**明确停用**（留着会被误用）
  //   ② 插件代码里**不许有**手改会话文件的地方
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const body = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')

  // ① /own-set-cwd 必须返回停用（disabled: true）
  const idx = body.indexOf("path: '/api/sentinel/own-set-cwd'")
  const win = idx >= 0 ? body.slice(idx, idx + 1200) : ''
  ok('/own-set-cwd 已明确停用（返回 disabled: true，不让人误用）',
    win.length > 0 && /disabled: true/.test(win),
    win ? '窗口里没看到 disabled: true' : '没找到 /own-set-cwd')
  ok('/own-set-cwd 停用后**不再调用** agents.create（那条路本来就走不通）',
    win.length > 0 && !/agents\.create/.test(win),
    win ? '窗口里还有 agents.create' : '没找到 /own-set-cwd')

  // ② 插件里不许写会话文件（唯一该写的是 DSH 自己）
  //    ⚠️ 只读不算 —— 读 header 拿 cwd 是安全的（readSessionHeaderCwd 就是只读）
  ok('插件代码里**没有**写会话文件的地方（writeFileSync 不该出现在会话目录）',
    !/writeFileSync\([^)]*session\.v4\.jsonl\.zstd/.test(body),
    '发现写 session.v4.jsonl.zstd 的代码')
}

console.log('· ⚠️ 补跑判据只能用 lastRunDate，不能用 lastSlot（2026-10-21 19:4x 抓到）')
{
  // 症状（boss删完会话后我复查状态栏时抓到）：
  //   `晨报·判读`（07:58）和 `哨兵系统·每日巡检`（09:05）**今天一次都没跑**，
  //   但它们的 `lastSlot` 都已经被写成「今天+那个点」、`lastRunDate` 却是空的。
  //
  // 根因：补跑分支里原来有一行
  //     `if (lastSlot === 今天+这个点) return null`   // 「这个点处理过了就别再补」
  //   —— 它把「**派发时记了一笔**」当成「**真跑过了**」→ 永远不再补。
  //
  // 修法：判断补不补**只看 lastRunDate（真跑过没有）**，不看 lastSlot（派发记账）。
  //   不会重复补：真跑成后 lastRunDate 会写成今天，上面那句就挡住了。
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const body = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/.*$/gm, '')

  // 找到补跑那段（`if (kind !== 'daily') return null` 之后，到 `return at` 为止）
  // ⚠️ 窗口要精确到「补跑分支」本身 —— 后面正常的 daily 分支里合法地用着 lastSlot，
  //    窗口开太大就会误报（第一版就是这样红了一条）。
  const i = body.indexOf("if (kind !== 'daily') return null")
  const j = i >= 0 ? body.indexOf('return at', i) : -1
  const win = (i >= 0 && j > i) ? body.slice(i, j + 10) : ''
  ok('补跑分支**不再**用 lastSlot 挡（它会把「派发记账」当成「跑过了」）',
    win.length > 0 && !/lastSlot/.test(win),
    win ? '补跑分支里还有 lastSlot' : '没找到补跑分支')
  ok('补跑分支用 lastRunDate 判「今天跑过没」',
    win.length > 0 && /lastRunDate/.test(win),
    win ? '窗口里没看到 lastRunDate' : '没找到补跑分支')
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
// ⚠️ 2026-10-29 补：把临时 HOME 收掉（不然每次跑都在 %TEMP% 里留一个目录）。
//   ⚠️ 只删自己造的那个（FAKE_HOME），绝不碰真 `~/.dsh`。
try { rmSync(FAKE_HOME, { recursive: true, force: true }) } catch { /* 收不掉也无所谓 */ }
process.exit(fail ? 1 : 0)
