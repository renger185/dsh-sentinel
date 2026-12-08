/**
 * 哨兵系统 · 推送通道（boss 2026-11-21 21:5x 提的）
 *
 * 干什么：
 *   ① 维护「哪一档通道对应哪个 webhook 地址」——支持 P0、P1…PN 任意档。
 *   ② 让每条哨兵任务带一个「推送通道」字段：这条活的结果推到哪一档。
 *   ③ 改完**立刻生效**（写的是真源表，派发时读同一份，不靠手工改配置）。
 *
 * 【通道地址的真源只有一份】
 *   ⚠️ 2026-11-21 复核实测（PowerShell）：`scripts\data` 是指向 `数据台账` 的
 *      **目录联接（Junction）**，两个路径指向**同一个物理文件**。
 *   ⇒ 以前写的「两份一起写」其实是把同一个文件写两遍 ⇒ 备份互相覆盖 ⇒ 回滚失效。
 *   ⇒ 现在：先按 realpath **去重**，只写一次；备份名带随机后缀，不会覆盖。
 *
 * 【default 不是档位】
 *   `default` = 「不带档位时走哪一档」的兜底，**不是 P0/P1 那一类**。
 *   ⇒ 读：单独拿出来，不混进档位清单；
 *   ⇒ 写：原样保留，不参与档位校验（否则会报「通道名不对：default」）。
 *
 * 【推送内容由谁发】
 *   按通道地址**直发企微群机器人 webhook**（markdown 文本）。
 *   不用研究那个 push_wechat_report.py：它会多传 md 附件、且有「当天不重复推」的防重闸
 *   ⇒ 同一条任务今天跑两次第二次就不报了（任务推送要的是每次都报）。
 *
 * 【脱敏】
 *   与既有告警通道**同一道闸**（rescue_alert 的 checkSanitized）：
 *   本机路径、内网 IP、webhook/token/secret 等一律不推出去。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, realpathSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { checkSanitized } from './rescue_alert.js'

/**
 * 【通道表的读写不在本模块】
 *   ⚠️ 2026-11-21 复核修：通道表的读/写**统一放在 index.js 里**（一处）。
 *   原因：实测 Windows 上自测与 index.js 可能拿到**两个模块实例**
 *   （ESM 按 URL 缓存，两边 URL 规范化不一致）⇒ 同一件事两处实现必然走样。
 *   ⇒ 本模块只留**纯函数**（档位名归一、地址校验、发 webhook、脱敏）—— 纯函数无状态，
 *     不受实例不一致影响。
 *   （下面的 readChannelTable/writeChannels 仅供**独立自测**用；插件运行时走 index.js 那份。）
 */

/** 通道地址表的真源路径（两个入口其实指向同一个物理文件，写前会去重）。 */
export const CHANNEL_FILES = [
  '<WORKSPACE_ROOT>/<工作区产物目录>/数据台账/push_channels.json',
  '<WORKSPACE_ROOT>/<工作区产物目录>/scripts/data/push_channels.json',
]

/** 档位名规范：p0 / p1 / p2 … pN（只允许 p 加数字）。 */
export function normalizeChannelName(name) {
  const s = String(name || '').trim().toLowerCase()
  if (!s) return ''
  const m = s.match(/^p([0-9]{1,2})$/)
  if (!m) return ''
  return 'p' + Number(m[1])
}

/** 界面显示名：p2 → P2；default → 默认；空 → 不推送。 */
export function channelLabel(name) {
  const raw = String(name || '').trim().toLowerCase()
  if (raw === 'default') return '默认'
  const c = normalizeChannelName(raw)
  return c ? c.toUpperCase() : '不推送'
}

/** 档位名排序用的序号（default 排最后）。 */
export function channelOrder(name) {
  const raw = String(name || '').trim().toLowerCase()
  if (raw === 'default') return 9999
  const c = normalizeChannelName(raw)
  return c ? Number(c.slice(1)) : 9998
}

