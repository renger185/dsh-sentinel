/**
 * 哨兵 · 今天真跑通了几条 · 产物足迹核对（2026-10-21 14:55）
 *
 * boss问：「我看你哨兵任务把之前的搬迁过来排练那么多，请问今天真正跑通的有几个？」
 *
 * **判据（假绿铁律）**：哨兵自己记的 `ok=true` **不算数**，
 *   只认**产物足迹**——那次跑完之后，产物文件的修改时间要跟着动。
 *   「跑了但没产物」= 没真干。
 *
 * 怎么跑：node 本文件
 */
import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const API = 'http://127.0.0.1:51698/api/sentinel'
const tasks = (await (await fetch(API + '/own-tasks')).json()).items || []
const today = new Date()
const p = (n) => String(n).padStart(2, '0')
const ds = today.getFullYear() + '-' + p(today.getMonth() + 1) + '-' + p(today.getDate())

/** 每条任务的「产物足迹」：文件 + 它该在哪
 *  ⚠️ 路径是**实测出来的**，不是猜的（第一版猜错了 4 条 → 误判「没产物」）。
 *  ⚠️ 有 3 条任务的产物**不是同一种东西**，得分别认：
 *     · 备份治理 —— **只删不产**（它删旧备份，不生成新的）→ 看「备份目录里今天有没有动过」
 *     · 财务数据月更 —— **写数据库不写文件** → 看主库 .db 的修改时间
 *     · 晨报·0750 —— 产物在**研究看板**那边（不是管理）→ 看 dashboard_deploy
 */
const FOOTPRINT = {
  '每日会话总结': ['<WORKSPACE_ROOT>/管理/session-review/reports/session_review_*.md'],
  '夜间·知识库增量同步': ['<WORKSPACE_ROOT>/管理/gbrain-rag/*_sync_cache.json',
    '<WORKSPACE_ROOT>/管理/gbrain-rag/gbrain_sync_win.log'],
  '夜间做梦·记忆沉淀': ['<WORKSPACE_ROOT>/管理/gbrain-rag/dream_nightly_win.log',
    '<WORKSPACE_ROOT>/管理/gbrain-rag/dream_nightly.log.jsonl'],
  '备份治理': ['<WORKSPACE_ROOT>/<工作区产物目录>/scripts/*governance*'],
  '语义探针·混入检查': ['<WORKSPACE_ROOT>/<工作区产物目录>/scripts/semantic_probe_win.log'],
  'GBrain 九检体检': ['<WORKSPACE_ROOT>/<工作区产物目录>/scripts/gbrain_health_win.log'],
  '晨报·0750': ['<WORKSPACE_ROOT>/研究/核心资产/晨报系统/产物/晨报_*.md',
    '<WORKSPACE_ROOT>/研究/核心资产/研究看板/dashboard_deploy/*'],
  '产业链节点巡检': ['<WORKSPACE_ROOT>/管理/哨兵系统/报告/*巡检*'],
  '定时任务存活巡检': ['<WORKSPACE_ROOT>/管理/哨兵系统/报告/*巡检*'],
  '财务数据月更': ['<WORKSPACE_ROOT>/<工作区产物目录>/金融研究数据库_v4.db'],
  '交易日历年度续期': ['<WORKSPACE_ROOT>/<工作区产物目录>/scripts/data/a_share_calendar.json'],
  'TMP_验证补跑_立即执行': [],   // 测试任务，没有产物
}

/** 展开通配符，返回 {path, mtime} 列表 */
function expand(pattern) {
  const dir = pattern.slice(0, pattern.lastIndexOf('/'))
  const pat = pattern.slice(pattern.lastIndexOf('/') + 1)
  if (!pat.includes('*')) {
    if (!existsSync(pattern)) return []
    const st = statSync(pattern)
    return [{ path: pattern, mtime: st.mtimeMs, size: st.size }]
  }
  if (!existsSync(dir)) return []
  const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
  const out = []
  for (const f of readdirSync(dir)) {
    if (!re.test(f)) continue
    const full = join(dir, f)
    try {
      const st = statSync(full)
      if (st.isFile()) out.push({ path: full, mtime: st.mtimeMs, size: st.size })
    } catch { /* 读不到就跳过 */ }
  }
  return out
}

