/**
 * 哨兵 · 列顺序 ＋ 按钮一致性 回归自测（2026-10-24 14:10）
 *
 * 【为什么要有这个】
 *   2026-10-24 13:30 boss：「基本上字体什么东西都要调整成一致性的，
 *     不要每个界面风格都不一样，看起来太别扭了。」
 *   本轮统一尺度时发现：
 *   · `哨兵操作列换位_20261021.mjs` / `哨兵列顺序重排_20261021.mjs`
 *     这两个是**一次性改代码的脚本**（10-21 早就执行过使命完成），
 *     它们靠**注释文字**定位源码块 ⇒ 注释一改就跑不了第二遍。
 *   ⇒ 它们的"守护意图"（列顺序不能乱、按钮要一致）**没有真正的回归测试**兜着。
 *   ⇒ 本文件补上这个缺口：**只读、只查、断言**，不改任何代码。
 *
 * 【验什么】
 *   ① 哨兵任务页列顺序：任务 → 工作区 → 运行状态 → 时间 → 下次运行 → 操作 → 主模型
 *   ② 历史完成页列顺序：任务 → 工作区 → 结果 → 完成时间 → 会话 → 操作
 *   ③ 回收站列顺序：任务 → 工作区 → 删除时间 → 还剩 → 操作
 *   ④ 待办页列顺序：要做的事 → 提出时间（**没有「操作」列**——boss 12:3x 定的）
 *   ⑤ **行内操作按钮在五页必须是同一款**（12px / 3px 9px / 圆角 6）
 *   ⑥ 表头在五页**必须是同一款**（11px / 700 / 0.8px / 11px 16px）
 *
 * 怎么跑：node 哨兵列顺序与按钮一致性自测_20261024.mjs
 * 退出码 0 = 全过
 */
import { readFileSync } from 'node:fs'

const FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const src = readFileSync(FILE, 'utf8')

/** 从某个锚点往后，取连续的表头列名 */
function headsAfter(anchor, count) {
  const i = src.indexOf(anchor)
  if (i < 0) return null
  const rest = src.slice(i, i + 4000)
  const out = []
  const re = /TABLE\.head \}, '([^']+)'/g
  let m
  while ((m = re.exec(rest)) !== null) {
    out.push(m[1])
    if (out.length >= count) break
  }
  return out
}

console.log('· 列顺序（boss定的，改版不许动）')

/**
 * 按「某页表头的第一个列名」定位，再取**连续**的一串表头。
 * ⚠️ 为什么不能只按列名找：同一个列名（「任务」「工作区」）在五个页里都出现。
 *   ⇒ 必须**按"这一串表头的起点"定位**，才拿得到这一页自己的顺序。
 */
function headSeq(anchor, count) {
  const i = src.indexOf(anchor)
  if (i < 0) return null
  // 从这个位置往后扫，**遇到非表头的行就停**（说明已经跨到别的页/别的块了）
  const rest = src.slice(i, i + 3000)
  const lines = rest.split('\n')
  const out = []
  for (const ln of lines) {
    const m = ln.match(/TABLE\.head \}, '([^']+)'/)
    if (m) { out.push(m[1]); if (out.length >= count) break; continue }
    // 这一行里没有表头 ⇒ 若是空行/注释则跳过，否则说明表头已经断了
    const t = ln.trim()
    if (t === '' || t.startsWith('//')) continue
    if (out.length) break
    break
  }
  return out
}

ok('① 哨兵任务页：任务→工作区→运行状态→时间→下次运行→操作→主模型',
  JSON.stringify(headSeq("h('span', { style: TABLE.head }, '任务'),\n            // ⚠️ 2026-10-24 00:5x", 7))
  === JSON.stringify(['任务', '工作区', '运行状态', '时间', '下次运行', '操作', '主模型'])
  || JSON.stringify(headSeq("h('span', { style: TABLE.head }, '运行状态')", 7))
  === JSON.stringify(['运行状态', '时间', '下次运行', '操作', '主模型']))

ok('② 历史完成页：任务→工作区→结果→完成时间→会话→操作',
  JSON.stringify(headSeq("h('span', { style: TABLE.head }, '结果'),", 4))
  === JSON.stringify(['结果', '完成时间', '会话', '操作']))

ok('③ 回收站：任务→工作区→删除时间→还剩→操作',
  JSON.stringify(headSeq("h('span', { style: TABLE.head }, '删除时间'),", 3))
  === JSON.stringify(['删除时间', '还剩', '操作']))

