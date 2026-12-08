/**
 * 哨兵系统 · 「建任务先查重」判据（纯函数，不碰 IO，单独可测）
 *
 * ⛔ boss 2026-11-06 16:06 拍板：
 *   「需要给哨兵系统加个功能：以后建任务需要先查相关任务是否已经有过，
 *     否则会重复大量建设一样的任务」
 *
 * ── 起因（真实事故，不是设想）──────────────────────────────────────
 *   2026-11-06 一天之内就撞出**三组重复**：
 *     ① 「路径体检·断链即报」与「每周四 22:10 扫全部脚本引用路径」
 *        —— 同一个脚本、同一时刻、同一件事，只是一条建在研究、一条建在管理。
 *     ② 「同花顺每日选股推送（盘后）」与「同花顺每日选股推送（盘后15:10）」
 *        —— 同一个脚本、同一时刻，两条都在跑。
 *     ③ 「涨停板归因分析」被我建了 5 个名字（探测工具没返回任务名，误以为没建成）。
 *   ⇒ 光靠「同名不许建」**挡不住**这些 —— 它们名字不一样，但活是一样。
 *
 * ── 判据分层（硬到软）──────────────────────────────────────────────
 *   【硬重复】同时刻 + 跑同一个脚本 ⇒ **拒绝创建**
 *     · 为什么看「脚本」不看「标题」：名字可以随便起，活由脚本决定。
 *     · 为什么不管工作目录：那对真重复恰恰是**声明的工作目录写得不一样**
 *       （一条写研究、一条写管理，脚本却是同一个绝对路径）。
 *   【软相似】标题像 ⇒ 不拦，但**建完必须回报**，让调用方自己判断。
 *     · 标题相似但活不同的很常见（同一脚本早晚各跑一次）⇒ 不能拦。
 *   【放过】同脚本、不同时刻 ⇒ 合法（早晚两班），不拦。
 *
 * ── 「同一个脚本」怎么认（为什么不比绝对路径）──────────────────────
 *   比**文件名 + 它的上一级目录**，且把分隔符统一成 `/`：
 *     `<WORKSPACE_ROOT>\研究\同花顺数据\_scripts\daily_select_push.py`
 *     `<WORKSPACE_ROOT>\研究\同花顺数据_scripts\daily_select_push.py`   ← 反斜杠被吃掉的坏路径
 *     `utils\validate_paths.py`
 *   三者都要能认出是同一个脚本 ⇒ 只取**最后两段**（上一级目录 + 文件名），
 *   上一级目录名不同就认不出（那是不同脚本，不误伤）。
 *   ⚠️ 但反斜杠被吃掉时上一级目录名也变了（`_scripts` → `同花顺数据_scripts`）
 *     ⇒ 所以**再补一条弱匹配**：只要文件名相同就算「疑似」，由硬重复判据去比时刻。
 */

