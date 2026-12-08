/**
 * 最终确认：任务表「6 列」和「6 个数据元素」是否对上（2026-10-21 21:12）
 *
 * 白屏最常见的原因就是列数对不上 / 某个元素被截断。
 * 这个脚本按缩进层级数出数据行的**顶层子元素**，确认是 6 个、顺序对。
 */
import fs from 'node:fs'

const FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
const lines = fs.readFileSync(FILE, 'utf8').split('\n')

// 找任务表数据行起点。
// ⚠️ 2026-10-26 修（这条防线其实**从 10-24 起就失效了**，只是一直报「找不到」没人管）：
//   原来锚的是字面串 `items.map((t, i) => h('div', {`；
//   10-24 22:5x 加了「筛选后列表」，那行变成
//     `(hitIds ? items.filter(...) : items).map((t, i) => h('div', {`
//   ⇒ 字面串不再出现 ⇒ 脚本直接 exit(1)「找不到任务表数据行」，**核对根本没跑**。
//   改法：锚**结构特征**（`.map((t, i) => h('div', {`），不再锚整行字面串，
//   以后前面加三元/过滤都不会把这条判据弄哑。
let start = -1
for (let i = 0; i < lines.length; i++) {
  if (/\.map\(\(t, i\) => h\('div', \{/.test(lines[i])) { start = i; break }
}
if (start < 0) { console.log('❌ 找不到任务表数据行（锚点又漂了：找 `.map((t, i) => h(\'div\', {`）'); process.exit(1) }

// 数据行到 `)),` 结束（这是 items.map 的收尾）——从 start 往后找第一个 `)),`
let end = start
for (let i = start + 1; i < lines.length; i++) {
  if (lines[i].trim() === ')),' ) { end = i; break }
}

console.log('=== 任务表数据行：行 ' + (start + 1) + ' 到 ' + (end + 1) + ' ===')
console.log('')

// 顶层子元素：缩进恰为 14 个空格的 h(...)，或者是 14 空格的注释 + 随后的 h(
// ⚠️ 2026-10-24：加了「工作区」列，它是一句 `wsCell(...)`（不是 h(...)），
//    这里必须一起数，否则会少算一格、报「被截断」的假红。
const topLevel = []
for (let i = start; i <= end; i++) {
  const l = lines[i]
  const m = l.match(/^ {14}(h\(|h\(TaskSwitch|wsCell\()/)
  if (m) topLevel.push({ line: i + 1, text: l.trim().slice(0, 60) })
}

console.log('=== 顶层子元素（缩进 14 空格）===')
topLevel.forEach((e, idx) => console.log('  ' + (idx + 1) + '. 行 ' + e.line + ': ' + e.text))
console.log('')
// ⚠️ 2026-10-26：原来这里硬编码「应该是 7」⇒ 以后加一列就变成**假红**（或反过来
//    删一列仍报绿）。列数不写死，交给下面拿表头/栅格三方对比。
console.log('  数据行顶层元素数: ' + topLevel.length + '（不写死期望值，由表头与栅格三方对齐判）')

// 按内容判断顺序对不对。
// ⚠️ 2026-10-26 重写：原来靠几条硬编码正则（`minWidth: 0, overflow` 之类）认列，
//   历次改版后样式串早就变了 ⇒ 前五列全打成 `?`，**顺序其实没判**，但脚本仍 rc=0（假绿）。
//   改法：顺序**以表头文字为权威**（表头就写在同一段代码里，是boss看得到的那一排），
//   再核对「表头列数 == 数据行顶层元素数」—— 列数对不上就是白屏那类真事故。
console.log('')
console.log('=== 列顺序判定（以表头文字为权威）===')
// 表头：往上找 `TABLE.head }, 'xxx'` 连续若干条
const heads = []
for (let i = start - 1; i >= 0 && heads.length < 12; i--) {
  const m = lines[i].match(/TABLE\.head \}, '([^']+)'/)
  if (m) heads.unshift(m[1])
  // 表头块上面是 h('div', { style: grid })，再上面是 TABLE.shell ⇒ 撞到就停
  if (/TABLE\.shell/.test(lines[i])) break
}
console.log('  表头列（' + heads.length + '）: ' + heads.join(' | '))
console.log('  数据行元素（' + topLevel.length + '）: ' + topLevel.map((e) => e.line).join(', '))
const colsMatch = heads.length === topLevel.length
console.log('  ' + (colsMatch ? '✅ 表头列数 == 数据行元素数' : '❌ 列数对不上（会错位/白屏）：表头 ' + heads.length + ' vs 数据 ' + topLevel.length))

// 表头顺序必须与 gridTemplateColumns 的变量个数一致（两处任一处漏改都会错位）
const gridLine = lines.slice(start - 6, start + 12).find((l) => /gridTemplateColumns/.test(l)) || ''
const gridVars = (gridLine.match(/UI\.cols\.\w+/g) || [])
console.log('  gridTemplateColumns 变量（' + gridVars.length + '）: ' + gridVars.map((v) => v.replace('UI.cols.', '')).join(', '))
const gridMatch = gridVars.length === heads.length
console.log('  ' + (gridMatch ? '✅ 栅格列数 == 表头列数' : '❌ 栅格与表头列数不一致：' + gridVars.length + ' vs ' + heads.length))

// ⚠️ 2026-10-26：原来这里只打印、**不据此设退出码** ⇒ 列数错了也 rc=0（假绿第二个原因）。
//   这条脚本是「核对」，不是「打印」：判不过必须让闸门看见非 0。
if (!colsMatch || !gridMatch) {
  console.log('')
  console.log('❌ 核对不通过')
  process.exit(1)
}
console.log('')
console.log('✅ 核对通过：表头 ' + heads.length + ' 列 == 栅格 ' + gridVars.length + ' 段 == 数据行 ' + topLevel.length + ' 个元素')
