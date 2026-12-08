/**
 * 哨兵 · 「等人工接管」报警（2026-10-24 19:30）
 *
 * boss 2026-10-24 19:2x 定的口径：
 *   「所有的模型切换只是允许用我们的备用模型，
 *     如果 5 个备用都跑不完，那就暂停报错，然后由人来接管。」
 *
 * ⇒ 缺的那一环就是**「叫人」**：现在备用用尽只往日志记一笔，
 *   面板不响、企微不响 ⇒ boss不知道要接管（这正是最危险的时候）。
 *
 * 报警走哪：企微 p2 告警群（哨兵巡检 / 模型健康巡检 / 渠道限流记账都在用这条通道）。
 * ⚠️ 推出去的内容**只讲人话**：不带本机路径、不带密钥、不带内网地址、不带私人身份。
 *   （按 publish-sanitization-audit：推给boss自己的告警属「文件离开本地」，
 *    排期授权内的自动推送按既定通道走；这里额外做内容自查。）
 *
 * 开关：`deps.alert === false` 可关掉（只留日志，面板仍显示）。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 企微推送脚本（跟 模型健康巡检_20261023.py / 哨兵巡检 用的是同一条通道） */
const PUSH_SCRIPT = '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts\\push_wechat_report.py'
const PYTHON = '<PY_INSTALL>\\python.exe'
/** 告警群档位：p2 = 系统告警群 */
const CHANNEL = 'p2'

/**
 * 指纹台账（落盘）· 2026-10-24 23:5x（boss拍板 A1 第 1/3 处）
 *
 * ⚠️ 为什么不用「内存里记一次推过」（原来那套一小时计数）：
 *   DSH 一重启，内存里的计数就归零 ⇒ 闸门失效 ⇒ boss又被刷屏。
 *   （2026-10-24 22:25 之后又推了 7 次，就是这么来的：
 *    期间 DSH 重启过好几次，计数被清空。）
 *   ⇒ 改成**落盘**：推过什么、什么时候推的，写进文件里，重启也不丢。
 *
 * 落哪：跟报告同根（<落盘根>\报告\待接管\推送台账.jsonl），
 *   不另立目录（避免又多一处口径）。
 */

/**
 * 算内容的指纹（同一份内容 ⇒ 同一个指纹）。
 *
 * ⚠️ 为什么指纹只认「自检」这一类：
 *   真告警的内容**每次都不一样**（会话标题、试过的模型、错误内容都会变）
 *   ⇒ 指纹天然不同 ⇒ 真告警**永远不会被这条去重误伤**。
 *   只有自检是**固定样例**（每次内容一模一样）⇒ 才需要按指纹去重。
 *
 * @param {string} content 告警正文
 * @returns {string} 16 位十六进制指纹
 */
export function contentFingerprint(content) {
  const s = String(content || '').replace(/\r\n/g, '\n').trim()
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16)
}

/**
 * 读推送台账（每行一条 JSON）。
 * @param {string} file 台账路径
 * @returns {Array<Object>}
 */
