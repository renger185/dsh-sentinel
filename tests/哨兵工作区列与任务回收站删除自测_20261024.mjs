/**
 * 哨兵系统 · 「工作区列 + 任务回收站删除 + 紫点判据」自测（2026-10-24）
 *
 * boss 2026-10-24 三件事：
 *   ① 每个 tab 页面里，**任务列后面加 1 个工作区列**（脚本页不用加）
 *   ② 「回收站」改名「**任务回收站**」，里面加一个「**删除**」功能（原来只有一键恢复）
 *   ③ 图标闪紫点：**5 个备用模型全坏才闪**；坏一两个不闪（有主模型、有备份）
 *
 * 这个自测分两半：
 *   A. 后端接口（把 plugin/index.js 整个拉起来，喂假 ctx + 临时目录）：
 *      · /recycle 每条带 workspace（从原件 XML 的 WorkingDirectory 读出来）
 *      · /recycle-purge 真删：清单少一条、原件文件没了、写留痕、再删一次会报「没有这条」
 *      · /own-tasks、/own-history 带 workspace（<WORKSPACE_ROOT> 一级目录）
 *      · /status 的 modelDot：4/5 坏 ⇒ 0；5/5 坏 ⇒ 1；结果过期 ⇒ 0
 *   B. 前端源码静态核对（client.js）：
 *      · 页签名是「任务回收站」
 *      · 三个表都有「工作区」列（脚本页没有）
 *      · 任务回收站有「删除」+ 二次确认 + 调 /recycle-purge
 *      · 图标传的是 modelDot（不是坏模型条数）
 *
 * ⚠️ 不碰生产数据：全部落在临时目录，跑完删掉。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵工作区列与任务回收站删除自测_20261024.mjs"
 * 退出码 0 = 全过
 */
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const CLIENT = join(SRC, 'plugin', 'client.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const FALLBACKS = [
  ['raccoon', 'sn-deepseek-v4-1-flash-1017'],
  ['raccoon', 'sn-sensenova-6-8-flash'],
  ['qoder', 'qfmodel'],
  ['our-free-model', 'deepseek-v4.1-flash-free'],
  ['our-free-model', 'opencode/deepseek-v4.1-flash-free'],
]

/** 造一个 UTF-8 的假计划任务 XML */
function xmlUtf8(workingDir) {
  return '<?xml version="1.0" encoding="UTF-16"?>\n'
    + '<Task version="1.3"><Actions Context="Author"><Exec>'
    + '<Command>C:\\Windows\\System32\\cmd.exe</Command>'
    + '<Arguments>/c "echo hi"</Arguments>'
    + (workingDir ? '<WorkingDirectory>' + workingDir + '</WorkingDirectory>' : '')
    + '</Exec></Actions></Task>'
}

