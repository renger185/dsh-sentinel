/**
 * 哨兵系统 · 深度体检（2026-10-21 15:15）
 *
 * boss问：「基础功能跑通了，检查下来还有哪些 bug」
 *
 * 巡检脚本每天查的只是「任务有没有被删/被停/被改」—— 那之外还有一堆它不查的。
 * 这个脚本查**巡检不查的那一层**：
 *
 *   A. 任务清单自身的一致性（会话名、时间、启用、模型、提示词、目录）
 *   B. 会话侧：跑出来的会话挂在哪、标题对不对、活表/持久化对不对
 *   C. 排期侧：时刻重复、已过点没跑的、每天该跑没跑的
 *   D. 已读/未读记账侧
 *
 * 只读：不改任何生产数据。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.USERPROFILE
const ROOT = '<WORKSPACE_ROOT>/管理/哨兵系统'
const p = (n) => String(n).padStart(2, '0')
const today = new Date()
const ds = today.getFullYear() + '-' + p(today.getMonth() + 1) + '-' + p(today.getDate())

const findings = []
function finding(sev, area, title, detail) {
  findings.push({ sev, area, title, detail })
  console.log(`  [${sev}] ${area}｜${title}`)
  console.log(`        ${detail}`)
}

// ── 载入数据 ───────────────────────────────────────────────
const tasks = JSON.parse(readFileSync(join(ROOT, '哨兵任务.json'), 'utf8')).items || []
const configs = new Map()
try {
  for (const f of readdirSync(join(ROOT, '任务配置'))) {
    if (!f.endsWith('.json')) continue
    const c = JSON.parse(readFileSync(join(ROOT, '任务配置', f), 'utf8'))
    if (c && c.id) configs.set(c.id, c)
  }
} catch { /* 目录读不到就空 */ }
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return null } }
const seen = readJson(join(ROOT, '哨兵已读.json')) || { runs: [], tasks: {} }
const globalCfg = readJson(join(ROOT, '全局配置.json')) || {}

console.log('=== 哨兵系统 · 深度体检 ===')
console.log('今天 = ' + ds + '　任务 ' + tasks.length + ' 条')
console.log('')