/**
 * 读通道表。
 *
 * ⚠️ 2026-11-21 复核修（阻断级 4）：**读不出来不许返回空表**。
 *   原来读坏就返回 {} ⇒ boss在弹窗里点一次「保存」⇒ 把**全部地址清空**
 *   ⇒ 研究侧晨报/预警/期权监控全部静默失效（一个动作毁掉所有通道）。
 *   现在：文件存在但读坏 ⇒ **抛错**，让界面明确报错，绝不拿空表去覆盖。
 *
 * ⚠️ 2026-11-22 复验修（中危 E）：**不认识的键要原样带出来**。
 *   原来读表时「不认识的键直接忽略」＋保存是全量覆盖
 *   ⇒ 研究侧以后往这张表加任何新键，哨兵下一次保存就把它**静默抹掉**。
 *   ⇒ 现在：`extra` 字段原样保留（保存时原样写回），不认识的东西我们不碰。
 *
 * @returns {{channels:Object, defaultUrl:string, extra:Object, file:string}}
 */
export function readChannelTable(file, filesOverride) {
  const files = Array.isArray(file) ? file : (file ? [file] : (filesOverride || CHANNEL_FILES))
  let firstError = null
  for (const f of files) {
    if (!existsSync(f)) continue
    try {
      const raw = JSON.parse(readFileSync(f, 'utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('内容不是「档位名 → 地址」这种表')
      }
      const channels = {}
      const extra = {}
      let defaultUrl = ''
      for (const [k, v] of Object.entries(raw)) {
        const url = String(v || '').trim()
        if (k === 'default') { if (url) defaultUrl = url; continue }
        const name = normalizeChannelName(k)
        if (!name) { extra[k] = v; continue }   // 不认识的键 ⇒ 原样带着，别弄丢
        if (url) channels[name] = url
      }
      return { channels, defaultUrl, extra, file: f }
    } catch (e) {
      if (!firstError) firstError = { file: f, error: String(e?.message ?? e) }
    }
  }
  // 全部入口都读不到
  if (firstError) {
    throw new Error('通道表读不出来（' + firstError.file + '）：' + firstError.error
      + '　⇒ 没有覆盖它（避免把全部地址清空）。请先把这个文件修好。')
  }
  return { channels: {}, defaultUrl: '', extra: {}, file: '' }
}

/** 兼容旧调用：只要档位表。 */
export function readChannels(file) {
  try {
    return readChannelTable(file).channels
  } catch {
    return {}
  }
}

/** 去重后的真实文件列表（联接指向同一个文件 ⇒ 只写一次）。 */
function uniqueTargets(files) {
  const seen = new Map()
  const out = []
  for (const f of files) {
    let key = f
    try { key = realpathSync(f) } catch { key = f }   // 文件不存在就按路径算
    if (seen.has(key)) continue
    seen.set(key, f)
    out.push(f)
  }
  return out
}

/**
 * 写通道表（**去重后的真实文件只写一次**）。
 *
 * ⚠️ 2026-11-21 复核修（阻断级 3）：
 *   ① 两个入口是联接 ⇒ 去重后才写（否则备份互相覆盖、回滚失效）。
 *   ② 备份名带随机后缀 ⇒ 同一分钟内保存两次也不会覆盖上一次的备份。
 *   ③ 写失败 ⇒ 回滚到改前内容（回滚用的是**改前那份**，不是刚写的）。
 *
 * ⚠️ 2026-11-22 复验修（阻断级 A + 高危 C）：
 *   ④ **草稿为空 ⇒ 拒绝写**（原来是写空表 ⇒ 一个动作毁掉全部通道）。
 *      触发场景：弹窗刚打开、列表还没回来，boss手快点一下「保存并生效」。
 *   ⑤ **default 也要校验形状**（它是唯一绕过校验的字段，一按就能废掉研究侧常规推送）。
 *   ⑥ **不认识的键原样写回**（别把研究侧以后新增的键静默抹掉）。
 *
 * @param {Object} map      档位表 { p0:'https://…' }（**不含 default**）
 * @param {Object} [opts]
 * @param {string} [opts.defaultUrl] 默认通道地址
 * @param {string[]} [opts.files] 要写的文件
 * @param {Object} [opts.extra] 不认识的键，原样保留
 * @param {Object} [opts.current] 当前表（用于判断「草稿是不是空的」）
 */
export function writeChannels(map, opts) {
  const cur = (opts && opts.current) || null
  const curCount = cur ? Object.keys(cur.channels || {}).length : 0
  const newCount = Object.keys(map || {}).length
  // ④ 空草稿闸：**表里本来有档位、草稿却一个都没有** ⇒ 拒绝写
  //   （表本来就是空的 ⇒ 允许写空，那是boss主动清空的）。
  //   ⚠️ 2026-11-22 第三轮复验：只留 default、把档位全删 ⇒ 同样被拦，且**没有放行口子**
  //   ⇒ boss想全删只能去手改研究那份 json（与「哨兵是唯一编辑口」打架）。
  //   ⇒ 现在：留了 default 时**允许**（boss明确保留兜底通道、只删档位，不至于把推送全断）。
  const keepDefault = !!(opts && opts.defaultUrl)
  if (curCount > 0 && newCount === 0 && !keepDefault) {
    throw new Error('草稿是空的（一条通道都没有）⇒ 没有写入。'
      + '这是防止「一个动作把全部地址清空」。'
      + '如果你确实要全删，请在弹窗里把「默认通道」那一格**填上**再保存（留一个兜底），'
      + '否则所有不带档位的推送都会失灵。')
  }
  const payload = {}
  // ⑥ 不认识的键原样带回（研究侧以后加的东西不许被我们抹掉）
  for (const [k, v] of Object.entries((opts && opts.extra) || {})) {
    payload[k] = v
  }
  const def = String((opts && opts.defaultUrl) || '').trim()
  if (def) {
    // ⑤ default 也要过形状校验（以前它是唯一漏检的字段）
    const chk = checkChannelUrl(def)
    if (!chk.ok) {
      throw new Error('默认通道的地址有问题：' + chk.why)
    }
    payload.default = def
  }
  for (const [k, v] of Object.entries(map || {})) {
    const name = normalizeChannelName(k)
    if (!name) continue
    const url = String(v || '').trim()
    if (url) payload[name] = url
  }
  const targets = uniqueTargets((opts && opts.files) || CHANNEL_FILES)
  const written = []
  const backups = []
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T-]/g, '')
  const rand = Math.random().toString(36).slice(2, 8)
  try {
    for (const f of targets) {
      let bak = ''
      if (existsSync(f)) {
        bak = f + '.bak_' + stamp + '_' + rand
        writeFileSync(bak, readFileSync(f, 'utf8'), 'utf8')
        backups.push({ file: f, bak })
      } else {
        mkdirSync(dirname(f), { recursive: true })
      }
      writeFileSync(f, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      written.push(f)
    }
  } catch (e) {
    // 写失败 ⇒ 回滚到**改前**那份（回滚源是备份，不是刚写的内容）
    for (const b of backups) {
      try { writeFileSync(b.file, readFileSync(b.bak, 'utf8'), 'utf8') } catch { /* 回滚不了就在报错里说明 */ }
    }
    throw new Error('写通道表失败（已回滚，保持原样）：' + String(e?.message ?? e))
  }
  // ⚠️ 2026-11-22 复验修（低危 G）：备份文件**只留最近 5 份**。
  //   每次保存都在研究真源目录里堆一个 .bak_（实测已积了 24 个）⇒ 越堆越多没人清。
  try { pruneChannelBackups(targets, 5) } catch { /* 清理失败不影响保存结果 */ }
  return { ok: true, written, count: Object.keys(payload).length }
}

