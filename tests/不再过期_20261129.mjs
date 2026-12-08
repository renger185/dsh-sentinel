/**
 * 哨兵「不再过期」自测（A+D 方案，2026-11-29 23:1x）
 *
 * boss拍板 A+D，起因他问：
 *   「为什么它会过期？以后还会不会这样？正常来讲，哨兵任务不是常驻、都是正常运行的，
 *     为什么还会有过期这种事情？」
 *
 * 两条方案各自要钉住的东西：
 *   **A**：插件后台自己算对账，快照过期也照样判灯（不再灰）
 *   **D**：漏一晚，第二天早上补上（跨天补漏）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\不再过期_20261129.mjs"
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createReconciler } from '../plugin/realtime_reconcile.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

// ══════════════════════════════════════════════════════════════
// A 方案：结论永远尽量给，不因"旧了"就判死
// ══════════════════════════════════════════════════════════════
console.log('\n【A 方案·实时对账结论可用性】')

const dir = mkdtempSync(join(tmpdir(), 'reconcile-'))
const cacheFile = join(dir, '实时对账结论.json')

function mkRecon(extra = {}) {
  return createReconciler({ dir, pythonPath: 'nonexistent-python-for-test', ...extra })
}

// ① 没缓存 ⇒ 明确说"没有"，不假装有
{
  const r = mkRecon()
  const g = r.getResult()
  ok('A-1 没有任何结论时 → available=false（诚实说没有）', g.available === false, JSON.stringify(g))
  rmSync(cacheFile, { force: true })
}

// ② 刚算完的结论 ⇒ 可用、不 stale
{
  const r = mkRecon()
  writeFileSync(cacheFile, JSON.stringify({
    ok: true, at: Date.now() - 60 * 1000,
    missing: [], stopped: [], altered: [], unregistered: [],
    own_missing: [], own_altered: [], own_missed_today: [], own_dual_enabled: [],
    regCount: 10, liveCount: 56,
  }), 'utf8')
  const g = r.getResult()
  ok('A-2 新鲜结论 → 可用', g.available === true, JSON.stringify(g.available))
  ok('A-3 新鲜结论 → stale=false', g.stale === false, String(g.stale))
  const s = r.summarize(g)
  ok('A-4 折算后 bad=0（无异常）', s.bad === 0, JSON.stringify(s.bad))
  ok('A-5 折算后带出了总账/系统条数', s.regCount === 10 && s.liveCount === 56,
    s.regCount + '/' + s.liveCount)
}

// ③ 关键：**超过 40 分钟（软过期）仍然可用**，只是标 stale
{
  const r = mkRecon()
  writeFileSync(cacheFile, JSON.stringify({
    ok: true, at: Date.now() - 2 * 60 * 60 * 1000,   // 2 小时前
    missing: [], stopped: [], altered: [], unregistered: [],
    own_missing: [], own_altered: [], own_missed_today: [], own_dual_enabled: [],
    regCount: 10, liveCount: 56,
  }), 'utf8')
  const g = r.getResult()
  ok('A-6 2 小时前的结论 → **仍然可用**（这是核心：不再过期就报灰）',
    g.available === true, JSON.stringify(g.available))
  ok('A-7 但会标 stale=true（让面板注明时间）', g.stale === true, String(g.stale))
  ok('A-8 会算出它多旧了（分钟）', typeof g.ageMin === 'number' && g.ageMin >= 100,
    String(g.ageMin))
}

// ④ 超过 24 小时：标 veryStale，但**依然给结论**
{
  const r = mkRecon()
  writeFileSync(cacheFile, JSON.stringify({
    ok: true, at: Date.now() - 30 * 60 * 60 * 1000,  // 30 小时前
    missing: ['task-a'], stopped: [], altered: [], unregistered: [],
    own_missing: [], own_altered: [], own_missed_today: [], own_dual_enabled: [],
    regCount: 10, liveCount: 56,
  }), 'utf8')
  const g = r.getResult()
  ok('A-9 30 小时前的结论 → 仍然可用（不判"不知道"）', g.available === true, '')
  ok('A-10 但标 veryStale=true', g.veryStale === true, String(g.veryStale))
  const s = r.summarize(g)
  ok('A-11 结论里的异常照样算出来（1 条缺失）', s.bad === 1, JSON.stringify(s.bad))
}

// ⑤ 有异常时能正确折算成 problems
{
  const r = mkRecon()
  writeFileSync(cacheFile, JSON.stringify({
    ok: true, at: Date.now(),
    missing: ['t-missing'], stopped: ['t-stopped'], altered: ['t-altered'],
    unregistered: ['t-new'],
    own_missing: [], own_altered: [], own_missed_today: [], own_dual_enabled: [],
    regCount: 10, liveCount: 56,
  }), 'utf8')
  const s = r.summarize(r.getResult())
  ok('A-12 三类异常都折算成 problems（3 条）', s.bad === 3, JSON.stringify(s.bad))
  ok('A-13 "新增未登记"不算异常（只提醒）',
    s.unregistered.length === 1 && s.bad === 3, JSON.stringify(s.unregistered))
  const kinds = s.problems.map((p) => p.kind).sort().join(',')
  ok('A-14 每条带上类型（任务没了/被停/被改）',
    /任务没了/.test(kinds) && /任务被停/.test(kinds) && /任务被改/.test(kinds), kinds)
}

// ⑥ 缓存是坏 JSON ⇒ 不崩，当作没有
{
  const r = mkRecon()
  writeFileSync(cacheFile, '{ 这不是 JSON', 'utf8')
  let threw = false
  let g = null
  try { g = r.getResult() } catch { threw = true }
  ok('A-15 缓存是坏 JSON → 不抛异常', !threw, '')
  ok('A-16 缓存坏了 → 当作没有结论', g && g.available === false, JSON.stringify(g))
}

// ⑦ 没有 Python ⇒ runOnce 给明确原因，不挂死
{
  const r = mkRecon()
  const res = r.runOnce()
  ok('A-17 没有可用 Python → 不启动且给出原因', res.started === false, JSON.stringify(res))
  ok('A-18 原因是人话（看得懂缺什么）', /脚本不存在|Python/.test(String(res.why)), String(res.why))
}

try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }

// ══════════════════════════════════════════════════════════════
// D 方案：跨天补漏
// ══════════════════════════════════════════════════════════════
console.log('\n【D 方案·跨天补漏】')

// 直接测 index.js 里的两个纯函数（通过源码取值太脆，这里用同样判据自测）
function isMissedBeforeToday(lastRunDate) {
  const s = String(lastRunDate || '').trim()
  if (!s) return true
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!m) return false
  const last = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const today = new Date()
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const l0 = new Date(last.getFullYear(), last.getMonth(), last.getDate())
  return l0.getTime() < t0.getTime()
}

const today = new Date()
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
  + '-' + String(d.getDate()).padStart(2, '0')
const yesterday = new Date(today.getTime() - 24 * 3600 * 1000)
const twoDaysAgo = new Date(today.getTime() - 2 * 24 * 3600 * 1000)

ok('D-1 上次跑是今天 → 不算漏（不补）', isMissedBeforeToday(ymd(today)) === false, '')
ok('D-2 上次跑是昨天 → 算漏（该补）', isMissedBeforeToday(ymd(yesterday)) === true, '')
ok('D-3 上次跑是前天 → 算漏（该补，只补 1 次）', isMissedBeforeToday(ymd(twoDaysAgo)) === true, '')
ok('D-4 从没跑过 → 算漏（该补）', isMissedBeforeToday('') === true, '')
ok('D-5 日期格式不认识 → 不猜，不补', isMissedBeforeToday('乱七八糟') === false, '')

// 源码层：确认这两个判据真的写进去了（防"测试里自己实现一套，代码没改"）
{
  const src = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')
  ok('D-6 代码里真有 isMissedBeforeToday', /function isMissedBeforeToday/.test(src), '')
  ok('D-7 代码里真有早上 6 点的门槛', /EARLY_CATCHUP_MIN\s*=\s*6\s*\*\s*60/.test(src), '')

  // ⚠️⚠️ 2026-11-29 23:2x 修（变异验证抓出这条是假绿）：
  //   原来只验「代码里有 isMissedBeforeToday(lastRunDate) 这个调用」⇒
  //   把 `missedBefore` 改成恒 false（等于拆掉补漏），它**照样过** ⇒ 测不出真东西。
  //   ⇒ 改成验**整段有效组合**：调用 + 真拿它做判断 + 真返回补跑。
  ok('D-8 补跑分支真的用了它', /isMissedBeforeToday\(lastRunDate\)/.test(src), '')
  ok('D-8b 真的拿它做判断（不是赋了值就不用）',
    /if\s*\(\s*missedBefore\s*&&\s*nowMin\s*>=\s*EARLY_CATCHUP_MIN\s*\)/.test(src), '')
  ok('D-8c 判断成立时真的返回补跑时刻',
    /markCatchupSeen\(t\.id,\s*now\)\s*\n\s*return at/.test(src), '')
  ok('D-8d 没把它写死成 false（拆掉补漏的那种写法）',
    !/const missedBefore = false/.test(src), '')
  ok('D-9 代码注释说明了"不管昨天"这个病根', /完全不管「昨天漏了」/.test(src), '')
}

// A 方案源码层
{
  const src = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')
  ok('A-19 代码里真的创建了对账器', /createReconciler\(/.test(src), '')
  ok('A-20 代码里过期分支用了实时结论（reconSum）', /if \(reconSum\) \{/.test(src), '')
  ok('A-21 返回值里带上了 reconcile 信息给面板', /reconcile: \{/.test(src), '')
  const pkg = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/package.json', 'utf8'))
  ok('A-22 新模块登记进了 files 清单', (pkg.files || []).includes('realtime_reconcile.js'), '')
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