/** 造一个 UTF-16 LE（带 BOM）的假计划任务 XML —— 跟 Export-ScheduledTask 存下来的一样 */
function writeXmlUtf16(file, workingDir) {
  const buf = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(xmlUtf8(workingDir), 'utf16le'),
  ])
  writeFileSync(file, buf)
}

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_col_test_'))
  copyFileSync(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  copyFileSync(join(SRC, 'sentinel_holidays.py'), join(dir, 'sentinel_holidays.py'))
  // 任务清单：三条，工作目录分别在「研究二级目录 / 管理 / 不在 <WORKSPACE_ROOT> 下面」
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({
    items: [
      {
        id: '测试·研究深目录', title: '测试·研究深目录', prompt: 'x',
        cwd: '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts',
        enabled: false, at: '23:59', runKind: 'daily', mode: 'daily',
      },
      {
        id: '测试·管理', title: '测试·管理', prompt: 'x',
        cwd: '<WORKSPACE_ROOT>\\管理',
        enabled: false, at: '23:58', runKind: 'daily', mode: 'daily',
      },
      {
        id: '测试·别的盘', title: '测试·别的盘', prompt: 'x',
        cwd: 'C:\\Windows\\System32',
        enabled: false, at: '23:57', runKind: 'daily', mode: 'daily',
      },
    ],
  }, null, 2), 'utf8')
  // 主模型 + 5 个备用（紫点判据要用）
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({
    primary: { provider: 'minimax', providerName: 'MiniMax', model: 'MiniMax-M3.1-Flash', name: 'M3.1' },
    fallbacks: FALLBACKS.map(([p, m]) => ({ provider: p, providerName: p, model: m, name: m })),
  }, null, 2), 'utf8')
  mkdirSync(join(dir, '任务配置'), { recursive: true })
  writeFileSync(join(dir, '哨兵已读.json'), JSON.stringify({ read_at: '', runs: [], tasks: {} }, null, 2), 'utf8')
  writeFileSync(join(dir, 'tasks_registry.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  // 巡检状态：任务系统正常（bad=0），但有 4 个模型不可用
  writeFileSync(join(dir, '哨兵状态.json'), JSON.stringify({
    checked_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
    total: 1, bad: 0, problems: [], model_bad: 4,
  }, null, 2), 'utf8')

  // 任务回收站：两条，一条 UTF-8、一条 UTF-16（真机就是 UTF-16）
  const recDir = join(dir, '回收站')
  mkdirSync(recDir, { recursive: true })
  const f1 = '2026-10-24T00-10-00_测试甲.xml'
  const f2 = '2026-10-24T00-11-00_测试乙.xml'
  // 真机上 Export-ScheduledTask 存下来的是 **UTF-8 带 BOM**（实测 EF BB BF），
  // 所以 f1 按真机那样写；f2 用 UTF-16（老机器 / 别的 PS 版本会这么存）——
  // 两种编码都必须能读出工作区，缺一个就会在真机上显示「—」。
  writeFileSync(join(recDir, f1), Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(xmlUtf8('<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts'), 'utf8'),
  ]))
  writeXmlUtf16(join(recDir, f2), '<WORKSPACE_ROOT>\\管理')
  const now = new Date().toISOString()
  const exp = new Date(Date.now() + 30 * 86400000).toISOString()
  writeFileSync(join(recDir, '清单.json'), JSON.stringify({
    items: [
      { id: '测试甲', file: f1, deletedAt: now, expiresAt: exp },
      { id: '测试乙', file: f2, deletedAt: now, expiresAt: exp },
    ],
  }, null, 2), 'utf8')
  return { dir, recDir, f1, f2 }
}

/** 模型健康状态：badCount 个备用坏掉（其余算好的） */
function writeModelHealth(dir, badCount, checkedAt) {
  const items = FALLBACKS.slice(0, badCount).map(([p, m]) => ({
    id: p + '/' + m, state: 'HTTP_429', reason: '测试', prod: false, on_chain: true,
  }))
  writeFileSync(join(dir, '模型健康状态.json'), JSON.stringify({
    checked_at: checkedAt || new Date().toISOString().replace('T', ' ').slice(0, 19),
    ok: true,
    total: 5,
    items,
    fallback_total: 5,
    fallback_bad: badCount,
  }, null, 2), 'utf8')
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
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
  return { url: url || '/', [Symbol.asyncIterator]: async function* () { yield buf } }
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

// ══ A. 后端接口 ══════════════════════════════════════════════
console.log('· A1 任务列后面那一列「工作区」的数据（/own-tasks）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, { dir: box.dir, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    const r = await call(routes, '/api/sentinel/own-tasks', null, 'get')
    const items = (r.body && r.body.items) || []
    const deep = items.find((x) => x.id === '测试·研究深目录')
    const zw = items.find((x) => x.id === '测试·管理')
    const other = items.find((x) => x.id === '测试·别的盘')
    ok('二级目录的任务 → 工作区显示 **研究**（只认一级）',
      deep && deep.workspace === '研究', deep && deep.workspace)
    ok('一级目录本身 → 工作区显示 **管理**', zw && zw.workspace === '管理', zw && zw.workspace)
    ok('不在 <WORKSPACE_ROOT> 下面 → 工作区留空（界面显示「—」，不猜）',
      other && other.workspace === '', other && JSON.stringify(other.workspace))
    ok('workspacePath 给的是完整一级路径',
      deep && deep.workspacePath === '<WORKSPACE_ROOT>/研究', deep && deep.workspacePath)

    // 历史完成那页也带 workspace
    const h = await call(routes, '/api/sentinel/own-history?days=7', null, 'get')
    ok('历史完成接口能调（rows 是数组）', h.body && Array.isArray(h.body.rows))
  } finally {
    cleanups.forEach((f) => { try { f() } catch { /* 收摊失败不影响判定 */ } })
    try { rmSync(box.dir, { recursive: true, force: true }) } catch { /* 没删掉就算了 */ }
  }
}

