/**
 * 哨兵系统 · 接口级自测（2026-10-20）
 *
 * 干什么：把 Host 半边（plugin/index.js）**整个拉起来**，
 *        用假 ctx 调真接口，验「新建哨兵任务」这条链：
 *          · 区间 / 间隔 / 日型 建得出来，字段存对
 *          · 建得太密（间隔 1 分钟）要被拦住
 *          · 交易日历读不到时，「交易日」模式要被拦住
 *          · 放假清单拿不到时，「法定节假日」模式要被拦住
 *          · 列表里给出的「下次运行 / 触发说明」对不对
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 * ⚠️ 不重启 DSH、不动生产清单。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵接口自测_20261020.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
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

// ── 临时目录（模拟哨兵系统文件夹）──────────────────────────────
function makeSandbox(withCalendar, withHoliday) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_test_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  if (withHoliday) copyFileSync(join(SRC, '法定节假日.json'), join(dir, '法定节假日.json'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  let calFile = join(dir, 'a_share_calendar.json')
  if (withCalendar) {
    writeFileSync(calFile, JSON.stringify({
      source: '测试源',
      range: ['2026-01-01', '2026-12-31'],
      trade_dates: ['2026-10-19', '2026-10-20', '2026-10-21'],
    }), 'utf8')
  } else {
    calFile = join(dir, '不存在的日历.json')
  }
  return { dir, calFile }
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: {
      register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
    },
    // cordis 的 ctx.effect：把注册动作包一层，插件在回调里登记所有路由，
    // 回调返回的清理函数由 cordis 负责在插件停用时调用（这里我们手动收）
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
  // 路由是按路径登记的，问号后面的参数不算路径的一部分
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get' ? { url: path } : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

// ── 主流程：建任务、验字段、验拦截 ─────────────────────────────
console.log('· 建任务：三种触发方式 + 两种日型')
{
  const box = makeSandbox(true, true)
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, {
    dir: box.dir,
    python: PYTHON,
    calendarFile: box.calFile,
    taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    // ① 区间 + 交易日 + 避开午休
    let r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·区间', prompt: '跑一下', model: '',
      runKind: 'range', at: '09:30', timeFrom: '09:30', timeTo: '15:00',
      intervalMinutes: 60, skipLunch: true, mode: 'trade',
    })
    ok('区间 + 交易日 建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('存的字段对（runKind/mode/区间/避让）',
      r.body && r.body.item
      && r.body.item.runKind === 'range' && r.body.item.mode === 'trade'
      && r.body.item.timeFrom === '09:30' && r.body.item.timeTo === '15:00'
      && r.body.item.intervalMinutes === 60 && r.body.item.skipLunch === true,
      JSON.stringify(r.body && r.body.item))

    // ② 间隔重复 + 法定工作日
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·间隔', prompt: '跑一下',
      runKind: 'interval', at: '03:00', intervalMinutes: 30, mode: 'holiday',
    })
    ok('间隔 + 法定工作日 建得出来', r.body && r.body.ok === true, JSON.stringify(r.body))

    // ③ 老的建法（只给时刻）也要能建——不能把现在那 25 条的路堵死
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·老样子', prompt: '跑一下', at: '03:17',
    })
    ok('只给时刻的老建法照样能建', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('老建法默认是「每天几点 + 每天」',
      r.body && r.body.item && r.body.item.runKind === 'daily' && r.body.item.mode === 'daily')

    // ④ 拦：间隔 1 分钟（太密，每跑一次就是开一个新会话）
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·太密', prompt: '跑一下',
      runKind: 'interval', at: '03:00', intervalMinutes: 1,
    })
    ok('间隔 1 分钟被拦住', r.body && r.body.ok === false && String(r.body.error).includes('5 分钟'),
      JSON.stringify(r.body))

    // ⑤ 拦：区间结束早于开始
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·倒区间', prompt: '跑一下',
      runKind: 'range', at: '15:00', timeTo: '09:00', intervalMinutes: 60,
    })
    ok('区间颠倒被拦住', r.body && r.body.ok === false, JSON.stringify(r.body))

    // ⑥ 列表：下次运行 + 触发说明 + 日型
    r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const items = r.body.items || []
    const range = items.find((x) => x.id === '测试·区间')
    ok('列表里有这条区间任务', !!range)
    ok('触发说明对（区间）',
      range && range.scheduleText === '每天 09:30–15:00 每 60 分钟（跳过午休 11:30–13:00）',
      range && range.scheduleText)
    ok('日型说明对（仅交易日）', range && range.modeText === '仅交易日', range && range.modeText)
    ok('下次运行有值', range && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(range.nextRun), range && range.nextRun)
    const itv = items.find((x) => x.id === '测试·间隔')
    ok('触发说明对（间隔）', itv && itv.scheduleText === '每天 03:00 起每 30 分钟', itv && itv.scheduleText)
    ok('日型说明对（仅法定工作日）', itv && itv.modeText === '仅法定工作日', itv && itv.modeText)

    // ⑦ 改触发方式
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·老样子', runKind: 'range', at: '10:00', timeTo: '12:00',
      intervalMinutes: 30, mode: 'trade',
    })
    ok('改触发方式能改', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('改完字段对', r.body && r.body.item
      && r.body.item.runKind === 'range' && r.body.item.mode === 'trade'
      && r.body.item.timeTo === '12:00' && r.body.item.intervalMinutes === 30)

    // ⑦·二 改区间的**起点**要真改（boss 2026-10-20 验收时抓到的 bug）：
    //   界面上「区间从几点开始」提交的是 `at`，而合并逻辑优先取老的 `timeFrom`
    //   → 起点改不动，存回去还是老时间。
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·老样子', runKind: 'range', at: '10:00', timeTo: '14:00',
      intervalMinutes: 30,
    })
    ok('改区间起点能改（传 at 即可）', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('区间起点真的存进去了', r.body && r.body.item && r.body.item.timeFrom === '10:00',
      JSON.stringify(r.body && r.body.item && { tf: r.body.item.timeFrom, at: r.body.item.at }))
    ok('区间的 at 也跟着走（两处一致）', r.body && r.body.item && r.body.item.at === '10:00',
      JSON.stringify(r.body && r.body.item && { tf: r.body.item.timeFrom, at: r.body.item.at }))

    // ⑦·三 多时点任务改其他字段时，原时点一个也不能丢
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·多时点', prompt: '隔离验证', at: '10:00',
      runKind: 'times', times: ['10:00', '11:00', '13:30'], mode: 'daily',
    })
    ok('多时点建得出来', r.body && r.body.ok === true && r.body.item.at === '10:00', JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·多时点', title: '测试·多时点已改名', times: ['10:00', '11:00', '13:30'],
    })
    ok('多时点改名后时点保留', r.body && r.body.ok === true
      && JSON.stringify(r.body.item.times) === JSON.stringify(['10:00', '11:00', '13:30']), JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task-detail?id=' + encodeURIComponent('测试·多时点'), null, 'get')
    ok('详情带回多时点', r.body && r.body.ok === true
      && JSON.stringify(r.body.item.times) === JSON.stringify(['10:00', '11:00', '13:30']), JSON.stringify(r.body))

    // ⑦·四 新建可暂不启用；编辑其它内容也必须保留启停状态
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·先存不跑', prompt: '隔离验证', at: '23:58', enabled: false,
    })
    ok('新建时可以选择暂不启用', r.body && r.body.ok === true && r.body.item.enabled === false, JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·先存不跑', prompt: '只改内容', enabled: false,
    })
    ok('编辑保存后仍保持暂停', r.body && r.body.ok === true && r.body.item.enabled === false, JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·先存不跑', prompt: '改内容并启用', enabled: true,
    })
    ok('编辑窗口可以重新启用', r.body && r.body.ok === true && r.body.item.enabled === true, JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task-detail?id=' + encodeURIComponent('测试·先存不跑'), null, 'get')
    ok('详情带回启用状态供编辑表单使用', r.body && r.body.item && r.body.item.enabled === true, JSON.stringify(r.body))

    // ⑦·五 时间方式与日期模式组合时，日期字段不能丢
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·每周区间', prompt: '隔离验证', runKind: 'range', at: '09:00', timeTo: '12:00', intervalMinutes: 60, mode: 'weekly', weekdays: [1, 3, 5],
    })
    ok('每周几加区间保存后星期不丢', r.body && r.body.ok === true && JSON.stringify(r.body.item.weekdays) === JSON.stringify([1, 3, 5]), JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·农历间隔', prompt: '隔离验证', runKind: 'interval', at: '08:00', intervalMinutes: 60, mode: 'lunar', lunarMonth: 8, lunarDay: 15,
    })
    ok('农历加间隔保存后月日不丢', r.body && r.body.ok === true && r.body.item.lunarMonth === 8 && r.body.item.lunarDay === 15, JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·指定日多时点', prompt: '隔离验证', runKind: 'times', times: ['10:00', '15:00'], mode: 'ondate', onDate: '2027-01-08',
    })
    ok('指定日期加多时点保存后日期不丢', r.body && r.body.ok === true && r.body.item.onDate === '2027-01-08', JSON.stringify(r.body))
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·一次性分类', prompt: '隔离验证', at: '23:58', mode: 'once', kind: 'research',
    })
    ok('一次性任务带白话分类对应值可保存', r.body && r.body.ok === true && r.body.item.kind === 'research', JSON.stringify(r.body))

    // ⑧ 改坏的要拦住
    r = await call(routes, '/api/sentinel/own-task', {
      op: 'update', id: '测试·老样子', runKind: 'interval', at: '03:00', intervalMinutes: 2,
    })
    ok('改的时候也拦太密的间隔', r.body && r.body.ok === false, JSON.stringify(r.body))

    // ⑨ 跑一次要留下流水（这个沙箱里没有真的 agent，会跑失败——失败也要记）
    // ⚠️ runNow 现在是**立即返回 + 后台跑**（长任务不能同步等，2026-10-20 23:20 改的），
    //    所以这里等一小会儿再查结果。
    ctx.agents.create = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      throw new Error('隔离慢执行，不创建真实会话')
    }
    r = await call(routes, '/api/sentinel/own-task', { op: 'runNow', id: '测试·老样子' })
    ok('立刻跑立即返回（不等它跑完）', r.body && r.body.ok === true && r.body.started === true,
      JSON.stringify(r.body))
    const duplicate = await call(routes, '/api/sentinel/own-task', { op: 'runNow', id: '测试·老样子' })
    ok('运行中的任务再次被点会明确拒绝', duplicate.code === 409
      && duplicate.body && duplicate.body.ok === false && duplicate.body.alreadyRunning === true,
      JSON.stringify(duplicate.body))
    await new Promise((res) => setTimeout(res, 2500))
    r = await call(routes, '/api/sentinel/own-history?days=7', null, 'get')
    const rows = (r.body && r.body.rows) || []
    ok('历史接口能查到记录', rows.length >= 1, JSON.stringify(r.body))
    const row = rows.find((x) => x.task === '测试·老样子')
    ok('流水里有这条任务', !!row, JSON.stringify(rows))
    ok('模型会话没成但交付物齐时按产物记成功', row && row.ok === true, JSON.stringify(row))
    ok('按产物记成功的运行有会话编号可追查', row && typeof row.sessionId === 'string', JSON.stringify(row))
    ok('流水里只有哨兵任务（没有 Windows 脚本任务）',
      rows.every((x) => x.task === '测试·老样子' || x.task === '测试·区间' || x.task === '测试·间隔'),
      JSON.stringify(rows.map((x) => x.task)))

    // ⑩ 详情接口：点开一条要能看到全部内容（boss 2026-10-20：不能看详情）
    r = await call(routes, '/api/sentinel/own-task-detail?id=' + encodeURIComponent('测试·区间'), null, 'get')
    ok('详情接口能查到', r.body && r.body.ok === true, JSON.stringify(r.body))
    const d = (r.body && r.body.item) || {}
    ok('详情带提示词全文', typeof d.prompt === 'string' && d.prompt.length > 0, JSON.stringify(d.prompt))
    ok('详情带触发方式说明', !!d.scheduleText, d.scheduleText)
    ok('详情带日型说明', !!d.modeText, d.modeText)
    ok('详情带下次运行', !!d.nextRun, d.nextRun)
    ok('详情带执行目录', typeof d.cwd === 'string', d.cwd)

    // ⑪ 排序：未读的排最上面，其余按时间
    r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const list = r.body.items || []
    const unreadIdx = list.findIndex((x) => x.unread === true)
    if (unreadIdx >= 0) {
      ok('未读的任务排在最前面', unreadIdx === 0, 'unreadIdx=' + unreadIdx)
    } else {
      ok('没有未读的任务时排序也正常（按时间）',
        list.every((x, i) => i === 0 || String(list[i - 1].at || '') <= String(x.at || '')),
        JSON.stringify(list.map((x) => x.at)))
    }
    ok('列表里带「今天跑过」的标记', list.every((x) => typeof x.ranToday === 'boolean'))
    ok('列表里带未读标记', list.every((x) => typeof x.unread === 'boolean'))
    // 排序规则：**未读排最上面，其余按时间**。
    // 所以不能简单断言「整体按时间」——有未读时，未读那条会插到最前。
    {
      const firstUnread = list.findIndex((x) => x.unread === true)
      const rest = list.filter((x) => x.unread !== true)
      ok('未读的那条排在最前面（没有未读时这条自然成立）', firstUnread <= 0, 'firstUnread=' + firstUnread)
      ok('其余（非未读）按时间排',
        rest.every((x, i) => i === 0 || String(rest[i - 1].at || '') <= String(x.at || '')),
        JSON.stringify(rest.map((x) => x.at)))
    }

    // ⑫ 排序专项：造一条「今天跑完且没看过」的任务，它必须排到最上面
    {
      // 直接改清单：给「测试·间隔」加上今天的运行记录（模拟跑完没看）
      const fs = await import('node:fs')
      const tf = join(box.dir, '哨兵任务.json')
      const data = JSON.parse(fs.readFileSync(tf, 'utf8'))
      const t = data.items.find((x) => x.id === '测试·间隔')
      t.lastRunDate = new Date().toLocaleDateString('sv-SE')
      t.lastRunAt = new Date().toISOString().slice(0, 19).replace('T', ' ')
      t.lastSessionId = 'sentinel-task-test-unread-1'
      fs.writeFileSync(tf, JSON.stringify(data, null, 2), 'utf8')

      r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
      const l2 = r.body.items || []
      const target = l2.find((x) => x.id === '测试·间隔')
      ok('跑完没看的那条标成了「未读」', target && target.unread === true, JSON.stringify(target))
      ok('「未读」的那条排在最上面', l2.length > 0 && l2[0].id === '测试·间隔',
        JSON.stringify(l2.map((x) => x.id + (x.unread ? '(未读)' : ''))))
      // 排序规则：未读组在前（组内也按时间），非未读组在后（按时间）
      {
        const u = l2.filter((x) => x.unread === true)
        const o = l2.filter((x) => x.unread !== true)
        ok('未读组都在前面（连续的）',
          l2.slice(0, u.length).every((x) => x.unread === true),
          JSON.stringify(l2.map((x) => x.id + (x.unread ? '(未读)' : ''))))
        ok('未读组内按时间排',
          u.every((x, i) => i === 0 || String(u[i - 1].at || '') <= String(x.at || '')),
          JSON.stringify(u.map((x) => x.at)))
        ok('非未读组按时间排',
          o.every((x, i) => i === 0 || String(o[i - 1].at || '') <= String(x.at || '')),
          JSON.stringify(o.map((x) => x.at)))
      }

      // 看过之后就不算未读了
      await call(routes, '/api/sentinel/own-run-seen', { sessionId: 'sentinel-task-test-unread-1' })
      r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
      const l3 = r.body.items || []
      const t3 = l3.find((x) => x.id === '测试·间隔')
      ok('看过之后就不算未读了', t3 && t3.unread === false, JSON.stringify(t3))
    }
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· 日型建不了的情况要拦住（不能「看着能选、实际按猜的跑」）')
{
  const box = makeSandbox(false, false)
  const { ctx, routes, cleanups } = makeCtx()
  // 把放假清单模块换成会炸的：模拟「本地没有、也没联网拉到」
  writeFileSync(join(box.dir, 'sentinel_holidays.py'),
    'raise RuntimeError("模拟取不到放假清单")\n', 'utf8')
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    let r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·无日历', prompt: '跑一下', at: '03:17', mode: 'trade',
    })
    ok('交易日历读不到 → 交易日模式建不了', r.body && r.body.ok === false
      && String(r.body.error).includes('交易日历'), JSON.stringify(r.body))

    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·无放假清单', prompt: '跑一下', at: '03:17', mode: 'holiday',
    })
    ok('放假清单拿不到 → 法定节假日模式建不了', r.body && r.body.ok === false
      && String(r.body.error).includes('法定节假日'), JSON.stringify(r.body))

    r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·正常', prompt: '跑一下', at: '03:17', mode: 'daily',
    })
    ok('「每天」模式不受影响', r.body && r.body.ok === true, JSON.stringify(r.body))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('· 放假清单本地没有时：按设计联网算一次并存下来（不算失败）')
{
  const box = makeSandbox(true, false)
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, {
    dir: box.dir, python: PYTHON, calendarFile: box.calFile, taskCwd: '<WORKSPACE_ROOT>/管理',
  })
  try {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '测试·现算清单', prompt: '跑一下', at: '03:17', mode: 'holiday',
    })
    ok('本地没有清单也能建（现算一次存本地）', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('算完清单落到本地了', existsSync(join(box.dir, '法定节假日.json')))
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(box.dir, { recursive: true, force: true })
  }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