/** 清理通道表备份：每个源文件只留最近 keep 份（按修改时间倒序）。 */
function pruneChannelBackups(targets, keep) {
  for (const f of targets) {
    const dir = dirname(f)
    const base = f.split(/[\\/]/).pop()
    let list = []
    try {
      list = readdirSync(dir).filter((x) => x.startsWith(base + '.bak_'))
    } catch { continue }
    if (list.length <= keep) continue
    const withTime = list.map((name) => {
      let m = 0
      try { m = statSync(join(dir, name)).mtimeMs } catch { m = 0 }
      return { name, m }
    }).sort((a, b) => b.m - a.m)
    for (const old of withTime.slice(keep)) {
      try { unlinkSync(join(dir, old.name)) } catch { /* 删不掉就下次再说 */ }
    }
  }
}

/**
 * 把 webhook 地址**打码**（界面上不显示明文）。
 *
 * ⚠️ boss 2026-11-22 01:1x：「所有的地址应该是加密显示，而不是直接显示明文」。
 *   ⇒ 界面上只显示 `https://…/send?key=73bb46…cd3dc` 这种（头尾留一点、中间藏掉）。
 *   ⇒ **真地址仍在后端**（保存、推送都用真地址），只是不给界面。
 *   ⇒ 要看完整地址 ⇒ 另调「显示完整地址」那条接口（boss主动点）。
 *
 * @param {string} url
 * @param {number} keepTail 末尾保留几位
 */
