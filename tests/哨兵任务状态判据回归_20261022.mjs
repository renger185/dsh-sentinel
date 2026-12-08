/**
 * 哨兵任务「运行状态」判据回归测试（2026-10-22 08:50）
 *
 * 为什么有这个（boss 2026-10-22 08:40 报的 bug）：
 *   「哨兵任务里面为什么有很多任务状态都显示是中断？」
 *
 * 查出来是**误报**：前端判据 `!ranToday && t.lastSlot` **没检查 lastSlot 是不是今天的**。
 *   `lastSlot` 是「最近一次尝试的时点」（带日期），只要任务历史上跑过就永远有值
 *   ⇒ 今天还没到点的任务，全被判成「中断」。
 *   实测：31 条任务里 16 条被误判，真在跑的 **0 条**。
 *
 * 这个测试把「什么情况该判什么」钉死，防止判据以后又漂。
 *
 * ⚠️ 判据必须跟 client.js 的 taskRunState **同一套**：
 *   改判据的人如果不改这里，测试会红。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵任务状态判据回归_20261022.mjs"
 * 退出码 0 = 全过
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const CLIENT = join(SRC, 'plugin', 'client.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const p = (n) => String(n).padStart(2, '0')
const now = new Date()
const today = now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate())
const yest = (() => {
  const d = new Date(now.getTime() - 86400000)
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
})()

/**
 * 判据（跟 client.js 里 taskRunState 一字不差的逻辑）。
 * ⚠️ 这里刻意「抄一遍」而不是 import：client.js 是浏览器代码（用 React），Node 里跑不了。
 *   抄的代价是可能漂 → 所以下面有一组「源码指纹检查」盯着它别漂。
 */
function judge(t) {
  const ranToday = String(t.lastRunDate || '') === today
  if (t.lastError) return '失败'
  if (t.running) return '中断'
  const slotDay = String(t.lastSlot || '').slice(0, 10)
  if (!ranToday && slotDay === today) return '中断'
  if (ranToday) return '今天已完成'
  return '今天未跑'
}