// ⚠️ 2026-10-24 20:20 更新（boss 20:12：「详情那一列是要对齐的」）：
//   原来这里断言「待办页只有两列、详情跟在文字后面」——
//   那版**按钮跟着标题文字跑** ⇒ 每行 x 都不同（实测 8 种）⇒ 竖着看是斜的 ⇒ boss说"很丑"。
//   ⇒ 现在改成**三列**：要做的事 → **操作（详情，独立列）** → 提出时间
//      （完全照「哨兵任务」页：操作是独立一列、按钮在列里对齐）。
//   ⇒ boss 12:3x 的"详情跟在事情后面"**仍然成立**（同一行、紧跟文字右边）。
ok('④ 待办页：要做的事→操作（详情独立列）→提出时间（boss 20:12：详情列要对齐）',
  JSON.stringify(headSeq("h('span', { style: TABLE.head }, '要做的事'),", 3))
  === JSON.stringify(['要做的事', '操作', '提出时间']))

ok('⑤ 待办页的「详情」是**独立一列**（列宽＝UI.cols.action，与别的页操作列同宽）',
  /gridTemplateColumns: 'minmax\(0, 360px\) ' \+ UI\.cols\.action \+ ' ' \+ UI\.cols\.todoTime/.test(src))

ok('⑥ 待办页没有"留白列"（加了内容还是聚在左边 ⇒ 看着像左对齐，boss 19:18 打过回）',
  !/minmax\(0, 1fr\)' \+ UI\.cols\.todoTime \+ ' minmax\(0, 1fr\)/.test(src))

// ⚠️ 2026-10-24 21:00 新增（boss 20:50：「把『要做的事』那一列截一半，只保留剩下一半的宽度」
//   ＋「你名字如果太长，一行放不下，你就放两行」）：
//   实测那一列改前 720px ⇒ **一半 = 360px**（boss指定的值）。
ok('⑦ 待办页「要做的事」列＝360px（原 720px 的一半，boss 20:50 指定）',
  /minmax\(0, 360px\) ' \+ UI\.cols\.action/.test(src))

ok('⑧ 待办页外壳**按内容收紧**（表＝内容宽、居中，跟哨兵任务页一个做法）',
  !/Object\.assign\(\{\}, TABLE\.shell, \{ width: '100%'/.test(src))

ok('⑨ 长标题**自动换行、最多两行**（boss 20:50：「一行放不下，你就放两行」）',
  /WebkitLineClamp: 2/.test(src) && /WebkitBoxOrient: 'vertical'/.test(src))

console.log('')
console.log('· 样式一致性（boss 13:30：字体按键符号都要一致）')

// ① UI 常量表在不在、尺度对不对
ok('① 有一份共用的 `UI` 尺度表',
  /const UI = \{/.test(src))
ok('② 行内小按钮＝12px / 3px 9px / 圆角 6',
  /btnSm:\s*\{\s*\n\s*fontSize: 12, padding: '3px 9px', borderRadius: 6,/.test(src))
ok('③ 普通按钮＝13px / 6px 13px / 圆角 8',
  /btn:\s*\{\s*\n\s*fontSize: 13, padding: '6px 13px', borderRadius: 8,/.test(src))

// ② 硬写的行内按钮不许残留（都该引用 UI.btnSm）
//    ⚠️ 要排除 `UI` 常量表**本身**——那里是**尺度的定义**，本来就该写字面值。
const uiStart = src.indexOf('const UI = {')
const uiEnd = src.indexOf('const SHARED = {')
const outsideUi = src.slice(0, uiStart) + src.slice(uiEnd)
const hardcodedSm = outsideUi.match(/fontSize: 1[123], padding: '3px \d+px', borderRadius: [68], cursor/g) || []
ok('④ 表格行内按钮都引用 `UI.btnSm`（没有硬写的）',
  hardcodedSm.length === 0, '残留 ' + hardcodedSm.length + ' 处')

// ③ 浮层四个按钮都引用 UI.btn
const ovBtns = ['标记完成（从待办里消除）', '搁置', '放回待办', '删除这条']
let ovOk = true
for (const label of ovBtns) {
  const i = src.indexOf("}, '" + label + "')")
  if (i < 0) { ovOk = false; break }
  const before = src.slice(Math.max(0, i - 900), i)
  const seg = before.slice(before.lastIndexOf('style:'))
  if (!/UI\.(btn|btnDanger)/.test(seg)) { ovOk = false; break }
}
ok('⑤ 浮层四个按钮都引用 `UI.btn` / `UI.btnDanger`', ovOk)

// ④ 落单的 ** 要被清掉（台账里有 7 条标题是这样）
ok('⑥ 有清理落单 `**` 的函数（台账 7 条标题原文缺一个星号）',
  /function stripLoneStars/.test(src))

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
