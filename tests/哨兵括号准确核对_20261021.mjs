/**
 * 准确核对 client.js 的结构（2026-10-21 21:10）
 *
 * 为什么需要它：上一版我只粗暴地数 `(` 和 `)` 的个数，
 * **注释里的 `)),`、字符串里的括号都会被算进去** → 误报。
 *
 * 这个脚本做**真正的词法扫描**：跳过注释、字符串、模板字符串，只数真实代码括号。
 * 白屏这类问题的直接原因就是「真实代码括号不平衡」。
 */
import fs from 'node:fs'

const FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
const src = fs.readFileSync(FILE, 'utf8')

let i = 0
let line = 1
const stack = []
let mismatch = null
const n = src.length

while (i < n && !mismatch) {
  const ch = src[i]
  const next = src[i + 1]

  // 注释 //
  if (ch === '/' && next === '/') {
    while (i < n && src[i] !== '\n') i++
    continue
  }
  // 注释 /* */
  if (ch === '/' && next === '*') {
    i += 2
    while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
      if (src[i] === '\n') line++
      i++
    }
    i += 2
    continue
  }
  // 单引号 / 双引号字符串
  if (ch === "'" || ch === '"') {
    const q = ch
    i++
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') i++
      else if (src[i] === '\n') { /* 正常不该跨行，容错 */ }
      i++
    }
    i++
    continue
  }
  // 模板字符串
  if (ch === '`') {
    i++
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue }
      if (src[i] === '$' && src[i + 1] === '{') {
        // 模板里的 ${...} 里是真实代码，要递归计括号
        let depth = 1
        i += 2
        while (i < n && depth > 0) {
          if (src[i] === '{') depth++
          else if (src[i] === '}') depth--
          else if (src[i] === '\n') line++
          i++
        }
        continue
      }
      if (src[i] === '\n') line++
      i++
    }
    i++
    continue
  }

  if (ch === '\n') { line++; i++; continue }

  if (ch === '(' || ch === '{' || ch === '[') {
    stack.push({ ch, line })
    i++
    continue
  }
  if (ch === ')' || ch === '}' || ch === ']') {
    const want = ch === ')' ? '(' : (ch === '}' ? '{' : '[')
    const top = stack.pop()
    if (!top || top.ch !== want) {
      mismatch = { at: line, got: ch, want, top }
    }
    i++
    continue
  }
  i++
}

console.log('=== 真实代码括号平衡（已跳过注释/字符串）===')
if (mismatch) {
  console.log('  ❌ 不平衡')
  console.log('     第 ' + mismatch.at + ' 行遇到 ' + mismatch.got)
  console.log('     期望 ' + mismatch.want + '，栈顶是 ' + JSON.stringify(mismatch.top))
} else if (stack.length) {
  console.log('  ❌ 有 ' + stack.length + ' 个括号没闭合')
  console.log('     最内层: 第 ' + stack[stack.length - 1].line + ' 行的 ' + stack[stack.length - 1].ch)
} else {
  console.log('  ✅ 全部平衡（这说明代码结构完整，白屏不是括号问题）')
}

// 附：粗数（含注释字符串）——用来解释"为什么之前会误报"
const rough = (c) => src.split(c).length - 1
console.log('')
console.log('=== 粗数（含注释和字符串，仅供解释误报）===')
console.log('  ( ' + rough('(') + '  vs  ) ' + rough(')'))
console.log('  { ' + rough('{') + '  vs  } ' + rough('}'))
console.log('  差异来自注释里的 `)),` 和字符串里的括号 —— 不是真问题')
