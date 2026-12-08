/**
 * 哨兵系统 · 任务搜索 · 判据（2026-10-24）
 *
 * ⛔ boss原话：「然后在哨兵任务里面新建哨兵任务，后面增加一个自定义搜索，
 *   支持精确跟模糊搜索，可以快速的搜索出当前的哨兵任务。」
 *
 * ── 为什么要分「精确」和「模糊」两种 ────────────────────────────
 *   boss要的是**两种都要**，而且要能自己切换：
 *   · **模糊**（默认）＝ 输入的词**出现在**任务名/提示词里就算命中。
 *     例：输入「体检」能找出「每日体检」「体检脚本巡检」。
 *   · **精确** ＝ 任务名（或提示词）**完全等于**输入的才算命中。
 *     例：输入「每日体检」只找出就叫「每日体检」的那一条，不带出「体检脚本巡检」。
 *
 *   ⚠️ 为什么精确模式**也要看提示词**：
 *     有些任务名很短（「巡检」），但提示词里才有区分度。
 *     ⇒ 精确 = 任务名全等 **或** 提示词全等。
 *
 * ── 判据集中在这里的理由 ────────────────────────────────────────
 *   哨兵系统最忌讳**两套口径**（同一个问题两个地方各判一次）。
 *   ⇒ 搜索判据只写这一份，界面调用它，自测也测它。
 */

/**
 * 归一化：让搜索**不区分大小写、不吃空格差异**。
 * @param {string} s
 * @returns {string}
 */
export function normalize(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/\s+/g, '')
    .trim()
}

/**
 * 判断一条任务是否命中搜索词。
 *
 * @param {Object} task 任务对象（至少有 id/title/prompt）
 * @param {string} keyword 用户输入的搜索词
 * @param {Object} [opts]
 * @param {boolean} [opts.exact] true = 精确匹配；false/undefined = 模糊匹配
 * @returns {boolean}
 */
export function matchTask(task, keyword, opts) {
  const kw = normalize(keyword)
  if (!kw) return true                      // 没输词 = 不过滤（全显示）
  if (!task) return false
  const exact = !!(opts && opts.exact)
  const title = normalize(task.title || task.id)
  const prompt = normalize(task.prompt)
  const script = normalize(task.fromScript)
  if (exact) {
    // 精确：任务名全等，或提示词全等，或来源脚本全等
    return title === kw || prompt === kw || script === kw
  }
  // 模糊：任意一个字段里**包含**这个词就算命中
  return title.indexOf(kw) >= 0
    || prompt.indexOf(kw) >= 0
    || script.indexOf(kw) >= 0
}

/**
 * 筛一批任务。
 *
 * @param {Array} tasks 任务数组
 * @param {string} keyword 搜索词
 * @param {Object} [opts] {exact: boolean}
 * @returns {Array} 命中的任务（保持原顺序）
 */
export function filterTasks(tasks, keyword, opts) {
  const list = Array.isArray(tasks) ? tasks : []
  const kw = String(keyword == null ? '' : keyword).trim()
  if (!kw) return list.slice()               // 没输词 = 原样返回（不改顺序、不改引用）
  return list.filter((t) => matchTask(t, kw, opts))
}

/**
 * 给搜索结果算一个「命中了哪里」的说明（界面上显示，让boss知道为什么匹配上了）。
 *
 * @param {Object} task
 * @param {string} keyword
 * @param {Object} [opts]
 * @returns {string} 空串 = 没命中
 */
export function matchWhere(task, keyword, opts) {
  const kw = normalize(keyword)
  if (!kw || !task) return ''
  const exact = !!(opts && opts.exact)
  const title = normalize(task.title || task.id)
  const prompt = normalize(task.prompt)
  if (exact) {
    if (title === kw) return '任务名完全一致'
    if (prompt === kw) return '提示词完全一致'
    if (normalize(task.fromScript) === kw) return '来源脚本完全一致'
    return ''
  }
  if (title.indexOf(kw) >= 0) return '任务名包含'
  if (normalize(task.fromScript).indexOf(kw) >= 0) return '来源脚本包含'
  if (prompt.indexOf(kw) >= 0) return '提示词包含'
  return ''
}