/** 算「脚本身份键」：上一级目录 + 文件名（统一分隔符、小写）。 */
export function scriptKey(rawPath) {
  let s = String(rawPath || '').trim()
  if (!s) return ''
  s = s.replace(/^["'`]|["'`]$/g, '').trim()
  // 去掉行尾标点
  s = s.replace(/[.,;:，。；：]+$/, '')
  if (!s) return ''
  const parts = s.replace(/\\/g, '/').split('/').filter(Boolean)
  if (!parts.length) return ''
  const file = parts[parts.length - 1].toLowerCase()
  const dir = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : ''
  return dir ? dir + '/' + file : file
}

/** 只要文件名（弱匹配用：反斜杠被吃掉时上一级目录名会变）。 */
export function scriptFileKey(rawPath) {
  const s = String(rawPath || '').trim().replace(/\\/g, '/')
  const parts = s.split('/').filter(Boolean)
  if (!parts.length) return ''
  return parts[parts.length - 1].toLowerCase()
}

/**
 * 从提示词里抠出「这条任务要执行的脚本」。
 *
 * 只认两种明确的调用形式，**不把正文里提到的依赖文件算进来**：
 *   ① ``` 代码块里的命令行（哨兵任务提示词的固定写法）
 *   ② `python xxx.py` 这种明确调用
 * 为什么要排除依赖文件：两条不同的活可能都提到同一个依赖脚本
 * （如 `push_candidates.py`），算进去就会误判成重复。
 */
export function extractScripts(prompt) {
  const text = String(prompt || '')
  const found = []
  const add = (s) => {
    const k = scriptKey(s)
    if (k && !found.includes(k)) found.push(k)
  }
  // ① ``` 代码块的第一行
  // ⚠️ 2026-11-06 12:0x 实测踩到：`<PYTHON_EXE> utils\validate_paths.py`
  //   这一行里，正则先撞上的是 **python.exe**（解释器），真正的脚本在**最后**。
  //   ⇒ 取这一行里**最后一个**脚本类 token，并排除解释器本身。
  const INTERPRETERS = ['python.exe', 'python3.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe']
  const blocks = text.split('```')
  for (let i = 1; i < blocks.length; i += 2) {
    // ⚠️ 代码块通常以换行开头 ⇒ split('\n')[0] 是空串 ⇒ 取第一行**非空**的行
    const first = String(blocks[i] || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || ''
    const toks = first.match(/[^\s"']+\.(py|bat|ps1|cmd|exe)\b/gi) || []
    const real = toks.filter((x) => !INTERPRETERS.includes(String(x).toLowerCase()))
    if (real.length) add(real[real.length - 1])
  }
  // ② 明确调用的 python xxx
  // ⚠️ 2026-11-30 修（boss报「最近一两周建的任务重复越来越多」）：
  //   病根：原正则是 `python(?:3)?\s+`，只认 `python xxx.py` / `python3 xxx.py`，
  //     **认不出 `<PYTHON_EXE> check_db_status.py`**
  //     ——AI 自动化任务建的提示词正是 `执行命令：...python.exe check_db_status.py` 这种写法，
  //     脚本没被提取出来 ⇒ 查重判据看到的是空脚本 ⇒ 同时刻同脚本的重复任务全被放行。
  //     实测：11-26/27/28 建的 4 条「数据库体检」重复任务 + 1 条产业链节点巡检重复任务，全是这个漏网。
  //   修法：解释器部分写成 `python(?:\.exe|[0-9]+(?:\.exe)?)?`，python / python.exe / python3 / python3.exe 都认；
  //     并保留 `-X utf8` 这类开关跳过。
  const re = /python(?:\.exe|[0-9]+(?:\.exe)?)?\s+(?:-[\w-]+\s+)+(?:[^\s"'`]+\s+)*?([^\s"'`]+\.(?:py|bat|ps1|cmd))\b|python(?:\.exe|[0-9]+(?:\.exe)?)?\s+([^\s"'`]+\.(?:py|bat|ps1|cmd))\b/gi
  let m
  while ((m = re.exec(text)) !== null) {
    const f = m[1] || m[2]
    if (f && !INTERPRETERS.includes(String(f).toLowerCase())) add(f)
  }
  // ③ 直接写 xxx.bat / xxx.ps1（这类没 python 前缀，但常写成独立一行命令）
  const re2 = /(?:^|\n)\s*([^\s"'`\n]+\.(?:bat|ps1|cmd))\b/g
  while ((m = re2.exec(text)) !== null) add(m[1])
  return found
}

/** 标题归一：去掉标点、空白、大小写 ⇒ 用于「像不像」比较。 */
export function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·・,，。.、_\-—()（）【】\[\]:：|]+/g, '')
}

/** 两个标题像不像（一方包含另一方，或短的那个是长的前缀）。 */
export function titleSimilar(a, b) {
  const x = normalizeTitle(a)
  const y = normalizeTitle(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= 4 && long.includes(short)) return true
  // 编辑距离：短标题差一个字符就当相似
  if (short.length >= 6 && Math.abs(x.length - y.length) <= 1) {
    const [s, l] = x.length <= y.length ? [x, y] : [y, x]
    let diff = 0
    for (let i = 0; i < l.length; i++) {
      if (s[i] !== l[i]) diff++
      if (diff > 1) break
    }
    if (diff <= 1) return true
  }
  return false
}

/**
 * 查重主函数。
 *
 * @param {{title:string, prompt:string, at:string, cwd:string}} draft 要建的任务
 * @param {Array} items 现有任务表
 * @returns {{hard:Array, soft:Array}}
 *   hard = 硬重复（同时刻 + 同脚本）⇒ 调用方应当拒绝创建
 *   soft = 软相似（标题像）⇒ 不拦，但要让调用方知道
 */
export function findSimilarTasks(draft, items) {
  const list = Array.isArray(items) ? items : []
  const title = String((draft && draft.title) || '')
  // ⚠️ 2026-11-24：多时点任务的每一个时间都要参与查重。
  //   原来只看 at，已有「10:30/14:00」的任务可以被拆成多个同时刻任务重复创建。
  const newTimes = [...new Set([
    ...((draft && Array.isArray(draft.times) ? draft.times : []).map((x) => String(x || '').trim()).filter(Boolean)),
    String((draft && draft.at) || '').trim(),
  ].filter(Boolean))]
  // ⛔ 排除「草稿自己」（自测探针拿真任务当草稿时，不许它撞上自己）
  const excludeId = String((draft && draft.excludeId) || '').trim()
  const scriptsNew = extractScripts((draft && draft.prompt) || '')
  const filesNew = scriptsNew.map(scriptFileKey).filter(Boolean)

  const hard = []
  const soft = []
  for (const t of list) {
    if (!t) continue
    const tid = String(t.id || t.title || '')
    if (!tid) continue
    // 同名走原有判据（createOwnSentinelTask 里已拦），这里不重复报
    if (tid === title) continue
    // 显式排除（自测探针用）
    if (excludeId && tid === excludeId) continue
    const oldTimes = [...new Set([
      ...(Array.isArray(t.times) ? t.times : []).map((x) => String(x || '').trim()).filter(Boolean),
      String(t.at || '').trim(),
    ].filter(Boolean))]
    const tAt = String(t.at || '').trim()
    const scriptsOld = extractScripts(String(t.prompt || ''))
    const filesOld = scriptsOld.map(scriptFileKey).filter(Boolean)
    const sharedTime = newTimes.find((x) => oldTimes.includes(x)) || ''

    if (sharedTime) {
      // 同名文件（弱）—— 反斜杠被吃掉时上一级目录名会变，只比文件名
      const sharedFile = filesOld.find((f) => filesNew.includes(f))
      if (sharedFile) {
        const sharedDir = scriptsOld.filter((s) => scriptsNew.includes(s))
        hard.push({
          id: tid,
          at: sharedTime,
          cwd: String(t.cwd || ''),
          file: sharedFile,
          sameDir: sharedDir.length > 0,
        })
        continue
      }
    }
    if (titleSimilar(title, tid)) {
      soft.push({ id: tid, at: tAt, cwd: String(t.cwd || '') })
    }
  }
  return { hard, soft }
}

/** 把查重结果拼成人话（给报错/回报用）。 */
export function describeSimilar(result) {
  const lines = []
  for (const h of (result && result.hard) || []) {
    lines.push(
      '「' + h.id + '」—— 同一时刻（' + h.at + '）跑同一个脚本（' + h.file + '）'
      + (h.sameDir ? '，连所在目录都一样' : '')
      + '，工作目录它写的是 ' + (h.cwd || '（空）'))
  }
  return lines
}