export function maskChannelUrl(url, keepTail) {
  const s = String(url || '').trim()
  if (!s) return ''
  const tail = Number(keepTail) > 0 ? Number(keepTail) : 6
  if (s.length <= tail + 8) return s.slice(0, 4) + '…' + s.slice(-tail)
  // 优先把 key 的值打码（那是真正的秘密），域名与路径留着（方便认出是哪个平台）
  const masked = s.replace(/([?&](?:key|token|access_token)=)([^&\s]+)/i,
    (m, p1, v) => p1 + (v.length <= tail ? '***' : v.slice(0, 3) + '…' + v.slice(-tail)))
  if (masked !== s) return masked
  return s.slice(0, 10) + '…' + s.slice(-tail)
}

/**
 * 通道**备注**（boss 2026-11-22：「针对当前 P1、P2 写明是哪个渠道」）。
 *
 * ⚠️ 为什么单独存一份、**不写进研究侧的 push_channels.json**：
 *   那张表是研究侧 4 个脚本在读的（地址＋default 兜底），
 *   往里塞备注 ⇒ 别的脚本读到不认识的键（虽然现在会原样保留）⇒ 多一份风险。
 *   ⇒ 备注存**哨兵自己**的 `通道备注.json`：{ p1: '研究群', p2: '系统告警群' }。
 *
 * @returns {Object} { p1:'备注', … }
 */
export function readChannelNotes(file) {
  try {
    if (!file || !existsSync(file)) return {}
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out = {}
    for (const [k, v] of Object.entries(raw)) {
      const name = normalizeChannelName(k)
      if (!name) continue
      const note = String(v || '').trim()
      if (note) out[name] = note
    }
    return out
  } catch {
    return {}
  }
}

/** 写通道备注（值只允许字符串；不认识的键忽略）。 */
export function writeChannelNotes(notes, file) {
  const out = {}
  for (const [k, v] of Object.entries(notes || {})) {
    const name = normalizeChannelName(k)
    if (!name) continue
    const note = String(v || '').trim()
    if (note) out[name] = note
  }
  if (!file) return { ok: true, count: 0 }
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(out, null, 2) + '\n', 'utf8')
    return { ok: true, count: Object.keys(out).length }
  } catch (e) {
    throw new Error('写通道备注失败：' + String(e?.message ?? e))
  }
}

/**
 * 把文本里的**本机绝对路径压成文件名**（外发前用）。
 *
 * ⚠️ 2026-11-22 第三轮复验修：原来的 POSIX 路径正则**把 URL 和单个斜杠也吃了**
 *   （`https://api.x.com/v1/chat` → `httpcompletions`；`成功/失败` → `成功失败`）。
 *   ⇒ 修法：**先把 URL 保护起来**（换成占位符），压完路径再还原。
 *
 * ⚠️ 为什么放在本模块（纯函数）：index.js 与 push_channel.js 都要用；
 *   纯函数没有状态 ⇒ 不受「两个模块实例」问题影响。
 */
