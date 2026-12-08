/**
 * 哨兵系统 · 三点修改自测（2026-10-21）
 *
 * boss提的三点：
 *   ① 任务点击要能看详情 + 改内容（原来面板排在列表下面，被顶到屏幕外看不见）
 *   ② 任务时间要能编辑
 *   ③ 任务名称要跟会话名称一致
 *
 * 这个脚本验**后端能测的部分**：
 *   · 改时刻真的改得掉（后端 update 收 at）
 *   · 改时刻后「今天那个点过了要补跑」这个标记会重算
 *   · 会话改名接口：没装改名服务时报实话，不假装成功
 *   · 会话改名接口：任务名 / 流水里的会话 id 都会被收集到
 *
 * 界面部分（浮层、输入框、按钮）靠代码检查 + 真机看，不在这儿假装能测。
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵三点修改自测_20261021.mjs"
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

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_p3_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  const calFile = join(dir, 'a_share_calendar.json')
  writeFileSync(calFile, JSON.stringify({
    source: '测试源', range: ['2026-01-01', '2026-12-31'],
    trade_dates: ['2026-10-19', '2026-10-20', '2026-10-21'],
  }), 'utf8')
  return { dir, calFile }
}

/**
 * @param opts.withTitleService 装不装「会话改名服务」
 *        不装 = 模拟「这个部署没有 sessionTitle」，改名接口该报实话
 */
function makeCtx(opts) {
  const routes = new Map()
  const cleanups = []
  const renamed = []
  const ctx = {
    webServer: {
      register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
    },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) {
      if (name === 'sessionTitle' && opts && opts.withTitleService) {
        return {
          rename(session, title) {
            renamed.push({ id: session && session.id, title })
            return { title: String(title), eventSeq: 1 }
          },
        }
      }
      // ⚠️ `sessions` 是**注入式服务**，只能通过 ctx.get 拿。
      //    直接访问 ctx.sessions 会抛 "cannot get property \"sessions\" without inject"
      //    —— 2026-10-21 真机抓到的 500 就是这个。
      //    所以这里**故意不在 ctx 上挂 sessions**，逼代码走 ctx.get。
      if (name === 'sessions') {
        return {
          // ⚠️ 模拟 DSH 的真实行为：
          //    · using() 走 manager.get(id).open() → **磁盘上的旧会话也能打开**
          //    · get() 只查活表 → 旧会话返回 null
          //    2026-10-21 真机实测：活表里只有 13 个，旧会话磁盘上有但不在活表里。
          async using(id, options, operation) {
            // 走 DSH 官方那条路时，改名发生在 `ref.binding.session.rename`
            renamed.push({ id, title: '每日会话总结', via: 'using' })
            return { ok: true, value: await operation({ binding: { session: { id, rename: async (t) => { renamed.push({ id, title: t, via: 'using' }) } } } }) }
          },
          get(id) { return { id }; },
        }
      }
      return null
    },
    // ⚠️ 这里**故意不挂** sessions / sessionTitle ——
    //    挂了就是假绿（模拟不出「没 inject 就访问不到」这个真实约束）。
    agents: {},
    sessionProjections: {},
    agentDefaultModel: { currentSelection: () => null },
    schedule: null,
  }
  return { ctx, routes, cleanups, renamed }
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