export function readPushLedger(file) {
  const f = String(file || '')
  if (!f || !existsSync(f)) return []
  try {
    return readFileSync(f, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && l.trim())
      .map((l) => {
        try { return JSON.parse(l) } catch { return null }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 查：这个指纹推过没有。
 *
 * ⚠️⚠️ 2026-10-25 13:4x **修一个真 bug**：原来**只比指纹、不比日期**。
 *   后果：自检内容是固定样例 ⇒ 指纹**永远相同** ⇒ 台账里那条记录**一直在**
 *   ⇒ **从 2026-10-25 起，boss以后每一天点「试一下」都收不到任何消息**
 *   ⇒ 通道真坏了也没法验（这是「假绿」：以为通道在，其实验不出来）。
 *   口径要求的是「**当天**只推一次」（代码注释和技术文档 §8.13 都这么写的）
 *   ⇒ 现在改成：**只认当天推过的**；跨天的记录自动放过。
 *   ⇒ 台账里的旧记录仍然留着（是审计账，不删），只是不再参与判重。
 *
 * @param {string} file 台账路径
 * @param {string} fp   指纹
 * @param {string} [day] 哪一天（'YYYY-MM-DD'；不传 = 不分天，老行为）
 * @returns {{seen:boolean, at:string}}
 */
export function findFingerprint(file, fp, day = '') {
  const rows = readPushLedger(file)
  const wantDay = String(day || '')
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (String(rows[i].fp || '') !== String(fp || '')) continue
    if (wantDay) {
      // 只认**当天**推过的那条；跨天的放过（今天还能再推一次）
      if (String(rows[i].at || '').slice(0, 10) !== wantDay) continue
    }
    return { seen: true, at: String(rows[i].at || '') }
  }
  return { seen: false, at: '' }
}

/**
 * 往台账追加一条（推过之后调）。
 *
 * ⚠️ 台账里**只记指纹和时刻，不记正文**：
 *   正文明明是脱敏过的，但台账是本地文件，没必要再存一遍正文
 *   ⇒ 真出事要查正文，去「报告\待接管」看那次的报告文件。
 *   （今天那次「推了 10 次、报告只剩 3 个」的疑案，就是因为没有台账才查不动。）
 *
 * @param {string} file 台账路径
 * @param {Object} rec  {fp, kind, at, title, models}
 */
export function appendPushLedger(file, rec) {
  const f = String(file || '')
  if (!f) return false
  try {
    mkdirSync(dirname(f), { recursive: true })
    appendFileSync(f, JSON.stringify({
      at: String((rec && rec.at) || ''),
      fp: String((rec && rec.fp) || ''),
      kind: String((rec && rec.kind) || ''),
      title: String((rec && rec.title) || '').slice(0, 120),
      models: Array.isArray(rec && rec.models) ? rec.models.slice(0, 8) : [],
    }, null, 0) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * 内容自查（脱敏）：这些字样一个都不许出现在推出去的内容里。
 * 命中就**不推**（宁可boss在面板上看到，也不把本机信息带出去）。
 *
 * ⚠️ 为什么 IP 用正则而不是字符串包含（19:5x 实测踩到）：
 *   粗写 `'10.'` 会把「10.5 次」「Windows 10.1」这类正常内容也拦下
 *   ⇒ 宁可漏拦也不要误拦（误拦 = 该报的没报，比多报一条更糟）。
 *
 * ⚠️ 2026-11-22 复验修：`token` / `secret` / `api_key` 原来按**裸子串**拦
 *   ⇒ 「主模型 token 用完了」「invalid api_key」这类**正常报错**也被拦下
 *   ⇒ 任务推送整条发不出去（而面板「测试」是绿的 ⇒ 假绿）。
 *   ⇒ 改成**带上下文的正则**：只拦「看起来像真密钥」的形态
 *   （key/token/secret 后面跟着一串够长的随机值，或本身像 URL 参数）。
 */
const FORBIDDEN_SUBSTR = [
  '<WORKSPACE_ROOT>', '<WORKSPACE_ROOT>', 'C:\\Users\\', 'C:/Users/',
  'qyf', 'qyapi.weixin.qq.com',
]
const FORBIDDEN_RE = [
  /\b192\.168\.\d{1,3}\.\d{1,3}\b/,
  /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
  /\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/,
  /\b127\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
  /https?:\/\/(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3})/i,
  // ⚠️ 2026-11-22 第三轮复验：上一版要求「16 位以上」⇒ **短 token 全漏**
  //   （token=abc、access_token=abc、Bearer sk-… 都能过）。
  //   ⇒ 现在改成「**键名明确 + 后面跟着值**」就拦（长度不再当门槛），
  //     但**只拦键名形态**（token=、access_token=…），不拦普通词（"token 用完了"）。
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key)\s*[:=]\s*['"]?[^\s'"]{3,}/i,
  /\b(?:key|token|secret|password|passwd|pwd)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{3,}/i,
  /\bwebhook\/send\?key=[A-Za-z0-9_\-]{4,}/i,
  // Bearer / sk- 这类通用密钥形态
  /\bBearer\s+[A-Za-z0-9_\-\.]{8,}/i,
  /\bsk-[A-Za-z0-9_\-]{8,}\b/,
  /\bxox[baprs]-[A-Za-z0-9\-]{8,}\b/i,
]

/**
 * 检查内容能不能推。
 * @returns {{ok:boolean, hit:string}}
 */
export function checkSanitized(content) {
  const s = String(content || '')
  const low = s.toLowerCase()
  for (const f of FORBIDDEN_SUBSTR) {
    if (low.includes(String(f).toLowerCase())) return { ok: false, hit: f }
  }
  for (const re of FORBIDDEN_RE) {
    const m = s.match(re)
    if (m) return { ok: false, hit: m[0] }
  }
  return { ok: true, hit: '' }
}

/**
 * 生成给人看的告警正文（纯人话，不含路径/密钥/地址）。
 *
 * @param {Object} p
 *   · title        会话标题
 *   · sessionId    会话 id（可以只给后 6 位）
 *   · models       试过哪些模型（人话标签）
 *   · lastError    最后一次错误（截断）
 *   · kind         '会话接力' / '定时任务'
 * @returns {string}
 */
export function buildAlertText(p) {
  const t = String(p.title || '').trim() || '（无标题会话）'
  const sid = String(p.sessionId || '')
  const tail = sid.length > 6 ? sid.slice(-6) : sid
  const models = Array.isArray(p.models) ? p.models.filter(Boolean) : []
  const isSelfTest = String(p.kind || '') === '自检'
  const total = Number(p.total) || 0
  const L = []
  // ⚠️ 2026-10-24 20:12：自检用**单独标题**。
  //   原来自检也写「需要人工接管」⇒ boss收到会以为真出事了（20:11 自检已推过一次）。
  L.push(isSelfTest
    ? '## ✅ 哨兵 · 告警通道自检（**这是自检，不是真故障**）'
    : '## ⚠️ 哨兵 · 备用模型用尽，需要人工接管')
  L.push('')
  L.push('**会话**：' + t + '（尾号 ' + tail + '）')
  if (p.kind) L.push('**来源**：' + p.kind)
  L.push('**已试完**：' + (models.length ? models.join(' → ') : '（没记录到）'))
  L.push('')
  L.push('**最后一次错误**：' + String(p.lastError || '（没记录到）').slice(0, 200))
  L.push('')
  if (isSelfTest) {
    L.push('**这是自检**：用来确认「哨兵要叫人接管时，能不能真的推到你手机上」。')
    L.push('**看到这个说明通道是通的** —— 真出事时你会收到同样格式、但写明哪个会话卡住的消息。')
    L.push('')
    L.push('> 本条是自检，可以忽略。')
    return L.join('\n')
  }
  // ⚠️⚠️ 2026-10-24 21:58 **文案不许撒谎**（boss 21:57 问出来的真问题）：
  //   原来这里**写死**「5 个备用模型挨个试过一遍，全挂了」——
  //   但实测可能只试了 1～2 个（换模型那步自己失败时压根没记进去），
  //   或者根本没试（体检说全坏、压根没换）⇒ **正文在撒谎，boss会照着错判**。
  //   ⇒ 现在改成**只说事实**：试了几个 / 链上一共几个 / 为什么停下。
  const triedN = models.length
  L.push('**已经做的**：'
    + (triedN > 0
      ? ('已经挨个试过 ' + triedN + ' 个备用模型，都没能把这个会话救回来。')
      : '这次**一个备用模型都没换成**（换模型那一步本身就没成功），所以没法再往下试。')
    + (total > 0 ? '（备用链上一共 ' + total + ' 个）' : '')
    + ' ⇒ **已暂停，不再自己换**，等你接管。')
  L.push('**要你做的**：')
  L.push('1. 看一眼这个会话卡在哪儿（`哨兵面板 → 待接管`）；')
  L.push('2. 决定是**换一家厂商**加进备用链，还是**这条活今天就不做了**；')
  L.push('3. 需要的话，在那个会话里手动发一句「继续」，它就会接着往下做。')
  L.push('')
  L.push('> 换模型只会用备用链上的模型，不会乱换到别的地方。')
  return L.join('\n')
}

/**
 * 真推一条企微告警。
 *
 * @param {Object} deps
 *   · reportDir  报告落盘目录
 *   · enabled    传 false 就只落盘不推送
 *   · ledgerFile 推送台账路径（不传 = 不写台账）
 * @param {Object} payload 见 buildAlertText
 * @returns {Promise<{ok:boolean, pushed:boolean, reason:string, file:string}>}
 */
export async function alertExhausted(deps, payload) {
  const reportDir = String((deps && deps.reportDir) || '')
  const content = buildAlertText(payload)
  const san = checkSanitized(content)
  const fp = contentFingerprint(content)
  const ledgerFile = String((deps && deps.ledgerFile) || '')
  // ⚠️⚠️ 2026-10-24 23:5x（boss拍板 A1 第 1 处）：**只有「自检」才去重**。
  //   判据放在**内容自己身上**（kind === '自检'），**不靠调用方传开关**。
  //   ⚠️ 为什么必须这样（端到端实测踩到）：
  //     原来想靠 deps.dedupeBy 由调用方决定 ⇒ 真告警那条路也传了同一个 deps
  //     ⇒ **真告警第二次也被挡住了**（实测：真告警第2次 pushed=false）
  //     ⇒ 那就变成「真出事推不出去」⇒ 比刷屏更严重。
  //   ⇒ 改成：**只有 kind='自检' 才查指纹**；
  //     真告警（会话接力 / 定时任务）内容每次都不一样 ⇒ 一律照推。
  const isSelfTest = String((payload && payload.kind) || '') === '自检'
  let file = ''
  try {
    if (reportDir) {
      mkdirSync(reportDir, { recursive: true })
      const d = new Date()
      const p = (n) => String(n).padStart(2, '0')
      const stampTxt = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
        + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
      file = join(reportDir, '自动复活待接管_' + stampTxt + '.md')
      writeFileSync(file, content, 'utf8')
    }
  } catch (e) {
    return { ok: false, pushed: false, reason: '报告落盘失败：' + String(e?.message ?? e), file: '' }
  }
  if (!san.ok) {
    return { ok: false, pushed: false, reason: '内容自查没过（命中「' + san.hit + '」）⇒ 不推', file }
  }
  if (deps && deps.enabled === false) {
    return { ok: true, pushed: false, reason: '推送已关闭（只落盘）', file }
  }
  if (!file) {
    return { ok: false, pushed: false, reason: '没有报告文件，推不了', file: '' }
  }
  // ⚠️ 2026-10-24 23:5x（boss拍板 A1 第 1 处）：**按内容指纹去重**。
  //   原来靠「内存里记一次推过（+1 小时）」⇒ **DSH 一重启就归零** ⇒
  //   22:25 之后又推了 7 次就是这么来的。
  //   现在改成落盘台账 ⇒ 重启也不丢 ⇒ 同一份内容当天只推一次。
  //   ⚠️ **只对自检生效**（isSelfTest）—— 真告警一律照推，
  //   真出事必须推得出去，不能被去重挡掉（端到端实测钉死这一条）。
  if (isSelfTest && ledgerFile) {
    // ⚠️ 2026-10-25 13:4x：**按「当天」判重**（原来不分天 ⇒ 明天起永远推不出来）。
    const today = new Date().toLocaleDateString('sv-SE')
    const hit = findFingerprint(ledgerFile, fp, today)
    if (hit.seen) {
      return {
        ok: true,
        pushed: false,
        reason: '今天这份内容已经推过了（' + (hit.at || '时间没记上') + '）⇒ 今天不重复推',
        file,
      }
    }
  }
  try {
    const r = await execFileAsync(PYTHON, [PUSH_SCRIPT, file, '--channel', CHANNEL], {
      timeout: 60000,
      windowsHide: true,
      maxBuffer: 4 << 20,
      encoding: 'utf8',
    })
    const tail = String(r.stdout || '').slice(-300).replace(/\s+/g, ' ')
    // ⚠️ 2026-10-24 23:5x（boss拍板 A1 第 3 处）：**推了就写台账**。
    //   目的：以后再有人问「这条谁推的、推了几次」，台账一翻就有答案
    //   ⇒ 不用再像今天这样反推「报告文件少了 7 个」。
    if (ledgerFile) {
      const d = new Date()
      const p = (n) => String(n).padStart(2, '0')
      const at = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
        + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
      appendPushLedger(ledgerFile, {
        at, fp,
        kind: String((payload && payload.kind) || ''),
        title: String((payload && payload.title) || ''),
        models: Array.isArray(payload && payload.models) ? payload.models : [],
      })
    }
    return { ok: true, pushed: true, reason: '推送返回码 0｜' + tail, file }
  } catch (e) {
    const msg = String(e?.message ?? e)
    return { ok: false, pushed: false, reason: '推送失败：' + msg.slice(0, 200), file }
  }
}
