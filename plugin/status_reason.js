/**
 * 状态栏那**一句话**的文案（2026-10-24 12:2x 抽出，按boss要求修）。
 *
 * 为什么单独一个文件：这句话要念给人听，最容易出「有 有」「新旧数字打架」这类毛病。
 * 抽成纯函数 + 自测，才能把每种组合都念一遍再上线。
 *
 * 措辞规矩（boss 2026-10-24 定）：
 *   · **灯红时**只说红灯的原因（Windows 任务异常 / 哨兵任务中断），不掺别的；
 *   · **灯不红时**才说脚本、模型这些「不染灯」的层；
 *   · 不许出现「有 有」「0 个脚本跑挂了」这种叠字/空报；
 *   · 模型数用**实时体检**的数；说清它是"在备用链上"还是"不在链上"；
 *     体检过期就说"备用情况未知"。
 */

/**
 * @param {Object} s
 * @param {number} s.winBad          Windows 侧任务异常数（巡检实时比对出来的）
 * @param {number} s.redN            哨兵任务中断/没跑起来（超 30 分钟）的条数
 * @param {number} s.scriptBad       脚本跑挂的条数（红点）
 * @param {number} s.modelBad        不可用模型数（优先实时体检）
 * @param {number} s.modelDot        紫点：1 = 备用链全挂
 * @param {number} s.fbTotal         备用链总个数
 * @param {number|null} s.fbOk       备用链还剩几个能用（null = 未知）
 * @param {boolean} s.fbStale        模型体检结果是否过期
 * @returns {string}
 */
export function buildStatusReason(s) {
  const winBad = Number(s && s.winBad) || 0
  const redN = Number(s && s.redN) || 0
  const scriptBad = Number(s && s.scriptBad) || 0
  const modelBad = Number(s && s.modelBad) || 0
  const modelDot = Number(s && s.modelDot) || 0
  const fbTotal = Number(s && s.fbTotal) || 0
  const fbStale = !!(s && s.fbStale)
  const fbOkRaw = s ? s.fbOk : null
  const fbOk = (fbOkRaw === null || fbOkRaw === undefined) ? NaN : Number(fbOkRaw)

  // ① 灯红：只说红灯的原因
  const redBits = []
  if (winBad > 0) redBits.push(winBad + ' 处 Windows 任务异常')
  if (redN > 0) redBits.push(redN + ' 条哨兵任务中断/没跑起来（超 30 分钟）')
  if (redBits.length) return '有 ' + redBits.join('、')

  // ② 灯不红：说那些「不染灯」的层
  const bits = []
  if (scriptBad > 0) bits.push(scriptBad + ' 个脚本跑挂了（红点）')
  if (modelDot > 0) bits.push('备用模型 ' + fbTotal + ' 个全部不可用（紫点）')
  else if (modelBad > 0) {
    let tail = ''
    if (fbStale) {
      tail = '（备用情况未知：模型体检结果过期）'
    } else if (Number.isFinite(fbOk) && fbTotal > 0) {
      tail = (fbOk >= fbTotal)
        ? '（都不在备用链上，备用链 ' + fbTotal + ' 个都正常）'
        : '，备用链还有 ' + fbOk + ' 个能用（不闪紫点）'
    } else {
      tail = '（备用情况未知）'
    }
    bits.push(modelBad + ' 个模型不可用' + tail)
  }
  // 整句：第一段以数字开头时用「但有 3 个…」，
  //       以中文开头时用「但备用模型…」—— 不然会念成「但有 备用模型」。
  if (!bits.length) return '全部正常'
  const needYou = /^\d/.test(bits[0])
  return '任务系统正常，但' + (needYou ? '有 ' : '') + bits.join('、')
}