export function maskLocalPaths(text) {
  let s = String(text || '')
  const urls = []
  s = s.replace(/https?:\/\/[^\s'"、，。；;）)]+/gi, (m) => {
    urls.push(m)
    return '\u0000URL' + (urls.length - 1) + '\u0000'
  })
  // Windows 盘符路径：取最后一段文件名
  s = s.replace(/[A-Za-z]:[\\/][^\s'"、，。；;）)]*/g, (m) => {
    const parts = m.split(/[\\/]/).filter(Boolean)
    return parts.length ? parts[parts.length - 1] : m
  })
  // POSIX 绝对路径：**只压真正像路径的**（至少两段；不吃单个斜杠、不吃 //）
  s = s.replace(/(?<![\w:])(?!\/)\/(?![\/\s])([^\s'"、，。；;）)]*\/[^\s'"、，。；;）)]*)/g, (m) => {
    const parts = m.split('/').filter(Boolean)
    return parts.length ? parts[parts.length - 1] : m
  })
  s = s.replace(/\u0000URL(\d+)\u0000/g, (m, i) => urls[Number(i)] || '')
  return s
}

/**
 * 校验一条 webhook 地址（只做形状检查，不发请求）。
 * ⚠️ 2026-11-21 复核加固：原来只要整串里含 key=/token=/webhook 就算合格，
 *   「https://example.com/?key=」（key 为空）也能过 ⇒ 复制错地址防不住。
 *   现在要求 **key/token 有实际值**。
 */
export function checkChannelUrl(url) {
  const s = String(url || '').trim()
  if (!s) return { ok: false, why: '地址是空的' }
  if (!/^https:\/\//i.test(s)) return { ok: false, why: '地址要以 https:// 开头' }
  const hasVal = s.match(/[?&](?:key|token|access_token)=([^&\s]+)/i)
  if (hasVal && hasVal[1]) return { ok: true }
  if (/hooks\//i.test(s) && /\/hooks\/[^/\s]+/.test(s)) return { ok: true }
  return { ok: false, why: '这不像一个 webhook 地址（一般带 key=… 或 token=…，且后面要有值）' }
}

/**
 * 按通道地址直接发一条 webhook 消息（markdown 文本）。
 *
 * ⚠️ 2026-11-21 复核修（中危 7 · 假绿）：原来只看「body 能不能解析成 JSON」，
 *   于是 **HTTP 502 返回一段 HTML、或者 200 返回空**都会被判成「已发出」
 *   ⇒ boss以为推了，其实没推。
 *   现在：① HTTP 不 2xx ⇒ 判失败；② 解析不出 errcode ⇒ 判失败（不猜成功）。
 */
export async function sendWebhook(url, title, text) {
  // ⚠️ 2026-11-22 第三轮复验（阻断级 B 补全）：**标题也要过脱敏**。
  //   原来只查正文，标题（= 任务名）直接拼进去 ⇒ 任务名里带 <WORKSPACE_ROOT>\… 就照样外泄。
  const safeTitle = maskLocalPaths(String(title || '哨兵系统'))
  const safeText = maskLocalPaths(String(text || ''))
  const content = [
    '**' + safeTitle + '**',
    '',
    safeText,
  ].join('\n')
  const payload = JSON.stringify({ msgtype: 'markdown', markdown: { content } })
  let resp
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    })
  } catch (e) {
    return { ok: false, pushed: false, reason: '发不出去：' + String(e?.message ?? e).slice(0, 200) }
  }
  // ① HTTP 层就不对 ⇒ 判失败（原来这里直接跳过去当成功）
  if (!resp.ok) {
    let body = ''
    try { body = (await resp.text()).slice(0, 150) } catch { /* 读不到就算了 */ }
    return { ok: false, pushed: false, reason: '对方返回 HTTP ' + resp.status + (body ? '：' + body : '') }
  }
  let body = ''
  try { body = await resp.text() } catch { body = '' }
  let parsed = null
  try { parsed = JSON.parse(body) } catch { parsed = null }
  if (!parsed || typeof parsed !== 'object') {
    // ② 解析不出结构 ⇒ **不猜成功**（原来是这里当成功 ⇒ 假绿）
    return { ok: false, pushed: false, reason: '对方返回的不是预期格式（不认作已发出）：' + String(body || '空').slice(0, 150) }
  }
  // ⚠️ 2026-11-22 复验修（高危 D 补全）：**校验放行的形状，判定要认同样的形状**。
  //   原来：checkChannelUrl 放行飞书式（?token=…），但 sendWebhook 只认企微的 errcode
  //   ⇒ 飞书式地址能存进去、点「测试」永远失败（boss存得进却用不了）。
  //   ⇒ 现在：按返回里**有没有成功标记**判定：
  //      企微 errcode / 飞书 code / 钉钉 StatusCode，**字符串数字也算**（有的平台回 "0"）。
  //   ⚠️ 第三轮复验指出：注释里写了 StatusCode 但实现里没有 ⇒ 现在补上，并让自测钉住。
  const num = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim())
    return null
  }
  const errcode = num(parsed.errcode)
  if (errcode !== null) {
    if (errcode !== 0) {
      return { ok: false, pushed: false, reason: '对方返回错误：' + String(parsed.errmsg || errcode).slice(0, 200) }
    }
    return { ok: true, pushed: true, reason: '已发出（返回：' + String(parsed.errmsg || 'ok').slice(0, 80) + '）' }
  }
  const code = num(parsed.code)
  if (code !== null) {
    if (code !== 0) {
      return { ok: false, pushed: false, reason: '对方返回错误：' + String(parsed.msg || code).slice(0, 200) }
    }
    return { ok: true, pushed: true, reason: '已发出（返回：' + String(parsed.msg || 'ok').slice(0, 80) + '）' }
  }
  // 钉钉式：StatusCode（第三轮复验指出注释写了但实现没做）
  const statusCode = num(parsed.StatusCode)
  if (statusCode !== null) {
    if (statusCode !== 0) {
      return { ok: false, pushed: false, reason: '对方返回错误：' + String(parsed.StatusMessage || statusCode).slice(0, 200) }
    }
    return { ok: true, pushed: true, reason: '已发出（返回：' + String(parsed.StatusMessage || 'ok').slice(0, 80) + '）' }
  }
  return { ok: false, pushed: false, reason: '对方返回里没有成功标记（不认作已发出）：' + String(body).slice(0, 150) }
}