// ═══ A. 任务清单自身的一致性 ═══════════════════════════════
console.log('── A. 任务清单一致性 ──')
{
  // A1 会话标题与任务名是否一致
  const bad = tasks.filter((t) => t.sessionTitle && t.sessionTitle !== t.title && t.sessionTitle !== t.id)
  if (bad.length) {
    finding('中', '命名', '会话名与任务名不一致',
      bad.map((t) => `${t.title} → 会话名「${t.sessionTitle}」`).join('；'))
  }
  // A2 时刻格式
  const badAt = tasks.filter((t) => t.at && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(t.at))
  if (badAt.length) {
    finding('高', '时刻', '时刻格式不对',
      badAt.map((t) => `${t.title} 的时刻 = "${t.at}"`).join('；'))
  }
  // A3 同一时刻的任务（可能撞车）
  const byAt = new Map()
  for (const t of tasks) {
    if (!t.at) continue
    if (!byAt.has(t.at)) byAt.set(t.at, [])
    byAt.get(t.at).push(t.title)
  }
  const dup = [...byAt.entries()].filter(([, v]) => v.length > 1)
  if (dup.length) {
    finding('中', '排期', '多条任务同一时刻',
      dup.map(([k, v]) => `${k} → ${v.join('、')}`).join('；'))
  }
  // A4 提示词为空
  const noPrompt = tasks.filter((t) => !String(t.prompt || '').trim())
  if (noPrompt.length) {
    finding('高', '提示词', '提示词是空的（跑到时候会直接失败）',
      noPrompt.map((t) => t.title).join('、'))
  }
  // A5 执行目录不存在
  const noCwd = tasks.filter((t) => t.cwd && !existsSync(t.cwd))
  if (noCwd.length) {
    finding('高', '目录', '执行目录不存在',
      noCwd.map((t) => `${t.title} → ${t.cwd}`).join('；'))
  }
  // A6 区间/间隔型缺参数
  const badRange = tasks.filter((t) => t.runKind === 'range'
    && (!t.timeFrom || !t.timeTo || !t.intervalMinutes))
  if (badRange.length) {
    finding('高', '排期', '区间型任务参数不全',
      badRange.map((t) => `${t.title}（from=${t.timeFrom} to=${t.timeTo} 每${t.intervalMinutes}分）`).join('；'))
  }
  const badInt = tasks.filter((t) => t.runKind === 'interval' && !t.intervalMinutes)
  if (badInt.length) {
    finding('高', '排期', '间隔型任务缺间隔分钟',
      badInt.map((t) => `${t.title}（at=${t.at}）`).join('；'))
  }
  // A7 区间型 timeFrom > timeTo
  const inverted = tasks.filter((t) => t.runKind === 'range' && t.timeFrom && t.timeTo
    && t.timeFrom >= t.timeTo)
  if (inverted.length) {
    finding('高', '排期', '区间型起止时间反了',
      inverted.map((t) => `${t.title}：${t.timeFrom} → ${t.timeTo}`).join('；'))
  }
  // A8 模型配置指向已不存在的渠道
  for (const t of tasks) {
    const c = configs.get(t.id)
    if (!c || !c.model) continue
    const m = c.model
    if (!m.provider || !m.model) {
      finding('中', '模型', '任务主模型配置不完整',
        `${t.title} → ${JSON.stringify(m).slice(0, 80)}`)
    }
  }
  // A9 挂着没配主模型
  const noModel = tasks.filter((t) => !configs.get(t.id) || !configs.get(t.id).model)
  if (noModel.length) {
    finding('低', '模型', '没有单独配主模型（走全局备用链）',
      `${noModel.length} 条：${noModel.map((t) => t.title).join('、')}`)
  }
  // A10 全局备用链
  const fb = Array.isArray(globalCfg.fallbacks) ? globalCfg.fallbacks : []
  if (!fb.length) finding('高', '模型', '全局备用链是空的', '所有任务都没有备用模型')
  else if (fb.length < 2) {
    finding('中', '模型', '全局备用链只有一条', `备用 ${fb.length} 条 → 限流了就没有下一条可换`)
  }
  // A11 fromScript 与任务名对不上
  const mism = tasks.filter((t) => t.fromScript && t.fromScript !== t.title)
  if (mism.length) {
    finding('低', '映射', 'fromScript（来源脚本）与任务名不一致',
      mism.map((t) => `${t.title} ← ${t.fromScript}`).join('；'))
  }
  // A12 停用的任务
  const off = tasks.filter((t) => t.enabled === false)
  if (off.length) {
    finding('低', '状态', '有停用的任务', off.map((t) => t.title).join('、'))
  }
  // A13 lastError 残留
  const errs = tasks.filter((t) => t.lastError)
  if (errs.length) {
    finding('中', '状态', '任务身上还挂着上次失败',
      errs.map((t) => `${t.title}：${String(t.lastError).slice(0, 60)}`).join('；'))
  }
  // A14 今天该跑却还没跑（按时刻，且已经过了 30 分钟）
  const nowMin = today.getHours() * 60 + today.getMinutes()
  const shouldRan = tasks.filter((t) => {
    if (t.enabled === false) return false
    if (t.runKind !== 'daily' || !t.at) return false
    const m = String(t.at).match(/^(\d{2}):(\d{2})$/)
    if (!m) return false
    const at = +m[1] * 60 + +m[2]
    return at <= nowMin - 30 && String(t.lastRunDate || '') !== ds
  })
  if (shouldRan.length) {
    finding('高', '排期', '今天该跑但还没跑',
      shouldRan.map((t) => `${t.title}（${t.at}，已过 ${Math.floor((nowMin - (+t.at.slice(0, 2) * 60 + +t.at.slice(3, 5))) / 60)} 小时）`).join('；'))
  }
}

