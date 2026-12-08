/**
 * 把「哨兵任务」列表的列顺序改成boss要的（2026-10-21 20:05）
 *
 * boss要的顺序：
 *   任务 → **运行状态** → **时间**（时间/频率/改按钮）→ 下次运行 → 主模型 → 操作
 *
 * 原来：任务 → 时间 → 下次运行 → 运行状态 → 主模型 → 操作
 *
 * 做法：把「运行状态」那块代码整段剪出来，插到「时间」列**前面**。
 * ⚠️ 用标记定位，不用行号（行号一改就错）。
 */
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
const p2 = (n) => String(n).padStart(2, '0')
const d = new Date()
const tag = d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate())
  + '_' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds())
copyFileSync(FILE, join('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/_archive', 'client_列重排前_' + tag + '.js'))

let src = readFileSync(FILE, 'utf8')

// ── ① 剪出「运行状态」那块（从注释开头到 `})()),` 结尾）──
const statusStart = src.indexOf('              // ── 运行状态（boss 2026-10-21 19:5x 要加的列）──')
if (statusStart < 0) { console.log('❌ 找不到运行状态块的起点'); process.exit(1) }
const statusEndMark = '              })()),'
const statusEnd = src.indexOf(statusEndMark, statusStart)
if (statusEnd < 0) { console.log('❌ 找不到运行状态块的终点'); process.exit(1) }
const statusBlock = src.slice(statusStart, statusEnd + statusEndMark.length)
console.log('① 剪出运行状态块: ' + statusBlock.length + ' 字符')

// 从原文删掉这块
src = src.slice(0, statusStart) + src.slice(statusEnd + statusEndMark.length)

// ── ② 找到「时间」列的起点，把状态块插到它前面 ──
const timeMark = '              // 时刻：**有一个明确的「改」按钮**'
const timeIdx = src.indexOf(timeMark)
if (timeIdx < 0) { console.log('❌ 找不到时间列的起点'); process.exit(1) }

// 插到时间列前面（保留原来的缩进）
src = src.slice(0, timeIdx) + statusBlock + '\n' + src.slice(timeIdx)
console.log('② 运行状态块已插到「时间」列前面')

// ── ③ 改注释：说明为什么放在这个位置 ──
src = src.replace(
  '// ── 运行状态（boss 2026-10-21 19:5x 要加的列）──',
  '// ── 运行状态（boss 2026-10-21 20:0x：「运行状态列放在任务列后面」）──\n'
  + '              //    → 现在紧跟「任务」列，一眼先看「这条活干成没有」\n'
  + '              //    → 原来它排在「下次运行」后面（boss看了说不对）')

// ── ④ 列宽也要跟着调：状态列在第二位，给够宽度 ──
src = src.replace(
  "gridTemplateColumns: 'minmax(0,1fr) 150px 110px 96px 180px 176px'",
  "gridTemplateColumns: 'minmax(0,1fr) 96px 150px 110px 180px 176px'")

writeFileSync(FILE, src, 'utf8')
console.log('③ 已写回: ' + FILE)
console.log('④ 列宽已调: 任务(自适应) / 状态96 / 时间150 / 下次110 / 模型180 / 操作176')
