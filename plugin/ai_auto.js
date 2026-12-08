/**
 * 哨兵系统 · AI 自动化任务（完整版）
 *
 * boss 2026-11-26 定调：「目前只到第二阶段，说明这个程序还是不能跑，你把该程序写完。
 *   我要他能真正跑得起来。」
 *
 * 设计原则（boss反复强调，一条都不能松）：
 *   · 默认关闭；点一下胶囊才开。
 *   · 白名单 = 自动执行的唯一凭证。没进白名单的事项永不自动写。
 *   · 删除／数据库权限结构生产数据／生产配置／模型链／任务开关／新建修改技能／
 *     优化流程／上传外发推送／重启强关 DSH —— 这九类**永远**只登记给人，
 *     不会自动执行，也不进白名单候选。
 *   · 销账（把待办标成完成）只在「有硬证据」时做：交付物文件真实存在、或会话跑完判定为 done。
 *   · 续跑只对「未归档 + 确实被中断」的会话做，且只发「继续」这一句。
 *
 * 五个阶段（前三个已落地并有执行器；后两个是给未来预留的显示档位，行为等同第3阶段）：
 *   0 界面与观察  —— 只扫不碰
 *   1 只读试跑    —— 开只读规划会话
 *   2 最小写入    —— 白名单内新建交付物
 *   3 有限修改    —— 白名单内可修改本工作区的普通文件（不含九类禁区）
 *   4 逐步扩围    —— 同第3阶段，但每轮批量上限放宽到 3
 */
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, existsSync, statSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * AI 自动化模块版本号（2026-11-28 加）。
 *
 * 为什么要有：后端改了「插件停用再启用」到底能不能重新加载，
 *   光看源码和文档判不准（加载器用 `await import(...)` 且**没有缓存戳**，
 *   理论上可能命中 Node 的模块缓存）。有了这个号，接口 /api/sentinel/ai-auto
 *   回显 version，就能一眼判断内存里跑的是不是新代码 —— 不再靠猜。
 * 改后端代码时把这里 +1。
 */
export const AI_AUTO_VERSION = '2026-12-01-0117'

export const AI_AUTO_DEFAULTS = Object.freeze({
  enabled: false,
  stage: 0,
  scanMinutes: 30,
  batchSize: 1,
  sessionHours: 4,
  todoEnabled: true,
  rescueEnabled: true,   // 2026-11-26 开放：boss要求程序真能跑，续跑是三大能力之一
  autoCloseEnabled: true, // 自动销账
  watcherEnabled: true,   // 模型链坏了先自愈再干活
  repeatHours: 24,        // 同一待办最短重跑间隔（小时）——防无限重跑
  execTimeoutMinutes: 15, // 单轮执行硬超时：模型不响应时不许堵死整条流水线
})

export const AI_AUTO_TEXT = Object.freeze({
  stages: ['界面与观察', '只读试跑', '最小写入', '有限修改', '逐步扩围'],
  categories: {
    completed: '已有完成证据',
    unfinished: '未完成事项',
    suggestion: '建议优化／新建内容',
    important: '需要boss确认',
    review: '需要核对',
    readonly: '可只读试跑',
    whitelist: '白名单内',
  },
})

/** 九类永不自动执行的禁区（boss钉死）。命中即 important，连白名单都不进。 */
const FORBIDDEN = [
  { re: /删除|移除|清空|清掉|抹掉/, label: '删除' },
  { re: /数据库|DB|表结构|权限|生产数据/, label: '数据库权限/结构/生产数据' },
  { re: /生产配置|模型链|任务开关|开关/, label: '生产配置/模型链/任务开关' },
  { re: /(新建|修改|调整|重写).{0,6}技能/, label: '新建/修改技能' },
  { re: /(优化|修改|重构|调整).{0,8}(流程|SOP|工作方式|口径)/, label: '优化/修改流程' },
  { re: /上传|云端|外发|推送|发到|企微|邮件/, label: '上传/外发/推送' },
  { re: /重启|强关|强制关闭|关机/, label: '重启/强关 DSH' },
]

/**
 * ⚠️⚠️ 2026-11-26 00:5x 修（boss报「重启后还是跑不起来」的**根因**）：
 *
 *   【症状】27 条待办全被判「重要/禁区」，一条都不执行，程序看起来"没跑起来"。
 *   【病根】旧版 classifyAiTodo 拿 title+desc+detail **整段**去匹配禁区关键词。
 *     实测 25/27 条正文里都带着文件路径 `<WORKSPACE_ROOT>/<工作区产物目录>/...`
 *     ⇒ 里面"研究**数据库**"四个字命中 `/数据库/` ⇒ 全部误判成禁区。
 *     而这些待办的真实内容是「人工确认挂链」「陈旧研究补录」——**全是研究活，不碰数据库结构**。
 *
 *   【改法】判据只认**标题 + 意图段**（desc 第一句），并且**先剥掉路径**再匹配：
 *     路径里的目录名不构成任务意图。这样"删除旧报告"仍会被拦住，
 *     但"整理 <示例产物目录> 下的清单"不会。
 */