/**
 * 上传文件到企微临时素材（拿 media_id）。⚠️ 文件必须是普通文件，≤20MB。
 * @returns {Promise<{ok:boolean,mediaId:string,reason:string}>}
 */
export async function uploadMediaFile(url, absPath) {
  let st
  try { st = statSync(absPath) } catch { return { ok: false, mediaId: '', reason: '文件不存在：' + String(absPath).slice(-80) } }
  if (!st.isFile()) return { ok: false, mediaId: '', reason: '不是文件：' + String(absPath).slice(-80) }
  if (st.size > 20 * 1024 * 1024) return { ok: false, mediaId: '', reason: '文件超过 20MB（' + Math.round(st.size / 1024 / 1024) + 'MB），企微机器人传不了' }
  const name = basename(String(absPath))
  try {
    const buf = readFileSync(absPath)
    const form = new FormData()
    form.append('media', new Blob([buf]), name)
    const upUrl = String(url).replace(/\/cgi-bin\/webhook\/send(\?.*)?$/, '/cgi-bin/webhook/upload_media$1') + '&type=file'
    const resp = await fetch(upUrl, { method: 'POST', body: form })
    const body = await resp.text()
    let parsed = null
    try { parsed = JSON.parse(body) } catch { parsed = null }
    const errcode = parsed && typeof parsed.errcode === 'number' ? parsed.errcode : (parsed && parsed.errcode !== undefined ? Number(parsed.errcode) : null)
    if (errcode === 0 && parsed && parsed.media_id) {
      return { ok: true, mediaId: String(parsed.media_id), reason: '已上传（' + name + '）' }
    }
    return { ok: false, mediaId: '', reason: '上传失败：' + String(body || '').slice(0, 150) }
  } catch (e) {
    return { ok: false, mediaId: '', reason: '上传异常：' + String(e?.message ?? e).slice(0, 150) }
  }
}

/**
 * 发一条「文件消息」（点开就是完整文档，不再截断）。
 */
export async function sendFileMessage(url, mediaId) {
  const payload = JSON.stringify({ msgtype: 'file', file: { media_id: String(mediaId) } })
  let resp
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    })
  } catch (e) {
    return { ok: false, pushed: false, reason: '发不出去：' + String(e?.message ?? e).slice(0, 200) }
  }
  if (!resp.ok) return { ok: false, pushed: false, reason: '对方返回 HTTP ' + resp.status }
  const body = await resp.text()
  let parsed = null
  try { parsed = JSON.parse(body) } catch { parsed = null }
  const code = parsed && parsed.errcode !== undefined ? Number(parsed.errcode) : null
  if (code === 0) return { ok: true, pushed: true, reason: '文件已发出（返回：ok）' }
  return { ok: false, pushed: false, reason: '对方返回错误：' + String(body || '').slice(0, 150) }
}

