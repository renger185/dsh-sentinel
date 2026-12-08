/**
 * 哨兵系统 · 全接口体检（2026-10-22 07:35）
 *
 * boss 2026-10-22 00:20 的第一件事：「现有的哨兵功能的话呢，你去做一个测试，
 * 保证它都是正常的，没有什么 bug」
 *
 * 干什么：把插件注册的**每一个接口**都真打一遍，检查
 *   ① 状态码正常（不 500）
 *   ② 返回的是合法 JSON
 *   ③ 该有的字段在（不是空壳）
 *
 * ⚠️ 只打 GET 类、只读接口。**写接口一个都不打**（不能体检把生产数据改了）。
 *    写接口在别的自测里用沙箱跑。
 *
 * 怎么跑：
 *   node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵全接口体检_20261022.mjs" [端口]
 */
const PORT = process.argv[2] || '58955'
const BASE = 'http://127.0.0.1:' + PORT + '/api/sentinel'

/** 要体检的只读接口 + 期望的「该有什么字段」 */
const CHECKS = [
  { path: '/status', must: ['state', 'total'], desc: '总览状态' },
  { path: '/tasks', must: [], desc: 'Windows 任务清单' },
  { path: '/own-tasks', must: ['ok', 'items'], desc: '哨兵任务清单（页签1）' },
  { path: '/models', must: ['items'], desc: '模型清单' },
  { path: '/settings', must: [], desc: '全局设置' },
  { path: '/auto-backup', must: [], desc: '自动备份' },
  { path: '/shutdown', must: [], desc: '定时关机' },
  { path: '/shutdown-tasks', must: [], desc: '关机可绑定的任务' },
  { path: '/day-modes', must: ['modes'], desc: '日期模式六档' },
  { path: '/holiday', must: [], desc: '法定节假日' },
  { path: '/calendar', must: [], desc: '交易日历' },
  { path: '/workspaces', must: [], desc: '工作区清单' },
  { path: '/recycle', must: [], desc: '回收站（页签4）' },
  { path: '/modes', must: [], desc: '模式清单' },
  { path: '/dsh-schedules', must: [], desc: 'DSH 原生任务' },
  { path: '/own-history', must: [], desc: '哨兵历史完成（页签3）' },
  { path: '/history', must: [], desc: '历史完成' },
  { path: '/script-catalog', must: [], desc: '现行脚本目录（页签2）' },
  { path: '/folders', must: [], desc: '目录清单' },
  { path: '/selfcheck', must: [], desc: '自检' },
  { path: '/probe', must: [], desc: '探针' },
  { path: '/limit-rescue', must: ['ok'], desc: '429 限流接力（新）' },
  { path: '/probe-host', must: [], desc: 'Host 能力探针' },
]

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

const results = []
let pass = 0
let fail = 0

function rec(ok, name, detail) {
  results.push({ ok, name, detail: String(detail || '') })
  if (ok) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; console.log('  ❌ ' + name + '　' + (detail || '')) }
}

console.log('══ 哨兵系统 · 全接口体检 ══')
console.log('目标：' + BASE)
console.log('')

for (const c of CHECKS) {
  const url = BASE + c.path
  try {
    const res = await fetch(url, { cache: 'no-store' })
    const text = await res.text()
    if (res.status !== 200) {
      rec(false, c.desc + ' ' + c.path, '状态码 ' + res.status + '　' + text.slice(0, 120))
      continue
    }
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      rec(false, c.desc + ' ' + c.path, '返回的不是 JSON：' + text.slice(0, 120))
      continue
    }
    if (!isPlainObject(body) && !Array.isArray(body)) {
      rec(false, c.desc + ' ' + c.path, '返回结构不是对象/数组')
      continue
    }
    // 该有的字段在不在
    const missing = (c.must || []).filter((k) => !(k in body))
    if (missing.length) {
      rec(false, c.desc + ' ' + c.path, '缺字段：' + missing.join(', '))
      continue
    }
    // 业务 ok:false 也要报出来（接口活着但业务失败）
    if (body.ok === false) {
      rec(false, c.desc + ' ' + c.path, '接口返回 ok:false → ' + String(body.error || '').slice(0, 120))
      continue
    }
    const size = text.length
    rec(true, c.desc + ' ' + c.path, size + ' 字节')
  } catch (e) {
    rec(false, c.desc + ' ' + c.path, '请求失败：' + String(e && e.message ? e.message : e))
  }
}

console.log('')
console.log('── 额外检查：数据是否像真的 ──')
// 哨兵任务数是不是 > 0（空清单说明接口通了但没数据，那是另一回事）
try {
  const r = await fetch(BASE + '/own-tasks', { cache: 'no-store' })
  const j = await r.json()
  const n = (j.items || []).length
  rec(n > 0, '哨兵任务清单里有数据', n + ' 条')
  const withMode = (j.items || []).filter((x) => x.modeText).length
  rec(withMode === n, '每条都有日型说明', withMode + '/' + n)
  const withNext = (j.items || []).filter((x) => x.nextRun).length
  rec(withNext > 0, '有任务带下次运行时刻', withNext + '/' + n)
} catch (e) {
  rec(false, '哨兵任务数据检查', String(e && e.message ? e.message : e))
}

// 日期模式是不是六档
try {
  const r = await fetch(BASE + '/day-modes', { cache: 'no-store' })
  const j = await r.json()
  const ids = (j.modes || []).map((m) => m.id)
  const want = ['daily', 'once', 'trade', 'holiday', 'weekly', 'lunar']
  const miss = want.filter((x) => !ids.includes(x))
  rec(miss.length === 0, '日期模式六档齐全', miss.length ? '缺 ' + miss.join(',') : ids.join(','))
  rec(j.lunarAvailable === true, '农历库可用', String(j.lunarAvailable))
} catch (e) {
  rec(false, '日期模式检查', String(e && e.message ? e.message : e))
}

// 429 接力接口
try {
  const r = await fetch(BASE + '/limit-rescue', { cache: 'no-store' })
  const j = await r.json()
  rec(j.retryMax === 2, '429 接力：两次机会', 'retryMax=' + j.retryMax)
  rec(Array.isArray(j.items), '429 接力：能返回记录结构')
  rec(Array.isArray(j.running), '429 接力：能返回在跑的会话', (j.running || []).length + ' 个')
} catch (e) {
  rec(false, '429 接力检查', String(e && e.message ? e.message : e))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
if (fail > 0) {
  console.log('')
  console.log('── 失败明细 ──')
  results.filter((x) => !x.ok).forEach((x) => console.log('  · ' + x.name + '　' + x.detail))
}
process.exit(fail === 0 ? 0 : 1)