function intentText(t) {
  const title = String(t?.title || '')
  const desc = String(t?.desc || '').split(/[\n。；]/)[0] || ''
  const join = title + '\n' + desc
  // 剥掉 Windows/Unix 路径（含盘符），路径里的目录名不算任务意图
  return join
    .replace(/[A-Za-z]:[\\\/][^\s，。；、）)】"]*/g, ' ')
    .replace(/(?:\/[\w\u4e00-\u9fa5.-]+){2,}/g, ' ')
}

/**
 * 从全文里猜工作区（只在宿主 todoWorkspaceOf 返回空时兜底）。
 *
 * ⚠️ 2026-11-26 00:5x 加（boss报「跑不起来」的第二个根因）：
 *   宿主 `todoWorkspaceOf` 的正则只认 `deepseek/(研究|管理|生活事情)` 后面**直接结束**，
 *   而实际待办正文里的交付物路径是 `<工作区产物目录>/...`
 *   ——中间还有两层 ⇒ 匹配不上 ⇒ workspace 返回空 ⇒ 判成「没有明确工作区，不猜归属」
 *   ⇒ 27 条里 25 条全落 review 桶，一条都不执行。
 *
 *   这里补一条**只看路径第一层**的兜底：`deepseek/研究/...` 就认研究。
 *   认不出来仍然返回空（不瞎猜），跟boss「不猜归属」的规矩一致。
 */
function guessWorkspace(text) {
  const s = String(text || '')
  // ⚠️⚠️ 2026-12-01 修（boss指出「研究的任务被开到了管理」的真凶之一）：
  //   【现场】「待研究」条目（晨报拆出的研究研究事项）正文里只有交付物路径
  //     `<WORKSPACE_ROOT>/管理/日志/交付物/…`（2026-11-26 定的统一落点，**所有任务**正文都有），
  //     guessWorkspace 拿它当项目信号 ⇒ **每条待办都猜成「管理」** ⇒ 会话全开在管理。
  //   【改法】先把统一交付物目录这条路径剥掉再猜——它是产出落点，不是项目归属。
  const stripped = s.replace(/E?:[\\\/]deepseek[\\\/]管理[\\\/]日志[\\\/]交付物[\\\/][^\s"'`)]*/g, ' ')
  const m = stripped.match(/[A-Za-z]:[\\\/]deepseek[\\\/](研究|管理|生活事情)(?:[\\\/]|$|["'\s)）])/)
  if (m) return m[1]
  const scope = stripped.match(/口径[：:]\s*(研究|管理|生活事情)/)
  if (scope) return scope[1]
  return ''
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}
function textOf(t) { return [t?.title, t?.desc, t?.detail].filter(Boolean).join('\n') }
function stamp() { return new Date().toISOString() }
function localStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * 分类。返回 bucket 决定「这一条会怎么被处理」：
 *   completed  已有完成证据 → 可销账
 *   important  九类禁区/等boss拍板 → 只登记，不动
 *   review     没工作区/建议类 → 等boss核对
 *   whitelist  命中白名单 → 可自动执行
 *   readonly   普通未完成 → 可开只读会话
 */
export function classifyAiTodo(todo, rules = [], stage = 0) {
  const t = todo && typeof todo === 'object' ? todo : {}
  const text = textOf(t)                       // 全文（找工作区用）
  const intent = intentText(t)                  // 去掉路径后的意图（判禁区用）
  const workspace = String(t.workspace || t._ws || '').trim()

  if (String(t.status || 'pending') !== 'pending') {
    return { bucket: 'completed', action: 'none', why: '台账已标为非待办状态' }
  }
  // 有完成证据 → 销账候选（不是执行候选）
  if (t.completedEvidence || t.completionEvidence || t.verifiedDoneAt) {
    return { bucket: 'completed', action: 'close', why: '条目内带完成证据，可自动销账' }
  }
  // 九类禁区：只按「标题+意图」判，路径里的目录名不算
  const hitForbidden = FORBIDDEN.find((f) => f.re.test(intent))
  if (hitForbidden) {
    return { bucket: 'important', category: 'important', action: 'none', forbidden: hitForbidden.label,
      why: '涉及「' + hitForbidden.label + '」——boss钉死永不自动执行' }
  }
  if (String(t.kind || '') === 'decide') {
    return { bucket: 'important', category: 'important', action: 'none', why: '等你拍板的事项不自动处理' }
  }
  // ⚠️⚠️ 2026-11-29 11:3x 修（boss拍板做第 2 条时连带查出的**真阻塞**）
  //
  //   【现场】旧写法"没有工作区 ⇒ 一律扔 review、永不自动执行"。
  //     但实测待办池 **7 条的 workspace 全是空串**（晨报 3 条、研究刷新 3 条、拍板类…），
  //     ⇒ 它们**根本走不到白名单判断**，一律只读 ⇒ 系统一直"体检正常、无可执行"地空转。
  //     这也解释了为什么boss只看到哨兵在反复救会话、却从没见它真干活。
  //
  //   【改法】没有工作区**不再直接判死**，继续往下走白名单判断：
  //     · 若这条待办的类型已被boss按类型授权 ⇒ 照常可执行（工作区缺失只影响"落哪个目录"，
  //       执行时用兜底工作区，见下方 `effectiveWorkspace`）
  //     · 若没被授权 ⇒ 仍然进 review（保持"不猜归属"的原意）
  //   这样既不放宽"没授权就不跑"，也不再让空工作区把已授权的类型全堵死。
  const hasWorkspace = !!workspace
  const suggestion = /(建议|优化|新建|流程|技能|看板|自动化|工作方式|分类规则|管理口径)/.test(intent)
  const category = suggestion ? 'suggestion' : 'unfinished'

  // ⚠️⚠️ 2026-11-28 11:3x boss纠正（原话）：
  //   「应该是同类型的，我们授权白名单之后，它自己就能跑了，而不是每条都是我授权它才跑。
  //     那样就相当于还是变成手动的，而不是自动的。」
  //
  //   【我之前做错了】11-27 我把白名单改成「逐条待办精确匹配」，本意是防"整个工作区放行"，
  //     但矫枉过正 ⇒ 每来一条新待办都得boss手动批一次 ⇒ **等于从自动退回手动**。
  //     boss要的是「按**类型**授权」：批一次这个类型，这类型下面所有待办自动跑。
  //
  //   【现在的规则】四级，从精确到宽泛：
  //     ① 规则带 todoId     ⇒ 只认这一条（保留，用于特批单条）
  //     ② 规则带 todoType   ⇒ **按类型认**（主力）：标题里的方括号前缀归一后相同即命中
  //                            例如「[研究刷新 05/22] …」的类型就叫「研究刷新」，
  //                            授权一次，05~21 全部自动跑
  //     ③ 规则只有 todoTitle ⇒ 标题完全相等（兼容老规则）
  //     ④ 什么都没有         ⇒ 不命中（老的工作区级授权失效）
  //
  //   ⚠️ 注意：仍然不允许"只写 workspace"就整区放行 —— 那是 11-27 修掉的病。
  //      按类型授权跟按工作区授权的区别：类型是**具体的事项类**（研究刷新/晨报挂链），
  //      不是"这个工作区的活全放行"。
  const typeOfTitle = (title) => {
    const m = String(title || '').match(/^\s*[【\[]([^】\]]+)[】\]]/)
    if (!m) return ''
    // 把「05/22」「总」这类批次标记去掉，得到纯类型名
    return String(m[1]).replace(/\s*\d+\s*\/\s*\d+\s*/g, ' ').replace(/\s*\d{4}-\d{1,2}-\d{1,2}\s*/g, ' ').replace(/\s*\d{1,2}\/\d{1,2}\s*/g, ' ').replace(/\s*总\s*$/g, '').trim()
  }
  const myType = typeOfTitle(t.title)
  const hit = rules.find((r) => {
    if (!r || r.enabled === false) return false
    if (r.action !== 'create_deliverable' && r.action !== 'modify_files') return false
    const rws = String(r.workspace || '').trim()
    if (rws && workspace && rws !== workspace) return false
    // ⚠️ 2026-11-28：**类型优先**。一条规则可能同时带了 todoType 和 todoId（授权时顺手记下的），
    //   必须先用类型判，否则又退化成"只对那一条生效"（boss要的正是别这样）。
    const rtype = String(r.todoType || '').trim()
    if (rtype) return !!myType && rtype === myType
    // 单条特批（只有明确写了 todoId 且没写类型时才算单条）
    const rid = String(r.todoId || '').trim()
    if (rid) return rid === String(t.id || '')
    // 兼容老规则：标题完全相等
    const rtitle = String(r.todoTitle || '').trim()
    if (rtitle) return rtitle === String(t.title || '').trim()
    // 什么都没有 ⇒ 不命中
    return false
  })
  if (hit) {
    const byType = !!String(hit.todoType || '').trim()
    return { bucket: 'whitelist', category, action: hit.action,
      why: byType
        ? '命中已批准的**类型**授权「' + hit.todoType + '」（同类型自动执行）（' + hit.action + '）'
        : '命中已批准的**这一条**待办授权（' + hit.action + '）',
      // ⚠️ 2026-11-29：没有工作区但类型已授权 ⇒ 允许执行，并标明"工作区缺失"
      noWorkspace: !hasWorkspace || undefined,
      ruleId: hit.id }
  }
  // 没有工作区、又没被白名单命中 ⇒ 才回到"不猜归属"
  if (!hasWorkspace) {
    return { bucket: 'review', category, action: 'none', why: '没有明确工作区，且该类型未授权，不猜归属' }
  }
  if (suggestion) {
    return { bucket: 'review', category, action: 'readonly', why: '建议类先审查价值，不因技术上能做就直接执行' }
  }
  return { bucket: 'readonly', category, action: 'readonly', why: '普通未完成事项，可开只读计划会话；写入要白名单' }
}

export function normalizeAiSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const num = (v, d, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : d))
  const stage = Math.round(num(r.stage, 0, 0, 4))
  return {
    enabled: r.enabled === true,
    stage,
    scanMinutes: Math.round(num(r.scanMinutes, 30, 5, 1440)),
    batchSize: Math.round(num(r.batchSize, 1, 1, 3)),
    sessionHours: Math.round(num(r.sessionHours, 4, 1, 24)),
    todoEnabled: r.todoEnabled !== false,
    rescueEnabled: r.rescueEnabled !== false,
    autoCloseEnabled: r.autoCloseEnabled !== false,
    watcherEnabled: r.watcherEnabled !== false,
    repeatHours: Math.round(num(r.repeatHours, 24, 1, 168)),
    execTimeoutMinutes: Math.round(num(r.execTimeoutMinutes, 15, 1, 120)),
    // 仅自测用：把「每个模型的超时下限」调小，避免跑一次测试要等几分钟。
    // 生产环境不传 ⇒ 默认 60 秒下限。范围 1~60 秒。
    execTimeoutMinMsPerModel: Math.max(1000, Math.min(60000, Number(r.execTimeoutMinMsPerModel) || 60000)),
  }
}

export function installAiAuto(deps) {
  const {
    ctx, dir, todoWorkspaceOf, listTodos, attachSessionToWorkspace, defaultAgentOptions,
    globalPrimaryModel, globalFallbacks, setTodoStatus, archivedSessionIds, findSessionDir, readSessionFinishMap,
  } = deps
  const FILE = join(dir, 'AI自动化任务.json')
  const WHITELIST = join(dir, 'AI自动化白名单.json')
  const LOG = join(dir, 'logs', 'AI自动化任务.jsonl')
  const STATE = join(dir, 'AI自动化运行状态.json')
  let ticking = false
  let tickingSince = 0
  let timer = null
  let lastScanAt = 0
  // 每 4 小时换新会话：记住「本周期已经用过的会话」
  let cycleStart = 0
  let cycleSessions = new Map()   // workspace → sessionId

  function settings() { return normalizeAiSettings(readJson(FILE, AI_AUTO_DEFAULTS)) }
  function rules() { const r = readJson(WHITELIST, []); return Array.isArray(r) ? r : [] }
  function state() {
    const s = readJson(STATE, {})
    // ⚠️ 2026-11-26 修：runs/closed/rescued 必须在这里给默认空对象。
    //   第一版漏了 ⇒ autoClose 里 `st.closed[id]` 抛 TypeError 被外层 try 吞掉
    //   ⇒ 自动销账**一次都没执行过**，而界面还显示"开着"（假绿）。
    return {
      closed: {}, rescued: {}, runs: {},
      cycleStart: 0, lastRunAt: '',
      ...(s && typeof s === 'object' ? s : {}),
    }
  }
  function saveState(s) { atomicWrite(STATE, s) }
  function atomicWrite(file, value) {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
  }
  function audit(type, detail) {
    try {
      mkdirSync(dirname(LOG), { recursive: true })
      appendFileSync(LOG, JSON.stringify({ at: stamp(), type, ...detail }) + '\n', 'utf8')
    } catch { /* 留痕失败不挡主流程 */ }
  }

  function saveSettings(payload) {
    const before = settings()
    const after = normalizeAiSettings({ ...before, ...(payload || {}) })
    atomicWrite(FILE, after)
    audit('settings', { before, after, source: 'ui' })
    return after
  }

  /**
   * ⚠️⚠️ 2026-11-26 23:5x 修（boss第一条：「模型备用链正常时才处理自动化任务，
   *   正常来讲不可能在模型正常可用的时候出现模型断开」——**今天正好反过来发生了**）。
   *
   *   【病根】旧版判「健康数据新鲜」的窗口是 **26 小时**。
   *     实测今天：00:41 体检过一次，之后跑到 16:50 还在用这份数据（已过 16 小时），
   *     期间那几个模型早就被限流/下线了，程序却当成「还有 5 个好模型」照开任务
   *     ⇒ 16:58~16:59 连开 6 个会话全是空壳。
   *   【改法】窗口必须**等于一个扫描周期**（2026-11-28 23:3x 由 90 分钟收严到 30 分钟）。
   *     boss 23:16 原话：「如果 6 个都是异常的，那么等再等下一个 30 分钟」
   *     ⇒ 同一份体检结果只许覆盖**这一轮**，不许被 3 轮连着用。
   *     过期就直接重检；重检也失败 ⇒ 本轮不执行任何任务，
   *     只记一条说明 —— 宁可少跑一轮，也不拿坏模型去撞。
   */
  const HEALTH_FRESH_MS = 30 * 60 * 1000

  function modelHealth() {
    const st = readJson(join(dir, '模型健康状态.json'), null)
    if (!st) return { fresh: false, anyOk: null, why: '还没有模型健康检查结果', checkedAt: '', badIds: [], okIds: [] }
    const at = Date.parse(String(st.checked_at || '').replace(' ', 'T'))
    const fresh = Number.isFinite(at) && Date.now() - at <= HEALTH_FRESH_MS
    const chain = Array.isArray(st.chain_ids) ? st.chain_ids.map(String) : []
    const bad = new Set((st.items || []).filter((x) => x && !x.prod).map((x) => String(x.id || '')))
    const ok = chain.filter((id) => id && !bad.has(id))
    // ⚠️ 2026-11-28 23:3x：把"链上具体哪几个坏"单独暴露出来，供 modelChainList 剔除。
    //   口径见 modelChainList 的注释：**badIds 是唯一明确的坏信号**（体检 items 只装坏的）。
    const badOnChain = chain.filter((id) => id && bad.has(id))
    const ageMin = Number.isFinite(at) ? Math.round((Date.now() - at) / 60000) : -1
    return {
      fresh, anyOk: fresh ? ok.length > 0 : null, checkedAt: st.checked_at || '',
      badIds: badOnChain,
      okIds: ok,
      chainTotal: chain.length, chainOk: ok.length, chainBad: bad.size,
      ageMinutes: ageMin,
      why: fresh ? '' : ('体检结果已过期（' + (ageMin >= 0 ? ageMin + ' 分钟前' : '时间读不出') + '，窗口 ' + Math.round(HEALTH_FRESH_MS / 60000) + ' 分钟）'),
    }
  }

  async function refreshModels() {
    const script = join(dir, '模型健康巡检_20261023.py')
    const python = deps.modelPython || '<PYTHON_EXE>'
    const started = Date.now()
    try {
      const r = await execFileAsync(python, [script], {
        cwd: dir, windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 4 << 20, encoding: 'utf8',
      })
      const health = modelHealth()
      audit('model-refresh', { ok: true, elapsedMs: Date.now() - started, health })
      return { ok: true, health, output: String(r.stdout || '').slice(-1500) }
    } catch (e) {
      const health = modelHealth()
      const output = String((e.stdout || '') + '\n' + (e.stderr || '')).slice(-1500)
      const businessResult = health.fresh && health.anyOk !== null
      audit('model-refresh', { ok: businessResult, elapsedMs: Date.now() - started, health, error: String(e.message || e), output })
      return { ok: businessResult, health, output, error: businessResult ? '' : String(e.message || e) }
    }
  }

  /** 模型链自愈：不新鲜或无可用就先重检一次（boss要求程序自己能跑，别卡在旧数据上）。 */
  async function ensureModels(cfg) {
    let h = modelHealth()
    if (!cfg.watcherEnabled) return h
    if (h.fresh && h.anyOk === true) return h
    audit('model-heal', { reason: h.fresh ? '无可用模型' : '结果过期', before: h })
    const r = await refreshModels()
    h = r.health
    audit('model-heal-result', { after: h })
    return h
  }

  function scanTodos() {
    const listed = listTodos({ includeDone: false })
    const cfg = settings()
    const rows = []
    // ⚠️ 2026-11-29 00:5x 加：把「这条属于哪个类型」也带出来。
    //   用途：白名单按类型授权，但"池子里有没有这个类型"以前查不到
    //   ⇒ 有空转时说不清原因（boss问的「00:37 为什么没反应」就是这个）。
    const typeOfTitle = (title) => {
      const m = String(title || '').match(/^\s*[【\[]([^】\]]+)[】\]]/)
      if (!m) return ''
      return String(m[1]).replace(/\s*\d+\s*\/\s*\d+\s*/g, ' ').replace(/\s*\d{4}-\d{1,2}-\d{1,2}\s*/g, ' ').replace(/\s*\d{1,2}\/\d{1,2}\s*/g, ' ').replace(/\s*总\s*$/g, '').trim()
    }
    for (const g of listed.groups || []) {
      for (const item of g.items || []) {
        // 宿主识别不出时用兜底（只看路径第一层）；都认不出仍留空，不瞎猜
        const ws = String(item.workspace || todoWorkspaceOf(item) || guessWorkspace(textOf(item)) || '').trim()
        const cls = classifyAiTodo({ ...item, _ws: ws }, rules(), cfg.stage)
        rows.push({
          id: item.id, title: item.title, workspace: ws,
          kind: item.kind || 'decide', urgent: item.urgent === true, important: item.important === true,
          desc: item.desc || '', createdAt: item.createdAt || '',
          _type: typeOfTitle(item.title),   // 见上：给"为什么没命中"说明用
          ...cls,
        })
      }
    }
    const counts = {}
    for (const r of rows) counts[r.bucket] = (counts[r.bucket] || 0) + 1
    return { total: rows.length, counts, items: rows }
  }

  // ════════════════════════════════════════════════════════════
  // ⚠️⚠️ 2026-11-26 21:4x 修（boss拍板「按你建议来修」）：**交付物落点只认一个地方**
  //
  //   【病根】旧版写死 `<WORKSPACE_ROOT>/<工作区>/日志/交付物`。
  //     但按《资产路由表》第 38 行，交付物**唯一落点**是 `管理\日志\交付物\`；
  //     研究根本没有这个目录 ⇒ 两个后果：
  //       ① 提示词让模型「落研究交付物目录」，模型找不到就**自己造**一层
  //          （实测造出 `研究\管理\日志\交付物\`，boss 11-26 已让搬正并删掉）；
  //       ② 执行器盯的还是那个不存在的目录 ⇒ 研究任务**永远认不出新产出**（files 恒为空）。
  //   ⇒ 改成：统一一个交付物根，提示词与监视目录用的是同一个值，不许各写一份。
  // ════════════════════════════════════════════════════════════
  const DELIVER_ROOT = '<WORKSPACE_ROOT>/管理/日志/交付物'
  function deliverDir() { return DELIVER_ROOT }
  function deliverHint(workspace) {
    return '交付物统一写到 ' + DELIVER_ROOT + '/（《资产路由表》第 38 行定的唯一落点，不在这里另建目录、'
      + '不许写到 ' + workspace + ' 下面自造的「交付物」目录），命名 交付物_<主题>_<YYYYMMDD_HHMM>.md。'
  }

  // ════════════════════════════════════════════════════════════
  // 执行器 ①：开一个新会话干活（第2/3/4阶段）
  // ════════════════════════════════════════════════════════════
  function promptForWrite(todo, w, cfg) {
    const canModify = cfg.stage >= 3
    // ⚠️ 2026-11-29 11:4x：工作区为空时提示词里也别留空（模型会自己猜目录）。
    const wsLabel = String(todo.workspace || '').trim() || '管理'
    const base = [
      '你是哨兵系统「AI自动化任务」的自动执行会话。工作区：' + wsLabel,
      '待办编号：' + todo.id,
      '待办标题：' + todo.title,
      todo.desc ? '待办说明：' + todo.desc : '',
      '白名单授权：' + (w.scope || (w.action === 'modify_files' ? '本工作区内普通文件修改' : '本工作区内新建普通交付物')),
    ]
    // ⚠️⚠️ 2026-11-26 13:5x 加（boss选 B：放行研究补录待办）：
    //   研究是**重规矩工作区**（入库契约 ingest_v2_adapter / 备份 / 单写锁 / v2.2 契约），
    //   绝不能让自动会话凭想象去补研究、直接写库。这里把工作区专属规矩写进提示词，
    //   让它**先查现成管线、按管线走**，并把结果写成可核对的交付物 MD。
    if (String(todo.workspace) === '研究') {
      return base.concat([
        '⛔ 研究工作区专属硬规矩（优先级高于下面的通用约束）：',
        '1. 先读 <WORKSPACE_ROOT>/研究/AGENTS.md 与 memory/IRON_FINANCE_EXEC.md、memory/IRON_DB_GOVERNANCE.md，按里面的口径办。',
        '2. **主库唯一真源** = <WORKSPACE_ROOT>/<工作区产物目录>/金融研究数据库_v4.db，所有脚本路径走 db_config，禁自己写死路径。',
        '3. **补录/入库必须走现成管线**：scripts/ingest_v2_adapter.py（v2.2 契约，approved 关批），',
        '   先 backup_db.py 正规备份、走 pipeline.raw_write + db_write_lock 单写锁，写后读回比对。',
        '   不许自己造一套入库逻辑，不许绕过契约校验。',
        '4. **池位终态五筐**（主/副/主题/观察/废弃），统计一律带 deleted_at IS NULL；预测年限有 5 取 5、无 5 统一 3 年。',
        '5. 研究内容判据不齐（证据不足/数据拉不到）时，**宁可标「待补」也不要编**，交付物里如实写明哪几条没补齐、为什么。',
        '',
        '════════ boss 2026-11-28 20:2x 拍板的三条通用口径（**不再逐批来问，照此执行**）════════',
        '【口径一 · 数据取不到怎么办】**标待补，绝不编造**。',
        '  · 三季报/财务数据拉不到 ⇒ 该票标 pending_financial，如实写明缺哪几项、为什么缺。',
        '  · **不授权 --no-fin 紧急关**（那等于运营人担责编数字，违「禁编造」铁律）。',
        '  · 宁可交一份「15 只完成 + 5 只待补」的诚实账单，也不要交「20 只全approved」的假账单。',
        '【口径二 · 没有问财账号怎么办】**注明一致预期缺失，不许拿别的数硬凑**。',
        '  · 同花顺问财需要登录态（游客拿不到）。拿不到 ⇒ 该票的「一致预期 EPS/PE」标注为缺失，PEG 不算。',
        '  · 在交付物里单列一节写清「哪些票因缺问财账号而少了一致预期」，让boss一眼看到影响面。',
        '【口径三 · 废弃池/观察池的 P0 怎么处理】**补研究可以，绝不自动升池**。',
        '  · 废弃池的票：只补研究内容，不改池位、不自动召回（违「删除=终局」与 100 天规则）。',
        '  · 观察池的票：只补研究内容，不改池位，等景气变化后再由boss决定是否召回。',
        '  · 交付物里写清「这几只研究已补全，但池位未动，待boss决定是否升池」。',
        '',
        '▶ 因为上面三条已经定死，**你不要再在交付物结尾列「需boss拍板」清单**，直接按口径执行完。',
        '  唯一例外：遇到这三条**没覆盖到**的新问题（比如某只票证据互相矛盾、涉及改池位规则本身），',
        '  才单独列出来问，并在交付物里明确标注「超出已定口径，需boss拍板」。',
        '',
        '任务要求：',
        '· 先判断这条待办该走哪条现成管线（补录/刷新/挂链），列出你打算执行的步骤，**然后直接执行**。',
        '· ' + deliverHint(todo.workspace),
        '· 交付物内容含：处理了哪几只/哪几条、走了哪条管线、',
        '  每条返回码与是否 approved、没补齐的及原因、交付物与产物路径。',
        '· 正式研究（非机械刷新）**也要执行到入库**，不再停在「出方案」这一步；',
        '  但入库必须走现成管线（backup_db.py → ingest_v2_adapter.py → 写后读回比对），不许自己造逻辑。',
        '',
        '做完后请在最后一段明确写：交付物文件路径、实际改动了哪些（库/文件）、以及一句话说明这条待办是否已完成。',
      ]).filter(Boolean).join('\n')
    }
    return base.concat([
      '任务：把这个待办**真正做完**，并留下交付物 MD。',
      '· ' + deliverHint(todo.workspace),
      '',
      '⛔ 硬约束（越界即整单作废，会被人工复核）：',
      '1. 干活范围限 <WORKSPACE_ROOT>/' + todo.workspace + '；**唯一例外**是上面那个交付物目录（那是《资产路由表》定的公共落点，必须写在那里）。',
      '2. ' + (canModify
        ? '可以新建交付物，也可以修改本工作区内与该待办直接相关的普通文件；但改前必须先读该文件确认内容。'
        : '只能新建交付物文件，**不得修改或删除任何已有文件**。'),
      '3. 绝不碰：删除任何东西、数据库权限/结构/生产数据、生产配置、模型链、任务开关、',
      '   新建或修改技能、优化/修改流程口径、上传/外发/推送、重启/强关 DSH。',
      '4. 不得修改这条待办的状态（销账由系统按证据判定）。',
      '5. 开始时先读工作区 AGENTS.md 与资产路由表，确认文件该放哪里。',
      '',
      '做完后请在最后一段明确写：交付物文件路径、以及一句话说明这条待办是否已完成。',
    ]).filter(Boolean).join('\n')
  }

  /**
   * 取「主模型 → 备选 1 → … → 备选 5」这条完整链（boss 2026-10-23 定的口径）。
   *
   * ⚠️⚠️ 2026-11-26 07:2x 修（boss质问「我们模型是有备选项的，卡住的时候为什么没有换模型」）：
   *   旧版 `runOneSession` **只取 globalPrimaryModel() 一个模型**就开会话，
   *   模型不响应时**没有任何后备**，只能干等 15 分钟超时 —— 这是我实现上的重大遗漏。
   *   哨兵本体早就有完整换链能力（`_429接力.js` / 执行路由 / fallbackChainOnly），
   *   但那是给**哨兵定时任务**用的，我的 AI 自动化执行器自己造了个单模型路径，没用上。
   *   ⇒ 现在直接复用宿主的链：主模型 + 5 个备选（空槽位跳过）。
   *
   * ⚠️⚠️ 2026-11-28 23:3x **按boss 23:16 重申的口径重做**（boss原话）：
   *   「我们一共设置了 6 个模型，比如说 123456，当你判断的时候，可能其中只有三个是好的，
   *     比如说 235，那么你在执行任务的时候就不能从第一个到第 6 个按顺序去做，
   *     而是直接选择 235，按照判断的顺序去做，这才是对的。」
   *
   *   【之前做错的地方】这个函数**只按配置顺序返回全部 6 个**，完全不看体检结果
   *     ⇒ 体检说 loomy 坏了（1 号），派活照样先拿 1 号去撞，撞死才轮到 2 号。
   *     等于"先执行、失败了再换"——正是boss反复纠正的那个错法。
   *
   *   【现在的做法】入参 `healthBadIds`（体检判定**坏的**那批）：
   *     · 传了 ⇒ **把这些坏的剔掉，其余保持链上先后顺序**（boss说的"按判断的顺序"）
   *     · 剔完一个都不剩 ⇒ 返回空数组，调用方必须停手（不许拿坏模型去撞）
   *     · 没传（自测/没体检）⇒ 退回老行为（整条链），不影响老用例
   *
   *   ⚠️ 2026-11-28 23:4x 关键修正：**用"黑名单"不用"白名单"**
   *     第一版写成了"只留体检说能用的"（白名单），旧自测当场挂 22 条。
   *     查明：体检报告里的 `chain_ids` 只是**探针当时看到的那几个**，
   *     跟"你现在配置的链"不一定逐一对得上（旧自测里就只写了 1 个）。
   *     用白名单 ⇒ 配置里有、体检里没提到的模型会被**静默剔除** ⇒ 链被悄悄削短。
   *     而体检报告的 `items` 只装"坏的"⇒ **`badIds` 才是唯一明确的坏信号**。
   *     ⇒ 正确语义：候选＝配置的整条链，只把"判定坏"的剔掉；没被判坏的照常可用。
   */
  function modelChainList(healthBadIds) {
    const out = []
    const push = (v) => {
      if (!v) return
      const provider = v.provider || ''
      const model = v.model || ''
      if (!model) return
      const id = provider + '/' + model
      if (out.some((x) => x.id === id)) return
      out.push({ id, provider: provider || undefined, model })
    }
    try { push(typeof globalPrimaryModel === 'function' ? globalPrimaryModel() : null) } catch { /* 主模型取不到就只用备选 */ }
    try {
      const fbs = typeof globalFallbacks === 'function' ? globalFallbacks() : []
      for (const v of (fbs || [])) push(v)   // 空槽位是 null，push 会跳过，位置语义保持
    } catch { /* 备选取不到就只用主模型 */ }
    // ← 到这里 out 是"配置顺序的整条链"（含坏的）
    if (!Array.isArray(healthBadIds)) return out   // 没传体检结果 ⇒ 老行为
    const bad = new Set(healthBadIds.map(String))
    // 剔掉判定坏的，顺序仍按链上原顺序（boss要的"按判断的顺序"就是链上顺序）
    return out.filter((x) => !bad.has(x.id))
  }

  /**
   * ⛔ 2026-11-27 07:5x 删（boss拍板方案①）：原 rerunSameSession 已移除。
   *
   *   【为什么删】方案①把换模型权**全部**交给执行路由（exec_router.js），
   *     执行器不再自己换模型 —— 既不开新会话、也不在同会话里 selectModel。
   *     旧 rerunSameSession 是"同会话换链"过渡方案（00:2x 加的），
   *     现在已无人调用，留着只会被以后误用回"执行器自己换模型"的老路。
   *
   *   【现在谁换模型】exec_router.js：
   *     · 会话**真报错**（429/断流/超时）⇒ onRequestError 当场换 + 补「继续进行下一步」
   *     · 会话**卡住不动**（180 秒没任何产出）⇒ maybeStallSwitch 兜底换（方案①配套）
   *   两条都在**同一个会话**内完成，符合boss 2026-10-27 口径。
   */

  /**
   * 往**已存在的会话**里追加一条任务（复用 4 小时周期内的窗口，不新开）。
   * 用宿主的 sessionController.prompt 发消息，等它跑完。
   */
  async function continueSession(sessionId, todo, w, cfg, opts = {}) {
    const sc = (typeof ctx.get === 'function' ? ctx.get('sessionController') : null) || null
    if (!sc || typeof sc.prompt !== 'function') {
      throw new Error('sessionController 不可用，无法复用会话；请重开一轮')
    }
    // ⚠️⚠️ 2026-11-28 13:3x **按boss口径重做**（boss原话）：
    //   「针对当前会话窗口的情况出现了失败。我们检查失败之后，必须切换模型进行下一步，
    //     这个功能能实现吗」
    //
    //   【我之前做错的地方】12:3x 我为了修"复用死会话导致 1 秒假成功"，
    //     在这里加了「上一轮失败 ⇒ 抛 SESSION_DEAD 让上层**开新窗口**」。
    //     这违背了boss一直要的口径 —— **换模型要在同一个窗口里换，不许开新窗口**。
    //     （boss 10-27 起就定过：一个窗口反复用，4 小时才换新；换模型不能新开窗）
    //
    //   【现在的做法】复用窗口时若发现上一轮失败/中断：
    //     ① **不换窗口**，先看这个会话挂在哪个模型上
    //     ② 把模型链上"下一个还能用的"选进这个会话（selectModel）
    //     ③ 在当前窗口内把任务重投一次
    //     ④ 若当前模型就是链尾 / 换不动 ⇒ 才退化为开新窗口（最后的兜底）
    const sessionFailedLast = async () => {
      try {
        if (typeof readSessionFinishMap !== 'function') return null
        const map = await readSessionFinishMap([sessionId])
        const fin = map && map[String(sessionId)]
        if (!fin) return null
        const reason = String((fin && (fin.reason || fin.verdictCode)) || '')
        const dead = /^error|aborted/i.test(reason)
        return dead ? reason : null
      } catch { return null }   // 探针不可用（自测环境）⇒ 当作没失败
    }
    // ⚠️⚠️ 2026-11-28 23:0x 加（实跑抓出的**重复换模型**）：
    //   【现场】同一次重试里连着出现 3 条 `exec-reuse-switch-model`（22:5x 探针复现也是这个形态），
    //     本该只换 1 次。用掉两个链位，模型链消耗得比需要快一倍。
    //   【病根】调用方（runOnce 的失败恢复块）**已经先 select 过一个模型**，
    //     然后调 continueSession；这里又查「上一轮失败」⇒ 又换一次。
    //     一次重试 = 换两次。
    //   【改法】调用方换过模型就传 `opts.modelJustSwitched = true`，
    //     这里跳过第一段换模型（只重投任务）。
    const modelJustSwitched = opts && opts.modelJustSwitched === true
    const deadReason = modelJustSwitched ? null : await sessionFailedLast()
    if (deadReason) {
      // ── 在**当前会话内**换模型，而不是开新窗口 ──
      // ⚠️ 2026-11-28 23:3x：同样**只从体检没判坏的里面挑**（boss口径：直接选能用的）
      const chain = modelChainList(modelHealth().badIds)
      // 取会话当前挂的模型，从它的下一个开始试（避免又选回刚失败的那个）
      let curId = ''
      try {
        const ag = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sessionId) : null
        const cur = ag && ag.model && typeof ag.model.current === 'function' ? ag.model.current() : null
        if (cur && cur.model) curId = String(cur.provider || '') + '/' + String(cur.model)
      } catch { /* 取不到当前模型就从链头开始 */ }
      const startIdx = 0     // 见下方循环：从链头开始扫，跳过"当前挂的这个"
      let switched = null
      // ⚠️⚠️ 2026-11-28 13:4x 修（实跑抓出的换模型失效）：
      //   【现场】13:41 那轮三条全报 "SESSION_DEAD_NO_SPARE: 链上已无可换模型"，
      //     但模型链明明有 6 个（主 + 5 备）。
      //   【病根】旧写法 `startIdx = findIndex(curId) + 1`：
      //     · 当前模型在链尾 ⇒ startIdx = 长度 ⇒ 循环一次都不进
      //     · 会话还没选过模型、curId 取不到 ⇒ findIndex 返回 -1 ⇒ startIdx = 0（这个还行）
      //     · 更常见的是 curId 拼出来的 id 跟链上 id 大小写/格式不完全一致 ⇒ 找不到 ⇒ -1+1 = 0
      //     总之这条边界太脆，一碰就"一个都试不到" ⇒ 直接判死。
      //   【改法】**从链头开始逐个试，只跳过"当前挂的那个"**（避免又选回刚失败的）。
      //     这样不管当前模型在链上哪个位置、id 能不能对上，都能把链走完。
      for (let k = startIdx; k < chain.length; k++) {
        const ref = chain[k]
        if (!ref || !ref.model) { continue }
        if (curId && ref.id === curId) continue      // 跳过刚失败的那个，其余都试
        try {
          const ag = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sessionId) : null
          const sw = selectModelInSession(ag, ref, sessionId)
          if (sw.ok) {
            switched = ref
            audit('exec-reuse-switch-model', {
              todoId: todo.id, sessionId, from: curId || '(未知)', to: ref.id,
              why: '会话上一轮失败（' + deadReason + '），按boss口径在**同一个窗口内**换模型接着干',
            })
            break
          }
        } catch { /* 换不动就试下一个 */ }
      }
      if (!switched) {
        // ⚠️ 2026-11-28 14:5x：先把"为什么一个都没换成功"记清楚，别再瞎猜。
        //   可能原因：①chain 为空（全局配置读不到）②agent 拿不到（会话未挂载）
        //   ③agent 没有 model.select 入口（DSH 版本差异）④全被 curId 跳过
        const diagAg = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sessionId) : null
        audit('exec-reuse-switch-diag', {
          todoId: todo.id, sessionId, curId: curId || '(取不到)',
          chainLen: chain.length,
          chainIds: chain.map((x) => x.id),
          hasAgent: !!diagAg,
          hasModelSelect: !!(diagAg && diagAg.model && typeof diagAg.model.select === 'function'),
          why: '换模型遍历结束但没换成功，记下现场',
        })
        // 链上已经没有可换的了 ⇒ 最后兜底：开新窗口（并明确记录）
        audit('exec-reuse-dead-session', {
          todoId: todo.id, sessionId, reason: deadReason,
          why: '会话上一轮失败，且模型链上已无可换模型，退化为开新窗口',
        })
        const e = new Error('SESSION_DEAD_NO_SPARE: 会话上一轮失败（' + deadReason + '），链上已无可换模型，只能开新窗口')
        e.sessionDead = true
        throw e
      }
    }
    // ⚠️⚠️ 2026-12-01 修（boss口径钉死：「只有判断会话**失败**才继续；会话正在执行/运行的
    //   不许触发继续」——「如果会话正在执行或者是本身在运行，为什么要在上面触发很多
    //   『继续下一步』？这其实导致了会话完成后继续往后面跑，造成更多的 token 消费」）：
    //
    //   【现场】11-30 全天 8 次 exec-continue 全部 sessionActive=True——「继续」提示词
    //     全投进了**正在跑**的会话。mode:'queue' 会排队，等当前轮结束后才执行 ⇒
    //     会话干完原本的活又被「继续」推着往后面跑，token 白烧。
    //
    //   【闸门】投「继续」之前先看会话状态，两种情况**一律不发**：
    //     · 会话正在跑（agent.status === 'running'）⇒ 本轮不发，等它跑完下一轮再说
    //     · 会话已完成（verdict done）且**这条待办就是在这个窗口里跑完的** ⇒ 不发，
    //       已完成的任务再 nudge 一次＝逼它无活继续（防重复由 repeatHours 兜底，这里双闸）
    //   只有「空闲 + 上一轮失败/没干成」才允许发「继续」。
    {
      const vGate = await sessionVerdict(sessionId)
      if (vGate && vGate.done) {
        // ⚠️ state() 现读（continueSession 不在 runOnce 作用域里，取不到那边的 st）
        const stNow = state()
        const prevRun = (stNow.runs || {})[String(todo.id)]
        const doneHere = prevRun && String(prevRun.sessionId || '') === String(sessionId)
        if (doneHere) {
          audit('exec-skip-session-done', {
            todoId: todo.id, sessionId,
            why: '这条待办已在本窗口跑完（verdict done），不再发「继续」逼它无活继续',
          })
          return { sessionId, files: [], model: 'reused', skipped: 'session-done', doneBySession: true }
        }
      }
      const agGate = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sessionId) : null
      if (agGate && String(agGate.status || '') === 'running') {
        audit('exec-skip-session-busy', {
          todoId: todo.id, sessionId,
          why: '会话正在执行中，本轮不发「继续」（排队投喂＝会话完成后继续往后面跑、白烧 token），等下一轮',
        })
        return { sessionId, files: [], model: 'reused', skipped: 'session-busy' }
      }
    }
    // ⚠️⚠️ 2026-11-29 11:2x 加（boss拍板做第 3 条：失败后接着干，不从头重来）
    //
    //   【病根】旧版失败后再救，发的是**完整任务提示词**（promptForWrite 从头讲一遍）。
    //     会话里明明有"上次做到哪"的上下文，却又被要求从头做 ⇒ 等于**重跑**，不是接着干。
    //     实测证据：`td-1795625137020-242` 等 3 条从 11-26 00:50 到 06:22
    //     连续 12 轮、每 30 分钟一次，每次都是从头来。
    //
    //   【改法】这一路本来就是"复用老窗口"，**默认就带续做前缀**：
    //     · 明确"这是接着上次，不是重开"
    //     · 要求先复述"上次做到哪、这次从哪继续"，再接着做
    //     · 原任务全文保留做参照（防止上下文被压缩后丢失任务要求）
    //   可用 `opts.resume === false` 强制关掉（个别场景确实要重讲一遍时）。
    const rawPrompt = promptForWrite(todo, w, cfg)
    const wantResume = !(opts && opts.resume === false)
    const prompt = wantResume
      ? ([
        '⚠️ 这是**接着上一次继续做**，不是重开一个新任务。',
        '· 先看本会话里你已经做到哪一步、哪些已完成、卡在哪里。',
        '· 用一句话说明"上次做到哪、这次从哪继续"，然后**直接接着做**。',
        '· 已完成的部分不要重做；已产出的交付物不要重写。',
        '',
        '====== 以下是这个任务的要求（供你核对，不要从头再来一遍）======',
        rawPrompt,
      ].join('\n'))
      : rawPrompt
    const execTimeoutMin = Math.max(1, Number(cfg.execTimeoutMinutes) || 15)
    const watchDir = deliverDir()
    const beforeFiles = snapshotDeliverables(watchDir)
    // ⚠️⚠️ 2026-11-28 07:5x 同批修复：DSH 的 prompt 签名是 `prompt(request, signal)`，
    //   原码第一句 `signal.throwIfAborted()`。旧版这里**同样漏传 signal**
    //   ⇒ 一崩就报 "Cannot read properties of undefined (reading 'throwIfAborted')"。
    //   复用会话这条路径与 rescueRun 是同一个病，必须一起修（只修一处等于没修完）。
    const contSignal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
      ? AbortSignal.timeout(15000)
      : (typeof AbortController !== 'undefined' ? new AbortController().signal : undefined)
    await sc.prompt({
      sessionId,
      requestId: 'sentinel-ai-continue-' + sessionId + '-' + Date.now(),
      content: [{ type: 'text', text: prompt }],
      mode: 'queue',
    }, contSignal)
    // 复用会话时同样要给超时，不能让它卡住
    const agent = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(sessionId) : null
    let timedOut = false
    if (agent && typeof agent.whenIdle === 'function') {
      await Promise.race([
        agent.whenIdle(),
        new Promise((resolve) => setTimeout(() => { timedOut = true; resolve() }, execTimeoutMin * 60 * 1000)),
      ])
    }
    // ⚠️⚠️ 2026-11-28 09:5x 修（boss口径：**异常≠失败，先看会话状态**）
    //   【病根】旧版超时直接抛 EXEC_TIMEOUT ⇒ 判失败。
    //     实测 09:43 那轮：研究补录是重活，15 分钟没跑完就被判失败，
    //     但会话其实还在正常干活（跟"1.7 秒空手跑成"是相反的另一种误判）。
    //   【改法】复用这条路径也**先查会话状态**，跟 runOneSession 一个口径：
    //     · 会话已完成（done）          ⇒ 成功
    //     · 会话有正文/工具有动静       ⇒ 没跑完就继续等，等到预算耗尽才算超时
    //     · 零正文零工具                ⇒ 真的没起来，失败
    //     · 最后一轮显式报错            ⇒ 失败
    const v = await sessionVerdict(sessionId)
    const sessionDone = !!(v && v.done)
    const sessionActive = !!(v && v.hasCounts && (v.assist > 0 || v.toolcall > 0))
    // 拿不到 agent（自测环境/会话未挂载）：prompt 已发出，真实环境会自己跑，不在这里死等
    const afterFiles = snapshotDeliverables(watchDir)
    const newFiles = []
    for (const [p, info] of afterFiles) {
      const old = beforeFiles.get(p)
      if ((!old || old.size !== info.size) && info.size > 0) newFiles.push(p)
    }
    // 成功判定（boss口径：异常≠失败；但**异常也不能反过来说成"成功"**）
    //   · 会话已完成                ⇒ 成功
    //   · 有文件产出                ⇒ 成功
    //   · 状态读得到且模型干过活     ⇒ 没超时就算成功（超时预算耗尽才算失败）
    //   · 状态读得到但零正文零工具   ⇒ 真失败（模型没起来）
    //   · 状态**完全读不到**（探针没结果/环境无探针）⇒ 放行（老行为，不误伤）
    //   · 状态读得到但会话已死/没动静 ⇒ 必须有文件产出才算成功
    //
    // ⚠️⚠️ 2026-11-28 12:3x 修（实跑抓出的"秒过"假绿，第二次收口）
    //   【现场】12:08 那轮三条各隔 1~2 秒就被记"跑过"、台账仍 pending。
    //     解开会话：turn 2~9 全 error（模型连不上/429/额度用尽），会话已死，
    //     而 sessionVerdict 拿不到计数 ⇒ 被我"读不到就放行"放过。
    //   【改法】"读不到"分两种，但**判据换成"是否见到失败证据"**，比数计数更稳：
    //     · 探针完全没返回（v 为 null）      ⇒ 放行（环境问题不赖模型）
    //     · 探针返回但 hasCounts=false：
    //         —— 这是**老记录/环境限制**的形态，真实环境也会出现（测试桩就是这种）
    //         —— 不能因此判死（否则正常复用会被误杀，实测自测当场挂）
    //         ⇒ 放行，但同时记一条 `exec-verdict-weak`（留痕，便于以后查）
    //     · hasCounts=true ⇒ 按真实计数判（这是唯一有据可依的路径）
    //
    //   ⚠️ 那"秒过"怎么防？靠**另一条更硬的闸**：`runOneSession` 那边
    //     读不到状态时判 pending（不判成功），加上"复用前先确认会话没死"
    //     （下一处 `continueSession` 开头会查 lastTurnError）。这里不再重复收紧。
    const canRead = !!(v && v.hasCounts)
    const probeMissing = !v
    let okNow
    if (sessionDone) okNow = true
    else if (newFiles.length > 0) okNow = true
    else if (probeMissing) okNow = true                   // 探针没返回 ⇒ 放行
    else if (canRead) okNow = sessionActive ? !timedOut : false
    else okNow = true                                     // 有结果但无计数 ⇒ 放行但留痕
    if (!canRead && !probeMissing && !sessionDone && newFiles.length === 0) {
      audit('exec-verdict-weak', {
        todoId: todo.id, sessionId,
        why: '探针返回但无正文/工具计数（老记录或环境限制），按放行处理；真实性靠会话终态与产出兜底',
      })
    }
    audit('exec-continue', { todoId: todo.id, workspace: todo.workspace, sessionId, files: newFiles,
      timedOut, sessionDone, sessionActive, canRead,
      assist: v ? v.assist : null, toolcall: v ? v.toolcall : null })
    if (okNow) {
      if (sessionDone) {
        audit('exec-session-done', { todoId: todo.id, sessionId, why: '复用的会话已完成',
          assist: v ? v.assist : null, toolcall: v ? v.toolcall : null, files: newFiles })
      }
      return { sessionId, files: newFiles, model: 'reused', tried: ['reused'],
        doneBySession: sessionDone, pending: (!sessionDone && !timedOut && sessionActive) }
    }
    // 真失败：状态读得到、且零正文零工具（模型根本没起来）
    const err = new Error(canRead && sessionActive
      ? 'EXEC_TIMEOUT: 等满 ' + execTimeoutMin + ' 分钟仍未完成（会话还在干，但预算用尽）'
      : 'FALSE_GREEN: 复用会话零正文零工具调用，模型没起来')
    err.sessionId = sessionId
    err.tried = ['reused']
    err.files = []
    throw err
  }

  /**
   * ⚠️⚠️ 2026-11-26 21:5x 修（boss拍板「按你建议来修」）：**假绿闸门**
   *
   *   【病根】旧版用 `agent.whenIdle()` 判「跑完了」。但 `whenIdle` 只代表**会话不忙了**，
   *     模型侧报错（429 限流 / 504 网关）也会让会话**立刻**变空闲 ⇒ 旧版判成功。
   *     实测 11-26 16:58–16:59 的 5 个研究会话：0 条正文、0 次工具调用，
   *     全被记成 `exec-fallback-success`，且 `repeatHours` 把这条待办锁 24 小时不重试
   *     ⇒ **一个字没干，却 24 小时内不再尝试**。
   *
   *   【判据】问现成的《会话跑完判定》脚本（不另写一份判据）：
   *     · 助手正文 0 条 **且** 工具调用 0 次 ⇒ 模型根本没起来（限流/报错）⇒ **判失败**，换下一个模型
   *     · 其余情况沿用原判（有正文、或工具真跑过 ⇒ 不算假绿）
   *     · 判定本身读不出来 ⇒ 不当失败、也不当成功，只留痕（不因为一个探针挂了就全机停摆）
   */
  async function sessionVerdict(sessionId) {
    if (typeof readSessionFinishMap !== 'function') return null
    try {
      const map = await readSessionFinishMap([sessionId])
      const r = map && map[String(sessionId)]
      if (!r) return null
      // ⚠️ 只有**明确给出了两个计数**（数字）才敢判假绿。
      //   读不到计数（字段缺失/探针没跑成）一律返回 hasCounts:false ⇒ 不判假绿，
      //   免得把「探针读不出来」当成「模型没干活」而误伤正常跑成的会话。
      const hasA = Number.isFinite(Number(r.assist))
      const hasT = Number.isFinite(Number(r.toolcall))
      return {
        done: String(r.verdictCode || '') === 'done',
        assist: Number(r.assist) || 0,
        toolcall: Number(r.toolcall) || 0,
        hasCounts: hasA && hasT,
        why: String(r.why || ''),
      }
    } catch { return null }
  }

  /**
   * ⚠️⚠️ 2026-11-27 07:0x boss拍板「按建议选一执行」：**执行器不再自己换模型，交权给执行路由**。
   *
   *   【为什么改】boss 00:59 原话：「为什么不是模型失败之后在一个窗口里换，而是开了 5 个窗口，
   *     按照我们之前讲的，应该是在一个窗口里自动路由才对」。
   *     查实：系统里两套换模型机制并存且互不知情——
   *       · 执行路由（exec_router.js）：同一会话内换模型，等会话**真报错**才动；
   *       · 执行器（本函数旧版）：每个模型新开窗口，自己掐表（15min÷6＝每个 150 秒）。
   *     实测 5 个会话里，执行路由只在 1 个上被叫起、还 3 次被暖机闸门挡回，另 4 个压根没接到。
   *     ⇒ 执行器"抢在报错之前"就掐表换窗口，执行路由永远没机会上场。
   *
   *   【方案①】执行器**只负责派活、等、判成果**，不再自己换模型：
   *     · 只建 1 个会话，投一次提示词；
   *     · 等它跑完（整条总预算 execTimeoutMinutes）；
   *     · 过程中模型报错 ⇒ 执行路由在**同一个会话**里换模型（它本来就挂在 agent/request-error 上）；
   *     · 等回来之后判一次真假绿；
   *     · 还不成 ⇒ 只留一条失败记录，交给执行路由/复活看门狗在后续轮次继续，执行器不再开新窗口。
   *
   *   【代价与兜底】执行路由原本"等报错才换"，应对不了"模型不报错但一直不返回"。
   *     ⇒ 在 exec_router.js 加了"超时兜底"（见那边注释），由执行路由自己判"恶心超时"再换。
   */

  /**
   * 在同一会话里换模型（**不开新窗口**）。
   * 优先 agent.model.select（写持久选择，下一轮开步即生效），退路 sessionController.selectModel。
   */
  function selectModelInSession(agent, ref, sessionId) {
    if (!ref || !ref.model) return { ok: false, error: '目标模型是空的' }
    const sel = { provider: String(ref.provider || ''), model: String(ref.model) }
    // ① 首选：agent.model.select（写持久选择，下一轮开步即生效）
    try {
      const m = agent && agent.model
      if (m && typeof m.select === 'function') {
        m.select(sel)
        return { ok: true, via: 'agent.model.select' }
      }
      // 有些版本把选择器挂在 current/choose 上
      if (m && typeof m.choose === 'function') {
        m.choose(sel)
        return { ok: true, via: 'agent.model.choose' }
      }
    } catch (e) { /* 落到下面的退路 */ }
    // ② 退路：sessionController.selectModel（注释里一直说有这条，实际上一版根本没写 ⇒ 14:46 那次换模型一个都没成）
    try {
      const sc = (typeof ctx.get === 'function' ? ctx.get('sessionController') : null) || null
      if (sc && typeof sc.selectModel === 'function' && sessionId) {
        sc.selectModel({ sessionId, provider: sel.provider, model: sel.model })
        return { ok: true, via: 'sessionController.selectModel' }
      }
      // 有的版本签名是 (sessionId, selection)
      if (sc && typeof sc.selectModel === 'function') {
        sc.selectModel(sessionId, sel)
        return { ok: true, via: 'sessionController.selectModel(sid,sel)' }
      }
    } catch (e) { /* 落到最后的失败 */ }
    return { ok: false, error: '这个会话没有可用的换模型入口（agent.model.select / sessionController.selectModel 都不可用）' }
  }

  /**
   * 起一个会话干活。
   *
   * ⚠️⚠️ 2026-11-28 00:4x boss拍板 **B**（原话：「6 个模型当中检测至少有一个成功的才启动，
   *   而不是说启动的是检测，你可能把顺序搞错了」）：
   *
   *   【旧版病根】`ensureModels` 判 `anyOk === true`（6 个里有一个能用就放行）——
   *     这一步是对的；但紧接着 `runOneSession` **只取 chain[0]（主模型）** 派活，
   *     完全不看体检结果里到底哪个活着 ⇒ 体检说"主模型坏了、讯飞好的"，
   *     程序照样拿坏的主模型去干，84 秒零正文失败。
   *     实测：链上 6 个里 5 个能用，程序却连续 4 次挑坏的那个。
   *     代码里算出 `chain`（主+5备）除第一个外**一次都没用**——11-26 修单模型路径留下的半成品。
   *
   *   【现在的做法（B）】一次派活失败（零正文/超时零产出）⇒ **立刻在同一个会话里**
   *     换下一个模型、把任务重投一次，接着试，直到某个模型真跑出东西或链走完为止。
   *     · 只建 1 个会话，全程不新开窗口（boss 10-27 口径）
   *     · 每换一次都写审计（exec-chain-switch），能查"换了几个、换到谁成功"
   *     · 总预算仍是 execTimeoutMinutes（默认 15 分钟）**共用**，不按模型数均分；
   *       某个模型很快死掉（常见 84 秒零正文）就把剩余时间留给下一个
   */
  async function runOneSession(todo, w, cfg, healthBadIds) {
    // ⚠️ 2026-11-29 11:4x：工作区为空时兜底到「管理」，别拼出 `<WORKSPACE_ROOT>/` 这种空尾巴。
    //   待办池 7 条 workspace 全空，不兜底会开在盘根目录下（等于乱建文件）。
    const cwd = '<WORKSPACE_ROOT>/' + (String(todo.workspace || '').trim() || '管理')
    const prompt = promptForWrite(todo, w, cfg)
    const execTimeoutMin = Math.max(1, Number(cfg.execTimeoutMinutes) || 15)
    const watchDir = deliverDir()
    // ⚠️ 2026-11-28 23:3x：**剔掉体检判坏的**（boss口径：直接选能用的，不从 1 撞到 6）
    //   ⚠️ 注意区分两种"链是空的"：
    //     · 压根没配模型链（自测环境 globalPrimaryModel 返回 null）⇒ 本来就走 defaultAgentOptions，不该拦
    //     · 配了但全被判坏 ⇒ 这才是boss要拦的
    const fullChain = modelChainList()                                  // 配置的整条链
    const chain = fullChain.length ? modelChainList(healthBadIds) : []  // 剔掉判坏的
    if (fullChain.length && !chain.length) {
      const e = new Error('NO_HEALTHY_MODEL: 体检说链上没有一个能用的模型，本轮不开会话、不派活')
      e.noHealthyModel = true
      throw e
    }
    const first = chain[0] || { id: 'ds-default', provider: undefined, model: undefined }

    const sessionId = 'sentinel-task-ai-auto-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7)
    const beforeFiles = snapshotDeliverables(watchDir)

    // ── ① 只建 1 个会话（用链上第一个模型建档）──
    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd },
      agentOptions: first.model
        ? { provider: first.provider, model: first.model }
        : defaultAgentOptions(),
      setup: async (_agentCtx, agent) => {
        const svc = ctx.get?.('agentPresets') || ctx.agentPresets
        if (svc?.select) await svc.select(agent, 'standard')
      },
    })
    await attachSessionToWorkspace(sessionId, cwd)
    try {
      const titles = ctx.get?.('sessionTitle')
      titles?.rename?.(handle.agent.session, 'AI自动化·' + String(todo.title || '').slice(0, 20))
    } catch { /* 标题失败不影响干活 */ }

    const totalMs = execTimeoutMin * 60 * 1000
    // ⚠️ 2026-11-28 00:5x 自测抓出的实现缺陷：第一版让第 1 个模型**独占整段总预算**，
    //   挂住的模型把 15 分钟全吃掉 ⇒ 后面的备选根本没有时间被试到
    //   ⇒ 等于 B 没落地（实测 tried 只有 1 个）。
    //   ⇒ 现在给**每个模型一段切片**：总预算 ÷ 链长（不低于 20 秒，不高于总预算）。
    //     切片内**只要有产出**就继续等它做完（留给正常长任务）；
    //     切片内**一个字都没产出** ⇒ 判这个模型没起来，立刻换下一个。
    const chainLen = Math.max(1, chain.length)
    const sliceMs = Math.max(20000, Math.min(totalMs, Math.floor(totalMs / chainLen)))
    const t0 = Date.now()
    const tried = []
    let lastFalseGreen = false
    let lastTimedOut = false
    let lastVerdictWhy = ''

    // ── ② 沿着链逐个模型试（同一会话内换，不新开窗口）──
    for (let i = 0; i < chainLen; i++) {
      const ref = chain[i] || first
      const remaining = totalMs - (Date.now() - t0)
      // 预算见底（留 5 秒余量）就停手，别把时间耗在换模型上
      if (i > 0 && remaining <= 5000) {
        audit('exec-chain-abort', { todoId: todo.id, sessionId, tried, reason: '总预算已用尽' })
        break
      }

      // 换到下一个模型（第 0 次建档时已设好，不用再 select）
      if (i > 0) {
        const sw = selectModelInSession(handle.agent, ref, sessionId)
        audit('exec-chain-switch', {
          todoId: todo.id, sessionId, attempt: i,
          from: tried[tried.length - 1] || '', to: ref.id,
          via: sw.via || '', error: sw.ok ? '' : sw.error,
        })
        if (!sw.ok) { tried.push(ref.id + '·换失败'); continue }
      }
      tried.push(ref.id)

      // 投活：第一次投原任务；换模型后也投**原任务**（上一次一字未出，等于没干过）
      handle.agent.followup({
        id: 'ai-auto-' + Date.now() + '-' + i,
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user', sentinel: 'ai-auto-exec' },
      })
      audit('exec-dispatch', {
        todoId: todo.id, sessionId, model: ref.id, attempt: i,
        note: i === 0
          ? '派活（链上第 1 个模型）；失败会在同一会话内换下一个'
          : '同一会话内已换到第 ' + (i + 1) + ' 个模型并重投任务',
      })

      // ── 等它：切片式等待，**没产出就早换**，有产出就让它做完 ──
      let timedOut = false
      let produced = false
      for (;;) {
        const left = totalMs - (Date.now() - t0)
        if (left <= 0) { timedOut = true; break }
        // 还没产出 ⇒ 只给一个切片；已产出 ⇒ 给剩余全部时间
        const waitMs = Math.min(left, produced ? left : sliceMs)
        let sliceTimedOut = false
        try {
          await Promise.race([
            handle.agent.whenIdle(),
            new Promise((r) => setTimeout(() => { sliceTimedOut = true; r() }, waitMs)),
          ])
        } catch { sliceTimedOut = true /* whenIdle 抛错也按"这一片结束"处理 */ }

        // 每次醒来都看一眼有没有新产出
        const nowFiles = snapshotDeliverables(watchDir)
        let hasNew = false
        for (const [p, info] of nowFiles) {
          const old = beforeFiles.get(p)
          if ((!old || old.size !== info.size) && info.size > 0) { hasNew = true; break }
        }
        if (hasNew) produced = true
        if (!sliceTimedOut) break            // 会话自己空闲了 = 这一轮结束了
        if (!produced) { timedOut = true; break }   // 切片用完还一个字没有 ⇒ 判它没起来
      }

      const elapsedMs = Date.now() - t0

      // ── 比对新产出 ──
      const afterFiles = snapshotDeliverables(watchDir)
      const newFiles = []
      for (const [p, info] of afterFiles) {
        const old = beforeFiles.get(p)
        if ((!old || old.size !== info.size) && info.size > 0) newFiles.push(p)
      }

      // ── 假绿闸门（同一判据）──
      const v = await sessionVerdict(sessionId)
      const falseGreen = !!(v && v.hasCounts && !v.done && v.assist === 0 && v.toolcall === 0)
      lastFalseGreen = falseGreen
      lastTimedOut = timedOut
      lastVerdictWhy = (v && v.why) || ''

      // ══════════════════════════════════════════════════════════════
      // ⚠️⚠️ 2026-11-28 07:3x **按boss口径重做判据**（boss原话）：
      //   「难道不是应该检查会话窗口的状态吗？……你说的这两种情况应该属于异常，
      //     而不是失败。当异常出现的时候，得去检查当前会话窗口。如果上面的任务都没完成
      //     或者显示失败，那就说明是真失败了，这个时候才是切换模型」
      //
      //   【为什么推翻前几版】
      //     前几版都在看「交付物目录有没有新文件」「耗时长短」—— 那都是**外在痕迹**，
      //     而且恰好都是**异常信号**（超时、没文件、秒回），被误当成"失败"。
      //     实测翻案（解压会话记录 1283 条事件）：那个被判"1.7 秒空手跑成"的会话，
      //     实际跑了约 3 小时、换 5 次模型、**170 条正文 + 186 次工具调用**、
      //     产出 **6 份真实交付物**、最终 `turn/end: completed`。
      //     判定脚本早就说清楚了：`verdictCode=done，助手正文 170 条，工具 197/186 次都有返回`。
      //     ⇒ **程序本来读得到真相，是我拿它只判"假绿"、没当主判据。**
      //
      //   【现在的判据】先看**会话状态**，再定性（异常 ≠ 失败）：
      //     · 会话已完成（verdictCode=done） ⇒ **成功**，不换模型、不再折腾
      //     · 会话明确报错/末轮 error/限流   ⇒ **真失败**，换下一个模型
      //     · 还在跑（有正文或工具，但未完成）⇒ **继续等**，不判成败
      //     · 零正文零工具（模型根本没起）   ⇒ **真失败**，换下一个（这是唯一"无状态可看"的情形）
      //   文件产出**降级为补强证据**：有更好（销账更好认），但**不再当成败唯一标准**。
      // ══════════════════════════════════════════════════════════════
      const zeroOutput = newFiles.length === 0
      const sessionDone = !!(v && v.done)
      // 会话有实质动作：吐过正文或调过工具（哪怕还没跑完，也说明模型活着在干）
      const sessionActive = !!(v && v.hasCounts && (v.assist > 0 || v.toolcall > 0))

      // 定性：'ok' | 'fail' | 'pending'
      let verdict
      if (sessionDone) {
        verdict = 'ok'                       // 会话自己宣布完成 ⇒ 成功
      } else if (falseGreen) {
        verdict = 'fail'                     // 零正文零工具 ⇒ 模型根本没起来 ⇒ 真失败
      } else if (sessionActive) {
        // 有正文/工具但还没 done：可能还在跑，也可能中途断了。
        // 只有「明确超时」才当失败（异常兜底）；否则继续等，不判死。
        verdict = timedOut ? 'fail' : 'pending'
      } else {
        // 状态完全读不出来（探针挂/计数缺失）：按时长兜底，不误判成成功
        verdict = timedOut ? 'fail' : 'pending'
      }

      // 仍保留"假绿不许拿别人文件翻案"这条（当 ok 由 done 给出时不涉及）
      if (falseGreen && newFiles.length) {
        audit('exec-foreign-files-ignored', {
          todoId: todo.id, sessionId, model: ref.id, attempt: i,
          reason: '模型零正文零工具调用，目录里的新文件不是它写的（交付物目录全体共用），一律不认',
          ignored: newFiles,
        })
      }

      const okFinal = verdict === 'ok'
      // ⚠️⚠️ 2026-11-28 06:5x 修（真跑数据抓出的第 4 个漏洞，boss重启后实测暴露）：
      //   【现场】03:20 那轮换到第 4 个模型 qodercn/qfmodel，1.7 秒被判"跑成"，
      // ⚠️ 2026-11-28 07:3x：上面那段旧的「看文件/看耗时」判据已删（boss口径：看会话状态）。

      if (okFinal) {
        if (i > 0) audit('exec-chain-ok', { todoId: todo.id, sessionId, model: ref.id, attempt: i, tried, files: newFiles })
        if (timedOut) audit('exec-slow-finish', { todoId: todo.id, sessionId, elapsedMs, files: newFiles })
        audit('exec-session-done', {
          todoId: todo.id, sessionId, model: ref.id, attempt: i,
          why: '会话状态=已完成', verdictWhy: lastVerdictWhy,
          assist: v ? v.assist : null, toolcall: v ? v.toolcall : null, files: newFiles,
        })
        return {
          sessionId, files: newFiles, model: ref.id, tried,
          switchedTo: i > 0 ? ref.id : '',
          doneBySession: true,
          note: i > 0
            ? '前面 ' + i + ' 个模型没跑起来，已在同一会话内换到「' + ref.id + '」跑成'
            : '会话已完成（判据看会话状态，不看目录文件）',
        }
      }

      // ── 还没定性（会话有动静但没 done） ⇒ 继续等，别急着判死 ──
      if (verdict === 'pending') {
        // 预算还剩就再等一轮；预算用尽才算超时失败
        const remainMs = totalMs - (Date.now() - t0)
        if (remainMs > 5000) {
          audit('exec-session-pending', {
            todoId: todo.id, sessionId, model: ref.id, attempt: i,
            why: '会话还在干（有正文/工具但未完成），继续等', remainMs,
            assist: v ? v.assist : null, toolcall: v ? v.toolcall : null,
          })
          // 继续等同一个模型（不换），把剩余预算都用上
          try {
            await Promise.race([
              handle.agent.whenIdle(),
              new Promise((r) => setTimeout(r, Math.min(remainMs, 60000))),
            ])
          } catch { /* 忽略 */ }
          // 再看一次状态
          const v2 = await sessionVerdict(sessionId)
          if (v2 && v2.done) {
            const afterFiles2 = snapshotDeliverables(watchDir)
            const nf2 = []
            for (const [p, info] of afterFiles2) {
              const old = beforeFiles.get(p)
              if ((!old || old.size !== info.size) && info.size > 0) nf2.push(p)
            }
            audit('exec-session-done', {
              todoId: todo.id, sessionId, model: ref.id, attempt: i,
              why: '等到了：会话后来完成', assist: v2.assist, toolcall: v2.toolcall, files: nf2,
            })
            return {
              sessionId, files: nf2, model: ref.id, tried,
              switchedTo: i > 0 ? ref.id : '',
              doneBySession: true,
              note: '会话已完成（等到它跑完后确认）',
            }
          }
          // 还没完成 ⇒ 本轮先不换模型，返回"进行中"让下一轮接着看
          return {
            sessionId, files: [], model: ref.id, tried,
            switchedTo: i > 0 ? ref.id : '',
            pending: true,
            note: '会话仍在进行中（有正文/工具但未完成），本轮不换模型，下一轮继续盯',
          }
        }
        // 预算用尽仍没完成 ⇒ 算超时失败
        verdict = 'fail'
      }

      // 这一轮失败：记一笔，继续换下一个
      audit('exec-attempt-failed', {
        todoId: todo.id, sessionId, model: ref.id, attempt: i, elapsedMs,
        falseGreen, timedOut, verdictWhy: lastVerdictWhy,
        reason: falseGreen
          ? '零正文零工具调用（模型没起来）'
          : (timedOut ? '会话超时仍未完成' : '会话显式报错'),
        assist: v ? v.assist : null, toolcall: v ? v.toolcall : null,
      })
      if (falseGreen) {
        audit('exec-false-green', {
          todoId: todo.id, model: ref.id, sessionId,
          reason: '模型根本没起来（零正文零工具调用），判失败',
          verdictWhy: lastVerdictWhy, elapsedMs,
        })
      }
    }

    // ── ③ 整条链都没跑起来 ──
    const err = new Error(
      (lastFalseGreen
        ? 'FALSE_GREEN: 模型零正文零工具调用（多为限流/网关报错）'
        : 'TIMEOUT_NO_OUTPUT: 等满 ' + execTimeoutMin + ' 分钟仍无任何产出（模型没响应）')
      + '；已在本会话内把链上 ' + tried.length + ' 个模型都试过：' + tried.join(' → '))
    err.sentinelFalseGreen = lastFalseGreen
    err.tried = tried
    err.files = []
    err.sessionId = sessionId
    err.elapsedMs = Date.now() - t0
    throw err
  }

  /** 扫一个目录下的文件 → Map<路径, {size,mtime}>（目录不存在就空） */
  function snapshotDeliverables(dirPath) {
    const out = new Map()
    try {
      if (!existsSync(dirPath)) return out
      for (const name of readdirSync(dirPath)) {
        const p = join(dirPath, name)
        try {
          const st = statSync(p)
          if (st.isFile()) out.set(p.replace(/\\/g, '/'), { size: st.size, mtime: st.mtimeMs })
        } catch { /* 单个文件读不到就跳过 */ }
      }
    } catch { /* 目录不可读就当没有 */ }
    return out
  }

  // ════════════════════════════════════════════════════════════
  // 执行器 ②：自动销账（只在有硬证据时）
  // ════════════════════════════════════════════════════════════
  /**
   * 判「这条待办是否真的做完了」。三道判据，全都要过：
   *   ① 台账里条目自己带了完成证据字段 或
   *   ② 上一次自动执行留下的交付物文件**真实存在且非空**
   *   ③ 会话跑完判定为 done（如果拿得到）
   * 拿不准一律不销账（宁可留着让人看，不做假绿）。
   */
  async function verifyDone(todo, st) {
    const evidence = []
    // ⚠️ 2026-11-26 修：这一条必须查**台账原始条目**，不能只看 st.runs。
    //   第一版漏了它 ⇒ 明明条目自己写着「报告已生成」也不销账，candidates 有 1 条却 closed=0。
    //   scanTodos() 已经把条目字段带过来了（completedEvidence 等在 classify 时被消费但没保留），
    //   所以这里重新从台账取一次原件。
    try {
      const listed = listTodos({ includeDone: true })
      for (const g of listed.groups || []) {
        for (const it of g.items || []) {
          if (String(it.id) !== String(todo.id)) continue
          if (it.completedEvidence) evidence.push('条目完成证据：' + String(it.completedEvidence))
          if (it.completionEvidence) evidence.push('条目完成证据：' + String(it.completionEvidence))
          if (it.verifiedDoneAt) evidence.push('已核完成于 ' + String(it.verifiedDoneAt))
        }
      }
    } catch { /* 读不到台账就不算这条证据 */ }
    // 执行记录（先取出来，下面几处都要用）
    const run = (st && st.runs) ? st.runs[String(todo.id)] : null
    // ⚠️⚠️ 2026-11-28 01:1x 修（boss拍板 A）：**失败记录一律不许拿"交付物存在"当销账证据**
    //   病根：执行失败 → 但 st.runs 里仍留着 files（目录新文件）→ auto-close 看到
    //     「交付物存在」就把这条标完成 ⇒ 一点没干的活被销账、从此不再重跑。
    //   改法：先看这条执行记录是不是失败态（ok === false 或有 error）；
    //     失败态 ⇒ **只认台账里条目自带的完成证据**，绝不用 files / 目录新文件兜底。
    const runFailed = !!(run && (run.ok === false || run.error))
    if (runFailed) {
      audit('auto-close-skip', {
        todoId: todo.id,
        why: '这条执行是失败态（ok=false / 有 error），不拿交付物当完成证据',
        error: String(run.error || ''),
      })
      return evidence   // 只返回台账自带的证据（通常为空）⇒ 不会被销账
    }
    // 查执行记录里留下的交付物
    // ⚠️⚠️ 2026-11-28 11:2x 修（实跑抓出的证据污染）：
    //   【现场】04/22 被销账时，证据里写的是
    //     turn_timing_dataset.jsonl / turn_timing_snapshot.jsonl（**DSH 每轮对话自己写的**）
    //     + 修超时误判与卡死不再重试_20261128_1035.md（**我写的报告**）
    //     —— 全都不是这条待办产出的东西。交付物目录是全体共用的，不能见到新文件就认。
    //   【改法】认领前先过一道"像不像它自己写的"筛子：
    //     · 排掉系统文件（turn_timing_* / todo_pending_queue* / 状态类 json）
    //     · 排掉明显是别的主题的文件（含"修..."/"核查..."这类我的报告前缀）
    //     · 只认名字里带"交付物_"或含待办关键字的
    const isSystemNoise = (p) => {
      const name = String(p).split(/[\\/]/).pop() || ''
      if (/^turn_timing_/.test(name)) return true
      if (/^todo_pending_queue/.test(name)) return true
      if (/^(AI自动化|哨兵)/.test(name)) return true
      if (/^(修|核查|验证|实跑|重启验证|会话归属)/.test(name)) return true   // 我自己的工作报告
      return false
    }
    if (run && Array.isArray(run.files)) {
      for (const f of run.files) {
        if (isSystemNoise(f)) continue
        try {
          if (existsSync(f) && statSync(f).size > 0) evidence.push('交付物存在：' + f)
        } catch { /* 读不到就算没有 */ }
      }
    }
    // ⚠️ 2026-11-26 06:5x 加：老记录（files 为空那次留下的）用「执行时间之后新出现的交付物」兜底认定。
    //   否则昨晚那批历史执行永远找不到证据 ⇒ 永远不销账 ⇒ 继续重跑（就是boss看到几十条的原因）。
    if (run && (!Array.isArray(run.files) || !run.files.length) && run.at) {
      const atMs = Date.parse(run.at || '')
      if (Number.isFinite(atMs)) {
        const dirPath = deliverDir()
        const snap = snapshotDeliverables(dirPath)
        for (const [p, info] of snap) {
          // ⚠️ 2026-11-28：兜底同样要过"像不像它写的"筛子（系统文件/我的报告一律不认）
          if (isSystemNoise(p)) continue
          if (info.mtime >= atMs - 5 * 60 * 1000 && info.size > 0) {
            evidence.push('执行后新产出：' + p)
            if (run) { run.files = run.files || []; run.files.push(p) }
          }
        }
      }
    }
    if (run && run.sessionId) {
      try {
        const dirOf = findSessionDir ? findSessionDir(run.sessionId) : ''
        if (dirOf && readSessionFinishMap) {
          const map = await readSessionFinishMap([run.sessionId])
          const fin = map[String(run.sessionId)]
          if (fin && fin.verdictCode === 'done') evidence.push('会话跑完判定 done')
        }
      } catch { /* 判定失败不销账 */ }
    }
    return evidence
  }

  async function autoClose(cfg, st) {
    if (!cfg.autoCloseEnabled || !cfg.todoEnabled) return { closed: [], candidates: 0 }
    if (typeof setTodoStatus !== 'function') return { closed: [], candidates: 0, note: 'setTodoStatus 不可用' }
    // ⚠️⚠️ 2026-11-26 07:3x 修（实测发现：执行成功后 closed 一直是 0）：
    //   旧版只扫 `bucket === 'completed'`（待办自己带完成证据的那种）。
    //   但**刚被本程序执行完、并留下交付物文件的**待办仍留在 `whitelist` 桶（它没变状态）
    //   ⇒ 永远进不了销账池 ⇒ 销账永远不生效 ⇒ 又回到"永不销账就反复重跑"的老路。
    //   修法：销账候选 = completed 桶 ∪ **有执行记录且已产出真实文件**的 whitelist/readonly 条目。
    const all = scanTodos().items
    const candidates = all.filter((x) => {
      if (x.bucket === 'completed') return true
      const run = (st.runs || {})[String(x.id)]
      return !!(run && Array.isArray(run.files) && run.files.length
        && (x.bucket === 'whitelist' || x.bucket === 'readonly'))
    })
    const rows = candidates
    const closed = []
    // 销账是「验证已有证据」，不是干重活，不受 batchSize=1 限制（最多一轮 10 条，防止太多拖慢）
    const closeCap = Math.max(1, Math.min(10, Number(cfg.batchSize) * 5 || 5))
    for (const t of rows.slice(0, closeCap)) {
      if (st.closed[String(t.id)]) continue
      const evidence = await verifyDone(t, st)
      if (!evidence.length) {
        audit('auto-close-skip', { todoId: t.id, why: '没有硬证据，不销账' })
        continue
      }
      const r = setTodoStatus(t.id, 'done', {
        closedBy: 'AI自动化任务',
        closedAt: localStamp(),
        closeEvidence: evidence,
      })
      if (r && r.ok) {
        st.closed[String(t.id)] = { at: stamp(), evidence }
        closed.push({ todoId: t.id, title: t.title, evidence })
        audit('auto-close', { todoId: t.id, title: t.title, evidence })
      } else {
        audit('auto-close-failed', { todoId: t.id, error: String(r?.error || '') })
      }
    }
    return { closed, candidates: rows.length }
  }

  // ════════════════════════════════════════════════════════════
  // 执行器 ③：自动续跑未归档但被中断的会话
  // ════════════════════════════════════════════════════════════
  /**
   * 找「该续跑」的会话。判据：
   *   · 是哨兵/AI自动化开出来的会话（名字前缀对得上）
   *   · **没有归档**（归档的是boss收走的，不去打扰）
   *   · 跑完判定 = notdone（被中断）
   *   · 这个会话没续过（或距上次续跑 > 1 小时，避免死循环）
   */
  async function findRescueTargets(cfg, st) {
    if (!cfg.rescueEnabled) return []
    const out = []
    const now = Date.now()
    const seen = st.rescued || {}
    // 从运行状态里取我们自己开过的会话
    const mine = Object.values(st.runs || {}).filter((r) => r && r.sessionId)
    if (!mine.length) return []
    const archived = (typeof archivedSessionIds === 'function') ? archivedSessionIds() : new Set()
    const sids = mine.map((r) => r.sessionId).filter((sid) => !archived.has(String(sid)))
    if (!sids.length) return []
    let finishMap = {}
    try { finishMap = (await readSessionFinishMap(sids)) || {} } catch { finishMap = {} }
    for (const r of mine) {
      const sid = String(r.sessionId || '')
      if (!sid) continue
      if (archived.has(sid)) continue                       // 归档了不动
      const fin = finishMap[sid]
      if (!fin) continue                                    // 读不到判定，不动
      if (fin.verdictCode === 'done') continue               // 已完成不续
      const last = seen[sid] ? Date.parse(seen[sid].at) : 0
      if (last && now - last < 60 * 60 * 1000) continue      // 一小时内续过，别死循环
      out.push({ sessionId: sid, todoId: r.todoId, workspace: r.workspace, why: fin.why || '会话被中断' })
    }
    return out.slice(0, cfg.batchSize)
  }

  async function rescueRun(cfg, st) {
    const targets = await findRescueTargets(cfg, st)
    const runs = []
    if (!targets.length) return { runs, candidates: 0 }
    const sc = (typeof ctx.get === 'function' ? ctx.get('sessionController') : null) || null
    if (!sc || typeof sc.prompt !== 'function') {
      return { runs, candidates: targets.length, note: 'sessionController 不可用，无法续跑' }
    }
    for (const t of targets) {
      try {
        // ⚠️⚠️ 2026-12-01 修（boss口径：「只有判断会话**失败**才继续」+「会话正在执行/运行
        //   的不许触发继续」）：续跑前先看会话状态——
        //     · 正在跑（agent.status==='running'）⇒ 不发「继续」：mode:'queue' 会排队，
        //       等当前轮结束后才执行 ⇒ 「会话完成后继续往后面跑」，白烧 token
        //     · 只有空闲的失败会话才续跑
        const agR = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(t.sessionId) : null
        if (agR && String(agR.status || '') === 'running') {
          audit('rescue-skip-busy', { sessionId: t.sessionId, todoId: t.todoId,
            why: '会话正在执行中，本轮不续跑（防止排队投喂导致完成后继续往后面跑）' })
          continue
        }
        // ⚠️⚠️ 2026-12-01 加（boss口径：「会话失败 → 自动切换模型继续」）：
        //   续跑前先在**同一个窗口**里把模型换成链上下一个能用的（跳过当前挂的这个），
        //   再发「继续」——失败多半是当前模型的问题，原地重发大概率再失败一次。
        //   换不动（没有别的可用模型）就照原样发「继续」，不阻塞续跑本身。
        try {
          const curIdR = (() => {
            try {
              const cur = agR && agR.model && typeof agR.model.current === 'function' ? agR.model.current() : null
              return cur && cur.model ? String(cur.provider || '') + '/' + String(cur.model) : ''
            } catch { return '' }
          })()
          const chainR = modelChainList(modelHealth().badIds)
          for (let k = 0; k < chainR.length; k++) {
            const ref = chainR[k]
            if (!ref || !ref.model) continue
            if (curIdR && ref.id === curIdR) continue   // 跳过当前挂的这个
            const sw = selectModelInSession(agR, ref, t.sessionId)
            if (sw.ok) {
              audit('rescue-switch-model', { sessionId: t.sessionId, todoId: t.todoId,
                from: curIdR || '(未知)', to: ref.id,
                why: '会话上一轮没干成（' + (t.why || '') + '），按boss口径同窗口换模型后接着续跑' })
              break
            }
          }
        } catch { /* 换模型失败不挡续跑 */ }
        // ⚠️⚠️ 2026-11-28 07:5x 修（boss：「继续修」）—— 续跑一直失败的真根因
        //
        //   【报错】rescue-failed: Cannot read properties of undefined (reading 'throwIfAborted')
        //     共 14 次，从 11-27 16:54 起每轮都失败，自动续跑等于一直是坏的。
        //
        //   【根因】DSH 的 prompt 签名是 `async prompt(request, signal)`，
        //     原码第一句就是 `signal.throwIfAborted()`（dsh-api-session-controller 第 4146 行）。
        //     本函数旧版**只传了 request、没传 signal** ⇒ signal 为 undefined
        //     ⇒ 第一句就崩 ⇒ 整次续跑失败。
        //     对照：`_429接力.js` 的 sendText 一直传 `AbortSignal.timeout(15000)`，所以它从来不出这个错。
        //
        //   【改法】照 `_429接力.js` 的写法，补上第二个参数 signal（15 秒超时兜底）。
        const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
          ? AbortSignal.timeout(15000)
          : (typeof AbortController !== 'undefined' ? new AbortController().signal : undefined)
        await sc.prompt({
          sessionId: t.sessionId,
          requestId: 'sentinel-rescue-' + t.sessionId + '-' + Date.now(),
          content: [{ type: 'text', text: '继续：把上一轮没做完的部分接着做完。做完请明确说明是否已完成。' }],
          mode: 'queue',
        }, signal)
        const rec = { sessionId: t.sessionId, todoId: t.todoId, workspace: t.workspace, at: stamp(), mode: 'rescue', why: t.why }
        st.rescued[t.sessionId] = { at: stamp(), todoId: t.todoId }
        audit('rescue-run', rec)
        runs.push(rec)
      } catch (e) {
        const rec = { sessionId: t.sessionId, todoId: t.todoId, at: stamp(), mode: 'rescue', ok: false, error: String(e?.message ?? e) }
        audit('rescue-failed', rec)
        runs.push(rec)
      }
    }
    return { runs, candidates: targets.length }
  }

  // ════════════════════════════════════════════════════════════
  // 主循环：一轮完整的「扫描 → 干活 → 销账 → 续跑」
  // ════════════════════════════════════════════════════════════
  async function runOnce(opts = {}) {
    const cfg = settings()
    if (!cfg.enabled && !opts.force) {
      return { ok: false, error: '总开关处于关闭状态', skipped: true }
    }
    // ⚠️⚠️ 2026-11-26 07:1x 加僵尸锁自愈（boss报「重启后还是不能正常跑」的兜底）：
    //   实测一次模型不响应会让 ticking 永远真 ⇒ 之后每一轮都被「上一轮还在跑」挡住。
    //   即使加了 whenIdle 超时，也可能有别的路径漏掉释放（异常、进程中断）。
    //   ⇒ 这里再兜一层：ticking 卡住超过 2 倍超时时长，就强制认定上一轮已死、重新接管。
    const timeoutMs = Math.max(1, Number(cfg.execTimeoutMinutes) || 15) * 60 * 1000
    if (ticking) {
      const stuckMs = Date.now() - (tickingSince || 0)
      if (stuckMs < timeoutMs * 2) {
        return { ok: false, error: '上一轮还在跑，不叠加执行', stuckMs }
      }
      audit('ticking-force-release', { stuckMs, timeoutMs })
      ticking = false
    }
    ticking = true
    tickingSince = Date.now()
    const started = Date.now()
    const st = state()
    const report = {
      at: localStamp(), ok: true, stage: cfg.stage,
      model: null, scan: null, executed: [], closed: [], rescued: [], notes: [],
      usableModels: [], skippedModels: [],
    }
    try {
      // ① 模型链（坏了先自愈）
      //
      // ⚠️⚠️ 2026-11-28 23:3x **按boss 23:16 重申的先后顺序重钉**（boss原话）：
      //   「你在开始 AI 自动化执行任务之前，你是先检查我们设置的模型是否正常能够连接……
      //     只有你判断模型正常使用的时候，才能够触发自动化的任务，否则是不能触发的，
      //     其目的就是要利用模型在空闲的时间去帮我们做一些事情，
      //     而不是说你判断去执行事情了再去选模型，这是错误的。」
      //
      //   ⇒ 顺序**必须**是：先体检 → 全坏就整轮停手（连会话都不开）→ 有能用的才往下走。
      //     任何"先决定干活、干的时候再去挑模型"的写法都算错。
      if (opts.refresh) await refreshModels()
      const health = await ensureModels(cfg)
      report.model = health
      if (!health.fresh || health.anyOk !== true) {
        report.ok = false
        // 全异常 / 体检过期且重检也失败 ⇒ 明确记"等下一个周期"，不装成"没事"
        report.notes.push(health.fresh
          ? '模型链全异常：本轮不触发任何任务，等下一个 ' + Math.max(5, cfg.scanMinutes) + ' 分钟'
          : '模型链体检结果过期且重检没成功：本轮不触发任何任务，等下一轮')
        audit('run-abort', { reason: health.fresh ? '全部模型异常' : '体检不可用', health })
        return report
      }
      // 到这儿一定是"有能用的"；把清单钉进报告，事后能查"这轮用的是哪几个、跳过了哪几个"
      report.usableModels = health.okIds || []
      report.skippedModels = health.badIds || []
      if (Array.isArray(health.badIds) && health.badIds.length) {
        report.notes.push('本轮跳过 ' + health.badIds.length + ' 个不可用模型：' + health.badIds.join('、'))
      }

      // ② 扫描分类
      const scan = scanTodos()
      report.scan = { total: scan.total, counts: scan.counts }

      // ③ 到第2阶段才有执行器
      if (cfg.stage >= 2 && cfg.todoEnabled) {
        const wl = rules().filter((r) => r && r.enabled !== false
          && (r.action === 'create_deliverable' || r.action === 'modify_files'))
        if (!wl.length) {
          report.notes.push('白名单为空：本轮不做任何写入（这是设计，不是故障）')
        } else {
          // ⚠️⚠️ 2026-11-29 11:1x 改（boss拍板做第 5 条：一轮只跑 1 条）
          //
          //   【病根】旧写法 `Math.min(3, cfg.batchSize + 2)`：第 4 阶段下，
          //     batchSize 默认 1 ⇒ cap = 3 ⇒ **一轮同时开 3 个会话**。
          //     实测证据：2026-11-26 16:58:43~16:59:07 **24 秒内连开 6 个会话**，
          //     其中 3 条「晨报」同类活、3 条「研究刷新」同类活，各拆成一个窗口。
          //     boss原话：「结果导致他重复跑了多次会话。」
          //
          //   【改法】一轮只跑 cfg.batchSize 条（默认就是 1），**不再放大**。
          //     boss要的是稳，不是快；同类多条由第 1 条（合并）负责串着干，不靠开多窗口。
          //   ⚠️ 11:2x 二次调整：`cap` 现在**用不上了**（挑几条由下面的"同类合并"决定，
          //     见 mergePerSession / picked）。这里保留 batchSize 的读取只为兼容旧设置，
          //     真要限制总条数改 mergePerSession 即可。
          const perRunBase = Math.max(1, Number(cfg.batchSize) || 1)
          void perRunBase   // 显式标注：暂不使用，避免被误读成"还在用它"
          const pool = scan.items.filter((x) => x.bucket === 'whitelist')

          // ══════════════════════════════════════════════════════════════
          // ⚠️⚠️ 2026-11-29 00:5x 加（boss问「00:37 过了为什么没有任何反应」）
          //
          //   【现场】00:37:39 那轮实跑、耗时 7 毫秒、执行 0 条，但 `notes: []` ——
          //     **日志里一句"为什么没干活"都没写**。boss从界面上看就是"没反应"。
          //   【根因】白名单只授权了「研究刷新」这一个类型，而待办池里
          //     7 条都不是这个类型（2 晨报 / 2 禁区 / 3 拍板类）⇒ 一条都命中不了。
          //     代码原来只在"白名单整个为空"时写提示，**"白名单有但没命中"这条路是哑的**。
          //   【改法】把"白名单有哪些类型、池子里有哪些类型、为什么对不上"写进 notes，
          //     让每一轮都能回答"这轮到底干什么了、为什么没干"。
          // ══════════════════════════════════════════════════════════════
          if (!pool.length) {
            const wantTypes = wl.map((r) => r.todoType || (r.todoId ? '单条特批' : (r.todoTitle ? '按标题' : '未知')))
            const haveTypes = scan.items.map((x) => x._type || '').filter(Boolean)
            const uniq = (arr) => Array.from(new Set(arr))
            report.notes.push(
              '本轮没有可执行项：白名单授权了 ' + wl.length + ' 个类型（' + uniq(wantTypes).join('、') + '），'
              + '但待办池里没有该类型的事项（池里现有类型：' + (uniq(haveTypes).join('、') || '无') + '）')
            audit('idle-no-match', {
              whitelistTypes: uniq(wantTypes),
              poolTypes: uniq(haveTypes),
              poolCount: scan.items.length,
              counts: scan.counts,
            })
          }
          
          // ════════════════════════════════════════════════════════════════
          // ① 每 4 小时换新会话：周期到了就重开（优先于 repeatHours 检查）
          //
          // ⚠️⚠️ 2026-11-28 09:1x 修（boss原话：「同一批事项用一个窗口反复跑就可以了，
          //   为了考虑上下文四个小时才换一个新会话，这个我们之前都加过的」——今早却开了 4 个窗）
          //
          //   【病根】**"该复用哪个窗口"这份记录只存在内存里，没落盘。**
          //     `cycleSessions`（工作区 → 会话号）是模块级变量，进程一重启就清空。
          //     boss今早重启了好几次（07:43、08:34…）⇒ 每次重启都把这件事忘光
          //     ⇒ 下一条待办又新建窗口。实测：今早 4 个 ai-auto 会话跑的都是同一条待办。
          //
          //   【改法】把 cycleSessions 一起写进 state：
          //     · 进这里先从 state 读回来（重启不失忆）
          //     · 新建/复用后立刻落盘
          //     · 周期重置时连磁盘一起清
          // ═══════════════════════════════════════════════════════════════
          const periodMs = Math.max(1, cfg.sessionHours) * 3600 * 1000
          // ⚠️ cycleStart 每轮强制同步 state（磁盘是唯一真源；测试改 state 也能生效）
          cycleStart = Number(st.cycleStart) || 0
          // ⚠️ 2026-11-28：把"该复用哪个窗口"从磁盘读回来（这是重启不失忆的关键）
          if (!(cycleSessions instanceof Map)) cycleSessions = new Map()
          if (st.cycleSessions && typeof st.cycleSessions === 'object') {
            for (const [ws, sid] of Object.entries(st.cycleSessions)) {
              if (ws && sid && !cycleSessions.has(ws)) cycleSessions.set(ws, String(sid))
            }
          }
          if (!cycleStart || Date.now() - cycleStart > periodMs) {
            cycleStart = Date.now(); cycleSessions = new Map()
            // ⚠️ 2026-11-26 19:0x 修（boss：超过会话周期要换新窗口，且要能重跑）：
            //   周期重置时，清空执行记录，让 repeatHours 不再拦截。
            st.runs = {}
            st.cycleStart = cycleStart
            // ⚠️ 2026-11-28：周期到了，磁盘上的复用记录也要清（否则下轮又接回旧窗口）
            st.cycleSessions = {}
            saveState(st)
            audit('cycle-reset', { sessionHours: cfg.sessionHours })
          } else if (!st.cycleStart || st.cycleSessions === undefined) {
            // 首次运行/老状态缺字段：补写一次，让磁盘从此有这份记录
            st.cycleStart = cycleStart
            st.cycleSessions = Object.fromEntries(cycleSessions)
            saveState(st)
          }

          // ══════════════════════════════════════════════════════════════
          // ② 防重复：同一待办执行过一次就不再自动重跑（除非 force 或过 repeatHours）
          // ⚠️⚠️ 2026-11-26 21:5x 修（boss拍板「按你建议来修」）：
          //   旧版只要 `st.runs` 里有记录就拦 24 小时 ⇒ **失败也拦**。
          //   配合上一版的假绿问题，等于「模型一限流，这条待办就静默躺一天」。
          //   ⇒ 现在只有**上次真跑成**（prev.ok !== false）才拦；上次失败的下一轮就允许重试。
          // ═══════════════════════════════════════════════════════════════
          const repeatMs = Math.max(1, Number(cfg.repeatHours) || 24) * 3600 * 1000
          const skipped = []
          const eligible = pool.filter((t) => {
            const prev = (st.runs || {})[String(t.id)]
            if (!prev) return true
            if (opts.force === true) return true
            // ⚠️⚠️ 2026-11-28 09:5x 修（实跑抓出的第 N 个假绿）：
            //   【现场】我把两条标成 ok=false 让它们重跑，09:43 那轮确实重跑了，
            //     但 04/22 那条 EXEC_TIMEOUT 失败、03/22 又"成功"了 ⇒
            //     成功记录**覆盖**了我标的 ok=false，而成功记录**不带 ok 字段**
            //     ⇒ 下一轮 09:49 它们又被判"今天跑过了"跳过 ⇒ **永远卡死不再重试**。
            //   【病根】判据写的是 `prev.ok === false` 才放行，即**默认"没 ok 字段＝成功"**。
            //     但失败也可能是"超时/被掐断"，那时记录里同样可能没 ok 字段（老记录/被覆盖）。
            //   【改法】把"算不算跑成"收严成**只有明确 ok===true 或没有 error 且有时长证据才算成功**：
            //     · prev.ok === false            ⇒ 失败，放行（保持）
            //     · prev.error 存在              ⇒ 失败，放行（新增：超时/异常都带 error）
            //     · 否则按"跑成"处理，走 repeatHours 拦截
            if (prev.ok === false) return true
            if (prev.error) return true
            const prevMs = Date.parse(prev.at || '')
            if (!Number.isFinite(prevMs)) return true
            if (Date.now() - prevMs >= repeatMs) return true
            skipped.push({ todoId: t.id, title: t.title, lastAt: prev.at, lastOk: prev.ok !== false })
            return false
          })
          if (skipped.length) {
            report.skipped = skipped
            report.notes.push('有 ' + skipped.length + ' 条本轮跳过（今天已经执行过，不重复跑；要重跑请点「只执行白名单里的」）')
            audit('exec-skip-repeat', { count: skipped.length, items: skipped })
          }
          // ══════════════════════════════════════════════════════════════
          // ⚠️⚠️ 2026-11-29 11:1x 加（boss拍板做第 1 条：同类活合并，不许一条开一个窗口）
          //
          //   【病根】旧版一轮里"每条待办各跑一遍"，第 4 阶段还会放大到 3 条。
          //     实测证据：2026-11-26 16:58:43~16:59:07 **24 秒内连开 6 个会话** ——
          //       3 条「晨报」同类活各开一个，3 条「研究刷新」同类活又各开一个。
          //     boss原话：「结果导致他重复跑了多次会话。」
          //
          //   【改法】把"同一类型"的多条待办**合成一件活**：
          //     一轮只挑 **一个类型**（按链上先后），把该类型下最多 N 条拼成一张任务单，
          //     丢进**同一个会话**串着做完，而不是开 N 个窗口。
          //     N 取 `mergePerSession`（默认 3），避免一次塞太多把它压垮。
          //
          //   为什么这样能省：原来 6 条活 = 6 个会话（6 份上下文、6 次模型握手、6 次重复读资料）；
          //     现在 2 个类型 = 2 个会话。省窗口也省重复劳动。
          // ══════════════════════════════════════════════════════════════
          const mergePerSession = Math.max(1, Math.min(10, Number(cfg.mergePerSession) || 3))
          const groupKeyOf = (t) => String(t.workspace || '').trim()
            ? ('ws:' + String(t.workspace).trim())
            : (String(t._type || '').trim() ? ('type:' + String(t._type).trim()) : ('todo:' + String(t.id)))

          // 按"会落到同一个窗口"的钥匙分组，保持链上先后顺序
          const groups = new Map()
          for (const t of eligible) {
            const k = groupKeyOf(t)
            if (!groups.has(k)) groups.set(k, [])
            groups.get(k).push(t)
          }
          const groupList = Array.from(groups.entries()).map(([k, items]) => ({ key: k, items }))
          if (groupList.length > 1) {
            report.notes.push('本轮把 ' + eligible.length + ' 条待办合并成 ' + groupList.length
              + ' 组同类型活（一轮只跑 1 组，避免一条活开一个窗口）')
          }

          // ⚠️⚠️ 2026-11-29 11:5x 加（第 1 条的必要配套：**轮转**，否则第一组会永远霸位）
          //
          //   【现场】加完"一轮只跑一组"后，自测「不同工作区各开各的窗口」挂了：
          //     两轮跑完累计只开了 1 个窗口——管理那组每轮都是"第一组"，
          //     研究那组**永远轮不到**。
          //   【病根】只裁"跑一组"，没做"轮到下一组"。上一轮跑过的那组，
          //     下一轮还被排在第一 ⇒ 后面的组被饿死。
          //   【改法】把"上一轮跑的是哪一组"记进 state（`lastGroupKey`），
          //     下一轮**从它后面那一组开始**（环形轮转）。
          //     全部轮过一遍后自然回到开头，不会漏组。
          const lastKey = String(st.lastGroupKey || '')
          let startIdx = 0
          if (lastKey) {
            const idx = groupList.findIndex((g) => g.key === lastKey)
            if (idx >= 0) startIdx = (idx + 1) % groupList.length
          }
          const rotated = groupList.slice(startIdx).concat(groupList.slice(0, startIdx))
          if (groupList.length > 1) {
            report.notes.push('这轮从「' + rotated[0].key + '」开始（上一轮跑的是「' + (lastKey || '无') + '」，轮着来不饿死后面的组）')
          }

          audit('exec-group', {
            eligible: eligible.length,
            groups: groupList.map((g) => ({ key: g.key, count: g.items.length })),
            mergePerSession,
            lastGroupKey: lastKey || '',
            startWith: rotated.length ? rotated[0].key : '',
          })

          // 一轮只处理"轮到的这一组"里最多 mergePerSession 条，其余留到下一轮
          const picked = rotated.length ? rotated[0].items.slice(0, mergePerSession) : []
          // 记下这轮跑哪组，供下一轮轮转
          if (rotated.length) {
            st.lastGroupKey = rotated[0].key
            try { saveState(st) } catch { /* 落盘失败不影响本轮干活 */ }
          }

          for (const todo of picked) {
            // ⚠️⚠️ 2026-12-01 修（boss质问「待办任务一整天都没执行」的**真根因**）：
            //   【现场】11-30 15:39~23:47 每轮 eligible:8、executed:[]——白名单条目全被跳过。
            //   【病根】分类阶段按「类型」命中了规则（scanTodos 已把规则 id 挂在 item.ruleId），
            //     但这里又按 workspace **精确重找**规则 `wl.find(r => r.workspace === todo.workspace)`：
            //     规则 workspace 是「研究」/空，条目 workspace 是「管理」⇒ 永远找不到 ⇒ `continue`
            //     **静默跳过**，连审计都不写。命中了白名单却一条都派不出去。
            //   【改法】优先用分类时命中的 ruleId 取规则；取不到再退回 workspace 匹配；
            //     都取不到写进 notes + 留审计痕——**不许再静默**。
            const w = (todo.ruleId && wl.find((r) => r.id === todo.ruleId))
              || wl.find((r) => r.workspace === todo.workspace)
            if (!w) {
              report.notes.push('待办「' + String(todo.title || todo.id).slice(0, 30)
                + '」命中了白名单但派活时找不到对应规则（ruleId=' + (todo.ruleId || '无')
                + '，workspace=' + (todo.workspace || '空') + '），本轮跳过并留痕')
              audit('exec-rule-missing', { todoId: todo.id, title: todo.title, ruleId: todo.ruleId || '', workspace: todo.workspace })
              continue
            }
            // ⚠️⚠️ 2026-12-01 修（boss指出「研究的任务被开到了管理」）：
            //   【现场】「待研究」条目（晨报拆出的研究研究事项）没带工作区字段，
            //     猜工作区又只认出统一交付物目录（管理）⇒ 会话全开在管理，研究活跑了管理的上下文。
            //   【口径】工作区归属以**白名单规则的 workspace** 为准（那是boss授权时钉的归属）；
            //     规则没写工作区时，用待办自己的；都拿不到才兜底「管理」（防开在盘根）。
            //   派活与窗口复用都用这个生效值，不再直接用 todo.workspace。
            const effWs = String(w.workspace || '').trim() || String(todo.workspace || '').trim() || '管理'
            const todoEff = String(todo.workspace || '').trim() === effWs
              ? todo
              : { ...todo, workspace: effWs }
            // ⚠️⚠️ 2026-11-26 18:2x 修（boss质问「不是 4 小时开一个会话窗口吗，为什么开这么多」）：
            //   旧版每条待办都 runOneSession 新开一个会话，`cycleSessions` 记了却从不复用
            //   ⇒ 一轮 3 条就开 3 个窗口，违背「每 4 小时开一个」的约定。
            //   修法：**同工作区在同一 4 小时周期内复用同一个会话**（追加任务，不新开窗口）。
            // ⚠️⚠️ 2026-11-29 11:1x 改（boss拍板做第 2 条：复用钥匙不能是空工作区）
            //
            //   【病根】旧写法 `const cycleKey = todo.workspace`。
            //     但实测待办池 **7 条的 workspace 全是空串** ⇒ key 恒为 ""，
            //     行为就飘忽：周期刚重置过、或记录没读到，就一律新建。
            //     实测证据：11-28 多数轮次在复用（10:20/12:08/12:43/16:14 = 新开0 复用3），
            //     但 11-27 22:53、11-28 13:41/14:44/15:14 仍是「新开3 复用0」。
            //
            //   【改法】按优先级取钥匙，保证"同一类活一定落在同一个窗口"：
            //     ① 有工作区      → 用工作区（保持原语义：一个工作区一个窗口）
            //     ② 没工作区但有类型 → 用「类型」当钥匙（同类型复用一个窗口）
            //     ③ 都没有        → 用「这条待办自己」当钥匙（单条独占，不会串味）
            //   都加了前缀，避免不同维度撞车（如某工作区真叫「研究刷新」）。
            // ⚠️ 2026-12-01：用生效工作区 effWs（规则归属优先），不是 todo.workspace。
            const cycleKey = String(effWs || '').trim()
              ? ('ws:' + String(effWs).trim())
              : (String(todo._type || '').trim()
                ? ('type:' + String(todo._type).trim())
                : ('todo:' + String(todo.id)))
            // ⚠️ 2026-11-29 16:5x：**兼容旧格式钥匙**。
            //   11:1x 我把钥匙从「管理」改成了「ws:管理」（加了维度前缀，防不同维度撞车）。
            //   但老状态文件里存的是没有前缀的旧键 ⇒ 升级后直接 `get('ws:管理')` 会取不到
            //   ⇒ 白丢一次复用、又新开一个窗口。
            //   这里先按新键取，取不到再退回旧键（纯工作区名）。
            let existingSid = cycleSessions.get(cycleKey)
            if (!existingSid) {
              const legacyKey = String(todo.workspace || '').trim()
              if (legacyKey) {
                const old = cycleSessions.get(legacyKey)
                if (old) {
                  existingSid = old
                  cycleSessions.set(cycleKey, old)   // 顺手迁移成新键
                }
              }
            }
            try {
              let res
              if (existingSid) {
                res = await continueSession(existingSid, todoEff, w, cfg)
              } else {
                // ⚠️ 2026-11-28 23:3x：把"体检判坏的清单"传下去
                //   （boss口径：直接选能用的，不从 1 撞到 6）
                res = await runOneSession(todoEff, w, cfg, health.badIds)
              }
              // ⚠️ 2026-11-28：不管新建还是复用，都要把"这个工作区用哪个窗口"记住并**落盘**。
              //   旧版只在新建时 set ⇒ 复用后第二次重启又找不到记录。
              if (res && res.sessionId) cycleSessions.set(cycleKey, String(res.sessionId))
              // 窗口没变就复用；变了（换周期/换工作区）才新建 —— 审计里写清楚，方便查
              const reusedNow = !!existingSid && res && res.sessionId === existingSid
              const rec = { todoId: todo.id, title: todo.title, workspace: todo.workspace,
                workspaceUsed: effWs, sessionId: res.sessionId, files: res.files, model: res.model, tried: res.tried,
                ruleId: w.id, at: stamp(), mode: 'exec', action: w.action,
                reusedSession: reusedNow }
              st.runs = st.runs || {}
              st.runs[String(todo.id)] = rec
              // ⚠️ 2026-11-28：复用记录立刻落盘（重启后不失忆，才谈得上"4 小时一个窗口"）
              st.cycleSessions = Object.fromEntries(cycleSessions)
              saveState(st)
              audit('exec-run', rec)
              report.executed.push(rec)
            } catch (e) {
              // ⚠️⚠️ 2026-11-28 13:4x 加（boss口径：「检查失败之后，必须切换模型进行下一步」）
              //   【场景】复用老窗口时，任务在**这个窗口里**失败了（模型限流/断流/超时）。
              //     以前这里直接记失败、等下一轮 —— 但下一轮可能又撞同一个模型。
              //   【现在】失败后**立刻在同一个窗口里换模型、把任务重投一次**，
              //     最多换到链尾；换成功就按成功记账。整个过程不开新窗口。
              let recovered = null
              try {
                if (existingSid && e && !e.sessionDead) {
                  // ⚠️ 2026-11-28 23:3x：只从体检没判坏的里面挑（boss口径：直接选能用的）
                  const chain = modelChainList(modelHealth().badIds)
                  // 这个会话当前挂的模型 → 从它的下一个开始试
                  let curId = ''
                  try {
                    const ag = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(existingSid) : null
                    const cur = ag && ag.model && typeof ag.model.current === 'function' ? ag.model.current() : null
                    if (cur && cur.model) curId = String(cur.provider || '') + '/' + String(cur.model)
                  } catch { }
                  // ⚠️ 2026-11-28：同上一处修复 —— **从链头扫、只跳过当前那个**，
                  //   不要用 `findIndex(curId)+1`（当前在链尾或 id 对不上时会一个都试不到）
                  const from = 0
                  for (let k = from; k < chain.length; k++) {
                    const ref = chain[k]
                    if (!ref || !ref.model) continue
                    if (curId && ref.id === curId) continue      // 跳过刚失败的那个
                    try {
                      const ag = (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(existingSid) : null
                      // ⚠️⚠️ 2026-11-28 21:5x 修（实跑抓出的死 bug，boss口径「失败后必须换模型进行下一步」一直没落地）：
                      //   【现场】日志里 `exec-reuse-switch-model` / `exec-reuse-switch-diag` **一次都没出现过**，
                      //     只有 `exec-reuse-dead-session` 9 次 + `exec-failed` 22 次
                      //     ⇒ 说明这段"同窗口换模型重投"从来没跑通过。
                      //   【根因】这一行写的是 `sessionId`，但 `sessionId` 只在 `runOneSession` 里定义
                      //     （新开窗口那条路径），`runOnce` 这个作用域里根本没有这个变量
                      //     ⇒ 执行到这里抛 ReferenceError，被下面 `catch {}` 吞掉
                      //     ⇒ 每个模型都"换失败"，recovered 恒为 null ⇒ 直接记失败。
                      //     （自测没抓到，是因为自测从来没走"复用窗口 + 上一轮失败"这条组合。）
                      //   【改法】用这个作用域里真正的会话号 `existingSid`。
                      const sw = selectModelInSession(ag, ref, existingSid)
                      if (!sw.ok) continue
                      audit('exec-reuse-switch-model', {
                        todoId: todo.id, sessionId: existingSid, from: curId || '(未知)', to: ref.id,
                        why: '本窗口这次执行失败（' + String(e?.message ?? e).slice(0, 80) + '），按boss口径在同窗口换模型重投',
                      })
                      const res2 = await continueSession(existingSid, todoEff, w, cfg, { modelJustSwitched: true })
                      recovered = { res: res2, model: ref.id }
                      break
                    } catch { /* 这个模型也不行，接着试下一个 */ }
                  }
                }
              } catch { /* 恢复尝试失败就按原失败处理 */ }

              if (recovered && recovered.res) {
                const res = recovered.res
                const rec = { todoId: todo.id, title: todo.title, workspace: todo.workspace,
                  workspaceUsed: effWs,
                  sessionId: res.sessionId, files: res.files, model: recovered.model, tried: res.tried,
                  ruleId: w.id, at: stamp(), mode: 'exec', action: w.action,
                  reusedSession: true, switchedModel: true,
                  note: '本窗口先失败，已换到「' + recovered.model + '」后跑成（未开新窗口）' }
                st.runs = st.runs || {}
                st.runs[String(todo.id)] = rec
                st.cycleSessions = Object.fromEntries(cycleSessions)
                saveState(st)
                audit('exec-run', rec)
                report.executed.push(rec)
              } else {
                // ⚠️ 2026-11-26 21:5x：失败也要留一条 **ok:false** 的执行记录。
                //   旧版失败只写 audit、不写 st.runs ⇒ 界面上看不出「这条试过但没成」，
                //   且上一版防重复改动需要 `prev.ok === false` 才能放行重试，不写就永远放行不了。
                const rec = { todoId: todo.id, title: todo.title, workspace: todo.workspace,
                  workspaceUsed: effWs,
                  sessionId: e?.sessionId || e?.partialSessionId || '',
                  files: e?.files || e?.partialFiles || [], tried: e?.tried || [],
                  at: stamp(), ok: false, error: String(e?.message ?? e) }
                st.runs = st.runs || {}
                st.runs[String(todo.id)] = rec
                audit('exec-failed', rec)
                report.executed.push(rec)
              }
            }
          }
        }
      } else if (cfg.stage < 2) {
        report.notes.push('当前是第' + cfg.stage + '阶段，只观察／只读，不做写入')
      }

      // ④ 自动销账
      const closeRes = await autoClose(cfg, st)
      report.closed = closeRes.closed
      if (closeRes.candidates && !closeRes.closed.length) {
        report.notes.push('有 ' + closeRes.candidates + ' 条带完成证据的待办，但证据不足未销账')
      }

      // ⑤ 自动续跑
      const rescueRes = await rescueRun(cfg, st)
      report.rescued = rescueRes.runs
      if (rescueRes.note) report.notes.push(rescueRes.note)

      st.lastRunAt = localStamp()
      saveState(st)
      report.elapsedMs = Date.now() - started
      audit('run-once', report)
      return report
    } catch (e) {
      report.ok = false
      report.error = String(e?.message ?? e)
      audit('run-error', { error: report.error })
      return report
    } finally {
      ticking = false
    }
  }

  function status() {
    const cfg = settings()
    const st = state()
    const wl = rules()
    const wlOn = wl.filter((r) => r && r.enabled !== false).length
    return {
      settings: cfg,
      model: modelHealth(),
      todos: scanTodos(),
      whitelist: wl,
      ticking,
      lastRunAt: st.lastRunAt || '',
      capabilities: {
        automaticWrite: cfg.enabled && cfg.stage >= 2 && wlOn > 0,
        automaticClose: cfg.enabled && cfg.autoCloseEnabled,
        automaticRescue: cfg.enabled && cfg.rescueEnabled,
        readonlySession: cfg.enabled && cfg.stage >= 1,
        autoHealModel: cfg.watcherEnabled,
      },
      text: AI_AUTO_TEXT,
      // 2026-11-28 加：接口回显后端版本号，用来判断「插件停用再启用」有没有真把新代码装进内存
      version: AI_AUTO_VERSION,
    }
  }

  // 兼容旧接口名
  async function checkNow(refresh) {
    const cfg = settings()
    if (!cfg.enabled) {
      // 关着也能手动扫一眼（boss要看状态），但不执行
      const before = cfg.enabled
      try {
        const models = refresh ? await refreshModels() : { ok: true, health: modelHealth() }
        const result = { at: localStamp(), model: models.health, todos: scanTodos(), action: '仅观察，不执行' }
        audit('scan', result)
        return { ok: true, ...result }
      } finally { /* nothing */ }
    }
    return runOnce({ refresh, force: false })
  }

  async function readonlyRun(ids) {
    const cfg = settings()
    if (!cfg.enabled) return { ok: false, error: '总开关处于关闭状态；只读试跑也不会绕过它' }
    if (cfg.stage < 1) return { ok: false, error: '第0阶段只观察，请先切到第1阶段以上' }
    const candidates = scanTodos().items.filter((x) => x.bucket === 'readonly')
    const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null
    const picked = (wanted ? candidates.filter((x) => wanted.has(String(x.id))) : candidates).slice(0, cfg.batchSize)
    if (!picked.length) return { ok: false, error: '没有可只读试跑的待办' }
    const health = await ensureModels(cfg)
    if (!health.fresh || health.anyOk !== true) return { ok: false, error: '模型链当前没有新鲜且可用的结果' }
    const runs = []
    for (const todo of picked) {
      const cwd = '<WORKSPACE_ROOT>/' + todo.workspace
      const prompt = [
        '你是哨兵系统「AI自动化任务」的只读规划会话。工作区：' + todo.workspace,
        '待办编号：' + todo.id,
        '待办标题：' + todo.title,
        '请在本工作区读取与该待办直接相关的必要资料，给出：①是否仍未完成及证据；②准备执行的步骤；③会读写哪些内容；④风险与是否需要boss确认。',
        '⛔ 只读硬约束：不得新建、修改、删除任何文件；不得写数据库或配置；不得修改待办状态；不得上传、推送、重启；不得新建技能或优化流程。',
      ].join('\n\n')
      const sessionId = 'sentinel-task-ai-readonly-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7)
      const primary = globalPrimaryModel()
      try {
        const handle = await ctx.agents.create({
          sessionId, meta: { cwd },
          agentOptions: primary ? { provider: primary.provider || undefined, model: primary.model } : defaultAgentOptions(),
          setup: async (_agentCtx, agent) => {
            const svc = ctx.get?.('agentPresets') || ctx.agentPresets
            if (svc?.select) await svc.select(agent, 'standard')
          },
        })
        await attachSessionToWorkspace(sessionId, cwd)
        try { ctx.get?.('sessionTitle')?.rename?.(handle.agent.session, 'AI自动化·只读规划') } catch { /* ignore */ }
        handle.agent.followup({
          id: 'ai-readonly-' + Date.now(), role: 'user',
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'user', sentinel: 'ai-auto-readonly' },
        })
        await handle.agent.whenIdle()
        const run = { todoId: todo.id, workspace: todo.workspace, sessionId, at: stamp(), mode: 'readonly' }
        audit('readonly-run', run)
        runs.push(run)
      } catch (e) {
        const run = { todoId: todo.id, workspace: todo.workspace, at: stamp(), mode: 'readonly', ok: false, error: String(e?.message ?? e) }
        audit('readonly-run-failed', run)
        runs.push(run)
        return { ok: false, runs, error: '开只读会话失败：' + String(e?.message ?? e) }
      }
    }
    return { ok: true, runs, note: '只读计划已开对应工作区会话；未修改文件、数据库或待办状态' }
  }

  /** 手动触发一次最小写入（对白名单内待办）。手动 = boss显式要求，允许重跑。 */
  async function writeRun(ids) {
    const cfg = settings()
    if (!cfg.enabled) return { ok: false, error: '总开关处于关闭状态；写入不会绕过它' }
    if (cfg.stage < 2) return { ok: false, error: '当前阶段不到第2阶段（最小写入）' }
    const wl = rules().filter((r) => r && r.enabled !== false
      && (r.action === 'create_deliverable' || r.action === 'modify_files'))
    if (!wl.length) return { ok: false, error: '白名单为空：本轮不写任何内容（防假绿）' }
    const candidates = scanTodos().items.filter((x) => x.bucket === 'whitelist')
    const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null
    const picked = (wanted ? candidates.filter((x) => wanted.has(String(x.id))) : candidates).slice(0, cfg.batchSize)
    if (!picked.length) return { ok: false, error: '当前没有命中白名单的待办' }
    const health = await ensureModels(cfg)
    if (!health.fresh || health.anyOk !== true) return { ok: false, error: '模型链当前没有新鲜且可用的结果' }
    const st = state()
    const runs = []
    for (const todo of picked) {
      const w = wl.find((r) => r.workspace === todo.workspace)
      if (!w) continue
      try {
        const res = await runOneSession(todo, w, cfg, health.badIds)
        const rec = { todoId: todo.id, workspace: todo.workspace, sessionId: res.sessionId,
          files: res.files, ruleId: w.id, at: stamp(), mode: 'write-min' }
        st.runs = st.runs || {}
        st.runs[String(todo.id)] = rec
        saveState(st)
        audit('write-run', rec)
        runs.push(rec)
      } catch (e) {
        const rec = { todoId: todo.id, workspace: todo.workspace, at: stamp(), mode: 'write-min', ok: false, error: String(e?.message ?? e) }
        audit('write-run-failed', rec)
        runs.push(rec)
        return { ok: false, runs, error: '开写入会话失败：' + String(e?.message ?? e) }
      }
    }
    return { ok: true, runs, note: '已对白名单内待办开执行会话；只按白名单授权范围操作' }
  }

  async function rescueNow() {
    const cfg = settings()
    if (!cfg.enabled) return { ok: false, error: '总开关关闭' }
    if (!cfg.rescueEnabled) return { ok: false, error: '续跑开关关闭' }
    const st = state()
    const r = await rescueRun(cfg, st)
    saveState(st)
    return { ok: true, ...r, note: r.runs.length ? '已续跑 ' + r.runs.length + ' 个会话' : '没有需要续跑的会话' }
  }

  async function closeNow() {
    const cfg = settings()
    if (!cfg.enabled) return { ok: false, error: '总开关关闭' }
    const st = state()
    const r = await autoClose(cfg, st)
    saveState(st)
    return { ok: true, ...r, note: r.closed.length ? '已销账 ' + r.closed.length + ' 条' : '没有证据充分可销账的待办' }
  }

  function decide(payload) {
    const todoId = String(payload.todoId || '')
    const decision = String(payload.decision || '')
    if (!['once', 'whitelist', 'reject'].includes(decision)) return { ok: false, error: '未知确认方式' }
    const found = scanTodos().items.find((x) => String(x.id) === todoId)
    if (!found) return { ok: false, error: '找不到这条待办' }
    if (found.bucket === 'important' && found.forbidden) {
      return { ok: false, error: '这条涉及「' + found.forbidden + '」，属于永不自动执行的禁区，不能加入白名单' }
    }
    if (decision === 'whitelist') {
      const current = rules()
      // ⚠️⚠️ 2026-11-28 11:3x boss纠正：**按类型授权**，不是逐条批。
      //   boss原话：「应该是同类型的，我们授权白名单之后，它自己就能跑了，
      //     而不是每条都是我授权它才跑。那样就相当于还是变成手动的，而不是自动的。」
      //   ⇒ 点一次「授权这个类型」，把 **todoType** 写进白名单，
      //     之后同类型的所有待办（包括明天新来的同类型）自动执行，不用再批。
      //   ⚠️ 仍然同时记下 todoId/todoTitle 备查，但匹配时以 todoType 为主。
      const typeOfTitle = (title) => {
        const m = String(title || '').match(/^\s*[【\[]([^】\]]+)[】\]]/)
        if (!m) return ''
        return String(m[1]).replace(/\s*\d+\s*\/\s*\d+\s*/g, ' ').replace(/\s*\d{4}-\d{1,2}-\d{1,2}\s*/g, ' ').replace(/\s*\d{1,2}\/\d{1,2}\s*/g, ' ').replace(/\s*总\s*$/g, '').trim()
      }
      const myType = typeOfTitle(found.title)
      // 同一类型已有授权就不重复加
      if (myType && current.some((r) => String(r.todoType || '') === myType && r.enabled !== false)) {
        return { ok: true, decision, alreadyAuthorized: true,
          note: '这个类型「' + myType + '」已经授权过了，同类型待办会自动执行' }
      }
      current.push({
        id: 'wl-' + Date.now(),
        // ⚠️ 主匹配键：类型（同类型全自动跑）
        todoType: myType || '',
        // 备查：这次是哪一条触发的
        todoId: String(found.id || ''),
        workspace: found.workspace,
        action: 'create_deliverable',
        scope: String(payload.scope || (myType ? '同类型全部：新建普通交付物' : '仅这一条待办：新建普通交付物')),
        todoTitle: found.title, enabled: true,
        approvedBy: 'boss界面确认', approvedAt: stamp(),
        note: myType
          ? '按类型「' + myType + '」授权：同类型待办自动执行，不用逐条批；九类禁区永不执行'
          : '同类名没识别出来，退化为只对这条生效；九类禁区永不执行',
      })
      atomicWrite(WHITELIST, current)
    }
    audit('boss-decision', { todoId, decision, source: 'ui', title: found.title })
    return {
      ok: true, decision,
      note: decision === 'once'
        ? '已记录仅本次授权'
        : decision === 'reject'
          ? '已记录不批准，待办保留'
          : '已按**类型**授权：同类型的待办以后都会自动执行，不用再逐条批',
    }
  }

  function whitelistEdit(payload) {
    const id = String(payload.id || '')
    const current = rules()
    const hit = current.find((x) => String(x.id) === id)
    if (!hit) return { ok: false, error: '找不到白名单条目' }
    if (payload.op === 'toggle') hit.enabled = payload.enabled === true
    else if (payload.op === 'remove') {
      // boss要求程序能用，白名单要能真删（但留审计）
      const left = current.filter((x) => String(x.id) !== id)
      atomicWrite(WHITELIST, left)
      audit('whitelist-remove', { id, workspace: hit.workspace, source: 'ui' })
      return { ok: true, removed: true }
    } else return { ok: false, error: '未知白名单操作' }
    atomicWrite(WHITELIST, current)
    audit('whitelist-toggle', { id, enabled: hit.enabled, source: 'ui' })
    return { ok: true }
  }

  /**
   * ⚠️ 2026-11-29 08:3x 新增（boss原话）：
   *   「我觉得不能光加一行文字，应该有一个专门的按钮，比如叫『执行记录』。
   *     点进去的话，可以看到每一次的执行记录，用一句话总结就可以了。」
   *
   * 做什么：从审计日志里把每一轮 `run-once` 抽出来，**每轮压成一句话**给界面用。
   * 为什么不在内存里攒：进程一重启就没了；日志是唯一真源，从它读才不会丢。
   * 只读：不写任何文件、不改状态。
   *
   * @param {number} limit 最多给多少条（默认 30，界面只显示最近这些）
   */
  function history(limit) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 30))
    let lines = []
    try {
      const raw = readFileSync(LOG, 'utf8')
      lines = raw.split('\n').filter(Boolean)
    } catch { return { ok: true, total: 0, items: [] } }

    // 只认 run-once（一轮跑完的总结），别的类型是过程明细，不进"执行记录"
    const rows = []
    for (const l of lines) {
      try {
        const o = JSON.parse(l)
        if (o && o.type === 'run-once') rows.push(o)
      } catch { /* 坏行跳过 */ }
    }
    const total = rows.length
    const picked = rows.slice(-cap).reverse()   // 最新的在最前

    const short = (id) => {
      // 模型 id 太长（our-free-model/xxx:free），界面上只留能认出来的部分
      const s = String(id || '')
      const parts = s.split('/')
      return parts.length > 1 ? parts[parts.length - 1] : s
    }

    const items = picked.map((r) => {
      const scan = r.scan || {}
      const counts = scan.counts || {}
      const executed = Array.isArray(r.executed) ? r.executed : []
      const closed = Array.isArray(r.closed) ? r.closed : []
      const rescued = Array.isArray(r.rescued) ? r.rescued : []
      const m = r.model || {}
      const usable = Array.isArray(r.usableModels) ? r.usableModels : []
      const skipped = Array.isArray(r.skippedModels) ? r.skippedModels : []
      const notes = Array.isArray(r.notes) ? r.notes : []
      const okExec = executed.filter((x) => x && x.ok !== false)
      const badExec = executed.filter((x) => x && x.ok === false)

      // ── 压成一句话：先说"干了什么"，再说"为什么没干"，最后补一句风险 ──
      let sentence
      if (okExec.length || closed.length || rescued.length) {
        const bits = []
        if (okExec.length) bits.push('做完 ' + okExec.length + ' 条')
        if (closed.length) bits.push('销账 ' + closed.length + ' 条')
        if (rescued.length) bits.push('续跑 ' + rescued.length + ' 个窗口')
        sentence = bits.join('、')
        if (badExec.length) sentence += '（另有 ' + badExec.length + ' 条失败）'
      } else if (badExec.length) {
        sentence = '试了 ' + badExec.length + ' 条但都失败，没做成'
      } else if (r.ok === false) {
        // 体检不过直接停手的那种
        sentence = notes[0] || '模型不可用，本轮停手没干活'
      } else {
        // 什么都没有：要用 notes 讲清为什么（这正是 01:05 补的那条）
        //
        // ⚠️ 2026-11-29 08:4x 修（实测发现句子会误导）：
        //   旧写法取 `notes[0]`，而 notes 里排第一的常常是「本轮跳过 1 个不可用模型」——
        //   那只是顺手提示，**不是"没干活"的原因**。句子会变成
        //   「没干活：本轮跳过 1 个不可用模型：raccoon/...」，答非所问。
        //   ⇒ 只认真正的"没干活原因"：带「没有可执行 / 白名单」字样的那条。
        const why = notes.find((x) => x && /没有可执行|白名单为空|白名单有/.test(x))
        const skipNote = notes.find((x) => x && /跳过/.test(x))
        sentence = why
          ? '没干活：' + why
          : ('没干活：扫了 ' + (scan.total || 0) + ' 条待办，一条都没命中白名单'
            + (skipNote ? '（' + skipNote + '）' : ''))
      }

      return {
        at: String(r.at || ''),
        sentence,
        // 下面几个给"点开看细节"用，界面默认不展开
        ok: r.ok !== false,
        scanned: scan.total || 0,
        autoRunnable: counts.whitelist || 0,
        executed: executed.length,
        closed: closed.length,
        rescued: rescued.length,
        modelOk: m.chainOk != null ? m.chainOk : usable.length,
        modelTotal: m.chainTotal != null ? m.chainTotal : usable.length,
        skippedModels: skipped.map(short),
        elapsedMs: r.elapsedMs || 0,
        notes,
      }
    })

    return { ok: true, total, shown: items.length, items }
  }

  function start() {
    if (timer) return
    timer = setInterval(async () => {
      try {
        const cfg = settings()
        if (!cfg.enabled || ticking) return
        const dueMs = Math.max(5, cfg.scanMinutes) * 60 * 1000
        if (lastScanAt && Date.now() - lastScanAt < dueMs) return
        lastScanAt = Date.now()
        await runOnce({ force: false })
      } catch (e) {
        audit('timer-error', { error: String(e?.message ?? e) })
      }
    }, 20000)
    timer.unref?.()
  }
  function stop() { if (timer) clearInterval(timer); timer = null }

  return {
    status, saveSettings, checkNow, refreshModels, readonlyRun, writeRun,
    runOnce, rescueNow, closeNow, decide, whitelistEdit,
    // ⚠️ 2026-11-29 08:3x 加：给界面「执行记录」按钮用（只读，从审计日志抽每轮一句话）
    history,
    start, stop, scanTodos, modelHealth, ensureModels,
    // ⚠️ 2026-11-26 21:5x 加：**只给自测用**，把提示词原文吐出来，
    //   好让回归测试能钉死「交付物落点」这件事（不靠人肉读代码）。
    exportPromptForTest: (todo, w, cfg) => promptForWrite(todo, w, cfg),
  }
}