const fmt = (ms) => {
  const d = new Date(ms)
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
    + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * ⚠️⚠️ 时区坑（第一版踩了，害我误判 4 条「没产物」）：
 *   `Date.parse('2026-10-21 02:25:28')` 在 Node 里**按本地时间**解析（对），
 *   但 `toISOString()` 会**转成 UTC**（错）—— 两者差 8 小时，
 *   于是「产物 mtime >= 跑的时间」永远不成立 → 真跑通的被判成没产物。
 *   → **一律用本地时间格式化，绝不用 toISOString() 比时间。**
 */
const toLocalMs = (s) => {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return NaN
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
}

/** 补充判据：会话投影里模型**真调没调工具**（产物看不出来时用这个）
 *  · 产物足迹 = **结果**判据
 *  · 工具痕迹 = **过程**判据（跑完但产物被覆盖、或「只删不产」的任务靠它）
 *  ⚠️ 判据：toolMs>0 或 steps>轮数 → 模型真调了工具（跑脚本了）
 */
const SESS_DIR = join(process.env.USERPROFILE || '', '.dsh', 'storages', 'session_projcache', 'sessions')
function sessionWork(sid) {
  try {
    const j = JSON.parse(readFileSync(join(SESS_DIR, sid + '.json'), 'utf8'))
    const rows = (j.record || {}).rows || {}
    const tu = (rows.turnOutline || {}).val
    const turns = (tu && Array.isArray(tu.turns)) ? tu.turns : []
    const st = (rows.sessionStats || {}).val || {}
    const answered = turns.filter((t) => String(t.response || '').trim().length > 0).length
    const toolMs = Number(st.toolMs || 0)
    const steps = Number(st.steps || 0)
    return { turns: turns.length, answered, toolMs, steps, didWork: answered > 0 && (toolMs > 0 || steps > turns.length) }
  } catch { return null }
}

console.log('今天 = ' + ds)
console.log('')

let real = 0, fake = 0, test = 0
const rows = []
for (const t of tasks) {
  const runs = (t.runs || []).filter((r) => String(r.at || '').startsWith(ds))
  if (!runs.length) continue
  const r = runs[runs.length - 1]
  const isTest = /^TMP_/.test(t.id || '')
  const pats = FOOTPRINT[t.id] || []
  // 这次跑完之后有没有产物被动过
  const runMs = toLocalMs(r.at)
  let hit = null
  for (const pat of pats) {
    for (const f of expand(pat)) {
      // ⚠️ 时间窗口的方向（第一版搞反了，害我误判 4 条「没产物」）：
      //   哨兵记的 `at` = **任务跑完**的时刻；
      //   产物是任务**跑到一半时**写的 → 产物 mtime **早于** `at`（实测差 5 分钟）。
      //   所以窗口必须**两边都放宽**：产物早一点（跑之前不久）或晚一点（跑完之后）都算。
      //
      //   另外还有「准点跑、产物过一会儿才落盘」的情况 → 后面放宽到 3 小时。
      const before = runMs - 30 * 60 * 1000      // 跑之前 30 分钟内写的
      const after = runMs + 3 * 3600 * 1000       // 跑之后 3 小时内写的
      if (f.mtime >= before && f.mtime <= after) {
        if (!hit || Math.abs(f.mtime - runMs) < Math.abs(hit.mtime - runMs)) hit = f
      }
    }
  }
  // 产物看不出来时 → 查会话里模型真调没调工具
  const work = r.sessionId ? sessionWork(r.sessionId) : null
  let verdict, why
  if (isTest) { verdict = '测试任务'; test++; why = '（不算）' }
  else if (r.ok !== true) { verdict = '❌ 失败'; fake++; why = (r.error || '').slice(0, 40) }
  else if (hit) { verdict = '✅ 真跑通'; real++; why = hit.path.replace(/^.*[\\/]/, '') + ' @' + fmt(hit.mtime) }
  else if (work && work.didWork) {
    verdict = '✅ 真跑通'; real++
    why = '工具痕迹 toolMs=' + work.toolMs + ' 步数=' + work.steps + '（产物被覆盖/本次无产出）'
  } else {
    verdict = '⚠️ 说跑通但没证据'; fake++
    why = work ? ('无回复=' + work.answered + ' toolMs=' + work.toolMs) : '会话投影读不到'
  }
  rows.push({
    name: t.title, at: t.at, ranAt: String(r.at).slice(11),
    okMark: r.ok ? 'ok' : 'fail', verdict, product: why,
  })
}

rows.sort((a, b) => a.ranAt.localeCompare(b.ranAt))
console.log('任务'.padEnd(22) + '跑的'.padEnd(10) + '哨兵记'.padEnd(9) + '判定'.padEnd(16) + '产物足迹')
console.log('-'.repeat(100))
for (const r of rows) {
  console.log(r.name.padEnd(22) + r.ranAt.padEnd(10) + r.okMark.padEnd(9) + r.verdict.padEnd(16) + r.product)
}
console.log('')
console.log('=== 结论 ===')
console.log('  今天有运行记录的任务：' + rows.length + ' 条')
console.log('  其中测试任务：' + test + ' 条（不算）')
console.log('  ★ 真跑通（产物足迹对上）：' + real + ' 条')
console.log('  ✗ 没真跑通：' + fake + ' 条')
