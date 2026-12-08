/**
 * 哨兵系统 · 日期模式重构 自测（2026-10-21 23:15）
 *
 * boss 2026-10-21 22:40 / 22:45 提的：
 *   ① 「哨兵任务的时间选择上少了一个设定，就是『1次』」
 *   ② 「只做一次不应该放在日期模式下面吗？就是每天上面这里用选择呀」← **维度错位**
 *   ③ 「下半的『哪些日子跑』，应该是『日期模式自定义』吧？」
 *   ④ 「自定义星期几」（boss 23:00 拍板一起做）
 *   ⑤ 「农历」——boss 22:59 澄清「农历主要判断生日」
 *   ⑥ 「过 12 月 30 号，到了明年 1 月 1 号元旦时，要求再次点击以重新联网更新数据」
 *
 * 验什么：
 *   ① 上半「触发方式」只剩三档（daily/range/interval），once 不在里面
 *   ② 下半「日期模式」有六档，且每档都有说明
 *   ③ once 是**日期模式**（mode），不是触发方式（runKind）
 *   ④ weekly：勾的星期几存对了、存一天都不选要被拒
 *   ⑤ lunar：农历几月几号存对了、范围不对要被拒
 *   ⑥ lunar 判据在闸门里能跑（断网也能算）
 *   ⑦ 闸门六档全通
 *   ⑧ 农历库装没装会被报出来
 *
 * ⚠️ 不碰生产数据：所有写操作都落在临时目录里，跑完就删。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵日期模式自测_20261021.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, copyFileSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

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
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_dm_'))
  for (const f of ['run_custom_task.py', 'sentinel_holidays.py', 'sentinel_daymodes.py', '法定节假日.json']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  return dir
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get() { return null },
    agents: {}, sessionProjections: {},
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
    method: 'POST',
    [Symbol.asyncIterator]: async function* () { yield buf },
  }
}

async function call(routes, path, payload, method) {
  const route = routes.get(String(path).split('?')[0])
  if (!route) throw new Error('没有这个接口：' + path)
  const res = makeRes()
  const req = method === 'get' ? { url: path, method: 'GET' } : makeReq(payload, path)
  await route.handler(req, res)
  return res
}

const { apply } = await import(pathToFileURL(PLUGIN).href)

const dir = makeSandbox()
const { ctx, routes, cleanups } = makeCtx()
apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })

const readTasks = () => JSON.parse(readFileSync(join(dir, '哨兵任务.json'), 'utf8'))

try {
  // ── ① 日期模式清单接口 ─────────────────────────────────────
  console.log('· GET /api/sentinel/day-modes')
  {
    const r = await call(routes, '/api/sentinel/day-modes', null, 'get')
    ok('接口有响应', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const ids = (r.body.modes || []).map((m) => m.id)
    // ⚠️ 2026-10-22：新增「按月选日」（monthly）一档 → 六档变七档。
    //   boss 15:25 原话：「财务数据是每季度才更新一次的…每个月1号更新一次就行」
    // ⚠️ 2026-12-02：又加了两档（ondate 指定某一天 / everyndays 每隔 N 天）
    //   ⇒ 现在九档。**这条断言跟着改**（拦的是「档位丢了」，不是「数字永远是 7」）
    //   boss原话：「没有间隔多少天执行一次……的选项」——everyndays 就是补它的。
    ok('有九档（2026-12-02：+ ondate + everyndays）', ids.length === 9, JSON.stringify(ids))
    ok('九档齐：daily/once/trade/holiday/weekly/monthly/lunar/ondate/everyndays',
      ['daily', 'once', 'trade', 'holiday', 'weekly', 'monthly', 'lunar', 'ondate', 'everyndays']
        .every((x) => ids.includes(x)),
      JSON.stringify(ids))
    ok('每档都有说明', (r.body.modes || []).every((m) => !!m.hint && m.hint.length > 4))
    ok('报出了农历库在不在（装不上农历模式不可用）',
      typeof r.body.lunarAvailable === 'boolean', '实际=' + r.body.lunarAvailable)
    ok('农历库装了（boss 23:05 决定的方案依赖它）', r.body.lunarAvailable === true)
    ok('有放假数据的新鲜度提示', typeof r.body.hint === 'string' && r.body.hint.length > 0,
      r.body.hint)
  }

  // ── ② weekly：自定义星期几 ─────────────────────────────────
  console.log('· weekly（自定义星期几）')
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '每周三五', prompt: 'p', at: '09:00',
      runKind: 'daily', mode: 'weekly', weekdays: [1, 3, 5],
    })
    ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const t = readTasks().items.find((x) => x.id === '每周三五')
    ok('mode 存成 weekly', t && t.mode === 'weekly')
    ok('星期几存对了', t && JSON.stringify(t.weekdays) === '[1,3,5]', JSON.stringify(t && t.weekdays))
    const r2 = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t2 = (r2.body.items || []).find((x) => x.id === '每周三五')
    ok('说明写「仅周一、周三、周五」', t2 && String(t2.modeText || '').includes('周一'),
      JSON.stringify(t2 && t2.modeText))
  }
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '一天没选', prompt: 'p', at: '09:00',
      runKind: 'daily', mode: 'weekly', weekdays: [],
    })
    ok('一天都没选要被拒（那叫永远不会跑）', r.body && r.body.ok === false && r.body.error,
      JSON.stringify(r.body).slice(0, 150))
  }

  // ── ③ lunar：农历（生日）──────────────────────────────────
  console.log('· lunar（农历生日）')
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '农历生日提醒', prompt: 'p', at: '09:00',
      runKind: 'daily', mode: 'lunar', lunarMonth: 8, lunarDay: 15,
    })
    ok('建得出来', r.body && r.body.ok === true, JSON.stringify(r.body).slice(0, 200))
    const t = readTasks().items.find((x) => x.id === '农历生日提醒')
    ok('mode 存成 lunar', t && t.mode === 'lunar')
    ok('农历月存对了', t && t.lunarMonth === 8, t && t.lunarMonth)
    ok('农历日存对了', t && t.lunarDay === 15, t && t.lunarDay)
    const r2 = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const t2 = (r2.body.items || []).find((x) => x.id === '农历生日提醒')
    ok('说明写「仅农历八月十五」', t2 && String(t2.modeText || '').includes('八月十五'),
      JSON.stringify(t2 && t2.modeText))
  }
  {
    const r = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '农历月不对', prompt: 'p', at: '09:00',
      runKind: 'daily', mode: 'lunar', lunarMonth: 13, lunarDay: 1,
    })
    ok('农历月超范围被拒', r.body && r.body.ok === false && r.body.error)
    const r2 = await call(routes, '/api/sentinel/own-task', {
      op: 'create', title: '农历日不对', prompt: 'p', at: '09:00',
      runKind: 'daily', mode: 'lunar', lunarMonth: 1, lunarDay: 31,
    })
    ok('农历日超范围被拒', r2.body && r2.body.ok === false && r2.body.error)
  }

  // ── ④ 闸门六档全通（真实跑 Python）─────────────────────────
  console.log('· 闸门六档（真实跑 run_custom_task.py --check）')
  {
    const gate = (mode, extra) => {
      const args = [join(SRC, 'run_custom_task.py'), '--check', mode].concat(extra || [])
      const out = execFileSync(PYTHON, args, { encoding: 'utf8', timeout: 60000 })
      return JSON.parse(String(out).trim())
    }
    const d = gate('daily')
    ok('daily 能判', d && d.ok === true && d.run === true)
    const t = gate('trade')
    ok('trade 能判（用真实交易日历）', t && t.ok === true, JSON.stringify(t).slice(0, 120))
    const h = gate('holiday')
    ok('holiday 能判（用真实放假安排）', h && h.ok === true, JSON.stringify(h).slice(0, 120))
    const w = gate('weekly', ['weekdays=1,3,5'])
    ok('weekly 能判', w && w.ok === true, JSON.stringify(w).slice(0, 120))
    const w2 = gate('weekly', [])
    ok('weekly 一天没选 → 判不出来（ok=false）', w2 && w2.ok === false, JSON.stringify(w2).slice(0, 120))
    const lu = gate('lunar', ['lunarMonth=8', 'lunarDay=15'])
    ok('lunar 能判（本地算，不联网）', lu && lu.ok === true, JSON.stringify(lu).slice(0, 120))
    const on = gate('once', ['onceDate=2026-10-20'])
    ok('once 能判（跑过就不再跑）', on && on.ok === true && on.run === false, JSON.stringify(on).slice(0, 120))
  }

  // ── ⑤ 农历换算断网也能算（boss 23:05 的关键事实）────────────
  console.log('· 农历换算：断网也能算')
  {
    const code = `
import socket
class NoNet(socket.socket):
    def connect(self, *a, **k): raise OSError('mock offline')
socket.socket = NoNet
from lunarcalendar import Converter, Lunar, Solar
d = Converter.Lunar2Solar(Lunar(2026, 1, 1))
s = Converter.Solar2Lunar(Solar(2026, 2, 17))
print('OK', d.month, d.day, s.month, s.day)
`
    const tmp = join(tmpdir(), 'lunar_offline_check.py')
    writeFileSync(tmp, code, 'utf8')
    const out = execFileSync(PYTHON, [tmp], { encoding: 'utf8', timeout: 30000 })
    const m = String(out).match(/OK (\d+) (\d+) (\d+) (\d+)/)
    ok('断网也能算出农历', !!m, String(out).trim())
    ok('农历正月初一 = 公历 2 月 17 日', !!m && m[1] === '2' && m[2] === '17', String(out).trim())
    ok('公历 2/17 换回农历正月初一', !!m && m[3] === '1' && m[4] === '1', String(out).trim())
    try { rmSync(tmp, { force: true }) } catch { /* 忽略 */ }
  }
} finally {
  for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