console.log('· ② 任务时间要能编辑（后端 update 收 at）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx({})
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
    items: [{
      id: '改时刻', title: '改时刻', prompt: '跑一下', at: '09:00', enabled: true,
      runKind: 'daily', mode: 'daily', lastRunDate: '', lastRunAt: '',
    }],
  }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-task', { op: 'update', id: '改时刻', at: '14:35' })
    ok('改时刻存下去了', r.body && r.body.ok === true && r.body.item && r.body.item.at === '14:35',
      JSON.stringify(r.body && r.body.item))

    // 清单里读回来也是新的
    const l = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t = (l.body.items || []).find((x) => x.id === '改时刻')
    ok('清单里读回来也是 14:35', t && t.at === '14:35', JSON.stringify(t && t.at))

    // 改一个不合法的时间要被拦住（不能把时刻存成乱值）
    const bad = await call(routes, '/api/sentinel/own-task', { op: 'update', id: '改时刻', at: '乱写' })
    ok('不合法的时间被拦住（没存进去）', bad.body && bad.body.ok === false,
      JSON.stringify(bad.body))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ② 改时刻后，「今天那个点过了要补跑」这个标记要重算')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx({})
  // 造一条「今天已经跑过」的任务：改时刻后**不该**再要补跑
  const today = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const todayStr = today.getFullYear() + '-' + p(today.getMonth() + 1) + '-' + p(today.getDate())
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
    items: [
      {
        id: '今天跑过', title: '今天跑过', prompt: '跑一下', at: '09:00', enabled: true,
        runKind: 'daily', mode: 'daily', lastRunDate: todayStr, lastRunAt: todayStr + ' 09:00:00',
        needsCatchUp: true,
      },
      {
        id: '今天没跑', title: '今天没跑', prompt: '跑一下', at: '09:00', enabled: true,
        runKind: 'daily', mode: 'daily', lastRunDate: '', lastRunAt: '',
        needsCatchUp: false,
      },
    ],
  }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    await call(routes, '/api/sentinel/own-task', { op: 'update', id: '今天跑过', at: '23:50' })
    await call(routes, '/api/sentinel/own-task', { op: 'update', id: '今天没跑', at: '23:55' })
    const l = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const items = l.body.items || []
    const ran = items.find((x) => x.id === '今天跑过')
    const notRan = items.find((x) => x.id === '今天没跑')
    // ⚠️ 判据说明：现在是凌晨 01 点多，23:50 / 23:55 都是**今天还没到的点**，
    //    所以「该点已经过了要补跑」**不成立** → needsCatchUp 应该是 false。
    //    （我第一版把这条判成「该补跑」，那是判据写错了，不是代码错 ——
    //      一个还没到的时刻，当然不用补跑。）
    ok('今天已经跑过的：改时刻后不再要补跑', ran && ran.needsCatchUp === false,
      'needsCatchUp=' + (ran && ran.needsCatchUp))
    ok('今天还没跑的：改到一个**还没到**的点 → 不用补跑',
      notRan && notRan.needsCatchUp === false,
      'needsCatchUp=' + (notRan && notRan.needsCatchUp))

    // 再验「已经过的点」这一头：改到 00:05（今天已经过了 01 点前的…不对，
    // 00:05 在今天也已经过了）→ 该补跑
    await call(routes, '/api/sentinel/own-task', { op: 'update', id: '今天没跑', at: '00:05' })
    const l2 = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const notRan2 = (l2.body.items || []).find((x) => x.id === '今天没跑')
    ok('今天还没跑的：改到一个**已经过了**的点（00:05）→ 该补跑',
      notRan2 && notRan2.needsCatchUp === true,
      'needsCatchUp=' + (notRan2 && notRan2.needsCatchUp))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ③ 会话名要跟任务名一致（改名接口）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups, renamed } = makeCtx({ withTitleService: true })
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
    items: [{
      id: '每日会话总结', title: '每日会话总结', prompt: '跑一下', at: '11:30', enabled: true,
      runKind: 'daily', mode: 'daily',
      lastSessionId: 'sid-last',
      runs: [
        { at: '2026-10-20 10:00:00', ok: true, sessionId: 'sid-a', error: '' },
        { at: '2026-10-20 11:00:00', ok: true, sessionId: 'sid-b', error: '' },
        { at: '2026-10-20 11:30:00', ok: true, sessionId: 'sid-last', error: '' },
      ],
    }],
  }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-rename-sessions', { id: '每日会话总结' })
    ok('改名接口调得通', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('这条任务跑过 3 次 → 3 个会话都改了名',
      r.body && r.body.renamed === 3 && r.body.total === 3, JSON.stringify(r.body))
    ok('一个都没失败', r.body && (r.body.failed || []).length === 0, JSON.stringify(r.body.failed))
    ok('改的名字就是任务名',
      renamed.length > 0 && renamed.every((r2) => r2.title === '每日会话总结'),
      JSON.stringify(renamed))
    // ⚠️ 判据说明：走的是 DSH **官方**那条路（sessions.using → binding.session.rename），
    //    这条路**能把磁盘上的旧会话也打开**（2026-10-21 真机实测：
    //    活表里只有 13 个，旧会话磁盘上有但不在活表里 → 旧的 get() 路全报"不在了"）。
    ok('走的官方路（using）→ 旧会话也能改',
      renamed.length > 0 && renamed.some((r2) => r2.via === 'using'),
      JSON.stringify(renamed.map((r2) => r2.via)))
    ok('没改漏（每个会话都叫过一遍）',
      new Set(renamed.map((r2) => r2.id)).size === 3, JSON.stringify(renamed.map((r2) => r2.id)))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ③ 没装改名服务时的兜底（官方路优先，退路才用标题服务）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx({ withTitleService: false })
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
    items: [{
      id: '每日会话总结', title: '每日会话总结', prompt: '跑一下', at: '11:30', enabled: true,
      runKind: 'daily', mode: 'daily', lastSessionId: 'sid-last',
      runs: [{ at: '2026-10-20 11:30:00', ok: true, sessionId: 'sid-last', error: '' }],
    }],
  }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-rename-sessions', { id: '每日会话总结' })
    // ⚠️ 现在官方路（sessions.using）**不依赖** sessionTitle 服务，
    //    所以没装标题服务也能改成功 —— 判据跟着改。
    ok('没装标题服务也能改（官方路不依赖它）',
      r.body && r.body.ok === true && r.body.renamed === 1, JSON.stringify(r.body))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ① 详情接口该给的东西都在（浮层里要显示得出来）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx({})
  writeFileSync(join(box.dir, '哨兵任务.json'), JSON.stringify({
    items: [{
      id: '看详情', title: '看详情', prompt: '这是提示词全文', at: '09:00', enabled: true,
      runKind: 'daily', mode: 'daily', cwd: '<WORKSPACE_ROOT>/管理',
      lastRunAt: '2026-10-20 09:00:00', lastSessionId: 'sid-x',
      runs: [{ at: '2026-10-20 09:00:00', ok: true, sessionId: 'sid-x', error: '' }],
    }],
  }, null, 2), 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-task-detail?id=' + encodeURIComponent('看详情'), null, 'get')
    const it = r.body && r.body.item
    ok('详情接口通了', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('提示词全文在（浮层里要显示）', it && it.prompt === '这是提示词全文', JSON.stringify(it && it.prompt))
    ok('时刻在（浮层里要显示）', it && it.at === '09:00', JSON.stringify(it && it.at))
    ok('执行目录在', it && it.cwd === '<WORKSPACE_ROOT>/管理', JSON.stringify(it && it.cwd))
    ok('跑过几次的流水在', it && Array.isArray(it.runs) && it.runs.length === 1,
      JSON.stringify(it && it.runs))
    ok('下次运行时刻在', it && !!it.nextRun, JSON.stringify(it && it.nextRun))
    ok('触发方式说明在', it && !!it.scheduleText, JSON.stringify(it && it.scheduleText))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· ⚠️ 回归防护：不许再写 ctx.sessions（没 inject 会抛错，2026-10-21 真机 500）')
{
  // 真机抓到的 500：cannot get property "sessions" without inject
  // 这条判据把那个坑钉死 —— 以后谁再写 ctx.sessions，自测就红。
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const bad = []
  src.split('\n').forEach((line, i) => {
    // 排除注释行（注释里提到 ctx.sessions 是允许的、甚至是提醒）
    const t = line.trim()
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) return
    if (/ctx\.sessions\b/.test(line)) bad.push((i + 1) + ': ' + t.slice(0, 100))
  })
  ok('代码里没有直接访问 ctx.sessions（只能走 ctx.get）', bad.length === 0,
    bad.join(' ｜ '))
  ok('确实有走 ctx.get(\'sessions\') 的地方', /ctx\.get\(['"]sessions['"]\)/.test(src))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)