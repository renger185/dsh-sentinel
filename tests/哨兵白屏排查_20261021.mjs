/**
 * 回滚后核对 + 查白屏真因（2026-10-21 21:00）
 *
 * boss：「点击打不开，界面是全面白色的」
 * → 我把 client.js 改坏了（「操作列换位」那一步），已回滚到 20:15 备份。
 *
 * 这个脚本查两件事：
 *   ① 回滚后的文件结构是否完整（各组件都在不在）
 *   ② **白屏真因是什么** —— 我那步「两个块换位」切错了哪里
 */
import fs from 'node:fs'

const CUR = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
const BAD_TAG = '_archive'  // 改坏的那版已被覆盖，但可以从逻辑复现

const src = fs.readFileSync(CUR, 'utf8')
const lines = src.split('\n')

console.log('=== ① 回滚后核对 ===')
console.log('  文件大小: ' + src.length + ' 字符，' + lines.length + ' 行')

console.log('')
console.log('  表头顺序:')
lines.forEach((l, i) => {
  const m = l.match(/TABLE\.head \}, '([^']+)'/)
  if (m && i > 1550 && i < 1610) console.log('    ' + (i + 1) + ': ' + m[1])
})

console.log('')
console.log('  网格列宽:')
lines.forEach((l, i) => {
  if (/gridTemplateColumns: 'minmax/.test(l) && i < 1620) console.log('    ' + (i + 1) + ': ' + l.trim())
})

console.log('')
console.log('  关键结构:')
const checks = [
  ['OwnTasksTab 组件', 'function OwnTasksTab'],
  ['HistoryTab 组件', 'function HistoryTab'],
  ['CurrentTab 组件', 'function CurrentTab'],
  ['taskRunState 函数', 'function taskRunState'],
  ['立刻跑按钮', '立刻跑'],
  ['主模型下拉', 'modelList.map'],
  ['批量删除工具条', '批量删除'],
]
for (const c of checks) {
  console.log('    ' + (src.includes(c[1]) ? '✅' : '❌ 缺') + ' ' + c[0])
}

// ── 括号/花括号配平（React 白屏最常见的直接原因）──
console.log('')
console.log('=== ② 配平检查 ===')
const count = (ch) => src.split(ch).length - 1
const pairs = [
  ['(', ')', count('('), count(')')],
  ['{', '}', count('{'), count('}')],
  ['[', ']', count('['), count(']')],
]
for (const [a, b, na, nb] of pairs) {
  const ok = na === nb
  console.log('  ' + (ok ? '✅' : '❌') + ' ' + a + b + '  ' + na + ' vs ' + nb)
}

// ── 反引号/引号配平 ──
console.log('')
console.log('=== ③ 引号配平 ===')
const bt = count('`')
const sq = count("'")
console.log('  ' + (bt % 2 === 0 ? '✅' : '❌') + ' 反引号 ' + bt + '（偶数才对）')
console.log('  ' + (sq % 2 === 0 ? '✅' : '❌') + ' 单引号 ' + sq + '（偶数才对，注意转义）')

console.log('')
console.log('=== ④ 白屏真因（我的脚本错在哪）===')
console.log('  我的脚本用了这一行找「操作块结尾」:')
console.log("    const opEndMark = `            )),`")
console.log('    const opEnd = src.indexOf(opEndMark, opStart)')
console.log('')
console.log('  ⚠️ 问题在这：`            )),` 这个字符串在整份文件里出现**很多次**，')
console.log('      indexOf 找到的第一个**未必**是操作块的结尾 ——')
console.log('      操作块里面还有 TaskSwitch 等子组件，它们内部也可能有同样的收尾。')
console.log('')
console.log('  → 一旦切在了中间，就会把某个 h(...) 调用**截断**，')
console.log('    语法可能还算「能过」（因为括号总数凑巧配平），')
console.log('    但 **React 渲染时拿到半截结构 → 整个组件崩 → 白屏**。')

// 数一数这个标记在文件里出现几次，佐证上面的判断
const hits = src.split('            )),').length - 1
console.log('')
console.log('  实测：`            )),` 在文件里出现 ' + hits + ' 次')
console.log('  → ' + (hits > 3 ? '确实不唯一，用它做锚点**不安全**' : '看似唯一，但仍有别的坑'))