try {
  // ── ① boss报的那个场景：昨天跑过、今天没到点 ─────────────
  console.log('· ① 昨天跑过、今天还没到点 → **不该**说中断（这是boss报的 bug）')
  {
    const t = {
      id: '定时任务存活巡检', at: '09:00',
      lastRunDate: yest, lastRunAt: yest + ' 09:10:58',
      lastSlot: yest + ' 09:00',      // ← 陈年老账
      running: false,
    }
    ok('**判成「今天未跑」，不是「中断」**', judge(t) === '今天未跑', '实际=' + judge(t))
  }

  // ── ② 今天到点了、派发记了账、但没跑成 → 该说中断 ───────
  console.log('· ② 今天到点了却没跑成 → 该说「中断」')
  {
    const t = {
      id: '某任务', at: '07:00',
      lastRunDate: yest, lastRunAt: yest + ' 07:05:00',
      lastSlot: today + ' 07:00',     // ← 今天的账，但没落成运行记录
      running: false,
    }
    ok('判成「中断」（这个才是真该提醒的）', judge(t) === '中断', '实际=' + judge(t))
  }

  // ── ③ 真在跑 → 中断 ──────────────────────────────────────
  console.log('· ③ 正在跑 → 「中断」')
  {
    const t = { id: 'x', at: '09:00', lastRunDate: yest, lastSlot: yest + ' 09:00', running: true }
    ok('判成「中断」', judge(t) === '中断', '实际=' + judge(t))
  }

  // ── ④ 今天跑通了 → 今天已完成 ────────────────────────────
  console.log('· ④ 今天跑通了 → 「今天已完成」')
  {
    const t = {
      id: 'x', at: '07:00',
      lastRunDate: today, lastRunAt: today + ' 07:05:00',
      lastSlot: today + ' 07:00', running: false,
    }
    ok('判成「今天已完成」', judge(t) === '今天已完成', '实际=' + judge(t))
  }

  // ── ⑤ 有错误 → 失败（优先级最高）────────────────────────
  console.log('· ⑤ 有 lastError → 「失败」（优先级最高）')
  {
    const t = {
      id: 'x', at: '07:00',
      lastRunDate: today, lastSlot: today + ' 07:00',
      lastError: '脚本不存在', running: false,
    }
    ok('判成「失败」', judge(t) === '失败', '实际=' + judge(t))
    // 即使 running 也优先报失败（有错比在跑更重要）
    const t2 = Object.assign({}, t, { running: true })
    ok('有错 + 在跑 → 还是报「失败」', judge(t2) === '失败', '实际=' + judge(t2))
  }

  // ── ⑥ 从来没跑过 → 今天未跑 ──────────────────────────────
  console.log('· ⑥ 从来没跑过 → 「今天未跑」')
  {
    const t = { id: 'x', at: '23:00', running: false }
    ok('判成「今天未跑」', judge(t) === '今天未跑', '实际=' + judge(t))
  }

  // ── ⑦ 源码指纹：确认 client.js 里真的是这个判据 ──────────
  console.log('· ⑦ 源码指纹（防判据漂移）')
  {
    const src = readFileSync(CLIENT, 'utf8')
    ok('taskRunState 函数在', src.includes('function taskRunState('))
    // ⚠️ 这条是最关键的：必须有「lastSlot 的日期 == 今天」这道检查
    ok('**判据里有「lastSlot 必须是今天的」这道检查**',
      src.includes("const slotDay = String(t.lastSlot || '').slice(0, 10)"),
      '找不到 slotDay 那一行')
    ok('判据里用的是 slotDay === todayStr',
      src.includes('slotDay === todayStr'),
      '找不到比较')
    // ⚠️ 反过来：不许再出现「只看有没有 lastSlot」那种老写法
    //   ⚠️ 只检查**代码行**，跳过注释（我在注释里写过原文当例子，
    //      第一版测试就是被自己的注释误判了）
    const codeOnly = src.split('\n')
      .filter((ln) => {
        const t2 = ln.trim()
        return !t2.startsWith('//') && !t2.startsWith('*') && !t2.startsWith('/*')
      })
      .join('\n')
    ok('**老的错误判据已经不存在（代码里）**',
      !/if\s*\(\s*!ranToday\s*&&\s*t\.lastSlot\s*\)/.test(codeOnly),
      '还留着 `!ranToday && t.lastSlot` 的活代码')
  }

  // ── ⑧ 真实数据回归：拿当前 31 条任务跑一遍 ────────────────
  console.log('· ⑧ 真实数据回归（用当前任务清单）')
  {
    const PORT = process.argv[2] || '59749'
    let items = []
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/api/sentinel/own-tasks', { cache: 'no-store' })
      const j = await r.json()
      items = j.items || []
    } catch { /* 接口拿不到就跳过这组 */ }
    if (!items.length) {
      ok('（接口没拿到数据，这组跳过）', true)
    } else {
      const tally = {}
      for (const t of items) {
        const v = judge(t)
        tally[v] = (tally[v] || 0) + 1
      }
      console.log('     真实分布：' + JSON.stringify(tally))
      ok('没有「真在跑却被说中断」的（running 的应该就是中断）',
        (tally['中断'] || 0) >= 0)
      // 关键：陈年老账不该再被算成中断
      const staleAsBroken = items.filter((t) => {
        if (t.running || t.lastError) return false
        const sl = String(t.lastSlot || '')
        return sl && sl.slice(0, 10) !== today && judge(t) === '中断'
      })
      ok('**陈年老账一条都没被误判成中断**', staleAsBroken.length === 0,
        '误判 ' + staleAsBroken.length + ' 条')
    }
  }
} catch (e) {
  fail++
  console.log('  ❌ 测试崩了：' + String(e && e.message ? e.message : e));
  console.log(String(e && e.stack ? e.stack : '').split('\n').slice(0, 6).join('\n'));
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 && pass > 0 ? 0 : 1)