/**
 * 推一条任务结果到指定通道。
 *
 * @param {object} o
 * @param {string} o.channel   档位（p0/p1/p2…）
 * @param {string} o.title     标题
 * @param {string} o.text      正文（markdown）
 * @param {string} o.reportDir 报告落盘目录
 * @param {string} o.ledgerFile 推送台账
 * @param {string[]} [o.files] 要挂到消息上的**文件绝对路径**（企微文件消息，点开是完整文档）
 * @returns {Promise<{ok:boolean,pushed:boolean,reason:string,channel:string}>}
 */
export async function pushTaskResult(o) {
  const channel = normalizeChannelName(o && o.channel)
  if (!channel) return { ok: true, pushed: false, reason: '这条任务没指定推送通道（不推送）', channel: '' }
  let table
  try {
    // ⚠️ channelsFile 可以是**数组**（插件配置注入的那份），也可以是单路径。
    table = readChannelTable(o && o.channelsFile)
  } catch (e) {
    return { ok: false, pushed: false, reason: String(e?.message ?? e), channel }
  }
  const url = table.channels[channel]
  if (!url) {
    return { ok: false, pushed: false, reason: '通道 ' + channel.toUpperCase() + ' 还没填地址（先在「推送通道」里填）', channel }
  }
  const reportDir = String((o && o.reportDir) || '').trim()
  const ledgerFile = String((o && o.ledgerFile) || '').trim()
  const title = String((o && o.title) || '哨兵任务')
  const text = String((o && o.text) || '')
  // ⚠️ 2026-12-01 加：挂文件（点开是完整文档，不再截断内联内容）
  //   只挂**真实存在**的文件：名单里少了的跳过，不把整条推送判失败。
  const files = (Array.isArray(o && o.files) ? o.files : []).filter(Boolean)
    .filter((f) => { try { return statSync(f).isFile() } catch { return false } })

  // 落一份存档：出问题时能查「当时到底推了什么」
  let file = ''
  if (reportDir) {
    try { mkdirSync(reportDir, { recursive: true }) } catch { /* 建不了目录就跳过存档 */ }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    file = join(reportDir, '任务推送_' + stamp + '.md')
    try {
      writeFileSync(file, [
        '## ' + title, '', text, '',
        '> 来自哨兵系统 · 通道 ' + channel.toUpperCase() + ' · ' + new Date().toLocaleString('zh-CN'),
      ].join('\n'), 'utf8')
    } catch { file = '' }
  }

  const record = (r) => {
    if (!ledgerFile) return
    try {
      appendFileSync(ledgerFile, JSON.stringify({
        at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        kind: '任务结果',
        channel,
        title,
        pushed: r.pushed === true,
        reason: String(r.reason || '').slice(0, 200),
        file,
      }) + '\n', 'utf8')
    } catch { /* 台账写不上不影响推送结果 */ }
  }

  // ⚠️ 2026-11-21 复核修（中危 8 · 脱敏）：与既有告警通道**同一道闸**。
  //   任务失败原因里可能带本机路径（<WORKSPACE_ROOT>\…）或内网 IP ⇒ 原样发出去就违规了。
  const san = checkSanitized(text)
  if (!san.ok) {
    const r = { ok: false, pushed: false, reason: '内容里有不该外发的东西（命中「' + san.hit + '」）⇒ 不推' }
    record(r)
    return { ...r, channel, file }
  }

  const r = await sendWebhook(url, title, text)
  // ⚠️ 2026-12-01 加：把产出文件**挂到消息上**（而不是把内容塞进文字里截断）。
  //   文字消息照发（摘要），文件消息另发一条 ⇒ boss点开就是完整文档。
  let allOk = r.ok && r.pushed
  let reason = r.reason
  if (files.length) {
    for (const f of files) {
      const up = await uploadMediaFile(url, f)
      if (!up.ok) { allOk = false; reason = '文件没挂上（' + String(f).split(/[\\/]/).pop() + '）：' + up.reason; continue }
      const fr = await sendFileMessage(url, up.mediaId)
      if (!fr.ok) { allOk = false; reason = fr.reason }
      else { reason = reason + ' ｜ 文件已挂：' + String(f).split(/[\\/]/).pop() }
    }
  }
  const fin = { ok: allOk, pushed: allOk, reason: String(reason || '').slice(0, 200), channel, file }
  record(fin)
  return fin
}