console.log('· A2 任务回收站：工作区列（从原件 XML 里读）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, { dir: box.dir, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    const r = await call(routes, '/api/sentinel/recycle', null, 'get')
    const items = (r.body && r.body.items) || []
    const a = items.find((x) => x.id === '测试甲')
    const b = items.find((x) => x.id === '测试乙')
    ok('回收站清单读得到（2 条）', items.length === 2, String(items.length))
    ok('UTF-8 带 BOM 的原件（真机那种）→ **研究**', a && a.workspace === '研究', a && a.workspace)
    ok('UTF-16 原件（老机器那种）也能读 → **管理**', b && b.workspace === '管理', b && b.workspace)
  } finally {
    cleanups.forEach((f) => { try { f() } catch { /* 忽略 */ } })
    try { rmSync(box.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('· A3 任务回收站：永久删除（boss要的「删除」）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, { dir: box.dir, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    const filePath = join(box.recDir, box.f1)
    ok('删之前原件在', existsSync(filePath))
    let r = await call(routes, '/api/sentinel/recycle-purge', { id: '测试甲' })
    ok('删除返回 ok', r.body && r.body.ok === true, JSON.stringify(r.body))
    ok('原件真的删掉了（不是只从清单里划掉）', !existsSync(filePath))
    ok('清单里也少了这一条（1 条剩）',
      JSON.parse(readFileSync(join(box.recDir, '清单.json'), 'utf8')).items.length === 1)
    ok('写了永久删除留痕（logs\\任务回收站_永久删除.log）',
      existsSync(join(box.dir, 'logs', '任务回收站_永久删除.log')))
    // 再删一次：应该报「没有这条」，不能假装成功
    r = await call(routes, '/api/sentinel/recycle-purge', { id: '测试甲' })
    ok('删过的再删一次 → 如实报错（不假绿）',
      r.body && r.body.ok === false && String(r.body.error).includes('没有这条'), JSON.stringify(r.body))
    // 删空 / 不存在的 id
    r = await call(routes, '/api/sentinel/recycle-purge', {})
    ok('没给 id → 报错', r.body && r.body.ok === false, JSON.stringify(r.body))
  } finally {
    cleanups.forEach((f) => { try { f() } catch { /* 忽略 */ } })
    try { rmSync(box.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('· A4 紫点判据：5 个备用全坏才闪（/status 的 modelDot）')
{
  const box = makeSandbox()
  const { ctx, routes, cleanups } = makeCtx()
  apply(ctx, { dir: box.dir, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    // ① 坏 4 个（还剩 1 个能用）→ 不闪
    writeModelHealth(box.dir, 4)
    let r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('坏 4/5（还剩 1 个备用能用）→ **不闪紫点**',
      r.body && r.body.modelDot === 0, JSON.stringify({ modelDot: r.body && r.body.modelDot }))
    ok('同时把「还剩几个能用」告诉界面',
      r.body && r.body.fallbackOk === 1 && r.body.fallbackTotal === 5,
      JSON.stringify({ ok: r.body && r.body.fallbackOk, total: r.body && r.body.fallbackTotal }))
    ok('坏模型数照样报出来（只是不再用它决定紫点）',
      r.body && r.body.modelBad === 4, String(r.body && r.body.modelBad))

    // ② 只坏 1 个 → 不闪（boss：「只是其中 1、2 个或 3 个，不用闪」）
    writeModelHealth(box.dir, 1)
    r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('坏 1/5 → 不闪紫点', r.body && r.body.modelDot === 0, JSON.stringify(r.body && r.body.modelDot))

    // ③ 5 个全坏 → 闪
    writeModelHealth(box.dir, 5)
    r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('5/5 全坏 → **闪紫点**（modelDot=1）',
      r.body && r.body.modelDot === 1, JSON.stringify(r.body && r.body.modelDot))
    ok('灯还是绿的（模型不染任务系统的灯）',
      r.body && r.body.state === 'ok', JSON.stringify(r.body && r.body.state))

    // ④ 体检结果过期（>26 小时）→ 不拿旧结论闪
    const old = new Date(Date.now() - 30 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19)
    writeModelHealth(box.dir, 5, old)
    r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('体检结果是旧的（30 小时前）→ 不闪紫点', r.body && r.body.modelDot === 0, String(r.body && r.body.modelDot))

    // ⑤ 探针自己没跑成 → 不闪（不拿「读不到」当「全坏了」）
    writeFileSync(join(box.dir, '模型健康状态.json'),
      JSON.stringify({ checked_at: new Date().toISOString(), ok: false, probe_error: '网关不通' }), 'utf8')
    r = await call(routes, '/api/sentinel/status', null, 'get')
    ok('探针没跑成 → 不闪紫点', r.body && r.body.modelDot === 0, String(r.body && r.body.modelDot))
  } finally {
    cleanups.forEach((f) => { try { f() } catch { /* 忽略 */ } })
    try { rmSync(box.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

// ══ B. 前端源码静态核对 ═════════════════════════════════════
console.log('· B 前端界面（client.js 静态核对）')
{
  const src = readFileSync(CLIENT, 'utf8')

  // ① 改名
  ok('① 页签名是「任务回收站」', /id:\s*'recycle',\s*name:\s*'任务回收站'/.test(src))
  ok('①之二 不再有单独的「回收站」页签名', !/name:\s*'回收站'/.test(src))
  ok('①之三 回收站页标题也改了', src.includes("title: '任务回收站'"))

  // ② 工作区列：三个表都有，脚本页没有
  const heads = src.match(/TABLE\.head\s*\},\s*'工作区'/g) || []
  ok('② 三个表都有「工作区」表头（任务/历史/任务回收站）', heads.length >= 3, String(heads.length))
  ok('②之二 任务表：工作区在「任务」后面、「运行状态」前面',
    src.indexOf("'工作区'") > 0
    && src.indexOf("h('span', { style: TABLE.head }, '运行状态')") > src.indexOf("h('span', { style: TABLE.head }, '工作区')"))
  ok('②之三 任务表一行 7 格（加了工作区）',
    /gridTemplateColumns: UI\.cols\.task \+ ' ' \+ UI\.cols\.workspace \+ ' ' \+ UI\.cols\.state \+ ' ' \+ UI\.cols\.time \+ ' ' \+ UI\.cols\.next \+ ' ' \+ UI\.cols\.action \+ ' ' \+ UI\.cols\.model/.test(src))
  ok('②之四 历史完成一行 6 格（加了工作区）',
    /const HGRID = UI\.cols\.task \+ ' ' \+ UI\.cols\.workspace \+ ' ' \+ UI\.cols\.result \+ ' ' \+ UI\.cols\.done \+ ' ' \+ UI\.cols\.session \+ ' ' \+ UI\.cols\.action/.test(src))
  ok('②之五 任务回收站一行 5 格（加了工作区）',
    /gridTemplateColumns: UI\.cols\.task \+ ' ' \+ UI\.cols\.workspace \+ ' ' \+ UI\.cols\.delTime \+ ' ' \+ UI\.cols\.remain \+ ' ' \+ UI\.cols\.action/.test(src))
  ok('②之六 「现行脚本」页**没有**加工作区列（boss说脚本里不用加）',
    /const GRID = '34px ' \+ UI\.cols\.task \+ ' 180px/.test(src))

  // 表头格数要和列宽对上（列数不对就是白屏的前兆，以前踩过）
  {
    const ownAt = src.indexOf("gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.state")
    const ownHeads = (src.slice(ownAt, ownAt + 900).match(/TABLE\.head/g) || []).length
    ok('②之七 哨兵任务表头 7 格（任务/工作区/运行状态/时间/下次运行/操作/主模型）',
      ownHeads === 7, String(ownHeads))

    const recAt = src.indexOf("gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.delTime")
    const recHeads = (src.slice(recAt, recAt + 900).match(/TABLE\.head/g) || []).length
    ok('②之八 任务回收站表头 5 格（任务/工作区/删除时间/还剩/操作）',
      recHeads === 5, String(recHeads))

    const hisAt = src.indexOf('gridTemplateColumns: HGRID')
    const hisHeads = (src.slice(hisAt, hisAt + 900).match(/TABLE\.head/g) || []).length
    ok('②之九 历史完成表头 6 格（任务/工作区/结果/完成时间/会话/操作）',
      hisHeads === 6, String(hisHeads))
  }

  // ③ 删除按钮（任务回收站里）
  ok('③ 任务回收站里有「删除」按钮', src.includes("}, '删除')"))
  ok('③之二 删除走二次确认（先变「确认删除」）',
    src.includes('confirmPurge') && src.includes("'确认删除'"))
  ok('③之三 删除调专用接口 /recycle-purge', src.includes("'/recycle-purge'"))
  ok('③之四 删除前说清楚「以后恢复不了」', src.includes('不能再恢复') || src.includes('恢复不了'))

  // ④ 紫点：传 modelDot，不传坏模型条数
  ok('④ 页面上的图标传的是 modelDot',
    /modelBad:\s*status\.data\s*\?\s*\(status\.data\.modelDot \|\| 0\)/.test(src))
  ok('④之二 侧边栏图标传的也是 modelDot',
    /modelBad:\s*data\s*\?\s*\(data\.modelDot \|\| 0\)/.test(src))
  ok('④之三 提示文案按「备用还剩几个能用」说，不再一律说闪紫点',
    src.includes('备用模型') && src.includes('不闪紫点'))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