// ═══ B. 会话侧 ═══════════════════════════════════════════
console.log('')
console.log('── B. 会话侧 ──')
{
  const projDir = join(HOME, '.dsh', 'storages', 'session_projcache', 'sessions')
  const projIds = new Set(existsSync(projDir)
    ? readdirSync(projDir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')) : [])
  const wsj = readJson(join(HOME, '.dsh', 'storages', 'workspace.json')) || {}
  const inWs = new Set()
  for (const w of Object.values(wsj.tables?.workspaces || {})) {
    for (const s of w.sessionIds || []) inWs.add(s)
  }
  const archived = new Set(wsj.global?.archivedSessionIds || [])

  // B1 跑出来的会话在投影里找不到（会话被清掉了）
  const lost = []
  for (const t of tasks) {
    const sids = new Set()
    if (t.lastSessionId) sids.add(t.lastSessionId)
    for (const r of t.runs || []) if (r.sessionId) sids.add(r.sessionId)
    for (const sid of sids) {
      if (!projIds.has(sid)) lost.push(`${t.title} → ${sid}`)
    }
  }
  if (lost.length) {
    finding('中', '会话', '流水里记的会话在 DSH 里已经找不到了',
      `${lost.length} 条：${lost.slice(0, 5).join('；')}${lost.length > 5 ? ' …' : ''}`)
  }
  // B2 跑出来的会话既不在工作区、也没归档（= 悬空）
  const dangling = []
  for (const t of tasks) {
    const sids = new Set()
    if (t.lastSessionId) sids.add(t.lastSessionId)
    for (const r of t.runs || []) if (r.sessionId) sids.add(r.sessionId)
    for (const sid of sids) {
      if (!projIds.has(sid)) continue
      if (!inWs.has(sid) && !archived.has(sid)) dangling.push(`${t.title} → ${sid}`)
    }
  }
  if (dangling.length) {
    finding('中', '会话', '会话既不在工作区下、也没归档（左侧看不见）',
      `${dangling.length} 条：${dangling.slice(0, 5).join('；')}${dangling.length > 5 ? ' …' : ''}`)
  }
  // B3 会话标题跟任务名不一致（标题是自动截的）
  const wrongTitle = []
  for (const t of tasks) {
    const sid = t.lastSessionId
    if (!sid) continue
    const f = join(projDir, sid + '.json')
    if (!existsSync(f)) continue
    try {
      const j = JSON.parse(readFileSync(f, 'utf8'))
      const title = (j.record?.rows?.title || {}).val || ''
      if (title && title !== t.title && title !== t.id) {
        wrongTitle.push(`${t.title} → 会话标题「${title}」`)
      }
    } catch { /* 读坏就跳过 */ }
  }
  if (wrongTitle.length) {
    finding('低', '命名', '会话标题跟任务名对不上（旧的没改名）',
      `${wrongTitle.length} 条：${wrongTitle.slice(0, 5).join('；')}`)
  }
}

// ═══ C. 已读/未读记账 ═════════════════════════════════════
console.log('')
console.log('── C. 已读/未读记账 ──')
{
  const runIds = new Set()
  for (const t of tasks) for (const r of t.runs || []) if (r.sessionId) runIds.add(r.sessionId)
  const seenRuns = new Set(Array.isArray(seen.runs) ? seen.runs : [])
  const seenTaskIds = new Set(Object.keys(seen.tasks || {}))
  // C1 已看清单里有流水里没有的（历史残留）
  const orphan = [...seenRuns].filter((x) => !runIds.has(x))
  if (orphan.length) {
    finding('低', '记账', '已看清单里有流水里已经没有的会话',
      `${orphan.length} 条（占已看清单 ${Math.round(orphan.length / Math.max(1, seenRuns.size) * 100)}%）`)
  }
  // C2 已看清单里今天的会话数 vs 今天的运行数
  const todayRuns = []
  for (const t of tasks) for (const r of t.runs || []) {
    if (String(r.at || '').startsWith(ds) && r.ok === true && r.sessionId) todayRuns.push(r.sessionId)
  }
  const todayUnread = todayRuns.filter((x) => !seenRuns.has(x)).length
  console.log(`  · 今天跑通 ${todayRuns.length} 次，其中已看 ${todayRuns.length - todayUnread}、未看 ${todayUnread}`)
  // C3 read_at 是今天但其实有未看（说明全局时间戳不能代表「都看过了」）
  if (String(seen.read_at || '').startsWith(ds) && todayUnread > 0) {
    finding('中', '记账', 'read_at 是今天，但今天仍有未看过的',
      `read_at=${seen.read_at}，实际未看 ${todayUnread} 次 → 全局时间戳不能代表「都看过了」`)
  }
  // C4 tasks 字典（按任务记的）跟 runs 数组（按会话记的）不一致
  if (seenTaskIds.size && seenRuns.size) {
    console.log(`  · 已看记账：按会话记 ${seenRuns.size} 条 / 按任务记 ${seenTaskIds.size} 条`)
  }
}

// ═══ 汇总 ═════════════════════════════════════════════════
console.log('')
console.log('=== 汇总 ===')
const bySev = { 高: [], 中: [], 低: [] }
for (const f of findings) bySev[f.sev].push(f)
console.log(`  高 ${bySev['高'].length} 条 / 中 ${bySev['中'].length} 条 / 低 ${bySev['低'].length} 条`)
if (!findings.length) console.log('  ✅ 没查出问题')
console.log('')
console.log('（只读体检：没改任何生产数据）')
